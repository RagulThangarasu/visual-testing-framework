/** Banners, cut-off pictures, repeated differences and check levels. */
import { expect, test as base, type Browser } from '@playwright/test';
import { createServer } from 'node:http';
import { readSpec, type FigmaNode } from '../lib/baseline.ts';
import { PRESETS, type Area, type Level } from '../lib/areas.ts';
import { capturePlan } from '../lib/design.ts';
import { changedWords, groupFindings } from '../lib/findings.ts';
import { browserSettings } from '../lib/settings.ts';
import { validateSite } from '../lib/validate-site.ts';
import { businessReport, valuesCsv } from '../server/report.ts';

// A picture with a distinct top and bottom, so stretching or the wrong part shows up.
const art = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="140"><rect width="200" height="100" fill="#d33"/><rect width="100" height="100" fill="#2a7"/><rect y="100" width="200" height="40" fill="#000"/></svg>')}`;
const ROWS = ['First heading', 'Second line', 'Third line', 'Fourth line'];

type Change = { gap?: number; weight?: number; banner?: string; extraHeight?: number; nudge?: number; words?: string[]; colour?: string };

/** Four lines of text and a picture that is taller than the frame showing it. */
const html = ({ gap = 0, weight = 400, banner = '', extraHeight = 0, nudge = 0, words = ROWS, colour = '#111' }: Change = {}) =>
  `<!doctype html><style>body{margin:0;background:#fff;font:16px/24px Arial;color:${colour}}p{position:absolute;margin:0;left:20px;width:200px}</style>
  <main>${words.map((text, i) => `<p style="top:${20 + i * 40 + (i > 0 ? gap : 0) + (i === 3 ? nudge : 0)}px;font-weight:${i ? weight : 400}">${text}</p>`).join('')}
  <div style="position:absolute;left:20px;top:200px;width:200px;height:${100 + extraHeight}px;overflow:hidden"><img src="${art}" style="width:200px;height:140px;display:block"></div></main>${banner}`;

const text = (characters: string, i: number): FigmaNode => ({
  id: `1:${i + 10}`, name: characters, type: 'TEXT', characters,
  absoluteBoundingBox: { x: 20, y: 20 + i * 40, width: 200, height: 24 },
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 400, lineHeightPx: 24, letterSpacing: 0, textAlignHorizontal: 'LEFT' },
  fills: [{ type: 'SOLID', color: { r: 17 / 255, g: 17 / 255, b: 17 / 255, a: 1 } }],
});
const document_: FigmaNode = {
  id: '1:2', name: 'Page', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 400 },
  children: [
    ...ROWS.map(text),
    { id: '1:3', name: 'Hero', type: 'RECTANGLE', absoluteBoundingBox: { x: 20, y: 200, width: 200, height: 100 }, fills: [{ type: 'IMAGE', imageRef: 'a' }] },
  ],
};

async function render(browser: Browser, markup: string) {
  const context = await browser.newContext({ ...browserSettings, viewport: { width: 400, height: 400 } });
  const page = await context.newPage();
  await page.setContent(markup);
  const png = await page.screenshot();
  await context.close();
  return png;
}

type Options = { level?: Level; areas?: Area[]; hidePopups?: boolean; hide?: string[]; figmaOnly?: boolean };
type World = { check: (change?: Change, options?: Options) => ReturnType<typeof validateSite> };

const test = base.extend<World>({
  check: async ({ browser }, use) => {
    let body = '';
    const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(body));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const design = await render(browser, html());
    const spec = readSpec({ id: '1:2', name: 'Page', document: document_ });
    await use((change, options = {}) => {
      body = html(change);
      return validateSite(browser, design, spec, { url, scale: 1, ...capturePlan(spec.size, 1), ...options });
    });
    server.closeAllConnections();
    server.close();
  },
});

const titles = (outcome: Awaited<ReturnType<typeof validateSite>>) => outcome.checks!.findings.map((f) => f.title);

test('measures only the visible part of a picture', async ({ check }) => {
  const outcome = await check();
  expect(outcome.checks!.findings).toEqual([]);
  expect(outcome.verdict).toBe('passed');
});

const COOKIES = `<aside class="x-consent-banner" style="position:fixed;left:0;right:0;top:180px;height:140px;background:#333;color:#fff">We use cookies. <button>Accept</button></aside>`;
// Like many real banners: the words are inside a shadow root.
const SHADOW = `<div style="position:fixed;left:0;right:0;top:180px;height:140px;background:#333" id="cmp"></div>
  <script>cmp.attachShadow({ mode: 'open' }).innerHTML = '<p style="color:#fff">Manage your cookie consent</p>'</script>`;
const MODAL = `<div class="modal-backdrop" style="position:fixed;inset:0;background:rgb(0 0 0 / 60%)"></div>
  <div role="dialog" aria-modal="true" style="position:fixed;left:50px;top:80px;width:300px;height:200px;background:#fc0">Join our newsletter</div>`;

for (const [label, banner] of [['a cookie banner', COOKIES], ['a banner inside a shadow root', SHADOW], ['a pop-up and its shade', MODAL]]) {
  test(`hides ${label} before checking, and says so`, async ({ check }) => {
    const outcome = await check({ banner });
    expect(outcome.checks!.findings).toEqual([]);
    expect(outcome.result.diffPixels).toBe(0);
    expect(outcome.warnings.join(' ')).toContain('hidden before the screenshot');
  });
}

test('keeps pop-ups when asked to', async ({ check }) => {
  const outcome = await check({ banner: COOKIES }, { hidePopups: false });
  expect(outcome.result.diffPixels).toBeGreaterThan(1000);
  expect(outcome.warnings).toEqual([]);
});

test('hides chosen elements, and reports a bad selector', async ({ check }) => {
  const chat = '<div id="chat" style="position:absolute;left:250px;top:20px;width:100px;height:100px;background:#00f">Chat</div>';
  const outcome = await check({ banner: chat }, { hide: ['#chat', '??'] });
  expect(outcome.result.diffPixels).toBe(0);
  expect(outcome.warnings).toEqual(['Hidden as requested: #chat', 'Not a valid selector, so nothing was hidden: ??']);
});

test('reports a shift once, where the spacing changes', async ({ check }) => {
  const outcome = await check({ gap: 20 });
  // Three lines moved, for one reason: only the first of them has the wrong spacing.
  expect(outcome.checks!.summary.spacing).toEqual({ checked: 4, failed: 1 });
  expect(titles(outcome)).toEqual(['20px more space above “Second line”']);
  expect(outcome.checks!.rows.find((r) => !r.ok)).toMatchObject({ area: 'spacing', expected: '40px', actual: '60px' });
  expect(outcome.verdict).toBe('review');
});

test('reports a second change of spacing separately', async ({ check }) => {
  expect(titles(await check({ gap: 20, nudge: 12 }))).toEqual([
    '20px more space above “Second line”',
    '12px more space above “Fourth line”',
  ]);
});

test('reports the same wrong style once, with every place', async ({ check }) => {
  const { checks } = await check({ weight: 700 });
  expect(checks!.findings).toMatchObject([
    { priority: 'should', area: 'typography', title: 'Font weight differs in 3 places', expected: '400', actual: '700' },
  ]);
  expect(checks!.findings[0].places).toHaveLength(3);
});

test('applies the chosen strictness', async ({ check }) => {
  const change = { gap: 5, weight: 700 };
  const standard = await check(change);
  expect(standard.checks!.counts).toEqual({ must: 0, should: 1, minor: 0 }); // 5px is within the limit
  expect(standard.verdict).toBe('review');
  const strict = await check(change, { level: 'strict' });
  expect(strict.checks!.counts).toEqual({ must: 1, should: 0, minor: 1 });
  expect(strict.verdict).toBe('failed');
});

const REWORDED = ['Totally new title', 'Other words here', 'Nothing alike now', 'Zebra quartz jumps'];

test('design only: ignores wording but still checks fonts, colours and spacing', async ({ check }) => {
  const change = { words: REWORDED, weight: 700, colour: '#c00', gap: 20 };
  const outcome = await check(change, { areas: PRESETS.design });
  const { checks } = outcome;
  expect(checks!.findings.filter((f) => f.area === 'content' || f.area === 'image')).toEqual([]);
  expect(checks!.rows.some((r) => r.area === 'content' || r.area === 'image')).toBe(false);
  expect(checks!.extraText).toEqual([]);
  expect(checks!.unchecked).toEqual([]);
  // The lines still in place are matched by position and their styles compared.
  expect(checks!.summary.color).toEqual({ checked: 4, failed: 4 });
  expect(checks!.summary.typography.failed).toBe(3);
  expect(outcome.verdict).toBe('review');
});

test('design only: names the texts it could not compare', async ({ check }) => {
  const { checks } = await check({ words: ROWS.slice(0, 1) }, { areas: PRESETS.design });
  expect(checks!.unchecked).toEqual(ROWS.slice(1));
});

test('checks only what was chosen', async ({ check }) => {
  const change = { words: ['First heading', 'Second line', 'Third line', 'Changed completely'], weight: 700, colour: '#c00', gap: 20 };
  const { checks } = await check(change, { areas: ['color'] });
  expect([...new Set(checks!.rows.map((r) => r.area))]).toEqual(['color']);
  expect([...new Set(checks!.findings.map((f) => f.area))]).toEqual(['color']);
  const content = await check({ weight: 700, gap: 20 }, { areas: PRESETS.content });
  expect(content.checks!.findings).toEqual([]);
  expect(content.verdict).toBe('passed');
});

test('ignores the visual match unless it was chosen', async ({ check }) => {
  const banner = '<div style="position:absolute;left:230px;top:0;width:170px;height:200px;background:#00f"></div>';
  expect((await check({ banner })).verdict).toBe('review');
  expect((await check({ banner }, { areas: ['typography'] })).verdict).toBe('passed');
});

test('lists every value, and writes a safe spreadsheet', async ({ check }) => {
  const { checks } = await check({ weight: 700 });
  const weights = checks!.rows.filter((r) => r.property === 'Font weight');
  expect(weights.map((r) => [r.expected, r.actual, r.ok])).toEqual([
    ['400', '400', true], ['400', '700', false], ['400', '700', false], ['400', '700', false],
  ]);
  const csv = valuesCsv([
    { ...weights[0], element: '=HYPERLINK("https://evil.example")', expected: '-0.48px', actual: 'a "quoted", value' },
  ]);
  expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"")"`);
  expect(csv).toContain('"-0.48px","a ""quoted"", value"');
});

test('names sections by their main heading, looking inside page wrappers', () => {
  const block = (id: string, y: number, words: string, size: number): FigmaNode => ({
    id, name: `Frame ${id}`, type: 'FRAME', absoluteBoundingBox: { x: 0, y, width: 400, height: 200 },
    children: [{ ...text(words, 0), id: `${id}0`, absoluteBoundingBox: { x: 0, y, width: 200, height: 24 }, style: { fontSize: size } }],
  });
  const wrapper: FigmaNode = {
    id: '5:1', name: 'Main', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 400 },
    children: [block('6', 0, 'Welcome', 32), block('7', 200, 'Pricing', 24)],
  };
  const spec = readSpec({ id: '1:2', name: 'Page', document: { ...document_, children: [wrapper] } });
  expect(spec.texts.map((t) => t.section)).toEqual(['Welcome', 'Pricing']);
});

test('names the words that changed', () => {
  expect(changedWords('A provider leverages our secure access.', 'A provider uses our secure access.')).toBe('“leverages” → “uses”');
  expect(changedWords('Group Holdings, Inc. All rights', 'Group. All rights')).toBe('“Group Holdings, Inc.” → “Group.”');
  expect(changedWords('one two', 'one two three')).toBe('“three” added');
});

test('the business report cannot be turned into a script', async ({ check }) => {
  const outcome = await check({ gap: 20 });
  const html_ = businessReport({
    url: 'https://example.com/<script>alert(1)</script>', checkedAt: new Date().toISOString(),
    design: { exportName: 'x', frameName: '<img src=x onerror=alert(1)>' }, verdict: outcome.verdict, checks: outcome.checks!,
    warnings: ['<script>bad()</script>'], designPng: outcome.stage, stagePng: outcome.stage, scale: 1,
  });
  expect(html_).not.toContain('<script>');
  expect(html_).not.toContain('<img src=x');
  expect(html_).toContain('Review before release');
});

test('the lines of one Figma text are one place, and the report lists every place with where to fix it', async ({ check }) => {
  const line = (element: string, id: string, y: number) => ({
    severity: 'warning' as const, area: 'typography' as const, element, section: 'Cards', property: 'Letter spacing', expected: '-0.48px', actual: '0px',
    layer: { id, name: 'Heading' }, json: 'style.letterSpacing', site: { x: 10, y, width: 100, height: 20 },
  });
  const findings = groupFindings({ issues: [line('Mission-critical', '1:2', 0), line('platforms', '1:2', 20), line('End-to-end', '1:3', 60)], extraText: [], level: 'standard', positions: [] });
  expect(findings).toHaveLength(1);
  expect(findings[0].title).toBe('Letter spacing differs in 2 places');
  expect(findings[0].places[0]).toMatchObject({ element: 'Mission-critical platforms', site: { x: 10, y: 0, width: 100, height: 40 } });

  const outcome = await check({ gap: 20 });
  const report = businessReport({
    url: 'https://example.com/', checkedAt: new Date().toISOString(), design: { exportName: 'x', frameName: 'Home' }, verdict: outcome.verdict,
    checks: { ...outcome.checks!, findings }, warnings: [], designPng: outcome.stage, stagePng: outcome.stage, scale: 1,
    source: { fileName: 'File', fileKey: 'abc123', nodeId: '1:1', exportedAt: new Date().toISOString() }, screen: { device: 'Desktop', browser: 'Chrome' },
  });
  for (const text of ['All differences (1)', 'Every check and its status', 'Appendix: every value compared', 'Change letter spacing from 0px to -0.48px in all 2 places below.',
    'End-to-end', 'https://www.figma.com/design/abc123?node-id=1-3']) expect(report).toContain(text);
});

test('left and right positions are checked against Figma, even when only Figma values are checked', async ({ check }) => {
  const shifted = '<style>p:nth-of-type(2){left:90px !important}</style>';
  const outcome = await check({ banner: shifted }, { figmaOnly: true });
  expect(titles(outcome)).toContain('“Second line” is 70px further right');
  const row = outcome.checks!.rows.find((r) => r.property === 'Horizontal position' && !r.ok)!;
  expect(row.expected).toMatch(/^left edge at 20px$/);
  expect(row.actual).toBe('left edge at 90px (70px further right)');
});

test('other words are still found after a banner has pushed the page down', async ({ check }) => {
  // Everything sits 130px lower, and the last line says something else.
  const outcome = await check(
    { banner: '<style>main{display:block;position:relative;top:130px}</style>', words: ['First heading', 'Second line', 'Third line', 'Rewritten entirely'] },
    { figmaOnly: true },
  );
  expect(titles(outcome).join()).toContain('Wording differs: “Fourth line”');
  expect(titles(outcome).join()).not.toContain('Text is missing');
});
