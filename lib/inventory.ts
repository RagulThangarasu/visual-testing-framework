/**
 * The two lists that close a check: everything the design contains, with what
 * became of it, and everything on the page that the design does not contain.
 */
import type { Area } from './areas.ts';
import type { Rect, Spec } from './baseline.ts';
import type { Row } from './checks.ts';
import { animationKey, STATE_LABELS, type Approved } from './approved.ts';
import { expectationOf, hoveredFor, type Expectation, type Verified } from './effects.ts';
import type { PageSnapshot } from './inspect.ts';
import { gradientText, hex, nearColor, sameGradient, sameShadow, shadowText, STATE_NAMES, type StateName } from './looks.ts';
import { sameFamily } from './match.ts';
import type { Motion } from './motion.ts';

export type Status = 'match' | 'differs' | 'missing' | 'unchecked';
/** How each result reads after a number: "3 matching, 1 different". */
export const COUNTED: Record<Status, string> = { match: 'matching', differs: 'different', missing: 'not found', unchecked: 'not compared' };
export const GROUPS = ['Colours', 'Gradients', 'Shadows and blurs', 'Fonts', 'Components', 'Hover and animation', 'Prototype links'] as const;
/** One value of a state: in Figma at rest and in the state, and on the site. */
export type StateValue = {
  property: string;
  rest: string;
  wanted: string;
  /** Absent, as is `ok`, when it was not seen. */
  site?: string;
  ok?: boolean;
};
/** One thing the design contains. */
export type Item = {
  group: (typeof GROUPS)[number];
  value: string;
  /** Colours to show beside the value. */
  swatch?: string[];
  uses: number;
  status: Status;
  note: string;
  /** For a state: each value the Figma data gives, and what the site showed for it. */
  values?: StateValue[];
  /** The Figma layer the values come from. */
  from?: string;
  /** Where it differs: each element on the page that does not match, with what was wanted and what is there. */
  mismatches?: Mismatch[];
};
export type Mismatch = Pick<Row, 'area' | 'element' | 'section' | 'property' | 'expected' | 'actual' | 'reason' | 'layer' | 'json' | 'file' | 'design' | 'site'>;
const MAX_MISMATCHES = 40;
/** The rows that failed, as the places to look at. */
const wrong = (list: Row[]): Mismatch[] =>
  list.filter((r) => !r.ok).slice(0, MAX_MISMATCHES).map(({ area, element, section, property, expected, actual, reason, layer, json, file, design, site }) => ({ area, element, section, property, expected, actual, reason, layer, json, file, design, site }));

export const EXTRA_KINDS = ['Colour', 'Gradient', 'Shadow', 'Blur', 'Font', 'Text', 'Image or icon', 'Hover effect', 'Active effect', 'Animation'] as const;
/** Something on the page that the design does not have. */
export type Extra = {
  kind: (typeof EXTRA_KINDS)[number];
  value: string;
  swatch?: string[];
  count: number;
  places: { element: string; box?: Rect }[];
};

type Input = {
  spec: Spec;
  page: PageSnapshot;
  rows: Row[];
  areas: Area[];
  positional: boolean;
  motion?: Motion;
  /** Where content of the design went on the page. */
  moved?: (box: Rect) => Rect;
  /** Whether elements without words could be looked for by where they are. */
  findable?: boolean;
  /** How wide the checked screen was, in page pixels. */
  screenWidth?: number;
  /** What was asked for, before a screen of another width left some of it out. */
  chosen?: Area[];
};

const css = ([r, g, b, a]: [number, number, number, number]) => `rgba(${r}, ${g}, ${b}, ${a})`;
const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function findExtras({
  spec, page, areas, positional, motion, extraText, verified, approved,
}: Omit<Input, 'rows'> & { extraText: string[]; verified: Verified; approved?: Approved }): Extra[] {
  // A screenshot without layer data says nothing about what belongs.
  if (!spec.palette.length && !spec.texts.length) return [];
  const found = new Map<string, Extra>();
  const add = (kind: Extra['kind'], value: string, places: Extra['places'], count = places.length, swatch?: string[]) => {
    const id = `${kind}\n${value}`;
    const extra = found.get(id) ?? { kind, value, swatch, count: 0, places: [] };
    extra.count += count;
    extra.places.push(...places.slice(0, 5 - extra.places.length));
    found.set(id, extra);
  };
  const wants = (area: Area) => areas.includes(area);

  if (wants('color')) {
    for (const used of page.colors) {
      if (spec.palette.some((s) => nearColor(s.color, used.color))) continue;
      add('Colour', hex(used.color), used.places, used.count, [css(used.color)]);
    }
    const gradients = spec.looks.flatMap((l) => (l.gradient ? [l.gradient] : []));
    for (const c of spec.components) for (const state of [c.hover, c.pressed, c.focus]) if (state?.gradient) gradients.push(state.gradient);
    for (const look of page.looks) {
      if (!look.gradient || gradients.some((g) => sameGradient(g, look.gradient!))) continue;
      add('Gradient', gradientText(look.gradient), [{ element: look.label, box: look.box }], 1, look.gradient.map(css));
    }
  }
  if (wants('effect')) {
    const shadows = [...spec.looks.flatMap((l) => l.shadows), ...spec.components.flatMap((c) => [c.hover, c.pressed, c.focus].flatMap((s) => s?.shadows ?? []))];
    const blurs = spec.looks.flatMap((l) => [l.blur, l.backdrop].filter((n): n is number => Boolean(n)));
    for (const look of page.looks) {
      const place = [{ element: look.label, box: look.box }];
      for (const shadow of look.shadows) {
        if (!shadows.some((s) => sameShadow(s, shadow))) add('Shadow', shadowText(shadow), place, 1, [css(shadow.color)]);
      }
      for (const blur of [look.blur, look.backdrop]) {
        if (blur && !blurs.some((b) => Math.abs(blur - b / 2) <= 2 || Math.abs(blur - b) <= 2)) add('Blur', `blur(${blur}px)`, place);
      }
    }
  }
  if (wants('typography') && spec.fonts.length) {
    const designed = spec.fonts.map((f) => {
      const [, family, weight] = f.match(/^(.*?)(?: (\d+))?$/)!;
      return { family, weight: weight ? Number(weight) : undefined };
    });
    for (const text of page.texts) {
      const { fontFamily, fontWeight } = text.style;
      if (!fontFamily) continue;
      const family = designed.filter((d) => sameFamily(d.family, fontFamily));
      if (family.some((d) => d.weight === undefined || d.weight === fontWeight)) continue;
      add('Font', `${fontFamily} ${fontWeight ?? ''}`.trim(), [{ element: text.text.slice(0, 40), box: text.box }]);
    }
  }
  if (wants('content')) {
    for (const text of extraText) {
      const there = page.texts.find((t) => t.text === text);
      add('Text', text.slice(0, 120), [{ element: text.slice(0, 40), box: there?.box }]);
    }
  }
  if (wants('image') && positional) {
    const known = [...spec.images.map((i) => i.box), ...spec.shapes];
    for (const image of page.images) {
      const a = image.box;
      const drawn = known.some((b) => {
        const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        return width > 0 && height > 0 && width * height >= 0.3 * Math.min(a.width * a.height, b.width * b.height);
      });
      if (!drawn) add('Image or icon', image.label, [{ element: image.label, box: a }]);
    }
  }
  if (wants('interaction') && motion) {
    for (const tried of motion.hovered) {
      const place = [{ element: tried.label, box: tried.box }];
      if (tried.changes.length && !verified.get(tried)?.hover) {
        const how = tried.duration ? ` (over ${tried.duration}ms)` : ' (instant)';
        add('Hover effect', `${tried.changes.slice(0, 4).join('; ')}${how}`, place, tried.similar);
      }
      if (tried.pressed?.changes.length && !verified.get(tried)?.pressed) {
        add('Active effect', tried.pressed.changes.slice(0, 4).join('; '), place, tried.similar);
      }
    }
    // Only a timed prototype step describes movement that starts by itself.
    if (!spec.interactions.some((i) => i.trigger === 'AFTER_TIMEOUT')) {
      for (const a of motion.animations) {
        if (approved?.animations.some((w) => w.key === animationKey(a))) continue;
        add('Animation', `“${a.name}”, ${a.duration}ms, ${a.repeats}`, [{ element: a.label, box: a.box }], a.count);
      }
    }
  }
  const order = (e: Extra) => EXTRA_KINDS.indexOf(e.kind);
  return [...found.values()].sort((a, b) => order(a) - order(b) || b.count - a.count).slice(0, 150);
}

/** A state's values beside what was recorded for them. */
function stateValues(design: Expectation, rows: Row[], label: string): StateValue[] {
  const seen = (found: Row[]) =>
    found.length ? { site: [...new Set(found.map((r) => r.actual))].join(', '), ok: found.every((r) => r.ok) } : {};
  // When nothing reacts at all, that is the answer for every value.
  const idle = rows.filter((r) => r.property === `${label} effect` && !r.ok);
  const values: StateValue[] = design.values.map((v) => {
    const own = rows.filter((r) => r.property === `${label} ${v.property}`);
    return { property: v.property, rest: v.rest, wanted: v.wanted, ...seen(own.length ? own : idle) };
  });
  if (!values.length) {
    values.push({ property: 'any change', rest: design.same.join(', '), wanted: 'Same as at rest', ...seen(rows.filter((r) => r.property === `${label} effect`)) });
  }
  // What is checked besides the look, such as how long the change takes.
  for (const row of rows) {
    const property = row.property.replace(`${label} `, '');
    if (property !== 'effect' && !values.some((v) => v.property === property)) {
      values.push({ property, rest: '', wanted: row.expected, site: row.actual, ok: row.ok });
    }
  }
  return values;
}

export function takeInventory({ spec, page, rows, areas, positional, motion, moved, screenWidth, chosen, findable = positional }: Input): Item[] {
  const items: Item[] = [];
  const wants = (area: Area) => areas.includes(area);
  // What the person unticked is not validated, so it is not listed either. (A screen of another width
  // that could not compare something still lists it, with the reason.)
  const selected = (area: Area) => (chosen ?? areas).includes(area);
  const failed = (list: Row[]) => list.filter((r) => !r.ok).length;
  /** Why something selected could still not be compared. */
  const skipped = (area: Area, artwork: boolean) =>
    // Artwork has no place by place comparison at any width, so the width is not the reason.
    artwork ? 'Drawn artwork or image: compared in the screenshot only'
      // Positions, and what sits at them, can only be compared on a screen of the design's own width.
      : !positional ? `Not compared: this check ran at ${screenWidth ?? 'another'}px, but the design is ${spec.size.width}px wide. Run it at ${spec.size.width}px to compare`
        : !wants(area) ? 'Not selected for this check' : 'Its element was not found on the page';

  for (const { color, uses, artwork } of spec.palette) {
    if (!selected('color')) break;
    const value = hex(color);
    const differing = rows.filter((r) => !r.ok && r.area !== 'interaction' && /colour|Border|Gradient/.test(r.property) && r.expected.includes(value));
    const differs = differing.length;
    const styled = page.colors.some((c) => nearColor(c.color, color));
    // A logo or icon file carries its own colours.
    const drawing = styled ? undefined : page.drawn?.find((d) => nearColor(d.color, color));
    const present = styled || Boolean(drawing);
    // Colours listed from a picture are the ink of its texts, which cannot be told exactly: not compared.
    const status: Status = !wants('color') ? 'unchecked' : differs ? 'differs' : spec.approximate ? 'unchecked' : present ? 'match' : artwork ? 'unchecked' : 'missing';
    items.push({
      group: 'Colours', value, swatch: [css(color)], uses, status, ...(differs ? { mismatches: wrong(differing) } : {}),
      note: status === 'differs' ? `Differs in ${plural(differs, 'place')}`
        : spec.approximate && status === 'unchecked' ? 'Estimated from the picture, so not compared: the visual match shows whether the colours look the same'
        : status === 'match' ? (drawing ? `Used on the site inside the picture ${drawing.picture}` : 'Used on the site')
          : status === 'missing' ? 'Not used by the site’s styles or SVG pictures'
            : artwork && wants('color') ? 'Not found in the site’s styles or SVG pictures. In Figma it is drawn artwork, which a photo-type picture (PNG, JPG) may hold; that cannot be read'
              : skipped('color', artwork),
    });
  }

  /** Design values compared one row at a time: gradients, shadows and blurs. */
  type Value = { value: string; property: string; swatch?: string[]; artwork: boolean; there?: () => boolean };
  const grouped = (group: Item['group'], area: Area, values: Value[]) => {
    if (!selected(area)) return;
    const unique = new Map<string, Value[]>();
    for (const v of values) unique.set(v.value, [...(unique.get(v.value) ?? []), v]);
    for (const [value, uses] of unique) {
      const own = rows.filter((r) => r.property === uses[0].property && r.expected === value.replace(/^(Layer|Background) /, ''));
      // Where the design cannot be compared place by place, whether the site has it anywhere still can.
      const anywhere = !own.length && !positional && (chosen ?? areas).includes(area) && !uses.every((u) => u.artwork) ? uses[0].there?.() : undefined;
      if (anywhere !== undefined) {
        items.push({
          group, value, swatch: uses[0].swatch, uses: uses.length, status: anywhere ? 'match' : 'missing',
          note: anywhere
            ? `Found on the site. Not compared place by place: this check ran at ${screenWidth ?? 'another'}px and the design is ${spec.size.width}px wide`
            : `Not found anywhere on the site at ${screenWidth ?? 'this'}px (the design is ${spec.size.width}px wide)`,
        });
        continue;
      }
      const bad = failed(own);
      items.push({
        group, value, swatch: uses[0].swatch, uses: uses.length,
        status: !own.length ? 'unchecked' : bad ? 'differs' : 'match',
        ...(bad ? { mismatches: wrong(own) } : {}),
        note: !own.length ? skipped(area, uses.every((u) => u.artwork)) : bad ? `Differs in ${bad} of ${own.length} places` : `Matches in ${plural(own.length, 'place')}`,
      });
    }
  };
  grouped('Gradients', 'color', spec.looks.flatMap((l) =>
    l.gradient
      ? [{ value: gradientText(l.gradient), property: 'Gradient', swatch: l.gradient.map(css), artwork: l.artwork, there: () => page.looks.some((p) => p.gradient && sameGradient(l.gradient!, p.gradient)) }]
      : [],
  ));
  grouped('Shadows and blurs', 'effect', spec.looks.flatMap((l) => [
    ...l.shadows.map((s) => ({
      value: shadowText(s), property: s.inset ? 'Inner shadow' : 'Drop shadow', swatch: [css(s.color)], artwork: l.artwork,
      there: () => page.looks.some((p) => p.shadows.some((found) => sameShadow(s, found))),
    })),
    ...(l.blur ? [{ value: `Layer blur(${l.blur / 2}px)`, property: 'Layer blur', artwork: l.artwork }] : []),
    ...(l.backdrop ? [{ value: `Background blur(${l.backdrop / 2}px)`, property: 'Background blur', artwork: l.artwork }] : []),
  ]));

  for (const font of selected('typography') ? spec.fonts : []) {
    const [, family, weight] = font.match(/^(.*?)(?: (\d+))?$/)!;
    const present = page.texts.some((t) => t.style.fontFamily && sameFamily(family, t.style.fontFamily) && (!weight || t.style.fontWeight === Number(weight)));
    // Which design texts want this weight, and what the site shows for each of them.
    const elsewhere = weight ? rows.filter((r) => r.property === 'Font weight' && !r.ok && r.expected === weight) : [];
    const show = !present && wants('typography') && elsewhere.length > 0;
    items.push({
      ...(show ? { mismatches: wrong(elsewhere) } : {}),
      group: 'Fonts', value: font, uses: spec.texts.filter((t) => t.style.fontFamily === family && (!weight || t.style.fontWeight === Number(weight))).length,
      status: !wants('typography') ? 'unchecked' : present ? 'match' : 'missing',
      note: !wants('typography') ? 'Not selected for this check' : present ? 'Used on the site' : show ? `No text on the site uses it. ${plural(elsewhere.length, 'design text')} with this weight ${elsewhere.length === 1 ? 'shows' : 'show'} another one` : 'No text on the site uses it',
    });
  }

  const components = new Map<string, typeof spec.components>();
  for (const c of spec.components) {
    const id = c.variant ? `${c.name} (${c.variant})` : c.name;
    components.set(id, [...(components.get(id) ?? []), c]);
  }
  const inside = (outer: Rect, r: Rect) =>
    r.x >= outer.x - 1 && r.y >= outer.y - 1 && r.x + r.width <= outer.x + outer.width + 1 && r.y + r.height <= outer.y + outer.height + 1;
  for (const [value, uses] of components) {
    const own = rows.filter(
      (r) => r.design && !['spacing', 'alignment', 'interaction'].includes(r.area) && uses.some((u) => inside(u.box, r.design!)),
    );
    const bad = failed(own);
    const hoverRows = rows.filter((r) => r.area === 'interaction' && r.design && uses.some((u) => inside(u.box, r.design!)));
    const hasHover = uses.some((u) => u.hover || u.pressed || u.focus);
    let hover: string;
    if (!selected('interaction')) hover = '';
    else if (!motion) hover = 'Hover not tested';
    else if (motion.touch) hover = 'Hover does not exist on a touch screen';
    else if (hoverRows.length) hover = failed(hoverRows) ? `Hover differs in ${plural(failed(hoverRows), 'value')}` : 'Hover matches the design';
    else if (hasHover) hover = 'Hover design not tested: no matching element';
    else {
      const tried = uses.map((u) => hoveredFor(u, motion, findable, moved)).find(Boolean);
      hover = `No hover design in the export${tried ? (tried.changes.length ? '; the site changes on hover' : '; the site does not change on hover') : ''}`;
    }
    const total = bad + failed(hoverRows);
    // Nothing selected applies to this component: it was not validated.
    if (!own.length && !selected('interaction')) continue;
    items.push({
      group: 'Components', value, uses: uses.length,
      status: total ? 'differs' : own.length + hoverRows.length ? 'match' : 'unchecked',
      ...(total ? { mismatches: wrong([...own, ...hoverRows]) } : {}),
      note: `${own.length ? (bad ? `${bad} of ${own.length} values differ` : `${plural(own.length, 'value')} match`) : 'No values compared'}.${hover ? ` ${hover}` : ''}`,
    });
  }

  // Every state the design draws, and whether the site was seen to do it.
  const states = new Map<string, { uses: typeof spec.components; state: StateName }>();
  for (const [name, uses] of components) {
    for (const state of STATE_NAMES) {
      const drawn = uses.filter((u) => u[state]);
      if (drawn.length) states.set(`${STATE_LABELS[state]} · ${name}`, { uses: drawn, state });
    }
  }
  for (const [value, { uses, state }] of selected('interaction') ? states : []) {
    const own = rows.filter(
      (r) => r.area === 'interaction' && r.property.startsWith(STATE_LABELS[state]) && r.design && uses.some((u) => same(u.box, r.design!)),
    );
    const bad = failed(own);
    const why = !wants('interaction') ? 'Not selected for this check'
      : !motion ? 'Not tested'
        : state === 'hover' && motion.touch ? 'A touch screen has no hover: check a desktop screen'
          : state !== 'hover' && !motion.forced ? 'Can only be tested in Chrome'
            : !uses.some((u) => hoveredFor(u, motion, findable, moved)) ? 'Its element was not found on the page'
              : 'The design draws this state like the resting one, so there is nothing to compare';
    const design = expectationOf(uses[0], state);
    items.push({
      group: 'Hover and animation', value, uses: uses.length, from: design.from,
      values: stateValues(design, own, STATE_LABELS[state]),
      status: bad ? 'differs' : own.length ? 'match' : 'unchecked',
      note: bad ? `${bad} of ${own.length} values differ on the site` : own.length ? `The site does this: ${plural(own.length, 'value')} match` : why,
    });
  }

  const links = new Map<string, number>();
  const described = new Map<string, string>();
  const unreadable = new Set<string>();
  const words: Record<string, string> = { ON_CLICK: 'On click', ON_HOVER: 'On hover', MOUSE_ENTER: 'On mouse enter', WHILE_HOVERING: 'While hovering', AFTER_TIMEOUT: 'After a delay', ON_PRESS: 'While pressed', ON_DRAG: 'On drag', MOUSE_LEAVE: 'On mouse leave' };
  for (const i of spec.interactions) {
    const value = `${words[i.trigger] ?? i.trigger} · ${i.node}${i.duration === undefined ? '' : ` · ${i.duration}ms`}`;
    links.set(value, (links.get(value) ?? 0) + 1);
    // What the design says about a step that moves by itself, for a person to hold the site's movement against.
    const detail = [i.kind && i.kind.toLowerCase().replaceAll('_', ' '), i.delay !== undefined && `after ${i.delay}ms`, i.easing && i.easing.toLowerCase().replaceAll('_', ' ')].filter(Boolean).join(', ');
    if (detail) described.set(value, detail);
    if (i.unreadable) unreadable.add(value);
  }
  for (const [value, uses] of selected('interaction') ? links : []) {
    const click = value.startsWith('On click');
    const says = described.get(value);
    if (unreadable.has(value)) {
      // The file lists the trigger and no action: nothing can be checked, and the designer should know.
      items.push({ group: 'Prototype links', value, uses, status: 'unchecked', note: 'Figma did not export what this does (its action is empty in the file), so it cannot be checked. Open it in Figma to see.' });
      continue;
    }
    if (value.startsWith('After a delay') && motion && wants('interaction')) {
      const count = motion.animations.length;
      items.push({
        group: 'Prototype links', value, uses, status: count ? 'unchecked' : 'missing',
        note: count ? `The design moves ${says ?? 'on its own'}. The site has ${plural(count, 'animation')}: compare them in the animation list` : `The design moves ${says ?? 'on its own'}. Nothing was seen to animate on the site`,
      });
      continue;
    }
    items.push({
      group: 'Prototype links', value, uses, status: 'unchecked',
      note: click ? 'Clicks are tried on the page itself: see the click results' : /hover|mouse enter/i.test(value) ? 'Checked with its component' : 'Not tested automatically',
    });
  }
  return items;
}
