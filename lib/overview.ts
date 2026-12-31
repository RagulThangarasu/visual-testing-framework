/**
 * The result of a picture check at a glance: the sections of the page from top to bottom, whether each
 * is as in the picture, and what matters most. The findings are those measured in issues.ts, said once
 * for all the texts and pictures of a section they concern.
 */
import type { Area } from './areas.ts';
import type { Rect } from './baseline.ts';
import { ISSUES, type Issue, type Looked } from './issues.ts';

type Kind = NonNullable<Issue['kind']>;
export type Place = { name: string; detail: string; /** Where your image has it, in image pixels. */ at: Rect; site: Rect };
export type Finding = { kind: Kind; title: string; comment: string; major: boolean; places: Place[] };
export type SectionResult = { name: string; status: 'major' | 'minor' | 'same'; at: Rect; site: Rect; findings: Finding[] };
export type Overview = {
  sections: SectionResult[];
  /** What to look at first, across the page, by its section. */
  top: { section: number; finding: number }[];
  /** Every finding, from what matters most to what matters least. */
  ranked: { section: number; finding: number }[];
  /** What is the same all over the page, and so most likely has one cause. */
  patterns: string[];
};

/** The check each finding belongs to, from which size on it matters most, and how much it weighs against the others. */
const RULES: Record<Kind, { area: Area; major: number; weight: number }> = {
  missing: { area: 'size', major: 0, weight: 100 },
  extra: { area: 'size', major: 0, weight: 95 },
  words: { area: 'pixels', major: 0, weight: 90 },
  wording: { area: 'pixels', major: 0, weight: 88 },
  image: { area: 'pixels', major: 0, weight: 80 },
  background: { area: 'color', major: 0, weight: 70 },
  colour: { area: 'pixels', major: 0, weight: 65 },
  fontSize: { area: 'pixels', major: 6, weight: 60 },
  imageSize: { area: 'pixels', major: 10, weight: 55 },
  alignment: { area: 'spacing', major: 20, weight: 50 },
  spacing: { area: 'spacing', major: 16, weight: 40 },
  lineHeight: { area: 'spacing', major: 4, weight: 35 },
  wrap: { area: 'pixels', major: Infinity, weight: 30 },
  font: { area: 'pixels', major: Infinity, weight: 25 },
  graphic: { area: 'pixels', major: Infinity, weight: 20 },
  unclear: { area: 'pixels', major: Infinity, weight: 5 },
  rendering: { area: 'pixels', major: Infinity, weight: 0 },
};
const MOST_TOP = 8;
/** An area smaller than this, in page pixels, is not a part of the page of its own. */
const SMALL = 24;

const middle = (r: Rect) => r.y + r.height / 2;
/** Names that are words of the page are quoted; “Icon” and “Near …” are not. */
const quoted = (name: string) => (/^(Icon|Picture)$|“|px area$/.test(name) ? name : `“${name}”`);
const others = (n: number) => `${n} other${n === 1 ? '' : 's'}`;
const wanted = (kind: Kind, areas: Area[]) => areas.includes(RULES[kind].area);

/** One finding for all it concerns: the largest is said in full, the others by name. */
function finding(kind: Kind, items: { from: Looked; issue: Issue }[], scale: number): Finding {
  const rule = RULES[kind];
  const sorted = [...items].sort((a, b) => (b.issue.by ?? 0) - (a.issue.by ?? 0));
  const [{ from, issue }, ...more] = sorted;
  const sizes = more.map((m) => m.issue.by).filter((n): n is number => n !== undefined);
  const unit = kind === 'fontSize' || kind === 'font' || kind === 'imageSize' ? '%' : 'px';
  const range = sizes.length ? `, off by ${Math.min(...sizes) === Math.max(...sizes) ? '' : `${Math.min(...sizes)}–`}${Math.max(...sizes)}${unit}` : '';
  const scaled = (r: Rect): Rect => ({ x: Math.round(r.x * scale), y: Math.round(r.y * scale), width: Math.round(r.width * scale), height: Math.round(r.height * scale) });
  return {
    kind,
    title: ISSUES[kind],
    comment: `${quoted(from.name)}: ${issue.detail}${more.length ? ` Also ${others(more.length)}${range}.` : ''}`,
    // What has no measure is judged by its kind alone.
    major: (issue.by ?? (rule.major === Infinity ? 0 : rule.major)) >= rule.major,
    places: sorted.map((s) => ({ name: s.from.name, detail: s.issue.detail, at: scaled(s.from.at), site: scaled(s.from.box) })),
  };
}

export function overviewOf({ blocks, looked, regions, areas, scale, picture, site, toPicture }: {
  blocks: { name: string; box: Rect }[];
  looked: Looked[];
  /** The areas that differ, where the picture has them, in image pixels. */
  regions: (Rect & { kind: string; site: Rect; issues?: Issue[] })[];
  areas: Area[];
  scale: number;
  picture: { width: number; height: number };
  site: { width: number; height: number };
  /** The row of the picture that a row of the site belongs to, in image pixels. */
  toPicture: (y: number) => number;
}): Overview {
  const pageHeight = site.height / scale;
  // The page from top to bottom, each part up to where the next begins, so that nothing falls between two.
  const starts = blocks.filter((b) => b.box.height >= 24 && b.box.y < pageHeight - 8).sort((a, b) => a.box.y - b.box.y)
    .filter((b, i, all) => i === 0 || b.box.y >= all[i - 1].box.y + 24);
  const named = starts.length ? starts : [{ name: 'Whole page', box: { x: 0, y: 0, width: site.width / scale, height: pageHeight } }];
  const edges = named.map((b, i) => (i === 0 ? 0 : Math.max(0, Math.round(b.box.y))));
  const nameOf = (block: { name: string }, i: number) => {
    // A part with no heading is named by its texts or its picture, which can be long.
    const name = block.name.replace(/[\u200b-\u200d\ufeff]/g, '').trim() || `Part ${i + 1}`;
    return name.length > 48 ? `${name.slice(0, 45).trimEnd()}…` : name;
  };
  const indexAt = (y: number) => Math.max(0, edges.findLastIndex((e) => y >= e));
  const groups = named.map(() => new Map<Kind, { from: Looked; issue: Issue }[]>());
  const put = (section: number, from: Looked, issue: Issue) => {
    if (!issue.kind || issue.kind === 'rendering' || !wanted(issue.kind, areas)) return;
    const group = groups[section];
    group.set(issue.kind, [...(group.get(issue.kind) ?? []), { from, issue }]);
  };
  for (const item of looked) for (const issue of item.issues) put(indexAt(middle(item.box)), item, issue);
  // Areas say what no text or picture of the site can: what is missing, added or of another colour.
  const near = (box: Rect) => looked.filter((l) => !l.image).map((l) => ({ l, far: Math.abs(middle(l.at) - middle(box)) + Math.abs(l.at.x + l.at.width / 2 - box.x - box.width / 2) / 2 })).sort((a, b) => a.far - b.far)[0]?.l;
  for (const region of regions) {
    const page = (r: Rect): Rect => ({ x: r.x / scale, y: r.y / scale, width: r.width / scale, height: r.height / scale });
    const [at, box] = [page(region), page(region.site)];
    if (Math.min(at.width, at.height) < SMALL) continue;
    const kind: Kind | undefined = region.kind === 'missing' ? 'missing' : region.kind === 'extra' ? 'extra' : region.kind === 'colour' ? 'background'
      : region.issues?.length && region.issues.every((i) => i.kind === 'graphic' || i.kind === 'unclear') ? region.issues[0].kind : undefined;
    // A thin strip over a photo or beside a box is an edge, not an icon or a shape.
    if (!kind || (kind === 'graphic' && Math.min(at.width, at.height) < 40)) continue;
    const beside = near(at);
    const name = region.issues?.[0]?.element ?? (beside ? `Near “${beside.name}”` : `${Math.round(at.width)} × ${Math.round(at.height)}px area`);
    const detail = region.issues?.[0]?.detail ?? '';
    put(indexAt(middle(box)), { box, at, name, known: true, issues: [] }, { title: ISSUES[kind], detail, kind });
  }
  const sections = named.map((block, i): SectionResult => {
    const [top, bottom] = [edges[i] * scale, Math.min(site.height, (edges[i + 1] ?? pageHeight) * scale)];
    const from = i === 0 ? 0 : toPicture(top);
    const to = i === named.length - 1 ? picture.height : toPicture(bottom);
    const findings = [...groups[i]].map(([kind, items]) => finding(kind, items, scale))
      .sort((a, b) => Number(b.major) - Number(a.major) || RULES[b.kind].weight - RULES[a.kind].weight);
    return {
      name: nameOf(block, i),
      status: findings.some((f) => f.major) ? 'major' : findings.length ? 'minor' : 'same',
      at: { x: 0, y: Math.round(from), width: picture.width, height: Math.max(1, Math.round(to - from)) },
      site: { x: 0, y: Math.round(top), width: site.width, height: Math.max(1, Math.round(bottom - top)) },
      findings,
    };
  });
  const all = sections.flatMap((s, section) => s.findings.map((f, finding) => ({ section, finding, f })));
  const order = [...all].sort((a, b) => Number(b.f.major) - Number(a.f.major) || RULES[b.f.kind].weight - RULES[a.f.kind].weight);
  const ranked = order.map(({ section, finding }) => ({ section, finding }));
  const top = ranked.slice(0, Math.min(MOST_TOP, order.filter(({ f }) => f.major).length));

  const patterns: string[] = [];
  const spread = (kind: Kind) => {
    const found = all.filter(({ f }) => f.kind === kind);
    return { sections: found.length, places: found.reduce((n, { f }) => n + f.places.length, 0) };
  };
  const font = spread('font');
  const wrap = spread('wrap');
  if (font.places >= 4) patterns.push(`The letters of ${font.places} texts are drawn differently. This often has one cause: the font weight, the letter spacing or a font that did not load.${wrap.places >= 3 ? ` It may also be why the lines of ${wrap.places} texts break at other words.` : ''}`);
  else if (wrap.places >= 4) patterns.push(`The lines of ${wrap.places} texts break at other words. This often has one cause: the font, or the width of the content.`);
  // Where most of what moved in a section moved alike, it is the section that sits elsewhere.
  for (const section of sections) {
    const moved = section.findings.find((f) => f.kind === 'alignment' && f.major);
    const shifts = moved?.places.map((p) => p.site.x - p.at.x) ?? [];
    const together = (shift: number) => shifts.filter((s) => Math.abs(s - shift) <= 2 * scale).length;
    const usual = [...shifts].filter((s) => Math.abs(s) >= 10 * scale).sort((a, b) => together(b) - together(a))[0] ?? 0;
    const alike = together(usual);
    if (alike >= 4 && Math.abs(usual) >= 10 * scale) patterns.push(`In “${section.name}”, ${alike} items sit about ${Math.abs(Math.round(usual / scale))}px further ${usual > 0 ? 'right' : 'left'} than in your image: check the width, padding or indent of what holds them.`);
  }
  return { sections, top, ranked, patterns };
}

/** The first place of each finding of a section, each box once, with the numbers of the findings it stands for. */
export function marksOf(section: SectionResult, side: 'at' | 'site'): { box: Rect; label: string }[] {
  const marks = new Map<string, { box: Rect; numbers: number[] }>();
  section.findings.forEach((f, i) => {
    const box = f.places[0][side];
    const key = [box.x, box.y, box.width, box.height].join();
    marks.set(key, { box, numbers: [...(marks.get(key)?.numbers ?? []), i + 1] });
  });
  return [...marks.values()].map(({ box, numbers }) => ({ box, label: numbers.join(', ') }));
}

/** The result in one sentence. */
export function sayOverview({ sections }: Overview): string {
  const count = (status: SectionResult['status']) => sections.filter((s) => s.status === status).length;
  const [major, minor, same] = [count('major'), count('minor'), count('same')];
  if (sections.length > 1 && [major, minor, same].includes(sections.length)) return `All ${sections.length} sections of the page ${major ? 'need fixing' : minor ? 'have small differences' : 'match your image'}.`;
  const parts = [major && `${major} ${major === 1 ? 'needs' : 'need'} fixing`, minor && `${minor} ${minor === 1 ? 'has' : 'have'} small differences`, same && `${same} ${same === 1 ? 'matches' : 'match'} your image`].filter(Boolean);
  return `Of ${sections.length} section${sections.length === 1 ? '' : 's'} of the page, ${parts.join(', ')}.`;
}
