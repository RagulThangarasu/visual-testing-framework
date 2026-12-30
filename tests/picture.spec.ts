/** A PNG checked against a site by how they look. */
import { chromium, expect, test as base } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { comparePicture } from '../lib/align.ts';
import { createApp } from '../server/app.ts';
import { headlessLauncher } from './support/headless.ts';

const html = (space = 0, box = '#2255cc') => `<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;width:400px;font:16px/24px Arial;background:#fff}
div{margin:0 20px}h1{margin:0;padding:20px}.box{height:60px;background:${box};margin-top:20px}</style>
<h1>Win together</h1><div style="height:${space}px"></div><div>First paragraph of the page.</div><div class="box"></div>
<div style="margin-top:30px">Second paragraph, further down.</div><div class="box" style="background:#228844"></div><div style="height:200px"></div>`;

async function shot(body: string) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 400, height: 500 } });
  await page.setContent(body);
  const png = await page.screenshot({ fullPage: true });
  await browser.close();
  return png;
}

base('content that only moved is reported as movement, not as differences below it', async () => {
  const result = comparePicture(await shot(html()), await shot(html(40)));
  expect(result.shifts).toHaveLength(1);
  expect(result.shifts[0].by).toBe(40);
  expect(result.diffRatio).toBeLessThan(0.002);
  expect(result.verdict).toBe('review');
});

base('a real change is marked, at its place in the picture and on the site', async () => {
  const result = comparePicture(await shot(html()), await shot(html(40, '#cc2222')));
  const [first] = result.regions;
  expect(first.height).toBeGreaterThanOrEqual(55);
  expect(first.site.y - first.y).toBe(40);
  expect(result.verdict).toBe('failed');
});

base('the same page passes', async () => {
  const picture = await shot(html());
  expect(comparePicture(picture, picture)).toMatchObject({ verdict: 'passed', shifts: [], bands: [], diffPixels: 0 });
});

base('in the browser: give the Stage and Prod URLs, choose a device and what to check, see the differences', async ({ page }) => {
  base.setTimeout(90_000);
  const site = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/prod' ? html() : html(0, '#cc2222').replace('Second paragraph', 'Another paragraph')));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const address = await app.listen(0);
  try {
    const origin = `127.0.0.1:${(site.address() as AddressInfo).port}`;
    await page.goto(`${address}/#picture`);
    await page.getByLabel('Stage URL').fill(`http://${origin}/`);
    await page.getByLabel('Prod URL').fill(`http://${origin}/prod`);
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Choose at least one device');
    await page.getByRole('checkbox', { name: 'Select Desktop 1440 × 900' }).check();
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.getByRole('heading', { name: /report/i }).first()).toBeVisible({ timeout: 60_000 });
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('compares two live pages, naming what differs on the Stage page', async () => {
  const site = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/prod' ? html() : html(0, '#cc2222').replace('Second paragraph', 'Another paragraph')));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    const { suiteId } = app.service.versus({ url: `${origin}/`, reference: `${origin}/prod`, areas: ['content', 'typography', 'color', 'pixels'] });
    await app.service.idle();
    const [item] = app.service.suite(suiteId).items;
    expect(item).toMatchObject({ status: 'done', versus: true, verdict: 'failed' });
    const rows = app.service.run(item.runId).checks!.rows;
    expect(rows.filter((r) => !r.ok).map((r) => r.expected)).toContain('Second paragraph, further down.');
    expect(rows.some((r) => r.ok && r.property === 'Font size')).toBe(true);
    expect(JSON.stringify(rows.map((r) => r.reason ?? ''))).not.toContain('Figma');
    // The same page on both sides has nothing to report.
    const same = app.service.versus({ url: `${origin}/prod`, reference: `${origin}/prod` });
    await app.service.idle();
    expect(app.service.run(app.service.suite(same.suiteId).items[0].runId).checks!.rows.filter((r) => !r.ok)).toEqual([]);
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('goes component by component: missing, in another order, and compared with its own counterpart', async () => {
  // Each part is pulled up over the one before it, as cards under a banner are.
  const part = (name: string, color = '#111111') => `<section style="height:260px;margin-bottom:-60px;padding:20px;color:${color}"><h2>${name}</h2><p>${name} is explained in this line.</p><p>${name} has more to say here.</p></section>`;
  const pages: Record<string, string> = {
    '/prod': ['Welcome', 'Products', 'Customers', 'Awards', 'Contact'].map((n) => part(n)).join(''),
    '/': [part('Welcome'), part('Customers', '#cc2222'), part('Awards'), part('Products')].join(''),
  };
  const site = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><body style="margin:0;font:16px/24px Arial"><main>${pages[req.url!] ?? ''}</main>`));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    const { suiteId } = app.service.versus({ url: `${origin}/`, reference: `${origin}/prod`, areas: ['content', 'color', 'size'] });
    await app.service.idle();
    const { rows, findings } = app.service.run(app.service.suite(suiteId).items[0].runId).checks!;
    const wrong = rows.filter((r) => !r.ok);
    expect(wrong.filter((r) => r.property === 'Section is missing').map((r) => r.element)).toEqual(['Contact']);
    // One part moved is one finding, outlined where it stands on both pages.
    const moved = wrong.filter((r) => r.property === 'Section order');
    expect(moved.map((r) => [r.element, r.expected, r.actual])).toEqual([['Products', 'After “Welcome”', 'After “Awards”']]);
    expect(moved[0].site!.y).toBeGreaterThan(moved[0].design!.y);
    // Every part is compared with the same part, so only the recoloured one has wrong colours.
    expect([...new Set(wrong.filter((r) => r.property === 'Text colour').map((r) => r.section))]).toEqual(['Customers']);
    expect(wrong.filter((r) => r.area === 'content')).toEqual([]);
    expect(findings.map((f) => f.title)).toContain('Section is in a different order: “Products”');
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('reads a rolling counter as its number, and leaves out what nobody sees', async () => {
  const reel = (digit: number) => `<div style="overflow:hidden;height:40px;width:24px;position:relative"><div style="position:absolute;top:${digit * -40}px">${[...'0123456789'].map((d) => `<span style="display:block;height:40px;line-height:40px">${d}</span>`).join('')}</div></div>`;
  const page = (counter: string, gap: string, extra = '') => `<!doctype html><body style="margin:0;overflow-x:hidden;font:16px/24px Arial"><main><section style="height:200px"><h2>Numbers</h2><div style="display:flex">${counter}M+</div><p>customers${gap}in the world</p></section>${extra}</main>`;
  const site = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(req.url === '/prod' ? page(reel(2) + reel(0) + reel(5), '<br>', '<div style="position:absolute;left:3000px;top:20px">Second slide of three</div><p>|</p>') : page('205', ' ')));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    const { suiteId } = app.service.versus({ url: `${origin}/`, reference: `${origin}/prod`, areas: ['content'] });
    await app.service.idle();
    const run = app.service.run(app.service.suite(suiteId).items[0].runId);
    expect(run.checks!.rows.filter((r) => !r.ok)).toEqual([]);
    expect(run.checks!.rows.map((r) => r.expected)).toContain('205M+');
    expect(run.warnings.join()).toContain('1 text on the Prod page is out of sight');
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('compares hover link by link, though the two pages use other tags and class names', async () => {
  const page = (link: string, hover: string) => `<!doctype html><style>a,button{color:#111111;font:16px Arial;border:0;background:none;margin:10px}${hover}</style><body><main><h1>Links</h1>${link}</main>`;
  let visits = 0;
  const site = createServer((req, res) => {
    // The second visit to Prod, which is the reload, is cut off, as some sites do.
    if (req.url === '/prod' && ++visits === 2) return void req.socket.destroy();
    res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/prod'
    ? page('<a class="x1" href="#a">Read the blog</a><a class="x2" href="#b">Get started</a>', 'a:hover{color:#cc2222}')
    : page('<button class="btn">Read the blog</button><a class="cta" href="#b">Get started</a>', '.btn:hover{color:#cc2222}'));
  });
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    const { suiteId } = app.service.versus({ url: `${origin}/`, reference: `${origin}/prod`, areas: ['interaction'] });
    await app.service.idle();
    const run = app.service.run(app.service.suite(suiteId).items[0].runId);
    const hover = run.checks!.rows.filter((r) => r.property.startsWith('Hover ('));
    expect(hover.map((r) => [/blog/i.test(r.element), r.ok])).toEqual([[true, true], [false, false]]);
    expect(run.warnings.join()).not.toContain('Hover');
    expect(visits).toBeGreaterThan(2);
    expect(run.warnings.join()).not.toContain('opened again');
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('a picture can be given as the address of an image or of a page, local or not', async () => {
  const png = await shot(html());
  const server = createServer((req, res) => {
    if (req.url === '/design.png') res.writeHead(200, { 'content-type': 'image/png' }).end(png);
    else if (req.url === '/reference') res.writeHead(200, { 'content-type': 'text/html' }).end(html());
    else res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    // Without "http://", as typed by hand; an image is used as it is, at its own width.
    const { suiteId } = await app.service.checkPictures({ url: `${origin}/reference`, pictures: [{ address: `${origin}/design.png` }] });
    await app.service.idle();
    const suite = app.service.suite(suiteId);
    expect(suite.items).toHaveLength(1);
    expect(suite.items[0]).toMatchObject({ status: 'done', frameName: `http://${origin}/design.png` });
    // A page is drawn at the given width and used as the reference.
    const page = await app.service.checkPictures({ url: `${origin}/reference`, pictures: [{ address: `${origin}/reference`, width: 400, name: 'Reference page' }] });
    await app.service.idle();
    expect(app.service.suite(page.suiteId).items[0]).toMatchObject({ status: 'done', frameName: 'Reference page' });
    // What cannot be reached or found is said plainly.
    await expect(app.service.checkPictures({ url: `${origin}/reference`, pictures: [{ address: `${origin}/missing.png` }] })).rejects.toThrow('answered 404');
    await expect(app.service.checkPictures({ url: `${origin}/reference`, pictures: [{ address: 'http://127.0.0.1:1/x.png' }] })).rejects.toThrow('could not be reached');
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('strict lists a small movement that standard lets pass', async () => {
  const [picture, site] = [await shot(html()), await shot(html(6))];
  expect(comparePicture(picture, site).shifts).toEqual([]);
  expect(comparePicture(picture, site, 'strict').shifts.map((s) => s.by)).toEqual([6]);
});

base('uses the chosen screens and settings, comparing a picture only at its own width', async () => {
  const site = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`${html()}<div id="chat" style="position:fixed;inset:0;background:red"></div>`));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder });
  const custom = (width: number, browser: string) => ({ custom: { category: 'iPhone', name: `Screen ${width}`, width, height: 500, browser } });
  try {
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const pictures = [{ name: 'phone.png', width: 400, data: (await shot(html())).toString('base64') }];
    await expect(app.service.checkPictures({ url, pictures, targets: [custom(900, 'Safari')] })).rejects.toThrow('None of the chosen screens is 400px wide');
    const { suiteId } = await app.service.checkPictures({ url, pictures, targets: [custom(400, 'Safari'), custom(900, 'Safari')], level: 'strict', hide: ['#chat'] });
    await app.service.idle();
    const suite = app.service.suite(suiteId);
    expect(suite.items.map((i) => i.target.viewport.width)).toEqual([400]);
    expect(suite.settings).toMatchObject({ level: 'strict', hide: ['#chat'], areas: ['pixels'] });
    // The covering element was hidden; what is left differs only in how Safari draws text.
    expect(suite.items[0].difference).toBeLessThan(0.05);
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
