/**
 * Where each part of the design is on the page, so that a text is only compared with the page's text in
 * the same part: a part that is not on the site is one finding, not a list of wrong values taken from
 * the parts around it, and a part the site has that Figma does not is shown as one, too.
 */
import type { Rect } from './baseline.ts';

export type DesignSection = { name: string; box: Rect };
/** A part of the design, and the height it takes on the page, when it is there. */
export type PlacedSection = DesignSection & { site?: { top: number; bottom: number }; found: 'by text' | 'between' | 'beside' | 'missing' };

/** How far a part's edge may be from where its texts put it, for a text near the edge to still be in it. */
export const SECTION_MARGIN = 40;
/** Texts this far apart down the page, with nothing between them, are in different blocks. */
const BLOCK_GAP = 150;

const middle = (r: Rect) => r.y + r.height / 2;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * Places each part of the design on the page by the texts found there by their own words. A part none of
 * whose texts were found sits between the parts around it, if the page has room and something there; if
 * not, it is not on the site.
 */
export function placeSections(
  sections: DesignSection[],
  designTexts: { section: string; box: Rect }[],
  found: { section: string; design: Rect; site: Rect }[],
  pageTexts: { box: Rect }[],
): PlacedSection[] {
  const inside = (section: DesignSection, box: Rect) => middle(box) >= section.box.y - 1 && middle(box) <= section.box.y + section.box.height + 1;
  const worded = sections.map((section) => designTexts.some((t) => t.section === section.name && inside(section, t.box)));
  const placed: PlacedSection[] = sections.map((section) => {
    const own = found.filter((f) => f.section === section.name && inside(section, f.design));
    if (!own.length) return { ...section, found: 'missing' };
    // One text paired far from the others is a mistake, not where the part went.
    const usual = median(own.map((f) => f.site.y - f.design.y));
    const kept = own.filter((f) => Math.abs(f.site.y - f.design.y - usual) <= 300);
    const first = kept.reduce((a, b) => (a.design.y <= b.design.y ? a : b));
    const last = kept.reduce((a, b) => (a.design.y + a.design.height >= b.design.y + b.design.height ? a : b));
    const top = Math.max(0, section.box.y + first.site.y - first.design.y);
    const bottom = section.box.y + section.box.height + last.site.y - last.design.y;
    return { ...section, site: { top, bottom: Math.max(bottom, top + 1) }, found: 'by text' };
  });
  // A part with no text of its own, such as artwork behind a banner, cannot be looked for by its words:
  // it moves with the part it lies over, or the nearest one, and is never called missing.
  const textless = placed.filter((_, i) => !worded[i]);
  for (const p of textless) {
    const overlapOf = (o: PlacedSection) => Math.min(p.box.y + p.box.height, o.box.y + o.box.height) - Math.max(p.box.y, o.box.y);
    const gapOf = (o: PlacedSection) => Math.abs(middle(o.box) - middle(p.box));
    const host = placed.filter((o) => o.site && worded[placed.indexOf(o)]).sort((a, b) => overlapOf(b) - overlapOf(a) || gapOf(a) - gapOf(b))[0];
    const dy = host?.site ? host.site.top - host.box.y : 0;
    Object.assign(p, { site: { top: p.box.y + dy, bottom: p.box.y + p.box.height + dy }, found: 'beside' });
  }
  // Parts not found by text, in runs between two that were: the room between those is theirs to share.
  for (let i = 0; i < placed.length; i++) {
    if (placed[i].found !== 'missing') continue;
    let j = i;
    while (j < placed.length && placed[j].found === 'missing') j++;
    const before = placed.slice(0, i).reverse().find((p) => p.site);
    const after = placed.slice(j).find((p) => p.site);
    const from = before?.site?.bottom ?? 0;
    const to = after?.site?.top ?? Math.max(from, ...pageTexts.map((t) => t.box.y + t.box.height));
    const run = placed.slice(i, j);
    const designed = run.reduce((sum, p) => sum + p.box.height, 0) || 1;
    const room = to - from;
    // Something on the page in that room, and room enough for the parts, says they are there.
    // What belongs to a part found elsewhere, out of its order, is not theirs.
    const taken = (y: number) => placed.some((p) => p.found === 'by text' && y >= p.site!.top && y <= p.site!.bottom);
    const content = pageTexts.some((t) => middle(t.box) > from && middle(t.box) < to && !taken(middle(t.box)));
    if (content && room >= Math.max(40, designed * 0.3)) {
      let at = from;
      for (const p of run) {
        const share = (room * p.box.height) / designed;
        p.site = { top: at, bottom: at + share };
        p.found = 'between';
        at += share;
      }
    }
    i = j - 1;
  }
  return placed;
}

/**
 * The parts that stand in another order on the page than in the design: all but the longest run
 * that kept its order, so one part moved up is one finding, not one for every part it passed.
 */
export function outOfOrder(placed: PlacedSection[]): PlacedSection[] {
  const parts = placed.filter((p) => p.site && p.found === 'by text');
  const best = parts.map(() => 1);
  const from = parts.map(() => -1);
  parts.forEach((p, i) => {
    for (let j = 0; j < i; j++) {
      if (parts[j].site!.top <= p.site!.top + 20 && best[j] + 1 > best[i]) [best[i], from[i]] = [best[j] + 1, j];
    }
  });
  const kept = new Set<PlacedSection>();
  for (let i = best.indexOf(Math.max(0, ...best)); i >= 0; i = from[i]) kept.add(parts[i]);
  return parts.filter((p) => !kept.has(p));
}

/** Whether a page box lies in the part of the page a section takes. */
export const inSection = (section: PlacedSection | undefined, box: Rect) =>
  !section || (section.site !== undefined && middle(box) >= section.site.top - SECTION_MARGIN && middle(box) <= section.site.bottom + SECTION_MARGIN);

/**
 * Blocks of page text that no part of the design covers and that nothing in the design was paired with:
 * a section the site has and Figma does not. Only between the first and last parts placed, so a design of
 * one screen says nothing about the rest of a long page.
 */
export function extraBlocks(
  placed: PlacedSection[],
  pageTexts: { text: string; box: Rect; style: { fontSize?: number } }[],
  used: Set<number>,
): { box: Rect; texts: string[]; heading: string }[] {
  const bands = placed.flatMap((p) => (p.site ? [p.site] : []));
  if (!bands.length) return [];
  const start = Math.min(...bands.map((b) => b.top));
  const end = Math.max(...bands.map((b) => b.bottom));
  const loose = pageTexts
    .map((t, p) => ({ t, p }))
    .filter(({ t, p }) => !used.has(p) && middle(t.box) > start && middle(t.box) < end && !bands.some((b) => middle(t.box) >= b.top - SECTION_MARGIN && middle(t.box) <= b.bottom + SECTION_MARGIN))
    .sort((a, b) => a.t.box.y - b.t.box.y);
  const blocks: (typeof loose)[] = [];
  for (const item of loose) {
    const last = blocks.at(-1);
    const bottom = last && Math.max(...last.map((l) => l.t.box.y + l.t.box.height));
    if (last && bottom !== undefined && item.t.box.y - bottom <= BLOCK_GAP) last.push(item);
    else blocks.push([item]);
  }
  return blocks
    .filter((block) => {
      const tall = Math.max(...block.map((b) => b.t.box.y + b.t.box.height)) - Math.min(...block.map((b) => b.t.box.y));
      // A heading, or a few lines of text, make a section; a stray label does not.
      return tall >= 60 && (block.length >= 3 || block.some((b) => (b.t.style.fontSize ?? 0) >= 20));
    })
    .map((block) => {
      const x = Math.min(...block.map((b) => b.t.box.x));
      const y = Math.min(...block.map((b) => b.t.box.y));
      const right = Math.max(...block.map((b) => b.t.box.x + b.t.box.width));
      const bottom = Math.max(...block.map((b) => b.t.box.y + b.t.box.height));
      const heading = block.reduce((a, b) => ((b.t.style.fontSize ?? 0) > (a.t.style.fontSize ?? 0) ? b : a)).t.text;
      return { box: { x, y, width: right - x, height: bottom - y }, texts: block.map((b) => b.t.text), heading };
    });
}
