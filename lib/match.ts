/** Small helpers for deciding which page element goes with which design layer. */
import type { Rect } from './baseline.ts';
import { deviceOf } from './pages.ts';

export const normalise = (text: string) =>
  text.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
export const key = (text: string) => normalise(text).toLowerCase();

export const distance = (a: Rect, b: Rect) => Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2);

/** Shared area as a part of the combined area, from 0 to 1. */
export function overlap(a: Rect, b: Rect) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
}

/** "__Inter_a1b2c3", "'Inter Variable'" and "Inter" are the same family. */
const family = (name: string) =>
  name.toLowerCase().replace(/^_+|_[0-9a-f]{6}$/g, '').replace(/variable|[\s"'_-]|var$/g, '');
export const sameFamily = (a: string, b: string) => family(a).startsWith(family(b)) || family(b).startsWith(family(a));

/** Whether things can be looked for by where they are: the same width, or at least the same kind of screen. */
export const placeable = (positional: boolean, screen: number, design: number) => positional || deviceOf(screen) === deviceOf(design);

const NEAR_TEXT = 300;
const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

/**
 * Where a design area is likely to be on a page whose content has moved, judged by
 * how far the texts in it, or else the nearest text, have moved. Something pushed
 * down by a taller header is then still found, and its colours can be compared.
 * How far it moved is reported separately, as spacing and alignment.
 */
export function follower(pairs: { design: Rect; site: Rect }[], fallback: (box: Rect) => Rect = (box) => box) {
  // Sideways, by whichever edge the text is aligned to; downwards, by its top.
  const shift = ({ design: d, site: s }: { design: Rect; site: Rect }) => ({
    dx: [s.x - d.x, s.x + s.width / 2 - d.x - d.width / 2, s.x + s.width - d.x - d.width].sort((a, b) => Math.abs(a) - Math.abs(b))[0],
    dy: s.y - d.y,
  });
  return (box: Rect): Rect => {
    const inside = pairs.filter(({ design: d }) => {
      const x = d.x + d.width / 2;
      const y = d.y + d.height / 2;
      return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
    });
    const near = inside.length ? inside : pairs.filter((p) => distance(p.design, box) <= NEAR_TEXT).sort((a, b) => distance(a.design, box) - distance(b.design, box)).slice(0, 1);
    // With no text nearby, where it is otherwise thought to be: as drawn, unless told better.
    if (!near.length) return fallback(box);
    const moves = near.map(shift);
    return { ...box, x: box.x + middle(moves.map((m) => m.dx)), y: box.y + middle(moves.map((m) => m.dy)) };
  };
}

/** The page text that goes with each design text, by the same words, nearest first. */
export function textPairs(design: { text: string; box: Rect; positioned: boolean }[], page: { text: string; box: Rect }[]) {
  return design.flatMap((wanted) => {
    if (!wanted.positioned) return [];
    const found = page.filter((t) => key(t.text) === key(wanted.text)).sort((a, b) => distance(wanted.box, a.box) - distance(wanted.box, b.box))[0];
    // The same words far away (a footer link named like a menu item) say nothing about this place.
    return found && Math.abs(found.box.y - wanted.box.y) <= 600 ? [{ design: wanted.box, site: found.box }] : [];
  });
}

/** How far apart two elements of about one size may be and still be taken for each other. */
const REACH = 150;

/** Of elements about the size of a design layer, the one nearest to where it should be. */
export function nearestAlike<T>(wanted: Rect, found: T[], boxOf: (item: T) => Rect): T | undefined {
  const alike = (a: number, b: number) => a / b >= 0.6 && a / b <= 1.7;
  return found
    .filter((item) => alike(boxOf(item).width, wanted.width) && alike(boxOf(item).height, wanted.height) && distance(wanted, boxOf(item)) <= REACH)
    .sort((a, b) => distance(wanted, boxOf(a)) - distance(wanted, boxOf(b)))[0];
}
