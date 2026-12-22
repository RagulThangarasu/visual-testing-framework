/**
 * Compares the page's arrangement with Figma's auto layout: whether items sit side
 * by side or stacked, the gaps between them, and the padding around them.
 */
import type { LayoutItem, Rect } from './baseline.ts';
import type { Row } from './checks.ts';
import type { PageSpace } from './inspect.ts';
import { describeSplit, splitSpace } from './spacing.ts';

/** A design layer whose place on the page is known. */
export type Anchor = {
  name: string;
  design: Rect;
  site: Rect;
  /** The edges are the layer's own (a painted box or a picture), not only its text. */
  exact: boolean;
  align?: string;
};

/** Where one child of a layout is, in the design and on the page. */
type Part = { name: string; design: Rect; site: Rect; exact: boolean; left: boolean };

/** How a child is called: its layer name, and its first words, since names like “Frame 7” say little. */
const called = ({ name, text, isText }: LayoutItem['children'][number]) => {
  const words = text && text.length > 30 ? `${text.slice(0, 29)}…` : text;
  // A text is known by what it says; its layer name is often left over from a placeholder.
  if (words && isText) return `“${words}”`;
  return words && words.toLowerCase() !== name.toLowerCase() ? `${name} (starts “${words}”)` : `“${name}”`;
};

const MAX_ROWS = 200;
const same = (a: Rect, b: Rect) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
const within = (outer: Rect, r: Rect) =>
  r.x >= outer.x - 1.5 && r.y >= outer.y - 1.5 && r.x + r.width <= outer.x + outer.width + 1.5 && r.y + r.height <= outer.y + outer.height + 1.5;
const around = (list: Rect[]): Rect => {
  const x = Math.min(...list.map((r) => r.x));
  const y = Math.min(...list.map((r) => r.y));
  return { x, y, width: Math.max(...list.map((r) => r.x + r.width)) - x, height: Math.max(...list.map((r) => r.y + r.height)) - y };
};
const px = (n: number) => `${Math.round(n)}px`;

function partOf(child: LayoutItem['children'][number], anchors: Anchor[], contents: Rect[]): Part | undefined {
  const own = anchors.find((a) => a.exact && same(a.design, child.box));
  if (own) return { name: called(child), design: own.design, site: own.site, exact: true, left: true };
  const inside = anchors.filter((a) => within(child.box, a.design));
  // With a text or picture in it not found, where it ends on the page is unknown.
  if (!inside.length || contents.some((c) => within(child.box, c) && !inside.some((a) => same(a.design, c)))) return;
  const first = inside.reduce((a, b) => (b.design.x < a.design.x ? b : a));
  return {
    name: called(child), design: around(inside.map((a) => a.design)), site: around(inside.map((a) => a.site)),
    exact: false, left: first.exact || first.align === 'left',
  };
}

/** `contents` are all the texts and pictures of the design. */
export function checkLayouts(layouts: LayoutItem[], anchors: Anchor[], contents: Rect[], tolerance: { spacing: number }, spaces: PageSpace[] = []): Row[] {
  const rows = new Map<string, Row>();
  for (const layout of layouts) {
    const across = layout.direction === 'row';
    const parts = layout.children.map((child) => partOf(child, anchors, contents));
    const layer = { id: layout.id, name: layout.node };
    const where = { section: layout.section };
    const add = (row: Row) => {
      // Nested frames often describe the same gap twice.
      const key = [row.property, row.design?.x, row.design?.y, row.expected].join('|');
      if (rows.size < MAX_ROWS && !rows.has(key)) rows.set(key, row);
    };

    // ---- gaps and direction, between neighbours that were both found
    for (let i = 1; i < parts.length; i++) {
      const [a, b] = [parts[i - 1], parts[i]];
      if (!a || !b || layout.wraps) continue;
      const element = `${a.name} → ${b.name}`;
      const beside = (r: 'design' | 'site') => b[r].x >= a[r].x + a[r].width - 2;
      const below = (r: 'design' | 'site') => b[r].y >= a[r].y + a[r].height - 2;
      const follows = across ? beside : below;
      if (!follows('design')) continue; // overlapping or reversed in the design: nothing to compare
      const design = around([a.design, b.design]);
      const site = around([a.site, b.site]);
      if (!follows('site')) {
        // Overlapping parts more likely mean a text was matched elsewhere, so only a clear change counts.
        if ((across ? below : beside)('site')) {
          add({
            ...where, element, design, site, area: 'alignment', property: 'Layout direction', expected: across ? 'Side by side' : 'One below the other',
            actual: across ? 'One below the other' : 'Side by side', ok: false, layer,
            reason: `Figma places these ${across ? 'side by side' : 'one below the other'} (layer “${layout.node}”). On the site they are ${across ? 'one below the other' : 'side by side'}.`,
          });
        }
        continue;
      }
      add({
        ...where, element: layout.node, design, site, area: 'alignment', property: 'Layout direction', layer,
        expected: across ? 'Side by side' : 'One below the other', actual: across ? 'Side by side' : 'One below the other', ok: true,
      });
      // Sideways, text does not say where its layer ends; up and down its lines do.
      if (across && !(a.exact && b.exact)) continue;
      const gap = (r: 'design' | 'site') => (across ? b[r].x - a[r].x - a[r].width : b[r].y - a[r].y - a[r].height);
      // A measured space smaller than the JSON gives means the parts overlap or were matched elsewhere.
      if (gap('design') < layout.gap - 1) continue;
      // Larger: part of the space is inside the items (their padding, or room around their content).
      // Sites build the same space from other margins and paddings, so the whole is what is compared.
      const inner = Math.round(gap('design') - layout.gap);
      const total = inner > 1 ? gap('design') : layout.gap;
      const difference = Math.round(gap('site') - total);
      const from = across ? 'from the left' : 'from the top';
      const edges = (r: 'design' | 'site') =>
        [across ? a[r].x + a[r].width : a[r].y + a[r].height, across ? b[r].x : b[r].y].map(px) as [string, string];
      const [ends, starts] = edges('design');
      const [siteEnds, siteStarts] = edges('site');
      add({
        ...where, element, design, site, area: 'spacing', property: 'Gap between items', expected: px(total), actual: px(gap('site')),
        ok: Math.abs(difference) <= tolerance.spacing, layer,
        gap: { axis: across ? 'x' : 'y', design: [a.design, b.design], site: [a.site, b.site] },
        reason: `Figma puts ${px(total)} between these two${inner > 1 ? `: ${px(layout.gap)} is the spacing of layer “${layout.node}” and ${px(inner)} is space inside the items themselves (their padding or the room around their content). The site may split it differently, so the total is what is compared` : ` (layer “${layout.node}” spaces its items that far apart)`}. In Figma ${a.name} ends at ${ends} and ${b.name} starts at ${starts} ${from}. On the site they end at ${siteEnds} and start at ${siteStarts}, leaving ${px(gap('site'))}${difference ? `: ${px(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'}` : ''}.${across ? '' : ` ${describeSplit(splitSpace(a.site, b.site, spaces), gap('site'))}`}`.trim(),
      });
    }

    // ---- padding, inside a container that was itself found
    const own = anchors.find((a) => a.exact && same(a.design, layout.box));
    const found = parts.filter((p): p is Part => Boolean(p));
    if (!own || !found.length) continue;
    const all = found.length === parts.length;
    const first = parts[0];
    const inner = (r: 'design' | 'site') => around(found.map((p) => p[r]));
    const sides: [side: keyof LayoutItem['padding'], measurable: boolean, inset: (r: 'design' | 'site') => number][] = [
      ['top', Boolean(first) && (!across || all), (r) => inner(r).y - own[r].y],
      ['left', Boolean(first) && found.every((p) => p.left), (r) => inner(r).x - own[r].x],
      ['bottom', all && found.every((p) => p.exact), (r) => own[r].y + own[r].height - inner(r).y - inner(r).height],
      ['right', all && found.every((p) => p.exact), (r) => own[r].x + own[r].width - inner(r).x - inner(r).width],
    ];
    for (const [side, measurable, inset] of sides) {
      const written = layout.padding[side];
      if (!measurable || !written || Math.abs(inset('design') - written) > 1) continue;
      const difference = Math.round(inset('site') - written);
      /** The space between the container's edge and what is inside it. */
      const space = (r: 'design' | 'site'): [Rect, Rect] => {
        const o = own[r];
        const edge = {
          top: { x: o.x, y: o.y, width: o.width, height: 0 }, bottom: { x: o.x, y: o.y + o.height, width: o.width, height: 0 },
          left: { x: o.x, y: o.y, width: 0, height: o.height }, right: { x: o.x + o.width, y: o.y, width: 0, height: o.height },
        }[side];
        return side === 'top' || side === 'left' ? [edge, inner(r)] : [inner(r), edge];
      };
      add({
        ...where, element: layout.node, design: layout.box, site: own.site, area: 'spacing', property: `Padding ${side}`,
        expected: px(written), actual: px(inset('site')), ok: Math.abs(difference) <= tolerance.spacing, layer,
        gap: { axis: side === 'top' || side === 'bottom' ? 'y' : 'x', design: space('design'), site: space('site') },
        reason: `Figma gives layer “${layout.node}” ${px(written)} of space inside its ${side} edge. On the site there is ${px(inset('site'))}${difference ? `: ${px(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'}` : ''}.`,
      });
    }
  }
  return [...rows.values()];
}
