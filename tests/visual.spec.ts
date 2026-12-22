/** Runs one comparison per entry in targets.ts. */
import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { capture, prepare } from '../lib/capture.ts';
import { compare } from '../lib/compare.ts';
import { DEFAULT_MAX_DIFF_RATIO, PIXEL_THRESHOLD, targets } from '../targets.ts';

if (targets.length === 0) {
  test('no targets yet: add entries to targets.ts', () => test.skip());
}

for (const target of targets) {
  test(target.name, async ({ page, baseURL }, testInfo) => {
    if (target.reference === 'baseline') await compareWithBaseline();
    else await compareWithFigma();

    async function compareWithBaseline() {
      await prepare(page, target, baseURL);
      const options = {
        mask: (target.mask ?? []).map((selector) => page.locator(selector)),
        fullPage: target.fullPage,
      };
      const file = `${target.name}.png`.split('/');
      if (target.selector) await expect(page.locator(target.selector)).toHaveScreenshot(file, options);
      else await expect(page).toHaveScreenshot(file, options);
    }

    async function compareWithFigma() {
      // Comparisons only read design images. Only an export changes them.
      const referencePath = path.join('references/figma', `${target.name}.png`);
      expect(existsSync(referencePath), `missing ${referencePath}: run npm run figma:export or add the PNG`).toBe(true);
      const expected = await readFile(referencePath);

      const { png: actual, rects } = await capture(page, target, baseURL);
      const result = compare(expected, actual, PIXEL_THRESHOLD, rects);
      const limit = target.maxDiffRatio ?? DEFAULT_MAX_DIFF_RATIO;
      const summary = result.sizeMatches
        ? `${result.diffPixels}px differ (${(result.diffRatio * 100).toFixed(3)}%, limit ${+(limit * 100).toFixed(3)}%)`
        : `screenshot is ${result.actualSize}, design is ${result.expectedSize}`;
      testInfo.annotations.push({ type: 'diff', description: summary });

      const passed = result.sizeMatches && result.diffRatio <= limit;
      if (!passed) await attach(expected, actual, result.sizeMatches ? result.diffImage : undefined);
      expect(passed, summary).toBe(true);
    }

    // The "-expected/-actual/-diff" names give a side-by-side viewer in the HTML report.
    async function attach(expected: Buffer, actual: Buffer, diff?: Buffer, step = '') {
      const slug = `${target.name.replace(/[^\w-]+/g, '-')}${step ? `-step-${step}` : ''}`;
      for (const [kind, body] of Object.entries({ expected, actual, diff })) {
        if (!body) continue;
        const file = testInfo.outputPath(`${slug}-${kind}.png`);
        await writeFile(file, body);
        await testInfo.attach(`${slug}-${kind}.png`, { path: file, contentType: 'image/png' });
      }
    }
  });
}
