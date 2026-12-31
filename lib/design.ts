/** Compares a stage screenshot with a design and says where they differ. */
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { DEFAULT_MAX_DIFF_RATIO, PIXEL_THRESHOLD, REVIEW_MAX_DIFF_RATIO } from '../targets.ts';
import { InputError } from './errors.ts';

export const MAX_PIXELS = 50_000_000;
/** An area narrower and lower than this, in pixels, is not listed. */
const SPECK = 12;
/** At most this many areas are listed, largest first. */
export const MOST_REGIONS = 30;

export type Size = { width: number; height: number };
export type Region = Size & {
  x: number; y: number; pixels: number;
  /** Why this difference is only content changing a block's height, when it is. */
  content?: string;
};
export type Verdict = 'passed' | 'review' | 'failed';

/** Reads width and height from the header, before decoding a possibly huge file. */
export function pngSize(png: Buffer): Size {
  if (png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new InputError('The file is not a PNG image');
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

export function checkDesign(png: Buffer): Size {
  const { width, height } = pngSize(png);
  if (!width || !height || width * height > MAX_PIXELS) throw new InputError('The image is too large');
  try {
    PNG.sync.read(png);
  } catch {
    throw new InputError('The PNG image is damaged');
  }
  return { width, height };
}

/**
 * How to open the site so its screenshot lines up with a design. A design about
 * one screen tall is compared with the first screen; a taller one with the whole page.
 */
export function capturePlan(design: Size, scale: number) {
  const width = Math.round(design.width / scale);
  const height = Math.round(design.height / scale);
  const screen = width < 600 ? 844 : width < 1100 ? 1024 : 900;
  const fullPage = height > screen * 1.15;
  return { viewport: { width, height: fullPage ? screen : height }, fullPage };
}

function crop(png: PNG, width: number, height: number): Buffer {
  if (png.width === width) return png.data.subarray(0, width * height * 4);
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) png.data.copy(out, y * width * 4, y * png.width * 4, (y * png.width + width) * 4);
  return out;
}

/** Groups differing pixels into boxes, so a person can be pointed at each area. */
function findRegions(flags: Uint8Array, width: number, height: number): Region[] {
  const cell = Math.max(16, Math.round(width / 90));
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const counts = new Uint32Array(columns * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (flags[y * width + x]) counts[Math.floor(y / cell) * columns + Math.floor(x / cell)]++;
    }
  }
  const seen = new Uint8Array(columns * rows);
  const regions: Region[] = [];
  const active = (index: number) => counts[index] >= 3; // ignore isolated specks
  for (let start = 0; start < counts.length; start++) {
    if (seen[start] || !active(start)) continue;
    seen[start] = 1;
    const queue = [start];
    let left = width, top = height, right = 0, bottom = 0, pixels = 0;
    while (queue.length) {
      const index = queue.pop()!;
      const column = index % columns;
      const row = Math.floor(index / columns);
      for (let y = row * cell; y < Math.min(height, (row + 1) * cell); y++) {
        for (let x = column * cell; x < Math.min(width, (column + 1) * cell); x++) {
          if (!flags[y * width + x]) continue;
          pixels++;
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const c = column + dx;
          const r = row + dy;
          const next = r * columns + c;
          if (c < 0 || r < 0 || c >= columns || r >= rows || seen[next] || !active(next)) continue;
          seen[next] = 1;
          queue.push(next);
        }
      }
    }
    regions.push({ x: left, y: top, width: right - left, height: bottom - top, pixels });
  }
  // A speck a few pixels across is nothing anyone can see or act on. Its pixels are still counted.
  return regions.filter((r) => r.width >= SPECK || r.height >= SPECK).sort((a, b) => b.pixels - a.pixels);
}

/**
 * Unlike a regression check, images of different sizes are still compared: any
 * part that exists in only one of them counts as a difference.
 */
export function compareWithDesign(design: Buffer, stage: Buffer, most = MOST_REGIONS) {
  const a = PNG.sync.read(design);
  const b = PNG.sync.read(stage);
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const shared = { width: Math.min(a.width, b.width), height: Math.min(a.height, b.height) };
  const mask = Buffer.alloc(shared.width * shared.height * 4);
  pixelmatch(crop(a, shared.width, shared.height), crop(b, shared.width, shared.height), mask, shared.width, shared.height, {
    threshold: PIXEL_THRESHOLD,
    diffMask: true, // only differing pixels are written
  });

  const flags = new Uint8Array(width * height);
  const picture = new PNG({ width, height });
  let diffPixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inA = x < a.width && y < a.height;
      const inB = x < b.width && y < b.height;
      const at = (y * width + x) * 4;
      if (!inA && !inB) continue; // transparent: part of neither image
      const differs = inA && inB ? mask[(y * shared.width + x) * 4 + 3] > 0 : true;
      if (differs) {
        flags[y * width + x] = 1;
        diffPixels++;
        picture.data.set([230, 0, 70, 255], at);
      } else {
        // A faded copy of the site gives the differences some context.
        const source = (y * b.width + x) * 4;
        const alpha = b.data[source + 3] / 255;
        const grey = (b.data[source] * 0.3 + b.data[source + 1] * 0.59 + b.data[source + 2] * 0.11) * alpha + 255 * (1 - alpha);
        const faded = Math.round(255 - (255 - grey) * 0.25);
        picture.data.set([faded, faded, faded, 255], at);
      }
    }
  }

  const compared = a.width * a.height + b.width * b.height - shared.width * shared.height;
  const diffRatio = diffPixels / compared;
  const sizeMatches = a.width === b.width && a.height === b.height;
  const verdict: Verdict =
    sizeMatches && diffRatio <= DEFAULT_MAX_DIFF_RATIO ? 'passed' : diffRatio <= REVIEW_MAX_DIFF_RATIO ? 'review' : 'failed';
  const regions = findRegions(flags, width, height);

  return {
    verdict,
    diffPixels,
    diffRatio,
    sizeMatches,
    designSize: { width: a.width, height: a.height },
    stageSize: { width: b.width, height: b.height },
    regionCount: regions.length,
    regions: regions.slice(0, most),
    diffImage: PNG.sync.write(picture),
  };
}
