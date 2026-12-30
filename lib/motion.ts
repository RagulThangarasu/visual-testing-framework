/**
 * What moves and reacts on a page: its animations, and what each button, link, field
 * and card looks like hovered, pressed (active) and focused. For this the mouse is
 * only moved, and the other states are switched on by the browser's developer tools,
 * which send the page no events. Clicking, when asked for, comes last (clicks.ts).
 */
import type { BrowserContext, ElementHandle, Page } from '@playwright/test';
import type { Rect } from './baseline.ts';
import { hex, type Style } from './looks.ts';
import type { Rgba } from './baseline.ts';
import { clickThrough, type Clicked } from './clicks.ts';
import { pageTools } from './page-tools.ts';
import { PNG } from 'pngjs';

/** An element's look in a state that was switched on, and what differs from before it. */
export type Reading = { style: Style; changes: string[] };

/** One element, tried in each state. */
export type Hovered = {
  /** Finds the same element on a later visit. */
  key: string;
  label: string;
  text: string;
  box: Rect;
  /** How many elements look the same, this one standing for all of them. */
  similar: number;
  /** In words, for example "background colour #fff → #eee". Empty when nothing changed. */
  changes: string[];
  rest: Style;
  hover: Style;
  /** Longest transition in milliseconds; 0 when the change is instant. */
  duration: number;
  easing?: string;
  /** False on a touch screen, which has no hover. */
  hoverTested: boolean;
  /** The mouse could not stay on it, so the browser switched the hover on instead. */
  hoverForced?: boolean;
  /** Only Chrome's engine can switch these on without events. Pressed changes are those added to hover. */
  pressed?: Reading;
  focus?: Reading;
  /** Pictures of the element in each state, as proof of what was seen. */
  shots?: Partial<Record<'rest' | 'hover' | 'pressed' | 'focus', Buffer>>;
};
export type Animation = {
  label: string;
  box: Rect;
  name: string;
  duration: number;
  repeats: string;
  properties: string[];
  /** The values it moves between, when the browser tells. */
  keyframes: string;
  count: number;
};
export type Motion = {
  /** A touch screen: there is no hover to test. */
  touch: boolean;
  /** Whether pressed and focus states could be tested in this browser. */
  forced: boolean;
  hovered: Hovered[];
  animations: Animation[];
  /** Elements that could not be hovered, because something covers them or there were too many. */
  skipped: number;
  /** What each control did when clicked; absent when clicking was not asked for. */
  clicks?: Clicked[];
};

/** Elements that must be tried: where the design has components, or ones approved earlier. */
export type Wanted = { text?: string; box?: Rect; key?: string; /** With a key: tag and first class, such as “a.button”. */ kind?: string };
/** The design's own words and layer places: only controls found among them are clicked. */
export type Known = { texts: string[]; boxes: Rect[] };

const MAX_HOVERS = 200;
const MAX_SETTLE = 1500;
/** Hovering stops after this long, so a slow page still gets its result. */
const HOVER_TIME = 240_000;

/** Something seen to move, noted as it happened. */
type Moved = { element: Element; name: string; duration: number; repeats: number; properties: string[] };
type Watching = Window & { __visualCompareMoved?: Map<Element, Map<string, Moved>> };

/**
 * Notes what moves from the first moment of every page: CSS animations, transitions
 * that start by themselves (as content scrolls into view), and movement made by
 * scripts. By the time the page has settled these are over and could not be found.
 */
export const watchMotion = (context: BrowserContext) =>
  context.addInitScript(() => {
    const holder = window as unknown as Watching;
    const moved = (holder.__visualCompareMoved = new Map<Element, Map<string, Moved>>());
    const note = (element: Element, name: string, duration: number, repeats = 1, properties: string[] = []) => {
      if (!(element instanceof Element) || duration <= 10 || moved.size > 200) return;
      const names = moved.get(element) ?? new Map<string, Moved>();
      moved.set(element, names);
      const known = names.get(name);
      if (known) known.properties = [...new Set([...known.properties, ...properties])];
      else names.set(name, { element, name, duration, repeats, properties });
    };
    const at = (list: string, index: number) => {
      const values = list.split(',').map((v) => v.trim());
      return values[index % values.length];
    };
    const ms = (value: string) => parseFloat(value) * (value.endsWith('ms') ? 1 : 1000);
    addEventListener('animationstart', (event) => {
      const element = event.target as Element;
      const style = getComputedStyle(element, event.pseudoElement || null);
      const index = style.animationName.split(',').map((n) => n.trim()).indexOf(event.animationName);
      if (index < 0) return;
      const count = at(style.animationIterationCount, index);
      note(element, event.animationName, ms(at(style.animationDuration, index)), count === 'infinite' ? Infinity : Number(count));
    }, true);
    addEventListener('transitionrun', (event) => {
      const element = event.target as Element;
      const style = getComputedStyle(element, event.pseudoElement || null);
      const names = style.transitionProperty.split(',').map((n) => n.trim());
      const index = Math.max(0, names.includes(event.propertyName) ? names.indexOf(event.propertyName) : names.indexOf('all'));
      note(element, 'transition as the page loads or scrolls', ms(at(style.transitionDuration, index)), 1, [event.propertyName]);
    }, true);
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const duration = typeof options === 'number' ? options : Number(options?.duration) || 0;
      const repeats = typeof options === 'number' ? 1 : (options?.iterations ?? 1);
      const properties = Object.keys((Array.isArray(frames) ? frames[0] : frames) ?? {});
      note(this, (typeof options === 'object' && options.id) || 'script animation', duration, repeats, properties);
      return animate.call(this, frames, options);
    };
    // Libraries that move things by rewriting their style, step by step.
    const steps = new WeakMap<Element, { values: Set<string>; first: number }>();
    new MutationObserver((changes) => {
      for (const change of changes) {
        const element = change.target as HTMLElement;
        const value = `${element.style.transform}|${element.style.opacity}|${element.style.translate}`;
        if (value === '||') continue;
        const seen = steps.get(element) ?? { values: new Set<string>(), first: performance.now() };
        steps.set(element, seen);
        if (seen.values.size < 8) seen.values.add(value);
        if (seen.values.size >= 5) {
          note(element, 'movement made by a script', Math.max(50, Math.round(performance.now() - seen.first)), 1, ['transform', 'opacity']);
        }
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
  });

async function readAnimations(page: Page): Promise<Animation[]> {
  const tools = await pageTools(page);
  return page.evaluate((tools) => {
    const found = new Map<string, { label: string; box: unknown; name: string; duration: number; repeats: string; properties: string[]; keyframes: string; count: number }>();
    const seen = new Map<Element, Set<string>>();
    const add = (element: Element, name: string, duration: number, repeats: number, properties: string[], keyframes = '') => {
      const names = seen.get(element) ?? new Set<string>();
      seen.set(element, names);
      if (names.has(name) || duration <= 0) return;
      names.add(name);
      if (!element.checkVisibility()) return;
      const r = element.getBoundingClientRect();
      const first = typeof element.className === 'string' ? element.className.split(/\s+/)[0] : '';
      const key = `${element.tagName}.${first}|${name}`;
      const existing = found.get(key);
      if (existing) return void existing.count++;
      found.set(key, {
        label: tools.label(element),
        box: { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height },
        name, duration: Math.round(duration),
        repeats: repeats === Infinity ? 'repeats forever' : repeats > 1 ? `${repeats} times` : 'once',
        properties: properties.slice(0, 6), keyframes, count: 1,
      });
    };
    const keyframeProperties = (animation: Animation_) => {
      const frames = (animation.effect as KeyframeEffect).getKeyframes?.() ?? [];
      return [...new Set(frames.flatMap((f) => Object.keys(f)))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k));
    };
    type Animation_ = globalThis.Animation;
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) continue;
      const effect = animation.effect as KeyframeEffect | null;
      if (!effect?.target) continue;
      const timing = effect.getComputedTiming();
      const name = animation instanceof CSSAnimation ? animation.animationName : animation.id || 'script animation';
      const frames = effect.getKeyframes().map((f) => {
        const values = Object.entries(f).filter(([k]) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k));
        return `${Math.round((f.computedOffset ?? 0) * 100)}% ${values.map(([k, v]) => `${k} ${v}`).join(', ')}`;
      });
      add(effect.target, name, Number(timing.duration) || 0, timing.iterations ?? 1, keyframeProperties(animation), frames.join(' → ').slice(0, 300));
    }
    // Animations that already finished are still declared on their elements.
    const seconds = (value: string) => parseFloat(value) * (value.trim().endsWith('ms') ? 1 : 1000);
    for (const element of Array.from(document.body.querySelectorAll('*')).slice(0, 25_000)) {
      const style = getComputedStyle(element);
      if (style.animationName === 'none') continue;
      const names = style.animationName.split(',');
      const durations = style.animationDuration.split(',');
      const repeats = style.animationIterationCount.split(',');
      names.forEach((name, i) => {
        const count = repeats[i % repeats.length].trim();
        add(element, name.trim(), seconds(durations[i % durations.length]), count === 'infinite' ? Infinity : Number(count), []);
      });
    }
    for (const names of (window as unknown as Watching).__visualCompareMoved?.values() ?? []) {
      for (const moved of names.values()) {
        if (moved.element.isConnected) add(moved.element, moved.name, moved.duration, moved.repeats, moved.properties);
      }
    }
    return [...found.values()].slice(0, 40);
  }, tools) as Promise<Animation[]>;
}

/** The elements to try: those the design has components for first, then one of each other kind of control. */
async function candidates(page: Page, wanted: Wanted[], onlyWanted: boolean) {
  const picked = await page.evaluateHandle(({ wanted, onlyWanted }) => {
    const INTERACTIVE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"]), [onclick]';
    const usable = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8 && r.right + scrollX > 0 && r.bottom + scrollY > 0 &&
        el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !(el as HTMLButtonElement).disabled;
    };
    const all = Array.from(document.body.querySelectorAll('*')).slice(0, 25_000).filter(usable);
    const normal = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
    const painted = (el: Element) => {
      const s = getComputedStyle(el);
      return s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backgroundImage !== 'none' || s.boxShadow !== 'none' || parseFloat(s.borderTopWidth) > 0;
    };
    const overlap = (el: Element, box: { x: number; y: number; width: number; height: number }) => {
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right + scrollX, box.x + box.width) - Math.max(r.left + scrollX, box.x);
      const h = Math.min(r.bottom + scrollY, box.y + box.height) - Math.max(r.top + scrollY, box.y);
      return w <= 0 || h <= 0 ? 0 : (w * h) / (r.width * r.height + box.width * box.height - w * h);
    };
    const keyOf = (el: Element) =>
      `${el.tagName.toLowerCase()}|${(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('href') || el.getAttribute('title') || el.getAttribute('class') || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100)}`;
    const first = new Set<Element>();
    /** As `label` names an element: its tag, then its id or first class. */
    const kindOf = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : el.classList.length ? `.${el.classList[0]}` : ''}`;
    for (const { text, box, key, kind } of wanted) {
      let best: Element | undefined = key ? all.find((el) => keyOf(el) === key && (!kind || kindOf(el) === kind)) : undefined;
      // An element asked for by name that is not here is not replaced by another.
      if (key && !best) continue;
      if (!best && text) {
        // The innermost element with that text, then the control or painted block around it.
        const inner = all.filter((el) => normal((el as HTMLElement).innerText ?? '') === normal(text)).at(-1);
        for (let a = inner, up = 0; a && up < 5; a = a.parentElement ?? undefined, up++) {
          if (a.matches(INTERACTIVE)) { best = a; break; }
          if (!best && painted(a)) best = a;
        }
        best ??= inner;
      }
      if (box) best ??= all.map((el) => ({ el, score: overlap(el, box) })).filter((c) => c.score >= 0.6).sort((a, b) => b.score - a.score)[0]?.el;
      // Hover belongs to links and buttons.
      if (onlyWanted && best && !best.matches(INTERACTIVE)) best = best.closest(INTERACTIVE) ?? best.querySelector(INTERACTIVE) ?? undefined;
      if (onlyWanted && !best && box && !text) {
        // An icon button: one of about the icon's size, near where the icon should be.
        const gap = (el: Element) => {
          const r = el.getBoundingClientRect();
          return Math.hypot(r.x + scrollX + r.width / 2 - box.x - box.width / 2, r.y + scrollY + r.height / 2 - box.y - box.height / 2);
        };
        const alike = (a: number, b: number) => a / b >= 0.6 && a / b <= 1.7;
        best = all
          .filter((el) => el.matches(INTERACTIVE) && alike(el.getBoundingClientRect().width, box.width) && alike(el.getBoundingClientRect().height, box.height) && gap(el) <= 150)
          .sort((a, b) => gap(a) - gap(b))[0];
      }
      if (best && best !== document.body) first.add(best);
    }
    const groups = new Map<string, { element: Element; similar: number }>();
    // Every control is hovered, not only those the design has a hover for: one of each kind of look, with
    // how many are like it. What Figma does not describe is shown as seen, and never counted as wrong.
    for (const el of all) {
      if (!el.matches(INTERACTIVE) || first.has(el)) continue;
      const s = getComputedStyle(el);
      // Links with words are each hovered: one can miss the hover its neighbours have.
      const words = ((el as HTMLElement).innerText ?? '').trim();
      const key = [el.tagName, el.getAttribute('class'), s.color, s.backgroundColor, s.fontSize, s.fontWeight, words].join('|');
      const group = groups.get(key);
      if (group) group.similar++;
      else groups.set(key, { element: el, similar: 1 });
    }
    return [...[...first].map((element) => ({ element, similar: 1 })), ...groups.values()];
  }, { wanted, onlyWanted });
  const length = await picked.evaluate((list) => list.length);
  const found: { element: ElementHandle<Element>; similar: number }[] = [];
  for (let i = 0; i < Math.min(length, MAX_HOVERS); i++) {
    const element = (await picked.evaluateHandle((list, i) => list[i].element, i)) as ElementHandle<Element>;
    found.push({ element, similar: await picked.evaluate((list, i) => list[i].similar, i) });
  }
  return { found, left: Math.max(0, length - MAX_HOVERS) };
}

/**
 * The colours an icon is painted with, as the page's own SVG writes them: inline, as a
 * picture, or as a background. Undefined when the icon is not an SVG that can be read.
 */
const paintsOf = (element: ElementHandle<Element>): Promise<Rgba[] | undefined> =>
  element.evaluate(async (el) => {
    const brush = document.createElement('canvas').getContext('2d')!;
    const parse = (value: string): [number, number, number, number] | undefined => {
      if (!value || /^(none|transparent|inherit|currentcolor|url\()/i.test(value.trim())) return;
      brush.fillStyle = '#010203';
      brush.fillStyle = value;
      const text = String(brush.fillStyle);
      if (text === '#010203') return; // not a colour the browser knows
      if (text.startsWith('#')) return [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16)).concat(1) as [number, number, number, number];
      const [r, g, b, a = 1] = (text.match(/[\d.]+/g) ?? []).map(Number);
      return [r, g, b, a];
    };
    const found: [number, number, number, number][] = [];
    const add = (value: string) => {
      const color = parse(value);
      if (color && color[3] > 0.05 && !found.some((c) => c.join() === color.join())) found.push(color);
    };
    const read = (svg: Element, live: boolean) => {
      for (const shape of Array.from(svg.querySelectorAll('path, circle, rect, polygon, polyline, line, ellipse'))) {
        if (shape.closest('defs, clipPath, mask')) continue;
        const style = live ? getComputedStyle(shape) : undefined;
        for (const kind of ['fill', 'stroke'] as const) {
          const value = style ? style[kind] : (shape.getAttribute(kind) ?? shape.closest(`[${kind}]`)?.getAttribute(kind) ?? '');
          const gradient = value.match(/url\(["']?[^#)]*#([^"')]+)/)?.[1];
          if (!gradient) add(value);
          else for (const stop of Array.from(svg.querySelectorAll(`[id="${gradient}"] stop`))) add(live ? getComputedStyle(stop).stopColor : (stop.getAttribute('stop-color') ?? ''));
        }
      }
    };
    const inline = el.matches('svg') ? el : el.querySelector('svg');
    if (inline) read(inline, true);
    else {
      const image = el.matches('img') ? el : el.querySelector('img');
      const behind = getComputedStyle(el).backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
      const address = image?.getAttribute('src') ?? behind;
      if (!address || !/\.svg(\?|#|$)|^data:image\/svg/i.test(address)) return;
      try {
        const file = await (await fetch(address)).text();
        read(new DOMParser().parseFromString(file, 'image/svg+xml').documentElement, false);
      } catch {
        return; // another site's file that may not be read
      }
    }
    return found.length ? found : undefined;
  }).catch(() => undefined);

/** Reads an element's look, as numbers to compare and as words to show. */
async function reader(page: Page) {
  const tools = await pageTools(page);

  const read = (element: ElementHandle<Element>) =>
    element.evaluate((el, tools) => {
      const { color, shadows, filterShadows, gradient, label } = tools;
      const nodes = [el, ...Array.from(el.querySelectorAll('*')).slice(0, 30)];
      const PROPERTIES = [
        ['color', 'text colour'], ['background-color', 'background colour'], ['background-image', 'background image'],
        ['border-top-color', 'border colour'], ['border-top-width', 'border width'], ['box-shadow', 'shadow'],
        ['text-decoration-line', 'underline'], ['opacity', 'opacity'], ['transform', 'transform'], ['translate', 'position'],
        ['scale', 'size'], ['filter', 'filter'], ['outline-style', 'outline'], ['outline-color', 'outline colour'], ['outline-width', 'outline width'],
        ['visibility', 'visibility'], ['font-weight', 'font weight'], ['font-size', 'font size'], ['letter-spacing', 'letter spacing'],
      ];
      const values: Record<string, string> = {};
      let duration = 0;
      let easing: string | undefined;
      nodes.forEach((node, i) => {
        // A running animation changes values on its own.
        const moving = node.getAnimations().some((a) => !(a instanceof CSSTransition) && a.playState === 'running');
        for (const layer of ['', '::before', '::after']) {
          const style = getComputedStyle(node, layer || undefined);
          if (layer && style.content === 'none') continue;
          // The colour of a line that is not drawn changes with the text and shows nothing.
          const unseen = style.borderTopStyle === 'none' || parseFloat(style.borderTopWidth) === 0;
          // Drawn icons change their fill and lines rather than their text colour.
          const drawn: string[][] = node instanceof SVGElement && !layer ? [['fill', 'icon colour'], ['stroke', 'icon line colour']] : [];
          for (const [property, name] of [...PROPERTIES, ...drawn]) {
            if (unseen && property === 'border-top-color') continue;
            if ((property === 'outline-color' || property === 'outline-width') && style.outlineStyle === 'none') continue;
            if (moving && ['opacity', 'transform', 'translate', 'scale', 'filter'].includes(property)) continue;
            values[`${i}|${i ? label(node).split(' “')[0] : ''}${layer}|${name}`] = style.getPropertyValue(property);
          }
          if (layer) values[`${i}|${layer}|width`] = style.width;
          const times = style.transitionDuration.split(',').map((d) => parseFloat(d) * 1000);
          const delays = style.transitionDelay.split(',').map((d) => parseFloat(d) * 1000);
          times.forEach((time, t) => {
            const total = time + (delays[t % delays.length] || 0);
            if (time > 0 && total > duration) {
              duration = total;
              easing = style.transitionTimingFunction.split(/,(?![^(]*\))/)[0];
            }
          });
        }
      });
      const own = getComputedStyle(el);
      const textual = nodes.find((n) => Array.from(n.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && c.textContent!.trim())) ?? el;
      // A control is often painted by something inside it.
      const painted = nodes.find((n) => {
        const s = getComputedStyle(n);
        return color(s.backgroundColor) || gradient(s.backgroundImage);
      }) ?? el;
      const paintedStyle = getComputedStyle(painted);
      let underline = false;
      for (let a: Element | null = textual; a; a = a.parentElement) underline ||= getComputedStyle(a).textDecorationLine.includes('underline');
      const borderWidth = own.borderTopStyle === 'none' ? 0 : parseFloat(own.borderTopWidth);
      const borderColor = borderWidth ? color(own.borderTopColor) : undefined;
      const r = el.getBoundingClientRect();
      const ring = own.outlineStyle !== 'none' && parseFloat(own.outlineWidth) > 0 ? color(own.outlineColor) : undefined;
      return {
        values, duration: Math.round(duration), easing,
        key: `${el.tagName.toLowerCase()}|${(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('href') || el.getAttribute('title') || el.getAttribute('class') || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100)}`,
        ring: ring && { width: parseFloat(own.outlineWidth), color: ring },
        label: label(el),
        text: ((el as HTMLElement).innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 200),
        box: { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height },
        style: {
          fontWeight: parseFloat(getComputedStyle(textual).fontWeight) || undefined,
          background: color(paintedStyle.backgroundColor),
          gradient: gradient(paintedStyle.backgroundImage),
          textColor: color(getComputedStyle(textual).color),
          border: borderColor && { width: borderWidth, color: borderColor },
          shadows: [...shadows(own.boxShadow), ...filterShadows(own.filter)],
          underline,
        },
      };
    }, tools);

  /** Colours as hex and movements in words, so a person can compare them with Figma. */
  const plain = (value: string) =>
    value
      .replace(/matrix\(([^)]*)\)/g, (whole, list: string) => {
        const [a, b, c, d, x, y] = list.split(',').map((n) => Math.round(Number(n) * 100) / 100);
        if (b || c) return whole; // turned or skewed
        return [a !== 1 || d !== 1 ? `scaled ${a === d ? a : `${a} × ${d}`}` : '', x || y ? `moved ${x}px, ${y}px` : ''].filter(Boolean).join(', ') || 'none';
      })
      .replace(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)/g, (_, r, g, b, a) =>
      `#${[r, g, b].map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('')}${a !== undefined && a < 1 ? ` ${Math.round(a * 100)}%` : ''}`,
    ).slice(0, 90);

  const changes = (before: Record<string, string>, after: Record<string, string>) =>
    Object.entries(after)
      .flatMap(([key, value]) => {
        const old = before[key];
        const [, where, name] = key.split('|');
        // A ring that appears has no earlier colour or width, but both matter.
        const appeared = old === undefined && name.startsWith('outline ');
        if (!appeared && (old === undefined || old === value)) return [];
        return [`${where ? `${where} ` : ''}${name} ${appeared ? 'none' : plain(old!)} → ${plain(value)}`];
      })
      .slice(0, 8);
  const styleOf = ({ style, ring }: Awaited<ReturnType<typeof read>>): Style => ({ ...style, outline: ring && `${ring.width}px ${hex(ring.color)}` });
  return { read, changes, styleOf };
}

/**
 * Switches states on as the browser's developer tools do. No event reaches the page,
 * so a pressed button does nothing. Only Chrome's engine offers this.
 */
async function stateSwitch(page: Page) {
  const session = await page.context().newCDPSession(page).catch(() => undefined);
  if (!session) return;
  await session.send('DOM.enable');
  await session.send('CSS.enable');
  return async (element: ElementHandle<Element>, classes: string[]) => {
    await element.evaluate((el) => el.setAttribute('data-visual-compare', ''));
    const { root } = await session.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-visual-compare]' });
    await element.evaluate((el) => el.removeAttribute('data-visual-compare'));
    if (!nodeId) throw new Error('The element cannot be reached');
    await session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: classes });
    return () => session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
  };
}

/**
 * The colour of what is drawn in a picture of an element: the average of the pixels
 * that stand out most from the background, which is the picture's commonest colour.
 */
function ink(shot: Buffer | undefined): Rgba[] | undefined {
  if (!shot) return;
  const { data } = PNG.sync.read(shot);
  const pixels: [number, number, number][] = [];
  const counts = new Map<string, number>();
  for (let i = 0; i < data.length; i += 4) {
    const pixel: [number, number, number] = [data[i], data[i + 1], data[i + 2]];
    pixels.push(pixel);
    const group = pixel.map((v) => v >> 3).join();
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0].split(',').map((v) => Number(v) * 8 + 4);
  if (!common) return;
  const contrast = (p: [number, number, number]) => Math.abs(p[0] - common[0]) + Math.abs(p[1] - common[1]) + Math.abs(p[2] - common[2]);
  const drawn = pixels.filter((p) => contrast(p) > 60).sort((a, b) => contrast(b) - contrast(a));
  if (drawn.length < 4) return;
  const strongest = drawn.slice(0, Math.ceil(drawn.length * 0.4));
  const mean = (channel: 0 | 1 | 2) => Math.round(strongest.reduce((sum, p) => sum + p[channel], 0) / strongest.length);
  return [[mean(0), mean(1), mean(2), 1]];
}

/** Tries each element at rest, hovered, pressed and focused. */
async function tryEach(page: Page, wanted: Wanted[], touch: boolean, watch: boolean, onlyWanted: boolean, states: boolean) {
  const force = await stateSwitch(page);
  const hovered: Hovered[] = [];
  // A touch screen has no hover; without the developer tools nothing else can be tried.
  if (touch && !force) return { hovered, skipped: 0, forced: false };
  const { read, changes, styleOf } = await reader(page);
  const { found, left } = await candidates(page, wanted, onlyWanted);
  let skipped = left;
  const settle = (duration: number) => page.waitForTimeout(Math.min(duration, MAX_SETTLE) + 60);

  const until = Date.now() + HOVER_TIME;
  for (const { element, similar } of found) {
    if (Date.now() > until) {
      skipped++;
      continue;
    }
    try {
      await element.scrollIntoViewIfNeeded({ timeout: 1000 });
      await page.mouse.move(0, 0);
      const first = await read(element);
      // Let a hover that was just left finish fading.
      await page.waitForTimeout(Math.min(first.duration, 400) + 30);
      const before = await read(element);
      const entry: Hovered = {
        key: before.key, label: before.label, text: before.text, box: before.box, similar,
        changes: [], rest: styleOf(before), hover: styleOf(before), duration: 0, hoverTested: false,
      };
      /** The element and a little around it, as it looks now. */
      const snap = async () => {
        const clip = await element.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const x = Math.max(0, r.left - 10);
          const y = Math.max(0, r.top - 10);
          return { x, y, width: Math.min(420, innerWidth - x, r.width + 20), height: Math.min(160, innerHeight - y, r.height + 20) };
        });
        return clip.width > 1 && clip.height > 1 ? page.screenshot({ clip, caret: 'hide', scale: 'css' }).catch(() => undefined) : undefined;
      };
      const shots: NonNullable<Hovered['shots']> = { rest: await snap() };
      entry.shots = shots;
      const restPaints = await paintsOf(element);
      let hoverPaints: Rgba[] | undefined;
      let longest = before.duration;
      if (!touch) {
        const spot = await element.evaluate((el) => {
          const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          const top = document.elementFromPoint(x, y);
          return top && (el === top || el.contains(top)) ? { x, y } : undefined;
        });
        if (!spot) {
          skipped++;
          continue;
        }
        const held = () => element.evaluate((el) => el.matches(':hover'));
        let after: Awaited<ReturnType<typeof read>> | undefined;
        // On a window you can see, your own pointer can pull the hover away. A reading
        // and its picture count only if the element stayed hovered through both.
        for (let attempt = 0; attempt < 3 && !after; attempt++) {
          await page.mouse.move(0, 0);
          await page.mouse.move(spot.x, spot.y);
          await page.waitForTimeout(60);
          // Hovering may start transitions that the resting element did not declare.
          const started = await read(element);
          longest = Math.max(before.duration, started.duration);
          await settle(longest);
          // A person watching the window gets time to see the hover.
          if (watch) await page.waitForTimeout(350);
          if (!(await held())) continue;
          let reading = await read(element);
          // Some sites apply the hover a moment after the pointer arrives (a script, a delay). Until something
          // differs from the resting look, keep looking for a little while before saying that nothing changes.
          for (let late = 0; late < 4 && changes(before.values, reading.values).length === 0; late++) {
            await page.waitForTimeout(150);
            if (!(await held())) break;
            reading = await read(element);
          }
          const shot = await snap();
          hoverPaints = await paintsOf(element);
          if (!(await held())) continue;
          after = reading;
          shots.hover = shot;
        }
        if (!after && force) {
          const off = await force(element, ['hover']);
          try {
            await settle(longest);
            after = await read(element);
            shots.hover = await snap();
            hoverPaints = await paintsOf(element);
            entry.hoverForced = true;
          } finally {
            await off();
          }
        }
        if (after) {
          entry.hoverTested = true;
          entry.changes = changes(before.values, after.values);
          entry.hover = styleOf(after);
          if (entry.changes.length) {
            entry.duration = longest;
            entry.easing = longest ? (after.easing ?? before.easing) : undefined;
          }
        } else skipped++;
        await page.mouse.move(0, 0);
        await settle(Math.min(longest, 400));
      }
      if (force && states) {
        /** The look with these states on. */
        const switched = async (classes: string[], shot?: 'pressed' | 'focus') => {
          const off = await force(element, classes);
          try {
            await settle(longest);
            if (shot) shots[shot] = await snap();
            return await read(element);
          } finally {
            await off();
            await settle(Math.min(longest, 400));
          }
        };
        // Pressing is compared with hovering, so only what pressing itself adds is listed.
        const base = touch ? before : await switched(['hover']);
        const pressed = await switched(touch ? ['active'] : ['hover', 'active'], 'pressed');
        entry.pressed = { style: styleOf(pressed), changes: changes(base.values, pressed.values) };
        const focused = await switched(['focus', 'focus-visible'], 'focus');
        entry.focus = { style: styleOf(focused), changes: changes(before.values, focused.values) };
      }
      // An icon's colours are read from its SVG; only an icon that is no SVG is read from the pictures.
      if (!before.text) {
        entry.rest = { ...entry.rest, ...(restPaints ? { icon: restPaints, iconExact: true } : { icon: ink(shots.rest) }) };
        entry.hover = { ...entry.hover, ...(hoverPaints ? { icon: hoverPaints, iconExact: true } : { icon: ink(shots.hover) }) };
      }
      hovered.push(entry);
    } catch {
      skipped++; // removed or hidden while the others were being tried
    }
  }
  await page.mouse.move(0, 0);
  return { hovered, skipped, forced: Boolean(force) };
}

export type MotionOptions = {
  touch: boolean;
  wanted?: Wanted[];
  /** Also click menus, tabs, accordions and carousels, and any of these selectors. */
  clicks?: string[];
  watch?: boolean;
  /** Try only what is wanted, click only what is known, and list animations only if asked. */
  only?: { known: Known; animations: boolean; /** Whether the design draws active or focus states. */ states: boolean };
};

export async function probeMotion(page: Page, { touch, wanted = [], clicks, watch = false, only }: MotionOptions): Promise<Motion> {
  // Screenshots are taken with motion reduced; now let the page move as a visitor sees it.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(150);
  const animations = only && !only.animations ? [] : await readAnimations(page);
  const tried = await tryEach(page, wanted, touch, watch, Boolean(only), only?.states ?? true);
  // Clicking last: it changes the page.
  return { touch, animations, ...tried, clicks: clicks && (await clickThrough(page, clicks, watch, only?.known)) };
}
