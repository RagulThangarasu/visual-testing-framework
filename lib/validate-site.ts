/** One end-to-end check of a stage page, used by the web app and the command line. */
import type { Browser } from '@playwright/test';
import type { Approved } from './approved.ts';
import type { Spec } from './baseline.ts';
import { componentsOnly } from './only.ts';
import type { Area, Level } from './areas.ts';
import type { Guide } from './typography.ts';
import { healthRows, runChecks } from './checks.ts';
import { judgeAlt, judgePictures } from './pictures.ts';
import { compareWithDesign, type Verdict } from './design.ts';
import { joinLines } from './from-page.ts';
import { captureSite, type SiteOptions } from './site.ts';
import { follower, placeable, textPairs } from './match.ts';
import { STATE_NAMES } from './looks.ts';
import { kindOf } from './approved.ts';

const hasState = (c: Spec['components'][number]) => Boolean(c.hoverLink || c.pressLink || STATE_NAMES.some((state) => c[state]));
/** Whether the design's prototype describes movement that starts by itself. */
export const animated = (spec: Spec) => spec.interactions.some((i) => i.trigger === 'AFTER_TIMEOUT');

export async function validateSite(
  browser: Browser,
  design: Buffer,
  spec: Spec | undefined,
  options: SiteOptions & {
    level?: Level; areas?: Area[]; positional?: boolean; pictureOnly?: boolean; approved?: Approved;
    /** Check nothing that the Figma data does not describe. */
    figmaOnly?: boolean;
    /** With no design data: look for faults of the site's own images and of the page. */
    faults?: boolean;
    typography?: Guide;
    /** Check only these components of the design. */
    only?: string[];
  },
) {
  const moving = spec && !options.pictureOnly && (options.areas?.includes('interaction') ?? true);
  const shot = await captureSite(browser, {
    ...options,
    inspect: Boolean(spec) || Boolean(options.faults),
    animations: !options.figmaOnly || Boolean(spec && animated(spec)),
    motion: moving
      ? (snapshot) => {
          const approved = options.approved?.elements.map((e) => ({ key: e.key, kind: kindOf(e.label) })) ?? [];
          if (!options.figmaOnly) return { wanted: [...approved, ...spec.components.map((c) => ({ text: c.text, box: c.box }))] };
          // Only components the design gives a state or a hover link, looked for where their content went.
          // When only some components are checked, only theirs are tried.
          const tried = options.only ? componentsOnly(spec, options.only) : spec;
          const there = follower(textPairs(spec.texts, snapshot?.texts ?? []));
          // On another width of the same kind of screen, an icon still sits beside the same text.
          const place = placeable(options.positional !== false, options.viewport.width, spec.size.width) ? there : undefined;
          return {
            wanted: [
              ...approved,
              ...tried.components.filter(hasState).map((c) => ({ text: c.text, box: place?.(c.box) })),
            ],
            only: {
              animations: animated(spec),
              states: tried.components.some((c) => c.pressed || c.focus),
              known: {
                texts: tried.texts.map((t) => t.text),
                // Where each is drawn, and where it went if the content above it moved.
                boxes: place
                  ? [...tried.components.map((c) => c.box), ...tried.shapes.filter((s) => s.width <= 80 && s.height <= 80)].flatMap((box) => [box, place(box)])
                  : [],
              },
            },
          };
        }
      : undefined,
  });
  options.onStep?.('Comparing with the design');
  const { diffImage, ...result } = compareWithDesign(design, shot.png);
  const checks = spec && shot.snapshot ? runChecks(spec, spec.live ? joinLines(shot.snapshot) : shot.snapshot, design, shot.png, options.scale, options.level, options.areas, {
          positional: options.positional,
          health: shot.health,
          motion: shot.motion,
          approved: options.approved,
          density: shot.density,
          figmaOnly: options.figmaOnly,
          typography: options.typography,
          only: options.only,
        }) : undefined;
  // With layer data the named checks decide; pixels alone cannot tell text rendering from a mistake.
  const verdict: Verdict = !checks
    ? result.verdict
    : options.pictureOnly && !checks.counts.must && checks.areas.includes('pixels')
      // With only a picture to go by, the pixels are the answer.
      ? checks.counts.should && result.verdict === 'passed' ? 'review' : result.verdict
      : checks.counts.must
      ? 'failed'
      : checks.counts.should || checks.counts.minor || (checks.areas.includes('pixels') && result.verdict === 'failed')
        ? 'review'
        : 'passed';
  const warnings = spec?.approximate
    ? [...shot.warnings, 'This design is a picture, so its font sizes, fonts and spacing are not known and are not compared. Checked: the wording, the colours and the visual match with the picture.']
    : shot.warnings;
  const faults = options.faults
    ? [
        ...(options.areas?.includes('image') ? [...judgePictures(shot.snapshot?.pictures ?? [], shot.density), ...judgeAlt(shot.snapshot?.pictures ?? [])] : []),
        ...(options.areas?.includes('health') ? healthRows(shot.health, options.areas.includes('image')) : []),
      ]
    : undefined;
  // For every kind of check, whatever the design says: which images have alt text.
  const alt = shot.snapshot?.pictures && (options.areas?.includes('image') ?? true) ? judgeAlt(shot.snapshot.pictures) : undefined;
  return { alt, faults, snapshot: options.faults ? shot.snapshot : undefined, verdict, result: { ...result, verdict }, checks, warnings, stage: shot.png, diff: diffImage, motion: shot.motion };
}
