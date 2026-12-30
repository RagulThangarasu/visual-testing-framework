/**
 * The look of a layer: colours, gradients, shadows and blurs, and the states a
 * component has in Figma. Page values are compared in the same shapes.
 */
import type { Color, FigmaNode, Paint, Rgba } from './baseline.ts';

export type Shadow = { inset: boolean; x: number; y: number; blur: number; spread: number; color: Rgba };

/** What a component looks like in one state. */
export type Style = {
  background?: Rgba;
  /** Colours of a gradient background, in order. */
  gradient?: Rgba[];
  textColor?: Rgba;
  border?: { width: number; color: Rgba };
  shadows: Shadow[];
  underline: boolean;
  fontWeight?: number;
  /** The colours of an icon that has no text: what its drawing is filled or outlined with. */
  icon?: Rgba[];
  /** The icon's colours are the ones its SVG writes, not ones read from a picture. */
  iconExact?: boolean;
  /** A focus ring drawn as an outline. Only pages have it; Figma draws rings as borders or shadows. */
  outline?: string;
};
/** The states a design or a page can show beyond rest. */
export const STATE_NAMES = ['hover', 'pressed', 'focus'] as const;
export type StateName = (typeof STATE_NAMES)[number];

export type Interaction = {
  /** Figma's trigger, for example ON_HOVER or ON_CLICK. */
  trigger: string;
  destination?: string;
  /** Milliseconds. */
  duration?: number;
  easing?: string;
  /** How the screen changes: SMART_ANIMATE, DISSOLVE, MOVE_IN... */
  kind?: string;
  /** Milliseconds a timed step waits (AFTER_TIMEOUT), or a hover waits before it acts. */
  delay?: number;
  /** Figma listed this trigger but exported no action for it, so what it does is not known. */
  unreadable?: boolean;
};

const round = (n: number) => Math.round(n * 100) / 100;

export const toRgba = ({ r, g, b, a = 1 }: Color, alpha = 1): Rgba => [
  Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), round(a * alpha),
];

export const hex = ([r, g, b, a]: Rgba) =>
  `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}${a < 1 ? ` ${Math.round(a * 100)}%` : ''}`;

const visible = (paints: Paint[] | undefined) => (paints ?? []).filter((p) => p.visible !== false && (p.opacity ?? 1) > 0);

/** The topmost visible solid paint, as 0-255 colour with 0-1 alpha. */
export function solid(paints: Paint[] | undefined, opacity = 1): Rgba | undefined {
  const top = visible(paints).at(-1);
  if (!top || top.type !== 'SOLID' || !top.color) return undefined; // gradients and images are not one colour
  return toRgba(top.color, (top.opacity ?? 1) * opacity);
}

/**
 * The colours of every gradient that can be seen on a layer. Fills are drawn bottom to top, so
 * the list is read from the top down and stops at a paint that covers everything below it.
 */
export function gradientOf(paints: Paint[] | undefined, opacity = 1): Rgba[] | undefined {
  const found: Rgba[] = [];
  for (const paint of [...visible(paints)].reverse()) {
    if (paint.type.startsWith('GRADIENT') && paint.gradientStops?.length) {
      for (const stop of paint.gradientStops) {
        const c = toRgba(stop.color, (paint.opacity ?? 1) * opacity);
        // The same colour twice in a row is one stop (a flat band).
        if (!found.length || !sameColor(found.at(-1)!, c)) found.push(c);
      }
    }
    // A fully opaque solid or picture hides what is under it.
    const covers = (paint.type === 'SOLID' || paint.type === 'IMAGE') && (paint.opacity ?? 1) >= 1 && (paint.type === 'IMAGE' || (paint.color?.a ?? 1) >= 1);
    if (covers) break;
  }
  return found.length ? found : undefined;
}

export function effectsOf(node: FigmaNode, opacity = 1) {
  const on = (node.effects ?? []).filter((e) => e.visible !== false);
  const shadows: Shadow[] = on
    .filter((e) => (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') && e.color)
    .map((e) => ({
      inset: e.type === 'INNER_SHADOW',
      x: round(e.offset?.x ?? 0), y: round(e.offset?.y ?? 0), blur: round(e.radius ?? 0), spread: round(e.spread ?? 0),
      color: toRgba(e.color!, opacity),
    }))
    .filter((s) => s.color[3] > 0.01);
  const radius = (type: string) => {
    const found = on.find((e) => e.type === type && (e.radius ?? 0) > 0);
    return found ? round(found.radius!) : undefined;
  };
  return { shadows, blur: radius('LAYER_BLUR'), backdrop: radius('BACKGROUND_BLUR') };
}

export const shadowText = ({ inset, x, y, blur, spread, color }: Shadow) =>
  `${inset ? 'inner ' : ''}${x}px ${y}px ${blur}px ${spread}px ${hex(color)}`;
export const gradientText = (colors: Rgba[]) => colors.map(hex).join(' → ');

export const nearColor = (a: Rgba, b: Rgba, tolerance = 6) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tolerance);
export const sameColor = (a: Rgba, b: Rgba) => nearColor(a, b, 4) && Math.abs(a[3] - b[3]) <= 0.03;

export const sameShadow = (a: Shadow, b: Shadow) =>
  a.inset === b.inset &&
  Math.abs(a.x - b.x) <= 2 &&
  Math.abs(a.y - b.y) <= 2 &&
  Math.abs(a.blur - b.blur) <= Math.max(3, a.blur * 0.1) &&
  Math.abs(a.spread - b.spread) <= 2 &&
  nearColor(a.color, b.color) &&
  Math.abs(a.color[3] - b.color[3]) <= 0.06;

/** Both gradients use the same colours; fully transparent stops only shape the fade. */
export function sameGradient(a: Rgba[], b: Rgba[]) {
  const solidStops = (list: Rgba[]) => list.filter((c) => c[3] > 0.05);
  const within = (from: Rgba[], to: Rgba[]) => solidStops(from).every((c) => to.some((d) => nearColor(c, d, 8)));
  return within(a, b) && within(b, a);
}

// ---------------------------------------------------------------- component states

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const RESTING = /^(default|rest|resting|normal|enabled)$/;
const STATE_WORDS: Record<StateName, RegExp> = {
  hover: /^(hover|hovered|onhover|mouseover)$/,
  pressed: /^(active|pressed|press|onpress|clicked|down)$/,
  focus: /^(focus|focused|focusvisible|keyboardfocus)$/,
};

/** The state a layer's name or variant values describe, if any. */
export const stateOf = (parts: string[]): StateName | undefined =>
  STATE_NAMES.find((state) => parts.some((p) => STATE_WORDS[state].test(plain(p))));
/** The same for a component in any state, so the design of another state can be found for it. */
export const componentKey = (parts: string[]) =>
  parts.map(plain).filter((p) => p && !RESTING.test(p) && !stateOf([p])).sort().join('|');

/** The variant values of an instance, for example { Color: "Gradient", State: "Default" }. */
export function variantsOf(node: FigmaNode): Record<string, string> {
  return Object.fromEntries(
    Object.entries(node.componentProperties ?? {})
      .filter(([, p]) => p.type === 'VARIANT')
      .map(([name, p]) => [name, String(p.value)]),
  );
}

export function styleOf(node: FigmaNode, opacity = 1): Style {
  const text = (n: FigmaNode): FigmaNode | undefined => {
    if (n.visible === false) return;
    if (n.type === 'TEXT') return n;
    for (const child of n.children ?? []) {
      const found = text(child);
      if (found) return found;
    }
  };
  const alpha = opacity * (node.opacity ?? 1);
  const label = text(node);
  const stroke = solid(node.strokes, alpha);
  const own = node.type === 'TEXT' ? undefined : node;
  // Text styled character by character: when one style covers all of it, that is its look.
  const overrides = label?.characterStyleOverrides ?? [];
  const used = new Set(overrides);
  if (overrides.length < (label?.characters?.length ?? 0)) used.add(0);
  const only = used.size === 1 ? label?.styleOverrideTable?.[[...used][0]] : undefined;
  const type = { ...label?.style, ...only };
  return {
    background: solid(own?.fills, alpha),
    gradient: gradientOf(own?.fills, alpha),
    textColor: label && solid(only?.fills ?? label.fills, alpha),
    border: own && stroke && (node.strokeWeight ?? 0) > 0 ? { width: node.strokeWeight!, color: stroke } : undefined,
    shadows: effectsOf(node, alpha).shadows,
    underline: type.textDecoration === 'UNDERLINE',
    fontWeight: type.fontWeight,
  };
}

const DRAWING = /VECTOR|LINE|BOOLEAN|STAR|POLYGON|ELLIPSE/;

/** The colours the drawings of a layer are painted with; undefined when it also has text. */
function drawingColors(node: FigmaNode, opacity: number): Rgba[] | undefined {
  const found: Rgba[] = [];
  let text = false;
  const walk = (layer: FigmaNode, alpha: number) => {
    if (layer.visible === false) return;
    const own = alpha * (layer.opacity ?? 1);
    text ||= layer.type === 'TEXT';
    if (DRAWING.test(layer.type)) {
      for (const paints of [layer.fills, layer.strokeWeight === 0 ? [] : layer.strokes]) {
        const gradient = gradientOf(paints, own);
        const color = solid(paints, own);
        for (const c of gradient ?? (color ? [color] : [])) if (!found.some((known) => sameColor(known, c))) found.push(c);
      }
    }
    for (const child of layer.children ?? []) walk(child, own);
  };
  walk(node, opacity);
  return text || !found.length ? undefined : found;
}

/**
 * A component at rest and in another state. Often only a layer inside it changes,
 * so the two are compared layer by layer and the first one that differs is described.
 */
export function stateStyles(rest: FigmaNode, other: FigmaNode, opacity = 1): [Style, Style] {
  const surface = (s: Style) => JSON.stringify([s.background, s.gradient, s.border, s.shadows]);
  const result: [Style, Style] = [styleOf(rest, opacity), styleOf(other, opacity)];
  const queue: [FigmaNode, FigmaNode][] = [[rest, other]];
  while (queue.length) {
    const [a, b] = queue.shift()!;
    // The strokes and fills of drawings (an icon's lines) are not the component's border or background.
    if (a.type !== 'TEXT' && !/VECTOR|LINE|BOOLEAN|STAR|POLYGON|ELLIPSE/.test(a.type)) {
      const [x, y] = [styleOf(a, opacity), styleOf(b, opacity)];
      if (surface(x) !== surface(y)) {
        for (const [i, found] of [x, y].entries()) {
          Object.assign(result[i], { background: found.background, gradient: found.gradient, border: found.border, shadows: found.shadows });
        }
        break;
      }
    }
    const others = b.children ?? [];
    (a.children ?? []).forEach((child, i) => {
      const twin = others.find((o) => o.name === child.name && o.type === child.type) ?? others[i];
      if (twin && child.visible !== false) queue.push([child, twin]);
    });
  }
  const [before, after] = [drawingColors(rest, opacity), drawingColors(other, opacity)];
  if (before && after && JSON.stringify(before) !== JSON.stringify(after)) {
    result[0] = { ...result[0], icon: before };
    result[1] = { ...result[1], icon: after };
  }
  return result;
}

/** Prototype links and transitions set on a layer. */
export function interactionsOf(node: FigmaNode): Interaction[] {
  const found: Interaction[] = (node.interactions ?? []).flatMap((i): Interaction[] => {
    const trigger = i.trigger?.type ?? 'UNKNOWN';
    // Seconds in the file; the timed step's wait and a hover's delay.
    const wait = i.trigger?.timeout ?? i.trigger?.delay;
    const delay = wait === undefined ? undefined : Math.round(wait * 1000);
    const actions = (i.actions ?? []).filter(Boolean);
    // Figma writes an action it cannot describe as null: say so, instead of acting as if there were none.
    if (!actions.length) return [{ trigger, unreadable: true }];
    return actions.map((action) => ({
      trigger,
      destination: action!.destinationId ?? undefined,
      duration: action!.transition?.duration === undefined ? undefined : Math.round(action!.transition.duration * 1000),
      easing: action!.transition?.easing?.type,
      kind: action!.transition?.type,
      delay,
    }));
  });
  // Older files describe a transition on the layer itself.
  if (!found.length && node.transitionNodeID) {
    found.push({ trigger: 'ON_CLICK', destination: node.transitionNodeID, duration: node.transitionDuration, easing: node.transitionEasing });
  }
  return found;
}

export const HOVER_TRIGGERS = ['ON_HOVER', 'MOUSE_ENTER', 'WHILE_HOVERING'];
export const PRESS_TRIGGERS = ['ON_PRESS', 'WHILE_PRESSING', 'MOUSE_DOWN'];

export type States = {
  byId: Map<string, FigmaNode>;
  rest: Map<string, FigmaNode>;
  /** Which exported file each layer comes from, when they come from several. */
  files?: Map<string, string>;
} & Record<StateName, Map<string, FigmaNode>>;

/**
 * A copy of a component can be recoloured where it is placed (white text on a blue
 * card). The design's state was drawn for the original colours, so for what was
 * recoloured it says nothing. Returns undefined when nothing it says still applies.
 */
export function stateFor(placedRest: Style, wanted: Style, original: [Style, Style]): Style | undefined {
  const [rest, state] = original;
  const result: Style = { ...wanted };
  let dropped = false;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const property of ['textColor', 'background', 'gradient', 'border', 'fontWeight', 'underline', 'icon'] as const) {
    if (same(rest[property], state[property]) || same(placedRest[property], rest[property])) continue;
    Object.assign(result, { [property]: placedRest[property] });
    dropped = true;
  }
  const says = (['textColor', 'background', 'gradient', 'border', 'shadows', 'underline', 'fontWeight', 'icon'] as const).some((p) => !same(result[p], placedRest[p]));
  return dropped && !says ? undefined : result;
}

/** Every state design in the given frames: variants, state examples and variant frames. */
export function collectStates(documents: FigmaNode[]): States {
  const states: States = { byId: new Map(), rest: new Map(), hover: new Map(), pressed: new Map(), focus: new Map() };
  const add = (parts: string[], node: FigmaNode) => {
    const key = componentKey(parts);
    const state = stateOf(parts);
    if (state && key && !states[state].has(key)) states[state].set(key, node);
  };
  const walk = (node: FigmaNode, parent?: FigmaNode) => {
    states.byId.set(node.id, node);
    if (node.type === 'INSTANCE') add([node.name, ...Object.values(variantsOf(node))], node);
    else if (parent?.type === 'COMPONENT_SET') {
      const parts = [parent.name, ...node.name.split(',').map((pair) => pair.split('=').pop()!)];
      add(parts, node);
      const key = componentKey(parts);
      if (!stateOf(parts) && !states.rest.has(key)) states.rest.set(key, node);
    } else if (!parent || node.name.includes('/')) {
      // A frame named like "Button/Primary/Hover", on its own or inside a page or section, is that state of the component.
      const parts = node.name.split('/');
      add(parts, node);
      const key = componentKey(parts);
      if (node.name.includes('/') && !stateOf(parts) && key && !states.rest.has(key)) states.rest.set(key, node);
    }
    for (const child of node.children ?? []) walk(child, node);
  };
  for (const document of documents) walk(document);
  return states;
}
