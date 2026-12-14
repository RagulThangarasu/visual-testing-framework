/** The exported JSON says clearly what a design uses, and what is ignored. */
import { expect, test } from '@playwright/test';
import { readSpec, type FigmaNode } from '../lib/baseline.ts';
import { describeDesign } from '../lib/extract.ts';

const color = (hex: string) => ({
  r: parseInt(hex.slice(0, 2), 16) / 255, g: parseInt(hex.slice(2, 4), 16) / 255, b: parseInt(hex.slice(4, 6), 16) / 255,
});
const fill = (hex: string, more = {}) => ({ type: 'SOLID', color: color(hex), ...more });
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const shadow = (visible: boolean, radius: number) => ({
  type: 'DROP_SHADOW', visible, radius, offset: { x: 0, y: 4 }, color: { r: 0, g: 0, b: 0, a: 0.25 },
});

const text = {
  id: '1:2', name: 'Title', type: 'TEXT', characters: 'Hello world', absoluteBoundingBox: box(20, 20, 200, 30),
  fills: [fill('111111')], styles: { text: 'S:heading', fill: 'S:ink' },
  style: { fontFamily: 'Inter', fontWeight: 400, fontSize: 24, lineHeightPx: 30 },
  // The last five letters use override 1; override 2 is left over from an old edit.
  characterStyleOverrides: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
  styleOverrideTable: {
    1: { fontFamily: 'Inter', fontWeight: 700, fills: [fill('2563eb')] },
    2: { fontFamily: 'Comic Sans', fontWeight: 900, fills: [fill('ff00ff')] },
  },
};
const card = {
  id: '1:3', name: 'Card', type: 'FRAME', layoutMode: 'VERTICAL', itemSpacing: 12,
  paddingTop: 16, paddingRight: 24, paddingBottom: 16, paddingLeft: 24, cornerRadius: 8, absoluteBoundingBox: box(20, 70, 300, 120),
  fills: [fill('f5f5f5'), fill('aa0000', { visible: false })], strokes: [fill('00aa00')], strokeWeight: 0,
  effects: [shadow(true, 12), shadow(false, 40)], boundVariables: { itemSpacing: { id: 'V:1' } },
  children: [{
    id: '1:4', name: 'Button', type: 'INSTANCE', componentId: 'C:rest', componentProperties: { State: { type: 'VARIANT', value: 'Default' } },
    absoluteBoundingBox: box(44, 90, 100, 40),
    fills: [{
      type: 'GRADIENT_LINEAR', gradientHandlePositions: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }],
      gradientStops: [{ position: 0, color: color('ff8800') }, { position: 1, color: color('8800ff') }],
    }],
  }],
};
const hidden = {
  id: '1:5', name: 'Old banner', type: 'FRAME', visible: false, absoluteBoundingBox: box(0, 0, 400, 50), fills: [fill('123456')],
  styles: { fill: 'S:old' },
  children: [{ id: '1:6', name: 'Old text', type: 'TEXT', characters: 'Sale', fills: [fill('654321')], absoluteBoundingBox: box(0, 0, 50, 20), style: { fontFamily: 'Papyrus' } }],
};
const faded = { id: '1:7', name: 'Ghost', type: 'RECTANGLE', opacity: 0, fills: [fill('abcdef')], absoluteBoundingBox: box(10, 200, 50, 50) };
const away = { id: '1:8', name: 'Parked', type: 'RECTANGLE', fills: [fill('fedcba')], absoluteBoundingBox: box(900, 10, 50, 50) };
const document = {
  id: '1:1', name: 'Home', type: 'FRAME', fills: [fill('ffffff')], absoluteBoundingBox: box(0, 0, 400, 300), clipsContent: true,
  children: [text, card, hidden, faded, away],
} as unknown as FigmaNode;
const frame = {
  name: 'Home', document,
  styles: { 'S:heading': { name: 'Heading/L', styleType: 'TEXT' }, 'S:ink': { name: 'Ink', styleType: 'FILL' }, 'S:old': { name: 'Old blue', styleType: 'FILL' } },
  variants: [{ id: 'set', name: 'Button', type: 'COMPONENT_SET', children: [{ id: 'C:rest', name: 'State=Default' }, { id: 'C:hover', name: 'State=Hover' }] }] as unknown as FigmaNode[],
};

test('lists everything the design uses', () => {
  const { design } = describeDesign(frame);
  expect(design.viewport).toEqual({ device: 'mobile', width: 400, height: 300 });
  expect(design.colors.map((c) => c.value).sort()).toEqual(['#000000 25%', '#111111', '#2563eb', '#f5f5f5', '#ffffff']);
  expect(design.colors.find((c) => c.value === '#111111')).toMatchObject({ usedFor: 'text', figmaStyle: 'Ink', layers: ['Title'] });
  expect(design.gradients).toMatchObject([{ type: 'linear', angle: 90, stops: [{ color: '#ff8800', position: 0 }, { color: '#8800ff', position: 1 }] }]);
  expect(design.fonts).toEqual(['Inter 400', 'Inter 700']);
  expect(design.textStyles).toMatchObject([
    { fontFamily: 'Inter', fontWeight: 400, fontSize: 24, lineHeight: 30, figmaStyle: 'Heading/L', samples: ['Hello world'] },
    { fontFamily: 'Inter', fontWeight: 700 },
  ]);
  expect(design.effects).toMatchObject([{ type: 'drop shadow', value: '0px 4px 12px 0px #000000 25%', uses: 1 }]);
  expect(design.corners).toMatchObject([{ radius: '8px' }]);
  expect(design.spacing).toMatchObject({ gaps: [{ gap: 12 }], padding: [{ padding: '16px 24px 16px 24px' }] });
  expect(design.borders).toEqual([]);
  expect(design.components).toMatchObject([{ name: 'Button', variant: 'State: Default', uses: 1 }]);
  expect(design.layers.map((l) => l.name)).toEqual(['Home', 'Title', 'Card', 'Button']);
  expect(design.layers[2]).toMatchObject({ variables: ['itemSpacing'], layout: { direction: 'vertical', gap: 12 } });
  expect(design.namedStyles.map((s) => s.name).sort()).toEqual(['Heading/L', 'Ink']);
  expect(design.summary).toMatchObject({ layersUsed: 4, layersNotUsed: 4, components: 1 });
});

test('lists what is ignored, with the reason', () => {
  const { notUsed } = describeDesign(frame);
  expect(notUsed.layers).toMatchObject([
    { name: 'Old banner', reason: 'hidden', layersInside: 1 },
    { name: 'Ghost', reason: 'fully transparent' },
    { name: 'Parked', reason: 'outside the frame' },
  ]);
  expect(notUsed.paints).toEqual([
    { layer: 'Card', kind: 'fill', value: '#aa0000', reason: 'switched off' },
    { layer: 'Card', kind: 'stroke', value: '#00aa00', reason: 'zero width' },
  ]);
  expect(notUsed.effects).toEqual([{ layer: 'Card', type: 'DROP_SHADOW', reason: 'switched off' }]);
  expect(notUsed.namedStyles).toEqual([{ name: 'Old blue', kind: 'FILL' }]);
  expect(notUsed.componentStates).toEqual([{ component: 'Button', placed: ['State=Default'], notPlaced: ['State=Hover'] }]);
});

test('checks nothing that is not used', () => {
  const spec = readSpec({ id: '1:1', name: 'Home', document });
  const unused = ['#aa0000', '#00aa00', '#ff00ff', '#123456', '#654321', '#abcdef', '#fedcba'];
  const checked = [...spec.colors, ...spec.palette.map((s) => `#${s.color.slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('')}`)];
  expect(checked.filter((c) => unused.includes(c))).toEqual([]);
  expect(spec.fonts).toEqual(['Inter 400', 'Inter 700']);
  expect(spec.texts.map((t) => t.text)).toEqual(['Hello world']);
  expect(spec.boxes.find((b) => b.node === 'Card')?.border).toBeUndefined();
});
