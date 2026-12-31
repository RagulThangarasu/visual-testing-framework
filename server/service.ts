/**
 * One flow: export a Figma link to a folder, add the design picture, then check a
 * stage site against both. Results and the Figma token are only held in memory.
 */
import { PNG } from 'pngjs';
import { observed, pairByWords } from '../lib/approved.ts';
import { ALT_EMPTY, sortAlt } from '../lib/pictures.ts';
import { sayProd, specFromPage, unseenTexts } from '../lib/from-page.ts';
import { captureSite } from '../lib/site.ts';
import { chromium, firefox, webkit, type Browser } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseBaseline, type FigmaNode, type Spec } from '../lib/baseline.ts';
import { ALL_AREAS, LEVELS, type Area, type Level } from '../lib/areas.ts';
import type { Checks, Row } from '../lib/checks.ts';
import { readSpec } from '../lib/baseline.ts';
import { COMPONENT_AREAS, validateComponent } from '../lib/component.ts';
import { figmaNamesFor, matchStory, parseFrameName, readStoryIndex, STATES, type State, type Story } from '../lib/components.ts';
import { capturePlan, checkDesign } from '../lib/design.ts';
import { readGuide, type Guide } from '../lib/typography.ts';
import { CATEGORIES, customTarget, MAX_SCREENS, SAME_WIDTH, TARGETS, type Engine, type Target } from '../lib/devices.ts';
import { autoTarget, DEVICES, deviceOf, deviceOfCategory, groupPages, matchName, pickDesign, pictureWidth, type Device, type Page } from '../lib/pages.ts';
import { pngSize } from '../lib/design.ts';
import type { Keychain } from '../lib/keychain.ts';
import { InputError } from '../lib/errors.ts';
import { addPictures, listFigmaPages, fetchLayers, layersFromReply, parseFigmaLink, WHOLE_FILE, type Layers } from '../lib/figma.ts';
import { validateSite } from '../lib/validate-site.ts';
import { createExportStore, MAX_ADDED } from './exports.ts';
import { createGithub, type ReviewEvent } from './github.ts';
import type { SignIn } from './github-sign-in.ts';
import { kindsOf, readReviews, screenKey, stateOf, writeReviews, type Decision } from '../lib/review.ts';
import { approvedAnimation, clickText, elementText, type Approved } from '../lib/approved.ts';
import { businessReport, crossBrowserReport, pictureReport, renderReport, valuesCsv } from './report.ts';
import { comparePicture, type PictureComparison, LOOK_AREAS } from '../lib/align.ts';
import { contentDriven } from '../lib/content.ts';
import { zip } from './zip.ts';

const FILE_MANAGER: Partial<Record<NodeJS.Platform, string>> = { darwin: 'open', win32: 'explorer' };
function openFolder(folder: string) {
  // No shell: the folder is passed as it is, never read as a command.
  execFile(FILE_MANAGER[process.platform] ?? 'xdg-open', [folder], () => {});
}

export type Options = {
  figmaToken?: string;
  /** Where a sign-in is kept between starts. Given only by the app itself. */
  keychain?: Keychain;
  fetch?: typeof fetch;
  exportDir?: string;
  /** Where decisions on differences and the designs CI needs are kept. Committed. */
  referencesDir?: string;
  /** The GitHub sign-in: kept apart from Figma's. */
  githubKeychain?: Keychain;
  githubToken?: string;
  /** Signing in to GitHub with a one-time code. Given only by the app itself. */
  githubSignIn?: SignIn;
  githubRepo?: string;
  /** Shows a folder in the computer's file manager. Replaced in tests. */
  reveal?: (folder: string) => void;
  /** Starts a test browser. Replaced in tests, which must not open windows. */
  launch?: (engine: Engine, headless: boolean) => Promise<Browser>;
  /**
   * Also check what Figma does not describe: page health, content that is only on the
   * site, and every control. Off unless asked for.
   */
  beyondFigma?: boolean;
};

/** The design as it was when a check started. */
type Design = { id: string; png: Buffer; spec?: Spec; exportId: string; frameId: string; exportName: string; frameName: string };
type Job = {
  id: string; status: 'running' | 'done' | 'error'; step: string; error?: string; code?: number; exportId?: string;
  /** For a typography guide: how many text styles were read. */
  typography?: number;
} & Placed;
/** Where an import went, when it joined a page that was already there. */
type Placed = { joined?: string; added?: string };
type Comparison = Awaited<ReturnType<typeof validateSite>>['result'] & {
  /** Areas explained by content changing a block's height, and the pixel match without them. */
  contentDriven?: { areas: number; pixels: number; ratio: number };
};
/** What the person asked for when starting a check. */
type Settings = {
  level: Level;
  areas: Area[];
  hidePopups: boolean;
  hide: string[];
  /** Click menus, tabs and the like, plus these selectors; absent to click nothing. */
  clicks?: string[];
  /** Open the browser windows on screen while testing. */
  showBrowser: boolean;
  /** Check only these components of the design, by their Figma names. */
  only?: string[];
};
/** How to show one component. */
type Component = { url: string; selector: string; state?: State; storybook: boolean };
type Run = {
  /** The Prod page the Stage page is compared with; read in the same browser just before. */
  reference?: string;
  /** A picture and a site address, with no Figma data: only the pictures are compared. */
  visualOnly?: boolean;
  /** Of a picture check: what was looked at on the site's own images and the page itself. */
  faults?: Row[];
  /** The alt text of every image on the site. */
  alt?: Row[];
  /** The design is a screenshot without layer data. */
  pictureOnly?: boolean;
  /** States and animations approved for this page and kind of device. */
  approved?: Approved;
  /** Pictures of what hovering and clicking showed. */
  evidence?: Awaited<ReturnType<typeof validateSite>>['motion'];
  /** Set for a component check, instead of a page check. */
  component?: Component;
  /** Set when the run is part of a cross-browser check. */
  target?: Target;
  /** The page's name, when several pages are checked together. */
  page?: string;
  suiteId?: string;
  /** False when no design matched the screen width. */
  positional: boolean;
  checks?: Checks;
  settings: Settings;
  checkedAt: string;
  id: string;
  design: Design;
  url: string;
  scale: number;
  plan: ReturnType<typeof capturePlan>;
  status: 'queued' | 'running' | 'done' | 'error';
  step: string;
  error?: string;
  warnings: string[];
  result?: Comparison;
  stage?: Buffer;
  diff?: Buffer;
};

const KEEP = 150;
const MAX_COMPONENT_RUNS = 100;
const BROWSERS = { Chrome: ['chromium', 'Desktop Chrome'], Safari: ['webkit', 'Desktop Safari'], Firefox: ['firefox', 'Desktop Firefox'] } as const;
const MAX_RUNNING = 3;
const MAX_PICTURES = 6;
const SUITE_PARALLEL = 2;
const ENGINES = { chromium, firefox, webkit } satisfies Record<Engine, unknown>;
type Suite = {
  id: string; kind: 'screens' | 'components' | 'pages'; url: string; settings: Settings; runIds: string[]; checkedAt: string;
  /** A component check of one or more pages. */
  components?: boolean;
  /** Pictures compared with one site, with no Figma data. */
  pictures?: boolean;
  /** Set when the check is of a GitHub pull request, which the result then approves or rejects. */
  pull?: { number: number; address: string; commit?: string; reviewed?: { event: ReviewEvent; url: string; at: string } };
};
/** Checks in one run of many pages. */
const MAX_PAGE_CHECKS = 90;
const TIMEOUT_MS = 300_000;
/** What can be checked with a picture as the source: the look, and the site's own faults. */
const PICTURE_AREAS: Area[] = [...LOOK_AREAS, 'image', 'health'];
/** What can be compared between two live pages. */
const VERSUS_AREAS: Area[] = ['content', 'image', 'typography', 'color', 'spacing', 'alignment', 'size', 'interaction', 'health', 'pixels'];

function remember<T extends { id: string }>(map: Map<string, T>, item: T) {
  map.set(item.id, item);
  while (map.size > KEEP) map.delete(map.keys().next().value!);
}

/** Accepts "staging.example.com" as well as a full address. */
export function siteAddress(value: unknown): string {
  let url = typeof value === 'string' ? value.trim() : '';
  if (!url) throw new InputError('Enter the address of the stage site');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = `${/^(localhost|127\.|\[::1\])/i.test(url) ? 'http' : 'https'}://${url}`;
  }
  // Only web pages: a file: address would let the app read local files.
  if (url.length > 2000 || !URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) {
    throw new InputError('Enter a web address that starts with http:// or https://');
  }
  return new URL(url).href;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PICTURE_BYTES = 40_000_000;

function explain(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\u001b\[[0-9;]*m/g, '');
  const known: [RegExp, string][] = [
    [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET/, 'Could not reach the site. Check the address and that the site is running'],
    [/ERR_NAME_NOT_RESOLVED/, "The site's address was not found. Check the spelling, and your VPN if the site is internal"],
    [/ERR_CERT_|ERR_SSL_/, "The site's security certificate is not trusted by the browser"],
    [/Timeout .*exceeded|ERR_TIMED_OUT/, 'The site took too long to load'],
    [/Executable doesn't exist/, 'That test browser is not installed. Run: npx playwright install chromium firefox webkit'],
  ];
  return known.find(([pattern]) => pattern.test(text))?.[1] ?? text.split('\n')[0].slice(0, 500);
}

function readSettings(body: Record<string, unknown>): Settings {
  const level = (body.level ?? 'standard') as Level;
  if (!Object.hasOwn(LEVELS, level)) throw new InputError('Unknown check level');
  const chosen = body.areas ?? ALL_AREAS;
  if (!Array.isArray(chosen) || !chosen.every((a) => ALL_AREAS.includes(a))) throw new InputError('Unknown thing to check');
  const areas = ALL_AREAS.filter((a) => chosen.includes(a));
  if (!areas.length) throw new InputError('Choose at least one thing to check');
  const hide = body.hide ?? [];
  if (!Array.isArray(hide) || hide.length > 20 || !hide.every((s) => typeof s === 'string' && s.length <= 200)) {
    throw new InputError('List up to 20 elements to hide, one per line');
  }
  const also = body.clickSelectors ?? [];
  if (!Array.isArray(also) || also.length > 20 || !also.every((s) => typeof s === 'string' && s.length <= 200)) {
    throw new InputError('List up to 20 elements to click, one per line');
  }
  const only = body.only;
  if (only !== undefined && (!Array.isArray(only) || !only.length || only.length > 50 || !only.every((n) => typeof n === 'string' && n.length <= 300))) {
    throw new InputError('Choose 1 to 50 components');
  }
  return {
    ...(only ? { only: [...new Set(only as string[])] } : {}),
    level, areas, hidePopups: body.hidePopups !== false, hide: hide.map((s: string) => s.trim()).filter(Boolean),
    clicks: body.clicks === true ? also.map((s: string) => s.trim()).filter(Boolean) : undefined,
    showBrowser: body.showBrowser === true,
  };
}

export function createService({
  figmaToken,
  fetch: http,
  exportDir = path.resolve('exports'),
  launch = (engine, headless) => ENGINES[engine].launch({ headless }),
  reveal = openFolder,
  beyondFigma = false,
  keychain,
  referencesDir = path.join(path.dirname(exportDir), 'references'),
  githubKeychain,
  githubToken,
  githubRepo,
  githubSignIn,
}: Options = {}) {
  const github = createGithub({ fetch: http, keychain: githubKeychain, token: githubToken, repo: githubRepo, signIn: githubSignIn });
  let token = figmaToken ?? keychain?.read();
  let remembered = !figmaToken && Boolean(token);
  const exports_ = createExportStore(exportDir);
  exports_.describeViewports();
  const jobs = new Map<string, Job>();
  const runs = new Map<string, Run>();
  const suites = new Map<string, Suite>();
  const active = new Set<Promise<void>>();
  let closed = false;
  const browsers = new Set<{ close: () => Promise<void> }>();

  // The guide and any JSON fetched only for it are kept apart from the pages, in the same form.
  const typeDir = path.join(exportDir, '.typography');
  const typeStore = createExportStore(typeDir);
  const guideFile = path.join(typeDir, 'typography.json');
  const storeOf = (where: 'pages' | 'typography') => (where === 'pages' ? exports_ : typeStore);
  /** Reads the guide from exported layers and saves it beside its source. */
  function keepGuide(from: Parameters<typeof readGuide>[0], link: string | undefined, source: NonNullable<Guide['source']>) {
    const guide: Guide = { ...readGuide(from, link), source };
    mkdirSync(typeDir, { recursive: true });
    writeFileSync(guideFile, JSON.stringify(guide, null, 2));
    return guide;
  }
  /** The guide with the JSON files it was read from. */
  function typographyState() {
    const guide = readTypography();
    if (!guide) return { guide: null };
    let folder = typeDir;
    const files = [{ path: 'typography.json', size: statSync(guideFile).size }];
    try {
      const { source } = guide;
      if (source) {
        const store = storeOf(source.where);
        folder = store.foldersOf(source.id).path;
        files.push(...store.frameFiles(source.id, source.folders));
      }
    } catch {
      // The page it came from was removed; the guide itself remains.
    }
    return { guide, folder, files };
  }
  const readTypography = (): Guide | undefined => {
    try {
      return JSON.parse(readFileSync(guideFile, 'utf8')) as Guide;
    } catch {
      return undefined; // none yet
    }
  };

  /**
   * JSON obtained outside the app: a reply of the API saved with curl, for a whole
   * file or some of its layers, or a file made by the plugin.
   */
  function layersOf(input: unknown, link?: string): { layers: Layers; source: 'file' | 'plugin' } {
    const reply = input as { document?: { type?: string; id?: string }; nodes?: unknown } | null;
    const isNode = (v: unknown): v is { id: string; type: string } =>
      Boolean(v) && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' && typeof (v as { type?: unknown }).type === 'string' && 'children' in (v as object);
    // One layer on its own: a bare layer object, or a reply whose document is a frame and not the whole file.
    const single = isNode(input) ? input : reply?.document && reply.document.type !== 'DOCUMENT' && isNode(reply.document) ? reply.document : undefined;
    if (single) {
      const layers = layersFromReply({ name: (reply as { name?: string })?.name, nodes: { [single.id]: { document: single, ...(reply?.document ? reply : {}) } } }, link || undefined);
      layers.warnings.push('Image files are not part of this JSON, so they were not saved');
      return { layers, source: 'file' };
    }
    if (reply?.document?.type === 'DOCUMENT' || reply?.nodes) {
      const layers = layersFromReply(input, link || undefined);
      layers.warnings.push('Image files are not part of this JSON, so they were not saved');
      return { layers, source: 'file' };
    }
    const file = parseBaseline(input);
    const images: Layers['images'] = {};
    for (const frame of file.frames) {
      for (const [ref, data] of Object.entries(frame.images ?? {})) images[ref] = Buffer.from(data, 'base64');
    }
    const layers: Layers = {
      name: file.frames.length === 1 ? file.frames[0].name : file.fileName,
      fileName: file.fileName,
      fileKey: file.fileKey,
      nodeId: file.frames[0].id,
      frames: file.frames.map((f) => ({ ...f, png: Buffer.from(f.png!, 'base64') })),
      images,
      warnings: file.warnings ?? [],
      library: file.library,
      coverage: file.coverage,
    };
    return { layers, source: 'plugin' };
  }

  /** Reads a Figma link in the background. One at a time; a token that works is remembered. */
  function run_(use: string, link: string, keep: (layers: Layers, job: Job) => void, pictures = false) {
    if ([...jobs.values()].some((j) => j.status === 'running')) {
      throw new InputError('An export is already running. Wait for it to finish', 429);
    }
    const job: Job = { id: randomUUID(), status: 'running', step: 'Contacting Figma' };
    remember(jobs, job);
    const work: Promise<void> = fetchLayers({ token: use, link, fetch: http, onStep: (step) => (job.step = step) })
      .then(async (layers) => {
        if (pictures) await addPictures({ token: use, link, fetch: http, onStep: (step) => (job.step = step) }, layers);
        token = use;
        job.step = 'Writing the JSON files';
        keep(layers, job);
        job.status = 'done';
      })
      .catch((error) => {
        job.status = 'error';
        job.error = error instanceof InputError ? error.message : 'The export failed. See the terminal for details';
        job.code = error instanceof InputError ? error.status : 500;
        if (!(error instanceof InputError)) console.error(error);
      })
      .finally(() => active.delete(work));
    active.add(work);
    return { jobId: job.id };
  }

  /** An export folder, with its pages and how each design would be checked. */
  const describeExport = (id: string) => {
    const summary = exports_.summary(id);
    return {
      ...summary,
      pages: groupPages(summary),
      frames: summary.frames.map((f) => {
        const { engine: _, profile: __, ...auto } = autoTarget(Math.min(4000, Math.max(240, f.width)));
        return { ...f, plan: capturePlan(f, 1), device: deviceOf(f.width), auto };
      }),
    };
  };

  function pageOf(exportId: string, key: unknown): Page {
    const pages = groupPages(exports_.summary(exportId));
    const found = pages.find((p) => p.key === key);
    if (!found) throw new InputError('That page is not in the export', 404);
    return found;
  }

  const describeDesign = ({ id, exportId, frameId, exportName, frameName }: Design) => ({
    id,
    exportId,
    frameId,
    exportName,
    frameName,
  });

  /** Reads the Prod page: its picture, what it says about itself, and how it reacts to the mouse. */
  async function readReference(run: Run, browser: Browser) {
    const options = {
      url: run.reference!, viewport: run.plan.viewport, fullPage: true, scale: 1, cssPixels: true, inspect: true, thorough: true,
      profile: run.target?.profile, hidePopups: run.settings.hidePopups, hide: run.settings.hide,
      watch: run.settings.showBrowser, animations: run.settings.areas.includes('interaction'),
      motion: run.settings.areas.includes('interaction') ? [] : undefined,
    };
    try {
      return await captureSite(browser, options);
    } catch (error) {
      if (error instanceof InputError || run.settings.showBrowser) throw error;
      // A window is never opened unasked, though some sites refuse a browser without one.
      const why = error instanceof Error ? error.message.split('\n')[0].slice(0, 160) : 'no reason given';
      throw new InputError(`The Prod page could not be loaded without a browser window (${why}). Some sites refuse Chrome without one: choose Safari or Firefox for this device, or turn on “Open browser windows while testing”`);
    }
  }

  async function execute(run: Run) {
    let timer: NodeJS.Timeout | undefined;
    let browser: Browser | undefined;
    try {
      run.status = 'running';
      browser = await launch(run.target?.engine ?? 'chromium', !run.settings.showBrowser);
      browsers.add(browser);
      const onStep = (step: string) => (run.step = step);
      const { component } = run;
      const aboutProd: string[] = [];
      if (run.reference) {
        onStep('Reading the Prod page');
        const prod = await readReference(run, browser);
        const size = { width: run.plan.viewport.width, height: PNG.sync.read(prod.png).height };
        run.design = { ...run.design, png: prod.png, spec: specFromPage(prod.snapshot!, size) };
        run.approved = prod.motion && { live: true, elements: prod.motion.hovered.map(observed), animations: prod.motion.animations.map(approvedAnimation) };
        aboutProd.push(...prod.warnings.map((w) => `Prod page: ${w}`));
        const unseen = unseenTexts(prod.snapshot!);
        if (unseen) aboutProd.push(`${unseen} text${unseen > 1 ? 's' : ''} on the Prod page ${unseen > 1 ? 'are' : 'is'} out of sight (other slides of a carousel, panels that slide in) and ${unseen > 1 ? 'were' : 'was'} not compared`);
        onStep('Reading the Stage page');
      }
      const check = component
        ? validateComponent(browser, run.design.png, (includeFrame) => frameSpec(run.design, includeFrame), {
            ...component,
            size: run.plan.viewport,
            scale: run.scale,
            level: run.settings.level,
            areas: run.settings.areas,
            profile: run.target?.profile,
            watch: run.settings.showBrowser,
            hidePopups: run.settings.hidePopups,
            hide: run.settings.hide,
            onStep,
          })
        : validateSite(browser, run.design.png, run.design.spec, {
            approved: run.approved,
            clicks: run.settings.clicks,
            url: run.url,
            scale: run.scale,
            ...run.plan,
            ...run.settings,
            watch: run.settings.showBrowser,
            profile: run.target?.profile,
            positional: run.positional,
            pictureOnly: run.pictureOnly,
            figmaOnly: !run.reference && !beyondFigma,
            faults: run.visualOnly,
            typography: readTypography(),
            cssPixels: !run.positional || Boolean(run.reference),
            thorough: Boolean(run.reference),
            onStep,
          });
      const outcome = await Promise.race([
        check,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new InputError(`The check took longer than ${run.reference ? 'fifteen' : 'five'} minutes`)), TIMEOUT_MS * (run.reference ? 3 : 1));
        }),
      ]);
      const { stage } = outcome;
      const warnings = [...aboutProd, ...outcome.warnings];
      if (run.reference && run.settings.areas.includes('interaction')) {
        const tried = run.approved?.elements ?? [];
        const alone = tried.length - pairByWords(tried, outcome.checks?.motion?.elements ?? []).size;
        if (!tried.length) warnings.push('Hover was not compared: no link or button could be tried on the Prod page');
        else if (alone) warnings.push(`Hover: ${tried.length - alone} of the ${tried.length} links and buttons tried on the Prod page were found on Stage by their words and compared; ${alone} were not`);
      }
      const checks = run.reference ? sayProd(outcome.checks) : outcome.checks;
      let result: Comparison = outcome.result;
      let diff = outcome.diff;
      // Content pushed down (a banner, say) would make everything under it look
      // different, so the two are lined up wherever they are of the same width.
      if (run.visualOnly || (run.positional && !run.component)) {
        onStep(run.visualOnly ? 'Lining the picture up with the site' : 'Lining the design up with the site');
        const { diffImage, ...lined } = comparePicture(run.design.png, stage, run.settings.level, run.visualOnly ? run.settings.areas : undefined,
          run.visualOnly ? { page: 'snapshot' in outcome ? outcome.snapshot : undefined, scale: run.scale } : undefined);
        // With layer data, the verdict comes from the checks by name.
        [result, diff] = [checks ? { ...lined, verdict: result.verdict } : lined, diffImage];
      }
      const faults = 'faults' in outcome ? outcome.faults : undefined;
      const wrong = faults?.filter((r) => !r.ok && r.property !== ALT_EMPTY) ?? [];
      if (wrong.length) {
        const unseen = wrong.some((r) => r.property === 'Image did not load' || r.property === 'Broken image');
        result = { ...result, verdict: unseen ? 'failed' : result.verdict === 'passed' ? 'review' : result.verdict };
      }
      // Areas that differ only because content changed a block's height are named, and counted apart.
      if (checks && 'regions' in result && result.regions.length) {
        const found = contentDriven(result.regions, checks.rows, run.scale);
        const pixels = result.regions.reduce((n, r, i) => n + (found[i] ? r.pixels : 0), 0);
        const whole = result.diffRatio > 0 ? result.diffPixels / result.diffRatio : 0;
        result = {
          ...result,
          regions: result.regions.map((r, i) => (found[i] ? { ...r, content: found[i]!.note } : r)),
          contentDriven: { areas: found.filter(Boolean).length, pixels, ratio: whole ? Math.max(0, result.diffRatio - pixels / whole) : result.diffRatio },
        };
      }
      Object.assign(run, { result, checks, faults, alt: 'alt' in outcome ? outcome.alt : undefined, stage, diff, warnings, status: 'done', evidence: 'motion' in outcome ? outcome.motion : undefined });
    } catch (error) {
      run.status = 'error';
      run.error = explain(error);
    } finally {
      clearTimeout(timer);
      if (browser) {
        browsers.delete(browser);
        await browser.close();
      }
    }
  }

  function track(work: Promise<void>) {
    const tracked: Promise<void> = work.finally(() => active.delete(tracked));
    active.add(tracked);
  }

  /** Runs a cross-browser check, a few screens at a time. */
  async function executeAll(queue: Run[]) {
    const worker = async () => {
      for (let run = queue.shift(); run && !closed; run = queue.shift()) await execute(run);
    };
    // Windows on screen open one at a time, so each can be followed.
    const parallel = queue[0]?.settings.showBrowser ? 1 : SUITE_PARALLEL;
    await Promise.all(Array.from({ length: parallel }, worker));
  }

  /**
   * The frame to compare a screen with: the one chosen; else the page's design for
   * that width or that kind of device.
   */
  function frameFor(exportId: string, target: Target, chosen?: string, page?: Page) {
    const designed = exports_.summary(exportId).frames.filter((f) => f.design);
    if (chosen) {
      const frame = designed.find((f) => f.id === chosen);
      if (!frame) throw new InputError('Upload the design picture for the chosen frame first', 409);
      return frame;
    }
    const own = page ? designed.filter((f) => page.frames.includes(f.id)) : designed;
    const found = pickDesign(own, target.viewport.width, deviceOfCategory(target.category));
    if (!found) throw new InputError(`Upload a design picture first${page ? ` for “${page.name}”` : ''}`, 409);
    return found;
  }

  /** A screenshot can only be compared as a picture, and only at its own width. */
  function settingsFor(settings: Settings, pictureOnly: boolean, positional: boolean): Settings {
    const figma = beyondFigma ? settings.areas : settings.areas.filter((a) => a !== 'health');
    if (!pictureOnly) return { ...settings, areas: figma };
    // Without Figma data there is only the picture to compare with.
    const areas = figma.filter((a) => a === 'health' || (a === 'image' && beyondFigma) || (a === 'pixels' && positional));
    const fallback: Area[] = beyondFigma ? (positional ? ['health', 'pixels'] : ['health']) : ['pixels'];
    return { ...settings, areas: areas.length ? areas : fallback };
  }

  function designFor(exportId: string, frameId: unknown): { design: Design; frame: ReturnType<typeof exports_.load>['frame'] } {
    const { index, frame, spec, design: png } = exports_.load(exportId, frameId);
    if (!png) throw new InputError(`Upload the design picture for "${frame.name}" first`, 409);
    return {
      design: { id: randomUUID(), png, spec, exportId, frameId: frame.id, exportName: index.name, frameName: frame.name },
      frame,
    };
  }

  function startSuite(body: Record<string, unknown>, targets: unknown) {
    if (!Array.isArray(targets) || !targets.length) throw new InputError('Choose at least one device and browser');
    if (targets.length > MAX_SCREENS) throw new InputError(`Choose at most ${MAX_SCREENS} screens at a time`);
    const exportId = String(body.exportId);
    const url = siteAddress(body.url);
    const settings = readSettings(body);
    const page = typeof body.page === 'string' ? pageOf(exportId, body.page) : undefined;
    if (busy()) throw new InputError('Wait for the running checks to finish', 429);
    const suite: Suite = { id: randomUUID(), kind: 'screens', url, settings, runIds: [], checkedAt: new Date().toISOString() };
    const queue = targets.map((wanted: { id?: unknown; frameId?: unknown; custom?: unknown }) => {
      const target = readTarget(wanted);
      const chosen = typeof wanted.frameId === 'string' ? wanted.frameId : undefined;
      return screenRun(suite, exportId, frameFor(exportId, target, chosen, page).id, target, url);
    });
    if (page) exports_.setUrl(exportId, page.key, url);
    return startQueue(suite, queue);
  }

  const readTarget = (wanted: { id?: unknown; custom?: unknown }) => {
    const target = wanted?.custom ? customTarget(wanted.custom) : TARGETS.find((t) => t.id === wanted?.id);
    if (!target) throw new InputError('Unknown device');
    return target;
  };
  function readTargets(input: unknown): Target[] {
    if (!Array.isArray(input) || !input.length) throw new InputError('Choose at least one device and browser');
    if (input.length > MAX_SCREENS) throw new InputError(`Choose at most ${MAX_SCREENS} screens at a time`);
    return input.map(readTarget);
  }

  const pageHolding = (exportId: string, frameId: string) => groupPages(exports_.summary(exportId)).find((p) => p.frames.includes(frameId));
  const approvedFor = (exportId: string, frameId: string, width: number) => {
    const page = pageHolding(exportId, frameId);
    return page && exports_.approved(exportId, page.key, deviceOf(width));
  };

  /** One screen compared with one design. */
  function screenRun(suite: Suite, exportId: string, frameId: string, target: Target, url: string): Run {
    const { design, frame } = designFor(exportId, frameId);
    const positional = Math.abs(frame.width - target.viewport.width) <= SAME_WIDTH;
    // A design shorter than the screen is compared with just that much of the page.
    const height = positional ? Math.max(50, Math.min(target.viewport.height, frame.height)) : target.viewport.height;
    // A design about one screen tall is compared with the first screen only.
    const fullPage = !positional || frame.height > height * 1.15;
    const pictureOnly = Boolean(frame.picture);
    return {
      id: randomUUID(), design, url, settings: settingsFor(suite.settings, pictureOnly, positional), target, positional,
      pictureOnly, suiteId: suite.id, approved: approvedFor(exportId, frameId, target.viewport.width),
      scale: positional ? frame.design!.scale : 1,
      plan: { viewport: { width: target.viewport.width, height }, fullPage },
      checkedAt: suite.checkedAt, status: 'queued', step: 'Waiting to start', warnings: [],
    };
  }

  /**
   * The picture an address gives: a PNG as it is, any other image or a web page drawn in a browser.
   * Local addresses work too. `width` is the screen a page is drawn at.
   */
  async function pictureFromAddress(address: string, width: number, overlays: Pick<Settings, 'hidePopups' | 'hide' | 'showBrowser'>): Promise<Buffer> {
    const unreachable = () => new InputError(`${address} could not be reached. Check that it is running and open to this computer`);
    const response = await (http ?? fetch)(address, { signal: AbortSignal.timeout(20_000) }).catch(() => {
      throw unreachable();
    });
    if (!response.ok) throw new InputError(`${address} answered ${response.status}`);
    if (Number(response.headers.get('content-length')) > MAX_PICTURE_BYTES) throw new InputError(`${address} is larger than 40 MB`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_PICTURE_BYTES) throw new InputError(`${address} is larger than 40 MB`);
    if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return bytes;
    const image = (response.headers.get('content-type') ?? '').startsWith('image/');
    if (width < 240 || width > 4000) throw new InputError('Give a screen width from 240 to 4000 pixels for a page address');
    // Another kind of image, or a page: the browser draws it, and that drawing is the picture.
    // A window is opened only when the person asked for browser windows.
    {
      const browser = await launch('chromium', !overlays.showBrowser);
      browsers.add(browser);
      try {
        let png: Buffer;
        if (image) {
          const page = await browser.newPage({ viewport: { width, height: 900 } });
          await page.goto(address, { waitUntil: 'load', timeout: 30_000 });
          png = await page.locator('img, svg').first().screenshot({ type: 'png' });
        } else {
          // Taken as the site being checked is, so a banner or an unloaded picture is not a difference.
          png = (await captureSite(browser, { url: address, viewport: { width, height: 900 }, fullPage: true, scale: 1, animations: false, hidePopups: overlays.hidePopups, hide: overlays.hide })).png;
        }
        if (png.length > MAX_PICTURE_BYTES) throw new InputError(`${address} makes a picture larger than 40 MB`);
        return png;
      } catch (error) {
        if (error instanceof InputError) throw error;
      } finally {
        browsers.delete(browser);
        await browser.close();
      }
    }
    throw unreachable();
  }

  /** The Stage page against the Prod page on one screen. */
  function versusRun(suite: Suite, url: string, reference: string, target: Target, settings: Settings): Run {
    const name = reference.replace(/^[a-z]+:\/\//i, '').replace(/\/$/, '').slice(0, 80);
    return {
      id: randomUUID(), url, reference, scale: 1, target, page: name, suiteId: suite.id, positional: true,
      plan: { viewport: target.viewport, fullPage: true },
      design: { id: randomUUID(), png: Buffer.alloc(0), exportId: '', frameId: '', exportName: 'Stage vs Prod', frameName: name },
      settings, checkedAt: suite.checkedAt, status: 'queued', step: 'Waiting to start', warnings: [],
    };
  }

  function startQueue(suite: Suite, queue: Run[]) {
    for (const run of queue) {
      remember(runs, run);
      suite.runIds.push(run.id);
    }
    remember(suites, suite);
    track(executeAll([...queue]));
    return { suiteId: suite.id };
  }

  /** Every page that has been exported, with its designs and last checked address. */
  function listPages() {
    return exports_.list().flatMap((summary) => {
      // A library of components is not a page of the site.
      if (summary.frames.every((f) => f.name.includes('/') && !f.picture)) return [];
      return groupPages(summary).map((page) => ({
        exportId: summary.id,
        key: page.key,
        name: page.name,
        /** Pages with the same value look like one page. */
        match: matchName(page.name),
        url: page.url,
        exportedAt: summary.exportedAt,
        designs: summary.frames
          .filter((f) => page.frames.includes(f.id))
          .map((f) => ({
            frameId: f.id, name: f.name, width: f.width, device: deviceOf(f.width), picture: Boolean(f.picture), ready: Boolean(f.design),
            /** Changes when the picture does, so a new one is shown. */
            version: f.design?.uploadedAt,
          }))
          .sort((a, b) => DEVICES.indexOf(a.device) - DEVICES.indexOf(b.device) || a.width - b.width),
      }));
    });
  }

  /**
   * The page an import belongs to: the one of the same name from the same Figma file
   * that has no design yet for the incoming frames' devices.
   */
  function partnerFor(layers: Layers) {
    if (layers.frames.length > MAX_ADDED || layers.frames.every((f) => f.name.includes('/'))) return;
    const frames = layers.frames.map((f) => ({ id: f.id, name: f.name, page: f.page, width: Math.round(f.document.absoluteBoundingBox?.width ?? 0) }));
    const incoming = groupPages({ name: layers.name, frames });
    if (incoming.length !== 1) return;
    const devices = new Set(frames.map((f) => deviceOf(f.width)));
    const found = exports_.list().flatMap((summary) => {
      if ((summary.fileKey ?? summary.fileName) !== (layers.fileKey ?? layers.fileName)) return [];
      return groupPages(summary)
        .filter((page) => matchName(page.name) === matchName(incoming[0].name))
        .filter((page) => !summary.frames.some((f) => page.frames.includes(f.id) && !f.picture && devices.has(deviceOf(f.width))))
        .map((page) => ({ exportId: summary.id, page }));
    });
    // With more than one candidate there is no telling which is meant.
    return found.length === 1 ? found[0] : undefined;
  }

  /**
   * Joins pages that are plainly one: the same name and Figma file, and no kind of
   * device designed twice. Copies of the folders are kept in .combined/.
   */
  function combineObvious() {
    const joined: string[] = [];
    const listed = exports_.list().flatMap((summary) =>
      summary.frames.every((f) => f.name.includes('/') && !f.picture)
        ? [] // a component library
        : groupPages(summary).map((page) => {
            const frames = summary.frames.filter((f) => page.frames.includes(f.id) && !f.picture);
            return {
              exportId: summary.id, page,
              same: `${summary.fileKey ?? summary.fileName}\n${matchName(page.name)}`,
              devices: new Set(frames.map((f) => deviceOf(f.width))),
              widest: Math.max(0, ...frames.map((f) => f.width)),
            };
          }),
    );
    const groups = new Map<string, typeof listed>();
    for (const item of listed) groups.set(item.same, [...(groups.get(item.same) ?? []), item]);
    for (const group of groups.values()) {
      // The page with the widest design takes in the others.
      const [into, ...others] = group.sort((a, b) => b.widest - a.widest);
      for (const other of others) {
        if (!other.devices.size || [...other.devices].some((d) => into.devices.has(d))) continue;
        try {
          exports_.combine(into.exportId, into.page.key, other.exportId, other.page.key);
          for (const device of other.devices) into.devices.add(device);
          joined.push(`“${other.page.name}” was added to “${into.page.name}” (${[...other.devices].join(', ')})`);
        } catch (error) {
          console.error(error); // the pages stay as they were, and can be combined by hand
        }
      }
    }
    return joined;
  }

  /** Saves imported frames: over their earlier copy, into their page, or as a new folder. */
  function place(layers: Layers, source: 'api' | 'plugin' | 'file'): { exportId: string } & Placed {
    if (!exports_.sameExport(layers)) {
      const holder = exports_.holderOfAdded(layers);
      if (holder) {
        exports_.refreshAdded(holder, layers);
        return { exportId: holder };
      }
      const partner = partnerFor(layers);
      if (partner) {
        const [added] = exports_.addFrames(partner.exportId, layers, partner.page.key);
        return { exportId: partner.exportId, joined: partner.page.name, added };
      }
    }
    return { exportId: exports_.save(layers, source) };
  }

  /** Checks started since the app was opened, newest first. */
  function listResults() {
    const tally = (own: Run[]) => ({
      done: own.every((r) => r.status === 'done' || r.status === 'error'),
      total: own.length,
      ready: own.filter((r) => verdictOf(r) === 'passed').length,
      review: own.filter((r) => verdictOf(r) === 'review').length,
      failed: own.filter((r) => verdictOf(r) === 'failed' || r.status === 'error').length,
    });
    const grouped = [...suites.values()].flatMap((suite) => {
      const own = suite.runIds.map((id) => runs.get(id)).filter((r) => r !== undefined);
      if (!own.length) return [];
      const names = [...new Set(own.map((r) => r.page).filter(Boolean))];
      return [{
        id: suite.id, type: 'suite', checkedAt: suite.checkedAt,
        title: suite.kind === 'components' ? 'Components' : names.length ? `${names.join(', ')}${suite.components ? ' · components' : ''}` : own[0].design.frameName,
        url: names.length > 1 || suite.kind === 'components' ? '' : own[0].url,
        ...tally(own),
      }];
    });
    const single = [...runs.values()]
      .filter((r) => !r.suiteId)
      .map((r) => ({ id: r.id, type: 'run', checkedAt: r.checkedAt, title: r.design.frameName, url: r.url, ...tally([r]) }));
    return [...grouped, ...single].sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
  }

  /**
   * Checks many pages at once. Each design is checked on its own kind of device,
   * unless the same screens were chosen for every page.
   */
  function startPages(input: unknown, { keepAddresses = true } = {}) {
    const body = (input ?? {}) as Record<string, unknown>;
    const wanted = body.pages;
    if (!Array.isArray(wanted) || !wanted.length) throw new InputError('Choose at least one page');
    if (wanted.length > MAX_PAGE_CHECKS) throw new InputError(`Choose at most ${MAX_PAGE_CHECKS} pages`);
    const settings = readSettings(body);
    const screens = body.targets === undefined ? undefined : readTargets(body.targets);
    // A component check runs the chosen viewports, each from its own Figma data.
    const components = body.components === true;
    const viewports = body.viewports;
    if (viewports !== undefined && (!Array.isArray(viewports) || !viewports.length || !viewports.every((v) => DEVICES.includes(v)))) {
      throw new InputError('Choose at least one of desktop, tablet and mobile');
    }
    if (components) settings.areas = settings.areas.filter((a) => COMPONENT_AREAS.includes(a));
    if (!settings.areas.length) throw new InputError('Choose at least one thing to check');
    if (busy()) throw new InputError('Wait for the running checks to finish', 429);
    const suite: Suite = { id: randomUUID(), kind: 'pages', components, url: '', settings, runIds: [], checkedAt: new Date().toISOString() };
    const names = new Set<string>();
    const addresses: [string, string, string][] = [];
    const queue = wanted.flatMap((item: { exportId?: unknown; page?: unknown; url?: unknown }) => {
      const exportId = String(item?.exportId);
      const page = pageOf(exportId, item?.page);
      let url: string;
      try {
        url = siteAddress(item.url);
      } catch (error) {
        throw new InputError(`${page.name}: ${(error as Error).message}`);
      }
      const frames = exports_
        .summary(exportId)
        .frames.filter((f) => f.design && page.frames.includes(f.id))
        // Components can only be read from Figma data, which a screenshot lacks.
        .filter((f) => !(components && f.picture))
        .filter((f) => !viewports || (viewports as string[]).includes(deviceOf(f.width)));
      if (!frames.length) {
        throw new InputError(`Upload a design picture first for “${page.name}”${components ? ', for a Figma frame of the chosen viewports' : ''}`, 409);
      }
      // Two pages may share a name, for example from different Figma files.
      let name = page.name;
      for (let n = 2; names.has(name); n++) name = `${page.name} (${n})`;
      names.add(name);
      addresses.push([exportId, page.key, url]);
      if (screens) {
        return screens.map((target) => ({ ...screenRun(suite, exportId, frameFor(exportId, target, undefined, page).id, target, url), page: name }));
      }
      // One design for each width; Figma data is worth more than a screenshot of the same size.
      const ordered = [...frames].sort((a, b) => Number(a.picture ?? false) - Number(b.picture ?? false));
      return ordered
        .filter((frame, i) => !ordered.slice(0, i).some((other) => Math.abs(other.width - frame.width) <= SAME_WIDTH))
        .sort((a, b) => b.width - a.width)
        .map((frame) => ({ ...screenRun(suite, exportId, frame.id, autoTarget(frame.width), url), page: name }));
    });
    if (queue.length > MAX_PAGE_CHECKS) {
      throw new InputError(`That is ${queue.length} checks. Run at most ${MAX_PAGE_CHECKS} at a time`);
    }
    // The address of a pull request's preview is for this check only: the page keeps its own.
    if (keepAddresses) for (const address of addresses) exports_.setUrl(...address);
    // A design without any of the chosen components has nothing to say about them.
    const { only } = settings;
    const wantedRuns = only ? queue.filter((run) => run.design.spec?.components.some((c) => only.includes(c.name))) : queue;
    if (!wantedRuns.length) throw new InputError(`The chosen designs do not have ${only!.map((n) => `“${n}”`).join(', ')}`, 409);
    return startQueue(suite, wantedRuns);
  }

  const frameSpec = (design: Design, includeFrame: boolean) => {
    const loaded = exports_.layers(design.exportId, design.frameId);
    return readSpec(loaded, { includeFrame, states: exports_.states(design.exportId) });
  };

  function storybookAddress(value: unknown) {
    const url = new URL(siteAddress(value));
    url.search = url.hash = '';
    return url.href.replace(/(iframe|index)\.html$/, '').replace(/\/?$/, '/');
  }

  /** The stories a Storybook has, and the one each designed frame seems to mean. */
  async function findStories(input: unknown) {
    const body = (input ?? {}) as Record<string, unknown>;
    const base = storybookAddress(body.storybook);
    const frames = exports_.summary(String(body.exportId)).frames.filter((f) => f.design && !f.picture);
    if (!frames.length) throw new InputError('Upload the design pictures first', 409);
    let stories: Story[] = [];
    for (const file of ['index.json', 'stories.json']) {
      const response = await (http ?? fetch)(new URL(file, base).href, { signal: AbortSignal.timeout(15_000) }).catch(() => {
        throw new InputError('Could not reach Storybook. Check the address and that it is running', 502);
      });
      if (!response.ok) continue;
      stories = readStoryIndex(await response.json().catch(() => undefined));
      if (stories.length) break;
    }
    if (!stories.length) throw new InputError('No stories were found there. Enter the address Storybook opens at', 502);
    return {
      storybook: base,
      stories,
      frames: frames.map((f) => ({ frameId: f.id, ...matchStory(f.name, stories) })),
    };
  }

  function startComponents(input: unknown) {
    const body = (input ?? {}) as Record<string, unknown>;
    const exportId = String(body.exportId);
    const items = body.items;
    const browsers = body.browsers ?? ['Chrome'];
    if (!Array.isArray(items) || !items.length) throw new InputError('Choose at least one component');
    if (!Array.isArray(browsers) || !browsers.length || !browsers.every((b) => Object.hasOwn(BROWSERS, b))) {
      throw new InputError('Choose at least one browser');
    }
    if (items.length * browsers.length > MAX_COMPONENT_RUNS) {
      throw new InputError(`That is ${items.length * browsers.length} checks. Run at most ${MAX_COMPONENT_RUNS} at a time`);
    }
    if (busy()) throw new InputError('Wait for the running checks to finish', 429);
    const settings = { ...readSettings(body), areas: COMPONENT_AREAS };
    if (Array.isArray(body.areas)) settings.areas = readSettings(body).areas.filter((a) => COMPONENT_AREAS.includes(a));
    const storybook = body.storybook ? storybookAddress(body.storybook) : undefined;
    const suite: Suite = {
      id: randomUUID(), kind: 'components', url: storybook ?? 'Component pages', settings, runIds: [], checkedAt: new Date().toISOString(),
    };
    const queue = items.flatMap((item: Record<string, unknown>) => {
      const { design, frame } = designFor(exportId, item?.frameId);
      const state = item.state ? (String(item.state) as State) : undefined;
      if (state && !STATES.includes(state)) throw new InputError('Unknown component state');
      let url: string;
      let selector: string;
      const story = typeof item.storyId === 'string' && item.storyId ? item.storyId : undefined;
      if (story) {
        if (!storybook || !/^[\w-]{1,200}$/.test(story)) throw new InputError(`Choose a story for "${frame.name}"`);
        const theme = parseFrameName(frame.name).theme;
        url = `${storybook}iframe.html?id=${story}&viewMode=story${theme ? `&globals=theme:${theme}` : ''}`;
        selector = '#storybook-root > *, #root > *';
      } else {
        if (!item.address) throw new InputError(`Choose a story or enter an address for "${frame.name}"`);
        url = siteAddress(item.address);
        selector = typeof item.selector === 'string' && item.selector.trim() ? item.selector.trim().slice(0, 200) : 'body > *';
      }
      return browsers.map((browser: keyof typeof BROWSERS) => {
        const [engine, profile] = BROWSERS[browser];
        const size = { width: frame.width, height: frame.height };
        return {
          id: randomUUID(), design, url, settings, suiteId: suite.id, positional: true,
          component: { url, selector, state, storybook: Boolean(story) },
          target: {
            id: `component-${browser.toLowerCase()}`, group: frame.id, category: 'Components' as const, device: frame.name,
            browser, engine, profile, viewport: size,
          },
          scale: frame.design!.scale, plan: { viewport: size, fullPage: false },
          checkedAt: suite.checkedAt, status: 'queued', step: 'Waiting to start', warnings: [],
        } satisfies Run as Run;
      });
    });
    for (const run of queue) {
      remember(runs, run);
      suite.runIds.push(run.id);
    }
    remember(suites, suite);
    track(executeAll([...queue]));
    return { suiteId: suite.id };
  }

  const busy = () => [...runs.values()].some((r) => r.status === 'running' || r.status === 'queued');

  /** Findings seen in one browser but not in the others on the same screen. */
  function onlyHere(run: Run, group: Run[]) {
    // Pixel amounts differ slightly between browsers; the difference is still the same one.
    const keys = (r: Run) => new Set(r.checks!.findings.map((f) => `${f.area}|${f.title.replace(/\d+(\.\d+)?/g, '#')}`));
    const others = group.filter((r) => r !== run && r.checks);
    if (!run.checks || !others.length) return [];
    const elsewhere = others.map(keys);
    return run.checks.findings
      .filter((f) => !elsewhere.some((set) => set.has(`${f.area}|${f.title.replace(/\d+(\.\d+)?/g, '#')}`)))
      .map((f) => f.title);
  }

  /** A pull request is approved only when every screen matches Figma or has its differences approved. */
  const pullEvent = (own: Run[]): ReviewEvent => (own.length > 0 && own.every((r) => r.status === 'done' && verdictOf(r) === 'passed') ? 'APPROVE' : 'REQUEST_CHANGES');
  /** What the author of the pull request reads. */
  function pullSummary(suite: Suite, own: Run[]) {
    const event = pullEvent(own);
    const lines = own.map((run) => {
      const name = run.component ? `${run.design.frameName} · ${run.target?.browser}` : `${run.page ?? run.design.frameName} · ${run.target?.device ?? deviceOf(run.plan.viewport.width)}`;
      const state = run.status === 'error' ? `could not be checked: ${run.error ?? 'error'}` : reviewOf(run)?.state === 'approved' ? 'differences approved' : verdictOf(run) === 'passed' ? 'matches Figma' : verdictOf(run) === 'review' ? 'needs review' : 'differs from Figma';
      const must = run.checks?.counts.must ?? 0;
      return `| ${verdictOf(run) === 'passed' ? '✅' : '❌'} | ${name} | ${state}${must ? `, ${must} must fix` : ''} |`;
    });
    // Each difference once, however many screens have it. Page wording must not mention people on GitHub.
    const order = ['must', 'should', 'minor'];
    const wrong = own.filter((run) => verdictOf(run) !== 'passed' && reviewOf(run)?.state !== 'approved').flatMap((run) => run.checks?.findings ?? [])
      .sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority))
      .map((f) => `- ${f.priority === 'must' ? '**Must fix:** ' : ''}${f.title}${f.expected && f.actual ? `: Figma ${f.expected}, page ${f.actual}` : ''}`.replace(/\s+/g, ' ').replace(/@/g, '@\u200b').slice(0, 400));
    const fix = [...new Set(wrong)];
    return [
      `### Visual Compare: ${event === 'APPROVE' ? 'matches the Figma design' : 'changes needed to match the Figma design'}`,
      `Checked ${suite.pull?.address ?? suite.url}${suite.settings.only ? ` for ${suite.settings.only.join(', ')}` : ''}`, '', `| | ${suite.kind === 'components' ? 'Component' : 'Screen'} | Status |`, '|---|---|---|', ...lines,
      ...(fix.length ? ['', 'What differs:', ...fix.slice(0, 15), ...(fix.length > 15 ? [`- …and ${fix.length - 15} more`] : [])] : []),
    ].join('\n');
  }

  function suiteView(id: string) {
    const suite = suites.get(id);
    if (!suite) throw new InputError('That result is no longer available. Start a new comparison', 404);
    const own = suite.runIds.map(findRun);
    return {
      id, kind: suite.kind, components: suite.components, pictures: suite.pictures, url: suite.url, settings: suite.settings, checkedAt: suite.checkedAt,
      exportId: own[0].design.exportId,
      pull: suite.pull && { ...suite.pull, recommended: pullEvent(own), summary: pullSummary(suite, own) },
      done: own.every((r) => r.status === 'done' || r.status === 'error'),
      items: own.map((run) => ({
        runId: run.id,
        target: run.target!,
        page: run.page,
        url: run.url,
        status: run.status,
        step: run.step,
        error: run.error,
        positional: run.positional,
        frameName: run.design.frameName,
        pictureOnly: run.pictureOnly,
        versus: Boolean(run.reference),
        /** Share of pixels that differ. */
        difference: run.result?.diffRatio,
        /** How many images of the page lack alt text. */
        altText: run.alt && Object.fromEntries(Object.entries(sortAlt(run.alt)).map(([kind, rows]) => [kind, rows.length])),
        verdict: verdictOf(run),
        review: reviewOf(run),
        counts: run.checks?.counts,
        /** How the page's text compares with the typography guide, to total over every page. */
        typography: run.checks?.typography
          ? { guide: run.checks.typography.guide, values: run.checks.typography.rows.length, wrong: run.checks.typography.rows.filter((r) => !r.siteOk || !r.designOk).length, absent: run.checks.typography.absent.length }
          : undefined,
        onlyHere: onlyHere(run, own.filter((r) => r.target!.group === run.target!.group && r.page === run.page)),
      })),
    };
  }

  const reviewFile = path.join(referencesDir, 'approvals.json');
  const reviewKey = (run: Run) => screenKey(run.page ?? run.design.frameName, run.target?.device ?? deviceOf(run.plan.viewport.width));
  /** Where a finished screen stands with the people who review differences from Figma. */
  function reviewOf(run: Run) {
    if (run.status !== 'done' || !run.result || run.component) return undefined;
    const kinds = kindsOf(run.checks?.findings ?? [], run.result.verdict);
    const entry = readReviews(reviewFile).screens[reviewKey(run)];
    const state = stateOf(entry, kinds);
    return { key: reviewKey(run), state, by: entry?.by, at: entry?.at, note: entry?.note };
  }
  /** What the screen counts as: an approved difference is accepted. */
  const verdictOf = (run: Run) => (reviewOf(run)?.state === 'approved' ? ('passed' as const) : run.result?.verdict);

  const findRun = (id: string) => {
    const run = runs.get(id);
    if (!run) throw new InputError('That result is no longer available. Start a new comparison', 404);
    return run;
  };

  function reportPage(id: string) {
    const { url, status, scale, result, checks, warnings, design, stage, checkedAt, target, visualOnly } = findRun(id);
    if (visualOnly && status === 'done') {
      return pictureReport({ url, checkedAt, name: design.frameName, result: result as PictureComparison, areas: findRun(id).settings.areas, faults: findRun(id).faults ?? [], alt: findRun(id).alt, warnings, designPng: design.png, stagePng: stage!, scale });
    }
    if (status !== 'done' || !checks) throw new InputError('The check has not finished', 409);
    const source = exports_.list().find((e) => e.id === design.exportId);
    const html = businessReport({
      url, checkedAt, design, source, screen: target, verdict: result!.verdict, checks, warnings, designPng: design.png, stagePng: stage!, scale,
      evidence: findRun(id).evidence,
      alt: findRun(id).alt,
      altCounts: Boolean(findRun(id).reference),
      pixels: result?.contentDriven?.areas ? { ratio: result.diffRatio, withoutContent: result.contentDriven.ratio, areas: result.contentDriven.areas } : undefined,
    });
    if (!findRun(id).reference) return html;
    return html
      .replaceAll('or ask the designer to update Figma', 'or update Prod').replaceAll('or ask the designer to remove it from Figma', 'or confirm that it should go')
      .replaceAll('as Figma shows it, or ask the designer to take it out of Figma', 'as Prod shows it, or confirm that it should go')
      .replaceAll('Ask the designer to add this part to Figma, or take it off the site', 'Confirm that this part is new, or take it off the Stage site')
      .replace(/\bFigma design\b/g, 'Prod page').replace(/\bin Figma\b/gi, (m) => (m[0] === 'I' ? 'On Prod' : 'on Prod')).replace(/\bFigma\b/g, 'Prod');
  }

  /** Pages joined when the app started, to be told to the person. */
  const combined = combineObvious();

  return {
    config: () => ({ figmaConnected: Boolean(token), canRemember: Boolean(keychain), remembered, targets: TARGETS, sameWidth: SAME_WIDTH, combined }),

    exports: () => exports_.list().map((e) => describeExport(e.id)),
    exportSummary: (id: string) => describeExport(id),
    components: (id: string, page?: string) => exports_.components(id, page),
    exportZip: (id: string) => zip(exports_.files(id)),
    designImage: (id: string, frameId: string) => exports_.designImage(id, frameId),

    /** A screenshot for a screen size the Figma export has no frame for. */
    /** A screenshot for a page: its screen width is given, or read from the picture. */
    addPicture(id: string, png: Buffer, { name = '', width, device, page }: { name?: string; width?: number; device?: string; page?: string }) {
      const group = page === undefined ? undefined : pageOf(id, page).key;
      let screen = width;
      if (!screen) {
        if (!DEVICES.includes(device as Device)) throw new InputError('Say whether this is a desktop, tablet or mobile design');
        screen = pictureWidth(pngSize(png).width, device as Device, name);
      }
      const frameId = exports_.addPicture(id, name, screen, png, group);
      return { frameId, width: screen, export: describeExport(id) };
    },
    removePicture(id: string, frameId: string) {
      exports_.removeFrame(id, frameId);
      return describeExport(id);
    },
    clearDesign(id: string, frameId: string) {
      exports_.clearDesign(id, frameId);
      return describeExport(id);
    },

    pages: listPages,
    pageFiles: (id: string, page: string) => exports_.pageFiles(id, page),
    exportFile: (id: string, file: string) => exports_.readFile(id, file),
    removeDesign(id: string, frameId: string) {
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      return { removed: exports_.removeDesign(id, frameId), pages: listPages() };
    },
    replaceLayers(id: string, frameId: string, layers: unknown) {
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      return { removed: exports_.replaceLayers(id, frameId, layers), pages: listPages() };
    },
    figmaLink: (id: string, frameId: unknown) => exports_.figmaLink(id, frameId),
    /** Opens a page's folder, or one design's, where its JSON files are. */
    revealFolder(input: unknown) {
      const body = (input ?? {}) as { exportId?: unknown; page?: unknown; frameId?: unknown };
      const found = exports_.pageFiles(String(body.exportId), String(body.page ?? ''));
      const design = found.designs.find((d) => d.frameId === body.frameId);
      reveal(design?.folder ?? found.folder);
    },

    /** Saves what a check saw as what later checks should expect. */
    approve(input: unknown) {
      const body = (input ?? {}) as { runId?: unknown; keys?: unknown; clickKeys?: unknown; animations?: unknown; verdict?: unknown };
      const run = findRun(String(body.runId));
      const motion = run.checks?.motion;
      if (!motion) throw new InputError('That check did not test hover, active or animations', 409);
      const wrong = body.verdict === 'wrong';
      const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : undefined);
      // Naming no keys means everything that was seen.
      const everything = body.keys === undefined && body.clickKeys === undefined;
      const keys = list(body.keys) ?? [];
      const clickKeys = list(body.clickKeys) ?? [];
      const seen = motion.elements.filter((e) => everything || keys.includes(e.key));
      const clicked = (motion.clicks ?? []).filter((c) => everything || clickKeys.includes(c.key));
      const animations = body.animations === true && !wrong ? motion.animations.map(approvedAnimation) : [];
      if (!seen.length && !clicked.length && !animations.length) throw new InputError('There is nothing to save', 409);
      const page = pageHolding(run.design.exportId, run.design.frameId);
      if (!page) throw new InputError('That page is no longer in the export', 404);
      // Only what the check itself saw is saved, never values sent by the screen.
      exports_.review(run.design.exportId, page.key, deviceOf(run.plan.viewport.width), {
        elements: wrong ? [] : seen.map(({ key, label, rest, changes, styles, duration }) => ({ key, label, rest, changes, styles, duration })),
        animations,
        clicks: wrong ? [] : clicked.map(({ key, label, result, changes, window }) => ({ key, label, result, changes, window })),
        rejected: wrong
          ? [
              ...seen.map((e) => ({ key: e.key, label: e.label, kind: 'element' as const, seen: elementText(e) })),
              ...clicked.map((c) => ({ key: c.key, label: c.label, kind: 'click' as const, seen: clickText(c) })),
            ]
          : [],
      });
      return { elements: seen.length, clicks: clicked.length, animations: animations.length, verdict: wrong ? 'wrong' : 'works' };
    },
    /** A picture of one element in one state, or of the screen around a click. */
    evidenceImage(id: string, kind: string, index: number, state: string): { type: string; data: Buffer } {
      const motion = findRun(id).evidence;
      const data =
        kind === 'state'
          ? motion?.hovered[index]?.shots?.[state as 'rest']
          : kind === 'click' ? motion?.clicks?.[index]?.[state === 'after' ? 'after' : 'before'] : undefined;
      if (!Buffer.isBuffer(data)) throw new InputError('Picture not found', 404);
      return { type: kind === 'click' ? 'image/jpeg' : 'image/png', data };
    },
    resetApprovals(id: string, page: string) {
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      return { removed: exports_.resetApprovals(id, page) };
    },

    removePage(id: string, page: string) {
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      const removed = exports_.removePage(id, page);
      return { removed, pages: listPages() };
    },
    restorePage(input: unknown) {
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      exports_.restorePage((input as { removed?: unknown } | null)?.removed);
      return { pages: listPages() };
    },

    /** Makes two pages one, for designs of one page that were imported separately. */
    combinePages(input: unknown) {
      const body = (input ?? {}) as { into?: { exportId?: unknown; page?: unknown }; from?: unknown };
      const list = Array.isArray(body.from) ? (body.from as { exportId?: unknown; page?: unknown }[]) : [];
      if (!list.length || list.length > 20) throw new InputError('Choose the pages to combine');
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      const into = String(body.into?.exportId);
      const page = pageOf(into, body.into?.page).key;
      for (const item of list) {
        exports_.combine(into, page, String(item?.exportId), String(item?.page ?? ''));
      }
      return listPages();
    },
    validatePages: startPages,
    results: listResults,

    /** Step 2: the picture downloaded from Figma by hand. */
    saveDesign(id: string, frameId: string, png: Buffer) {
      exports_.saveDesign(id, frameId, png);
      return describeExport(id);
    },

    /**
     * Step 1: exports a link into a folder, in the background. An earlier export is
     * reused unless a fresh one is wanted. A token that works is remembered.
     */
    /** The typography guide that checks are made against, if one was imported. */
    typography: typographyState,

    /**
     * Reads the text styles of a Figma link and keeps them as the guide. JSON that
     * is already exported is used as it is; otherwise it is fetched, in the
     * background, and written in the same files as a page's.
     */
    importTypography(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const link = typeof body.link === 'string' ? body.link.trim() : '';
      const entered = typeof body.token === 'string' ? body.token.trim() : '';
      if (!link) throw new InputError('Paste the link to your typography page or frame in Figma');
      parseFigmaLink(link);
      if (body.refresh !== true) {
        for (const where of ['pages', 'typography'] as const) {
          const found = storeOf(where).findNode(link);
          if (!found) continue;
          keepGuide(found, link, { where, id: found.id, folders: found.folders, reused: true });
          return typographyState();
        }
      }
      const use = entered || token;
      if (!use) throw new InputError('Enter your Figma access token');
      if (!/^[\x21-\x7e]{1,500}$/.test(use)) throw new InputError('That does not look like a Figma access token');
      return run_(use, link, (layers, job) => {
        // The JSON is saved first, so it is there even if it has no named text styles.
        const id = typeStore.save(layers, 'api');
        job.typography = keepGuide(layers, link, { where: 'typography', id, folders: typeStore.foldersOf(id).folders, reused: false }).styles.length;
      });
    },

    /** The guide from a file made without the API: a saved Figma reply or a plugin export. */
    importTypographyFile(input: unknown, link?: string) {
      const { layers } = layersOf(input, link);
      const id = typeStore.save(layers, 'file');
      // A whole file's styles are looked for in all of it, however many frames it has.
      const whole = layers.nodeId === WHOLE_FILE ? (layers.raw as { document: FigmaNode; styles?: unknown }) : undefined;
      keepGuide(whole ? { ...layers, frames: [whole] } : layers, link || undefined, {
        where: 'typography', id, folders: typeStore.foldersOf(id).folders, reused: false,
      });
      return typographyState();
    },

    typographyFile(name: string): Buffer {
      const { guide, files } = typographyState();
      if (!guide || !files?.some((f) => f.path === name)) throw new InputError('That file is not part of the typography guide', 404);
      return name === 'typography.json' ? readFileSync(guideFile) : storeOf(guide.source!.where).readFile(guide.source!.id, name);
    },

    revealTypography() {
      const { folder } = typographyState();
      if (!folder) throw new InputError('Import a typography guide first', 409);
      reveal(folder);
      return {};
    },

    /** Stops checking against the guide. The exported JSON stays, to be read again without Figma. */
    /** What is kept on this computer. */
    storage() {
      /** The page lists kept from Figma ("Show pages"): the names and frames only, not yet any page data. */
      const savedPageLists = () => {
        const dir = path.join(exportDir, '.figma');
        if (!existsSync(dir)) return [];
        return readdirSync(dir)
          .filter((f) => f.endsWith('.json'))
          .flatMap((f) => {
            try {
              const list = JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as { name?: string; pages?: { frames?: unknown[] }[]; listedAt?: string };
              const pages = (list.pages ?? []).filter((p) => (p.frames ?? []).length);
              return [{ id: f.replace(/\.json$/, ''), name: list.name ?? f, pages: pages.length, frames: pages.reduce((n, p) => n + (p.frames ?? []).length, 0), listedAt: list.listedAt ?? '' }];
            } catch {
              return [];
            }
          });
      };
      return { folder: exportDir, exports: exports_.stored(), pageLists: savedPageLists(), typography: existsSync(guideFile), results: listResults().length, copies: exports_.copies() };
    },

    /**
     * Removes what is stored. Exports keep a copy that can be brought back, until the
     * copies are deleted too. `everything` removes all of it, copies included.
     */
    clear(input: unknown) {
      const body = (input ?? {}) as { what?: unknown; id?: unknown };
      const what = String(body.what ?? '');
      if (!['export', 'exports', 'lists', 'typography', 'results', 'result', 'copies', 'everything'].includes(what)) throw new InputError('Say what to clear');
      // Finished reports can be cleared while other checks run; they are kept only in memory, so nothing remains.
      if (what === 'result' || what === 'results') {
        const finished = (r: Run) => r.status === 'done' || r.status === 'error';
        const forget = (id: string) => {
          const suite = suites.get(id);
          const own = suite ? suite.runIds : [id];
          if (!own.every((runId) => !runs.has(runId) || finished(runs.get(runId)!))) return false;
          own.forEach((runId) => runs.delete(runId));
          suites.delete(id);
          return true;
        };
        if (what === 'result') {
          if (!forget(String(body.id ?? ''))) throw new InputError('That check is still running. Wait for it to finish', 409);
        } else {
          for (const id of [...suites.keys(), ...[...runs.values()].filter((r) => !r.suiteId).map((r) => r.id)]) forget(id);
        }
        return { ...this.storage(), removed: [] };
      }
      if ([...jobs.values()].some((j) => j.status === 'running') || [...runs.values()].some((r) => r.status !== 'done' && r.status !== 'error')) {
        throw new InputError('Something is still running. Wait for it to finish, then clear', 409);
      }
      const removed: string[] = [];
      if (what === 'export') removed.push(exports_.removeExport(String(body.id ?? '')));
      if (what === 'exports' || what === 'everything') for (const id of exports_.stored()) removed.push(exports_.removeExport(id));
      if (what === 'typography' || what === 'everything') rmSync(path.dirname(guideFile), { recursive: true, force: true });
      if (what === 'lists' || what === 'everything') rmSync(path.join(exportDir, '.figma'), { recursive: true, force: true });
      if (what === 'results' || what === 'everything') {
        runs.clear();
        suites.clear();
      }
      if (what === 'copies' || what === 'everything') exports_.emptyCopies();
      return { ...this.storage(), removed: what === 'everything' ? [] : removed };
    },

    removeTypography() {
      rmSync(guideFile, { force: true });
      return { guide: null };
    },

    startExport(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const link = typeof body.link === 'string' ? body.link.trim() : '';
      const entered = typeof body.token === 'string' ? body.token.trim() : '';
      if (!link) throw new InputError('Paste the link to your Figma file, page or frame');
      const { nodeId } = parseFigmaLink(link);
      // With `into`, the frame is added to a page of an export instead of making a folder.
      const into = typeof body.into === 'string' ? body.into : undefined;
      const group = into === undefined ? '' : pageOf(into, body.page ?? '').key;
      const saved = body.refresh === true ? undefined : exports_.findByLink(link);
      if (into !== undefined) {
        if (!nodeId) throw new InputError('Link the one frame to add: right-click it in Figma and copy its link');
        if (saved === into) throw new InputError('That frame is already in this export');
        if (saved) {
          exports_.copyFrames(saved, nodeId, into, group);
          return { export: describeExport(into) };
        }
      } else if (saved) return { export: describeExport(saved), frameId: nodeId };

      const use = entered || token;
      if (!use) throw new InputError('Enter your Figma access token');
      if (!/^[\x21-\x7e]{1,500}$/.test(use)) throw new InputError('That does not look like a Figma access token');
      return run_(use, link, (layers, job) => {
        if (into === undefined) Object.assign(job, place(layers, 'api'));
        else {
          exports_.addFrames(into, layers, group);
          job.exportId = into;
        }
      }, true);
    },

    job(id: string) {
      const job = jobs.get(id);
      if (!job) throw new InputError('That export is no longer running. Start it again', 404);
      return { ...job, export: job.exportId ? { ...describeExport(job.exportId), joined: job.joined, added: job.added } : undefined };
    },

    /**
     * JSON obtained outside the app becomes the same folder: the reply of
     * GET /v1/files/<key> saved with curl, or a file made by the plugin.
     */
    importFile(input: unknown, link?: string) {
      const { layers, source } = layersOf(input, link);
      // A whole file is a folder of its own; one layer of it may belong to a page already here.
      if (source === 'file' && layers.nodeId === WHOLE_FILE) return describeExport(exports_.save(layers, source));
      const { exportId, ...placed } = place(layers, source);
      return { ...describeExport(exportId), ...placed };
    },

    forgetToken() {
      token = undefined;
      remembered = false;
      keychain?.forget();
    },

    /** Signs in with a Figma access token; kept in the Keychain when asked. No request is made. */
    connect(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const entered = typeof body.token === 'string' ? body.token.trim() : '';
      if (!/^[\x21-\x7e]{1,500}$/.test(entered)) throw new InputError('That does not look like a Figma access token');
      token = entered;
      keychain?.forget();
      remembered = body.remember === true && Boolean(keychain);
      if (remembered) keychain!.save(entered);
      return { figmaConnected: true, remembered };
    },

    /**
     * The pages of a file. Asked of Figma once and then kept, so looking again costs
     * no request; `refresh` asks again.
     */
    async figmaPages(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const link = typeof body.link === 'string' ? body.link.trim() : '';
      if (!link) throw new InputError('Paste the link to your Figma file');
      const { fileKey } = parseFigmaLink(link);
      const kept = path.join(exportDir, '.figma', `${fileKey}.json`);
      if (body.refresh !== true && existsSync(kept)) return { ...(JSON.parse(readFileSync(kept, 'utf8')) as object), cached: true };
      if (!token) throw new InputError('Connect with your Figma access token first');
      const list = { ...(await listFigmaPages({ token, link, fetch: http })), listedAt: new Date().toISOString() };
      mkdirSync(path.dirname(kept), { recursive: true });
      writeFileSync(kept, JSON.stringify(list, null, 2));
      return { ...list, cached: false };
    },

    /**
     * Pictures and a site address: where they look different, with no Figma data.
     * Screens come from the same Devices choice as other checks, and so do the
     * settings that concern how a page is opened and judged.
     */
    async checkPictures(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const url = siteAddress(body.url);
      const given = body.pictures;
      if (!Array.isArray(given) || !given.length) throw new InputError('Add a picture or the address of one first');
      if (given.length > MAX_PICTURES) throw new InputError(`Choose at most ${MAX_PICTURES} pictures at a time`);
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      // Words, fonts and hover cannot be read out of a picture, and nothing is clicked.
      const read = readSettings({ ...body, areas: body.areas ?? LOOK_AREAS, clicks: false });
      const areas = read.areas.filter((a) => PICTURE_AREAS.includes(a));
      if (!areas.length) throw new InputError('Choose at least one thing to check');
      const settings: Settings = { ...read, areas };
      // A picture is a file, or the address of an image or page, local or on the web.
      const wanted = [];
      for (const item of given as { name?: unknown; width?: unknown; data?: unknown; address?: unknown }[]) {
        if (item?.address === undefined || item?.address === '') {
          wanted.push(item);
          continue;
        }
        const address = siteAddress(item.address);
        const png = await pictureFromAddress(address, Math.round(Number(item.width)) || 1440, settings);
        wanted.push({ ...item, name: item.name || address, data: png.toString('base64') });
      }
      const screens = body.targets === undefined ? undefined : readTargets(body.targets);
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      const suite: Suite = { id: randomUUID(), kind: 'pages', pictures: true, url, settings, runIds: [], checkedAt: new Date().toISOString() };
      const names = new Set<string>();
      const widths: number[] = [];
      const queue = wanted.flatMap((item: { name?: unknown; width?: unknown; data?: unknown }): Run[] => {
        const png = Buffer.from(String(item?.data ?? ''), 'base64');
        const size = checkDesign(png);
        const label = String(item?.name || 'Picture').slice(0, 120);
        // A very wide picture is usually a desktop design saved at twice its size.
        const width = Math.round(Number(item?.width) || (size.width > 2200 ? size.width / 2 : size.width));
        if (width < 240 || width > 4000) throw new InputError(`${label}: give a screen width from 240 to 4000 pixels`);
        const scale = size.width / width;
        if (scale < 0.99 || scale > 4.01) {
          throw new InputError(`${label} is ${size.width}px wide, so its screen width must be from ${Math.ceil(size.width / 4)} to ${size.width}px`);
        }
        widths.push(width);
        let page = label;
        for (let n = 2; names.has(page); n++) page = `${label} (${n})`;
        names.add(page);
        // A picture can only be laid over a screen of its own width.
        const targets = screens ? screens.filter((t) => Math.abs(t.viewport.width - width) <= SAME_WIDTH) : [autoTarget(width)];
        return targets.map((target) => {
          const tall = size.height / scale;
          const height = Math.round(Math.max(50, Math.min(target.viewport.height, tall)));
          return {
            id: randomUUID(), url, scale, target, page, suiteId: suite.id, positional: true, pictureOnly: true, visualOnly: true,
            plan: { viewport: { width, height }, fullPage: tall > height * 1.15 },
            design: { id: randomUUID(), png, exportId: '', frameId: '', exportName: 'Picture check', frameName: label },
            settings, checkedAt: suite.checkedAt, status: 'queued' as const, step: 'Waiting to start', warnings: [],
          };
        });
      });
      if (!queue.length) {
        throw new InputError(`None of the chosen screens is ${widths.join(' or ')}px wide, like your picture. Choose such a screen under Devices, or add a picture for a chosen screen`);
      }
      return startQueue(suite, queue);
    },

    /** The Stage page against the Prod page, on each chosen screen, for the things chosen. */
    versus(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      const url = siteAddress(body.url);
      const reference = siteAddress(body.reference);
      const read = readSettings({ ...body, clicks: false });
      const areas = read.areas.filter((a) => VERSUS_AREAS.includes(a));
      if (!areas.length) throw new InputError('Choose at least one thing to check');
      const settings: Settings = { ...read, areas };
      const targets = body.targets === undefined ? [autoTarget(1440)] : readTargets(body.targets);
      if (busy()) throw new InputError('Wait for the running checks to finish', 429);
      const suite: Suite = { id: randomUUID(), kind: 'pages', pictures: true, url, settings, runIds: [], checkedAt: new Date().toISOString() };
      return startQueue(suite, targets.map((target) => versusRun(suite, url, reference, target, settings)));
    },

    /** Step 3: check a stage site against one exported frame. */
    validate(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      if (body.targets !== undefined) return startSuite(body, body.targets);
      const { design, frame } = designFor(String(body.exportId), body.frameId);
      const { spec } = design;
      const scale = frame.design!.scale;
      const url = siteAddress(body.url);
      // The screen comes from the frame's own size, whatever the picture's scale.
      const plan = capturePlan(spec!.size, 1);
      const { width, height } = plan.viewport;
      if (width < 50 || width > 4000 || height < 50) {
        throw new InputError(`A ${width} × ${height} frame is too small or too wide to check a page against`);
      }
      if (active.size >= MAX_RUNNING) throw new InputError('Wait for the running checks to finish', 429);

      const pictureOnly = Boolean(frame.picture);
      const settings = settingsFor(readSettings(body), pictureOnly, true);
      const run: Run = {
        id: randomUUID(), design, url, scale, plan, settings, positional: true, pictureOnly, checkedAt: new Date().toISOString(),
        approved: approvedFor(design.exportId, design.frameId, plan.viewport.width),
        status: 'running', step: 'Starting the browser', warnings: [],
      };
      const page = groupPages(exports_.summary(design.exportId)).find((p) => p.frames.includes(design.frameId));
      if (page) exports_.setUrl(design.exportId, page.key, url);
      remember(runs, run);
      track(execute(run));
      return { id: run.id };
    },

    suite: suiteView,

    /** Every result in folders grouped by kind of screen, with the overall report. */
    async suiteZip(id: string) {
      const view = suiteView(id);
      if (!view.done) throw new InputError('The checks have not finished', 409);
      const safe = (name: string) => name.replace(/[^\p{L}\p{N} ._()×+-]+/gu, '-').slice(0, 80);
      const files: { name: string; data: Buffer }[] = [];
      const designs = new Set<string>();
      const pages = view.kind === 'pages';
      const lines = [`${pages ? 'Page,' : ''}Group,Screen,Browser,Width,Height,Result,Must fix,Should fix,Minor`];
      const labels = { passed: 'Ready', review: 'Review', failed: 'Not ready' };
      const cell = (value: unknown) => `"${String(value).replaceAll('"', '""').replace(/^[=+@-]/, "'$&")}"`;
      for (const item of [...view.items].sort((a, b) => CATEGORIES.indexOf(a.target.category) - CATEGORIES.indexOf(b.target.category))) {
        const run = findRun(item.runId);
        const { category, device, browser, viewport } = item.target;
        lines.push(
          [...(pages ? [item.page] : []), category, device, browser, viewport.width, viewport.height, item.verdict ? labels[item.verdict] : 'Not checked',
            item.counts?.must ?? '', item.counts?.should ?? '', item.counts?.minor ?? ''].map(cell).join(','),
        );
        if (run.status !== 'done') continue;
        const within = pages ? `${safe(item.page!)}/` : '';
        const folder = `${within}${safe(category)}/${safe(`${device} - ${browser}`)}`;
        const design = `Designs/${within}${safe(run.design.frameName)}.png`;
        if (!designs.has(design)) {
          designs.add(design);
          files.push({ name: design, data: run.design.png });
        }
        files.push(
          { name: `${folder}/site.png`, data: run.stage! },
          { name: `${folder}/differences.png`, data: run.diff! },
          { name: `${folder}/report.html`, data: Buffer.from(reportPage(run.id)) },
        );
        // A picture check compares no values, so it has no list of them.
        if (!run.visualOnly) files.push({ name: `${folder}/values.csv`, data: Buffer.from(valuesCsv(run.checks?.rows ?? [], run.checks?.extras)) });
      }
      files.push(
        { name: 'summary.csv', data: Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`) },
        { name: 'overall-report.html', data: Buffer.from((await this.suiteReport(id, 'html')) as string) },
        { name: 'overall-report.pdf', data: Buffer.from(await this.suiteReport(id, 'pdf')) },
      );
      return zip(files);
    },
    findStories,
    startComponents,

    /** All screens of a cross-browser check on one report. */
    async suiteReport(id: string, format: 'html' | 'pdf') {
      const view = suiteView(id);
      if (!view.done) throw new InputError('The checks have not finished', 409);
      const html = crossBrowserReport({
        ...view,
        items: view.items.map((item) => {
          const run = findRun(item.runId);
          return { ...item, checks: run.checks, alt: run.alt, screenshot: run.stage };
        }),
      });
      if (format === 'html') return html;
      const browser = await chromium.launch();
      browsers.add(browser);
      try {
        return await renderReport(browser, html, 'pdf');
      } finally {
        browsers.delete(browser);
        await browser.close();
      }
    },

    github,

    /** Which stored designs have the components a pull request changes, the best match first. */
    githubDesigns(input: unknown) {
      const wanted = ((input ?? {}) as { components?: unknown }).components;
      if (!Array.isArray(wanted) || wanted.length > 300 || !wanted.every((n) => typeof n === 'string')) throw new InputError('Give the names of the components');
      const designs = exports_.list().flatMap((exported) => {
        const library = exported.frames.every((f) => f.name.includes('/') && !f.picture);
        const parts = library ? [{ page: undefined, name: exported.id, frames: exported.frames.map((f) => f.id) }]
          : groupPages(exported).map((p) => ({ page: p.key, name: p.name, frames: p.frames }));
        return parts.map((part) => {
          const names = exports_.componentNames(exported.id, part.frames);
          const matches = Object.fromEntries(wanted.map((name: string) => [name, figmaNamesFor(name, names)]));
          return { exportId: exported.id, page: part.page, name: part.name, frame: part.frames[0], library, names, matches };
        });
      });
      const found = (d: (typeof designs)[number]) => Object.values(d.matches).filter((m) => m.length).length;
      return designs.sort((a, b) => found(b) - found(a));
    },

    /**
     * Checks a pull request where it is running, so the result can approve or reject it: the components of a page
     * (`pages`), components on their own (`items`), or else every saved page.
     */
    async githubCheck(input: unknown) {
      const body = (input ?? {}) as Record<string, unknown>;
      if (!Number.isInteger(body.number) || (body.number as number) < 1) throw new InputError('Choose a pull request');
      if (!github.status().connected) throw new InputError('Connect GitHub first', 401);
      const commit = typeof body.sha === 'string' && /^[0-9a-f]{40}$/.test(body.sha) ? body.sha : undefined;
      let started: { suiteId: string };
      let address: string;
      if (Array.isArray(body.items)) {
        started = startComponents(body);
        address = suites.get(started.suiteId)!.url;
      } else if (Array.isArray(body.pages)) {
        address = siteAddress(body.pages[0]?.url);
        started = startPages({ ...body, components: true }, { keepAddresses: false });
      } else {
        const base = new URL(siteAddress(String(body.address ?? '')));
        address = base.href;
        const pages = listPages().filter((p) => p.designs.some((d) => d.ready) && p.url).map((p) => {
          const saved = new URL(siteAddress(p.url));
          return { exportId: p.exportId, page: p.key, url: new URL(`${saved.pathname}${saved.search}`, base).href };
        });
        if (!pages.length) throw new InputError('No page has a design and an address saved yet. Add them under Pages first');
        started = startPages({ pages }, { keepAddresses: false });
      }
      suites.get(started.suiteId)!.pull = { number: body.number as number, address, commit };
      return started;
    },

    /** Sends the result to the pull request: approve when everything matches, request changes otherwise (or as chosen). */
    async githubReview(input: unknown) {
      const body = (input ?? {}) as { suiteId?: unknown; decision?: unknown };
      const suite = suites.get(String(body.suiteId));
      if (!suite?.pull) throw new InputError('That check was not of a pull request', 404);
      const own = suite.runIds.map(findRun);
      if (!own.every((r) => r.status === 'done' || r.status === 'error')) throw new InputError('Wait for the check to finish', 409);
      const event: ReviewEvent = body.decision === 'approved' ? 'APPROVE' : body.decision === 'rejected' ? 'REQUEST_CHANGES' : pullEvent(own);
      const made = await github.review(suite.pull.number, event, pullSummary(suite, own), suite.pull.commit);
      suite.pull.reviewed = { event, url: made.url, at: new Date().toISOString() };
      return suite.pull.reviewed;
    },

    run(id: string) {
      const { design, stage: _stage, diff: _diff, evidence: _evidence, ...found } = findRun(id);
      // A screen waiting its turn in a cross-browser check is still in progress.
      const run = { ...found, status: found.status === 'queued' ? ('running' as const) : found.status };
      return { ...run, versus: Boolean(run.reference), design: describeDesign(design), review: reviewOf(findRun(id)) };
    },

    /**
     * Approves or rejects the differences on a finished screen. Figma stays the baseline: approving says these
     * differences are accepted, rejecting says they must be fixed. Saved in references/approvals.json with what CI
     * needs to check the screen again, and the design is copied beside it.
     */
    review(input: unknown) {
      const body = (input ?? {}) as { id?: unknown; decision?: unknown; note?: unknown; by?: unknown; clear?: unknown };
      const run = findRun(String(body.id));
      if (run.status !== 'done' || !run.result) throw new InputError('Wait for the check to finish', 409);
      if (run.component) throw new InputError('Components are not reviewed here');
      const reviews = readReviews(reviewFile);
      const key = reviewKey(run);
      if (body.clear === true) {
        delete reviews.screens[key];
        writeReviews(reviewFile, reviews);
        return reviewOf(run);
      }
      if (body.decision !== 'approved' && body.decision !== 'rejected') throw new InputError('Choose approve or reject');
      if (!run.design.exportId || !run.design.frameId) throw new InputError('This check has no Figma design to keep for review');
      if (run.result.verdict === 'passed') throw new InputError('Nothing differs on this screen, so there is nothing to review');
      const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
      reviews.screens[key] = {
        decision: body.decision as Decision,
        findings: kindsOf(run.checks?.findings ?? [], run.result.verdict),
        at: new Date().toISOString(),
        by: clean(body.by, 80),
        note: clean(body.note, 500),
        page: run.page ?? run.design.frameName,
        device: run.target?.device ?? deviceOf(run.plan.viewport.width),
        export: run.design.exportId,
        frame: run.design.frameId,
        url: run.url,
        width: run.plan.viewport.width,
      };
      const from = path.join(exportDir, run.design.exportId);
      const to = path.join(referencesDir, 'designs', run.design.exportId);
      if (existsSync(from)) cpSync(from, to, { recursive: true });
      writeReviews(reviewFile, reviews);
      return reviewOf(run);
    },

    /** The whole result, for sharing or for other tools. */
    report(id: string) {
      const { url, status, scale, plan, result, checks, warnings, design } = findRun(id);
      if (status !== 'done') throw new InputError('The check has not finished', 409);
      return { url, design: describeDesign(design), scale, plan, result, checks, warnings };
    },

    /** Every compared value, for a spreadsheet. */
    valuesCsv(id: string) {
      const { status, checks } = findRun(id);
      if (status !== 'done' || !checks) throw new InputError('The check has not finished', 409);
      return valuesCsv(checks.rows, checks.extras);
    },

    /** The ranked findings with pictures, as a page for stakeholders. */
    businessReport: reportPage,

    /** The same report as a PDF, or its summary as one picture. */
    async reportFile(id: string, format: 'pdf' | 'image') {
      const html = reportPage(id);
      const browser = await chromium.launch();
      browsers.add(browser);
      try {
        return await renderReport(browser, html, format);
      } finally {
        browsers.delete(browser);
        await browser.close();
      }
    },

    image(kind: string, id: string): Buffer {
      const data =
        kind === 'design' ? findRun(id).design.png : kind === 'stage' ? findRun(id).stage : kind === 'diff' ? findRun(id).diff : undefined;
      if (!data) throw new InputError('Image not found', 404);
      return data;
    },

    idle: async () => void (await Promise.all(active)),
    close: async () => {
      closed = true;
      github.cancelSignIn();
      await Promise.all([...browsers].map((b) => b.close()));
    },
  };
}
