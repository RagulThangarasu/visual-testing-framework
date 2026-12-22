/** End to end: a Figma export checked against pages with deliberate mistakes. */
import { expect, test as base, type Browser } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PNG } from 'pngjs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { parseBaseline, readSpec, type Baseline, type FigmaNode } from '../lib/baseline.ts';
import { capturePlan } from '../lib/design.ts';
import { browserSettings } from '../lib/settings.ts';
import { validateSite } from '../lib/validate-site.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { headlessLauncher } from './support/headless.ts';
import { checkPage, closePanel, openImport, useChromeSize, view } from './support/ui.ts';

// Two small pictures to use as image fills.
const swatch = (left: string, right: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="80" height="100" fill="${left}"/><rect x="80" width="80" height="100" fill="${right}"/></svg>`)}`;

const DEFAULTS = {
  heading: 'Choose your plan',
  headingSize: 24,
  subtitle: '<p style="top:72px;font-size:14px;line-height:20px;color:#555555">Pay monthly or yearly.</p>',
  button: '#2563eb',
  buttonText: 'Start now',
  radius: 12,
  cardHeight: 200,
  buttonTop: 250,
  teamColor: '#111111',
  teamWeight: 700,
  transform: 'uppercase',
  picture: `<img src="${swatch('#d33', '#2a7')}" style="position:absolute;left:24px;top:344px;width:160px;height:100px">`,
};

const html = (change: Partial<typeof DEFAULTS> = {}) => {
  const v = { ...DEFAULTS, ...change };
  return `<!doctype html><style>body{margin:0;background:#fff;font-family:Arial}*{box-sizing:border-box}
  h1,h2,p,div.t,button{position:absolute;margin:0;left:24px;width:352px;white-space:nowrap}</style>
  <h1 style="top:24px;font-size:${v.headingSize}px;line-height:32px;color:#111111">${v.heading}</h1>
  ${v.subtitle}
  <div style="position:absolute;left:24px;top:120px;width:352px;height:${v.cardHeight}px;background:#f0f4ff;border:1px solid #c8d2ff;border-radius:${v.radius}px"></div>
  <h2 style="left:48px;top:144px;width:304px;font-size:18px;line-height:24px;font-weight:${v.teamWeight};color:${v.teamColor}">Team</h2>
  <button style="left:48px;top:${v.buttonTop}px;width:160px;height:44px;border:0;padding:0;border-radius:8px;background:${v.button};color:#fff;font:700 14px/20px Arial">${v.buttonText}</button>
  ${v.picture}
  <div class="t" style="top:470px;font-size:14px;line-height:20px;color:#111111;text-transform:${v.transform}">Read terms</div>`;
};

/** The layer tree Figma would describe for that page. The frame sits away from the canvas origin. */
function figmaDocument(): FigmaNode {
  let next = 0;
  const bounds = (x: number, y: number, width: number, height: number) => ({ x: 1000 + x, y: 2000 + y, width, height });
  const paint = (value: string) => [
    { type: 'SOLID', color: { r: parseInt(value.slice(1, 3), 16) / 255, g: parseInt(value.slice(3, 5), 16) / 255, b: parseInt(value.slice(5, 7), 16) / 255, a: 1 } },
  ];
  const text = (characters: string, box: ReturnType<typeof bounds>, size: number, weight: number, line: number, color: string, extra = {}): FigmaNode => ({
    id: `1:${++next + 10}`,
    name: characters,
    type: 'TEXT',
    characters,
    absoluteBoundingBox: box,
    fills: paint(color),
    style: { fontFamily: 'Arial', fontSize: size, fontWeight: weight, lineHeightPx: line, lineHeightUnit: 'PIXELS', letterSpacing: 0, ...extra },
  });
  return {
    id: '1:2',
    name: 'Plans',
    type: 'FRAME',
    absoluteBoundingBox: bounds(0, 0, 400, 600),
    fills: paint('#ffffff'),
    children: [
      text('Choose your plan', bounds(24, 24, 352, 32), 24, 700, 32, '#111111'),
      text('Pay monthly or yearly.', bounds(24, 72, 352, 20), 14, 400, 20, '#555555'),
      {
        id: '1:3', name: 'Card', type: 'FRAME', absoluteBoundingBox: bounds(24, 120, 352, 200),
        fills: paint('#f0f4ff'), strokes: paint('#c8d2ff'), strokeWeight: 1, cornerRadius: 12,
        children: [
          text('Team', bounds(48, 144, 304, 24), 18, 700, 24, '#111111'),
          {
            id: '1:4', name: 'Button', type: 'INSTANCE', absoluteBoundingBox: bounds(48, 250, 160, 44), fills: paint('#2563eb'), cornerRadius: 8,
            children: [text('Start now', bounds(48, 262, 160, 20), 14, 700, 20, '#ffffff')],
          },
        ],
      },
      { id: '1:5', name: 'Photo', type: 'RECTANGLE', absoluteBoundingBox: bounds(24, 344, 160, 100), fills: [{ type: 'IMAGE', imageRef: 'img1' }] },
      text('Read terms', bounds(24, 470, 352, 20), 14, 400, 20, '#111111', { textCase: 'UPPER' }),
      { ...text('Hidden draft', bounds(24, 520, 352, 20), 14, 400, 20, '#111111'), visible: false },
    ],
  };
}

async function render(browser: Browser, markup: string): Promise<Buffer> {
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 600 } });
  const page = await context.newPage();
  await page.setContent(markup);
  const png = await page.screenshot();
  await context.close();
  return png;
}

type World = { baseline: Baseline; site: { url: string; change: Partial<typeof DEFAULTS> } };

const test = base.extend<World>({
  baseline: async ({ browser }, use) => {
    const png = (await render(browser, html())).toString('base64');
    await use({
      format: 'visual-compare/baseline', version: 1, source: 'plugin', exportedAt: '2026-01-01T00:00:00Z', fileName: 'Shop',
      frames: [{ id: '1:2', name: 'Plans', png, document: figmaDocument() }],
    });
  },
  site: async ({}, use) => {
    const site = { url: '', change: {} as Partial<typeof DEFAULTS> };
    const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html(site.change)));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    await use(site);
    server.closeAllConnections();
    server.close();
  },
});

function check(browser: Browser, baseline: Baseline, url: string, more: Partial<Parameters<typeof validateSite>[3]> = {}) {
  const frame = parseBaseline(baseline).frames[0];
  const spec = readSpec(frame);
  return validateSite(browser, Buffer.from(frame.png!, 'base64'), spec, { url, scale: 1, ...capturePlan(spec.size, 1), ...more });
}

test('reads content, styles and images from the layers', ({ baseline }) => {
  const spec = readSpec(baseline.frames[0]);
  expect(spec.texts.map((t) => t.text)).toEqual(['Choose your plan', 'Pay monthly or yearly.', 'Team', 'Start now', 'READ TERMS']);
  expect(spec.boxes.map((b) => b.node)).toEqual(['Card', 'Button']);
  expect(spec.images).toMatchObject([{ node: 'Photo', ref: 'img1', box: { x: 24, y: 344 } }]);
  expect(spec.fonts).toEqual(['Arial 400', 'Arial 700']);
  expect(spec.texts[3].style).toMatchObject({ fontSize: 14, fontWeight: 700, color: [255, 255, 255, 1] });
});

test('a page that matches the export reports nothing', async ({ browser, baseline, site }) => {
  const { verdict, checks } = await check(browser, baseline, site.url);
  expect(checks!.issues).toEqual([]);
  expect(checks!.summary).toMatchObject({ content: { checked: 5, failed: 0 }, image: { checked: 2, failed: 0 } });
  expect(checks!.rows.length).toBeGreaterThan(30);
  expect(checks!.rows.every((r) => r.ok)).toBe(true);
  expect(checks!.extraText).toEqual([]);
  expect(verdict).toBe('passed');
});

const MISTAKES: [label: string, change: Partial<typeof DEFAULTS>, expected: Record<string, unknown>, verdict: string][] = [
  ['changed wording', { buttonText: 'Start today' }, { area: 'content', property: 'Wording', actual: 'Start today' }, 'failed'],
  ['missing text', { subtitle: '' }, { area: 'content', property: 'Text is missing', expected: 'Pay monthly or yearly.' }, 'failed'],
  ['button colour', { button: '#e0562b' }, { area: 'color', element: 'Button', property: 'Background colour', expected: '#2563eb', actual: '#e0562b' }, 'review'],
  ['font size', { headingSize: 28 }, { area: 'typography', property: 'Font size', expected: '24px', actual: '28px' }, 'review'],
  ['font weight', { teamWeight: 400 }, { area: 'typography', element: 'Team', property: 'Font weight' }, 'review'],
  ['text colour', { teamColor: '#777777' }, { area: 'color', element: 'Team', property: 'Text colour' }, 'review'],
  ['corner radius', { radius: 4 }, { area: 'border', element: 'Card', property: 'Corner radius', expected: '12px', actual: '4px' }, 'review'],
  ['capital letters', { transform: 'none' }, { area: 'typography', property: 'Capitalisation' }, 'review'],
  ['moved text', { subtitle: DEFAULTS.subtitle.replace('top:72px', 'top:92px') }, { area: 'spacing', element: 'Pay monthly or yearly.', expected: '42px', actual: '63px' }, 'review'],
  ['missing image', { picture: '' }, { area: 'image', element: 'Photo', property: 'Image is missing or somewhere else' }, 'failed'],
  ['wrong image', { picture: DEFAULTS.picture.replace(swatch('#d33', '#2a7'), swatch('#22c', '#fc0')) }, { area: 'image', property: 'Picture looks different' }, 'failed'],
  ['broken image', { picture: DEFAULTS.picture.replace(swatch('#d33', '#2a7'), '/missing.png-that-is-not-an-image') }, { area: 'image', property: 'Image did not load' }, 'failed'],
];

for (const [label, change, expected, verdict] of MISTAKES) {
  test(`finds ${label}`, async ({ browser, baseline, site }) => {
    site.change = change;
    const outcome = await check(browser, baseline, site.url);
    expect(outcome.checks!.issues).toContainEqual(expect.objectContaining(expected));
    expect(outcome.verdict).toBe(verdict);
  });
}

test('a card that grows with its content passes when its padding is right, and fails when it is not', async ({ browser, baseline, site }) => {
  // More content above the button pushes the button down and the card with it: same padding, taller card.
  site.change = { cardHeight: 216, buttonTop: 266 };
  const grown = await check(browser, baseline, site.url);
  const rows = grown.checks!.rows.filter((r) => r.element === 'Card' && r.area === 'size');
  expect(rows).toContainEqual(expect.objectContaining({ property: 'Size', expected: '352 × 200', actual: '352 × 216', ok: true }));
  expect(rows).toContainEqual(expect.objectContaining({ property: 'Padding (height follows content)', ok: true }));
  // The same height with nothing to explain it: the space under the content is wrong.
  site.change = { cardHeight: 216 };
  const padded = await check(browser, baseline, site.url);
  const wrong = padded.checks!.rows.filter((r) => r.element === 'Card' && r.area === 'size');
  expect(wrong).toContainEqual(expect.objectContaining({ property: 'Padding (height follows content)', ok: false }));
  expect(wrong).toContainEqual(expect.objectContaining({ property: 'Size', ok: false }));
});

test('a text pushed sideways by an extra item in its row says so', async ({ browser, baseline, site }) => {
  site.change = { subtitle: '<p style="top:72px;left:80px;font-size:14px;line-height:20px;color:#555555;width:200px">Pay monthly or yearly.</p><p style="top:72px;left:300px;width:60px;font-size:14px;line-height:20px">Blogs</p>' };
  const { checks } = await check(browser, baseline, site.url);
  const row = checks!.rows.find((r) => r.property === 'Horizontal position' && r.element === 'Pay monthly or yearly.')!;
  expect(row.ok).toBe(false);
  expect(row.reason).toContain('“Blogs” in this row');
});

test('a design read from a picture is not held to sizes it only guessed', async ({ browser, baseline, site }) => {
  const frame = parseBaseline(baseline).frames[0];
  frame.document.approximate = true;
  const spec = readSpec(frame);
  expect(spec.approximate).toBe(true);
  // A heading 4px bigger and a button 5px off: guesses cannot be wrong, so they are not reported.
  site.change = { headingSize: 28, subtitle: DEFAULTS.subtitle.replace('top:72px', 'top:92px'), buttonText: 'Start today' };
  const outcome = await validateSite(browser, Buffer.from(frame.png!, 'base64'), spec, { url: site.url, scale: 1, ...capturePlan(spec.size, 1) });
  const areas = new Set(outcome.checks!.issues.map((i) => i.area));
  expect(areas.has('typography')).toBe(false);
  expect(areas.has('spacing')).toBe(false);
  expect(areas.has('size')).toBe(false);
  // What the picture really holds is still checked: its words.
  expect(outcome.checks!.issues).toContainEqual(expect.objectContaining({ area: 'content', property: 'Wording', actual: 'Start today' }));
  expect(outcome.warnings.join(' ')).toContain('This design is a picture');
});

test('a picture-read design does not compare the colour of text, but still compares fills it measured', async ({ browser, baseline, site }) => {
  const frame = parseBaseline(baseline).frames[0];
  frame.document.approximate = true;
  const spec = readSpec(frame);
  const run = () => validateSite(browser, Buffer.from(frame.png!, 'base64'), spec, { url: site.url, scale: 1, ...capturePlan(spec.size, 1) });
  site.change = { teamColor: '#777777' }; // would be a finding with exact Figma data; from a picture it is a guess
  const text = await run();
  expect(text.checks!.issues.filter((i) => i.property === 'Text colour')).toEqual([]);
  expect(text.checks!.inventory.filter((i) => i.group === 'Colours' && i.status !== 'unchecked' && i.status !== 'differs')).toEqual([]); // the list never says "not found" or "matches" for a guess
  site.change = { button: '#e0562b' };
  expect((await run()).checks!.issues).toContainEqual(expect.objectContaining({ area: 'color', element: 'Button', property: 'Background colour' }));
});

test('a 2x design image reports nothing on a matching page', async ({ browser, baseline, site }) => {
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 600 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.setContent(html());
  const design = await page.screenshot({ scale: 'device' });
  await context.close();
  const spec = readSpec(baseline.frames[0]);
  const outcome = await validateSite(browser, design, spec, { url: site.url, scale: 2, ...capturePlan(spec.size, 1) });
  expect(outcome.checks!.issues).toEqual([]);
  expect(outcome.verdict).toBe('passed');
});

test('lists text the design does not have', async ({ browser, baseline, site }) => {
  site.change = { subtitle: `${DEFAULTS.subtitle}<p style="top:540px">Limited offer</p>` };
  expect((await check(browser, baseline, site.url)).checks!.extraText).toEqual(['Limited offer']);
});

test.describe('the export file', () => {
  test('rejects files that are not exports', () => {
    expect(() => parseBaseline({ hello: 1 })).toThrow('not a usable Figma export');
    expect(() => parseBaseline({ format: 'visual-compare/baseline', version: 1, frames: [] })).toThrow('no frames');
  });

  test('works from the command line', async ({ baseline, site }, testInfo) => {
    const folder = testInfo.outputPath('cli');
    const store = createExportStore(path.join(folder, 'exports'));
    const [frame] = baseline.frames;
    const id = store.save(
      { name: 'Plans', fileName: 'Shop', nodeId: frame.id, images: {}, warnings: [], frames: [{ ...frame, png: undefined }] },
      'api',
    );
    const run = () =>
      new Promise<{ code: number; out: string }>((done) =>
        execFile(process.execPath, [path.resolve('scripts/validate.ts'), `exports/${id}`, site.url], { cwd: folder }, (error, stdout, stderr) =>
          done({ code: (error?.code as number) ?? 0, out: stdout + stderr }),
        ),
      );
    expect(await run()).toMatchObject({ code: 2, out: expect.stringContaining('no design picture') });
    store.saveDesign(id, frame.id, Buffer.from(frame.png!, 'base64'));
    expect(await run()).toMatchObject({ code: 0, out: expect.stringContaining('PASSED') });
    site.change = { buttonText: 'Buy' };
    expect(await run()).toMatchObject({ code: 1, out: expect.stringContaining('Start now') });
    expect(JSON.parse(readFileSync(path.join(folder, 'results/report.json'), 'utf8')).result.verdict).toBe('failed');
    expect(readFileSync(path.join(folder, 'results/report.pdf')).subarray(0, 5).toString()).toBe('%PDF-');
    expect(PNG.sync.read(readFileSync(path.join(folder, 'results/summary.png'))).width).toBe(1720);
  });

  /** Runs the real plugin code against a stand-in for Figma's plugin API. */
  async function runPlugin(png: Buffer) {
    const photo = { id: '1:5', type: 'RECTANGLE', visible: true, fills: [{ type: 'IMAGE', imageHash: 'abc' }] };
    const frame = {
      id: '1:2', name: 'Plans', type: 'FRAME', width: 400, height: 600, visible: true, fills: [], children: [photo],
      exportAsync: async (settings: { format: string }) =>
        settings.format === 'PNG' ? new Uint8Array(png) : { document: figmaDocument(), styles: {} },
    };
    const messages: { type: string; content?: string; name?: string }[] = [];
    const figma = {
      showUI: () => {}, on: () => {}, root: { name: 'Shop' },
      ui: { postMessage: (m: (typeof messages)[number]) => messages.push(m), onmessage: undefined as unknown as (m: object) => Promise<void> },
      currentPage: { selection: [frame] },
      getImageByHash: () => ({ getBytesAsync: async () => new Uint8Array([1, 2, 3]) }),
      base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
    };
    runInNewContext(readFileSync('figma-plugin/code.js', 'utf8'), { figma, __html__: '' });
    await figma.ui.onmessage({ type: 'export' });
    return messages;
  }

  test('the plugin writes a file this app can read', async ({ browser }) => {
    const messages = await runPlugin(await render(browser, html()));
    const file = messages.find((m) => m.type === 'file')!;
    expect(file.name).toBe('Plans.figma-export.json');
    const baseline = parseBaseline(JSON.parse(file.content!));
    expect(baseline).toMatchObject({ source: 'plugin', fileName: 'Shop', warnings: [] });
    expect(baseline.frames[0].images).toEqual({ abc: 'AQID' });
    expect(readSpec(baseline.frames[0]).images[0].ref).toBe('abc');
  });

  test('the plugin includes component states and text style names, and updates the page it came from', async ({}, testInfo) => {
    const png = PNG.sync.write(new PNG({ width: 400, height: 600 }));
    const layers: FigmaNode = {
      id: '1:2', name: 'Plans', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 600 },
      children: [{ id: '1:3', name: 'Title', type: 'TEXT', characters: 'Plans', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 }, style: { fontFamily: 'Arial', fontSize: 16 } }],
    };
    const states = { id: '9:1', name: 'Button', type: 'COMPONENT_SET', children: [{ id: '9:2', name: 'State=Hover', type: 'COMPONENT' }] };
    const set = { id: '9:1', type: 'COMPONENT_SET', parent: { type: 'PAGE', loadAsync: async () => {} }, exportAsync: async () => ({ document: states }) };
    const instance = { getMainComponentAsync: async () => ({ parent: set }) };
    const frame = {
      id: '1:2', name: 'Plans', type: 'FRAME', width: 400, height: 600, visible: true, fills: [], children: [],
      findAllWithCriteria: ({ types }: { types: string[] }) => (types[0] === 'INSTANCE' ? [instance, instance] : [{ id: '1:3', textStyleId: 'S:1' }]),
      exportAsync: async (settings: { format: string }) => (settings.format === 'PNG' ? new Uint8Array(png) : { document: structuredClone(layers), styles: {} }),
    };
    const messages: { type: string; content?: string }[] = [];
    const figma = {
      showUI: () => {}, on: () => {}, root: { name: 'Shop' },
      ui: { postMessage: (m: (typeof messages)[number]) => messages.push(m), onmessage: undefined as unknown as (m: object) => Promise<void> },
      currentPage: { selection: [frame] }, getImageByHash: () => undefined, base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
      getStyleByIdAsync: async () => ({ name: 'Desktop/H1' }),
    };
    runInNewContext(readFileSync('figma-plugin/code.js', 'utf8'), { figma, __html__: '' });
    await figma.ui.onmessage({ type: 'export' });
    const file = JSON.parse(messages.find((m) => m.type === 'file')!.content!);
    expect(file.frames[0].variants).toMatchObject([{ id: '9:1', children: [{ name: 'State=Hover' }] }]);
    expect(file.frames[0].styles).toEqual({ 'S:1': { name: 'Desktop/H1', styleType: 'TEXT' } });

    // The same frame imported earlier through the API is updated, not doubled.
    const folder = testInfo.outputPath('exports');
    const store = createExportStore(folder);
    const id = store.save({ name: 'Plans', fileName: 'Shop', fileKey: 'AbC', nodeId: '1:2', images: {}, warnings: [], frames: [{ id: '1:2', name: 'Plans', document: layers }] }, 'api');
    store.setUrl(id, '', 'https://example.test/plans');
    const app = createApp({ exportDir: folder });
    try {
      app.service.importFile(file);
      expect(app.service.exports().map((e: { id: string }) => e.id)).toEqual([id]);
      const index = JSON.parse(readFileSync(path.join(folder, id, 'index.json'), 'utf8'));
      expect(index).toMatchObject({ source: 'plugin', fileKey: 'AbC', urls: { '': 'https://example.test/plans' } });
      expect(JSON.parse(readFileSync(path.join(folder, id, 'variants.json'), 'utf8'))[0].id).toBe('9:1');
      expect(store.load(id, '1:2').spec.texts[0].styleName).toBe('Desktop/H1');
    } finally {
      await app.close();
    }
  });

  test('the plugin can export every page of a file, with its library and what it left out', async ({}, testInfo) => {
    const png = PNG.sync.write(new PNG({ width: 400, height: 600 }));
    const doc = (id: string, name: string): FigmaNode => ({ id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 600 }, children: [] });
    const frame = (id: string, name: string, extra: object = {}) => ({
      id, name, type: 'FRAME', width: 400, height: 600, visible: true, fills: [], children: [],
      exportAsync: async (settings: { format: string }) => (settings.format === 'PNG' ? new Uint8Array(png) : { document: doc(id, name), styles: {} }),
      ...extra,
    });
    const page = (name: string, children: object[]) => ({ type: 'PAGE', name, children, loadAsync: async () => {}, findAllWithCriteria: () => [{ id: 'C:1', type: 'COMPONENT', key: 'ck', name: 'Button' }] });
    const messages: { type: string; content?: string; name?: string; more?: boolean }[] = [];
    const figma = {
      showUI: () => {}, on: () => {},
      root: { name: 'Shop', children: [page('Home', [frame('1:1', 'Home'), frame('1:2', 'Old', { visible: false }), { type: 'TEXT', visible: true }]), page('Pricing', [frame('2:1', 'Pricing')])] },
      ui: { postMessage: (m: (typeof messages)[number]) => messages.push(m), onmessage: undefined as unknown as (m: object) => Promise<void> },
      currentPage: { selection: [] }, getImageByHash: () => undefined, base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
      getLocalPaintStylesAsync: async () => [{ id: 'S:1', key: 'k', name: 'Brand/Blue', description: '' }],
      getLocalTextStylesAsync: async () => [], getLocalEffectStylesAsync: async () => [], getLocalGridStylesAsync: async () => [],
    };
    runInNewContext(readFileSync('figma-plugin/code.js', 'utf8'), { figma, __html__: '' });
    await figma.ui.onmessage({ type: 'exportAll' });
    const files = messages.filter((m) => m.type === 'file');
    expect(files.map((f) => f.name)).toEqual(['1-Home.figma-export.json', '2-Pricing.figma-export.json']);
    const first = JSON.parse(files[0].content!);
    expect(first.frames[0].page).toBe('Home');
    expect(first.library.styles['S:1']).toMatchObject({ name: 'Brand/Blue', styleType: 'FILL' });
    expect(first.coverage.pages[0]).toMatchObject({ name: 'Home', frames: 1, hidden: 1, other: { TEXT: 1 } });

    const app = createApp({ exportDir: testInfo.outputPath('exports') });
    try {
      files.forEach((f) => app.service.importFile(JSON.parse(f.content!)));
      const ids = app.service.exports().map((e: { id: string }) => e.id);
      // Each page file becomes its own export, and each keeps the file's library and what that page left out.
      expect(ids.sort()).toEqual(['Home', 'Pricing']);
      for (const id of ids) {
        const root = path.join(testInfo.outputPath('exports'), id);
        expect(JSON.parse(readFileSync(path.join(root, 'library.json'), 'utf8')).summary).toMatchObject({ styles: 1, components: 1 });
        expect(JSON.parse(readFileSync(path.join(root, 'coverage.json'), 'utf8')).pages[0].page).toBe(id);
      }
    } finally {
      await app.close();
    }
  });

  test('the plugin can export every component with all its states', async () => {
    const png = PNG.sync.write(new PNG({ width: 40, height: 20 }));
    const variant = (id: string, name: string, parent: object) => ({
      id, name, type: 'COMPONENT', width: 40, height: 20, visible: true, fills: [], children: [], parent,
      exportAsync: async (settings: { format: string }) =>
        settings.format === 'PNG' ? new Uint8Array(png) : { document: { id, name, type: 'COMPONENT', absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 20 }, children: [] }, styles: {} },
    });
    const set: { type: string; name: string; visible: boolean; children: object[] } = { type: 'COMPONENT_SET', name: 'Button', visible: true, children: [] };
    set.children = [variant('5:1', 'State=Default', set), variant('5:2', 'State=Hover', set)];
    const lone = variant('6:1', 'Icon/Arrow', { type: 'PAGE' });
    const page = { type: 'PAGE', name: 'Library', loadAsync: async () => {}, children: [], findAllWithCriteria: () => [set, ...set.children, lone] };
    const messages: { type: string; content?: string; name?: string }[] = [];
    const figma = {
      showUI: () => {}, on: () => {}, root: { name: 'Shop', children: [page] },
      ui: { postMessage: (m: (typeof messages)[number]) => messages.push(m), onmessage: undefined as unknown as (m: object) => Promise<void> },
      currentPage: { selection: [] }, getImageByHash: () => undefined, base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
      getLocalPaintStylesAsync: async () => [], getLocalTextStylesAsync: async () => [], getLocalEffectStylesAsync: async () => [], getLocalGridStylesAsync: async () => [],
    };
    runInNewContext(readFileSync('figma-plugin/code.js', 'utf8'), { figma, __html__: '' });
    await figma.ui.onmessage({ type: 'exportComponents' });
    const files = messages.filter((m) => m.type === 'file');
    expect(files.map((f) => f.name).sort()).toEqual(['components-Button.figma-export.json', 'components-Icon.figma-export.json']);
    const button = parseBaseline(JSON.parse(files.find((f) => f.name!.includes('Button'))!.content!));
    expect(button.frames.map((f) => f.name)).toEqual(['Button/Default', 'Button/Hover']);
    expect(messages.find((m) => m.type === 'done')!).toMatchObject({ message: expect.stringContaining('3 component state(s)') });
  });

  test('the plugin window offers the file as a download', async ({ page }) => {
    await page.setContent(readFileSync('figma-plugin/ui.html', 'utf8'));
    await page.evaluate(() => postMessage({ pluginMessage: { type: 'file', name: 'a.figma-export.json', content: '{"ok":true}' } }, '*'));
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download export file' }).click()]);
    expect(download.suggestedFilename()).toBe('a.figma-export.json');
    expect(readFileSync(await download.path(), 'utf8')).toBe('{"ok":true}');
  });
});

test('in the browser: Figma link to named differences', async ({ page, baseline, site }, testInfo) => {
  test.slow(); // a whole check and its report: over 20 seconds even on an idle machine
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const fetch_ = (async (input: string) => {
    const { pathname } = new URL(input);
    if (pathname.endsWith('/nodes')) return Response.json({ name: 'Shop', nodes: { '1:2': { document: figmaDocument() } } });
    if (pathname.endsWith('/images')) return Response.json({ meta: { images: {} } });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const app = createApp({ exportDir: testInfo.outputPath('exports'), fetch: fetch_, launch: headlessLauncher(), beyondFigma: true });
  const url = await app.listen(0);
  try {
    site.change = { button: '#e0562b', buttonText: 'Start today' };
    await page.goto(url);
    await openImport(page);
    await page.getByLabel('Figma link').fill('https://www.figma.com/design/AbC/Shop?node-id=1-2');
    await page.getByLabel('Figma access token').fill('token');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    await expect(page.getByText('5 texts, 2 styled boxes, 1 image')).toBeVisible();
    await expect(page.getByText('Fonts: Arial 400, Arial 700')).toBeVisible();
    await page.getByRole('button', { name: 'Add the design images' }).click();
    await page.getByLabel('Design image for Plans').setInputFiles({ name: 'Plans.png', mimeType: 'image/png', buffer: Buffer.from(baseline.frames[0].png!, 'base64') });
    await expect(page.getByText(/pixels, \dx/)).toBeVisible();
    await closePanel(page);
    const size = baseline.frames[0].document.absoluteBoundingBox!;
    await useChromeSize(page, size.width, size.height);
    await checkPage(page, 'Plans', site.url);

    await expect(page.getByRole('heading', { name: 'Not ready to release' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('1 must fix · 1 should fix · 0 minor')).toBeVisible();
    await expect(page.getByText('4 of 5', { exact: true })).toBeVisible(); // wording
    await expect(page.getByRole('button', { name: /Wording differs/ })).toContainText('“now” → “today”');
    await page.getByRole('button', { name: /^Should fix \d/ }).click();
    const issue = page.getByRole('button', { name: /Background colour differs/ });
    await expect(issue).toContainText('Figma: #2563ebSite: #e0562b');
    await issue.click();
    await expect(page.locator('.box.focus')).toHaveCount(2);
    await expect(issue).toHaveAttribute('aria-pressed', 'true');

    // A line of the checks table lists its values; clicking one marks its place on both pictures.
    await page.getByRole('button', { name: /^Background colour ▾/ }).click();
    const value = page.locator('tr.values-row:not([hidden]) .value.bad .link').first();
    await expect(value).toBeVisible();
    await value.click();
    await expect(page.locator('.box.focus')).toHaveCount(2);

    const download = async (name: string) => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
      return readFileSync(await file.path(), 'utf8');
    };
    expect(JSON.parse(await download('technical data (JSON)'))).toMatchObject({ result: { verdict: 'failed' }, design: { frameName: 'Plans' } });
    const report = await download('Web page (HTML)');
    for (const text of ['Not ready to release', 'Fix first', 'Where the differences are', 'Differences, close up', '“now” → “today”', '<img src="data:image/png;base64,']) {
      expect(report).toContain(text);
    }
    expect((await download('Download PDF')).startsWith('%PDF-')).toBe(true);
    const bytes = async (name: string) => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
      return { name: file.suggestedFilename(), data: readFileSync(await file.path()) };
    };
    const picture = await bytes('Summary image (PNG)');
    expect(picture.name).toBe('design-check-summary.png');
    expect(PNG.sync.read(picture.data).width).toBe(1720); // 860 wide at double resolution

    // "View report" opens it in a new tab, with its styling and pictures.
    const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'View report' }).click()]);
    tab.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await expect(tab.getByRole('heading', { name: 'Design check: Plans' })).toBeVisible();
    await expect(tab.getByRole('img', { name: 'Figma design' }).first()).toHaveJSProperty('complete', true);
    await expect(tab.locator('.tile.must strong')).toHaveText('1');
    await expect(tab.locator('.verdict')).toHaveCSS('background-color', 'rgb(253, 234, 237)');
    expect(await tab.locator('.mark:not(.extra) b').allInnerTexts()).toEqual(['1', '2', '1', '2']);
    // The wrong button colour is also listed as one the design does not have.
    await expect(tab.locator('.highlight')).toContainText('#e0562b');
    await tab.close();

    // The full list of compared values is a download, not a table on the screen.
    await expect(page.getByRole('heading', { name: /Checked values/ })).toHaveCount(0);
    const csv = await download('spreadsheet (CSV)');
    expect(csv).toContain('Area,Section,Element,Property,Figma,Site,Result');
    expect(csv).toContain('"Colours","Card","Button","Background colour","#2563eb","#e0562b","Differs"');

    // Design only leaves wording out, and the choice is remembered.
    await view(page, 'Check settings');
    await expect(page.getByRole('button', { name: 'Everything' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Design only' }).click();
    await expect(page.getByRole('checkbox', { name: /^Wording/ })).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: /^Fonts/ })).toBeChecked();
    await view(page, 'Pages');
    await page.getByRole('button', { name: 'Check Plans', exact: true }).click();
    await expect(page.getByText('0 must fix · 1 should fix · 0 minor')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Design only · Standard')).toBeVisible();
    await expect(page.getByText('Wording matching')).toHaveCount(0);
    await expect(page.getByText('Colours matching')).toBeVisible();

    await page.goto(url);
    await view(page, 'Check settings');
    await expect(page.getByRole('button', { name: 'Design only' })).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['Fonts', 'Colours', 'Shadows and effects', 'Borders and corners', 'Spacing', 'Alignment', 'Size', 'Hover, active and animation', 'Visual match']) {
      await page.getByRole('checkbox', { name: new RegExp(`^${name}`) }).uncheck();
    }
    await expect(page.getByText('Choose at least one thing to check')).toBeVisible();
    await view(page, 'Pages');
    await expect(page.getByRole('button', { name: 'Check Plans', exact: true })).toBeDisabled();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('in the browser: Figma link and token bring the JSON and image, then the site URL is validated', async ({ page, baseline, site }, testInfo) => {
  test.slow();
  const png = Buffer.from(baseline.frames[0].png!, 'base64');
  const fetch_ = (async (input: string) => {
    const { pathname, hostname } = new URL(input);
    if (hostname === 'images.test') return new Response(png);
    if (pathname.endsWith('/nodes')) return Response.json({ name: 'Shop', nodes: { '1:2': { document: figmaDocument() } } });
    if (pathname.startsWith('/v1/images/')) return Response.json({ images: { '1:2': 'https://images.test/frame.png' } });
    return Response.json({ meta: { images: {} } });
  }) as typeof fetch;
  const app = createApp({ exportDir: testInfo.outputPath('exports'), fetch: fetch_, launch: headlessLauncher() });
  try {
    await page.goto(await app.listen(0));
    await openImport(page);
    await page.getByLabel('Figma link').fill('https://www.figma.com/design/AbC/Shop?node-id=1-2');
    await page.getByLabel('Figma access token').fill('token');
    await page.getByRole('button', { name: 'Export JSON and image' }).click();
    // The picture came with the JSON, so the site address can be given at once.
    await page.getByLabel('Site URL to validate').fill(site.url);
    await page.getByRole('button', { name: 'Validate site' }).click();
    await expect(page.getByRole('region', { name: 'Checks and status' })).toBeVisible({ timeout: 40_000 });
  } finally {
    await app.close();
  }
});

