/** Windows opened by clicks, picture files, arrangement, motion, and results that must not be false. */
import { expect, test as base, type Browser } from '@playwright/test';
import { createServer } from 'node:http';
import { PNG } from 'pngjs';
import { ALL_AREAS } from '../lib/areas.ts';
import { readSpec, type FigmaNode, type Spec } from '../lib/baseline.ts';
import { collectStates } from '../lib/looks.ts';
import { captureSite } from '../lib/site.ts';
import { businessReport } from '../server/report.ts';
import { validateSite } from '../lib/validate-site.ts';

const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5), 16) / 255 });
const fill = (hex: string) => [{ type: 'SOLID', color: rgb(hex) }];
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const text = (id: string, characters: string, at: ReturnType<typeof box>, extra: object = {}): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: at, fills: fill('#111111'),
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 400, lineHeightPx: 20, letterSpacing: 0, ...extra },
});
const frame = (children: FigmaNode[]): FigmaNode => ({
  id: '1:1', name: 'Page', type: 'FRAME', absoluteBoundingBox: box(0, 0, 800, 600), fills: fill('#ffffff'), children,
});
const specOf = (children: FigmaNode[]) => readSpec({ id: '1:1', name: 'Page', document: frame(children) });
const blank = (width: number, height: number, paint = 255) => {
  const png = new PNG({ width, height });
  png.data.fill(paint);
  return PNG.sync.write(png);
};
const document_ = (body: string) =>
  `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:16px/20px Arial;color:#111}p{margin:0;position:absolute}</style><body>${body}`;

type Site = { url: string; body: string; seen: string[] };
const test = base.extend<{ site: Site }>({
  site: async ({}, use) => {
    const site: Site = { url: '', body: '', seen: [] };
    const server = createServer((req, res) => {
      site.seen.push(`${req.method} ${req.url}`);
      const picture = req.url!.match(/^\/(\d+)x(\d+)\.png/);
      if (picture) return void res.writeHead(200, { 'content-type': 'image/png' }).end(blank(Number(picture[1]), Number(picture[2]), 120));
      if (req.url !== '/') return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'text/html' }).end(document_(site.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    await use(site);
    server.closeAllConnections();
    server.close();
  },
});

const check = (browser: Browser, url: string, spec: Spec, areas = ALL_AREAS, extra: object = {}) =>
  validateSite(browser, blank(800, 600), spec, { url, scale: 1, viewport: { width: 800, height: 600 }, fullPage: false, areas, ...extra });

/** A consent tool as sites use it: a banner, and a preference window opened from the footer. */
const CONSENT = `<main><h1>Shop</h1></main>
  <a class="link-button" href="#" onclick="setTimeout(() => preferences.style.display = 'block', 600); return false">Cookie preferences</a><br>
  <a class="dead-link" href="#" onclick="return false">Cookie settings</a><br>
  <button aria-haspopup="dialog" onclick="offer.hidden = false">Open our offer</button>
  <div id="offer" role="dialog" aria-modal="true" aria-label="Spring offer" hidden style="position:fixed;inset:80px;background:#fee"><h2>Spring offer</h2><button aria-label="Close" onclick="offer.hidden = true">×</button></div>
  <div><button class="dot active" aria-label="Go to slide 1" onclick="show(1)">1</button><button class="dot" aria-label="Go to slide 2" onclick="show(2)">2</button></div>
  <p id="slide" style="position:static">Slide 1</p>
  <div role="tablist"><button role="tab" aria-selected="true">Only tab</button></div>
  <script>function show(n) { slide.textContent = 'Slide ' + n + (n > 1 ? ' with more to read' : ''); }</script>
  <div id="onetrust-consent-sdk">
    <div id="onetrust-banner-sdk" style="position:fixed;left:0;right:0;bottom:0;height:90px;background:#f00">We use cookies <button onclick="fetch('/accepted')">Accept All</button></div>
    <div id="preferences" role="dialog" aria-modal="true" style="display:none;position:fixed;left:150px;top:60px;width:500px;height:400px;background:#fff;border:1px solid">
      <h2>Cookie and Related Technologies</h2><button aria-label="Close" onclick="preferences.style.display = 'none'">×</button>
      <button onclick="fetch('/accepted')">Accept All</button><button onclick="fetch('/declined')">Decline All</button></div></div>`;

test('says true when a click opens its window, and false when none opens', async ({ browser, site }) => {
  test.setTimeout(90_000);
  site.body = CONSENT;
  const { checks, motion, stage } = await check(browser, site.url, specOf([]), ['interaction'], { clicks: [] });
  const click = (name: string) => motion!.clicks!.find((c) => c.label.includes(name))!;
  expect(click('Cookie preferences')).toMatchObject({ result: 'reacts', window: { opened: true, title: 'Cookie and Related Technologies' } });
  expect(click('Cookie settings')).toMatchObject({ result: 'nothing', window: { opened: false } });
  expect(click('Open our offer')).toMatchObject({ window: { opened: true, title: 'Spring offer' } });
  // The second slide's dot is the one that can show a change.
  expect(click('Go to slide').label).toContain('Go to slide 2');
  expect(click('Go to slide').result).toBe('reacts');
  expect(click('Only tab').result).toBe('current');
  const row = (name: string) => checks!.rows.find((r) => r.element.includes(name));
  expect(row('Cookie preferences')).toMatchObject({ property: 'Opens a window', expected: 'True', actual: 'True: “Cookie and Related Technologies” opened', ok: true });
  expect(row('Cookie settings')).toMatchObject({ property: 'Opens a window', actual: 'False: no window opened', ok: false });
  expect(row('Only tab')).toMatchObject({ ok: true });
  expect(checks!.findings.find((f) => f.title.startsWith('No window opens'))).toMatchObject({ priority: 'must' });
  // Nothing was accepted or declined, and the banner stayed out of the screenshot.
  expect(site.seen.filter((r) => /accepted|declined/.test(r))).toEqual([]);
  const { data } = PNG.sync.read(stage);
  expect(data.some((_, i) => i % 4 === 0 && data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0)).toBe(false);
});

/** A consent tool that keeps its banner and its preferences in one element, inside a shadow root. */
const SHADOW = `<div style="height:900px"></div><a href="#" aria-haspopup="true" onclick="event.preventDefault(); consent.open()">Cookie preferences</a>
  <aside id="holder" class="consent-banner"></aside>
  <script>
    const root = holder.attachShadow({ mode: 'open' });
    root.innerHTML = '<div role="dialog" style="position:fixed;left:0;right:0;bottom:0;height:100px;background:#f00">We use cookies</div>';
    holder.style.cssText = 'position:fixed;left:0;bottom:0;width:100%;height:100px';
    window.consent = { open() {
      holder.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%';
      root.firstChild.style.cssText = 'position:fixed;left:100px;top:50px;width:600px;height:450px;background:#fff';
      root.firstChild.innerHTML = '<h2>Your cookie choices</h2><button aria-label="Close" onclick="this.getRootNode().host.remove()">x</button>';
    } };
  </script>`;

test('sees a preferences window that shares its element with the banner', async ({ browser, site }) => {
  site.body = SHADOW;
  const { motion, stage } = await check(browser, site.url, specOf([]), ['interaction'], { clicks: [] });
  expect(motion!.clicks).toMatchObject([{ result: 'reacts', window: { opened: true, title: 'Your cookie choices' } }]);
  const { data } = PNG.sync.read(stage);
  expect(data.some((_, i) => i % 4 === 0 && data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0)).toBe(false);
});

const PICTURES = `
  <img src="/40x30.png" style="position:absolute;left:0;top:0;width:200px;height:150px">
  <img src="/1600x1200.png" style="position:absolute;left:220px;top:0;width:100px;height:75px">
  <img src="/200x200.png" style="position:absolute;left:340px;top:0;width:200px;height:100px">
  <img src="/gone.png" alt="Team" style="position:absolute;left:560px;top:0;width:150px;height:100px">
  <img src="/400x300.png" style="position:absolute;left:0;top:200px;width:200px;height:150px">
  <img src="/300x300.png" style="position:absolute;left:220px;top:200px;width:200px;height:100px;object-fit:cover">
  <div style="position:absolute;left:440px;top:200px;width:300px;height:200px;background:url(/60x40.png) center/cover"></div>`;

test('highlights pictures that are pixelated, oversized, stretched or missing', async ({ browser, site }) => {
  site.body = PICTURES;
  const { checks } = await check(browser, site.url, specOf([]), ['image', 'health']);
  const found = checks!.rows.filter((r) => r.area === 'image').map((r) => [r.element, r.ok ? 'fine' : r.property]).sort();
  expect(found).toEqual([
    ['1600x1200.png', 'Oversized image file'], ['200x200.png', 'Stretched image'], ['300x300.png', 'fine'], ['400x300.png', 'fine'],
    ['40x30.png', 'Pixelated image'], ['60x40.png', 'Pixelated image'], ['gone.png', 'Image did not load'],
  ]);
  const finding = (start: string) => checks!.findings.find((f) => f.title.startsWith(start))!;
  expect(finding('Pixelated image').priority).toBe('must');
  expect(finding('Pixelated image').detail).toMatch(/enlarged 5\.0 times/);
  expect(finding('Oversized image file').priority).toBe('should');
  expect(finding('Image did not load').places[0].site).toMatchObject({ x: 560, width: 150 });
  // Each broken picture is listed once.
  expect(checks!.findings.filter((f) => f.title.includes('gone.png'))).toHaveLength(1);
});

test('a file that is only just big enough is soft on a high-resolution phone', async ({ browser, site }) => {
  site.body = '<img src="/210x140.png" style="width:200px">';
  const { checks } = await check(browser, site.url, specOf([]), ['image'], { profile: 'iPhone 14', cssPixels: true });
  expect(checks!.rows.filter((r) => !r.ok).map((r) => r.property)).toEqual(['Soft on high-resolution screens']);
});

test('says when a picture is clearly bigger than designed', async ({ browser, site }) => {
  site.body = '<img src="/800x600.png" style="position:absolute;left:20px;top:20px;width:320px;height:240px">';
  const spec = specOf([{ id: '2:1', name: 'Photo', type: 'RECTANGLE', absoluteBoundingBox: box(20, 20, 240, 180), fills: [{ type: 'IMAGE', imageRef: 'a' }] }]);
  const { checks } = await check(browser, site.url, spec, ['image', 'size']);
  expect(checks!.rows.find((r) => r.property === 'Image bigger than in the design')).toMatchObject({ area: 'image', expected: '240 × 180', actual: '320 × 240', ok: false });
});

test('finds a picture that sits much lower than designed instead of calling it missing', async ({ browser, site }) => {
  // The design draws something above the picture that the page does not show, such as an open menu.
  site.body = '<img src="/240x180.png" style="position:absolute;left:20px;top:380px;width:240px;height:180px">';
  const spec = specOf([{ id: '2:1', name: 'Photo', type: 'RECTANGLE', absoluteBoundingBox: box(20, 20, 240, 180), fills: [{ type: 'IMAGE', imageRef: 'a' }] }]);
  const design = new PNG({ width: 800, height: 600 });
  design.data.fill(255);
  for (let y = 20; y < 200; y++) for (let x = 20; x < 260; x++) design.data.set([120, 120, 120, 120], (y * 800 + x) * 4);
  const { checks } = await validateSite(browser, PNG.sync.write(design), spec, { url: site.url, scale: 1, viewport: { width: 800, height: 600 }, fullPage: false, areas: ['image'] });
  expect(checks!.rows.filter((r) => !r.ok)).toEqual([]);
  expect(checks!.rows.find((r) => r.property === 'Picture')).toMatchObject({ ok: true, site: { y: 380 } });
});

const card = (id: string, x: number, label: string): FigmaNode => ({
  id, name: label, type: 'FRAME', absoluteBoundingBox: box(x, 56, 200, 100), fills: fill('#dddddd'),
  children: [text(`${id}t`, label, box(x + 12, 68, 150, 20))],
});
const ROW: FigmaNode = {
  id: '3:1', name: 'Cards', type: 'FRAME', absoluteBoundingBox: box(20, 40, 456, 132), fills: fill('#eeeeee'),
  layoutMode: 'HORIZONTAL', itemSpacing: 24, paddingTop: 16, paddingBottom: 16, paddingLeft: 16, paddingRight: 16,
  children: [card('3:2', 36, 'First card'), card('3:3', 260, 'Second card')],
};
const NOTE = text('4:1', 'A longer note that takes two lines in this narrow box', box(20, 220, 220, 40), { textAlignHorizontal: 'CENTER' });
const cards = ({ gap = 24, padding = 16, stacked = false, align = 'center' } = {}) => `
  <div style="position:absolute;left:20px;top:40px;width:${stacked ? 232 : 456}px;background:#eee;padding:${padding}px;box-sizing:border-box;display:flex;flex-direction:${stacked ? 'column' : 'row'};gap:${gap}px">
    ${['First card', 'Second card'].map((t) => `<div style="width:200px;height:100px;background:#ddd;position:relative;flex:none"><p style="left:12px;top:12px">${t}</p></div>`).join('')}</div>
  <p style="left:20px;top:220px;width:220px;text-align:${align}">A longer note that takes two lines in this narrow box</p>`;

test('compares gaps, padding, direction and text alignment with auto layout', async ({ browser, site }) => {
  const spec = specOf([ROW, NOTE]);
  expect(spec.layouts).toMatchObject([{ direction: 'row', gap: 24, padding: { left: 16 } }]);
  const run = async (change: Parameters<typeof cards>[0]) => {
    site.body = cards(change);
    const { checks } = await check(browser, site.url, spec, ['spacing', 'alignment']);
    return checks!;
  };
  const right = await run({});
  const arrangement = right.rows.filter((r) => /Gap|Padding|direction|alignment/i.test(r.property));
  expect([...new Set(arrangement.map((r) => r.property))].sort()).toEqual(['Gap between items', 'Layout direction', 'Padding bottom', 'Padding left', 'Padding right', 'Padding top', 'Text alignment']);
  expect(arrangement.filter((r) => !r.ok)).toEqual([]);

  const wide = await run({ gap: 48, padding: 40, align: 'left' });
  expect(wide.rows.find((r) => r.property === 'Gap between items')).toMatchObject({ expected: '24px', actual: '48px', ok: false });
  expect(wide.rows.find((r) => r.property === 'Padding left')).toMatchObject({ expected: '16px', actual: '40px', ok: false });
  expect(wide.rows.find((r) => r.property === 'Text alignment')).toMatchObject({ expected: 'Center', actual: 'Left', ok: false });
  // Each says what Figma has, where in the JSON, and what was measured on both sides.
  const gap = wide.findings.find((f) => f.title === 'Gap differs: “First card” → “Second card”')!;
  expect(gap.places[0]).toMatchObject({ layer: { id: '3:1', name: 'Cards' }, json: 'itemSpacing', expected: '24px', actual: '48px', gap: { axis: 'x' } });
  expect(gap.places[0].reason).toBe('Figma puts 24px between these two (layer “Cards” spaces its items that far apart). In Figma “First card” ends at 236px and “Second card” starts at 260px from the left. On the site they end at 260px and start at 308px, leaving 48px: 24px more.');
  expect(right.rows.find((r) => r.property === 'Padding left')).toMatchObject({ json: 'paddingLeft', expected: '16px' });

  const stacked = await run({ stacked: true });
  // A spacing is reported only when the measured design agrees with what the JSON writes.
  const odd = specOf([{ ...ROW, itemSpacing: 90 }]);
  site.body = cards({ gap: 48 });
  expect((await check(browser, site.url, odd, ['spacing'])).checks!.rows.filter((r) => r.property === 'Gap between items')).toEqual([]);

  expect(stacked.rows.find((r) => r.property === 'Layout direction' && !r.ok)).toMatchObject({ expected: 'Side by side', actual: 'One below the other' });
});

test('a gap the design splits between the layout and the items inside is compared as a whole', async ({ browser, site }) => {
  const part = (id: string, y: number, label: string): FigmaNode => ({
    id, name: label, type: 'FRAME', absoluteBoundingBox: box(20, y, 300, 80), children: [text(`${id}t`, label, box(20, y + 10, 200, 20))],
  });
  const column: FigmaNode = {
    id: '5:1', name: 'Stack', type: 'FRAME', absoluteBoundingBox: box(20, 40, 300, 240), fills: fill('#ffffff'),
    layoutMode: 'VERTICAL', itemSpacing: 80, children: [part('5:2', 40, 'Upper block'), part('5:3', 200, 'Lower block')],
  };
  const spec = specOf([column]);
  const page = (lowerTop: number) =>
    `<p style="left:20px;top:50px;width:200px">Upper block</p><p style="left:20px;top:${lowerTop}px;width:200px">Lower block</p>`;
  // The site builds the same total from other margins: right.
  site.body = page(210);
  const right = (await check(browser, site.url, spec, ['spacing'])).checks!.rows.find((r) => r.property === 'Gap between items');
  expect(right).toMatchObject({ expected: '140px', ok: true });
  expect(right!.reason).toContain('80px is the spacing of layer “Stack” and 60px is space inside the items');
  // 25px more in total is wrong, even though the layout's own spacing was not measured.
  site.body = page(235);
  expect((await check(browser, site.url, spec, ['spacing'])).checks!.rows.find((r) => r.property === 'Gap between items')).toMatchObject({ expected: '140px', actual: '165px', ok: false });
});

test('says which margins and paddings on the site make up a gap that differs', async ({ browser, site }) => {
  const stack: FigmaNode = {
    id: '6:1', name: 'Stack', type: 'FRAME', absoluteBoundingBox: box(20, 40, 200, 224), fills: fill('#eeeeee'),
    layoutMode: 'VERTICAL', itemSpacing: 24,
    children: [card('6:2', 20, 'First card'), card('6:3', 20, 'Second card')].map((c, i) => ({
      ...c, absoluteBoundingBox: box(20, 40 + i * 124, 200, 100), children: [text(`${c.id}t`, i ? 'Second card' : 'First card', box(32, 52 + i * 124, 150, 20))],
    })),
  };
  const spec = specOf([stack]);
  // Flex children do not merge their margins: 30px below the first and 10px above the second.
  site.body = `<div style="position:absolute;left:20px;top:40px;width:200px;display:flex;flex-direction:column">
    <div style="height:100px;background:#ddd;margin-bottom:30px;position:relative"><p style="left:12px;top:12px">First card</p></div>
    <div style="height:100px;background:#ddd;margin-top:10px;position:relative"><p style="left:12px;top:12px">Second card</p></div></div>`;
  const row = (await check(browser, site.url, spec, ['spacing'])).checks!.rows.find((r) => r.property === 'Gap between items');
  expect(row).toMatchObject({ expected: '24px', actual: '40px', ok: false });
  expect(row!.reason).toContain('The site builds its 40px from');
  expect(row!.reason).toContain('30px margin below');
  expect(row!.reason).toContain('10px margin above');
  expect(row!.reason).not.toContain('margins that merge');
});

test('sees what moves while the page loads and scrolls', async ({ browser, site }) => {
  site.body = `<style>@keyframes arrive { from { opacity: 0 } } h1 { animation: arrive .2s } .reveal { opacity: 0; transition: opacity .3s } .reveal.on { opacity: 1 }</style>
    <h1>Shop</h1><div style="height:1500px"></div><div class="reveal">Later</div><div id="waved">Wave</div><div style="height:600px"></div>
    <script>
      if (matchMedia('(prefers-reduced-motion: no-preference)').matches) {
        new IntersectionObserver((seen) => seen.forEach((e) => e.isIntersecting && e.target.classList.add('on'))).observe(document.querySelector('.reveal'));
        waved.animate([{ transform: 'translateX(40px)' }, { transform: 'none' }], 250);
      }
    </script>`;
  const { motion } = await captureSite(browser, { url: site.url, viewport: { width: 800, height: 600 }, fullPage: true, scale: 1, motion: [] });
  const names = motion!.animations.map((a) => a.name).sort();
  expect(names).toEqual(['arrive', 'script animation', 'transition as the page loads or scrolls']);
});

test('a hover the mouse cannot hold is still tested', async ({ browser, site }) => {
  // As when a person's own pointer takes over: the element stops being hovered.
  site.body = `<style>a { position:absolute; left:40px; top:40px; color:#00f } a:hover { color:#f00 }</style>
    <a href="#" onmouseenter="cover.style.display='block'; setTimeout(() => cover.style.display='none', 1500)">Slippery</a>
    <div id="cover" style="display:none;position:fixed;inset:0"></div>`;
  const { motion, warnings } = await captureSite(browser, { url: site.url, viewport: { width: 800, height: 600 }, fullPage: false, scale: 1, motion: [] });
  const link = motion!.hovered.find((h) => h.text === 'Slippery')!;
  expect(link).toMatchObject({ hoverTested: true, hoverForced: true });
  expect(link.changes.join()).toContain('text colour #0000ff → #ff0000');
  expect(warnings.join()).toContain('mouse could not stay');
});

const drawing: FigmaNode = { id: 'v', name: 'Arrow', type: 'VECTOR', absoluteBoundingBox: box(0, 0, 10, 10), strokes: fill('#0042d7'), strokeWeight: 1.6 };
const link = (id: string, type: string, name: string, color: string, stroke: string, extra: object = {}): FigmaNode => ({
  id, name, type, absoluteBoundingBox: box(20, 20, 120, 20), ...extra,
  children: [
    { ...text(`${id}t`, 'Learn more', box(20, 20, 90, 20)), fills: fill(color) },
    { id: `${id}i`, name: 'Icon', type: 'FRAME', absoluteBoundingBox: box(120, 25, 10, 10), children: [{ ...drawing, id: `${id}v`, strokes: fill(stroke) }] },
  ],
});
const LIBRARY: FigmaNode = {
  id: '9:0', name: 'Library', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 400),
  children: [{
    id: '9:1', name: 'Links', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 400, 200),
    children: [link('9:2', 'COMPONENT', 'State=Default', '#0042d7', '#0042d7'), link('9:3', 'COMPONENT', 'State=Hover', '#161d70', '#161d70')],
  }],
};

test('does not read an icon’s lines as a border, or judge a recoloured copy by other colours', () => {
  const placed = (color: string) => frame([link('2:1', 'INSTANCE', 'Links', color, color, { componentProperties: { State: { type: 'VARIANT', value: 'Default' } } })]);
  const read = (color: string) =>
    readSpec({ id: '1:1', name: 'Page', document: placed(color) }, { states: collectStates([placed(color), LIBRARY]) }).components[0];
  const normal = read('#0042d7');
  expect(normal.hover).toMatchObject({ textColor: [22, 29, 112, 1] });
  expect(normal.hover!.border).toBeUndefined();
  // White on a blue card: the design drew no hover for that.
  expect(read('#ffffff').hover).toBeUndefined();
});

test('finds a divider drawn on one side, and colours that moved down the page', async ({ browser, site }) => {
  const spec = specOf([
    {
      id: '5:1', name: 'Bar', type: 'FRAME', absoluteBoundingBox: box(0, 0, 800, 60), fills: fill('#ffffff'), strokes: fill('#cccccc'), strokeWeight: 1,
      individualStrokeWeights: { top: 0, right: 0, bottom: 1, left: 0 }, children: [],
    },
    {
      id: '5:2', name: 'Button', type: 'FRAME', absoluteBoundingBox: box(40, 200, 160, 40),
      fills: [{ type: 'GRADIENT_LINEAR', gradientStops: [{ position: 0, color: rgb('#161d70') }, { position: 1, color: rgb('#155dfc') }] }],
      children: [{ ...text('5:3', 'Contact us', box(70, 210, 100, 20)), fills: fill('#ffffff') }],
    },
  ]);
  // A taller header pushes the button 90px down and 60px right.
  site.body = `<div style="width:800px;height:59px;background:#fff;border-bottom:1px solid #ccc"></div>
    <div style="position:absolute;left:100px;top:290px;width:160px;height:40px;background:linear-gradient(90deg,#161d70,#155dfc)"><p style="left:30px;top:10px;color:#fff">Contact us</p></div>`;
  const { checks } = await check(browser, site.url, spec, ['color', 'border']);
  expect(checks!.rows.find((r) => r.property === 'Gradient')).toMatchObject({ ok: true });
  expect(checks!.rows.find((r) => r.property === 'Border' && r.element === 'Bar')).toMatchObject({ ok: true });
});

/** A design with one button that has a hover design, one without, and a carousel arrow. */
const state = (id: string, name: string, children: FigmaNode[], extra: object = {}): FigmaNode => ({ id, name, type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 160, 40), children, ...extra });
const arrowShape = (color: string): FigmaNode => ({ id: `v${color}`, name: 'Vector', type: 'VECTOR', absoluteBoundingBox: box(0, 0, 40, 40), fills: fill(color) });
const STATES: FigmaNode = {
  id: '9:0', name: 'Library', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 400),
  children: [
    {
      id: '9:1', name: 'Button', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 400, 100),
      children: [
        state('9:2', 'State=Default', [], { fills: fill('#0042d7') }),
        state('9:3', 'State=Hover', [], { fills: fill('#161d70') }),
      ],
    },
    {
      id: '9:4', name: 'Arrow', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 100, 400, 100),
      children: [
        { ...state('9:5', 'State=Default', [arrowShape('#78d9e8')]), absoluteBoundingBox: box(0, 100, 40, 40) },
        { ...state('9:6', 'State=Hover', [arrowShape('#ffffff')]), absoluteBoundingBox: box(0, 100, 40, 40) },
      ],
    },
  ],
};
const instance = (id: string, name: string, at: ReturnType<typeof box>, children: FigmaNode[], extra: object = {}): FigmaNode => ({
  id, name, type: 'INSTANCE', absoluteBoundingBox: at, children, componentProperties: { State: { type: 'VARIANT', value: 'Default' } }, ...extra,
});
const PLACED = frame([
  instance('2:1', 'Button', box(20, 20, 160, 40), [{ ...text('2:1t', 'Read more', box(50, 30, 100, 20)), fills: fill('#ffffff') }], { fills: fill('#0042d7') }),
  { id: '2:2', name: 'Panel', type: 'FRAME', absoluteBoundingBox: box(20, 90, 300, 120), fills: fill('#0042d7'), children: [instance('2:3', 'Arrow', box(40, 130, 40, 40), [{ ...arrowShape('#78d9e8'), absoluteBoundingBox: box(40, 130, 40, 40) }])] },
  text('2:4', 'Cookie preferences', box(20, 240, 160, 20)),
]);

const shop = ({ arrowHover = '#fff' } = {}) => `<style>
  a, button { position:absolute; border:0; padding:0; font:16px/20px Arial }
  #more { left:20px; top:20px; width:160px; height:40px; background:#0042d7; color:#fff; text-align:center; line-height:40px } #more:hover { background:#161d70 }
  #panel { position:absolute; left:20px; top:90px; width:300px; height:120px; background:#0042d7 }
  #next { left:40px; top:130px; width:40px; height:40px; background:none } #next svg { fill:#78d9e8; display:block } #next:hover svg { fill:${arrowHover} }
  #other { left:500px; top:300px; width:120px; height:40px } #other:hover { background:#f00 }
  </style><a id="more" href="#">Read more</a><div id="panel"></div>
  <button id="next" aria-label="Next slide" onclick="this.dataset.n=1; note.textContent='Slide two'"><svg width="40" height="40"><path d="M2 14h20V4l16 16-16 16V26H2z"/></svg></button>
  <a href="#" style="left:20px;top:240px" onclick="d.hidden=false;return false">Cookie preferences</a>
  <div id="d" role="dialog" hidden style="position:fixed;inset:100px;background:#fff;border:1px solid"><h2>Choices</h2><button aria-label="Close" onclick="d.hidden=true" style="top:10px;right:10px">x</button></div>
  <button id="other" aria-expanded="false">Not designed</button><p id="note" style="left:500px;top:380px"></p>
  <img src="/gone.png" alt="Stray" style="position:absolute;left:400px;top:420px;width:100px;height:80px"><div style="position:absolute;left:0;top:500px;width:1400px;height:10px"></div>
  <script>missing()</script>`;

test('checks nothing that the Figma data does not describe', async ({ browser, site }) => {
  test.setTimeout(90_000);
  const spec = readSpec({ id: '1:1', name: 'Page', document: PLACED }, { states: collectStates([PLACED, STATES]) });
  const run = async (change = {}) => {
    site.body = shop(change);
    return check(browser, site.url, spec, ALL_AREAS, { figmaOnly: true, clicks: [] });
  };
  const { checks, motion } = await run();
  // Hover is tried on every control, the designed ones and the others; clicks on designed controls only.
  const hoveredLabels = motion!.hovered.map((h) => h.label.split(' ')[0]);
  expect(hoveredLabels).toEqual(expect.arrayContaining(['a#more', 'button#next', 'button#other']));
  // What Figma does not describe is seen, never judged: it gets no row of its own.
  expect(checks!.rows.filter((r) => r.element.includes('Not designed'))).toEqual([]);
  expect(motion!.clicks!.map((c) => c.label)).not.toContainEqual(expect.stringContaining('Not designed'));
  expect(motion!.clicks!.find((c) => c.label.includes('Cookie preferences'))).toMatchObject({ window: { opened: true } });
  expect(motion!.clicks!.some((c) => c.label.includes('Next slide'))).toBe(true);
  const hover = checks!.rows.filter((r) => r.property.startsWith('Hover'));
  expect(hover.map((r) => [r.property, r.ok]).sort()).toEqual([['Hover background', true], ['Hover icon colour', true]]);
  // No page health, no list of extras, no stray pictures, text or animations.
  expect(checks!.extras).toBeUndefined();
  expect(checks!.areas).not.toContain('health');
  expect(checks!.rows.filter((r) => r.area === 'health' || /gone\.png|Stray|Not designed/.test(r.element))).toEqual([]);
  expect(checks!.extraText).toEqual([]);
  expect(motion!.animations).toEqual([]);

  // Distances Figma does not write down are left out. Where each layer stands it does write down.
  expect(checks!.rows.filter((r) => /^Distance/.test(r.property))).toEqual([]);
  expect(checks!.rows.filter((r) => r.property === 'Horizontal position').map((r) => [r.element, r.ok])).toEqual([['Read more', true], ['Arrow', true], ['Cookie preferences', true]]);

  // Every result carries what the Figma data says, and where it says it.
  const arrow = checks!.motion!.elements.find((e) => e.label.startsWith('button#next'))!;
  expect(arrow.verified!.hover!.design).toMatchObject({ from: 'State=Hover (9:6)', values: [{ property: 'icon colour', rest: '#78d9e8', wanted: '#ffffff', ok: true }] });
  const button = checks!.inventory.find((i) => i.group === 'Hover and animation' && i.value.includes('Button'))!;
  expect(button).toMatchObject({ from: 'State=Hover (9:3)', values: [{ property: 'background', rest: '#0042d7', wanted: '#161d70', site: '#161d70', ok: true }] });
  // The design draws no active or focus state, so none is tried.
  expect(checks!.motion!.elements.every((e) => !e.changes.pressed && !e.changes.focus)).toBe(true);

  // On another width of the same kind of screen, the icon without words is still found and judged.
  site.body = shop({ arrowHover: '#cae3f6' });
  const narrower = await check(browser, site.url, spec, ALL_AREAS, { figmaOnly: true, positional: false, viewport: { width: 700, height: 600 } });
  expect(narrower.checks!.rows.find((r) => r.property === 'Hover icon colour')).toMatchObject({ element: 'Arrow', expected: '#ffffff', ok: false });

  // An approval given to one element is not applied to another that merely reads the same.
  site.body = shop();
  const approved = { elements: [{ key: 'a|read more', label: 'button.primary “Read more”', rest: { shadows: [], underline: false }, changes: { hover: ['something else'] }, styles: {} }], animations: [] };
  const other = await check(browser, site.url, spec, ALL_AREAS, { figmaOnly: true, approved });
  expect(other.checks!.rows.filter((r) => r.property.includes('(approved)'))).toEqual([]);

  const wrong = await run({ arrowHover: '#78d9e8' });
  expect(wrong.checks!.rows.find((r) => r.property.startsWith('Hover') && r.element === 'Arrow')).toMatchObject({ ok: false });
});

test('lists alt text beside a Figma design, without changing the result', async ({ browser, site }) => {
  const spec = specOf([text('2:1', 'Hello', box(20, 20, 100, 20))]);
  const drawn = `data:image/png;base64,${blank(40, 40, 90).toString('base64')}`;
  const page = (alt: string) => `<title>t</title><p style="position:absolute;left:20px;top:20px;margin:0;font:16px/20px Arial;color:#111">Hello</p><img src="${drawn}" ${alt} style="position:absolute;left:200px;top:200px">`;
  const run = async (alt: string) => {
    site.body = page(alt);
    return check(browser, site.url, spec, ALL_AREAS, { figmaOnly: true });
  };
  const [without, named] = [await run(''), await run('alt="A grey square"')];
  expect(without.alt!.map((r) => r.property)).toEqual(['Alt text is missing']);
  expect(named.alt!.map((r) => [r.property, r.ok])).toEqual([['Alt text', true]]);
  expect([without.verdict, without.checks!.counts]).toEqual([named.verdict, named.checks!.counts]);
  const report = businessReport({
    url: site.url, checkedAt: new Date().toISOString(), design: { exportName: 'e', frameName: 'Page' }, verdict: without.verdict, checks: without.checks!, warnings: [],
    designPng: blank(800, 600), stagePng: without.stage, scale: 1, alt: without.alt, altCounts: false,
  });
  expect(report).toContain('Alt text: 1 missing, 0 empty, 0 with alt text');
  expect(report).toContain('does not change the result');
});
