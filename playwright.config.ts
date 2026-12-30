import { defineConfig } from '@playwright/test';
import { browserSettings } from './lib/settings.ts';
import { BASELINE_MAX_DIFF_PIXELS, PIXEL_THRESHOLD } from './targets.ts';

const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: CI,
  // No retries: a screenshot that only passes sometimes is a bug to fix.
  retries: 0,
  reporter: CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  // CI never creates baselines; a missing one fails the run.
  updateSnapshots: CI ? 'none' : 'missing',
  // Baselines are per OS, because font rendering differs between them.
  snapshotPathTemplate: 'references/baselines/{platform}/{arg}{ext}',
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      threshold: PIXEL_THRESHOLD,
      maxDiffPixels: BASELINE_MAX_DIFF_PIXELS,
    },
  },
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'visual', testMatch: 'visual.spec.ts', use: { ...browserSettings, baseURL: process.env.BASE_URL } },
    // Tests for the tool itself, including the web app.
    { name: 'self', testMatch: ['self.spec.ts', 'app.spec.ts', 'checks.spec.ts', 'findings.spec.ts', 'devices.spec.ts', 'components.spec.ts', 'effects.spec.ts', 'pages.spec.ts', 'popups.spec.ts', 'extract.spec.ts', 'quality.spec.ts', 'typography.spec.ts', 'json.spec.ts', 'vision.spec.ts', 'gradients.spec.ts', 'picture.spec.ts', 'content.spec.ts', 'review.spec.ts', 'github.spec.ts', 'pairing.spec.ts', 'animation.spec.ts'] },
  ],
});
