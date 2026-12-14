/**
 * The colours written inside the SVG pictures a page shows, such as a logo. Styles
 * of the page say nothing about them, yet they are colours of the site.
 */
import type { Rect, Rgba } from './baseline.ts';
import type { Picture } from './pictures.ts';

export type DrawnColor = { color: Rgba; picture: string; box: Rect };

const NAMED: Record<string, string> = { black: '#000000', white: '#ffffff' };
const PAINT = /(?:fill|stroke|stop-color|flood-color|(?<![-\w])color)\s*[=:]\s*["']?\s*(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|black\b|white\b)/gi;

function parse(written: string): Rgba | undefined {
  const text = NAMED[written.toLowerCase()] ?? written;
  if (text.startsWith('#')) {
    const hex = text.length <= 5 ? [...text.slice(1)].map((c) => c + c).join('') : text.slice(1);
    if (hex.length !== 6 && hex.length !== 8) return;
    const part = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return [part(0), part(2), part(4), hex.length === 8 ? part(6) / 255 : 1];
  }
  const [r, g, b, a = 1] = text.match(/[\d.]+/g)?.map(Number) ?? [];
  return b === undefined ? undefined : [r, g, b, a];
}

export function colorsIn(svg: string): Rgba[] {
  const found = new Map<string, Rgba>();
  for (const [, written] of svg.matchAll(PAINT)) {
    const color = parse(written);
    if (color && color[3] > 0.05) found.set(color.join(), color);
  }
  return [...found.values()].slice(0, 200);
}

/** The text of an SVG written into its address. */
function inline(src: string): string | undefined {
  const [, base64, data] = src.match(/^data:image\/svg\+xml[^,]*?(;base64)?,(.*)$/s) ?? [];
  if (data === undefined) return;
  try {
    return base64 ? Buffer.from(data, 'base64').toString('utf8') : decodeURIComponent(data);
  } catch {
    return data;
  }
}

/** `files` holds the SVG files the browser received, by address. */
export function drawnColors(pictures: Picture[], files: Map<string, string>): DrawnColor[] {
  return pictures.flatMap((picture) => {
    const svg = picture.src && (files.get(picture.src.split('#')[0]) ?? inline(picture.src));
    return svg ? colorsIn(svg).map((color) => ({ color, picture: picture.name, box: picture.box })) : [];
  });
}
