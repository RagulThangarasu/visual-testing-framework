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

const CODE = /\.(css|scss|sass|less|js|mjs|jsx|ts|tsx|vue|svelte|html|hbs|twig|php|astro)$/i;
const NOT_CODE = /\.(test|spec|d)\.\w+$|(^|\/)(__\w+__|tests?|mocks?|node_modules)\//i;
const HELPERS = /^(assets?|images?|icons?|styles?|utils?|helpers?|hooks?|types?|lib|constants?)$/i;

/** The components a pull request changes, by the names of its files: `components/ui/Card/index.tsx` is Card. */
export function changedComponents(files: string[]): string[] {
  const names = new Map<string, string>();
  for (const file of files) {
    if (!CODE.test(file) || NOT_CODE.test(file)) continue;
    const story = /(?:^|\/)([^/]+)\.stories\.\w+$/.exec(file)?.[1];
    const inside = /(?:^|\/)(components?|blocks|sections|widgets|stories)\/(.+)$/i.exec(file);
    let name = story;
    if (!name && inside) {
      const folders = inside[2].split('/');
      const own = folders.pop()!.split('.')[0].replace(/^_/, '');
      const folder = folders.filter((f) => !HELPERS.test(f)).at(-1);
      if (folders.length && !folder) continue; // shared helpers, not a component
      // In a block's own folder every file is the block. "Card/helpers.ts" is part of Card, "forms/Input.tsx" is Input.
      const part = inside[1].toLowerCase() === 'blocks' || /^(index|styles?)$/i.test(own) || HELPERS.test(own) || (/^[A-Z]/.test(folder ?? '') && !/^[A-Z]/.test(own));
      name = folder && part ? (inside[1].toLowerCase() === 'blocks' ? folders[0] : folder) : own;
      if (/^(index|styles?|main)$/i.test(name) || HELPERS.test(name)) name = undefined;
    }
    if (name && !names.has(plain(name))) names.set(plain(name), name);
  }
  return [...names.values()];
}

/** "HeroBanner", "hero-banner" and "Hero Banner / Desktop" as words. */
const wordsOf = (name: string) => name.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The Figma names that mean a component of the code: the same words, in the same order, somewhere in the name. */
export function figmaNamesFor(component: string, names: string[]): string[] {
  const wanted = wordsOf(component);
  if (!wanted.length) return [];
  const exact = names.filter((name) => plain(name) === plain(component) || name.split('/').some((part) => plain(part) === plain(component)));
  if (exact.length) return exact;
  return names.filter((name) => {
    const words = wordsOf(name);
    return words.some((_, at) => wanted.every((word, i) => words[at + i] === word));
  });
}
