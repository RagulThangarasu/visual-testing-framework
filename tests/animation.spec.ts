/** What the design says about movement, read from Figma's JSON, and how it is held against the site. */
import { expect, test } from '@playwright/test';
import { readSpec } from '../lib/baseline.ts';
import { easingOf, sameDuration } from '../lib/effects.ts';
import { interactionsOf } from '../lib/looks.ts';

test('a timed step keeps its wait, its kind of transition and its curve', () => {
  const links = interactionsOf({
    id: '1:1', name: 'Slide', type: 'FRAME',
    interactions: [{ trigger: { type: 'AFTER_TIMEOUT', timeout: 3 }, actions: [{ destinationId: '1:2', transition: { type: 'SMART_ANIMATE', duration: 0.6, easing: { type: 'EASE_IN_AND_OUT' } } }] }],
  } as never);
  expect(links).toEqual([{ trigger: 'AFTER_TIMEOUT', destination: '1:2', duration: 600, easing: 'EASE_IN_AND_OUT', kind: 'SMART_ANIMATE', delay: 3000 }]);
});

test('an action Figma wrote as null is listed as unreadable, not dropped, and is no hover design', () => {
  const links = interactionsOf({ id: '1:1', name: 'Link', type: 'FRAME', interactions: [{ trigger: { type: 'ON_CLICK' }, actions: [null] }] } as never);
  expect(links).toEqual([{ trigger: 'ON_CLICK', unreadable: true }]);
  const frame = {
    id: '1:0', name: 'Page', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 200 },
    children: [{ id: '1:1', name: 'Button', type: 'INSTANCE', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 40 }, interactions: [{ trigger: { type: 'ON_HOVER' }, actions: [null] }] }],
  };
  const spec = readSpec({ id: '1:0', name: 'Page', document: frame } as never);
  expect(spec.interactions).toMatchObject([{ trigger: 'ON_HOVER', unreadable: true }]);
  expect(spec.components.every((c) => c.hoverLink === undefined)).toBe(true);
});

test('a transition is the same speed within a fifth of it, and never looser than 40ms for a short one', () => {
  expect(sameDuration(100, 200)).toBe(false); // was a match under a flat 100ms
  expect(sameDuration(200, 240)).toBe(true);
  expect(sameDuration(200, 260)).toBe(false);
  expect(sameDuration(1000, 1150)).toBe(true);
  expect(sameDuration(100, 0)).toBe(false);
  expect(sameDuration(0, 30)).toBe(true);
});

test('Figma and CSS name the same curves alike, and a curve neither side names is not compared', () => {
  const near = (a: number[] | undefined, b: number[] | undefined) => a!.every((v, i) => Math.abs(v - b![i]) < 0.01);
  expect(near(easingOf('EASE_IN_AND_OUT'), easingOf('ease-in-out'))).toBe(true);
  expect(near(easingOf('EASE_IN'), easingOf('cubic-bezier(0.42, 0, 1, 1)'))).toBe(true);
  expect(easingOf('LINEAR')).toEqual([0, 0, 1, 1]);
  expect(easingOf('CUSTOM_SPRING')).toBeUndefined();
  expect(easingOf('cubic-bezier(0.4, 0, 0.2, 1)')).toEqual([0.4, 0, 0.2, 1]);
  expect(easingOf('cubic-bezier(1, 2)')).toBeUndefined();
});
