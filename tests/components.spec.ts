/** Component checks against a stand-in Storybook that serves real pages. */
import { expect, test as base } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import type { FigmaNode } from '../lib/baseline.ts';
import { matchStory, parseFrameName, readStoryIndex } from '../lib/components.ts';
import { layersFromFile } from '../lib/figma.ts';
import { browserSettings } from '../lib/settings.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { headlessLauncher } from './support/headless.ts';
import { closePanel, view } from './support/ui.ts';

const STORIES = [
  { id: 'components-button--primary', title: 'Components/Button', name: 'Primary' },
  { id: 'components-button--primary-disabled', title: 'Components/Button', name: 'Primary Disabled' },
  { id: 'components-button--secondary', title: 'Components/Button', name: 'Secondary' },
  { id: 'checkout-empty--default', title: 'Checkout/Empty', name: 'Default' },
];

const CSS = `body{font-family:Arial;background:#fff}
  button{width:128px;height:40px;border:0;border-radius:8px;background:#2563eb;color:#fff;font:700 14px/20px Arial;padding:0}
  button:hover{background:#1d4ed8} button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
  button:disabled{background:#94a3b8}`;
const story = (id: string, colour?: string) =>
  `<!doctype html><style>${CSS}${colour ? `button{background:${colour}}` : ''}</style><body class="sb-show-main sb-main-padded" style="padding:16px">
  <div id="storybook-root"><button${id.endsWith('disabled') ? ' disabled' : ''}>Continue</button></div>`;

/** A 160 × 72 frame with the button in the middle, as Figma would describe it. */
const frame = (id: string, name: string, fill: string): FigmaNode => {
  const colour = (hex: string) => [{ type: 'SOLID', color: { r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5), 16) / 255, a: 1 } }];
  return {
    id, name, type: 'COMPONENT', absoluteBoundingBox: { x: 0, y: 0, width: 160, height: 72 }, fills: colour('#ffffff'),
    children: [
      {
        id: `${id}1`, name: 'Surface', type: 'FRAME', absoluteBoundingBox: { x: 16, y: 16, width: 128, height: 40 }, fills: colour(fill), cornerRadius: 8,
        children: [{
          id: `${id}2`, name: 'Label', type: 'TEXT', characters: 'Continue', absoluteBoundingBox: { x: 16, y: 26, width: 128, height: 20 }, fills: colour('#ffffff'),
          style: { fontFamily: 'Arial', fontSize: 14, fontWeight: 700, lineHeightPx: 20, letterSpacing: 0 },
        }],
      },
    ],
  };
};
const FRAMES = [
  frame('1:1', 'Button/Primary', '#2563eb'),
  frame('1:2', 'Button/Primary/Hover', '#1d4ed8'),
  frame('1:3', 'Button/Primary/Disabled', '#94a3b8'),
  frame('1:4', 'Button/Primary/Focus', '#2563eb'),
];

type World = { storybook: { url: string; colour?: string }; library: { folder: string; id: string } };

const test = base.extend<World>({
  storybook: async ({}, use) => {
    const storybook = { url: '', colour: undefined as string | undefined };
    const server = createServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      if (url.pathname === '/index.json') {
        const entries = Object.fromEntries(STORIES.map((s) => [s.id, { ...s, type: 'story' }]));
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ v: 5, entries: { ...entries, docs: { id: 'x', name: 'Docs', title: 'X', type: 'docs' } } }));
      }
      if (url.pathname !== '/iframe.html') return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'text/html' }).end(story(url.searchParams.get('id')!, storybook.colour));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    storybook.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await use(storybook);
    server.closeAllConnections();
    server.close();
  },
  // An export of four button frames, with pictures drawn separately from the stories.
  library: async ({ browser }, use, testInfo) => {
    const folder = testInfo.outputPath('exports');
    const store = createExportStore(folder);
    const id = store.save(
      { name: 'Library', fileName: 'Library', nodeId: '1:0', images: {}, warnings: [], frames: FRAMES.map((f) => ({ id: f.id, name: f.name, document: f })) },
      'api',
    );
    const context = await browser.newContext({ ...browserSettings, viewport: { width: 160, height: 72 } });
    const page = await context.newPage();
    for (const [i, background] of ['#2563eb', '#1d4ed8', '#94a3b8', '#2563eb'].entries()) {
      const ring = i === 3 ? 'outline:3px solid #93c5fd;outline-offset:2px;' : '';
      await page.setContent(`<body style="margin:0;background:#fff"><div style="position:absolute;left:16px;top:16px;width:128px;height:40px;border-radius:8px;${ring}background:${background};color:#fff;font:700 14px/40px Arial;text-align:center">Continue</div>`);
      store.saveDesign(id, FRAMES[i].id, await page.screenshot());
    }
    await context.close();
    await use({ folder, id });
  },
});

test.describe.configure({ timeout: 90_000 });

test.describe('matching frames to stories', () => {
  const match = (name: string) => matchStory(name, STORIES);
  test('uses the story named after the frame', () => {
    expect(match('Button/Primary').storyId).toBe('components-button--primary');
    expect(match('Button/Secondary/Default').storyId).toBe('components-button--secondary');
    expect(match('Button/Primary/Disabled')).toEqual({ storyId: 'components-button--primary-disabled', theme: undefined });
    expect(match('Checkout/Empty').storyId).toBe('checkout-empty--default');
  });
  test('turns hover, focus and pressed into interactions', () => {
    expect(match('Button / Primary / Hover')).toMatchObject({ storyId: 'components-button--primary', state: 'hover' });
    expect(match('Button/Primary/Active')).toMatchObject({ storyId: 'components-button--primary', state: 'pressed' });
    expect(parseFrameName('Button/Primary/Focus/Dark')).toMatchObject({ state: 'focus', theme: 'dark' });
  });
  test('does not guess', () => {
    expect(match('Button').storyId).toBeUndefined(); // several stories, none the default
    expect(match('IconButton/Primary').storyId).toBeUndefined();
    expect(match('Card/Default').storyId).toBeUndefined();
  });
  test('reads old and new story lists', () => {
    expect(readStoryIndex({ stories: { a: { id: 'a--b', kind: 'A', name: 'B' } } })).toEqual([{ id: 'a--b', title: 'A', name: 'B' }]);
    expect(readStoryIndex('nonsense')).toEqual([]);
  });
});

test('splits a Figma component set into one frame per variant', () => {
  const variant = (id: string, name: string) => ({ ...frame(id, name, '#2563eb'), type: 'COMPONENT' });
  const layers = layersFromFile({
    name: 'Lib',
    document: { type: 'DOCUMENT', children: [{ type: 'CANVAS', name: 'Page', children: [
      { id: '9:1', name: 'Button', type: 'COMPONENT_SET', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 90 },
        children: [variant('9:2', 'Variant=Primary, State=Default'), variant('9:3', 'Variant=Primary, State=Hover')] },
    ] }] },
  });
  expect(layers.frames.map((f) => f.name)).toEqual(['Button/Primary/Default', 'Button/Primary/Hover']);
});

test('compares each state with its frame, and finds a wrong colour', async ({ library, storybook }, testInfo) => {
  const app = createApp({ exportDir: library.folder, launch: headlessLauncher() });
  try {
    const found = await app.service.findStories({ exportId: library.id, storybook: `${storybook.url}/iframe.html` });
    expect(found.frames.map((f) => [f.storyId, f.state])).toEqual([
      ['components-button--primary', undefined], ['components-button--primary', 'hover'],
      ['components-button--primary-disabled', undefined], ['components-button--primary', 'focus'],
    ]);
    const check = async () => {
      const { suiteId } = app.service.startComponents({
        exportId: library.id, storybook: found.storybook,
        items: found.frames.map(({ frameId, storyId, state }) => ({ frameId, storyId, state })),
      });
      await app.service.idle();
      return app.service.suite(suiteId);
    };
    const good = await check();
    for (const item of good.items) {
      const run = app.service.run(item.runId);
      expect([item.target.device, item.error, run.result?.stageSize, run.checks?.findings]).toEqual([item.target.device, undefined, { width: 160, height: 72 }, []]);
      expect(item.verdict, item.target.device).toBe('passed');
    }
    storybook.colour = '#e0562b';
    const bad = await check();
    const first = app.service.run(bad.items[0].runId);
    expect(first.checks!.findings).toContainEqual(expect.objectContaining({ area: 'color', expected: '#2563eb', actual: '#e0562b' }));
    expect(bad.items[0].verdict).toBe('failed');
    expect(await app.service.suiteReport(good.id, 'html')).toContain('Component check');
  } finally {
    await app.close();
  }
});

test('runs from the command line and fails on a mismatch', async ({ library, storybook }, testInfo) => {
  const cwd = testInfo.outputPath('cli');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(cwd, { recursive: true });
  const run = () =>
    new Promise<{ code: number; out: string }>((done) =>
      execFile(process.execPath, [path.resolve('scripts/components.ts'), path.join(library.folder, library.id), storybook.url, '--browsers', 'Chrome,Firefox'],
        { cwd }, (error, stdout, stderr) => done({ code: (error?.code as number) ?? 0, out: stdout + stderr })),
    );
  const good = await run();
  expect(good).toMatchObject({ code: 0, out: expect.stringContaining('Button/Primary/Hover (Firefox)') });
  expect(readFileSync(path.join(cwd, 'results/component-report.pdf')).subarray(0, 5).toString()).toBe('%PDF-');
  storybook.colour = '#e0562b';
  expect(await run()).toMatchObject({ code: 1, out: expect.stringContaining('FAILED') });
});

test('in the browser: find stories, test components, open one', async ({ page, library, storybook }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const app = createApp({ exportDir: library.folder, launch: headlessLauncher() });
  const url = await app.listen(0);
  try {
    await page.goto(url);
    // A component library is not listed as a page.
    await expect(page.getByText('No pages yet')).toBeVisible();
    await view(page, 'Components');
    await expect(page.getByLabel('Page or library')).toHaveValue(library.id);
    await page.getByRole('button', { name: 'Design pictures' }).click();
    // Several pictures at once are matched to frames by file name.
    const png = (name: string) => ({ name, mimeType: 'image/png', buffer: readFileSync(path.join(library.folder, library.id, 'Button-Primary', 'design.png')) });
    await page.getByLabel('Design image').setInputFiles([png('Button_Primary_Hover.png'), png('Unknown.png')]);
    await expect(page.getByText('Added 1 picture. Not added: Unknown.png')).toBeVisible();
    await expect(page.getByText('4 of 4 frames have a picture')).toBeVisible();
    await closePanel(page);
    await page.getByRole('button', { name: 'In Storybook' }).click();
    await page.getByLabel('Storybook address').fill('http://127.0.0.1:1');
    await page.getByRole('button', { name: 'Find stories' }).click();
    await expect(page.getByRole('alert')).toContainText('Could not reach Storybook');
    errors.length = 0;
    await page.getByLabel('Storybook address').fill(storybook.url);
    await page.getByRole('button', { name: 'Find stories' }).click();
    await expect(page.getByLabel('Story for Button/Primary/Hover')).toHaveValue('components-button--primary');
    await expect(page.getByLabel('State for Button/Primary/Hover')).toHaveValue('hover');
    await page.getByLabel('Test Button/Primary/Focus').uncheck();
    await page.getByLabel('Open browser windows while testing').uncheck();
    await page.getByRole('button', { name: 'Test 3 components' }).click();

    // The replaced hover picture shows the default colour, so that one differs.
    await expect(page.getByRole('heading', { name: /of 3 component checks not ready|Review before release/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('link', { name: 'Download PDF' })).toBeVisible();
    await page.getByRole('listitem').filter({ hasText: 'Button/Primary/Disabled' }).getByRole('button', { name: 'Open details' }).click();
    await expect(page.getByText('Button/Primary/Disabled · Chrome. Compared at 160 × 72.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(0);
    await page.reload();
    await page.getByText('Button/Primary/Disabled · Chrome. Compared at 160 × 72.').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
