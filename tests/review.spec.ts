/** Decisions on differences from Figma: which differences count as the ones that were approved. */
import { expect, test } from '@playwright/test';
import { kindsOf, stateOf, type ReviewEntry } from '../lib/review.ts';

const entry = (decision: ReviewEntry['decision'], findings: string[]): ReviewEntry => ({
  decision, findings, at: '2026-01-01', page: 'Home', device: 'desktop', export: 'Home', frame: '1:1', url: 'https://example.com/', width: 1440,
});

test('amounts are left out, so a pixel more is the same difference', () => {
  const a = kindsOf([{ area: 'size', title: 'Button is 120px wide' }], 'failed');
  const b = kindsOf([{ area: 'size', title: 'Button is 121px wide' }], 'failed');
  expect(a).toEqual(b);
  expect(kindsOf([], 'passed')).toEqual([]);
  expect(kindsOf([], 'review')).toEqual(['pixels']);
});

test('a screen is approved while it only has differences that were approved', () => {
  const known = ['color|Heading colour', 'size|Button size'];
  expect(stateOf(undefined, [])).toBe('clean');
  expect(stateOf(undefined, known)).toBe('pending');
  expect(stateOf(entry('approved', known), known)).toBe('approved');
  expect(stateOf(entry('approved', known), [known[0]])).toBe('approved'); // one was fixed
  expect(stateOf(entry('approved', known), [...known, 'content|New text'])).toBe('changed');
  expect(stateOf(entry('rejected', known), known)).toBe('rejected');
  expect(stateOf(entry('rejected', known), [...known, 'content|New text'])).toBe('pending');
  expect(stateOf(entry('approved', known), [])).toBe('clean');
});
