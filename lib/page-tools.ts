/**
 * Helpers that run inside the checked page to turn computed styles into values.
 * Pass the handle from `pageTools` to `page.evaluate`.
 */
import type { JSHandle, Page } from '@playwright/test';
import type { Rgba } from './baseline.ts';
import type { Shadow } from './looks.ts';

export type Tools = {
  color: (value: string) => Rgba | undefined;
  shadows: (value: string) => Shadow[];
  filterShadows: (value: string) => Shadow[];
  blurOf: (value: string) => number | undefined;
  gradient: (value: string) => Rgba[] | undefined;
  label: (element: Element) => string;
};

export const pageTools = (page: Page): Promise<JSHandle<Tools>> =>
  page.evaluateHandle(() => {
    // Painting a pixel turns any CSS colour syntax (hsl, oklch…) into plain numbers.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const paint = canvas.getContext('2d', { willReadFrequently: true })!;
    const known = new Map<string, [number, number, number, number] | undefined>();
    const color = (value: string) => {
      if (!known.has(value)) {
        // The usual form is read exactly; painting loses precision in faint colours.
        const plain = value.match(/^rgba?\(\s*([\d.]+),?\s+([\d.]+),?\s+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/);
        let found: number[];
        if (plain) found = [Number(plain[1]), Number(plain[2]), Number(plain[3]), plain[4] === undefined ? 1 : Number(plain[4])];
        else {
          paint.clearRect(0, 0, 1, 1);
          paint.fillStyle = 'transparent';
          paint.fillStyle = value;
          paint.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
          found = [r, g, b, a / 255];
        }
        const [r, g, b, a] = found;
        known.set(value, a ? [Math.round(r), Math.round(g), Math.round(b), Math.round(a * 100) / 100] : undefined);
      }
      return known.get(value);
    };

    const COLOR = /(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]{3,8}\b/gi;
    const split = (value: string) => {
      const parts: string[] = [];
      let depth = 0;
      let from = 0;
      for (let i = 0; i < value.length; i++) {
        if (value[i] === '(') depth++;
        else if (value[i] === ')') depth--;
        else if (value[i] === ',' && !depth) {
          parts.push(value.slice(from, i));
          from = i + 1;
        }
      }
      return [...parts, value.slice(from)];
    };
    const shadow = (part: string) => {
      const found = part.match(COLOR)?.[0];
      const rest = part.replace(COLOR, '');
      const [x = 0, y = 0, blur = 0, spread = 0] = rest.match(/-?[\d.]+(?:e-?\d+)?px/g)?.map(parseFloat) ?? [];
      const c = found ? color(found) : undefined;
      // Frameworks often leave invisible placeholder shadows.
      return c && c[3] > 0.01 && (x || y || blur || spread) ? [{ inset: /\binset\b/.test(rest), x, y, blur, spread, color: c }] : [];
    };
    const shadows = (value: string) => (!value || value === 'none' ? [] : split(value).flatMap(shadow));
    /** The contents of each drop-shadow(…) in a filter. */
    const filterShadows = (value: string) => {
      const found = [];
      for (let at = value.indexOf('drop-shadow('); at >= 0; at = value.indexOf('drop-shadow(', at + 1)) {
        let depth = 0;
        let end = at + 'drop-shadow'.length;
        for (; end < value.length; end++) {
          if (value[end] === '(') depth++;
          else if (value[end] === ')' && !--depth) break;
        }
        found.push(...shadow(value.slice(at + 'drop-shadow('.length, end)));
      }
      return found;
    };
    const blurOf = (value: string) => {
      const found = value?.match(/(?<![-\w])blur\(([\d.]+)px\)/);
      return found && Number(found[1]) > 0 ? Number(found[1]) : undefined;
    };
    const gradient = (value: string) => {
      if (!value.includes('gradient(')) return undefined;
      const colors = (value.match(COLOR) ?? []).map(color).filter((c) => c !== undefined);
      return colors.length ? colors : undefined;
    };
    const label = (element: Element) => {
      const text = ((element as HTMLElement).innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
      const first = typeof element.className === 'string' ? element.className.trim().split(/\s+/)[0] : '';
      return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : first ? `.${first}` : ''}${text ? ` “${text}”` : ''}`;
    };
    return { color, shadows, filterShadows, blurOf, gradient, label };
  });
