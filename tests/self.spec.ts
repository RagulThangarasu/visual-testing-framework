/** Tests for the tool itself: the comparer and the Figma export. */
import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { PNG } from 'pngjs';
import { compare } from '../lib/compare.ts';
import { exportFrames } from '../scripts/figma-export.ts';

function solid(width: number, height: number, value: number): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([value, value, value, 255], i);
  return PNG.sync.write(png);
}

test.describe('compare', () => {
  test('identical images have no diff', () => {
    expect(compare(solid(4, 4, 0), solid(4, 4, 0), 0.03)).toMatchObject({ sizeMatches: true, diffPixels: 0 });
  });
  test('changed pixels are counted', () => {
    expect(compare(solid(4, 4, 0), solid(4, 4, 255), 0.03)).toMatchObject({ diffPixels: 16, diffRatio: 1 });
  });
  test('different sizes are reported', () => {
    expect(compare(solid(4, 4, 0), solid(5, 4, 0), 0.03)).toMatchObject({ sizeMatches: false, actualSize: '5x4' });
  });
  test('ignored areas are left out of the count and the ratio', () => {
    const half = { x: 0, y: 0, width: 4, height: 2 };
    expect(compare(solid(4, 4, 0), solid(4, 4, 255), 0.03, [half])).toMatchObject({ diffPixels: 8, diffRatio: 1 });
  });
  test('areas outside the image are clipped', () => {
    const outside = { x: -2, y: -2, width: 4, height: 4 };
    expect(compare(solid(4, 4, 0), solid(4, 4, 255), 0.03, [outside])).toMatchObject({ diffPixels: 12 });
  });
  test('masking everything is an error, not a pass', () => {
    const all = { x: 0, y: 0, width: 4, height: 4 };
    expect(() => compare(solid(4, 4, 0), solid(4, 4, 255), 0.03, [all])).toThrow('nothing would be compared');
  });
});

// A fake Figma API: no network and no real token.
function fakeFigma(nodeNames: string[], png: Buffer) {
  const tokensSent: Record<string, string | undefined> = {};
  const fake = (async (input: string, init?: { headers?: Record<string, string> }) => {
    const url = new URL(input);
    tokensSent[url.host] = init?.headers?.['X-Figma-Token'];
    if (url.pathname.startsWith('/v1/files/')) {
      const children = nodeNames.map((name, i) => ({ id: `1:${i}`, name, type: 'FRAME' }));
      return Response.json({ document: { id: '0:0', name: 'doc', type: 'DOCUMENT', children } });
    }
    if (url.pathname.startsWith('/v1/images/')) {
      return Response.json({ images: { '1:0': 'https://cdn.example.test/frame.png' } });
    }
    return new Response(new Uint8Array(png));
  }) as typeof fetch;
  return { fake, tokensSent };
}

const frames = [{ name: 'Home/Desktop', viewport: { width: 4, height: 4 } }];

test.describe('figma export', () => {
  test('writes frames by name and keeps the token on the API host', async ({}, testInfo) => {
    const outDir = testInfo.outputPath('figma');
    const { fake, tokensSent } = fakeFigma(['Home/Desktop'], solid(4, 4, 0));
    await exportFrames({ token: 't', fileKey: 'k', frames, outDir, fetch: fake });

    expect(existsSync(`${outDir}/Home/Desktop.png`)).toBe(true);
    expect(tokensSent).toEqual({ 'api.figma.com': 't', 'cdn.example.test': undefined });
  });

  for (const [label, names, png, message] of [
    ['a missing frame', [], solid(4, 4, 0), 'found 0 frames'],
    ['a duplicated frame', ['Home/Desktop', 'Home/Desktop'], solid(4, 4, 0), 'found 2 frames'],
    ['a wrong frame size', ['Home/Desktop'], solid(8, 4, 0), 'Figma frame is 8x4'],
  ] as const) {
    test(`rejects ${label} and writes nothing`, async ({}, testInfo) => {
      const outDir = testInfo.outputPath('figma');
      const { fake } = fakeFigma([...names], png);
      await expect(exportFrames({ token: 't', fileKey: 'k', frames, outDir, fetch: fake })).rejects.toThrow(message);
      expect(existsSync(outDir)).toBe(false);
    });
  }
});
