/**
 * Checks every screen that was reviewed in the app against its Figma design, for pull requests.
 *
 *   npm run review -- check   --base-url https://preview.example.com
 *   npm run review -- approve --base-url https://preview.example.com [--screen "Homepage|desktop"]
 *   npm run review -- reject  --base-url … [--screen …]
 *
 * Figma is the baseline. `check` fails (exit 1) when a screen differs and the difference was not approved, was
 * rejected, or has new differences since it was approved. `approve` and `reject` record what the screens show now.
 * Reads references/approvals.json and the designs in references/designs/. Writes results/review.md.
 */
import { chromium } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ALL_AREAS } from '../lib/areas.ts';
import { capturePlan } from '../lib/design.ts';
import { kindsOf, readReviews, stateOf, writeReviews, type ReviewState } from '../lib/review.ts';
import { validateSite } from '../lib/validate-site.ts';
import { createExportStore } from '../server/exports.ts';
import { siteAddress } from '../server/service.ts';

const { values, positionals } = parseArgs({
  options: {
    'base-url': { type: 'string' },
    screen: { type: 'string', multiple: true, default: [] },
    references: { type: 'string', default: 'references' },
    by: { type: 'string' },
    note: { type: 'string' },
  },
  allowPositionals: true,
});
const mode = positionals[0] ?? 'check';
if (!['check', 'approve', 'reject'].includes(mode)) {
  console.error('Usage: npm run review -- check|approve|reject [--base-url <address>] [--screen "Page|device"]');
  process.exit(2);
}

/** The reviewed address, on the address CI was given: only the host changes, the page stays. */
const addressOf = (saved: string) => {
  if (!values['base-url']) return saved;
  const base = new URL(siteAddress(values['base-url']));
  const old = new URL(siteAddress(saved));
  return new URL(`${old.pathname}${old.search}`, base).href;
};

const file = path.join(values.references, 'approvals.json');
const reviews = readReviews(file);
const chosen = Object.entries(reviews.screens).filter(([key]) => !values.screen.length || values.screen.includes(key));
if (!chosen.length) {
  console.log(`No reviewed screens in ${file}. Approve or reject a screen in the app first.`);
  process.exit(0);
}

const store = createExportStore(path.join(values.references, 'designs'));
const browser = await chromium.launch();
const lines: string[] = [];
let blocked = 0;
const sign: Record<ReviewState, string> = { clean: '✅', approved: '✅', rejected: '❌', pending: '⚠️', changed: '⚠️' };
const words: Record<ReviewState, string> = {
  clean: 'matches the design', approved: 'differences approved', rejected: 'differences rejected: fix them',
  pending: 'differs from the design: approve or reject', changed: 'new differences since it was approved',
};
try {
  for (const [key, entry] of chosen) {
    if (!existsSync(path.join(values.references, 'designs', entry.export))) {
      lines.push(`| ❌ | ${key} | design ${entry.export} is not in references/designs/ |`);
      blocked++;
      continue;
    }
    try {
      const { frame, spec, design } = store.load(entry.export, entry.frame);
      if (!design) throw new Error('the design has no picture');
      const outcome = await validateSite(browser, design, spec, {
        url: addressOf(entry.url), scale: frame.design!.scale, ...capturePlan(spec.size, 1),
        level: 'standard', areas: ALL_AREAS, hidePopups: true, hide: [],
      });
      const kinds = kindsOf(outcome.checks?.findings ?? [], outcome.verdict);
      if (mode === 'check') {
        const state = stateOf(entry, kinds);
        if (state !== 'clean' && state !== 'approved') blocked++;
        const detail = kinds.length && state !== 'approved' ? `<br>${kinds.slice(0, 5).map((k) => k.split('|')[1]).join('<br>')}` : '';
        lines.push(`| ${sign[state]} | ${key} | ${words[state]}${detail} |`);
      } else if (!kinds.length) {
        lines.push(`| ✅ | ${key} | matches the design, nothing to ${mode} |`);
      } else {
        reviews.screens[key] = { ...entry, decision: mode === 'approve' ? 'approved' : 'rejected', findings: kinds, at: new Date().toISOString(), by: values.by, note: values.note };
        lines.push(`| ${mode === 'approve' ? '✅' : '❌'} | ${key} | ${mode}d ${kinds.length} kind(s) of difference |`);
      }
    } catch (error) {
      blocked++;
      lines.push(`| ❌ | ${key} | could not be checked: ${(error as Error).message.split('\n')[0]} |`);
    }
  }
} finally {
  await browser.close();
}
if (mode !== 'check') writeReviews(file, reviews);

const title = mode === 'check' ? (blocked ? `${blocked} screen(s) need a decision` : 'All screens match Figma or are approved') : `Screens ${mode}d`;
const body = `### Visual Compare: ${title}\n\n| | Screen | Status |\n|---|---|---|\n${lines.join('\n')}\n${
  mode === 'check' && blocked ? '\nComment `/approve` to accept these differences, or `/reject` to keep them as failures. Everything else is fixed in the design or the site.\n' : ''
}`;
mkdirSync('results', { recursive: true });
writeFileSync('results/review.md', body);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
console.log(body);
process.exitCode = mode === 'check' && blocked ? 1 : 0;
