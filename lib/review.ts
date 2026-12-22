/**
 * Review of differences from the Figma design. Figma is the baseline; a person looks at what differs on a
 * screen and approves it (it is known and accepted) or rejects it (it must be fixed). The decisions are kept
 * in one file that is committed, so a pull request shows them and CI can read them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type Decision = 'approved' | 'rejected';
export type ReviewEntry = {
  decision: Decision;
  /** The differences that were looked at, as kinds ("Colour|Heading colour differs"), with numbers left out. */
  findings: string[];
  at: string;
  by?: string;
  note?: string;
  /** What CI needs to check this screen again. */
  page: string;
  device: string;
  export: string;
  frame: string;
  url: string;
  width: number;
};
export type ReviewFile = { screens: Record<string, ReviewEntry> };
/** clean: nothing differs. approved/rejected: decided. pending: differences nobody has looked at. changed: new differences since it was approved. */
export type ReviewState = 'clean' | 'approved' | 'rejected' | 'pending' | 'changed';

export const screenKey = (page: string, device: string) => `${page}|${device}`;

/** The kinds of difference on a screen. Amounts are left out, so a pixel more or less is the same difference. */
export function kindsOf(findings: { area: string; title: string }[], verdict: string): string[] {
  if (verdict === 'passed') return [];
  const kinds = findings.map((f) => `${f.area}|${f.title.replace(/\d+(\.\d+)?/g, '#')}`);
  return [...new Set(kinds.length ? kinds : ['pixels'])].sort();
}

/** Where a screen stands. Approval holds while every difference now is one that was approved. */
export function stateOf(entry: ReviewEntry | undefined, current: string[]): ReviewState {
  if (!current.length) return 'clean';
  if (!entry) return 'pending';
  const known = new Set(entry.findings);
  const same = current.every((kind) => known.has(kind));
  if (entry.decision === 'rejected') return same ? 'rejected' : 'pending';
  return same ? 'approved' : 'changed';
}

export function readReviews(file: string): ReviewFile {
  if (!existsSync(file)) return { screens: {} };
  try {
    const found = JSON.parse(readFileSync(file, 'utf8')) as Partial<ReviewFile>;
    return { screens: found && typeof found.screens === 'object' && found.screens ? found.screens : {} };
  } catch {
    throw new Error(`${file} is not valid JSON. Fix it or delete it`);
  }
}

export function writeReviews(file: string, reviews: ReviewFile) {
  mkdirSync(path.dirname(file), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(reviews.screens).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(file, `${JSON.stringify({ screens: sorted }, null, 2)}\n`);
}
