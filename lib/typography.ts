/**
 * A typography guide: the named text styles of a Figma link, taken as the truth.
 * A page's text is then checked three ways, by the name of its style: what the
 * guide sets, what the page's own design uses, and what the site shows.
 */
import type { FigmaNode, Rect, TextItem, TypeStyle } from './baseline.ts';
import { InputError } from './errors.ts';
import { sameFamily } from './match.ts';
import type { PageText } from './inspect.ts';

export const PROPERTIES = ['Font', 'Font size', 'Font weight', 'Line height', 'Letter spacing'] as const;
export type Property = (typeof PROPERTIES)[number];

export type Values = { fontFamily?: string; fontSize?: number; fontWeight?: number; lineHeight?: number; letterSpacing?: number };
export type GuideStyle = Values & {
  name: string;
  /** The layer in the guide the values were read from. */
  layer: { id: string; name: string };
  /** How many different looks the guide shows under this name; the commonest is used. */
  looks: number;
};
export type Guide = {
  name: string; fileName: string; link?: string; importedAt: string; styles: GuideStyle[];
  /** The exported JSON it was read from: a page's folder, or the guide's own. */
  source?: { where: 'pages' | 'typography'; id: string; folders: string[]; reused: boolean };
};

const FIELD: Record<Property, keyof Values> = {
  Font: 'fontFamily', 'Font size': 'fontSize', 'Font weight': 'fontWeight', 'Line height': 'lineHeight', 'Letter spacing': 'letterSpacing',
};
const TOLERANCE: Record<Property, number> = { Font: 0, 'Font size': 0.5, 'Font weight': 0, 'Line height': 1.5, 'Letter spacing': 0.25 };

export const styleKey = (name: string) => name.replace(/\s*\/\s*/g, '/').trim().toLowerCase();

export const shown = (property: Property, value: string | number | undefined) =>
  value === undefined ? 'not set' : property === 'Font' || property === 'Font weight' ? String(value) : `${Math.round(Number(value) * 100) / 100}px`;

export const agrees = (property: Property, a: string | number, b: string | number) =>
  property === 'Font' ? sameFamily(String(a), String(b)) : Math.abs(Number(a) - Number(b)) <= TOLERANCE[property];

const valuesOf = (style: TypeStyle): Values => ({
  fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
  // "Auto" line height has no fixed value to compare with.
  lineHeight: style.lineHeightUnit === 'INTRINSIC_%' || style.lineHeightPx === undefined ? undefined : Math.round(style.lineHeightPx * 100) / 100,
  letterSpacing: style.letterSpacing === undefined ? undefined : Math.round(style.letterSpacing * 100) / 100,
});

/** Reads the named text styles that the visible text of some Figma frames uses. */
export function readGuide(source: { name: string; fileName: string; frames: { document: FigmaNode; styles?: unknown }[] }, link?: string): Guide {
  type Look = { values: Values; layer: GuideStyle['layer']; uses: number };
  const found = new Map<string, { name: string; looks: Map<string, Look> }>();
  for (const frame of source.frames) {
    const names = (frame.styles ?? {}) as Record<string, { name?: string }>;
    const walk = (node: FigmaNode) => {
      if (node.visible === false) return;
      const id = node.styles?.text ?? node.styles?.texts;
      const name = id ? names[id]?.name : undefined;
      if (node.type === 'TEXT' && name && node.style) {
        const key = styleKey(name);
        const entry = found.get(key) ?? { name, looks: new Map<string, Look>() };
        found.set(key, entry);
        const values = valuesOf(node.style);
        const look = entry.looks.get(JSON.stringify(values)) ?? { values, layer: { id: node.id, name: node.name.slice(0, 120) }, uses: 0 };
        look.uses++;
        entry.looks.set(JSON.stringify(values), look);
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(frame.document);
  }
  if (!found.size) {
    throw new InputError('This link has no text that uses a named Figma text style. Link the typography page or frame of your design system, where each sample uses its text style');
  }
  const styles = [...found.values()].map(({ name, looks }) => {
    const [common] = [...looks.values()].sort((a, b) => b.uses - a.uses);
    return { name, ...common.values, layer: common.layer, looks: looks.size };
  });
  styles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { name: source.name, fileName: source.fileName, link, importedAt: new Date().toISOString(), styles };
}

// ---------------------------------------------------------------- the cross-check

export type CrossRow = {
  style: string;
  property: Property;
  guide: string;
  design: string;
  site: string;
  siteOk: boolean;
  designOk: boolean;
  /** Some of the texts this holds for, and where the first is. */
  texts: string[];
  count: number;
  place: { design: Rect; site: Rect };
};
/** A text whose Figma style is not in the guide, and the guide styles the site's look equals. */
export type Unnamed = { text: string; style: string; look: string; matches: string[]; place: { design: Rect; site: Rect } };
/** A text in the Figma design that is not on the site, and what Figma says it should look like. */
export type Absent = { text: string; style?: string; expected: string; fromGuide: boolean; place: { design: Rect } };
/** A font in the Figma design (family and weight) that no text of the site uses. */
export type MissingFont = { font: string; count: number; texts: string[] };
export type Typography = {
  /** Absent when no guide is set: then only what is missing from the site is reported. */
  guide?: string;
  rows: CrossRow[];
  unnamed: Unnamed[];
  absent: Absent[];
  fonts: MissingFont[];
};

const looks = (v: Values) =>
  [v.fontFamily, v.fontWeight, shown('Font size', v.fontSize), `line ${v.lineHeight === undefined ? 'auto' : shown('Line height', v.lineHeight)}`, v.letterSpacing ? `spacing ${shown('Letter spacing', v.letterSpacing)}` : '']
    .filter(Boolean).join(' · ');

export function crossChecker(guide?: Guide) {
  const styles = new Map((guide?.styles ?? []).map((s) => [styleKey(s.name), s]));
  const absent: Absent[] = [];
  const rows = new Map<string, CrossRow>();
  const unnamed: Unnamed[] = [];
  return {
    style: (design: TextItem) => (design.styleName ? styles.get(styleKey(design.styleName)) : undefined),

    /** Notes a text that is in the Figma design and not on the site. */
    missing(design: TextItem) {
      const style = design.styleName ? styles.get(styleKey(design.styleName)) : undefined;
      if (absent.length >= 80) return;
      absent.push({
        text: design.text.slice(0, 60), style: design.styleName, fromGuide: Boolean(style),
        expected: looks(style ?? design.style), place: { design: design.box },
      });
    },

    /** The fonts the Figma design uses that nothing on the site does. */
    fonts(design: TextItem[], page: PageText[]): MissingFont[] {
      const used = new Map<string, MissingFont>();
      for (const text of design) {
        const { fontFamily, fontWeight } = text.style;
        if (!fontFamily || fontWeight === undefined) continue;
        const font = `${fontFamily} ${fontWeight}`;
        const entry = used.get(font) ?? { font, count: 0, texts: [] };
        entry.count++;
        if (entry.texts.length < 4) entry.texts.push(text.text.slice(0, 40));
        used.set(font, entry);
      }
      return [...used.values()].filter((f) => {
        const [family, weight] = [f.font.slice(0, f.font.lastIndexOf(' ')), Number(f.font.slice(f.font.lastIndexOf(' ') + 1))];
        return !page.some((p) => p.style.fontFamily && p.style.fontWeight === weight && sameFamily(family, p.style.fontFamily));
      });
    },

    /** Notes one value of a text that has a guide style. */
    note(style: GuideStyle, property: Property, design: TextItem, page: PageText) {
      const expected = style[FIELD[property]];
      const own = design.style[FIELD[property]];
      const actual = page.style[FIELD[property]];
      // Parts of a text that differ among themselves have no one value to compare.
      if (expected === undefined || own === undefined || actual === undefined) return;
      const row: CrossRow = {
        style: style.name, property, guide: shown(property, expected), design: shown(property, own), site: shown(property, actual),
        siteOk: agrees(property, expected, actual), designOk: agrees(property, expected, own),
        texts: [], count: 0, place: { design: design.box, site: page.box },
      };
      const key = [row.style, property, row.design, row.site].join('\n');
      const known = rows.get(key) ?? row;
      rows.set(key, known);
      known.count++;
      if (known.texts.length < 4) known.texts.push(design.text.slice(0, 60));
    },

    /**
     * Notes a text whose style the guide lacks. A text with no style at all, and the
     * guide's other styles, say nothing about this page and are left out.
     */
    other(design: TextItem, page: PageText) {
      if (!guide || !design.styleName) return;
      const look = page.style;
      const matches = guide.styles.filter((s) =>
        PROPERTIES.every((p) => s[FIELD[p]] === undefined || look[FIELD[p]] === undefined || agrees(p, s[FIELD[p]]!, look[FIELD[p]]!)),
      );
      unnamed.push({
        text: design.text.slice(0, 60), style: design.styleName,
        look: looks({ fontFamily: look.fontFamily, fontWeight: look.fontWeight, fontSize: look.fontSize, lineHeight: look.lineHeight }),
        matches: matches.map((s) => s.name), place: { design: design.box, site: page.box },
      });
    },

    result: (fonts: MissingFont[]): Typography => ({
      guide: guide ? `${guide.name} (${guide.fileName})` : undefined,
      absent, fonts,
      rows: [...rows.values()].sort((a, b) => a.style.localeCompare(b.style, undefined, { numeric: true }) || PROPERTIES.indexOf(a.property) - PROPERTIES.indexOf(b.property)),
      unnamed: unnamed.slice(0, 80),
    }),
  };
}

/** What a row of the cross-check says, in a few words. */
export const outcome = (row: Pick<CrossRow, 'siteOk' | 'designOk' | 'design' | 'site'>) =>
  row.siteOk ? (row.designOk ? 'As expected' : 'Site is right, page design differs')
    : row.designOk ? 'Site is wrong' : row.design === row.site ? 'Site and page design differ from guide' : 'Both differ';
