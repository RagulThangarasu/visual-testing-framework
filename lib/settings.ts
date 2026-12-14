import { devices } from '@playwright/test';

const { defaultBrowserType: _, ...desktop } = devices['Desktop Chrome'];

/**
 * Everything that can change a pixel, shared by the command line and the web app
 * so both produce the same screenshot. The browser version is pinned by the exact
 * @playwright/test version in package.json.
 */
export const browserSettings = {
  ...desktop,
  locale: 'en-US',
  timezoneId: 'UTC',
  deviceScaleFactor: 1,
};

/** The same pinned settings for one of Playwright's device profiles. */
export function profileSettings(profile: string) {
  const found = devices[profile];
  if (!found) throw new Error(`Unknown device profile: ${profile}`);
  const { defaultBrowserType: _, ...settings } = found;
  return { ...settings, locale: 'en-US', timezoneId: 'UTC' };
}
