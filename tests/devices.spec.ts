/** Cross-browser checks: emulated screens in all three engines, against a throw-away page. */
import { devices, expect, test as base, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { inflateRawSync } from 'node:zlib';
import { PNG } from 'pngjs';
import type { FigmaNode } from '../lib/baseline.ts';
import type { Issue } from '../lib/checks.ts';
import { customTarget, TARGETS, type Engine } from '../lib/devices.ts';
import { groupFindings } from '../lib/findings.ts';
import { groupPages, pageName, pictureWidth } from '../lib/pages.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { headlessLauncher } from './support/headless.ts';
import { checkPage, chooseScreens, closePanel, openDesigns, view } from './support/ui.ts';

const text = (id: string, characters: string, y: number, width: number): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters,
  absoluteBoundingBox: { x: 20, y, width, height: 24 },
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 400, lineHeightPx: 24, letterSpacing: 0 },
  fills: [{ type: 'SOLID', color: { r: 17 / 255, g: 17 / 255, b: 17 / 255, a: 1 } }],
});
const frame = (id: string, name: string, width: number, height: number): FigmaNode => ({
  id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width, height },
  children: [text(`${id}1`, 'Welcome to the shop', 20, 300), text(`${id}2`, 'Free delivery today', 60, 300)],
});

type Faults = { overflow?: boolean; broken?: boolean; error?: boolean; firefoxOnly?: boolean; narrow?: boolean };
const html = ({ overflow, broken, error, firefoxOnly, narrow }: Faults) => `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
  <style>body{margin:0;background:#fff;font:16px/24px Arial;color:#111}p{position:absolute;margin:0;left:20px;width:300px}</style>
  ${narrow ? '<style>@media (max-width:500px){p+p{display:none}}</style>' : ''}
  <p id="a" style="top:20px">Welcome to the shop</p><p style="top:60px">Free delivery today</p>
  ${overflow ? '<div class="promo" style="position:absolute;top:100px;left:0;width:600px;height:20px">Wide banner</div>' : ''}
  ${broken ? '<img src="/missing.png" alt="x" style="position:absolute;top:140px;width:20px;height:20px">' : ''}
  ${error ? '<script>notDefined()</script>' : ''}
  <script>setTimeout(() => { throw new Error('ResizeObserver loop completed with undelivered notifications.') })</script>
  ${firefoxOnly ? "<script>if (navigator.userAgent.includes('Firefox')) a.style.fontWeight = '700'</script>" : ''}`;

type World = { site: { url: string; faults: Faults }; app: { url: string; id: string; folder: string; asked: [Engine, boolean][] } };

const test = base.extend<World>({
  site: async ({}, use) => {
    const site = { url: '', faults: {} as Faults };
    const server = createServer((req, res) => {
      if (req.url !== '/') return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html(site.faults));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    await use(site);
    server.closeAllConnections();
    server.close();
  },
  // An export with a desktop design (1440) and a phone design (402), both with pictures.
  app: async ({}, use, testInfo) => {
    const folder = testInfo.outputPath('exports');
    const store = createExportStore(folder);
    const id = store.save(
      {
        name: 'Shop', fileName: 'Shop', nodeId: '1:0', images: {}, warnings: [],
        frames: [
          { id: '1:1', name: 'Desktop', document: frame('1:1', 'Desktop', 1440, 900) },
          { id: '1:2', name: 'Phone', document: frame('1:2', 'Phone', 402, 681) },
        ],
      },
      'api',
    );
    const white = (width: number, height: number) => {
      const png = new PNG({ width, height });
      png.data.fill(255);
      return PNG.sync.write(png);
    };
    store.saveDesign(id, '1:1', white(1440, 900));
    store.saveDesign(id, '1:2', white(402, 681));
    const asked: [Engine, boolean][] = [];
    const app = createApp({ exportDir: folder, launch: headlessLauncher(asked), beyondFigma: true });
    await use({ url: await app.listen(0), id, folder, asked });
    await app.close();
  },
});

async function runSuite(page: Page, app: World['app'], url: string, targets: string[], extra: object = {}) {
  const headers = { 'x-visual-compare': '1' };
  const started = await page.request.post(`${app.url}/api/validate`, {
    headers,
    data: { exportId: app.id, url, targets: targets.map((id) => ({ id })), ...extra },
  });
  expect(started.status(), await started.text()).toBe(200);
  const { suiteId } = await started.json();
  const view = async () => (await page.request.get(`${app.url}/api/suite?id=${suiteId}`)).json();
  await expect.poll(async () => (await view()).done, { timeout: 240_000 }).toBe(true);
  const suite = await view();
  const run = async (target: string) => {
    const item = suite.items.find((i: { target: { id: string } }) => i.target.id === target);
    return (await page.request.get(`${app.url}/api/run?id=${item.runId}`)).json();
  };
  return { suite, suiteId, run };
}

test.describe.configure({ timeout: 120_000 });

test('offers desktops, tablets and phones, each with a real device profile and unique id', () => {
  expect(new Set(TARGETS.map((t) => t.id)).size).toBe(TARGETS.length);
  const widths = (category: string) => [...new Set(TARGETS.filter((t) => t.category === category).map((t) => t.viewport.width))];
  expect(widths('Desktop')).toEqual([1280, 1366, 1440, 1536, 1920, 2560]);
  expect(widths('Tablet')).toEqual([768, 810, 834, 1024, 1080, 1194, 712]);
  expect(widths('iPhone')).toEqual([375, 390, 393, 402, 440]);
  expect(widths('Android phone')).toEqual([320, 360, 412, 427, 448]);
  for (const t of TARGETS) expect(devices[t.profile], t.profile).toBeDefined();
  // Selections saved earlier still mean the same screens.
  expect(TARGETS.map((t) => t.id)).toEqual(
    expect.arrayContaining(['desktop-1440-chrome', 'desktop-1920-firefox', 'ipad', 'ipad-pro', 'iphone', 'android']),
  );
});

test('accepts a screen size of your own, and refuses impossible ones', () => {
  const mine = { category: 'Tablet', browser: 'Safari', width: 900, height: 1200 };
  expect(customTarget(mine)).toMatchObject({
    id: 'custom-tablet-900x1200-safari', category: 'Tablet', device: 'Custom 900 × 1200', engine: 'webkit', viewport: { width: 900, height: 1200 },
  });
  for (const wrong of [{ width: 100 }, { width: 5000 }, { height: 700.5 }, { browser: 'Firefox' }, { category: 'Watch' }, { category: 'constructor' }]) {
    expect(() => customTarget({ ...mine, ...wrong }), JSON.stringify(wrong)).toThrow();
  }
});

test('a correct page has no findings on any screen or browser', async ({ page, app, site }) => {
  test.setTimeout(300_000);
  const { suite } = await runSuite(page, app, site.url, TARGETS.map((t) => t.id));
  expect(suite.items).toHaveLength(TARGETS.length);
  for (const item of suite.items) {
    const label = `${item.target.device} ${item.target.browser}`;
    expect(item.error, label).toBeUndefined();
    expect(item.counts, label).toEqual({ must: 0, should: 0, minor: 0 });
    expect(item.onlyHere, label).toEqual([]);
  }
});

test('compares positions only where a design has the same width', async ({ page, app, site }) => {
  const { suite, run } = await runSuite(page, app, site.url, ['desktop-1440-safari', 'desktop-1920-firefox', 'iphone', 'android']);
  expect(suite.items.map((i: { positional: boolean; frameName: string }) => [i.positional, i.frameName])).toEqual([
    [true, 'Desktop'], [false, 'Desktop'], [true, 'Phone'], [false, 'Phone'],
  ]);
  const full = await run('iphone');
  expect(full.checks.areas).toContain('alignment');
  expect(full.result.stageSize.width).toBe(402);
  const limited = await run('android');
  // Both texts are on the page, so a different width alone raises nothing.
  expect(limited.checks.findings).toEqual([]);
  expect(limited.checks.areas).toEqual(['content', 'image', 'typography', 'color', 'interaction', 'health']);
  expect([...new Set(limited.checks.rows.map((r: { property: string }) => r.property))]).toEqual(
    expect.not.arrayContaining(['Font size', 'Line height', 'Size']),
  );
});

test('hidden text at another width becomes one note', () => {
  const missing = (element: string): Issue => ({
    area: 'content', severity: 'error', element, section: 'Top', property: 'Text is not visible at this screen size',
    expected: element, actual: 'Not on the page',
  });
  const findings = groupFindings({ issues: [missing('Menu'), missing('News')], extraText: [], level: 'standard', positions: [] });
  expect(findings).toMatchObject([
    { priority: 'should', title: '2 design texts are not visible at this screen size', detail: '“Menu”, “News”' },
  ]);
});

test('finds sideways scrolling, broken images and script errors', async ({ page, app, site }) => {
  site.faults = { overflow: true, broken: true, error: true };
  const { run } = await runSuite(page, app, site.url, ['iphone', 'android', 'desktop-1440-firefox']);
  for (const phone of ['iphone', 'android']) {
    const { checks, result } = await run(phone);
    const titles = checks.findings.map((f: { title: string }) => f.title);
    expect(titles, phone).toEqual(
      expect.arrayContaining([expect.stringContaining('Sideways scrolling'), expect.stringContaining('Image did not load'), expect.stringContaining('Script error')]),
    );
    expect(checks.rows.find((r: { property: string }) => r.property === 'Sideways scrolling').actual).toContain('div.promo');
    expect(result.verdict).toBe('failed');
  }
  // 600px fits a desktop screen.
  const desktop = (await run('desktop-1440-firefox')).checks;
  expect(desktop.rows.find((r: { property: string }) => r.property === 'Sideways scrolling').ok).toBe(true);
});

test('points out a difference seen in one browser only, and reports it', async ({ page, app, site }) => {
  site.faults = { firefoxOnly: true };
  const { suite, suiteId } = await runSuite(page, app, site.url, ['desktop-1440-chrome', 'desktop-1440-safari', 'desktop-1440-firefox']);
  expect(suite.items.map((i: { onlyHere: string[] }) => i.onlyHere.length)).toEqual([0, 0, 1]);
  expect(suite.items[2].onlyHere[0]).toContain('Font weight');

  const report = await (await page.request.get(`${app.url}/api/suite/report?id=${suiteId}&view=1`)).text();
  for (const expected of ['Cross-browser check', 'Only in this browser', 'not tested on physical devices', 'data:image/png;base64,']) {
    expect(report).toContain(expected);
  }
  const pdf = await page.request.get(`${app.url}/api/suite/report?id=${suiteId}`);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
});

test('opens browser windows only when asked', async ({ page, app, site }) => {
  await runSuite(page, app, site.url, ['iphone', 'desktop-1440-firefox']);
  expect(app.asked.map(([, headless]) => headless)).toEqual([true, true]);
  app.asked.length = 0;
  await runSuite(page, app, site.url, ['iphone', 'desktop-1440-firefox'], { showBrowser: true });
  // One at a time, in the order chosen, each on screen.
  expect(app.asked).toEqual([['webkit', false], ['firefox', false]]);
});

test('refuses unknown devices and screens without a design picture', async ({ page, app, site }) => {
  const post = (targets: object[]) =>
    page.request.post(`${app.url}/api/validate`, { headers: { 'x-visual-compare': '1' }, data: { exportId: app.id, url: site.url, targets } });
  expect((await post([{ id: 'nokia' }])).status()).toBe(400);
  expect((await post([])).status()).toBe(400);
  expect((await post([{ id: 'iphone', frameId: '9:9' }])).status()).toBe(409);
});

const ticked = (page: Page) => page.getByRole('checkbox', { name: /in (Chrome|Safari|Firefox)$/, checked: true });
const picture = (name: string, width: number, height: number) => {
  const png = new PNG({ width, height });
  png.data.fill(255);
  return { name, mimeType: 'image/png', buffer: PNG.sync.write(png) };
};
const slot = (page: Page, name: string) => page.getByRole('region', { name: `${name} design` });
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
};

test('in the browser: choose devices, see every screen, open one and return', async ({ page, app, site }) => {
  const errors = watchErrors(page);
  // On a phone one of the design's texts disappears.
  site.faults = { narrow: true };
  await page.goto(app.url);
  await expect(page.getByRole('button', { name: 'Design devices' })).toBeVisible();
  await view(page, 'Devices');
  await page.getByLabel(/^Screens and browsers I choose/).check();
  await expect(page.getByText('Choose at least one screen.')).toBeVisible();
  await page.getByRole('button', { name: 'All devices' }).click();
  await expect(ticked(page)).toHaveCount(TARGETS.length);
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByLabel('iPhone 17 (iOS) in Safari').check();
  await page.getByLabel('Desktop 1440 × 900 in Firefox').check();
  await view(page, 'Pages');
  await expect(page.getByRole('button', { name: '2 chosen screens' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show browser: on' })).toBeVisible();
  await checkPage(page, 'Shop', site.url);

  await expect(page.getByRole('heading', { name: '1 of 2 screens not ready' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('img', { name: 'iPhone 17 (iOS) · Safari' })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download PDF' }).click()]);
  expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe('%PDF-');

  await page.reload();
  await expect(page.getByRole('heading', { name: '1 of 2 screens not ready' })).toBeVisible();
  await page.getByRole('main').getByRole('listitem').filter({ hasText: 'iPhone' }).getByRole('button', { name: 'Open details' }).click();
  await expect(page.getByText('iPhone 17 (iOS) · Safari. Full comparison.')).toBeVisible();
  await expect(page.getByText(/Text is missing: /).first()).toBeVisible();
  await page.getByRole('button', { name: '← All screens' }).click();
  await expect(page.getByRole('heading', { name: '1 of 2 screens not ready' })).toBeVisible();
  expect(app.asked.map(([, headless]) => headless)).toEqual([false, false]);
  expect(errors).toEqual([]);
});

test('in the browser: clicking a resolution selects just that screen', async ({ page, app }) => {
  await page.goto(app.url);
  await chooseScreens(page);
  // The size itself is clickable, not only the browser buttons.
  await page.getByText('1366 × 768', { exact: true }).click();
  await expect(ticked(page)).toHaveCount(1);
  await expect(page.getByLabel('Desktop 1366 × 768 in Chrome')).toBeChecked();
  await page.getByLabel('Desktop 1366 × 768 in Safari').check();
  await expect(ticked(page)).toHaveCount(2);
  await page.getByText('1366 × 768', { exact: true }).click();
  await expect(ticked(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'All phones' }).click();
  await expect(ticked(page)).toHaveCount(TARGETS.filter((t) => /phone/i.test(t.category)).length);
});

test('in the browser: add your own screen size, test it, then remove it', async ({ page, app, site }) => {
  await page.goto(app.url);
  await chooseScreens(page);
  await page.getByText('+ Add your own screen size').click();
  await page.getByRole('textbox', { name: 'Width', exact: true }).fill('100');
  await page.getByRole('textbox', { name: 'Height', exact: true }).fill('900');
  await page.getByRole('button', { name: 'Add screen' }).click();
  await expect(page.getByRole('alert')).toContainText('240 to 4000');

  await page.getByText('+ Add your own screen size').click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Fold phone');
  await page.getByRole('textbox', { name: 'Width', exact: true }).fill('344');
  await page.getByRole('textbox', { name: 'Height', exact: true }).fill('882');
  await page.getByRole('button', { name: 'Add screen' }).click();
  await expect(page.getByLabel('Fold phone in Safari')).toBeChecked();

  await page.reload();
  await expect(page.getByLabel('Fold phone in Safari')).toBeChecked();
  await view(page, 'Pages');
  await checkPage(page, 'Shop', site.url);
  await expect(page.getByText('Fold phone · Safari.')).toBeVisible({ timeout: 60_000 });

  await view(page, 'Devices');
  await page.getByRole('listitem').filter({ hasText: 'Fold phone' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByLabel('Fold phone in Safari')).toHaveCount(0);
});

test('in the browser: one design slot for each device, each cleared on its own', async ({ page, app }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDesigns(page, app.url, 'Shop');
  await expect(slot(page, 'Desktop')).toContainText('Full check');
  await expect(slot(page, 'Desktop')).toContainText('1440 × 900');
  await expect(slot(page, 'Mobile')).toContainText('Figma frame · 402 × 681');
  await expect(slot(page, 'Tablet / iPad')).toContainText('Not added');

  // The slot says which device a picture is for; its size is read from it.
  await page.getByLabel('Tablet / iPad screenshot').setInputFiles(picture('home.png', 1536, 2048));
  await expect(page.getByRole('status')).toHaveText('Added as the tablet or iPad design, for a 768px wide screen.');
  await expect(slot(page, 'Tablet / iPad')).toContainText('Picture check');

  await slot(page, 'Tablet / iPad').getByRole('button', { name: 'Remove' }).click();
  await expect(slot(page, 'Tablet / iPad')).toContainText('Not added');

  // A desktop picture is not accepted as a tablet design.
  await page.getByLabel('Tablet / iPad screenshot').setInputFiles(picture('wide.png', 2880, 1800));
  await expect(page.getByRole('alert')).toContainText('It looks like a desktop design');

  await slot(page, 'Mobile').getByRole('button', { name: 'Clear image' }).click();
  await expect(slot(page, 'Mobile')).toContainText('Image needed');
  await page.getByLabel('Design image for Phone').setInputFiles(picture('Phone.png', 804, 1362));
  await expect(slot(page, 'Mobile')).toContainText('804 × 1362 pixels, 2x');

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Clear all images of this page' }).click();
  await expect(slot(page, 'Desktop')).toContainText('Full check');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Clear all images of this page' }).click();
  await expect(slot(page, 'Desktop')).toContainText('Image needed');
  await expect(slot(page, 'Mobile')).toContainText('Image needed');
  await closePanel(page);
  await expect(page.getByRole('button', { name: 'Check Shop', exact: true })).toBeDisabled();
  await expect(page.getByRole('list', { name: 'Pages' })).toContainText('Image needed');
  expect(errors).toEqual([]);
});

test('in the browser: add, drop and clear designs straight from the page table', async ({ page, app }) => {
  const errors = watchErrors(page);
  await page.goto(app.url);
  const drop = async (cell: string, width: number, height: number) => {
    const data = picture('dropped.png', width, height).buffer.toString('base64');
    const transfer = await page.evaluateHandle((data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
      return transfer;
    }, data);
    await page.getByRole('button', { name: cell }).dispatchEvent('drop', { dataTransfer: transfer });
  };
  await drop('Add Tablet / iPad design of Shop', 768, 1024);
  await expect(page.getByRole('button', { name: 'Open Tablet / iPad design of Shop' })).toContainText('768 · picture');
  await page.getByRole('button', { name: 'Clear Tablet / iPad design of Shop' }).click();
  await expect(page.getByRole('button', { name: 'Add Tablet / iPad design of Shop' })).toBeVisible();

  await page.getByRole('button', { name: 'Clear Mobile design of Shop' }).click();
  await expect(page.getByRole('button', { name: 'Open Mobile design of Shop' })).toContainText('Image needed');
  // A drop on a waiting Figma frame becomes its image.
  await drop('Open Mobile design of Shop', 402, 681);
  await expect(page.getByRole('button', { name: 'Clear Mobile design of Shop' })).toBeVisible();

  // An empty cell opens the page's slots.
  await page.getByRole('button', { name: 'Add Tablet / iPad design of Shop' }).click();
  await expect(page.getByRole('dialog', { name: 'Designs: Shop' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('in the browser: reads the screen size from each screenshot', async ({ page, app }) => {
  await openDesigns(page, app.url, 'Shop');
  for (const [label, file, width] of [
    ['Tablet / iPad screenshot', picture('mini.png', 768, 1024), 768],
    ['Another tablet or iPad screenshot', picture('pro.png', 1668, 2388), 834],
    ['Another mobile screenshot', picture('android.png', 1080, 2340), 360],
    ['Another mobile screenshot', picture('large@2x.png', 880, 1912), 440],
    ['Another desktop screenshot', picture('wide.png', 3840, 2160), 1920],
  ] as const) {
    await page.getByLabel(label).setInputFiles(file);
    await expect(page.getByRole('status')).toContainText(`${width}px wide`);
  }
});

test('in the browser: each device is checked against its own design', async ({ page, app, site }) => {
  await openDesigns(page, app.url, 'Shop');
  await page.getByLabel('Tablet / iPad screenshot').setInputFiles(picture('Home tablet.png', 1536, 2048));
  await expect(slot(page, 'Tablet / iPad')).toContainText('Picture check');
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByLabel('Address for Shop').fill(site.url);
  await page.getByLabel('Address for Shop').blur();
  // Typing the address selects the page.
  await expect(page.getByText('1 page selected · 3 screens')).toBeVisible();
  await page.getByRole('button', { name: 'Run check →' }).click();
  const card = (name: string) => page.getByRole('main').getByRole('listitem').filter({ hasText: name });
  await expect(card('Desktop 1440 × 900 · Chrome')).toContainText('Full comparison with “Desktop”', { timeout: 60_000 });
  await expect(card('iPad Mini · Safari')).toContainText('Picture comparison with “Home tablet”');
  await expect(card('iPhone 17 (iOS) · Safari')).toContainText('Full comparison with “Phone”');

  await page.getByRole('button', { name: 'Back to pages' }).click();
  await expect(page.getByLabel('Address for Shop')).toHaveValue(site.url);
});

test('a device without a design of its width uses the design for its kind of device', async ({ page, app, site }) => {
  const upload = await page.request.put(`${app.url}/api/design/extra?export=${app.id}&width=768&name=tablet`, {
    headers: { 'x-visual-compare': '1', 'content-type': 'image/png' },
    data: picture('t.png', 768, 1024).buffer,
  });
  expect(upload.status()).toBe(200);
  // The tablet design is only a picture, so a wider tablet falls back to the nearest Figma data.
  const { suite } = await runSuite(page, app, site.url, ['ipad-mini', 'ipad-pro', 'android']);
  expect(suite.items.map((i: { frameName: string; positional: boolean }) => [i.frameName, i.positional])).toEqual([
    ['tablet', true], ['Desktop', false], ['Phone', false],
  ]);
});

test('downloads every screen grouped into folders, with a summary', async ({ page, app, site }) => {
  const { suiteId } = await runSuite(page, app, site.url, ['iphone', 'android', 'desktop-1440-chrome', 'ipad']);
  const response = await page.request.get(`${app.url}/api/suite/zip?id=${suiteId}`);
  expect(response.headers()['content-type']).toBe('application/zip');
  const names = entries(await response.body());
  expect(names.map((n) => n.name)).toEqual(
    expect.arrayContaining([
      'Desktop/Desktop 1440 × 900 - Chrome/site.png', 'Tablet/iPad - Safari/report.html',
      'iPhone/iPhone 17 (iOS) - Safari/differences.png', 'Android phone/Pixel 7 (Android) - Chrome/values.csv',
      'Designs/Desktop.png', 'Designs/Phone.png', 'summary.csv', 'overall-report.html', 'overall-report.pdf',
    ]),
  );
  const summary = names.find((n) => n.name === 'summary.csv')!.data().toString();
  expect(summary.trim().split('\n').map((l) => l.split(',')[0].replaceAll('"', ''))).toEqual(['Group', 'Desktop', 'Tablet', 'iPhone', 'Android phone']);

  const report = names.find((n) => n.name === 'overall-report.html')!.data().toString();
  const at = ['Desktop', 'Tablet', 'iPhone', 'Android phone'].map((c) => report.indexOf(`>${c}<`));
  expect(at.every((i) => i > 0)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});

/** The files inside a ZIP, read from its central directory. */
function entries(zip: Buffer) {
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  return Array.from({ length: zip.readUInt16LE(end + 10) }, () => {
    const length = zip.readUInt16LE(at + 28);
    const name = zip.subarray(at + 46, at + 46 + length).toString('utf8');
    const size = zip.readUInt32LE(at + 20);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    return { name, data: () => inflateRawSync(zip.subarray(start, start + size)) };
  });
}

test('in the browser: check many pages at once, each design on its own device', async ({ page, app, site }) => {
  const errors = watchErrors(page);
  const store = createExportStore(app.folder);
  const about = store.save(
    { name: 'About', fileName: 'Shop', nodeId: '2:0', images: {}, warnings: [], frames: [{ id: '2:1', name: 'Mobile - About', document: frame('2:1', 'Mobile - About', 390, 664) }] },
    'api',
  );
  store.saveDesign(about, '2:1', picture('about.png', 390, 664).buffer);

  await page.goto(app.url);
  const rows = page.getByRole('list', { name: 'Pages' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Add Tablet / iPad design of Shop' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run check →' })).toBeDisabled();

  await page.getByLabel('Address for Shop').fill(site.url);
  await page.getByLabel('Address for Shop').blur();
  await page.getByLabel('Address for About').fill('not a web address');
  await page.getByLabel('Address for About').blur();
  await page.getByRole('button', { name: 'Show browser: on' }).click();
  await expect(page.getByText('2 pages selected · 3 screens')).toBeVisible();
  await page.getByRole('button', { name: 'Run check →' }).click();
  await expect(page.getByRole('alert')).toContainText('About: Enter a web address');
  errors.length = 0;
  await page.getByLabel('Address for About').fill(`${site.url}#about`);
  await page.getByRole('button', { name: 'Run check →' }).click();

  const shop = page.getByRole('region', { name: 'Shop', exact: true });
  await expect(shop.getByRole('listitem')).toHaveCount(2, { timeout: 60_000 });
  await expect(shop.getByRole('img', { name: 'Desktop 1440 × 900 · Chrome' })).toBeVisible({ timeout: 60_000 });
  await expect(shop.getByRole('img', { name: 'iPhone 17 (iOS) · Safari' })).toBeVisible({ timeout: 60_000 });
  const other = page.getByRole('region', { name: 'About', exact: true });
  // 390px is exactly an iPhone 14, so that is the device used.
  await expect(other.getByRole('img', { name: 'iPhone 14 (iOS) · Safari' })).toBeVisible({ timeout: 60_000 });
  await expect(other).toContainText('Full comparison with “Mobile - About”');
  expect(app.asked.every(([, headless]) => headless)).toBe(true);

  const [zipped] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download all (grouped ZIP)' }).click()]);
  const files = entries(readFileSync(await zipped.path()));
  expect(files.map((f) => f.name)).toEqual(
    expect.arrayContaining(['Shop/Desktop/Desktop 1440 × 900 - Chrome/site.png', 'Shop/iPhone/iPhone 17 (iOS) - Safari/report.html', 'Designs/About/Mobile - About.png']),
  );
  const summary = files.find((f) => f.name === 'summary.csv')!.data().toString();
  expect(summary).toContain('Page,Group,Screen');
  const report = files.find((f) => f.name === 'overall-report.html')!.data().toString();
  for (const expected of ['Page check', '2 pages', '>Shop <span>', '>About <span>', `${site.url}#about`]) expect(report, expected).toContain(expected);

  await view(page, 'Results');
  await expect(page.getByRole('list', { name: 'Results' }).getByRole('listitem')).toContainText(/Shop, About|About, Shop/);
  // The addresses are kept for next time.
  await page.goto(app.url);
  await expect(page.getByLabel('Address for About')).toHaveValue(`${site.url}#about`);
  await expect(page.getByLabel('Select About')).toBeChecked();
  expect(errors).toEqual([]);
});

test('checks chosen screens on every selected page', async ({ page, app, site }) => {
  const response = await page.request.post(`${app.url}/api/pages/validate`, {
    headers: { 'x-visual-compare': '1' },
    data: { pages: [{ exportId: app.id, page: '', url: site.url }], targets: [{ id: 'desktop-1440-firefox' }, { id: 'ipad' }] },
  });
  expect(response.status(), await response.text()).toBe(200);
  const { suiteId } = await response.json();
  const suite = async () => (await page.request.get(`${app.url}/api/suite?id=${suiteId}`)).json();
  await expect.poll(async () => (await suite()).done, { timeout: 60_000 }).toBe(true);
  expect((await suite()).items.map((i: { target: { id: string }; frameName: string }) => [i.target.id, i.frameName])).toEqual([
    ['desktop-1440-firefox', 'Desktop'], ['ipad', 'Desktop'],
  ]);
});

test('names pages from their frames, one for each kind of device', () => {
  expect(pageName('Desktop Wireframe - Homepage')).toBe('Homepage');
  expect(pageName('Mobile - Homepage 390px')).toBe('Homepage');
  expect(pageName('iPad / Pricing')).toBe('Pricing');
  const one = groupPages({ name: 'Home', frames: [{ id: 'a', name: 'Desktop', width: 1440 }, { id: 'b', name: 'iPhone 14 - 1', width: 390 }] });
  expect(one.map((p) => p.frames)).toEqual([['a', 'b']]);
  const many = groupPages({
    name: 'Site',
    frames: [
      { id: '1', name: 'Home - Desktop', width: 1440 }, { id: '2', name: 'Home - Mobile', width: 390 },
      { id: '3', name: 'About - Desktop', width: 1440 }, { id: '4', name: 'About - Mobile', width: 390 },
      { id: '5', name: 'tablet shot', width: 768, picture: true, group: 'about' },
    ],
    urls: { home: 'https://example.com/' },
  });
  expect(many.map((p) => [p.name, p.url, p.frames])).toEqual([
    ['Home', 'https://example.com/', ['1', '2']], ['About', '', ['3', '4', '5']],
  ]);
});

test('reads the screen width of a design picture', () => {
  expect([pictureWidth(2880, 'desktop'), pictureWidth(1440, 'desktop'), pictureWidth(768, 'tablet'), pictureWidth(1170, 'mobile'), pictureWidth(1080, 'mobile'), pictureWidth(2160, 'tablet', 'x.png')]).toEqual([1440, 1440, 768, 390, 360, 1080]);
  for (const [pixels, device] of [[1440, 'mobile'], [1920, 'mobile'], [2880, 'tablet'], [390, 'desktop']] as const) {
    expect(() => pictureWidth(pixels, device), `${pixels} ${device}`).toThrow(/not a .* size/);
  }
});

test('adds a Figma frame from another export to a page without asking Figma again', async ({ page, app }) => {
  const store = createExportStore(app.folder);
  const link = store.save(
    { name: 'Tablet home', fileName: 'Shop', fileKey: 'AbC', nodeId: '3:1', images: {}, warnings: [], frames: [{ id: '3:1', name: 'Tablet', document: frame('3:1', 'Tablet', 768, 1024) }] },
    'api',
  );
  store.saveDesign(link, '3:1', picture('tablet.png', 768, 1024).buffer);
  await openDesigns(page, app.url, 'Shop');
  await page.getByText('Add the tablet or iPad frame from Figma (full check)').click();
  await page.getByLabel('Figma link for Tablet / iPad').fill('https://www.figma.com/design/AbC/Shop?node-id=3-1');
  await page.getByRole('button', { name: 'Add frame' }).click();
  await expect(slot(page, 'Tablet / iPad')).toContainText('added by link');
  await expect(slot(page, 'Tablet / iPad')).toContainText('Full check');
  expect(store.load(app.id, '3:1').spec.texts).toHaveLength(2);

  await slot(page, 'Tablet / iPad').getByRole('button', { name: 'Remove frame' }).click();
  await expect(slot(page, 'Tablet / iPad')).toContainText('Not added');
  expect(store.summary(link).frames[0].design).toBeDefined();
});

test('approving or rejecting what differs from Figma is kept in references/ and counted on the screen', async ({ page, app, site }) => {
  site.faults = { overflow: true, broken: true };
  const headers = { 'x-visual-compare': '1' };
  const started = await (await page.request.post(`${app.url}/api/pages/validate`, { headers, data: { pages: [{ exportId: app.id, page: '', url: site.url }], targets: [{ id: 'ipad' }] } })).json();
  const suite = async () => (await page.request.get(`${app.url}/api/suite?id=${started.suiteId}`)).json();
  await expect.poll(async () => (await suite()).done, { timeout: 60_000 }).toBe(true);
  const [item] = (await suite()).items;
  const post = (data: object) => page.request.post(`${app.url}/api/review`, { headers, data: { id: item.runId, ...data } });
  expect(item.review.state).toBe('pending');
  expect((await post({ decision: 'maybe' })).status()).toBe(400);

  const rejected = await (await post({ decision: 'rejected', by: 'sam', note: 'Heading is the wrong blue' })).json();
  expect([rejected.state, rejected.by, rejected.note]).toEqual(['rejected', 'sam', 'Heading is the wrong blue']);
  expect((await suite()).items[0].verdict).not.toBe('passed');

  expect((await (await post({ decision: 'approved' })).json()).state).toBe('approved');
  expect((await suite()).items[0].verdict).toBe('passed');
  const references = path.join(path.dirname(app.folder), 'references');
  const saved = JSON.parse(readFileSync(path.join(references, 'approvals.json'), 'utf8'));
  expect(Object.values(saved.screens)).toHaveLength(1);
  expect((Object.values(saved.screens)[0] as { export: string; decision: string }).export).toBe(app.id);
  expect(existsSync(path.join(references, 'designs', app.id))).toBe(true);

  expect((await (await post({ clear: true })).json()).state).toBe('pending');
  expect(Object.keys(JSON.parse(readFileSync(path.join(references, 'approvals.json'), 'utf8')).screens)).toHaveLength(0);
});
