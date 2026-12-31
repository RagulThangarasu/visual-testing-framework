/**
 * Names what is wrong where a picture and a site differ: spacing, alignment, line height, font size,
 * colour and so on. The page says which text or image stands there; the same piece is then looked for
 * in the picture, and only how it lies there is measured. No font, colour or word is read out of the
 * picture, so what cannot be told apart by measuring is said to be one of two things, never guessed.
 */
import type { PNG } from 'pngjs';
import { hex as hexOf, type Rect, type Rgba } from './baseline.ts';
import type { Level } from './areas.ts';
import type { PageSnapshot, PageText } from './inspect.ts';

export type Issue = {
  title: string; detail: string; element?: string;
  /** Which of the standard messages it is, and by how much it is off: pixels, or percent for sizes. */
  kind?: keyof typeof ISSUES; by?: number;
};

/** The standard messages. */
export const ISSUES = {
  spacing: 'Spacing issue', alignment: 'Alignment issue', lineHeight: 'Line height issue', fontSize: 'Font size issue',
  font: 'Font issue', colour: 'Text colour issue', background: 'Background colour issue',
  words: 'Wording issue', wrap: 'Line break issue', wording: 'Font or wording issue', image: 'Image issue', imageSize: 'Image size issue', graphic: 'Icon, border or shape issue',
  missing: 'Missing on the site', extra: 'Extra on the site', rendering: 'Text smoothing only', unclear: 'Compare by eye',
} as const;

const NOTICE = { standard: 4, strict: 2 };
/** How alike two drawings of a line must be to be the same line. */
const SAME = 0.6;
/** The same for one word, which must be surer as it is small. */
const WORD = 0.72;
const MOST_TEXTS = 14;
const MOST_ISSUES = 4;

type Ink = { width: number; height: number; ink: Float32Array; paper: number[]; pen: number[]; share: number; flat: number; sums?: Float64Array };

/** A part of an image in page pixels: how strongly each pixel stands out from what is behind it. */
function inkOf(image: PNG, scale: number, box: Rect): Ink {
  const width = Math.max(1, Math.round(box.width));
  const height = Math.max(1, Math.round(box.height));
  const rgb = new Float32Array(width * height * 3);
  const present = new Uint8Array(width * height);
  const counts = new Map<number, number>();
  const n = Math.max(1, Math.round(scale));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const left = Math.round((box.x + x) * scale);
      const top = Math.round((box.y + y) * scale);
      if (left < 0 || top < 0 || left >= image.width || top >= image.height) continue;
      present[at] = 1;
      let seen = 0;
      for (let v = top; v < Math.min(image.height, top + n); v++) {
        for (let u = left; u < Math.min(image.width, left + n); u++, seen++) {
          for (let c = 0; c < 3; c++) rgb[at * 3 + c] += image.data[(v * image.width + u) * 4 + c];
        }
      }
      for (let c = 0; c < 3; c++) rgb[at * 3 + c] /= seen;
      const key = ((rgb[at * 3] >> 3) << 10) | ((rgb[at * 3 + 1] >> 3) << 5) | (rgb[at * 3 + 2] >> 3);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let common = 0;
  let most = -1;
  for (const [key, count] of counts) if (count > most) [common, most] = [key, count];
  const paper = [((common >> 10) & 31) * 8 + 4, ((common >> 5) & 31) * 8 + 4, (common & 31) * 8 + 4];
  const ink = new Float32Array(width * height);
  let near = 0;
  let all = 0;
  let top = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!present[i]) continue;
    all++;
    const off = Math.max(...[0, 1, 2].map((c) => Math.abs(rgb[i * 3 + c] - paper[c])));
    if (off <= 14) near++;
    else ink[i] = off;
    top = Math.max(top, ink[i]);
  }
  // The colour of the strokes is that of the pixels standing out most.
  const pen = [0, 0, 0];
  let strong = 0;
  let sum = 0;
  for (let i = 0; i < ink.length; i++) {
    if (top && ink[i] >= top * 0.85) {
      strong++;
      for (let c = 0; c < 3; c++) pen[c] += rgb[i * 3 + c];
    }
    if (top) ink[i] /= top;
    sum += ink[i];
  }
  return { width, height, ink: soften(ink, width, height), paper, pen: pen.map((v) => v / (strong || 1)), share: sum, flat: all ? near / all : 1 };
}

/** Browsers and design tools smooth letters differently, so edges are softened before comparing. */
function soften(ink: Float32Array, width: number, height: number) {
  const out = new Float32Array(ink.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const u = x + dx;
          const v = y + dy;
          if (u >= 0 && v >= 0 && u < width && v < height) sum += ink[v * width + u] * (dx || dy ? 1 : 2);
        }
      }
      out[y * width + x] = sum / 10;
    }
  }
  return out;
}

/** The same drawing at another size. */
function resized(piece: Ink, sx: number, sy: number): Pick<Ink, 'width' | 'height' | 'ink'> {
  const width = Math.max(1, Math.round(piece.width * sx));
  const height = Math.max(1, Math.round(piece.height * sy));
  const ink = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = Math.min(piece.width - 1, x / sx);
      const v = Math.min(piece.height - 1, y / sy);
      const [u0, v0] = [Math.floor(u), Math.floor(v)];
      const [u1, v1] = [Math.min(piece.width - 1, u0 + 1), Math.min(piece.height - 1, v0 + 1)];
      const [fu, fv] = [u - u0, v - v0];
      ink[y * width + x] =
        (piece.ink[v0 * piece.width + u0] * (1 - fu) + piece.ink[v0 * piece.width + u1] * fu) * (1 - fv) +
        (piece.ink[v1 * piece.width + u0] * (1 - fu) + piece.ink[v1 * piece.width + u1] * fu) * fv;
    }
  }
  return { width, height, ink };
}

/**
 * How alike a piece is to what is at a place of a larger area: 1 is the same, 0 no more than chance.
 * Each row is compared with its own average, as any two lines of text are dark in the middle.
 */
function alike(piece: Pick<Ink, 'width' | 'height' | 'ink'>, area: Ink, left: number, top: number, step: number) {
  let both = 0, own = 0, other = 0;
  for (let y = 0; y < piece.height; y += step) {
    const v = y + top;
    const inside = v >= 0 && v < area.height;
    let n = 0, p1 = 0, q1 = 0, pq = 0, pp = 0, qq = 0;
    for (let x = 0; x < piece.width; x += step, n++) {
      const u = x + left;
      const p = piece.ink[y * piece.width + x];
      const q = inside && u >= 0 && u < area.width ? area.ink[v * area.width + u] : 0;
      p1 += p;
      q1 += q;
      pq += p * q;
      pp += p * p;
      qq += q * q;
    }
    both += pq - (p1 * q1) / n;
    own += pp - (p1 * p1) / n;
    other += qq - (q1 * q1) / n;
  }
  return own > 0 && other > 0 ? both / Math.sqrt(own * other) : 0;
}

type Found = { dx: number; dy: number; score: number };
/** Where a piece lies in an area, looked for around a place. */
function locate(piece: Pick<Ink, 'width' | 'height' | 'ink'>, area: Ink, at: { x: number; y: number }, reach: { x: number; y: number }, step = piece.width * piece.height < 6000 ? 2 : 3): Found {
  let best: Found = { dx: 0, dy: 0, score: -1 };
  const look = (dx: number, dy: number, every: number) => {
    // Of equally good places, the nearest counts.
    const score = alike(piece, area, Math.round(at.x + dx), Math.round(at.y + dy), every) - (Math.abs(dx) + Math.abs(dy)) * 0.0004;
    if (score > best.score) best = { dx, dy, score };
  };
  for (let dy = -reach.y; dy <= reach.y; dy += step) for (let dx = -reach.x; dx <= reach.x; dx += step) look(dx, dy, step);
  const near = best;
  best = { ...near, score: -1 };
  for (let dy = near.dy - step; dy <= near.dy + step; dy++) for (let dx = near.dx - step; dx <= near.dx + step; dx++) look(dx, dy, 1);
  return best;
}

/** The ink above and left of each pixel, so that of any box is known at once. */
function summed({ ink, width, height }: Ink) {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + (row += ink[y * width + x]);
  }
  return sums;
}

/** Every place in an area where a small piece, such as a word, is drawn. */
function places(piece: Ink, area: Ink): Found[] {
  const hits: Found[] = [];
  // Where there is far more or less drawn than in the piece, it cannot be, and need not be compared.
  const drawn = area.sums ??= summed(area);
  const sum = piece.ink.reduce((a, b) => a + b, 0);
  const like = (x: number, y: number) => {
    const [l, t, r, b] = [Math.max(0, x), Math.max(0, y), Math.min(area.width, x + piece.width), Math.min(area.height, y + piece.height)];
    const w = area.width + 1;
    const here = drawn[b * w + r] - drawn[t * w + r] - drawn[b * w + l] + drawn[t * w + l];
    return here > sum * 0.6 && here < sum * 1.7;
  };
  for (let y = -2; y <= area.height - piece.height + 2; y += 2) {
    for (let x = -2; x <= area.width - piece.width + 2; x += 2) {
      if (!like(x, y)) continue;
      const score = alike(piece, area, x, y, 2);
      if (score > 0.45) hits.push({ dx: x, dy: y, score });
    }
  }
  const kept: Found[] = [];
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (kept.length > 5) break;
    if (kept.some((k) => Math.abs(k.dx - hit.dx) < piece.width * 0.6 && Math.abs(k.dy - hit.dy) < piece.height * 0.6)) continue;
    let best = { ...hit, score: -1 };
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const score = alike(piece, area, hit.dx + dx, hit.dy + dy, 1);
        if (score > best.score) best = { dx: hit.dx + dx, dy: hit.dy + dy, score };
      }
    }
    // The best place is kept when none is sure, for the caller to judge.
    if (best.score >= WORD || !kept.length) kept.push(best);
  }
  return kept;
}

/**
 * Which words of the site's text are not in the picture around it, and whether the picture has more
 * words between those that are. The words are the site's own; those of the picture are never read.
 */
function compareWords(placed: Placed, picture: PNG, site: PNG, scale: number) {
  const size = placed.text.style.fontSize ?? 16;
  const all = (placed.text.words ?? []).slice(0, 80);
  const telling = all.filter((w) => letters(w.text) >= 4);
  if (telling.length < 2) return;
  const around = { x: placed.at.x - 60, y: placed.at.y - 60, width: placed.at.width + 220, height: placed.at.height + 130 };
  const area = inkOf(picture, scale, around);
  if (area.flat < 0.4) return;
  const found: (Rect & { sure: boolean })[] = [];
  const absent = new Set<number>();
  const unsure = new Set<number>();
  const tried = all.map((word) => {
    const piece = inkOf(site, scale, word.box);
    return { word, piece, hits: places(piece, area) };
  });
  // Where every word is only nearly alike, the text is in another weight; one such word among sure ones is another word.
  const usual = tried.filter((t) => letters(t.word.text) >= 4).map((t) => t.hits[0]?.score ?? 0).sort((a, b) => a - b);
  const needed = Math.max(WORD - 0.09, Math.min(WORD, usual[usual.length >> 1] - 0.15));
  tried.forEach(({ word, piece, hits: near }, i) => {
    const sure = letters(word.text) >= 4;
    const hits = near.filter((h) => h.score >= needed);
    if (!hits.length) (sure ? absent : unsure).add(i);
    for (const hit of hits) found.push({ x: hit.dx, y: hit.dy, width: piece.width, height: piece.height, sure });
  });
  const known = found.filter((f) => f.sure);
  // Short words beside an absent one belong to it.
  for (const i of [...absent]) for (const step of [-1, 1]) for (let j = i + step; unsure.has(j); j += step) absent.add(j);
  const missed = telling.filter((w) => absent.has(all.indexOf(w))).length;
  const lost: string[] = [];
  let run: string[] = [];
  all.forEach((word, i) => {
    if (absent.has(i)) run.push(word.text);
    if (!absent.has(i) || i === all.length - 1) {
      if (run.length) lost.push(run.join(' '));
      run = [];
    }
  });
  // What is drawn on the lines of the found words, and is none of the site's words.
  let more = 0;
  const lines = [...new Set(known.map((f) => Math.round(f.y / (placed.pitch / 2))))];
  const right = Math.max(...known.map((f) => f.x + f.width), 0);
  const left = Math.min(...known.map((f) => f.x), area.width);
  for (const line of lines) {
    const on = known.filter((f) => Math.round(f.y / (placed.pitch / 2)) === line);
    const top = Math.max(0, Math.min(...on.map((f) => f.y)));
    const bottom = Math.min(area.height, Math.max(...on.map((f) => f.y + f.height)));
    const covers = found.filter((f) => f.y < bottom - 4 && f.y + f.height > top + 4);
    let start = -1;
    let last = -1;
    let own = 0;
    let other = 0;
    let pieces = 0;
    for (let x = left; x <= right; x++) {
      let inked = false;
      const covered = covers.some((f) => x >= f.x - 2 && x <= f.x + f.width + 2);
      if (covered) own++;
      if (x < right && !covered) for (let y = top; y < bottom && !inked; y++) inked = area.ink[y * area.width + x] > 0.4;
      if (inked) {
        if (start < 0) start = x;
        last = x;
      } else if (start >= 0 && (x - last > size * 0.2 || x === right)) {
        // Shorter pieces may be small words, which cannot be told apart by their shape.
        if (last - start >= size * 2.6) pieces++;
        other += last - start;
        start = -1;
      }
    }
    // A line of another text can hold one of the words, too; most of it is then not of this text.
    if (own > other * 1.5) more += pieces;
  }
  return { share: 1 - missed / telling.length, lost, more };
}

const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const light = (c: number[]) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
const px = (n: number) => `${Math.abs(Math.round(n))}px`;
const hex = (c?: Rgba) => c && hexOf(c);
const short = (said: string) => {
  const text = said.replace(/[\u200b-\u200d\ufeff]/g, '').trim();
  return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
};

type Placed = { text: PageText; lines: (Found & { i: number; line: Ink })[]; pitch: number; flat: boolean; paper: boolean; empty: boolean; area: Ink; at: Rect; origin: { x: number; y: number } };
/** Too short to be told from other words by its shape. */
const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').length;
const enough = (text: string) => (letters(text) >= 14 ? SAME : SAME + 0.1);
const REACH = { x: 80, y: 56 };

/** Looks for each line of a text of the site in the picture. */
function place(text: PageText, expected: Rect, picture: PNG, site: PNG, scale: number): Placed {
  const size = text.style.fontSize ?? 16;
  const pitch = text.style.lineHeight || size * 1.2;
  // The box runs from the top of the first line's letters to the bottom of the last one's.
  const tall = Math.min(text.box.height, size * 1.2);
  const count = Math.max(1, Math.round((text.box.height - tall) / pitch) + 1);
  const origin = { x: expected.x - REACH.x, y: expected.y - REACH.y };
  const area = inkOf(picture, scale, { ...origin, width: expected.width * 1.3 + REACH.x * 2, height: expected.height * 1.3 + REACH.y * 2 });
  const whole = inkOf(site, scale, text.box);
  const behind = inkOf(picture, scale, expected);
  const flat = whole.flat >= 0.4 && area.flat >= 0.4 && whole.share > 0;
  const placed: Placed = { text, lines: [], pitch, flat, area, at: expected, origin, empty: area.flat > 0.995, paper: behind.flat >= 0.4 && apart(behind.paper, whole.paper) > 24 };
  if (!flat || placed.empty) return placed;
  let drift = 0;
  for (let i = 0; i < Math.min(count, 10); i++) {
    const line = inkOf(site, scale, { ...text.box, y: text.box.y + i * pitch, height: tall });
    if (!line.share) continue;
    const first = !placed.lines.length;
    const at = locate(line, area, { x: REACH.x, y: REACH.y + i * pitch + drift }, first ? REACH : { x: REACH.x, y: 10 });
    placed.lines.push({ ...at, dy: at.dy + drift, i, line });
    if (at.score >= enough(text.text)) drift += at.dy;
    if (first && at.score < enough(text.text)) break;
  }
  return placed;
}

/** What is wrong with one text of the site, by how the same text lies in the picture. */
function textIssues(placed: Placed, all: Placed[], picture: PNG, site: PNG, scale: number, notice: number): Issue[] {
  const { text, lines, area, pitch } = placed;
  const { style } = text;
  const element = short(text.text);
  const issue = (kind: keyof typeof ISSUES, detail: string, by?: number): Issue => ({ title: ISSUES[kind], detail, element, kind, ...(by === undefined ? {} : { by: Math.round(Math.abs(by)) }) });
  // Over a photo there is no telling the letters from what is behind them.
  if (!placed.flat || letters(text.text) < 3) return [];
  const issues: Issue[] = [];
  if (placed.paper) issues.push(issue('background', 'What is behind this text is of another colour than in your image.'));
  if (placed.empty) return [...issues, issue('extra', 'This text is on the site; your image has nothing here.')];
  if (!lines.length) return issues;
  const alikeEnough = enough(text.text);
  const [first] = lines;
  const uses = (what: unknown, unit = '') => (what ? ` The site uses ${what}${unit}.` : '');
  const size = Math.round((style.fontSize ?? 0) * 10) / 10;
  if (first.score < alikeEnough) {
    // Perhaps the same words, drawn larger, wider or narrower.
    let best = { score: 0, sx: 1, sy: 1 };
    // (A small change of height cannot be told from one of width alone.)
    for (let s = 0.7; s <= 1.45; s += 0.02) {
      for (const sy of Math.abs(s - 1) < 0.08 ? [1] : [1, s]) {
        const tall = first.line.height;
        const at = locate(resized(first.line, s, sy), area, { x: REACH.x, y: REACH.y + (tall * (1 - sy)) / 2 }, { x: 60, y: 30 });
        if (at.score > best.score + (sy === s ? 0 : 0.02)) best = { score: at.score, sx: s, sy };
      }
    }
    const change = Math.round((1 / best.sx - 1) * 100);
    if (best.score >= SAME + 0.1 && Math.abs(change) >= 3 && letters(text.text) >= 6) {
      return [...issues, best.sy !== 1
        ? issue('fontSize', `The text is about ${Math.abs(change)}% ${change > 0 ? 'larger' : 'smaller'} on the site than in your image.${uses(size, 'px')}`, change)
        : issue('font', `The letters run about ${Math.abs(change)}% ${change > 0 ? 'wider' : 'narrower'} on the site than in your image: check the font family, weight and letter spacing.${uses([style.fontFamily, style.fontWeight].filter(Boolean).join(' '))}`, change)];
    }
    const words = compareWords(placed, picture, site, scale);
    if (words && words.share >= 0.35) return [...issues, words.lost.length || words.more ? issue('words', sayWords(words)) : issue('font', `The words are the same, but the letters are drawn differently: check the font family, weight and letter spacing.${uses([style.fontFamily, style.fontWeight].filter(Boolean).join(' '))}`)];
    return [...issues, issue('wording', `This text was not found here in your image: another font, other words, or it stands elsewhere.${uses([style.fontFamily, size && `${size}px`].filter(Boolean).join(' '))}`)];
  }
  const same = lines.filter((f) => f.score >= alikeEnough);
  const slid = same.map((f) => f.dx);
  const uneven = Math.max(...slid) - Math.min(...slid) >= Math.max(8, notice * 2);
  // Whole lines at other places are aligned otherwise; lines only partly alike have other words in them.
  const broken = same.length < lines.length || (uneven && same.some((f) => f.score < 0.9));
  if (broken) {
    const words = compareWords(placed, picture, site, scale);
    if (!words) issues.push(issue('wrap', 'Some lines are not as in your image: the text breaks at another word, or the words differ.'));
    else if (words.lost.length || words.more) issues.push(issue('words', sayWords(words)));
    else issues.push(issue('wrap', 'The words are the same, but the lines break at other words than in your image: check the width of the text and its font.'));
  }
  else if (same.length > 1) {
    const last = same.at(-1)!;
    const perLine = (last.dy - first.dy) / (last.i - first.i);
    if (Math.abs(perLine) >= 1) issues.push(issue('lineHeight', `The lines are ${Math.abs(Math.round(perLine * 10) / 10)}px ${perLine > 0 ? 'closer together' : 'further apart'} on the site than in your image.${uses(Math.round(pitch * 10) / 10, 'px')}`, perLine));
  }
  if (uneven && !broken) issues.push(issue('alignment', `The lines start at other places than in your image: check left, centre or right alignment.${uses(style.align)}`, Math.max(...slid) - Math.min(...slid)));
  else if (Math.abs(first.dx) >= notice && (!broken || first.score >= 0.9)) issues.push(issue('alignment', `It sits ${px(first.dx)} further ${first.dx > 0 ? 'left' : 'right'} than in your image.`, first.dx));
  // The space above is measured to the text above it, when that was found in the picture too.
  const above = all.filter((p) => p !== placed && p.lines.length > 0 && Math.min(p.text.box.x + p.text.box.width, text.box.x + text.box.width) - Math.max(p.text.box.x, text.box.x) > 0
    && p.text.box.y + p.text.box.height <= text.box.y + 4 && text.box.y - p.text.box.y - p.text.box.height < 160)
    .sort((a, b) => b.text.box.y + b.text.box.height - a.text.box.y - a.text.box.height)[0];
  if (above && above.lines.every((l) => l.score >= enough(above.text.text))) {
    const moved = (p: Placed, line: Found) => p.at.y - p.text.box.y + line.dy;
    const more = Math.round(moved(above, above.lines.at(-1)!) - moved(placed, first));
    if (Math.abs(more) >= notice) issues.push(issue('spacing', `The space between this and “${short(above.text.text)}” above it is ${px(more)} ${more > 0 ? 'larger' : 'smaller'} on the site than in your image.`, more));
  }
  const there = inkOf(picture, scale, { x: placed.at.x + first.dx, y: placed.at.y + first.i * pitch + first.dy, width: text.box.width, height: first.line.height });
  if (!placed.paper && apart(there.pen, first.line.pen) > 48) {
    const lighter = light(first.line.pen) - light(there.pen);
    issues.push(issue('colour', `The text is ${Math.abs(lighter) < 12 ? 'of another colour' : lighter > 0 ? 'lighter' : 'darker'} on the site than in your image.${uses(hex(style.color))}`));
  }
  return issues;
}

const listed = (items: string[], most = 4) =>
  items.slice(0, most).map((w) => `“${w.replace(/[,.;:]+$/, '')}”`).join(', ') + (items.length > most ? ` and ${items.length - most} more` : '');
function sayWords({ lost, more }: { lost: string[]; more: number }) {
  return [
    lost.length && `On the site, but not found in your image: ${listed(lost)}.`,
    more && `Your image ${lost.length ? 'also ' : ''}has words here that the site does not.`,
  ].filter(Boolean).join(' ');
}

type Grey = { width: number; height: number; at: Float32Array };
/** A part of an image in shades of grey, made smaller. */
function greyOf(image: PNG, box: Rect, step: number): Grey {
  const width = Math.max(1, Math.floor(box.width / step));
  const height = Math.max(1, Math.floor(box.height / step));
  const at = new Float32Array(width * height).fill(NaN);
  const dots = Math.max(1, Math.min(4, Math.round(step)));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let n = 0;
      for (let v = 0; v < dots; v++) {
        for (let u = 0; u < dots; u++) {
          const px = Math.round(box.x + (x + (u + 0.5) / dots) * step - 0.5);
          const py = Math.round(box.y + (y + (v + 0.5) / dots) * step - 0.5);
          if (px < 0 || py < 0 || px >= image.width || py >= image.height) continue;
          const i = (py * image.width + px) * 4;
          sum += image.data[i] * 0.3 + image.data[i + 1] * 0.59 + image.data[i + 2] * 0.11;
          n++;
        }
      }
      if (n) at[y * width + x] = sum / n;
    }
  }
  return { width, height, at };
}

/** How alike two greys are, with one laid at a place of the other: 1 is the same but for light and contrast. */
function alikeGrey(piece: Grey, area: Grey, left: number, top: number) {
  let n = 0, a = 0, b = 0, ab = 0, aa = 0, bb = 0;
  for (let y = 0; y < piece.height; y++) {
    const v = y + top;
    if (v < 0 || v >= area.height) continue;
    for (let x = 0; x < piece.width; x++) {
      const u = x + left;
      if (u < 0 || u >= area.width) continue;
      const p = piece.at[y * piece.width + x];
      const q = area.at[v * area.width + u];
      if (p !== p || q !== q) continue;
      n++; a += p; b += q; ab += p * q; aa += p * p; bb += q * q;
    }
  }
  if (n < piece.width * piece.height * 0.7) return 0;
  const own = aa - (a * a) / n;
  const other = bb - (b * b) / n;
  return own > n && other > n ? (ab - (a * b) / n) / Math.sqrt(own * other) : 0;
}

/** Where a picture of the site is in the image, and whether it is as large there. */
function placeImage(box: Rect, expected: Rect, picture: PNG, site: PNG, scale: number) {
  const full = (r: Rect): Rect => ({ x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale });
  const [own, there] = [full(box), full(expected)];
  const coarse = Math.max(1, Math.min(own.width, own.height) / 14, Math.max(own.width, own.height) / 60);
  const reach = Math.min(130 * scale, Math.max(own.width, own.height) * 3);
  type At = { score: number; size: number; x: number; y: number };
  const seek = (sizes: number[], step: number, around: { x: number; y: number }, far: number) => {
    let best: At = { score: -1, size: 1, x: around.x, y: around.y };
    const area = { x: around.x - far, y: around.y - far, width: own.width * Math.max(...sizes) + far * 2, height: own.height * Math.max(...sizes) + far * 2 };
    const ground = greyOf(picture, area, step);
    for (const size of sizes) {
      // The piece is read at another step, which draws it larger or smaller.
      const piece = greyOf(site, own, step / size);
      for (let y = 0; y <= ground.height - piece.height; y++) {
        for (let x = 0; x <= ground.width - piece.width; x++) {
          const score = alikeGrey(piece, ground, x, y);
          if (score > best.score) best = { score, size, x: area.x + x * step, y: area.y + y * step };
        }
      }
    }
    return best;
  };
  /** Closer and closer around a place, down to single pixels, or two of a large photo. */
  const finest = Math.max(1, Math.max(own.width, own.height) / 500);
  const refine = (from: At, sizes: number[]) => {
    let best = from;
    for (let step = coarse; ; ) {
      const next = Math.max(finest, step / 3);
      best = seek(sizes.map((d) => best.size + d), next, best, step * 1.5);
      if (next <= finest) return best;
      step = next;
    }
  };
  const same = refine(seek([1], coarse, there, reach), [0]);
  let best = same;
  // Another size must fit clearly better, as a small change of size looks much like a small movement.
  if (same.score < 0.93) {
    const other = refine(seek([0.7, 0.76, 0.82, 0.88, 0.94, 1.06, 1.12, 1.2, 1.28, 1.36], coarse, there, reach), [-0.03, 0, 0.03]);
    if (other.score > same.score + 0.04) best = other;
  }
  return { ...best, x: best.x / scale, y: best.y / scale };
}

function imageIssues(item: { box: Rect; words?: string }, expected: Rect, picture: PNG, site: PNG, scale: number, notice: number): { at: Rect; issues: Issue[] } {
  const element = item.words && short(item.words);
  const found = placeImage(item.box, expected, picture, site, scale);
  const issue = (kind: keyof typeof ISSUES, detail: string, by?: number): Issue => ({ title: ISSUES[kind], detail, element, kind, ...(by === undefined ? {} : { by: Math.round(Math.abs(by)) }) });
  if (found.score < 0.72) return { at: expected, issues: [issue('image', 'This picture was not found here in your image: it is another picture, another crop, or something covers it.')] };
  const at = { x: found.x, y: found.y, width: item.box.width * found.size, height: item.box.height * found.size };
  const change = Math.round((1 / found.size - 1) * 100);
  const side = Math.max(item.box.width, item.box.height);
  // On a small icon a few percent are less than a pixel or two.
  if (Math.abs(change) >= Math.max(5, 300 / side)) return { at, issues: [issue('imageSize', `It is the same picture, about ${Math.abs(change)}% ${change > 0 ? 'larger' : 'smaller'} on the site than in your image. The site shows it at ${Math.round(item.box.width)} × ${Math.round(item.box.height)}px.`, change)] };
  const right = item.box.x + item.box.width / 2 - at.x - at.width / 2;
  const cropped = side > 300 ? ' Check its position and its crop.' : '';
  const issues = Math.abs(right) >= Math.max(3, notice) ? [issue('alignment', `The picture is the same, but what it shows sits ${px(right)} further ${right > 0 ? 'right' : 'left'} than in your image.${cropped}`, right)] : [];
  return { at, issues };
}

const shared = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** How often each issue was found, for one line at the top. */
export function countIssues(areas: { issues?: Issue[] }[]): [title: string, areas: number][] {
  const counts = new Map<string, number>();
  for (const { issues } of areas) for (const { title } of issues ?? []) counts.set(title, (counts.get(title) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/** One text or picture of the site: where it is there, where your image has it, and what is wrong with it. */
export type Looked = { box: Rect; at: Rect; block?: number; name: string; image?: boolean; /** Whether it could be measured at all. */ known: boolean; issues: Issue[] };

/**
 * The issues of each area, worst first, and the texts that only have other space around them. `movedBy` says how much lower the picture
 * has what is in some rows of the site's screenshot, in image pixels.
 */
export function explainAreas(
  areas: (Rect & { kind: string })[],
  { picture, site, scale, page, movedBy, level }: { picture: PNG; site: PNG; scale: number; page?: PageSnapshot; movedBy: (top: number, bottom: number) => number; level: Level },
): { named: Issue[][]; moved: { at: Rect; box: Rect; issues: Issue[] }[]; looked: Looked[] } {
  const mapped = <T extends { box: Rect }>(item: T) => ({ item, at: { ...item.box, y: item.box.y + movedBy(item.box.y * scale, (item.box.y + item.box.height) * scale) / scale } });
  const texts = (page?.texts ?? []).filter((t) => !t.unseen && t.box.width >= 4 && t.box.height >= 4).map(mapped);
  const images = (page?.images ?? []).filter((i) => i.box.width >= 8 && i.box.height >= 8).map(mapped);
  // Parts of one text can share a box, such as a word set in bold; the box is looked at once.
  const seen = new Set<string>();
  const placed = texts.filter(({ item: { box }, at }) => {
    const key = [box.x, box.y, box.width, box.height].join();
    return !seen.has(key) && Boolean(seen.add(key));
  }).map(({ item, at }) => place(item, at, picture, site, scale));
  /** Texts that were found in the picture, line by line; of any other nothing is known. */
  const measured = new Set(placed.filter((p) => p.flat && p.lines.length > 0).map((p) => p.text));
  const known = new Map(placed.map((p) => [p.text, textIssues(p, placed, picture, site, scale, NOTICE[level])]));
  const looked = new Map(images.filter(({ item }) => !item.broken && item.box.width < site.width / scale * 1.5).map(({ item, at }) => [item, imageIssues(item, at, picture, site, scale, NOTICE[level])]));
  const inPage = (area: Rect): Rect => ({ x: area.x / scale, y: area.y / scale, width: area.width / scale, height: area.height / scale });
  // Rows are lined up before the two are compared, so space and line height alone leave no area that differs.
  const moved = placed.flatMap((p) => {
    const issues = known.get(p.text)!.filter((x) => x.title === ISSUES.spacing || x.title === ISSUES.lineHeight);
    return issues.length && !areas.some((a) => shared(inPage(a), p.at) > 0) ? [{ at: p.at, box: p.text.box, issues }] : [];
  });
  const named = areas.map((area): Issue[] => {
    const here = inPage(area);
    const size = here.width * here.height;
    const within = texts.filter(({ at }) => shared(here, at) >= Math.min(size, at.width * at.height) * 0.3).sort((a, b) => shared(here, b.at) - shared(here, a.at)).slice(0, MOST_TEXTS);
    const shown = images.filter(({ at }) => shared(here, at) >= size * 0.4).sort((a, b) => a.at.width * a.at.height - b.at.width * b.at.height)[0];
    const name = within[0] && short(within[0].item.text);
    if (area.kind === 'colour') return [{ title: ISSUES.background, detail: 'The background here is of another colour than in your image.', element: name }];
    if (area.kind === 'missing') return [{ title: ISSUES.missing, detail: 'Your image shows something here; the site has nothing.' }];
    if (area.kind === 'extra') return [{ title: ISSUES.extra, detail: 'The site shows something here; your image has nothing.', element: name ?? (shown?.item.words || undefined) }];
    const issues = within.flatMap(({ item }) => {
      return known.get(item) ?? [];
    });
    // The same issue of several texts is said once, with how many it concerns.
    const grouped = new Map<string, Issue[]>();
    for (const issue of issues) grouped.set(issue.title, [...(grouped.get(issue.title) ?? []), issue]);
    const said = [...grouped.values()].sort((a, b) => b.length - a.length).slice(0, MOST_ISSUES)
      .map(([first, ...more]) => (more.length ? { ...first, detail: `${first.detail} Also ${more.length} other text${more.length > 1 ? 's' : ''} here.` } : first));
    const pictured = shown && looked.get(shown.item)?.issues;
    if (shown && !said.length) {
      return pictured?.length ? pictured
        : [{ title: ISSUES.graphic, kind: 'graphic', detail: 'The picture itself is as in your image; what is around or over it differs: check the border, shadow, corners and background.', element: shown.item.words && short(shown.item.words) }];
    }
    if (said.length) return said;
    if (within.length && within.reduce((sum, w) => sum + shared(here, w.at), 0) >= size * 0.5) {
      return within.every(({ item }) => measured.has(item))
        ? [{ title: ISSUES.rendering, detail: 'The text has the same place, size and colour; only the edges of the letters are drawn differently.', element: name }]
        : [{ title: ISSUES.unclear, detail: 'This text stands on a picture, a gradient or a small button, so what differs cannot be measured.', element: name }];
    }
    return [{ title: ISSUES.graphic, detail: 'What is drawn here is not text or a picture of the page: check the icon, border, shadow or shape.' }];
  });
  const everything: Looked[] = [
    ...placed.map((p) => {
      const first = p.lines[0];
      const sure = p.flat && p.lines.length > 0 && first.score >= enough(p.text.text);
      return { box: p.text.box, at: sure ? { ...p.at, x: p.at.x + first.dx, y: p.at.y + first.dy } : p.at, block: p.text.block, name: short(p.text.text), known: p.flat, issues: known.get(p.text)! };
    }),
    ...[...looked].map(([item, { at, issues }]) => ({ box: item.box, at, block: item.block, name: item.words ? short(item.words) : Math.max(item.box.width, item.box.height) <= 64 ? 'Icon' : 'Picture', image: true, known: true, issues })),
  ];
  return { named, moved, looked: everything };
}
