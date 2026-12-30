/** Compares gradients, shadows, blurs and states with what the design defines or a person approved. */
import type { Area } from './areas.ts';
import type { ComponentItem, LookItem, Rect, Spec } from './baseline.ts';
import type { Row } from './checks.ts';
import { animationKey, animationText, clickText, elementText, observed, pairByWords, sameElement, STATE_LABELS, type Approved } from './approved.ts';
import { gradientText, hex, sameColor, sameGradient, sameShadow, shadowText, STATE_NAMES, type StateName, type Style } from './looks.ts';
import type { Hovered, Motion } from './motion.ts';
import type { PageLook, PageSnapshot, PageText } from './inspect.ts';
import { distance, key, nearestAlike, overlap } from './match.ts';

type Record_ = (row: Row) => void;

export function checkLooks({
  spec, page, record, textFor, paintedAlike, moved,
}: {
  spec: Spec;
  page: PageSnapshot;
  record: Record_;
  /** The page text matched to a design text, by its words and position. */
  textFor: (look: LookItem) => PageText | undefined;
  /** Whether the two screenshots show the same colours in this area. */
  paintedAlike: (box: Rect) => boolean;
  /** Where an area of the design is likely to be now that content has moved. */
  moved: (box: Rect) => Rect;
}) {
  for (const look of spec.looks) {
    if (look.artwork) continue; // drawn as a picture or icon: the screenshot compares it
    const text = look.text === undefined ? undefined : textFor(look);
    // A missing text is already reported; its style cannot be judged.
    if (look.text !== undefined && !text) continue;
    const target = text?.box ?? look.box;
    const near: PageLook[] = page.looks
      .map((candidate) => ({ candidate, score: text ? overlap(target, candidate.box) : Math.max(overlap(target, candidate.box), overlap(moved(target), candidate.box)) }))
      .filter((c) => c.score >= (text ? 0.25 : 0.5))
      .sort((a, b) => b.score - a.score)
      .map((c) => c.candidate);
    const where = { element: look.text?.slice(0, 60) ?? look.node, section: look.section, design: look.box, site: near[0]?.box ?? text?.box, layer: { id: look.id, name: look.node } };

    if (look.gradient) {
      const found = near.find((c) => c.gradient && sameGradient(look.gradient!, c.gradient));
      const other = near.find((c) => c.gradient)?.gradient;
      // A gradient may be a background picture instead; then the screenshots decide.
      const alike =
        !found && !other && !text && page.images.some((image) => Math.max(overlap(look.box, image.box), overlap(moved(look.box), image.box)) >= 0.6) && paintedAlike(look.box);
      record({
        ...where, site: found?.box ?? where.site, area: 'color', property: 'Gradient', expected: gradientText(look.gradient),
        actual: found ? gradientText(look.gradient) : alike ? 'Looks the same in the screenshot' : other ? gradientText(other) : text?.style.color ? `Plain ${hex(text.style.color)}` : 'No gradient',
        ok: Boolean(found) || alike,
      });
    }
    const shadows = near.flatMap((c) => c.shadows.map((shadow) => ({ shadow, box: c.box })));
    for (const wanted of look.shadows) {
      const found = shadows.find((s) => sameShadow(wanted, s.shadow));
      record({
        ...where, site: found?.box ?? where.site, area: 'effect', property: wanted.inset ? 'Inner shadow' : 'Drop shadow',
        expected: shadowText(wanted),
        actual: found ? shadowText(found.shadow) : shadows.length ? shadows.slice(0, 3).map((s) => shadowText(s.shadow)).join(', ') : 'No shadow',
        ok: Boolean(found),
      });
    }
    for (const [property, radius, read] of [
      ['Layer blur', look.blur, (c: PageLook) => c.blur],
      ['Background blur', look.backdrop, (c: PageLook) => c.backdrop],
    ] as const) {
      if (!radius) continue;
      const found = near.map(read).filter((n): n is number => n !== undefined);
      // Figma's blur number is twice the CSS one; some pages copy the number as it is.
      const ok = found.some((n) => Math.abs(n - radius / 2) <= 2 || Math.abs(n - radius) <= 2);
      record({
        ...where, area: 'effect', property, expected: `blur(${radius / 2}px)`,
        actual: found.length ? found.map((n) => `blur(${n}px)`).join(', ') : 'No blur', ok,
      });
    }
  }
}

/** What the Figma data says one state of a component looks like, and what the site showed. */
export type Expectation = {
  /** The Figma layer these values were read from. */
  from?: string;
  /** What changes in this state. `site` and `ok` are absent when it was not tested. */
  values: { property: string; rest: string; wanted: string; site?: string; ok?: boolean; note?: string }[];
  /** What the state's design keeps as it is at rest. */
  same: string[];
};

/** One property of a design's style, in words. */
function worded(style: Style, property: string): string {
  if (/gradient|background/.test(property)) {
    return style.gradient ? `gradient ${gradientText(style.gradient)}` : style.background ? hex(style.background) : 'none';
  }
  if (property.includes('text colour')) return style.textColor ? hex(style.textColor) : 'none';
  if (property.includes('font weight')) return String(style.fontWeight ?? 'none');
  if (property.includes('icon colour')) return style.icon?.map(hex).join(' → ') ?? 'none';
  if (property.includes('border')) return style.border ? `${style.border.width}px ${hex(style.border.color)}` : 'none';
  if (property.includes('shadow')) return style.shadows.length ? style.shadows.map(shadowText).join(', ') : 'No shadow';
  return style.underline ? 'Underlined' : 'Not underlined';
}

/** A component's state as the Figma data describes it, before anything is compared. */
export function expectationOf(component: ComponentItem, state: StateName): Expectation {
  const wanted = component[state]!;
  const rest = component.restFor?.[state] ?? component.style;
  const changed = stateValues(state, rest, wanted, { shadows: [], underline: false }).map(([property, expected]) => ({
    property: property.replace(`${STATE_LABELS[state]} `, ''), rest: worded(rest, property), wanted: expected,
  }));
  const kept = ['background', 'text colour', 'font weight', 'icon colour', 'border', 'shadow', 'underline'].flatMap((property) => {
    if (changed.some((c) => c.property === property || (property === 'background' && c.property === 'gradient'))) return [];
    const value = worded(wanted, property);
    return ['none', 'No shadow', 'Not underlined'].includes(value) || value !== worded(rest, property) ? [] : [`${property} ${value}`];
  });
  return { from: component.sources?.[state], values: changed, same: kept };
}

/** What the design changes in a state: property, wanted value, found value, and whether they agree. */
export function stateValues(state: StateName, rest: Style, wanted: Style, found: Style) {
  const prefix = STATE_LABELS[state];
  const values: [property: string, expected: string, actual: string, ok: boolean][] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (wanted.gradient && !same(rest.gradient, wanted.gradient)) {
    values.push([`${prefix} gradient`, gradientText(wanted.gradient), found.gradient ? gradientText(found.gradient) : 'No gradient',
      Boolean(found.gradient && sameGradient(wanted.gradient, found.gradient))]);
  }
  if (wanted.background && !same(rest.background, wanted.background)) {
    values.push([`${prefix} background`, hex(wanted.background), found.background ? hex(found.background) : 'none',
      Boolean(found.background && !found.gradient && sameColor(wanted.background, found.background))]);
  }
  if (wanted.textColor && !same(rest.textColor, wanted.textColor)) {
    values.push([`${prefix} text colour`, hex(wanted.textColor), found.textColor ? hex(found.textColor) : 'none',
      Boolean(found.textColor && sameColor(wanted.textColor, found.textColor))]);
  }
  if (!same(rest.border, wanted.border)) {
    const show = (b: Style['border']) => (b ? `${b.width}px ${hex(b.color)}` : 'none');
    const border = Boolean(found.border && wanted.border && Math.abs(found.border.width - wanted.border.width) <= 0.5 && sameColor(wanted.border.color, found.border.color));
    // A focus ring is often built as an outline, which Figma can only draw as a border.
    const ring = Boolean(state === 'focus' && wanted.border && found.outline?.includes(hex(wanted.border.color)));
    values.push([`${prefix} border`, show(wanted.border), ring ? `outline ${found.outline}` : show(found.border),
      wanted.border ? border || ring : !found.border]);
  }
  if (!same(rest.shadows, wanted.shadows)) {
    const show = (list: Style['shadows']) => (list.length ? list.map(shadowText).join(', ') : 'No shadow');
    const ok = wanted.shadows.length ? wanted.shadows.every((s) => found.shadows.some((f) => sameShadow(s, f))) : !found.shadows.length;
    values.push([`${prefix} shadow`, show(wanted.shadows), show(found.shadows), ok]);
  }
  if (wanted.fontWeight && rest.fontWeight !== wanted.fontWeight) {
    values.push([`${prefix} font weight`, String(wanted.fontWeight), String(found.fontWeight ?? 'unknown'), found.fontWeight === wanted.fontWeight]);
  }
  if (wanted.icon && !same(rest.icon, wanted.icon) && found.iconExact && found.icon) {
    // A state design often draws only some of the icon's layers (the arrow, not the ring round it). The colours
    // it does draw must be on the site; the ones it leaves out say nothing.
    const part = wanted.icon.length < (rest.icon?.length ?? 0) && wanted.icon.every((c) => rest.icon!.some((r) => sameColor(r, c)));
    const ok = part ? wanted.icon.every((c) => found.icon!.some((f) => sameColor(c, f))) : sameGradient(wanted.icon, found.icon);
    values.push([`${prefix} icon colour`, wanted.icon.map(hex).join(' → '), found.icon.map(hex).join(' → '), ok]);
  } else if (wanted.icon && !same(rest.icon, wanted.icon)) {
    // What the site draws is read from its picture, so allow for the soft edges of lines.
    const [seen] = found.icon ?? [];
    const range = (channel: number) => {
      const values_ = wanted.icon!.map((c) => c[channel]);
      return [Math.min(...values_) - 24, Math.max(...values_) + 24];
    };
    const ok = Boolean(seen) && [0, 1, 2].every((i) => seen[i] >= range(i)[0] && seen[i] <= range(i)[1]);
    values.push([`${prefix} icon colour`, wanted.icon.map(hex).join(' → '), seen ? hex(seen) : 'Could not be read', ok]);
  }
  if (rest.underline !== wanted.underline) {
    values.push([`${prefix} underline`, wanted.underline ? 'Underlined' : 'Not underlined', found.underline ? 'Underlined' : 'Not underlined',
      wanted.underline === found.underline]);
  }
  return values;
}

/** The element on the page that stands for a design component. `moved` says where content went. */
export function hoveredFor(component: ComponentItem, motion: Motion, positional: boolean, moved: (box: Rect) => Rect = (box) => box): Hovered | undefined {
  if (component.text) {
    const named = motion.hovered
      .filter((h) => key(h.text) === key(component.text!))
      .sort((a, b) => distance(component.box, a.box) - distance(component.box, b.box))[0];
    if (named) return named;
  }
  if (!positional) return;
  return (
    motion.hovered
      .map((hovered) => ({ hovered, score: Math.max(overlap(component.box, hovered.box), overlap(moved(component.box), hovered.box)) }))
      .filter((c) => c.score >= 0.5)
      .sort((a, b) => b.score - a.score)[0]?.hovered ??
    // A small icon moved a little no longer overlaps itself.
    (component.text ? undefined : nearestAlike(moved(component.box), motion.hovered, (h) => h.box))
  );
}

/** Which states of which elements were compared, and against what. */
export type Verified = Map<Hovered, Partial<Record<StateName, { by: 'Figma' | 'Approved'; ok: boolean; design?: Expectation }>>>;

/**
 * Hover, active and focus against the design's states; then, for what the design
 * does not define, against what was approved earlier.
 */
/** Milliseconds a transition may differ and still be the same speed: a fifth of it, and never less than 40. */
export const sameDuration = (wanted: number, seen: number) => Math.abs(wanted - seen) <= Math.max(40, wanted * 0.2);

/** The control points of the curves both Figma and CSS name; others, such as springs, are not compared. */
const CURVES: Record<string, [number, number, number, number]> = {
  linear: [0, 0, 1, 1], ease: [0.25, 0.1, 0.25, 1], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1],
  ease_in: [0.42, 0, 1, 1], ease_out: [0, 0, 0.58, 1], ease_in_and_out: [0.42, 0, 0.58, 1],
};
const EASING_TOLERANCE = 0.15;
/** A curve written by Figma (EASE_IN_AND_OUT) or CSS (ease-in-out, cubic-bezier(...)), as four numbers. */
export function easingOf(name: string): [number, number, number, number] | undefined {
  const bezier = /cubic-bezier\(([^)]*)\)/.exec(name);
  if (bezier) {
    const n = bezier[1].split(',').map(Number);
    return n.length === 4 && n.every((v) => Number.isFinite(v)) ? (n as [number, number, number, number]) : undefined;
  }
  return CURVES[name.trim().toLowerCase()];
}

export function checkStates(
  spec: Spec, motion: Motion, positional: boolean, approved: Approved | undefined, record: Record_,
  { moved, figmaOnly = false }: { moved?: (box: Rect) => Rect; figmaOnly?: boolean } = {},
): Verified {
  const verified: Verified = new Map();
  const note = (element: Hovered, state: StateName, by: 'Figma' | 'Approved', ok: boolean) => {
    const states = verified.get(element) ?? {};
    verified.set(element, states);
    states[state] = { ...states[state], by, ok: (states[state]?.ok ?? true) && ok };
  };

  // A component's states are drawn once, on its first text. Every other text like it, such as the next
  // link of a row, is held to the same hover, but only where the page has a link or button of that name.
  const held = spec.components.flatMap((component) => [
    { component, positional },
    ...(component.alike ?? []).map((text) => ({ component: { ...component, text }, positional: false })),
  ]);
  for (const { component, positional } of held) {
    const tried = STATE_NAMES.some((state) => component[state] || component.stateWeight?.[state]) ? hoveredFor(component, motion, positional, moved) : undefined;
    if (!tried) continue; // listed as not tested in the checklist
    const seen = observed(tried);
    const where = { element: component.text?.slice(0, 60) ?? component.name, section: component.section, design: component.box, site: tried.box };
    for (const state of STATE_NAMES) {
      const wanted = component[state];
      const found = seen.styles[state];
      // A state drawn like the resting look still says which weight the text has in it.
      const drawnWeight = component.stateWeight?.[state];
      if (!wanted && drawnWeight && state !== 'pressed' && found?.fontWeight && found.fontWeight !== drawnWeight && !verified.get(tried)?.[state]) {
        note(tried, state, 'Figma', false);
        verified.get(tried)![state]!.design = { values: [], same: [] };
        record({
          ...where, area: 'interaction' as Area, property: `${STATE_LABELS[state]} font weight`, expected: `${drawnWeight} (the design shows it in this state)`,
          actual: `${found.fontWeight}${found.fontWeight === seen.rest.fontWeight ? `${state === 'hover' ? ' on hover' : ''}, the same as at rest` : ''}`,
          ok: false, file: component.sourceFiles?.[state], layer: { id: component.id, name: component.name },
        });
        continue;
      }
      if (!wanted || !found || verified.get(tried)?.[state]) continue; // no design, or not testable here
      const label = STATE_LABELS[state];
      const changes = seen.changes[state]!;
      const design = expectationOf(component, state);
      const row = (property: string, expected: string, actual: string, ok: boolean) => {
        note(tried, state, 'Figma', ok);
        verified.get(tried)![state]!.design = design;
        const value = design.values.find((v) => `${label} ${v.property}` === property);
        if (value) Object.assign(value, { site: actual, ok });
        // The usual surprise: Figma's panel shows the resting value, and the site never leaves it.
        const kept = !ok && value && worded(found, property) === value.rest;
        if (kept) {
          const when = state === 'hover' ? 'on hover' : state === 'pressed' ? 'when pressed' : 'on focus';
          value.note = `The site keeps the resting ${value.property} ${when}. In Figma, ${value.rest} is the resting state only; the ${label.toLowerCase()} design${design.from ? ` “${design.from}”` : ''} sets ${value.wanted}. If the resting value should stay, the designer has to change that design.${state === 'hover' ? (tried.hoverForced ? ' The mouse could not stay on it, so the browser switched the hover on instead.' : ' Measured with the mouse resting on the element until it settled.') : ''}`;
        }
        const [, name, id] = design.from?.match(/^(.*) \(([^()]+)\)$/) ?? [];
        record({
          ...where, area: 'interaction' as Area, property, expected, actual, ok, file: component.sourceFiles?.[state], reason: kept ? value.note : undefined,
          layer: id ? { id, name } : { id: component.id, name: component.name },
        });
      };
      const rest = component.restFor?.[state] ?? component.style;
      const values = stateValues(state, rest, wanted, found);
      // A pressed or focus design whose layers equal the resting ones (a ring drawn
      // only in the picture, say) leaves nothing to judge. Nor does a large component's
      // unreadable hover say that each link inside it must stay still.
      const part = tried.box.width * tried.box.height < component.box.width * component.box.height * 0.4;
      // The design's weight for this state is the same as at rest (so nothing "changes"), yet the site does not show it
      // when hovered. Checked on its own, so a design that keeps its weight is still held to it.
      const wantedWeight = wanted.fontWeight;
      const siteRest = state === 'pressed' ? seen.styles.hover?.fontWeight : seen.rest.fontWeight;
      if (state !== 'pressed' && wantedWeight && found.fontWeight && !values.some(([name]) => name.endsWith('font weight')) && found.fontWeight === siteRest && found.fontWeight !== wantedWeight) {
        row(`${label} font weight`, `${wantedWeight} (the design shows it in this state)`, `${found.fontWeight}${state === 'hover' ? ' on hover' : ''}, the same as at rest`, false);
        if (!values.length) continue;
      }
      if (!values.length && (state !== 'hover' || part)) continue;
      // Pressing may add nothing to hovering and still show the pressed design.
      const reacts = changes.length > 0 || (state === 'pressed' && Boolean(seen.changes.hover?.length));
      if (values.length && !reacts) {
        for (const value of design.values) Object.assign(value, { site: 'Nothing changes', ok: false });
        row(`${label} effect`, values.map(([name, expected]) => `${name.replace(`${label} `, '')} ${expected}`).join('; '),
          `Nothing changes ${state === 'hover' ? 'on hover' : state === 'pressed' ? 'when pressed' : 'on focus'}`, false);
        continue;
      }
      // The design keeps the weight (or has none to say), yet the site changes it: the text shifts when the state starts.
      const restWeight = state === 'pressed' ? seen.styles.hover?.fontWeight : seen.rest.fontWeight;
      if (values.length && state !== 'pressed' && !values.some(([name]) => name.endsWith('font weight')) && restWeight && found.fontWeight && found.fontWeight !== restWeight) {
        row(`${label} font weight`, `${wanted.fontWeight ?? rest.fontWeight ?? restWeight} (the design does not change it)`, `${restWeight} → ${found.fontWeight}`, false);
      }
      if (!values.length) row(`${label} effect`, 'Same as at rest', changes.length ? changes.join('; ') : 'Same as at rest', !changes.length);
      for (const value of values) row(...value);
      const timed = (state === 'hover' ? component.hoverLink : state === 'pressed' ? component.pressLink : undefined)?.duration;
      if (state === 'hover' && timed !== undefined && changes.length) {
        row('Hover transition', `${timed}ms`, tried.duration ? `${tried.duration}ms` : 'Instant', sameDuration(timed, tried.duration ?? 0));
        const link = component.hoverLink;
        const drawn = link?.easing ? easingOf(link.easing) : undefined;
        const built = tried.easing ? easingOf(tried.easing) : undefined;
        // Only a speed that was seen can have a curve, and only a curve both sides name can be compared.
        if (tried.duration && drawn && built) {
          row('Hover easing', link!.easing!.toLowerCase().replaceAll('_', ' '), tried.easing!, drawn.every((v, i) => Math.abs(v - built[i]) <= EASING_TOLERANCE));
        }
      }
    }
  }

  const words = (changes: string[]) => (changes.length ? changes.join('; ') : 'No change');
  const live = approved?.live ? pairByWords(approved.elements, motion.hovered) : undefined;
  for (const wanted of approved?.elements ?? []) {
    const tried = live ? live.get(wanted) : motion.hovered.find((h) => sameElement(h, wanted));
    const where = { element: wanted.label.slice(0, 60), section: 'Approved states', site: tried?.box };
    if (!tried) {
      // On a touch screen hover is not tried at all, so only a full list proves an absence.
      // When only the design's elements are tried, others being absent means nothing.
      if (motion.hovered.length && !motion.skipped && !figmaOnly) {
        record({ ...where, area: 'interaction', property: 'Approved element', expected: wanted.label, actual: 'Not found on the page', ok: false });
      }
      continue;
    }
    const seen = observed(tried);
    for (const state of STATE_NAMES) {
      const expected = wanted.changes[state];
      const actual = seen.changes[state];
      if (!expected || !actual || verified.get(tried)?.[state]?.by === 'Figma') continue;
      const ok = words(expected) === words(actual);
      note(tried, state, 'Approved', ok);
      record({ ...where, area: 'interaction', property: `${STATE_LABELS[state]} (approved)`, expected: words(expected), actual: words(actual), ok });
    }
    if (wanted.duration !== undefined && seen.duration !== undefined) {
      const ok = Math.abs(wanted.duration - seen.duration) <= 100;
      note(tried, 'hover', verified.get(tried)?.hover?.by ?? 'Approved', ok);
      record({ ...where, area: 'interaction', property: 'Hover speed (approved)', expected: `${wanted.duration}ms`, actual: `${seen.duration}ms`, ok });
    }
  }
  for (const wanted of approved?.animations ?? []) {
    const found = motion.animations.find((a) => animationKey(a) === wanted.key);
    const same = found && animationText(found);
    record({
      area: 'interaction', element: wanted.label.slice(0, 60), section: 'Approved animations', site: found?.box,
      property: 'Animation (approved)', expected: animationText(wanted), actual: same ?? 'Not running on the page', ok: same === animationText(wanted),
    });
  }
  for (const click of motion.clicks ?? []) {
    const known = approved?.clicks?.find((c) => c.key === click.key);
    const where = { element: click.label.slice(0, 60), section: 'Clicks' };
    const actual = clickText(click);
    if (known) {
      record({ ...where, area: 'interaction', property: 'Click (approved)', expected: clickText(known), actual, ok: clickText(known) === actual });
    } else if (click.window) {
      const { opened, title } = click.window;
      record({
        ...where, area: 'interaction', property: 'Opens a window', expected: 'True',
        actual: opened ? `True${title ? `: “${title}” opened` : ''}` : 'False: no window opened', ok: opened,
      });
    } else if (click.result === 'current') {
      record({ ...where, area: 'interaction', property: 'Click', expected: 'Something happens', actual: 'Already showing, so nothing to change', ok: true });
    } else {
      record({
        ...where, area: 'interaction', property: 'Click', expected: 'Something happens',
        actual: click.result === 'nothing' ? 'Nothing happens' : [...click.changes, ...click.motion].join('; '), ok: click.result !== 'nothing',
      });
    }
  }
  // What a person said is not working stays reported until it changes or is approved.
  for (const refused of approved?.rejected ?? []) {
    const element = refused.kind === 'element' ? motion.hovered.find((h) => sameElement(h, refused)) : undefined;
    const click = refused.kind === 'click' ? motion.clicks?.find((c) => c.key === refused.key) : undefined;
    const seen = element ? elementText(observed(element)) : click ? clickText(click) : undefined;
    if (seen === undefined) continue; // not tried on this screen
    record({
      area: 'interaction', element: refused.label.slice(0, 60), section: 'Your review', site: element?.box,
      property: seen === refused.seen ? 'Marked as not working' : 'Changed since you marked it',
      expected: seen === refused.seen ? 'Fixed' : refused.seen, actual: seen, ok: false,
    });
  }
  return verified;
}
