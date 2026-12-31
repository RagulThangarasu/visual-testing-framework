/** The addresses a pull request gives for the place it is running, the likeliest first. */
export type Preview = {
  url: string;
  /** Where it was found, in words. */
  from: string;
  /** Shows another version, such as the live site or the main branch: offered, never chosen by itself. */
  other?: boolean;
};
export type Found = Preview & { score: number };

/** Hosts that give each branch an address of its own. */
export const PREVIEW_HOST = /\.(vercel\.app|netlify\.app|pages\.dev|web\.app|onrender\.com|amplifyapp\.com|chromatic\.com|(aem|hlx)\.(page|live))$/;
/** Links that are about the work, not the site itself. */
const NOT_A_SITE = /(^|\.)(github\.com|githubusercontent\.com|githubassets\.com|vercel\.com|vercel\.live|netlify\.com|figma\.com|shields\.io|atlassian\.net|slack\.com|google\.com|youtube\.com|youtu\.be|loom\.com|trello\.com|linear\.app|notion\.so|pagespeed\.web\.dev|web\.dev|npmjs\.com|w3\.org|mozilla\.org|stackoverflow\.com|coderabbit\.ai|sonarcloud\.io|www\.chromatic\.com)$/;
const FILE = /\.(png|jpe?g|gif|svg|webp|avif|mp4|mov|webm|pdf|zip)$/i;
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The site addresses in a description or comment. "Before", "Production" and `main--` addresses show the old version. */
export function previewsIn(text: string, from: string, branch: string): Found[] {
  const found: Found[] = [];
  let heading = '';
  // Comments of a template and embedded pictures are not links the author gave.
  for (const line of text.replace(/<!--[\s\S]*?-->/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').split(/\r?\n/)) {
    const links = line.match(/https?:\/\/[^\s<>"'`|\\)\]]+/g) ?? [];
    const words = line.replace(/https?:\/\/[^\s<>"'`|\\)\]]+/g, ' ');
    if (!links.length) {
      if (words.trim()) heading = words;
      continue;
    }
    // A link alone on its line is described by the line above it.
    const said = /\p{L}{2}/u.test(words) ? words : heading;
    for (const link of links) {
      const plain = link.replace(/[.,;:!?*_]+$/, '');
      if (!URL.canParse(plain)) continue;
      const url = new URL(plain);
      if (NOT_A_SITE.test(url.hostname) || FILE.test(url.pathname) || url.username) continue;
      const host = url.hostname;
      const own = slug(branch).length > 2 && !/^(main|master)$/i.test(branch) && host.split('.')[0].includes(slug(branch));
      const other = !own && (/^(main|master)--/.test(host) || /\b(before|production|prod|live site|current|original)\b/i.test(said));
      const score = other ? 0 : own ? 110 : PREVIEW_HOST.test(host) || /^(localhost|127\.0\.0\.1)$/.test(host) ? 90
        : /\b(after|preview|stag(e|ing)|deploy\w*|demo|test|url)\b/i.test(said) ? 80 : 50;
      found.push({ url: url.href, from, score, ...(other ? { other } : {}) });
    }
  }
  return found;
}

/** Each address once, the likeliest first; those of another version last. */
export function rankPreviews(found: Found[]): Preview[] {
  const seen = new Set<string>();
  return found
    .map((item, at) => ({ item, at }))
    .sort((a, b) => b.item.score - a.item.score || a.at - b.at)
    .map(({ item: { score: _, ...preview } }) => preview)
    .filter(({ url }) => !seen.has(url) && seen.add(url))
    .slice(0, 10);
}
