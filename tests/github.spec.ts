/** GitHub pull requests: listed, checked on their own address, then approved or rejected from the result. */
import { expect, test as base } from '@playwright/test';
import { createServer } from 'node:http';
import { PNG } from 'pngjs';
import type { FigmaNode } from '../lib/baseline.ts';
import { createGithub } from '../server/github.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { headlessLauncher } from './support/headless.ts';

const headers = { 'x-visual-compare': '1' };
const text = (id: string, characters: string, y: number): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: { x: 20, y, width: 300, height: 24 },
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 400, lineHeightPx: 24, letterSpacing: 0 },
  fills: [{ type: 'SOLID', color: { r: 17 / 255, g: 17 / 255, b: 17 / 255, a: 1 } }],
});

type Call = { method: string; path: string; body?: Record<string, unknown>; auth?: string };
/** What GitHub is told: a fake that records each request. */
const githubFake = (calls: Call[], failReview?: { status: number; message: string }) =>
  (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: (init?.headers as Record<string, string>)?.authorization });
    if (url.pathname === '/user') return Response.json({ login: 'sam' });
    if (url.pathname === '/repos/acme/shop') return Response.json({ full_name: 'acme/shop' });
    if (url.pathname === '/repos/acme/shop/pulls') {
      return Response.json([{ number: 7, title: 'New hero', user: { login: 'kim' }, head: { ref: 'hero', sha: 'abc' }, html_url: 'https://github.com/acme/shop/pull/7', draft: false, updated_at: '2026-01-01T00:00:00Z' }]);
    }
    if (url.pathname === '/repos/acme/shop/pulls/7/reviews') {
      if (failReview) return Response.json({ message: failReview.message }, { status: failReview.status });
      return Response.json({ html_url: 'https://github.com/acme/shop/pull/7#review-1', state: 'APPROVED' });
    }
    return Response.json({ message: 'Not Found' }, { status: 404 });
  }) as typeof fetch;

base('connects with a token, lists open pull requests and posts a review', async () => {
  const calls: Call[] = [];
  const github = createGithub({ fetch: githubFake(calls) });
  await expect(github.connect({ repo: 'not a repo', token: 'ghp_x' })).rejects.toThrow(/owner\/name/);
  await expect(github.pulls()).rejects.toThrow(/Connect GitHub/);
  expect(await github.connect({ repo: 'https://github.com/acme/shop.git', token: 'ghp_x' })).toMatchObject({ connected: true, repo: 'acme/shop', user: 'sam' });
  expect((await github.pulls())[0]).toMatchObject({ number: 7, title: 'New hero', author: 'kim', branch: 'hero' });
  expect(await github.review(7, 'REQUEST_CHANGES', 'Fix the heading')).toMatchObject({ url: expect.stringContaining('/pull/7') });
  const review = calls.find((c) => c.method === 'POST')!;
  expect(review).toMatchObject({ path: '/repos/acme/shop/pulls/7/reviews', body: { event: 'REQUEST_CHANGES', body: 'Fix the heading' }, auth: 'Bearer ghp_x' });
  await expect(github.review(7, 'COMMENT' as never, 'x')).rejects.toThrow(/Approve or reject/);
  expect(github.forget().connected).toBe(false);
});

base('says why GitHub refused', async () => {
  const github = createGithub({ fetch: githubFake([], { status: 422, message: 'Can not approve your own pull request' }), token: 'ghp_x', repo: 'acme/shop' });
  await expect(github.review(7, 'APPROVE', 'ok')).rejects.toThrow(/own pull request/);
});

type World = { url: string; site: { html: string; url: string }; calls: Call[] };
const world = base.extend<World>({
  site: async ({}, use) => {
    const site = { html: '', url: '' };
    const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(site.html));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await use(site);
    server.closeAllConnections();
    server.close();
  },
  calls: async ({}, use) => use([]),
  url: async ({ calls }, use, testInfo) => {
    const folder = testInfo.outputPath('exports');
    const store = createExportStore(folder);
    const id = store.save({
      name: 'Shop', fileName: 'Shop', nodeId: '1:0', images: {}, warnings: [],
      frames: [{ id: '1:1', name: 'Desktop', document: { id: '1:1', name: 'Desktop', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 400 }, children: [text('1:2', 'Welcome to the shop', 20)] } }],
    }, 'api');
    const png = new PNG({ width: 1440, height: 400 });
    png.data.fill(255);
    store.saveDesign(id, '1:1', PNG.sync.write(png));
    store.setUrl(id, '', 'https://production.example.com/');
    const app = createApp({ exportDir: folder, launch: headlessLauncher(), fetch: githubFake(calls), githubToken: 'ghp_x', githubRepo: 'acme/shop', figmaToken: 't' });
    await use(await app.listen(0));
    await app.close();
  },
});

const page = (words: string) => `<!doctype html><style>body{margin:0;font:16px/24px Arial;color:#111}p{position:absolute;margin:0;left:20px;top:20px;width:300px}</style><p>${words}</p>`;

world('a pull request that matches Figma is approved, one that does not is rejected', async ({ request, url, site, calls }) => {
  const check = async () => {
    const started = await request.post(`${url}/api/github/check`, { headers, data: { number: 7, address: site.url } });
    expect(started.status(), await started.text()).toBe(200);
    const { suiteId } = await started.json();
    const suite = async () => (await request.get(`${url}/api/suite?id=${suiteId}`)).json();
    await expect.poll(async () => (await suite()).done, { timeout: 60_000 }).toBe(true);
    return { suiteId, pull: (await suite()).pull };
  };

  site.html = page('Welcome to the shop');
  const good = await check();
  expect(good.pull).toMatchObject({ number: 7, recommended: 'APPROVE' });
  expect(good.pull.summary).toContain('matches the Figma design');
  const approved = await request.post(`${url}/api/github/review`, { headers, data: { suiteId: good.suiteId } });
  expect(approved.status(), await approved.text()).toBe(200);
  expect(calls.filter((c) => c.method === 'POST').at(-1)).toMatchObject({ body: { event: 'APPROVE' } });

  site.html = page('Something else entirely');
  const bad = await check();
  expect(bad.pull.recommended).toBe('REQUEST_CHANGES');
  const rejected = await request.post(`${url}/api/github/review`, { headers, data: { suiteId: bad.suiteId } });
  expect(rejected.status()).toBe(200);
  const sent = calls.filter((c) => c.method === 'POST').at(-1)!;
  expect(sent.body).toMatchObject({ event: 'REQUEST_CHANGES' });
  expect(String(sent.body!.body)).toContain('changes needed');
  expect((await (await request.get(`${url}/api/suite?id=${bad.suiteId}`)).json()).pull.reviewed.event).toBe('REQUEST_CHANGES');
});

world('in the browser: connect, see the pull requests, check one and send the review', async ({ page, url, site, calls }) => {
  site.html = page_('Something else entirely');
  await page.goto(`${url}/#github`);
  await expect(page.getByText('✓ sam on acme/shop')).toBeVisible();
  await expect(page.getByText('#7 New hero')).toBeVisible();
  await page.getByLabel('Address of pull request 7').fill(site.url);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pull request #7' })).toBeVisible();
  await expect(page.getByText('this pull request should be rejected', { exact: false })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Request changes' }).click();
  await expect(page.getByText('Changes requested on GitHub.')).toBeVisible();
  expect(calls.filter((c) => c.method === 'POST').at(-1)).toMatchObject({ body: { event: 'REQUEST_CHANGES' } });
});
const page_ = (words: string) => `<!doctype html><style>body{margin:0;font:16px/24px Arial;color:#111}p{position:absolute;margin:0;left:20px;top:20px;width:300px}</style><p>${words}</p>`;
