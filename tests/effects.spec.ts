/** Gradients, shadows, hover states, animations and extras, against a throw-away page. */
import { expect, test as base, type Browser } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PNG } from 'pngjs';
import { readSpec, type FigmaNode, type Spec } from '../lib/baseline.ts';
import { ALL_AREAS } from '../lib/areas.ts';
import { capturePlan } from '../lib/design.ts';
import { collectStates } from '../lib/looks.ts';
import { browserSettings } from '../lib/settings.ts';
import { validateSite } from '../lib/validate-site.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { headlessLauncher } from './support/headless.ts';
import { view } from './support/ui.ts';

const rgb = (hex: string, a = 1) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5), 16) / 255, a });
const fill = (hex: string) => [{ type: 'SOLID', color: rgb(hex) }];
const gradient = (...stops: string[]) => [{ type: 'GRADIENT_LINEAR', gradientStops: stops.map((hex, i) => ({ position: i, color: rgb(hex) })) }];
const shadow = { type: 'DROP_SHADOW', color: rgb('#000000', 0.2), offset: { x: 0, y: 8 }, radius: 10, spread: -2 };
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const text = (id: string, characters: string, at: FigmaNode['absoluteBoundingBox'], fills: FigmaNode['fills'], size = 16, weight = 400): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: at, fills,
  style: { fontFamily: 'Arial', fontSize: size, fontWeight: weight, lineHeightPx: at!.height, letterSpacing: 0 },
});
const button = (id: string, type: string, name: string, fills: FigmaNode['fills'], extra: Partial<FigmaNode> = {}): FigmaNode => ({
  id, name, type, absoluteBoundingBox: box(20, 100, 160, 48), fills, cornerRadius: 8, effects: [shadow],
  children: [text(`${id}t`, 'Contact us', box(20, 114, 160, 20), fill('#ffffff'))],
  ...extra,
});

const PAGE: FigmaNode = {
  id: '1:1', name: 'Page', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 500), fills: fill('#ffffff'),
  children: [
    text('1:2', 'Win together', box(20, 20, 360, 48), gradient('#171c70', '#0345d9'), 40, 700),
    button('2:1', 'INSTANCE', 'Buttons', gradient('#171c70', '#145cfc'), {
      componentProperties: { Color: { type: 'VARIANT', value: 'Gradient' }, State: { type: 'VARIANT', value: 'Default' } },
      interactions: [{ trigger: { type: 'ON_HOVER' }, actions: [{ transition: { duration: 0.2 } }] }],
    }),
    {
      id: '3:1', name: 'Card', type: 'FRAME', absoluteBoundingBox: box(20, 200, 300, 100), fills: fill('#f2f4f7'), effects: [shadow],
      children: [text('3:2', 'Card title', box(40, 220, 260, 24), fill('#101828'))],
    },
  ],
};
// The states are drawn on a components page, as designers usually keep them.
const SET: FigmaNode = {
  id: '9:0', name: 'Library', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 400),
  children: [{
    id: '9:1', name: 'Buttons', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 400, 200),
    children: [
      button('9:2', 'COMPONENT', 'Color=Gradient, State=Default', gradient('#171c70', '#145cfc')),
      button('9:3', 'COMPONENT', 'Color=Gradient, State=Hover', fill('#0b1f66')),
    ],
  }],
};
const SPEC: Spec = readSpec({ id: PAGE.id, name: PAGE.name, document: PAGE }, { states: collectStates([PAGE, SET]) });

const CSS = {
  heading: 'background:linear-gradient(90deg,#171c70,#0345d9);-webkit-background-clip:text;background-clip:text;color:transparent',
  button: 'background:linear-gradient(90deg,#171c70,#145cfc);box-shadow:0 8px 10px -2px rgba(0,0,0,.2);transition:background-color .2s',
  hover: 'background:#0b1f66',
  card: 'box-shadow:0 8px 10px -2px rgba(0,0,0,.2)',
};
const html = (css: Partial<typeof CSS>, more = '') => {
  const style = { ...CSS, ...css };
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  body{margin:0;background:#fff;font:16px Arial;color:#101828}
  h1,p,a,.card{position:absolute;margin:0}
  h1{left:20px;top:20px;width:360px;font:700 40px/48px Arial;${style.heading}}
  a{left:20px;top:100px;width:160px;height:20px;padding:14px 0;border-radius:8px;color:#fff;font:16px/20px Arial;text-align:center;text-decoration:none;${style.button}}
  a:hover{${style.hover}}
  .card{left:20px;top:200px;width:300px;height:100px;background:#f2f4f7;${style.card}}
  p{left:40px;top:220px;width:260px;line-height:24px}
  </style><h1>Win together</h1><a href="#">Contact us</a><div class="card"></div><p>Card title</p>${more}`;
};

type World = { site: { url: string; body: string } };
const test = base.extend<World>({
  site: async ({}, use) => {
    const site = { url: '', body: html({}) };
    const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(site.body));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    await use(site);
    server.closeAllConnections();
    server.close();
  },
});

async function check(browser: Browser, url: string, options: Record<string, unknown> = {}) {
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 500 } });
  const page = await context.newPage();
  // The design picture is always the page as it should be.
  await page.setContent(html({}));
  const design = await page.screenshot({ fullPage: true });
  await context.close();
  const outcome = await validateSite(browser, design, SPEC, { url, scale: 1, ...capturePlan(SPEC.size, 1), areas: ALL_AREAS, ...options });
  const checks = outcome.checks!;
  const rows = (area: string) => checks.rows.filter((r) => r.area === area).map((r) => [r.property, r.ok]);
  return { ...outcome, checks, rows, titles: checks.findings.map((f) => f.title) };
}

test('reads gradients, shadows, components and their hover design from the Figma data', () => {
  expect(SPEC.looks.filter((l) => l.gradient).map((l) => l.node)).toEqual(['Win together', 'Buttons']);
  expect(SPEC.looks.flatMap((l) => l.shadows)).toHaveLength(2);
  expect(SPEC.components).toMatchObject([
    { name: 'Buttons', variant: 'Color: Gradient, State: Default', text: 'Contact us', hover: { background: [11, 31, 102, 1] }, hoverLink: { duration: 200 } },
  ]);
  expect(SPEC.palette.map((s) => s.color.slice(0, 3).join())).toEqual(expect.arrayContaining(['23,28,112', '20,92,252']));
});

test('a page built as designed matches, including its hover state', async ({ browser, site }) => {
  const result = await check(browser, site.url);
  expect(result.titles).toEqual([]);
  expect(result.rows('effect')).toEqual([['Drop shadow', true], ['Drop shadow', true]]);
  expect(result.checks.rows.filter((r) => r.property === 'Gradient').map((r) => r.ok)).toEqual([true, true]);
  expect(result.rows('interaction')).toEqual([['Hover background', true], ['Hover transition', true]]);
  expect(result.checks.extras).toEqual([]);
  const status = Object.fromEntries(result.checks.inventory.map((i) => [`${i.group}: ${i.value}`, i.status]));
  expect(status['Gradients: #171c70 → #145cfc']).toBe('match');
  expect(status['Shadows and blurs: 0px 8px 10px -2px #000000 20%']).toBe('match');
  expect(status['Fonts: Arial 700']).toBe('match');
  expect(status['Components: Buttons (Color: Gradient, State: Default)']).toBe('match');
});

test('names a wrong gradient, a missing shadow and a wrong hover colour', async ({ browser, site }) => {
  site.body = html({ button: 'background:linear-gradient(90deg,#aa0000,#145cfc);box-shadow:0 8px 10px -2px rgba(0,0,0,.2)', card: '', hover: 'background:#ff8800' });
  const result = await check(browser, site.url);
  expect(result.titles).toEqual(
    expect.arrayContaining(['Gradient differs: “Buttons”', 'Drop shadow differs: “Card”', 'Hover background differs: “Contact us”', 'Hover transition differs: “Contact us”']),
  );
  expect(result.verdict).not.toBe('passed');
  const item = result.checks.inventory.find((i) => i.group === 'Components')!;
  expect(item.status).toBe('differs');
  expect(item.note).toContain('Hover differs');
});

test('says when a designed hover does nothing', async ({ browser, site }) => {
  site.body = html({ hover: 'cursor:pointer' });
  const result = await check(browser, site.url);
  expect(result.checks.rows.find((r) => r.area === 'interaction')).toMatchObject({ property: 'Hover effect', actual: 'Nothing changes on hover', ok: false });
});

test('flags a font weight that changes on hover when the design does not change it', async ({ browser, site }) => {
  site.body = html({ hover: 'background:#0b1f66;font-weight:700' });
  const result = await check(browser, site.url);
  const row = result.checks.rows.find((r) => r.property === 'Hover font weight')!;
  expect(row).toMatchObject({ ok: false, actual: '400 → 700' });
  expect(result.rows('interaction')).toContainEqual(['Hover background', true]);
});

test('sees a hover weight that a script applies a moment after the mouse arrives', async ({ browser, site }) => {
  site.body = html({ hover: 'cursor:pointer' }, `<script>
    const a = document.querySelector('a');
    a.addEventListener('mouseenter', () => setTimeout(() => (a.style.fontWeight = '700'), 350));
    a.addEventListener('mouseleave', () => (a.style.fontWeight = ''));
  </script>`);
  const result = await check(browser, site.url);
  expect(result.checks.rows.find((r) => r.property === 'Hover font weight')).toMatchObject({ ok: false, actual: '400 → 700' });
});

test('says when the site keeps the resting look instead of the designed hover', async ({ browser, site }) => {
  site.body = html({ hover: 'opacity:.9' });
  const result = await check(browser, site.url);
  const row = result.checks.rows.find((r) => r.property === 'Hover background')!;
  expect(row.ok).toBe(false);
  expect(row.reason).toContain('The site keeps the resting background on hover. In Figma, gradient #171c70 → #145cfc is the resting state only');
  expect(row.reason).toContain('sets #0b1f66');
});

test('lists what the page has that the design does not', async ({ browser, site }) => {
  site.body = html({}, `<style>
    .promo{position:absolute;left:20px;top:340px;width:200px;height:30px;background:#ff00aa;box-shadow:0 0 20px 4px #ff00aa;font:900 14px/30px Georgia}
    .more{position:absolute;left:20px;top:390px;color:#101828;transition:color .1s}.more:hover{color:#ff00aa;text-decoration:underline}
    .spin{position:absolute;left:20px;top:430px;width:20px;height:20px;background:#101828;animation:spin 2s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
    </style><div class="promo">Sale today</div><a class="more" href="#" style="position:absolute;left:20px;top:390px;width:80px;height:20px;background:none;box-shadow:none;line-height:20px">More</a><div class="spin"></div>`);
  const { checks } = await check(browser, site.url);
  const found = checks.extras!.map((e) => `${e.kind}: ${e.value}`);
  expect(found).toEqual(
    expect.arrayContaining([
      'Colour: #ff00aa', 'Shadow: 0px 0px 20px 4px #ff00aa', 'Font: Georgia 900', 'Text: Sale today',
      expect.stringMatching(/^Hover effect: .*text colour #101828 → #ff00aa/), 'Animation: “spin”, 2000ms, repeats forever',
    ]),
  );
  // The designed button's hover is expected, not extra.
  expect(found.filter((f) => f.startsWith('Hover effect'))).toHaveLength(1);
  expect(checks.motion!.animations.map((a) => a.name)).toEqual(['spin']);
});

test('does not test hover on a touch screen', async ({ browser, site }) => {
  const { checks, rows } = await check(browser, site.url, { profile: 'iPhone 14' });
  expect(checks.motion).toMatchObject({ touch: true });
  expect(checks.motion!.elements.some((e) => e.changes.hover)).toBe(false);
  expect(rows('interaction')).toEqual([]);
  expect(checks.inventory.find((i) => i.group === 'Components')!.note).toContain('touch screen');
});

test('leaves hover alone when it is not selected', async ({ browser, site }) => {
  const { checks } = await check(browser, site.url, { areas: ['color', 'effect'] });
  expect(checks.motion).toBeUndefined();
  expect(checks.inventory.find((i) => i.group === 'Components')!.note).not.toContain('Hover');
  expect(checks.inventory.some((i) => i.group === 'Hover and animation')).toBe(false);
});

test('never clicks the page', async ({ browser, site }) => {
  site.body = html({}, `<button style="position:absolute;left:20px;top:400px" onclick="fetch('/clicked')">Delete</button>
    <script>for (const type of ['click', 'mousedown', 'pointerdown', 'mouseup', 'keydown'])
      addEventListener(type, () => { throw new Error(type + ' reached the page') }, true)</script>`);
  const { checks } = await check(browser, site.url);
  expect(checks.rows.filter((r) => r.property === 'Script error')).toEqual([]);
});

test('in the browser: check components on the page, with hover designs from another export', async ({ browser, page, site }, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  // The page and the component states are exported separately from one Figma file.
  const save = (name: string, document: FigmaNode) =>
    store.save({ name, fileName: 'Shop', fileKey: 'abc', nodeId: document.id, images: {}, warnings: [], frames: [{ id: document.id, name, document }] }, 'api');
  // Wide enough to be a desktop design, the only kind of screen with a mouse to hover.
  const desktop: FigmaNode = { ...PAGE, absoluteBoundingBox: box(0, 0, 1280, 500) };
  const id = save('Page', desktop);
  save('Library', SET);
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 1280, height: 500 } });
  const drawing = await context.newPage();
  await drawing.setContent(html({}));
  store.saveDesign(id, PAGE.id, await drawing.screenshot());
  await context.close();
  site.body = html({ hover: 'background:#ff8800' }, '<div style="position:absolute;top:340px;left:20px;width:50px;height:20px;background:#ff00aa"></div>');

  const app = createApp({ exportDir: folder, launch: headlessLauncher(), beyondFigma: true });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await page.goto(await app.listen(0));
    await view(page, 'Components');
    await page.getByLabel('Page or library').selectOption({ label: 'Page' });
    const listed = page.getByRole('region', { name: 'Components in your Figma export' });
    await expect(listed.getByRole('button', { name: 'Desktop (1)' })).toHaveAttribute('aria-pressed', 'true');
    await expect(listed.getByRole('listitem')).toHaveCount(1);
    await expect(listed.getByRole('listitem')).toContainText('Hover design');
    await expect(listed.getByRole('listitem')).not.toContainText('No hover design');

    // A component opens its extracted values and what has to be changed on the site.
    await listed.getByRole('button', { name: /^Details of / }).click();
    const details = page.getByRole('dialog');
    await expect(details.getByRole('heading', { name: 'Values read from the Figma JSON' })).toBeVisible();
    await expect(details.getByRole('heading', { name: 'Changes to be done on the site' })).toBeVisible();
    await expect(details.getByRole('heading', { name: 'Where it was read' })).toBeVisible();
    await expect(details.locator('.crop img')).toBeVisible();
    await expect.poll(() => details.locator('.crop img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(details.locator('.whole .outline')).toBeVisible();
    await expect(details.locator('ol.todo li').first()).toContainText(/^Make the /);
    await expect(details.locator('ol.todo')).toContainText('On hover, change the');
    await details.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByLabel('Page address').fill(site.url);
    await page.getByLabel('Open browser windows while testing').uncheck();
    await page.getByRole('button', { name: 'Check components on 1 viewport' }).click();
    const extras = page.getByRole('region', { name: 'On the site, not in Figma' });
    await expect(extras).toContainText('#ff00aa', { timeout: 60_000 });
    await expect(page.getByText('Hover background differs: “Contact us”').first()).toBeVisible();
    const checklist = page.getByRole('region', { name: 'Figma checklist' });
    await expect(checklist).toContainText('Gradients (2)');
    await expect(checklist).toContainText('Components (1)');
    await expect(page.getByRole('region', { name: 'Hover, active and animation' })).toContainText('background colour');

    const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'spreadsheet (CSV)' }).click()]);
    const values = readFileSync(await csv.path(), 'utf8');
    expect(values).toContain('"Hover, active and animation","Buttons","Contact us","Hover background"');
    expect(values).toContain('"Not in Figma","","div","Colour","","#ff00aa","Extra"');
    const report = await (await page.request.get(`${page.url().split('#')[0]}api/report/business?id=${page.url().split('=')[1]}&view=1`)).text();
    for (const expected of ['On the site, not in Figma', 'Figma checklist', 'Hover, active and animation', '#ff00aa', 'class="mark extra"']) {
      expect(report, expected).toContain(expected);
    }
    // Only what matters for components was checked.
    await expect(page.getByText('Fonts, Colours, Shadows and effects, Borders and corners, Hover, active and animation').first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

// A library page that also draws the pressed and focus states.
const STATES_SET: FigmaNode = {
  ...SET,
  children: [{
    ...SET.children![0],
    children: [
      ...SET.children![0].children!,
      button('9:4', 'COMPONENT', 'Color=Gradient, State=Pressed', fill('#001133')),
      button('9:5', 'COMPONENT', 'Color=Gradient, State=Focus', gradient('#171c70', '#145cfc'), {
        strokes: fill('#ffaa00'), strokeWeight: 3,
      }),
    ],
  }],
};
const STATES_SPEC = readSpec({ id: PAGE.id, name: PAGE.name, document: PAGE }, { states: collectStates([PAGE, STATES_SET]) });
const ACTIVE = 'background:#001133';
const RING = '<style>a:focus-visible{outline:3px solid #ffaa00}</style>';

async function checkStates(browser: Browser, url: string) {
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 500 } });
  const page = await context.newPage();
  await page.setContent(html({}));
  const design = await page.screenshot({ fullPage: true });
  await context.close();
  const outcome = await validateSite(browser, design, STATES_SPEC, { url, scale: 1, ...capturePlan(STATES_SPEC.size, 1), areas: ['interaction'] });
  return outcome.checks!;
}

test('compares active and focus with the states Figma draws', async ({ browser, site }) => {
  expect(STATES_SPEC.components[0]).toMatchObject({ pressed: { background: [0, 17, 51, 1] }, focus: { border: { width: 3 } } });
  site.body = html({}, `<style>a:active{${ACTIVE}}</style>${RING}`);
  const good = await checkStates(browser, site.url);
  expect(good.rows.map((r) => [r.property, r.ok])).toEqual([
    ['Hover background', true], ['Hover transition', true], ['Active background', true], ['Focus border', true],
  ]);
  const [contact] = good.motion!.elements;
  expect(contact.changes.focus!.join()).toContain('outline colour none → #ffaa00');
  expect(contact.changes.pressed!.join()).toContain('#001133');
  expect(contact.verified).toMatchObject({ pressed: { by: 'Figma', ok: true }, focus: { by: 'Figma', ok: true } });

  site.body = html({}, '<style>a:active{background:#ff0000}</style>');
  const bad = await checkStates(browser, site.url);
  expect(bad.rows.find((r) => r.property === 'Active background')).toMatchObject({ expected: '#001133', actual: '#ff0000', ok: false });
  expect(bad.findings.map((f) => f.title)).toContain('Active background differs: “Contact us”');
});

test('says when a designed active state does nothing', async ({ browser, site }) => {
  site.body = html({ hover: 'cursor:pointer' }, RING);
  const checks = await checkStates(browser, site.url);
  expect(checks.rows.find((r) => r.property === 'Active effect')).toMatchObject({ actual: 'Nothing changes when pressed', ok: false });
});

test('in the browser: approve states and animations, then catch any change', async ({ page, site }, testInfo) => {
  test.setTimeout(120_000); // three full checks, one after another
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const plain: FigmaNode = { id: '5:1', name: 'Shop', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1280, 500), children: [] };
  const id = store.save({ name: 'Shop', fileName: 'Shop', nodeId: '5:1', images: {}, warnings: [], frames: [{ id: '5:1', name: 'Shop', document: plain }] }, 'api');
  store.saveDesign(id, '5:1', (() => { const png = new PNG({ width: 1280, height: 500 }); png.data.fill(255); return PNG.sync.write(png); })());
  const shop = (active: string, speed: string) =>
    html({}, `<style>a:active{background:${active}}.spin{position:absolute;top:400px;left:20px;width:20px;height:20px;background:#101828;animation:spin ${speed} linear infinite}@keyframes spin{to{transform:rotate(360deg)}}</style><div class="spin"></div>`);
  site.body = shop('#001133', '2s');
  const app = createApp({ exportDir: folder, launch: headlessLauncher(), beyondFigma: true });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await page.goto(await app.listen(0));
    await page.getByLabel('Address for Shop').fill(site.url);
    await page.getByRole('button', { name: 'Check Shop', exact: true }).click();
    const card = page.getByRole('region', { name: 'Hover, active and animation' });
    const row = card.getByRole('table', { name: 'States' }).getByRole('row').filter({ hasText: 'Contact us' });
    await expect(row).toContainText('Reacts', { timeout: 60_000 });
    // A picture of each state is the proof of what the mouse showed.
    await expect(row.getByRole('img', { name: /: Hover$/ })).toHaveJSProperty('complete', true);
    await expect(row.getByRole('img', { name: /: Active$/ })).toBeVisible();
    await expect(row).toContainText('#001133');
    await card.getByRole('button', { name: 'Everything works as expected' }).click();
    await expect(card.getByRole('status')).toContainText('1 animation');
    const saved = JSON.parse(readFileSync(`${folder}/${id}/states.json`, 'utf8')).pages[''].desktop;
    expect(saved.elements[0].changes.pressed.join()).toContain('#001133');
    expect(saved.animations).toMatchObject([{ name: 'spin', duration: 2000 }]);

    const again = async () => {
      await page.getByRole('button', { name: 'Back to pages' }).click();
      await page.getByRole('button', { name: 'Check Shop', exact: true }).click();
    };
    await again();
    await expect(row).toContainText('Matches approved', { timeout: 60_000 });
    await expect(row).not.toContainText('Differs');

    site.body = shop('#ff0000', '5s');
    await again();
    await expect(row).toContainText('Differs approved', { timeout: 60_000 });
    await expect(page.getByText('Active (approved) differs: “a “Contact us””').or(page.getByText(/Active \(approved\) differs/)).first()).toBeVisible();
    await expect(page.getByText(/Animation \(approved\) differs/).first()).toBeVisible();

    // Forgetting is possible from the files panel.
    await page.getByRole('button', { name: 'Back to pages' }).click();
    await page.getByRole('button', { name: 'Files of Shop' }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Forget approved states' }).click();
    await expect(page.getByRole('status')).toContainText('forgotten');
    expect(store.approved(id, '', 'desktop')).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

/** A page with controls that open things, and others that must be left alone. */
const CONTROLS = (extra = '') => `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
  <style>body{margin:20px;font:16px Arial}button,a{display:block;margin:12px 0;padding:8px 16px}#panel{max-height:0;overflow:hidden;transition:max-height .3s}#panel.open{max-height:80px}</style>
  <button aria-expanded="false" id="faq" onclick="const o=this.getAttribute('aria-expanded')!=='true';this.setAttribute('aria-expanded',o);panel.classList.toggle('open',o)">Questions</button>
  <div id="panel"><p>Delivery takes two days</p></div>
  <button aria-expanded="false" class="dead">Broken menu</button>
  <button class="saves" onclick="fetch('/save',{method:'POST'});">Open filters</button>
  <button class="leaves" onclick="location.href='/away'">Next</button>
  <button class="danger" aria-expanded="false" onclick="fetch('/touched-delete')">Delete account</button>
  <form action="/sent"><button class="send">Show more</button></form>
  <a href="/elsewhere" class="out" aria-expanded="false">Open the shop</a>
  <button class="named" onclick="this.textContent='Played'">Play film</button>${extra}`;

async function controlSite() {
  const seen: string[] = [];
  const state = { body: CONTROLS() };
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html' }).end(state.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    state, seen, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`,
    close: () => (server.closeAllConnections(), server.close()),
  };
}

test('clicks what opens things, shows the result, and stays away from everything else', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const site_ = await controlSite();
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const plain: FigmaNode = { id: '5:1', name: 'Shop', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1280, 500), children: [] };
  const id = store.save({ name: 'Shop', fileName: 'Shop', nodeId: '5:1', images: {}, warnings: [], frames: [{ id: '5:1', name: 'Shop', document: plain }] }, 'api');
  const png = new PNG({ width: 1280, height: 500 });
  png.data.fill(255);
  store.saveDesign(id, '5:1', PNG.sync.write(png));
  const app = createApp({ exportDir: folder, launch: headlessLauncher(), beyondFigma: true });
  const run = async () => {
    const { suiteId } = app.service.validatePages({
      pages: [{ exportId: id, page: '', url: site_.url }], areas: ['interaction'], clicks: true, clickSelectors: ['.named'],
    });
    await app.service.idle();
    return app.service.run(app.service.suite(suiteId).items[0].runId);
  };
  try {
    const first = await run();
    const clicks = Object.fromEntries(first.checks!.motion!.clicks!.map((c) => [c.label.split(' “')[1].replace('”', ''), c]));
    expect(Object.keys(clicks).sort()).toEqual(['Broken menu', 'Next', 'Open filters', 'Play film', 'Questions']);
    expect(clicks.Questions.result).toBe('reacts');
    expect(clicks.Questions.changes.join()).toContain('opened (aria-expanded false → true)');
    expect(clicks.Questions.motion.join()).toContain('max-height, 300ms');
    expect(clicks['Play film'].result).toBe('reacts');
    expect(clicks['Broken menu'].result).toBe('nothing');
    expect(clicks['Open filters'].result).toBe('blocked');
    expect(clicks.Next.result).toBe('blocked');
    // Nothing was sent or deleted, and the page was never left.
    expect(site_.seen.filter((r) => !/^GET \/(favicon\.ico)?$/.test(r))).toEqual([]);
    expect(first.checks!.rows.find((r) => r.element.includes('Broken menu'))).toMatchObject({ property: 'Click', actual: 'Nothing happens', ok: false });
    const at = first.checks!.motion!.clicks!.findIndex((c) => c.label.includes('Questions'));
    expect(app.service.evidenceImage(first.id, 'click', at, 'after').data.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(() => app.service.evidenceImage(first.id, 'click', 99, 'after')).toThrow('Picture not found');
    expect(app.service.businessReport(first.id)).toContain('What clicking showed');

    // A person's verdict is checked from then on.
    app.service.approve({ runId: first.id, clickKeys: [clicks['Broken menu'].key], verdict: 'wrong' });
    app.service.approve({ runId: first.id, clickKeys: [clicks.Questions.key], verdict: 'works' });
    const second = await run();
    const rows = (of: string) => second.checks!.rows.filter((r) => r.element.includes(of)).map((r) => [r.property, r.ok]);
    expect(rows('Broken menu')).toContainEqual(['Marked as not working', false]);
    expect(rows('Questions')).toEqual([['Click (approved)', true]]);

    // The menu now works, and the questions stopped working.
    site_.state.body = CONTROLS(`<script>document.querySelector('.dead').onclick=function(){this.setAttribute('aria-expanded','true')};faq.onclick=null</script>`);
    const third = await run();
    const now = (of: string) => third.checks!.rows.filter((r) => r.element.includes(of)).map((r) => [r.property, r.ok]);
    expect(now('Broken menu')).toContainEqual(['Changed since you marked it', false]);
    expect(now('Questions')).toEqual([['Click (approved)', false]]);
    app.service.approve({ runId: third.id, clickKeys: [clicks['Broken menu'].key], verdict: 'works' });
    expect(store.approved(id, '', 'desktop')!.rejected).toEqual([]);
  } finally {
    await app.close();
    site_.close();
  }
});

test('on a screen of another width, still says whether each gradient and shadow is on the site', async ({ browser, site }) => {
  site.body = html({});
  const { checks } = await check(browser, site.url, { positional: false, viewport: { width: 800, height: 500 }, fullPage: true });
  const items = checks!.inventory.filter((i) => ['Gradients', 'Shadows and blurs'].includes(i.group));
  expect(items.length).toBeGreaterThan(0);
  // Not compared place by place, but each is either found anywhere on the page or said to be missing.
  expect(items.every((i) => i.status === 'match' || i.status === 'missing')).toBe(true);
  expect(items.map((i) => i.note).join()).toMatch(/ran at 800px and the design is 400px wide|Not found anywhere on the site at 800px/);
});

test('finds a colour that only an SVG picture holds, such as a logo’s', async ({ browser, site }) => {
  const logo = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="30"><style>.w{fill:${color}}</style><rect class="w" width="80" height="30"/></svg>`;
  const spec = readSpec({
    id: '1:1', name: 'Page', document: {
      id: '1:1', name: 'Page', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 500),
      children: [{ id: '1:2', name: 'Letter', type: 'VECTOR', absoluteBoundingBox: box(10, 10, 80, 30), fills: fill('#333333') }],
    },
  });
  const result = async (picture: string) => {
    site.body = `<img src="data:image/svg+xml,${encodeURIComponent(picture)}" style="position:absolute;left:10px;top:10px">`;
    const outcome = await validateSite(browser, PNG.sync.write(new PNG({ width: 400, height: 500 })), spec, { url: site.url, scale: 1, viewport: { width: 400, height: 500 }, fullPage: false, areas: ['color'] });
    return outcome.checks!.inventory.find((i) => i.value === '#333333');
  };
  expect(await result(logo('#333333'))).toMatchObject({ status: 'match', note: 'Used on the site inside the picture inline image' });
  expect(await result(logo('#999999'))).toMatchObject({ status: 'unchecked', note: expect.stringContaining('Not found in the site’s styles or SVG pictures') });
});

test('frames named Component/Variant/State count as states of that component, wherever they sit', () => {
  const frame = (id: string, name: string, children: object[] = []) => ({ id, name, type: 'FRAME', children });
  const page = frame('1:1', 'Styleguide', [
    frame('2:1', 'Button/Primary', []),
    frame('2:2', 'Button/Primary/Hover', []),
    frame('2:3', 'Section', [frame('2:4', 'Button/Primary/Pressed', [])]),
  ]);
  const states = collectStates([page as never]);
  expect(states.rest.get('button|primary')?.id).toBe('2:1');
  expect(states.hover.get('button|primary')?.id).toBe('2:2');
  expect(states.pressed.get('button|primary')?.id).toBe('2:4');
});

test('a copy drawn bold on the page still has its component’s hover weight checked', () => {
  const box = { x: 0, y: 0, width: 200, height: 24 };
  const label = (id: string, fontWeight: number) => ({ id, name: 'Label', type: 'TEXT', characters: 'Learn about us', absoluteBoundingBox: box, style: { fontWeight, fontSize: 16 } });
  const variant = (id: string, state: string, weight: number) => ({ id, name: `State=${state}`, type: 'COMPONENT', absoluteBoundingBox: box, children: [label(`${id}-t`, weight)] });
  const set = { id: '9:0', name: 'Ribbon', type: 'COMPONENT_SET', absoluteBoundingBox: box, children: [variant('9:1', 'Default', 400), variant('9:2', 'Hover', 700)] };
  const copy = { id: '1:2', name: 'Ribbon', type: 'INSTANCE', absoluteBoundingBox: box, componentProperties: { State: { type: 'VARIANT', value: 'Default' } }, children: [label('1:3', 700)] };
  const document = { id: '1:1', name: 'Home', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 800, height: 600 }, children: [copy] };
  const spec = readSpec({ id: '1:1', name: 'Home', document: document as never }, { states: collectStates([document, set] as never) });
  const ribbon = spec.components.find((c) => c.id === '1:2')!;
  expect(ribbon.restFor?.hover?.fontWeight).toBe(400);
  expect(ribbon.hover?.fontWeight).toBe(700);
  expect(ribbon.drawnHovered?.map((d) => d.property)).toEqual(['fontWeight']);
});


test('holds the site to the designed hover weight even when the design keeps it from rest', async ({ browser, site }) => {
  // Figma draws the hover at 600, like its resting state; the page stays at 400 on hover and at rest.
  const heavy = (id: string, name: string, weight: number): FigmaNode => ({
    ...button(id, 'COMPONENT', name, fill('#0b1f66')),
    children: [text(`${id}t`, 'Contact us', box(20, 114, 160, 20), fill('#ffffff'), 16, weight)],
  });
  const states: FigmaNode = {
    id: '8:0', name: 'Library', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 400),
    children: [{ id: '8:1', name: 'Buttons', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 400, 200), children: [heavy('8:2', 'Color=Blue, State=Default', 600), heavy('8:3', 'Color=Blue, State=Hover', 600)] }],
  };
  const page: FigmaNode = { ...PAGE, children: PAGE.children!.map((c) => (c.id === '2:1' ? { ...heavy('2:1', 'Buttons', 600), type: 'INSTANCE', componentProperties: { Color: { type: 'VARIANT', value: 'Blue' }, State: { type: 'VARIANT', value: 'Default' } } } : c)) };
  const spec = readSpec({ id: page.id, name: page.name, document: page }, { states: collectStates([page, states]) });
  site.body = html({ hover: 'cursor:pointer' });
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 500 } });
  const shot = await context.newPage();
  await shot.setContent(html({}));
  const design = await shot.screenshot();
  await context.close();
  const result = await validateSite(browser, design, spec, { url: site.url, scale: 1, ...capturePlan(spec.size, 1), level: 'standard', areas: ALL_AREAS, hidePopups: true, hide: [] });
  expect(result.checks!.rows.find((r) => r.property === 'Hover font weight')).toMatchObject({ ok: false, actual: '400 on hover, the same as at rest' });
});

test('hovers every link of a row and holds each to the hover drawn on the first', async ({ browser, site }) => {
  const words = ['Learn about us', 'Partner with us'];
  const at = (i: number) => box(20 + i * 180, 40, 160, 20);
  const row = (id: string, type: string, name: string, bold: boolean): FigmaNode => ({
    id, name, type, absoluteBoundingBox: box(0, 30, 400, 40),
    children: words.map((word, i) => text(`${id}-${i}`, word, at(i), fill('#0042d7'), 16, bold && i === 0 ? 700 : 400)),
  });
  const set: FigmaNode = { id: '8:1', name: 'Ribbon', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 400, 200), children: [row('8:2', 'COMPONENT', 'State=Default', false), row('8:3', 'COMPONENT', 'State=Hover', true)] };
  const copy = { ...row('2:1', 'INSTANCE', 'Ribbon', false), componentProperties: { State: { type: 'VARIANT', value: 'Default' } } };
  const page: FigmaNode = { id: '1:1', name: 'Home', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), children: [copy] };
  const spec = readSpec({ id: page.id, name: page.name, document: page }, { states: collectStates([page, set]) });
  const html = `<!doctype html><body style="margin:0;font:400 16px/20px Arial"><style>a{position:absolute;top:40px;width:160px;color:#0042d7}.bold:hover{font-weight:700}</style>
    <a class="bold" href="#a" style="left:20px">${words[0]}</a><a href="#b" style="left:200px">${words[1]}</a></body>`;
  site.body = html;
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 300 } });
  const shot = await context.newPage();
  await shot.setContent(html);
  const design = await shot.screenshot();
  await context.close();
  const result = await validateSite(browser, design, spec, { url: site.url, scale: 1, ...capturePlan(spec.size, 1), level: 'standard', areas: ALL_AREAS, hidePopups: true, hide: [] });
  const rows = result.checks!.rows.filter((r) => r.property.startsWith('Hover ')).map((r) => [r.element, r.property, r.ok, r.actual]);
  expect(rows).toEqual(expect.arrayContaining([[words[0], 'Hover font weight', true, '700'], [words[1], 'Hover effect', false, 'Nothing changes on hover']]));
});
