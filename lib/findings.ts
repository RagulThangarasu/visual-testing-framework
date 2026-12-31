/** Turns many element-by-element differences into a short, ranked list to act on. */
import type { Area, Level } from './areas.ts';
import type { Rect } from './baseline.ts';
import type { Issue, Row } from './checks.ts';

/** must: wrong words or pictures. should: brand and added content. minor: spacing and size. */
export type Priority = 'must' | 'should' | 'minor';
export type Place = {
  element: string; section: string; design?: Rect; site?: Rect;
} & Partial<Pick<Row, 'property' | 'expected' | 'actual' | 'reason' | 'layer' | 'json' | 'file' | 'gap'>>;

/** Which value in layers.json each property comes from. */
const JSON_KEYS: [RegExp, string][] = [
  [/^(Wording|Text|Text is.*)$/, 'characters'], [/^Font$/, 'style.fontFamily'], [/font size/i, 'style.fontSize'],
  [/font weight/i, 'style.fontWeight'], [/line height/i, 'style.lineHeightPx'], [/letter spacing/i, 'style.letterSpacing'],
  [/capitalisation/i, 'characters and style.textCase'], [/text alignment/i, 'style.textAlignHorizontal'],
  [/icon colour/i, 'fills of the icon’s shapes'], [/text colour/i, 'fills of the text'], [/underline/i, 'style.textDecoration'],
  [/italic/i, 'style.italic'], [/gradient/i, 'fills → gradientStops'], [/background colour|background$/i, 'fills → color'],
  [/corner radius/i, 'cornerRadius'], [/border/i, 'strokes and strokeWeight'], [/shadow|blur/i, 'effects'],
  [/^gap between/i, 'itemSpacing'], [/^padding top/i, 'paddingTop'], [/^padding bottom/i, 'paddingBottom'],
  [/^padding left/i, 'paddingLeft'], [/^padding right/i, 'paddingRight'], [/^layout direction/i, 'layoutMode'],
  [/size|bigger|smaller|no matching element/i, 'absoluteBoundingBox → width and height'], [/^(picture|image is missing)/i, 'fills → imageRef'],
];

/** Names the JSON value behind a row and says, in words, why it differs. */
export function describeRow(row: Row) {
  if (row.property === 'Opens a window' || row.property === 'Click') {
    row.reason ??= 'Figma does not describe clicks. The rule used: the control must open or change something.';
    return;
  }
  if (!row.layer) return; // a fault of the page's own, such as a picture file that does not load
  row.json ??= JSON_KEYS.find(([pattern]) => pattern.test(row.property))?.[1];
  if (row.ok || row.reason) return;
  const what = row.property.toLowerCase();
  if (row.property === 'Text is missing') row.reason = 'This text is in the Figma file and was not found on the page.';
  else if (row.property === 'No matching element at this position') row.reason = `Figma has a block of ${row.expected} here. Nothing on the site is in its place.`;
  else if (/size|bigger|smaller/i.test(row.property)) row.reason = `Figma sizes this ${row.expected}. On the site it is ${row.actual}.`;
  else if (/^(Picture|Image)/.test(row.property)) row.reason = `Figma shows a picture here. On the site: ${row.actual.toLowerCase()}.`;
  else row.reason = `Figma sets ${what} to ${row.expected}. The site shows ${row.actual}.`;
}
export type Finding = {
  priority: Priority;
  area: Area;
  title: string;
  detail?: string;
  expected?: string;
  actual?: string;
  places: Place[];
};

/** Where a design element ended up on the page, relative to where it should be. */
export type Placement = {
  element: string;
  section: string;
  design: Rect;
  site: Rect;
  dx: number;
  dy: number;
  /** Pictures count sideways only. */
  image?: boolean;
  /** Both positions in words, once compared. */
  property?: string;
  expected?: string;
  actual?: string;
  /** The side that was compared, when the sideways offset was taken from one. */
  edge?: 'left' | 'center' | 'right';
};

const quote = (text: string) => `“${text.length > 50 ? `${text.slice(0, 47)}…` : text}”`;
const andOthers = (places: Place[]) =>
  `${quote(places[0].element)}${places.length > 1 ? ` and ${places.length - 1} other${places.length > 2 ? 's' : ''}` : ''}`;

/** The words that changed between two texts, for example “leverages” → “uses”. */
export function changedWords(design: string, site: string): string {
  const a = design.split(/\s+/).slice(0, 400);
  const b = site.split(/\s+/).slice(0, 400);
  const length = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      length[i][j] = a[i] === b[j] ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
    }
  }
  const changes: [string[], string[]][] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const close = () => {
    if (removed.length || added.length) changes.push([removed, added]);
    removed = [];
    added = [];
  };
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      close();
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && length[i + 1][j] >= length[i][j + 1])) removed.push(a[i++]);
    else added.push(b[j++]);
  }
  close();
  const parts = changes.slice(0, 5).map(([gone, come]) =>
    gone.length && come.length ? `${quote(gone.join(' '))} → ${quote(come.join(' '))}` : gone.length ? `${quote(gone.join(' '))} removed` : `${quote(come.join(' '))} added`,
  );
  return parts.join('; ') + (changes.length > 5 ? `; and ${changes.length - 5} more changes` : '');
}

/**
 * When something near the top is pushed down, everything under it moves too. Each
 * element is therefore compared with the one above it in the same column, so only
 * the places where the spacing itself changes count as wrong.
 */
export function checkSpacing(placements: Placement[], threshold: number) {
  const ordered = placements.filter((p) => !p.image).sort((a, b) => a.design.y - b.design.y || a.design.x - b.design.x);
  const middle = (r: Rect) => r.y + r.height / 2;
  const rows: Row[] = [];
  const causes: { delta: number; placement: Placement }[] = [];
  ordered.forEach((current, index) => {
    const above = ordered.slice(0, index).filter((p) => middle(p.design) <= current.design.y);
    const sameColumn = above.filter(
      (p) => p.design.x < current.design.x + current.design.width && current.design.x < p.design.x + p.design.width,
    );
    const reference = (sameColumn.length ? sameColumn : above).at(-1);
    const delta = current.dy - (reference?.dy ?? 0);
    const gap = (side: 'design' | 'site') => `${Math.round(middle(current[side]) - (reference ? middle(reference[side]) : 0))}px`;
    const wrong = Math.abs(delta) > threshold;
    rows.push({
      area: 'spacing', element: current.element, section: current.section, design: current.design, site: current.site,
      property: reference ? `Distance below ${quote(reference.element)}` : 'Distance from the top',
      expected: gap('design'), actual: gap('site'), ok: !wrong,
    });
    if (wrong) causes.push({ delta, placement: current });
  });

  const grouped: { delta: number; y: number; places: Place[] }[] = [];
  for (const { delta, placement } of causes) {
    const place = placeOf(placement);
    // A row of items moving together is one change.
    const row = grouped.find((f) => Math.abs(f.y - placement.design.y) <= 12 && Math.abs(f.delta - delta) <= 4);
    if (row) row.places.push(place);
    else grouped.push({ delta, y: placement.design.y, places: [place] });
  }
  const findings: Finding[] = grouped.map(({ delta, places }) => ({
    priority: 'minor',
    area: 'spacing',
    title: `${Math.round(Math.abs(delta))}px ${delta > 0 ? 'more' : 'less'} space above ${andOthers(places)}`,
    detail: 'Content below moves with it and is not listed again.',
    places,
  }));
  return { rows, findings };
}

const placeOf = (p: Place): Place => ({
  element: p.element,
  section: p.section,
  design: p.design,
  site: p.site,
  property: p.property,
  expected: p.expected,
  actual: p.actual,
  reason: p.reason,
  layer: p.layer,
  json: p.json,
  file: p.file,
  gap: p.gap,
});

/**
 * The lines of one Figma text are one place to fix, not one each. A component's
 * variant is shared by every copy of it, so those stay apart.
 */
function byLayer(places: Place[], group: Issue[]) {
  const merged: Place[] = [];
  for (const place of places) {
    const same = place.layer && !place.file && merged.find((m) => !m.file && m.layer?.id === place.layer!.id);
    if (!same) merged.push(place);
    else if (!same.element.includes(place.element)) {
      same.element = `${same.element} ${place.element}`;
      same.site = around(same.site, place.site);
      same.design = around(same.design, place.design);
    }
  }
  return { first: group[0], places: merged };
}

/** The box that holds both. */
function around(a?: Rect, b?: Rect): Rect | undefined {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** Elements of one section that are off sideways by about the same amount. */
function sideways(placements: Placement[]): Finding[] {
  const groups: { section: string; dx: number; places: Place[] }[] = [];
  for (const p of placements) {
    const group = groups.find((g) => g.section === p.section && Math.abs(g.dx - p.dx) <= 6);
    if (group) group.places.push(placeOf(p));
    else groups.push({ section: p.section, dx: p.dx, places: [placeOf(p)] });
  }
  return groups.map(({ dx, places }) => ({
    priority: 'minor',
    area: 'alignment',
    title: `${andOthers(places)} ${places.length > 1 ? 'are' : 'is'} ${Math.round(Math.abs(dx))}px further ${dx > 0 ? 'right' : 'left'}`,
    places,
  }));
}

const STYLE_AREAS: Area[] = ['typography', 'color', 'effect', 'border', 'interaction'];

export function groupFindings({
  issues,
  extraText,
  level,
  positions,
}: {
  issues: Issue[];
  extraText: string[];
  level: Level;
  /** Ready-made spacing findings, and the placements that are off sideways. */
  positions: (Finding | Placement)[];
}): Finding[] {
  const findings: Finding[] = [];
  // A whole part of the page missing, or added, is one decision about the page, whatever its area.
  const sections = issues.filter((i) => i.property === 'Section is missing' || i.property === 'Section is not in Figma');
  for (const i of sections) {
    const missing = i.property === 'Section is missing';
    findings.push({
      priority: missing ? 'must' : 'should',
      area: i.area,
      title: missing ? `Section is not on the site: ${quote(i.element)}` : `Section on the site is not in Figma: ${quote(i.element)}`,
      places: [placeOf(i)],
    });
  }
  const moved = issues.filter((i) => i.property === 'Section order');
  for (const i of moved) {
    findings.push({
      priority: 'must', area: i.area, title: `Section is in a different order: ${quote(i.element)}`,
      expected: i.expected, actual: i.actual, places: [placeOf(i)],
    });
  }
  issues = issues.filter((i) => !sections.includes(i) && !moved.includes(i));

  // At another width, menus and carousels hide text: one note covers all of it.
  const hidden = issues.filter((i) => i.property === 'Text is not visible at this screen size');
  if (hidden.length) {
    findings.push({
      priority: 'should',
      area: 'content',
      title: `${hidden.length} design text${hidden.length > 1 ? 's are' : ' is'} not visible at this screen size`,
      detail: hidden.slice(0, 12).map((i) => quote(i.element)).join(', '),
      places: hidden.map(placeOf),
    });
  }
  // Every wrong word or picture matters on its own.
  for (const i of issues.filter((i) => (i.area === 'content' || i.area === 'image') && !hidden.includes(i))) {
    const differs = i.property === 'Wording';
    const content = i.area === 'content';
    // What the picture file or its size says; a picture compared with Figma has only “as designed”.
    const measured = !content && i.expected !== 'Shown as designed';
    findings.push({
      priority: /^(Oversized|Soft|Alt text)/.test(i.property) ? 'should' : 'must',
      area: i.area,
      title: `${differs ? 'Wording differs' : i.property}: ${quote(i.element)}`,
      detail: differs ? changedWords(i.expected, i.actual) : measured ? `${i.actual}. Expected: ${i.expected}` : undefined,
      expected: content ? i.expected : undefined,
      actual: content && differs ? i.actual : undefined,
      places: [placeOf(i)],
    });
  }
  for (const i of issues.filter((i) => i.area === 'health')) {
    const script = i.property === 'Script error';
    findings.push({
      priority: script ? 'should' : 'must',
      area: 'health',
      title: `${i.property}: ${quote(i.element)}`,
      detail: script ? undefined : i.actual,
      places: [],
    });
  }
  if (extraText.length) {
    findings.push({
      priority: 'should',
      area: 'content',
      title: `${extraText.length} piece${extraText.length > 1 ? 's' : ''} of text on the site ${extraText.length > 1 ? 'are' : 'is'} not in the design`,
      detail: extraText.slice(0, 12).map(quote).join(', '),
      places: [],
    });
  }

  // Arrangement against Figma's auto layout.
  const arrangement = /^(Gap between items|Padding |Layout direction|Text alignment)/;
  for (const i of issues.filter((i) => arrangement.test(i.property))) {
    const direction = i.property === 'Layout direction' || i.property === 'Text alignment';
    findings.push({
      priority: direction || level === 'strict' ? 'should' : 'minor',
      area: i.area,
      title: i.property === 'Gap between items' ? `Gap differs: ${i.element}` : `${i.property} differs: ${quote(i.element)}`,
      expected: i.expected,
      actual: i.actual,
      places: [placeOf(i)],
    });
  }
  // A control that should open a window and does not is broken.
  for (const i of issues.filter((i) => i.property === 'Opens a window')) {
    findings.push({ priority: 'must', area: i.area, title: `No window opens: ${quote(i.element)}`, expected: i.expected, actual: i.actual, places: [placeOf(i)] });
  }

  // A chosen component the page has nothing of.
  for (const i of issues.filter((i) => i.property === 'Component')) {
    findings.push({ priority: 'must', area: i.area, title: `Component not found on the page: ${quote(i.element)}`, detail: i.reason, places: [placeOf(i)] });
  }

  // The same wrong style in many places is one decision.
  const styles = new Map<string, Issue[]>();
  for (const i of issues.filter((i) => STYLE_AREAS.includes(i.area) && i.property !== 'Opens a window' && i.property !== 'Component')) {
    const key = [i.property, i.expected, i.actual].join('\n');
    styles.set(key, [...(styles.get(key) ?? []), i]);
  }
  for (const group of [...styles.values()].map((g) => byLayer(g.map(placeOf), g)).sort((a, b) => b.places.length - a.places.length)) {
    const { first, places } = group;
    findings.push({
      // In a strict check the design's fonts and colours must be followed.
      priority: level === 'strict' && first.area !== 'border' ? 'must' : 'should',
      area: first.area,
      title: `${first.property} differs${places.length > 1 ? ` in ${places.length} places` : `: ${quote(places[0].element)}`}`,
      detail: places.length > 1 ? places.slice(0, 6).map((p) => quote(p.element)).join(', ') : undefined,
      expected: first.expected,
      actual: first.actual,
      places,
    });
  }

  findings.push(...positions.filter((p): p is Finding => 'title' in p));
  findings.push(...sideways(positions.filter((p): p is Placement => 'dx' in p)));
  for (const i of issues.filter((i) => i.area === 'size')) {
    const missing = i.actual === 'Not found';
    findings.push({
      priority: 'minor',
      area: 'size',
      title: `${missing ? i.property : `${i.property} differs`}: ${quote(i.element)}`,
      expected: i.expected,
      actual: missing ? undefined : i.actual,
      places: [placeOf(i)],
    });
  }
  const rank = { must: 0, should: 1, minor: 2 };
  return findings.sort((a, b) => rank[a.priority] - rank[b.priority]);
}
