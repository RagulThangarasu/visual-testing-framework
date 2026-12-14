import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export type Rect = { x: number; y: number; width: number; height: number };

export type Comparison =
  | { sizeMatches: false; expectedSize: string; actualSize: string }
  | { sizeMatches: true; diffPixels: number; diffRatio: number; diffImage: Buffer };

/** Paints a rectangle black, clipped to the image, and records which pixels it covered. */
function blank(png: PNG, rect: Rect, covered: Set<number>) {
  const right = Math.min(png.width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(png.height, Math.ceil(rect.y + rect.height));
  for (let y = Math.max(0, Math.floor(rect.y)); y < bottom; y++) {
    for (let x = Math.max(0, Math.floor(rect.x)); x < right; x++) {
      const pixel = y * png.width + x;
      png.data.set([0, 0, 0, 255], pixel * 4);
      covered.add(pixel);
    }
  }
}

/**
 * Pixel comparison of two PNGs. `threshold` is the per-pixel colour tolerance;
 * anti-aliased edge pixels are ignored by pixelmatch. `ignore` areas are
 * excluded from both images and from the ratio.
 */
export function compare(expected: Buffer, actual: Buffer, threshold: number, ignore: Rect[] = []): Comparison {
  const a = PNG.sync.read(expected);
  const b = PNG.sync.read(actual);
  if (a.width !== b.width || a.height !== b.height) {
    return { sizeMatches: false, expectedSize: `${a.width}x${a.height}`, actualSize: `${b.width}x${b.height}` };
  }
  const covered = new Set<number>();
  for (const rect of ignore) {
    blank(a, rect, covered);
    blank(b, rect, covered);
  }
  const compared = a.width * a.height - covered.size;
  if (compared === 0) throw new Error('Masks cover the whole image, so nothing would be compared');

  const diff = new PNG({ width: a.width, height: a.height });
  const diffPixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold });
  return { sizeMatches: true, diffPixels, diffRatio: diffPixels / compared, diffImage: PNG.sync.write(diff) };
}
