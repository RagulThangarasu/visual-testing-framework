/**
 * A frame's Figma data as two clear documents: everything the design uses, and
 * everything that is in the file but not part of what is seen, with the reason.
 * What is not used is never checked against the site.
 */
import type { FigmaNode, Paint, Rect } from './baseline.ts';
import { effectsOf, hex, shadowText, toRgba, variantsOf } from './looks.ts';
import { deviceOf } from './pages.ts';

export const REASONS = ['hidden', 'fully transparent', 'outside the frame', 'switched off', 'zero width'] as const;
export type Reason = (typeof REASONS)[number];

/** Figma's list of named styles used in a file: id → name and kind. */
type NamedStyles = Record<string, { name?: string; styleType?: string }>;
type Layer = FigmaNode & {
  strokeAlign?: string;
  individualStrokeWeights?: { top: number; right: number; bottom: number; left: number };
  layoutMode?: string;
  itemSpacing?: number;
  paddingTop?: number; paddingRight?: number; paddingBottom?: number; paddingLeft?: number;
  primaryAxisAlignItems?: string; counterAxisAlignItems?: string;
  blendMode?: string;
  boundVariables?: Record<string, unknown>;
};

const MAX_LAYERS = 50_000;
const round = (n: number) => Math.round(n * 100) / 100;

/** Adds one use of a value, remembering where. */
function counted<T extends object>(map: Map<string, T & { uses: number; layers: string[] }>, value: T, layer: string) {
  const key = JSON.stringify(value);
  const entry = map.get(key) ?? { ...value, uses: 0, layers: [] };
  entry.uses++;
  if (entry.layers.length < 8 && !entry.layers.includes(layer)) entry.layers.push(layer);
  map.set(key, entry);
  return entry;
}
const byUse = <T extends { uses: number }>(map: Map<string, T>) => [...map.values()].sort((a, b) => b.uses - a.uses);

/** The direction of a linear gradient, as the angle CSS would use. */
function angleOf(paint: Paint & { gradientHandlePositions?: { x: number; y: number }[] }, box: Rect) {
  const [from, to] = paint.gradientHandlePositions ?? [];
  if (!from || !to) return undefined;
  const degrees = (Math.atan2((to.x - from.x) * box.width, -(to.y - from.y) * box.height) * 180) / Math.PI;
  return Math.round((degrees + 360) % 360);
}

/** The centre of a radial, angular or diamond gradient and how far it reaches, as shares of the layer. */
function shapeOf(paint: Paint & { gradientHandlePositions?: { x: number; y: number }[] }) {
  const [centre, a, b] = paint.gradientHandlePositions ?? [];
  if (!centre) return {};
  const pct = (n: number) => Math.round(n * 1000) / 10;
  return {
    center: { x: pct(centre.x), y: pct(centre.y) },
    ...(a && b ? { reach: { x: pct(Math.hypot(a.x - centre.x, a.y - centre.y)), y: pct(Math.hypot(b.x - centre.x, b.y - centre.y)) } } : {}),
  };
}

const paintText = (paint: Paint, opacity = 1) =>
  paint.color ? hex(toRgba(paint.color, (paint.opacity ?? 1) * opacity))
    : paint.gradientStops ? paint.gradientStops.map((s) => hex(toRgba(s.color, (paint.opacity ?? 1) * opacity))).join(' → ')
      : paint.type.toLowerCase();

export function describeDesign(frame: { name: string; document: FigmaNode; styles?: unknown; variants?: FigmaNode[] }) {
  const named = (frame.styles ?? {}) as NamedStyles;
  const origin = frame.document.absoluteBoundingBox!;
  const viewport = { device: deviceOf(Math.round(origin.width)), width: Math.round(origin.width), height: Math.round(origin.height) };

  type Usage = { uses: number; layers: string[] };
  const colors = new Map<string, Usage & { value: string; usedFor: string; figmaStyle?: string }>();
  const gradients = new Map<string, Usage & { type: string; angle?: number; center?: { x: number; y: number }; reach?: { x: number; y: number }; stops: { color: string; position: number }[]; usedFor: string; figmaStyle?: string }>();
  const textStyles = new Map<string, Usage & Record<string, unknown>>();
  const effects = new Map<string, Usage & { type: string; value: string; figmaStyle?: string }>();
  const corners = new Map<string, Usage & { radius: string }>();
  const borders = new Map<string, Usage & { width: string; color: string }>();
  const gaps = new Map<string, Usage & { gap: number }>();
  const paddings = new Map<string, Usage & { padding: string }>();
  const components = new Map<string, Usage & { name: string; variant: string }>();
  const images: object[] = [];
  const interactions: object[] = [];
  const layers: Record<string, unknown>[] = [];
  const fonts = new Set<string>();
  const usedStyles = new Set<string>();
  const unusedStyles = new Set<string>();
  const placed = new Set<string>();
  const notUsed = {
    layers: [] as { id: string; name: string; type: string; parent?: string; reason: Reason; layersInside: number }[],
    paints: [] as { layer: string; kind: 'fill' | 'stroke'; value: string; reason: Reason }[],
    effects: [] as { layer: string; type: string; reason: Reason }[],
  };
  let count = 0;

  /** Everything inside a layer that is left out, and the named styles only it refers to. */
  const leftOut = (layer: Layer): number => {
    for (const id of Object.values(layer.styles ?? {})) unusedStyles.add(id);
    return (layer.children ?? []).reduce((sum, child) => sum + 1 + leftOut(child), 0);
  };

  function walk(layer: Layer, parent: string | undefined, opacity: number, clip: Rect) {
    if (++count > MAX_LAYERS) return;
    const bounds = layer.absoluteBoundingBox;
    const box = bounds && {
      x: round(bounds.x - origin.x), y: round(bounds.y - origin.y), width: round(bounds.width), height: round(bounds.height),
    };
    const alpha = opacity * (layer.opacity ?? 1);
    const outside = box && !(box.x < clip.x + clip.width && box.x + box.width > clip.x && box.y < clip.y + clip.height && box.y + box.height > clip.y);
    const gone: Reason | undefined = layer.visible === false ? 'hidden' : alpha <= 0.01 ? 'fully transparent' : undefined;
    if (gone) {
      notUsed.layers.push({ id: layer.id, name: layer.name, type: layer.type, parent, reason: gone, layersInside: leftOut(layer) });
      return;
    }
    const inner = box && layer.clipsContent ? box : clip;
    if (outside) {
      // A group can reach outside the frame while layers in it are inside, so those are still looked at.
      for (const id of Object.values(layer.styles ?? {})) unusedStyles.add(id);
      notUsed.layers.push({ id: layer.id, name: layer.name, type: layer.type, parent, reason: 'outside the frame', layersInside: 0 });
      for (const child of layer.children ?? []) walk(child, layer.id, alpha, inner);
      return;
    }
    const name = layer.name.slice(0, 120);
    const styleName = (kind: string) => {
      const id = layer.styles?.[kind] ?? layer.styles?.[`${kind}s`];
      return id ? named[id]?.name : undefined;
    };
    for (const id of Object.values(layer.styles ?? {})) usedStyles.add(id);
    const entry: Record<string, unknown> = { id: layer.id, name, type: layer.type, parent, ...box };
    if (alpha < 0.999) entry.opacity = round(alpha);
    if (layer.blendMode && !['NORMAL', 'PASS_THROUGH'].includes(layer.blendMode)) entry.blendMode = layer.blendMode;

    /** The paints that show, recording the ones that do not. */
    const shown = (list: Paint[] | undefined, kind: 'fill' | 'stroke', usedFor: string) =>
      (list ?? []).flatMap((paint): Record<string, unknown>[] => {
        const off: Reason | undefined = paint.visible === false || (paint.opacity ?? 1) <= 0 ? 'switched off'
          : kind === 'stroke' && layer.strokeWeight === 0 ? 'zero width' : undefined;
        if (off) {
          notUsed.paints.push({ layer: name, kind, value: paintText(paint), reason: off });
          return [];
        }
        const figmaStyle = styleName(kind);
        if (paint.type === 'SOLID' && paint.color) {
          const value = paintText(paint, alpha);
          counted(colors, { value, usedFor, figmaStyle }, name);
          return [{ color: value }];
        }
        if (paint.type.startsWith('GRADIENT') && paint.gradientStops && box) {
          const stops = paint.gradientStops.map((s) => ({ color: hex(toRgba(s.color, (paint.opacity ?? 1) * alpha)), position: round(s.position) }));
          const type = paint.type.replace('GRADIENT_', '').toLowerCase();
          // Only a linear gradient has a direction; a radial or diamond one has a centre and a size.
          const gradient = { type, ...(type === 'linear' ? { angle: angleOf(paint, box) } : shapeOf(paint)), stops };
          counted(gradients, { ...gradient, usedFor, figmaStyle }, name);
          return [{ gradient }];
        }
        if (paint.type === 'IMAGE' && box) {
          images.push({ layer: name, ref: paint.imageRef, ...box });
          return [{ image: paint.imageRef ?? true }];
        }
        return [{ [paint.type.toLowerCase()]: true }];
      });

    const isText = layer.type === 'TEXT';
    const fills = shown(layer.fills, 'fill', isText ? 'text' : 'fill');
    if (fills.length) entry.fills = fills;
    const strokes = shown(layer.strokes, 'stroke', 'border');
    if (strokes.length) {
      entry.strokes = strokes;
      const sides = layer.individualStrokeWeights;
      const width = sides ? `${sides.top} ${sides.right} ${sides.bottom} ${sides.left}` : String(layer.strokeWeight);
      entry.strokeWidth = width;
      entry.strokeAlign = layer.strokeAlign;
      const color = (strokes[0] as { color?: string }).color;
      if (color) counted(borders, { width: `${width}px`, color }, name);
    }
    const radii = layer.rectangleCornerRadii;
    const radius = radii && new Set(radii).size > 1 ? radii.map((r) => `${r}px`).join(' ') : layer.cornerRadius || radii?.[0] ? `${layer.cornerRadius || radii![0]}px` : undefined;
    if (radius) {
      entry.cornerRadius = radius;
      counted(corners, { radius }, name);
    }

    for (const effect of layer.effects ?? []) {
      if (effect.visible === false) notUsed.effects.push({ layer: name, type: effect.type, reason: 'switched off' });
    }
    const effect = effectsOf(layer, alpha);
    const seen = [
      ...effect.shadows.map((s) => ({ type: s.inset ? 'inner shadow' : 'drop shadow', value: shadowText(s), color: hex(s.color) })),
      ...(effect.blur ? [{ type: 'layer blur', value: `${effect.blur}px`, color: undefined }] : []),
      ...(effect.backdrop ? [{ type: 'background blur', value: `${effect.backdrop}px`, color: undefined }] : []),
    ];
    for (const { type, value, color } of seen) {
      counted(effects, { type, value, figmaStyle: styleName('effect') }, name);
      if (color) counted(colors, { value: color, usedFor: 'shadow', figmaStyle: undefined }, name);
    }
    if (seen.length) entry.effects = seen.map(({ type, value }) => ({ type, value }));

    if (layer.layoutMode && layer.layoutMode !== 'NONE') {
      const padding = [layer.paddingTop, layer.paddingRight, layer.paddingBottom, layer.paddingLeft].map((p) => p ?? 0);
      entry.layout = {
        direction: layer.layoutMode.toLowerCase(), gap: layer.itemSpacing ?? 0, padding: padding.map((p) => `${p}px`).join(' '),
        align: layer.primaryAxisAlignItems, crossAlign: layer.counterAxisAlignItems,
      };
      if (layer.itemSpacing) counted(gaps, { gap: layer.itemSpacing }, name);
      if (padding.some(Boolean)) counted(paddings, { padding: padding.map((p) => `${p}px`).join(' ') }, name);
    }

    if (isText && layer.characters?.trim()) {
      const overrides = layer.characterStyleOverrides ?? [];
      const ids = new Set(overrides);
      if (overrides.length < layer.characters.length) ids.add(0);
      // Only the styles some character really uses.
      const parts = [...ids].map((id) => ({ ...layer.style, ...(id ? layer.styleOverrideTable?.[id] : {}) }));
      // Parts of a text may be coloured differently.
      for (const id of ids) if (id) shown(layer.styleOverrideTable?.[id]?.fills, 'fill', 'text');
      for (const part of parts) {
        if (!part.fontFamily) continue;
        fonts.add(`${part.fontFamily} ${part.fontWeight ?? ''}`.trim());
        const align = (part as { textAlignHorizontal?: string }).textAlignHorizontal;
        const style = counted(textStyles, {
          fontFamily: part.fontFamily, fontWeight: part.fontWeight, fontSize: part.fontSize,
          lineHeight: part.lineHeightUnit === 'INTRINSIC_%' ? 'auto' : part.lineHeightPx === undefined ? undefined : round(part.lineHeightPx),
          letterSpacing: part.letterSpacing === undefined ? undefined : round(part.letterSpacing),
          textCase: part.textCase, decoration: part.textDecoration, italic: part.italic || undefined, align: align?.toLowerCase(),
          figmaStyle: styleName('text'),
        }, name);
        const samples = ((style as { samples?: string[] }).samples ??= []) as string[];
        const sample = layer.characters.trim().slice(0, 60);
        if (samples.length < 3 && !samples.includes(sample)) samples.push(sample);
      }
      entry.text = layer.characters;
      entry.textStyle = parts[0];
      delete (entry.textStyle as { fills?: unknown }).fills;
    }

    if (layer.type === 'INSTANCE') {
      const variant = Object.entries(variantsOf(layer)).map(([k, v]) => `${k}: ${v}`).join(', ');
      entry.component = { name: layer.name, variant };
      counted(components, { name: layer.name, variant }, name);
      if (layer.componentId) placed.add(layer.componentId);
    }
    for (const link of layer.interactions ?? []) {
      const actions = (link.actions ?? []).filter(Boolean);
      const wait = link.trigger?.timeout ?? link.trigger?.delay;
      // An action Figma wrote as null is listed as such, not dropped.
      if (!actions.length) interactions.push({ layer: name, trigger: link.trigger?.type, unreadable: true });
      for (const action of actions) {
        interactions.push({
          layer: name, trigger: link.trigger?.type, destination: action!.destinationId ?? undefined,
          transitionMs: action!.transition?.duration === undefined ? undefined : Math.round(action!.transition.duration * 1000),
          easing: action!.transition?.easing?.type,
          transition: action!.transition?.type,
          delayMs: wait === undefined ? undefined : Math.round(wait * 1000),
        });
      }
    }
    if (layer.boundVariables && Object.keys(layer.boundVariables).length) entry.variables = Object.keys(layer.boundVariables);
    // Single shapes inside a drawing can have their own fill.
    for (const override of Object.values(layer.fillOverrideTable ?? {})) shown(override?.fills, 'fill', 'fill');
    layers.push(entry);
    for (const child of layer.children ?? []) walk(child, layer.id, alpha, inner);
  }
  walk(frame.document as Layer, undefined, 1, { x: 0, y: 0, width: origin.width, height: origin.height });

  const styleList = (ids: Iterable<string>) => [...ids].flatMap((id) => (named[id]?.name ? [{ name: named[id].name!, kind: named[id].styleType }] : []));
  /** States Figma defines for the placed components that the frame does not show. */
  const componentStates = (frame.variants ?? []).map((set) => ({
    component: set.name,
    placed: (set.children ?? []).filter((v) => placed.has(v.id)).map((v) => v.name),
    notPlaced: (set.children ?? []).filter((v) => !placed.has(v.id)).map((v) => v.name),
  }));
  const hiddenInside = notUsed.layers.reduce((sum, l) => sum + 1 + l.layersInside, 0);
  const summary = {
    layersUsed: layers.length, layersNotUsed: hiddenInside, texts: layers.filter((l) => l.text).length,
    colors: new Set([...colors.values()].map((c) => c.value)).size, gradients: gradients.size, textStyles: textStyles.size,
    effects: effects.size, components: components.size, images: images.length,
  };
  return {
    design: {
      format: 'visual-compare/design', about: 'Everything this frame uses. Only what is listed here is checked against the site.',
      viewport, frame: frame.name, summary,
      colors: byUse(colors), gradients: byUse(gradients), fonts: [...fonts].sort(), textStyles: byUse(textStyles), effects: byUse(effects),
      borders: byUse(borders), corners: byUse(corners), spacing: { gaps: byUse(gaps), padding: byUse(paddings) },
      components: byUse(components), images, interactions, namedStyles: styleList(usedStyles), layers,
    },
    notUsed: {
      format: 'visual-compare/not-used', about: 'In the Figma data but not part of the design as seen. None of it is checked.',
      viewport, frame: frame.name,
      summary: {
        layers: hiddenInside, paints: notUsed.paints.length, effects: notUsed.effects.length,
        namedStyles: [...unusedStyles].filter((id) => !usedStyles.has(id)).length,
      },
      ...notUsed,
      namedStyles: styleList([...unusedStyles].filter((id) => !usedStyles.has(id))),
      componentStates,
    },
  };
}
