/**
 * The picture files a page shows, and what is wrong with them: not loading,
 * pixelated (stretched beyond their pixels), distorted, or far bigger than needed.
 */
import type { Page } from '@playwright/test';
import type { Rect } from './baseline.ts';
import type { Row } from './checks.ts';

export type Picture = {
  /** The file name, which people recognise. */
  name: string;
  /** The file's full address. */
  src?: string;
  /** Where it is, in page pixels. */
  box: Rect;
  /** The size of the area it fills. */
  shown: { width: number; height: number };
  /** The pixels in the file; absent when it did not load. */
  file?: { width: number; height: number; bytes?: number };
  /** How the file fills its area: CSS object-fit, or background-size. */
  fit: string;
  /** Whether the page offers other files for other screens. */
  choices: boolean;
  /** Screen pixels per page pixel while it was loaded. */
  density: number;
  /** What a screen reader is told, for an image it does not skip on purpose. `linked`: it is all that its link or button holds. */
  alt?: { text?: string; linked: boolean };
};

const MAX_PICTURES = 150;

export const readPictures = (page: Page): Promise<Picture[]> =>
  page.evaluate(async (most) => {
    const found: Picture[] = [];
    const nameOf = (src: string) =>
      src.startsWith('data:') ? 'inline image' : decodeURIComponent(src.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? src).slice(0, 80);
    const vector = (src: string) => /\.svg($|[?#])|^data:image\/svg/i.test(src);
    /** The file's own pixels, whatever size the page gives it. */
    const measure = (src: string) =>
      new Promise<{ width: number; height: number } | undefined>((done) => {
        const probe = new Image();
        const end = setTimeout(() => done(undefined), 5000);
        probe.onload = () => (clearTimeout(end), done({ width: probe.naturalWidth, height: probe.naturalHeight }));
        probe.onerror = () => (clearTimeout(end), done(undefined));
        probe.src = src;
      });
    const bytes = (src: string) => (performance.getEntriesByName(src)[0] as PerformanceResourceTiming | undefined)?.encodedBodySize || undefined;
    const waiting: Promise<void>[] = [];
    const named = (e: Element) => (e.getAttribute('aria-label') ?? '').trim() ||
      (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => (id && document.getElementById(id)?.textContent) || '').join(' ').trim() || (e.getAttribute('title') ?? '').trim();
    const altOf = (image: Element): Picture['alt'] => {
      // Hidden from screen readers on purpose, so it needs no words.
      if (image.closest('[aria-hidden="true"]') || /^(presentation|none)$/.test(image.getAttribute('role') ?? '')) return undefined;
      const link = image.closest('a[href], button, [role="link"], [role="button"]');
      const others = link ? [...link.querySelectorAll('img')].some((i) => i !== image && i.alt.trim()) || [...link.querySelectorAll('svg')].some((s) => named(s) || s.querySelector('title')?.textContent?.trim()) : false;
      return { text: named(image) || image.getAttribute('alt')?.trim(), linked: Boolean(link && !link.textContent?.trim() && !named(link) && !others) };
    };
    const add = (element: Element, src: string, fit: string, choices: boolean, broken: boolean) => {
      if (found.length >= most) return;
      const r = element.getBoundingClientRect();
      const s = getComputedStyle(element);
      const inner = (a: string, b: string) => (parseFloat(s.getPropertyValue(`padding-${a}`)) || 0) + (parseFloat(s.getPropertyValue(`padding-${b}`)) || 0);
      const replaced = element instanceof HTMLImageElement;
      const shown = { width: r.width - (replaced ? inner('left', 'right') : 0), height: r.height - (replaced ? inner('top', 'bottom') : 0) };
      // Icons and tracking pixels are too small to judge, though a drawing's colours still count.
      if (shown.width < 8 || shown.height < 8) return;
      const picture: Picture = {
        name: src ? nameOf(src) : element.getAttribute('alt') || 'image without a file',
        src: src ? new URL(src, location.href).href : undefined,
        box: { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height },
        shown, fit, choices, density: devicePixelRatio,
        alt: replaced ? altOf(element) : undefined,
      };
      found.push(picture);
      if (broken || !src) return;
      waiting.push(measure(src).then((size) => {
        if (size) picture.file = { ...size, bytes: bytes(src) };
        // Drawings made of shapes stay sharp at any size.
        if (vector(src)) picture.fit = 'vector';
      }));
    };
    for (const element of Array.from(document.body.querySelectorAll('*')).slice(0, 25_000)) {
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const style = getComputedStyle(element);
      if (element instanceof HTMLImageElement) {
        const src = element.currentSrc || element.getAttribute('src') || '';
        const choices = Boolean(element.srcset || element.closest('picture'));
        add(element, src, style.objectFit, choices, !src || (element.complete && element.naturalWidth === 0));
        continue;
      }
      // The first file of a background; only sizes that follow the element can be judged.
      const src = style.backgroundImage.match(/url\("((?:[^"\\]|\\.)*)"\)/)?.[1];
      const fit = style.backgroundSize.split(',')[0].trim();
      if (src && (fit === 'cover' || fit === 'contain')) add(element, src, fit, style.backgroundImage.includes('image-set('), false);
    }
    await Promise.all(waiting);
    return found;
  }, MAX_PICTURES);

const size = (s: { width: number; height: number }) => `${Math.round(s.width)} × ${Math.round(s.height)}`;
const weight = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} KB`);

/** Page pixels covered by one pixel of the file; above 1 the file is being enlarged. */
function enlargement({ shown, file, fit }: Picture) {
  const x = shown.width / file!.width;
  const y = shown.height / file!.height;
  if (fit === 'contain') return Math.min(x, y);
  if (fit === 'scale-down') return Math.min(1, x, y);
  if (fit === 'none') return 1;
  return Math.max(x, y);
}

/**
 * One row for each problem, and one for each picture that has none.
 * `screen` is the pixel density of the real device being checked.
 */
export function judgePictures(pictures: Picture[], screen = 1): Row[] {
  return pictures.filter(({ shown, file }) => (shown.width >= 24 && shown.height >= 24) || !file).flatMap((picture) => {
    const { shown, file, fit } = picture;
    const row = (property: string, expected: string, actual: string, ok = false): Row => ({
      area: 'image', element: picture.name, section: 'Images on the site', property, expected, actual, ok, site: picture.box,
    });
    if (!file) return [row('Image did not load', 'The picture is shown', 'Nothing is shown: the file is missing or damaged')];
    const good = row('Image quality', 'Sharp, in shape and sensibly sized', `${size(file)} file shown at ${size(shown)}`, true);
    if (fit === 'vector') return [good];
    const problems: Row[] = [];
    const ratio = (shown.width / shown.height) / (file.width / file.height);
    if (fit === 'fill' && Math.abs(ratio - 1) > 0.05) {
      problems.push(row('Stretched image', `Shaped like its file, ${size(file)}`, `Shown at ${size(shown)}, ${Math.round(Math.abs(ratio - 1) * 100)}% ${ratio > 1 ? 'too wide' : 'too tall'}`));
    }
    const grown = enlargement(picture);
    // A page may load a smaller file than the real screen would, if it was asked at a lower density.
    const fair = !picture.choices || picture.density >= screen;
    if (grown > 1.15) {
      problems.push(row('Pixelated image', `A file of at least ${size({ width: file.width * grown, height: file.height * grown })}`,
        `${size(file)} file enlarged ${grown.toFixed(1)} times to fill ${size(shown)}`));
    } else if (screen >= 1.5 && fair && grown * Math.min(screen, 2) > 1.35) {
      problems.push(row('Soft on high-resolution screens', `A file of about ${size({ width: file.width * grown * 2, height: file.height * grown * 2 })}`,
        `${size(file)} file, so each of its pixels covers ${(grown * screen).toFixed(1)} screen pixels`));
    } else {
      // Twice the page size is what the sharpest common screens use.
      const needed = grown * Math.max(2, screen);
      const spare = file.width * file.height * (1 - Math.min(1, needed) ** 2);
      const heavy = (file.bytes ?? 0) > 1_000_000;
      if (fit !== 'none' && ((needed < 0.67 && spare > 400_000) || heavy)) {
        problems.push(row('Oversized image file',
          needed < 0.67 ? `At most about ${size({ width: file.width * needed, height: file.height * needed })}` : 'Under 1 MB',
          `${size(file)} file${file.bytes ? ` of ${weight(file.bytes)}` : ''} shown at ${size(shown)}`));
      }
    }
    return problems.length ? problems : [good];
  });
}

/** An image that screen readers skip. That is right for decoration, so a person decides. */
export const ALT_EMPTY = 'Alt text is empty';

/** Whether each image has words for people who cannot see it. */
export function judgeAlt(pictures: Picture[]): Row[] {
  return pictures.flatMap(({ alt, name, box }) => {
    if (!alt) return [];
    const row = (property: string, expected: string, actual: string, ok = false): Row => ({ area: 'image', element: name, section: 'Images on the site', property, expected, actual, ok, site: box });
    if (alt.text) return [row('Alt text', 'A description', `“${alt.text.length > 300 ? `${alt.text.slice(0, 299).trimEnd()}…` : alt.text}”`, true)];
    if (alt.linked) return [row('Alt text is missing', 'Words that say where the link or button leads', 'The image is all this link or button holds, so a screen reader has nothing to say')];
    if (alt.text === undefined) return [row('Alt text is missing', 'An alt attribute that describes the image, or alt="" if it is only decoration', 'The image has no alt attribute')];
    return [row(ALT_EMPTY, 'A description, unless the image is only decoration', 'alt="", so screen readers skip the image')];
  });
}

/** Of the rows about alt text: the images without it, those that say they are decoration, and those that have it. */
export function sortAlt(rows: Row[]) {
  return {
    missing: rows.filter((r) => !r.ok && r.property !== ALT_EMPTY),
    empty: rows.filter((r) => !r.ok && r.property === ALT_EMPTY),
    present: rows.filter((r) => r.ok),
  };
}
