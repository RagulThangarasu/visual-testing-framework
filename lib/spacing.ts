/**
 * Where the space between two stacked items on the page comes from: the padding and margin under the
 * first one, the gap a flex or grid parent puts between them, and the padding and margin above the second.
 * Figma writes one number; a site builds it from several, and which of them is off is what a developer needs.
 */
import type { Rect } from './baseline.ts';
import type { PageSpace } from './inspect.ts';

export type Split = { below: number; between: number; above: number; parts: string[]; total: number };

const px = (n: number) => `${Math.round(n * 10) / 10}px`;
/** Within a pixel or two of the same edge, as sub-pixel layout moves edges slightly. */
const EDGE = 1.5;
const alongSide = (a: Rect, b: Rect) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > Math.min(a.width, b.width) * 0.5;

/** `first` ends above where `second` starts. Undefined when nothing on the page explains the space. */
export function splitSpace(first: Rect, second: Rect, spaces: PageSpace[]): Split | undefined {
  const top = first.y + first.height;
  const bottom = second.y;
  if (bottom - top < 1) return;
  const parts: string[] = [];
  let [below, between, above] = [0, 0, 0];
  for (const s of spaces) {
    const end = s.box.y + s.box.height;
    // Around the first item: contains it and ends in the space after it.
    if (alongSide(first, s.box) && s.box.y <= first.y + EDGE && end >= top - EDGE && end <= bottom + EDGE) {
      if (s.paddingBottom) { below += s.paddingBottom; parts.push(`${px(s.paddingBottom)} padding below ${s.label}`); }
      if (s.marginBottom) { below += s.marginBottom; parts.push(`${px(s.marginBottom)} margin below ${s.label}`); }
    }
    // Around the second: contains it and starts in the space before it.
    if (alongSide(second, s.box) && end >= second.y + second.height - EDGE && s.box.y >= top - EDGE && s.box.y <= bottom + EDGE) {
      if (s.paddingTop) { above += s.paddingTop; parts.push(`${px(s.paddingTop)} padding above ${s.label}`); }
      if (s.marginTop) { above += s.marginTop; parts.push(`${px(s.marginTop)} margin above ${s.label}`); }
    }
    // A parent holding both, spacing its children.
    if (s.gap && s.box.y <= first.y + EDGE && end >= second.y + second.height - EDGE && alongSide(first, s.box) && alongSide(second, s.box)) {
      between = Math.max(between, s.gap);
      parts.push(`${px(s.gap)} gap set by ${s.label}`);
    }
  }
  const total = below + between + above;
  return total ? { below, between, above, parts: parts.slice(0, 6), total } : undefined;
}

/** A sentence for a report, or nothing when the parts do not account for the measured space. */
export function describeSplit(split: Split | undefined, measured: number): string {
  if (!split) return '';
  const accounted = Math.abs(split.total - measured) <= 3;
  const lead = `The site builds its ${px(measured)} from ${split.parts.join(', ')}`;
  return accounted ? `${lead}.` : `${lead}. That is ${px(split.total)} of the ${px(measured)}; margins that merge or content between them make up the rest.`;
}
