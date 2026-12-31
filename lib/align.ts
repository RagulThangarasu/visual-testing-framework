/**
 * A picture checked against a site. Content that sits a few pixels lower would
 * make everything under it look different, so the rows of the two are lined up
 * first, and the movement is reported on its own. Only where the pictures differ
 * is said, and what the issue is (issues.ts): no colour, font or size is ever read out of a picture.
 */
import { PNG } from 'pngjs';
import { REVIEW_MAX_DIFF_RATIO } from '../targets.ts';
import type { Rect } from './baseline.ts';
import type { Area, Level } from './areas.ts';
import type { PageSnapshot } from './inspect.ts';
import { explainAreas } from './issues.ts';
import { overviewOf } from './overview.ts';
import { compareWithDesign, MOST_REGIONS, type Region, type Verdict } from './design.ts';

/** From this height of the picture down, the site sits `by` pixels lower (or higher, when negative). */
export type Shift = { y: number; by: number };
/** A band of content that only one of the two has. `y` is in that one's own pixels. */
export type Band = { y: number; height: number; only: 'picture' | 'site' };

/** What an area of difference is: something one side lacks, a background in another colour, or simply not the same. */
export type Kind = 'missing' | 'extra' | 'colour' | 'different' | 'spacing';
/** The check each kind belongs to. Content that sits higher or lower belongs to spacing. */
const KIND_AREA: Record<Kind, Area> = { missing: 'size', extra: 'size', colour: 'color', different: 'pixels', spacing: 'spacing' };
/** What a picture can answer about how a site looks. */
export const LOOK_AREAS: Area[] = ['color', 'spacing', 'size', 'pixels'];

/**
 * Whether nothing is drawn in an area: a flat colour or a smooth gradient, with no
 * edges of text, icons or photos. The rim is left out, as it touches what is next to it.
 */
function isPlain(image: PNG, box: { x: number; y: number; width: number; height: number }): boolean {
  const rim = Math.min(box.width, box.height) >= 12 ? 3 : 0;
  const right = Math.min(image.width, box.x + box.width - rim) - 2;
  const bottom = Math.min(image.height, box.y + box.height - rim) - 2;
  let total = 0;
  let edges = 0;
  for (let y = Math.max(0, box.y + rim); y < bottom; y++) {
    for (let x = Math.max(0, box.x + rim); x < right; x++, total++) {
      const at = (y * image.width + x) * 4;
      const beside = at + 8;
      const below = at + image.width * 8;
      for (let c = 0; c < 3; c++) {
        const here = image.data[at + c];
        if (Math.abs(here - image.data[beside + c]) > 20 || Math.abs(here - image.data[below + c]) > 20) {
          edges++;
          break;
        }
      }
    }
  }
  return edges <= total * 0.005;
}

const BUCKETS = 32;
/**
 * Stretching plain spacing costs little. Leaving anything else out costs more than
 * comparing it with something different, so that a change is never skipped over.
 */
const SPACING = 1;
const LEFT_OUT = 130;
/**
 * Smaller movements are rounding and soft edges: how far content must have moved,
 * and over how many rows, to be listed at each strictness.
 */
const NOTICE = { standard: { by: 12, rows: 30 }, strict: { by: 4, rows: 12 } };
const BAND = 8;

/** Each row as a few average colours, and whether it only repeats the row above. */
function rows(image: PNG, width: number) {
  const signature = new Uint8Array(image.height * BUCKETS * 3);
  const plain = new Uint8Array(image.height);
  const size = Math.max(1, Math.floor(width / BUCKETS));
  for (let y = 0; y < image.height; y++) {
    for (let b = 0; b < BUCKETS; b++) {
      const sum = [0, 0, 0];
      const from = Math.min(b * size, width - 1);
      const to = Math.min(from + size, width);
      for (let x = from; x < to; x++) {
        const at = (y * image.width + x) * 4;
        for (let c = 0; c < 3; c++) sum[c] += image.data[at + c];
      }
      for (let c = 0; c < 3; c++) signature[(y * BUCKETS + b) * 3 + c] = sum[c] / (to - from);
    }
    let repeats = y > 0;
    for (let x = 0; repeats && x < width; x++) {
      const at = (y * image.width + x) * 4;
      const above = at - image.width * 4;
      repeats = [0, 1, 2].every((c) => Math.abs(image.data[at + c] - image.data[above + c]) <= 4);
    }
    plain[y] = repeats ? 1 : 0;
  }
  return { signature, plain };
}

/** For each row of the picture, the row of the site that stands for it, or -1. */
function lineUp(a: PNG, b: PNG) {
  const width = Math.min(a.width, b.width);
  const left = rows(a, width);
  const right = rows(b, width);
  const n = a.height;
  const m = b.height;
  // Only movements up to this far are looked for, which keeps long pages quick.
  const reach = Math.abs(m - n) + 600;
  const span = reach * 2 + 1;
  const step = new Uint8Array((n + 1) * span); // 0: both rows, 1: picture only, 2: site only
  let before = new Float64Array(span).fill(Infinity);
  let now = new Float64Array(span);
  const size = BUCKETS * 3;
  const cost = (i: number, j: number) => {
    let total = 0;
    for (let k = 0; k < size; k++) total += Math.abs(left.signature[i * size + k] - right.signature[j * size + k]);
    return total / size;
  };
  // A row is spacing when it repeats the row above and the other side shows the same there.
  const spacing = (plain: number, i: number, j: number) => Boolean(plain) && i >= 0 && j >= 0 && i < n && j < m && cost(i, j) <= 3;
  const skipsPicture = (i: number, j: number) => spacing(left.plain[i], i, j - 1) || spacing(left.plain[i], i, j);
  const skipsSite = (i: number, j: number) => spacing(right.plain[j], i - 1, j) || spacing(right.plain[j], i, j);
  for (let i = 0; i <= n; i++) {
    now.fill(Infinity);
    for (let k = 0; k < span; k++) {
      const j = i + k - reach;
      if (j < 0 || j > m) continue;
      let best = i === 0 && j === 0 ? 0 : Infinity;
      let how = 0;
      if (i > 0 && j > 0) best = before[k] + cost(i - 1, j - 1);
      if (i > 0 && k + 1 < span) {
        const skip = before[k + 1] + (skipsPicture(i - 1, j) ? SPACING : LEFT_OUT);
        if (skip < best) [best, how] = [skip, 1];
      }
      if (j > 0 && k > 0) {
        const skip = now[k - 1] + (skipsSite(i, j - 1) ? SPACING : LEFT_OUT);
        if (skip < best) [best, how] = [skip, 2];
      }
      now[k] = best;
      step[i * span + k] = how;
    }
    [before, now] = [now, before];
  }
  const match = new Int32Array(n).fill(-1);
  const used = new Uint8Array(m);
  // Rows of either side that are only spacing, and so not something missing.
  const spaced = new Uint8Array(n);
  const stretched = new Uint8Array(m);
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const how = i === 0 ? 2 : j === 0 ? 1 : step[i * span + (j - i + reach)];
    if (how === 0) {
      match[--i] = --j;
      used[j] = 1;
    } else if (how === 1) {
      i--;
      spaced[i] = skipsPicture(i, j) ? 1 : 0;
    } else {
      j--;
      stretched[j] = skipsSite(i, j) ? 1 : 0;
    }
  }
  return { match, used, spaced, stretched, left };
}

function bandsOf(only: Band['only'], length: number, missing: (y: number) => boolean): Band[] {
  const found: Band[] = [];
  for (let y = 0; y < length; y++) {
    if (!missing(y)) continue;
    const start = y;
    while (y < length && missing(y)) y++;
    if (y - start >= BAND) found.push({ y: start, height: y - start, only });
  }
  return found;
}

export function comparePicture(picture: Buffer, site: Buffer, level: Level = 'standard', areas: Area[] = LOOK_AREAS, about?: { page?: PageSnapshot; scale: number }) {
  const notice = NOTICE[level];
  const a = PNG.sync.read(picture);
  const b = PNG.sync.read(site);
  const { match, used, spaced, stretched, left } = lineUp(a, b);

  // The site, redrawn so that each row sits where the picture has it.
  const redrawn = new PNG({ width: b.width, height: a.height });
  const nearest = new Int32Array(a.height);
  let last = 0;
  for (let y = 0; y < a.height; y++) {
    const j = match[y];
    if (j >= 0) last = j;
    nearest[y] = Math.min(b.height - 1, j >= 0 ? j : last);
    const row = redrawn.data.subarray(y * b.width * 4, (y + 1) * b.width * 4);
    // Spacing that only the picture has is movement, not something drawn differently.
    if (j < 0 && spaced[y] && a.width === b.width) a.data.copy(row, 0, y * a.width * 4, (y + 1) * a.width * 4);
    else b.data.copy(row, 0, nearest[y] * b.width * 4, (nearest[y] + 1) * b.width * 4);
  }

  const shifts: Shift[] = [];
  let current = 0;
  let candidate = 0;
  let since = 0;
  let held = 0;
  for (let y = 0; y < a.height; y++) {
    if (match[y] < 0 || left.plain[y]) continue;
    const offset = match[y] - y;
    if (Math.abs(offset - candidate) > 1) [candidate, since, held] = [offset, y, 0];
    if (++held === notice.rows && Math.abs(candidate - current) >= notice.by) {
      current = candidate;
      shifts.push({ y: since, by: current });
    }
  }
  const bands = [
    ...bandsOf('picture', a.height, (y) => match[y] < 0 && !spaced[y]),
    ...bandsOf('site', b.height, (y) => !used[y] && !stretched[y]),
  ];

  const { diffImage, verdict, regions, regionCount: _all, ...compared } = compareWithDesign(picture, PNG.sync.write(redrawn), Infinity);
  const wants = (area: Area) => areas.includes(area);
  const named = regions
    .map((r) => {
      const inPicture = !isPlain(a, r);
      const onSite = !isPlain(redrawn, r);
      const kind: Kind = inPicture && onSite ? 'different' : inPicture ? 'missing' : onSite ? 'extra' : 'colour';
      return { ...r, kind };
    })
    .filter((r) => wants(KIND_AREA[r.kind]));
  if (!wants('spacing')) shifts.length = 0;
  if (!wants('size')) bands.length = 0;
  const listedRegions = named.slice(0, MOST_REGIONS);
  // How much higher or lower the picture has what stands in these rows of the site: the middle of what each row says.
  const back = new Int32Array(b.height).fill(-1);
  match.forEach((j, i) => { if (j >= 0) back[j] = i; });
  const movedBy = (top: number, bottom: number) => {
    const offsets: number[] = [];
    for (let j = Math.max(0, Math.floor(top)); j < Math.min(b.height, bottom); j++) if (back[j] >= 0 && !left.plain[back[j]]) offsets.push(back[j] - j);
    if (offsets.length) return offsets.sort((p, q) => p - q)[offsets.length >> 1];
    // Rows only the site has say nothing themselves; what they stand under does.
    for (let j = Math.min(b.height - 1, Math.max(0, Math.floor(top))); j >= 0; j--) if (back[j] >= 0) return back[j] - j;
    return 0;
  };
  const explained = about && explainAreas(named, { picture: a, site: b, level, ...about, movedBy });
  const inImage = (box: { x: number; y: number; width: number; height: number }) => {
    const scale = about!.scale;
    const x = Math.max(0, Math.round(box.x * scale));
    const y = Math.max(0, Math.round(box.y * scale));
    return { x, y, width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
  };
  const moves = wants('spacing') && explained ? explained.moved.map(({ at, box, issues }) => ({ ...inImage(at), pixels: 0, kind: 'spacing' as Kind, issues, site: inImage(box) })) : [];
  const siteOf = (r: Rect) => ({ x: r.x, y: nearest[Math.min(a.height - 1, r.y)] ?? r.y, width: r.width, height: r.height });
  const overview = explained && overviewOf({
    blocks: about?.page?.blocks ?? [], looked: explained.looked, areas, scale: about!.scale,
    regions: named.map((r, i) => ({ x: r.x, y: r.y, width: r.width, height: r.height, kind: r.kind, site: siteOf(r), issues: explained.named[i] })),
    picture: { width: a.width, height: a.height }, site: { width: b.width, height: b.height },
    toPicture: (y) => Math.min(a.height, Math.max(0, y + movedBy(y, y + 1))),
  });
  const listed = named.length + moves.length + shifts.length + bands.length > 0;
  const share = named.reduce((sum, r) => sum + r.pixels, 0) / (a.width * a.height);
  const judged: Verdict = LOOK_AREAS.every(wants)
    ? verdict === 'passed' && (moves.length || shifts.length || bands.length) ? 'review' : verdict
    // Only what was asked for counts.
    : !listed ? 'passed' : share > REVIEW_MAX_DIFF_RATIO ? 'failed' : 'review';
  // A small part that is gone or replaced can be few pixels, and still matters.
  const moved: Verdict = judged === 'passed' && overview?.sections.some((s) => s.status === 'major') ? 'review' : judged;
  return {
    ...compared,
    verdict: moved,
    // Sizes as they really are, not of the redrawn copy.
    sizeMatches: a.width === b.width && a.height === b.height,
    stageSize: { width: b.width, height: b.height },
    shifts,
    bands,
    /** Each area where the picture has it, and where that is on the site's own screenshot. */
    regionCount: named.length + moves.length,
    regions: [...listedRegions.map((r, i) => ({ ...r, issues: explained?.named[i], site: siteOf(r) as Omit<Region, 'pixels'> })), ...moves.slice(0, MOST_REGIONS)],
    /** The page section by section, when the page itself could be read. */
    overview,
    diffImage,
  };
}

export type PictureComparison = Omit<ReturnType<typeof comparePicture>, 'diffImage'>;
