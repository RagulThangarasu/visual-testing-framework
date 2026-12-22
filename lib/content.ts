/**
 * Pixel areas that differ only because the content changed the height of a block: the same words,
 * fonts and colours, but the text wraps onto another line, so the block and everything in it moves.
 * They are real differences in the picture, but not mistakes in the page, so they are told apart.
 */
import type { Rect } from './baseline.ts';
import type { Row } from './checks.ts';
import type { Region } from './design.ts';

/** A line of text, in CSS pixels: a change in height smaller than this is rounding, not wrapping. */
const LINE = 6;
/** What would make a difference in a picture a real mistake. */
const REAL = ['content', 'image', 'color', 'typography', 'effect'];

const overlaps = (a: Rect, b: Rect) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / (Math.min(a.width * a.height, b.width * b.height) || 1) : 0;
};

export type ContentDriven = { note: string; grew: number };

/** For each area (in picture pixels), whether the content explains it. */
export function contentDriven(regions: Region[], rows: Row[], scale: number): (ContentDriven | undefined)[] {
  return regions.map((region) => {
    const area: Rect = { x: region.x / scale, y: region.y / scale, width: region.width / scale, height: region.height / scale };
    const inside = (r: Row) => Boolean(r.design && overlaps(area, r.design) >= 0.5);
    // Wording, fonts, colours or pictures that are wrong here make it a real difference.
    if (rows.some((r) => !r.ok && REAL.includes(r.area) && inside(r))) return undefined;
    // Words that are on both sides, set in a block of a different height.
    const taller = rows
      .filter((r) => r.area === 'content' && r.ok && r.property === 'Text' && r.design && r.site && inside(r))
      .map((r) => r.site!.height - r.design!.height)
      .filter((d) => Math.abs(d) >= LINE);
    const padded = rows.some((r) => r.ok && r.property === 'Padding (height follows content)' && inside(r));
    if (!taller.length && !padded) return undefined;
    const grew = taller.length ? taller.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)) : 0;
    return {
      grew: Math.round(grew),
      note: grew
        ? `Content-driven: the same text wraps differently here (${Math.abs(Math.round(grew))}px ${grew > 0 ? 'taller' : 'shorter'} on the site), so the block and what is under it move. Wording, fonts and colours match.`
        : 'Content-driven: the block’s height follows its content and its padding matches. Wording, fonts and colours match.',
    };
  });
}
