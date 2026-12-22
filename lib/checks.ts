/** Compares what the Figma export says should be there with what the page has. */
import { PNG } from 'pngjs';
import { ALL_AREAS, ANY_WIDTH_AREAS, AREAS, TOLERANCE, type Area, type Level } from './areas.ts';
import { hex, type Rect, type Rgba, type Spec, type TextItem } from './baseline.ts';
import { animationKey, observed, type Approved } from './approved.ts';
import { checkLooks, checkStates, type Verified } from './effects.ts';
import { checkLayouts, type Anchor } from './layout.ts';
import { judgePictures } from './pictures.ts';
import { findExtras, takeInventory, type Extra, type Item } from './inventory.ts';
import { sameColor } from './looks.ts';
import { distance, follower, key, normalise, overlap, placeable, sameFamily } from './match.ts';
import type { Clicked } from './clicks.ts';
import type { Motion } from './motion.ts';
import { crossChecker, PROPERTIES, shown, type Guide, type Property, type Typography } from './typography.ts';
import { checkSpacing, describeRow, groupFindings, type Finding, type Placement, type Priority } from './findings.ts';
import type { PageBox, PageSnapshot, PageText } from './inspect.ts';
import type { Health } from './site.ts';

/** One value from the Figma export compared with the page, whether or not it matched. */
export type Row = {
  area: Area;
  element: string;
  section: string;
  property: string;
  expected: string;
  actual: string;
  ok: boolean;
  /** Where to look, in design and page pixels. */
  design?: Rect;
  site?: Rect;
  /** The Figma layer the expected value is written on, and the name of that value in layers.json. */
  layer?: { id: string; name: string };
  json?: string;
  /** The exported file, when it is not the frame's own layers.json. */
  file?: string;
  /** Why it differs, in words. */
  reason?: string;
  /** For a space: the two things it lies between, on each side. */
  gap?: { axis: 'x' | 'y'; design: [Rect, Rect]; site: [Rect, Rect] };
};
/** A value that did not match. Wrong words and pictures are errors; the rest are warnings. */
export type Issue = Omit<Row, 'ok'> & { severity: 'error' | 'warning' };
export type Checks = {
  /** Findings grouped and ranked for people to act on. */
  findings: Finding[];
  counts: Record<Priority, number>;
  level: Level;
  areas: Area[];
  /** False when no design matched the screen, so positions and sizes were not compared. */
  positional: boolean;
  rows: Row[];
  issues: Issue[];
  totalIssues: number;
  summary: Record<Area, { checked: number; failed: number }>;
  /** Every check that ran, by area and property, and every area that did not run, with why. */
  coverage: Coverage[];
  extraText: string[];
  /** Design texts with no counterpart on the page, so nothing about them was compared. */
  unchecked: string[];
  /** On the page but not in the design. */
  /** The cross-check against a typography guide, when one was used. */
  typography?: Typography;
  /** Absent when only what Figma describes is checked. */
  extras?: Extra[];
  /** Everything the design contains, and what became of it. */
  inventory: Item[];
  /** What moves on the page. */
  motion?: {
    touch: boolean;
    skipped: number;
    /** Whether active and focus could be tested in this browser. */
    forced: boolean;
    elements: (ReturnType<typeof observed> & {
      similar: number;
      easing?: string;
      /** What each state was compared with; a state without an entry has nothing to compare with. */
      verified: ReturnType<Verified['get']>;
      review?: 'wrong';
      /** The states there is a picture of. */
      pictures: string[];
    })[];
    animations: (Motion['animations'][number] & { approved?: boolean })[];
    /** What each clicked control did; the pictures are kept apart. */
    clicks?: (Omit<Clicked, 'before' | 'after'> & { review?: 'works' | 'wrong' })[];
  };
};

/** One check: how many values matched, differed, or were not compared at all. */
export type Coverage = { area: Area; property: string; matched: number; differs: number; skipped?: string };

const MAX_ISSUES = 300;

/** Share of letter pairs two texts have in common, from 0 to 1. */
function similarity(a: string, b: string) {
  const pairs = (s: string) => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));
  const left = pairs(a);
  const counts = new Map<string, number>();
  for (const pair of pairs(b)) counts.set(pair, (counts.get(pair) ?? 0) + 1);
  const total = left.length + [...counts.values()].reduce((sum, n) => sum + n, 0);
  let shared = 0;
  for (const pair of left) {
    const n = counts.get(pair);
    if (!n) continue;
    shared++;
    counts.set(pair, n - 1);
  }
  return total ? (2 * shared) / total : 0;
}

const px = (n: number) => `${Math.round(n * 100) / 100}px`;
const layerOf = ({ id, node }: { id: string; node: string }) => ({ id, name: node });
/** The part of a layer that lies inside the frame. */
const withinFrame = (box: Rect, frame: { width: number; height: number }): Rect => {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  return { x, y, width: Math.min(frame.width, box.x + box.width) - x, height: Math.min(frame.height, box.y + box.height) - y };
};

/** A text's place, as the lines it takes: Figma measures line boxes, a page the letters. */
function textAnchor(design: TextItem, page: PageText): Anchor {
  const line = page.style.lineHeight;
  const height = line ? Math.max(1, Math.round(page.box.height / line)) * line : page.box.height;
  const site = { ...page.box, y: page.box.y + (page.box.height - height) / 2, height };
  return { name: short(design.text), design: design.box, site, exact: false, align: design.style.align };
}

type StyleValue = [area: Area, property: string, expected: string, actual: string, ok: boolean];

function textStyles(design: TextItem, page: PageText, approximate = false): StyleValue[] {
  const a = design.style;
  const b = page.style;
  const values: StyleValue[] = [];
  if (a.fontFamily && b.fontFamily) {
    values.push(['typography', 'Font', a.fontFamily, b.fontFamily, sameFamily(a.fontFamily, b.fontFamily)]);
  }
  const numbers: [keyof TextItem['style'] & keyof PageText['style'], string, number, (n: number) => string][] = [
    ['fontSize', 'Font size', 0.5, px],
    ['fontWeight', 'Font weight', 0, String],
    ['lineHeight', 'Line height', 1.5, px],
    ['letterSpacing', 'Letter spacing', 0.25, px],
  ];
  for (const [property, name, tolerance, show] of numbers) {
    const x = a[property] as number | undefined;
    const y = b[property] as number | undefined;
    if (x !== undefined && y !== undefined) values.push(['typography', name, show(x), show(y), Math.abs(x - y) <= tolerance]);
  }
  // Alignment shows only when a text takes more than one line.
  if (a.align && b.align && design.box.height >= (a.lineHeight ?? (a.fontSize ?? 16) * 1.3) * 1.8) {
    const title = (value: string) => value[0].toUpperCase() + value.slice(1);
    values.push(['alignment', 'Text alignment', title(a.align), title(b.align), a.align === b.align]);
  }
  // The colour of text is not known from a picture: a heading with a gradient, links beside a divider, a logo
  // and the smoothing at the edges of thin letters all give a wrong single colour. The visual match decides.
  if (!approximate && a.color && b.color) values.push(['color', 'Text colour', hex(a.color), hex(b.color), sameColor(a.color, b.color)]);
  // Only worth a line when the design or the page uses it.
  for (const [property, x, y] of [['Underline', a.underline, b.underline], ['Italic', a.italic, b.italic]] as const) {
    if (x !== undefined && (x || y)) values.push(['typography', property, x ? 'Yes' : 'No', y ? 'Yes' : 'No', x === Boolean(y)]);
  }
  return values;
}

/** Average colour of each cell in a grid over part of an image. */
function thumbnail(image: PNG, box: Rect, cells = 12): number[] | undefined {
  if (box.x < -1 || box.y < -1 || box.x + box.width > image.width + 1 || box.y + box.height > image.height + 1) return;
  const result: number[] = [];
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const sum = [0, 0, 0];
      let count = 0;
      const left = Math.max(0, Math.floor(box.x + (column * box.width) / cells));
      const top = Math.max(0, Math.floor(box.y + (row * box.height) / cells));
      const right = Math.min(image.width, Math.ceil(box.x + ((column + 1) * box.width) / cells));
      const bottom = Math.min(image.height, Math.ceil(box.y + ((row + 1) * box.height) / cells));
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const at = (y * image.width + x) * 4;
          const alpha = image.data[at + 3] / 255;
          for (let c = 0; c < 3; c++) sum[c] += image.data[at + c] * alpha + 255 * (1 - alpha);
          count++;
        }
      }
      if (!count) return;
      result.push(...sum.map((v) => v / count));
    }
  }
  return result;
}

/** Whether two areas show roughly the same picture. Undefined if either is off screen. */
function looksAlike(design: PNG, designBox: Rect, stage: PNG, stageBox: Rect): boolean | undefined {
  const a = thumbnail(design, designBox);
  const b = thumbnail(stage, stageBox);
  if (!a || !b) return;
  return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length <= 24;
}

/** Whether the screenshot shows `color` just inside the corners of a box. */
function paintedAs(stage: PNG, box: Rect, radius: number, color: Rgba): boolean {
  const inset = Math.ceil(radius * 0.4) + 3;
  if (box.width <= inset * 2 || box.height <= inset * 2) return true;
  const points = [
    [box.x + inset, box.y + inset],
    [box.x + box.width - inset, box.y + inset],
    [box.x + inset, box.y + box.height - inset],
    [box.x + box.width - inset, box.y + box.height - inset],
  ];
  const matching = points.filter(([x, y]) => {
    const at = (Math.floor(y) * stage.width + Math.floor(x)) * 4;
    if (x < 0 || y < 0 || x >= stage.width || y >= stage.height) return false;
    return color.slice(0, 3).every((v, i) => Math.abs(v - stage.data[at + i]) <= 6);
  });
  return matching.length >= 3;
}

/** How far two boxes are from the same size, as a ratio on each side. */
const sizeGap = (a: Rect, b: Rect) => Math.abs(Math.log((b.width || 1) / (a.width || 1))) + Math.abs(Math.log((b.height || 1) / (a.height || 1)));
const size = (r: Rect) => `${Math.round(r.width)} × ${Math.round(r.height)}`;
/**
 * Whether the page itself says a picture shows this text: in its alt text, label, title or the text of an
 * SVG. Used only for a text that is not in the page's own text, such as the words of a logo. Nothing is
 * read from a screenshot: a letter or two of difference is allowed.
 */
export function namedByPicture(text: string, images: { box: Rect; words?: string }[]): { box: Rect; words: string } | undefined {
  const squash = (value: string) => key(value).replace(/[^\p{L}\p{N}]/gu, '');
  const wanted = squash(text);
  if (wanted.length < 4) return;
  /** Letters to change, add or drop to turn one into the other. */
  const edits = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  };
  const allowed = Math.max(1, Math.floor(wanted.length * 0.1));
  for (const image of images) {
    if (!image.words) continue;
    const said = squash(image.words);
    if (said.includes(wanted)) return { box: image.box, words: image.words };
    // The text may be a part of what the picture says, with a letter off.
    for (let at = 0; at + wanted.length - allowed <= said.length; at++) {
      for (const length of [wanted.length - allowed, wanted.length, wanted.length + allowed]) {
        if (at + length <= said.length && edits(said.slice(at, at + length), wanted) <= allowed) return { box: image.box, words: image.words };
      }
    }
  }
}
const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

/** `scale` is the number of image pixels per page pixel (2 for a 2x export). */
/** What a picture of a design really holds. */
export const PICTURE_AREAS: Area[] = ['content', 'color', 'health', 'pixels'];

export function runChecks(
  spec: Spec,
  page: PageSnapshot,
  designPng: Buffer,
  stagePng: Buffer,
  scale = 1,
  level: Level = 'standard',
  chosen: Area[] = ALL_AREAS,
  { positional = true, health, motion, approved, density = 1, figmaOnly = false, typography }: {
    /** When given, the fonts of text with one of its styles are expected to be as it sets them. */
    typography?: Guide;
    positional?: boolean; health?: Health; motion?: Motion; approved?: Approved; density?: number;
    /** Report nothing the design does not describe: no page health, no extras, no faults of other pictures. */
    figmaOnly?: boolean;
  } = {},
): Checks {
  // A design read from a picture has its words, colours and look, but its sizes, fonts and spacing are
  // guesses. A guess is never held against the live site: only what the picture really shows is compared.
  const known = spec.approximate ? chosen.filter((a) => PICTURE_AREAS.includes(a)) : chosen;
  const areas = (positional ? known : known.filter((a) => ANY_WIDTH_AREAS.includes(a))).filter((a) => !figmaOnly || a !== 'health');
  const tolerance = TOLERANCE[level];
  const wants = (area: Area) => areas.includes(area);
  const words = wants('content');
  const placements: Placement[] = [];
  const pixels = (r: Rect): Rect => ({ x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale });
  const design = PNG.sync.read(designPng);
  const stage = PNG.sync.read(stagePng);
  const rows: Row[] = [];
  /** Records a comparison, if its area was asked for. */
  const record = (row: Row) => {
    if (wants(row.area)) rows.push(row);
  };

  // ---- text: exact matches first (nearest wins), then merged text, then near misses
  const designKeys = spec.texts.map((t) => key(t.text));
  const pageKeys = page.texts.map((t) => key(t.text));
  const matches = new Map<number, { page: number; kind: 'exact' | 'part' | 'near' | 'position' }>();
  const used = new Set<number>();
  const pairs: [number, number, number][] = [];
  spec.texts.forEach((wanted, d) =>
    page.texts.forEach((found, p) => {
      if (designKeys[d] === pageKeys[p]) pairs.push([distance(wanted.box, found.box), d, p]);
    }),
  );
  for (const [, d, p] of pairs.sort((a, b) => a[0] - b[0])) {
    if (matches.has(d) || used.has(p)) continue;
    matches.set(d, { page: p, kind: 'exact' });
    used.add(p);
  }
  spec.texts.forEach((wanted, d) => {
    if (matches.has(d) || designKeys[d].length < 3) return;
    const escaped = designKeys[d].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const whole = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u');
    const holders = page.texts
      .map((_, p) => p)
      .filter((p) => pageKeys[p].length > designKeys[d].length && whole.test(pageKeys[p]))
      .sort((a, b) => pageKeys[a].length - pageKeys[b].length || distance(wanted.box, page.texts[a].box) - distance(wanted.box, page.texts[b].box));
    // Several design layers may form one element on the page.
    if (holders.length && designKeys.filter((k) => pageKeys[holders[0]].includes(k)).length > 1) {
      matches.set(d, { page: holders[0], kind: 'part' });
      used.add(holders[0]);
    }
  });
  spec.texts.forEach((wanted, d) => {
    if (matches.has(d)) return;
    let best: { p: number; score: number } | undefined;
    page.texts.forEach((found, p) => {
      if (used.has(p)) return;
      const score = similarity(designKeys[d], pageKeys[p]) - Math.min(0.1, distance(wanted.box, found.box) / 20_000);
      if (score >= 0.55 && (!best || score > best.score)) best = { p, score };
    });
    if (best) {
      matches.set(d, { page: best.p, kind: 'near' });
      used.add(best.p);
    }
  });
  // When wording is not being checked, different words in the same place still show the design.
  if (!words && positional) {
    spec.texts.forEach((wanted, d) => {
      if (matches.has(d)) return;
      const alike = (found: PageText) => {
        const ratio = (found.style.fontSize ?? 0) / (wanted.style.fontSize || found.style.fontSize || 1);
        return ratio > 0.7 && ratio < 1.4 && (overlap(wanted.box, found.box) >= 0.2 || distance(wanted.box, found.box) < 60);
      };
      const nearest = page.texts
        .map((_, p) => p)
        .filter((p) => !used.has(p) && alike(page.texts[p]))
        .sort((a, b) => distance(wanted.box, page.texts[a].box) - distance(wanted.box, page.texts[b].box))[0];
      if (nearest !== undefined) {
        matches.set(d, { page: nearest, kind: 'position' });
        used.add(nearest);
      }
    });
  }

  // How far content has moved down, from the texts already known. A banner or a
  // taller header pushes everything, and "the same place" moves with it.
  const shifted = follower([...matches].filter(([d]) => spec.texts[d].positioned).map(([d, m]) => ({ design: spec.texts[d].box, site: page.texts[m.page].box })));
  const unchecked: string[] = [];
  const guide = wants('typography') ? crossChecker(typography) : undefined;
  /** Design layers whose place on the page is known, for gaps and padding. */
  const anchors: Anchor[] = [];
  /** A layer of several paragraphs is several elements on a page, so no one of them marks its edges. */
  const wholeText = (text: TextItem) => spec.texts.filter((other) => other.box === text.box).length === 1;
  spec.texts.forEach((wanted, d) => {
    const match = matches.get(d);
    const element = short(wanted.text);
    const where = { element, section: wanted.section, design: wanted.box, layer: layerOf(wanted) };
    // Not in the page's own text, but a picture on the page says it (a logo's name): it is there to be seen.
    const named = !match && positional ? namedByPicture(wanted.text, page.images) : undefined;
    if (named) {
      if (words) {
        record({
          ...where, area: 'content', property: 'Text (in a picture)', expected: wanted.text, actual: `Named by a picture on the page: “${named.words.slice(0, 60)}”`,
          site: named.box, ok: true,
        });
      }
      return;
    }
    // Other words standing where these should: that is a wording difference, and says what is there.
    const spot = shifted(wanted.box);
    const instead = !match && positional && words
      ? page.texts
          .map((found, p) => ({ found, p }))
          .filter(({ found, p }) => !used.has(p) && Math.abs(found.box.x - wanted.box.x) <= 24 &&
            Math.min(Math.abs(found.box.y - wanted.box.y), Math.abs(found.box.y - spot.y)) <= 80 &&
            Math.abs((found.style.fontSize ?? 0) - (wanted.style.fontSize ?? 0)) <= 1)
          .sort((a, b) => distance(wanted.box, a.found.box) - distance(wanted.box, b.found.box))[0]
      : undefined;
    if (instead) {
      used.add(instead.p);
      const inFigma = designKeys.filter((k) => k === designKeys[d]).length;
      const onSite = pageKeys.filter((k) => k === designKeys[d]).length;
      record({
        ...where, area: 'content', property: 'Wording', expected: wanted.text, actual: instead.found.text, site: instead.found.box, ok: false,
        reason: `Other words are in this place on the site.${inFigma > 1 ? ` Figma has this text ${inFigma} times and the site ${onSite}: check with the designer that the copy is not repeated by mistake.` : ''}`,
      });
      return;
    }
    if (!match) {
      // At another width a text may be hidden on purpose, so only the same width says it is not there.
      if (positional) guide?.missing(wanted);
      const property = positional ? 'Text is missing' : 'Text is not visible at this screen size';
      if (words) record({ ...where, area: 'content', property, expected: wanted.text, actual: 'Not on the page', ok: false });
      else unchecked.push(element);
      return;
    }
    const found = page.texts[match.page];
    const at = { ...where, site: found.box };
    if (wanted.positioned && found.positioned && match.kind !== 'part' && wholeText(wanted)) anchors.push(textAnchor(wanted, found));
    const differs = match.kind === 'near';
    record({ ...at, area: 'content', property: differs ? 'Wording' : 'Text', expected: wanted.text, actual: differs ? found.text : wanted.text, ok: !differs });
    const style = guide?.style(wanted);
    if (guide && !style) guide.other(wanted, found);
    for (const [area, property, expected, actual, ok] of textStyles(wanted, found, spec.approximate)) {
      // Sizes normally change with the screen; family, weight and colour should not.
      if (!positional && !['Font', 'Font weight', 'Text colour'].includes(property)) continue;
      const named = PROPERTIES.includes(property as Property) ? (property as Property) : undefined;
      const set = style && named ? style[({ Font: 'fontFamily', 'Font size': 'fontSize', 'Font weight': 'fontWeight', 'Line height': 'lineHeight', 'Letter spacing': 'letterSpacing' } as const)[named]] : undefined;
      if (!style || !named || set === undefined) {
        record({ ...at, area, property, expected, actual, ok });
        continue;
      }
      // The guide decides what the text should look like, whatever this page's design uses.
      guide!.note(style, named, wanted, found);
      const truth = shown(named, set);
      const right = named === 'Font' ? sameFamily(truth, actual) : Math.abs(parseFloat(truth) - parseFloat(actual)) <= { 'Font size': 0.5, 'Font weight': 0, 'Line height': 1.5, 'Letter spacing': 0.25 }[named];
      record({
        ...at, area, property, expected: truth, actual, ok: right, layer: style.layer, file: 'Typography guide',
        reason: right ? undefined : `The typography guide sets ${property.toLowerCase()} to ${truth} for the style “${style.name}”. The site shows ${actual}.${expected === truth ? '' : ` This page’s Figma layer uses ${expected}.`}`,
      });
    }
    if (match.kind === 'exact' && positional) {
      const same = normalise(wanted.text) === normalise(found.text);
      record({ ...at, area: 'typography', property: 'Capitalisation', expected: wanted.text, actual: found.text, ok: same });
    }

    if (!positional) return;
    // Position needs an element known to be the same one.
    const placeable = match.kind === 'exact' || (!words && match.kind === 'near');
    if (!placeable || !wanted.positioned || !found.positioned) return;
    const a = wanted.box;
    const b = found.box;
    // Compare the edge Figma aligns the text by; when it does not say, the nearest one.
    const offsets = { left: b.x - a.x, center: b.x + b.width / 2 - a.x - a.width / 2, right: b.x + b.width - a.x - a.width };
    const nearest = (['left', 'center', 'right'] as const).reduce((best, side) => (Math.abs(offsets[side]) < Math.abs(offsets[best]) ? side : best));
    const set = wanted.style.align;
    // A box that hugs its words says nothing by its alignment: any edge that lines up will do.
    const edge = (set === 'left' || set === 'center' || set === 'right') && Math.abs(a.width - b.width) > tolerance.position ? set : nearest;
    const dy = b.y + b.height / 2 - a.y - a.height / 2;
    placements.push({ element, section: wanted.section, design: a, site: b, dx: offsets[edge], dy, edge });
  });

  // Content that moved is looked for where its neighbouring text went as well.
  /** Design places whose place on the page is known. */
  const landmarks: { design: Rect; site: Rect }[] = [...matches]
    // The first line of a longer text still shows where that text starts.
    .filter(([d]) => spec.texts[d].positioned)
    .map(([d, m]) => ({ design: spec.texts[d].box, site: page.texts[m.page].box }));
  const moved = (box: Rect) => follower(landmarks)(box);
  const closeness = (box: Rect, found: Rect) => Math.max(overlap(box, found), overlap(moved(box), found));

  /**
   * For a box whose height can follow its content: the space between the box and its texts, top and bottom,
   * in the design and on the page. Undefined when the height is fixed, did not differ, or no text could be paired.
   */
  const flexibleHeight = (wanted: (typeof spec.boxes)[number], site: Rect, wrong: string[]) => {
    if (!wrong.includes('height') || wrong.includes('width')) return undefined;
    if (spec.layouts.find((l) => l.id === wanted.id)?.hugsHeight === false) return undefined;
    const inner = spec.texts.flatMap((t, d) => {
      const m = matches.get(d);
      const inside = t.box.x >= wanted.box.x - 1 && t.box.x + t.box.width <= wanted.box.x + wanted.box.width + 1 &&
        t.box.y >= wanted.box.y - 1 && t.box.y + t.box.height <= wanted.box.y + wanted.box.height + 1;
      return inside && m && m.kind === 'exact' && t.positioned ? [{ design: t.box, site: textAnchor(t, page.texts[m.page]).site }] : [];
    });
    if (!inner.length) return undefined;
    const extent = (boxes: Rect[], outer: Rect) => ({
      top: Math.round(Math.min(...boxes.map((b) => b.y)) - outer.y),
      bottom: Math.round(outer.y + outer.height - Math.max(...boxes.map((b) => b.y + b.height))),
    });
    const design = extent(inner.map((i) => i.design), wanted.box);
    const found = extent(inner.map((i) => i.site), site);
    // Cards in one row are often stretched to the tallest; the extra room then collects at the bottom.
    const stretched = found.bottom > design.bottom + tolerance.size &&
      page.boxes.some((b) => b.box !== site && Math.abs(b.box.y - site.y) <= 2 && Math.abs(b.box.height - site.height) <= 1 && b.box.x !== site.x);
    const ok = Math.abs(design.top - found.top) <= tolerance.size && (stretched || Math.abs(design.bottom - found.bottom) <= tolerance.size);
    return { ok, design, site: found, stretched };
  };

  // ---- backgrounds, corners, borders and sizes
  for (const wanted of positional ? spec.boxes : []) {
    const where = { element: wanted.node, section: wanted.section, design: wanted.box, layer: layerOf(wanted) };
    const colorGap = (b: PageBox) =>
      wanted.background && b.background ? wanted.background.reduce((sum, v, i) => sum + Math.abs(v - b.background![i]), 0) : wanted.background ? 999 : 0;
    const near = page.boxes
      .map((candidate) => ({ candidate, score: closeness(wanted.box, candidate.box) }))
      .filter((c) => c.score >= 0.5)
      // Close in overlap: the better colour wins, then the one nearer in size (a card, not the section around it).
      .sort((a, b) => (b.score - a.score > 0.1 ? 1 : a.score - b.score > 0.1 ? -1 : colorGap(a.candidate) - colorGap(b.candidate) || sizeGap(wanted.box, a.candidate.box) - sizeGap(wanted.box, b.candidate.box)))[0]?.candidate;

    if (!near) {
      // It may still look right, for example a section painted by its parent.
      const opaque = wanted.background?.[3] === 1;
      const painted = opaque && paintedAs(stage, pixels(wanted.box), wanted.radius * scale, wanted.background!);
      if (wanted.background && painted) {
        record({ ...where, area: 'color', property: 'Background colour', expected: hex(wanted.background), actual: hex(wanted.background), ok: true });
      }
      if (wanted.border || (opaque && !painted)) {
        record({ ...where, area: 'size', property: 'No matching element at this position', expected: size(wanted.box), actual: 'Not found', ok: false });
      }
      continue;
    }
    const at = { ...where, site: near.box };
    anchors.push({ name: wanted.node, design: wanted.box, site: near.box, exact: true });
    if (wanted.background) {
      const right = near.background
        ? sameColor(wanted.background, near.background)
        : wanted.background[3] !== 1 || paintedAs(stage, pixels(near.box), wanted.radius * scale, wanted.background);
      const actual = near.background ? hex(near.background) : right ? hex(wanted.background) : 'none';
      record({ ...at, area: 'color', property: 'Background colour', expected: hex(wanted.background), actual, ok: right });
    }
    record({ ...at, area: 'border', property: 'Corner radius', expected: px(wanted.radius), actual: px(near.radius), ok: Math.abs(wanted.radius - near.radius) <= 1.5 });
    if (wanted.border) {
      const b = near.border;
      record({
        ...at,
        area: 'border',
        property: 'Border',
        expected: `${px(wanted.border.width)} ${hex(wanted.border.color)}`,
        actual: b ? `${px(b.width)} ${hex(b.color)}` : 'none',
        ok: Boolean(b && Math.abs(b.width - wanted.border.width) <= 0.5 && sameColor(b.color, wanted.border.color)),
      });
    }
    // A layer reaching past the edge of the frame is only seen as far as the frame.
    const seen = withinFrame(wanted.box, spec.size);
    let wrong = (['width', 'height'] as const).filter((side) => Math.abs(seen[side] - near.box[side]) > tolerance.size);
    // A card that grows with its text is right when its padding is right, whatever its height.
    const flexible = flexibleHeight(wanted, near.box, wrong);
    if (flexible) wrong = wrong.filter((side) => side !== 'height' || !flexible.ok);
    if (flexible) {
      record({
        ...at, area: 'size', property: 'Padding (height follows content)', ok: flexible.ok,
        expected: `top ${px(flexible.design.top)}, bottom ${px(flexible.design.bottom)}`, actual: `top ${px(flexible.site.top)}, bottom ${px(flexible.site.bottom)}${flexible.stretched ? ' (row stretched to the tallest card)' : ''}`,
        reason: flexible.ok ? `The height is ${px(Math.round(near.box.height))} on the site and ${px(Math.round(seen.height))} in Figma because the content takes ${near.box.height > seen.height ? 'more' : 'less'} room (for example text wrapping onto another line). The padding matches, so this is not counted as a size difference.` : undefined,
      });
    }
    record({
      ...at, area: 'size', property: 'Size', expected: size(seen), actual: size(near.box), ok: !wrong.length,
      reason: wrong.length
        ? `${wrong.map((side) => `The ${side} is ${px(Math.round(seen[side]))} in Figma and ${px(Math.round(near.box[side]))} on the site: ${px(Math.abs(Math.round(near.box[side] - seen[side])))} ${near.box[side] > seen[side] ? (side === 'width' ? 'wider' : 'taller') : (side === 'width' ? 'narrower' : 'shorter')}`).join('. ')}.${seen.width < wanted.box.width ? ` (The layer is ${px(Math.round(wanted.box.width))} wide and reaches past the frame, so ${px(Math.round(seen.width))} of it is seen.)` : ''}`
        : flexible?.ok ? 'The height follows the content; the padding matches Figma.' : undefined,
    });
  }

  // ---- images
  /** Where the design's pictures are on the page. */
  const designed: Rect[] = [];
  for (const wanted of positional ? spec.images : []) {
    const where = { element: wanted.node, section: wanted.section, design: wanted.box, layer: layerOf(wanted) };
    const picture = (actual: string, ok: boolean, siteBox?: Rect, property = 'Picture') =>
      record({ ...where, site: siteBox, area: 'image', property, expected: 'Shown as designed', actual, ok });
    let near = page.images
      .map((candidate) => ({ candidate, score: closeness(wanted.box, candidate.box) }))
      .filter((c) => c.score >= 0.4)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    // The same picture, about the same size, may sit much higher or lower.
    near ??= page.images
      .filter((c) => Math.abs(c.box.width / wanted.box.width - 1) <= 0.1 && Math.abs(c.box.height / wanted.box.height - 1) <= 0.1)
      .filter((c) => looksAlike(design, pixels(wanted.box), stage, pixels(c.box)) === true)
      .sort((a, b) => distance(wanted.box, a.box) - distance(wanted.box, b.box))[0];
    // What is drawn on and around the picture moved with it.
    if (near) landmarks.push({ design: wanted.box, site: near.box });
    if (!near) {
      const there = looksAlike(design, pixels(wanted.box), stage, pixels(wanted.box)) === true;
      picture(there ? 'Shown' : 'Not found', there, undefined, there ? 'Picture' : 'Image is missing or somewhere else');
      continue;
    }
    if (near.broken) picture('Did not load', false, near.box, 'Image did not load');
    else {
      const alike = looksAlike(design, pixels(wanted.box), stage, pixels(near.box)) !== false;
      picture(alike ? 'Shown' : 'A different picture', alike, near.box, alike ? 'Picture' : 'Picture looks different');
    }
    const sideways = near.box.x + near.box.width / 2 - wanted.box.x - wanted.box.width / 2;
    placements.push({ element: `${wanted.node} (image)`, section: wanted.section, design: wanted.box, site: near.box, dx: sideways, dy: 0, image: true });
    anchors.push({ name: wanted.node, design: wanted.box, site: near.box, exact: true });
    designed.push(near.box);
    const fits = Math.abs(wanted.box.width - near.box.width) <= tolerance.size && Math.abs(wanted.box.height - near.box.height) <= tolerance.size;
    // A picture clearly bigger or smaller than designed is an image problem, not a detail.
    const grown = (near.box.width * near.box.height) / (wanted.box.width * wanted.box.height || 1);
    const far = !fits && wants('image') && (grown > 1.2 || grown < 0.8);
    record({
      ...where, site: near.box, area: far ? 'image' : 'size', expected: size(wanted.box), actual: size(near.box), ok: fits,
      property: far ? `Image ${grown > 1 ? 'bigger' : 'smaller'} than in the design` : 'Image size',
    });
  }

  // ---- the picture files themselves, at any screen size
  const broken = wants('image') && page.pictures !== undefined;
  // A broken picture the design comparison has reported is not listed a second time.
  const reported = rows.filter((r) => r.property === 'Image did not load' && r.site);
  judgePictures(page.pictures ?? [], density)
    .filter((r) => r.property !== 'Image did not load' || !reported.some((known) => overlap(known.site!, r.site!) >= 0.5))
    .filter((r) => !figmaOnly || designed.some((box) => overlap(box, r.site!) >= 0.5))
    .forEach(record);

  // ---- gradients, shadows and blurs
  if (positional) {
    checkLooks({
      spec,
      page,
      record,
      textFor: (look) => {
        const index = spec.texts.findIndex((t) => key(t.text) === key(look.text!) && distance(t.box, look.box) < Math.max(look.box.height, 40));
        const match = matches.get(index);
        return match && page.texts[match.page];
      },
      moved,
      paintedAlike: (box) => [box, moved(box)].some((there) => looksAlike(design, pixels(box), stage, pixels(there)) === true),
    });
  }

  // ---- hover, active, focus and animation
  const found = placeable(positional, stage.width / scale, spec.size.width);
  const verified: Verified = motion && wants('interaction') ? checkStates(spec, motion, found, approved, record, { moved, figmaOnly }) : new Map();

  // ---- logos and other drawings: a picture of the same size at about the same height
  if (positional) {
    const taken = new Set<Rect>(placements.map((p) => p.site));
    for (const drawing of spec.components) {
      const a = drawing.box;
      if (drawing.text || spec.images.some((image) => overlap(image.box, a) >= 0.5)) continue;
      const there = moved(a);
      const found = page.images.filter(
        (c) => !taken.has(c.box) && Math.abs(c.box.width / a.width - 1) <= 0.1 && Math.abs(c.box.height / a.height - 1) <= 0.25 &&
          Math.min(Math.abs(c.box.y - a.y), Math.abs(c.box.y - there.y)) <= 40,
      );
      const near = found.sort((x, y) => distance(a, x.box) - distance(a, y.box))[0];
      if (!near) continue;
      taken.add(near.box);
      placements.push({ element: drawing.name, section: drawing.section, design: a, site: near.box, dx: near.box.x - a.x, dy: 0, image: true, edge: 'left' });
    }
  }

  // ---- where things are, left to right: Figma writes down each layer's place
  const EDGES = { left: ['left edge', 0], center: ['centre', 0.5], right: ['right edge', 1] } as const;
  const stands = (box: Rect, edge: keyof typeof EDGES) => `${EDGES[edge][0]} at ${Math.round(box.x + box.width * EDGES[edge][1])}px`;
  for (const p of placements) {
    const edge = p.edge ?? 'center';
    const off = Math.round(Math.abs(p.dx));
    // Carried with the place, so that a finding can say both positions.
    Object.assign(p, { property: 'Horizontal position', expected: stands(p.design, edge), actual: `${stands(p.site, edge)}${off > tolerance.position ? ` (${off}px further ${p.dx > 0 ? 'right' : 'left'})` : ''}` });
    const ok = Math.abs(p.dx) <= tolerance.position;
    // Text in the same row that the design does not have pushes the others sideways: that is the cause, not a second mistake.
    const middle = p.site.y + p.site.height / 2;
    const inRow = ok || p.image ? [] : [...new Set(
      page.texts
        .filter((t, i) => !used.has(i) && Math.abs(t.box.y + t.box.height / 2 - middle) <= Math.max(10, p.site.height / 2) && !designKeys.some((k) => k === key(t.text)))
        .map((t) => t.text.slice(0, 30)),
    )].slice(0, 3);
    record({
      element: p.element, section: p.section, design: p.design, site: p.site, area: 'alignment', property: 'Horizontal position',
      expected: p.expected!, actual: p.actual!, ok,
      reason: inRow.length ? `The site has ${inRow.map((t) => `“${t}”`).join(', ')} in this row, which the design does not. It moves the items beside it, so this is likely a result of that, not a separate mistake.` : undefined,
    });
  }
  // Distances between texts are worked out here; Figma does not write them down.
  const spacing = figmaOnly ? { rows: [], findings: [] } : checkSpacing(placements, tolerance.spacing);
  spacing.rows.forEach(record);
  if (positional) checkLayouts(spec.layouts, anchors, [...spec.texts, ...spec.images].map((c) => c.box), tolerance, page.spaces).forEach(record);

  // ---- faults on the page itself
  if (health && !figmaOnly) {
    const page_ = { section: 'Whole page', area: 'health' as const };
    const fits = health.pageWidth <= health.viewportWidth + 1;
    record({
      ...page_, element: fits ? 'Page width' : health.overflowing[0] ?? 'Page width', property: 'Sideways scrolling',
      expected: `Fits ${health.viewportWidth}px`, actual: fits ? 'Fits' : `${health.pageWidth}px wide: ${health.overflowing.join(', ')}`, ok: fits,
    });
    if (!health.brokenImages.length) record({ ...page_, element: 'All images', property: 'Images load', expected: 'Load', actual: 'Loaded', ok: true });
    // With the image checks on, each broken picture is already shown there.
    for (const src of broken ? [] : health.brokenImages) {
      record({ ...page_, element: src.split('/').pop() || src, property: 'Broken image', expected: 'Loads', actual: src, ok: false });
    }
    if (!health.scriptErrors.length) record({ ...page_, element: 'Scripts', property: 'No script errors', expected: 'None', actual: 'None', ok: true });
    for (const error of health.scriptErrors) {
      record({ ...page_, element: error, property: 'Script error', expected: 'None', actual: error, ok: false });
    }
  }

  // ---- text on the page that the design does not have
  const matched = [...used].map((p) => pageKeys[p]);
  // At another screen size, menus and repeated text differ by design.
  const extraText = !words || !positional || figmaOnly
    ? []
    : [
        ...new Set(
          page.texts
            .filter((_, p) => !used.has(p) && !matched.some((m) => m.includes(pageKeys[p])) && !designKeys.some((k) => k.includes(pageKeys[p]) || (k.length > 2 && pageKeys[p].includes(k))))
            .map((t) => t.text),
        ),
      ].slice(0, 50);

  for (const row of rows) describeRow(row);
  // Where the page copy and its component disagree, the difference says so.
  for (const component of spec.components) {
    const [was, becomes] = [component.restFor?.hover?.fontWeight, component.hover?.fontWeight];
    if (!was || !becomes || was === becomes || !component.text) continue;
    for (const row of rows) {
      if (row.ok || row.property !== 'Font weight' || row.expected !== String(becomes) || row.actual !== String(was) || key(row.element) !== key(component.text)) continue;
      row.reason = `${row.reason ?? ''} Check with the designer: this copy is ${becomes} on the page, but its component is ${was} at rest and ${becomes} on hover.`.trim();
    }
  }
  /** Worth showing when there is a guide, or something of the design is not on the site. */
  function typographyResult(): Typography | undefined {
    if (!guide) return;
    const found = guide.result(positional ? guide.fonts(spec.texts, page.texts) : []);
    return typography || found.rows.length || found.absent.length || found.fonts.length ? found : undefined;
  }
  rows.sort((a, b) => ALL_AREAS.indexOf(a.area) - ALL_AREAS.indexOf(b.area) || (a.design?.y ?? 0) - (b.design?.y ?? 0));
  const summary = Object.fromEntries(
    ALL_AREAS.map((area) => {
      const own = rows.filter((r) => r.area === area);
      return [area, { checked: own.length, failed: own.filter((r) => !r.ok).length }];
    }),
  ) as Checks['summary'];
  const coverage: Coverage[] = [];
  for (const row of rows) {
    let entry = coverage.find((c) => c.area === row.area && c.property === row.property && !c.skipped);
    if (!entry) coverage.push((entry = { area: row.area, property: row.property, matched: 0, differs: 0 }));
    if (row.ok) entry.matched++;
    else entry.differs++;
  }
  for (const area of chosen) {
    if (areas.includes(area)) {
      if (!rows.some((r) => r.area === area) && area !== 'pixels') coverage.push({ area, property: 'Nothing to compare', matched: 0, differs: 0, skipped: 'The design has no values of this kind' });
      continue;
    }
    const why = spec.approximate && !PICTURE_AREAS.includes(area)
      ? 'The design is a picture, so these values are not known'
      : !positional ? 'No design at this screen width' : figmaOnly && area === 'health' ? 'Only values the design describes are checked' : 'Not available for this check';
    coverage.push({ area, property: AREAS[area], matched: 0, differs: 0, skipped: why });
  }
  coverage.sort((a, b) => ALL_AREAS.indexOf(a.area) - ALL_AREAS.indexOf(b.area) || b.differs - a.differs);
  const issues: Issue[] = rows
    .filter((r) => !r.ok)
    .map(({ ok: _, ...row }) => ({ ...row, severity: row.area === 'content' || row.area === 'image' ? 'error' : 'warning' }));
  const findings = groupFindings({
    issues,
    extraText,
    level,
    positions: [
      ...(wants('spacing') ? spacing.findings : []),
      ...(wants('alignment') ? placements.filter((p) => Math.abs(p.dx) > tolerance.position) : []),
    ],
  });
  const counts = { must: 0, should: 0, minor: 0 };
  for (const finding of findings) counts[finding.priority]++;
  return {
    typography: typographyResult(),
    findings, counts, level, areas, positional, rows, issues: issues.slice(0, MAX_ISSUES), totalIssues: issues.length, summary, coverage, extraText, unchecked,
    extras: figmaOnly ? undefined : findExtras({ spec, page, areas, positional, motion, extraText, verified, approved }),
    inventory: takeInventory({ spec, page, rows, areas, positional, motion, moved, screenWidth: Math.round(stage.width / scale), chosen, findable: found }),
    motion: motion && wants('interaction')
      ? {
          touch: motion.touch,
          skipped: motion.skipped,
          forced: motion.forced,
          animations: motion.animations.map((a) => {
            const known = approved?.animations.find((w) => w.key === animationKey(a));
            return { ...a, approved: Boolean(known) };
          }),
          elements: motion.hovered.map((h) => ({
            ...observed(h), similar: h.similar, easing: h.easing, verified: verified.get(h),
            review: approved?.rejected?.some((r) => r.kind === 'element' && r.key === h.key) ? ('wrong' as const) : undefined,
            pictures: Object.entries(h.shots ?? {}).flatMap(([state, shot]) => (shot ? [state] : [])),
          })),
          clicks: motion.clicks?.map(({ before: _, after: __, ...click }) => ({
            ...click,
            review: approved?.rejected?.some((r) => r.kind === 'click' && r.key === click.key)
              ? ('wrong' as const)
              : approved?.clicks?.some((c) => c.key === click.key) ? ('works' as const) : undefined,
          })),
        }
      : undefined,
  };
}
