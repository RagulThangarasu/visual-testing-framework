/**
 * Checks every designed frame of an export folder against its Storybook story,
 * matched by name, for use in scripts and CI.
 *
 *   npm run components -- "exports/Library" http://localhost:6006
 *   npm run components -- "exports/Library" http://localhost:6006 --browsers Chrome,Safari --level strict
 *
 * Writes results/component-report.pdf and .html. Exits with 1 if a component
 * fails, could not be checked or matched no story; 2 if nothing could run.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { InputError } from '../lib/errors.ts';
import { createService } from '../server/service.ts';

const { values, positionals } = parseArgs({
  options: { browsers: { type: 'string', default: 'Chrome' }, level: { type: 'string', default: 'standard' } },
  allowPositionals: true,
});
const [folder, storybook] = positionals;
if (!folder || !storybook) {
  console.error('Usage: npm run components -- <export folder> <Storybook address> [--browsers Chrome,Safari,Firefox] [--level strict]');
  process.exit(2);
}

const target = path.resolve(folder);
const service = createService({ exportDir: path.dirname(target) });
try {
  const exportId = path.basename(target);
  const found = await service.findStories({ exportId, storybook });
  const names = new Map(service.exportSummary(exportId).frames.map((f) => [f.id, f.page ? `${f.page}/${f.name}` : f.name]));
  const matched = found.frames.filter((f) => f.storyId);
  const unmatched = found.frames.filter((f) => !f.storyId).map((f) => names.get(f.frameId)!);
  unmatched.forEach((name) => console.log(`NO STORY      ${name}`));
  if (!matched.length) throw new InputError('No frame name matches a story');

  const { suiteId } = service.startComponents({
    exportId,
    storybook: found.storybook,
    items: matched.map(({ frameId, storyId, state }) => ({ frameId, storyId, state })),
    browsers: values.browsers.split(',').map((b) => b.trim()),
    level: values.level,
  });
  await service.idle();
  const suite = service.suite(suiteId);
  for (const item of suite.items) {
    const label = item.status === 'error' ? 'ERROR' : { passed: 'PASSED', review: 'NEEDS REVIEW', failed: 'FAILED' }[item.verdict!];
    const detail = item.error ?? (item.counts ? `${item.counts.must} must, ${item.counts.should} should, ${item.counts.minor} minor` : '');
    console.log(`${label.padEnd(13)} ${item.target.device} (${item.target.browser})  ${detail}`);
  }
  await mkdir('results', { recursive: true });
  await writeFile('results/component-report.html', (await service.suiteReport(suiteId, 'html')) as string);
  await writeFile('results/component-report.pdf', await service.suiteReport(suiteId, 'pdf'));
  console.log('\nReport: results/component-report.pdf');
  const bad = unmatched.length || suite.items.some((i) => i.status === 'error' || i.verdict === 'failed');
  process.exitCode = bad ? 1 : 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
} finally {
  await service.close();
}
