/** Screenshots a stage site for validation against a design. */
import type { Browser, Page } from '@playwright/test';
import { findLoadProblems } from './capture.ts';
import { MAX_PIXELS } from './design.ts';
import { InputError } from './errors.ts';
import { inspectPage, type PageSnapshot } from './inspect.ts';
import { probeMotion, watchMotion, type MotionOptions, type Wanted } from './motion.ts';
import { readPictures } from './pictures.ts';
import { drawnColors } from './drawings.ts';
import { blockKnownBanners, hideOverlays } from './popups.ts';
import { browserSettings, profileSettings } from './settings.ts';

export type SiteOptions = {
  url: string;
  viewport: { width: number; height: number };
  fullPage: boolean;
  scale: number;
  onStep?: (step: string) => void;
  /** Also read the page's text, styles and images. */
  inspect?: boolean;
  /** Hide cookie banners and pop-ups (on unless set to false). */
  hidePopups?: boolean;
  /** Further elements to hide, as CSS selectors. */
  hide?: string[];
  /** A Playwright device profile to emulate; desktop Chrome when not given. */
  profile?: string;
  /** Screenshot one pixel per page pixel, whatever the device's density. */
  cssPixels?: boolean;
  /** Wait until everything has arrived, however late, before anything is read. */
  thorough?: boolean;
  /** The window is on screen: go slowly enough for a person to follow. */
  watch?: boolean;
  /** Also hover over buttons, links and these design components, and list animations. */
  motion?: Wanted[] | ((snapshot: PageSnapshot | undefined) => { wanted: Wanted[]; only?: MotionOptions['only'] });
  /** Whether movement while loading and scrolling is of interest (it is unless set to false). */
  animations?: boolean;
  /** With motion: click menus, tabs and the like too, plus these selectors. */
  clicks?: string[];
};

/** Faults that matter on any screen, whatever the design looks like. */
export type Health = {
  viewportWidth: number;
  pageWidth: number;
  /** Elements that stick out past the right edge. */
  overflowing: string[];
  brokenImages: string[];
  scriptErrors: string[];
};

const readHealth = (page: Page, viewportWidth: number) =>
  page.evaluate((viewportWidth) => {
    const pageWidth = document.documentElement.scrollWidth;
    const describe = (el: Element) => {
      const text = ((el as HTMLElement).innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : el.classList.length ? `.${el.classList[0]}` : ''}${text ? ` “${text}”` : ''}`;
    };
    const wide =
      pageWidth > viewportWidth + 1
        ? Array.from(document.body.querySelectorAll('*')).filter(
            (el) => el.getBoundingClientRect().right + scrollX > viewportWidth + 1 && el.checkVisibility(),
          )
        : [];
    // The outermost offender is enough; its children stick out with it.
    const overflowing = wide.filter((el) => !wide.includes(el.parentElement!)).slice(0, 5).map(describe);
    const brokenImages = Array.from(document.images)
      .filter((img) => img.currentSrc && img.complete && img.naturalWidth === 0 && img.checkVisibility())
      .map((img) => img.currentSrc.slice(0, 200))
      .slice(0, 10);
    return { pageWidth, overflowing, brokenImages };
  }, viewportWidth);

const idle = (page: Page) => page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});

/** Visits the whole page once, so content that loads on scroll is present. */
const scrollThrough = (page: Page, wait: number) =>
  page.evaluate(async (wait) => {
    const pause = () => new Promise((done) => setTimeout(done, wait));
    for (let top = 0; top < Math.min(document.documentElement.scrollHeight, 40_000); top += innerHeight) {
      scrollTo({ top, behavior: 'instant' });
      await pause();
    }
    scrollTo({ top: 0, behavior: 'instant' });
    await pause();
  }, wait);

/**
 * Scrolls until the page stops growing, then waits for every image, font and request.
 * Returns what still had not arrived when the time ran out.
 */
async function loadCompletely(page: Page): Promise<string[]> {
  const arrived = () => page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await arrived();
  let height = 0;
  // A page that loads more as it is scrolled gets up to four passes.
  for (let pass = 0; pass < 4; pass++) {
    await page.evaluate(() => {
      for (const el of Array.from(document.querySelectorAll<HTMLImageElement | HTMLIFrameElement>('img[loading="lazy"], iframe[loading="lazy"]'))) el.loading = 'eager';
    });
    await scrollThrough(page, 250);
    await arrived();
    const now = await page.evaluate(() => document.documentElement.scrollHeight);
    if (now === height) break;
    height = now;
  }
  const late = await page
    .waitForFunction(() => document.fonts.status === 'loaded' && Array.from(document.images).every((img) => !img.currentSrc || img.complete), undefined, { timeout: 20_000 })
    .then(() => false, () => true);
  return late ? ['Some images or fonts were still loading after waiting for them'] : [];
}

/** Screen pixels per page pixel on the device being imitated. */
const browserDensity = (device: { deviceScaleFactor?: number }) => device.deviceScaleFactor ?? 1;

export async function captureSite(browser: Browser, options: SiteOptions) {
  const { url, viewport, fullPage, scale, onStep, inspect, thorough, hidePopups = true, hide = [], profile, cssPixels, watch, motion: wanted, clicks } = options;
  const device = profile ? profileSettings(profile) : browserSettings;
  const context = await browser.newContext({
    ...device,
    viewport,
    deviceScaleFactor: cssPixels ? device.deviceScaleFactor : scale,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  try {
    if (hidePopups) await blockKnownBanners(context);
    const moving = options.animations !== false;
    if (wanted && moving) await watchMotion(context);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    // SVG pictures as the browser receives them, to read the colours drawn in them.
    const drawings = new Map<string, string>();
    page.on('response', (response) => {
      if (!(response.headers()['content-type'] ?? '').includes('svg') || drawings.size >= 300) return;
      response.text().then((text) => text.length <= 500_000 && drawings.set(response.url(), text), () => {});
    });
    const scriptErrors = new Set<string>();
    page.on('pageerror', (error) => {
      // A browser notice about layout timing, not a fault in the page.
      if (!/ResizeObserver loop/.test(error.message)) scriptErrors.add(error.message.split('\n')[0].slice(0, 200));
    });
    onStep?.('Opening the site');
    const response = await page.goto(url, { timeout: 45_000 });
    const status = response?.status() ?? 200;
    if (status === 401 || status === 403) {
      throw new InputError(`The site asks for a login (HTTP ${status}). Pages behind a login cannot be checked here yet`);
    }
    if (status >= 400) throw new InputError(`The site answered with HTTP ${status}. Check the address`);
    await idle(page);
    // Hidden from here on, so nothing covers the page while it scrolls.
    const overlays = { popups: hidePopups, selectors: hide };
    await hideOverlays(page, overlays);

    onStep?.('Waiting for the page to finish loading');
    const unfinished = thorough ? await loadCompletely(page) : [];
    if (!thorough && (fullPage || watch)) {
      onStep?.('Scrolling through the page');
      await scrollThrough(page, watch ? 350 : 120);
      await idle(page);
    }
    // A real site may have a broken image; report it instead of refusing to check.
    let timer: NodeJS.Timeout | undefined;
    const problems = await Promise.race([
      findLoadProblems(page),
      new Promise<string[]>((done) => {
        timer = setTimeout(() => done(['some images or fonts were still loading']), 10_000);
      }),
    ]).finally(() => clearTimeout(timer));
    const warnings = [...unfinished, ...problems.slice(0, 5).map((p) => `Loading problem, ${p}`)];

    const asked = new URL(url);
    const landed = new URL(page.url());
    if (asked.origin !== landed.origin || asked.pathname !== landed.pathname) {
      warnings.unshift(`The site redirected to ${landed.href}. Check that this is the page you meant (a login page, for example)`);
    }
    // Banners often appear a moment after the page has loaded.
    if (hidePopups) await page.waitForTimeout(600);
    warnings.push(...(await hideOverlays(page, overlays)));
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    if (fullPage) {
      if (height * scale * viewport.width * scale > MAX_PIXELS) throw new InputError('The page is too long to compare');
    } else if (height > viewport.height + 2) {
      warnings.push(
        `Only the first screen was checked. The page is ${height - viewport.height}px longer than the design; use a full-page design to check all of it`,
      );
    }

    onStep?.('Taking the screenshot');
    const png = await page.screenshot({ animations: 'disabled', caret: 'hide', scale: cssPixels ? 'css' : 'device', fullPage });
    const health: Health = {
      viewportWidth: viewport.width,
      ...(await readHealth(page, viewport.width)),
      scriptErrors: [...scriptErrors].slice(0, 10),
    };
    // After the screenshot, which has finished any running animations.
    if (inspect) onStep?.('Reading text, styles and images');
    const pictures = inspect ? await readPictures(page) : undefined;
    const snapshot = pictures ? { ...(await inspectPage(page)), pictures, drawn: drawnColors(pictures, drawings) } : undefined;
    let motion;
    if (wanted) {
      onStep?.('Testing hover, active, focus and animations');
      try {
        // Open the page once more with motion allowed, so what moves while loading and scrolling is seen.
        if (moving) onStep?.('Watching animations while the page loads and scrolls');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        if (moving) try {
          // Some sites drop the connection on a reload, which leaves the browser's own error page; opening the address again works.
          await page.reload({ timeout: 30_000 }).catch(async () => {
            await page.waitForTimeout(1_000);
            await page.goto(url, { timeout: 30_000 });
          });
          await idle(page);
          await hideOverlays(page, overlays);
          await scrollThrough(page, watch ? 450 : 200);
          if (hidePopups) await hideOverlays(page, overlays);
        } catch {
          warnings.push('The page could not be opened again to watch its animations');
        }
        onStep?.('Testing hover, active, focus and animations');
        const plan = typeof wanted === 'function' ? wanted(snapshot) : { wanted };
        motion = await probeMotion(page, { touch: Boolean('hasTouch' in device && device.hasTouch), ...plan, clicks, watch });
        const forced = motion.hovered.filter((h) => h.hoverForced).length;
        if (forced) {
          warnings.push(
            `The mouse could not stay on ${forced} element${forced > 1 ? 's' : ''}${watch ? ' (keep your own pointer away from the test window)' : ''}, so the browser switched ${forced > 1 ? 'their' : 'its'} hover on instead`,
          );
        }
      } catch (error) {
        // Say why: a page that closed or timed out is not the same as one with nothing to test.
        const why = error instanceof Error ? error.message.split('\n')[0].slice(0, 160) : '';
        warnings.push(`Hover effects and animations could not be tested on this page${why ? `: ${why}` : ''}`);
      }
    }
    if (watch) await page.waitForTimeout(1_500); // a last look before the window closes
    return { png, warnings, snapshot, health, motion, density: browserDensity(device) };
  } finally {
    await context.close();
  }
}
