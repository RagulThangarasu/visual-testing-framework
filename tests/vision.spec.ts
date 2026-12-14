import { expect, test } from '@playwright/test';
import { readSpec } from '../lib/baseline.ts';

test('text in a logo is found from what the page says about its pictures, never from a screenshot', async () => {
  const { namedByPicture } = await import('../lib/checks.ts');
  const box = { x: 0, y: 0, width: 10, height: 10 };
  const images = [{ box, words: 'Cloud Software Group logo' }, { box, words: undefined }];
  expect(namedByPicture('SOFTWAREGROUD', images)?.words).toBe('Cloud Software Group logo'); // a letter off
  expect(namedByPicture('SOFTWARE GROUP', images)?.words).toBe('Cloud Software Group logo');
  expect(namedByPicture('Careers', images)).toBeUndefined();
  expect(namedByPicture('Download the report', images)).toBeUndefined();
  expect(namedByPicture('SOFTWAREGROUP', [])).toBeUndefined();
});

test('a design made from a picture, with ids like v:1, is known as one and its guessed values are not compared', () => {
  const frame = {
    id: 'v:0', name: 'Home', document: { id: 'v:0', name: 'Home', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 800, height: 600 }, children: [] },
  };
  expect(readSpec(frame as never).approximate).toBe(true);
  const figma = { ...frame, id: '12:34', document: { ...frame.document, id: '12:34' } };
  expect(readSpec(figma as never).approximate).toBeUndefined();
});
