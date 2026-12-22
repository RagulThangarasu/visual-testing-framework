/** Renders one component at the size of its Figma frame, screenshots it and compares. */
import type { Browser } from '@playwright/test';
import { ALL_AREAS, type Area, type Level } from './areas.ts';
import type { Spec } from './baseline.ts';
import { runChecks } from './checks.ts';
import type { State } from './components.ts';
import { compareWithDesign, pngSize, type Verdict } from './design.ts';
import { InputError } from './errors.ts';
import { findLoadProblems } from './capture.ts';
import { inspectPage, type PageSnapshot } from './inspect.ts';
import { probeMotion, type Motion } from './motion.ts';
import { blockKnownBanners, hideOverlays } from './popups.ts';
import { browserSettings, profileSettings } from './settings.ts';

export type ComponentOptions = {
  url: string;
  /** The component on that page. */
  selector: string;
  /** Size of the Figma frame, in CSS pixels. */
  size: { width: number; height: number };
  scale: number;
  state?: State;
  storybook?: boolean;
  profile?: string;
  watch?: boolean;
  onStep?: (step: string) => void;
  /** Also hover over the component and list its animations. */
  motion?: boolean;
  /** Hide cookie banners and pop-ups (on unless set to false). */
  hidePopups?: boolean;
  /** Further elements to hide, as CSS selectors. */
  hide?: string[];
};

export const COMPONENT_AREAS: Area[] = ALL_AREAS.filter((a) => a !== 'health');
/** Share of pixels that may differ before a component needs a look. */
export const COMPONENT_LIMIT: Record<Level, number> = { standard: 0.01, strict: 0.001 };

export async function captureComponent(browser: Browser, options: ComponentOptions) {
  const { url, selector, size, scale, state, storybook, profile, watch, onStep, hidePopups = true, hide = [] } = options;
  const device = profile ? profileSettings(profile) : browserSettings;
  // A normal desktop window, so a narrow frame does not switch on phone styles.
  const context = await browser.newContext({
    ...device,
    viewport: { width: Math.max(1280, size.width), height: Math.max(800, size.height) },
    deviceScaleFactor: scale,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  try {
    if (hidePopups) await blockKnownBanners(context);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    onStep?.('Opening the component');
    const response = await page.goto(url, { timeout: 30_000 });
    if (response && response.status() >= 400) throw new InputError(`The component page answered with HTTP ${response.status()}`);

    // Storybook shows its own error screens with a successful HTTP status.
    const component = page.locator(selector).first();
    const failed = page.locator('body.sb-show-errordisplay #error-message, body.sb-show-nopreview');
    await component.or(failed.first()).first().waitFor({ state: 'visible' }).catch(() => {
      throw new InputError(`Nothing matching "${selector}" appeared on the page`);
    });
    if (storybook && (await failed.count()) && (await failed.first().isVisible())) {
      throw new InputError('Storybook could not show this story. Open it in Storybook to see why');
    }
    // Banners and pop-ups never reach the picture, whenever they appear.
    const overlays = { popups: hidePopups, selectors: hide };
    await hideOverlays(page, overlays);
    // The component gets the frame's width, and room around it to be framed.
    const room = Math.ceil(Math.max(size.width, size.height));
    if (storybook) {
      await page.addStyleTag({
        content: `html,body{margin:0!important;padding:0!important;display:block!important}
          #storybook-root,#root{padding:0!important;margin:0!important;width:${size.width}px!important;min-height:0!important;transform:translate(${room}px,${room}px)}`,
      });
    }
    const problems = await findLoadProblems(page).catch(() => []);

    if (state) {
      onStep?.(`Applying the ${state} state`);
      const controls = 'button, a[href], input, select, textarea, [role="button"], [tabindex]';
      const self = await component.evaluate((el, controls) => el.matches(controls), controls);
      const control = self ? component : component.locator(controls).first();
      const target = (await control.count()) ? control : component;
      if (state === 'focus') {
        // Keyboard focus, which is what a focus design normally shows.
        if (await target.evaluate((el) => el.matches('input, textarea'))) await target.click();
        else {
          await target.evaluate((el) => (el as HTMLElement).blur());
          await page.keyboard.press('Tab');
          if (!(await target.evaluate((el) => el === document.activeElement))) await target.focus();
        }
      } else {
        await target.hover();
        if (state === 'pressed') await page.mouse.down();
      }
    }
    if (watch) await page.waitForTimeout(900);

    const box = await component.boundingBox();
    if (!box) throw new InputError('The component has no visible size');
    const larger = box.width > size.width + 2 || box.height > size.height + 2;
    // A frame with padding around the component: the component sits in its middle.
    const clip = larger
      ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
      : {
          x: Math.round(box.x - (size.width - box.width) / 2),
          y: Math.round(box.y - (size.height - box.height) / 2),
          width: size.width,
          height: size.height,
        };
    clip.x = Math.max(0, clip.x);
    clip.y = Math.max(0, clip.y);
    // One more look: a banner often arrives a moment after the page.
    if (hidePopups) await page.waitForTimeout(400);
    await hideOverlays(page, overlays);
    onStep?.('Taking the screenshot');
    const png = await page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'device', fullPage: true, clip });

    const all = await inspectPage(page);
    // Positions relative to the frame, matching the Figma layer positions.
    const inside = <T extends { box: { x: number; y: number; width: number; height: number } }>(items: T[]) =>
      items
        .map((item) => ({ ...item, box: { ...item.box, x: item.box.x - clip.x, y: item.box.y - clip.y } }))
        .filter(({ box: b }) => {
          const x = b.x + b.width / 2;
          const y = b.y + b.height / 2;
          return x >= 0 && y >= 0 && x <= clip.width && y <= clip.height && b.width <= clip.width + 4;
        });
    const snapshot: PageSnapshot = {
      texts: inside(all.texts), boxes: inside(all.boxes), images: inside(all.images), looks: inside(all.looks),
      colors: all.colors.flatMap((c) => {
        const places = inside(c.places);
        return places.length ? [{ color: c.color, count: places.length, places }] : [];
      }),
    };
    // A frame that shows a state is compared as it is; hovering is tried from rest.
    let motion: Motion | undefined;
    if (options.motion && !state) {
      onStep?.('Testing hover effects and animations');
      const found = await probeMotion(page, { touch: false, wanted: [{ box: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } }] }).catch(() => undefined);
      const near = <T extends { box: { x: number; y: number; width: number; height: number } }>(items: T[]) => inside(items);
      motion = found && { ...found, hovered: near(found.hovered), animations: near(found.animations) };
    }
    const fillsFrame = Math.abs(box.width - size.width) <= 2 && Math.abs(box.height - size.height) <= 2;
    return { png, snapshot, motion, fillsFrame, warnings: problems.slice(0, 5).map((p) => `Loading problem, ${p}`) };
  } finally {
    await context.close();
  }
}

export async function validateComponent(
  browser: Browser,
  design: Buffer,
  /** Reads the frame's layers; the frame itself counts when the component fills it. */
  spec: (includeFrame: boolean) => Spec,
  options: ComponentOptions & { level: Level; areas?: Area[] },
) {
  const areas = options.areas ?? COMPONENT_AREAS;
  const shot = await captureComponent(browser, { ...options, motion: areas.includes('interaction') });
  options.onStep?.('Comparing with the design');
  const { diffImage, ...result } = compareWithDesign(design, shot.png);
  const checks = runChecks(spec(shot.fillsFrame), shot.snapshot, design, shot.png, options.scale, options.level, areas, { motion: shot.motion });
  const limit = COMPONENT_LIMIT[options.level];
  const pixels = areas.includes('pixels');
  const warnings = [...shot.warnings];
  const designSize = pngSize(design);
  if (!result.sizeMatches) {
    warnings.push(`The component is ${Math.round(result.stageSize.width / options.scale)} × ${Math.round(result.stageSize.height / options.scale)}, the Figma frame ${Math.round(designSize.width / options.scale)} × ${Math.round(designSize.height / options.scale)}`);
  }
  const verdict: Verdict =
    checks.counts.must || (pixels && result.diffRatio > 0.05)
      ? 'failed'
      : checks.counts.should || checks.counts.minor || (pixels && (result.diffRatio > limit || !result.sizeMatches))
        ? 'review'
        : 'passed';
  return { verdict, result: { ...result, verdict }, checks, warnings, stage: shot.png, diff: diffImage };
}
