/** A PNG checked against a site by how they look. */
import { chromium, expect, test as base } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { comparePicture } from '../lib/align.ts';
import { sayOverview } from '../lib/overview.ts';
import type { Area } from '../lib/areas.ts';
import { inspectPage } from '../lib/inspect.ts';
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
    await page.getByRole('button', { name: 'Stage vs Prod' }).click();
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

base('says whether an area is missing, extra, recoloured or just different', async () => {
  const kinds = async (picture: string, site: string) => comparePicture(await shot(picture), await shot(site)).regions.map((r) => r.kind);
  const box = (inside: string) => `<!doctype html><body style="margin:0;width:400px;height:400px;background:#fff"><div style="position:absolute;left:100px;top:100px;width:120px;height:80px;${inside}"></div>`;
  const stripes = 'background:repeating-linear-gradient(90deg,#111 0 10px,#e33 10px 20px)';
  expect(await kinds(box(stripes), box(''))).toEqual(['missing']);
  expect(await kinds(box(''), box(stripes))).toEqual(['extra']);
  expect(await kinds(box('background:#2255cc'), box('background:#cc2222'))).toEqual(['colour']);
  // Two gradients are both only background, though neither is one colour.
  expect(await kinds(box('background:linear-gradient(#c8dcff,#ffffff)'), box('background:linear-gradient(90deg,#ffe0b0,#b0ffd0)'))).toEqual(['colour']);
  expect(await kinds(box(stripes), box('background:repeating-linear-gradient(0deg,#111 0 10px,#3a3 10px 20px)'))).toEqual(['different']);
});

base('counts only what was chosen', async () => {
  const [picture, site] = [await shot(html()), await shot(html(40, '#cc2222'))];
  const only = (...areas: Area[]) => comparePicture(picture, site, 'standard', areas);
  expect(only('color')).toMatchObject({ shifts: [], bands: [], regionCount: 1, regions: [{ kind: 'colour' }] });
  expect(only('spacing')).toMatchObject({ verdict: 'review', regionCount: 0, shifts: [{ by: 40 }] });
  expect(only('size')).toMatchObject({ verdict: 'passed', regionCount: 0, shifts: [], bands: [] });
});

base('with an image as the source, faults of the site itself are found too, and only when chosen', async () => {
  const broken = html().replace('</h1>', '</h1><img src="/none.png" style="position:absolute;left:300px;top:5px;width:40px;height:40px">');
  const site = createServer((req, res) => (req.url === '/' ? res.writeHead(200, { 'content-type': 'text/html' }).end(broken) : res.writeHead(404).end()));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const check = async (areas: string[]) => {
    const pictures = [{ name: 'home.png', width: 400, data: (await shot(html())).toString('base64') }];
    const { suiteId } = await app.service.checkPictures({ url: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`, pictures, areas });
    await app.service.idle();
    return app.service.run(app.service.suite(suiteId).items[0].runId);
  };
  try {
    const found = await check(['image', 'health']);
    expect(found.faults!.filter((r) => !r.ok).map((r) => r.property)).toEqual(['Image did not load', 'Alt text is missing']);
    expect(found.faults!.some((r) => r.area === 'health' && r.ok)).toBe(true);
    expect(found.result!.verdict).toBe('failed');
    expect(app.service.businessReport(found.id)).toContain('Image did not load');
    expect((await check(['spacing'])).faults).toEqual([]);
    await expect(check(['content'])).rejects.toThrow('Choose at least one thing to check');
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('in the browser: upload an image, give the site, see where the site differs and open the report', async ({ page }) => {
  base.setTimeout(90_000);
  const site = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html(40, '#cc2222')));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const address = await app.listen(0);
  try {
    await page.goto(`${address}/#picture`);
    const compare = page.getByRole('button', { name: 'Compare with image' });
    await compare.click();
    await expect(page.getByRole('alert')).toHaveText('Upload an image first');
    const upload = page.getByLabel('Source images');
    await upload.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('no') });
    await expect(page.getByRole('alert')).toContainText('choose an image');
    // A JPG is turned into a PNG; an image saved at 2x is for a screen of half its width.
    const drawn = await page.context().newPage();
    await drawn.setViewportSize({ width: 400, height: 500 });
    await drawn.setContent(html());
    await upload.setInputFiles([
      { name: 'home.jpg', mimeType: 'image/jpeg', buffer: await drawn.screenshot({ fullPage: true, type: 'jpeg', quality: 95 }) },
      { name: 'home@2x.png', mimeType: 'image/png', buffer: await shot(html()) },
    ]);
    await drawn.close();
    await expect(page.getByLabel('Screen width for home.jpg')).toHaveValue('400');
    await expect(page.getByLabel('Screen width for home@2x.png')).toHaveValue('200');
    await page.getByRole('button', { name: 'Remove home@2x.png' }).click();
    await compare.click();
    await expect(page.getByRole('alert')).toHaveText('Type the Prod URL');
    await page.getByLabel('Prod URL').fill(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
    await expect(page.getByLabel('Site URL')).toHaveCount(0);
    // Only what an image can tell is offered.
    await expect(page.getByRole('checkbox', { name: /^(Wording|Fonts|Hover)/ })).toHaveCount(0);
    await expect(page.getByText('Figma design')).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Select Desktop 1440 × 900' }).check();
    await expect(page.getByText('Not checked, as no image is as wide')).toContainText('Desktop 1440 × 900 · Chrome');
    await compare.click();
    await expect(page.getByRole('alert')).toContainText('None of the chosen screens is 400px wide');
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await compare.click();
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('img', { name: 'Your image' })).toBeVisible();
    // How far content moved is not listed, in the app or in the report.
    await expect(page.getByText(/Content that moved|the site sits/)).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'At a glance' })).toContainText('Background colour issue');
    // The slider goes from the most important issue to all of them.
    const slider = page.getByRole('slider', { name: 'Issues shown, from major to small' });
    const most = Number(await slider.getAttribute('max'));
    await slider.fill('1');
    await expect(page.locator('.issue-bar')).toContainText(`1 of ${most} issue`);
    await expect(page.locator('.issue-note')).toContainText('1. ');
    // One on each picture for every place of the first issue, and it is the one gone to.
    const first = await page.locator('.box.issue:visible').count();
    expect(first).toBeGreaterThanOrEqual(2);
    await expect(page.locator('.box.issue.current:visible')).toHaveCount(first);
    await slider.fill(String(most));
    await expect(page.locator('.issue-bar')).toContainText(`${most} of ${most} issue`);
    expect(await page.locator('.box.issue:visible').count()).toBeGreaterThanOrEqual(first);
    // By key it goes issue by issue.
    await slider.press('Home');
    await expect(page.locator('.issue-bar')).toContainText(`1 of ${most} issue`);
    await page.getByRole('button', { name: 'Differences', exact: true }).click();
    await expect(slider).toBeHidden();
    await page.getByRole('button', { name: 'Side by side' }).click();
    await expect(slider).toBeVisible();
    await expect(page.locator('ol.areas')).toContainText('Background colour issue');
    await expect(page.getByText('Looks different')).toHaveCount(0);
    await expect(page.getByText('Page health: no problems')).toBeVisible();
    await expect(page.getByText('Review against Figma')).toHaveCount(0);
    const report = await page.getByRole('link', { name: 'View report' }).getAttribute('href');
    const body = await (await page.request.get(new URL(report!, address).href)).text();
    for (const text of ['Picture check: home.jpg', 'At a glance', 'Section by section', 'Your image is the source', 'Background colour issue', 'Page health']) expect(body).toContain(text);
    expect(body).not.toContain('Content that moved');
    expect(body).not.toContain('the site sits');
    const pdf = await page.getByRole('link', { name: 'Download PDF' }).getAttribute('href');
    expect((await (await page.request.get(new URL(pdf!, address).href)).body()).subarray(0, 4).toString()).toBe('%PDF');
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

base('names the issue of each difference: spacing, alignment, line height, size, colour, wording', async () => {
  base.setTimeout(60_000);
  const texts = ['Customers trust our platform every day', 'Reliable software for large companies', 'Security that never stands in the way', 'Answers from people who know the product', 'Plans that grow together with your team', 'Everything your business needs in one place'];
  const last = 'Contact us for a walk through the product';
  const long = 'Our team builds and supports the tools that keep banks, hospitals and airlines running, day and night, in every country of the world.';
  const page = (change: Record<number, string> = {}, words: Record<number, string> = {}) => `<!doctype html><body style="margin:0;font:18px/24px Arial;color:#111;height:1100px;position:relative">${[...texts, long, last]
    .map((text, i) => `<p style="position:absolute;left:60px;top:${40 + i * 120}px;margin:0;width:420px;${change[i] ?? ''}">${words[i] ?? text}</p>`).join('')}`;
  const wrong = page(
    { 0: 'left:84px', 2: 'font-size:22px', 3: 'color:#e08080', 4: 'letter-spacing:1px', 6: 'line-height:30px' },
    { 5: 'Something else is written in this line now' },
  );
  const browser = await chromium.launch();
  const tab = await browser.newPage({ viewport: { width: 600, height: 1100 } });
  try {
    const take = async (body: string) => { await tab.setContent(body); return { png: await tab.screenshot({ fullPage: true }), page: await inspectPage(tab) }; };
    const [picture, site] = [await take(page()), await take(wrong)];
    const compare = (to: typeof site) => comparePicture(picture.png, to.png, 'standard', undefined, { page: to.page, scale: 1 }).regions.flatMap((r) => r.issues!);
    const found = compare(site);
    const said = (text: string) => found.filter((x) => x.element?.startsWith(text.slice(0, 20))).map((x) => x.title);
    expect(said(texts[0])).toEqual(['Alignment issue']);
    expect(found.find((x) => x.title === 'Alignment issue')!.detail).toContain('24px further right');
    expect(said(texts[1])).toEqual([]);
    expect(said(texts[2])).toEqual(['Font size issue']);
    expect(found.find((x) => x.title === 'Font size issue')!.detail).toContain('The site uses 22px');
    expect(said(texts[3])).toEqual(['Text colour issue']);
    expect(said(texts[4])).toEqual(['Font issue']);
    expect(said('Something else is written')).toEqual(['Wording issue']);
    expect(found.find((x) => x.element?.startsWith('Something'))!.detail).toMatch(/not found in your image: .*written/);
    expect(said(long)).toContain('Line height issue');
    expect(found.find((x) => x.title === 'Line height issue')!.detail).toContain('6px further apart');
    // Its taller lines leave less space above the text under it.
    expect(said(last)).toEqual(['Spacing issue']);
    // Everything from the third text down is lower, and only the space above it is wrong.
    const lower = compare(await take(page({ 2: 'top:304px', 3: 'top:424px', 4: 'top:544px', 5: 'top:664px', 6: 'top:784px', 7: 'top:904px' })));
    expect(lower.map((x) => [x.title, x.element])).toEqual([['Spacing issue', texts[2]]]);
    expect(lower[0].detail).toContain('is 24px larger');
    expect(compare(picture)).toEqual([]);
  } finally {
    await browser.close();
  }
});

base('sums the page up by section: what is as in the image, which words and pictures are not', async () => {
  base.setTimeout(60_000);
  // A drawing with parts of its own, so that it can be told from another.
  const art = (dots: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#dde"/>${dots}</svg>`)}`;
  const kite = art('<circle cx="40" cy="30" r="22" fill="#a33"/><rect x="90" y="50" width="50" height="34" fill="#236"/>');
  const other = art('<rect x="10" y="60" width="90" height="20" fill="#184"/><circle cx="125" cy="25" r="16" fill="#111"/>');
  const body = ({ words = 'leverages', left = 40, picture = kite, added = '' } = {}) => `<!doctype html><body style="margin:0;font:18px/26px Arial;color:#111">
    <header style="height:80px;background:#eef"><p style="margin:0;padding:26px 40px">Reliable software for companies</p></header>
    <section style="height:320px"><h2 style="margin:0;padding:30px 40px 10px">Our customers</h2><p style="margin:0 40px;width:560px">A national healthcare provider ${words} our secure platforms to keep clinical systems available every day.</p>${added}</section>
    <section style="height:320px"><h2 style="margin:0;padding:30px 40px 10px">Our pictures</h2><img alt="A red kite" src="${picture}" style="display:block;margin-left:${left}px;width:160px;height:100px"></section>
    <footer style="height:100px;background:#eef"><p style="margin:0;padding:30px 40px">All rights reserved everywhere</p></footer>`;
  const browser = await chromium.launch();
  const tab = await browser.newPage({ viewport: { width: 700, height: 820 } });
  try {
    const take = async (html: string) => { await tab.setContent(html); return { png: await tab.screenshot({ fullPage: true }), page: await inspectPage(tab) }; };
    const picture = await take(body());
    const against = async (html: string, areas?: Area[]) => { const to = await take(html); return comparePicture(picture.png, to.png, 'standard', areas, { page: to.page, scale: 1 }); };
    const section = (r: Awaited<ReturnType<typeof against>>, name: string) => r.overview!.sections.find((s) => s.name === name)!;

    const same = await against(body());
    expect(same.verdict).toBe('passed');
    expect(same.overview!.sections.map((s) => [s.name, s.status])).toEqual([['Header', 'same'], ['Our customers', 'same'], ['Our pictures', 'same'], ['Footer', 'same']]);
    expect(sayOverview(same.overview!)).toBe('All 4 sections of the page match your image.');

    const changed = await against(body({ words: 'purchased', left: 90 }));
    expect(changed.verdict).not.toBe('passed');
    // The word is the site's own; that of the image is only said to be there.
    const [wording] = section(changed, 'Our customers').findings;
    expect(wording).toMatchObject({ kind: 'words', major: true });
    expect(wording.comment).toContain('not found in your image: “purchased”');
    expect(wording.comment).not.toContain('leverages');
    expect(section(changed, 'Our pictures').findings.map((f) => [f.kind, f.major])).toEqual([['alignment', true]]);
    expect(section(changed, 'Our pictures').findings[0].comment).toMatch(/A red kite”: The picture is the same, but what it shows sits (49|50|51)px further right/);
    expect([section(changed, 'Header').status, section(changed, 'Footer').status]).toEqual(['same', 'same']);
    expect(changed.overview!.top.map((t) => changed.overview!.sections[t.section].name)).toEqual(['Our customers', 'Our pictures']);

    expect(section(await against(body({ picture: other })), 'Our pictures').findings.map((f) => f.kind)).toContain('image');
    const added = await against(body({ added: '<p style="margin:60px 40px 0">Subscribe to the newsletter today</p>' }));
    expect(section(added, 'Our customers')).toMatchObject({ status: 'major' });
    expect(section(added, 'Our customers').findings.map((f) => f.kind)).toContain('extra');
    // From what matters most to what matters least, starting with those to look at first.
    const order = changed.overview!.ranked.map((t) => changed.overview!.sections[t.section].findings[t.finding].major);
    expect(order).toEqual([...order].sort((a, b) => Number(b) - Number(a)));
    expect(changed.overview!.ranked.slice(0, changed.overview!.top.length)).toEqual(changed.overview!.top);

    // Only what was asked for is said.
    expect(section(await against(body({ words: 'purchased', left: 90 }), ['spacing']), 'Our customers').status).toBe('same');
  } finally {
    await browser.close();
  }
});

base('finds images without alt text, and leaves decoration alone', async ({ page }) => {
  const png = await shot(html());
  const img = (attributes: string) => `<img src="/a.png" ${attributes} style="width:40px;height:50px">`;
  const body = `<!doctype html><title>t</title>${img('id="none"')}${img('alt="A red kite"')}${img('alt=""')}${img('aria-hidden="true"')}${img('role="presentation"')}${img('aria-label="Named"')}
    <a href="#a">${img('alt=""')}</a><a href="#b">${img('alt=""')} Read more</a><a href="#c" aria-label="Home">${img('alt=""')}</a>`;
  const site = createServer((req, res) => (req.url === '/a.png' ? res.writeHead(200, { 'content-type': 'image/png' }).end(png) : res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/described' ? '<!doctype html><title>t</title>' + img('alt=""') + img('alt="Words"') : body)));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const folder = mkdtempSync(path.join(tmpdir(), 'picture-'));
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const check = async (at: string) => {
    const { suiteId } = await app.service.checkPictures({ url: `${origin}${at}`, pictures: [{ name: 'a.png', width: 400, data: png.toString('base64') }], areas: ['image'] });
    await app.service.idle();
    return app.service.run(app.service.suite(suiteId).items[0].runId);
  };
  try {
    const run = await check('/');
    const alt = run.faults!.filter((r) => r.property.startsWith('Alt text'));
    const count = (property: string) => alt.filter((r) => r.property === property).length;
    // No attribute, and the image that is all its link holds.
    expect([count('Alt text'), count('Alt text is missing'), count('Alt text is empty')]).toEqual([2, 2, 3]);
    expect(run.result!.verdict).toBe('review');
    expect(app.service.businessReport(run.id)).toContain('The image has no alt attribute');
    // The report and the result list every image, with and without.
    const said = 'Alt text: 2 missing, 3 empty, 2 with alt text';
    for (const text of [said, 'A red kite', 'Named']) expect(app.service.businessReport(run.id)).toContain(text);
    await page.goto(`${await app.listen(0)}/#result=${run.id}`);
    const card = page.getByRole('region', { name: 'Alt text' });
    await expect(card.getByRole('heading')).toHaveText(said);
    await expect(card.getByText('Missing', { exact: true })).toHaveCount(2);
    await expect(card.getByText('Images with alt text (2)')).toBeVisible();
    // Empty alt text is shown, but right for decoration, so it fails nothing.
    expect((await check('/described')).result!.verdict).toBe('passed');
    // Between two live pages, too.
    const { suiteId } = app.service.versus({ url: `${origin}/`, reference: `${origin}/`, areas: ['image'] });
    await app.service.idle();
    const live = app.service.run(app.service.suite(suiteId).items[0].runId);
    const rows = live.checks!.rows;
    expect(app.service.businessReport(live.id)).toContain(said);
    expect(await app.service.suiteReport(suiteId, 'html')).toContain('2 missing, 3 empty, 2 with alt text');
    expect(app.service.suite(suiteId).items[0].altText).toEqual({ missing: 2, empty: 3, present: 2 });
    expect(rows.filter((r) => !r.ok && r.property.startsWith('Alt text')).map((r) => r.property)).toEqual(['Alt text is missing', 'Alt text is missing']);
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
    expect(suite.settings).toMatchObject({ level: 'strict', hide: ['#chat'], areas: ['color', 'spacing', 'size', 'pixels'] });
    // The covering element was hidden; what is left differs only in how Safari draws text.
    expect(suite.items[0].difference).toBeLessThan(0.05);
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
