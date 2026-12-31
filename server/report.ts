/**
 * The result as something to hand to other people: a self-contained page with
 * pictures, which can also be saved as a PDF or as one summary image.
 */
import { outcome } from '../lib/typography.ts';
import { sortAlt } from '../lib/pictures.ts';
import type { Browser } from '@playwright/test';
import { PNG } from 'pngjs';
import { type Area, ALL_AREAS, AREAS, describeScope } from '../lib/areas.ts';
import { CATEGORIES } from '../lib/devices.ts';
import type { Rect } from '../lib/baseline.ts';
import type { Checks, Row } from '../lib/checks.ts';
import type { Finding, Priority } from '../lib/findings.ts';
import type { Motion } from '../lib/motion.ts';
import { COUNTED, type Extra, type Item, type Status } from '../lib/inventory.ts';
import type { Verdict } from '../lib/design.ts';
import type { PictureComparison } from '../lib/align.ts';
import { countIssues } from '../lib/issues.ts';
import { marksOf, sayOverview, type Finding as SectionFinding, type Overview, type SectionResult } from '../lib/overview.ts';

const VERDICTS: Record<Verdict, [symbol: string, title: string, css: string]> = {
  passed: ['✓', 'Ready to release', 'passed'],
  review: ['!', 'Review before release', 'review'],
  failed: ['✕', 'Not ready to release', 'failed'],
};
const PRIORITIES: Record<Priority, string> = { must: 'Must fix', should: 'Should fix', minor: 'Minor' };
const MAX_CLOSE_UPS = 30;
/** Minor differences have a budget of their own, so they never take pictures from what must be fixed first. */
const MAX_MINOR_CLOSE_UPS = 60;
const MAX_MARKS_PER_FINDING = 6;
const FIX_FIRST = 8;
const MAX_MARKED_EXTRAS = 20;
const STYLE_AREAS = ['typography', 'color', 'effect', 'border', 'interaction'];

/** A spreadsheet of every compared value. */
/** For example “layers.json → layer “Homepage” (id 1:2) → itemSpacing”. */
const jsonPath = (p: { layer?: { id: string; name: string }; json?: string; file?: string }) =>
  p.layer && p.json ? `${p.file ?? 'layers.json'} → layer “${p.layer.name}” (id ${p.layer.id}) → ${p.json}` : '';

export function valuesCsv(rows: Row[], extras: Extra[] = []): string {
  const cell = (value: string) => {
    // Page text must never run as a spreadsheet formula.
    const safe = /^[=+@\t\r]|^-(?![\d.])/.test(value) ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const lines = [
    ...rows.map((r) => [AREAS[r.area], r.section, r.element, r.property, r.expected, r.actual, r.ok ? 'Match' : 'Differs', jsonPath(r), r.ok ? '' : r.reason ?? '']),
    ...extras.map((e) => ['Not in Figma', '', e.places[0]?.element ?? '', e.kind, '', e.value, 'Extra', '', '']),
  ].map((line) => line.map(cell).join(','));
  // The byte order mark makes Excel read accented and symbol characters correctly.
  return `\uFEFF${['Area,Section,Element,Property,Figma,Site,Result,In the Figma JSON,Reason', ...lines].join('\r\n')}\r\n`;
}

const STATUS: Record<Status, [css: string, label: string]> = {
  match: ['passed', 'Matches'], differs: ['failed', 'Differs'], missing: ['review', 'Not found'], unchecked: ['minor', 'Not compared'],
};

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inline = (image: PNG) => `data:image/png;base64,${PNG.sync.write(image).toString('base64')}`;

/** Part of an image, made smaller by averaging so that text stays readable. */
function region(image: PNG, area: Rect, maxWidth: number): PNG {
  const factor = Math.max(1, Math.ceil(area.width / maxWidth));
  const out = new PNG({ width: Math.max(1, Math.floor(area.width / factor)), height: Math.max(1, Math.floor(area.height / factor)) });
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const sum = [0, 0, 0, 0];
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const at = ((area.y + y * factor + dy) * image.width + area.x + x * factor + dx) * 4;
          for (let c = 0; c < 4; c++) sum[c] += image.data[at + c];
        }
      }
      for (let c = 0; c < 4; c++) out.data[(y * out.width + x) * 4 + c] = sum[c] / (factor * factor);
    }
  }
  return out;
}

/** A readable cut-out around a box, with the box outlined. */
function closeUp(image: PNG, box: Rect, scale: number): string | undefined {
  const pad = 36 * scale;
  const wanted = { width: Math.max(box.width * scale + pad * 2, 460 * scale), height: Math.min(box.height * scale + pad * 2, 520 * scale) };
  const width = Math.min(image.width, Math.round(wanted.width));
  const height = Math.min(image.height, Math.round(wanted.height));
  const centre = box.x * scale + (box.width * scale) / 2;
  const left = Math.round(Math.min(Math.max(0, centre - width / 2), image.width - width));
  const top = Math.round(Math.min(Math.max(0, box.y * scale - pad), image.height - height));
  if (box.y * scale >= image.height || box.x * scale >= image.width) return;
  const out = region(image, { x: left, y: top, width, height }, 640);
  const shrink = width / out.width;
  const x0 = Math.round((box.x * scale - left) / shrink) - 3;
  const y0 = Math.round((box.y * scale - top) / shrink) - 3;
  const x1 = Math.round(((box.x + box.width) * scale - left) / shrink) + 3;
  const y1 = Math.round(((box.y + box.height) * scale - top) / shrink) + 3;
  for (let y = Math.max(0, y0 - 2); y <= Math.min(out.height - 1, y1 + 2); y++) {
    for (let x = Math.max(0, x0 - 2); x <= Math.min(out.width - 1, x1 + 2); x++) {
      if (x > x0 && x < x1 && y > y0 && y < y1) continue; // inside the outline
      out.data.set([230, 0, 70, 255], (y * out.width + x) * 4);
    }
  }
  return inline(out);
}

type Numbered = Finding & { number: number };

/** A whole-page picture with a numbered marker for each difference. */
function overview(label: string, image: PNG, side: 'design' | 'site', findings: Numbered[], scale: number, extras: Extra[] = []) {
  const whole = region(image, { x: 0, y: 0, width: image.width, height: image.height }, 760);
  // Narrow enough that a long page still fits on one printed sheet.
  const shownWidth = Math.min(380, Math.round((900 * image.width) / image.height));
  const mark = (box: Rect | undefined, css: string, number: string) => {
    if (!box || box.y * scale >= image.height) return [];
    const percent = (value: number, of: number) => `${Math.max(0, Math.min(100, ((value * scale) / of) * 100)).toFixed(2)}%`;
    return [
      `<i class="mark ${css}" style="left:${percent(box.x, image.width)};top:${percent(box.y, image.height)};width:${percent(box.width, image.width)};height:${percent(box.height, image.height)}"><b>${number}</b></i>`,
    ];
  };
  const marks = [
    ...findings.flatMap((f) =>
      f.places.slice(0, MAX_MARKS_PER_FINDING).flatMap((place) => mark(side === 'design' ? place.design : place.site, f.priority, String(f.number))),
    ),
    ...extras.slice(0, MAX_MARKED_EXTRAS).flatMap((extra, i) => extra.places.slice(0, 2).flatMap((place) => mark(place.box, 'extra', `E${i + 1}`))),
  ];
  return `<figure class="page" style="width:${shownWidth}px"><figcaption>${label}</figcaption><div><img src="${inline(whole)}" alt="${label}">${marks.join('')}</div></figure>`;
}

export type SuiteItem = {
  /** Set when several pages were checked together. */
  page?: string;
  url?: string;
  target: { category: string; device: string; browser: string; viewport: { width: number; height: number } };
  status: string;
  error?: string;
  positional: boolean;
  frameName: string;
  verdict?: Verdict;
  onlyHere: string[];
  checks?: Checks;
  screenshot?: Buffer;
  /** For a picture check: the share of pixels that differ. */
  difference?: number;
  alt?: Row[];
};

/** One page comparing every device and browser. */
export function crossBrowserReport(suite: {
  kind: 'screens' | 'components' | 'pages';
  url: string;
  checkedAt: string;
  settings: { areas: Checks['areas']; level: Checks['level']; only?: string[] };
  items: SuiteItem[];
}): string {
  const components = suite.kind === 'components';
  const pages = suite.kind === 'pages';
  const title_ = components ? 'Component check' : pages ? 'Page check' : 'Cross-browser check';
  const status = (item: SuiteItem) => (item.verdict ? VERDICTS[item.verdict] : (['?', 'Could not be checked', 'review'] as const));
  // Screens are listed and described by kind: desktop, tablet, phones.
  // Many pages are listed page by page instead.
  const groups = pages
    ? [...new Set(suite.items.map((i) => i.page!))].map((page) => {
        const items = suite.items.filter((i) => i.page === page).sort((a, b) => CATEGORIES.indexOf(a.target.category as never) - CATEGORIES.indexOf(b.target.category as never));
        return { name: page, url: items[0].url, items };
      })
    : CATEGORIES.map((category) => ({ name: category as string, url: undefined, items: suite.items.filter((i) => i.target.category === category) })).filter(
        (g) => g.items.length,
      );
  const row = (item: SuiteItem) => {
      const [, title, tone] = status(item);
      const counts = item.checks?.counts;
      return `<tr><td><b>${escape(item.target.device)}</b></td><td>${escape(item.target.browser)}</td><td><span class="chip ${tone}">${title}</span></td>
        <td>${counts ? counts.must : '–'}</td><td>${counts ? counts.should : '–'}</td><td>${counts ? counts.minor : '–'}</td></tr>`;
  };
  const rows = groups
    .map((g) => {
      const ready = g.items.filter((i) => i.verdict === 'passed').length;
      return `<tr class="group"><th colspan="6">${escape(g.name)} <span>${ready} of ${g.items.length} ready</span>${g.url ? `<small>${escape(g.url)}</small>` : ''}</th></tr>${g.items.map(row).join('')}`;
    })
    .join('');
  const card = (item: SuiteItem) => {
    const [, title, tone] = status(item);
    let picture = '';
    if (item.screenshot) {
      const image = PNG.sync.read(item.screenshot);
      // The top of the page, which is enough to recognise the screen.
      const area = { x: 0, y: 0, width: image.width, height: Math.min(image.height, Math.round(image.width * 1.4)) };
      // A component is small; show it at its own size.
      picture = `<img src="${inline(region(image, area, 520))}" alt="${escape(item.target.device)}">`;
    }
    const worst = item.checks?.findings.filter((f) => f.priority !== 'minor').slice(0, 5) ?? [];
    const health = item.checks?.findings.filter((f) => f.area === 'health') ?? [];
    const list = (heading: string, items: string[]) =>
      items.length ? `<h4>${heading}</h4><ul>${items.slice(0, 6).map((t) => `<li>${escape(t)}</li>`).join('')}</ul>` : '';
    return `<article class="screen"><div>${picture}</div><div>
      <h3>${escape(item.target.device)} · ${escape(item.target.browser)}</h3>
      <p><span class="chip ${tone}">${title}</span></p>
      <p class="where">Compared with “${escape(item.frameName)}” (${item.target.viewport.width} × ${item.target.viewport.height})${item.positional ? '' : '. No design at this width: wording, fonts, text colours and hover only'}</p>
      ${!item.checks && item.difference !== undefined ? `<p><b>${(Math.floor((1 - item.difference) * 1000) / 10).toFixed(1)}% of pixels match</b></p>` : ''}
      ${item.alt ? `<p><b>Alt text:</b> ${escape(sayAlt(item.alt))}</p>${list('Without alt text', sortAlt(item.alt).missing.map((r) => r.element))}` : ''}
      ${item.error ? `<p>${escape(item.error)}</p>` : ''}
      ${list('Page health', health.map((f) => f.title))}
      ${list('Only in this browser', item.onlyHere)}
      ${list('Main differences', worst.filter((f) => f.area !== 'health').map((f) => f.title))}
      ${item.checks?.extras ? list(`Not in Figma (${item.checks.extras.length})`, item.checks.extras.map((e) => `${e.kind}: ${e.value}`)) : ''}
    </div></article>`;
  };
  const when = new Date(suite.checkedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title_}</title>
<style>
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;color:#17162b;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:0 auto;padding:24px}h1{margin:0;font-size:26px}h3{margin:0 0 6px}h4{margin:10px 0 2px;font-size:13px}ul{margin:0;padding-left:18px}
.muted,.where{color:#5c5a75}.where{font-size:13px;margin:6px 0}
table{width:100%;border-collapse:collapse;margin:18px 0}th,td{padding:8px;text-align:left;border-bottom:1px solid #e2e0ef}
.group th{padding-top:16px;background:#f6f6fb;font-size:15px}.group span{float:right;color:#5c5a75;font-size:12px;font-weight:400}.group small{display:block;color:#5c5a75;font-size:12px;font-weight:400}h2{margin:22px 0 0;font-size:18px;break-after:avoid}
.chip{display:inline-block;padding:1px 9px;border-radius:99px;font-weight:700;font-size:12px}
.passed{background:#e4f5ec;color:#12693f}.review{background:#fdf0d5;color:#855200}.failed{background:#fdeaed;color:#ab1f36}
.screen{display:flex;flex-wrap:wrap;gap:18px;padding:18px 0;border-bottom:1px solid #e2e0ef;break-inside:avoid}
.screen>div:first-child{width:220px}.screen img{max-height:300px;object-fit:contain;object-position:top}.screen>div:last-child{flex:1;min-width:240px}.screen img{display:block;width:100%;border:1px solid #d9d7ea;border-radius:6px}
@media print{main{padding:0}}
</style>
<main>
<h1>${title_}</h1>
<p class="muted">${pages ? `${groups.length} page${groups.length > 1 ? 's' : ''}` : escape(suite.url)}<br>Checked ${escape(when)} · ${escape(describeScope(suite.settings.areas, suite.settings.level))}${suite.settings.only ? ` · Only ${escape(suite.settings.only.join(', '))}` : ''}</p>
<table><tr><th>${components ? 'Component' : 'Screen'}</th><th>Browser</th><th>Result</th><th>Must</th><th>Should</th><th>Minor</th></tr>${rows}</table>
${groups.map((g) => `<h2>${escape(g.name)}</h2>${g.items.map(card).join('')}`).join('')}
<p class="muted">Screens and browsers are emulated with Playwright on one computer, not tested on physical devices.</p>
</main></html>`;
}

/** The alt text of a page's images in a few words. */
function sayAlt(rows: Row[]) {
  const { missing, empty, present } = sortAlt(rows);
  return rows.length ? `${missing.length} missing, ${empty.length} empty, ${present.length} with alt text` : 'no images that need it';
}

/** Every image of the site with its alt text: first those without it, each shown. */
function altSection(rows: Row[] | undefined, stage: PNG, scale: number, counts = true) {
  if (!rows) return '';
  const { missing, empty, present } = sortAlt(rows);
  const tag = (tone: string, label: string) => `<span class="${tone}" style="display:inline-block;padding:1px 9px;border-radius:99px;font-size:11.5px;font-weight:700">${label}</span>`;
  const shown = [...missing.map((r) => [r, 'failed', 'Missing'] as const), ...empty.map((r) => [r, 'review', 'Empty'] as const)].map(([r, tone, label], i) => {
    const crop = r.site && i < MAX_IMAGE_PICTURES ? closeUp(stage, r.site, scale) : undefined;
    return `<tr><td>${crop ? `<img src="${crop}" alt="${escape(r.element)}">` : ''}</td><td>${tag(tone, label)}<br><b>${escape(r.element)}</b></td><td>${escape(r.actual)}<br><span class="muted">Expected: ${escape(r.expected)}</span></td></tr>`;
  });
  return `<section><h2>Alt text: ${sayAlt(rows)}</h2>
    <p class="muted">What a screen reader says for each image of the site. Images hidden from screen readers and CSS backgrounds are not listed.${counts ? '' : ' Shown for information: Figma says nothing about alt text, so it does not change the result.'}</p>
    ${shown.length ? `<table class="small pictures">${shown.join('')}</table>` : ''}
    ${present.length ? `<table class="small"><tr><th>Image</th><th>Alt text</th></tr>${present.map((r) => `<tr><td>${escape(r.element)}</td><td>${escape(r.actual)}</td></tr>`).join('')}</table>` : ''}</section>`;
}

/** At most this many image problems are shown with their picture. */
const MAX_IMAGE_PICTURES = 40;

/** Every picture that is missing, broken, blurred, distorted or the wrong size, each shown. */
function imageSection(rows: Row[], stage: PNG, scale: number) {
  // Alt text has a section of its own.
  const own = rows.filter((r) => r.area === 'image' && !r.property.startsWith('Alt text'));
  if (!own.length) return '';
  const bad = own.filter((r) => !r.ok);
  const lines = bad
    .map((r, i) => {
      const crop = r.site && i < MAX_IMAGE_PICTURES ? closeUp(stage, r.site, scale) : undefined;
      return `<tr><td>${crop ? `<img src="${crop}" alt="${escape(r.element)}">` : r.site ? '' : 'Not on the site'}</td>
        <td><span class="state failed">${escape(r.property)}</span><br><b>${escape(r.element)}</b></td><td>${escape(r.actual)}<br><span class="muted">Expected: ${escape(r.expected)}</span></td></tr>`;
    })
    .join('');
  return `<section class="sheet"><h2>Images: ${bad.length ? `${bad.length} problem${bad.length > 1 ? 's' : ''}` : 'no problems'}</h2>
    <p class="muted">Missing, not loading, different, pixelated, stretched, oversized, or not the designed size. ${own.length - bad.length} checks passed.</p>
    ${lines ? `<table class="small pictures">${lines}</table>` : ''}</section>`;
}

const chips = (colors: string[] = []) =>
  colors.slice(0, 6).map((c) => `<i class="swatch" style="background:${escape(c)}"></i>`).join('');

function extrasSection(extras: Extra[]) {
  const rows = extras
    .map((e, i) => `<tr><td>${i < MAX_MARKED_EXTRAS && e.places.some((p) => p.box) ? `<b class="number extra">E${i + 1}</b>` : ''}</td><td><b>${e.kind}</b></td>
      <td>${chips(e.swatch)}${escape(e.value)}</td><td>${e.count}</td><td>${escape(e.places.slice(0, 3).map((p) => p.element).join(', '))}</td></tr>`)
    .join('');
  return `<section class="sheet highlight"><h2>On the site, not in Figma (${extras.length})</h2>
    <p class="muted">${extras.length ? 'For review. The numbers mark them on the picture of the site. They do not change the result above.' : 'Nothing extra was found in what was checked.'}</p>
    ${extras.length ? `<table class="small"><tr><th></th><th>Kind</th><th>On the site</th><th>Places</th><th>Where</th></tr>${rows}</table>` : ''}</section>`;
}

/** Text with a square of each colour it names; a colour is never broken over two lines. */
const coloured = (text: string) =>
  escape(text).replace(/#[0-9a-f]{6}/gi, (hex) => `<span class="hex"><i class="swatch" style="background:${hex}"></i>${hex}</span>`);

/** States of components: one line for each value, in Figma and on the site. */
function stateTable(items: Item[]) {
  const title = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const bodies = items.map((item) => {
    const values = item.values ?? [];
    const span = `rowspan="${values.length}"`;
    const component = `<td ${span}><b>${escape(item.value)}</b>${item.from ? `<br><span class="muted">Figma layer: ${escape(item.from)}</span>` : ''}<br><span class="muted">Used ${item.uses}×</span></td>`;
    // Why something was not compared matters; a match or difference speaks for itself.
    const result = `<td ${span}><span class="state ${STATUS[item.status][0]}">${STATUS[item.status][1]}</span>${item.status === 'unchecked' ? `<br><span class="muted">${escape(item.note)}</span>` : ''}</td>`;
    const lines = values.map((v, i) => {
      const site = v.site === undefined ? '<span class="muted">Not tested</span>' : `<span class="state ${v.ok ? 'passed' : 'failed'}">${v.ok ? '✓' : '✕'}</span> ${coloured(v.site)}`;
      return `<tr>${i ? '' : component}<td>${escape(title(v.property))}</td><td>${v.rest ? coloured(v.rest) : '–'}</td><td><b>${coloured(v.wanted)}</b></td><td>${site}</td>${i ? '' : result}</tr>`;
    });
    return `<tbody>${lines.join('')}</tbody>`;
  });
  return `<table class="grid"><colgroup><col style="width:28%"><col style="width:13%"><col style="width:17%"><col style="width:15%"><col style="width:15%"><col style="width:12%"></colgroup>
    <thead><tr><th>Component in Figma</th><th>What changes</th><th>Figma at rest</th><th>Figma expects</th><th>Your site</th><th>Result</th></tr></thead>${bodies.join('')}</table>`;
}

/** The three-way check of text styles: the guide, the page's design and the site. */
function typographySection(found: Checks['typography']) {
  if (!found) return '';
  const wrong = found.rows.filter((r) => !r.siteOk || !r.designOk);
  const absent = found.absent
    .map((a) => `<tr><td>${escape(a.text)}</td><td>${a.style ? escape(a.style) : '–'}</td><td>${escape(a.expected)}${a.fromGuide ? ' <span class="muted">(guide)</span>' : ''}</td><td><span class="state review">Not on the site</span></td></tr>`)
    .join('');
  const fonts = found.fonts
    .map((f) => `<tr><td><b>${escape(f.font)}</b></td><td>${f.count}× in Figma: ${escape(f.texts.join(', '))}</td><td><span class="state review">No text on the site uses it</span></td></tr>`)
    .join('');
  const rows = found.rows
    .map((r) => `<tr><td><b>${escape(r.style)}</b><br><span class="muted">${r.count} text${r.count > 1 ? 's' : ''}: ${escape(r.texts.join(', '))}</span></td><td>${r.property}</td><td><b>${escape(r.guide)}</b></td>
      <td>${r.designOk ? '' : '<span class="state review">≠</span> '}${escape(r.design)}</td><td><span class="state ${r.siteOk ? 'passed' : 'failed'}">${r.siteOk ? '✓' : '✕'}</span> ${escape(r.site)}</td>
      <td><span class="state ${r.siteOk ? (r.designOk ? 'passed' : 'review') : 'failed'}">${outcome(r)}</span></td></tr>`)
    .join('');
  const unnamed = found.unnamed
    .map((u) => `<tr><td>${escape(u.text)}</td><td>${escape(u.style)}</td><td>${escape(u.look)}</td><td>${u.matches.length ? escape(u.matches.join(', ')) : '<span class="state review">No guide style</span>'}</td></tr>`)
    .join('');
  return `<section class="sheet"><h2>Typography check</h2>
    <p class="muted">${found.guide ? `Guide: ${escape(found.guide)}. ${wrong.length ? `${wrong.length} of ${found.rows.length} values are not as expected.` : `All ${found.rows.length} values are as expected.`}` : 'No typography guide is set.'}</p>
    ${absent ? `<h4>In Figma but not on the site (${found.absent.length})</h4><table class="grid"><colgroup><col style="width:34%"><col style="width:20%"><col style="width:28%"><col style="width:18%"></colgroup>
      <thead><tr><th>Text</th><th>Text style</th><th>Figma expects</th><th>Result</th></tr></thead><tbody>${absent}</tbody></table>` : ''}
    ${fonts ? `<h4>Fonts in Figma that the site does not use (${found.fonts.length})</h4><table class="grid"><colgroup><col style="width:28%"><col style="width:46%"><col style="width:26%"></colgroup>
      <thead><tr><th>Font</th><th>Where in Figma</th><th>Result</th></tr></thead><tbody>${fonts}</tbody></table>` : ''}
    ${rows ? `<table class="grid"><colgroup><col style="width:28%"><col style="width:13%"><col style="width:14%"><col style="width:14%"><col style="width:14%"><col style="width:17%"></colgroup>
      <thead><tr><th>Text style</th><th>Property</th><th>Guide expects</th><th>This page in Figma</th><th>Your site</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>No text on this page uses a style of the guide.</p>'}
    ${unnamed ? `<h4>Text styles on this page that the guide does not have (${found.unnamed.length})</h4><p>These are still checked against this page’s Figma JSON. The guide has no style of that name, so there is no second check. To add one, import the Figma frame that shows these styles under Typography guide.</p><table class="grid"><colgroup><col style="width:30%"><col style="width:22%"><col style="width:26%"><col style="width:22%"></colgroup>
      <thead><tr><th>Text</th><th>Style in Figma</th><th>On your site</th><th>Looks like guide style</th></tr></thead><tbody>${unnamed}</tbody></table>` : ''}</section>`;
}

function checklistSection(inventory: Item[]) {
  if (!inventory.length) return '';
  const groups = [...new Set(inventory.map((i) => i.group))];
  const tables = groups
    .map((group) => {
      const own = inventory.filter((i) => i.group === group);
      const totals = (Object.keys(STATUS) as Status[])
        .map((status) => [own.filter((i) => i.status === status).length, status] as const)
        .filter(([n]) => n)
        .map(([n, status]) => `<span class="state ${STATUS[status][0]}">${n} ${COUNTED[status]}</span>`)
        .join(' ');
      const table = own.some((i) => i.values)
        ? stateTable(own)
        : `<table class="small"><tr><th>In Figma</th><th class="tight">Used</th><th class="tight">Result</th><th>Detail</th></tr>${own
          .map((i) => `<tr><td>${chips(i.swatch)}${escape(i.value)}</td><td class="tight">${i.uses ? `×${i.uses}` : '–'}</td><td class="tight"><span class="state ${STATUS[i.status][0]}">${STATUS[i.status][1]}</span></td><td>${escape(i.note)}</td></tr>`)
          .join('')}</table>`;
      return `<h4>${group} (${own.length}) ${totals}</h4>${table}`;
    })
    .join('');
  return `<section class="sheet"><h2>Figma checklist</h2><p class="muted">Every colour, gradient, effect, font and component in the Figma export, with its final result.</p>${tables}</section>`;
}

/** At most this many elements and clicks are shown with pictures, to keep reports small. */
const MAX_PICTURES = 20;
const proof = (data: Buffer | undefined, type: string, label: string) =>
  data ? `<figure class="proof"><figcaption>${label}</figcaption><img src="data:image/${type};base64,${data.toString('base64')}" alt="${label}"></figure>` : '';

function proofSection(evidence?: Motion) {
  if (!evidence) return '';
  const hovers = evidence.hovered
    .filter((h) => h.changes.length || h.pressed?.changes.length)
    .slice(0, MAX_PICTURES)
    .map((h) => `<article><h4>${escape(h.label)}</h4><div class="pair">${proof(h.shots?.rest, 'png', 'At rest')}${proof(h.shots?.hover, 'png', 'Hovered')}${proof(h.pressed?.changes.length ? h.shots?.pressed : undefined, 'png', 'Pressed')}</div></article>`)
    .join('');
  const clicks = (evidence.clicks ?? [])
    .slice(0, MAX_PICTURES)
    .map((c) => `<article><h4>${escape(c.label)}: ${c.window ? `<span class="state ${c.window.opened ? 'passed' : 'failed'}">Window opened: ${c.window.opened ? 'True' : 'False'}</span> ` : ''}${c.result === 'nothing' ? 'nothing happened' : c.result === 'current' ? 'already showing' : escape([...c.changes, ...c.motion].join('; '))}</h4><div class="pair">${proof(c.before, 'jpeg', 'Before the click')}${proof(c.after, 'jpeg', 'After the click')}</div></article>`)
    .join('');
  return `${hovers ? `<section class="sheet"><h2>What hovering showed</h2>${hovers}</section>` : ''}${clicks ? `<section class="sheet"><h2>What clicking showed</h2>${clicks}</section>` : ''}`;
}

function motionSection(motion: Checks['motion']) {
  if (!motion) return '';
  const states = ['hover', 'pressed', 'focus'] as const;
  const names = { hover: 'Hover', pressed: 'Active (pressed)', focus: 'Focus' };
  const shown = motion.elements.filter((e) => states.some((s) => e.changes[s]?.length || e.verified?.[s]));
  // Only the states that were tried get a column.
  const tried = states.filter((s) => shown.some((e) => e.changes[s]));
  /** What the Figma data says for each state of an element. */
  const expected = (element: (typeof shown)[number]) =>
    states
      .flatMap((s) => {
        const design = element.verified?.[s]?.design;
        if (!design) return [];
        const values = design.values.map((v) => `<b>${escape(v.property)}: ${escape(v.wanted)}</b><br><span class="muted">at rest ${escape(v.rest)}</span>`);
        const kept = design.same.length ? `<span class="muted">Unchanged: ${escape(design.same.join(', '))}</span>` : '';
        return [`<b>${names[s]}</b>${design.from ? `<br><span class="muted">${escape(design.from)}</span>` : ''}<br>${[...values, kept].filter(Boolean).join('<br>') || 'No change'}`];
      })
      .join('<br><br>') || '<span class="muted">No design for this in Figma</span>';
  const cell = (element: (typeof shown)[number], state: (typeof states)[number]) => {
    const changes = element.changes[state];
    if (!changes) return '<span class="muted">Not tested</span>';
    const found = element.verified?.[state];
    const result = found
      ? `<span class="state ${found.ok ? 'passed' : 'failed'}">${found.ok ? 'Matches' : 'Differs'} ${found.by === 'Figma' ? 'Figma' : 'approved'}</span>`
      : changes.length ? '<span class="state minor">Not verified</span>' : '';
    const values = (found?.design?.values ?? [])
      .filter((v) => v.site !== undefined)
      .map((v) => `<br><span class="state ${v.ok ? 'passed' : 'failed'}">${v.ok ? '✓' : '✕'}</span> ${escape(v.property)}: ${escape(v.site!)}${v.note ? `<br>${coloured(v.note)}` : ''}`)
      .join('');
    return `${result}${values}<div class="muted">${changes.length ? changes.map(escape).join('<br>') : 'No change'}</div>`;
  };
  const rows = shown
    .map((e) => `<tr><td>${escape(e.label)}${e.similar > 1 ? ` and ${e.similar - 1} like it` : ''}${e.duration ? `<br><span class="muted">${e.duration}ms</span>` : ''}</td><td>${expected(e)}</td>${tried.map((s) => `<td>${cell(e, s)}</td>`).join('')}</tr>`)
    .join('');
  const animations = motion.animations
    .map((a) => `<tr><td>${escape(a.label)}</td><td>${escape(a.name)}<br><span class="muted">${escape(a.keyframes)}</span></td><td>${a.duration}ms</td><td>${a.repeats}</td><td>${a.approved ? 'Approved before' : '<span class="state minor">Not verified</span>'}</td></tr>`)
    .join('');
  const clicks = motion.clicks
    ? ` Controls clicked: ${motion.clicks.length}, with forms, sending data and leaving the page blocked.`
    : ' Nothing was clicked.';
  const summary = `Elements tried: ${motion.elements.length}. Showing those that react or were compared: ${shown.length}.${motion.touch ? ' A touch screen has no hover.' : ''}${motion.forced || !tried.some((s) => s !== 'hover') ? '' : ' Active and focus can only be tested in Chrome.'}${motion.skipped ? ` Could not be reached: ${motion.skipped}.` : ''}${clicks}`;
  return `<section class="sheet"><h2>Hover, active, focus and animation</h2><p class="muted">${summary}</p>
    ${rows ? `<table class="small states"><tr><th>Element</th><th>Expected (Figma JSON)</th>${tried.map((s) => `<th>${names[s]} on the site</th>`).join('')}</tr>${rows}</table>` : ''}
    ${animations ? `<h4>Animations (${motion.animations.length})</h4><table class="small"><tr><th>Element</th><th>Animation</th><th>Duration</th><th>Repeats</th><th>Check</th></tr>${animations}</table>` : ''}</section>`;
}

export type ReportInput = {
  url: string;
  checkedAt: string;
  design: { exportName: string; frameName: string };
  verdict: Verdict;
  checks: Checks;
  warnings: string[];
  designPng: Buffer;
  stagePng: Buffer;
  scale: number;
  evidence?: Motion;
  /** The alt text of every image on the site, and whether missing alt text counts in the result. */
  alt?: Row[];
  altCounts?: boolean;
  /** The pixel match, and without the areas that differ only because content changed a block's height. */
  pixels?: { ratio: number; withoutContent: number; areas: number };
  /** Where the design came from, so that each value can be looked up in Figma. */
  source?: { fileName: string; fileKey?: string; nodeId?: string; exportedAt: string };
  screen?: { device: string; browser: string };
};

const date = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/** A link that opens one layer in Figma. */
const figmaLink = (fileKey: string | undefined, id: string | undefined, label: string) =>
  fileKey && /^[A-Za-z0-9]+$/.test(fileKey) && id && !id.startsWith('v:')
    ? `<a href="https://www.figma.com/design/${fileKey}?node-id=${encodeURIComponent(id.replaceAll(':', '-'))}" rel="noreferrer">${label}</a>`
    : label;

const short = (value: string | undefined, most = 90) => (!value ? '–' : value.length > most ? `${value.slice(0, most - 1)}…` : value);

/** What has to change, in one sentence. */
function action(f: Finding): string {
  const [place] = f.places;
  const expected = f.expected ?? place?.expected;
  const actual = f.actual ?? place?.actual;
  if (place?.property === 'Wording') return 'Use the Figma wording on the site, or ask the designer to update Figma.';
  if (place?.property === 'Text is missing') return 'Add this text to the page, or ask the designer to remove it from Figma.';
  if (place?.property === 'Section is missing') return 'Build this part of the page as Figma shows it, or ask the designer to take it out of Figma.';
  if (place?.property === 'Section is not in Figma') return 'Ask the designer to add this part to Figma, or take it off the site.';
  if (!expected || !actual || !place?.property) return '';
  if (/^(Oversized|Soft|Stretched|Image|Picture)/.test(place.property)) return '';
  return `Change ${place.property.toLowerCase()} from ${short(actual)} to ${short(expected)}${f.places.length > 1 ? ` in all ${f.places.length} places below` : ''}.`;
}

/** Every place one difference was found, with what to look for in Figma and on the page. */
function placesTable(f: Finding, fileKey?: string) {
  if (!f.places.length) return '';
  const rows = f.places
    .map((p, i) => {
      // The columns already say the two values; only a further explanation is worth a line.
      const note = i && p.reason && !/^Figma (sets|sizes|has a block|shows a picture)/.test(p.reason) ? `<br><span class="muted">${escape(p.reason)}</span>` : '';
      const where = p.site ? `${Math.round(p.site.y)}px down, ${Math.round(p.site.x)}px across<br><span class="muted">${Math.round(p.site.width)} × ${Math.round(p.site.height)}px</span>` : 'Not found';
      const layer = p.layer
        ? `${figmaLink(!p.file || p.file.endsWith('.json') ? fileKey : undefined, p.layer.id, escape(short(p.layer.name, 60)))}<br><span class="muted">${escape(`${p.file?.split('/').pop() ?? 'layers.json'} · id ${p.layer.id}${p.json ? ` · ${p.json}` : ''}`)}</span>`
        : '–';
      return `<tr><td>${i + 1}</td><td><b>${escape(short(p.element))}</b><br><span class="muted">${escape(p.section)}</span>${note}</td>
        <td>${p.expected ? coloured(p.expected) : '–'}</td><td>${p.actual ? coloured(p.actual) : '–'}</td><td>${where}</td><td>${layer}</td></tr>`;
    })
    .join('');
  return `<table class="grid places"><colgroup><col style="width:5%"><col style="width:23%"><col style="width:17%"><col style="width:17%"><col style="width:15%"><col style="width:23%"></colgroup>
    <thead><tr><th>#</th><th>Element</th><th>Figma</th><th>Site</th><th>Where on the page</th><th>Figma layer</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Every difference on one list, each linked to its details. */
function indexSection(findings: Numbered[]) {
  if (!findings.length) return '';
  const rows = findings
    .map((f) => `<tr><td><a href="#d${f.number}"><b class="number ${f.priority}">${f.number}</b></a></td><td>${PRIORITIES[f.priority]}</td><td><a href="#d${f.number}">${escape(f.title)}</a></td>
      <td>${coloured(short(f.expected, 60))}</td><td>${coloured(short(f.actual, 60))}</td><td>${f.places.length || '–'}</td></tr>`)
    .join('');
  return `<section class="sheet"><h2>All differences (${findings.length})</h2>
    <table class="grid"><colgroup><col style="width:7%"><col style="width:11%"><col style="width:38%"><col style="width:18%"><col style="width:18%"><col style="width:8%"></colgroup>
    <thead><tr><th>No.</th><th>Priority</th><th>Difference</th><th>Figma</th><th>Site</th><th>Places</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

/** Each kind of check that ran, and each that did not, with why. */
function coverageSection(coverage: Checks['coverage'] = []) {
  if (!coverage.length) return '';
  const rows = coverage
    .map((c) => {
      const [tone, label] = c.skipped ? ['minor', 'Not compared'] : c.differs ? ['failed', 'Differs'] : ['passed', 'Matches'];
      return `<tr><td>${AREAS[c.area]}</td><td>${escape(c.property)}</td><td>${c.skipped ? '–' : c.matched}</td><td>${c.skipped ? '–' : c.differs}</td>
        <td><span class="state ${tone}">${label}</span>${c.skipped ? `<br><span class="muted">${escape(c.skipped)}</span>` : ''}</td></tr>`;
    })
    .join('');
  return `<section class="sheet"><h2>Every check and its status</h2>
    <table class="grid"><colgroup><col style="width:18%"><col style="width:36%"><col style="width:11%"><col style="width:11%"><col style="width:24%"></colgroup>
    <thead><tr><th>Area</th><th>What was checked</th><th>Matching</th><th>Different</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

/** The full record: each value that was compared, matching ones included, section by section. */
function valuesSection(rows: Row[]) {
  if (!rows.length) return '';
  const sections = [...new Set(rows.map((r) => r.section))];
  const tables = sections
    .map((section) => {
      const own = rows.filter((r) => r.section === section);
      const bad = own.filter((r) => !r.ok).length;
      return `<h4>${escape(section || 'Whole page')} <span class="muted">${own.length - bad} match, ${bad} differ</span></h4>
        <table class="grid"><colgroup><col style="width:30%"><col style="width:22%"><col style="width:19%"><col style="width:19%"><col style="width:10%"></colgroup>
        <thead><tr><th>Element</th><th>Property</th><th>Figma</th><th>Site</th><th>Result</th></tr></thead><tbody>${own
          .map((r) => `<tr><td>${escape(short(r.element, 70))}</td><td>${escape(r.property)}</td><td>${coloured(short(r.expected))}</td><td>${coloured(short(r.actual))}</td><td><span class="state ${r.ok ? 'passed' : 'failed'}">${r.ok ? '✓' : '✕'}</span></td></tr>`)
          .join('')}</tbody></table>`;
    })
    .join('');
  return `<section class="sheet"><h2>Appendix: every value compared (${rows.length})</h2>${tables}</section>`;
}

export function businessReport(run: ReportInput): string {
  const { checks, scale } = run;
  const design = PNG.sync.read(run.designPng);
  const stage = PNG.sync.read(run.stagePng);
  const [symbol, verdict, tone] = VERDICTS[run.verdict];

  // Findings come ranked. Must-fix and should-fix numbers also mark the pictures.
  const all: Numbered[] = checks.findings.map((f, i) => ({ ...f, number: i + 1 }));
  const numbered = all.filter((f) => f.priority !== 'minor');
  const minor = all.filter((f) => f.priority === 'minor');
  const fileKey = run.source?.fileKey;
  const badge = (f: Numbered) => `<b class="number ${f.priority}">${f.number}</b>`;

  const tiles = (Object.keys(PRIORITIES) as Priority[])
    .map((p) => `<div class="tile ${p}"><strong>${checks.counts[p]}</strong><span>${PRIORITIES[p]}</span></div>`)
    .join('');
  const bars = ALL_AREAS.filter((a) => checks.summary[a].checked)
    .map((a) => {
      const { checked, failed } = checks.summary[a];
      const percent = Math.floor(((checked - failed) / checked) * 100);
      const level = percent >= 95 ? 'good' : percent >= 70 ? 'fair' : 'poor';
      return `<tr><th>${AREAS[a]}</th><td class="bar"><span class="${level}" style="width:${percent}%"></span></td><td class="percent">${percent}%</td><td class="count">${checked - failed} of ${checked}</td></tr>`;
    })
    .join('');
  const extras = checks.extras ?? [];
  /** Only a check that looked beyond Figma has this list. */
  const beyond = checks.extras !== undefined;
  const first = numbered.slice(0, FIX_FIRST).map((f) => `<li>${badge(f)}<span>${escape(f.title)}</span></li>`).join('');

  let pictures = 0;
  let minorPictures = 0;
  const detail = (f: Numbered) => {
    const [place] = f.places;
    let images = '';
    // A fault of the site's own file has no counterpart in the design.
    const minor = f.priority === 'minor';
    const room = minor ? minorPictures < MAX_MINOR_CLOSE_UPS : pictures < MAX_CLOSE_UPS;
    const counted = () => (minor ? minorPictures++ : pictures++);
    if (place?.site && !place.design && room) {
      const found = closeUp(stage, place.site, scale);
      if (found) {
        counted();
        images = `<div class="pair"><figure><figcaption>Site</figcaption><img src="${found}" alt="Site"></figure></div>`;
      }
    }
    if (place?.design && room) {
      const wanted = closeUp(design, place.design, scale);
      const found = closeUp(stage, place.site ?? place.design, scale);
      if (wanted && found) {
        counted();
        const figure = (label: string, src: string) => `<figure><figcaption>${label}</figcaption><img src="${src}" alt="${label}"></figure>`;
        images = `<div class="pair">${figure('Figma design', wanted)}${figure(place.site ? 'Site' : 'Site: nothing found here', found)}</div>`;
      }
    }
    // The table of places says the values; whole sentences need more room than a column.
    const values = f.expected && (!f.places.length || f.expected.length > 80)
      ? `<dl><dt>Design</dt><dd>${coloured(f.expected)}</dd>${f.actual ? `<dt>Site</dt><dd>${coloured(f.actual)}</dd>` : ''}</dl>`
      : '';
    const todo = action(f);
    // Neither the names of the places nor the two values need saying twice.
    const names = f.places.length > 1 && f.detail?.startsWith('“') && STYLE_AREAS.includes(f.area);
    const reason = place?.reason && !/^Figma (sets|sizes|has a block|shows a picture)/.test(place.reason) ? place.reason : '';
    return `<article id="d${f.number}">
      <h3>${badge(f)}<span>${escape(f.title)}</span></h3>
      <p class="where"><span class="chip ${f.priority}">${PRIORITIES[f.priority]}</span> ${AREAS[f.area]}${place ? ` · ${escape(place.section)}` : ''}${f.places.length > 1 ? ` · ${f.places.length} places` : ''}</p>
      ${f.detail && !names ? `<p class="changed">${escape(f.detail)}</p>` : ''}${reason ? `<p class="reason">${escape(reason)}</p>` : ''}${todo ? `<p class="todo"><b>What to do:</b> ${escape(todo)}</p>` : ''}${images}${values}${placesTable(f, fileKey)}
    </article>`;
  };

  const when = date(run.checkedAt);
  const matched = checks.rows.filter((r) => r.ok).length;
  const facts: [string, string][] = [
    ['Page checked', escape(run.url)],
    ['Figma frame', figmaLink(fileKey, run.source?.nodeId, escape(run.design.frameName))],
    ...(run.source ? [['Figma file', `${escape(run.source.fileName)} <span class="muted">(exported ${escape(date(run.source.exportedAt))})</span>`] as [string, string]] : []),
    ...(run.screen ? [['Screen', escape(`${run.screen.device}, ${run.screen.browser}`)] as [string, string]] : []),
    ['Checked', escape(`${when} · ${describeScope(checks.areas, checks.level)}${checks.only ? ` · Only ${checks.only.join(', ')}` : ''}`)],
    ['Values compared', `${checks.rows.length}: ${matched} match, ${checks.rows.length - matched} differ`],
    ...(run.alt ? [['Alt text', escape(sayAlt(run.alt))] as [string, string]] : []),
    ...(run.pixels?.areas
      ? [['Pixel match', escape(`${(Math.floor((1 - run.pixels!.ratio) * 1000) / 10).toFixed(1)}%, or ${(Math.floor((1 - run.pixels!.withoutContent) * 1000) / 10).toFixed(1)}% without ${run.pixels!.areas} area${run.pixels!.areas > 1 ? 's' : ''} that differ only because content changed a block’s height`)] as [string, string]]
      : []),
  ];
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design check: ${escape(run.design.frameName)}</title>
<style>
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:#fff;color:#17162b;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:0 auto}section{padding:24px}
h1{margin:0;font-size:26px;line-height:1.25}h2{margin:0 0 12px;font-size:19px}h3{display:flex;gap:10px;align-items:flex-start;margin:0;font-size:16px}
.muted,.where,figcaption{color:#5c5a75}.where{margin:4px 0 10px;font-size:13px}figcaption{margin-bottom:4px;font-size:12px;font-weight:600}
.verdict{display:flex;gap:16px;align-items:center;margin:18px 0;padding:18px 22px;border-radius:14px;font-size:24px;font-weight:700}
.verdict b{display:grid;place-items:center;flex:none;width:44px;height:44px;border:3px solid;border-radius:50%}
.passed{background:#e4f5ec;color:#12693f}.review{background:#fdf0d5;color:#855200}.failed{background:#fdeaed;color:#ab1f36}
.tiles{display:flex;gap:12px}.tile{flex:1;padding:14px;border-radius:12px;text-align:center}.tile strong{display:block;font-size:34px;line-height:1.1}
.proof img{max-width:100%;max-height:260px;border:1px solid #d9d7ea;border-radius:6px}.pair .proof{min-width:180px}
.extra{--c:#7a2fb8;--bg:#f4e9fc}.highlight h2{color:#7a2fb8}.mark.extra{border-style:dashed}
.swatch{display:inline-block;width:12px;height:12px;margin-right:3px;border:1px solid #c9c7da;border-radius:3px;vertical-align:-1px}
.state{display:inline-block;padding:0 7px;border-radius:99px;font-size:11px;font-weight:700;white-space:nowrap}.state.minor{background:#f0eff8;color:#5c5a75}.state.extra{background:#f4e9fc;color:#7a2fb8}
h4{margin:16px 0 4px;font-size:14px;break-after:avoid}.small tr{break-inside:avoid}
.must{--c:#c2183c;--bg:#fdeaed}.should{--c:#a86500;--bg:#fdf0d5}.minor{--c:#5c5a75;--bg:#f0eff8}
.tile,.chip{background:var(--bg);color:var(--c)}.chip{padding:1px 8px;border-radius:99px;font-weight:700}
table{width:100%;border-collapse:collapse}th,td{padding:7px 8px;text-align:left;vertical-align:middle}
.scores th{width:170px;font-weight:600}.bar{background:linear-gradient(#f0eff8,#f0eff8) center/calc(100% - 16px) 14px no-repeat}
.bar span{display:block;height:14px;border-radius:3px;min-width:2px}.good{background:#1d8a55}.fair{background:#d98e04}.poor{background:#c2183c}
.percent{width:68px;font-weight:700;text-align:right;white-space:nowrap}.count{width:96px;color:#5c5a75;font-size:13px;white-space:nowrap}
ol{margin:0;padding:0;list-style:none}ol li{display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-bottom:1px solid #eeedf5}
.number,.mark b{display:inline-grid;place-items:center;flex:none;min-width:22px;height:22px;padding:0 5px;border-radius:6px;background:var(--c);color:#fff;font-size:12px;font-weight:700;font-style:normal}
.pages{display:flex;flex-wrap:wrap;justify-content:center;gap:24px}figure{margin:0}.page div{position:relative;border:1px solid #d9d7ea}.page img{display:block;width:100%}
.mark{position:absolute;border:2px solid var(--c);border-radius:2px;font-style:normal}.mark b{position:absolute;left:0;top:0;transform:translate(-70%,-50%);min-width:15px;height:15px;font-size:9px;border-radius:3px}
article{padding:18px 0;border-bottom:1px solid #e2e0ef;break-inside:avoid}.changed{margin:0 0 10px;font-size:15px;font-weight:600}
.pair{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}.pair figure{flex:1;min-width:260px}.pair img{display:block;max-width:100%;border:1px solid #d9d7ea;border-radius:6px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:10px 0 0;padding:10px 12px;background:#f6f6fb;border-radius:8px}dt{font-weight:700}dd{margin:0}
.small td,.small th{border-bottom:1px solid #eeedf5;font-size:13px}.tight{white-space:nowrap}
.grid{width:100%;table-layout:fixed;border-collapse:collapse;font-size:12px}.grid th,.grid td{border:1px solid #dddbea;padding:7px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
.grid th{background:#f6f6fb}.grid .hex{white-space:nowrap}
a{color:#3730a3}.todo{margin:0 0 10px;padding:8px 12px;border-left:4px solid #3730a3;background:#f1f0fc}
.facts{margin:12px 0 0;font-size:13px}.places{margin-top:10px}.grid tr{break-inside:avoid}article:has(.places tr:nth-child(5)){break-inside:auto}
.reason{margin:0 0 10px}.small.states td,.small.states th{border:1px solid #dddbea;vertical-align:top}.small.states th{background:#f6f6fb}
.small.pictures td:first-child{width:200px}.pictures img{display:block;max-width:190px;max-height:130px;border:2px solid #c2183c;border-radius:6px}
@media print{section{padding:0 0 14px}.sheet{break-before:page}
.verdict{margin:12px 0;padding:12px 18px}.tile{padding:10px}.scores th,.scores td{padding:4px 8px}ol li{padding:4px 0}}
</style>
<main>
<div id="snapshot">
<section>
  <h1>Design check: ${escape(run.design.frameName)}</h1>
  <dl class="facts">${facts.map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join('')}</dl>
  <div class="verdict ${tone}"><b>${symbol}</b><span>${verdict}</span></div>
  <div class="tiles">${tiles}${beyond ? `<div class="tile extra"><strong>${extras.length}</strong><span>Not in Figma</span></div>` : ''}</div>
</section>
<section><h2>How close is the site to the design?</h2><table class="scores">${bars}</table></section>
${first ? `<section><h2>Fix first</h2><ol>${first}</ol>${numbered.length > FIX_FIRST ? `<p class="muted">And ${numbered.length - FIX_FIRST} more below.</p>` : ''}</section>` : '<section><h2>Nothing to fix first</h2></section>'}
</div>
${indexSection(all)}
${coverageSection(checks.coverage)}
<section class="sheet"><h2>Where the differences are</h2>
  <p class="muted">Numbers match the list of differences${beyond ? '; E numbers mark things that are not in Figma' : ''}. Minor items are not marked.</p>
  <div class="pages">${overview('Figma design', design, 'design', numbered, scale)}${overview('Site', stage, 'site', numbered, scale, extras)}</div>
</section>
${numbered.length ? `<section class="sheet"><h2>Differences, close up</h2>${numbered.map(detail).join('')}</section>` : ''}
${minor.length ? `<section class="sheet"><h2>Minor differences (${minor.length})</h2>${minor.map(detail).join('')}</section>` : ''}
${altSection(run.alt, stage, scale, run.altCounts)}
${imageSection(checks.rows, stage, scale)}
${beyond ? extrasSection(extras) : ''}
${typographySection(checks.typography)}
${checklistSection(checks.inventory ?? [])}
${motionSection(checks.motion)}
${proofSection(run.evidence)}
${checks.unchecked.length ? `<section><h2>Not compared (${checks.unchecked.length})</h2><p>No matching text was found for: ${checks.unchecked.slice(0, 30).map(escape).join(', ')}</p></section>` : ''}
${valuesSection(checks.rows)}
<section>${run.warnings.length ? `<h2>Notes on this check</h2><ul>${run.warnings.map((w) => `<li>${escape(w)}</li>`).join('')}</ul>` : ''}
<p class="muted">Differences are matched automatically by text and position. Confirm them before acting.</p></section>
</main>
</html>`;
}

/** The things a picture check can look at, as they are named on its form. */
const PICTURE_CHECKS: Partial<Record<Area, string>> = {
  image: 'images on the site', color: 'background colours', spacing: 'position', size: 'missing and added parts', health: 'page health', pixels: 'visual match',
};

function healthSection(rows: Row[]) {
  const own = rows.filter((r) => r.area === 'health');
  if (!own.length) return '';
  return `<section><h2>Page health</h2><table>${own.map((r) => `<tr><td><span class="${r.ok ? 'good' : 'state'}">${r.ok ? '✓' : '✕'} ${escape(r.property)}</span></td><td>${escape(r.ok ? r.actual : r.element)}${r.ok || r.actual === r.element ? '' : `<br>${escape(r.actual)}`}</td></tr>`).join('')}</table></section>`;
}

const SECTION_STATUS: Record<SectionResult['status'], [title: string, css: string]> = {
  major: ['Needs fixing', 'failed'], minor: ['Small differences', 'review'], same: ['Matches', 'passed'],
};
const statusTag = (status: SectionResult['status']) => `<span class="tag ${SECTION_STATUS[status][1]}">${SECTION_STATUS[status][0]}</span>`;

/** A section of a page, with its findings outlined and numbered as in the list beside it. */
function sectionPicture(label: string, image: PNG, section: SectionResult, side: 'at' | 'site') {
  const part = section[side];
  // A section can be far taller than wide; the first screens of it are enough to know it by.
  const height = Math.min(part.height, image.height - part.y, Math.round(image.width * 1.1));
  if (height < 1) return '';
  const percent = (n: number, of: number) => `${Math.max(0, Math.min(100, (n / of) * 100)).toFixed(2)}%`;
  const marks = marksOf(section, side).flatMap(({ box, label: number }) => {
    if (box.y + box.height <= part.y || box.y >= part.y + height) return [];
    const top = Math.max(part.y, box.y);
    const bottom = Math.min(part.y + height, box.y + box.height);
    return [`<i class="mark" style="left:${percent(box.x, image.width)};top:${percent(top - part.y, height)};width:${percent(Math.min(box.width, image.width - box.x), image.width)};height:${percent(bottom - top, height)}"><b>${number}</b></i>`];
  });
  return `<figure><figcaption>${label}</figcaption><div class="marked"><img src="${inline(region(image, { x: 0, y: part.y, width: image.width, height }, 720))}" alt="${label}">${marks.join('')}</div></figure>`;
}

const sectionFinding = (f: SectionFinding) =>
  `<li>${f.major ? '<b class="state">' : '<b>'}${escape(f.title)}</b> ${escape(f.comment)}${f.places.length > 1 ? `<br><span class="muted">Also: ${f.places.slice(1, 9).map((p) => escape(p.name)).join(' · ')}${f.places.length > 9 ? ` and ${f.places.length - 9} more` : ''}</span>` : ''}</li>`;

function overviewSummary(overview: Overview) {
  const { sections, top, patterns } = overview;
  return `<h2>At a glance</h2><p>${escape(sayOverview(overview))}</p>
${top.length ? `<h3>Look at these first</h3><ol class="named">${top.map((t) => { const f = sections[t.section].findings[t.finding]; return `<li><b>${escape(f.title)}</b> <span class="muted">(${escape(sections[t.section].name)})</span><br>${escape(f.comment)}</li>`; }).join('')}</ol>` : ''}
${patterns.length ? `<h3>Likely one cause</h3><ul class="named">${patterns.map((p) => `<li>${escape(p)}</li>`).join('')}</ul>` : ''}
<h3>Sections, from top to bottom</h3><table>${sections.map((s, i) => `<tr><td>${i + 1}. ${escape(s.name)}</td><td>${statusTag(s.status)}</td><td class="muted">${escape(s.findings.map((f) => f.title).join(', ')) || 'As in your image'}</td></tr>`).join('')}</table>`;
}

const sectionDetails = ({ sections }: Overview, design: PNG, stage: PNG) =>
  sections.some((s) => s.findings.length) ? `<h2>Section by section</h2>${sections.map((s, i) => (s.findings.length ? `<article class="part"><h3>${i + 1}. ${escape(s.name)} ${statusTag(s.status)}</h3>
<div class="pair">${sectionPicture('Your image', design, s, 'at')}${sectionPicture('Site', stage, s, 'site')}</div><ol class="named">${s.findings.map(sectionFinding).join('')}</ol></article>` : '')).join('')}` : '';

/** The report of a picture checked against a site: where they look different, and faults of the site itself. */
export function pictureReport(run: {
  url: string; checkedAt: string; name: string; result: PictureComparison; areas: Area[]; faults: Row[]; alt?: Row[]; warnings: string[]; designPng: Buffer; stagePng: Buffer; scale: number;
}): string {
  const design = PNG.sync.read(run.designPng);
  const stage = PNG.sync.read(run.stagePng);
  const { result, scale } = run;
  const css = (n: number) => Math.round(n / scale);
  const [symbol, verdict, tone] = VERDICTS[result.verdict];
  const areas = result.regions
    .map((r, i) => {
      // Close-ups take page pixels; the regions are in picture pixels.
      const box = (b: Rect) => ({ x: b.x / scale, y: b.y / scale, width: b.width / scale, height: b.height / scale });
      const figure = (label: string, src?: string) => (src ? `<figure><figcaption>${label}</figcaption><img src="${src}" alt="${label}"></figure>` : '');
      return `<article><h3>${i + 1}. ${escape((r.issues ?? []).map((x) => x.title).join(', ') || 'Difference')}</h3>${r.issues?.length ? `<ul class="named">${r.issues.map((x) => `<li><b>${escape(x.title)}</b>${x.element ? ` in “${escape(x.element)}”` : ''}: ${escape(x.detail)}</li>`).join('')}</ul>` : ''}<p class="muted">${css(r.width)} × ${css(r.height)}px, ${css(r.y)}px from the top and ${css(r.x)}px from the left of your image</p>
        <div class="pair">${figure('Your image', closeUp(design, box(r), scale))}${figure('Site', closeUp(stage, box(r.site), scale))}</div></article>`;
    })
    .join('');
  // The movements themselves are not listed. When nothing else explains the verdict, it is said in one line.
  const onlyMoved = !areas && result.shifts.length + result.bands.length > 0;
  const named = countIssues(result.regions);
  const whole = (label: string, image: PNG) =>
    `<figure class="whole"><figcaption>${label}</figcaption><img src="${inline(region(image, { x: 0, y: 0, width: image.width, height: image.height }, 760))}" alt="${label}"></figure>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Picture check: ${escape(run.name)}</title>
<style>
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;color:#17162b;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:0 auto;padding:24px}h1{margin:0;font-size:26px}h2{margin:24px 0 8px;font-size:19px;break-after:avoid}h3{margin:0 0 8px;font-size:14px}
.muted,figcaption{color:#5c5a75}figure{margin:0}figcaption{margin-bottom:4px;font-size:12px;font-weight:600}img{display:block;max-width:100%;border:1px solid #d9d7ea}
.verdict{margin:16px 0;padding:14px 18px;border-radius:12px;font-size:21px;font-weight:700}
.passed{background:#e4f5ec;color:#12693f}.review{background:#fdf0d5;color:#855200}.failed{background:#fdeaed;color:#ab1f36}
.pair,.pages{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}.pair figure,.pages figure{flex:1;min-width:260px}
.counts{display:flex;flex-wrap:wrap;gap:8px}.counts span{padding:4px 10px;border:1px solid #d9d7ea;border-radius:99px;font-size:12.5px}.named{margin:0 0 8px;padding-left:20px}
article{padding:14px 0;border-bottom:1px solid #e2e0ef;break-inside:avoid}.whole img{max-height:900px;margin:0 auto}table{width:100%;border-collapse:collapse}td{padding:8px;border-bottom:1px solid #e2e0ef;vertical-align:top}.pictures img{max-width:190px;max-height:130px}.state{color:#ab1f36;font-weight:700}.good{color:#12693f;font-weight:700}
.tag{display:inline-block;padding:1px 9px;border-radius:99px;font-size:11.5px;font-weight:700;white-space:nowrap}.named li{margin-bottom:6px}.marked{position:relative}.part figcaption{margin-bottom:18px}.mark{position:absolute;border:2px solid #e60046;border-radius:3px}.mark b{position:absolute;left:-2px;bottom:100%;min-width:17px;padding:0 4px;background:#e60046;color:#fff;font:700 10px/15px system-ui,sans-serif;text-align:center}.part .pair{margin-bottom:10px}
@media print{main{padding:0}}
</style>
<main>
<div id="snapshot">
<h1>Picture check: ${escape(run.name)}</h1>
<p class="muted">${escape(run.url)}<br>Checked ${escape(date(run.checkedAt))}</p>
<div class="verdict ${tone}">${symbol} ${verdict}</div>
<p>Checked: ${run.areas.map((a) => PICTURE_CHECKS[a]).filter(Boolean).join(', ')}.</p>
<p>${run.areas.includes('pixels') ? `<b>${(Math.floor((1 - result.diffRatio) * 1000) / 10).toFixed(1)}% of pixels match</b>, after lining up content that had moved. ` : ''}Your image is ${css(result.designSize.width)} × ${css(result.designSize.height)}px, the site ${css(result.stageSize.width)} × ${css(result.stageSize.height)}px.</p>
<p class="muted">Your image is the source: the site is held to it. Each difference is measured between the image and the site. Values such as a font or a colour are those of the site; the exact expected ones are not in an image: use a Figma check for those.</p>
${run.alt ? `<p><b>Alt text:</b> ${escape(sayAlt(run.alt))}.</p>` : ''}
${result.overview ? overviewSummary(result.overview) : ''}
</div>
${altSection(run.alt, stage, scale)}
${result.overview ? sectionDetails(result.overview, design, stage) : ''}
${areas ? `<h2>Where they differ (${result.regionCount > result.regions.length ? `largest ${result.regions.length} of ${result.regionCount}` : result.regions.length} areas)</h2>${named.length ? `<p class="counts">${named.map(([title, n]) => `<span><b>${n}</b> ${escape(title)}</span>`).join('')}</p>` : ''}${areas}` : `<h2>No differing areas</h2>${onlyMoved ? '<p>Some content is at another height than in your image.</p>' : ''}`}
${imageSection(run.faults, stage, scale)}${healthSection(run.faults)}
<h2>Whole page</h2><div class="pages">${whole('Your image', design)}${whole('Site', stage)}</div>
${run.warnings.length ? `<h2>Notes</h2><ul>${run.warnings.map((w) => `<li>${escape(w)}</li>`).join('')}</ul>` : ''}
</main></html>`;
}

/** The report as a PDF, or its summary as one picture. */
export async function renderReport(browser: Browser, html: string, format: 'pdf' | 'image'): Promise<Buffer> {
  // The report needs no scripts and nothing from the network.
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 860, height: 1200 }, deviceScaleFactor: 2 });
  try {
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    if (format === 'image') return await page.locator('#snapshot').screenshot();
    return await page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
  } finally {
    await context.close();
  }
}
