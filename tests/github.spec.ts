/** GitHub pull requests: listed, checked on their own address, then approved or rejected from the result. */
import { expect, test as base } from '@playwright/test';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PNG } from 'pngjs';
import type { FigmaNode } from '../lib/baseline.ts';
import { createGithub } from '../server/github.ts';
import { createApp } from '../server/app.ts';
import { createExportStore } from '../server/exports.ts';
import { ghSignIn, type SignIn } from '../server/github-sign-in.ts';
import { changedComponents, figmaNamesFor } from '../lib/components.ts';
import { githubFake, SHA, type Call, type FakeOpen, type FakePull } from './support/github.ts';
import { headlessLauncher } from './support/headless.ts';

const headers = { 'x-visual-compare': '1' };
const text = (id: string, characters: string, y: number): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: { x: 20, y, width: 300, height: 24 },
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 400, lineHeightPx: 24, letterSpacing: 0 },
  fills: [{ type: 'SOLID', color: { r: 17 / 255, g: 17 / 255, b: 17 / 255, a: 1 } }],
});

const PULLS: FakePull[] = [
  { number: 7, title: 'New hero', files: ['src/components/HeroBanner/index.tsx', 'src/components/HeroBanner/HeroBanner.test.tsx', 'README.md'] },
  { number: 5, title: 'Older change', files: ['src/styles/base.css'], sha: 'b'.repeat(40) },
];
const OPEN: FakeOpen[] = [
  { repo: 'acme/other', pulls: [] },
  { repo: 'acme/shop', pulls: [
    { number: 7, title: 'New hero', updated: '2026-01-03T00:00:00Z', deployed: 'https://shop-7.example.dev' },
    { number: 5, title: 'Older change', updated: '2026-01-02T00:00:00Z', draft: true },
  ] },
];
const fake = (calls: Call[], failReview?: { status: number; message: string }, preview?: string) =>
  githubFake({ calls, failReview, open: OPEN, pulls: preview ? [{ ...PULLS[0], preview }, PULLS[1]] : PULLS });

base('connects with a token, lists open pull requests and posts a review', async () => {
  const calls: Call[] = [];
  const github = createGithub({ fetch: fake(calls) });
  await expect(github.connect({ repo: 'not a repo', token: 'ghp_x' })).rejects.toThrow(/owner\/name/);
  await expect(github.pulls()).rejects.toThrow(/Connect GitHub/);
  expect(await github.connect({ repo: 'https://github.com/acme/shop.git', token: 'ghp_x' })).toMatchObject({ connected: true, repo: 'acme/shop', user: 'sam' });
  expect((await github.pulls())[0]).toMatchObject({ number: 7, title: 'New hero', author: 'kim', branch: 'branch-7' });
  expect(await github.review(7, 'REQUEST_CHANGES', 'Fix the heading')).toMatchObject({ url: expect.stringContaining('/pull/7') });
  const review = calls.find((c) => c.method === 'POST')!;
  expect(review).toMatchObject({ path: '/repos/acme/shop/pulls/7/reviews', body: { event: 'REQUEST_CHANGES', body: 'Fix the heading' }, auth: 'Bearer ghp_x' });
  await expect(github.review(7, 'COMMENT' as never, 'x')).rejects.toThrow(/Approve or reject/);
  expect(github.forget().connected).toBe(false);
});

base('says why GitHub refused', async () => {
  const github = createGithub({ fetch: fake([], { status: 422, message: 'Can not approve your own pull request' }), token: 'ghp_x', repo: 'acme/shop' });
  await expect(github.review(7, 'APPROVE', 'ok')).rejects.toThrow(/own pull request/);
});

base('names the components a pull request changes, and finds them in Figma', async () => {
  expect(changedComponents([
    'src/components/ui/Card/index.tsx', 'src/components/Card/helpers.ts', 'src/components/forms/Input.tsx', 'blocks/hero/hero.css', 'blocks/hero/icons/x.svg',
    'src/Button/Button.stories.tsx', 'components/Nav/Nav.test.tsx', 'components/index.ts', 'components/utils/format.ts', 'src/app.ts', 'README.md',
  ])).toEqual(['Card', 'Input', 'hero', 'Button']);
  const names = ['Hero Banner', 'Button/Primary', 'Buttons', 'Content Cards', 'Footer'];
  expect(figmaNamesFor('HeroBanner', names)).toEqual(['Hero Banner']);
  expect(figmaNamesFor('hero', names)).toEqual(['Hero Banner']);
  expect(figmaNamesFor('Button', names)).toEqual(['Button/Primary']);
  expect(figmaNamesFor('Foot', names)).toEqual([]);
});

base('reads what a pull request changes and where it runs', async () => {
  const github = createGithub({ fetch: fake([], undefined, 'https://shop-7.example.dev/'), token: 'ghp_x', repo: 'acme/shop' });
  expect(await github.pull(7)).toMatchObject({ number: 7, sha: SHA, files: 3, components: ['HeroBanner'], stories: false, shared: false, preview: 'https://shop-7.example.dev/' });
  const none = createGithub({ fetch: fake([]), token: 'ghp_x', repo: 'acme/shop' });
  expect(await none.pull(5)).toMatchObject({ components: [], shared: true, preview: undefined });
});

base('takes the address from the description, the comments, or the hosts', async () => {
  const read = async (pull: Partial<FakePull>) => createGithub({ fetch: githubFake({ pulls: [{ ...PULLS[0], ...pull }] }), token: 'ghp_x', repo: 'acme/shop' }).pull(7);
  // The description Edge Delivery projects use: the old version is offered, not chosen.
  const eds = await read({ body: '<!-- https://template.example.com -->\nFix #3 https://github.com/acme/shop/issues/3\n\nTest URLs:\n- Before: https://main--shop--acme.aem.live/cards\n- After: https://branch-7--shop--acme.aem.live/cards\n![shot](https://img.example.com/a.png)' });
  expect(eds.preview).toBe('https://branch-7--shop--acme.aem.live/cards');
  expect(eds.previews).toEqual([
    { url: 'https://branch-7--shop--acme.aem.live/cards', from: 'its description' },
    { url: 'https://main--shop--acme.aem.live/cards', from: 'its description', other: true },
  ]);
  // The newest comment wins; punctuation is not part of an address.
  expect((await read({ comments: ['Preview: https://one.vercel.app', '[Visit](https://two.vercel.app/hero), or [inspect](https://vercel.com/acme/x).'] })).previews.map((p) => p.url))
    .toEqual(['https://two.vercel.app/hero', 'https://one.vercel.app/']);
  expect((await read({ body: 'Stage:\nhttps://stage.example.com/home.' })).preview).toBe('https://stage.example.com/home');
  // Where main runs does not show the pull request.
  expect(await read({ comments: ['test'], mainAt: 'https://acme.github.io/shop/' })).toMatchObject({
    preview: undefined, previews: [{ url: 'https://acme.github.io/shop/', from: 'another version (github-pages)', other: true }],
  });
});

/** A sign-in the test completes itself. */
function codeSignIn() {
  let finish!: (token: string) => void;
  let fail!: (error: Error) => void;
  const seen = { cancelled: 0 };
  const signIn: SignIn = {
    available: () => true,
    start: async () => {
      const token = new Promise<string>((resolve, reject) => ([finish, fail] = [resolve, reject]));
      return { code: 'ABCD-1234', url: 'https://github.com/login/device', token, cancel: () => void seen.cancelled++ };
    },
  };
  return { signIn, seen, finish: (token: string) => finish(token), fail: (why: string) => fail(new Error(why)) };
}

base('lists the open pull requests of every repository with their address, asking only where something is open', async () => {
  const calls: Call[] = [];
  const github = createGithub({ token: 't', fetch: githubFake({ calls, pulls: [], open: [
    { repo: 'acme/shop', pulls: [
      { number: 7, title: 'Deployed', updated: '2026-01-05T00:00:00Z', deployed: 'https://shop-7.example.dev', body: 'Preview: https://old.vercel.app' },
      { number: 6, title: 'Described', updated: '2026-01-04T00:00:00Z', body: 'Test URLs:\nBefore: https://main--shop--acme.aem.page/\nAfter: https://new-hero--shop--acme.aem.page/', branch: 'new-hero' },
      { number: 4, title: 'Says nothing', updated: '2026-01-01T00:00:00Z' },
    ] },
    { repo: 'acme/quiet', pulls: [] },
    // More than one question holds.
    ...Array.from({ length: 9 }, (_, i) => ({ repo: `acme/more-${i}`, pulls: [{ number: 1, title: 'x', updated: '2025-01-01T00:00:00Z' }] })),
    { repo: 'acme/edge', edge: true, pulls: [{ number: 2, title: 'By branch', branch: 'Fix/Menu', updated: '2026-01-06T00:00:00Z' }] },
  ] }) });
  expect((await github.open()).slice(0, 4).map((p) => [p.repo, p.number, p.preview])).toEqual([
    ['acme/edge', 2, 'https://fix-menu--edge--acme.aem.page/'],
    ['acme/shop', 7, 'https://shop-7.example.dev/'],
    ['acme/shop', 6, 'https://new-hero--shop--acme.aem.page/'],
    ['acme/shop', 4, undefined],
  ]);
  const asked = calls.filter((c) => c.path === '/graphql').map((c) => String(c.body!.query));
  expect(asked).toHaveLength(2);
  expect(asked.join()).not.toContain('quiet');
});

base('signs in with a code, and never gives the token away', async () => {
  const device = codeSignIn();
  let kept: string | undefined;
  const keychain = { read: () => kept, save: (token: string) => void (kept = token), forget: () => void (kept = undefined) };
  const github = createGithub({ fetch: fake([]), signIn: device.signIn, keychain });
  expect(await github.signIn({ remember: true })).toMatchObject({ signedIn: false, waiting: { code: 'ABCD-1234', url: 'https://github.com/login/device' } });
  device.finish('gho_secret');
  await expect.poll(() => github.status().signedIn && !github.status().waiting).toBe(true);
  expect(github.status()).toMatchObject({ connected: false, user: 'sam', remembered: true });
  expect(JSON.stringify(github.status())).not.toContain('gho_secret');
  expect(kept).toBe('gho_secret');
  expect(await github.repos()).toEqual(['acme/other', 'acme/shop']);
  await expect(github.choose({ repo: '../user' })).rejects.toThrow(/owner\/name/);
  expect(await github.choose({ repo: 'acme/shop' })).toMatchObject({ connected: true, repo: 'acme/shop' });
  github.forget();
  expect(kept).toBeUndefined();

  // A cancelled sign-in counts for nothing, even when GitHub accepts it afterwards.
  await github.signIn({});
  expect(github.cancelSignIn().waiting).toBeUndefined();
  device.finish('gho_late');
  await new Promise((done) => setTimeout(done, 20));
  expect(github.status().signedIn).toBe(false);
  expect(device.seen.cancelled).toBe(1);

  await github.signIn({});
  device.fail('GitHub sign-in did not finish: the code expired');
  await expect.poll(() => github.status().error).toContain('expired');
  expect(github.status().waiting).toBeUndefined();
});

base('the GitHub CLI signs in inside its own folder, which is then removed', async ({}, testInfo) => {
  const gh = testInfo.outputPath('gh');
  writeFileSync(gh, `#!/bin/sh
if [ "$2" = login ]; then
  echo "folder $GH_CONFIG_DIR token $GH_TOKEN" > "${testInfo.outputPath('seen')}"
  echo "! First copy your one-time code: WXYZ-9876" >&2
  echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2
  sleep 0.2; echo gho_cli > "$GH_CONFIG_DIR/hosts"
else cat "$GH_CONFIG_DIR/hosts"; fi
`);
  chmodSync(gh, 0o755);
  const started = await ghSignIn(() => gh).start();
  expect(started).toMatchObject({ code: 'WXYZ-9876', url: 'https://github.com/login/device' });
  expect(await started.token).toBe('gho_cli');
  const { readFileSync } = await import('node:fs');
  const [, folder, , token] = readFileSync(testInfo.outputPath('seen'), 'utf8').trim().split(' ');
  expect(token).toBeUndefined();
  await expect.poll(() => existsSync(folder)).toBe(false);

  writeFileSync(gh, '#!/bin/sh\necho "error: the code has expired" >&2\nexit 1\n');
  await expect(ghSignIn(() => gh).start()).rejects.toThrow(/did not finish: the code has expired/);
  await expect(ghSignIn(() => undefined).start()).rejects.toThrow(/not installed/);
});

type World = { url: string; site: { html: string; url: string }; calls: Call[]; device: ReturnType<typeof codeSignIn>; pages: () => Promise<{ url: string }[]> };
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
  device: async ({}, use) => use(codeSignIn()),
  pages: async ({ url, request }, use) => use(async () => (await request.get(`${url}/api/pages`)).json()),
  url: async ({ calls, device, site }, use, testInfo) => {
    const folder = testInfo.outputPath('exports');
    const store = createExportStore(folder);
    const id = store.save({
      name: 'Shop', fileName: 'Shop', nodeId: '1:0', images: {}, warnings: [],
      frames: [{ id: '1:1', name: 'Desktop', document: { id: '1:1', name: 'Desktop', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 400 }, children: [
        { id: '1:3', name: 'Hero Banner', type: 'INSTANCE', absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 60 }, children: [text('1:2', 'Welcome to the shop', 20)] },
        { id: '1:5', name: 'Footer', type: 'INSTANCE', absoluteBoundingBox: { x: 0, y: 300, width: 1440, height: 100 }, children: [text('1:4', 'All rights reserved', 320)] },
      ] } }],
    }, 'api');
    const png = new PNG({ width: 1440, height: 400 });
    png.data.fill(255);
    store.saveDesign(id, '1:1', PNG.sync.write(png));
    store.setUrl(id, '', 'https://production.example.com/');
    const app = createApp({ exportDir: folder, launch: headlessLauncher(), fetch: fake(calls, undefined, 'https://shop-7.example.dev'), githubSignIn: device.signIn, figmaToken: 't' });
    await use(await app.listen(0));
    await app.close();
  },
});

const site_ = (hero: string, footer: string) => `<!doctype html><style>body{margin:0;min-height:400px;font:16px/24px Arial;color:#111}p{position:absolute;margin:0;left:20px;width:300px}</style>
  <p style="top:20px;${hero}">Welcome to the shop</p><p style="top:320px;${footer}">All rights reserved</p>`;

const connect = async (request: import('@playwright/test').APIRequestContext, url: string) => {
  expect((await request.post(`${url}/api/github/connect`, { headers, data: { token: 'ghp_x', repo: 'acme/shop' } })).status()).toBe(200);
};

world('every saved page: one that matches Figma is approved, one that does not is rejected', async ({ request, url, site, calls, pages }) => {
  await connect(request, url);
  const check = async () => {
    const started = await request.post(`${url}/api/github/check`, { headers, data: { number: 7, address: site.url } });
    expect(started.status(), await started.text()).toBe(200);
    const { suiteId } = await started.json();
    const suite = async () => (await request.get(`${url}/api/suite?id=${suiteId}`)).json();
    await expect.poll(async () => (await suite()).done, { timeout: 60_000 }).toBe(true);
    return { suiteId, pull: (await suite()).pull };
  };

  site.html = site_('', '');
  const good = await check();
  expect(good.pull).toMatchObject({ number: 7, recommended: 'APPROVE' });
  expect(good.pull.summary).toContain('matches the Figma design');
  const approved = await request.post(`${url}/api/github/review`, { headers, data: { suiteId: good.suiteId } });
  expect(approved.status(), await approved.text()).toBe(200);
  expect(calls.filter((c) => c.method === 'POST').at(-1)).toMatchObject({ body: { event: 'APPROVE' } });

  site.html = '<!doctype html><p>Something else entirely</p>';
  const bad = await check();
  expect(bad.pull.recommended).toBe('REQUEST_CHANGES');
  expect((await request.post(`${url}/api/github/review`, { headers, data: { suiteId: bad.suiteId } })).status()).toBe(200);
  const sent = calls.filter((c) => c.method === 'POST').at(-1)!;
  expect(sent.body).toMatchObject({ event: 'REQUEST_CHANGES' });
  expect(String(sent.body!.body)).toContain('changes needed');
  expect((await (await request.get(`${url}/api/suite?id=${bad.suiteId}`)).json()).pull.reviewed.event).toBe('REQUEST_CHANGES');
  // The page keeps its own address, not the one of the pull request.
  expect((await pages())[0].url).toBe('https://production.example.com/');
});

world('checks only the components of the pull request, and says when one is not there', async ({ request, url, site }) => {
  await connect(request, url);
  const [design] = await (await request.post(`${url}/api/github/designs`, { headers, data: { components: ['HeroBanner', 'Card'] } })).json();
  expect(design).toMatchObject({ page: '', library: false, names: ['Footer', 'Hero Banner'], matches: { HeroBanner: ['Hero Banner'], Card: [] } });
  const check = async (only: string[]) => {
    const started = await request.post(`${url}/api/github/check`, { headers, data: { number: 7, sha: SHA, pages: [{ exportId: design.exportId, page: design.page, url: site.url }], only, areas: ['typography', 'color', 'border'] } });
    const { suiteId, error } = await started.json();
    if (error) return { error };
    let suite: any;
    await expect.poll(async () => (suite = await (await request.get(`${url}/api/suite?id=${suiteId}`)).json()).done, { timeout: 60_000 }).toBe(true);
    return { pull: suite.pull, run: await (await request.get(`${url}/api/run?id=${suite.items[0].runId}`)).json() };
  };
  // The footer is wrong, but the pull request is about the hero.
  site.html = site_('', 'color:#ff0000');
  const hero = await check(['Hero Banner']);
  expect(hero.run.checks.findings).toEqual([]);
  expect(hero.run.checks.rows.length).toBeGreaterThan(0);
  expect(new Set(hero.run.checks.rows.map((r: { element: string }) => r.element))).toEqual(new Set(['Welcome to the shop']));
  expect(hero.run.checks.inventory.map((i: { value: string }) => i.value)).toEqual(['Hero Banner']);
  expect(hero.pull).toMatchObject({ recommended: 'APPROVE', commit: SHA });
  const footer = await check(['Footer']);
  expect(footer.run.checks.findings).toContainEqual(expect.objectContaining({ area: 'color', actual: '#ff0000' }));
  expect(footer.pull.recommended).toBe('REQUEST_CHANGES');
  expect(footer.pull.summary).toContain('for Footer');
  expect(footer.pull.summary).toMatch(/What differs:\n- .*Figma #111111, page #ff0000/);

  site.html = '<!doctype html><title>Empty</title>';
  const absent = await check(['Hero Banner']);
  expect(absent.run.checks.findings).toEqual([expect.objectContaining({ priority: 'must', title: 'Component not found on the page: “Hero Banner”' })]);
  expect(absent.pull.recommended).toBe('REQUEST_CHANGES');
  expect((await check(['Card'])).error).toContain('do not have “Card”');
});

world('in the browser: sign in with a code, get the latest pull request, validate its component, send the review', async ({ page, url, site, calls, device }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  site.html = site_('color:#ff0000', '');
  await page.goto(`${url}/#github`);
  await page.getByRole('button', { name: 'Connect GitHub' }).click();
  await expect(page.getByLabel('GitHub code')).toHaveText('ABCD-1234');
  await expect(page.getByRole('link', { name: 'Open GitHub' })).toHaveAttribute('href', 'https://github.com/login/device');
  await expect(page.getByRole('region', { name: 'Latest pull request' })).toHaveCount(0);
  device.finish('gho_x');
  await page.getByLabel('Repository').fill('acme/shop', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByText('✓ sam on acme/shop')).toBeVisible();

  // The latest one is opened without asking, with its component and its address.
  await expect(page.getByLabel('Pull request', { exact: true })).toHaveValue('7');
  await expect(page.getByRole('region', { name: 'Latest pull request' })).toContainText('Components it changes: HeroBanner');
  // The design stored earlier is not used until it is imported here; clearing it starts again.
  const figma = page.getByRole('region', { name: 'Connect Figma' });
  const importDesign = async () => {
    await figma.getByRole('button', { name: 'Import from Figma' }).click();
    await page.getByLabel('Figma link').fill('https://www.figma.com/design/abc123/Shop?node-id=1-1');
    await page.getByRole('button', { name: 'Export JSON and image' }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(figma).toContainText('HeroBanner → Hero Banner');
  };
  const validate = page.getByRole('region', { name: 'Validate the components against Figma' });
  await expect(figma).toContainText('Now import the Figma page');
  await expect(validate).toHaveCount(0);
  await importDesign();
  await figma.getByRole('button', { name: 'Clear design' }).click();
  await expect(figma).toContainText('Now import the Figma page');
  await expect(validate).toHaveCount(0);
  await importDesign();
  await expect(page.getByLabel('Validate Hero Banner')).toBeChecked();
  await expect(page.getByLabel('Page address')).toHaveValue('https://shop-7.example.dev/');
  await page.getByLabel('Page address').fill(site.url);
  await page.getByLabel('Open browser windows while testing').uncheck();
  await page.getByRole('button', { name: 'Check components on 1 viewport' }).click();

  await expect(page.getByRole('heading', { name: 'Pull request #7' })).toBeVisible();
  await expect(page.getByText('this pull request should be rejected', { exact: false })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Request changes' }).click();
  await expect(page.getByText('Changes requested on GitHub.')).toBeVisible();
  expect(calls.filter((c) => c.method === 'POST').at(-1)).toMatchObject({ body: { event: 'REQUEST_CHANGES', commit_id: SHA } });
  await page.getByRole('button', { name: 'Back to the pull request' }).click();
  await expect(page.getByLabel('Page address')).toHaveValue(site.url);

  // Another pull request can be chosen, and starts without a design; the latest comes back on request.
  await page.getByLabel('Pull request', { exact: true }).selectOption('5');
  await expect(figma).toContainText('Now import the Figma page');
  await figma.getByRole('button', { name: 'Import from Figma' }).click();
  await page.getByLabel('Figma link').fill('https://www.figma.com/design/abc123/Shop?node-id=1-1');
  await page.getByRole('button', { name: 'Export JSON and image' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('None is chosen, so every component on the page is compared.')).toBeVisible();
  await page.getByRole('button', { name: 'Get the latest' }).click();
  await expect(page.getByLabel('Pull request', { exact: true })).toHaveValue('7');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect GitHub' })).toBeVisible();
  expect(errors).toEqual([]);
});

world('the repository list starts with open pull requests, and choosing one opens it', async ({ page, url }) => {
  await page.goto(`${url}/#github`);
  await page.getByText('Use a token instead').click();
  await page.getByLabel('GitHub token').fill('ghp_x');
  await page.getByRole('button', { name: 'Connect with the token' }).click();
  const field = page.getByRole('combobox', { name: 'Repository' });
  await expect(page.getByText('2 open pull requests at the top of the list')).toBeVisible();
  await field.click();
  const open = page.getByRole('group', { name: 'Open pull requests' }).getByRole('option');
  await expect(open).toHaveCount(2);
  await expect(open.nth(0)).toContainText('https://shop-7.example.dev/');
  await expect(open.nth(1)).toContainText('Draft');
  await expect(open.nth(1)).toContainText('https://github.com/acme/shop/pull/5');
  await field.fill('shop-7.example');
  await expect(page.getByRole('option')).toHaveCount(1);
  await field.fill('older');
  await field.press('Enter');
  await expect(page.getByText('✓ sam on acme/shop')).toBeVisible();
  // Not the latest one, but the one chosen.
  await expect(page.getByLabel('Pull request', { exact: true })).toHaveValue('5');
});

world('without the GitHub CLI, a token connects and leads to the same repositories', async ({ page, url, device }) => {
  device.signIn.available = () => false;
  await page.goto(`${url}/#github`);
  await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0);
  await page.getByLabel('GitHub token').fill('ghp_x');
  await page.getByRole('button', { name: 'Connect with the token' }).click();
  // A searchable list under the field: by mouse, by typing, and by keyboard.
  const field = page.getByRole('combobox', { name: 'Repository' });
  const options = page.getByRole('group', { name: 'acme', exact: true }).getByRole('option');
  await page.getByRole('button', { name: 'Show repositories' }).click();
  await expect(options).toHaveCount(2);
  await field.press('Escape');
  await expect(options).toHaveCount(0);
  await field.fill('nothing like it');
  await expect(page.getByText('None of your recent repositories has this name', { exact: false })).toBeVisible();
  await field.fill('SHOP');
  await expect(options).toHaveText(['shop']);
  await field.press('Enter');
  await expect(page.getByText('✓ sam on acme/shop')).toBeVisible();
  await page.getByRole('button', { name: 'Change repository' }).click();
  await page.getByRole('combobox', { name: 'Repository' }).click();
  await expect(options).toHaveCount(2);
  await page.getByRole('option', { name: 'acme/shop', exact: true }).click();
  await expect(page.getByText('✓ sam on acme/shop')).toBeVisible();
});
