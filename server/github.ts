/**
 * GitHub pull requests: list the open ones, and approve or reject one from what a check found.
 * Only api.github.com is ever asked. The token is held in memory (and the keychain, if the person asks),
 * never written to a file of this app, and never sent anywhere but to GitHub.
 */
import { InputError } from '../lib/errors.ts';
import type { Keychain } from '../lib/keychain.ts';

const API = 'https://api.github.com';
const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
export type Pull = { number: number; title: string; author: string; branch: string; sha: string; url: string; draft: boolean; updatedAt: string };
export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES';

export function createGithub({ fetch: http = fetch, keychain, token: given, repo: givenRepo }: { fetch?: typeof fetch; keychain?: Keychain; token?: string; repo?: string } = {}) {
  let token = given ?? keychain?.read();
  let repo = givenRepo;
  let user: string | undefined;
  let remembered = !given && Boolean(token);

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
      if (response.status === 401) throw new InputError('GitHub did not accept that token. Make a new one and connect again', 401);
      if (response.status === 403 || response.status === 404) {
        throw new InputError(`GitHub says: ${detail}. The token needs access to ${repo ?? 'the repository'} with Pull requests: read and write`, 403);
      }
      throw new InputError(`GitHub says: ${detail}${said.errors?.length ? ` (${JSON.stringify(said.errors).slice(0, 200)})` : ''}`, response.status === 422 ? 422 : 502);
    }
    return (await response.json()) as T;
  }

  return {
    status: () => ({ connected: Boolean(token && repo), repo, user, canRemember: Boolean(keychain), remembered }),

    async connect(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const entered = typeof body.token === 'string' ? body.token.trim() : token ?? '';
      const named = typeof body.repo === 'string' ? body.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '') : '';
      if (!/^[\x21-\x7e]{1,500}$/.test(entered)) throw new InputError('That does not look like a GitHub token');
      if (!REPO.test(named)) throw new InputError('Give the repository as owner/name, for example acme/website');
      const before = [token, repo];
      token = entered;
      repo = named;
      try {
        const found = await call<{ login: string }>('GET', '/user');
        await call('GET', `/repos/${named}`);
        user = found.login;
      } catch (error) {
        [token, repo] = before as [string | undefined, string | undefined];
        throw error;
      }
      if (body.token !== undefined) {
        keychain?.forget();
        remembered = body.remember === true && Boolean(keychain);
        if (remembered) keychain!.save(entered);
      }
      return this.status();
    },

    forget() {
      token = undefined;
      user = undefined;
      remembered = false;
      keychain?.forget();
      return this.status();
    },

    /** The open pull requests, newest first. */
    async pulls(): Promise<Pull[]> {
      if (!repo) throw new InputError('Connect GitHub first', 401);
      user ??= (await call<{ login: string }>('GET', '/user')).login;
      const list = await call<Array<{ number: number; title: string; user: { login: string }; head: { ref: string; sha: string }; html_url: string; draft: boolean; updated_at: string }>>(
        'GET', `/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=30`,
      );
      return list.map((p) => ({ number: p.number, title: p.title, author: p.user.login, branch: p.head.ref, sha: p.head.sha, url: p.html_url, draft: p.draft, updatedAt: p.updated_at }));
    },

    /** Approves the pull request, or asks for changes. The text is what the author reads. */
    async review(number: unknown, event: ReviewEvent, text: string) {
      if (!repo) throw new InputError('Connect GitHub first', 401);
      if (!Number.isInteger(number) || (number as number) < 1) throw new InputError('Choose a pull request');
      if (event !== 'APPROVE' && event !== 'REQUEST_CHANGES') throw new InputError('Approve or reject');
      const made = await call<{ html_url: string; state: string }>('POST', `/repos/${repo}/pulls/${number}/reviews`, { event, body: text.slice(0, 60_000) });
      return { url: made.html_url, state: made.state };
    },
  };
}
