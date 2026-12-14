/**
 * Downloads the design for every "figma" target in targets.ts. Targets with a
 * `figmaUrl` are fetched by that link; the others are found by frame name inside
 * FIGMA_FILE_KEY.
 *
 *   FIGMA_TOKEN=... FIGMA_FILE_KEY=... npm run figma:export
 *
 * Nothing is written unless every download succeeds and every name-matched frame
 * is found exactly once at the expected size, so a half-finished sync cannot
 * leave mixed references behind.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { fetchFrame } from '../lib/figma.ts';
import { targets, type Target } from '../targets.ts';

type Node = { id: string; name: string; type: string; children?: Node[] };

export async function exportFrames(options: {
  token: string;
  fileKey: string;
  frames: Pick<Target, 'name' | 'viewport' | 'selector' | 'fullPage'>[];
  outDir: string;
  fetch?: typeof fetch;
}): Promise<void> {
  const { token, fileKey, outDir } = options;
  const http = options.fetch ?? fetch;

  async function api<T>(url: string): Promise<T> {
    const response = await http(`https://api.figma.com${url}`, { headers: { 'X-Figma-Token': token } });
    if (!response.ok) throw new Error(`Figma API ${response.status} for ${url.split('?')[0]}`);
    return (await response.json()) as T;
  }

  const file = await api<{ document: Node }>(`/v1/files/${encodeURIComponent(fileKey)}?depth=4`);
  const wanted = new Set(options.frames.map((f) => f.name));
  const found = new Map<string, string[]>();
  (function walk(node: Node) {
    if (wanted.has(node.name) && (node.type === 'FRAME' || node.type === 'COMPONENT')) {
      found.set(node.name, [...(found.get(node.name) ?? []), node.id]);
    }
    node.children?.forEach(walk);
  })(file.document);

  const problems = options.frames.flatMap(({ name }) => {
    const count = found.get(name)?.length ?? 0;
    return count === 1 ? [] : [`${name}: found ${count} frames, expected 1`];
  });
  if (problems.length) throw new Error(`Cannot export:\n${problems.join('\n')}`);

  const ids = options.frames.map((f) => found.get(f.name)![0]);
  const query = new URLSearchParams({ ids: ids.join(','), format: 'png', scale: '1', use_absolute_bounds: 'true' });
  const { images } = await api<{ images: Record<string, string | null> }>(
    `/v1/images/${encodeURIComponent(fileKey)}?${query}`,
  );

  const downloads = await Promise.all(
    options.frames.map(async (frame, index) => {
      const url = images[ids[index]];
      if (!url) throw new Error(`${frame.name}: Figma could not render this frame`);
      // Pre-signed storage URL: deliberately requested without the token.
      const response = await http(url);
      if (!response.ok) throw new Error(`${frame.name}: download failed (${response.status})`);
      const data = Buffer.from(await response.arrayBuffer());
      const { width, height } = PNG.sync.read(data);
      // An element or full-page capture has no size known in advance.
      const { viewport } = frame;
      const wrongWidth = !frame.selector && width !== viewport.width;
      const wrongHeight = !frame.selector && !frame.fullPage && height !== viewport.height;
      if (wrongWidth || wrongHeight) {
        throw new Error(
          `${frame.name}: Figma frame is ${width}x${height}, viewport is ${viewport.width}x${viewport.height}`,
        );
      }
      return { file: path.join(outDir, `${frame.name}.png`), data };
    }),
  );

  for (const { file: destination, data } of downloads) {
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, data);
  }
}

if (import.meta.main) {
  const { FIGMA_TOKEN: token, FIGMA_FILE_KEY: fileKey } = process.env;
  const frames = targets.filter((t) => t.reference === 'figma');
  const linked = frames.filter((t) => t.figmaUrl);
  const named = frames.filter((t) => !t.figmaUrl);
  const problem = !token
    ? 'Set FIGMA_TOKEN.'
    : frames.length === 0
      ? 'No "figma" targets in targets.ts.'
      : named.length && !fileKey
        ? `Set FIGMA_FILE_KEY, or add a Figma link to: ${named.map((t) => t.name).join(', ')}`
        : undefined;
  if (problem) {
    console.error(problem);
    process.exit(1);
  }

  const downloads: { name: string; data: Buffer }[] = [];
  for (const { name, figmaUrl } of linked) {
    downloads.push({ name, data: await fetchFrame({ token: token!, link: figmaUrl! }) });
  }
  if (named.length) await exportFrames({ token: token!, fileKey: fileKey!, frames: named, outDir: 'references/figma' });
  for (const { name, data } of downloads) {
    const destination = path.join('references/figma', `${name}.png`);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, data);
  }
  console.log(`Exported ${frames.length} designs to references/figma/`);
}
