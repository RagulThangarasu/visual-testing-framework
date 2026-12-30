/**
 * States and animations a person has looked at and approved. Where Figma does not
 * say what a state should be, later checks compare the page with these.
 */
import type { Animation, Hovered } from './motion.ts';
import { STATE_NAMES, type StateName, type Style } from './looks.ts';

/** "pressed" is what most people call the active state. */
export const STATE_LABELS: Record<StateName, string> = { hover: 'Hover', pressed: 'Active', focus: 'Focus' };

export type ApprovedElement = {
  key: string;
  label: string;
  rest: Style;
  /** For each state that was tested: what changes, in words. Empty means nothing does. */
  changes: Partial<Record<StateName, string[]>>;
  styles: Partial<Record<StateName, Style>>;
  /** Milliseconds the hover takes. */
  duration?: number;
};
export type ApprovedAnimation = { key: string; label: string; name: string; duration: number; repeats: string; keyframes: string };
/** What a click did when it was approved. */
export type ApprovedClick = { key: string; label: string; result: string; changes: string[]; window?: { opened: boolean } };
/** Something a person looked at and said is not working as it should. */
export type Rejected = { key: string; label: string; kind: 'element' | 'click'; seen: string };
export type Approved = { /** Seen on another live page, built with other tags and class names: its elements are found by their words. */ live?: boolean; elements: ApprovedElement[]; animations: ApprovedAnimation[]; clicks?: ApprovedClick[]; rejected?: Rejected[] };

/** The parts of a click's outcome that stay the same from one visit to the next. */
export const clickText = (c: { result: string; changes: string[]; window?: { opened: boolean } }) =>
  [c.window ? (c.window.opened ? 'Opens a window' : 'No window opens')
    : c.result === 'nothing' ? 'Nothing happens' : c.result === 'blocked' ? 'Tries to send data or leave the page' : c.result === 'current' ? 'Already showing' : 'Reacts',
    ...c.changes.filter((change) => /aria-|open \(|address changed/.test(change))].join('; ');
/** What an element does in every state, in one line. */
export const elementText = (e: { changes: ApprovedElement['changes'] }) =>
  STATE_NAMES.filter((s) => e.changes[s]).map((s) => `${STATE_LABELS[s]}: ${e.changes[s]!.join(', ') || 'no change'}`).join('; ');

/** The tag and first class of a label such as “a.button “About us””. */
export const kindOf = (label: string) => label.split(' “')[0];
/** The same element: the same words, on the same kind of element. A menu link is not a button that reads alike. */
export const sameElement = (a: { key: string; label: string }, b: { key: string; label: string }) => a.key === b.key && kindOf(a.label) === kindOf(b.label);

/** The words of an element's key, which is its tag and its words. */
export const wordsOf = (key: string) => key.slice(key.indexOf('|') + 1).replace(/\s+/g, ' ').trim();
/** Each element of one live page with the one of the same words on another; every one is used once. */
export function pairByWords<A extends { key: string }, B extends { key: string }>(wanted: A[], found: B[]): Map<A, B> {
  const free = new Set(found);
  const pairs = new Map<A, B>();
  for (const same of [(a: A, b: B) => a.key === b.key, (a: A, b: B) => wordsOf(a.key) === wordsOf(b.key)]) {
    for (const a of wanted) {
      const b = pairs.has(a) || !wordsOf(a.key) ? undefined : [...free].find((other) => same(a, other));
      if (b) {
        pairs.set(a, b);
        free.delete(b);
      }
    }
  }
  return pairs;
}

/** What was seen of one element, state by state; untested states are left out. */
export function observed(element: Hovered): ApprovedElement {
  const states: Partial<Record<StateName, { changes: string[]; style: Style }>> = {
    hover: element.hoverTested ? { changes: element.changes, style: element.hover } : undefined,
    pressed: element.pressed,
    focus: element.focus,
  };
  const tested = STATE_NAMES.filter((state) => states[state]);
  return {
    key: element.key,
    label: element.label,
    rest: element.rest,
    changes: Object.fromEntries(tested.map((state) => [state, states[state]!.changes])),
    styles: Object.fromEntries(tested.map((state) => [state, states[state]!.style])),
    duration: element.hoverTested && element.changes.length ? element.duration : undefined,
  };
}

/** The same animation on the same kind of element. */
export const animationKey = (a: Pick<Animation, 'label' | 'name'>) => `${a.label.split(' “')[0]}|${a.name}`;
export const approvedAnimation = (a: Animation): ApprovedAnimation => ({
  key: animationKey(a), label: a.label, name: a.name, duration: a.duration, repeats: a.repeats, keyframes: a.keyframes,
});
export const animationText = (a: Omit<ApprovedAnimation, 'key' | 'label'>) =>
  [`“${a.name}”`, `${a.duration}ms`, a.repeats, a.keyframes].filter(Boolean).join(', ');
