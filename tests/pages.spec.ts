/** One page, several designs: imports that join, combining, and no doubled screenshots. */
import { expect, test as base, type Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { FigmaNode } from '../lib/baseline.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { matchName } from '../lib/pages.ts';
import { headlessLauncher } from './support/headless.ts';
import { closePanel, openDesigns, openImport, view } from './support/ui.ts';

const frame = (id: string, name: string, width: number, words = 'Welcome'): FigmaNode => ({
  id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width, height: 800 },
  children: [{ id: `${id}1`, name: words, type: 'TEXT', characters: words, absoluteBoundingBox: { x: 20, y: 20, width: 200, height: 24 }, style: { fontFamily: 'Arial', fontSize: 16 } }],
});
const picture = (width: number, height = 800) => {
  const png = new PNG({ width, height });
  png.data.fill(255);
  return PNG.sync.write(png);
};
const upload = (name: string, width: number) => ({ name, mimeType: 'image/png', buffer: picture(width) });

/** A Figma file holding a few separately linked frames. */
const NODES: Record<string, FigmaNode> = {
  '1:1': frame('1:1', 'Desktop Wireframe - Home', 1440),
  '2:2': frame('2:2', 'Mobile Wireframe - Home', 390),
  '3:3': frame('3:3', 'Mobile - Home', 375),
};

type World = { app: { url: string; folder: string; words: Record<string, string>; asked: string[]; opened: string[] } };
const test = base.extend<World>({
  app: async ({}, use, testInfo) => {
    const folder = testInfo.outputPath('exports');
    const world = { url: '', folder, words: {} as Record<string, string>, asked: [] as string[], opened: [] as string[] };
    const fetch_ = (async (input: string) => {
      const address = new URL(input);
      if (address.pathname.endsWith('/images')) return Response.json({ meta: { images: {} } });
      const id = address.searchParams.get('ids')!;
      world.asked.push(id);
      const node = world.words[id] ? frame(id, NODES[id].name, NODES[id].absoluteBoundingBox!.width, world.words[id]) : NODES[id];
      return Response.json({ name: 'Shop', nodes: { [id]: { document: node } } });
    }) as typeof fetch;
    const app = createApp({
      exportDir: folder, fetch: fetch_, figmaToken: 'token', launch: headlessLauncher(), reveal: (opened) => void world.opened.push(opened),
    });
    world.url = await app.listen(0);
    await use(world);
    await app.close();
  },
});

const headers = { 'x-visual-compare': '1' };
const link = (node: string, file = 'AbC') => `https://www.figma.com/design/${file}/Shop?node-id=${node.replace(':', '-')}`;
async function importLink(page: Page, app: World['app'], node: string, extra: object = {}, file = 'AbC') {
  const started = await (await page.request.post(`${app.url}/api/export`, { headers, data: { link: link(node, file), ...extra } })).json();
  if (!started.jobId) return started.export;
  let job: { status: string; export: Record<string, any> } | undefined;
  await expect.poll(async () => (job = await (await page.request.get(`${app.url}/api/export/job?id=${started.jobId}`)).json()).status).toBe('done');
  return job!.export;
}
const folders = (app: World['app']) => readdirSync(app.folder).filter((name) => !name.startsWith('.')).sort();
const pages = async (page: Page, app: World['app']) =>
  (await (await page.request.get(`${app.url}/api/pages`)).json()).map((p: { name: string; designs: { device: string; width: number; ready: boolean }[] }) => [
    p.name, p.designs.map((d) => `${d.device} ${d.width}${d.ready ? ' ready' : ''}`),
  ]);

test('a mobile frame imported on its own joins the desktop page of the same name', async ({ page, app }) => {
  const first = await importLink(page, app, '1:1');
  const second = await importLink(page, app, '2:2');
  expect(second).toMatchObject({ id: first.id, joined: 'Home', added: '2:2' });
  expect(folders(app)).toEqual(['Desktop Wireframe - Home']);
  expect(await pages(page, app)).toEqual([['Home', ['desktop 1440', 'mobile 390']]]);
  // The mobile design has its own JSON, in a folder named for its device.
  const mobile = path.join(app.folder, first.id, 'Added', 'Mobile', 'Mobile Wireframe - Home');
  for (const file of ['layers.json', 'content.json', 'styles.json', 'images.json', 'layout.json']) expect(existsSync(path.join(mobile, file)), file).toBe(true);

  // Fresh data for that link updates it where it is.
  app.words['2:2'] = 'Hello again';
  await importLink(page, app, '2:2', { refresh: true });
  expect(folders(app)).toEqual(['Desktop Wireframe - Home']);
  expect(readFileSync(path.join(mobile, 'content.json'), 'utf8')).toContain('Hello again');
  // And so does the desktop link, keeping the mobile design.
  await importLink(page, app, '1:1', { refresh: true });
  expect(await pages(page, app)).toEqual([['Home', ['desktop 1440', 'mobile 390']]]);
});

test('does not join a page that already has that device, or one from another file', async ({ page, app }) => {
  await importLink(page, app, '1:1');
  await importLink(page, app, '2:2');
  expect((await importLink(page, app, '3:3')).joined).toBeUndefined();
  expect((await importLink(page, app, '2:2', {}, 'Other')).joined).toBeUndefined();
  expect(folders(app)).toHaveLength(3);
});

test('a screenshot of a width the Figma data has becomes that frame’s image', async ({ page, app }) => {
  const { id } = await importLink(page, app, '1:1');
  await importLink(page, app, '2:2');
  const put = (width: number, name: string) =>
    page.request.put(`${app.url}/api/design/extra?export=${encodeURIComponent(id)}&page=&device=mobile&name=${name}`, {
      headers: { ...headers, 'content-type': 'image/png' }, data: picture(width),
    });
  expect(await (await put(780, 'phone.png')).json()).toMatchObject({ frameId: '2:2' });
  expect(await pages(page, app)).toEqual([['Home', ['desktop 1440', 'mobile 390 ready']]]);
});

test('a Figma frame added later takes over the screenshot of its width', async ({ page, app }) => {
  const { id } = await importLink(page, app, '1:1');
  const store = createExportStore(app.folder);
  store.addPicture(id, 'phone', 390, picture(780), '');
  await importLink(page, app, '2:2');
  expect(await pages(page, app)).toEqual([['Home', ['desktop 1440', 'mobile 390 ready']]]);
  const frames = store.summary(id).frames;
  expect(frames.map((f) => [f.id, Boolean(f.picture), f.design?.scale])).toEqual([['1:1', false, undefined], ['2:2', false, 2]]);
  expect(existsSync(path.join(app.folder, id, 'Screenshots', 'phone'))).toBe(false);
});

/** Two folders for one page, as separate imports used to leave them. */
function twoFolders(folder: string) {
  const store = createExportStore(folder);
  const save = (node: FigmaNode) =>
    store.save({ name: node.name, fileName: 'Shop', fileKey: 'AbC', nodeId: node.id, images: {}, warnings: [], frames: [{ id: node.id, name: node.name, document: node }] }, 'api');
  const desktop = save(NODES['1:1']);
  const mobile = save(NODES['2:2']);
  store.saveDesign(desktop, '1:1', picture(1440));
  store.saveDesign(mobile, '2:2', picture(390));
  store.setUrl(mobile, '', 'https://example.com/');
  return { store, desktop, mobile };
}

test('in the browser: combine two listings of one page, keeping JSON, images and address', async ({ page, app }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { store, desktop, mobile } = twoFolders(app.folder);
  await page.goto(app.url);
  const rows = page.getByRole('list', { name: 'Pages' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Combine Home' })).toContainText('listed 2 times');
  await page.getByRole('button', { name: 'Combine into one page' }).click();

  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Combine Home' })).toHaveCount(0);
  await expect(page.getByLabel('Address for Home')).toHaveValue('https://example.com/');
  for (const device of ['Desktop', 'Mobile']) await expect(page.getByRole('button', { name: `Clear ${device} design of Home` })).toBeVisible();
  expect(folders(app)).toEqual([desktop]);
  expect(store.load(desktop, '2:2')).toMatchObject({ spec: { texts: [{ text: 'Welcome' }] }, frame: { added: true } });
  expect(store.load(desktop, '2:2').design).toBeDefined();
  // Copies of both folders are kept.
  expect(readdirSync(path.join(app.folder, '.combined')).map((name) => name.split(' ').slice(1).join(' ')).sort()).toEqual([desktop, mobile].sort());
  expect(errors).toEqual([]);
});

test('in the browser: move a differently named page into another', async ({ page, app }) => {
  twoFolders(app.folder);
  const store = createExportStore(app.folder);
  const other = store.save(
    { name: 'Landing', fileName: 'Else', nodeId: '9:9', images: {}, warnings: [], frames: [{ id: '9:9', name: 'Landing', document: frame('9:9', 'Landing', 768) }] },
    'api',
  );
  await openDesigns(page, app.url, 'Landing');
  await page.getByText('These designs belong to another page').click();
  await page.getByLabel('Page to move into').selectOption({ label: 'Home (Desktop Wireframe - Home)' });
  await page.getByRole('button', { name: 'Move into that page' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(2);
  expect(folders(app)).not.toContain(other);
  expect(store.load('Desktop Wireframe - Home', '9:9').spec.texts).toHaveLength(1);
});

test('in the browser: an import says which page it joined', async ({ page, app }) => {
  await importLink(page, app, '1:1');
  await page.goto(app.url);
  await openImport(page);
  await page.getByLabel('Figma link').fill(link('2:2'));
  await page.getByRole('button', { name: 'Export JSON' }).click();
  await expect(page.getByRole('status')).toContainText('Added to your page “Home”');
  await page.getByRole('button', { name: 'Add the design images' }).click();
  await page.getByLabel('Design image for Mobile Wireframe - Home').setInputFiles(upload('m.png', 390));
  await expect(page.getByRole('region', { name: 'Mobile design' })).toContainText('Full check');
  await closePanel(page);
  await expect(page.getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(1);
});

test('refuses to combine a page with itself or an unknown page', async ({ page, app }) => {
  const { desktop, mobile } = twoFolders(app.folder);
  const combine = (from: string, key = '') =>
    page.request.post(`${app.url}/api/pages/combine`, { headers, data: { into: { exportId: desktop, page: '' }, from: [{ exportId: from, page: key }] } });
  expect((await combine(desktop)).status()).toBe(400);
  expect((await combine(mobile, 'nope')).status()).toBe(404);
  expect((await combine('../..')).status()).toBe(404);
  expect(folders(app)).toHaveLength(2);
});

/** A page with a design for each viewport, each holding its own button component. */
function threeViewports(folder: string) {
  const store = createExportStore(folder);
  const design = (id: string, name: string, width: number, breakpoint: string, words: string): FigmaNode => ({
    id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width, height: 600 },
    children: [{
      id: `${id}b`, name: 'Button', type: 'INSTANCE', absoluteBoundingBox: { x: 20, y: 20, width: 160, height: 40 },
      componentProperties: { Breakpoint: { type: 'VARIANT', value: breakpoint } },
      fills: [{ type: 'SOLID', color: { r: 0, g: 0.25, b: 0.85, a: 1 } }],
      children: [{ id: `${id}t`, name: words, type: 'TEXT', characters: words, absoluteBoundingBox: { x: 30, y: 28, width: 140, height: 24 }, style: { fontFamily: 'Arial', fontSize: 16 } }],
    }],
  });
  const frames = [
    design('1:1', 'Desktop - Home', 1440, 'Desktop', 'Desktop button'),
    design('2:2', 'Tablet - Home', 834, 'Tablet', 'Tablet button'),
    design('3:3', 'Mobile - Home', 390, 'Mobile', 'Mobile button'),
  ];
  const id = store.save({ name: 'Home', fileName: 'Shop', nodeId: '0:1', images: {}, warnings: [], frames: frames.map((f) => ({ id: f.id, name: f.name, document: f })) }, 'api');
  for (const f of frames) store.saveDesign(id, f.id, picture(f.absoluteBoundingBox!.width, 600));
  return { store, id };
}
const read = (...parts: string[]) => JSON.parse(readFileSync(path.join(...parts), 'utf8'));

test('says in the JSON which design belongs to each viewport', async ({ app }) => {
  const { id } = threeViewports(app.folder);
  const [listed] = read(app.folder, id, 'viewports.json').pages;
  expect(listed.page).toBe('Home');
  expect(['desktop', 'tablet', 'mobile'].map((v) => listed[v].map((d: { frame: string; width: number; source: string }) => [d.frame, d.width, d.source]))).toEqual([
    [['Desktop - Home', 1440, 'figma']], [['Tablet - Home', 834, 'figma']], [['Mobile - Home', 390, 'figma']],
  ]);
  expect(listed.mobile[0]).toMatchObject({
    checkedOn: 'iPhone 14 (iOS), Safari', image: 'Mobile - Home/design.png',
    data: expect.arrayContaining(['Mobile - Home/layers.json', 'Mobile - Home/content.json', 'Mobile - Home/components.json']),
  });
  const components = read(app.folder, id, 'Mobile - Home', 'components.json');
  expect(components.viewport).toMatchObject({ device: 'mobile', width: 390 });
  expect(components.components).toMatchObject([{ name: 'Button', variant: 'Breakpoint: Mobile', text: 'Mobile button', style: { background: '#0040d9' } }]);
  expect(read(app.folder, id, 'Mobile - Home', 'layers.json').viewport.device).toBe('mobile');
  expect(read(app.folder, id, 'index.json').frames.map((f: { device: string }) => f.device)).toEqual(['desktop', 'tablet', 'mobile']);
});

test('adds the viewport files to an export made earlier, changing nothing else', async ({}, testInfo) => {
  const folder = testInfo.outputPath('older');
  const { id } = threeViewports(folder);
  const frame = path.join(folder, id, 'Mobile - Home');
  const layers = readFileSync(path.join(frame, 'layers.json'), 'utf8');
  for (const file of ['components.json', 'design.json', 'not-used.json']) rmSync(path.join(frame, file), { force: true });
  rmSync(path.join(folder, id, 'viewports.json'));
  const older = createApp({ exportDir: folder });
  expect(existsSync(path.join(folder, id, 'viewports.json'))).toBe(true);
  expect(read(frame, 'components.json').components).toHaveLength(1);
  expect(read(frame, 'design.json')).toMatchObject({ format: 'visual-compare/design', viewport: { device: 'mobile' } });
  expect(read(frame, 'not-used.json').summary).toMatchObject({ layers: 0 });
  expect(readFileSync(path.join(frame, 'layers.json'), 'utf8')).toBe(layers);
  await older.close();
});

test('in the browser: component checks run each viewport with its own design', async ({ page, app }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  threeViewports(app.folder);
  const site = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><p>Desktop button</p>'),
  );
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  try {
    await page.goto(app.url);
    await view(page, 'Components');
    const listed = page.getByRole('region', { name: 'Components in your Figma export' });
    for (const [tab, variant] of [['Desktop (1)', 'Breakpoint: Desktop'], ['Tablet / iPad (1)', 'Breakpoint: Tablet'], ['Mobile (1)', 'Breakpoint: Mobile']]) {
      await listed.getByRole('button', { name: tab }).click();
      await expect(listed.getByRole('listitem')).toHaveCount(1);
      await expect(listed.getByRole('listitem')).toContainText(variant);
    }
    await expect(page.getByRole('group', { name: 'Mobile viewport' })).toContainText('Mobile - Home · 390pxRuns on iPhone 14 (iOS), Safari');
    await expect(page.getByRole('group', { name: 'Tablet / iPad viewport' })).toContainText('iPad');

    await page.getByLabel('Run Tablet / iPad').uncheck();
    await expect(page.getByRole('button', { name: 'Check components on 2 viewports' })).toBeVisible();
    await page.getByLabel('Run Tablet / iPad').check();
    await page.getByLabel('Page address').fill(`http://127.0.0.1:${(site.address() as { port: number }).port}/`);
    await page.getByLabel('Open browser windows while testing').uncheck();
    await page.getByRole('button', { name: 'Check components on 3 viewports' }).click();

    const card = (name: RegExp) => page.getByRole('main').getByRole('listitem').filter({ hasText: name });
    await expect(card(/Desktop 1440 × 900 · Chrome/)).toContainText('Full comparison with “Desktop - Home”', { timeout: 60_000 });
    await expect(card(/iPad Pro 11 · Safari/)).toContainText('Full comparison with “Tablet - Home”', { timeout: 60_000 });
    await expect(card(/iPhone 14 \(iOS\) · Safari/)).toContainText('Full comparison with “Mobile - Home”', { timeout: 60_000 });
    // Each viewport was judged by its own design's words.
    await card(/iPhone 14/).getByRole('button', { name: 'Open details' }).click();
    await expect(page.getByRole('region', { name: 'Figma checklist' })).toContainText('Breakpoint: Mobile');
    await page.getByRole('button', { name: '← All screens' }).click();
    await page.getByRole('button', { name: 'Back to components' }).click();
    await expect(page.getByRole('heading', { name: 'Components', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    site.closeAllConnections();
    site.close();
  }
});

test('a component check leaves out screenshots and viewports not chosen', async ({ page, app }) => {
  const { store, id } = threeViewports(app.folder);
  const run = (viewports: string[]) =>
    page.request.post(`${app.url}/api/pages/validate`, {
      headers, data: { pages: [{ exportId: id, page: '', url: 'http://127.0.0.1:1/' }], components: true, viewports },
    });
  expect((await run(['watch'])).status()).toBe(400);
  const { suiteId } = await (await run(['mobile'])).json();
  const suite = await (await page.request.get(`${app.url}/api/suite?id=${suiteId}`)).json();
  expect(suite.items.map((i: { frameName: string }) => i.frameName)).toEqual(['Mobile - Home']);
  expect(suite.settings.areas).not.toContain('health');
  expect(store.components(id, '').mobile).toHaveLength(1);
});

/** Drags files from the computer onto something, as a browser reports it. */
async function dragFiles(page: Page, target: ReturnType<Page['locator']>, files: { name: string; type?: string; data: Buffer }[]) {
  const transfer = await page.evaluateHandle(
    (files) => {
      const transfer = new DataTransfer();
      for (const f of files) transfer.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      return transfer;
    },
    files.map((f) => ({ name: f.name, type: f.type ?? 'image/png', data: f.data.toString('base64') })),
  );
  for (const type of ['dragenter', 'dragover', 'drop']) await target.dispatchEvent(type, { dataTransfer: transfer });
}

for (const engine of ['chromium', 'webkit'] as const) {
  test(`drag and drop works on every design area in ${engine}`, async ({ playwright, app }) => {
    const store = createExportStore(app.folder);
    const document = frame('1:1', 'Desktop Wireframe - About', 1440);
    const id = store.save({ name: 'About', fileName: 'Shop', nodeId: '1:1', images: {}, warnings: [], frames: [{ id: '1:1', name: document.name, document }] }, 'api');
    const browser = await playwright[engine].launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await openDesigns(page, app.url, 'About');
      const desktop = page.getByRole('region', { name: 'Desktop design' });
      const mobile = page.getByRole('region', { name: 'Mobile design' });
      const status = page.getByRole('status');

      // Onto a Figma frame still waiting for its image: the card, its text or its button.
      await dragFiles(page, desktop.getByText('No image'), [{ name: 'about.png', data: picture(1440) }]);
      await expect(desktop).toContainText('Full check');
      // Onto a design that has an image: it is replaced.
      await dragFiles(page, desktop.getByRole('img'), [{ name: 'new.png', data: picture(2880, 1600) }]);
      await expect(desktop).toContainText('2880 × 1600 pixels, 2x');
      await dragFiles(page, desktop.getByRole('button', { name: 'Clear image' }), [{ name: 'wrong.png', data: picture(500) }]);
      await expect(page.getByRole('alert')).toContainText('1440 × 800');
      // Onto the heading of a slot, outside its dashed box.
      await dragFiles(page, mobile.getByRole('heading', { name: 'Mobile' }), [{ name: 'phone.png', data: picture(390) }]);
      await expect(status).toContainText('Added as the mobile design');
      // Several at once, onto the dashed box.
      const tablet = page.getByRole('region', { name: 'Tablet / iPad design' });
      await dragFiles(page, tablet.getByText(/Drop the tablet/), [{ name: 'a.png', data: picture(768) }, { name: 'b.png', data: picture(834) }]);
      await expect(tablet.getByRole('listitem')).toHaveCount(2);

      await dragFiles(page, mobile, [{ name: 'photo.jpg', type: 'image/jpeg', data: Buffer.from('x') }]);
      await expect(page.getByRole('alert')).toContainText('Choose PNG images');
      await dragFiles(page, mobile, []);
      await expect(page.getByRole('alert')).toContainText('That was not a file');
      await dragFiles(page, page.getByRole('dialog').getByText('Add one design for each device'), [{ name: 'x.png', data: picture(390) }]);
      await expect(page.getByRole('alert')).toContainText('Drop the picture on a Desktop, Tablet or Mobile box');
      await closePanel(page);

      // The page table: a cell, and the button on top of its picture.
      // Opening the designs loads the page again, so the picture must have arrived first.
      const saved = page.waitForResponse((response) => response.request().method() === 'PUT');
      await dragFiles(page, page.getByRole('button', { name: 'Clear Desktop design of About' }), [{ name: 'again.png', data: picture(1440, 900) }]);
      await saved;
      await openDesigns(page, app.url, 'About');
      await expect(desktop).toContainText('1440 × 900 pixels, 1x');
      expect(store.summary(id).frames.filter((f) => f.picture)).toHaveLength(3);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}

test('treats names that differ only in words like “page” as one page', () => {
  expect(['About Us', 'About us page', 'about-us', 'About Us Page'].map(matchName)).toEqual(Array(4).fill('aboutus'));
  expect(['Home', 'Home page', 'Homepage'].map(matchName)).toEqual(Array(3).fill('home'));
  expect(matchName('Pricing')).not.toBe(matchName('About'));
  expect(matchName('Page')).toBe('page');
});

/** Separate folders as left by importing each link before names were matched. */
function separate(folder: string, frames: [id: string, name: string, width: number][], fileKey = 'AbC') {
  const store = createExportStore(folder);
  return frames.map(([id, name, width]) => {
    const document = frame(id, name, width);
    const saved = store.save({ name, fileName: 'Shop', fileKey, nodeId: id, images: {}, warnings: [], frames: [{ id, name, document }] }, 'api');
    store.saveDesign(saved, id, picture(width));
    return saved;
  });
}

test('in the browser: pages that are plainly one are combined when the app starts', async ({ page }, testInfo) => {
  const folder = testInfo.outputPath('older');
  separate(folder, [['1:1', 'Desktop Wireframe - About us page', 1440], ['2:2', 'Mobile Wireframe - About Us', 320]]);
  // Two desktop designs of one name are left for the person to decide about.
  separate(folder, [['3:3', 'Desktop - Pricing', 1440], ['4:4', 'Desktop - Pricing page', 1920]]);
  const app = createApp({ exportDir: folder });
  try {
    await page.goto(await app.listen(0));
    await expect(page.getByRole('region', { name: 'Combined automatically' })).toContainText('“About Us” was added to “About us page” (mobile)');
    await expect(page.getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(3);
    for (const device of ['Desktop', 'Mobile']) await expect(page.getByRole('button', { name: `Clear ${device} design of About us page` })).toBeVisible();
    await expect(page.getByText(/“Pricing.*look like one page|“Pricing” is listed 2 times/)).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Combined automatically' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('in the browser: any two pages can be combined from their row', async ({ page, app }) => {
  separate(app.folder, [['1:1', 'Desktop - Careers', 1440]]);
  separate(app.folder, [['2:2', 'Mobile - Jobs', 390]], 'Other');
  await page.goto(app.url);
  const rows = page.getByRole('list', { name: 'Pages' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  const picker = page.getByLabel('Combine Jobs with another page');
  page.once('dialog', (dialog) => dialog.dismiss());
  await picker.selectOption({ label: 'Careers (Desktop - Careers)' });
  await expect(rows).toHaveCount(2);
  page.once('dialog', (dialog) => dialog.accept());
  await picker.selectOption({ label: 'Careers (Desktop - Careers)' });
  await expect(rows).toHaveCount(1);
  for (const device of ['Desktop', 'Mobile']) await expect(page.getByRole('button', { name: `Clear ${device} design of Careers` })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /with another page/ })).toHaveCount(0);
});

test('in the browser: remove a page, and bring it back', async ({ page, app }) => {
  const [careers] = separate(app.folder, [['1:1', 'Desktop - Careers', 1440]]);
  separate(app.folder, [['2:2', 'Mobile - Pricing', 390]]);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(app.url);
  const rows = page.getByRole('list', { name: 'Pages' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Remove Careers' }).click();
  await expect(rows).toHaveCount(2);

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Remove Careers' }).click();
  await expect(rows).toHaveCount(1);
  expect(folders(app)).toEqual(['Mobile - Pricing']);
  expect(readdirSync(path.join(app.folder, '.removed'))).toHaveLength(1);

  await page.getByRole('region', { name: 'Page removed' }).getByRole('button', { name: 'Undo' }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Clear Desktop design of Careers' })).toBeVisible();
  expect(createExportStore(app.folder).load(careers, '1:1').design).toBeDefined();
  expect(errors).toEqual([]);
});

test('removes only the chosen page of an export that holds several', async ({ page, app }) => {
  const store = createExportStore(app.folder);
  const frames = [['1:1', 'About - Desktop'], ['2:2', 'Careers - Desktop']].map(([id, name]) => ({ id, name, document: frame(id, name, 1440) }));
  const id = store.save({ name: 'Site', fileName: 'Site', nodeId: '0:1', images: {}, warnings: [], frames }, 'api');
  const remove = async (key: string) => page.request.delete(`${app.url}/api/pages?export=${id}&page=${key}`, { headers });
  store.setUrl(id, 'about', 'https://example.com/about');
  const response = await remove('careers');
  expect((await response.json()).pages.map((p: { url: string }) => p.url)).toEqual(['https://example.com/about']);
  expect(store.summary(id).frames.map((f) => f.name)).toEqual(['About - Desktop']);
  expect((await remove('careers')).status()).toBe(404);
  const restore = (removed: string) => page.request.post(`${app.url}/api/pages/restore`, { headers, data: { removed } });
  expect((await restore('../..')).status()).toBe(404);
  expect((await restore((await response.json()).removed)).status()).toBe(200);
  expect(store.summary(id).frames).toHaveLength(2);
});

test('in the browser: see where the JSON is, view it, replace it, delete a design and undo', async ({ page, app }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { id } = await importLink(page, app, '1:1');
  await importLink(page, app, '2:2');
  await page.goto(app.url);
  await expect(page.getByRole('list', { name: 'Pages' })).toContainText(`exports/${id}`);
  await page.getByRole('button', { name: 'Files of Home' }).click();
  const panel = page.getByRole('dialog', { name: 'Files: Home' });
  await expect(panel).toContainText(path.join(app.folder, id, 'Added', 'Mobile', 'Mobile Wireframe - Home'));
  const mobile = panel.getByRole('region', { name: 'Mobile files: Mobile Wireframe - Home' });
  await mobile.getByRole('button', { name: /^Open .*content\.json$/ }).click();
  await expect(panel.getByLabel('Contents of content.json')).toContainText('Welcome');
  await panel.getByRole('button', { name: '← All files' }).click();
  await mobile.getByRole('button', { name: 'Open folder' }).click();
  await expect(page.getByRole('status')).toContainText('folder was opened');
  expect(app.opened).toEqual([path.join(app.folder, id, 'Added', 'Mobile', 'Mobile Wireframe - Home')]);

  // Asking Figma again brings its current wording.
  app.words['2:2'] = 'Fresh words';
  await mobile.getByRole('button', { name: 'Update from Figma' }).click();
  await expect(page.getByRole('status')).toContainText('updated from Figma');
  const content = () => readFileSync(path.join(app.folder, id, 'Added', 'Mobile', 'Mobile Wireframe - Home', 'content.json'), 'utf8');
  expect(content()).toContain('Fresh words');

  const edited = { document: frame('2:2', 'Mobile Wireframe - Home', 390, 'Edited by hand') };
  await mobile.getByLabel('New layers.json for Mobile Wireframe - Home').setInputFiles({ name: 'layers.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(edited)) });
  await expect(page.getByRole('status')).toContainText('Updated the JSON');
  expect(content()).toContain('Edited by hand');
  await mobile.getByLabel('New layers.json for Mobile Wireframe - Home').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.getByRole('alert')).toContainText('not a layers.json');

  page.once('dialog', (dialog) => dialog.accept());
  await panel.getByRole('region', { name: /^Desktop files/ }).getByRole('button', { name: 'Delete design' }).click();
  await expect(panel.getByRole('region', { name: /^Desktop files/ })).toHaveCount(0);
  expect(existsSync(path.join(app.folder, id, 'layers.json'))).toBe(false);
  expect(content()).toContain('Edited by hand');
  await panel.getByRole('button', { name: 'Undo' }).click();
  await expect(panel.getByRole('region', { name: /^Desktop files/ })).toBeVisible();
  expect(existsSync(path.join(app.folder, id, 'layers.json'))).toBe(true);
  expect(errors).toEqual([]);
});

test('only files of an export can be read, and a deleted link can be imported again', async ({ page, app }) => {
  const { id } = await importLink(page, app, '1:1');
  await importLink(page, app, '2:2');
  const get = (file: string) => page.request.get(`${app.url}/api/export/file?id=${encodeURIComponent(id)}&path=${encodeURIComponent(file)}`);
  expect((await get('content.json')).headers()['content-type']).toContain('application/json');
  for (const outside of ['../../package.json', '/etc/hosts', 'nothing.json']) expect((await get(outside)).status(), outside).toBe(404);
  await page.request.delete(`${app.url}/api/export/design?id=${encodeURIComponent(id)}&frame=1:1`, { headers });
  const again = await importLink(page, app, '1:1');
  expect(again.id).toBe(id);
  expect(await pages(page, app)).toEqual([['Home', ['desktop 1440', 'mobile 390']]]);
});

test('imports the other states of a page’s components, and keeps them with the page', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const button = (id: string, name: string, extra: Partial<FigmaNode> = {}): FigmaNode => ({
    id, name, type: 'COMPONENT', absoluteBoundingBox: { x: 0, y: 0, width: 160, height: 40 },
    fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: id === '7:2' ? 1 : 0, a: 1 } }], ...extra,
  });
  const page_: FigmaNode = {
    id: '6:1', name: 'Home', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 800 },
    children: [{ ...button('6:2', 'Button'), type: 'INSTANCE', componentId: '7:1', componentProperties: { State: { type: 'VARIANT', value: 'Default' } } }],
  };
  const set: FigmaNode = { ...button('7:0', 'Button'), type: 'COMPONENT_SET', children: [button('7:1', 'State=Default'), button('7:2', 'State=Pressed')] };
  const asked: string[] = [];
  const fetch_ = (async (input: string) => {
    const address = new URL(input);
    if (address.pathname.endsWith('/images')) return Response.json({ meta: { images: {} } });
    const id = address.searchParams.get('ids')!;
    asked.push(id);
    const components = { '7:1': { componentSetId: '7:0', remote: false }, '8:1': { componentSetId: '8:0', remote: true } };
    return Response.json({ name: 'Shop', nodes: { [id]: id === '7:0' ? { document: set } : { document: page_, components } } });
  }) as typeof fetch;
  const app = createApp({ exportDir: folder, fetch: fetch_, figmaToken: 'token' });
  try {
    app.service.startExport({ link: 'https://www.figma.com/design/AbC/Shop?node-id=6-1' });
    await app.service.idle();
    expect(asked).toEqual(['6:1', '7:0', '6:1']); // the last is the design image
    const store = createExportStore(folder);
    expect(store.load('Home', '6:1').spec.components[0].pressed).toMatchObject({ background: [0, 0, 255, 1] });
    expect(existsSync(path.join(folder, 'Home', 'variants.json'))).toBe(true);
  } finally {
    await app.close();
  }
});

test('reads the other states of components that come from a shared library, by itself', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const box = { x: 0, y: 0, width: 160, height: 40 };
  const paint = (blue: number) => [{ type: 'SOLID', color: { r: 0, g: 0, b: blue, a: 1 } }];
  const home: FigmaNode = {
    id: '6:1', name: 'Home', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 800 },
    children: [{ id: '6:2', name: 'Link', type: 'INSTANCE', componentId: 'L:1', absoluteBoundingBox: box, fills: paint(0), componentProperties: { State: { type: 'VARIANT', value: 'Default' } } }],
  };
  const library: FigmaNode = {
    id: 'L:0', name: 'Link', type: 'COMPONENT_SET', absoluteBoundingBox: box,
    children: [
      { id: 'L:1', name: 'State=Default', type: 'COMPONENT', absoluteBoundingBox: box, fills: paint(0) },
      { id: 'L:2', name: 'State=Hover', type: 'COMPONENT', absoluteBoundingBox: box, fills: paint(1) },
    ],
  };
  const asked: string[] = [];
  const fetch_ = (async (input: string) => {
    const address = new URL(input);
    asked.push(`${address.pathname}${address.search}`);
    if (address.pathname.endsWith('/images')) return Response.json({ meta: { images: {} } });
    if (address.pathname === '/v1/component_sets/KEY-L') return Response.json({ meta: { file_key: 'LIB', node_id: 'L:0' } });
    if (address.pathname === '/v1/files/LIB/nodes') return Response.json({ nodes: { 'L:0': { document: library } } });
    return Response.json({
      name: 'Shop',
      nodes: { '6:1': { document: home, components: { 'L:1': { componentSetId: 'L:0', remote: true } }, componentSets: { 'L:0': { key: 'KEY-L', name: 'Link' } } } },
    });
  }) as typeof fetch;
  const app = createApp({ exportDir: folder, fetch: fetch_, figmaToken: 'token' });
  try {
    app.service.startExport({ link: 'https://www.figma.com/design/AbC/Shop?node-id=6-1' });
    await app.service.idle();
    expect(asked.map((a) => a.split('?')[0])).toEqual([...['/v1/files/AbC/nodes', '/v1/component_sets/KEY-L', '/v1/files/LIB/nodes', '/v1/files/AbC/images'].slice(0, 3), '/v1/images/AbC']);
    const store = createExportStore(folder);
    expect(store.load('Home', '6:1').spec.components[0].hover).toMatchObject({ background: [0, 0, 255, 1] });
    expect(JSON.parse(readFileSync(path.join(folder, 'Home', 'index.json'), 'utf8')).warnings).toEqual([]);
  } finally {
    await app.close();
  }

  // When the library cannot be opened, it is said so, with Figma's reason, and the import still works.
  const refused = createApp({
    exportDir: testInfo.outputPath('refused'), figmaToken: 'token',
    fetch: (async (input: string) => {
      const address = new URL(input);
      if (address.pathname.startsWith('/v1/component_sets')) return new Response('{}', { status: 403 });
      return Response.json({ name: 'Shop', nodes: { '6:1': { document: home, components: { 'L:1': { componentSetId: 'L:0', remote: true } }, componentSets: { 'L:0': { key: 'KEY-L' } } } } });
    }) as typeof fetch,
  });
  try {
    refused.service.startExport({ link: 'https://www.figma.com/design/AbC/Shop?node-id=6-1' });
    await refused.service.idle();
    const warnings = JSON.parse(readFileSync(path.join(testInfo.outputPath('refused'), 'Home', 'index.json'), 'utf8')).warnings;
    expect(warnings).toEqual([expect.stringContaining('1 shared library component set could not be read')]);
  } finally {
    await refused.close();
  }
});

test('a whole file is split per page, with its library and what was left out', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const box = { x: 0, y: 0, width: 1440, height: 800 };
  const frame = (id: string, name: string, extra: object = {}): FigmaNode => ({ id, name, type: 'FRAME', absoluteBoundingBox: box, children: [], ...extra });
  const reply = {
    name: 'Shop',
    styles: { 'S:1': { key: 'k1', name: 'Brand/Blue', styleType: 'FILL' }, 'S:2': { key: 'k2', name: 'Unused', styleType: 'TEXT' } },
    components: { 'C:1': { key: 'c1', name: 'Button' } },
    componentSets: {},
    document: {
      id: '0:0', name: 'Document', type: 'DOCUMENT',
      children: [
        { id: '0:1', name: 'Home', type: 'CANVAS', children: [frame('1:1', 'Home', { styles: { fill: 'S:1' } }), frame('1:2', 'Hidden', { visible: false })] },
        { id: '0:2', name: 'Pricing', type: 'CANVAS', children: [frame('2:1', 'Pricing')] },
      ],
    },
  };
  const app = createApp({
    exportDir: folder, figmaToken: 'token',
    fetch: (async (input: string) => (new URL(input).pathname.endsWith('/images') ? Response.json({ meta: { images: {} } }) : Response.json(reply))) as typeof fetch,
  });
  try {
    app.service.startExport({ link: 'https://www.figma.com/design/AbC123/Shop' });
    await app.service.idle();
    const root = path.join(folder, 'Shop');
    const read = (...parts: string[]) => JSON.parse(readFileSync(path.join(root, ...parts), 'utf8'));
    const library = read('library.json');
    expect(library.summary).toMatchObject({ styles: 2, components: 1 });
    const coverage = read('coverage.json');
    expect(coverage.pages.map((p: { page: string }) => p.page)).toEqual(['Home', 'Pricing']);
    expect(coverage.pages[0].hiddenFramesSkipped).toBe(1);
    const home = read('Home', 'page.json');
    expect(home).toMatchObject({ page: 'Home', summary: { frames: 1 }, namedStyles: [{ name: 'Brand/Blue', kind: 'colour' }] });
  } finally {
    await app.close();
  }
});

test('stored data can be listed and cleared, one import at a time or all of it', async ({ page }, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const document: FigmaNode = { id: '1:1', name: 'Home', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 }, children: [] };
  for (const [name, id] of [['Home', '1:1'], ['About', '2:1']]) {
    store.save({ name, fileName: name, nodeId: id, images: {}, warnings: [], frames: [{ id, name, document: { ...document, id, name } }] }, 'api');
  }
  const app = createApp({ exportDir: folder });
  try {
    await page.goto(`${await app.listen(0)}/#storage`);
    const stored = page.getByRole('region', { name: 'Stored data' });
    await expect(stored.getByText('About', { exact: true })).toBeVisible();
    page.on('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Remove About' }).click();
    await expect(page.getByRole('status')).toContainText('A copy is kept');
    expect(app.service.storage()).toMatchObject({ exports: ['Home'], copies: 1 });
    await page.getByRole('button', { name: 'Clear everything' }).click();
    await expect(stored.getByText('No imports')).toBeVisible();
    expect(app.service.storage()).toMatchObject({ exports: [], copies: 0, typography: false });
    expect(() => app.service.clear({ what: 'export', id: '../..' })).toThrow('not there');
  } finally {
    await app.close();
  }
});

test('sign in, see the pages of a file once, and store the chosen ones', async ({ page }, testInfo) => {
  const saved: string[] = [];
  const keychain = { read: () => saved.at(-1), save: (t: string) => void saved.push(t), forget: () => void (saved.length = 0) };
  const box = { x: 0, y: 0, width: 400, height: 300 };
  const frame = (id: string, name: string): FigmaNode => ({ id, name, type: 'FRAME', absoluteBoundingBox: box, children: [] });
  const home: FigmaNode = { id: '0:1', name: 'Home', type: 'CANVAS', children: [frame('1:1', 'Home desktop')] };
  const asked: string[] = [];
  const fetch_ = (async (input: string) => {
    const address = new URL(input);
    asked.push(address.pathname + address.search);
    if (address.search === '?depth=2') {
      return Response.json({ name: 'Shop', document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [home, { id: '0:2', name: 'Empty', type: 'CANVAS', children: [] }] } });
    }
    if (address.pathname.endsWith('/nodes')) return Response.json({ name: 'Shop', nodes: { '0:1': { document: home } } });
    if (address.pathname.startsWith('/v1/images/')) return Response.json({ images: {} });
    return Response.json({ meta: { images: {} } });
  }) as typeof fetch;
  const app = createApp({ exportDir: testInfo.outputPath('exports'), keychain, fetch: fetch_ });
  try {
    await page.goto(`${await app.listen(0)}/#figma`);
    await page.getByLabel('Figma access token').fill('figd-test');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('Kept in your Mac’s Keychain')).toBeVisible();
    expect(saved).toEqual(['figd-test']);
    expect(asked).toEqual([]); // signing in costs no request

    await page.getByLabel('Figma file link').fill('https://www.figma.com/design/AbC123/Shop');
    await page.getByRole('button', { name: 'Show pages' }).click();
    await expect(page.getByLabel('Home (1 frame)')).toBeChecked();
    await expect(page.getByLabel('Empty (0 frames)')).toHaveCount(0); // a page without frames is not listed
    await page.getByRole('button', { name: 'Show pages' }).click();
    await expect(page.getByRole('status')).toContainText('Figma not asked');
    expect(asked.filter((a) => a.includes('depth=2'))).toHaveLength(1);

    await page.getByRole('button', { name: 'Export and store 1 page' }).click();
    await expect(page.getByText('Stored', { exact: true })).toBeVisible();
    expect(app.service.storage().exports).toHaveLength(1);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByLabel('Figma access token')).toBeVisible();
    expect(saved).toEqual([]);
  } finally {
    await app.close();
  }
});
