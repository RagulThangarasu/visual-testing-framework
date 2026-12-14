/**
 * Checks a stage page against an export folder, for use in scripts and CI.
 *
 *   npm run validate -- "exports/Home" https://stage.example.com
 *   npm run validate -- "exports/Website" https://stage.example.com --frame "Pricing"
 *
 * The folder needs its design picture. Writes the report and images to results/.
 * Exits with 1 when the check fails, 2 when it cannot run.
 */
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ALL_AREAS, AREAS, LEVELS, PRESETS, type Area, type Level } from '../lib/areas.ts';
import { capturePlan } from '../lib/design.ts';
import { InputError } from '../lib/errors.ts';
import { validateSite } from '../lib/validate-site.ts';
import { createExportStore } from '../server/exports.ts';
import { businessReport, renderReport, valuesCsv } from '../server/report.ts';
import { siteAddress } from '../server/service.ts';

const { values, positionals } = parseArgs({
  options: {
    frame: { type: 'string' },
    level: { type: 'string', default: 'standard' },
    check: { type: 'string', default: 'all' },
    'keep-popups': { type: 'boolean', default: false },
    hide: { type: 'string', multiple: true, default: [] },
  },
  allowPositionals: true,
});
const [folder, address] = positionals;
if (!folder || !address) {
  console.error('Usage: npm run validate -- <export folder> <stage address> [--frame "name"]');
  process.exit(2);
}

try {
  const level = values.level as Level;
  if (!Object.hasOwn(LEVELS, level)) throw new InputError('--level must be standard or strict');
  const areas = Object.hasOwn(PRESETS, values.check)
    ? PRESETS[values.check as keyof typeof PRESETS]
    : (values.check.split(',').map((a) => a.trim()) as Area[]);
  if (!areas.every((a) => ALL_AREAS.includes(a))) {
    throw new InputError(`--check must be all, design, content, or a list of: ${ALL_AREAS.join(', ')}`);
  }
  const target = path.resolve(folder);
  const store = createExportStore(path.dirname(target));
  const id = path.basename(target);
  const { frames } = store.summary(id);
  const frameLabel = (f: (typeof frames)[number]) => (f.page ? `${f.page}/${f.name}` : f.name);
  const chosen = values.frame ? frames.find((f) => [frameLabel(f), f.name, f.id].includes(values.frame!)) : frames[0];
  if (!chosen) throw new InputError(`No frame "${values.frame}". Available: ${frames.map(frameLabel).join(', ')}`);
  if (!values.frame && frames.length > 1) console.log(`Checking "${chosen.name}". Choose another with --frame.`);

  const { frame, spec, design } = store.load(id, chosen.id);
  if (!design) throw new InputError(`"${frame.name}" has no design picture. Upload it in the web app, or save it as design.png`);
  const url = siteAddress(address);
  const browser = await chromium.launch();
  const check = validateSite(browser, design, spec, {
    url,
    scale: frame.design!.scale,
    ...capturePlan(spec.size, 1),
    level,
    areas,
    hidePopups: !values['keep-popups'],
    hide: values.hide,
  });
  const outcome = await check.catch(async (error) => {
    await browser.close();
    throw error;
  });

  const { verdict, result, checks, warnings, stage, diff } = outcome;
  await mkdir('results', { recursive: true });
  await writeFile('results/report.json', JSON.stringify({ url, frame: frame.name, result, checks, warnings }, null, 2));
  const report = businessReport({
    url, checkedAt: new Date().toISOString(), design: { exportName: id, frameName: frame.name }, verdict, checks: checks!,
    warnings, designPng: design, stagePng: stage, scale: frame.design!.scale,
  });
  try {
    await writeFile('results/report.html', report);
    await writeFile('results/report.pdf', await renderReport(browser, report, 'pdf'));
    await writeFile('results/summary.png', await renderReport(browser, report, 'image'));
  } finally {
    await browser.close();
  }
  await writeFile('results/values.csv', valuesCsv(checks!.rows, checks!.extras));
  await writeFile('results/design.png', design);
  await writeFile('results/stage.png', stage);
  await writeFile('results/differences.png', diff);

  const label = { passed: 'PASSED', review: 'NEEDS REVIEW', failed: 'FAILED' }[verdict];
  console.log(`\n${label}  ${frame.name} vs ${url}`);
  for (const area of ALL_AREAS) {
    const { checked, failed } = checks!.summary[area];
    if (checked) console.log(`  ${AREAS[area].padEnd(20)} ${checked - failed}/${checked} match`);
  }
  console.log(`  ${checks!.counts.must} must fix, ${checks!.counts.should} should fix, ${checks!.counts.minor} minor`);
  for (const finding of checks!.findings.slice(0, 30)) {
    const detail = finding.detail ?? (finding.expected ? `design: ${finding.expected}${finding.actual ? `, site: ${finding.actual}` : ''}` : '');
    console.log(`  - [${finding.priority}] ${finding.title}${detail ? ` (${detail})` : ''}`);
  }
  if (checks!.findings.length > 30) console.log(`  …and ${checks!.findings.length - 30} more`);
  warnings.forEach((w) => console.log(`  ! ${w}`));
  console.log('\nReports in results/: report.pdf, summary.png, report.html, values.csv, report.json');
  process.exitCode = verdict === 'failed' ? 1 : 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
