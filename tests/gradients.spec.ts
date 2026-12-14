import { expect, test } from '@playwright/test';
import type { FigmaNode } from '../lib/baseline.ts';
import { describeDesign } from '../lib/extract.ts';
import { gradientOf } from '../lib/looks.ts';

const colour = (r: number, g: number, b: number, a = 1) => ({ r, g, b, a });
const stops = (...list: ReturnType<typeof colour>[]) => list.map((color, i) => ({ position: i / (list.length - 1), color }));
const box = { x: 0, y: 0, width: 400, height: 200 };

test('every visible gradient of a layer is read, from the top down, until something opaque hides the rest', () => {
  const blue = stops(colour(0, 0, 1), colour(0, 0.5, 1));
  const red = stops(colour(1, 0, 0), colour(1, 0.5, 0));
  const both = gradientOf([{ type: 'GRADIENT_LINEAR', gradientStops: red }, { type: 'GRADIENT_LINEAR', gradientStops: blue }]);
  expect(both).toHaveLength(4); // the red one under the blue one is not lost
  const hidden = gradientOf([{ type: 'GRADIENT_LINEAR', gradientStops: red }, { type: 'SOLID', color: colour(1, 1, 1) }]);
  expect(hidden).toBeUndefined(); // an opaque white fill on top hides it
  const off = gradientOf([{ type: 'GRADIENT_LINEAR', gradientStops: red, visible: false }]);
  expect(off).toBeUndefined();
  const faint = gradientOf([{ type: 'GRADIENT_LINEAR', gradientStops: red }, { type: 'SOLID', color: colour(1, 1, 1, 0.3) }]);
  expect(faint).toHaveLength(2); // a see-through fill on top hides nothing
});

test('the design file lists each gradient with its kind, direction or centre, and its stops', () => {
  const layer: FigmaNode = {
    id: '1:2', name: 'Hero', type: 'FRAME', absoluteBoundingBox: { ...box },
    fills: [
      { type: 'GRADIENT_LINEAR', gradientStops: stops(colour(0, 0, 1), colour(1, 1, 1)), gradientHandlePositions: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }] },
      { type: 'GRADIENT_RADIAL', gradientStops: stops(colour(1, 0, 0), colour(1, 0, 0, 0)), gradientHandlePositions: [{ x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0.5, y: 1 }] },
    ],
  } as FigmaNode;
  const { design } = describeDesign({ name: 'Hero', document: layer });
  const found = (design as { gradients: { type: string; angle?: number; center?: { x: number; y: number }; stops: unknown[] }[] }).gradients;
  const linear = found.find((g) => g.type === 'linear')!;
  const radial = found.find((g) => g.type === 'radial')!;
  expect(linear.angle).toBe(90); // left to right
  expect(radial.angle).toBeUndefined(); // a radial gradient has no direction
  expect(radial.center).toEqual({ x: 50, y: 50 });
  expect(radial.stops).toHaveLength(2);
});
