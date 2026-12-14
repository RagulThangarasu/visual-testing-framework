/** A PNG checked against a site by how they look. */
import { chromium, expect, test as base } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { comparePicture } from '../lib/align.ts';
import { createApp } from '../server/app.ts';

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

base('in the browser: drop a PNG, give the site, see where they differ and open the report', async ({ page }) => {
  base.slow(); // a whole check and its report: a CI machine needs more than the usual 30 seconds
  const site = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html(0, '#cc2222')));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder });
  const address = await app.listen(0);
  try {
    const file = path.join(folder, 'home.png');
    writeFileSync(file, await shot(html()));
    await page.goto(`${address}/#picture`);
    await page.getByLabel('Design pictures (PNG)').setInputFiles(file);
    await expect(page.getByLabel('Screen width for home.png')).toHaveValue('400');
    await page.getByLabel('Site address').fill(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
    await page.getByRole('button', { name: 'Compare with site' }).click();
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('img', { name: 'Your picture' })).toBeVisible();
    const report = await page.getByRole('link', { name: 'View report' }).getAttribute('href');
    const body = await (await page.request.get(new URL(report!, address).href)).text();
    for (const text of ['Picture check: home.png', 'Where they differ', 'does not name fonts, colours or sizes']) expect(body).toContain(text);
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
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
    expect(() => app.service.checkPictures({ url, pictures, targets: [custom(900, 'Safari')] })).toThrow('None of the chosen screens is 400px wide');
    const { suiteId } = app.service.checkPictures({ url, pictures, targets: [custom(400, 'Safari'), custom(900, 'Safari')], level: 'strict', hide: ['#chat'] });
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
