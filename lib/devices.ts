/**
 * The screens a page can be checked on. These are Playwright's browser engines and
 * device profiles: screen size, pixel density, touch and browser identity are
 * emulated on this computer. They are not physical devices.
 */
import { InputError } from './errors.ts';

export type Engine = 'chromium' | 'firefox' | 'webkit';
export type Browser = 'Chrome' | 'Safari' | 'Firefox';
export const CATEGORIES = ['Desktop', 'Tablet', 'iPhone', 'Android phone', 'Components'] as const;
export type Category = (typeof CATEGORIES)[number];
export type Target = {
  id: string;
  /** Targets with the same group share a screen and differ only in browser. */
  group: string;
  category: Category;
  device: string;
  browser: Browser;
  engine: Engine;
  /** Name of Playwright's device profile. */
  profile: string;
  viewport: { width: number; height: number };
};

const ENGINE: Record<Browser, Engine> = { Chrome: 'chromium', Safari: 'webkit', Firefox: 'firefox' };

const screen = (
  group: string,
  category: Category,
  device: string,
  width: number,
  height: number,
  browsers: [Browser, profile: string][],
  /** Ids kept stable for saved selections. */
  singleId = group,
): Target[] =>
  browsers.map(([browser, profile]) => ({
    id: browsers.length === 1 ? singleId : `${group}-${browser.toLowerCase()}`,
    group, category, device, browser, engine: ENGINE[browser], profile, viewport: { width, height },
  }));

const desktop = (width: number, height: number) =>
  screen(`desktop-${width}`, 'Desktop', `Desktop ${width} × ${height}`, width, height, [
    ['Chrome', 'Desktop Chrome'], ['Safari', 'Desktop Safari'], ['Firefox', 'Desktop Firefox'],
  ]);
const apple = (group: string, category: Category, device: string, width: number, height: number, profile: string) =>
  screen(group, category, device, width, height, [['Safari', profile]]);
const android = (group: string, category: Category, device: string, width: number, height: number, profile: string) =>
  screen(group, category, device, width, height, [['Chrome', profile]]);

export const TARGETS: Target[] = [
  ...desktop(1280, 720), ...desktop(1366, 768), ...desktop(1440, 900), ...desktop(1536, 864), ...desktop(1920, 1080), ...desktop(2560, 1440),

  ...apple('ipad-mini', 'Tablet', 'iPad Mini', 768, 1024, 'iPad Mini'),
  ...apple('ipad', 'Tablet', 'iPad', 810, 1080, 'iPad (gen 7)'),
  ...apple('ipad-pro', 'Tablet', 'iPad Pro 11', 834, 1194, 'iPad Pro 11'),
  ...apple('ipad-pro-13', 'Tablet', 'iPad Pro 12.9', 1024, 1366, 'iPad Pro 11'),
  ...apple('ipad-landscape', 'Tablet', 'iPad landscape', 1080, 810, 'iPad (gen 7) landscape'),
  ...apple('ipad-pro-landscape', 'Tablet', 'iPad Pro 11 landscape', 1194, 834, 'iPad Pro 11 landscape'),
  ...android('galaxy-tab', 'Tablet', 'Galaxy Tab (Android)', 712, 1138, 'Galaxy Tab S4'),

  ...apple('iphone-se', 'iPhone', 'iPhone SE (iOS)', 375, 667, 'iPhone SE (3rd gen)'),
  ...apple('iphone-14', 'iPhone', 'iPhone 14 (iOS)', 390, 664, 'iPhone 14'),
  ...apple('iphone-15', 'iPhone', 'iPhone 15 (iOS)', 393, 659, 'iPhone 15'),
  ...apple('iphone', 'iPhone', 'iPhone 17 (iOS)', 402, 681, 'iPhone 17'),
  ...apple('iphone-max', 'iPhone', 'iPhone 17 Pro Max (iOS)', 440, 763, 'iPhone 17 Pro Max'),

  ...android('android-small', 'Android phone', 'Galaxy S9+ (Android)', 320, 658, 'Galaxy S9+'),
  ...android('galaxy', 'Android phone', 'Galaxy S24 (Android)', 360, 780, 'Galaxy S24'),
  ...android('android', 'Android phone', 'Pixel 7 (Android)', 412, 839, 'Pixel 7'),
  ...android('pixel-pro', 'Android phone', 'Pixel 9 Pro (Android)', 427, 876, 'Pixel 9 Pro'),
  ...android('pixel-xl', 'Android phone', 'Pixel 8 Pro (Android)', 448, 921, 'Pixel 8 Pro'),
];

/** Which browsers can stand in for each kind of screen, and as which device. */
const CUSTOM_PROFILES: Record<'Desktop' | 'Tablet' | 'iPhone' | 'Android phone', Partial<Record<Browser, string>>> = {
  Desktop: { Chrome: 'Desktop Chrome', Safari: 'Desktop Safari', Firefox: 'Desktop Firefox' },
  Tablet: { Safari: 'iPad (gen 7)', Chrome: 'Galaxy Tab S4' },
  iPhone: { Safari: 'iPhone 15' },
  'Android phone': { Chrome: 'Pixel 7' },
};

/** A screen size of the person's own. */
export function customTarget(input: unknown): Target {
  const raw = (input ?? {}) as Record<string, unknown>;
  const category = raw.category as keyof typeof CUSTOM_PROFILES;
  const browser = raw.browser as Browser;
  const { width, height } = raw as { width: number; height: number };
  if (!Object.hasOwn(CUSTOM_PROFILES, category)) throw new InputError('Unknown kind of screen');
  const profile = Object.hasOwn(CUSTOM_PROFILES[category], browser) ? CUSTOM_PROFILES[category][browser] : undefined;
  if (!profile) throw new InputError(`${browser} is not available for this kind of screen`);
  if (![width, height].every((n) => Number.isInteger(n) && n >= 240 && n <= 4000)) {
    throw new InputError('Width and height must be whole numbers from 240 to 4000');
  }
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : `Custom ${width} × ${height}`;
  const group = `custom-${category.split(' ')[0].toLowerCase()}-${width}x${height}`;
  return {
    id: `${group}-${browser.toLowerCase()}`, group, category, device: name, browser, engine: ENGINE[browser], profile,
    viewport: { width, height },
  };
}

/** A design this close in width to a screen can be compared position by position. */
export const SAME_WIDTH = 8;
export const MAX_SCREENS = 60;
