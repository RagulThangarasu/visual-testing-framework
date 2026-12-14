/** The things a check can look at. Any combination can be chosen. */
export const AREAS = {
  content: 'Wording',
  image: 'Images',
  typography: 'Fonts',
  color: 'Colours',
  effect: 'Shadows and effects',
  border: 'Borders and corners',
  spacing: 'Spacing',
  alignment: 'Alignment',
  size: 'Size',
  interaction: 'Hover, active and animation',
  health: 'Page health',
  pixels: 'Visual match',
} as const;
export type Area = keyof typeof AREAS;
export const ALL_AREAS = Object.keys(AREAS) as Area[];

export const PRESETS: Record<'all' | 'design' | 'content', Area[]> = {
  all: ALL_AREAS,
  /** Everything about how the page looks, whatever it says. */
  design: ['typography', 'color', 'effect', 'border', 'spacing', 'alignment', 'size', 'interaction', 'health', 'pixels'],
  content: ['content', 'image'],
};

/** How demanding a check is. */
export const LEVELS = { standard: 'Standard', strict: 'Strict' } as const;
export type Level = keyof typeof LEVELS;
/** What can still be compared when no design matches the screen's width. */
export const ANY_WIDTH_AREAS: Area[] = ['content', 'image', 'typography', 'color', 'interaction', 'health'];

export const TOLERANCE: Record<Level, { position: number; size: number; spacing: number }> = {
  standard: { position: 4, size: 4, spacing: 8 },
  strict: { position: 2, size: 2, spacing: 3 },
};

/** For example "Fonts, Colours (Standard)". */
export function describeScope(areas: Area[], level: Level) {
  // Page health is not something Figma describes, so a choice without it still has its name.
  const mine = areas.filter((a) => a !== 'health');
  const same = (list: Area[]) => {
    const other = list.filter((a) => a !== 'health');
    return other.length === mine.length && other.every((a) => mine.includes(a));
  };
  const preset = (Object.keys(PRESETS) as (keyof typeof PRESETS)[]).find((name) => same(PRESETS[name]));
  const what = preset
    ? { all: 'Everything', design: 'Design only', content: 'Content only' }[preset]
    : areas.map((a) => AREAS[a]).join(', ');
  return `${what} · ${LEVELS[level]}`;
}
