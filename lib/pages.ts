/**
 * A page of the site and its designs. Each design belongs to one kind of device,
 * decided by its width, and is checked on that kind of device.
 */
import { customTarget, SAME_WIDTH, TARGETS, type Category, type Target } from './devices.ts';
import { InputError } from './errors.ts';

export const DEVICES = ['desktop', 'tablet', 'mobile'] as const;
export type Device = (typeof DEVICES)[number];

const RANGE: Record<Device, [from: number, to: number]> = { mobile: [240, 600], tablet: [601, 1200], desktop: [1201, 4000] };
/** The usual widest design of each kind, which settles whether a picture is 1x, 2x or 3x. */
const USUAL: Record<Device, number> = { mobile: 480, tablet: 1100, desktop: 1920 };
/** Only phone designs are commonly exported at 3x; "@3x" in the name allows it elsewhere. */
const SCALES: Record<Device, number[]> = { mobile: [1, 2, 3], tablet: [1, 2], desktop: [1, 2] };
/** Where to look next when a kind of device has no design: tablets are nearer to desktops. */
const FALLBACK: Record<Device, Device[]> = {
  desktop: ['desktop', 'tablet', 'mobile'], tablet: ['tablet', 'desktop', 'mobile'], mobile: ['mobile', 'tablet', 'desktop'],
};

export const deviceOf = (width: number): Device => DEVICES.find((d) => width >= RANGE[d][0] && width <= RANGE[d][1]) ?? (width < 240 ? 'mobile' : 'desktop');

const CATEGORIES_OF: Record<Device, Category[]> = { desktop: ['Desktop'], tablet: ['Tablet'], mobile: ['iPhone', 'Android phone'] };
export const deviceOfCategory = (category: Category) => DEVICES.find((d) => CATEGORIES_OF[d].includes(category));

/**
 * The screen a design is checked on by itself: a device of its kind with exactly
 * its width, or else a screen made to that width. Desktops use Chrome, tablets and
 * phones Safari.
 */
export function autoTarget(width: number): Target {
  const device = deviceOf(width);
  const browser = device === 'desktop' ? 'Chrome' : 'Safari';
  const exact = TARGETS.filter((t) => CATEGORIES_OF[device].includes(t.category) && t.viewport.width === width)
    .sort((a, b) => Number(b.browser === browser) - Number(a.browser === browser));
  if (exact.length) return exact[0];
  const height = { desktop: 900, tablet: 1180, mobile: 844 }[device];
  const name = `${{ desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' }[device]} design ${width}px`;
  return customTarget({ category: CATEGORIES_OF[device][0], browser, width, height, name });
}

/**
 * The design to compare a screen with: one of the same width; else the nearest one
 * made for the same kind of device, then for the next closest kind. A design with
 * Figma layers is preferred, since a screenshot alone has no values to compare.
 */
export function pickDesign<T extends { width: number; picture?: boolean }>(designs: T[], width: number, device = deviceOf(width)): T | undefined {
  const gap = (d: T) => Math.abs(d.width - width);
  const nearest = (list: T[]) => [...list].sort((a, b) => gap(a) - gap(b))[0];
  const same = designs.filter((d) => gap(d) <= SAME_WIDTH).sort((a, b) => Number(a.picture ?? false) - Number(b.picture ?? false) || gap(a) - gap(b));
  const layered = designs.filter((d) => !d.picture);
  const kin = FALLBACK[device].map((kind) => nearest(layered.filter((d) => deviceOf(d.width) === kind))).find(Boolean);
  return same[0] ?? kin ?? nearest(designs);
}

/**
 * How wide a screen a design picture is for, knowing which kind of device it was
 * added to. Exports are 1x, 2x or 3x; the scale can be stated as "@2x" in the name.
 */
export function pictureWidth(pixels: number, device: Device, name = ''): number {
  const [from, to] = RANGE[device];
  const stated = Number(name.match(/@([123])x(\.png)?$/i)?.[1]);
  const fits = (stated ? [stated] : SCALES[device]).map((scale) => Math.round(pixels / scale)).filter((w) => w >= from && w <= to);
  const widths = (kind: Device) => TARGETS.filter((t) => deviceOfCategory(t.category) === kind).map((t) => t.viewport.width);
  const looks = DEVICES.find((d) => d !== device && pixels >= RANGE[d][0] && pixels <= RANGE[d][1]);
  // Exactly another kind of device's screen is far more likely than an unusual size of this one.
  const elsewhere = !stated && looks && widths(looks).includes(pixels);
  const found = fits.find((w) => widths(device).includes(w)) ?? (elsewhere ? undefined : fits.find((w) => w <= USUAL[device]) ?? fits.at(-1));
  if (found) return found;
  throw new InputError(
    `This picture is ${pixels} pixels wide, which is not a ${device} size (${from} to ${to} wide, at ${SCALES[device].map((s) => `${s}x`).join(', ')})` +
      (looks ? `. It looks like a ${looks} design: add it under ${looks[0].toUpperCase()}${looks.slice(1)}` : ''),
  );
}

// ---------------------------------------------------------------- pages

const DEVICE_WORDS =
  /\b(desktop|laptop|web|mobile|phone|iphone|android|tablet|ipad|pixel|galaxy|breakpoint|wireframe|design|screen|frame|portrait|landscape|pro|max|mini|plus|\d{3,4}\s*[x×]\s*\d{3,5}|\d{3,4}\s*px|\d{3,4}|@\d(\.\d)?x)\b/gi;

/** "Desktop Wireframe - Homepage" and "Mobile - Homepage" both name "Homepage". */
export function pageName(frameName: string): string {
  const left = frameName
    .replace(/[_]+/g, ' ')
    .replace(DEVICE_WORDS, ' ')
    .split(/\s*(?:[-–—|:/\\()[\],&+]|\s{2,})\s*/)
    .map((part) => part.trim())
    .filter((part) => /\p{L}/u.test(part));
  return left.join(' - ').replace(/\s+/g, ' ').trim();
}

/**
 * What two page names must share to mean one page: "About Us", "About us page" and
 * "about-us" are the same, as are "Home", "Home page" and "Homepage".
 */
export function matchName(name: string): string {
  const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const without = letters(name.replace(/\b(pages?|view|template|layout)\b/gi, ' ')).replace(/(?<=.{3})pages?$/, '');
  return without || letters(name);
}

export type PageFrame = {
  id: string;
  name: string;
  /** Figma page, for a whole-file export. */
  page?: string;
  width: number;
  picture?: boolean;
  /** The page it was added to by hand. */
  group?: string;
};
export type Page = { key: string; name: string; url: string; frames: string[] };

/**
 * The pages in one export. Normally the folder is one page with a frame for each
 * device. When it holds several designs of the same kind, or differently named
 * pages, frames are grouped by their names without the device words.
 */
export function groupPages(index: { name: string; frames: PageFrame[]; urls?: Record<string, string> }): Page[] {
  const own = index.frames.filter((f) => !f.picture && f.group === undefined);
  const nameOf = (f: PageFrame) => pageName(f.name) || pageName(f.page ?? '');
  const keys = new Set(own.map((f) => matchName(nameOf(f))).filter(Boolean));
  const single = keys.size <= 1 && DEVICES.every((d) => own.filter((f) => deviceOf(f.width) === d).length <= 1);
  const pages = new Map<string, Page>();
  const add = (key: string, name: string, frame?: string) => {
    const page = pages.get(key) ?? { key, name, url: index.urls?.[key] ?? '', frames: [] };
    if (frame) page.frames.push(frame);
    pages.set(key, page);
  };
  if (single) add('', pageName(index.name) || index.name);
  // Names that mean one page share the key of the first of them.
  const keyFor = new Map<string, string>();
  for (const frame of own) {
    if (single) add('', '', frame.id);
    else {
      const name = nameOf(frame);
      const same = matchName(name);
      if (!keyFor.has(same)) keyFor.set(same, name.toLowerCase());
      add(keyFor.get(same)!, name || index.name, frame.id);
    }
  }
  for (const frame of index.frames.filter((f) => !own.includes(f))) {
    const key = single || frame.group === undefined ? [...pages.keys()][0] ?? '' : frame.group;
    add(key, pageName(frame.name) || index.name, frame.id);
  }
  return [...pages.values()];
}
