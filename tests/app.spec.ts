/** Tests for the web app: export, design image, stage check. Throw-away pages only. */
import { expect, test as base, type Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { PNG } from 'pngjs';
import type { FigmaNode } from '../lib/baseline.ts';
import { capturePlan, compareWithDesign } from '../lib/design.ts';
import { parseFigmaLink } from '../lib/figma.ts';
import { createApp } from '../server/app.ts';
import { siteAddress, type Options } from '../server/service.ts';
import { headlessLauncher } from './support/headless.ts';
import { checkPage, closePanel, openImport, useChromeSize, view } from './support/ui.ts';

const LINK = 'https://www.figma.com/design/AbC123/Site?node-id=1-2';
const GREEN = [15, 110, 86];

/** A solid image, optionally with white blocks: [x, y, width, height]. */
function picture(width: number, height: number, color = GREEN, blocks: number[][] = []): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inBlock = blocks.some(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh);
      png.data.set([...(inBlock ? [255, 255, 255] : color), 255], (y * width + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

const frame = (width: number, height: number, name = 'Home', id = '1:2', children: FigmaNode[] = []): FigmaNode => ({
  id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width, height }, children,
});
const heading: FigmaNode = {
  id: '1:9', name: 'Title', type: 'TEXT', characters: 'Welcome', absoluteBoundingBox: { x: 10, y: 10, width: 100, height: 20 },
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 700 },
};
const photo: FigmaNode = {
  id: '1:8', name: 'Photo', type: 'RECTANGLE', absoluteBoundingBox: { x: 10, y: 40, width: 50, height: 50 },
  fills: [{ type: 'IMAGE', imageRef: 'img1' }],
};

/** Stands in for Figma: accepts one token and serves whichever node is set. */
function fakeFigma(node: FigmaNode = frame(400, 300)) {
  const calls: { host: string; path: string; token?: string }[] = [];
  const state = { node };
  const fetch_ = (async (input: string, init?: { headers?: Record<string, string> }) => {
    const { host, pathname } = new URL(input);
    const token = init?.headers?.['X-Figma-Token'];
    calls.push({ host, path: pathname, token });
    if (host !== 'api.figma.com') return new Response(new Uint8Array(picture(8, 8)));
    if (token !== 'good-token') return new Response('', { status: 403 });
    if (pathname.endsWith('/nodes')) return Response.json({ name: 'Site', nodes: { '1:2': { document: state.node, styles: {} } } });
    if (pathname === '/v1/files/AbC123') return Response.json(wholeFile());
    return Response.json({ meta: { images: { img1: 'https://cdn.example.test/fill' } } });
  }) as typeof fetch;
  return { fetch: fetch_, calls, state };
}

/** A reply of GET /v1/files/:key with two pages. */
const wholeFile = () => ({
  name: 'Shop design',
  document: {
    id: '0:0', name: 'Document', type: 'DOCUMENT',
    children: [
      { id: '0:1', name: 'Desktop', type: 'CANVAS', children: [frame(400, 300, 'Home', '2:1', [heading]), frame(400, 300, 'Cart', '2:2', [photo])] },
      { id: '0:2', name: 'Mobile', type: 'CANVAS', children: [frame(390, 844, 'Home', '3:1')] },
      { id: '0:3', name: 'Notes', type: 'CANVAS', children: [] },
    ],
  },
});

const html = (body: string) => `<!doctype html><style>body{margin:0;background:rgb(${GREEN})}div{position:absolute;background:#fff}</style>${body}`;
const PAGES: Record<string, [status: number, body: string]> = {
  '/': [200, html('')],
  '/changed': [200, html('<div style="left:40px;top:50px;width:140px;height:80px"></div>')],
  // The white block only appears once it has been scrolled into view.
  '/lazy': [200, html(`<main style="height:1600px"></main><div id="late" style="left:0;top:1400px;width:400px;height:100px;background:none"></div>
    <script>new IntersectionObserver((e) => e[0].isIntersecting && (late.style.background = '#fff')).observe(late)</script>`)],
  '/broken': [200, html('<img src="/nothing.png" width="1" height="1" style="opacity:0">')],
  '/private': [401, 'no'],
};

type World = {
  site: string;
  figma: ReturnType<typeof fakeFigma>;
  folder: string;
  url: string;
  start: (options?: Options) => Promise<string>;
};

const test = base.extend<World>({
  site: async ({}, use) => {
    const server = createServer((req, res) => {
      if (req.url === '/moved') return void res.writeHead(302, { location: '/' }).end();
      const [status, body] = PAGES[req.url ?? ''] ?? [404, 'missing'];
      res.writeHead(status, { 'content-type': 'text/html' }).end(body);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    await use(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    server.closeAllConnections();
    server.close();
  },
  figma: async ({}, use) => use(fakeFigma()),
  // Exports go to a temporary folder, never the project's.
  folder: async ({}, use, testInfo) => use(testInfo.outputPath('exports')),
  start: async ({ figma, folder }, use) => {
    const apps: ReturnType<typeof createApp>[] = [];
    await use(async (options = {}) => {
      const app = createApp({ exportDir: folder, fetch: figma.fetch, launch: headlessLauncher(), ...options });
      apps.push(app);
      return app.listen(0);
    });
    await Promise.all(apps.map((app) => app.close()));
  },
  url: async ({ start }, use) => use(await start()),
});

const headers = { 'x-visual-compare': '1' };

function client(page: Page, base_: string) {
  const send = async (method: string, route: string, data?: unknown, type = 'application/json') => {
    const response = await page.request.fetch(base_ + route, {
      method,
      headers: { ...headers, 'content-type': type },
      data: data as object,
    });
    return { status: response.status(), body: await response.json() };
  };
  /** Starts an export and waits for the background job. */
  async function exportLink(extra: object = {}) {
    const started = await send('POST', '/api/export', { link: LINK, token: 'good-token', ...extra });
    if (!started.body.jobId) return started.body;
    const job = async () => (await send('GET', `/api/export/job?id=${started.body.jobId}`)).body;
    await expect.poll(async () => (await job()).status).not.toBe('running');
    return job();
  }
  const upload = (id: string, frameId: string, png: Buffer) =>
    send('PUT', `/api/design?export=${encodeURIComponent(id)}&frame=${encodeURIComponent(frameId)}`, png, 'image/png');
  return {
    send,
    exportLink,
    upload,
    /** The whole flow for one frame the size of the design picture. */
    async check(figma: World['figma'], design: Buffer, url: string, scale = 1) {
      const { width, height } = PNG.sync.read(design);
      figma.state.node = frame(width / scale, height / scale);
      const { export: exported } = await exportLink({ refresh: true });
      expect((await upload(exported.id, '1:2', design)).status).toBe(200);
      const started = await send('POST', '/api/validate', { exportId: exported.id, frameId: '1:2', url });
      expect(started.status, JSON.stringify(started.body)).toBe(200);
      const get = async () => (await send('GET', `/api/run?id=${started.body.id}`)).body;
      await expect.poll(async () => (await get()).status, { timeout: 20_000 }).not.toBe('running');
      return get();
    },
  };
}

test.describe('comparing images', () => {
  test('identical images pass', () => {
    expect(compareWithDesign(picture(100, 80), picture(100, 80))).toMatchObject({ verdict: 'passed', diffPixels: 0, regions: [] });
  });
  test('separate differences are located separately', () => {
    const stage = picture(400, 300, GREEN, [[20, 30, 40, 10], [300, 200, 50, 50]]);
    expect(compareWithDesign(picture(400, 300), stage).regions).toEqual([
      { x: 300, y: 200, width: 50, height: 50, pixels: 2500 },
      { x: 20, y: 30, width: 40, height: 10, pixels: 400 },
    ]);
  });
  test('extra height counts as a difference and never passes', () => {
    const result = compareWithDesign(picture(100, 100), picture(100, 101));
    expect(result).toMatchObject({ verdict: 'review', sizeMatches: false, diffPixels: 100 });
    expect(compareWithDesign(picture(100, 100), picture(100, 200))).toMatchObject({ verdict: 'failed', diffRatio: 0.5 });
  });
  test('chooses between the first screen and the whole page', () => {
    expect(capturePlan({ width: 1440, height: 900 }, 1)).toEqual({ viewport: { width: 1440, height: 900 }, fullPage: false });
    expect(capturePlan({ width: 390, height: 2000 }, 1)).toEqual({ viewport: { width: 390, height: 844 }, fullPage: true });
  });
  test('completes and checks site addresses', () => {
    expect(siteAddress('staging.example.com/a')).toBe('https://staging.example.com/a');
    expect(siteAddress('localhost:3000')).toBe('http://localhost:3000/');
    expect(() => siteAddress('file:///etc/hosts')).toThrow('http');
  });
});

test.describe('step 1: exporting from Figma', () => {
  test('reads links', () => {
    expect(parseFigmaLink(LINK)).toEqual({ fileKey: 'AbC123', nodeId: '1:2' });
    expect(parseFigmaLink('https://figma.com/design/AbC/branch/XyZ/F?node-id=3-4').fileKey).toBe('XyZ');
    for (const whole of ['https://api.figma.com/v1/files/DKb9', 'https://www.figma.com/design/DKb9/Name?t=x', 'https://www.figma.com/design/DKb9/Name?node-id=0-0']) {
      expect(parseFigmaLink(whole)).toEqual({ fileKey: 'DKb9', nodeId: undefined });
    }
    expect(() => parseFigmaLink('https://api.figma.com/v1/me')).toThrow('Figma link');
    expect(() => parseFigmaLink('https://evil.example/design/a?node-id=1-2')).toThrow('Figma link');
  });

  test('writes all the data into a folder named after the frame', async ({ page, url, figma, folder }) => {
    figma.state.node = frame(400, 300, 'Home page', '1:2', [heading, photo]);
    const { export: exported } = await client(page, url).exportLink();
    expect(exported).toMatchObject({ id: 'Home page', frames: [{ counts: { texts: 1, images: 1, layers: 3 } }] });
    expect(exported.files).toEqual([
      'components.json', 'content.json', 'coverage.json', 'design.json', 'file.json', 'images.json', 'images/img1.png', 'index.json', 'layers.json', 'layout.json', 'library.json', 'not-used.json',
      'styles.json', 'viewports.json',
    ]);
    const read = (name: string) => JSON.parse(readFileSync(path.join(folder, 'Home page', name), 'utf8'));
    expect(read('content.json')).toEqual([{ layer: 'Title', text: 'Welcome', x: 10, y: 10, width: 100, height: 20 }]);
    expect(read('styles.json')).toMatchObject({ fonts: ['Arial 700'], textStyles: [{ fontSize: 16 }] });
    expect(read('images.json')).toMatchObject([{ layer: 'Photo', file: 'images/img1.png' }]);
    // Layers and image files, then one request for the design image.
    expect(figma.calls.map((c) => `${c.host}${c.path}`)).toEqual([
      'api.figma.com/v1/files/AbC123/nodes', 'api.figma.com/v1/files/AbC123/images', 'cdn.example.test/fill',
      'api.figma.com/v1/images/AbC123',
    ]);
    expect(figma.calls[2].token).toBeUndefined();
  });

  test('puts every frame of a page into one folder named after the page', async ({ page, url, figma, folder }) => {
    figma.state.node = {
      id: '1:2', name: 'Marketing site', type: 'CANVAS',
      children: [
        frame(400, 300, 'Home', '2:1', [heading]),
        { id: '2:2', name: 'Group of screens', type: 'SECTION', children: [frame(400, 800, 'Pricing', '2:3')] },
        frame(400, 300, 'Home', '2:4'),
        { id: '2:5', name: 'note', type: 'TEXT', characters: 'ignore me' },
        { ...frame(10, 10, 'Hidden', '2:6'), visible: false },
      ],
    };
    const { export: exported } = await client(page, url).exportLink();
    expect(exported.id).toBe('Marketing site');
    expect(exported.frames.map((f: { folder: string }) => f.folder)).toEqual(['Home', 'Pricing', 'Home (2)']);
    expect(existsSync(path.join(folder, 'Marketing site/Pricing/layers.json'))).toBe(true);
    expect(figma.calls).toHaveLength(2); // the layers, and the design images in one request
  });

  test('exports once, and keeps the design image when exporting again', async ({ page, url, figma }) => {
    const app = client(page, url);
    await app.exportLink();
    await app.upload('Home', '1:2', picture(400, 300));
    const used = figma.calls.length;
    expect(await app.exportLink({ token: undefined })).toMatchObject({ export: { id: 'Home' } });
    expect(figma.calls.length).toBe(used);
    const again = await app.exportLink({ refresh: true });
    expect(figma.calls.length).toBeGreaterThan(used);
    expect(again.export.frames[0].design).toMatchObject({ width: 400, scale: 1 });
  });

  test('keeps folder names safe and separate', async ({ page, url, figma, folder }) => {
    const app = client(page, url);
    figma.state.node = frame(400, 300, '../../Home / "A"');
    const first = (await app.exportLink()).export.id;
    expect(first).not.toContain('/');
    expect(readdirSync(folder)).toEqual([first]);
    const other = await app.exportLink({ link: 'https://www.figma.com/design/Other/Site?node-id=1-2' });
    expect(other.export.id).toBe(`${first} (2)`);
    expect((await app.send('GET', '/api/export?id=..%2F..')).status).toBe(404);
  });

  const WHOLE = 'https://api.figma.com/v1/files/AbC123';

  test('exports a whole file into a folder for every page and frame', async ({ page, url, figma, folder }) => {
    const app = client(page, url);
    const { export: exported } = await app.exportLink({ link: WHOLE });
    expect(exported.id).toBe('Shop design');
    expect(exported.frames.map((f: { folder: string }) => f.folder)).toEqual(['Desktop/Home', 'Desktop/Cart', 'Mobile/Home']);
    const read = (name: string) => JSON.parse(readFileSync(path.join(folder, 'Shop design', name), 'utf8'));
    expect(read('file.json')).toEqual(wholeFile());
    expect(read('Desktop/Home/content.json')[0].text).toBe('Welcome');
    expect(existsSync(path.join(folder, 'Shop design/Desktop/Cart/images/img1.png'))).toBe(true);
    // One call for the whole file, one for its images.
    expect(figma.calls.map((c) => c.path)).toEqual(['/v1/files/AbC123', '/v1/files/AbC123/images', '/fill', '/v1/images/AbC123']);
    // A link to a frame inside it reuses the export and points at that frame.
    const again = await app.exportLink({ link: 'https://www.figma.com/design/AbC123/Shop?node-id=3-1' });
    expect(again).toMatchObject({ export: { id: 'Shop design' }, frameId: '3:1' });
    expect(figma.calls).toHaveLength(4);
  });

  test('takes a file reply saved with curl', async ({ page, url, folder, figma }) => {
    const app = client(page, url);
    const { body } = await app.send('POST', '/api/export/file', wholeFile());
    expect(body).toMatchObject({ id: 'Shop design', source: 'file', warnings: [expect.stringContaining('Image files')] });
    expect(existsSync(path.join(folder, 'Shop design/Mobile/Home/layers.json'))).toBe(true);
    expect(figma.calls).toHaveLength(0);
    expect((await app.send('POST', '/api/export/file', { status: 403, err: 'Token expired' })).status).toBe(400);
  });

  test('says when the token has expired', async ({ page, start }) => {
    const expired = (async () => Response.json({ status: 403, err: 'Token expired' }, { status: 403 })) as typeof fetch;
    const job = await client(page, await start({ fetch: expired })).exportLink({ link: WHOLE });
    expect(job.error).toContain('token has expired');
  });

  test('downloads the folder as a ZIP', async ({ page, url, figma }) => {
    figma.state.node = frame(400, 300, 'Café', '1:2', [heading]);
    await client(page, url).exportLink();
    const response = await page.request.get(`${url}/api/export/zip?id=${encodeURIComponent('Café')}`);
    expect(response.headers()['content-disposition']).toContain("filename*=UTF-8''Caf%C3%A9.zip");
    const data = await response.body();
    const files: Record<string, string> = {};
    for (let at = 0; data.readUInt32LE(at) === 0x04034b50; ) {
      const size = data.readUInt32LE(at + 18);
      const nameLength = data.readUInt16LE(at + 26);
      const start = at + 30 + nameLength;
      files[data.toString('utf8', at + 30, start)] = inflateRawSync(data.subarray(start, start + size)).toString();
      at = start + size;
    }
    expect(Object.keys(files)).toContain('Café/content.json');
    expect(JSON.parse(files['Café/content.json'])[0].text).toBe('Welcome');
    expect(data.readUInt16LE(data.length - 12)).toBe(Object.keys(files).length);
  });

  test('keeps only a working token, never saves it, and can forget it', async ({ page, url, folder }) => {
    const app = client(page, url);
    const connected = async () => (await app.send('GET', '/api/config')).body.figmaConnected;
    expect((await app.send('POST', '/api/export', { link: LINK })).body.error).toBe('Enter your Figma access token');
    expect((await app.exportLink({ token: 'wrong' })).error).toContain('refused access');
    expect(await connected()).toBe(false);
    const done = await app.exportLink();
    expect(await connected()).toBe(true);
    expect(JSON.stringify(done)).not.toContain('good-token');
    for (const file of done.export.files) {
      expect(readFileSync(path.join(folder, 'Home', file), 'utf8')).not.toContain('good-token');
    }
    await app.send('DELETE', '/api/figma/token');
    expect(await connected()).toBe(false);
  });

  test('explains a used-up limit in days', async ({ page, start }) => {
    const limited = (async () => new Response('', { status: 429, headers: { 'retry-after': '391387' } })) as typeof fetch;
    const job = await client(page, await start({ fetch: limited })).exportLink();
    expect(job).toMatchObject({ status: 'error', code: 429, error: expect.stringContaining('resets in about 4 days 13 hours') });
  });
});

test.describe('step 2: the design image', () => {
  test('works out the export scale and refuses a different frame', async ({ page, url }) => {
    const app = client(page, url);
    await app.exportLink();
    const design = async (png: Buffer) => (await app.upload('Home', '1:2', png)).body.frames?.[0].design;
    const doubled = await design(picture(800, 600));
    expect(doubled).toMatchObject({ scale: 2 });
    expect(doubled.note).toBeUndefined();
    expect(await design(picture(410, 330))).toMatchObject({ scale: 1, note: expect.stringContaining('Shadows') });
    expect((await app.upload('Home', '1:2', picture(500, 300))).body.error).toContain('"Home" is 400 × 300');
    expect((await app.upload('Home', '1:2', Buffer.from('not a png'))).status).toBe(400);
  });
});

test.describe('step 3: checking the stage site', () => {
  test('passes a matching page and marks a different one', async ({ page, url, site, figma }) => {
    const app = client(page, url);
    expect(await app.check(figma, picture(400, 300), `${site}/`)).toMatchObject({ status: 'done', result: { verdict: 'passed' } });
    expect(await app.check(figma, picture(400, 300), `${site}/changed`)).toMatchObject({
      result: { verdict: 'review', regionCount: 1, regions: [{ x: 40, y: 50, width: 140, height: 80 }] },
    });
  });

  test('matches a 2x design image', async ({ page, url, site, figma }) => {
    const run = await client(page, url).check(figma, picture(800, 600), `${site}/`, 2);
    expect(run).toMatchObject({ scale: 2, plan: { viewport: { width: 400, height: 300 } }, result: { verdict: 'passed' } });
  });

  test('captures the whole page, including content that loads on scroll', async ({ page, url, site, figma }) => {
    const design = picture(400, 1600, GREEN, [[0, 1400, 400, 100]]);
    const run = await client(page, url).check(figma, design, `${site}/lazy`);
    expect(run).toMatchObject({ plan: { fullPage: true }, result: { verdict: 'passed' } });
  });

  test('warns about partial checks, redirects and broken images', async ({ page, url, site, figma }) => {
    const app = client(page, url);
    expect((await app.check(figma, picture(400, 300), `${site}/lazy`)).warnings[0]).toContain('Only the first screen');
    expect((await app.check(figma, picture(400, 300), `${site}/moved`)).warnings[0]).toContain('redirected');
    expect((await app.check(figma, picture(400, 300), `${site}/broken`)).warnings[0]).toContain('image failed');
  });

  for (const [label, route, message] of [
    ['a missing page', '/nope', 'HTTP 404'],
    ['a page behind a login', '/private', 'asks for a login'],
  ]) {
    test(`explains ${label}`, async ({ page, url, site, figma }) => {
      const run = await client(page, url).check(figma, picture(400, 300), site + route);
      expect(run).toMatchObject({ status: 'error', error: expect.stringContaining(message) });
    });
  }

  test('needs the design image and a web address', async ({ page, url, site }) => {
    const app = client(page, url);
    await app.exportLink();
    const check = (body: object) => app.send('POST', '/api/validate', { exportId: 'Home', frameId: '1:2', url: site, ...body });
    expect(await check({})).toMatchObject({ status: 409, body: { error: expect.stringContaining('Upload the design picture') } });
    await app.upload('Home', '1:2', picture(400, 300));
    expect((await check({ url: 'file:///etc/hosts' })).status).toBe(400);
    expect((await check({ exportId: '../..' })).status).toBe(404);
    expect((await check({ frameId: '9:9' })).status).toBe(404);
  });

  test('blocks requests from other websites', async ({ page, url }) => {
    const post = (extra: Record<string, string>) => page.request.post(`${url}/api/export`, { headers: extra, data: { link: LINK } });
    expect((await post({})).status()).toBe(403);
    expect((await post({ ...headers, origin: 'https://evil.example' })).status()).toBe(403);
    // DNS rebinding: another domain name resolving to this computer.
    const status = await new Promise((done) =>
      httpRequest(`${url}/api/config`, { headers: { host: 'evil.example' } }, (res) => done(res.statusCode)).end(),
    );
    expect(status).toBe(403);
  });
});

test.describe('in the browser', () => {
  const watchErrors = (page: Page) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    return errors;
  };
  const image = (png: Buffer) => ({ name: 'Home.png', mimeType: 'image/png', buffer: png });

  test('import, design image, stage address, result', async ({ page, url, site }) => {
    const errors = watchErrors(page);
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Pages', exact: true })).toBeVisible();
    await expect(page.getByText('No pages yet')).toBeVisible();
    await openImport(page);

    await page.getByLabel('Figma link').fill(LINK);
    await page.getByLabel('Figma access token').fill('wrong');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    await expect(page.getByRole('alert')).toContainText('refused access');
    await expect(page.getByLabel('Figma link')).toHaveValue(LINK);
    errors.length = 0;
    await page.getByLabel('Figma access token').fill('good-token');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    await expect(page.getByRole('heading', { name: 'Folder “Home”' })).toBeVisible();
    await page.getByText('13 files in this folder').click();
    await expect(page.getByText('content.json')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Download ZIP' })).toBeVisible();
    await page.getByRole('button', { name: 'Add the design images' }).click();

    await page.getByLabel('Design image for Home').setInputFiles(image(picture(500, 300)));
    await expect(page.getByRole('alert')).toContainText('400 × 300');
    errors.length = 0;
    await page.getByLabel('Design image for Home').setInputFiles(image(picture(400, 300)));
    await expect(page.getByText('400 × 300 pixels, 1x')).toBeVisible();
    await expect(page.getByRole('img', { name: /^Mobile design:/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: 'Check Home', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Home: Enter the address');
    errors.length = 0;
    // The temporary site is not built for phones, so it is checked in Chrome at the design's size.
    await useChromeSize(page, 400, 300);
    await checkPage(page, 'Home', `${site}/changed`);
    // One screen opens straight away.
    await expect(page.getByRole('heading', { name: 'Review before release' })).toBeVisible({ timeout: 20_000 });

    for (const name of ['Figma design', 'Stage site']) {
      await expect(page.getByRole('img', { name })).toHaveJSProperty('naturalWidth', 400);
    }

    await page.getByRole('button', { name: 'Slider' }).click();
    await page.getByLabel('Divider').fill('30');
    await expect(page.locator('.over')).toHaveCSS('clip-path', 'inset(0px 0px 0px 30%)');
    await page.getByRole('button', { name: 'Differences', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Differences' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Review before release' })).toBeVisible();

    // The check is listed under Results, and the page keeps its design and address.
    await view(page, 'Results');
    await expect(page.getByRole('list', { name: 'Results' }).getByRole('listitem')).toContainText('1 to review');
    await view(page, 'Pages');
    await expect(page.getByLabel('Address for Home')).toHaveValue(`${site}/changed`);
    await openImport(page);
    await page.getByLabel('Figma link').fill(LINK);
    await page.getByRole('button', { name: 'Export JSON' }).click();
    await expect(page.getByText('Figma was not contacted')).toBeVisible();
    await closePanel(page);
    expect(errors).toEqual([]);
  });

  test('always offers the plugin file, and opens it when the Figma limit is used up', async ({ page, start }) => {
    const headers = { 'retry-after': '391387', 'x-figma-rate-limit-type': 'low', 'x-figma-plan-tier': 'pro' };
    const limited = (async () => new Response('', { status: 429, headers })) as typeof fetch;
    await page.goto(await start({ fetch: limited }));
    await openImport(page);
    // The link and token come first; the plugin file folds away under them.
    await expect(page.getByLabel('Figma link')).toBeVisible();
    await expect(page.getByText('Or upload the plugin JSON file (no API limit)')).toBeVisible();
    await page.getByLabel('Figma link').fill(LINK);
    await page.getByLabel('Figma access token').fill('good-token');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    // Not an error: a calm note, and the link is not tried again until asked.
    await expect(page.getByRole('alert')).toBeHidden();
    await expect(page.getByText('Importing from files (no Figma API needed)')).toBeVisible();
    await expect(page.getByText('4 days 13 hours')).toBeVisible();
    await expect(page.getByText('the file is on the Professional plan')).toBeVisible();
    await expect(page.getByLabel('Figma link')).toBeHidden();
    // Closing and reopening starts over.
    await page.keyboard.press('Escape');
    await openImport(page);
    await expect(page.getByLabel('Figma link')).toBeVisible();
    await expect(page.getByText('Importing from files (no Figma API needed)')).toBeHidden();
    await page.getByText('Or upload the plugin JSON file (no API limit)').click();
    const file = {
      format: 'visual-compare/baseline', version: 1, source: 'plugin', exportedAt: '', fileName: 'Site',
      frames: [{ id: '1:2', name: 'Landing', png: picture(400, 300).toString('base64'), document: frame(400, 300, 'Landing') }],
    };
    await page.getByLabel('Plugin export file').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await expect(page.getByRole('heading', { name: 'Folder “Landing”' })).toBeVisible();
    await page.getByRole('button', { name: 'Add the design images' }).click();
    await expect(page.getByText('pixels, 1x')).toBeVisible();
  });
});

test('the Figma plugin can be downloaded from the app, so no folder path is needed', async ({ page, url }) => {
  const response = await page.request.get(`${url}/api/plugin.zip`, { headers });
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('application/zip');
  const zipped = await response.body();
  for (const name of ['visual-compare-plugin/manifest.json', 'visual-compare-plugin/code.js', 'visual-compare-plugin/ui.html']) {
    expect(zipped.includes(Buffer.from(name))).toBe(true);
  }
});
