import { checkDesign } from './design.ts';
import { PNG } from 'pngjs';
import type { FigmaNode } from './baseline.ts';
import { InputError } from './errors.ts';

/** The node id used for an export of a whole file: Figma's own id for the document. */
export const WHOLE_FILE = '0:0';

/**
 * Reads a Figma address. Without a node id it means the whole file: a file link,
 * or the API address https://api.figma.com/v1/files/<key>.
 */
export function parseFigmaLink(link: string): { fileKey: string; nodeId?: string } {
  const invalid = new InputError('Enter a Figma link: to a file, a page or a frame');
  if (!URL.canParse(link)) throw invalid;
  const url = new URL(link);
  if (url.protocol !== 'https:') throw invalid;
  const match =
    url.hostname === 'api.figma.com'
      ? url.pathname.match(/^\/v1\/files\/([A-Za-z0-9]+)(?:\/nodes)?\/?$/)
      : ['figma.com', 'www.figma.com'].includes(url.hostname)
        ? url.pathname.match(/^\/(?:design|file|proto)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?(?:\/|$)/)
        : null;
  if (!match) throw invalid;
  const raw = url.searchParams.get(url.hostname === 'api.figma.com' ? 'ids' : 'node-id');
  const nodeId = raw?.replaceAll('-', ':');
  if (nodeId && !/^I?\d+:\d+(;\d+:\d+)*$/.test(nodeId)) throw invalid;
  return { fileKey: match[2] ?? match[1], nodeId: nodeId === WHOLE_FILE ? undefined : nodeId };
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `${days} day${days === 1 ? '' : 's'}${rest ? ` ${rest} hour${rest === 1 ? '' : 's'}` : ''}`;
}

type Options = { token: string; link: string; fetch?: typeof fetch };

/** One authenticated call to the rate-limited Figma API. */
async function api<T>({ token, fetch: http = fetch }: Options, path: string): Promise<T> {
  let response: Response;
  try {
    response = await http(`https://api.figma.com${path}`, { headers: { 'X-Figma-Token': token } });
  } catch {
    throw new InputError('Could not reach Figma. Check your internet connection', 502);
  }
  if (response.status === 429) {
    const wait = Number(response.headers.get('retry-after'));
    // Figma says which kind of limit this is, which is what tells how to lift it.
    const seat = response.headers.get('x-figma-rate-limit-type');
    const plan = response.headers.get('x-figma-plan-tier');
    const why = [
      seat === 'low' ? 'your seat there is View or Collab, which allows only a few requests a month' : seat === 'high' ? 'your Dev or Full seat allows a set number of requests a minute' : '',
      plan ? `the file is on the ${plan === 'pro' ? 'Professional' : plan === 'org' ? 'Organization' : plan.charAt(0).toUpperCase() + plan.slice(1)} plan` : '',
    ].filter(Boolean).join(', and ');
    throw new InputError(
      `Figma's API limit for your account is used up${wait > 0 ? `. It resets in about ${duration(wait)}` : ''}. ` +
        `${why ? `Figma reports that ${why}. ` : ''}Use a Figma export file instead: it does not use the API`,
      429,
    );
  }
  if (response.status === 403) {
    const reason = ((await response.json().catch(() => ({}))) as { err?: string }).err;
    if (/expired/i.test(reason ?? '')) throw new InputError('Your Figma token has expired. Create a new one in Figma', 502);
    throw new InputError('Figma refused access. Check the token and its access to this file', 502);
  }
  if (response.status === 404) throw new InputError('Figma could not find that file. Check the link', 502);
  if (!response.ok) throw new InputError(`Figma API error ${response.status}`, 502);
  try {
    return (await response.json()) as T;
  } catch {
    throw new InputError('Figma\'s reply could not be read. The file may be too large: link one page instead', 502);
  }
}

/** Pre-signed storage address: deliberately requested without the token. */
async function download({ fetch: http = fetch }: Options, address: string): Promise<Buffer> {
  const response = await http(address);
  if (!response.ok) throw new InputError(`Figma image download failed (${response.status})`, 502);
  return Buffer.from(await response.arrayBuffer());
}

async function render(options: Options): Promise<Buffer> {
  const { fileKey, nodeId } = parseFigmaLink(options.link);
  if (!nodeId) throw new InputError('A picture needs a link to one frame');
  const query = new URLSearchParams({ ids: nodeId, format: 'png', scale: '1', use_absolute_bounds: 'true' });
  const { images } = await api<{ images: Record<string, string | null> }>(options, `/v1/images/${fileKey}?${query}`);
  if (!images[nodeId]) throw new InputError('Figma could not render that frame. Check the link', 502);
  const data = await download(options, images[nodeId]);
  PNG.sync.read(data);
  return data;
}

const MAX_PICTURES = 20;

/**
 * Gives each frame its 1x PNG, so nothing has to be saved from Figma by hand. One API call
 * for all of them. The JSON is kept even when a picture cannot be had.
 */
export async function addPictures(options: Options & { onStep?: (step: string) => void }, layers: Layers) {
  const { fileKey } = parseFigmaLink(options.link);
  const wanted = layers.frames.filter((f) => !f.png).slice(0, MAX_PICTURES);
  if (!wanted.length) return;
  try {
    options.onStep?.('Asking Figma for the design images');
    const query = new URLSearchParams({ ids: wanted.map((f) => f.id).join(','), format: 'png', scale: '1', use_absolute_bounds: 'true' });
    const { images } = await api<{ images: Record<string, string | null> }>(options, `/v1/images/${fileKey}?${query}`);
    for (const [index, frame] of wanted.entries()) {
      const address = images?.[frame.id];
      if (!address) continue;
      options.onStep?.(`Downloading design images (${index + 1} of ${wanted.length})`);
      const png = await download(options, address);
      checkDesign(png);
      frame.png = png;
    }
  } catch (error) {
    layers.warnings.push(`The design image was not downloaded, so add it by hand: ${error instanceof Error ? error.message : 'unknown reason'}`);
  }
}

/** Downloads one frame as a 1x PNG. Uses a single API call. */
export const fetchFrame = (options: Options) => render(options);

function imageRefs(node: FigmaNode, found = new Set<string>()) {
  if (node.visible !== false) {
    for (const paint of node.fills ?? []) if (paint.type === 'IMAGE' && paint.imageRef) found.add(paint.imageRef);
    node.children?.forEach((child) => imageRefs(child, found));
  }
  return found;
}

export type Layers = {
  /** The export folder is named after the linked file, page or frame. */
  name: string;
  fileName: string;
  fileKey?: string;
  nodeId: string;
  frames: {
    id: string;
    name: string;
    /** Set for a whole-file export, which groups frames by page. */
    page?: string;
    document: FigmaNode;
    styles?: unknown;
    nodeImages?: Record<string, string[]>;
    png?: Buffer;
    /** The component sets the frame's instances come from, with every state they define. */
    variants?: FigmaNode[];
    /** True when some of the frame's component sets could not be read, so earlier copies are kept. */
    variantsPartial?: boolean;
    /** Ids of shared library component sets the frame uses that are still to be read. */
    needs?: string[];
  }[];
  /** Image fill files, by Figma image reference. */
  images: Record<string, Buffer>;
  warnings: string[];
  /** Figma's reply exactly as it was received, saved as file.json. */
  raw?: unknown;
  /** The file's named styles, components and component sets, saved as library.json. */
  library?: Library;
  /** What was exported of each page, and what was left out. */
  coverage?: Coverage;
};

export type Library = {
  styles?: Record<string, { key?: string; name?: string; styleType?: string; description?: string }>;
  components?: Record<string, { key?: string; name?: string; description?: string; componentSetId?: string; remote?: boolean }>;
  componentSets?: Record<string, { key?: string; name?: string; description?: string }>;
};
/** For each page: frames exported, hidden frames skipped, and other top-level layers that are not frames. */
export type Coverage = { pages: { name: string; frames: number; hidden: number; other: Record<string, number> }[]; truncated?: number };

/** The named styles a layer and everything in it use. */
export function usedStyles(document: FigmaNode, styles: unknown) {
  const all = (styles ?? {}) as Record<string, unknown>;
  const used: Record<string, unknown> = {};
  (function walk(node: FigmaNode) {
    for (const id of Object.values(node.styles ?? {})) if (all[id]) used[id] = all[id];
    node.children?.forEach(walk);
  })(document);
  return used;
}

const libraryOf = (file: Library): Library => ({ styles: file.styles, components: file.components, componentSets: file.componentSets });

const FRAMES = ['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'GROUP'];
const MAX_FRAMES = 500;
const MAX_IMAGES = 1000;

/** The frames of a node: itself, or everything on a page or in a section. */
function framesOf(node: FigmaNode, inside = false): FigmaNode[] {
  if (node.visible === false) return [];
  if (node.type === 'CANVAS' || node.type === 'SECTION') return (node.children ?? []).flatMap((child) => framesOf(child, true));
  // Each variant of a component set is one state to check: "Button/Primary/Hover".
  if (node.type === 'COMPONENT_SET' && node.children?.length) {
    return node.children
      .filter((variant) => variant.visible !== false && variant.absoluteBoundingBox)
      .map((variant) => ({
        ...variant,
        name: [node.name, ...variant.name.split(',').map((pair) => pair.split('=').pop()!.trim())].join('/'),
      }));
  }
  return node.absoluteBoundingBox && (FRAMES.includes(node.type) || !inside) ? [node] : [];
}

function limit(frames: Layers['frames'], warnings: string[]) {
  if (!frames.length) throw new InputError('There are no frames to export there', 502);
  if (frames.length > MAX_FRAMES) warnings.push(`Only the first ${MAX_FRAMES} of ${frames.length} frames were exported`);
  return frames.slice(0, MAX_FRAMES);
}

type FileReply = Library & { name?: string; document?: FigmaNode };

/** What of a page's top level is not exported as a frame: hidden frames, and layers that are not frames. */
function scanPage(page: FigmaNode, exported: number): Coverage['pages'][number] {
  let hidden = 0;
  const other: Record<string, number> = {};
  const look = (node: FigmaNode) => {
    for (const child of node.children ?? []) {
      if (child.type === 'SECTION' && child.visible !== false) look(child);
      else if (child.visible === false) hidden++;
      else if (!FRAMES.includes(child.type)) other[child.type] = (other[child.type] ?? 0) + 1;
    }
  };
  look(page);
  return { name: page.name, frames: exported, hidden, other };
}

/** Turns the reply of GET /v1/files/:key into every frame, grouped by page. */
export function layersFromFile(reply: unknown, fileKey?: string): Layers {
  const file = (reply ?? {}) as FileReply;
  if (file.document?.type !== 'DOCUMENT' || !Array.isArray(file.document.children)) {
    throw new InputError('This is not a Figma file reply (GET /v1/files/<key>)');
  }
  const warnings: string[] = [];
  // The component sets that are in this file, found once.
  const local = new Map<string, FigmaNode>();
  (function find(node: FigmaNode) {
    if (node.type === 'COMPONENT_SET') local.set(node.id, node);
    node.children?.forEach(find);
  })(file.document);
  const coverage: Coverage = { pages: [] };
  const frames = file.document.children.flatMap((page) => {
    const found = framesOf(page, true).map((document) => {
      const wanted = setsUsed(document, file.components ?? {});
      const states = wanted.flatMap((id) => local.get(id) ?? []);
      const needs = wanted.filter((id) => !local.has(id));
      return {
        id: document.id, name: document.name, page: page.name, document, styles: usedStyles(document, file.styles),
        variants: states, ...(needs.length ? { variantsPartial: true, needs } : {}),
      };
    });
    coverage.pages.push(scanPage(page, found.length));
    return found;
  });
  const fileName = file.name ?? 'Figma file';
  const limited = limit(frames, warnings);
  if (limited.length < frames.length) coverage.truncated = frames.length - limited.length;
  return {
    name: fileName,
    fileName,
    fileKey,
    nodeId: WHOLE_FILE,
    frames: limited,
    images: {},
    warnings,
    raw: reply,
    library: libraryOf(file),
    coverage,
  };
}

type ComponentInfo = { componentSetId?: string; remote?: boolean };
type NodeReply = {
  document: FigmaNode; styles?: unknown; components?: Record<string, ComponentInfo>;
  /** The component sets the layers use, with the key that finds each one in its own file. */
  componentSets?: Record<string, { key?: string; name?: string }>;
};
const MAX_SETS = 50;
/** Shared libraries are read one component set at a time, so how many is limited. */
const MAX_LIBRARY_SETS = 30;
const MAX_LIBRARIES = 5;

/**
 * The states of components that come from a shared library: Figma gives the key of
 * each component set, which says which library file holds it, and that file is
 * asked for those sets. The person's token must be able to open the library.
 */
async function fetchLibraryStates(options: Options & { onStep?: (step: string) => void }, node: NodeReply, setIds: string[], warnings: string[]) {
  const keys = setIds.flatMap((id) => node.componentSets?.[id]?.key ?? []).slice(0, MAX_LIBRARY_SETS);
  let missing = setIds.length - keys.length;
  const byFile = new Map<string, string[]>();
  let reason = '';
  options.onStep?.('Finding the shared library of these components');
  for (const key of keys) {
    try {
      const found = await api<{ meta?: { file_key?: string; node_id?: string } }>(options, `/v1/component_sets/${encodeURIComponent(key)}`);
      const { file_key: file, node_id: id } = found.meta ?? {};
      if (!file || !id) throw new InputError('Figma did not say where a component set is');
      byFile.set(file, [...(byFile.get(file) ?? []), id]);
    } catch (error) {
      missing++;
      reason ||= error instanceof Error ? error.message : '';
    }
  }
  const documents: FigmaNode[] = [];
  for (const [file, ids] of [...byFile].slice(0, MAX_LIBRARIES)) {
    try {
      options.onStep?.('Reading component states from the shared library');
      const reply = await api<{ nodes: Record<string, NodeReply | null> }>(options, `/v1/files/${file}/nodes?${new URLSearchParams({ ids: ids.join(',') })}`);
      const found = Object.values(reply.nodes ?? {}).flatMap((set) => (set ? [set.document] : []));
      documents.push(...found);
      missing += ids.length - found.length;
    } catch (error) {
      missing += ids.length;
      reason ||= error instanceof Error ? error.message : '';
    }
  }
  missing += [...byFile].slice(MAX_LIBRARIES).reduce((sum, [, ids]) => sum + ids.length, 0);
  if (missing > 0) {
    warnings.push(
      `${missing} shared library component set${missing > 1 ? 's' : ''} could not be read, so ${missing > 1 ? 'their' : 'its'} hover and pressed designs are missing${reason ? `: ${reason}` : '. Your token needs access to the library file'}`,
    );
  }
  return documents;
}

function findIn(node: FigmaNode, id: string): FigmaNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findIn(child, id);
    if (found) return found;
  }
}

/** The component sets that the instances inside a layer come from, but that lie outside it. */
function setsUsed(node: FigmaNode, components: Record<string, ComponentInfo>) {
  const used = new Set<string>();
  const inside = new Set<string>();
  (function walk(layer: FigmaNode) {
    inside.add(layer.id);
    if (layer.type === 'INSTANCE' && layer.componentId) used.add(layer.componentId);
    layer.children?.forEach(walk);
  })(node);
  return [...new Set([...used].flatMap((id) => components[id]?.componentSetId ?? []))].filter((id) => !inside.has(id));
}

/**
 * A saved reply of the API, as `curl` writes it: GET /v1/files/:key for a whole
 * file, or /v1/files/:key/nodes?ids= for some layers of it. With the link it
 * belongs to, only the linked layer is taken from it, and it is known by that link.
 */
export function layersFromReply(reply: unknown, link?: string): Layers {
  const { fileKey, nodeId } = link ? parseFigmaLink(link) : { fileKey: undefined, nodeId: undefined };
  const file = (reply ?? {}) as FileReply & { nodes?: Record<string, NodeReply | null>; components?: Record<string, ComponentInfo> };
  type Wanted = NodeReply & { id: string; states: FigmaNode[]; missing: number };
  let wanted: Wanted[];
  if (file.nodes && typeof file.nodes === 'object') {
    const all = Object.entries(file.nodes).flatMap(([id, node]) => (node?.document ? [{ id, ...node }] : []));
    // Component sets asked for beside a layer carry its other states.
    const sets = all.filter((n) => n.document.type === 'COMPONENT_SET' && n.id !== nodeId);
    const layers = all.filter((n) => (nodeId ? n.id === nodeId : all.length === sets.length || !sets.includes(n)));
    wanted = layers.map((node) => {
      const needed = setsUsed(node.document, node.components ?? {});
      const states = sets.filter((s) => needed.includes(s.id)).map((s) => s.document);
      return { ...node, states, missing: needed.length - states.length };
    });
  } else {
    if (!nodeId) return layersFromFile(reply, fileKey);
    layersFromFile(reply); // says what is wrong when this is not a file reply
    const document = findIn(file.document!, nodeId);
    if (!document) wanted = [];
    else {
      const needed = setsUsed(document, file.components ?? {});
      const states = needed.flatMap((id) => findIn(file.document!, id) ?? []);
      wanted = [{ id: nodeId, document, styles: file.styles, states, missing: needed.length - states.length }];
    }
  }
  if (!wanted.length) {
    throw new InputError(nodeId ? `This file has no layer ${nodeId.replace(':', '-')}. Check that it is the reply for the file and layer in your link` : 'This reply holds no layers');
  }
  const warnings: string[] = [];
  const missing = wanted.reduce((sum, w) => sum + w.missing, 0);
  if (missing) warnings.push(`The hover and pressed designs of ${missing} component set${missing > 1 ? 's are' : ' is'} not in this file`);
  const frames = wanted.flatMap((node) =>
    framesOf(node.document).map((document) => ({
      id: document.id, name: document.name, document, styles: usedStyles(document, node.styles), variants: node.states.length ? node.states : undefined,
    })),
  );
  const fileName = file.name ?? 'Figma file';
  return {
    name: wanted.length === 1 ? wanted[0].document.name : fileName,
    fileName, fileKey, nodeId: nodeId ?? wanted[0].id, frames: limit(frames, warnings), images: {}, warnings, raw: reply,
    library: libraryOf({ ...file, ...(wanted[0] as Library) }),
  };
}

/**
 * A page holds instances in one state only. Their component sets hold the others
 * (hover, pressed, focus), so those are fetched too, with one more API call.
 */
async function fetchVariants(options: Options & { onStep?: (step: string) => void }, fileKey: string, node: NodeReply, warnings: string[]): Promise<FigmaNode[] | undefined> {
  const inside = new Set<string>();
  const used = new Set<string>();
  const walk = (layer: FigmaNode) => {
    inside.add(layer.id);
    if (layer.componentId) used.add(layer.componentId);
    layer.children?.forEach(walk);
  };
  walk(node.document);
  const info = [...used].map((id) => node.components?.[id]).filter((c) => c !== undefined);
  const library = [...new Set(info.filter((c) => c.remote && c.componentSetId).map((c) => c.componentSetId!))];
  const sets = [...new Set(info.filter((c) => !c.remote && c.componentSetId && !inside.has(c.componentSetId)).map((c) => c.componentSetId!))];
  const states: FigmaNode[] = [];
  // Left undefined when something could not be read, so an earlier copy is not wiped out by a partial one.
  let complete = true;
  if (sets.length) {
    try {
      options.onStep?.('Reading component states (hover, pressed, focus)');
      const reply = await api<{ nodes: Record<string, NodeReply | null> }>(
        options,
        `/v1/files/${fileKey}/nodes?${new URLSearchParams({ ids: sets.slice(0, MAX_SETS).join(',') })}`,
      );
      states.push(...Object.values(reply.nodes ?? {}).flatMap((set) => (set ? [set.document] : [])));
    } catch (error) {
      complete = false;
      warnings.push(`Component states were not exported. ${error instanceof Error ? error.message : ''}`.trim());
    }
  }
  if (library.length) {
    const before = warnings.length;
    try {
      states.push(...(await fetchLibraryStates(options, node, library, warnings)));
    } catch (error) {
      warnings.push(`The states of shared library components were not exported. ${error instanceof Error ? error.message : ''}`.trim());
    }
    complete &&= warnings.length === before;
  }
  return complete || states.length ? states : undefined;
}

/**
 * Exports the layers and image files of a whole file, a page or a frame. Nothing is
 * rendered by Figma: the design picture is downloaded by hand. Uses one API call,
 * plus one if there are images.
 */
export type PageList = {
  fileKey: string;
  name: string;
  pages: { id: string; name: string; frames: { id: string; name: string; width?: number; height?: number }[] }[];
};

/** The pages of a file and their frames, in one request: enough to choose what to export. */
export async function listFigmaPages(options: Options): Promise<PageList> {
  const { fileKey } = parseFigmaLink(options.link);
  const file = await api<FileReply>(options, `/v1/files/${fileKey}?depth=2`);
  if (file.document?.type !== 'DOCUMENT') throw new InputError('Figma returned no pages for that link', 502);
  return {
    fileKey,
    name: file.name ?? fileKey,
    pages: (file.document.children ?? []).map((page) => ({
      id: page.id,
      name: page.name,
      frames: (page.children ?? [])
        .filter((child) => child.visible !== false && (FRAMES.includes(child.type) || child.type === 'SECTION'))
        .map((child) => ({
          id: child.id, name: child.name,
          width: child.absoluteBoundingBox ? Math.round(child.absoluteBoundingBox.width) : undefined,
          height: child.absoluteBoundingBox ? Math.round(child.absoluteBoundingBox.height) : undefined,
        })),
    })),
  };
}

export async function fetchLayers(options: Options & { onStep?: (step: string) => void }): Promise<Layers> {
  const { fileKey, nodeId } = parseFigmaLink(options.link);
  let layers: Layers;
  if (!nodeId) {
    options.onStep?.('Reading the whole file from Figma');
    const file = await api<FileReply>(options, `/v1/files/${fileKey}`);
    layers = layersFromFile(file, fileKey);
    // Components from shared libraries: their states are in the library's own file.
    const remote = [...new Set(layers.frames.flatMap((f) => f.needs ?? []))];
    if (remote.length) {
      const before = layers.warnings.length;
      const documents = await fetchLibraryStates(options, { document: file.document!, componentSets: file.componentSets }, remote, layers.warnings);
      const complete = layers.warnings.length === before;
      for (const frame of layers.frames) {
        if (!frame.needs) continue;
        const mine = documents.filter((d) => frame.needs!.includes(d.id));
        frame.variants = [...(frame.variants ?? []), ...mine];
        // Anything that could not be read leaves earlier copies of those states in place.
        frame.variantsPartial = !complete || mine.length < frame.needs.length;
      }
    }
  } else {
    options.onStep?.('Reading layers from Figma');
    const file = await api<{ name?: string; nodes: Record<string, NodeReply | null> }>(
      options,
      `/v1/files/${fileKey}/nodes?${new URLSearchParams({ ids: nodeId })}`,
    );
    const node = file.nodes[nodeId];
    if (!node) throw new InputError('Figma has nothing at that link. Select a frame or page and copy its link', 502);
    const warnings: string[] = [];
    const variants = await fetchVariants(options, fileKey, node, warnings);
    const frames = framesOf(node.document).map((document) => ({
      id: document.id, name: document.name, document, styles: usedStyles(document, node.styles), variants,
    }));
    layers = {
      name: node.document.name,
      fileName: file.name ?? 'Figma file',
      fileKey,
      nodeId,
      frames: limit(frames, warnings),
      images: {},
      warnings,
      raw: file,
      library: libraryOf(node as Library),
    };
  }

  const wanted = [...layers.frames.reduce((all, frame) => imageRefs(frame.document, all), new Set<string>())];
  if (!wanted.length) return layers;
  // The rest of the export is still usable without the image files.
  try {
    options.onStep?.('Finding image files');
    const reply = await api<{ meta?: { images?: Record<string, string> }; images?: Record<string, string> }>(
      options,
      `/v1/files/${fileKey}/images`,
    );
    const addresses = reply.meta?.images ?? reply.images ?? {};
    const list = wanted.slice(0, MAX_IMAGES);
    for (const [index, ref] of list.entries()) {
      options.onStep?.(`Downloading images (${index + 1} of ${list.length})`);
      if (!addresses[ref]) continue;
      try {
        layers.images[ref] = await download(options, addresses[ref]);
      } catch {
        // Counted below.
      }
    }
    const missing = wanted.length - Object.keys(layers.images).length;
    if (missing) layers.warnings.push(`${missing} image file(s) could not be downloaded`);
  } catch (error) {
    layers.warnings.push(`Image files were not exported. ${error instanceof Error ? error.message : ''}`.trim());
  }
  return layers;
}
