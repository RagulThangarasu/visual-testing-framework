/**
 * What the Prod page says about itself, in the shape a Figma design is read into, so the Stage
 * page can be held to it with the same checks: words, images, fonts, colours and where they sit.
 */
import { emptySpec, hex, type Spec, type Swatch } from './baseline.ts';
import type { PageSnapshot } from './inspect.ts';

/**
 * Two pages may break the same sentence at other places, or not at all: its lines are put back
 * together, so only other words count as other words.
 */
export function joinLines(page: PageSnapshot): PageSnapshot {
  const texts: PageSnapshot['texts'] = [];
  const whole = new Map<number, PageSnapshot['texts'][number]>();
  for (const text of page.texts) {
    const first = text.sentence === undefined ? undefined : whole.get(text.sentence);
    if (first) {
      first.text += ` ${text.text}`;
      continue;
    }
    const own = { ...text };
    if (own.sentence !== undefined) whole.set(own.sentence, Object.assign(own, { positioned: true }));
    texts.push(own);
  }
  return { ...page, texts };
}

/** A bar or a plus between links is drawing, not wording. */
const worded = (text: string) => /[\p{L}\p{N}]/u.test(text);
/** Texts of the page nobody sees without doing something, so they are not held against the other page. */
export const unseenTexts = (page: PageSnapshot) => page.texts.filter((t) => t.unseen && worded(t.text)).length;

export function specFromPage(read: PageSnapshot, size: Spec['size']): Spec {
  const page = joinLines(read);
  const spec = emptySpec(size);
  spec.live = true;
  spec.sections = page.blocks ?? [];
  const component = (item: { block?: number }) => spec.sections![item.block ?? -1]?.name ?? 'Outside the components';
  const inOrder = page.texts.filter((t) => !t.unseen && worded(t.text)).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  spec.texts = inOrder.map((found, i) => ({
    id: `prod-text-${i}`, node: found.text.slice(0, 60), section: component(found), text: found.text, box: found.box, positioned: found.positioned, style: found.style,
  }));
  spec.images = page.images
    .filter((image) => !image.broken)
    .map((image, i) => ({ id: `prod-image-${i}`, node: image.words?.slice(0, 60) || image.label, section: component(image), box: image.box }));
  spec.fonts = [...new Set(page.texts.flatMap((t) => t.style.fontFamily ?? []))];
  const palette = new Map<string, Swatch>();
  for (const { color, count } of page.colors) palette.set(hex(color), { color, uses: count, artwork: false });
  spec.palette = [...palette.values()];
  spec.colors = [...palette.keys()];
  return spec;
}

/** Findings are worded for a Figma design; here the reference is the Prod page. */
export function sayProd<T>(value: T, key = ''): T {
  if (value === 'In Figma') return 'On Prod' as T;
  if (value === 'Not in Figma') return 'Not on Prod' as T;
  // What was read from the two pages is left as it is.
  if (typeof value === 'string') return (['element', 'expected', 'actual', 'text'].includes(key) ? value : value.replace(/\bFigma\b/g, 'Prod').replace(/\(approved\)/g, '(as on Prod)').replace(/^Approved (element|states|animations)$/, 'On Prod: $1')) as T;
  if (Array.isArray(value)) return value.map((item) => sayProd(item, key)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sayProd(v, k)])) as T;
  return value;
}
