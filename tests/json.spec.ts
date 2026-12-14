/** However an export is updated, every JSON file in its folder agrees with the layers. */
import { expect, test } from '@playwright/test';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { FigmaNode } from '../lib/baseline.ts';
import type { Layers } from '../lib/figma.ts';
import { createExportStore, derivedFiles, savedImages, type FrameData } from '../server/exports.ts';

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const paint = (blue: number) => [{ type: 'SOLID', color: { r: 0, g: 0, b: blue, a: 1 } }];
const text = (id: string, characters: string, y: number): FigmaNode => ({
  id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box(20, y, 200, 20), fills: paint(0),
  style: { fontFamily: 'Arial', fontSize: 16, fontWeight: 400, lineHeightPx: 20, letterSpacing: 0 },
});
const button: FigmaNode = {
  id: '2:1', name: 'Button', type: 'INSTANCE', componentId: 'C:1', absoluteBoundingBox: box(20, 100, 160, 40), fills: paint(0),
  componentProperties: { State: { type: 'VARIANT', value: 'Default' } }, children: [],
};
const page = (heading: string): FigmaNode => ({
  id: '1:1', name: 'Home', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), fills: paint(1), children: [text('1:2', heading, 20), button],
});
const variant = (id: string, name: string, blue: number): FigmaNode => ({ id, name, type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 160, 40), fills: paint(blue) });
const set: FigmaNode = { id: '3:1', name: 'Button', type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 160, 40), children: [variant('C:1', 'State=Default', 0), variant('C:2', 'State=Hover', 1)] };
const layers = (heading: string, variants?: FigmaNode[]): Layers => ({
  name: 'Home', fileName: 'Site', fileKey: 'AbC', nodeId: '1:1', images: {}, warnings: [],
  frames: [{ id: '1:1', name: 'Home', document: page(heading), styles: {}, variants }],
});

/** Reads a folder's layers and states, and makes every derived file again to compare with what is there. */
function mismatches(dir: string): string[] {
  const read = (name: string) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
  const own = read('layers.json');
  const frame: FrameData = {
    id: own.document.id, name: own.document.name, document: own.document, styles: own.styles, nodeImages: own.nodeImages,
    variants: existsSync(path.join(dir, 'variants.json')) ? read('variants.json') : undefined,
  };
  const { text: expected } = derivedFiles(frame, savedImages(dir, own.document, own.nodeImages ?? {}));
  return Object.entries(expected).filter(([name, content]) => !existsSync(path.join(dir, name)) || readFileSync(path.join(dir, name), 'utf8') !== content).map(([name]) => name);
}

test('every derived file is written again when an export is updated, however it is updated', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const id = store.save(layers('Welcome', [set]), 'api');
  const dir = path.join(folder, id);
  expect(mismatches(dir)).toEqual([]);
  // Hover designs of the component are in components.json, and the states in design.json's companion.
  expect(JSON.parse(readFileSync(path.join(dir, 'components.json'), 'utf8')).components[0]).toMatchObject({ name: 'Button' });
  expect(JSON.parse(readFileSync(path.join(dir, 'not-used.json'), 'utf8')).componentStates).toMatchObject([{ component: 'Button', notPlaced: ['State=Hover'] }]);

  // Exporting again with other layers replaces every file.
  store.save(layers('Welcome back', [set]), 'api');
  expect(mismatches(dir)).toEqual([]);
  expect(readFileSync(path.join(dir, 'content.json'), 'utf8')).toContain('Welcome back');
  expect(readFileSync(path.join(dir, 'layout.json'), 'utf8')).toContain('Welcome back');

  // Edited layers.json: all the others follow, and the component states stay.
  store.replaceLayers(id, '1:1', { document: page('Edited by hand'), styles: {} });
  expect(mismatches(dir)).toEqual([]);
  expect(readFileSync(path.join(dir, 'design.json'), 'utf8')).toContain('Edited by hand');
  expect(JSON.parse(readFileSync(path.join(dir, 'not-used.json'), 'utf8')).componentStates).toMatchObject([{ component: 'Button' }]);
  expect(existsSync(path.join(dir, 'variants.json'))).toBe(true);

  // An update that did not look for component states (a plugin file) keeps the earlier ones;
  // one that looked and found none removes them.
  store.save(layers('From the plugin', undefined), 'plugin');
  expect(existsSync(path.join(dir, 'variants.json'))).toBe(true);
  expect(mismatches(dir)).toEqual([]);
  store.save(layers('No states any more', []), 'api');
  expect(existsSync(path.join(dir, 'variants.json'))).toBe(false);
  expect(mismatches(dir)).toEqual([]);
  expect(JSON.parse(readFileSync(path.join(dir, 'not-used.json'), 'utf8')).componentStates).toEqual([]);
});

test('a frame added to a page, then updated, is rewritten as a whole', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const id = store.save(layers('Desktop home'), 'api');
  const phone = (heading: string): Layers => ({
    name: 'Phone', fileName: 'Site', fileKey: 'AbC', nodeId: '5:1', images: {}, warnings: [],
    frames: [{ id: '5:1', name: 'Phone', document: { ...page(heading), id: '5:1', name: 'Phone', absoluteBoundingBox: box(0, 0, 390, 700) }, styles: {}, variants: [set] }],
  });
  const [added] = store.addFrames(id, phone('Phone home'), '');
  const entry = store.summary(id).frames.find((f) => f.id === added)!;
  const dir = path.join(folder, id, entry.folder);
  expect(mismatches(dir)).toEqual([]);
  // An update that did not read component states keeps those it had, and the other files agree with them.
  const without = phone('Phone home, updated');
  without.frames[0].variants = undefined;
  store.refreshAdded(id, without);
  expect(existsSync(path.join(dir, 'variants.json'))).toBe(true);
  expect(mismatches(dir)).toEqual([]);
  store.refreshAdded(id, phone('Phone home, updated'));
  expect(mismatches(dir)).toEqual([]);
  expect(readFileSync(path.join(dir, 'content.json'), 'utf8')).toContain('updated');
  expect(store.summary(id).frames.find((f) => f.id === added)!.counts.texts).toBe(1);
});

test('an export made by an earlier version is brought up to date when the app starts, changing nothing else', async ({}, testInfo) => {
  const folder = testInfo.outputPath('exports');
  const store = createExportStore(folder);
  const id = store.save(layers('Welcome', [set]), 'api');
  const png = new PNG({ width: 400, height: 300 });
  png.data.fill(255);
  store.saveDesign(id, '1:1', PNG.sync.write(png));
  const dir = path.join(folder, id);
  const untouched = ['layers.json', 'variants.json', 'design.png', 'file.json'].filter((f) => existsSync(path.join(dir, f)));
  const before = Object.fromEntries(untouched.map((f) => [f, readFileSync(path.join(dir, f))]));

  // An older version: no stamp, an outdated file and a missing one.
  const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8'));
  delete index.derived;
  writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  writeFileSync(path.join(dir, 'components.json'), '{"old":true}');
  writeFileSync(path.join(dir, 'content.json'), '[]');
  rmSync(path.join(dir, 'design.json'));
  expect(mismatches(dir).sort()).toEqual(['components.json', 'content.json', 'design.json']);

  createExportStore(folder).describeViewports();
  expect(mismatches(dir)).toEqual([]);
  expect(JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')).derived).toBeGreaterThan(0);
  for (const [name, data] of Object.entries(before)) expect(readFileSync(path.join(dir, name)).equals(data), name).toBe(true);
  expect(readdirSync(dir).sort()).toEqual(expect.arrayContaining(['design.json', 'not-used.json', 'viewports.json']));
  void cpSync;
});
