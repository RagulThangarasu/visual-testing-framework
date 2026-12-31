/** A stand-in for GitHub, so the pull request flow can be tested without an account. */
export type Call = { method: string; path: string; body?: Record<string, unknown>; auth?: string };
export type FakePull = { number: number; title: string; files: string[]; sha?: string; preview?: string; body?: string; comments?: string[]; mainAt?: string };
/** What GitHub's one question for every repository gives. */
export type FakeOpen = { repo: string; edge?: boolean; pulls: Array<{ number: number; title: string; body?: string; comments?: string[]; deployed?: string; branch?: string; updated?: string; draft?: boolean }> };
export const SHA = 'a'.repeat(40);

/** Records each request; everything else is refused, or passed on when `others` is given. */
export function githubFake({ calls = [], pulls, failReview, others, open }: {
  calls?: Call[]; pulls: FakePull[]; failReview?: { status: number; message: string }; others?: typeof fetch; open?: FakeOpen[];
}) {
  const shown = (p: FakePull) => ({ number: p.number, title: p.title, body: p.body ?? null, user: { login: 'kim' }, head: { ref: `branch-${p.number}`, sha: p.sha ?? SHA, repo: { full_name: 'acme/shop' } }, html_url: `https://github.com/acme/shop/pull/${p.number}`, draft: false, updated_at: '2026-01-01T00:00:00Z' });
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== 'api.github.com') return others ? others(input, init) : Response.json({}, { status: 404 });
    calls.push({ method: init?.method ?? 'GET', path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: (init?.headers as Record<string, string>)?.authorization });
    const path = url.pathname.replace('/repos/acme/shop', '');
    const pull = pulls.find((p) => path.startsWith(`/pulls/${p.number}`));
    if (url.pathname === '/graphql' && open) {
      // Answers only what is asked, under the names it was asked by.
      const asked = [...String(JSON.parse(String(init!.body)).query).matchAll(/(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)];
      return Response.json({ errors: [{ message: 'one organisation refused' }], data: Object.fromEntries(asked.map(([, alias, owner, name]) => {
        const r = open.find((o) => o.repo === `${owner}/${name}`);
        return [alias, r ? {
          nameWithOwner: r.repo, fstab: r.edge ? { __typename: 'Blob' } : null, head: null,
          pullRequests: { nodes: r.pulls.map((p) => ({
            number: p.number, title: p.title, url: `https://github.com/${r.repo}/pull/${p.number}`, body: p.body ?? '', isDraft: Boolean(p.draft), updatedAt: p.updated ?? '2026-01-01T00:00:00Z',
            headRefName: p.branch ?? `branch-${p.number}`, headRepository: { nameWithOwner: r.repo }, comments: { nodes: (p.comments ?? []).map((body) => ({ body })) },
            commits: { nodes: [{ commit: { deployments: { nodes: p.deployed ? [{ latestStatus: { state: 'SUCCESS', environmentUrl: p.deployed } }] : [] } } }] },
          })) },
        } : null];
      })) });
    }
    if (url.pathname === '/user') return Response.json({ login: 'sam' });
    if (url.pathname === '/user/repos') return Response.json((open ?? [{ repo: 'acme/other', pulls: [] }, { repo: 'acme/shop', pulls: [] }]).map((r) => ({ full_name: r.repo, open_issues_count: r.pulls.length })));
    if (path === '') return Response.json({ full_name: 'acme/shop' });
    if (path === '/pulls') return Response.json(pulls.map(shown));
    if (pull && path.endsWith('/files')) return Response.json(pull.files.map((filename) => ({ filename, status: 'modified' })));
    if (pull && path.endsWith('/reviews')) {
      if (failReview) return Response.json({ message: failReview.message }, { status: failReview.status });
      return Response.json({ html_url: `https://github.com/acme/shop/pull/${pull.number}#review-1`, state: 'APPROVED' });
    }
    if (pull) return Response.json(shown(pull));
    const deployed = pulls.find((p) => p.preview);
    const commented = pulls.find((p) => path === `/issues/${p.number}/comments`);
    if (commented) return Response.json((commented.comments ?? []).map((body) => ({ body })));
    const main = pulls.find((p) => p.mainAt);
    if (path === '/deployments' && !url.searchParams.has('sha') && main) return Response.json([{ id: 2, environment: 'github-pages' }]);
    if (path === '/deployments/2/statuses') return Response.json([{ state: 'success', environment_url: main!.mainAt }]);
    if (path === '/deployments') return Response.json(deployed ? [{ id: 1 }] : []);
    if (path === '/deployments/1/statuses') return Response.json([{ state: 'success', environment_url: deployed!.preview }]);
    return Response.json({ message: 'Not Found' }, { status: 404 });
  }) as typeof fetch;
}
