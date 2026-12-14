/** A typography guide imported from a Figma link, and the three-way check against it. */
import { expect, test as base } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { PNG } from 'pngjs';
import { readSpec, type FigmaNode } from '../lib/baseline.ts';
import { readGuide, type Guide } from '../lib/typography.ts';
import { validateSite } from '../lib/validate-site.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { headlessLauncher } from './support/headless.ts';

const test = base.extend<{ page_: { url: string; body: string } }>({
  page_: async ({}, use) => {
    const world = { url: '', body: '' };
    const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(world.body));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    world.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    await use(world);
    server.closeAllConnections();
    server.close();
  },
});
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const text = (id: string, characters: string, y: number, size: number, weight: number, line: number, style?: string): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box(20, y, 500, line), fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
  style: { fontFamily: 'Arial', fontSize: size, fontWeight: weight, lineHeightPx: line, letterSpacing: 0 },
  ...(style ? { styles: { text: style } } : {}),
});
const frame = (id: string, children: FigmaNode[]): FigmaNode => ({ id, name: 'Type', type: 'FRAME', absoluteBoundingBox: box(0, 0, 800, 600), children });
const NAMES = { a: { name: 'Desktop/H1' }, b: { name: 'Desktop/Body copy' }, c: { name: 'Desktop/Caption' }, d: { name: 'Desktop/Quote' } };
const GUIDE_FRAME = frame('9:1', [
  text('9:2', 'Heading one', 0, 40, 700, 48, 'a'),
  text('9:3', 'Body copy', 60, 16, 400, 24, 'b'),
  text('9:4', 'Body copy again', 90, 16, 400, 24, 'b'),
  text('9:5', 'An odd one out', 120, 18, 400, 24, 'b'),
  text('9:6', 'A caption', 160, 12, 400, 16, 'c'),
  { ...text('9:7', 'Hidden sample', 200, 99, 400, 99, 'd'), visible: false },
]);
const guide = (): Guide => readGuide({ name: 'Typography', fileName: 'Design system', frames: [{ document: GUIDE_FRAME, styles: NAMES }] });

test('reads the named text styles of a link, taking the commonest look of each', () => {
  expect(guide().styles).toMatchObject([
    { name: 'Desktop/Body copy', fontSize: 16, fontWeight: 400, lineHeight: 24, looks: 2, layer: { id: '9:3' } },
    { name: 'Desktop/Caption', fontSize: 12 },
    { name: 'Desktop/H1', fontFamily: 'Arial', fontSize: 40, fontWeight: 700, lineHeight: 48, looks: 1 },
  ]);
  expect(() => readGuide({ name: 'x', fileName: 'x', frames: [{ document: frame('1:1', [text('1:2', 'Plain', 0, 12, 400, 16)]) }] })).toThrow('named Figma text style');
});

/** A page design whose heading is drawn smaller than the guide says, and whose body follows it. */
const PAGE = frame('1:1', [
  text('1:2', 'Welcome', 20, 36, 700, 48, 'a'),
  text('1:3', 'We deliver every day', 100, 16, 400, 24, 'b'),
  text('1:4', 'Small print', 160, 12, 400, 16),
  text('1:5', 'A quotation', 200, 22, 400, 30, 'd'),
]);
const site = (heading: number, body: number) => `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
  <style>body{margin:0;font-family:Arial}p{position:absolute;margin:0;left:20px;width:500px}</style>
  <p style="top:20px;font:700 ${heading}px/48px Arial">Welcome</p><p style="top:100px;font:400 ${body}px/24px Arial">We deliver every day</p>
  <p style="top:160px;font:400 12px/16px Arial">Small print</p><p style="top:200px;font:400 21px/30px Arial">A quotation</p>`;

const white = () => {
  const png = new PNG({ width: 800, height: 600 });
  png.data.fill(255);
  return PNG.sync.write(png);
};

test('cross-checks the guide, the page design and the site', async ({ browser, page_ }) => {
  const spec = readSpec({ id: '1:1', name: 'Page', document: PAGE, styles: NAMES });
  expect(spec.texts.map((t) => t.styleName)).toEqual(['Desktop/H1', 'Desktop/Body copy', undefined, 'Desktop/Quote']);
  const run = async (heading: number, body: number, typography?: Guide) => {
    page_.body = site(heading, body);
    const options = { url: page_.url, scale: 1, viewport: { width: 800, height: 600 }, fullPage: false, areas: ['typography' as const], typography };
    return (await validateSite(browser, white(), spec, options)).checks!;
  };

  // The site follows the guide: the heading is right, although this page's design is not.
  const right = await run(40, 16, guide());
  const row = (checks: typeof right, style: string, property: string) => checks.typography!.rows.find((r) => r.style === style && r.property === property);
  expect(row(right, 'Desktop/H1', 'Font size')).toMatchObject({ guide: '40px', design: '36px', site: '40px', siteOk: true, designOk: false });
  expect(right.rows.filter((r) => !r.ok && r.element === 'Welcome')).toEqual([]);

  // The site follows the page's design instead, and gets the body wrong.
  const wrong = await run(36, 18, guide());
  expect(row(wrong, 'Desktop/H1', 'Font size')).toMatchObject({ site: '36px', siteOk: false, designOk: false });
  expect(row(wrong, 'Desktop/Body copy', 'Font size')).toMatchObject({ guide: '16px', design: '16px', site: '18px', siteOk: false, designOk: true });
  const heading = wrong.rows.find((r) => !r.ok && r.element === 'Welcome')!;
  expect(heading).toMatchObject({ property: 'Font size', expected: '40px', actual: '36px', layer: { id: '9:2', name: 'Heading one' }, file: 'Typography guide', json: 'style.fontSize' });
  expect(heading.reason).toBe('The typography guide sets font size to 40px for the style “Desktop/H1”. The site shows 36px. This page’s Figma layer uses 36px.');

  // Only a style this page uses that the guide lacks is listed. Text with no style at all,
  // and guide styles the page does not use, have nothing to do with this page.
  expect(wrong.typography!.unnamed).toMatchObject([{ text: 'A quotation', style: 'Desktop/Quote', matches: [] }]);
  expect(JSON.stringify(wrong.typography)).not.toContain('Small print');
  expect(wrong.typography).not.toHaveProperty('unused');
  // Something in Figma that the site lacks is said so, with what Figma expects.
  page_.body = '<!doctype html><body style="margin:0"><p style="position:absolute;top:20px;font:700 40px/48px Arial">Welcome</p>';
  const lacking = (await validateSite(browser, white(), spec, { url: page_.url, scale: 1, viewport: { width: 800, height: 600 }, fullPage: false, areas: ['typography'], typography: guide() })).checks!;
  expect(lacking.typography!.absent).toMatchObject([
    { text: 'We deliver every day', style: 'Desktop/Body copy', expected: 'Arial · 400 · 16px · line 24px', fromGuide: true },
    { text: 'Small print', style: undefined, fromGuide: false },
    { text: 'A quotation', style: 'Desktop/Quote', fromGuide: false },
  ]);
  expect(lacking.typography!.fonts).toMatchObject([{ font: 'Arial 400', count: 3 }]);
  // Without a guide the page's own design is the expectation, and only what is missing is reported.
  expect((await validateSite(browser, white(), spec, { url: page_.url, scale: 1, viewport: { width: 800, height: 600 }, fullPage: false, areas: ['typography'] })).checks!.typography).toMatchObject({ guide: undefined, rows: [], absent: [{ text: 'We deliver every day' }, { text: 'Small print' }, { text: 'A quotation' }] });
  const plain = await run(36, 16);
  expect(plain.typography).toBeUndefined();
  expect(plain.rows.filter((r) => !r.ok && r.element === 'Welcome')).toEqual([]);
});

test('in the browser: import a typography link, then see the cross-check', async ({ page, page_ }, testInfo) => {
  test.setTimeout(90_000);
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const id = store.save({ name: 'Shop', fileName: 'Shop', nodeId: '1:1', images: {}, warnings: [], frames: [{ id: '1:1', name: 'Shop', document: PAGE, styles: NAMES }] }, 'api');
  store.saveDesign(id, '1:1', white());
  const asked: string[] = [];
  const figma = (async (input: string | URL) => {
    asked.push(String(input));
    return Response.json({ name: 'Design system', nodes: { '9:1': { document: GUIDE_FRAME, styles: NAMES, components: {} } } });
  }) as typeof fetch;
  const app = createApp({ exportDir: folder, fetch: figma, launch: headlessLauncher() });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    const url = await app.listen(0);
    await page.goto(`${url}/#typography`);
    await page.getByLabel('Typography link in Figma').fill('https://www.figma.com/design/AbC/System?node-id=9-1');
    await page.getByLabel('Figma access token').fill('good-token');
    await page.getByRole('button', { name: 'Import guide' }).click();
    const styles = page.getByRole('region', { name: 'Text styles in the guide' });
    await expect(styles).toContainText('3 text styles from “Type”');
    await expect(styles.getByRole('row').filter({ hasText: 'Desktop/H1' })).toContainText('Arial70040px48px0px');
    expect(asked.every((address) => address.startsWith('https://api.figma.com/'))).toBe(true);
    // The JSON is written in the same files as a page's, and can be looked at.
    const files = page.getByRole('region', { name: 'Typography JSON files' });
    for (const name of ['typography.json', 'layers.json', 'design.json', 'styles.json', 'not-used.json']) await expect(files).toContainText(name);
    const layers = await (await page.request.get(`${url}/api/typography/file?name=layers.json`)).json();
    expect(layers.document.id).toBe('9:1');
    expect((await page.request.get(`${url}/api/typography/file?name=${encodeURIComponent('../../etc/hosts')}`)).status()).toBe(404);

    page_.body = site(36, 16);
    const { suiteId } = app.service.validatePages({ pages: [{ exportId: id, page: '', url: page_.url }], areas: ['typography'] });
    await app.service.idle();
    const runId = app.service.suite(suiteId).items[0].runId;
    // A new page load, as opening the address would be.
    await page.goto('about:blank');
    await page.goto(`${url}/#result=${runId}`);
    const card = page.getByRole('region', { name: 'Typography check' });
    const heading = card.getByRole('row').filter({ hasText: 'Desktop/H1' }).filter({ hasText: 'Font size' });
    await expect(heading).toContainText('40px', { timeout: 20_000 });
    await expect(heading).toContainText('Site and page design differ from guide');
    await expect(card).toContainText('Text styles on this page that the guide does not have (1)');
    await expect(card).not.toContainText('Small print');
    expect(app.service.businessReport(runId)).toContain('Typography check');

    await page.goto('about:blank');
    await page.goto(`${url}/#typography`);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Remove guide' }).click();
    await expect(styles).toHaveCount(0);
    expect(app.service.typography().guide).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('reads a link that is already exported from its saved JSON, without asking Figma', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const home = frame('1:1', [{ ...GUIDE_FRAME, id: '1:5', name: 'Styles' }]);
  store.save({ name: 'Home', fileName: 'Site', fileKey: 'AbC', nodeId: '1:1', images: {}, warnings: [], frames: [{ id: '1:1', name: 'Home', document: home, styles: NAMES }] }, 'api');
  const asked: string[] = [];
  const figma = (async (input: string | URL) => {
    asked.push(String(input));
    return new Response('{}', { status: 429, headers: { 'retry-after': '400000' } });
  }) as typeof fetch;
  const app = createApp({ exportDir: folder, fetch: figma, launch: headlessLauncher() });
  try {
    // The whole frame, and a layer inside it.
    for (const [node, name] of [['1-1', 'Type'], ['1-5', 'Styles']]) {
      const found = app.service.importTypography({ link: `https://www.figma.com/design/AbC/Site?node-id=${node}` }) as ReturnType<typeof app.service.typography>;
      expect(found.guide).toMatchObject({ name, source: { where: 'pages', id: 'Home', reused: true } });
      expect(found.guide!.styles).toHaveLength(3);
      expect(found.files!.map((f) => f.path)).toEqual(expect.arrayContaining(['typography.json', 'layers.json', 'design.json']));
    }
    expect(asked).toEqual([]);
    expect(JSON.parse(app.service.typographyFile('layers.json').toString()).document.id).toBe('1:1');
    // A file that is not in the export still needs Figma.
    expect(() => app.service.importTypography({ link: 'https://www.figma.com/design/Other/Site?node-id=1-1' })).toThrow('access token');
    // A saved reply of a whole file works without the API too.
    const reply = { name: 'Library', document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ id: '0:1', name: 'Page', type: 'CANVAS', children: [GUIDE_FRAME] }] }, styles: NAMES };
    const uploaded = app.service.importTypographyFile(reply);
    expect(uploaded.guide).toMatchObject({ source: { where: 'typography', reused: false } });
    expect(uploaded.files!.some((f) => f.path.endsWith('layers.json'))).toBe(true);
    // Kept apart from the pages.
    expect(app.service.exports().map((e: { id: string }) => e.id)).toEqual(['Home']);
    expect(asked).toEqual([]);
  } finally {
    await app.close();
  }
});

test('reads a saved curl reply, keeping it as received and taking only the linked layer', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const app = createApp({ exportDir: folder, launch: headlessLauncher() });
  const link = (node: string) => `https://www.figma.com/design/AbC/Library?node-id=${node}`;
  const instance: FigmaNode = { id: '2:2', name: 'Button', type: 'INSTANCE', componentId: 'C:1', absoluteBoundingBox: box(0, 0, 100, 40) };
  const home = { ...frame('2:1', [instance, text('2:3', 'Welcome', 60, 40, 700, 48, 'a')]), name: 'Home' };
  const set = { id: '3:1', name: 'Button', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 100, 40), children: [{ id: 'C:1', name: 'State=Hover', type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 100, 40) }] };
  const components = { 'C:1': { componentSetId: '3:1' } };
  const whole = {
    name: 'Library', styles: NAMES, components,
    document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ id: '0:1', name: 'Page', type: 'CANVAS', children: [GUIDE_FRAME, home, set] }] },
  };
  try {
    // The guide takes the one frame of the link from the whole file.
    const guide = app.service.importTypographyFile(whole, link('9-1'));
    expect(guide.guide).toMatchObject({ name: 'Type', source: { where: 'typography' } });
    expect(guide.guide!.styles).toHaveLength(3);
    expect(guide.files!.map((f) => f.path)).toEqual(expect.arrayContaining(['file.json', 'layers.json', 'design.json']));
    expect(JSON.parse(app.service.typographyFile('file.json').toString())).toEqual(whole);
    // The same link is then read without a file or the API.
    expect(app.service.importTypography({ link: link('9-1') })).toMatchObject({ guide: { source: { reused: true } } });

    // A page import of one layer: its component states come along from elsewhere in the file.
    const page = app.service.importFile(whole, link('2-1'));
    expect(page).toMatchObject({ id: 'Home' });
    const read = (name: string) => JSON.parse(readFileSync(path.join(folder, 'Home', name), 'utf8'));
    expect(read('variants.json')).toMatchObject([{ id: '3:1' }]);
    expect(read('file.json')).toEqual(whole);
    expect(read('index.json')).toMatchObject({ fileKey: 'AbC', nodeId: '2:1', source: 'file' });

    // The reply for some layers, as the nodes address gives it, updates the same page.
    const nodes = { name: 'Library', nodes: { '2:1': { document: home, styles: NAMES, components }, '3:1': { document: set } } };
    expect(app.service.importFile(nodes, link('2-1'))).toMatchObject({ id: 'Home' });
    expect(read('file.json')).toEqual(nodes);
    expect(read('variants.json')).toMatchObject([{ id: '3:1' }]);
    expect(app.service.exports()).toHaveLength(1);

    expect(() => app.service.importFile(whole, link('77-7'))).toThrow('has no layer 77-7');
  } finally {
    await app.close();
  }
});

test('imports one frame on its own, as a bare layer or a one-layer reply, and says what a wrong file held', async ({}, testInfo) => {
  const app = createApp({ exportDir: testInfo.outputPath('exports'), launch: headlessLauncher() });
  const home = { ...frame('2:1', [text('2:3', 'Welcome', 60, 40, 700, 48, 'a')]), name: 'Home' };
  try {
    expect(app.service.importFile(home)).toMatchObject({ id: 'Home' });
    expect(app.service.importFile({ name: 'Library', document: home })).toMatchObject({ id: 'Home (2)' });
    expect(() => app.service.importFile({ hello: 'world' })).toThrow('it has hello where a Figma export is expected');
  } finally {
    await app.close();
  }
});

test('other words standing in a text’s place are a wording difference that shows them, not a missing text', async ({ browser, page_ }) => {
  const design = frame('1:1', [text('1:2', 'We are trusted by enterprises', 20, 16, 400, 24), text('1:3', 'We are trusted by enterprises', 100, 16, 400, 24)]);
  page_.body = `<!doctype html><style>body{margin:0;font-family:Arial}p{position:absolute;margin:0;left:20px;width:500px;font:400 16px/24px Arial}</style>
    <p style="top:20px">We are trusted by enterprises</p><p style="top:100px">Our platforms reduce complexity</p>`;
  const spec = readSpec({ id: '1:1', name: 'Home', document: design });
  const result = await validateSite(browser, white(), spec, { url: page_.url, scale: 1, viewport: { width: 800, height: 600 }, fullPage: false, areas: ['content'] });
  const rows = result.checks!.rows.filter((r) => !r.ok);
  expect(rows).toMatchObject([{ property: 'Wording', actual: 'Our platforms reduce complexity' }]);
  expect(rows[0].reason).toContain('Figma has this text 2 times and the site 1');
});

