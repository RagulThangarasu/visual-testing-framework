/** Matching Figma component frames to stories, using their names. */
export type Story = { id: string; title: string; name: string };
export const STATES = ['hover', 'focus', 'pressed'] as const;
export type State = (typeof STATES)[number];

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const STATE_WORDS: Record<string, State> = { hover: 'hover', hovered: 'hover', focus: 'focus', focused: 'focus', pressed: 'pressed', active: 'pressed' };

/** "Button/Primary/Hover/Dark" → the parts that name a story, plus state and theme. */
export function parseFrameName(frameName: string) {
  let parts = frameName.split('/').map(plain).filter(Boolean);
  const theme = parts.length > 1 && parts.includes('dark') ? ('dark' as const) : undefined;
  if (theme) parts = parts.filter((p) => p !== 'dark');
  const state = parts.length > 1 ? STATE_WORDS[parts.at(-1)!] : undefined;
  return { parts, base: state ? parts.slice(0, -1) : parts, state, theme };
}

const endsWith = (list: string[], tail: string[]) => tail.length <= list.length && tail.every((v, i) => list[list.length - tail.length + i] === v);

function find(parts: string[], stories: Story[]): Story[] {
  const titled = stories.map((story) => ({ story, title: story.title.split('/').map(plain), name: plain(story.name) }));
  // "Button/Primary/Disabled" is the story "PrimaryDisabled" of the component "Button".
  for (let split = 1; split < parts.length; split++) {
    const name = parts.slice(split).join('');
    const found = titled.filter((s) => s.name === name && endsWith(s.title, parts.slice(0, split)));
    if (found.length) return found.map((s) => s.story);
  }
  // The frame names a component only: take its default story.
  const component = titled.filter((s) => endsWith(s.title, parts));
  const usual = component.filter((s) => s.name === 'default');
  return (usual.length ? usual : component.length === 1 ? component : []).map((s) => s.story);
}

/**
 * The story for a frame. A story named after the state wins; otherwise the state is
 * produced by really hovering, focusing or pressing the component.
 */
export function matchStory(frameName: string, stories: Story[]): { storyId?: string; state?: State; theme?: 'dark' } {
  const { parts, base, state, theme } = parseFrameName(frameName);
  const own = find(parts, stories);
  if (own.length === 1) return { storyId: own[0].id, theme };
  const withoutDefault = base.length > 1 && base.at(-1) === 'default' ? base.slice(0, -1) : undefined;
  for (const candidate of [base, withoutDefault]) {
    if (!candidate) continue;
    const found = find(candidate, stories);
    if (found.length === 1) return { storyId: found[0].id, state, theme };
  }
  return { state, theme };
}

/** Reads the list of stories a Storybook publishes (version 7 and later, or 6). */
export function readStoryIndex(input: unknown): Story[] {
  const index = (input ?? {}) as { entries?: Record<string, Record<string, unknown>>; stories?: Record<string, Record<string, unknown>> };
  const entries = Object.values(index.entries ?? index.stories ?? {});
  return entries
    .filter((e) => (e.type ?? 'story') === 'story' && typeof e.id === 'string' && typeof e.name === 'string')
    .map((e) => ({ id: e.id as string, title: String(e.title ?? e.kind ?? ''), name: e.name as string }))
    .slice(0, 5000);
}
