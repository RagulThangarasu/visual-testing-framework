/** Reads text, styles, boxes and images from a rendered page, in page pixels. */
import type { Page } from '@playwright/test';
import type { Rect, Rgba } from './baseline.ts';
import type { Shadow } from './looks.ts';
import { pageTools } from './page-tools.ts';
import type { Picture } from './pictures.ts';
import type { DrawnColor } from './drawings.ts';

export type PageText = {
  text: string;
  box: Rect;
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
/** The vertical space an element adds around and between its content, from its computed style. */
export type PageSpace = { box: Rect; label: string; paddingTop: number; paddingBottom: number; marginTop: number; marginBottom: number; gap: number };
export type PageBox = { box: Rect; background?: Rgba; radius: number; border?: { width: number; color: Rgba } };
export type PageImage = { box: Rect; broken: boolean; label: string; /** What the page itself says the picture shows: its alt text, label, title and any text inside an SVG. */ words?: string };
/** An element with a gradient, shadow or blur. */
export type PageLook = {
  box: Rect;
  label: string;
  gradient?: Rgba[];
  shadows: Shadow[];
  blur?: number;
  backdrop?: number;
};
/** A colour the page's styles use, with some of the places it is used. */
export type PageColor = { color: Rgba; count: number; places: { element: string; box: Rect }[] };
export type PageSnapshot = {
  texts: PageText[]; boxes: PageBox[]; images: PageImage[]; looks: PageLook[]; colors: PageColor[];
  /** Elements that add space above, below or between their content. */
  spaces?: PageSpace[];
  /** The picture files, with their own sizes. */
  pictures?: Picture[];
  /** Colours written inside the SVG pictures shown. */
  drawn?: DrawnColor[];
};

export async function inspectPage(page: Page): Promise<PageSnapshot> {
  const tools = await pageTools(page);
  return page.evaluate((tools) => {
    const { color, shadows, filterShadows, blurOf, gradient, label } = tools;
    const rect = (r: DOMRect) => ({ x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height });
    const visible = (el: Element, r: DOMRect) =>
      r.width >= 2 && r.height >= 2 && r.right + scrollX > 0 && r.bottom + scrollY > 0 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const number = (value: string) => {
      const n = parseFloat(value);
      return Number.isNaN(n) ? undefined : n;
    };

    /**
     * The part of an element that is really shown: a parent that hides overflow
     * cuts off, for example, a picture taller than its frame.
     */
    const shown = (element: Element, bounds: DOMRect) => {
      let left = bounds.left, top = bounds.top, right = bounds.right, bottom = bounds.bottom;
      let position = getComputedStyle(element).position;
      for (let a = element.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        if (position === 'fixed') break;
        const s = getComputedStyle(a);
        // An absolutely placed element is only cut by parents it is placed against.
        if (position === 'absolute' && s.position === 'static' && s.transform === 'none') continue;
        const r = a.getBoundingClientRect();
        if (s.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
        if (s.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
        position = s.position;
      }
      return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
    };

    const texts: { element: Element; key: string; item: unknown }[] = [];
    const boxes: unknown[] = [];
    const spaces: unknown[] = [];
    const images: unknown[] = [];
    const looks: unknown[] = [];
    type Used = { color: [number, number, number, number]; count: number; places: { element: string; box: unknown }[] };
    const colors = new Map<string, Used>();
    const use = (found: [number, number, number, number] | undefined, element: Element, box: DOMRect) => {
      if (!found || found[3] <= 0.05) return;
      const key = found.slice(0, 3).join();
      let entry = colors.get(key);
      if (!entry) colors.set(key, (entry = { color: [found[0], found[1], found[2], 1], count: 0, places: [] }));
      entry.count++;
      if (entry.places.length < 4) entry.places.push({ element: label(element), box: rect(box) });
    };
    /** Gradients, shadows and blurs of an element or one of its ::before and ::after layers. */
    const readLook = (element: Element, style: CSSStyleDeclaration, box: DOMRect, text: boolean) => {
      const found = {
        gradient: gradient(style.backgroundImage),
        shadows: [...shadows(style.boxShadow), ...filterShadows(style.filter), ...(text ? shadows(style.textShadow) : [])],
        blur: blurOf(style.filter),
        backdrop: blurOf(style.backdropFilter || (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || ''),
      };
      if (!found.gradient && !found.shadows.length && !found.blur && !found.backdrop) return;
      looks.push({ box: rect(box), label: label(element), ...found });
      for (const c of found.gradient ?? []) use(c, element, box);
      for (const s of found.shadows) use(s.color, element, box);
    };
    /** Underlines are inherited by what is drawn, not by the computed style. */
    const underlined = (element: Element) => {
      for (let a: Element | null = element; a; a = a.parentElement) {
        if (getComputedStyle(a).textDecorationLine.includes('underline')) return true;
      }
      return false;
    };
    // The page's own background belongs to the root element.
    {
      const root = document.documentElement;
      const style = getComputedStyle(root);
      const box = new DOMRect(-scrollX, -scrollY, root.scrollWidth, root.scrollHeight);
      use(color(style.backgroundColor), root, box);
      readLook(root, style, box, false);
    }
    const elements = [document.body, ...Array.from(document.body.querySelectorAll('*')).slice(0, 25_000)];

    for (const element of elements) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'BR'].includes(element.tagName)) continue;
      const bounds = element.getBoundingClientRect();
      if (!visible(element, bounds)) continue;
      const style = getComputedStyle(element);

      {
        const [paddingTop, paddingBottom, marginTop, marginBottom] = [style.paddingTop, style.paddingBottom, style.marginTop, style.marginBottom].map((v) => number(v) ?? 0);
        const gap = style.display.includes('flex') || style.display.includes('grid') ? (number(style.rowGap) ?? 0) : 0;
        if ((paddingTop || paddingBottom || marginTop || marginBottom || gap) && spaces.length < 6000) {
          spaces.push({ box: rect(bounds), label: label(element), paddingTop, paddingBottom, marginTop, marginBottom, gap });
        }
      }
      const background = color(style.backgroundColor);
      // The first side that has a visible border: a divider is often drawn on one side only.
      const edge = (['Top', 'Bottom', 'Left', 'Right'] as const)
        .map((side) => ({ width: style[`border${side}Style`] === 'none' ? 0 : (number(style[`border${side}Width`]) ?? 0), color: color(style[`border${side}Color`]) }))
        .find((side) => side.width > 0 && side.color && side.color[3] > 0);
      const borderWidth = edge?.width ?? 0;
      const borderColor = edge?.color;
      const area = shown(element, bounds);
      const onScreen = area.width >= 2 && area.height >= 2;
      if (element !== document.body && onScreen && (background || borderColor)) {
        const raw = style.borderTopLeftRadius;
        const radius = raw.includes('%') ? ((number(raw) ?? 0) / 100) * bounds.width : (number(raw) ?? 0);
        boxes.push({
          box: rect(area),
          background,
          radius: Math.min(radius, bounds.width / 2, bounds.height / 2),
          border: borderColor && { width: borderWidth, color: borderColor },
        });
      }

      if (onScreen) {
        use(background, element, area);
        for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
          if (style[`border${side}Style`] !== 'none' && parseFloat(style[`border${side}Width`]) > 0) {
            use(color(style[`border${side}Color`]), element, area);
          }
        }
        // Icons drawn as shapes carry their own colours.
        if (element instanceof SVGGeometryElement) {
          if (style.fill !== 'none') use(color(style.fill), element, area);
          if (style.stroke !== 'none') use(color(style.stroke), element, area);
        }
        const clipped = style.backgroundClip === 'text' || style.webkitBackgroundClip === 'text';
        readLook(element, style, area, clipped || Array.from(element.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()));
        for (const layer of ['::before', '::after']) {
          const extra = getComputedStyle(element, layer);
          if (extra.content === 'none' || extra.display === 'none' || extra.opacity === '0' || extra.visibility === 'hidden') continue;
          use(color(extra.backgroundColor), element, area);
          readLook(element, extra, area, false);
        }
      }

      const picture =
        element instanceof HTMLImageElement || element instanceof HTMLVideoElement || element instanceof HTMLCanvasElement ||
        (element instanceof SVGSVGElement && bounds.width >= 8) || style.backgroundImage.includes('url(');
      if (picture && onScreen) {
        const broken = element instanceof HTMLImageElement && element.complete && element.naturalWidth === 0;
        const said = [
          element.getAttribute('alt'), element.getAttribute('aria-label'), element.getAttribute('title'),
          ...(element instanceof SVGSVGElement ? [element.querySelector('title')?.textContent, element.querySelector('desc')?.textContent, element.textContent] : []),
          // A link around the picture often carries the name.
          element.closest('a')?.getAttribute('aria-label'), element.closest('a')?.getAttribute('title'),
        ].filter((v): v is string => Boolean(v && v.trim())).map((v) => v.replace(/\s+/g, ' ').trim());
        images.push({ box: rect(area), broken, label: label(element), words: said.length ? [...new Set(said)].join(' ') : undefined });
      }

      const textStyle = {
        fontFamily: style.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, ''),
        fontSize: number(style.fontSize),
        fontWeight: number(style.fontWeight),
        lineHeight: number(style.lineHeight),
        letterSpacing: number(style.letterSpacing) ?? 0,
        color: color(style.color),
        underline: underlined(element),
        italic: /italic|oblique/.test(style.fontStyle),
        align: style.textAlign.replace('-webkit-', '').replace(/^start$/, style.direction === 'rtl' ? 'right' : 'left').replace(/^end$/, style.direction === 'rtl' ? 'left' : 'right'),
      };
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        if (['hidden', 'password', 'checkbox', 'radio', 'file'].includes(element.type)) continue;
        const text = element.value || element.placeholder;
        // A placeholder has its own colour, which cannot be read from here.
        if (text) {
          texts.push({ element, key: text, item: { text, box: rect(bounds), positioned: false, style: element.value ? textStyle : { ...textStyle, color: undefined } } });
        }
        continue;
      }
      const hasOwnText = Array.from(element.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
      const onlyInline =
        element.children.length > 0 && element.children.length < 40 &&
        Array.from(element.children).every((child) => getComputedStyle(child).display.startsWith('inline'));
      if (hasOwnText && onScreen) use(textStyle.color, element, area);
      if (!hasOwnText && !onlyInline) continue;
      const text = ((element as HTMLElement).innerText ?? element.textContent ?? '').trim();
      if (!text || text.length > 3000) continue;
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = rect(range.getBoundingClientRect());
      const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
      for (const line of lines) {
        texts.push({ element, key: line, item: { text: line, box, positioned: lines.length === 1, style: textStyle } });
      }
    }

    // Keep the innermost element when a wrapper holds exactly the same text.
    const innermost = texts.filter(
      (outer) => !texts.some((inner) => inner !== outer && inner.element !== outer.element && inner.key === outer.key && outer.element.contains(inner.element)),
    );
    return { texts: innermost.map((t) => t.item), boxes, spaces, images, looks, colors: [...colors.values()] };
  }, tools) as Promise<PageSnapshot>;
}
