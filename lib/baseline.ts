/**
 * The baseline file: everything exported from Figma in one JSON document, made by
 * either the Figma plugin or the Figma API, and read again for every check.
 *
 * `document` is the node tree in Figma's REST API shape.
 */
import { checkDesign, type Size } from './design.ts';
import { InputError } from './errors.ts';
import {
  collectStates, componentKey, effectsOf, gradientOf, hex, HOVER_TRIGGERS, interactionsOf, PRESS_TRIGGERS, solid, STATE_NAMES, stateFor, stateStyles, styleOf, toRgba, variantsOf,
  type Interaction, type Shadow, type StateName, type States, type Style,
} from './looks.ts';

export { hex };

export const FORMAT = 'visual-compare/baseline';

export type Color = { r: number; g: number; b: number; a?: number };
export type Paint = {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: Color;
  imageRef?: string;
  gradientStops?: { position: number; color: Color }[];
  /** Where a gradient starts and ends (linear) or its centre and reach (others), as shares of the layer. */
  gradientHandlePositions?: { x: number; y: number }[];
};
export type Effect = {
  type: string;
  visible?: boolean;
  color?: Color;
  offset?: { x: number; y: number };
  radius?: number;
  spread?: number;
};
export type TypeStyle = {
  fontFamily?: string;
  fontWeight?: number;
  fontSize?: number;
  lineHeightPx?: number;
  lineHeightUnit?: string;
  letterSpacing?: number;
  textCase?: string;
  textDecoration?: string;
  italic?: boolean;
  fills?: Paint[];
  textAlignHorizontal?: string;
};
export type FigmaNode = {
  id: string;
  name: string;
  type: string;
  /** Set on a design read from a picture: its sizes are estimates. */
  approximate?: boolean;
  visible?: boolean;
  opacity?: number;
  absoluteBoundingBox?: Rect | null;
  fills?: Paint[];
  strokes?: Paint[];
  strokeWeight?: number;
  individualStrokeWeights?: { top: number; right: number; bottom: number; left: number };
  cornerRadius?: number;
  rectangleCornerRadii?: number[];
  characters?: string;
  style?: TypeStyle;
  characterStyleOverrides?: number[];
  styleOverrideTable?: Record<string, TypeStyle>;
  clipsContent?: boolean;
  /** Ids of the named styles a layer uses, by kind: "text", "fill" and so on. */
  styles?: Record<string, string>;
  /** Auto layout: how a layer arranges what is inside it. */
  layoutMode?: string;
  layoutWrap?: string;
  layoutPositioning?: string;
  /** Whether a layer's height follows its content (HUG), is fixed, or fills its parent. */
  layoutSizingVertical?: string;
  primaryAxisSizingMode?: string;
  counterAxisSizingMode?: string;
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  effects?: Effect[];
  componentProperties?: Record<string, { type?: string; value?: unknown }>;
  componentId?: string;
  interactions?: {
    trigger?: { type?: string; /** Seconds a timed step waits. */ timeout?: number; /** Seconds a hover waits. */ delay?: number } | null;
    actions?: ({ destinationId?: string | null; transition?: { type?: string; duration?: number; easing?: { type?: string } } | null } | null)[];
  }[];
  transitionNodeID?: string | null;
  transitionDuration?: number;
  transitionEasing?: string;
  fillOverrideTable?: Record<string, { fills?: Paint[] } | null>;
  children?: FigmaNode[];
};

export type Rect = { x: number; y: number; width: number; height: number };
export type Rgba = [r: number, g: number, b: number, a: number];

export type Frame = {
  id: string;
  name: string;
  /** Rendered frame at 1x, base64 PNG. Plugin files include it; API exports do not. */
  png?: string;
  document: FigmaNode;
  styles?: unknown;
  /** Component sets, with the states Figma defines for them. */
  variants?: FigmaNode[];
  /** Image files used as fills, base64, keyed by Figma image reference. */
  images?: Record<string, string>;
  /** Which of those each node uses, when the exporter knows better than the document. */
  nodeImages?: Record<string, string[]>;
};

export type Baseline = {
  format: typeof FORMAT;
  version: 1;
  source: 'plugin' | 'api';
  exportedAt: string;
  fileName: string;
  fileKey?: string;
  warnings?: string[];
  /** Set by the plugin's whole-file export. */
  library?: import('./figma.ts').Library;
  coverage?: import('./figma.ts').Coverage;
  frames: Frame[];
};

export type TextItem = {
  /** The Figma layer's id, which finds it in layers.json. */
  id: string;
  /** The name of the Figma text style the layer uses, such as “Desktop/H1”. */
  styleName?: string;
  node: string;
  /** Which part of the page this belongs to, named by its main heading. */
  section: string;
  text: string;
  box: Rect;
  /** False for later paragraphs of one text layer, whose position is unknown. */
  positioned: boolean;
  style: {
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: number;
    lineHeight?: number;
    letterSpacing?: number;
    color?: Rgba;
    underline?: boolean;
    italic?: boolean;
    align?: string;
  };
};
/**
 * Whether a layer's height is set by something else than its own number: its content (HUG) or the
 * row or column it fills (FILL). Only a FIXED height is a value to hold the site to.
 */
export function hugsHeight(node: FigmaNode): boolean | undefined {
  if (node.layoutSizingVertical) return node.layoutSizingVertical !== 'FIXED';
  const mode = node.layoutMode === 'VERTICAL' ? node.primaryAxisSizingMode : node.layoutMode === 'HORIZONTAL' ? node.counterAxisSizingMode : undefined;
  return mode ? mode === 'AUTO' : undefined;
}

export type BoxItem = {
  id: string;
  node: string;
  section: string;
  box: Rect;
  background?: Rgba;
  radius: number;
  border?: { width: number; color: Rgba };
};
export type ImageItem = { id: string; node: string; section: string; box: Rect; ref?: string };

/** A layer with a gradient, shadow or blur. */
export type LookItem = {
  id: string;
  node: string;
  section: string;
  box: Rect;
  /** Set when the layer is text. */
  text?: string;
  /** Drawn artwork, which a page shows as a picture or icon: only the screenshot can compare it. */
  artwork: boolean;
  gradient?: Rgba[];
  shadows: Shadow[];
  blur?: number;
  backdrop?: number;
};
/** A component (or any layer with a hover link) placed in the design. */
export type ComponentItem = {
  id: string;
  node: string;
  section: string;
  box: Rect;
  name: string;
  /** For example "Color: Gradient, State: Default". */
  variant: string;
  key: string;
  /** The first text inside, which helps to find it on the page. */
  text?: string;
  style: Style;
  /** Designs of other states, when the export has them. */
  hover?: Style;
  /** The font weight a state is drawn with when it is otherwise like the resting look, so it is not a design of its own. */
  stateWeight?: Partial<Record<'hover' | 'pressed' | 'focus', number>>;
  pressed?: Style;
  focus?: Style;
  /** The resting style compared with the pressed or focus design. */
  restFor?: Partial<Record<StateName, Style>>;
  /** What this copy is drawn with from its component's hover look, though the component rests otherwise. */
  /** The other texts of this instance drawn like its first one, such as the further links of a row. */
  alike?: string[];
  drawnHovered?: { property: 'fontWeight' | 'textColor' | 'underline'; rest: Style; hover: Style }[];
  hoverLink?: Interaction;
  pressLink?: Interaction;
  /** The Figma layer each state's design was read from, such as “State=Hover (1:23)”, and its file. */
  sources?: Partial<Record<StateName, string>>;
  sourceFiles?: Partial<Record<StateName, string>>;
};
/** A layer that arranges its children with auto layout. */
export type LayoutItem = {
  id: string;
  node: string;
  section: string;
  box: Rect;
  direction: 'row' | 'column';
  wraps: boolean;
  gap: number;
  padding: { top: number; right: number; bottom: number; left: number };
  /** True when the height follows the content, false when fixed; absent when the export does not say. */
  hugsHeight?: boolean;
  /** The visible children that take part in the layout, with the first text in each. */
  children: { id: string; name: string; text?: string; isText?: boolean; box: Rect }[];
};
/** A colour used by the design. */
export type Swatch = { color: Rgba; uses: number; artwork: boolean };

export type Spec = {
  size: Size;
  background?: Rgba;
  texts: TextItem[];
  boxes: BoxItem[];
  images: ImageItem[];
  fonts: string[];
  colors: string[];
  looks: LookItem[];
  components: ComponentItem[];
  interactions: (Interaction & { node: string; section: string })[];
  /** Every colour in the design, including those inside gradients, shadows and artwork. */
  palette: Swatch[];
  /** Where artwork and icons are. */
  shapes: Rect[];
  /** Auto layout containers: their direction, gaps and padding. */
  layouts: LayoutItem[];
  /** The design was read from a picture, so its sizes are estimates and are compared loosely. */
  approximate?: boolean;
  /** The parts the page is made of, top to bottom, by the names their items carry. */
  sections?: { name: string; box: Rect }[];
  /** Read from a live page: every section is a real component, however few words it has. */
  live?: boolean;
};

export const emptySpec = (size: Size): Spec => ({
  size, texts: [], boxes: [], images: [], fonts: [], colors: [], looks: [], components: [], interactions: [], palette: [], shapes: [], layouts: [],
});

/** Layers a page draws as a picture or an icon. */
const ARTWORK = /VECTOR|LINE|BOOLEAN|STAR|POLYGON|ELLIPSE/;

const MAX_NODES = 50_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Checks an untrusted baseline file. */
export function parseBaseline(input: unknown): Baseline {
  const wrong = (why: string) => new InputError(`This is not a usable Figma export file: ${why}`);
  if (!isObject(input) || input.format !== FORMAT) {
    const keys = isObject(input) ? Object.keys(input).slice(0, 6).join(', ') : Array.isArray(input) ? 'a list' : typeof input;
    throw wrong(`it has ${keys || 'nothing'} where a Figma export is expected. Use the file made by the Visual Compare plugin, or a reply of the Figma API for a file or a layer`);
  }
  if (input.version !== 1) throw wrong('it was made by a different version');
  const frames = input.frames;
  if (!Array.isArray(frames) || frames.length === 0 || frames.length > 50) throw wrong('it has no frames');
  for (const frame of frames) {
    if (!isObject(frame) || typeof frame.id !== 'string' || typeof frame.name !== 'string') throw wrong('a frame is incomplete');
    if (typeof frame.png !== 'string') throw wrong(`"${frame.name}" has no picture`);
    const doc = frame.document;
    if (!isObject(doc) || !isObject(doc.absoluteBoundingBox)) throw wrong(`"${frame.name}" has no layer data`);
    checkDesign(Buffer.from(frame.png as string, 'base64'));
  }
  return {
    ...(input as unknown as Baseline),
    source: input.source === 'api' ? 'api' : 'plugin',
    exportedAt: typeof input.exportedAt === 'string' ? input.exportedAt : '',
    fileName: typeof input.fileName === 'string' ? input.fileName : 'Figma file',
  };
}

const applyCase = (text: string, textCase?: string) =>
  textCase === 'UPPER'
    ? text.toUpperCase()
    : textCase === 'LOWER'
      ? text.toLowerCase()
      : textCase === 'TITLE'
        ? text.replace(/\b\p{L}/gu, (c) => c.toUpperCase())
        : text;

/** The style that covers the whole text, or only what every part of it shares. */
function textStyle(node: FigmaNode, opacity: number): TextItem['style'] {
  const base: TypeStyle = node.style ?? {};
  const overrides = node.characterStyleOverrides ?? [];
  const length = node.characters?.length ?? 0;
  const used = new Set(overrides);
  if (overrides.length < length) used.add(0);
  const variants = [...used].map((id) => ({ ...base, fills: node.fills, ...(id ? node.styleOverrideTable?.[id] : {}) }));
  if (!variants.length) variants.push({ ...base, fills: node.fills });

  const shared = <T>(read: (s: TypeStyle) => T | undefined): T | undefined => {
    const values = variants.map(read);
    return values.every((v) => JSON.stringify(v) === JSON.stringify(values[0])) ? values[0] : undefined;
  };
  return {
    fontFamily: shared((s) => s.fontFamily),
    fontSize: shared((s) => s.fontSize),
    fontWeight: shared((s) => s.fontWeight),
    // "Auto" line height has no fixed value to compare with.
    lineHeight: shared((s) => (s.lineHeightUnit === 'INTRINSIC_%' ? undefined : s.lineHeightPx)),
    letterSpacing: shared((s) => s.letterSpacing),
    color: shared((s) => solid(s.fills, opacity)),
    underline: shared((s) => s.textDecoration === 'UNDERLINE'),
    italic: shared((s) => Boolean(s.italic)),
    align: node.style?.textAlignHorizontal?.toLowerCase().replace('justified', 'justify'),
  };
}

/** The width of a layer's border; a border on one side only still counts. */
const edgeWidth = (node: FigmaNode) =>
  node.individualStrokeWeights ? Math.max(...Object.values(node.individualStrokeWeights)) : (node.strokeWeight ?? 0);

/** The text styles that some character of a layer really uses. */
const usedOverrides = (node: FigmaNode): TypeStyle[] =>
  [...new Set(node.characterStyleOverrides ?? [])].flatMap((id) => (id && node.styleOverrideTable?.[id] ? [node.styleOverrideTable[id]] : []));

/** The texts that look like the first one by their base style, which a hover drawn on the first speaks for too. */
function textsAlike(node: FigmaNode): string[] {
  const found: { text: string; look: string }[] = [];
  const walk = (part: FigmaNode) => {
    if (part.visible === false) return;
    const text = part.type === 'TEXT' ? part.characters?.split(/[\n\u2028\u2029]+/)[0].trim() : undefined;
    if (text) found.push({ text, look: JSON.stringify([part.style?.fontSize, part.style?.fontFamily, part.fills?.map((p) => p.color)]) });
    for (const child of part.children ?? []) walk(child);
  };
  walk(node);
  return [...new Set(found.slice(1).filter((t) => t.look === found[0].look && t.text !== found[0].text).map((t) => t.text))];
}

function firstText(node: FigmaNode): string | undefined {
  if (node.visible === false) return;
  if (node.type === 'TEXT') return node.characters?.split(/[\n\u2028\u2029]+/)[0].trim() || undefined;
  for (const child of node.children ?? []) {
    const found = firstText(child);
    if (found) return found;
  }
}

/**
 * The blocks a page is made of. These are the frame's direct children, except that
 * a wrapper around most of the page is opened to find the blocks inside it.
 */
function findSections(frame: FigmaNode, height = frame.absoluteBoundingBox!.height, depth = 0): FigmaNode[] {
  return (frame.children ?? []).flatMap((child) => {
    const tall = (child.absoluteBoundingBox?.height ?? 0) > height * 0.5;
    return tall && child.children?.length && depth < 6 ? findSections(child, height, depth + 1) : [child];
  });
}

/** Reads the content, styles and images out of a frame's layers. */
/**
 * Whether a design was read from a picture, not from Figma. Exports made before the flag existed
 * are known by their layer ids ("v:12": Figma's are like "12:34") and by the names of their styles.
 */
export function readFromPicture(frame: Frame): boolean {
  if (frame.document.approximate) return true;
  if (/^v:/.test(frame.document.id)) return true;
  const named = Object.values((frame.styles ?? {}) as Record<string, { name?: string }>);
  return named.length > 0 && named.every((st) => /\(read from picture\)/.test(st.name ?? ''));
}

export function readSpec(frame: Frame, { includeFrame = false, states }: { includeFrame?: boolean; states?: States } = {}): Spec {
  // Without other frames to look in, hover designs can still be inside this one.
  const known = states ?? collectStates([frame.document]);
  const origin = frame.document.absoluteBoundingBox!;
  const spec: Spec = {
    ...emptySpec({ width: Math.round(origin.width), height: Math.round(origin.height) }),
    background: solid(frame.document.fills),
    ...(readFromPicture(frame) ? { approximate: true } : {}),
  };
  const palette = new Map<string, Swatch>();
  const swatch = (color: Rgba, artwork: boolean) => {
    if (color[3] <= 0.01) return;
    const name = hex([color[0], color[1], color[2], 1]);
    const found = palette.get(name) ?? { color: [color[0], color[1], color[2], 1] as Rgba, uses: 0, artwork: true };
    found.uses++;
    found.artwork &&= artwork;
    palette.set(name, found);
  };
  const fonts = new Set<string>();
  const colors = new Set<string>();
  let count = 0;

  function walk(node: FigmaNode, opacity: number, clip: Rect, root: boolean, section: string) {
    if (++count > MAX_NODES) throw new InputError('The frame has too many layers. Export a smaller frame');
    if (node.visible === false) return;
    const alpha = opacity * (node.opacity ?? 1);
    if (alpha <= 0.01) return;
    const bounds = node.absoluteBoundingBox;
    const box = bounds && {
      x: Math.round((bounds.x - origin.x) * 10) / 10,
      y: Math.round((bounds.y - origin.y) * 10) / 10,
      width: Math.round(bounds.width * 10) / 10,
      height: Math.round(bounds.height * 10) / 10,
    };
    // Layers hidden outside their frame are not part of the design.
    const shown =
      box && box.x < clip.x + clip.width && box.x + box.width > clip.x && box.y < clip.y + clip.height && box.y + box.height > clip.y;
    const name = node.name.slice(0, 120);

    if (box && shown) {
      const artwork = ARTWORK.test(node.type);
      if (artwork) spec.shapes.push(box);
      // Every colour counts, wherever it is used.
      // A stroke without width and a text style no character uses are not part of the design.
      const paints = [node.fills, node.strokeWeight === 0 ? [] : node.strokes, ...Object.values(node.fillOverrideTable ?? {}).map((o) => o?.fills),
        ...usedOverrides(node).map((o) => o.fills)];
      for (const paint of paints.flatMap((list) => list ?? [])) {
        if (paint.visible === false) continue;
        if (paint.color) swatch(toRgba(paint.color, paint.opacity ?? 1), artwork);
        for (const stop of paint.gradientStops ?? []) swatch(toRgba(stop.color, paint.opacity ?? 1), artwork);
      }
      if (node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL') {
        const children = (node.children ?? []).flatMap((child) => {
          const r = child.absoluteBoundingBox;
          if (!r || child.visible === false || (child.opacity ?? 1) <= 0.01 || child.layoutPositioning === 'ABSOLUTE') return [];
          return [{ id: child.id, name: child.name.slice(0, 60), text: firstText(child), isText: child.type === 'TEXT', box: { x: r.x - origin.x, y: r.y - origin.y, width: r.width, height: r.height } }];
        });
        if (children.length) {
          spec.layouts.push({
            id: node.id, node: name, section, box, children, wraps: node.layoutWrap === 'WRAP', gap: node.itemSpacing ?? 0,
            direction: node.layoutMode === 'HORIZONTAL' ? 'row' : 'column',
            padding: { top: node.paddingTop ?? 0, right: node.paddingRight ?? 0, bottom: node.paddingBottom ?? 0, left: node.paddingLeft ?? 0 },
            hugsHeight: hugsHeight(node),
          });
        }
      }
      const effects = effectsOf(node, alpha);
      for (const shadow of effects.shadows) swatch(shadow.color, artwork);
      const gradient = gradientOf(node.fills, alpha);
      if (gradient || effects.shadows.length || effects.blur || effects.backdrop) {
        spec.looks.push({
          id: node.id, node: name, section, box, artwork, gradient, ...effects,
          text: node.type === 'TEXT' ? node.characters?.split(/[\n\u2028\u2029]+/)[0].trim() : undefined,
        });
      }
      const links = interactionsOf(node);
      spec.interactions.push(...links.map((link) => ({ ...link, node: name, section })));
      const hoverLink = links.find((l) => HOVER_TRIGGERS.includes(l.trigger) && !l.unreadable);
      const pressLink = links.find((l) => PRESS_TRIGGERS.includes(l.trigger) && !l.unreadable);
      const component = node.type === 'INSTANCE' || (root && (node.type === 'COMPONENT' || node.name.includes('/')));
      if (component || hoverLink || pressLink) {
        const variants = variantsOf(node);
        const parts = node.type === 'INSTANCE' ? [node.name, ...Object.values(variants)] : node.name.split('/');
        const key = componentKey(parts);
        // Each state's design: where a prototype link leads, else a variant of that state.
        const designs: Partial<Record<StateName, Style>> = {};
        const restFor: Partial<Record<StateName, Style>> = {};
        const sources: Partial<Record<StateName, string>> = {};
        const sourceFiles: Partial<Record<StateName, string>> = {};
        const stateWeight: Partial<Record<StateName, number>> = {};
        let drawnHovered: NonNullable<(typeof spec.components)[number]['drawnHovered']> = [];
        const own = STATE_NAMES.some((state) => known[state].get(key) === node);
        for (const state of STATE_NAMES) {
          const link = state === 'hover' ? hoverLink : state === 'pressed' ? pressLink : undefined;
          const linked = link?.destination ? known.byId.get(link.destination) : undefined;
          // A design of another state is not itself a component to look for.
          const target = linked ?? (own ? undefined : known[state].get(key));
          if (!target) continue;
          const [placed, wanted] = stateStyles(node, target, opacity);
          const original = known.rest.get(key);
          const pair = original && original !== node && !linked ? stateStyles(original, target) : undefined;
          // A copy on the page can be drawn with the weight or colour its component only has in this state.
          // The state is then still expected to change from the component's own resting look.
          const drawn = (['fontWeight', 'textColor', 'underline'] as const).filter((property) => {
            if (!pair) return false;
            const [was, becomes, here] = [pair[0][property], pair[1][property], placed[property]].map((v) => JSON.stringify(v));
            return was !== undefined && becomes !== undefined && was !== becomes && here === becomes;
          });
          const rest = drawn.length ? { ...placed, ...Object.fromEntries(drawn.map((property) => [property, pair![0][property]])) } : placed;
          if (state === 'hover') drawnHovered = drawn.map((property) => ({ property, rest, hover: pair![1] }));
          const applies = pair ? stateFor(rest, wanted, pair) : wanted;
          // A state drawn like the resting look adds nothing to compare, except the weight it shows, which the site must still have.
          if (!applies) {
            if (wanted.fontWeight) stateWeight[state] = wanted.fontWeight;
            continue;
          }
          [restFor[state], designs[state]] = [rest, applies];
          sources[state] = `${target.name.slice(0, 120)} (${target.id})`;
          sourceFiles[state] = known.files?.get(target.id);
        }
        const style = restFor.hover ?? styleOf(node, opacity);
        spec.components.push({
          id: node.id, node: name, section, box, name, key, style, ...designs, restFor, drawnHovered, sources, sourceFiles, stateWeight,
          variant: Object.entries(variants).map(([k, v]) => `${k}: ${v}`).join(', '),
          text: firstText(node),
          alike: textsAlike(node),
          hoverLink, pressLink,
        });
      }

      const image = (node.fills ?? []).find((p) => p.type === 'IMAGE' && p.visible !== false);
      const background = node.type === 'TEXT' ? undefined : solid(node.fills, alpha);
      const stroke = node.type === 'TEXT' || node.strokeWeight === 0 ? undefined : solid(node.strokes, alpha);

      if (node.type === 'TEXT' && node.characters?.trim()) {
        const style = textStyle(node, alpha);
        // Parts of a text may use other fonts; all of them belong to the design.
        for (const part of [node.style, ...usedOverrides(node).map((o) => ({ ...node.style, ...o }))]) {
          if (part?.fontFamily) fonts.add(`${part.fontFamily} ${part.fontWeight ?? ''}`.trim());
        }
        if (style.color) colors.add(hex(style.color));
        // A page usually puts each paragraph or list line in its own element.
        const lines = node.characters.split(/[\n\u2028\u2029]+/).filter((line) => line.trim());
        lines.forEach((line, index) =>
          spec.texts.push({
            id: node.id,
            styleName: (frame.styles as Record<string, { name?: string }> | undefined)?.[node.styles?.text ?? node.styles?.texts ?? '']?.name,
            node: name,
            section,
            text: applyCase(line.trim(), node.style?.textCase),
            box,
            positioned: lines.length === 1 || index === 0,
            style,
          }),
        );
      } else if (image) {
        spec.images.push({ id: node.id, node: name, section, box, ref: frame.nodeImages?.[node.id]?.[0] ?? image.imageRef });
      } else if ((!root || includeFrame) && (background || stroke) && box.width >= 8 && box.height >= 8 && !artwork) {
        const radius = node.rectangleCornerRadii?.[0] ?? node.cornerRadius ?? 0;
        spec.boxes.push({
          id: node.id,
          node: name,
          section,
          box,
          background,
          radius: Math.min(radius, box.width / 2, box.height / 2),
          border: stroke && edgeWidth(node) > 0 ? { width: edgeWidth(node), color: stroke } : undefined,
        });
      }
      if (background) colors.add(hex(background));
      if (stroke) colors.add(hex(stroke));
    }
    const inner = box && node.clipsContent ? box : clip;
    for (const child of node.children ?? []) walk(child, alpha, inner, false, sectionIds.has(child.id) ? child.id : section);
  }

  const sections = findSections(frame.document);
  const sectionIds = new Set(sections.map((s) => s.id));
  walk(frame.document, 1, { x: 0, y: 0, width: origin.width, height: origin.height }, true, frame.document.id);
  // A layer name such as "Frame 12" means little; the biggest text in it says what it is.
  const names = new Map<string, string>(sections.map((s) => [s.id, s.name]));
  const headings = new Map<string, TextItem>();
  for (const text of spec.texts) {
    const best = headings.get(text.section);
    if (!best || (text.style.fontSize ?? 0) > (best.style.fontSize ?? 0)) headings.set(text.section, text);
  }
  // Small text is not a heading: a footer is better called by its layer name.
  const label = (id: string) => {
    const heading = headings.get(id);
    return ((heading && (heading.style.fontSize ?? 0) >= 20 ? heading.text : names.get(id)) ?? 'Page').slice(0, 60);
  };
  const placed = [...spec.texts, ...spec.boxes, ...spec.images, ...spec.looks, ...spec.components, ...spec.interactions, ...spec.layouts];
  const labels = new Map(placed.map((i) => [i.section, label(i.section)]));
  // Items of one layer share nothing but their section name, so each is renamed once.
  for (const item of placed) item.section = labels.get(item.section)!;
  spec.sections = sections
    .filter((s) => labels.has(s.id) && s.absoluteBoundingBox && s.visible !== false)
    .map((s) => {
      const b = s.absoluteBoundingBox!;
      return { name: labels.get(s.id)!, box: { x: b.x - origin.x, y: b.y - origin.y, width: b.width, height: b.height } };
    })
    .sort((a, b) => a.box.y - b.box.y);
  spec.palette = [...palette.values()].sort((a, b) => b.uses - a.uses);
  spec.texts.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  spec.fonts = [...fonts].sort();
  spec.colors = [...colors].sort();
  return spec;
}
