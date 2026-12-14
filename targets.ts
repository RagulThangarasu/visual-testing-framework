/**
 * What to compare. This is the only file you normally edit.
 *
 * Examples (copy into the array and change them):
 *
 *   // Page vs approved Figma frame -> references/figma/Home/Desktop.png
 *   { name: 'Home/Desktop', url: '/', reference: 'figma', viewport: { width: 1440, height: 900 } },
 *
 *   // Page vs its own approved screenshot, whole page, changing content hidden
 *   {
 *     name: 'Pricing/Mobile',
 *     url: '/pricing',
 *     reference: 'baseline',
 *     viewport: { width: 390, height: 844 },
 *     fullPage: true,
 *     mask: ['[data-testid="timestamp"]'],
 *   },
 *
 *   // One element, after an interaction
 *   {
 *     name: 'Login/Errors',
 *     url: '/login',
 *     reference: 'baseline',
 *     viewport: { width: 1280, height: 800 },
 *     selector: 'form',
 *     steps: async (page) => {
 *       await page.getByRole('button', { name: 'Sign in' }).click();
 *       await page.getByText('Enter your password').waitFor();
 *     },
 *   },
 */
import type { Page } from '@playwright/test';

export type Target = {
  /** Unique. Also the reference file path, so "Home/Desktop" -> Home/Desktop.png. */
  name: string;
  /** Full URL, or a path such as "/pricing" resolved against BASE_URL. */
  url: string;
  /** "figma": compare with a design export. "baseline": compare with an approved screenshot. */
  reference: 'figma' | 'baseline';
  viewport: { width: number; height: number };
  /** Capture the whole scrollable page. */
  fullPage?: boolean;
  /** Capture only this element. */
  selector?: string;
  theme?: 'light' | 'dark';
  /** Wait for this element before capturing. */
  waitFor?: string;
  /** Runs before the page loads: mock requests, set cookies. */
  before?: (page: Page) => Promise<void>;
  /** Runs after the page loads: click, hover, type. */
  steps?: (page: Page) => Promise<void>;
  /** Selectors for content that changes between runs. Excluded from the comparison. */
  mask?: string[];
  /** Freeze the page clock, e.g. "2026-01-15T10:00:00Z". */
  time?: string;
  /** Fonts that must load, e.g. ["400 16px Inter"]. Stops silent fallback fonts. */
  fonts?: string[];
  /** Share of pixels allowed to differ, for "figma" targets. */
  maxDiffRatio?: number;
  /** Link to the Figma frame ("Copy link to selection"), to import it directly. */
  figmaUrl?: string;
};

export const targets: Target[] = [];

/** Colour tolerance per pixel (0 to 1). Higher values hide real colour changes. */
export const PIXEL_THRESHOLD = 0.03;
/** Figma targets: share of pixels allowed to differ unless a target says otherwise. */
export const DEFAULT_MAX_DIFF_RATIO = 0.001;
/** Web app: above this share of differing pixels a site "does not match" the design. */
export const REVIEW_MAX_DIFF_RATIO = 0.05;
/** Baseline targets: number of pixels allowed to differ. */
export const BASELINE_MAX_DIFF_PIXELS = 10;
