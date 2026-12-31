/**
 * GitHub pull requests: sign in, read the open ones with the components they change and where they run, and
 * approve or reject one from what a check found. Only api.github.com is ever asked. The token is held in memory (and the keychain, if the person asks),
 * never written to a file of this app, and never sent anywhere but to GitHub.
 */
import { InputError } from '../lib/errors.ts';
import { changedComponents } from '../lib/components.ts';
import type { Keychain } from '../lib/keychain.ts';
import { PREVIEW_HOST, previewsIn, rankPreviews, type Found, type Preview } from '../lib/previews.ts';
import type { SignIn } from './github-sign-in.ts';

const API = 'https://api.github.com';
const REPO = /^(?!\.{1,2}\/)[\w.-]{1,100}\/(?!\.{1,2}$)[\w.-]{1,100}$/;
export type Pull = { number: number; title: string; author: string; branch: string; sha: string; url: string; draft: boolean; updatedAt: string };
/** What a pull request changes, and where it is running when GitHub knows. */
export type PullDetail = Pull & { files: number; components: string[]; stories: boolean; shared: boolean; preview?: string; previews: Preview[] };
type ApiPull = { number: number; title: string; body?: string | null; user: { login: string } | null; head: { ref: string; sha: string; repo?: { full_name: string } | null }; html_url: string; draft: boolean; updated_at: string };
const describe = (p: ApiPull): Pull => ({ number: p.number, title: p.title, author: p.user?.login ?? 'unknown', branch: p.head.ref, sha: p.head.sha, url: p.html_url, draft: p.draft, updatedAt: p.updated_at });
const repoName = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '').replace(/\.git$/, '') : '');
/** Edge Delivery serves every branch at branch--repo--owner. */
const edgeAddress = (branch: string, repo: string) => {
  const [owner, name] = repo.toLowerCase().split('/');
  return `https://${branch.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}--${name}--${owner}.aem.page`;
};
/** An open pull request of any repository, to choose straight from the list of repositories. */
export type OpenPull = { repo: string; number: number; title: string; url: string; draft: boolean; preview?: string };
type OpenNode = {
  number: number; title: string; url: string; body: string; isDraft: boolean; updatedAt: string; headRefName: string; headRepository: { nameWithOwner: string } | null;
  comments: { nodes: Array<{ body: string }> };
  commits: { nodes: Array<{ commit: { deployments: { nodes: Array<{ latestStatus: { state: string; environmentUrl: string | null } | null }> } } }> };
};
type OpenRepo = { nameWithOwner: string; fstab: unknown; head: unknown; pullRequests: { nodes: Array<OpenNode | null> } };
/** Repositories in one question: GitHub gives up on a question that takes it more than ten seconds. */
const OPEN_BATCH = 8;
const openQuestion = (repos: string[]) => `{ ${repos.map((full, i) => {
  const [owner, name] = full.split('/');
  return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ...open }`;
}).join(' ')} } fragment open on Repository {
  nameWithOwner fstab: object(expression: "HEAD:fstab.yaml") { __typename } head: object(expression: "HEAD:head.html") { __typename }
  pullRequests(states: OPEN, first: 5, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes {
    number title url body isDraft updatedAt headRefName headRepository { nameWithOwner }
    comments(last: 5) { nodes { body } }
    commits(last: 1) { nodes { commit { deployments(last: 3) { nodes { latestStatus { state environmentUrl } } } } } }
  } }
}`;
export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES';

export function createGithub({ fetch: http = fetch, keychain, token: given, repo: givenRepo, signIn }: { fetch?: typeof fetch; keychain?: Keychain; token?: string; repo?: string; signIn?: SignIn } = {}) {
  let token = given ?? keychain?.read();
  let repo = givenRepo;
  let user: string | undefined;
  let remembered = !given && Boolean(token);
  /** A sign-in under way: the code to enter on GitHub. */
  let waiting: { code: string; url: string; cancel(): void } | undefined;
  let attempt = 0; // changes whenever an earlier sign-in must no longer count
  let failure: string | undefined;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!token) throw new InputError('Connect GitHub first', 401);
    const response = await http(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        'user-agent': 'visual-compare', ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {
      throw new InputError('GitHub could not be reached', 502);
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => ({}))) as { message?: string; errors?: unknown[] };
      const detail = said.message ?? response.statusText;
      if (response.status === 401) {
        token = undefined; // so the screen asks to connect again
        user = undefined;
        remembered = false;
        throw new InputError('GitHub no longer accepts this sign-in or token. Connect again', 401);
      }
      if (response.status === 403 || response.status === 404) {
        throw new InputError(`GitHub says: ${detail}. Your sign-in needs access to ${repo ?? 'the repository'} with Pull requests: read and write`, 403);
      }
      throw new InputError(`GitHub says: ${detail}${said.errors?.length ? ` (${JSON.stringify(said.errors).slice(0, 200)})` : ''}`, response.status === 422 ? 422 : 502);
    }
    return (await response.json()) as T;
  }

  /** One page of an endless list, or nothing: what is only nice to know never stops the flow. */
  const maybe = <T>(path: string) => call<T>('GET', path).catch(() => undefined);

  /** The addresses hosts reported for deployments. */
  async function deployed(query: string): Promise<Array<{ url: string; environment: string }>> {
    const deployments = (await maybe<Array<{ id: number; environment?: string }>>(`/repos/${repo}/deployments?${query}`)) ?? [];
    const found = await Promise.all(deployments.map(async ({ id, environment }) => {
      const [last] = (await maybe<Array<{ state: string; environment_url?: string }>>(`/repos/${repo}/deployments/${id}/statuses?per_page=1`)) ?? [];
      const url = last?.state === 'success' && last.environment_url?.startsWith('https://') && URL.canParse(last.environment_url) ? new URL(last.environment_url).href : '';
      return { url, environment: environment ?? '' };
    }));
    return found.filter((d) => d.url);
  }

  /** Every address the pull request has: from hosts, its description and its comments. */
  async function previewsOf(pull: ApiPull, blocks: boolean): Promise<Preview[]> {
    const branch = pull.head.ref;
    const [own, status, checks, comments, root] = await Promise.all([
      deployed(`sha=${pull.head.sha}&per_page=5`),
      maybe<{ statuses?: Array<{ target_url?: string | null }> }>(`/repos/${repo}/commits/${pull.head.sha}/status`),
      maybe<{ check_runs?: Array<{ details_url?: string | null; output?: { summary?: string | null } }> }>(`/repos/${repo}/commits/${pull.head.sha}/check-runs?per_page=50`),
      maybe<Array<{ body?: string | null }>>(`/repos/${repo}/issues/${pull.number}/comments?per_page=100`),
      blocks && pull.head.repo ? maybe<Array<{ name: string }>>(`/repos/${repo}/contents?ref=${pull.head.sha}`) : undefined,
    ]);
    const reported = [
      ...(status?.statuses ?? []).map((s) => s.target_url),
      ...(checks?.check_runs ?? []).flatMap((c) => [c.details_url, c.output?.summary]),
    ].filter(Boolean).join('\n');
    const found: Found[] = [
      ...own.map((d) => ({ url: d.url, from: 'its deployment', score: 100 })),
      // A check often links to its own log, so only addresses of a preview host count.
      ...previewsIn(reported, 'its checks', branch).filter((p) => PREVIEW_HOST.test(new URL(p.url).hostname)),
      ...previewsIn(pull.body ?? '', 'its description', branch),
      // The newest comment has the newest address.
      ...(comments ?? []).toReversed().flatMap((c) => previewsIn(c.body ?? '', 'a comment', branch)),
    ];
    if (root?.some((f) => ['fstab.yaml', 'head.html'].includes(f.name))) found.push({ url: `${edgeAddress(branch, pull.head.repo!.full_name)}/`, from: 'its branch name', score: 70 });
    if (!found.some((f) => !f.other)) {
      for (const d of await deployed('per_page=8')) found.push({ url: d.url, from: `another version${d.environment ? ` (${d.environment})` : ''}`, other: true, score: 0 });
    }
    return rankPreviews(found);
  }

  function keep(secret: string, remember: boolean) {
    keychain?.forget();
    remembered = remember && Boolean(keychain);
    if (remembered) keychain!.save(secret);
  }

  function stopWaiting() {
    attempt++;
    waiting?.cancel();
    waiting = undefined;
  }

  return {
    status: () => ({
      connected: Boolean(token && repo), signedIn: Boolean(token), repo: token ? repo : undefined, user, canRemember: Boolean(keychain), remembered,
      canSignIn: Boolean(signIn?.available()), waiting: waiting && { code: waiting.code, url: waiting.url }, error: failure,
    }),

    /** Asks GitHub for a code to show. The sign-in completes by itself once the person has entered it there. */
    async signIn(input: unknown) {
      if (!signIn) throw new InputError('Signing in with a code is not available here. Use a token instead', 409);
      stopWaiting();
      failure = undefined;
      const mine = attempt;
      const remember = (input as { remember?: unknown } | undefined)?.remember === true;
      const started = await signIn.start();
      if (mine !== attempt) {
        started.cancel();
        return this.status();
      }
      waiting = started;
      void started.token.then(async (secret) => {
        if (mine !== attempt) return;
        token = secret;
        user = (await call<{ login: string }>('GET', '/user')).login;
        keep(secret, remember);
      }).catch((error) => {
        if (mine === attempt) failure = error instanceof Error ? error.message : 'GitHub sign-in did not finish. Try again';
      }).finally(() => {
        if (mine === attempt) waiting = undefined;
      });
      return this.status();
    },

    cancelSignIn() {
      stopWaiting();
      failure = undefined;
      return this.status();
    },

    /** The repositories the person can open, the one worked on last first. */
    async repos() {
      user ??= (await call<{ login: string }>('GET', '/user')).login;
      return (await call<Array<{ full_name: string }>>('GET', '/user/repos?per_page=100&sort=pushed')).map((r) => r.full_name);
    },

    /** The open pull requests of those repositories, the one changed last first, with where each runs when it says so. */
    async open(): Promise<OpenPull[]> {
      // GitHub counts pull requests among the open issues, so a repository with none needs no question.
      const listed = await call<Array<{ full_name: string; open_issues_count: number }>>('GET', '/user/repos?per_page=100&sort=pushed');
      const names = listed.filter((r) => r.open_issues_count > 0 && REPO.test(r.full_name)).map((r) => r.full_name);
      const batches = Array.from({ length: Math.ceil(names.length / OPEN_BATCH) }, (_, i) => names.slice(i * OPEN_BATCH, (i + 1) * OPEN_BATCH));
      const ask = async (batch: string[]) => {
        const said = await call<{ data?: Record<string, OpenRepo | null> | null; errors?: Array<{ message: string }> }>('POST', '/graphql', { query: openQuestion(batch) });
        // An organisation that refuses this sign-in is left out; the others are still given.
        if (!said.data) throw new InputError(`GitHub says: ${said.errors?.[0]?.message ?? 'the open pull requests could not be read'}`, 502);
        return Object.values(said.data);
      };
      const nodes = (await Promise.all(batches.map((batch) => ask(batch).catch(() => ask(batch))))).flat();
      return nodes
        .flatMap((r) => (r?.pullRequests?.nodes ?? []).flatMap((p) => (p ? [{ r: r!, p }] : [])))
        .sort((a, b) => b.p.updatedAt.localeCompare(a.p.updatedAt))
        .map(({ r, p }) => {
          const found: Found[] = [
            ...p.commits.nodes.flatMap((c) => c.commit.deployments.nodes).toReversed().flatMap(({ latestStatus: s }) =>
              (s && ['SUCCESS', 'ACTIVE'].includes(s.state) && s.environmentUrl?.startsWith('https://') && URL.canParse(s.environmentUrl) ? [{ url: new URL(s.environmentUrl).href, from: 'its deployment', score: 100 }] : [])),
            ...previewsIn(p.body, 'its description', p.headRefName),
            ...p.comments.nodes.toReversed().flatMap((c) => previewsIn(c.body, 'a comment', p.headRefName)),
          ];
          if ((r.fstab || r.head) && p.headRepository) found.push({ url: `${edgeAddress(p.headRefName, p.headRepository.nameWithOwner)}/`, from: 'its branch name', score: 70 });
          return { repo: r.nameWithOwner, number: p.number, title: p.title, url: p.url, draft: p.isDraft, preview: rankPreviews(found).find((f) => !f.other)?.url };
        });
    },

    async choose(input: unknown) {
      const named = repoName((input as { repo?: unknown } | undefined)?.repo);
      if (!REPO.test(named)) throw new InputError('Give the repository as owner/name, for example acme/website');
      const before = repo;
      repo = named;
      try {
        repo = (await call<{ full_name?: string }>('GET', `/repos/${named}`)).full_name ?? named;
      } catch (error) {
        repo = before;
        throw error;
      }
      return this.status();
    },

    async connect(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const entered = typeof body.token === 'string' ? body.token.trim() : token ?? '';
      const named = repoName(body.repo);
      if (!/^[\x21-\x7e]{1,500}$/.test(entered)) throw new InputError('That does not look like a GitHub token');
      // The repository can also be chosen afterwards, from a list.
      if (named && !REPO.test(named)) throw new InputError('Give the repository as owner/name, for example acme/website');
      const before = [token, repo];
      token = entered;
      if (named) repo = named;
      try {
        const found = await call<{ login: string }>('GET', '/user');
        if (named) await call('GET', `/repos/${named}`);
        user = found.login;
      } catch (error) {
        [token, repo] = before as [string | undefined, string | undefined];
        throw error;
      }
      stopWaiting();
      failure = undefined;
      if (body.token !== undefined) keep(entered, body.remember === true);
      return this.status();
    },

    forget() {
      stopWaiting();
      failure = undefined;
      token = undefined;
      repo = givenRepo;
      user = undefined;
      remembered = false;
      keychain?.forget();
      return this.status();
    },

    /** The open pull requests, the latest first. */
    async pulls(): Promise<Pull[]> {
      if (!repo) throw new InputError('Connect GitHub first', 401);
      user ??= (await call<{ login: string }>('GET', '/user')).login;
      const list = await call<ApiPull[]>('GET', `/repos/${repo}/pulls?state=open&sort=created&direction=desc&per_page=30`);
      return list.map(describe);
    },

    /** One pull request as it is now: the components its files belong to, and where it runs. */
    async pull(number: unknown): Promise<PullDetail> {
      if (!repo) throw new InputError('Connect GitHub first', 401);
      if (!Number.isInteger(number) || (number as number) < 1) throw new InputError('Choose a pull request');
      const found = await call<ApiPull>('GET', `/repos/${repo}/pulls/${number}`);
      const changed: string[] = [];
      // GitHub gives 100 files at a time; a larger change is read up to 300.
      for (let page = 1; page <= 3; page++) {
        const files = await call<Array<{ filename: string; status: string }>>('GET', `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
        changed.push(...files.filter((f) => f.status !== 'removed').map((f) => f.filename));
        if (files.length < 100) break;
      }
      const components = changedComponents(changed);
      const previews = await previewsOf(found, changed.some((f) => /(^|\/)blocks\//.test(f)));
      return {
        ...describe(found), files: changed.length, components,
        stories: changed.some((f) => /\.stories\.\w+$|(^|\/)\.storybook\//.test(f)),
        // A shared style or script can change any component, so checking only the named ones is not enough.
        shared: changed.some((f) => /\.(css|scss|sass|less)$/i.test(f) && !changedComponents([f]).length),
        previews, preview: previews.find((p) => !p.other)?.url,
      };
    },

    /** Approves the pull request, or asks for changes. The text is what the author reads; `commit` is what was checked. */
    async review(number: unknown, event: ReviewEvent, text: string, commit?: string) {
      if (!repo) throw new InputError('Connect GitHub first', 401);
      if (!Number.isInteger(number) || (number as number) < 1) throw new InputError('Choose a pull request');
      if (event !== 'APPROVE' && event !== 'REQUEST_CHANGES') throw new InputError('Approve or reject');
      const made = await call<{ html_url: string; state: string }>('POST', `/repos/${repo}/pulls/${number}/reviews`, { event, body: text.slice(0, 60_000), ...(commit ? { commit_id: commit } : {}) });
      return { url: made.html_url, state: made.state };
    },
  };
}
