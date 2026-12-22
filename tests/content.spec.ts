/** Pixel areas that differ only because content changed a block's height. */
import { expect, test } from '@playwright/test';
import type { Row } from '../lib/checks.ts';
import { contentDriven } from '../lib/content.ts';

const text = (design: Row['design'], site: Row['site'], ok = true): Row => ({
  area: 'content', section: 'Cards', element: 'Card text', property: 'Text', expected: 'Words', actual: 'Words', ok, design, site,
});
const region = { x: 0, y: 100, width: 400, height: 300, pixels: 5000 };

test('text that wraps onto more lines marks its area as content-driven', () => {
  const rows = [text({ x: 20, y: 120, width: 300, height: 60 }, { x: 20, y: 130, width: 300, height: 88 })];
  const [found] = contentDriven([region], rows, 1);
  expect(found).toMatchObject({ grew: 28 });
  expect(found!.note).toContain('28px taller on the site');
});

test('a block whose padding matches and whose height follows its content is content-driven', () => {
  const rows: Row[] = [{ area: 'size', section: 'Cards', element: 'Card', property: 'Padding (height follows content)', expected: '', actual: '', ok: true, design: { x: 10, y: 110, width: 300, height: 200 } }];
  expect(contentDriven([region], rows, 1)[0]).toBeDefined();
});

test('wrong wording, colours or fonts in the area keep it a real difference', () => {
  const grown = text({ x: 20, y: 120, width: 300, height: 60 }, { x: 20, y: 130, width: 300, height: 88 });
  for (const area of ['content', 'color', 'typography'] as const) {
    const wrong: Row = { ...grown, area, ok: false, property: 'Wording' };
    expect(contentDriven([region], [grown, wrong], 1)[0]).toBeUndefined();
  }
});

test('a small height change is rounding, and an area far from the text is not explained by it', () => {
  expect(contentDriven([region], [text({ x: 20, y: 120, width: 300, height: 60 }, { x: 20, y: 120, width: 300, height: 62 })], 1)[0]).toBeUndefined();
  expect(contentDriven([region], [text({ x: 20, y: 900, width: 300, height: 60 }, { x: 20, y: 900, width: 300, height: 90 })], 1)[0]).toBeUndefined();
});

test('areas are in picture pixels: a 2x picture is read in CSS pixels', () => {
  const rows = [text({ x: 10, y: 60, width: 150, height: 30 }, { x: 10, y: 60, width: 150, height: 60 })];
  expect(contentDriven([{ x: 0, y: 100, width: 400, height: 200, pixels: 10 }], rows, 2)[0]).toBeDefined();
});

test('a height set by the row or the content is not a fixed value; only FIXED is', async () => {
  const { hugsHeight } = await import('../lib/baseline.ts');
  expect(hugsHeight({ layoutSizingVertical: 'HUG' } as never)).toBe(true);
  expect(hugsHeight({ layoutSizingVertical: 'FILL' } as never)).toBe(true);
  expect(hugsHeight({ layoutSizingVertical: 'FIXED' } as never)).toBe(false);
  expect(hugsHeight({ layoutMode: 'VERTICAL', primaryAxisSizingMode: 'AUTO' } as never)).toBe(true);
  expect(hugsHeight({} as never)).toBeUndefined();
});

test('a hover design that draws only some of the icon layers passes when those colours are on the site', async () => {
  const { stateValues } = await import('../lib/effects.ts');
  const white: [number, number, number, number] = [255, 255, 255, 1];
  const blue: [number, number, number, number] = [120, 217, 232, 1];
  const style = (icon: (typeof white)[]) => ({ shadows: [], underline: false, icon, iconExact: true });
  const verdict = (wanted: (typeof white)[], found: (typeof white)[]) =>
    stateValues('hover', style([white, blue]), style(wanted), style(found)).find(([name]) => name.endsWith('icon colour'))?.[3];
  // The design draws the arrow (white) only; the site still has arrow and ring.
  expect(verdict([white], [white, blue])).toBe(true);
  // A colour the design draws and the site does not have is still wrong.
  expect(verdict([white], [blue])).toBe(false);
  // A design that draws every layer must match them all.
  expect(verdict([blue, blue], [white, blue])).toBe(false);
});
