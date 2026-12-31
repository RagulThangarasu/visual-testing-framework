/** Looking at some components of a design, and at nothing else on the page. */
import type { Rect, Spec } from './baseline.ts';

const inside = (outer: Rect, r: Rect) =>
  r.x >= outer.x - 1 && r.y >= outer.y - 1 && r.x + r.width <= outer.x + outer.width + 1 && r.y + r.height <= outer.y + outer.height + 1;

/** Whether a place in the design belongs to one of the named components. */
export function holder(spec: Spec, names: string[]) {
  const boxes = spec.components.filter((c) => names.includes(c.name)).map((c) => c.box);
  return (box: Rect) => boxes.some((b) => inside(b, box));
}

/** The design with only what is in the named components, theirs and those placed inside them. */
export function componentsOnly(spec: Spec, names: string[]): Spec {
  const held = holder(spec, names);
  const here = <T extends { box: Rect }>(items: T[]) => items.filter((i) => held(i.box));
  const [texts, boxes, looks] = [here(spec.texts), here(spec.boxes), here(spec.looks)];
  return { ...spec, texts, boxes, looks, images: here(spec.images), components: here(spec.components), layouts: here(spec.layouts), shapes: spec.shapes.filter(held), interactions: [], fonts: [], colors: [], palette: [] };
}
