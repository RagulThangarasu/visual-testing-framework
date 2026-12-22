import { expect, type Page } from '@playwright/test';
import type { Target } from '../targets.ts';
import type { Rect } from './compare.ts';

/** Opens the target and returns its screenshot plus the areas to ignore. */
export async function capture(page: Page, target: Target, baseURL: string | undefined) {
  await prepare(page, target, baseURL);
  const options = { animations: 'disabled', caret: 'hide', scale: 'css' } as const;
  const png = target.selector
    ? await page.locator(target.selector).screenshot(options)
    : await page.screenshot({ ...options, fullPage: target.fullPage });
  return { png, rects: await maskRects(page, target) };
}

/** Opens the target in the state it should be captured in. */
export async function prepare(page: Page, target: Target, baseURL: string | undefined): Promise<void> {
  if (!baseURL && !URL.canParse(target.url)) {
    throw new Error(`"${target.url}" is a relative URL. Set BASE_URL, e.g. BASE_URL=http://localhost:3000`);
  }
  await page.setViewportSize(target.viewport);
  await page.emulateMedia({ colorScheme: target.theme ?? 'light', reducedMotion: 'reduce' });
  if (target.time) await page.clock.setFixedTime(new Date(target.time));
  await target.before?.(page);

  const response = await page.goto(target.url);
  // Without this, an error page could be approved as a baseline.
  if (response) expect(response.status(), `HTTP status of ${response.url()}`).toBeLessThan(400);

  if (target.waitFor) await expect(page.locator(target.waitFor).first()).toBeVisible();
  await target.steps?.(page);
  await settle(page, target.fonts);
}

/** Waits until nothing visual is still loading. */
export async function settle(page: Page, requiredFonts: string[] = []): Promise<void> {
  expect(await findLoadProblems(page, requiredFonts), 'page assets must load before a screenshot').toEqual([]);
}

/** Waits for fonts and images, and lists those that failed. */
export function findLoadProblems(page: Page, requiredFonts: string[] = []): Promise<string[]> {
  return page.evaluate(async (fonts) => {
    const failed: string[] = [];
    for (const font of fonts) {
      const faces = await document.fonts.load(font).catch(() => []);
      if (faces.length === 0) failed.push(`font not available: ${font}`);
    }
    await document.fonts.ready;
    for (const face of document.fonts) {
      if (face.status === 'error') failed.push(`font failed: ${face.family} ${face.weight}`);
    }
    await Promise.all(
      Array.from(document.images, (img) => {
        img.loading = 'eager'; // off-screen lazy images would otherwise never load
        return img.decode().catch(() => void failed.push(`image failed: ${img.currentSrc || img.src}`));
      }),
    );
    return failed;
  }, requiredFonts);
}

/** Positions of masked elements, in the coordinates of the screenshot. */
export async function maskRects(page: Page, target: Target): Promise<Rect[]> {
  let origin = { x: 0, y: 0 };
  if (target.selector) {
    origin = (await page.locator(target.selector).boundingBox())!;
  } else if (target.fullPage) {
    origin = await page.evaluate(() => ({ x: -window.scrollX, y: -window.scrollY }));
  }
  const rects: Rect[] = [];
  for (const selector of target.mask ?? []) {
    for (const element of await page.locator(selector).all()) {
      const box = await element.boundingBox();
      if (box) rects.push({ ...box, x: box.x - origin.x, y: box.y - origin.y });
    }
  }
  return rects;
}
