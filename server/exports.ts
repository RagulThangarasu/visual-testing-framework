/**
 * Figma exports on disk, one folder per linked page or frame:
 *
 *   exports/<Page name>/
 *     index.json     what was exported, and when
 *     viewports.json which design, with which files, is used for desktop, tablet and mobile
 *     states.json    hover, active, focus and animations approved as expected
 *     variants.json  component sets, with the states Figma defines for them
 *     layers.json    every layer, in Figma's REST format (the checks read this)
 *     content.json   all text
 *     styles.json    fonts, colours, text and box styles
 *     images.json    image layers and the files they use
 *     design.json    everything the design uses: colours, text styles, effects, spacing, layers
 *     not-used.json  hidden or switched-off things, with the reason; never checked
 *     components.json components, their variants, styles and hover designs
 *     layout.json    position and size of every layer
 *     images/        image files from Figma
 *     design.png     the design picture, uploaded by hand
 *
 * A page with several frames has one sub-folder like this for each frame. A whole
 * file has <File name>/<Page name>/<Frame name>/, plus file.json (Figma's reply).
 * Designs added later are kept in Screenshots/ (pictures) and Added/<Device>/<Frame>/
 * (Figma frames, each with its own JSON). Before pages are combined, a copy of each
 * folder is kept in .combined/, and before a page is removed one is kept in .removed/.
 */
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { emptySpec, hex, readSpec, type FigmaNode, type Spec } from '../lib/baseline.ts';
import { collectStates, shadowText, type States } from '../lib/looks.ts';
import { describeDesign } from '../lib/extract.ts';
import type { Approved } from '../lib/approved.ts';
import { checkDesign, pngSize } from '../lib/design.ts';
import { InputError } from '../lib/errors.ts';
import { parseFigmaLink, WHOLE_FILE, type Layers } from '../lib/figma.ts';
import { SAME_WIDTH } from '../lib/devices.ts';
import { autoTarget, DEVICES, deviceOf, groupPages, type Device } from '../lib/pages.ts';

const FORMAT = 'visual-compare/export';
/** Changes when the derived files change, so exports made earlier are written again when the app starts. */
const DERIVED = 2;
const DERIVED_FILES = ['components.json', 'design.json', 'not-used.json', 'content.json', 'styles.json', 'images.json', 'layout.json'];

export type FrameEntry = {
  id: string;
  name: string;
  /** Figma page, for a whole-file export. */
  page?: string;
  /** Sub-folder, or "" when the export has a single frame. */
  folder: string;
  /** A screenshot added by hand for another screen size: a picture without layers. */
  picture?: boolean;
  /** A frame from another Figma link, added to a page of this export. */
  added?: boolean;
  /** The page an added design belongs to. */
  group?: string;
  /** The Figma file an added frame came from. */
  fileKey?: string;
  /** The viewport the design is for, decided by its width. */
  device?: Device;
  width: number;
  height: number;
  counts: { texts: number; boxes: number; images: number; layers: number };
  fonts: string[];
  colors: string[];
  design?: { width: number; height: number; scale: number; uploadedAt: string; note?: string };
};
export type ExportIndex = {
  format: typeof FORMAT;
  /** Which version of the derived files this folder holds. */
  derived?: number;
  name: string;
  fileName: string;
  fileKey?: string;
  nodeId: string;
  source: 'api' | 'plugin' | 'file';
  exportedAt: string;
  warnings: string[];
  frames: FrameEntry[];
  /** The site address of each page, as last checked. */
  urls?: Record<string, string>;
};

export type ExportStore = ReturnType<typeof createExportStore>;

/** A readable folder name that is safe on every system. */
function folderName(name: string, taken: (candidate: string) => boolean) {
  const base =
    name.replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/\s+/g, ' ').replace(/^[ .-]+|[ .-]+$/g, '').slice(0, 60) || 'Untitled';
  let candidate = base;
  for (let n = 2; taken(candidate); n++) candidate = `${base} (${n})`;
  return candidate;
}

const FRAME_FILES = [
  'design.json', 'not-used.json', 'layers.json', 'content.json', 'styles.json', 'images.json', 'layout.json', 'components.json',
  'variants.json', 'file.json', 'design.png',
];
export const MAX_ADDED = 6;
const DEVICE_FOLDER = { desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' };
/** Where an added Figma frame goes, so each device's JSON is easy to find. */
const addedFolder = (width: number) => `Added/${DEVICE_FOLDER[deviceOf(width)]}`;
/** Whether a picture this wide can be a frame's design at 1x, 2x or 3x. */
const fitsFrame = (picture: number, frame: number) => [1, 2, 3].find((s) => Math.abs(picture / frame - s) / s <= 0.05);
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const KINDS: Record<string, string> = { FILL: 'colour', TEXT: 'text', EFFECT: 'effect', GRID: 'grid' };

/** The file's named styles, components and component sets, one list each. */
function libraryJson(library: NonNullable<Layers['library']>) {
  const list = <T extends object>(map?: Record<string, T>) => Object.entries(map ?? {}).map(([id, value]) => ({ id, ...value }));
  return {
    format: 'visual-compare/library',
    about: 'Every named style, component and component set Figma lists for this file.',
    summary: { styles: Object.keys(library.styles ?? {}).length, components: Object.keys(library.components ?? {}).length, componentSets: Object.keys(library.componentSets ?? {}).length },
    styles: list(library.styles).map((s) => ({ ...s, kind: KINDS[(s as { styleType?: string }).styleType ?? ''] ?? (s as { styleType?: string }).styleType })),
    components: list(library.components),
    componentSets: list(library.componentSets),
  };
}

/** What was exported, and everything that was left out, so nothing is missing without being said. */
function coverageJson(layers: Layers, source: ExportIndex['source']) {
  const refs = new Set<string>();
  const sets = new Set<string>();
  const read = new Set<string>();
  for (const frame of layers.frames) {
    imageRefs(frame.document, frame.nodeImages ?? {}).forEach((ref) => refs.add(ref));
    frame.needs?.forEach((id) => sets.add(id));
    frame.variants?.forEach((v) => read.add(v.id));
  }
  return {
    format: 'visual-compare/coverage',
    exportedAt: new Date().toISOString(),
    source,
    frames: layers.frames.length,
    framesNotExported: layers.coverage?.truncated ?? 0,
    pages: layers.coverage?.pages.map((p) => ({
      page: p.name, framesExported: p.frames, hiddenFramesSkipped: p.hidden, otherLayersSkipped: p.other,
    })),
    images: { used: refs.size, saved: [...refs].filter((ref) => layers.images[ref]).length },
    sharedLibraryComponentSets: { needed: sets.size, read: [...sets].filter((id) => read.has(id)).length },
    warnings: layers.warnings,
  };
}

/** One page of a whole file: its frames, and the styles, components, fonts and colours they use. */
function pageJson(page: string, staging: string, own: { frame: Layers['frames'][number]; entry: FrameEntry }[]) {
  const styles = new Map<string, { name: string; kind: string; frames: number }>();
  const components = new Map<string, { name: string; variants: Set<string>; uses: number }>();
  const fonts = new Set<string>();
  const colours = new Set<string>();
  for (const { frame, entry } of own) {
    for (const style of Object.values((frame.styles ?? {}) as Record<string, { name?: string; styleType?: string }>)) {
      if (!style.name) continue;
      const known = styles.get(style.name) ?? { name: style.name, kind: KINDS[style.styleType ?? ''] ?? style.styleType ?? '', frames: 0 };
      known.frames++;
      styles.set(style.name, known);
    }
    try {
      const file = JSON.parse(readFileSync(path.join(staging, entry.folder, 'components.json'), 'utf8')) as { components: { name: string; variant: string }[] };
      for (const c of file.components) {
        const known = components.get(c.name) ?? { name: c.name, variants: new Set<string>(), uses: 0 };
        if (c.variant) known.variants.add(c.variant);
        known.uses++;
        components.set(c.name, known);
      }
    } catch {
      // a frame without a components file adds none
    }
    entry.fonts.forEach((f) => fonts.add(f));
    entry.colors.forEach((c) => colours.add(c));
  }
  const total = (key: keyof FrameEntry['counts']) => own.reduce((sum, { entry }) => sum + entry.counts[key], 0);
  return {
    format: 'visual-compare/page',
    page,
    summary: { frames: own.length, texts: total('texts'), boxes: total('boxes'), images: total('images'), layers: total('layers') },
    frames: own.map(({ entry }) => ({ id: entry.id, name: entry.name, width: entry.width, height: entry.height, folder: path.posix.basename(entry.folder), counts: entry.counts })),
    namedStyles: [...styles.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
    components: [...components.values()].map((c) => ({ name: c.name, uses: c.uses, variants: [...c.variants].sort() })).sort((a, b) => b.uses - a.uses),
    fonts: [...fonts].sort(),
    colours: [...colours].sort(),
  };
}

/** Image files keep their real type; Figma gives no extension. */
const extension = (data: Buffer) =>
  data.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : data[0] === 0xff && data[1] === 0xd8 ? 'jpg'
    : data.subarray(0, 3).toString() === 'GIF' ? 'gif' : data.subarray(8, 12).toString() === 'WEBP' ? 'webp' : 'bin';

function layout(node: FigmaNode, origin: { x: number; y: number }, parent?: string): object[] {
  if (node.visible === false) return [];
  const box = node.absoluteBoundingBox;
  const own = box
    ? [{
        id: node.id, name: node.name, type: node.type, parent,
        x: Math.round(box.x - origin.x), y: Math.round(box.y - origin.y),
        width: Math.round(box.width), height: Math.round(box.height),
      }]
    : [];
  return [...own, ...(node.children ?? []).flatMap((child) => layout(child, origin, node.id))];
}

function imageRefs(node: FigmaNode, nodeImages: Record<string, string[]>, found = new Set<string>()) {
  if (node.visible !== false) {
    for (const ref of nodeImages[node.id] ?? []) found.add(ref);
    for (const paint of node.fills ?? []) if (paint.type === 'IMAGE' && paint.imageRef) found.add(paint.imageRef);
    node.children?.forEach((child) => imageRefs(child, nodeImages, found));
  }
  return found;
}

/** A frame's components, saying which viewport they belong to. */
function componentsJson(frame: string, spec: Spec) {
  return json({
    viewport: { device: deviceOf(spec.size.width), ...spec.size },
    frame,
    components: spec.components.map((c) => ({
      name: c.name,
      variant: c.variant,
      text: c.text,
      section: c.section,
      ...c.box,
      style: styleJson(c.style),
      hover: c.hover && styleJson(c.hover),
      hoverTransitionMs: c.hoverLink?.duration,
    })),
  });
}

const styleJson = (s: Spec['components'][number]['style']) => ({
  background: s.background && hex(s.background),
  gradient: s.gradient?.map(hex),
  textColor: s.textColor && hex(s.textColor),
  border: s.border && { width: s.border.width, color: hex(s.border.color) },
  shadows: s.shadows.map(shadowText),
  underline: s.underline || undefined,
});

/** Writes one frame's JSON and image files, and describes it. */
/** The pictures of a frame saved in its folder, by Figma's reference. */
export function savedImages(dir: string, document: FigmaNode, nodeImages: Record<string, string[]>) {
  const files: Record<string, string> = {};
  const names = existsSync(path.join(dir, 'images')) ? readdirSync(path.join(dir, 'images')) : [];
  for (const ref of imageRefs(document, nodeImages)) {
    const stem = ref.replace(/[^\w-]/g, '_').slice(0, 80);
    const found = names.find((name) => name.startsWith(`${stem}.`));
    if (found) files[ref] = `images/${found}`;
  }
  return files;
}

export type FrameData = Layers['frames'][number];

/**
 * Every file made from a frame's layers, as text. They all come from the same
 * layers, so whichever way a frame is updated they are written together: none can
 * be left from an older version of the data.
 */
export function derivedFiles(frame: FrameData, files: Record<string, string>) {
  const nodeImages = frame.nodeImages ?? {};
  // The component states of the frame's own file say what hover and pressed look like.
  const states = collectStates([frame.document, ...(frame.variants ?? [])]);
  const spec = readSpec({ id: frame.id, name: frame.name, document: frame.document, nodeImages, styles: frame.styles }, { states });
  const elements = layout(frame.document, frame.document.absoluteBoundingBox!);
  const { design, notUsed } = describeDesign(frame);
  const text: Record<string, string> = {
    'components.json': componentsJson(frame.name, spec),
    'design.json': json(design),
    'not-used.json': json(notUsed),
    'content.json': json(spec.texts.map((t) => ({ layer: t.node, text: t.text, ...t.box }))),
    'styles.json': json({
      fonts: spec.fonts,
      colors: spec.colors,
      textStyles: spec.texts.map((t) => ({ layer: t.node, text: t.text, ...t.style, color: t.style.color && hex(t.style.color) })),
      boxStyles: spec.boxes.map((b) => ({
        layer: b.node,
        ...b.box,
        background: b.background && hex(b.background),
        radius: b.radius,
        border: b.border && { width: b.border.width, color: hex(b.border.color) },
      })),
      namedStyles: frame.styles ?? {},
    }),
    'images.json': json(spec.images.map((i) => ({ layer: i.node, ...i.box, file: (i.ref && files[i.ref]) || null }))),
    'layout.json': json(elements),
  };
  const summary = {
    id: frame.id,
    name: frame.name,
    ...spec.size,
    counts: { texts: spec.texts.length, boxes: spec.boxes.length, images: spec.images.length, layers: elements.length },
    fonts: spec.fonts,
    colors: spec.colors.slice(0, 24),
  };
  return { text, summary, spec };
}

/** Writes the derived files, and keeps `variants.json` as the update says: replaced, removed, or left if it said nothing. */
function writeDerived(dir: string, frame: FrameData, files: Record<string, string>) {
  const { text, summary } = derivedFiles(frame, files);
  for (const [name, content] of Object.entries(text)) writeFileSync(path.join(dir, name), content);
  const variants = path.join(dir, 'variants.json');
  if (frame.variants?.length) writeFileSync(variants, json(frame.variants));
  // An update that looked for component states and found none replaces what was there.
  else if (frame.variants) rmSync(variants, { force: true });
  return summary;
}

function writeLayers(dir: string, given: FrameData, images: Layers['images']) {
  mkdirSync(path.join(dir, 'images'), { recursive: true });
  // States the update did not look for stay as they are, and the files made from them agree with them.
  const earlier = path.join(dir, 'variants.json');
  const frame = given.variants === undefined && existsSync(earlier) ? { ...given, variants: JSON.parse(readFileSync(earlier, 'utf8')) as FigmaNode[] } : given;
  const nodeImages = frame.nodeImages ?? {};
  const files: Record<string, string> = {};
  for (const ref of imageRefs(frame.document, nodeImages)) {
    const data = images[ref];
    if (!data) continue;
    files[ref] = `images/${ref.replace(/[^\w-]/g, '_').slice(0, 80)}.${extension(data)}`;
    writeFileSync(path.join(dir, files[ref]), data);
  }
  const viewport = { device: deviceOf(Math.round(frame.document.absoluteBoundingBox!.width)), width: Math.round(frame.document.absoluteBoundingBox!.width), height: Math.round(frame.document.absoluteBoundingBox!.height) };
  writeFileSync(path.join(dir, 'layers.json'), json({ viewport, document: frame.document, styles: frame.styles, nodeImages }));
  // Pictures saved earlier stay, so a refresh without them still points at them.
  return writeDerived(dir, frame, { ...savedImages(dir, frame.document, nodeImages), ...files });
}

function extractedSummary(dir: string) {
  try {
    const read = (file: string) => (JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as { summary: Record<string, number> }).summary;
    return { used: read('design.json'), notUsed: read('not-used.json') };
  } catch {
    return undefined; // a screenshot, or data written by hand
  }
}

/** The plugin cannot know a file's key, so then the file's name has to agree. */
const sameFile = (key: string | undefined, name: string, layers: Layers) =>
  key && layers.fileKey ? key === layers.fileKey : letters(name) === letters(layers.fileName);

export function createExportStore(root: string) {
  const folder = (id: string) => path.join(root, id);

  function readIndex(id: string): ExportIndex | undefined {
    try {
      const index = JSON.parse(readFileSync(path.join(folder(id), 'index.json'), 'utf8')) as ExportIndex;
      return index.format === FORMAT && Array.isArray(index.frames) ? index : undefined;
    } catch {
      return undefined; // not an export folder, or damaged
    }
  }

  const ids = () =>
    existsSync(root)
      ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)
      : [];

  /** An id is only ever a folder that is really there, so it cannot point elsewhere. */
  function open(id: string): ExportIndex {
    const index = ids().includes(id) ? readIndex(id) : undefined;
    if (!index) throw new InputError('That export folder no longer exists', 404);
    return index;
  }

  function frameOf(id: string, frameId: unknown): { index: ExportIndex; frame: FrameEntry; dir: string } {
    const index = open(id);
    const frame = frameId ? index.frames.find((f) => f.id === frameId) : index.frames[0];
    if (!frame) throw new InputError('That frame is not in the export', 404);
    return { index, frame, dir: path.join(folder(id), frame.folder) };
  }

  function filesIn(directory: string, prefix = ''): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? filesIn(path.join(directory, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
    );
  }

  const write = (id: string, index: ExportIndex) => {
    for (const frame of index.frames) frame.device = deviceOf(frame.width);
    writeFileSync(path.join(folder(id), 'index.json'), json(index));
    writeViewports(id, index);
  };

  /** Says plainly which design and files belong to each viewport of each page. */
  function writeViewports(id: string, index: ExportIndex) {
    const pages = groupPages(index).map((page) => {
      const own = index.frames.filter((f) => page.frames.includes(f.id));
      const viewports = DEVICES.map((device) => [
        device,
        own
          .filter((f) => deviceOf(f.width) === device)
          .map((f) => {
            const within = (file: string) => (f.folder ? `${f.folder}/${file}` : file);
            const target = autoTarget(Math.min(4000, Math.max(240, f.width)));
            return {
              frame: f.name,
              width: f.width,
              height: f.height,
              source: f.picture ? 'screenshot' : 'figma',
              checkedOn: `${target.device}, ${target.browser}`,
              data: FRAME_FILES.filter((file) => file.endsWith('.json') && existsSync(path.join(folder(id), within(file)))).map(within),
              image: f.design ? within('design.png') : null,
            };
          }),
      ]);
      return { page: page.name, address: page.url || null, ...Object.fromEntries(viewports) };
    });
    writeFileSync(path.join(folder(id), 'viewports.json'), json({ format: 'visual-compare/viewports', pages }));
  }

  /** A new sub-folder inside an export. */
  function freeFolder(index: ExportIndex, parent: string, name: string, replacing?: FrameEntry) {
    const taken = (candidate: string) =>
      index.frames.some((f) => f !== replacing && f.folder.toLowerCase() === `${parent}/${candidate}`.toLowerCase());
    return `${parent}/${folderName(name, taken)}`;
  }

  /** Frames from different Figma files can share an id. */
  function freeId(index: ExportIndex, id: string) {
    let candidate = id;
    for (let n = 2; index.frames.some((f) => f.id === candidate); n++) candidate = `${id}~${n}`;
    return candidate;
  }

  type Approvals = { format: string; pages: Record<string, Partial<Record<Device, Approved>>> };
  function readApprovals(id: string): Approvals {
    const file = path.join(folder(id), 'states.json');
    const empty = { format: 'visual-compare/states', pages: {} };
    if (!existsSync(file)) return empty;
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as Approvals;
      return stored.pages && typeof stored.pages === 'object' ? stored : empty;
    } catch {
      throw new InputError('states.json is damaged. Fix it, or delete it to approve again', 409);
    }
  }

  /** A copy of an export as it is now; the name returned brings it back. */
  function backup(id: string) {
    const token = `${new Date().toISOString().replace(/[:.]/g, '-')} ${id}`;
    cpSync(folder(id), path.join(root, '.removed', token), { recursive: true });
    return token;
  }

  /** Takes designs out of an export, keeping a copy of the folder. */
  function removeFrames(id: string, frameIds: string[], pageKey?: string) {
    const token = backup(id);
    const index = open(id);
    const others = groupPages(index).filter((p) => p.key !== pageKey);
    const going = index.frames.filter((f) => frameIds.includes(f.id));
    index.frames = index.frames.filter((f) => !going.includes(f));
    if (!index.frames.length) {
      rmSync(folder(id), { recursive: true, force: true });
      return token;
    }
    // A link whose own frame is gone must be fetched again, not taken as already here.
    if (going.some((f) => !f.added && !f.picture && f.id === index.nodeId)) index.nodeId = `removed:${index.nodeId}`;
    for (const frame of going) {
      if (frame.folder) rmSync(path.join(folder(id), frame.folder), { recursive: true, force: true });
      // A frame at the top of the folder shares it with the other designs.
      else for (const file of [...FRAME_FILES, 'images']) rmSync(path.join(folder(id), file), { recursive: true, force: true });
    }
    if (pageKey !== undefined) delete index.urls?.[pageKey];
    // A page left on its own is filed differently; its address goes with it.
    for (const left of groupPages(index)) {
      const before = others.find((p) => p.frames.some((f) => left.frames.includes(f)));
      if (before?.url) index.urls = { ...index.urls, [left.key]: before.url };
    }
    write(id, index);
    return token;
  }

  const summary = (id: string) => ({ id, folder: folder(id), files: filesIn(folder(id)).sort(), ...open(id) });

  /**
   * Every hover design that can be found for an export: in its own frames, and in
   * other exports of the same Figma file (a components page, for example).
   */
  function states(id: string): States {
    const own = open(id);
    const related = ids().filter((other) => other !== id && own.fileKey && readIndex(other)?.fileKey === own.fileKey);
    const documents = [id, ...related].flatMap((each) =>
        open(each)
          .frames.filter((frame) => !frame.picture)
          .flatMap((frame) => {
            const read = (file: string) => JSON.parse(readFileSync(path.join(folder(each), frame.folder, file), 'utf8'));
            try {
              const sets = existsSync(path.join(folder(each), frame.folder, 'variants.json')) ? (read('variants.json') as FigmaNode[]) : [];
              const file = (name: string) => path.posix.join(each, frame.folder, name);
              return [
                { document: read('layers.json').document as FigmaNode, file: file('layers.json') },
                ...sets.map((document) => ({ document, file: file('variants.json') })),
              ];
            } catch {
              return []; // a damaged frame must not stop the others being checked
            }
          }),
    );
    const files = new Map<string, string>();
    const note = (node: FigmaNode, file: string) => {
      if (!files.has(node.id)) files.set(node.id, file);
      for (const child of node.children ?? []) note(child, file);
    };
    for (const { document, file } of documents) note(document, file);
    return { ...collectStates(documents.map((d) => d.document)), files };
  }

  /** The export a link or file would replace: the same node of the same Figma file. */
  const sameExport = (layers: Layers) =>
    ids().find((id) => {
      const index = readIndex(id);
      return index && index.nodeId === layers.nodeId && sameFile(index.fileKey, index.fileName, layers);
    });

  /**
   * One design for each width of a page: a screenshot beside a Figma frame of its
   * width becomes that frame's picture, or is dropped when the frame has one.
   */
  function tidy(id: string) {
    const index = open(id);
    for (const page of groupPages(index)) {
      const own = index.frames.filter((f) => page.frames.includes(f.id));
      for (const shot of own.filter((f) => f.picture)) {
        const twin = own
          .filter((f) => !f.picture && Math.abs(f.width - shot.width) <= SAME_WIDTH)
          .sort((a, b) => Number(Boolean(a.design)) - Number(Boolean(b.design)))[0];
        if (!twin) continue;
        if (!twin.design) {
          const scale = shot.design && fitsFrame(shot.design.width, twin.width);
          if (!scale) continue;
          cpSync(path.join(folder(id), shot.folder, 'design.png'), path.join(folder(id), twin.folder, 'design.png'));
          twin.design = { ...shot.design!, scale };
        }
        index.frames = index.frames.filter((f) => f !== shot);
        rmSync(path.join(folder(id), shot.folder), { recursive: true, force: true });
      }
    }
    write(id, index);
  }

  /** Copies one frame's own files; a root frame shares its folder with others. */
  function copyFiles(from: string, to: string) {
    mkdirSync(to, { recursive: true });
    for (const file of [...FRAME_FILES, 'images']) {
      if (existsSync(path.join(from, file))) cpSync(path.join(from, file), path.join(to, file), { recursive: true });
    }
  }

  return {
    summary,
    states,
    sameExport,

    /**
     * Removes a page: its designs, JSON and pictures. A copy of the folder is kept in
     * .removed/, and the name returned brings it back.
     */
    removePage(id: string, pageKey: string): string {
      const page = groupPages(open(id)).find((p) => p.key === pageKey);
      if (!page) throw new InputError('That page is not in the export', 404);
      return removeFrames(id, page.frames, pageKey);
    },

    /** Deletes one design of a page, with its JSON and image. It can be brought back. */
    removeDesign(id: string, frameId: unknown): string {
      return removeFrames(id, [frameOf(id, frameId).frame.id]);
    },

    /** Every export folder, by name. */
    stored(): string[] {
      if (!existsSync(root)) return [];
      return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
    },

    /** Removes a whole export, keeping a copy; the name returned brings it back. */
    removeExport(id: string): string {
      if (!this.stored().includes(id)) throw new InputError('That export is not there', 404);
      const token = backup(id);
      rmSync(folder(id), { recursive: true, force: true });
      return token;
    },

    /** How many safety copies are kept, of removed or combined pages. */
    copies(): number {
      return ['.removed', '.combined'].reduce((sum, name) => sum + (existsSync(path.join(root, name)) ? readdirSync(path.join(root, name)).length : 0), 0);
    },

    /** Deletes the safety copies for good. */
    emptyCopies() {
      for (const name of ['.removed', '.combined']) rmSync(path.join(root, name), { recursive: true, force: true });
    },

    /** Brings back what removing a page took away. */
    restorePage(token: unknown) {
      const kept = path.join(root, '.removed');
      // Only a name that is really in that folder, so it cannot point elsewhere.
      const found = typeof token === 'string' && existsSync(kept) && readdirSync(kept).includes(token);
      if (!found) throw new InputError('That removed page is no longer available', 404);
      const id = token.slice(token.indexOf(' ') + 1);
      const read = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as ExportIndex;
      // Never write over something imported since.
      if (existsSync(folder(id)) && read(folder(id)).exportedAt !== read(path.join(kept, token)).exportedAt) {
        throw new InputError(`“${id}” has been imported again since. The removed copy is in exports/.removed`, 409);
      }
      rmSync(folder(id), { recursive: true, force: true });
      renameSync(path.join(kept, token), folder(id));
    },

    /** What has been approved for one page on one kind of device. */
    approved(id: string, pageKey: string, device: Device): Approved | undefined {
      return readApprovals(id).pages[pageKey]?.[device];
    },

    /**
     * Records a person's verdict: what is as expected, and what is not working.
     * A newer verdict on the same element or click replaces the earlier one.
     */
    review(id: string, pageKey: string, device: Device, add: Approved) {
      open(id);
      const stored = readApprovals(id);
      const page = (stored.pages[pageKey] ??= {});
      const before = page[device] ?? { elements: [], animations: [] };
      /** The old entries without those judged again. */
      const without = <T extends { key: string }>(old: T[] = [], judged: { key: string }[] = []) => old.filter((o) => !judged.some((j) => j.key === o.key));
      const merged = <T extends { key: string }>(old: T[] = [], news: T[] = []) => [...without(old, news), ...news];
      const refused = add.rejected ?? [];
      const of = (kind: 'element' | 'click') => refused.filter((r) => r.kind === kind);
      page[device] = {
        elements: without(merged(before.elements, add.elements), of('element')),
        animations: merged(before.animations, add.animations),
        clicks: without(merged(before.clicks, add.clicks), of('click')),
        rejected: merged(without(without(before.rejected, add.elements), add.clicks), refused),
      };
      writeFileSync(path.join(folder(id), 'states.json'), json(stored));
    },

    /** Forgets what was approved for a page; a copy of the folder is kept. */
    resetApprovals(id: string, pageKey: string): string {
      const stored = readApprovals(id);
      if (!stored.pages[pageKey]) throw new InputError('Nothing has been approved for this page', 404);
      const token = backup(id);
      delete stored.pages[pageKey];
      writeFileSync(path.join(folder(id), 'states.json'), json(stored));
      return token;
    },

    /** The files of one page, design by design, with where each one is. */
    pageFiles(id: string, pageKey: string) {
      const index = open(id);
      const page = groupPages(index).find((p) => p.key === pageKey);
      if (!page) throw new InputError('That page is not in the export', 404);
      const describe = (relative: string) => {
        const found = statSync(path.join(folder(id), relative));
        return { path: relative, name: path.basename(relative), size: found.size, modified: found.mtime.toISOString() };
      };
      const designs = index.frames
        .filter((f) => page.frames.includes(f.id))
        .map((frame) => ({
          frameId: frame.id,
          name: frame.name,
          width: frame.width,
          device: deviceOf(frame.width),
          picture: Boolean(frame.picture),
          folder: path.join(folder(id), frame.folder),
          /** Whether Figma can be asked for it again. */
          fromFigma: !frame.picture && Boolean(frame.fileKey ?? index.fileKey),
          /** What was found in use, and what was left out. */
          extracted: extractedSummary(path.join(folder(id), frame.folder)),
          files: FRAME_FILES.map((file) => (frame.folder ? `${frame.folder}/${file}` : file))
            .filter((file) => existsSync(path.join(folder(id), file)))
            .map(describe),
        }));
      return {
        folder: folder(id),
        designs,
        // A single frame's file.json is listed with the frame.
        shared: ['index.json', 'viewports.json', 'states.json', 'coverage.json', 'library.json', ...(designs.some((d) => d.folder === folder(id)) ? [] : ['file.json'])]
          .filter((file) => existsSync(path.join(folder(id), file))).map(describe),
      };
    },

    /** One file of an export. Only a file that is really listed can be read. */
    readFile(id: string, relative: string): Buffer {
      open(id);
      if (!filesIn(folder(id)).includes(relative)) throw new InputError('That file is not in the export', 404);
      return readFileSync(path.join(folder(id), relative));
    },

    /** The Figma link that fetches a frame's data again. */
    figmaLink(id: string, frameId: unknown): string {
      const { index, frame } = frameOf(id, frameId);
      const key = frame.fileKey ?? index.fileKey;
      if (frame.picture || !key) throw new InputError('This design did not come from a Figma link. Import it again to update it', 409);
      // A frame added from its own link is fetched by itself; others by the link they came with.
      const node = frame.added ? frame.id.split('~')[0] : index.nodeId.replace('removed:', '');
      const address = `https://www.figma.com/design/${key}/file`;
      return node === WHOLE_FILE ? address : `${address}?node-id=${node.replaceAll(':', '-')}`;
    },

    /**
     * Replaces a frame's layers with an edited layers.json and rewrites the other
     * JSON files from it. The folder as it was is kept, and the name returned
     * brings it back.
     */
    replaceLayers(id: string, frameId: unknown, input: unknown): string {
      const { index, frame, dir } = frameOf(id, frameId);
      const given = (input ?? {}) as { document?: FigmaNode; styles?: unknown; nodeImages?: Record<string, string[]> };
      const box = given.document?.absoluteBoundingBox;
      if (frame.picture) throw new InputError('A screenshot has no layer data', 409);
      if (!box || !(box.width >= 50) || !(box.height >= 50)) {
        throw new InputError('This is not a layers.json: it needs a "document" with its size (absoluteBoundingBox)');
      }
      const document = given.document!;
      const replacement = { id: document.id ?? frame.id, name: document.name ?? frame.name, document, styles: given.styles, nodeImages: given.nodeImages };
      readSpec(replacement); // refuses layers the checks could not read
      const token = backup(id);
      // The image files already saved are kept; only the JSON is written again.
      // The component states are not part of layers.json, so they stay as they are.
      const states = path.join(dir, 'variants.json');
      if (existsSync(states)) Object.assign(replacement, { variants: JSON.parse(readFileSync(states, 'utf8')) as FigmaNode[] });
      const written = writeLayers(dir, replacement, {});
      Object.assign(frame, written, { id: frame.id });
      write(id, index);
      return token;
    },

    /** Gives exports made earlier the viewport files, without changing what they hold. */
    /**
     * Makes every derived file agree with the layers, for exports made by an earlier
     * version of the app or with a file missing. Nothing but derived files is touched:
     * not the layers, pictures, approvals or addresses.
     */
    describeViewports() {
      for (const id of ids()) {
        const index = readIndex(id);
        if (!index) continue;
        try {
          for (const frame of index.frames.filter((f) => !f.picture)) {
            const dir = path.join(folder(id), frame.folder);
            const stale = index.derived !== DERIVED || DERIVED_FILES.some((file) => !existsSync(path.join(dir, file)));
            if (!stale) continue;
            const layers = JSON.parse(readFileSync(path.join(dir, 'layers.json'), 'utf8'));
            const states = path.join(dir, 'variants.json');
            const data: FrameData = {
              id: frame.id, name: frame.name, document: layers.document, styles: layers.styles, nodeImages: layers.nodeImages,
              variants: existsSync(states) ? JSON.parse(readFileSync(states, 'utf8')) : undefined,
            };
            const summary = writeDerived(dir, data, savedImages(dir, data.document, layers.nodeImages ?? {}));
            Object.assign(frame, { counts: summary.counts, fonts: summary.fonts, colors: summary.colors });
          }
          index.derived = DERIVED;
          write(id, index);
        } catch {
          // A damaged export is reported when it is used.
        }
      }
    },

    /** The export holding, as an added frame, what a link points to. */
    holderOfAdded(layers: Layers): string | undefined {
      if (layers.frames.length !== 1) return;
      return ids().find((id) =>
        readIndex(id)?.frames.some(
          (f) => f.added && f.id.split('~')[0] === layers.frames[0].id && sameFile(f.fileKey, readIndex(id)!.fileName, layers),
        ),
      );
    },

    /** Fresh Figma data for an added frame, keeping its picture. */
    refreshAdded(id: string, layers: Layers) {
      const index = open(id);
      const [frame] = layers.frames;
      const entry = index.frames.find((f) => f.added && f.id.split('~')[0] === frame.id && sameFile(f.fileKey, index.fileName, layers))!;
      const written = writeLayers(path.join(folder(id), entry.folder), frame, layers.images);
      if (layers.raw) writeFileSync(path.join(folder(id), entry.folder, 'file.json'), json(layers.raw));
      Object.assign(entry, written, { id: entry.id });
      write(id, index);
    },

    /**
     * Moves one page's designs, with their JSON and pictures, into another page.
     * The same frame is kept once. Both folders are copied to .combined/ first.
     */
    combine(into: string, intoPage: string, from: string, fromPage: string) {
      const target = open(into);
      const source = open(from);
      const wanted = groupPages(target).find((p) => p.key === intoPage);
      const moving = groupPages(source).find((p) => p.key === fromPage);
      if (!wanted || !moving) throw new InputError('That page is not in the export', 404);
      if (into === from && intoPage === fromPage) throw new InputError('Choose two different pages');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      for (const id of new Set([into, from])) cpSync(folder(id), path.join(root, '.combined', `${stamp} ${id}`), { recursive: true });

      const frames = source.frames.filter((f) => moving.frames.includes(f.id));
      // Within one export only the page a design belongs to changes.
      if (into === from) {
        for (const frame of frames) Object.assign(frame, { added: frame.picture ? undefined : true, group: intoPage });
        write(into, source);
        return tidy(into);
      }
      const origin = new Map(frames.map((f) => [f, path.join(folder(from), f.folder)]));
      for (const frame of frames) {
        const here = target.frames.filter((f) => wanted.frames.includes(f.id) || f.group === intoPage);
        const fileKey = frame.fileKey ?? source.fileKey;
        const twin = frame.picture
          ? here.find((f) => f.picture && f.width === frame.width)
          : here.find((f) => !f.picture && f.id.split('~')[0] === frame.id.split('~')[0] && (f.fileKey ?? target.fileKey) === fileKey);
        if (twin) {
          if (!twin.design && frame.design) {
            cpSync(path.join(origin.get(frame)!, 'design.png'), path.join(folder(into), twin.folder, 'design.png'));
            twin.design = frame.design;
          }
          continue;
        }
        const sub = freeFolder(target, frame.picture ? 'Screenshots' : addedFolder(frame.width), frame.name);
        copyFiles(origin.get(frame)!, path.join(folder(into), sub));
        target.frames.push({
          ...frame, id: freeId(target, frame.id), folder: sub, group: intoPage, added: frame.picture ? undefined : true, fileKey,
        });
        write(into, target);
      }
      const address = source.urls?.[fromPage];
      if (address && !target.urls?.[intoPage]) target.urls = { ...target.urls, [intoPage]: address };
      // Approvals move with their page; the target's own come first.
      const moved = readApprovals(from).pages[fromPage];
      if (moved) {
        const stored = readApprovals(into);
        stored.pages[intoPage] = { ...moved, ...stored.pages[intoPage] };
        writeFileSync(path.join(folder(into), 'states.json'), json(stored));
      }
      write(into, target);

      source.frames = source.frames.filter((f) => !frames.includes(f));
      if (!source.frames.length) rmSync(folder(from), { recursive: true, force: true });
      else {
        for (const frame of frames) {
          if (frame.folder) rmSync(origin.get(frame)!, { recursive: true, force: true });
          else for (const file of [...FRAME_FILES, 'images']) rmSync(path.join(folder(from), file), { recursive: true, force: true });
        }
        write(from, source);
      }
      tidy(into);
    },

    /** The names of the components placed in some frames, as Figma has them. */
    componentNames(id: string, frames: string[]) {
      const names = new Set<string>();
      for (const frame of open(id).frames) {
        if (frame.picture || !frames.includes(frame.id)) continue;
        try {
          const file = JSON.parse(readFileSync(path.join(folder(id), frame.folder, 'components.json'), 'utf8')) as { components: { name: string }[] };
          for (const c of file.components) names.add(c.name);
        } catch {
          // a frame without a components file adds none
        }
      }
      return [...names].sort((a, b) => a.localeCompare(b));
    },

    /** The components of one page's Figma designs, listed for each viewport. */
    components(id: string, pageKey?: string) {
      const known = states(id);
      const index = open(id);
      const page = pageKey === undefined ? undefined : groupPages(index).find((p) => p.key === pageKey);
      if (pageKey !== undefined && !page) throw new InputError('That page is not in the export', 404);
      type Entry = {
        name: string; variant: string; uses: number; hover: boolean; effects: boolean; gradient: boolean;
        /** What was read for the first use of it: the values the site has to match. */
        text?: string; section?: string;
        /** Where it was read: the frame, its size, and the component's place in it. */
        where?: { frame: string; frameName: string; frameWidth: number; frameHeight: number; x: number; y: number };
        width?: number; height?: number; style?: ReturnType<typeof styleJson>; hoverStyle?: ReturnType<typeof styleJson>; transitionMs?: number;
      };
      return Object.fromEntries(
        DEVICES.map((device) => {
          const found = new Map<string, Entry>();
          const frames = index.frames.filter((f) => !f.picture && deviceOf(f.width) === device && (!page || page.frames.includes(f.id)));
          for (const frame of frames) {
            const layers = JSON.parse(readFileSync(path.join(folder(id), frame.folder, 'layers.json'), 'utf8'));
            for (const item of readSpec({ id: frame.id, name: frame.name, document: layers.document }, { states: known }).components) {
              const key = `${item.name}\n${item.variant}`;
              const entry = found.get(key) ?? { name: item.name, variant: item.variant, uses: 0, hover: false, effects: false, gradient: false };
              if (!entry.uses) Object.assign(entry, { section: item.section, where: { frame: frame.id, frameName: frame.name, frameWidth: Math.round(frame.width), frameHeight: Math.round(frame.height), x: Math.round(item.box.x), y: Math.round(item.box.y) }, text: item.text, width: item.box.width, height: item.box.height, style: styleJson(item.style), hoverStyle: item.hover && styleJson(item.hover), transitionMs: item.hoverLink?.duration });
              entry.uses++;
              entry.hover ||= Boolean(item.hover);
              entry.effects ||= item.style.shadows.length > 0;
              entry.gradient ||= Boolean(item.style.gradient);
              found.set(key, entry);
            }
          }
          return [device, [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || b.uses - a.uses)];
        }),
      ) as Record<Device, Entry[]>;
    },

    /** Newest first. */
    list: () =>
      ids()
        .filter((id) => readIndex(id))
        .map(summary)
        .sort((a, b) => b.exportedAt.localeCompare(a.exportedAt)),

    /** An earlier export of what a link points to, so Figma need not be asked again. */
    /**
     * The saved JSON of what a link points to, even a layer inside an exported
     * frame, so Figma need not be asked for it again.
     */
    findNode(link: string) {
      const { fileKey, nodeId } = parseFigmaLink(link);
      const within = (node: FigmaNode, id: string): FigmaNode | undefined => {
        if (node.id === id) return node;
        for (const child of node.children ?? []) {
          const found = within(child, id);
          if (found) return found;
        }
      };
      for (const id of ids()) {
        const index = readIndex(id);
        if (!index) continue;
        // A link to the whole file, or to the page that was imported, covers every frame of it.
        const whole = index.fileKey === fileKey && index.nodeId === (nodeId ?? WHOLE_FILE);
        if (!nodeId && !whole) continue;
        const found: { folder: string; document: FigmaNode; styles?: unknown }[] = [];
        for (const frame of index.frames) {
          if (frame.picture || (frame.fileKey ?? index.fileKey) !== fileKey) continue;
          try {
            const layers = JSON.parse(readFileSync(path.join(folder(id), frame.folder, 'layers.json'), 'utf8'));
            const document = whole && !frame.added ? (layers.document as FigmaNode) : within(layers.document, nodeId!);
            if (document) found.push({ folder: frame.folder, document, styles: layers.styles });
          } catch {
            // a damaged frame is not used
          }
        }
        if (found.length) {
          return { id, name: found.length === 1 ? found[0].document.name : index.name, fileName: index.fileName, folders: found.map((f) => f.folder), frames: found };
        }
      }
    },

    /** The folder an export's files are in, and those files. */
    foldersOf: (id: string) => ({ path: folder(id), folders: open(id).frames.filter((f) => !f.picture).map((f) => f.folder) }),
    frameFiles(id: string, folders: string[]) {
      open(id);
      // The reply as received sits at the top of a folder with several frames.
      const names = new Set(['file.json', ...folders.flatMap((sub) => FRAME_FILES.map((name) => path.posix.join(sub, name)))]);
      return [...names].flatMap((relative) => {
        const file = path.join(folder(id), relative);
        return existsSync(file) ? [{ path: relative, size: statSync(file).size }] : [];
      });
    },

    findByLink(link: string): string | undefined {
      const { fileKey, nodeId = WHOLE_FILE } = parseFigmaLink(link);
      const name = letters(decodeURIComponent(new URL(link).pathname.split('/').filter(Boolean).pop() ?? ''));
      const covers = (index: ExportIndex) => index.nodeId === nodeId || index.frames.some((f) => f.id.split('~')[0] === nodeId);
      return ids().find((id) => {
        const index = readIndex(id);
        if (!index || !covers(index)) return false;
        // Imported files have no file key, so the file name in the link must agree.
        return index.fileKey ? index.fileKey === fileKey : name !== '' && letters(index.fileName) === name;
      });
    },

    /** Writes the folder. Exporting the same thing again replaces it, keeping design pictures. */
    save(layers: Layers, source: ExportIndex['source']): string {
      const same = sameExport(layers);
      const taken = (name: string) => ids().some((id) => id.toLowerCase() === name.toLowerCase());
      const id = same ?? folderName(layers.name, taken);
      const previous = same ? readIndex(same) : undefined;
      const staging = path.join(root, `.writing-${id}`);
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });

      const used = new Set<string>();
      const unique = (name: string, parent = '') => {
        const found = folderName(name, (candidate) => used.has(path.posix.join(parent, candidate).toLowerCase()));
        used.add(path.posix.join(parent, found).toLowerCase());
        return path.posix.join(parent, found);
      };
      const pages = new Map<string, string>();
      if (layers.raw) writeFileSync(path.join(staging, 'file.json'), json(layers.raw));
      const frames = layers.frames.map((frame) => {
        let sub = '';
        if (frame.page !== undefined) {
          if (!pages.has(frame.page)) pages.set(frame.page, unique(frame.page));
          sub = unique(frame.name, pages.get(frame.page));
        } else if (layers.frames.length > 1) {
          sub = unique(frame.name);
        }
        const dir = path.join(staging, sub);
        // An update that did not look for component states (a plugin or saved file) keeps the earlier ones.
        const before = previous?.frames.find((f) => f.id === frame.id);
        const earlier = before && path.join(folder(id), before.folder, 'variants.json');
        const old = earlier && existsSync(earlier) ? (JSON.parse(readFileSync(earlier, 'utf8')) as FigmaNode[]) : undefined;
        let variants = frame.variants;
        if (variants === undefined) variants = old;
        // Some states could not be read this time: those read earlier stay.
        else if (frame.variantsPartial && old) variants = [...variants, ...old.filter((o) => !variants!.some((v) => v.id === o.id))];
        const written = writeLayers(dir, variants === frame.variants ? frame : { ...frame, variants }, layers.images);
        if (frame.variantsPartial === undefined) delete (frame as { needs?: string[] }).needs;

        // Keep a picture uploaded earlier; a picture in the export replaces it.
        let design = before?.design;
        const target = path.join(dir, 'design.png');
        if (frame.png) {
          const size = checkDesign(frame.png);
          writeFileSync(target, frame.png);
          design = { ...size, scale: 1, uploadedAt: new Date().toISOString() };
        } else if (design) {
          const kept = path.join(folder(id), before!.folder, 'design.png');
          if (existsSync(kept)) writeFileSync(target, readFileSync(kept));
          else design = undefined;
        }

        const entry: FrameEntry = { ...written, page: frame.page, folder: sub, design };
        return entry;
      });

      // What the whole export holds and what it leaves out, and each page on its own.
      if (layers.library) writeFileSync(path.join(staging, 'library.json'), json(libraryJson(layers.library)));
      writeFileSync(path.join(staging, 'coverage.json'), json(coverageJson(layers, source)));
      for (const [page, sub] of pages) {
        const own = layers.frames.flatMap((f, i) => (f.page === page ? [{ frame: f, entry: frames[i] }] : []));
        writeFileSync(path.join(staging, sub, 'page.json'), json(pageJson(page, staging, own)));
      }

      const index: ExportIndex = {
        format: FORMAT,
        derived: DERIVED,
        name: layers.name,
        fileName: layers.fileName,
        // A file from the plugin has no file key; the one known for this export is kept.
        fileKey: layers.fileKey ?? previous?.fileKey,
        nodeId: layers.nodeId,
        source,
        exportedAt: new Date().toISOString(),
        warnings: layers.warnings,
        frames,
      };
      // Designs added by hand are not part of this link's data, so they are carried over.
      for (const extra of previous?.frames.filter((f) => f.picture || f.added) ?? []) {
        const kept = path.join(folder(id), extra.folder);
        if (!existsSync(kept) || frames.some((f) => f.id === extra.id)) continue;
        cpSync(kept, path.join(staging, extra.folder), { recursive: true });
        index.frames.push(extra);
      }
      index.urls = previous?.urls;
      const approvals = path.join(folder(id), 'states.json');
      if (previous && existsSync(approvals)) cpSync(approvals, path.join(staging, 'states.json'));
      for (const frame of index.frames) frame.device = deviceOf(frame.width);
      writeFileSync(path.join(staging, 'index.json'), json(index));
      rmSync(folder(id), { recursive: true, force: true });
      renameSync(staging, folder(id));
      writeViewports(id, index);
      return id;
    },

    /** Stores the picture downloaded from Figma, working out its export scale. */
    saveDesign(id: string, frameId: unknown, png: Buffer) {
      const { index, frame, dir } = frameOf(id, frameId);
      const size = checkDesign(png);
      const ratio = size.width / frame.width;
      const scale = [1, 2, 3].find((s) => Math.abs(ratio - s) / s <= 0.05);
      if (!scale) {
        throw new InputError(
          `This picture is ${size.width} × ${size.height}, but "${frame.name}" is ${frame.width} × ${frame.height}. ` +
            'Export that frame from Figma as PNG at 1x or 2x',
        );
      }
      const exact = Math.abs(size.width - frame.width * scale) <= scale * 2 && Math.abs(size.height - frame.height * scale) <= scale * 2;
      const note = exact
        ? undefined
        : `The picture is ${size.width} × ${size.height}; the frame at ${scale}x would be ${frame.width * scale} × ${frame.height * scale}. ` +
          'Shadows or content outside the frame can cause this and will show as differences';
      writeFileSync(path.join(dir, 'design.png'), png);
      frame.design = { ...size, scale, uploadedAt: new Date().toISOString(), note };
      write(id, index);
    },

    /** A design screenshot for a screen the Figma export has no frame for. */
    addPicture(id: string, name: string, width: number, png: Buffer, group?: string): string {
      const index = open(id);
      if (!Number.isInteger(width) || width < 240 || width > 4000) throw new InputError('Choose a screen from 240 to 4000 wide');
      // A picture for a width the Figma data already has belongs to that frame.
      const members = group === undefined ? undefined : groupPages(index).find((p) => p.key === group)?.frames;
      const twin = index.frames
        .filter((f) => !f.picture && (!members || members.includes(f.id)) && Math.abs(f.width - width) <= SAME_WIDTH)
        .sort((a, b) => Math.abs(a.width - width) - Math.abs(b.width - width) || Number(Boolean(a.design)) - Number(Boolean(b.design)))[0];
      if (twin) {
        this.saveDesign(id, twin.id, png);
        return twin.id;
      }
      const size = checkDesign(png);
      const ratio = size.width / width;
      const scale = [1, 2, 3].find((s) => Math.abs(ratio - s) / s <= 0.03);
      if (!scale) {
        throw new InputError(`This picture is ${size.width} wide. For a ${width}px screen it should be ${width}, ${width * 2} or ${width * 3} wide`);
      }
      const label = name.replace(/\.png$/i, '').replace(/\s+/g, ' ').trim().slice(0, 60) || `Screenshot ${width}`;
      // One screenshot for each width of each page: a newer one replaces it.
      const previous = index.frames.find((f) => f.picture && f.width === width && (f.group ?? '') === (group ?? ''));
      const sub = freeFolder(index, 'Screenshots', label, previous);
      if (previous) rmSync(path.join(folder(id), previous.folder), { recursive: true, force: true });
      const frame: FrameEntry = {
        id: previous?.id ?? `shot-${width}-${randomUUID().slice(0, 8)}`,
        name: label,
        folder: sub,
        picture: true,
        group,
        width,
        height: Math.round(size.height / scale),
        counts: { texts: 0, boxes: 0, images: 0, layers: 0 },
        fonts: [],
        colors: [],
        design: { ...size, scale, uploadedAt: new Date().toISOString() },
      };
      mkdirSync(path.join(folder(id), sub), { recursive: true });
      writeFileSync(path.join(folder(id), sub, 'design.png'), png);
      index.frames = [...index.frames.filter((f) => f !== previous), frame];
      write(id, index);
      return frame.id;
    },

    /** Adds the frames of another Figma link to a page of this export. */
    addFrames(id: string, layers: Layers, group: string): string[] {
      const index = open(id);
      if (layers.frames.length > MAX_ADDED) throw new InputError(`That link holds ${layers.frames.length} frames. Link the one frame to add`);
      return layers.frames.map((frame) => {
        const entryId = freeId(index, frame.id);
        const sub = freeFolder(index, addedFolder(frame.document.absoluteBoundingBox!.width), frame.name);
        const dir = path.join(folder(id), sub);
        const written = writeLayers(dir, frame, layers.images);
        if (layers.raw) writeFileSync(path.join(dir, 'file.json'), json(layers.raw));
        let design: FrameEntry['design'];
        if (frame.png) {
          writeFileSync(path.join(dir, 'design.png'), frame.png);
          design = { ...checkDesign(frame.png), scale: 1, uploadedAt: new Date().toISOString() };
        }
        index.frames.push({ ...written, id: entryId, folder: sub, added: true, group, design, fileKey: layers.fileKey });
        write(id, index);
        return entryId;
      }).map((added) => (tidy(id), added));
    },

    /** Adds frames already exported to another folder, so Figma need not be asked again. */
    copyFrames(from: string, nodeId: string | undefined, id: string, group: string): string[] {
      const source = open(from);
      const index = open(id);
      const named = source.frames.filter((f) => f.id === nodeId);
      const wanted = (named.length ? named : source.frames).filter((f) => !f.picture);
      if (wanted.length > MAX_ADDED) throw new InputError(`That link holds ${wanted.length} frames. Link the one frame to add`);
      return wanted.map((frame) => {
        const entryId = freeId(index, frame.id);
        const sub = freeFolder(index, addedFolder(frame.width), frame.name);
        // A single-frame folder also holds the index and other designs, which stay behind.
        copyFiles(path.join(folder(from), frame.folder), path.join(folder(id), sub));
        index.frames.push({ ...frame, id: entryId, folder: sub, added: true, group, fileKey: frame.fileKey ?? source.fileKey });
        write(id, index);
        return entryId;
      }).map((added) => (tidy(id), added));
    },

    /** Takes away the design picture of a frame; its Figma data stays. */
    clearDesign(id: string, frameId: unknown) {
      const { index, frame, dir } = frameOf(id, frameId);
      if (frame.picture) return this.removeFrame(id, frameId);
      rmSync(path.join(dir, 'design.png'), { force: true });
      delete frame.design;
      write(id, index);
    },

    /** Removes a design that was added by hand: a screenshot, or a frame from another link. */
    removeFrame(id: string, frameId: unknown) {
      const { index, frame, dir } = frameOf(id, frameId);
      if (!frame.picture && !frame.added) throw new InputError('Only designs added by hand can be removed', 409);
      index.frames = index.frames.filter((f) => f.id !== frame.id);
      rmSync(dir, { recursive: true, force: true });
      write(id, index);
    },

    setUrl(id: string, page: string, url: string) {
      const index = open(id);
      if (index.urls?.[page] === url) return;
      index.urls = { ...index.urls, [page]: url };
      write(id, index);
    },

    /** Everything needed to check one frame. */
    load(id: string, frameId: unknown) {
      const { index, frame, dir } = frameOf(id, frameId);
      const picture = path.join(dir, 'design.png');
      let spec: Spec;
      if (frame.picture) {
        spec = emptySpec({ width: frame.width, height: frame.height });
      } else {
        const layers = JSON.parse(readFileSync(path.join(dir, 'layers.json'), 'utf8'));
        spec = readSpec(
          { id: frame.id, name: frame.name, document: layers.document, nodeImages: layers.nodeImages, styles: layers.styles },
          { states: states(id) },
        );
      }
      return {
        index,
        frame,
        spec,
        design: frame.design && existsSync(picture) ? readFileSync(picture) : undefined,
      };
    },

    /** A frame's layers as exported. */
    layers(id: string, frameId: unknown) {
      const { frame, dir } = frameOf(id, frameId);
      const layers = JSON.parse(readFileSync(path.join(dir, 'layers.json'), 'utf8'));
      return { id: frame.id, name: frame.name, document: layers.document, nodeImages: layers.nodeImages };
    },

    designImage(id: string, frameId: unknown): Buffer {
      const { dir } = frameOf(id, frameId);
      const picture = path.join(dir, 'design.png');
      if (!existsSync(picture)) throw new InputError('No design picture yet', 404);
      pngSize(readFileSync(picture));
      return readFileSync(picture);
    },

    /** The whole folder, ready to be zipped. */
    files: (id: string) => {
      open(id);
      return filesIn(folder(id))
        .sort()
        .map((name) => ({ name: `${id}/${name}`, data: readFileSync(path.join(folder(id), name)) }))
        .filter((file) => statSync(path.join(root, file.name)).isFile());
    },
  };
}
