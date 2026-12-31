// Visual Compare: a workspace of pages. Each page gets a design for each device and
// a stage address; checks run from there.
// Plain browser JavaScript, no build step. Text is always inserted as text.

const app = document.querySelector('#app');
const nav = document.querySelector('#nav');
const overlay = document.querySelector('#overlay');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** Line icons, drawn in the surrounding text colour. */
const ICONS = {
  desktop: 'M3 4.5h18v12H3zM9 20.5h6M12 16.5v4',
  tablet: 'M4 3h16v18H4zM10.5 17.5h3',
  phone: 'M7.5 2.5h9v19h-9zM11 18.5h2',
  data: 'M4 6c0-2 16-2 16 0s-16 2-16 0v12c0 2 16 2 16 0V6M4 12c0 2 16 2 16 0',
  screens: 'M3 5h13v10H3zM7 19h6M18 9h3v11h-6v-2',
  report: 'M6 3h9l4 4v14H6zM15 3v4h4M9 17v-3M12.5 17v-6M16 17v-4',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(key, value);
  }
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'class') element.className = value;
    else if (key === 'style') Object.assign(element.style, value);
    else if (key === 'value') element.value = value;
    else element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return element;
}

async function api(path, { method = 'GET', json, jsonText, png } = {}) {
  const headers = {};
  if (method !== 'GET') headers['x-visual-compare'] = '1';
  let body;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (jsonText !== undefined) {
    headers['content-type'] = 'application/json';
    body = jsonText;
  }
  if (png) {
    headers['content-type'] = 'image/png';
    body = png;
  }
  let response;
  try {
    response = await fetch(path, { method, headers, body });
  } catch {
    throw new Error('Cannot reach the app. Is "npm run ui" still running?');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error ?? `Request failed (${response.status})`), { status: response.status });
  }
  return data;
}

const image = (kind, id) => `/api/image?kind=${kind}&id=${encodeURIComponent(id)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const date = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

// Browser storage keeps the chosen settings; it may be unavailable.
const remember = (key, value) => {
  try {
    localStorage.setItem(`visual-compare.${key}`, value);
  } catch {}
};
function recall(key, fallback) {
  try {
    return localStorage.getItem(`visual-compare.${key}`) ?? fallback;
  } catch {
    return fallback;
  }
}

const AREAS = [
  ['content', 'Wording', 'Text on the page'],
  ['image', 'Images', 'Present, right picture, sharp, in shape and well sized'],
  ['typography', 'Fonts', 'Family, size, weight, line height, letter spacing'],
  ['color', 'Colours', 'Text, backgrounds and gradients'],
  ['effect', 'Shadows and effects', 'Drop and inner shadows, blurs'],
  ['border', 'Borders and corners', 'Border and corner radius'],
  ['spacing', 'Spacing', 'Distances, Figma gaps and padding'],
  ['alignment', 'Alignment', 'Position, layout direction and text alignment'],
  ['size', 'Size', 'Width and height of blocks and images'],
  ['interaction', 'Hover, active and animation', 'Links, buttons, accordions and arrows that your Figma data describes'],
  ['pixels', 'Visual match', 'Screenshot against your Figma image'],
];
const AREA_NAMES = Object.fromEntries(AREAS.map(([id, name]) => [id, name]));
const PRESETS = [
  ['all', 'Everything', AREAS.map(([id]) => id)],
  ['design', 'Design only', ['typography', 'color', 'effect', 'border', 'spacing', 'alignment', 'size', 'interaction', 'pixels']],
  ['content', 'Content only', ['content', 'image']],
];
const sameAreas = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
/** What the components of a page are checked for. */
const COMPONENT_PAGE_AREAS = ['typography', 'color', 'effect', 'border', 'interaction'];

function savedAreas() {
  const known = recall('areas', '').split(',').filter((id) => AREAS.some(([a]) => a === id));
  // Checks added later join a saved selection that was one of the broad choices.
  if (!recall('areas-version', '') && ['color', 'border', 'spacing'].every((id) => known.includes(id))) {
    for (const id of ['effect', 'interaction', 'health']) if (!known.includes(id)) known.push(id);
  }
  return known.length ? AREAS.map(([id]) => id).filter((id) => known.includes(id)) : AREAS.map(([id]) => id);
}

function savedViewports() {
  try {
    const list = JSON.parse(recall('viewports', '[]'));
    return Array.isArray(list) ? list.filter((v) => v && v.category && v.width && v.height) : [];
  } catch {
    return [];
  }
}

const savedTargets = () => recall('targets', '').split(',').filter((id) => id && id !== 'design');

const LEVELS = [
  ['standard', 'Standard', 'Allows small differences: 8px spacing, 4px size and position.'],
  ['strict', 'Strict', '3px spacing, 2px size. Wrong fonts and colours become must-fix.'],
];

/** For example "Design only · Standard". */
function scopeText({ areas, level, only }) {
  const preset = PRESETS.find(([, , list]) => sameAreas(list, areas));
  const what = preset ? preset[1] : areas.map((id) => AREA_NAMES[id]).filter(Boolean).join(', ');
  return `${what} · ${LEVELS.find(([id]) => id === level)[1]}${only ? ` · Only ${only.join(', ')}` : ''}`;
}

const state = {
  screen: 'pages',
  dialog: undefined, // 'import', or 'designs' for one page's pictures
  link: '',
  token: '',
  newToken: false,
  url: '', // the address typed for component checks
  busy: false,
  error: '',
  limited: '', // Figma's message when it refused because its API limit is used up; cleared when the import is reopened
  step: '', // progress of a running export
  export: undefined, // the export folder being worked on
  imported: false, // the import dialog shows what was just added
  reused: false,
  pageKey: undefined, // the page of that export
  frameId: undefined,
  run: undefined,
  suite: undefined,
  openWhenDone: false, // a single result opens by itself
  level: recall('level', 'standard') === 'strict' ? 'strict' : 'standard',
  areas: savedAreas(),
  hidePopups: recall('popups', 'hide') === 'hide',
  hide: recall('hide', ''),
  pictureMode: recall('picture-mode', 'image') === 'versus' ? 'versus' : 'image',
  priority: 'all',
  deviceMode: recall('devices', 'designs') === 'chosen' ? 'chosen' : 'designs',
  targets: savedTargets(),
  showBrowser: recall('windows', 'show') === 'show',
  clicks: recall('clicks', 'on') === 'on', // also click menus, tabs and the like
  clickAlso: recall('click-also', ''),
  storybook: recall('storybook', ''),
  source: ['storybook', 'pages'].includes(recall('source', 'site')) ? recall('source', 'site') : 'site', // where components are tested
  inFigma: undefined, // components found in the export
  componentView: undefined, // the viewport whose components are listed
  skipViewports: recall('skip-viewports', '').split(',').filter(Boolean), // viewports left out of component checks
  stories: undefined,
  rows: {}, // per frame: include, storyId, state, address, selector
  browsers: recall('browsers', 'Chrome').split(',').filter(Boolean),
  uploadNote: '',
  custom: savedViewports(), // screen sizes added by hand
  shotNote: '',
  addLinks: {}, // Figma links typed for each kind of device
  pageList: undefined, // every page of every export
  combined: [], // pages the app joined by itself when it started
  removed: undefined, // the page just removed, which can be brought back
  files: undefined, // the files of the page whose panel is open
  fileUndo: undefined, // the last change in the files panel, which can be undone
  viewing: undefined, // the file being read in the files panel
  picked: {}, // per listed page: include and address
  exports: undefined, // every export folder
  results: undefined,
  view: 'side',
  wipe: 50,
  zoom: 1,
};
let figmaConnected = false;
let figmaRemembered = false;
let canRemember = false;
let devices = { targets: [], sameWidth: 8 };
let watching = 0; // changes whenever an older result poll must stop

function set(changes) {
  const moved = changes.screen && changes.screen !== state.screen;
  const opened = changes.dialog && changes.dialog !== state.dialog;
  Object.assign(state, changes);
  render();
  if (moved) window.scrollTo(0, 0);
  if (opened) overlay.querySelector('h2')?.focus();
  else if (moved) app.querySelector('h1, h2')?.focus();
}

/** Opens one of the views of the side menu. */
function go(screen, extra = {}) {
  watching++;
  history.replaceState(null, '', screen === 'pages' ? location.pathname : `#${screen}`);
  set({ screen, dialog: undefined, error: '', shotNote: '', busy: false, run: undefined, suite: undefined, ...extra });
  if (screen === 'pages') refresh('pageList', '/api/pages');
  if (screen === 'results') refresh('results', '/api/results');
  if (screen === 'components') loadExports();
  if (screen === 'typography') refresh('typography', '/api/typography');
  if (screen === 'github') loadGithub();
  // What is stored changes outside this screen (exports, imports), so read it again each visit.
  if (screen === 'storage') refresh('storage', '/api/storage');
  else state.clearedNote = '';
}

/** Reads a list again and redraws; what is already shown stays until it arrives. */
async function refresh(name, address) {
  try {
    state[name] = await api(address);
  } catch (error) {
    state[name] ??= [];
    state.error = error.message;
  }
  render();
}

// ---------------------------------------------------------------- shared pieces

const heading = (text) => h('h2', { tabindex: -1 }, text);
/** The title of a view, with what can be done there. */
const pageHeader = (title, about, ...actions) =>
  h('header', { class: 'view-head' }, h('div', {}, heading(title), about && h('p', { class: 'muted' }, about)), h('div', { class: 'head-actions' }, zoomControls(), actions));

// Page zoom for readability, kept between visits. Scales the whole app, not just the text.
const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
let zoom = Number(recall('zoom', '1'));
if (!ZOOMS.includes(zoom)) zoom = 1;
function paintZoom() {
  document.documentElement.style.zoom = zoom === 1 ? '' : String(zoom);
  document.documentElement.style.setProperty('--zoom', String(zoom));
}
function applyZoom(next) {
  zoom = next;
  remember('zoom', String(zoom));
  paintZoom();
  render();
}
const stepZoom = (direction) => {
  const at = ZOOMS.indexOf(zoom);
  const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, at + direction))];
  if (next !== zoom) applyZoom(next);
};
paintZoom();
const zoomControls = () =>
  h(
    'div',
    { class: 'zoom', role: 'group', 'aria-label': 'Page size' },
    h('button', { type: 'button', class: 'btn', 'aria-label': 'Zoom out', title: 'Zoom out', disabled: zoom === ZOOMS[0], onclick: () => stepZoom(-1) }, 'A−'),
    h('button', { type: 'button', class: 'btn', 'aria-label': 'Reset zoom to 100%', title: 'Reset zoom', disabled: zoom === 1, onclick: () => applyZoom(1) }, `${Math.round(zoom * 100)}%`),
    h('button', { type: 'button', class: 'btn', 'aria-label': 'Zoom in', title: 'Zoom in', disabled: zoom === ZOOMS[ZOOMS.length - 1], onclick: () => stepZoom(1) }, 'A+'),
  );
const alert = (text) =>
  text &&
  (/Figma['’]s API limit/.test(text)
    ? limitMessage(text)
    : /no longer available\. Start a new comparison/.test(text)
      ? h('div', { class: 'alert', role: 'alert' }, h('p', {}, 'That result is gone: results are kept only until the app restarts.'), h('button', { type: 'button', class: 'btn primary', onclick: () => go('pages') }, 'Start a new comparison'))
      : h('p', { class: 'alert', role: 'alert' }, text));

/** Figma's limit is not a fault of the app: every screen says so calmly, with what to do instead. */
function limitMessage(text) {
  const wait = text.match(/resets in about ([^.]+)\./)?.[1];
  return h(
    'div',
    { class: 'callout', role: 'status' },
    h('b', {}, `Figma links are paused${wait ? ` for about ${wait}` : ''}`),
    h('p', { class: 'small' }, 'Your Figma seat has used its requests. Nothing is broken. Use the Figma plugin file meanwhile: it has exact values and no limit.'),
  );
}

/** The frames that came from Figma, without screenshots added for other screen sizes. */
const figmaFrames = (exported = state.export) => exported?.frames.filter((f) => !f.picture) ?? [];
const currentFrame = () => state.export?.frames.find((f) => f.id === state.frameId);

const frameLabel = (f) => (f.page ? `${f.page} / ${f.name}` : f.name);

/** A device's name inside a sentence. */
const inWords = (name) => name.replace('Tablet / iPad', 'tablet or iPad').replace(/^(Desktop|Mobile)$/, (word) => word.toLowerCase());
const DEVICES = [
  ['desktop', 'Desktop', 'Wider than 1200px. Used for desktop browsers.', 'desktop'],
  ['tablet', 'Tablet / iPad', '601 to 1200px. Used for iPads and Android tablets.', 'tablet'],
  ['mobile', 'Mobile', 'Up to 600px. Used for iPhones and Android phones.', 'phone'],
];

const currentPage = (exported = state.export) => exported.pages.find((p) => p.key === state.pageKey) ?? exported.pages[0];
/** The designs of one page. */
const pageFrames = (page = currentPage(), exported = state.export) => exported.frames.filter((f) => page.frames.includes(f.id));

/** The frame the design-size check uses: the page's widest with a picture. */
function mainFrame(frames) {
  const order = (f) => [f.picture ? 1 : 0, f.design ? 0 : 1, -f.width];
  return [...frames].sort((a, b) => order(a).map((v, i) => v - order(b)[i]).find(Boolean) ?? 0)[0];
}

/**
 * Uses an export folder: the page holding the linked frame, else the page already
 * chosen, else the first with a picture.
 */
function chosen(exported, preferred = state.frameId) {
  const holds = (id) => exported.pages.find((p) => p.frames.includes(id));
  const same = state.export?.id === exported.id ? exported.pages.find((p) => p.key === state.pageKey) : undefined;
  const page = holds(preferred) ?? same ?? holds(exported.frames.find((f) => f.design)?.id) ?? exported.pages[0];
  const frames = pageFrames(page, exported);
  const frame = frames.find((f) => f.id === preferred && !f.picture) ?? mainFrame(frames);
  const moved = state.export?.id !== exported.id || state.pageKey !== page.key;
  return { export: exported, pageKey: page.key, frameId: frame?.id, url: moved ? page.url : state.url || page.url };
}

// ---------------------------------------------------------------- import from Figma

/** Runs one request, ignoring its answer if the user has moved on. */
async function load(work) {
  if (state.busy) return;
  const mine = state;
  set({ busy: true, error: '', limited: '' });
  try {
    const changes = await work(mine);
    if (mine === state) set({ ...changes, busy: false, step: '' });
  } catch (error) {
    if (mine === state) {
      const limited = error.status === 429 && /limit/i.test(error.message);
      set({ error: limited ? '' : error.message, limited: limited ? error.message : '', busy: false, step: '' });
    }
  }
}

/** Waits for a background export, showing what it is doing. */
async function finished(jobId, mine) {
  while (mine === state) {
    const job = await api(`/api/export/job?id=${encodeURIComponent(jobId)}`);
    if (job.status === 'done') return job.export;
    if (job.status === 'error') throw Object.assign(new Error(job.error), { status: job.code });
    mine.step = job.step;
    const label = document.querySelector('#step');
    if (label) label.textContent = `${job.step}…`;
    await new Promise((done) => setTimeout(done, 500));
  }
}

function exportFromFigma(event, refresh = false) {
  event?.preventDefault();
  load(async (mine) => {
    const sendToken = !figmaConnected || state.newToken;
    mine.imported = false;
    mine.step = 'Starting the export';
    render();
    const started = await api('/api/export', {
      method: 'POST',
      json: { link: state.link, token: sendToken ? state.token || undefined : undefined, refresh },
    });
    if (!started.jobId) return imported(started.export, { reused: true }, started.frameId);
    const exported = await finished(started.jobId, mine);
    if (!exported) return {};
    figmaConnected = true;
    return imported(exported, { reused: false, token: '', newToken: false });
  });
}

/** Makes an element accept files dragged from the computer. The innermost one wins. */
const dropTarget = (take) => ({
  ondragover: (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.classList.add('over');
  },
  ondragleave: (event) => {
    // Moving onto something inside is not leaving.
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.classList.remove('over');
  },
  ondrop: (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.classList.remove('over');
    const files = [...event.dataTransfer.files];
    // A picture dragged out of a web page or out of Figma is a link, not a file.
    if (!files.length) return set({ error: 'That was not a file. Save the picture to your computer, then drag the PNG file here.' });
    take(files);
  },
});

function dropZone(label, accept, title, help, handle, multiple = false) {
  const give = (files) => handle(multiple ? [...files] : files[0]);
  return h(
    'label',
    { class: 'drop', ...dropTarget(give) },
    h('input', { type: 'file', accept, multiple, 'aria-label': label, onchange: (e) => give(e.target.files) }),
    h('strong', {}, state.busy ? 'Reading the file…' : title),
    help && h('span', { class: 'muted small' }, help),
  );
}

/** In place of an error: the link is not tried while Figma's limit is known to be used up. */
function limitNote(message) {
  return h(
    'div',
    { class: 'callout' },
    h('b', {}, 'Importing from files (no Figma API needed)'),
    h('p', { class: 'small' }, message.split('. Use a Figma export file')[0] + '.'),
    h('button', { type: 'button', class: 'btn', onclick: () => set({ limited: '' }) }, 'Try the link anyway'),
  );
}

function figmaForm() {
  const askToken = !figmaConnected || state.newToken;
  return h(
    'form',
    { class: 'stack', novalidate: true, onsubmit: exportFromFigma },
    h(
      'label',
      { class: 'field' },
      'Figma link',
      h('input', {
        type: 'url',
        value: state.link,
        placeholder: 'https://www.figma.com/design/…',
        oninput: (e) => (state.link = e.target.value),
      }),
      h(
        'small',
        {},
        'A whole file (its address in the browser, or https://api.figma.com/v1/files/KEY), or one page or frame (right-click → Copy link to selection).',
      ),
    ),
    askToken
      ? h(
          'label',
          { class: 'field' },
          'Figma access token',
          h('input', {
            type: 'password',
            value: state.token,
            autocomplete: 'off',
            spellcheck: 'false',
            oninput: (e) => (state.token = e.target.value),
          }),
          h(
            'small',
            {},
            'In Figma: Settings → Security → Personal access tokens, with read access to file content. It stays on this computer and is forgotten when the app stops.',
          ),
        )
      : h(
          'div',
          { class: 'connected' },
          h('span', {}, '✓ Figma token saved for this session'),
          h(
            'button',
            {
              type: 'button',
              class: 'link',
              onclick: async () => {
                try {
                  await api('/api/figma/token', { method: 'DELETE' });
                  figmaConnected = false;
                  set({ newToken: false, error: '' });
                } catch (error) {
                  set({ error: error.message });
                }
              },
            },
            'Use a different token',
          ),
        ),
    h('button', { class: 'btn primary', type: 'submit', disabled: state.busy }, 'Export JSON and image'),
  );
}

function importFile(file) {
  if (!file) return;
  if (!/\.json$/i.test(file.name)) return set({ error: 'Choose a .json file' });
  if (file.size > 150_000_000) return set({ error: 'The file is too large (150 MB at most)' });
  load(async () => {
    // The link says which file, and which layer of it, a saved reply is for.
    const link = state.link?.trim() ? `?link=${encodeURIComponent(state.link.trim())}` : '';
    const exported = await api(`/api/export/file${link}`, { method: 'POST', jsonText: await file.text() });
    return imported(exported, { reused: false });
  });
}

/** Shows what an import added, and brings the page list up to date. */
async function imported(exported, extra, frameId) {
  return { ...chosen(exported, exported.added ?? frameId), ...extra, imported: true, pageList: await api('/api/pages') };
}

/** The way that has no limit: drop the file from the Figma helper; the steps to get it fold away. */
const pluginHelp = () => [
  dropZone('Plugin export file', '.json,application/json', 'Drop the Figma JSON file here, or click to choose', 'One file per page or the whole file. Each frame is placed on its page by name, and by width as Desktop, Tablet or Mobile.', importFile),
  h(
    'details',
    { class: 'help' },
    h('summary', {}, 'How to get the JSON file from Figma'),
    h(
      'ol',
      { class: 'small process' },
      h('li', {}, h('b', {}, 'Once: '), h('a', { class: 'btn', href: '/api/plugin.zip', download: '' }, 'Download the plugin'), ' and unzip it. In the Figma desktop app: Plugins → Development → Import plugin from manifest → choose manifest.json from the unzipped folder.'),
      h('li', {}, 'Open your design → Plugins → Development → Visual Compare Export → “Export every page of this file”.'),
      h('li', {}, 'Download each file it shows, then drop it above.'),
    ),
    h('p', { class: 'small muted' }, 'No Development menu? Your Figma seat may not allow it: ask someone who can edit the file to do these steps and send you the files.'),
  ),
];

function exportSummary() {
  const exported = state.export;
  return [
    state.reused &&
      h(
        'div',
        { class: 'connected' },
        h('span', {}, `Already exported on ${date(exported.exportedAt)}. Figma was not contacted.`),
        h('button', { type: 'button', class: 'link', onclick: () => exportFromFigma(undefined, true) }, 'Export again'),
      ),
    exported.joined &&
      h('p', { class: 'summary', role: 'status' }, `Added to your page “${exported.joined}”. Its designs and their JSON are now together in one folder.`),
    h(
      'div',
      { class: 'folder stack tight' },
      h('h3', {}, `Folder “${exported.id}”`),
      h('code', {}, exported.folder),
      h(
        'ul',
        { class: 'frames' },
        figmaFrames(exported).map((f) =>
          h(
            'li',
            {},
            h('strong', {}, frameLabel(f)),
            h(
              'span',
              { class: 'small muted' },
              `${f.width} × ${f.height} · ${plural(f.counts.texts, 'text')}, ${f.counts.boxes} styled ${f.counts.boxes === 1 ? 'box' : 'boxes'}, ${plural(f.counts.images, 'image')}, ${plural(f.counts.layers, 'layer')}`,
            ),
            f.fonts.length > 0 && h('span', { class: 'small muted' }, `Fonts: ${f.fonts.join(', ')}`),
            f.colors.length > 0 &&
              h(
                'ul',
                { class: 'swatches', 'aria-label': 'Colours' },
                f.colors.map((c) => h('li', { title: c, 'aria-label': c, style: { background: c.split(' ')[0] } })),
              ),
          ),
        ),
      ),
      h(
        'details',
        { class: 'help' },
        h('summary', {}, `${plural(exported.files.length, 'file')} in this folder`),
        h('ul', { class: 'files' }, exported.files.map((file) => h('li', {}, file))),
      ),
      exported.warnings.map((w) => h('p', { class: 'warning small' }, w)),
      h(
        'div',
        { class: 'links' },
        h('a', { class: 'link', href: `/api/export/zip?id=${encodeURIComponent(exported.id)}`, download: '' }, 'Download ZIP'),
        h('button', { type: 'button', class: 'link', onclick: () => set({ imported: false, link: '', error: '' }) }, 'Import another link'),
      ),
    ),
  ];
}

/** Straight from an import to its check: the site address, then Validate. */
function validateForm() {
  const page = state.pageList?.find((p) => p.exportId === state.export.id && p.key === state.pageKey);
  if (!page || !usable(page)) return h('p', { class: 'warning small' }, 'Add the design image first, then the page can be validated.');
  const pick = pickOf(page);
  return h(
    'form',
    {
      class: 'stack tight',
      novalidate: true,
      onsubmit: (event) => {
        event.preventDefault();
        if (!pick.url?.trim()) return set({ error: 'Enter the site address' });
        state.dialog = undefined;
        runPages([page]);
      },
    },
    h('label', { class: 'field' }, 'Site URL to validate', h('input', { type: 'url', placeholder: 'https://…', value: pick.url ?? '', oninput: (e) => (pick.url = e.target.value) })),
    h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, 'Validate site'),
  );
}

function importBody() {
  const running = state.busy && state.step;
  if (running) {
    return h('div', { class: 'waiting' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', { id: 'step', class: 'muted', role: 'status' }, `${state.step}…`));
  }
  if (state.imported) {
    return [
      exportSummary(),
      validateForm(),
      alert(state.error),
      h(
        'div',
        { class: 'actions end' },
        h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Done'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => set({ dialog: 'designs', error: '', shotNote: '' }) }, 'Add the design images'),
      ),
    ];
  }
  // The file from the Figma helper comes first: it has no limit. A link asks Figma's API, which has one.
  const byFile = h('details', { class: 'help', open: Boolean(state.limited) }, h('summary', {}, 'Or upload the plugin JSON file (no API limit)'), pluginHelp());
  return [state.limited && limitNote(state.limited), alert(state.error), !state.limited && figmaForm(), byFile];
}

// ---------------------------------------------------------------- the designs of a page

const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The frame a picture's file name means, if exactly one fits. */
function frameForFile(name, frames) {
  const wanted = plain(name.replace(/(@[\d.]+x)?\.png$/i, ''));
  for (const parts of [Infinity, 2, 1]) {
    const found = frames.filter((f) => plain(f.name.split('/').slice(-parts).join('')) === wanted);
    if (found.length === 1) return found[0];
  }
}

const sendPicture = (id, frameId, file) =>
  api(`/api/design?export=${encodeURIComponent(id)}&frame=${encodeURIComponent(frameId)}`, { method: 'PUT', png: file });

const checkPicture = (file) =>
  !/\.png$/i.test(file.name) && file.type !== 'image/png'
    ? 'Choose PNG images'
    : file.size > 40_000_000 && 'Each PNG must be smaller than 40 MB';

/** A component library: many small frames, whose pictures are matched by file name. */
const isLibrary = (exported = state.export) => exported.frames.every((f) => f.name.includes('/') && !f.picture);

/** After designs change: the open export and the page list. */
const changed = async (exported, extra = {}) => ({ ...chosen(exported, state.frameId), ...extra, pageList: await api('/api/pages') });

/** One picture goes to the chosen frame; several are matched to frames by name. */
function uploadImages(files) {
  if (!files.length) return;
  const problem = files.map(checkPicture).find(Boolean);
  if (problem) return set({ error: problem });
  const { id } = state.export;
  const frames = figmaFrames();
  const chosenId = state.frameId;
  load(async () => {
    if (files.length === 1) {
      const meant = frames.length > 1 ? frameForFile(files[0].name, frames) : undefined;
      const frameId = meant?.id ?? chosenId;
      const exported = await sendPicture(id, frameId, files[0]);
      return { ...(await changed(exported)), ...chosen(exported, frameId), uploadNote: '' };
    }
    let exported = state.export;
    let last = chosenId;
    const failed = [];
    for (const file of files) {
      const frame = frameForFile(file.name, frames);
      if (!frame) failed.push(`${file.name} (no frame has that name)`);
      else {
        try {
          exported = await sendPicture(id, frame.id, file);
          last = frame.id;
        } catch (error) {
          failed.push(`${file.name} (${error.message})`);
        }
      }
    }
    const added = files.length - failed.length;
    return {
      ...(await changed(exported)),
      ...chosen(exported, last),
      uploadNote: `Added ${plural(added, 'picture')}.${failed.length ? ` Not added: ${failed.slice(0, 8).join('; ')}` : ''}`,
    };
  });
}

/** The picture of one Figma frame. */
function uploadToFrame(frame, file) {
  if (!file) return;
  const problem = checkPicture(file);
  if (problem) return set({ error: problem });
  load(async () => changed(await sendPicture(state.export.id, frame.id, file), { shotNote: `Image added for “${frame.name}”.` }));
}

const extraAddress = (extra) =>
  `/api/design/extra?export=${encodeURIComponent(state.export.id)}&page=${encodeURIComponent(currentPage().key)}&${new URLSearchParams(extra)}`;

/**
 * Pictures given to one kind of device. Each goes to a Figma frame still waiting
 * for its image, if there is one; otherwise it is a screenshot for the device.
 */
function addPictures(device, name, files) {
  const problem = files.map(checkPicture).find(Boolean);
  if (problem) return set({ error: problem });
  load(async () => {
    let exported = state.export;
    const done = [];
    const failed = [];
    for (const file of files) {
      const page = currentPage(exported);
      const waiting = pageFrames(page, exported).find((f) => f.device === device && !f.picture && !f.design);
      try {
        if (waiting) {
          exported = await sendPicture(exported.id, waiting.id, file);
          done.push(`Image added for “${waiting.name}”.`);
        } else {
          const added = await api(extraAddress({ device, name: file.name }), { method: 'PUT', png: file });
          exported = added.export;
          const frame = exported.frames.find((f) => f.id === added.frameId);
          done.push(
            frame?.picture
              ? `Added as the ${name} design, for a ${added.width}px wide screen.`
              : `Saved as the image of the Figma frame “${frame.name}”, so there is no duplicate.`,
          );
        }
      } catch (error) {
        failed.push(files.length > 1 ? `${file.name}: ${error.message}` : error.message);
      }
    }
    if (!done.length) throw new Error(failed.join(' '));
    return changed(exported, { shotNote: done.join(' '), error: failed.join(' ') });
  });
}

/** Clears a frame's picture, or removes a design that was added by hand. */
function removeDesigns(frames, route = 'design', note = '') {
  load(async () => {
    let exported = state.export;
    for (const frame of frames) {
      exported = await api(`/api/${route}?export=${encodeURIComponent(exported.id)}&frame=${encodeURIComponent(frame.id)}`, { method: 'DELETE' });
    }
    return changed(exported, { shotNote: note, uploadNote: '' });
  });
}

/** Adds one more Figma frame to this page, so it gets a full comparison. */
function addFromFigma(event, device) {
  event.preventDefault();
  load(async (mine) => {
    const sendToken = !figmaConnected || state.newToken;
    const into = state.export.id;
    const started = await api('/api/export', {
      method: 'POST',
      json: { link: state.addLinks[device] ?? '', token: sendToken ? state.token || undefined : undefined, into, page: currentPage().key },
    });
    let exported = started.export;
    if (started.jobId) {
      mine.shotNote = 'Reading the frame from Figma…';
      render();
      exported = await finished(started.jobId, mine);
      if (!exported) return {};
      figmaConnected = true;
    }
    delete state.addLinks[device];
    return changed(exported, { token: '', shotNote: 'Figma frame added. Now add its image.' });
  });
}

/** A button that opens the file chooser. */
const pickFile = (text, label, handle, tone = '') =>
  h(
    'label',
    { class: `btn pick ${tone}` },
    text,
    h('input', { type: 'file', accept: 'image/png', 'aria-label': label, disabled: state.busy, onchange: (e) => handle(e.target.files[0]) }),
  );

function designEntry(frame, name) {
  const { design } = frame;
  const source = design &&
    `/api/export/image?id=${encodeURIComponent(state.export.id)}&frame=${encodeURIComponent(frame.id)}&v=${encodeURIComponent(design.uploadedAt)}`;
  const take = (file) => file && (frame.picture ? addPictures(frame.device, inWords(name), [file]) : uploadToFrame(frame, file));
  return h(
    'li',
    // A picture dropped on a design is meant for that design.
    { class: 'design', ...dropTarget((files) => (files.length > 1 ? addPictures(frame.device, inWords(name), files) : take(files[0]))) },
    h('div', { class: 'thumb' }, design ? h('img', { src: source, alt: `${name} design: ${frame.name}` }) : h('span', { class: 'muted small' }, 'No image')),
    h(
      'div',
      { class: 'about-design' },
      h('strong', {}, frame.name),
      h(
        'span',
        { class: 'small muted' },
        frame.picture ? `Screenshot · ${frame.width}px wide screen` : `Figma frame · ${frame.width} × ${frame.height}${frame.added ? ' · added by link' : ''}`,
      ),
      h(
        'span',
        {},
        h(
          'span',
          { class: `tag ${!design ? 'should' : frame.picture ? 'minor' : 'match'}` },
          !design ? 'Image needed' : frame.picture ? 'Picture check only' : 'Full check',
        ),
      ),
      !design && h('span', { class: 'small muted' }, `In Figma, select “${frame.name}” → Export → PNG, 1x or 2x.`),
      design && h('span', { class: 'small muted' }, `${design.width} × ${design.height} pixels, ${design.scale}x · added ${date(design.uploadedAt)}`),
      design?.note && h('span', { class: 'warning small' }, design.note),
      h(
        'span',
        { class: 'entry-actions' },
        !frame.picture && pickFile(design ? 'Replace image' : 'Add image', `Design image for ${frame.name}`, take, design ? '' : 'primary'),
        design && h('button', { type: 'button', class: 'btn', disabled: state.busy, onclick: () => removeDesigns([frame]) }, frame.picture ? 'Remove' : 'Clear image'),
        frame.added && h('button', { type: 'button', class: 'link', onclick: () => removeDesigns([frame], 'design/extra') }, 'Remove frame'),
      ),
    ),
  );
}

/** The designs of one page for one kind of device. */
function deviceSlot([device, name, about, symbol]) {
  const frames = pageFrames().filter((f) => f.device === device);
  const ready = frames.filter((f) => f.design);
  const [tone, status] = !frames.length
    ? ['minor', 'Not added']
    : !ready.length
      ? ['should', 'Image needed']
      : ready.some((f) => !f.picture) ? ['match', 'Full check'] : ['match', 'Picture check'];
  const askToken = !figmaConnected || state.newToken;
  return h(
    'section',
    {
      class: `slot ${frames.length ? 'filled' : ''}`,
      'aria-label': `${name} design`,
      ...dropTarget((files) => addPictures(device, inWords(name), files)),
    },
    h(
      'div',
      { class: 'slot-head' },
      icon(symbol),
      h('div', {}, h('h3', {}, name), h('p', { class: 'small muted' }, about)),
      h('span', { class: `tag ${tone}` }, status),
    ),
    frames.length > 0 && h('ul', {}, frames.map((frame) => designEntry(frame, name))),
    !frames.length &&
      dropZone(
        `${name} screenshot`,
        'image/png',
        `Drop the ${inWords(name)} PNG here, or click to choose`,
        'A picture alone is only compared visually. Import the Figma data to check fonts, colours, layout and hover.',
        (files) => files.length && addPictures(device, inWords(name), files),
        true,
      ),
    !frames.some((f) => !f.picture) &&
      h(
        'details',
        { class: 'help', open: Boolean(state.addLinks[device]) },
        h('summary', {}, `Add the ${inWords(name)} frame from Figma (full check)`),
        h(
          'form',
          { class: 'add-link', novalidate: true, onsubmit: (event) => addFromFigma(event, device) },
          h('input', {
            type: 'url',
            'aria-label': `Figma link for ${name}`,
            placeholder: 'Link to the frame (right-click → Copy link)',
            value: state.addLinks[device] ?? '',
            oninput: (e) => (state.addLinks[device] = e.target.value),
          }),
          askToken &&
            h('input', { type: 'password', 'aria-label': `Figma token for ${name}`, placeholder: 'Figma access token', value: state.token, oninput: (e) => (state.token = e.target.value) }),
          h('button', { type: 'submit', class: 'btn', disabled: state.busy }, 'Add frame'),
        ),
      ),
    frames.length > 0 &&
      h('div', { class: 'more' }, pickFile('+ Screenshot of another size', `Another ${inWords(name)} screenshot`, (file) => file && addPictures(device, inWords(name), [file]), 'quiet')),
  );
}

function pageDesigns() {
  const withImage = pageFrames().filter((f) => f.design);
  return [
    h('p', { class: 'muted' }, 'Add one design for each device. The site is then checked on each device against its own design.'),
    DEVICES.map(deviceSlot),
    moveToPage(),
    withImage.length > 0 &&
      h(
        'button',
        {
          type: 'button',
          class: 'link clear-all',
          disabled: state.busy,
          onclick: () => {
            if (confirm(`Clear all ${withImage.length} design images of “${currentPage().name}”?`)) removeDesigns(withImage, 'design', 'All images cleared.');
          },
        },
        'Clear all images of this page',
      ),
  ];
}

function libraryDesigns() {
  const frames = figmaFrames();
  const frame = currentFrame();
  const { design } = frame;
  const source = design &&
    `/api/export/image?id=${encodeURIComponent(state.export.id)}&frame=${encodeURIComponent(frame.id)}&v=${encodeURIComponent(design.uploadedAt)}`;
  const withImage = frames.filter((f) => f.design);
  return [
    frames.length > 1 &&
      h(
        'label',
        { class: 'field' },
        'Frame to check',
        h(
          'select',
          { disabled: state.busy, onchange: (e) => set({ ...chosen(state.export, e.target.value), error: '' }) },
          frames.map((f) => h('option', { value: f.id, selected: f.id === frame.id }, `${f.design ? '✓ ' : ''}${frameLabel(f)}`)),
        ),
      ),
    h(
      'div',
      { class: 'summary' },
      h('strong', {}, 'Download it from Figma'),
      h('p', { class: 'muted' }, `Select “${frame.name}” (${frame.width} × ${frame.height}) → Export → PNG, 1x or 2x → Export.`),
    ),
    design &&
      h(
        'div',
        { class: 'preview' },
        h('div', { class: 'thumb' }, h('img', { src: source, alt: 'Your design image' })),
        h(
          'div',
          {},
          h('h3', {}, 'Design image added'),
          h('p', { class: 'muted' }, `${design.width} × ${design.height} pixels, ${design.scale}x`),
          h('p', { class: 'small muted' }, `Added ${date(design.uploadedAt)}. Saved as design.png in the folder.`),
          design.note && h('p', { class: 'warning small' }, design.note),
          h('button', { type: 'button', class: 'btn', onclick: () => removeDesigns([frame]) }, 'Clear image'),
        ),
      ),
    dropZone(
      'Design image',
      'image/png',
      design ? 'Drop a new PNG here to replace it' : 'Drop the PNG here, or click to choose',
      frames.length > 1 ? 'Choose several at once to fill many frames: they are matched by file name.' : '',
      uploadImages,
      true,
    ),
    frames.length > 1 && h('p', { class: 'summary' }, `${withImage.length} of ${frames.length} frames have a picture. ${state.uploadNote}`),
    withImage.length > 1 &&
      h(
        'button',
        {
          type: 'button',
          class: 'link clear-all',
          onclick: () => confirm(`Clear all ${withImage.length} design images?`) && removeDesigns(withImage),
        },
        'Clear all images',
      ),
  ];
}

// ---------------------------------------------------------------- side menu and panels

// Components is left out on purpose; its screen still opens at #components.
const MENU = [['pages', 'Pages'], ['github', 'GitHub pull requests'], ['picture', 'Picture check'], ['results', 'Results']];
const SETUP = [['figma', 'Figma connection'], ['typography', 'Typography guide'], ['devices', 'Devices'], ['settings', 'Check settings'], ['storage', 'Stored data']];

function menu() {
  const here = ['result', 'suite'].includes(state.screen) ? 'results' : state.screen;
  const item = ([id, label]) =>
    h(
      'button',
      { type: 'button', 'aria-current': here === id && 'page', onclick: () => go(id) },
      label,
      id === 'pages' && state.pageList?.length > 0 && h('b', { 'aria-hidden': 'true' }, String(state.pageList.length)),
    );
  return [MENU.map(item), h('h6', {}, 'Setup'), SETUP.map(item)];
}

const openImport = () => set({ dialog: 'import', imported: false, link: '', error: '', limited: '' });

function closeDialog() {
  if (state.dialog === 'component') return set({ dialog: undefined, componentOpen: undefined });
  state.inFigma = undefined; // designs may have changed
  // A design imported during the pull request flow is the one to compare with.
  if (state.screen === 'github' && state.pull) loadDesigns(state.imported ? state.export?.id : undefined);
  set({ dialog: undefined, imported: false, error: '', shotNote: '' });
  if (state.screen === 'components') loadExports();
}

const filesAddress = () => `/api/export/files?id=${encodeURIComponent(state.export.id)}&page=${encodeURIComponent(currentPage().key)}`;
const openFiles = (page) =>
  onPage(page, () => load(async () => ({ files: await api(filesAddress()), dialog: 'files', viewing: undefined, fileUndo: undefined, shotNote: '' })));

const fileAddress = (file) => `/api/export/file?id=${encodeURIComponent(state.export.id)}&path=${encodeURIComponent(file.path)}`;
/** Large files are shown from the start; the whole file can be downloaded. */
const SHOWN = 200_000;

/** Reads a file into the panel itself. */
function viewFile(file) {
  load(async () => {
    if (file.name.endsWith('.png')) return { viewing: { file } };
    const response = await fetch(fileAddress(file));
    if (!response.ok) throw new Error('That file could not be read');
    return { viewing: { file, text: await response.text() }, shotNote: '' };
  });
}

function fileViewer() {
  const { file, text } = state.viewing;
  return [
    h(
      'div',
      { class: 'entry-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => set({ viewing: undefined, shotNote: '' }) }, '← All files'),
      h('a', { class: 'btn', href: fileAddress(file), download: file.name }, 'Download'),
      text !== undefined &&
        h(
          'button',
          { type: 'button', class: 'btn', onclick: () => navigator.clipboard.writeText(text).then(() => set({ shotNote: 'Copied the whole file.' }), () => {}) },
          'Copy',
        ),
    ),
    h('div', { class: 'stack tight' }, h('h3', {}, file.name), h('p', { class: 'small muted' }, `${file.path} · ${fileSize(file.size)}`)),
    text === undefined
      ? h('img', { class: 'file-picture', src: fileAddress(file), alt: file.name })
      : h('pre', { class: 'json-view', tabindex: 0, 'aria-label': `Contents of ${file.name}` }, text.slice(0, SHOWN)),
    text?.length > SHOWN && h('p', { class: 'warning small' }, 'Only the beginning is shown. Download the file to see all of it.'),
  ];
}

const showFolder = (frameId) =>
  load(async () => {
    await api('/api/export/reveal', { method: 'POST', json: { exportId: state.export.id, page: currentPage().key, frameId } });
    return { shotNote: 'The folder was opened on your computer.' };
  });

/** After files change: the export, its page list and the panel. */
async function filesChanged(extra = {}) {
  const exported = await api(`/api/export?id=${encodeURIComponent(state.export.id)}`).catch(() => undefined);
  const pageList = await api('/api/pages');
  state.inFigma = undefined;
  // The whole export, or this page of it, may be gone.
  if (!exported?.pages.some((p) => p.key === state.pageKey)) return { ...extra, pageList, files: { designs: [], shared: [] } };
  state.export = exported;
  return { ...extra, pageList, files: await api(filesAddress()) };
}

function deleteDesign(design) {
  if (!confirm(`Delete the ${design.device} design “${design.name}”, with its JSON and image?\nYou can undo this.`)) return;
  load(async () => {
    const { removed } = await api(`/api/export/design?id=${encodeURIComponent(state.export.id)}&frame=${encodeURIComponent(design.frameId)}`, { method: 'DELETE' });
    return filesChanged({ fileUndo: removed, shotNote: `Deleted “${design.name}”.` });
  });
}

function replaceLayers(design, file) {
  if (!file) return;
  load(async () => {
    const { removed } = await api(`/api/export/layers?id=${encodeURIComponent(state.export.id)}&frame=${encodeURIComponent(design.frameId)}`, {
      method: 'PUT',
      jsonText: await file.text(),
    });
    return filesChanged({ fileUndo: removed, shotNote: `Updated the JSON of “${design.name}” from your file.` });
  });
}

function updateFromFigma(design) {
  load(async (mine) => {
    const sendToken = !figmaConnected || state.newToken;
    const started = await api('/api/export/update', {
      method: 'POST',
      json: { exportId: state.export.id, frameId: design.frameId, token: sendToken ? state.token || undefined : undefined },
    });
    if (started.jobId) await finished(started.jobId, mine);
    figmaConnected = true;
    return filesChanged({ token: '', fileUndo: undefined, shotNote: `“${design.name}” was updated from Figma. Its image was kept.` });
  });
}

function resetApprovals() {
  if (!confirm('Forget every approved state and animation of this page?\nYou can undo this.')) return;
  load(async () => {
    const { removed } = await api(`/api/states?export=${encodeURIComponent(state.export.id)}&page=${encodeURIComponent(currentPage().key)}`, { method: 'DELETE' });
    return filesChanged({ fileUndo: removed, shotNote: 'Approved states forgotten.' });
  });
}

function undoFiles() {
  load(async () => {
    await api('/api/pages/restore', { method: 'POST', json: { removed: state.fileUndo } });
    // The page may only now exist again.
    state.export = await api(`/api/export?id=${encodeURIComponent(state.fileUndo.slice(state.fileUndo.indexOf(' ') + 1))}`);
    if (!state.export.pages.some((p) => p.key === state.pageKey)) state.pageKey = state.export.pages[0].key;
    return filesChanged({ fileUndo: undefined, shotNote: 'Brought back.' });
  });
}

const fileSize = (bytes) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

function fileTable(files) {
  return h(
    'table',
    { class: 'file-table' },
    h(
      'tbody',
      {},
      files.map((file) =>
        h(
          'tr',
          {},
          h(
            'td',
            {},
            h('button', { type: 'button', class: 'link', 'aria-label': `View ${file.path}`, onclick: () => viewFile(file) }, file.name),
            h('span', { class: 'muted file-about' }, FILE_ABOUT[file.name] ?? ''),
          ),
          h('td', { class: 'muted' }, fileSize(file.size)),
          h(
            'td',
            {},
            h('button', { type: 'button', class: 'btn', 'aria-label': `Open ${file.path}`, onclick: () => viewFile(file) }, 'View'),
            h('a', { class: 'link', href: fileAddress(file), download: file.name, 'aria-label': `Download ${file.path}` }, 'Download'),
          ),
        ),
      ),
    ),
  );
}

const copyPath = (text, frameId) =>
  h(
    'div',
    { class: 'path-line' },
    h('code', {}, text),
    h('button', { type: 'button', class: 'btn', onclick: () => showFolder(frameId) }, 'Open folder'),
    h('button', { type: 'button', class: 'btn', onclick: () => navigator.clipboard.writeText(text).then(() => set({ shotNote: 'Folder path copied.' }), () => {}) }, 'Copy path'),
  );

/** In numbers: what the design uses, and what was ignored. */
function extractionSummary(extracted) {
  if (!extracted) return;
  const { used, notUsed } = extracted;
  const line = (title, tone, items) =>
    h(
      'p',
      { class: 'extracted' },
      h('span', { class: `tag ${tone}` }, title),
      items.some(([n]) => n) ? items.filter(([n]) => n).map(([n, what]) => h('span', {}, `${n} ${what}`)) : h('span', {}, 'Nothing'),
    );
  return h(
    'div',
    { class: 'stack tight' },
    line('Used', 'match', [
      [used.layersUsed, 'layers'], [used.colors, 'colours'], [used.gradients, 'gradients'], [used.textStyles, 'text styles'],
      [used.effects, 'effects'], [used.components, 'component variants'], [used.images, 'images'],
    ]),
    line('Not used, ignored', 'minor', [
      [notUsed.layers, 'hidden or off-frame layers'], [notUsed.paints, 'switched-off fills or strokes'], [notUsed.effects, 'switched-off effects'],
      [notUsed.namedStyles, 'unused named styles'],
    ]),
  );
}

/** What each file holds, in a few words. */
const FILE_ABOUT = {
  'coverage.json': 'What was exported and what was left out', 'library.json': 'Every named style, component and component set', 'page.json': 'One page: its frames, styles, components, fonts, colours', 'file.json': 'Figma’s reply as received (the same as curl gives)', 'design.json': 'Everything the design uses', 'not-used.json': 'Ignored, with the reason', 'layers.json': 'Raw Figma data; the checks read this',
  'content.json': 'Text', 'styles.json': 'Fonts, colours, styles', 'images.json': 'Images', 'layout.json': 'Positions and sizes',
  'components.json': 'Components', 'variants.json': 'Other component states', 'design.png': 'Design picture',
  'index.json': 'About the export', 'viewports.json': 'Files for each device', 'states.json': 'Your approvals',
};

/** Where a page's JSON is kept, with ways to look at it, change it and delete it. */
function filesBody() {
  const { files } = state;
  if (state.viewing) return fileViewer();
  if (!files.designs.length) return h('p', { class: 'muted' }, 'This page no longer has any files.');
  const askToken = (!figmaConnected || state.newToken) && files.designs.some((d) => d.fromFigma);
  return [
    h(
      'div',
      { class: 'stack tight' },
      h('h3', {}, 'Page folder'),
      copyPath(files.folder),
      fileTable(files.shared),
      files.shared.some((f) => f.name === 'states.json') &&
        h('button', { type: 'button', class: 'link remove-page', disabled: state.busy, onclick: resetApprovals }, 'Forget approved states'),
    ),
    askToken &&
      h(
        'label',
        { class: 'field' },
        'Figma access token (needed for “Update from Figma”)',
        h('input', { type: 'password', value: state.token, oninput: (e) => (state.token = e.target.value) }),
      ),
    DEVICES.map(([device, name]) =>
      files.designs
        .filter((d) => d.device === device)
        .map((design) =>
          h(
            'section',
            { class: 'slot filled', 'aria-label': `${name} files: ${design.name}` },
            h('div', { class: 'slot-head' }, h('div', {}, h('h3', {}, `${name} · ${design.width}px`), h('p', { class: 'small muted' }, design.name))),
            copyPath(design.folder, design.frameId),
            extractionSummary(design.extracted),
            fileTable(design.files),
            h(
              'div',
              { class: 'entry-actions' },
              design.fromFigma && h('button', { type: 'button', class: 'btn primary', disabled: state.busy, onclick: () => updateFromFigma(design) }, 'Update from Figma'),
              !design.picture &&
                h(
                  'label',
                  { class: 'btn pick' },
                  'Replace layers.json',
                  h('input', { type: 'file', accept: '.json,application/json', 'aria-label': `New layers.json for ${design.name}`, disabled: state.busy, onchange: (e) => replaceLayers(design, e.target.files[0]) }),
                ),
              h('button', { type: 'button', class: 'link remove-page', disabled: state.busy, onclick: () => deleteDesign(design) }, 'Delete design'),
            ),
          ),
        ),
    ),
    h(
      'p',
      { class: 'small muted' },
      'The checks read layers.json. To change it by hand: Download, edit, then Replace layers.json; the other JSON files are rewritten from it. Editing the other files changes nothing.',
    ),
  ];
}

/** The panel over the app: a Figma import, a page's designs, or its files. */
/** What a component has to look like on the site, read from the Figma JSON, and what is still to be done. */
function componentChanges(c) {
  const style = c.style ?? {};
  const rest = [
    ['Size', c.width && `${c.width} × ${c.height}px`],
    ['Text', c.text && `“${c.text}”`],
    ['Background', style.background],
    ['Gradient', style.gradient?.join(' → ')],
    ['Text colour', style.textColor],
    ['Border', style.border && `${style.border.width}px ${style.border.color}`],
    ['Shadow', style.shadows?.join('; ')],
    ['Underline', style.underline && 'Yes'],
  ].filter(([, value]) => value);
  const hover = c.hoverStyle;
  const onHover = hover
    ? [
        ['Background', hover.background, style.background],
        ['Gradient', hover.gradient?.join(' → '), style.gradient?.join(' → ')],
        ['Text colour', hover.textColor, style.textColor],
        ['Border', hover.border && `${hover.border.width}px ${hover.border.color}`, style.border && `${style.border.width}px ${style.border.color}`],
        ['Shadow', hover.shadows?.join('; '), style.shadows?.join('; ')],
        ['Underline', hover.underline && 'Yes', style.underline && 'Yes'],
      ].filter(([, now, was]) => (now ?? '') !== (was ?? ''))
    : [];
  const todo = [
    ...rest.map(([label, value]) => `Make the ${label.toLowerCase()} ${value}.`),
    ...onHover.map(([label, now, was]) => `On hover, change the ${label.toLowerCase()} ${was ? `from ${was} ` : ''}to ${now ?? 'none'}.`),
    c.transitionMs ? `Animate the hover over ${c.transitionMs}ms.` : '',
  ].filter(Boolean);
  const notes = [
    !c.hover && 'The design has no hover state for this component, so hover on the site cannot be compared. Export the Figma page that holds its variants (State = Hover).',
    c.uses > 1 && `It is used ${c.uses} times; these values come from the first.`,
  ].filter(Boolean);
  return { rest, onHover, todo, notes };
}

/** Where on the design the values were read: the crop of the component, and the whole frame with it outlined. */
function componentPlace(c) {
  const at = c.where;
  if (!at || !c.width || !c.height) return null;
  const src = `/api/export/image?id=${encodeURIComponent(state.inFigma?.exportId ?? state.export?.id ?? '')}&frame=${encodeURIComponent(at.frame)}`;
  const pct = (value, of) => `${(value / of) * 100}%`;
  const missing = (event) => {
    event.target.remove();
    note.hidden = false;
  };
  const note = h('p', { class: 'muted small', hidden: true }, 'There is no design picture for this frame, so only the place is shown. Add one under Design pictures to see the crop.');
  return h(
    'div',
    { class: 'place stack tight' },
    h('h3', {}, 'Where it was read'),
    h('p', { class: 'muted small' }, `${c.section ? `Section “${c.section}” of ` : ''}“${at.frameName}” (${at.frameWidth} × ${at.frameHeight}px), at ${at.x}, ${at.y}`),
    h('div', { class: 'place-views' },
      h('figure', {}, h('figcaption', {}, 'What was read'),
        h('div', { class: 'crop', style: { aspectRatio: `${c.width} / ${c.height}` } },
          h('img', { src, alt: `${c.name} in the design`, onerror: missing, style: { width: pct(at.frameWidth, c.width), left: pct(-at.x, c.width), top: pct(-at.y, c.height) } }))),
      h('figure', {}, h('figcaption', {}, 'Where on the page'),
        h('div', { class: 'whole', style: { aspectRatio: `${at.frameWidth} / ${at.frameHeight}`, width: `min(100%, ${Math.round((320 * at.frameWidth) / at.frameHeight)}px)` } },
          h('img', { src, alt: `${at.frameName}`, onerror: () => {} }),
          h('span', { class: 'outline', style: { left: pct(at.x, at.frameWidth), top: pct(at.y, at.frameHeight), width: pct(c.width, at.frameWidth), height: pct(c.height, at.frameHeight) } })))),
    note,
  );
}

function componentBody(c) {
  const { rest, onHover, todo, notes } = componentChanges(c);
  const table = (rows, head, withWas) =>
    h('table', { class: 'detail-table' }, h('thead', {}, h('tr', {}, h('th', {}, head[0]), h('th', {}, head[1]), withWas && h('th', {}, head[2]))),
      h('tbody', {}, rows.map(([label, value, was]) => h('tr', {}, h('td', {}, label), h('td', {}, value ?? 'none'), withWas && h('td', {}, was ?? 'none')))));
  return [
    h('p', { class: 'muted small' }, c.variant || 'No variant', ' · ', `×${c.uses}`),
    componentPlace(c),
    notes.map((note) => h('p', { class: 'callout small', role: 'status' }, note)),
    h('h3', {}, 'Values read from the Figma JSON'),
    rest.length ? table(rest, ['Property', 'Value']) : h('p', { class: 'muted small' }, 'The JSON gives no styling for this component, only its layout.'),
    onHover.length > 0 && [h('h3', {}, 'On hover'), table(onHover, ['Property', 'On hover', 'At rest'], true)],
    h('h3', {}, 'Changes to be done on the site'),
    todo.length ? h('ol', { class: 'todo' }, todo.map((line) => h('li', {}, line))) : h('p', { class: 'muted small' }, 'Nothing to change: the design adds no values for this component.'),
  ];
}

function dialog() {
  if (state.dialog === 'component') {
    const c = state.componentOpen;
    return h(
      'div',
      { class: 'backdrop side', onclick: (e) => e.target === e.currentTarget && closeDialog() },
      h(
        'section',
        { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': c.name },
        h('header', {}, heading(c.name), h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: closeDialog }, '×')),
        h('div', { class: 'dialog-body stack' }, componentBody(c)),
        h('footer', {}, h('button', { type: 'button', class: 'btn primary', onclick: closeDialog }, 'Done')),
      ),
    );
  }
  const designs = state.dialog === 'designs';
  const files = state.dialog === 'files';
  const title = files ? `Files: ${currentPage().name}` : !designs ? 'Import from Figma' : isLibrary() ? 'Design pictures' : `Designs: ${currentPage().name}`;
  return h(
    'div',
    { class: `backdrop ${designs || files ? 'side' : ''}`, onclick: (e) => e.target === e.currentTarget && closeDialog() },
    h(
      'section',
      { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('header', {}, heading(title), h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: closeDialog }, '×')),
      h('div', { class: 'dialog-body stack' }, files ? filesBody() : designs ? (isLibrary() ? libraryDesigns() : pageDesigns()) : importBody()),
      (designs || files) &&
        h(
          'footer',
          {},
          // What just happened stays in view, however far the panel is scrolled.
          h(
            'div',
            { class: 'messages' },
            state.busy
              ? h('p', { class: 'muted', id: 'step' }, files ? 'Working…' : 'Adding the picture…')
              : [alert(state.error), state.shotNote && h('p', { class: 'summary', role: 'status' }, state.shotNote)],
          ),
          files && state.fileUndo && h('button', { type: 'button', class: 'btn', disabled: state.busy, onclick: undoFiles }, 'Undo'),
          h('button', { type: 'button', class: 'btn primary', onclick: closeDialog }, 'Done'),
        ),
    ),
  );
}

// ---------------------------------------------------------------- pages

const pageId = (page) => `${page.exportId}\n${page.key}`;
const pickOf = (page) =>
  (state.picked[pageId(page)] ??= { include: page.designs.some((d) => d.ready) && Boolean(page.url), url: page.url });
const usable = (page) => page.designs.some((d) => d.ready);
/** One check for each design width, or one for each screen chosen by hand. */
const checksFor = (page) =>
  state.deviceMode === 'chosen'
    ? chosenTargets().length
    : page.designs.filter((d) => d.ready).filter((d, i, list) => !list.slice(0, i).some((other) => Math.abs(other.width - d.width) <= devices.sameWidth)).length;

/** The settings every check shares. */
const checkSettings = () => ({
  level: state.level,
  areas: state.areas,
  hidePopups: state.hidePopups,
  showBrowser: state.showBrowser,
  hide: state.hide.split('\n').map((line) => line.trim()).filter(Boolean),
  clicks: state.clicks,
  clickSelectors: state.clickAlso.split('\n').map((line) => line.trim()).filter(Boolean),
});

async function runPages(pages) {
  if (state.busy) return;
  set({ busy: true, error: '' });
  try {
    const { suiteId } = await api('/api/pages/validate', {
      method: 'POST',
      json: {
        pages: pages.map((p) => ({ exportId: p.exportId, page: p.key, url: pickOf(p).url })),
        targets:
          state.deviceMode === 'chosen'
            ? chosenTargets().map((t) => ({ id: t.id, custom: t.custom && { ...t.custom, browser: t.browser } }))
            : undefined,
        ...checkSettings(),
      },
    });
    showSuite(suiteId, true);
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** Opens a page's export, then does something with it. */
async function onPage(page, then) {
  if (state.busy) return;
  try {
    const exported = await api(`/api/export?id=${encodeURIComponent(page.exportId)}`);
    Object.assign(state, chosen(exported, page.designs[0]?.frameId), { error: '', shotNote: '' });
    then();
  } catch (error) {
    set({ error: error.message });
  }
}

/** Pictures dropped on a page's device cell. */
const dropDesign = (page, [device, name], files) => onPage(page, () => addPictures(device, inWords(name), files));

/** One page's design for one kind of device. */
function designCell(page, slot) {
  const [device, name] = slot;
  const own = page.designs.filter((d) => d.device === device);
  const shown = own.find((d) => d.ready) ?? own[0];
  const label = `${name} design of ${page.name}`;
  return h(
    'div',
    { class: 'cell', 'data-device': name, ...dropTarget((files) => dropDesign(page, slot, files)) },
    h(
      'button',
      {
        type: 'button',
        class: shown ? (shown.ready ? 'thumb-slot' : 'thumb-slot waiting') : 'thumb-slot empty',
        'aria-label': `${shown ? 'Open' : 'Add'} ${label}`,
        onclick: () => onPage(page, () => set({ dialog: 'designs' })),
      },
      !shown
        ? '+ Add'
        : [
            shown.ready
              ? h('img', {
                  src: `/api/export/image?id=${encodeURIComponent(page.exportId)}&frame=${encodeURIComponent(shown.frameId)}&v=${encodeURIComponent(shown.version)}`,
                  alt: '',
                  loading: 'lazy',
                })
              : h('span', {}, 'Image needed'),
            h('em', {}, `${shown.width}${own.length > 1 ? ` +${own.length - 1}` : ''}${shown.ready && shown.picture ? ' · picture' : ''}`),
          ],
    ),
    shown?.ready &&
      h(
        'button',
        {
          type: 'button',
          class: 'clear',
          'aria-label': `Clear ${label}`,
          title: 'Clear',
          onclick: () =>
            onPage(page, () => removeDesigns(state.export.frames.filter((f) => f.design && own.some((d) => d.frameId === f.id)))),
        },
        '×',
      ),
  );
}

function pageStatus(page) {
  const ready = DEVICES.filter(([device]) => page.designs.some((d) => d.device === device && d.ready)).map(([, name]) => name);
  if (page.designs.some((d) => !d.ready)) return ['should', 'Image needed'];
  if (!ready.length) return ['minor', 'No designs'];
  return ['match', ready.length === 3 ? 'All devices ready' : `${ready.map((n) => n.replace(' / iPad', '')).join(' + ')} ready`];
}

function pageRow(page) {
  const pick = pickOf(page);
  const [tone, status] = pageStatus(page);
  return h(
    'li',
    { class: pick.include ? 'page-row on' : 'page-row' },
    h(
      'div',
      { class: 'page-name' },
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          'aria-label': `Select ${page.name}`,
          checked: pick.include,
          disabled: !usable(page),
          onchange: (e) => ((pick.include = e.target.checked), render()),
        }),
        h('strong', {}, page.name),
      ),
      h('span', { class: 'muted small' }, `exports/${page.exportId} · ${date(page.exportedAt)}`),
      h(
        'span',
        { class: 'row-tools' },
        h('span', { class: `tag ${tone}` }, status),
        h('button', { type: 'button', class: 'btn files-link', 'aria-label': `Files of ${page.name}`, onclick: () => openFiles(page) }, 'View JSON files'),
        combineWith(page),
        h('button', { type: 'button', class: 'link remove-page', 'aria-label': `Remove ${page.name}`, disabled: state.busy, onclick: () => removePage(page) }, 'Remove'),
      ),
    ),
    DEVICES.map((slot) => designCell(page, slot)),
    h('input', {
      type: 'url',
      class: 'address',
      'aria-label': `Address for ${page.name}`,
      placeholder: 'https://staging.example.com/page',
      value: pick.url,
      oninput: (e) => {
        pick.url = e.target.value;
        // Typing an address means the page is wanted. Only what that changes is
        // updated: redrawing on leaving the box would swallow the click that left it.
        if (!e.target.value.trim() || pick.include || !usable(page)) return;
        pick.include = true;
        const row = e.target.closest('li');
        row.classList.add('on');
        row.querySelector('input[type="checkbox"]').checked = true;
        updateRunBar();
      },
      onkeydown: (e) => e.key === 'Enter' && usable(page) && runPages([page]),
    }),
    h(
      'button',
      { type: 'button', class: 'btn check-one', 'aria-label': `Check ${page.name}`, disabled: state.busy || !usable(page) || !state.areas.length, onclick: () => runPages([page]) },
      'Check',
    ),
  );
}

const pickedPages = () => (state.pageList ?? []).filter((p) => pickOf(p).include && usable(p));
const updateRunBar = () => app.querySelector('.run-bar')?.replaceWith(runBar(pickedPages()));

// ---------------------------------------------------------------- combining pages

async function combine(into, from) {
  if (state.busy) return;
  set({ busy: true, error: '' });
  try {
    const pageList = await api('/api/pages/combine', {
      method: 'POST',
      json: { into: { exportId: into.exportId, page: into.key }, from: from.map((p) => ({ exportId: p.exportId, page: p.key })) },
    });
    delete state.picked[pageId(into)];
    set({ busy: false, pageList, dialog: undefined, export: undefined, inFigma: undefined, shotNote: '' });
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** Pages with one name, which are usually the designs of one page imported one by one. */
function sameNamed(list) {
  const names = new Map();
  for (const page of list) names.set(page.match, [...(names.get(page.match) ?? []), page]);
  return [...names.values()].filter((group) => group.length > 1);
}

/** The page the others join: the one with the widest design. */
const widest = (pages) => [...pages].sort((a, b) => Math.max(0, ...b.designs.map((d) => d.width)) - Math.max(0, ...a.designs.map((d) => d.width)))[0];

function combineOffer(group) {
  const into = widest(group);
  const devicesOf = (page) => DEVICES.filter(([device]) => page.designs.some((d) => d.device === device)).map(([, name]) => name).join(', ') || 'no designs';
  return h(
    'section',
    { class: 'card offer', 'aria-label': `Combine ${into.name}` },
    h(
      'div',
      {},
      h(
        'strong',
        {},
        new Set(group.map((p) => p.name)).size === 1
          ? `“${into.name}” is listed ${group.length} times`
          : `${group.map((p) => `“${p.name}”`).join(' and ')} look like one page`,
      ),
      h('p', { class: 'small muted' }, `${group.map((p) => `${devicesOf(p)} (${p.exportId})`).join(' + ')}. Combine them into one page, each device with its own design and JSON.`),
    ),
    h(
      'button',
      { type: 'button', class: 'btn primary', disabled: state.busy, onclick: () => combine(into, group.filter((p) => p !== into)) },
      'Combine into one page',
    ),
  );
}

async function removePage(page) {
  const designs = page.designs.length;
  const sure = confirm(`Remove “${page.name}” and its ${plural(designs, 'design')}?\nA copy is kept, and you can undo this.`);
  if (!sure || state.busy) return;
  set({ busy: true, error: '' });
  try {
    const { removed, pages } = await api(
      `/api/pages?export=${encodeURIComponent(page.exportId)}&page=${encodeURIComponent(page.key)}`,
      { method: 'DELETE' },
    );
    delete state.picked[pageId(page)];
    set({ busy: false, pageList: pages, removed: { token: removed, name: page.name }, export: undefined, inFigma: undefined });
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

async function undoRemove() {
  if (state.busy) return;
  set({ busy: true, error: '' });
  try {
    const { pages } = await api('/api/pages/restore', { method: 'POST', json: { removed: state.removed.token } });
    set({ busy: false, pageList: pages, removed: undefined });
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** On every row, so any two pages can be made one, whatever they are called. */
function combineWith(page) {
  const others = state.pageList.filter((p) => p !== page);
  if (!others.length) return;
  return h(
    'select',
    {
      class: 'combine-with',
      'aria-label': `Combine ${page.name} with another page`,
      disabled: state.busy,
      onchange: (e) => {
        const other = others[Number(e.target.value)];
        e.target.value = '';
        if (!other) return;
        const into = widest([page, other]);
        const from = into === page ? other : page;
        if (confirm(`Combine “${from.name}” into “${into.name}”, so each device’s design is on one page?\nA copy of both folders is kept.`)) combine(into, [from]);
      },
    },
    h('option', { value: '' }, 'Combine with…'),
    others.map((p, i) => h('option', { value: String(i) }, `${p.name} (${p.exportId})`)),
  );
}

/** For pages whose names differ: move this page's designs into another. */
function moveToPage() {
  const here = state.pageList?.find((p) => p.exportId === state.export.id && p.key === state.pageKey);
  const others = (state.pageList ?? []).filter((p) => p !== here);
  if (!here || !others.length) return;
  const picker = h('select', { 'aria-label': 'Page to move into' }, others.map((p, i) => h('option', { value: String(i) }, `${p.name} (${p.exportId})`)));
  return h(
    'details',
    { class: 'help' },
    h('summary', {}, 'These designs belong to another page'),
    h('p', { class: 'small muted' }, 'Moves every design here, with its JSON and image, into the page you choose. A copy of both folders is kept in exports/.combined.'),
    h('div', { class: 'chooser' }, picker, h('button', { type: 'button', class: 'btn', disabled: state.busy, onclick: () => combine(others[Number(picker.value)], [here]) }, 'Move into that page')),
  );
}

/** What will run, and the button that runs it. */
function runBar(picked) {
  const screens = picked.reduce((sum, p) => sum + checksFor(p), 0);
  const preset = PRESETS.find(([, , list]) => sameAreas(list, state.areas));
  const chip = (text, view, about) => h('button', { type: 'button', class: 'chip-link', title: about, onclick: () => go(view) }, text);
  return h(
    'div',
    { class: 'run-bar' },
    h('strong', {}, picked.length ? `${plural(picked.length, 'page')} selected · ${plural(screens, 'screen')}` : 'Select pages to check'),
    chip(preset ? preset[1] : plural(state.areas.length, 'check'), 'settings', 'What to check'),
    chip(LEVELS.find(([id]) => id === state.level)[1], 'settings', 'How strict'),
    chip(state.deviceMode === 'chosen' ? plural(chosenTargets().length, 'chosen screen') : 'Design devices', 'devices', 'Devices'),
    h(
      'button',
      {
        type: 'button',
        class: 'chip-link',
        'aria-pressed': String(state.showBrowser),
        onclick: () => {
          remember('windows', state.showBrowser ? 'hide' : 'show');
          set({ showBrowser: !state.showBrowser });
        },
      },
      `Show browser: ${state.showBrowser ? 'on' : 'off'}`,
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'chip-link',
        'aria-pressed': String(state.clicks),
        title: 'Click menus, tabs, accordions and carousels',
        onclick: () => {
          remember('clicks', state.clicks ? 'off' : 'on');
          set({ clicks: !state.clicks });
        },
      },
      `Click actions: ${state.clicks ? 'on' : 'off'}`,
    ),
    h(
      'button',
      { type: 'button', class: 'run', disabled: state.busy || !picked.length || !screens || !state.areas.length, onclick: () => runPages(picked) },
      state.busy ? 'Working…' : 'Run check →',
    ),
  );
}

const waitingCard = () => h('section', { class: 'card waiting' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', { class: 'muted' }, 'Loading…'));
const emptyCard = (title, about, ...actions) => h('section', { class: 'card empty-card' }, h('h3', {}, title), h('p', { class: 'muted' }, about), actions);

function pagesView() {
  const list = state.pageList;
  const picked = pickedPages();
  return [
    pageHeader(
      'Pages',
      'Add a design for each device, give the page an address, and run.',
      h('button', { type: 'button', class: 'btn primary', onclick: openImport }, '+ Import from Figma'),
    ),
    // A panel shows its own messages.
    !state.dialog && alert(state.error),
    state.removed &&
      h(
        'section',
        { class: 'card offer', 'aria-label': 'Page removed' },
        h(
          'div',
          {},
          h('strong', {}, `Removed “${state.removed.name}”`),
          h('p', { class: 'small muted' }, 'A copy is kept in exports/.removed.'),
        ),
        h(
          'span',
          { class: 'head-actions' },
          h('button', { type: 'button', class: 'btn primary', disabled: state.busy, onclick: undoRemove }, 'Undo'),
          h('button', { type: 'button', class: 'btn', onclick: () => set({ removed: undefined }) }, 'Dismiss'),
        ),
      ),
    state.combined.length > 0 &&
      h(
        'section',
        { class: 'card offer', 'aria-label': 'Combined automatically' },
        h('div', {}, h('strong', {}, 'Combined automatically'), state.combined.map((note) => h('p', { class: 'small' }, note))),
        h('button', { type: 'button', class: 'btn', onclick: () => set({ combined: [] }) }, 'Dismiss'),
      ),
    list && sameNamed(list).map(combineOffer),
    !list
      ? waitingCard()
      : !list.length
        ? emptyCard('No pages yet', 'Import a page from Figma, then add its design images.', h('button', { type: 'button', class: 'btn primary', onclick: openImport }, 'Import your first page'))
        : [
            h(
              'div',
              { class: 'page-table' },
              h('div', { class: 'page-row head', 'aria-hidden': 'true' }, ['Page', 'Desktop', 'Tablet', 'Mobile', 'Stage address', ''].map((c) => h('div', {}, c))),
              h('ul', { 'aria-label': 'Pages' }, list.map(pageRow)),
            ),
            runBar(picked),
          ],
  ];
}

// ---------------------------------------------------------------- devices

const CATEGORY_ORDER = ['Desktop', 'Tablet', 'iPhone', 'Android phone', 'Components'];
const CATEGORY_BROWSERS = { Desktop: ['Chrome', 'Safari', 'Firefox'], Tablet: ['Safari', 'Chrome'], iPhone: ['Safari'], 'Android phone': ['Chrome'] };
const kindOf = (width) => (width <= 600 ? 'iPhone' : width <= 1100 ? 'Tablet' : 'Desktop');

const sizeKey = (v) => `${v.category.split(' ')[0].toLowerCase()}-${v.width}x${v.height}`;

function customTargets() {
  const sizes = new Map(state.custom.map((v) => [sizeKey(v), v]));
  return [...sizes.values()].flatMap((v) =>
    CATEGORY_BROWSERS[v.category].map((browser) => ({
      id: `custom-${sizeKey(v)}-${browser.toLowerCase()}`,
      group: `custom-${sizeKey(v)}`,
      category: v.category,
      device: v.name || `Custom ${v.width} × ${v.height}`,
      browser,
      viewport: { width: v.width, height: v.height },
      custom: { name: v.name, category: v.category, width: v.width, height: v.height },
    })),
  );
}

const allTargets = () => [...devices.targets, ...customTargets()];
/** The emulated screens that are ticked. */
const chosenTargets = () => allTargets().filter((t) => state.targets.includes(t.id));
const windowsSwitch = () =>
  h(
    'label',
    { class: 'switch' },
    h('input', {
      type: 'checkbox',
      'aria-label': 'Open browser windows while testing',
      checked: state.showBrowser,
      onchange: (e) => {
        state.showBrowser = e.target.checked;
        remember('windows', e.target.checked ? 'show' : 'hide');
      },
    }),
    h(
      'span',
      {},
      h('strong', {}, 'Open browser windows while testing'),
      h('span', { class: 'muted small' }, 'Watch each browser open and scroll, one at a time. Turn off to run faster in the background.'),
    ),
  );

// ---------------------------------------------------------------- components

const COMPONENT_BROWSERS = ['Chrome', 'Safari', 'Firefox'];
const STATE_NAMES = [['', 'Default'], ['hover', 'Hover'], ['focus', 'Focus'], ['pressed', 'Pressed']];

/** The settings of one frame's component, starting from what its name says. */
function row(frame) {
  const words = frame.name.split('/').map(plain);
  const state_ = words.length > 1 ? ({ hover: 'hover', focus: 'focus', pressed: 'pressed', active: 'pressed' })[words.at(-1)] : undefined;
  state.rows[frame.id] ??= { include: !inPull() || !state.only?.length || state.only.includes(frame.name), storyId: '', state: state_ ?? '', address: inPull() ? state.url : '', selector: '' };
  return state.rows[frame.id];
}
const designedFrames = () => state.export.frames.filter((f) => f.design && !f.picture);
const ready = (frame) => {
  const r = row(frame);
  return r.include && Boolean(state.source === 'pages' ? r.address.trim() : r.storyId);
};

function findStories(event) {
  event?.preventDefault();
  load(async () => {
    const found = await api('/api/components/stories', { method: 'POST', json: { storybook: state.storybook, exportId: state.export.id } });
    remember('storybook', state.storybook);
    for (const match of found.frames) {
      const r = row(state.export.frames.find((f) => f.id === match.frameId));
      r.storyId = match.storyId ?? '';
      r.state = match.state ?? '';
    }
    return { stories: found };
  });
}

/** The same check on both screens; on the pull request's it also belongs to that pull request. */
const runComponents = (route, what) => (inPull() ? checkPull(what) : api(route, { method: 'POST', json: what }));

async function testComponents() {
  if (state.busy) return;
  const mine = state;
  const items = designedFrames().filter(ready).map((frame) => {
    const r = row(frame);
    return state.source === 'pages'
      ? { frameId: frame.id, address: r.address, selector: r.selector, state: r.state || undefined }
      : { frameId: frame.id, storyId: r.storyId, state: r.state || undefined };
  });
  set({ busy: true, error: '' });
  try {
    const { suiteId } = await runComponents('/api/components/run', {
      exportId: state.export.id,
      storybook: state.source === 'pages' ? undefined : state.stories.storybook,
      items,
      browsers: state.browsers,
      level: state.level,
      showBrowser: state.showBrowser,
    });
    if (mine !== state) return;
    showSuite(suiteId);
  } catch (error) {
    if (mine === state) set({ busy: false, error: error.message });
  }
}

/** One frame: which story or page shows it, and in which state. */
function componentRow(frame) {
  const r = row(frame);
  const label = frameLabel(frame);
  const redraw = (change) => (Object.assign(r, change), render());
  const stories = state.stories?.stories ?? [];
  return h(
    'li',
    { class: r.include ? '' : 'off' },
    h(
      'div',
      { class: 'component-name' },
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', 'aria-label': `Test ${label}`, checked: r.include, onchange: (e) => redraw({ include: e.target.checked }) }),
        label,
      ),
      h('span', { class: 'muted small' }, `${frame.width} × ${frame.height}`),
      r.include && !ready(frame) && h('span', { class: 'tag should' }, state.source === 'pages' ? 'Add an address' : 'No story matched'),
    ),
    r.include &&
      h(
        'div',
        { class: 'component-fields' },
        state.source === 'pages'
          ? [
              h('input', { type: 'url', 'aria-label': `Address for ${label}`, placeholder: 'http://localhost:3000/preview/button', value: r.address, oninput: (e) => (r.address = e.target.value), onchange: () => render() }),
              h('input', { type: 'text', 'aria-label': `Element for ${label}`, placeholder: 'CSS selector, e.g. .btn', value: r.selector, oninput: (e) => (r.selector = e.target.value) }),
            ]
          : h(
              'select',
              { 'aria-label': `Story for ${label}`, onchange: (e) => redraw({ storyId: e.target.value }) },
              h('option', { value: '', selected: !r.storyId }, 'Choose a story…'),
              stories.map((story) => h('option', { value: story.id, selected: story.id === r.storyId }, `${story.title} / ${story.name}`)),
            ),
        h(
          'select',
          { class: 'state', 'aria-label': `State for ${label}`, onchange: (e) => (r.state = e.target.value) },
          STATE_NAMES.map(([id, name]) => h('option', { value: id, selected: r.state === id }, name)),
        ),
      ),
  );
}

const openDesignPanel = () => set({ dialog: 'designs', error: '', shotNote: '' });

/** The components of the chosen page, listed separately for each viewport. */
function figmaComponents() {
  const page = isLibrary() ? undefined : currentPage().key;
  const id = `${state.export.id}\n${page}`;
  const found = state.inFigma?.id === id ? state.inFigma : undefined;
  if (!found) {
    const wanted = (state.inFigma = { id, exportId: state.export.id, page, loading: true });
    loadComponents(wanted);
  }
  const lists = found?.lists;
  const shown = DEVICES.some(([d]) => d === state.componentView) ? state.componentView : DEVICES.find(([d]) => lists?.[d].length)?.[0] ?? 'desktop';
  const [, name] = DEVICES.find(([d]) => d === shown);
  const list = lists?.[shown];
  const tag = (visible, text, tone = 'minor') => visible && h('span', { class: `tag ${tone}` }, text);
  return h(
    'section',
    { class: 'in-figma', id: 'in-figma', 'aria-label': 'Components in your Figma export' },
    h('h3', {}, 'In your Figma export', list && h('span', { class: 'muted small' }, plural(list.length, `${inWords(name)} component variant`))),
    lists &&
      h(
        'div',
        { class: 'views', role: 'group', 'aria-label': 'Viewport' },
        DEVICES.map(([device, label]) =>
          h(
            'button',
            { type: 'button', 'aria-pressed': String(device === shown), onclick: () => set({ componentView: device }) },
            `${label} (${lists[device].length})`,
          ),
        ),
      ),
    !list && h('p', { class: 'muted small' }, found?.error ?? 'Reading the components…'),
    list && !list.length && h('p', { class: 'muted small' }, `No ${inWords(name)} components: this page has no ${inWords(name)} frame from Figma with components.`),
    list?.length > 0 &&
      h(
        'ul',
        {},
        list.map((c) =>
          h(
            'li',
            { class: 'component-row' },
            h('button', { type: 'button', class: 'component-open', 'aria-label': `Details of ${c.name}${c.variant ? `, ${c.variant}` : ''}`, onclick: () => set({ dialog: 'component', componentOpen: c }) },
              h('strong', {}, c.name), c.variant && h('span', { class: 'muted small' }, c.variant)),
            h(
              'span',
              { class: 'marks' },
              h('span', { class: 'muted small' }, `×${c.uses}`),
              tag(c.gradient, 'Gradient'),
              tag(c.effects, 'Shadow'),
              // Phones and tablets have no hover.
              shown === 'desktop' && tag(true, c.hover ? 'Hover design' : 'No hover design', c.hover ? 'match' : 'should'),
            ),
          ),
        ),
      ),
    shown === 'desktop' && list?.some((c) => !c.hover) &&
      h(
        'p',
        { class: 'small muted' },
        'Without a hover design, hover effects on your site are listed as “not in the design”. To compare them, also export the Figma page that holds the component variants (State = Hover): it is found automatically.',
      ),
  );
}

async function loadComponents(wanted) {
  try {
    const page = wanted.page === undefined ? '' : `&page=${encodeURIComponent(wanted.page)}`;
    wanted.lists = await api(`/api/export/components?id=${encodeURIComponent(wanted.exportId)}${page}`);
  } catch (error) {
    wanted.error = error.message;
  }
  // Only this list is redrawn, so typing is not interrupted.
  if (state.inFigma === wanted) document.querySelector('#in-figma')?.replaceWith(figmaComponents());
}

const SOURCES = [['site', 'On a page of my site'], ['storybook', 'In Storybook'], ['pages', 'On separate pages']];

const sourceChooser = () =>
  h(
    'div',
    { class: 'field' },
    h('span', {}, 'Where should they be tested?'),
    h(
      'div',
      { class: 'views', role: 'group', 'aria-label': 'Where to test components' },
      SOURCES.map(([id, label]) =>
        h(
          'button',
          { type: 'button', 'aria-pressed': String(state.source === id), onclick: () => (remember('source', id), set({ source: id, error: '' })) },
          label,
        ),
      ),
    ),
  );

const levelChooser = (choices) =>
  h(
    'fieldset',
    { class: 'levels' },
    h('legend', {}, 'How strict'),
    choices.map(([id, name, help]) =>
      h(
        'label',
        { class: 'level' },
        h('input', { type: 'radio', name: 'level', value: id, checked: state.level === id, onchange: () => (remember('level', id), (state.level = id)) }),
        h('span', {}, h('strong', {}, name), h('span', { class: 'muted small' }, help)),
      ),
    ),
  );

/** What a component check can run for each viewport of the page. */
function viewportPlan() {
  return DEVICES.map(([device, name]) => {
    const own = pageFrames().filter((f) => f.device === device);
    const frames = own.filter((f) => !f.picture && f.design);
    const missing = !own.length
      ? 'No design yet'
      : own.some((f) => !f.picture) ? 'The Figma frame needs its image' : 'Screenshot only: components need the Figma frame';
    return { device, name, frames, missing, on: frames.length > 0 && !state.skipViewports.includes(device) };
  });
}

function viewportChooser(plan) {
  return h(
    'fieldset',
    { class: 'viewports' },
    h('legend', {}, 'Viewports to run'),
    plan.map(({ device, name, frames, missing, on }) =>
      h(
        'div',
        { class: on ? 'viewport-row on' : 'viewport-row', role: 'group', 'aria-label': `${name} viewport` },
        h(
          'label',
          { class: 'check' },
          h('input', {
            type: 'checkbox',
            'aria-label': `Run ${name}`,
            checked: on,
            disabled: !frames.length,
            onchange: (e) => {
              const skipViewports = e.target.checked ? state.skipViewports.filter((d) => d !== device) : [...state.skipViewports, device];
              remember('skip-viewports', skipViewports.join(','));
              set({ skipViewports, error: '' });
            },
          }),
          h('strong', {}, name),
        ),
        frames.length
          ? h(
              'span',
              { class: 'viewport-runs' },
              frames.map((f) => h('span', {}, `${f.name} · ${f.width}px`, h('span', { class: 'muted small' }, `Runs on ${f.auto.device}, ${f.auto.browser}`))),
            )
          : h('span', { class: 'viewport-runs muted small' }, missing),
        !frames.length && h('button', { type: 'button', class: 'link', onclick: openDesignPanel }, 'Add design'),
      ),
    ),
  );
}

/** The addresses the pull request gives, one press from the field. */
function previewChooser() {
  const { previews } = state.pull;
  // Nothing to choose between when the only address is already in the field.
  if (!previews.length || (previews.length === 1 && previews[0].url === state.url)) return null;
  return h('div', { class: 'addresses', role: 'group', 'aria-label': 'Addresses from the pull request' },
    h('b', { class: 'small' }, 'Found in the pull request'),
    previews.map(({ url, from, other }) =>
      h('button', { type: 'button', class: 'address', 'aria-pressed': String(url === state.url), onclick: () => set({ url, error: '' }) },
        h('span', {}, url), h('span', { class: other ? 'tag should' : 'tag minor' }, other && !from.startsWith('another') ? `another version, from ${from}` : other ? from : `from ${from}`))));
}

/** Checks the components where they are used: on the real page, with no Storybook needed. */
function sitePageForm() {
  const plan = viewportPlan();
  const chosenViewports = plan.filter((p) => p.on);
  return [
    h(
      'form',
      { class: 'stack', novalidate: true, onsubmit: checkComponentsOnPage },
      inPull() && onlyChooser(),
      viewportChooser(plan),
      h(
        'label',
        { class: 'field' },
        'Page address',
        h('input', { type: 'url', value: state.url, placeholder: inPull() ? 'https://preview.example.com/page or http://localhost:3000/page' : 'https://staging.example.com/page', oninput: (e) => (state.url = e.target.value) }),
        h('small', {}, inPull() && 'Where the pull request is running. ', 'Each viewport opens this page and compares it with that viewport’s own Figma data.'),
      ),
      inPull() && previewChooser(),
      h(
        'p',
        { class: 'summary' },
        'For every component: fonts, colours, gradients, shadows, borders and corners. On desktop the mouse is moved over buttons, links and fields to test hover effects; phones and tablets have no hover. Animations are listed. With Click actions on, menus, tabs, accordions and carousels are also clicked.',
      ),
      levelChooser(LEVELS),
      windowsSwitch(),
      alert(state.error),
      h(
        'div',
        { class: 'actions end' },
        h(
          'button',
          { type: 'submit', class: 'btn primary', disabled: state.busy || !chosenViewports.length },
          state.busy ? 'Starting…' : chosenViewports.length ? `Check components on ${plural(chosenViewports.length, 'viewport')}` : 'Check components',
        ),
        inPull() && state.pull.shared && h('button', { type: 'button', class: 'btn', disabled: state.busy, title: 'Every page with a design and a saved address, at the address above', onclick: checkSavedPages }, 'Check every saved page'),
      ),
    ),
  ];
}

function isolatedForm() {
  const frames = designedFrames();
  const missing = figmaFrames().length - frames.length;
  const manual = state.source === 'pages';
  const listed = manual || state.stories;
  const count = listed ? frames.filter(ready).length : 0;
  return [
    h('p', { class: 'muted' }, 'Each Figma frame is compared with one component by itself, at the frame’s size, including its hover, focus and pressed frames.'),
    !manual &&
      h(
        'form',
        { class: 'finder', novalidate: true, onsubmit: findStories },
        h(
          'label',
          { class: 'field' },
          'Storybook address',
          h('input', { type: 'url', value: state.storybook, placeholder: 'http://localhost:6006', oninput: (e) => (state.storybook = e.target.value) }),
          h('small', {}, 'Frames are matched to stories by name, for example Button/Primary/Hover.'),
        ),
        h('button', { type: 'submit', class: 'btn', disabled: state.busy }, state.busy ? 'Looking…' : 'Find stories'),
      ),
    listed && h('ul', { class: 'component-list', 'aria-label': 'Components' }, frames.map(componentRow)),
    listed && missing > 0 && h('p', { class: 'muted small' }, `${plural(missing, 'frame')} without a design picture ${missing === 1 ? 'is' : 'are'} not listed.`),
    h(
      'fieldset',
      { class: 'scope' },
      h('legend', {}, 'Browsers'),
      h(
        'div',
        { class: 'browser-ticks' },
        COMPONENT_BROWSERS.map((name) =>
          h(
            'label',
            { class: 'pill' },
            h('input', {
              type: 'checkbox',
              'aria-label': `Test components in ${name}`,
              checked: state.browsers.includes(name),
              onchange: (e) => {
                const browsers = COMPONENT_BROWSERS.filter((b) => (b === name ? e.target.checked : state.browsers.includes(b)));
                remember('browsers', browsers.join(','));
                set({ browsers });
              },
            }),
            name,
          ),
        ),
      ),
    ),
    levelChooser([['standard', 'Standard', 'Up to 1% of pixels may differ.'], ['strict', 'Strict', 'Up to 0.1% of pixels may differ.']]),
    windowsSwitch(),
    alert(state.error),
    h(
      'div',
      { class: 'actions end' },
      h(
        'button',
        { type: 'button', class: 'btn primary', disabled: state.busy || !count || !state.browsers.length, onclick: testComponents },
        count ? `Test ${plural(count, 'component')}` : 'Test components',
      ),
    ),
  ];
}

const componentForm = () => [figmaComponents(), sourceChooser(), state.source === 'site' ? sitePageForm() : isolatedForm()];

/** Which components of the design are checked: those of the pull request, and any the person adds. */
function onlyChooser() {
  const { names = [], matches = {} } = currentDesign() ?? {};
  const only = state.only ?? [];
  const choose = (next) => set({ only: names.filter((name) => next.includes(name)), error: '' });
  const absent = Object.keys(matches).filter((name) => !matches[name].length);
  const listed = names.filter((name) => only.includes(name) || Object.values(matches).some((found) => found.includes(name)));
  const rest = names.filter((name) => !listed.includes(name));
  return h(
    'fieldset',
    { class: 'scope' },
    h('legend', {}, 'Components to validate'),
    listed.length > 0 &&
      h('div', { class: 'browser-ticks' }, listed.map((name) =>
        h('label', { class: 'pill' }, h('input', { type: 'checkbox', 'aria-label': `Validate ${name}`, checked: only.includes(name), onchange: (e) => choose(e.target.checked ? [...only, name] : only.filter((n) => n !== name)) }), name))),
    absent.length > 0 && h('p', { class: 'muted small' }, `No component of this name in the design: ${absent.join(', ')}. Choose the one that matches below, or import its design in step 3.`),
    rest.length > 0 &&
      h('label', { class: 'field' }, 'Add a component from the design',
        h('select', { onchange: (e) => e.target.value && choose([...only, e.target.value]) }, h('option', { value: '' }, 'Choose…'), rest.map((name) => h('option', { value: name }, name)))),
    h('p', { class: 'small', role: 'status' }, only.length ? `Only ${only.join(', ')} ${only.length === 1 ? 'is' : 'are'} compared. The rest of the page is left out.` : 'None is chosen, so every component on the page is compared.'),
  );
}

async function checkComponentsOnPage(event) {
  event.preventDefault();
  if (state.busy) return;
  const viewports = viewportPlan().filter((p) => p.on).map((p) => p.device);
  if (!viewports.length) return;
  set({ busy: true, error: '' });
  try {
    const { suiteId } = await runComponents('/api/pages/validate', {
      pages: [{ exportId: state.export.id, page: currentPage().key, url: state.url }],
      components: true,
      viewports,
      // The shared settings, narrowed to what belongs to components.
      ...checkSettings(),
      areas: COMPONENT_PAGE_AREAS,
      ...(inPull() && state.only?.length ? { only: state.only } : {}),
    });
    // A pull request is decided on the summary, so that is what opens.
    showSuite(suiteId, !inPull());
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

function chooseScreens(ids) {
  const unique = [...new Set(ids)];
  remember('targets', unique.join(','));
  set({ targets: unique, error: '' });
}
function deviceCard(targets) {
  const [first] = targets;
  const ids = targets.map((t) => t.id);
  const ticked = ids.some((id) => state.targets.includes(id));
  const others = () => state.targets.filter((id) => !ids.includes(id));
  return h(
    'li',
    { class: ticked ? 'on' : '' },
    h(
      'label',
      { class: 'device-name' },
      h('input', {
        type: 'checkbox',
        'aria-label': `Select ${first.device}`,
        checked: ticked,
        // Picking a screen takes its first browser; more can be added below.
        onchange: (e) => chooseScreens(e.target.checked ? [...others(), first.id] : others()),
      }),
      icon(first.category === 'Desktop' ? 'desktop' : first.category === 'Tablet' ? 'tablet' : 'phone'),
      h(
        'span',
        {},
        // A desktop's name is only its size, which is shown below.
        h('strong', {}, first.device.startsWith('Desktop ') ? 'Desktop' : first.device),
        h('span', { class: 'viewport' }, `${first.viewport.width} × ${first.viewport.height}`),
      ),
    ),
    h(
      'div',
      { class: 'browser-ticks' },
      targets.map((t) =>
        h(
          'label',
          { class: 'pill' },
          h('input', {
            type: 'checkbox',
            'aria-label': `${t.device} in ${t.browser}`,
            checked: state.targets.includes(t.id),
            onchange: (e) => chooseScreens(e.target.checked ? [...state.targets, t.id] : state.targets.filter((id) => id !== t.id)),
          }),
          t.browser,
        ),
      ),
      first.custom &&
        h(
          'button',
          {
            type: 'button',
            class: 'link remove',
            onclick: () => {
              state.custom = state.custom.filter((v) => `custom-${sizeKey(v)}` !== first.group);
              remember('viewports', JSON.stringify(state.custom));
              chooseScreens(others());
            },
          },
          'Remove',
        ),
    ),
  );
}

/** Adds a screen size that is not listed. */
function viewportForm() {
  const input = (label, attributes) => h('label', { class: 'field' }, label, h('input', attributes));
  const name = h('input', { type: 'text', maxlength: 60, placeholder: 'Optional' });
  const width = h('input', { type: 'text', inputmode: 'numeric', placeholder: '390' });
  const height = h('input', { type: 'text', inputmode: 'numeric', placeholder: '844' });
  const kind = h('select', {}, Object.keys(CATEGORY_BROWSERS).map((c) => h('option', { value: c }, c)));
  width.addEventListener('input', () => (kind.value = kindOf(Number(width.value) || 1440)));
  return h(
    'details',
    { class: 'help add-viewport' },
    h('summary', {}, '+ Add your own screen size'),
    h(
      'form',
      {
        class: 'viewport-form',
        novalidate: true,
        onsubmit: (event) => {
          event.preventDefault();
          const size = { name: name.value.trim(), category: kind.value, width: Number(width.value), height: Number(height.value) };
          if (![size.width, size.height].every((n) => Number.isInteger(n) && n >= 240 && n <= 4000)) {
            return set({ error: 'Width and height must be whole numbers from 240 to 4000' });
          }
          size.name ||= `Custom ${size.width} × ${size.height}`;
          state.custom = [...state.custom.filter((v) => sizeKey(v) !== sizeKey(size)), size];
          remember('viewports', JSON.stringify(state.custom));
          chooseScreens([...state.targets, `custom-${sizeKey(size)}-${CATEGORY_BROWSERS[size.category][0].toLowerCase()}`]);
        },
      },
      h('label', { class: 'field' }, 'Name', name),
      h('label', { class: 'field' }, 'Width', width),
      h('label', { class: 'field' }, 'Height', height),
      h('label', { class: 'field' }, 'Kind', kind),
      h('button', { type: 'submit', class: 'btn' }, 'Add screen'),
    ),
  );
}

function deviceChooser() {
  const targets = allTargets();
  const inCategory = (...categories) => devices.targets.filter((t) => categories.includes(t.category)).map((t) => t.id);
  const quick = [
    ['All desktops', inCategory('Desktop')],
    ['All tablets', inCategory('Tablet')],
    ['All phones', inCategory('iPhone', 'Android phone')],
    ['All devices', devices.targets.map((t) => t.id)],
    ['Clear', []],
  ];
  const same = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
  return h(
    'fieldset',
    { class: 'scope' },
    h('legend', { class: 'visually-hidden' }, 'Devices and browsers'),
    h(
      'div',
      { class: 'views quick', role: 'group', 'aria-label': 'Screen choices' },
      quick.map(([name, ids]) =>
        h('button', { type: 'button', 'aria-pressed': String(ids.length > 0 && same(ids, state.targets)), onclick: () => chooseScreens(ids) }, name),
      ),
    ),
    CATEGORY_ORDER.map((category) => {
      const own = targets.filter((t) => t.category === category);
      if (!own.length) return;
      const groups = [...new Set(own.map((t) => t.group))];
      const count = own.filter((t) => state.targets.includes(t.id)).length;
      return h(
        'section',
        { class: 'category', 'aria-label': category },
        h('h3', {}, category, count > 0 && h('span', { class: 'tag match' }, `${count} selected`)),
        h('ul', { class: 'device-list' }, groups.map((g) => deviceCard(own.filter((t) => t.group === g)))),
      );
    }),
    viewportForm(),
    h('p', { class: 'muted small' }, 'Screens are emulated on this computer with Playwright browsers. They are not physical devices.'),
  );
}

/** Presets, plus a tick box for each thing that can be checked. */
function scopeChooser() {
  const choose = (areas) => {
    remember('areas', areas.join(','));
    remember('areas-version', '2');
    set({ areas, error: '' });
  };
  return h(
    'fieldset',
    { class: 'scope' },
    h('legend', {}, 'What to check'),
    h(
      'div',
      { class: 'views', role: 'group', 'aria-label': 'Quick choices' },
      PRESETS.map(([, name, areas]) =>
        h('button', { type: 'button', 'aria-pressed': String(sameAreas(areas, state.areas)), onclick: () => choose(areas) }, name),
      ),
    ),
    h(
      'div',
      { class: 'areas-grid' },
      AREAS.map(([id, name, help]) =>
        h(
          'label',
          { class: 'level' },
          h('input', {
            type: 'checkbox',
            value: id,
            checked: state.areas.includes(id),
            onchange: (e) => choose(AREAS.map(([a]) => a).filter((a) => (a === id ? e.target.checked : state.areas.includes(a)))),
          }),
          h('span', {}, h('strong', {}, name), h('span', { class: 'muted small' }, help)),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- the other views

async function loadExports() {
  await refresh('exports', '/api/exports');
  const found = state.exports.find((e) => e.id === state.export?.id) ?? state.exports[0];
  if (found) Object.assign(state, chosen(found, state.frameId));
  else state.export = undefined;
  render();
}

function componentsView() {
  const header = pageHeader('Components', 'Check the components of a page: fonts, colours, effects, hover and animation.');
  if (!state.exports) return [header, waitingCard()];
  if (!state.export) {
    return [header, emptyCard('Nothing to test yet', 'Import a page or a component library from Figma first.', h('button', { type: 'button', class: 'btn primary', onclick: openImport }, 'Import from Figma'))];
  }
  const choices = state.exports.flatMap((exported) =>
    isLibrary(exported)
      ? [{ exported, frame: exported.frames[0].id, key: exported.id, label: `${exported.id} (component library)` }]
      : exported.pages.map((page) => ({ exported, frame: page.frames[0], key: `${exported.id}\n${page.key}`, label: page.name })),
  );
  const current = isLibrary() ? state.export.id : `${state.export.id}\n${currentPage().key}`;
  return [
    header,
    h(
      'section',
      { class: 'card pad stack narrow' },
      h(
        'div',
        { class: 'chooser' },
        h(
          'label',
          { class: 'field' },
          'Page or library',
          h(
            'select',
            {
              onchange: (e) => {
                const wanted = choices.find((c) => c.key === e.target.value);
                set({ ...chosen(wanted.exported, wanted.frame), stories: undefined, rows: {}, error: '' });
              },
            },
            choices.map((c) => h('option', { value: c.key, selected: c.key === current }, c.label)),
          ),
        ),
        h('button', { type: 'button', class: 'btn', onclick: openDesignPanel }, 'Design pictures'),
        h(
          'button',
          {
            type: 'button', class: 'btn',
            onclick: () => {
              const id = choices.find((c) => c.key === current)?.exported.id;
              if (id) clearStored('export', `Remove the whole import “${id}” with its pages, components, designs and JSON? A copy is kept in exports/.removed.`, id);
            },
          },
          'Remove',
        ),
      ),
      componentForm(),
    ),
  ];
}

// ---------------------------------------------------------------- picture check

/** What can be compared between two live pages. */
const VERSUS_CHECKS = [
  ['content', 'Wording', 'Every text on Prod is on Stage, with the same words'],
  ['image', 'Images', 'Present, the same picture, sharp, in shape, with alt text'],
  ['typography', 'Fonts', 'Family, size, weight, line height, letter spacing'],
  ['color', 'Colours', 'Text colours'],
  ['spacing', 'Spacing', 'Distances between texts'],
  ['alignment', 'Alignment', 'Position and text alignment'],
  ['size', 'Components and order', 'Each Prod component is on Stage, in the same order; images have the same size'],
  ['interaction', 'Hover, active and animation', 'The mouse visits each link and button on both pages (slower)'],
  ['health', 'Page health', 'Broken images, script errors, sideways scrolling'],
  ['pixels', 'Visual match', 'Screenshot against screenshot'],
];
const versusAreas = () => {
  const saved = recall('versus-areas', '').split(',').filter(Boolean);
  return VERSUS_CHECKS.map(([id]) => id).filter((id) => !saved.length || saved.includes(id));
};

async function checkVersus(event) {
  event.preventDefault();
  const stage = (state.stageUrl ?? '').trim();
  const prod = (state.prodUrl ?? '').trim();
  if (!stage || !prod) return set({ error: 'Type both the Stage URL and the Prod URL' });
  if (!chosenTargets().length) return set({ error: 'Choose at least one device' });
  state.versusAreas ??= versusAreas();
  if (!state.versusAreas.length) return set({ error: 'Choose at least one thing to check' });
  set({ busy: true, error: '' });
  try {
    const { level, hidePopups, showBrowser, hide } = checkSettings();
    const targets = chosenTargets().map((t) => ({ id: t.id, custom: t.custom && { ...t.custom, browser: t.browser } }));
    const { suiteId } = await api('/api/versus', { method: 'POST', json: { url: stage, reference: prod, targets, areas: state.versusAreas, level, hidePopups, showBrowser, hide } });
    showSuite(suiteId, true);
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** An image as the source: the site is held to how it looks. */
const MAX_SHOTS = 6;

/** Any image the browser can show becomes a PNG, which is what is compared. */
async function asPng(file) {
  if (file.type === 'image/png') return file;
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('not converted');
  return new File([blob], file.name, { type: 'image/png' });
}

/** The screen an image was made for: its width, unless it was saved at two or three times its size. */
function screenOf(name, width) {
  const times = Number(name.match(/@([1-4](?:\.\d+)?)x/i)?.[1]) || (width > 2200 ? 2 : 1);
  return String(Math.round(width / times));
}

async function takeShots(files) {
  const shots = [...(state.shots ?? [])];
  for (const given of files) {
    if (!given.type.startsWith('image/')) return set({ error: `${given.name}: choose an image (PNG, JPG or WebP)` });
    let shot;
    try {
      const file = await asPng(given);
      const { width, height } = await createImageBitmap(file);
      shot = { file, name: given.name, width, height, screen: screenOf(given.name, width) };
    } catch {
      return set({ error: `${given.name}: the image is damaged or not one this browser can open` });
    }
    if (shot.file.size > 40_000_000) return set({ error: `${given.name}: each image must be smaller than 40 MB` });
    const same = shots.findIndex((s) => s.name === given.name);
    if (same >= 0) shots[same] = shot;
    else shots.push(shot);
  }
  if (shots.length > MAX_SHOTS) return set({ error: `Choose at most ${MAX_SHOTS} images at a time` });
  // The site address may have been typed meanwhile, so only the images change.
  set({ shots, error: '' });
}

const base64 = (file) =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).split(',')[1]);
    reader.onerror = () => fail(new Error(`${file.name} could not be read`));
    reader.readAsDataURL(file);
  });

/** What an image can answer by itself. */
const IMAGE_CHECKS = [
  ['image', 'Images on the site', 'They load, are sharp and in shape, and have alt text'],
  ['color', 'Background colours', 'Backgrounds and plain areas look like the image'],
  ['spacing', 'Position', 'Nothing sits higher or lower than in the image'],
  ['size', 'Missing and added parts', 'What is in the image is on the site, and nothing more'],
  ['health', 'Page health', 'Broken images, script errors, sideways scrolling'],
  ['pixels', 'Visual match', 'Text, icons and photos look the same as in the image'],
];
const imageAreas = () => {
  const saved = recall('image-areas', '').split(',').filter(Boolean);
  return IMAGE_CHECKS.map(([id]) => id).filter((id) => !saved.length || saved.includes(id));
};

/** Which chosen screens an image can be laid over: only those of its own width. */
function shotScreens() {
  const chosen = chosenTargets();
  if (!chosen.length) return h('p', { class: 'muted small' }, 'None chosen: each image is checked at its own width, desktop in Chrome, tablet and mobile in Safari.');
  const widths = (state.shots ?? []).map((s) => Number(s.screen));
  const missed = widths.length ? chosen.filter((t) => !widths.some((w) => Math.abs(t.viewport.width - w) <= devices.sameWidth)) : [];
  return missed.length > 0 && h('p', { class: 'warning' }, `Not checked, as no image is as wide as the screen: ${missed.map((t) => `${t.device} · ${t.browser}`).join(', ')}. Add an image of that width.`);
}

async function checkShots(event) {
  event.preventDefault();
  const url = (state.shotUrl ?? '').trim();
  if (!state.shots?.length) return set({ error: 'Upload an image first' });
  if (!url) return set({ error: 'Type the Prod URL' });
  if (!state.imageAreas.length) return set({ error: 'Choose at least one thing to check' });
  // Together they must fit in one request.
  if (state.shots.reduce((sum, s) => sum + s.file.size, 0) > 120_000_000) return set({ error: 'The images are larger than 120 MB together. Check fewer at a time' });
  set({ busy: true, error: '' });
  try {
    const pictures = await Promise.all(state.shots.map(async (s) => ({ name: s.name, width: Number(s.screen), data: await base64(s.file) })));
    const { level, hidePopups, showBrowser, hide } = checkSettings();
    const chosen = chosenTargets();
    const targets = chosen.length ? chosen.map((t) => ({ id: t.id, custom: t.custom && { ...t.custom, browser: t.browser } })) : undefined;
    const { suiteId } = await api('/api/picture/check', { method: 'POST', json: { url, pictures, targets, areas: state.imageAreas, level, hidePopups, showBrowser, hide } });
    showSuite(suiteId, true);
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

function imageForm() {
  state.imageAreas ??= imageAreas();
  const shots = state.shots ?? [];
  return h(
    'form',
    { class: 'card pad stack versus', 'aria-label': 'Compare image vs site', novalidate: true, onsubmit: checkShots },
    heading('Compare image vs site'),
    dropZone(
      'Source images', 'image/*',
      shots.length ? 'Add another image' : 'Drop your image here, or click to choose',
      'PNG, JPG or WebP of how the page should look. The image is the source: the site is checked against it. Add one for each screen width.',
      takeShots, true,
    ),
    shots.map((shot, index) =>
      h(
        'div',
        { class: 'shot-row' },
        h('div', {}, h('strong', {}, shot.name), h('p', { class: 'muted small' }, `${shot.width} × ${shot.height}px`)),
        h('label', { class: 'field' }, 'Screen width (px)', h('input', {
          type: 'number', min: 240, max: 4000, value: shot.screen, 'aria-label': `Screen width for ${shot.name}`,
          oninput: (e) => (shot.screen = e.target.value),
        })),
        h('button', { type: 'button', class: 'btn', 'aria-label': `Remove ${shot.name}`, onclick: () => set({ shots: shots.filter((_, i) => i !== index), error: '' }) }, 'Remove'),
      ),
    ),
    shots.length > 0 && h('p', { class: 'muted small' }, 'The site is opened at this width. For an image saved at 2x, type half of its width.'),
    h('label', { class: 'field' }, 'Prod URL (the page to compare with the image)', h('input', { type: 'text', required: true, value: state.shotUrl ?? '', placeholder: 'https://www.example.com/page', oninput: (e) => (state.shotUrl = e.target.value) })),
    h('h3', {}, 'What to check'),
    h('div', { class: 'areas-grid' },
      IMAGE_CHECKS.map(([id, name, help]) =>
        tickBox(name, help, state.imageAreas.includes(id), (e) => {
          const areas = IMAGE_CHECKS.map(([a]) => a).filter((a) => (a === id ? e.target.checked : state.imageAreas.includes(a)));
          remember('image-areas', areas.join(','));
          set({ imageAreas: areas, error: '' });
        })),
    ),
    h('h3', {}, 'Devices and browsers'),
    shotScreens(),
    deviceChooser(),
    h('h3', {}, 'Options'),
    compareOptions(),
    alert(state.error),
    h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, state.busy ? 'Starting…' : 'Compare with image'),
  );
}

const tickBox = (label, help, checked, onchange) =>
  h('label', { class: 'level' }, h('input', { type: 'checkbox', checked, onchange }), h('span', {}, h('strong', {}, label), help && h('span', { class: 'muted small' }, help)));

/** How the pages are opened and judged, for both kinds of comparison. */
function compareOptions() {
  return [
    tickBox('Strict', 'List smaller differences in position and size', state.level === 'strict', (e) => {
      remember('level', e.target.checked ? 'strict' : 'standard');
      set({ level: e.target.checked ? 'strict' : 'standard' });
    }),
    tickBox('Hide cookie banners and pop-ups', '', state.hidePopups, (e) => {
      remember('popups', e.target.checked ? 'hide' : 'keep');
      set({ hidePopups: e.target.checked });
    }),
    h('label', { class: 'field' }, 'Also hide areas that always change (optional)', h('textarea', { rows: 2, value: state.hide, placeholder: '.carousel\n#ad', oninput: (e) => (remember('hide', e.target.value), (state.hide = e.target.value)) })),
    windowsSwitch(),
  ];
}

function versusForm() {
  state.versusAreas ??= versusAreas();
  const address = (label, key, placeholder) =>
    h('label', { class: 'field' }, label, h('input', { type: 'text', required: true, value: state[key] ?? '', placeholder, oninput: (e) => (state[key] = e.target.value) }));
  return [
    h(
      'form',
      { class: 'card pad stack versus', 'aria-label': 'Compare Stage vs Prod', novalidate: true, onsubmit: checkVersus },
      heading('Compare Stage vs Prod'),
      address('Stage URL (the page to check)', 'stageUrl', 'http://localhost:3001/'),
      address('Prod URL (the page that is correct)', 'prodUrl', 'https://www.example.com/about'),
      h('h3', {}, 'What to check'),
      h('div', { class: 'areas-grid' }, VERSUS_CHECKS.map(([id, name, help]) =>
        tickBox(name, help, state.versusAreas.includes(id), (e) => {
          const areas = VERSUS_CHECKS.map(([a]) => a).filter((a) => (a === id ? e.target.checked : state.versusAreas.includes(a)));
          remember('versus-areas', areas.join(','));
          set({ versusAreas: areas, error: '' });
        }))),
      h('h3', {}, 'Devices and browsers'),
      deviceChooser(),
      h('h3', {}, 'Options'),
      compareOptions(),
      alert(state.error),
      h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, state.busy ? 'Starting…' : 'Compare'),
    ),
  ];
}

/** What the site is compared with: an uploaded image, or another live page. */
function pictureView() {
  const mode = state.pictureMode;
  const choice = (id, label) =>
    h('button', { type: 'button', 'aria-pressed': String(mode === id), onclick: () => (remember('picture-mode', id), set({ pictureMode: id, error: '' })) }, label);
  return [
    h('div', { class: 'views compare-with', role: 'group', 'aria-label': 'Compare with' }, choice('image', 'Image vs site'), choice('versus', 'Stage vs Prod')),
    mode === 'versus' ? versusForm() : imageForm(),
  ];
}

/** What is wrong in an area of an image check, in the standard messages. */
const areaIssues = (r, most = 9) =>
  (r.issues ?? []).slice(0, most).map((x) =>
    h('span', { class: 'item' }, h('strong', {}, x.title), h('span', { class: 'muted small' }, `${x.element ? `“${x.element}”: ` : ''}${x.detail}`)));

/** How often each issue was found. */
function issueCounts(regions) {
  const counts = new Map();
  for (const r of regions) for (const { title } of r.issues ?? []) counts.set(title, (counts.get(title) ?? 0) + 1);
  return counts.size > 0 && h('p', { class: 'issue-counts', 'aria-label': 'Issues found' }, [...counts].sort((a, b) => b[1] - a[1]).map(([title, n]) => h('span', { class: 'tag minor' }, `${title}: ${n}`)));
}

const SECTION_STATUS = { major: ['must', 'Needs fixing'], minor: ['should', 'Small differences'], same: ['match', 'Matches'] };

/** The page section by section: what to look at first, and what is wrong in each part. */
function overviewCard({ sections, top, patterns }, showPlace, pairOf) {
  const tag = (status) => h('span', { class: `tag ${SECTION_STATUS[status][0]}` }, SECTION_STATUS[status][1]);
  const count = (status) => sections.filter((s) => s.status === status).length;
  const place = (p, title) => ({ label: title, at: p.at, site: p.site });
  const item = (f, about) =>
    h('button', { type: 'button', class: 'finding', onclick: () => showPlace(place(f.places[0], f.title)) },
      h('span', {}, h('strong', {}, f.title), about && h('span', { class: 'muted small' }, ` · ${about}`)),
      h('span', { class: 'small' }, f.comment));
  return h(
    'section',
    { class: 'card pad stack overview', 'aria-label': 'At a glance' },
    h('div', {}, h('h3', {}, 'At a glance'), h('p', { class: 'muted small' }, 'The page from top to bottom, held to your image. Click a comment to see it on both pictures.')),
    h('p', { class: 'overview-counts' }, ['major', 'minor', 'same'].map((s) => count(s) > 0 && h('span', { class: `tag ${SECTION_STATUS[s][0]}` }, `${plural(count(s), 'section')} ${{ major: 'to fix', minor: 'with small differences', same: 'as in your image' }[s]}`))),
    top.length > 0 && [h('h4', {}, 'Look at these first'), h('ol', { class: 'findings' }, top.map((t) => h('li', {}, item(sections[t.section].findings[t.finding], sections[t.section].name))))],
    patterns.length > 0 && [h('h4', {}, 'Likely one cause'), h('ul', { class: 'patterns' }, patterns.map((p) => h('li', {}, p)))],
    h('h4', {}, 'Section by section'),
    h('div', { class: 'parts' }, sections.map((s, i) =>
      h('details', { class: 'part' },
        h('summary', {}, h('strong', {}, `${i + 1}. ${s.name}`), tag(s.status), h('span', { class: 'muted small' }, s.findings.map((f) => f.title).join(', ') || 'As in your image')),
        s.findings.length > 0 && pairOf(s),
        h('ol', { class: 'findings' }, s.findings.map((f) =>
          h('li', {}, item(f),
            f.places.length > 1 && h('div', { class: 'places' }, h('span', { class: 'muted small' }, 'Also here:'),
              f.places.slice(1, 13).map((p) => h('button', { type: 'button', class: 'chip', title: p.detail, onclick: () => showPlace(place(p, f.title)) }, p.name))))))))),
  );
}

/** Broken images, script errors and sideways scrolling, found while checking a site against an image. */
function healthCard(rows) {
  if (!rows.length) return;
  const bad = rows.filter((r) => !r.ok);
  return h(
    'details',
    { class: 'help', open: bad.length > 0 },
    h('summary', {}, bad.length ? `Page health: ${plural(bad.length, 'problem')}` : 'Page health: no problems'),
    h('ul', {}, rows.map((r) => h('li', {}, h('strong', {}, `${r.ok ? '✓' : '✕'} ${r.property}`), `: ${r.ok || r.element === r.actual ? r.actual : `${r.element}, ${r.actual}`}`))),
  );
}

/** Removes finished reports for good: they are kept only in the app's memory, so nothing is saved afterwards. */
async function clearReports(what, question, id) {
  if (!confirm(question)) return;
  try {
    await api('/api/storage/clear', { method: 'POST', json: { what, id } });
    set({ results: await api('/api/results'), error: '' });
  } catch (error) {
    set({ error: error.message });
  }
}

function resultsView() {
  const list = state.results;
  const finished = (list ?? []).filter((item) => item.done);
  return [
    pageHeader(
      'Results',
      'Checks run since the app was started. Download a report to keep it.',
      h('button', {
        type: 'button', class: 'btn', disabled: !finished.length,
        title: 'Removes every finished report. Checks still running are kept.',
        onclick: () => clearReports('results', `Clear ${plural(finished.length, 'report')}? They are removed for good and are not saved anywhere. Reports you downloaded are not affected.`),
      }, 'Clear all reports'),
    ),
    alert(state.error),
    !list
      ? waitingCard()
      : !list.length
        ? emptyCard('No checks yet', 'Run a check from Pages and it appears here.', h('button', { type: 'button', class: 'btn primary', onclick: () => go('pages') }, 'Go to pages'))
        : h(
            'ul',
            { class: 'result-list', 'aria-label': 'Results' },
            list.map((item) =>
              h(
                'li',
                {},
                h('div', {}, h('strong', {}, item.title), h('span', { class: 'muted small' }, [date(item.checkedAt), item.url].filter(Boolean).join(' · '))),
                h(
                  'div',
                  { class: 'marks' },
                  !item.done && h('span', { class: 'tag minor' }, 'Running'),
                  item.ready > 0 && h('span', { class: 'tag match' }, `${item.ready} ready`),
                  item.review > 0 && h('span', { class: 'tag should' }, `${item.review} to review`),
                  item.failed > 0 && h('span', { class: 'tag must' }, `${item.failed} not ready`),
                ),
                h(
                  'button',
                  { type: 'button', class: 'btn', onclick: () => (item.type === 'suite' ? showSuite(item.id) : showRun(item.id)) },
                  'Open',
                ),
                h('button', {
                  type: 'button', class: 'btn', disabled: !item.done, 'aria-label': `Remove the report for ${item.title}`,
                  onclick: () => clearReports('result', `Remove the report for “${item.title}”? It is removed for good and is not saved anywhere.`, item.id),
                }, 'Remove'),
              ),
            ),
          ),
  ];
}

function devicesView() {
  const mode = (id, title, about) =>
    h(
      'label',
      { class: 'level' },
      h('input', { type: 'radio', name: 'devices', value: id, checked: state.deviceMode === id, onchange: () => (remember('devices', id), set({ deviceMode: id, error: '' })) }),
      h('span', {}, h('strong', {}, title), h('span', { class: 'muted small' }, about)),
    );
  return [
    pageHeader('Devices', 'Which screens each page and picture check runs on.', h('button', { type: 'button', class: 'btn', onclick: () => go('pages') }, 'Back to pages')),
    h(
      'section',
      { class: 'card pad stack' },
      h(
        'fieldset',
        { class: 'levels' },
        h('legend', {}, 'Screens'),
        mode('designs', 'The devices my designs are for', 'Each design or picture on its own device at its width: desktop in Chrome, tablet and mobile in Safari.'),
        mode('chosen', 'Screens and browsers I choose', 'Every selected page is checked on each of them, against the nearest design for that kind of device.'),
      ),
      state.deviceMode === 'chosen' && [deviceChooser(), !chosenTargets().length && h('p', { class: 'warning' }, 'Choose at least one screen.')],
      alert(state.error),
    ),
  ];
}

async function loadStorage() {
  try {
    set({ storage: await api('/api/storage'), error: '' });
  } catch (error) {
    set({ error: error.message });
  }
}

/** Asks first, removes, then shows what is left. */
async function clearStored(what, question, id) {
  if (!confirm(question)) return;
  try {
    const left = await api('/api/storage/clear', { method: 'POST', json: { what, id } });
    // "Everything" includes what this browser remembers: chosen settings, devices, the saved Figma limit notice.
    if (what === 'everything') {
      try {
        for (const key of Object.keys(localStorage)) if (key.startsWith('visual-compare') ) localStorage.removeItem(key);
        for (const key of Object.keys(sessionStorage)) if (key.startsWith('visual-compare') && key !== 'visual-compare-cleared') sessionStorage.removeItem(key);
      } catch {}
    }
    // Whatever was on screen may be gone: read it all again.
    sessionStorage.setItem('visual-compare-cleared', left.removed.length ? `Removed. A copy is kept in exports/.removed.` : 'Cleared.');
    location.hash = '#storage';
    location.reload();
  } catch (error) {
    set({ error: error.message });
  }
}

function storageView() {
  if (!state.storage) loadStorage();
  const stored = state.storage;
  // The "Cleared." note is shown once, not on every later visit to this screen.
  // Read once into state: the screen redraws several times while it loads.
  const waiting = sessionStorage.getItem('visual-compare-cleared');
  if (waiting) {
    sessionStorage.removeItem('visual-compare-cleared');
    state.clearedNote = waiting;
  }
  const note = state.clearedNote;
  const row = (name, detail, button) => h('tr', {}, h('td', {}, h('b', {}, name), h('span', { class: 'muted small source' }, detail)), h('td', {}, button));
  const remove = (label, what, question, disabled, id) =>
    h('button', { type: 'button', class: 'btn', 'aria-label': label, disabled, onclick: () => clearStored(what, question, id) }, 'Remove');
  return [
    pageHeader('Stored data', 'Everything the app keeps on this computer, and ways to remove it.', h('button', { type: 'button', class: 'btn', onclick: () => go('pages') }, 'Back to pages')),
    alert(state.error),
    note && h('p', { class: 'summary', role: 'status' }, note),
    !stored
      ? h('p', { class: 'muted' }, 'Reading…')
      : h(
          'section',
          { class: 'card pad stack narrow', 'aria-label': 'Stored data' },
          h('p', { class: 'small muted' }, stored.folder),
          !stored.exports.length && !(stored.pageLists ?? []).length && !stored.typography && !stored.results && !stored.copies && h('p', { class: 'summary', role: 'status' }, 'Nothing is stored. Everything has been cleared.'),
          h(
            'table',
            {},
            h(
              'tbody',
              {},
              stored.exports.map((id) => row(id, 'Imported page or components, with its designs and JSON', remove(`Remove ${id}`, 'export', `Remove “${id}”? A copy is kept in exports/.removed.`, false, id))),
              !stored.exports.length && row('No imports', 'Nothing has been imported', null),
              (stored.pageLists ?? []).map((l) => row(l.name, `Page list from Figma: ${plural(l.pages, 'page')}, ${plural(l.frames, 'frame')} (names only, no page data yet)`, remove(`Remove list ${l.name}`, 'lists', 'Remove the saved page list? Show pages will ask Figma again.', false))),
              row('Typography guide', stored.typography ? 'Imported' : 'None', remove('Remove typography guide', 'typography', 'Remove the typography guide for good?', !stored.typography)),
              row('Check results', `${stored.results} kept until the app stops`, remove('Remove check results', 'results', 'Forget all check results?', !stored.results)),
              row('Safety copies', `${stored.copies} copies of removed or combined pages`, remove('Delete safety copies', 'copies', 'Delete the safety copies for good? Removed pages can then not be brought back.', !stored.copies)),
            ),
          ),
          h(
            'div',
            { class: 'actions end' },
            h('button', { type: 'button', class: 'btn', disabled: !stored.exports.length, onclick: () => clearStored('exports', `Remove all ${stored.exports.length} import(s)? Copies are kept in exports/.removed.`) }, 'Remove all imports'),
            h('button', { type: 'button', class: 'btn primary', onclick: () => clearStored('everything', 'Delete EVERYTHING for good: all imports, designs, the typography guide, results, safety copies and your saved settings. This cannot be undone. Continue?') }, 'Clear everything'),
          ),
        ),
  ];
}

function settingsView() {
  return [
    pageHeader('Check settings', 'Used by every check you run.', h('button', { type: 'button', class: 'btn', onclick: () => go('pages') }, 'Back to pages')),
    h(
      'section',
      { class: 'card pad stack narrow' },
      scopeChooser(),
      !state.areas.length && h('p', { class: 'warning' }, 'Choose at least one thing to check.'),
      levelChooser(LEVELS),
      h(
        'label',
        { class: 'switch' },
        h('input', {
          type: 'checkbox',
          checked: state.hidePopups,
          onchange: (e) => {
            state.hidePopups = e.target.checked;
            remember('popups', e.target.checked ? 'hide' : 'keep');
          },
        }),
        h(
          'span',
          {},
          h('strong', {}, 'Hide cookie banners and pop-ups'),
          h('span', { class: 'muted small' }, 'On every screen size and browser, including banners that appear late. Nothing is clicked.'),
        ),
      ),
      h(
        'label',
        { class: 'field' },
        'Also hide these elements (CSS selectors, one per line)',
        h('textarea', {
          rows: 3,
          value: state.hide,
          placeholder: '#chat-widget\n.promo-bar',
          oninput: (e) => (remember('hide', e.target.value), (state.hide = e.target.value)),
        }),
      ),
      h(
        'label',
        { class: 'switch' },
        h('input', {
          type: 'checkbox',
          'aria-label': 'Click menus, tabs, accordions and carousels',
          checked: state.clicks,
          onchange: (e) => {
            remember('clicks', e.target.checked ? 'on' : 'off');
            set({ clicks: e.target.checked });
          },
        }),
        h(
          'span',
          {},
          h('strong', {}, 'Click menus, tabs, accordions and carousels'),
          h('span', { class: 'muted small' }, 'To see what opens and moves. Forms are not sent, the page may not send data or be left, and controls such as buy, delete or sign in are never clicked.'),
        ),
      ),
      state.clicks &&
        h(
          'label',
          { class: 'field' },
          'Also click these elements (CSS selectors, one per line)',
          h('textarea', {
            rows: 3,
            value: state.clickAlso,
            placeholder: '.play-video\n#open-filters',
            oninput: (e) => (remember('click-also', e.target.value), (state.clickAlso = e.target.value)),
          }),
        ),
      windowsSwitch(),
    ),
  ];
}

/** Reads a typography link, or waits while it is fetched from Figma. */
async function importTypography(link, token) {
  set({ busy: true, error: '', typographyStep: 'Reading the link' });
  try {
    const started = await api('/api/typography', { method: 'POST', json: { link, token, refresh: state.typographyRefresh === true } });
    if (started.jobId) {
      for (;;) {
        const job = await api(`/api/export/job?id=${encodeURIComponent(started.jobId)}`);
        if (job.status === 'error') throw new Error(job.error);
        if (job.status === 'done') break;
        set({ typographyStep: job.step });
        await new Promise((done) => setTimeout(done, 700));
      }
      figmaConnected = true;
    }
    state.typography = await api('/api/typography');
    set({ busy: false, typographyLink: '', typographyRefresh: false });
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

async function importTypographyFile(file) {
  set({ busy: true, error: '', typographyStep: 'Reading the file' });
  try {
    const link = state.typographyLink?.trim() ? `?link=${encodeURIComponent(state.typographyLink.trim())}` : '';
    state.typography = await api(`/api/typography/file${link}`, { method: 'POST', jsonText: await file.text() });
    set({ busy: false });
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** The JSON a guide was read from: where it is, and each file to look at. */
function guideFiles({ guide, folder, files }) {
  const reused = guide.source?.reused;
  const address = (name, more = '') => `/api/typography/file?name=${encodeURIComponent(name)}${more}`;
  return h(
    'section',
    { class: 'card checklist', 'aria-label': 'Typography JSON files' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, 'JSON files'),
      reused && h('p', { class: 'summary', role: 'status' }, 'Read from JSON that was already exported. Figma was not asked.'),
      h('p', { class: 'muted small path' }, folder),
      h(
        'button',
        {
          type: 'button',
          class: 'link',
          onclick: () => api('/api/typography/reveal', { method: 'POST', json: {} }).catch((error) => set({ error: error.message })),
        },
        'Open folder',
      ),
    ),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h(
          'tbody',
          {},
          files.map((file) => {
            const name = file.path.split('/').pop();
            return h(
              'tr',
              {},
              h('td', {}, h('b', {}, file.path), h('span', { class: 'muted small source' }, name === 'typography.json' ? 'The text styles checks are made against' : FILE_ABOUT[name] ?? '')),
              h('td', {}, `${Math.max(1, Math.round(file.size / 1024))} KB`),
              h(
                'td',
                {},
                h('a', { class: 'link', href: address(file.path), target: '_blank', rel: 'noreferrer', 'aria-label': `View ${file.path}` }, 'View'),
                ' · ',
                h('a', { class: 'link', href: address(file.path, '&download=1'), download: '', 'aria-label': `Download ${file.path}` }, 'Download'),
              ),
            );
          }),
        ),
      ),
    ),
  );
}

function typographyView() {
  const guide = state.typography?.guide;
  const link = h('input', {
    type: 'url', 'aria-label': 'Typography link in Figma', placeholder: 'https://www.figma.com/design/…?node-id=…', value: state.typographyLink ?? '',
    oninput: (e) => (state.typographyLink = e.target.value),
  });
  const token = h('input', { type: 'password', 'aria-label': 'Figma access token', autocomplete: 'off', placeholder: 'Figma access token' });
  const px = (n) => (n === undefined ? '–' : `${n}px`);
  return [
    pageHeader('Typography guide', 'The text styles every check is made against.'),
    alert(state.error),
    h(
      'form',
      {
        class: 'card pad stack narrow',
        onsubmit: (e) => {
          e.preventDefault();
          importTypography(state.typographyLink ?? '', token.value);
        },
      },
      h('h3', {}, 'Import from Figma (link or saved JSON file)'),
      h('label', {}, guide ? 'Replace with another link' : 'Link to your typography page or frame in Figma', link),
      !figmaConnected && h('label', {}, 'Figma access token (not needed for a link that is already exported)', token),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: state.typographyRefresh, onchange: (e) => (state.typographyRefresh = e.target.checked) }),
        'Ask Figma again, even if this link was already exported',
      ),
      h(
        'p',
        { class: 'small muted' },
        'In Figma, right-click the frame that shows your text styles and copy its link. A page text that uses a style of the same name is then expected to have that style’s font, size, weight, line height and letter spacing.',
      ),
      h('div', { class: 'entry-actions' }, h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, guide ? 'Import again' : 'Import guide')),
      state.busy && h('p', { class: 'small', role: 'status' }, state.typographyStep),
      dropZone('Typography export file', '.json,application/json', 'Or drop a saved Figma JSON file here, or click to choose', 'No API call. With the link filled in, only that layer is read from it', (file) => file && importTypographyFile(file)),
    ),
    guide &&
      h(
        'section',
        { class: 'card checklist', 'aria-label': 'Text styles in the guide' },
        h(
          'div',
          { class: 'card-head' },
          h('h3', {}, `${plural(guide.styles.length, 'text style')} from “${guide.name}”`),
          h('p', { class: 'muted small' }, `${guide.fileName} · imported ${date(guide.importedAt)} · used by every check from now on`),
          h(
            'button',
            {
              type: 'button',
              class: 'link',
              onclick: async () => {
                if (!confirm('Remove the typography guide? Checks then compare fonts with each page’s own design.')) return;
                try {
                  state.typography = await api('/api/typography', { method: 'DELETE' });
                  set({ error: '' });
                } catch (error) {
                  set({ error: error.message });
                }
              },
            },
            'Remove guide',
          ),
        ),
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, ['Text style', 'Font', 'Weight', 'Size', 'Line height', 'Letter spacing'].map((c) => h('th', {}, c)))),
            h(
              'tbody',
              {},
              guide.styles.map((s) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('b', {}, s.name), s.looks > 1 && h('span', { class: 'muted small source' }, `The guide shows ${s.looks} different looks; the commonest is used`)),
                  [s.fontFamily ?? '–', s.fontWeight ?? '–', px(s.fontSize), s.lineHeight === undefined ? 'auto' : px(s.lineHeight), px(s.letterSpacing)].map((v) => h('td', {}, String(v))),
                ),
              ),
            ),
          ),
        ),
      ),
    guide && guideFiles(state.typography),
  ];
}

/** The three-way check of text styles: the guide, the page's design and the site. */
function typographyCard(found, showPlace) {
  if (!found) return;
  const tone = (r) => (r.siteOk ? (r.designOk ? 'match' : 'should') : 'must');
  const words = (r) =>
    r.siteOk ? (r.designOk ? 'As expected' : 'Site is right, page design differs') : r.designOk ? 'Site is wrong' : r.design === r.site ? 'Site and page design differ from guide' : 'Both differ';
  const table = (label, heads, rows) =>
    h('div', { class: 'table-wrap' }, h('table', { 'aria-label': label }, h('thead', {}, h('tr', {}, heads.map((c) => h('th', {}, c)))), h('tbody', {}, rows)));
  const wrong = found.rows.filter((r) => !r.siteOk || !r.designOk);
  return h(
    'section',
    { class: 'card checklist typography', 'aria-label': 'Typography check' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, 'Typography check'),
      h('p', { class: 'muted small' }, found.guide ? `Guide: ${found.guide}. ${wrong.length ? `${wrong.length} of ${found.rows.length} values are not as expected.` : `All ${found.rows.length} values are as expected.`}` : 'No typography guide is set.'),
    ),
    found.absent.length > 0 &&
      h(
        'details',
        h('summary', {}, `In Figma but not on the site (${found.absent.length})`),
        table(
          'In Figma but not on the site',
          ['Text', 'Text style', 'Figma expects', 'Result'],
          found.absent.map((a) =>
            h(
              'tr',
              {},
              h('td', {}, h('button', { type: 'button', class: 'link', onclick: (e) => showPlace(a.place, e.currentTarget) }, a.text)),
              h('td', {}, a.style ?? '–'),
              h('td', {}, a.expected, a.fromGuide && h('span', { class: 'muted small source' }, 'from the guide')),
              h('td', {}, h('span', { class: 'tag should' }, 'Not on the site')),
            ),
          ),
        ),
      ),
    found.fonts.length > 0 &&
      h(
        'details',
        h('summary', {}, `Fonts in Figma that the site does not use (${found.fonts.length})`),
        table(
          'Fonts missing from the site',
          ['Font', 'Where in Figma', 'Result'],
          found.fonts.map((f) =>
            h(
              'tr',
              {},
              h('td', {}, h('b', {}, f.font)),
              h('td', {}, `${f.count}× in Figma: ${f.texts.join(', ')}`),
              h('td', {}, h('span', { class: 'tag should' }, 'No text on the site uses it')),
            ),
          ),
        ),
      ),
    found.rows.length > 0 &&
      table(
        'Text styles',
        ['Text style', 'Property', 'Guide expects', 'This page in Figma', 'Your site', 'Result'],
        // What is not as expected comes first.
        [...wrong, ...found.rows.filter((r) => r.siteOk && r.designOk)].map((r) =>
          h(
            'tr',
            {},
            h(
              'td',
              {},
              h('button', { type: 'button', class: 'link', onclick: (e) => showPlace({ ...r.place, expected: r.guide, actual: r.site }, e.currentTarget) }, r.style),
              h('span', { class: 'muted small source' }, `${plural(r.count, 'text')}: ${r.texts.join(', ')}`),
            ),
            h('td', {}, r.property),
            h('td', {}, h('b', {}, r.guide)),
            h('td', {}, !r.designOk && h('span', { class: 'tag should mark' }, '≠'), ' ', r.design),
            h('td', {}, h('span', { class: r.siteOk ? 'tag match mark' : 'tag must mark' }, r.siteOk ? '✓' : '✕'), ' ', r.site),
            h('td', {}, h('span', { class: `tag ${tone(r)}` }, words(r))),
          ),
        ),
      ),
    found.unnamed.length > 0 &&
      h(
        'details',
        {},
        h('summary', {}, `Text styles on this page that the guide does not have (${found.unnamed.length})`),
        h('p', { class: 'muted small' }, 'These are still checked against this page’s Figma JSON. The guide has no style of that name, so there is no second check. To add one, import the Figma frame that shows these styles under Typography guide.'),
        table(
          'Text styles missing from the guide',
          ['Text', 'Style in Figma', 'On your site', 'Looks like guide style'],
          found.unnamed.map((u) =>
            h(
              'tr',
              {},
              h('td', {}, h('button', { type: 'button', class: 'link', onclick: (e) => showPlace(u.place, e.currentTarget) }, u.text)),
              h('td', {}, u.style),
              h('td', {}, u.look),
              h('td', {}, u.matches.length ? u.matches.join(', ') : h('span', { class: 'tag should' }, 'No guide style')),
            ),
          ),
        ),
      ),
  );
}

/** Signs in, lists the pages of a file, and exports the chosen ones, each stored on its own. */
function connectFigma(event) {
  event.preventDefault();
  load(async () => {
    const done = await api('/api/figma/connect', { method: 'POST', json: { token: state.token ?? '', remember: state.remember !== false } });
    figmaConnected = true;
    figmaRemembered = done.remembered;
    return { token: '' };
  });
}

function loadFigmaPages(refresh = false) {
  load(async () => {
    const figmaPages = await api('/api/figma/pages', { method: 'POST', json: { link: state.browseLink ?? '', refresh } });
    return { figmaPages, picked: figmaPages.pages.filter((p) => p.frames.length).map((p) => p.id), pageResults: {} };
  });
}

/** One page at a time; a page already stored is not asked for again. */
async function exportPages() {
  const { fileKey, pages } = state.figmaPages;
  const chosenPages = pages.filter((p) => state.picked.includes(p.id));
  set({ busy: true, error: '', pageResults: {} });
  const mark = (id, text) => set({ pageResults: { ...state.pageResults, [id]: text } });
  for (const page of chosenPages) {
    mark(page.id, 'Exporting…');
    try {
      const link = `https://www.figma.com/design/${fileKey}?node-id=${page.id.replace(':', '-')}`;
      const started = await api('/api/export', { method: 'POST', json: { link } });
      if (started.jobId) await finished(started.jobId, state);
      mark(page.id, started.jobId ? 'Stored' : 'Already stored');
    } catch (error) {
      mark(page.id, 'Not exported');
      // A refusal (the limit, a bad token) would repeat for every page: stop here.
      set({ error: error.message });
      break;
    }
  }
  set({
    busy: false,
    pageList: await api('/api/pages').catch(() => state.pageList),
    storage: await api('/api/storage').catch(() => state.storage),
  });
}

const figmaSignIn = () =>
  figmaConnected
    ? h(
        'div',
        { class: 'connected' },
        h('span', {}, figmaRemembered ? '✓ Signed in. Kept in your Mac’s Keychain' : '✓ Signed in until the app stops'),
        h('button', { type: 'button', class: 'link', onclick: signOut }, 'Sign out'),
      )
    : h(
        'form',
        { class: 'stack', onsubmit: connectFigma },
        h('label', { class: 'field', title: 'Figma → Settings → Security → Personal access tokens, read access to file content' }, 'Figma access token', h('input', { type: 'password', autocomplete: 'off', value: state.token ?? '', oninput: (e) => (state.token = e.target.value) })),
        canRemember && h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: state.remember !== false, onchange: (e) => (state.remember = e.target.checked) }), 'Keep me signed in on this Mac (Keychain)'),
        h('p', { class: 'small muted' }, 'Use a token, never your Figma password. Create it in Figma: Settings → Security → Personal access tokens.'),
        h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, 'Connect'),
      );

function connectSection() {
  const list = state.figmaPages;
  const picked = state.picked ?? [];
  return [
    h(
      'section',
      { class: 'card pad stack narrow', 'aria-label': 'Sign in to Figma' },
      h('h3', {}, '1. Sign in'),
      figmaSignIn(),
    ),
    h(
      'section',
      { class: 'card pad stack narrow', 'aria-label': 'Pages in Figma' },
      h('h3', {}, '2. Choose pages and store them'),
      h('label', { class: 'field' }, 'Figma file link', h('input', { type: 'url', value: state.browseLink ?? '', placeholder: 'https://www.figma.com/design/…', oninput: (e) => (state.browseLink = e.target.value) })),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'button', class: 'btn', title: 'One Figma request the first time; the list is then kept', disabled: state.busy, onclick: () => loadFigmaPages() }, 'Show pages'),
        list && h('button', { type: 'button', class: 'link', disabled: state.busy, onclick: () => loadFigmaPages(true) }, 'Refresh from Figma'),
      ),
      list && h('p', { class: 'summary', role: 'status' }, `${list.name}: ${plural(list.pages.filter((p) => p.frames.length).length, 'page')} with frames${list.cached ? ' (kept list, Figma not asked)' : ''}`),
      list &&
        h(
          'ul',
          { class: 'plain' },
          // Separator pages ("---") hold no frames: nothing to store, so they are not listed.
          list.pages.filter((page) => page.frames.length).map((page) =>
            h(
              'li',
              {},
              h(
                'label',
                { class: 'switch' },
                h('input', {
                  type: 'checkbox', checked: picked.includes(page.id), disabled: state.busy || !page.frames.length,
                  onchange: (e) => set({ picked: e.target.checked ? [...picked, page.id] : picked.filter((id) => id !== page.id) }),
                }),
                `${page.name} (${plural(page.frames.length, 'frame')})`,
              ),
              state.pageResults?.[page.id] && h('span', { class: 'muted small' }, ` ${state.pageResults[page.id]}`),
              page.frames.length > 0 && h('details', { class: 'help' }, h('summary', {}, 'Frames'), h('p', { class: 'small' }, page.frames.map((f) => (f.width ? `${f.name} (${f.width} × ${f.height})` : f.name)).join(', '))),
            ),
          ),
        ),
      list && h('button', { type: 'button', class: 'btn primary', disabled: state.busy || !picked.length || !figmaConnected, onclick: exportPages }, `Export and store ${plural(picked.length, 'page')}`),
    ),
  ];
}

async function signOut() {
  try {
    await api('/api/figma/token', { method: 'DELETE' });
    figmaConnected = false;
    figmaRemembered = false;
    set({ error: '' });
  } catch (error) {
    set({ error: error.message });
  }
}

function figmaView() {
  return [
    pageHeader('Figma connection', 'Sign in, see the pages of a file, and store the ones you need.', h('button', { type: 'button', class: 'btn primary', onclick: openImport }, '+ Import from Figma')),
    alert(state.error),
    connectSection(),
    h(
      'section',
      { class: 'card pad stack narrow' },
      h('h3', {}, 'When the Figma API limit is used up'),
      h(
        'p',
        { class: 'small' },
        'Use the Visual Compare plugin: download it, unzip it, and in the Figma desktop app choose Plugins → Development → Import plugin from manifest → manifest.json. Then add the file it makes in the import panel.',
      ),
      h('div', {}, h('a', { class: 'btn', href: '/api/plugin.zip', download: '' }, 'Download the plugin')),
      dropZone('Plugin or Figma file', '.json,application/json', 'Drop a plugin export or file JSON here', '', (file) => (openImport(), importFile(file))),
    ),
  ];
}

// ---------------------------------------------------------------- one result

async function watch(id) {
  const mine = ++watching;
  const started = Date.now();
  while (mine === watching) {
    try {
      const run = await api(`/api/run?id=${encodeURIComponent(id)}`);
      if (run.status !== 'running') return set({ screen: 'result', run, error: '' });
      const step = document.querySelector('#step');
      if (step) step.textContent = `${run.step}… ${Math.round((Date.now() - started) / 1000)}s`;
      else set({ screen: 'result', run });
    } catch (error) {
      if (mine !== watching) return;
      if (error.status === 404) return set({ screen: 'result', run: { status: 'gone', error: error.message } });
      const step = document.querySelector('#step');
      if (step) step.textContent = error.message;
    }
    await new Promise((done) => setTimeout(done, 700));
  }
}

const matchText = (ratio) => (ratio === 0 ? '100%' : `${Math.min(99.99, Math.floor((1 - ratio) * 10000) / 100)}%`);

const VERDICTS = {
  passed: ['✓', 'Ready to release'],
  review: ['!', 'Review before release'],
  failed: ['✕', 'Not ready to release'],
};

function sizeNote({ sizeMatches, designSize, stageSize }, scale) {
  if (sizeMatches) return;
  const parts = [];
  for (const [side, more, less] of [['height', 'taller', 'shorter'], ['width', 'wider', 'narrower']]) {
    const by = Math.round((stageSize[side] - designSize[side]) / scale);
    if (by) parts.push(`${Math.abs(by)}px ${by > 0 ? more : less}`);
  }
  return `The site is ${parts.join(' and ')} than the design. The extra space counts as a difference.`;
}

const PRIORITIES = [['must', 'Must fix'], ['should', 'Should fix'], ['minor', 'Minor']];

/** A ring showing the share of compared values that match. */
function scoreRing(checks) {
  const totals = Object.entries(checks.summary).filter(([id]) => id !== 'pixels').map(([, value]) => value);
  const checked = totals.reduce((sum, t) => sum + t.checked, 0);
  if (!checked) return;
  const share = (checked - totals.reduce((sum, t) => sum + t.failed, 0)) / checked;
  const percentage = Math.floor(share * 100);
  const length = 2 * Math.PI * 46;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 104 104');
  for (const name of ['track', 'value']) {
    const circle = document.createElementNS(NS, 'circle');
    for (const [key, value] of Object.entries({ class: name, cx: 52, cy: 52, r: 46 })) circle.setAttribute(key, value);
    if (name === 'value') {
      circle.style.setProperty('--length', `${length}`);
      circle.style.strokeDasharray = `${length}`;
      circle.style.strokeDashoffset = `${length * (1 - share)}`;
    }
    svg.append(circle);
  }
  const number = h('strong', {}, `${percentage}%`);
  if (!calm.matches && !app.dataset.shown) {
    const started = performance.now();
    const count = (now) => {
      const part = Math.min(1, (now - started) / 1000);
      number.textContent = `${Math.round(percentage * (1 - (1 - part) ** 3))}%`;
      if (part < 1) requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
  }
  return h(
    'div',
    { class: 'ring', role: 'img', 'aria-label': `${percentage}% of checked values match` },
    svg,
    h('span', {}, number, h('small', {}, 'match')),
  );
}

const meter = (share) =>
  h(
    'span',
    { class: `meter ${share >= 0.95 ? '' : share >= 0.7 ? 'fair' : 'poor'}`, 'aria-hidden': 'true' },
    h('i', { style: { width: `${share * 100}%` } }),
  );

// Tag colour, label on one item, and wording after a count.
const STATUS = {
  match: ['match', 'Matches', 'matching'], differs: ['must', 'Differs', 'different'],
  missing: ['should', 'Not found', 'not found'], unchecked: ['minor', 'Not compared', 'not compared'],
};
const css = ([r, g, b, a]) => `rgba(${r}, ${g}, ${b}, ${a})`;
const swatches = (colors) =>
  colors?.length > 0 &&
  h('span', { class: 'chips', 'aria-hidden': 'true' }, colors.slice(0, 6).map((c) => h('i', { style: { background: c } })));

/** A small view of one part of the site's screenshot. */
function cropOf(address, size, box, scale) {
  const [width, height] = [Math.max(1, box.width * scale), Math.max(1, box.height * scale)];
  const zoom = Math.min(1, 180 / width, 120 / height);
  return h('span', {
    class: 'crop',
    'aria-hidden': 'true',
    style: {
      width: `${width * zoom}px`, height: `${height * zoom}px`, backgroundImage: `url("${address}")`,
      backgroundSize: `${size.width * zoom}px ${size.height * zoom}px`, backgroundPosition: `${-box.x * scale * zoom}px ${-box.y * scale * zoom}px`,
    },
  });
}

/** The alt text of every image on the site: those without it first, each shown. */
function altCard(rows, address, size, scale, showPlace, informs) {
  const kinds = [
    ['Missing', 'must', rows.filter((r) => !r.ok && r.property !== 'Alt text is empty')],
    ['Empty', 'should', rows.filter((r) => r.property === 'Alt text is empty')],
    ['Has alt text', 'match', rows.filter((r) => r.ok)],
  ];
  const [missing, empty, present] = kinds.map(([, , list]) => list.length);
  const line = ([label, tone, list]) =>
    list.map((r) =>
      h('li', {},
        r.site ? cropOf(address, size, r.site, scale) : h('span', { class: 'crop none' }),
        h('span', {},
          h('span', { class: `tag ${tone}` }, label),
          r.site ? h('button', { type: 'button', class: 'link', onclick: (e) => showPlace(r, e.currentTarget) }, r.element) : h('strong', {}, r.element),
          h('span', { class: 'small' }, r.actual),
          !r.ok && h('span', { class: 'muted small' }, `Expected: ${r.expected}`))));
  return h('section', { class: 'card pictures', 'aria-label': 'Alt text' },
    h('div', { class: 'card-head' },
      h('h3', {}, rows.length ? `Alt text: ${missing} missing, ${empty} empty, ${present} with alt text` : 'Alt text: no images that need it'),
      h('p', { class: 'muted small' }, `What a screen reader says for each image of the site. Images hidden from screen readers and CSS backgrounds are not listed.${informs ? ' Shown for information: Figma says nothing about alt text, so it does not change the result.' : ''}`)),
    missing + empty > 0 && h('ul', {}, line(kinds[0]), line(kinds[1])),
    present > 0 && h('details', { class: 'help' }, h('summary', {}, `Images with alt text (${present})`), h('ul', {}, line(kinds[2]))));
}

/** Every picture that is missing, broken, blurred, distorted or the wrong size, each shown. */
function picturesCard(rows, address, size, scale, showPlace) {
  if (!rows.length) return;
  const bad = rows.filter((r) => !r.ok);
  const kinds = [...new Set(bad.map((r) => r.property))];
  return h(
    'section',
    { class: 'card pictures', 'aria-label': 'Image problems' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, `Images: ${bad.length ? plural(bad.length, 'problem') : 'no problems'}`),
      h('p', { class: 'muted small' }, `Missing, not loading, different, pixelated, stretched, oversized, or not the designed size. ${plural(rows.length - bad.length, 'check')} passed.`),
    ),
    kinds.length > 0 && h('p', { class: 'extracted' }, kinds.map((kind) => h('span', { class: 'tag must' }, `${bad.filter((r) => r.property === kind).length} × ${kind}`))),
    bad.length > 0 &&
      h(
        'ul',
        {},
        bad.slice(0, 60).map((r) =>
          h(
            'li',
            {},
            r.site ? cropOf(address, size, r.site, scale) : h('span', { class: 'crop none muted small' }, 'Not on the site'),
            h(
              'span',
              {},
              h('span', { class: `tag ${/^(Oversized|Soft)/.test(r.property) ? 'should' : 'must'}` }, r.property),
              r.site || r.design ? h('button', { type: 'button', class: 'link', onclick: (e) => showPlace(r, e.currentTarget) }, r.element) : h('strong', {}, r.element),
              h('span', { class: 'small' }, r.actual),
              h('span', { class: 'muted small' }, `Expected: ${r.expected}`),
            ),
          ),
        ),
      ),
  );
}

/** What the page has that the design does not. */
function extrasCard(extras, showPlace, source = 'in Figma') {
  const kinds = [...new Set(extras.map((e) => e.kind))];
  return h(
    'section',
    { class: 'card extras', 'aria-label': `On the site, not ${source}` },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, `On the site, not ${source} (${extras.length})`),
      h('p', { class: 'muted small' }, extras.length ? 'For review. These do not change the result.' : 'Nothing extra was found in what was checked.'),
    ),
    kinds.map((kind) => {
      const own = extras.filter((e) => e.kind === kind);
      return h(
        'details',
        { open: own.length <= 8 },
        h('summary', {}, kind, h('span', { class: 'tag extra' }, String(own.length))),
        h(
          'ul',
          {},
          own.map((extra) =>
            h(
              'li',
              {},
              swatches(extra.swatch),
              h('span', { class: 'what' }, extra.value),
              h('span', { class: 'muted small' }, `${plural(extra.count, 'place')}`),
              h(
                'span',
                { class: 'places' },
                extra.places.slice(0, 4).map((place) =>
                  place.box
                    ? h('button', { type: 'button', class: 'chip', onclick: (e) => showPlace({ site: place.box }, e.currentTarget) }, place.element)
                    : h('span', { class: 'chip' }, place.element),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  );
}

/** States of components: one line for each value, in Figma and on the site. */
function stateList(items) {
  const title = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'state-list', 'aria-label': 'Hover and animation' },
      h('thead', {}, h('tr', {}, ['Component in Figma', 'What changes', 'Figma at rest', 'Figma expects', 'Your site', 'Result'].map((c) => h('th', {}, c)))),
      items.map((item) =>
        h(
          'tbody',
          {},
          item.values.map((v, i) =>
            h(
              'tr',
              {},
              i === 0 &&
                h(
                  'td',
                  { rowspan: item.values.length },
                  h('b', {}, item.value),
                  item.from && h('span', { class: 'muted small source' }, `Figma layer: ${item.from}`),
                  h('span', { class: 'muted small source' }, `Used ${item.uses}×`),
                ),
              h('td', {}, title(v.property)),
              h('td', {}, v.rest ? coloured(v.rest) : '–'),
              h('td', {}, h('b', {}, coloured(v.wanted))),
              h(
                'td',
                {},
                v.site === undefined
                  ? h('span', { class: 'muted' }, 'Not tested')
                  : [h('span', { class: v.ok ? 'tag match mark' : 'tag must mark' }, v.ok ? '✓' : '✕'), ' ', coloured(v.site)],
              ),
              i === 0 &&
                h(
                  'td',
                  { rowspan: item.values.length },
                  h('span', { class: `tag ${STATUS[item.status][0]}` }, STATUS[item.status][1]),
                  item.status === 'unchecked' && h('span', { class: 'muted small source' }, item.note),
                ),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Everything the Figma export contains, and what became of it. */
/** Where an item differs: each place on the page, what the design wants and what is there. */
function mismatchList(item) {
  return h(
    'details',
    { class: 'mismatches' },
    h('summary', {}, item.note),
    h(
      'ul',
      { class: 'small' },
      item.mismatches.map((m) =>
        h(
          'li',
          {},
          h('strong', {}, m.element || 'Element'),
          h('span', { class: 'muted' }, ` · ${AREA_NAMES[m.area] ?? m.area}${m.section ? ` · ${m.section}` : ''} · ${m.property}`),
          h('div', {}, 'Design: ', coloured(m.expected), '   Site: ', coloured(m.actual)),
          m.reason && h('div', { class: 'muted' }, m.reason),
          jsonPath(m) && h('div', { class: 'muted json' }, jsonPath(m)),
        ),
      ),
    ),
  );
}

/** Every value behind one line of the checks table. Clicking one marks its place on both pictures. */
function valuesOf(rows, showPlace) {
  let shown = rows.some((r) => !r.ok) ? 'differ' : 'all';
  const list = h('div', { class: 'values' });
  const filters = h('div', { class: 'values-filter' });
  const draw = () => {
    const wanted = rows.filter((r) => (shown === 'all' ? true : shown === 'differ' ? !r.ok : r.ok));
    filters.replaceChildren(
      ...[['differ', `Differ (${rows.filter((r) => !r.ok).length})`], ['match', `Matching (${rows.filter((r) => r.ok).length})`], ['all', `All (${rows.length})`]].map(([id, text]) =>
        h('button', { type: 'button', class: 'chip', 'aria-pressed': String(shown === id), onclick: () => ((shown = id), draw()) }, text),
      ),
    );
    list.replaceChildren(
      ...wanted.map((r) => {
        const place = r.design || r.site;
        return h(
          'div',
          { class: `value ${r.ok ? 'ok' : 'bad'}` },
          place
            ? h('button', { type: 'button', class: 'link', onclick: (e) => {
                for (const other of list.querySelectorAll('button.link')) other.removeAttribute('aria-current');
                e.currentTarget.setAttribute('aria-current', 'true');
                showPlace(r, e.currentTarget);
              } }, r.element || 'Element')
            : h('strong', {}, r.element || 'Element'),
          h('span', { class: 'muted small' }, r.section ? ` · ${r.section}` : ''),
          h('div', { class: 'small' }, 'Design: ', coloured(r.expected), '   Site: ', coloured(r.actual)),
          r.reason && h('div', { class: 'muted small' }, r.reason),
        );
      }),
      !wanted.length && h('p', { class: 'muted small' }, 'None.'),
    );
  };
  draw();
  return h('div', {}, filters, list);
}

/** Every check that ran, with its status: how many values matched, differed, or were not compared. */
function coverageCard(coverage, url, rows = [], showPlace) {
  // What a full check needs: real design values (Figma JSON), a reference picture, and the live site.
  const fromPicture = coverage.some((c) => c.skipped?.startsWith('The design is a picture'));
  const needs = [
    [!fromPicture, 'Design values from the Figma JSON', fromPicture ? 'This design was read from a screenshot, so its sizes, fonts and colours are guesses. Import the Figma plugin JSON for this page.' : 'Real colours, fonts, sizes and spacing from Figma.'],
    [true, 'Reference picture', 'The PNG from Figma. Used only for the visual match, never for values.'],
    [Boolean(url), 'Live site', url || 'Not set'],
  ];
  const total = (key) => coverage.reduce((n, c) => n + (c[key] ?? 0), 0);
  const status = (c) => (c.skipped ? ['minor', 'Not compared'] : c.differs ? ['must', 'Differs'] : ['match', 'Matches']);
  return h(
    'section',
    { class: 'card checklist coverage', 'aria-label': 'Checks and status' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, 'Every check and its status'),
      h('p', { class: 'muted small' }, `${total('matched')} values match, ${total('differs')} differ. Compared only between the Figma JSON and the live site.`),
    ),
    h(
      'ul',
      { class: 'needs' },
      needs.map(([ok, name, note]) =>
        h('li', {}, h('span', { class: ok ? 'tag match mark' : 'tag must mark' }, ok ? '✓' : '✕'), ' ', h('strong', {}, name), h('div', { class: 'muted small' }, note)),
      ),
    ),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ['Check', 'What', 'Matching', 'Different', 'Status'].map((c) => h('th', {}, c)))),
        h(
          'tbody',
          {},
          coverage.flatMap((c) => {
            const [tone, label] = status(c);
            const own = c.skipped ? [] : rows.filter((r) => r.area === c.area && r.property === c.property);
            const detail = own.length && showPlace ? h('tr', { class: 'values-row', hidden: true }, h('td', { colspan: '5' }, valuesOf(own, showPlace))) : undefined;
            const toggle = detail && h(
              'button',
              {
                type: 'button', class: 'link', 'aria-expanded': 'false', title: 'List every value, and mark it on both pictures',
                onclick: (e) => {
                  detail.hidden = !detail.hidden;
                  e.currentTarget.setAttribute('aria-expanded', String(!detail.hidden));
                },
              },
              `${c.property} ▾`,
            );
            const row = h(
              'tr',
              {},
              h('td', {}, AREA_NAMES[c.area] ?? c.area),
              h('td', {}, toggle ?? c.property),
              h('td', {}, c.skipped ? '–' : String(c.matched)),
              h('td', {}, c.skipped ? '–' : String(c.differs)),
              h('td', {}, h('span', { class: `tag ${tone}` }, label), c.skipped && h('span', { class: 'muted small source' }, c.skipped)),
            );
            return detail ? [row, detail] : [row];
          }),
        ),
      ),
    ),
  );
}

function checklistCard(inventory, source = 'In Figma') {
  const groups = [...new Set(inventory.map((i) => i.group))];
  const count = (list, status) => list.filter((i) => i.status === status).length;
  return h(
    'section',
    { class: 'card checklist', 'aria-label': 'Figma checklist' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, 'Figma checklist'),
      h('p', { class: 'muted small' }, 'Every colour, gradient, effect, font and component in your export, with its final result.'),
    ),
    groups.map((group) => {
      const own = inventory.filter((i) => i.group === group);
      return h(
        'details',
        // What differs, and what Figma has but the site lacks, is shown without being asked for.
        { open: count(own, 'differs') > 0 || count(own, 'missing') > 0 },
        h(
          'summary',
          {},
          `${group} (${own.length})`,
          Object.entries(STATUS).map(([status, [tone, , counted]]) => count(own, status) > 0 && h('span', { class: `tag ${tone}` }, `${count(own, status)} ${counted}`)),
        ),
        own.some((i) => i.values) ? stateList(own) : h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, [source, 'Used', 'Result', 'Detail'].map((c) => h('th', {}, c)))),
            h(
              'tbody',
              {},
              own.map((item) =>
                h(
                  'tr',
                  {},
                  h('td', {}, swatches(item.swatch), item.value),
                  h('td', {}, item.uses ? `×${item.uses}` : '–'),
                  h('td', {}, h('span', { class: `tag ${STATUS[item.status][0]}` }, STATUS[item.status][1])),
                  h('td', {}, item.mismatches?.length ? mismatchList(item) : item.note),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  );
}

const STATES_SHOWN = [['hover', 'Hover'], ['pressed', 'Active'], ['focus', 'Focus']];

/** Where in the exported data a value is written. */
const jsonPath = (at) => (at.layer && at.json ? `${at.file ?? 'layers.json'} → layer “${at.layer.name}” (id ${at.layer.id}) → ${at.json}` : '');

/** A line of text with a square of each colour it names. */
const coloured = (text) =>
  String(text)
    .split(/(#[0-9a-f]{6}(?: \d+%)?)/i)
    .map((part, i) => {
      if (i % 2 === 0) return part;
      const [hex, percent] = part.split(' ');
      const alpha = percent ? Math.round((parseInt(percent, 10) / 100) * 255).toString(16).padStart(2, '0') : '';
      return h('span', { class: 'colour' }, h('i', { style: { background: `${hex}${alpha}` } }), part);
    });

/** What the Figma data says one state of an element should look like. */
function expectedCell(element) {
  const designs = STATES_SHOWN.flatMap(([state, name]) => (element.verified?.[state]?.design ? [[name, element.verified[state].design]] : []));
  if (!designs.length) return h('td', { class: 'muted' }, 'No design for this in Figma');
  return h(
    'td',
    { class: 'expected' },
    designs.map(([name, design]) =>
      h(
        'div',
        { class: 'design-state' },
        h('strong', {}, name),
        design.from && h('span', { class: 'muted small source' }, design.from),
        design.values.map((v) => h('div', {}, h('b', {}, `${v.property}: `, coloured(v.wanted)), h('span', { class: 'muted small source' }, 'at rest ', coloured(v.rest)))),
        !design.values.length && h('div', {}, 'No change from rest'),
        design.same.length > 0 && h('span', { class: 'muted small source' }, 'Unchanged: ', coloured(design.same.join(', '))),
      ),
    ),
  );
}

/** What the mouse and clicks showed, what it was checked against, and the person's verdict. */
function movementCard(motion, runId) {
  const reacts = (item) => STATES_SHOWN.some(([state]) => item.changes[state]?.length);
  // Elements that react come first; the others still need to be confirmed.
  const elements = motion.elements.map((item, index) => ({ ...item, index })).sort((a, b) => Number(reacts(b)) - Number(reacts(a)));
  const hovering = elements.filter((e) => e.changes.hover);
  const clicks = motion.clicks ?? [];
  const openers = clicks.filter((c) => c.window);
  const failed = elements.filter((item) => STATES_SHOWN.some(([s_]) => item.verified?.[s_]?.ok === false));
  const note = h('p', { class: 'summary', role: 'status', hidden: true });
  /** Saves a verdict; the next check reports against it. */
  async function judge(buttons, body, done) {
    for (const button of buttons) button.disabled = true;
    try {
      const saved = await api('/api/states/approve', { method: 'POST', json: { runId, ...body } });
      done();
      note.textContent = saved.verdict === 'wrong'
        ? 'Saved as not working. It stays in every later report until it changes or you mark it as working.'
        : `Saved as expected: ${plural(saved.elements, 'element')}, ${plural(saved.clicks, 'click')}, ${plural(saved.animations, 'animation')}. Later checks report any change.`;
    } catch (error) {
      note.textContent = error.message;
    }
    for (const button of buttons) button.disabled = false;
    note.hidden = false;
  }
  function verdict(label, body, current) {
    const works = h('button', { type: 'button', class: 'btn works', 'aria-label': `Works as expected: ${label}`, 'aria-pressed': String(current === 'works') }, '✓ Works');
    const wrong = h('button', { type: 'button', class: 'btn wrong', 'aria-label': `Not working: ${label}`, 'aria-pressed': String(current === 'wrong') }, '✕ Not working');
    const choose = (button, value) => () =>
      judge([works, wrong], { ...body, verdict: value }, () => {
        works.setAttribute('aria-pressed', String(button === works));
        wrong.setAttribute('aria-pressed', String(button === wrong));
      });
    works.addEventListener('click', choose(works, 'works'));
    wrong.addEventListener('click', choose(wrong, 'wrong'));
    return h('div', { class: 'verdict-buttons' }, works, wrong);
  }
  const proof = (kind, index, state, alt) => {
    const address = `/api/evidence?id=${encodeURIComponent(runId)}&kind=${kind}&n=${index}&state=${state}`;
    return h('a', { href: address, target: '_blank', rel: 'noreferrer' }, h('img', { class: `proof ${kind}`, src: address, alt, loading: 'lazy' }));
  };
  const cell = (item, state, name) => {
    const changes = item.changes[state];
    if (!changes) return h('td', { class: 'muted' }, 'Not tested');
    const found = item.verified?.[state];
    return h(
      'td',
      {},
      found
        ? h('span', { class: found.ok ? 'tag match' : 'tag must' }, `${found.ok ? 'Matches' : 'Differs'} ${found.by === 'Figma' ? 'Figma' : 'approved'}`)
        : h('span', { class: changes.length ? 'tag extra' : 'tag should' }, changes.length ? 'Reacts' : 'No effect'),
      item.pictures.includes(state) && proof('state', item.index, state, `${item.label}: ${name}`),
      (found?.design?.values ?? [])
        .filter((v) => v.site !== undefined)
        .map((v) => [
          h('div', { class: 'compared' }, h('span', { class: v.ok ? 'tag match' : 'tag must' }, v.ok ? '✓' : '✕'), h('span', {}, `${v.property}: `, coloured(v.site))),
          v.note && h('p', { class: 'small' }, coloured(v.note)),
        ]),
      changes.map((c) => h('div', { class: found?.design ? 'muted small' : '' }, c)),
    );
  };
  // Only the states that were tried get a column.
  const tested = STATES_SHOWN.filter(([state]) => elements.some((e) => e.changes[state]));
  const table = (label, heads, rows) =>
    h('div', { class: 'table-wrap tall' }, h('table', { 'aria-label': label }, h('thead', {}, h('tr', {}, heads.map((c) => h('th', {}, c)))), h('tbody', {}, rows)));
  const approveAll = h('button', { type: 'button', class: 'btn primary' }, 'Everything works as expected');
  approveAll.addEventListener('click', () => judge([approveAll], { animations: true, verdict: 'works' }, () => (approveAll.textContent = 'Saved')));
  return h(
    'section',
    { class: 'card movement', 'aria-label': 'Hover, active and animation' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', {}, tested.length > 1 || motion.animations.length ? 'Mouse actions: hover, active, focus, clicks and animation' : 'Mouse actions: hover and clicks'),
      h(
        'p',
        { class: 'muted small' },
        [
          `Hovered with the mouse: ${hovering.length}, of which ${hovering.filter((e) => e.changes.hover.length).length} react.`,
          motion.clicks ? `Clicked: ${clicks.length}, of which ${clicks.filter((c) => c.result === 'reacts').length} react.` : 'Clicking was off.',
          openers.length ? `Windows that should open: ${openers.filter((c) => c.window.opened).length} of ${openers.length} did.` : '',
          failed.length ? `Differ from what is expected: ${failed.length}.` : '',
          motion.skipped ? `Could not be reached: ${motion.skipped}.` : '',
        ].filter(Boolean).join(' '),
      ),
    ),
    motion.touch &&
      h('p', { class: 'warning' }, 'This screen is a phone or tablet, which has no hover. To test hover, check a desktop design, or choose a desktop screen under Devices.'),
    !motion.forced && !motion.touch && tested.length > 1 && h('p', { class: 'muted small' }, 'Active and focus can only be tested in Chrome.'),
    h('p', { class: 'small' }, 'Look at each picture and say whether it works. “Works” and “Not working” are both remembered and checked next time.'),
    (elements.length > 0 || motion.animations.length > 0) && h('div', { class: 'entry-actions' }, approveAll),
    note,
    h(
      'details',
      { open: elements.length > 0 },
      h('summary', {}, `Hover and states (${elements.length})`),
      table(
        'States',
        ['Element', 'At rest', 'Expected (Figma JSON)', ...tested.map(([, name]) => `${name} on the site`), 'Your verdict'],
        elements.map((item) =>
          h(
            'tr',
            {},
            h(
              'td',
              {},
              item.label,
              item.similar > 1 && h('span', { class: 'muted small' }, `and ${item.similar - 1} like it`),
              item.duration > 0 && h('span', { class: 'muted small' }, `${item.duration}ms`),
              item.review === 'wrong' && h('span', { class: 'tag must' }, 'Marked not working'),
            ),
            h('td', {}, item.pictures.includes('rest') && proof('state', item.index, 'rest', `${item.label}: at rest`)),
            expectedCell(item),
            tested.map(([state, name]) => cell(item, state, name)),
            h('td', {}, verdict(item.label, { keys: [item.key] }, item.review)),
          ),
        ),
      ),
    ),
    motion.clicks &&
      h(
        'details',
        { open: clicks.length > 0 },
        h('summary', {}, `Clicks (${clicks.length})`),
        h('p', { class: 'muted small' }, 'Menus, tabs, accordions, carousels and elements you listed. Forms are not sent, and the page may not send data or be left.'),
        table(
          'Clicks',
          ['Control', 'Expected', 'Before', 'After the click', 'What happened', 'Your verdict'],
          clicks.map((click, index) =>
            h(
              'tr',
              {},
              h('td', {}, click.label, click.similar > 1 && h('span', { class: 'muted small' }, `and ${click.similar - 1} like it`)),
              h('td', {}, click.window ? 'A window opens' : 'It opens or changes something'),
              h('td', {}, proof('click', index, 'before', `${click.label}: before the click`)),
              h('td', {}, proof('click', index, 'after', `${click.label}: after the click`)),
              h(
                'td',
                {},
                click.window
                  ? h('span', { class: click.window.opened ? 'tag match' : 'tag must' }, `Window opened: ${click.window.opened ? 'True' : 'False'}`)
                  : h('span', { class: click.result === 'nothing' ? 'tag must' : click.result === 'blocked' ? 'tag should' : 'tag match' },
                    click.result === 'nothing' ? 'Nothing happened' : click.result === 'blocked' ? 'Stopped' : click.result === 'current' ? 'Already showing' : 'Reacts'),
                [...click.changes, ...click.motion].map((c) => h('div', {}, c)),
              ),
              h('td', {}, verdict(click.label, { clickKeys: [click.key] }, click.review)),
            ),
          ),
        ),
      ),
    motion.animations.length > 0 && h(
      'details',
      { open: motion.animations.length <= 8 },
      h('summary', {}, `Animations (${motion.animations.length})`),
      table(
        'Animations',
        ['Element', 'Animation', 'Duration', 'Repeats', 'Check'],
        motion.animations.map((a) =>
          h(
            'tr',
            {},
            h('td', {}, a.label),
            h('td', {}, a.name, (a.keyframes || a.properties.length > 0) && h('span', { class: 'muted small' }, a.keyframes || a.properties.join(', '))),
            h('td', {}, `${a.duration}ms`),
            h('td', {}, a.repeats),
            h('td', {}, a.approved ? 'Approved before' : h('span', { class: 'tag extra' }, 'Not verified')),
          ),
        ),
      ),
    ),
  );
}

const REVIEW_TEXT = {
  approved: 'Approved: these differences are accepted for this screen.',
  rejected: 'Rejected: these differences must be fixed on the site.',
  changed: 'Approved before, but there are new differences since. Review them again.',
  pending: 'Figma is the baseline. Approve the differences that are fine, or reject them so they are fixed.',
};

/** Approve or reject what differs from Figma. The decision is saved in references/approvals.json, which is committed, so GitHub sees it. */
function reviewCard(run) {
  const review = run.review;
  // A decision is kept with the Figma design, which an image or a live page does not have.
  if (!review || review.state === 'clean' || !run.design.exportId) return null;
  const decide = async (body) => {
    try {
      const saved = await api('/api/review', { method: 'POST', json: { id: run.id, ...body } });
      set({ run: { ...state.run, review: saved } });
    } catch (error) {
      set({ error: error.message });
    }
  };
  const note = h('input', { type: 'text', placeholder: 'Why (optional)', 'aria-label': 'Note for this decision', maxlength: 500, value: review.note ?? '' });
  const decided = review.state === 'approved' || review.state === 'rejected';
  return h(
    'section',
    { class: `card pad stack review ${review.state}`, 'aria-label': 'Review' },
    h('h3', {}, 'Review against Figma'),
    h('p', { class: review.state === 'rejected' ? 'alert' : 'muted', role: 'status' }, REVIEW_TEXT[review.state]),
    review.at && decided && h('p', { class: 'muted small' }, `${review.by ? `${review.by}, ` : ''}${new Date(review.at).toLocaleString()}${review.note ? ` · ${review.note}` : ''}`),
    h(
      'div',
      { class: 'actions' },
      note,
      h('button', { type: 'button', class: 'btn primary', disabled: review.state === 'approved', onclick: () => decide({ decision: 'approved', note: note.value }) }, 'Approve'),
      h('button', { type: 'button', class: 'btn', disabled: review.state === 'rejected', onclick: () => decide({ decision: 'rejected', note: note.value }) }, 'Reject'),
      decided && h('button', { type: 'button', class: 'btn', onclick: () => decide({ clear: true }) }, 'Undo'),
    ),
    h('p', { class: 'muted small' }, 'Saved with the design in references/. Commit it, and the GitHub check uses it. ', h('button', { type: 'button', class: 'link', onclick: () => go('github') }, 'Connect GitHub to approve or reject pull requests')),
  );
}

function resultView(run) {
  const { result, scale, checks } = run;
  const { regions, designSize, stageSize } = result;
  // Content that had moved was lined up first: the two were compared row for row.
  const lined = Boolean(result.shifts);
  const union = { width: Math.max(designSize.width, stageSize.width), height: Math.max(designSize.height, stageSize.height) };
  let selected; // a pixel area
  let focus; // an issue from the checks
  const css = (n) => Math.round(n / scale);

  const place = (r, size) => ({
    left: `${(r.x / size.width) * 100}%`,
    top: `${(r.y / size.height) * 100}%`,
    width: `${(r.width / size.width) * 100}%`,
    height: `${(r.height / size.height) * 100}%`,
  });
  // The number sits above its box, except at the very top of the image.
  const areaClass = (r, size) => (r.y / size.height < 0.04 ? 'box inside' : 'box');
  // A picture check knows where each area of the picture ended up on the site.
  const areaBoxes = (size, side) =>
    regions.map((r, i) => {
      const at = (side === 'site' && r.site) || r;
      return h('div', { class: areaClass(at, size), 'data-area': i, style: place(at, size) }, h('span', {}, String(i + 1)));
    });
  const designName = run.versus ? 'Prod page' : run.visualOnly ? 'Your image' : 'Figma design';
  // The issues of a picture check from major to small, and how many of them are marked.
  const ranked = (result.overview?.ranked ?? []).map(({ section, finding }) => ({ ...result.overview.sections[section].findings[finding], part: result.overview.sections[section].name }));
  const majors = ranked.filter((f) => f.major).length;
  let shownIssues = majors || ranked.length;
  let atIssue; // the issue the slider stopped at
  /** Every issue's boxes, made once: the slider only shows and hides them, so that it moves without delay. */
  let issueMarks = [];
  const issueBoxes = (size, side) => {
    const boxes = new Map();
    ranked.forEach((f, i) => {
      for (const [n, p] of f.places.slice(0, 12).entries()) {
        const rect = side === 'site' ? p.site : p.at;
        const key = [rect.x, rect.y, rect.width, rect.height].join();
        const box = boxes.get(key) ?? { rect, issues: [] };
        // The number stands once for an issue, as it would cover the text beside its other places.
        if (!box.issues.some((x) => x.i === i)) box.issues.push({ i, major: f.major, named: n === 0 });
        boxes.set(key, box);
      }
    });
    const made = [...boxes.values()].map(({ rect, issues }) => {
      const label = h('span', {});
      return { issues, label, state: '', element: h('div', { class: `${areaClass(rect, size)} issue`, style: place(rect, size) }, label) };
    });
    made.forEach(paintIssue);
    issueMarks.push(...made);
    return made.map((m) => m.element);
  };
  /** Shows a box when one of its issues is up to the slider. One text can have several, so its box carries all their numbers. */
  function paintIssue(mark) {
    const on = mark.issues.filter((x) => x.i < shownIssues);
    const label = on.some((x) => x.named) ? on.map((x) => x.i + 1).join(', ') : '';
    const major = on.some((x) => x.major);
    const current = on.some((x) => x.i === atIssue);
    const state = [on.length > 0, label, major, current].join('|');
    if (state === mark.state) return;
    mark.state = state;
    mark.element.hidden = !on.length;
    mark.element.classList.toggle('small-issue', !major);
    mark.element.classList.toggle('selected', current);
    mark.element.classList.toggle('current', current);
    mark.label.hidden = !label;
    mark.label.textContent = label;
  }
  /** Marks the chosen issue; with no layer data, every issue up to the slider, or every differing area, is marked. */
  const marks = (size, side) => {
    if (!focus && ranked.length) return [issueBoxes(size, side), selected !== undefined && areaBoxes(size, side)[selected]];
    if (!focus) return !checks && areaBoxes(size, side);
    const ours = side === 'site' ? 'Site' : run.versus ? 'Prod' : 'Figma';
    const value = side === 'site' ? focus.actual : focus.expected;
    const box = (rect, css, label) => {
      const scaled = { x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale };
      const inside = scaled.y / size.height < 0.03;
      return h('div', { class: `box ${css}${inside ? ' inside' : ''}`, style: place(scaled, size) }, label && h('span', {}, label));
    };
    // A text too long for a label is in the list below.
    // Say what is measured, so a button's size, its padding and a text's font size are never mistaken for one another.
    const what = focus.property ? ` ${focus.property.toLowerCase()}` : '';
    const label = focus.named ? value : value && value.length <= 40 ? `${ours}${what}: ${value}` : ours;
    const spacing = focus.gap?.[side];
    if (spacing) {
      const [a, b] = spacing;
      const across = focus.gap.axis === 'x';
      // The strip between the end of the first and the start of the second.
      const from = across ? a.x + a.width : a.y + a.height;
      const to = across ? b.x : b.y;
      const low = Math.max(across ? a.y : a.x, across ? b.y : b.x);
      const high = Math.min(across ? a.y + a.height : a.x + a.width, across ? b.y + b.height : b.x + b.width);
      const [start, end] = high > low ? [low, high] : [across ? a.y : a.x, across ? a.y + a.height : a.x + a.width];
      const strip = across
        ? { x: Math.min(from, to), y: start, width: Math.abs(to - from), height: end - start }
        : { x: start, y: Math.min(from, to), width: end - start, height: Math.abs(to - from) };
      return [a.width && a.height ? box(a, 'part') : null, b.width && b.height ? box(b, 'part') : null, box(strip, 'selected focus band', label)];
    }
    const rect = side === 'site' ? focus.site : focus.design;
    return rect ? box(rect, 'selected focus', label) : null;
  };
  // Never larger than real size, and both screenshots share one scale.
  const shot = (size, ...children) =>
    h(
      'div',
      { class: 'shot', 'data-width': (size.width / union.width) * 100, 'data-max': size.width / scale, style: { width: `${(size.width / union.width) * 100}%`, maxWidth: `${size.width / scale}px` } },
      children,
    );
  const pane = (title, content) => h('section', { class: 'card pane' }, h('h3', {}, title), h('div', { class: 'scroller' }, content));
  const picture = (kind, id, alt, props = {}) => h('img', { src: image(kind, id), alt, draggable: 'false', ...props });

  const panes = h('div', { class: 'panes' });
  const range = h('input', { type: 'range', min: 0, max: 100, value: state.wipe, oninput: (e) => wipe(Number(e.target.value)) });
  const rangeBox = h('label', { class: 'range' }, 'Divider', range);

  const issueNote = h('p', { class: 'issue-note', role: 'status' });
  const issueRange = h('input', { type: 'range', min: 1, max: Math.max(1, ranked.length), step: 'any', value: shownIssues, 'aria-label': 'Issues shown, from major to small',
    // The handle follows the hand; the issue changes when it passes the next one.
    oninput: (e) => showIssues(Math.round(Number(e.target.value))),
    onchange: (e) => (e.target.value = shownIssues),
    onkeydown: (e) => {
      const to = { ArrowRight: shownIssues + 1, ArrowUp: shownIssues + 1, ArrowLeft: shownIssues - 1, ArrowDown: shownIssues - 1, PageUp: shownIssues + 5, PageDown: shownIssues - 5, Home: 1, End: ranked.length }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      const count = Math.min(ranked.length, Math.max(1, to));
      e.target.value = count;
      showIssues(count);
    } });
  const issueCount = h('b', {});
  const issueBar = h('div', { class: 'card issue-bar' },
    h('div', { class: 'range' }, h('span', {}, 'Major'), issueRange, h('span', {}, 'Small'), issueCount), issueNote);

  function sayIssues() {
    const f = ranked[atIssue];
    issueCount.textContent = `${shownIssues} of ${plural(ranked.length, 'issue')}`;
    issueRange.setAttribute('aria-valuetext', `${shownIssues} of ${ranked.length}${f ? `: ${f.title}` : ''}`);
    issueNote.replaceChildren(...(f
      ? [h('span', { class: `tag ${f.major ? 'must' : 'should'}` }, f.major ? 'Major' : 'Small'), h('strong', {}, `${atIssue + 1}. ${f.title}`), h('span', { class: 'muted' }, f.part), h('span', {}, f.comment)]
      : [h('span', { class: 'muted' }, `${majors} major (red) and ${ranked.length - majors} small (amber). Move the slider to go through them, the most important first.`)]));
  }

  /** Marks the issues up to this one, and goes to it on both pictures. */
  function showIssues(count) {
    if (count === shownIssues && atIssue === count - 1) return;
    shownIssues = count;
    atIssue = count - 1;
    if (focus || selected !== undefined) {
      // Another place was marked; the issues take its place again.
      focus = undefined;
      selected = undefined;
      issueMarks = [];
      [...panes.querySelectorAll('.shot')].forEach((shot, i) => {
        shot.querySelectorAll('.box').forEach((box) => box.remove());
        shot.append(...issueBoxes(i ? stageSize : designSize, i ? 'site' : 'design'));
      });
    } else issueMarks.forEach(paintIssue);
    sayIssues();
    // The pictures keep still while the slider moves, and go to the issue once it rests.
    clearTimeout(resting);
    resting = setTimeout(goToIssue, 140);
  }

  let resting;
  let going; // the pictures are being moved, each to its own place, so neither follows the other
  function goToIssue() {
    const f = ranked[atIssue];
    if (!f || !panes.isConnected || state.view !== 'side') return;
    clearTimeout(going);
    going = setTimeout(() => (going = undefined), 700);
    for (const [i, scroller] of [...panes.querySelectorAll('.scroller')].entries()) {
      const shot = scroller.querySelector('.shot');
      const [rect, size] = i ? [f.places[0].site, stageSize] : [f.places[0].at, designSize];
      const left = shot.offsetLeft + ((rect.x + rect.width / 2) / size.width) * shot.offsetWidth - scroller.clientWidth / 2;
      const top = shot.offsetTop + (rect.y / size.height) * shot.offsetHeight - scroller.clientHeight / 3;
      const far = Math.abs(top - scroller.scrollTop) > scroller.clientHeight * 2;
      // A long way is gone at once: gliding past a whole page is slow and shows nothing.
      scroller.scrollTo({ left, top, behavior: far || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
  }

  function wipe(value) {
    state.wipe = value;
    range.value = value;
    const over = panes.querySelector('.over');
    if (!over) return;
    over.style.clipPath = `inset(0 0 0 ${value}%)`;
    panes.querySelector('.divider').style.left = `${value}%`;
  }

  // ---- the differences picture, with a comment for each marked area
  const trim = (text, n = 70) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
  const inside = (rect, area) => {
    if (!rect || !area || !rect.width || !rect.height) return false;
    const w = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
    const high = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
    return w > 0 && high > 0 && w * high >= 0.5 * rect.width * rect.height;
  };
  const inCss = (r) => ({ x: r.x / scale, y: r.y / scale, width: r.width / scale, height: r.height / scale });

  /** What is said about one marked area: the checks that point at it, or that none does. */
  function noteFor(r, i) {
    const here = inCss(r);
    const there = inCss(r.site ?? r);
    const found = (checks?.findings ?? []).flatMap((finding) => {
      const place = finding.places.find((p) => inside(p.design, here) || (!p.design && inside(p.site, there)));
      return place ? [{ finding, place }] : [];
    });
    const photos = (checks?.rows ?? []).filter((row) => row.area === 'image' && inside(row.site, there));
    const label = Object.fromEntries(PRIORITIES);
    const said = found.slice(0, 2).map(({ finding, place }, n) =>
      h(
        'span',
        { class: 'item' },
        h('span', { class: `tag ${finding.priority}` }, label[finding.priority]),
        h('strong', {}, trim(finding.title, 90)),
        n === 0 && place.expected && place.actual && place.expected !== place.actual &&
          h('span', { class: 'muted small' }, `${run.versus ? 'Prod' : 'Figma'}: ${trim(place.expected, 40)} · Site: ${trim(place.actual, 40)}`),
      ),
    );
    const body = said.length
      ? [said, found.length > 2 && h('span', { class: 'muted small' }, `and ${found.length - 2} more under “What to fix”`)]
      : photos.length
        ? h('span', { class: 'item' }, h('strong', {}, 'A picture is here, and it looks different'), h('span', { class: 'muted small' }, `It may be another photo, crop or version than in the design: ${trim(photos[0].element, 40)}.`))
        : run.visualOnly && r.issues?.length
          ? areaIssues(r, 3)
          : h('span', { class: 'item' }, h('strong', {}, 'These pixels differ'), h('span', { class: 'muted small' }, 'No wording, font, colour or size check points to this spot.'));
    return h(
      'button',
      { type: 'button', class: 'note', 'data-area': i, onclick: () => showArea(i) },
      h('span', { class: 'about' }, h('b', {}, String(i + 1)), h('span', { class: 'muted small' }, `${css(r.width)} × ${css(r.height)} px`)),
      body,
    );
  }

  /** The picture of differences with a column of comments beside it, each joined to its box by a line. */
  function annotated(size) {
    const picture_ = shot(size, picture('diff', run.id, 'Differences'), areaBoxes(size));
    picture_.removeAttribute('data-width');
    picture_.removeAttribute('data-max');
    picture_.style.maxWidth = '';
    const notes = h('div', { class: 'notes' }, regions.map(noteFor));
    const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    leaders.setAttribute('class', 'leaders');
    leaders.setAttribute('aria-hidden', 'true');
    // Zoom sizes the whole board; the comment column and gap are 304px of it.
    const board = h('div', { class: 'annot', 'data-width': 100, 'data-max': size.width / scale + 304, style: { maxWidth: `${size.width / scale + 304}px` } }, picture_, notes, leaders);

    function layout() {
      leaders.replaceChildren();
      const items = [...notes.children];
      if (matchMedia('(max-width: 900px)').matches) return items.forEach((el) => (el.style.top = ''));
      // Screen positions are scaled by the page zoom, the lines and comments are not: bring them to the board's own pixels.
      const at = board.getBoundingClientRect();
      const k = (board.offsetWidth && at.width / board.offsetWidth) || 1;
      const column = notes.getBoundingClientRect();
      const columnTop = (column.top - at.top) / k;
      const columnLeft = (column.left - at.left) / k;
      const wanted = regions.map((_, i) => {
        const box = picture_.querySelector(`.box[data-area="${i}"]`)?.getBoundingClientRect();
        return box && { i, middle: (box.top + box.height / 2 - at.top) / k, edge: (box.right - at.left) / k };
      }).filter(Boolean).sort((a, b) => a.middle - b.middle);
      let bottom = 0;
      for (const { i, middle, edge } of wanted) {
        const el = items[i];
        const top = Math.max(middle - columnTop - el.offsetHeight / 2, bottom, 0);
        el.style.top = `${top}px`;
        bottom = top + el.offsetHeight + 8;
        const [x1, y1, x2, y2] = [edge, middle, columnLeft, columnTop + top + el.offsetHeight / 2];
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.dataset.area = i;
        path.setAttribute('d', `M${x1} ${y1} C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`);
        leaders.append(path);
      }
      notes.style.height = `${bottom}px`;
    }
    // The line of the area under the pointer stands out from the rest.
    const light = (event, on) => {
      const area = event.target.closest?.('[data-area]')?.dataset.area;
      if (area !== undefined) leaders.querySelector(`path[data-area="${area}"]`)?.classList.toggle('hot', on);
    };
    board.addEventListener('pointerover', (e) => light(e, true));
    board.addEventListener('pointerout', (e) => light(e, false));
    // Zooming, loading the picture and resizing the window all change where the boxes are.
    new ResizeObserver(layout).observe(board);
    new ResizeObserver(layout).observe(picture_);
    return board;
  }

  const ZOOMS = [0.5, 0.75, 1, 1.5, 2, 3, 4];
  const zoomLabel = h('span', { class: 'level', 'aria-live': 'polite' });
  const zoomOut = h('button', { type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => zoomTo(ZOOMS[ZOOMS.indexOf(state.zoom) - 1] ?? ZOOMS.filter((z) => z < state.zoom).pop()) }, '−');
  const zoomIn = h('button', { type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => zoomTo(ZOOMS.find((z) => z > state.zoom)) }, '+');
  const zoomFit = h('button', { type: 'button', title: 'Fit to the width of the pane', onclick: () => zoomTo(1) }, 'Fit');
  const zoomBox = h('div', { class: 'views zoom', role: 'group', 'aria-label': 'Zoom' }, zoomOut, zoomLabel, zoomIn, zoomFit);

  /** Sizes the pictures, keeping the middle of what is in view where it is. */
  function applyZoom() {
    const z = state.zoom;
    const centres = [...panes.querySelectorAll('.scroller')].map((s) => [(s.scrollLeft + s.clientWidth / 2) / s.scrollWidth, (s.scrollTop + s.clientHeight / 2) / s.scrollHeight]);
    for (const shot of panes.querySelectorAll('[data-width]')) {
      shot.style.width = `${Number(shot.dataset.width) * z}%`;
      shot.style.maxWidth = `${Number(shot.dataset.max) * z}px`;
    }
    panes.querySelectorAll('.scroller').forEach((s, i) => {
      s.scrollLeft = centres[i][0] * s.scrollWidth - s.clientWidth / 2;
      s.scrollTop = centres[i][1] * s.scrollHeight - s.clientHeight / 2;
    });
    zoomLabel.textContent = `${Math.round(z * 100)}%`;
    zoomOut.disabled = z <= ZOOMS[0];
    zoomIn.disabled = z >= ZOOMS[ZOOMS.length - 1];
    zoomFit.disabled = z === 1;
  }

  function zoomTo(z) {
    if (!z) return;
    state.zoom = z;
    applyZoom();
  }

  // Ctrl or ⌘ with the scroll wheel (or a pinch on a trackpad) zooms, as in a browser.
  panes.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomTo(event.deltaY < 0 ? ZOOMS.find((z) => z > state.zoom) : ZOOMS.filter((z) => z < state.zoom).pop());
  }, { passive: false });

  function mark() {
    for (const box of panes.querySelectorAll('.box[data-area], .note[data-area], .leaders path[data-area]')) box.classList.toggle('selected', Number(box.dataset.area) === selected);
    areaButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === selected)));
  }

  function draw() {
    issueMarks = [];
    panes.className = state.view === 'side' ? 'panes two' : 'panes';
    if (state.view === 'side') {
      panes.replaceChildren(
        pane(designName, shot(designSize, picture('design', run.id, designName), marks(designSize, 'design'))),
        pane('Stage site', shot(stageSize, picture('stage', run.id, 'Stage site'), marks(stageSize, 'site'))),
      );
      // Scrolling one side scrolls the other, so the same area stays in view.
      const [a, b] = panes.querySelectorAll('.scroller');
      for (const [from, to] of [[a, b], [b, a]]) {
        from.addEventListener('scroll', () => {
          if (going) return;
          if (Math.abs(to.scrollTop - from.scrollTop) > 1) to.scrollTop = from.scrollTop;
          if (Math.abs(to.scrollLeft - from.scrollLeft) > 1) to.scrollLeft = from.scrollLeft;
        });
      }
    } else if (state.view === 'diff') {
      const title = lined ? 'Differences in red, after lining up content that had moved' : 'Pixel differences in red';
      // A lined-up picture of differences is as tall as the design, so its boxes are placed on that height.
      const size = lined ? { width: union.width, height: designSize.height } : union;
      panes.replaceChildren(pane(title, annotated(size)));
    } else {
      // Both images are placed on a canvas of the same size, so the divider lines up.
      const layer = (kind, id, alt, size) => picture(kind, id, alt, { style: { width: `${(size.width / union.width) * 100}%` } });
      const board = shot(
        union,
        h('div', { style: { aspectRatio: `${union.width} / ${union.height}` } }, layer('design', run.id, designName, designSize)),
        h('div', { class: 'over', style: { width: '100%', height: '100%', background: '#fff' } }, layer('stage', run.id, 'Stage site', stageSize)),
        h('div', { class: 'divider' }),
      );
      board.classList.add('draggable');
      const drag = (event) => {
        if (event.type === 'pointermove' && !event.buttons) return;
        const box = board.getBoundingClientRect();
        wipe(Math.round(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100))));
      };
      board.addEventListener('pointerdown', drag);
      board.addEventListener('pointermove', drag);
      panes.replaceChildren(pane('Design on the left, site on the right', board));
      wipe(state.wipe);
    }
    rangeBox.hidden = state.view !== 'slider';
    issueBar.hidden = state.view !== 'side' || !ranked.length;
    sayIssues();
    applyZoom();
    viewButtons.forEach(([id, button]) => button.setAttribute('aria-pressed', String(id === state.view)));
    mark();
  }

  const viewButtons = [['side', 'Side by side'], ['slider', 'Slider'], ['diff', 'Differences']].map(([id, label]) => [
    id,
    h('button', { type: 'button', onclick: () => ((state.view = id), draw()) }, label),
  ]);

  /** Scrolls each picture to the chosen box. */
  function reveal(selector) {
    for (const scroller of panes.querySelectorAll('.scroller')) {
      const box = scroller.querySelector(selector);
      if (!box) continue;
      const offset = box.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset - scroller.clientHeight / 3;
    }
    panes.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function showArea(index) {
    selected = index;
    focus = undefined;
    if (checks) state.view = 'diff';
    else if (state.view === 'slider') state.view = 'side';
    draw();
    reveal(`.box[data-area="${index}"]`);
  }

  /** How much of the two pictures to cut out around an area: enough to recognise the place. */
  const cutOut = (r) => {
    let width = Math.min(Math.max(r.width + 32 * scale, 280 * scale), union.width);
    let height = Math.max(r.height + 32 * scale, 100 * scale, width / 4);
    if (width / height < 0.8) width = Math.min(height * 0.8, union.width);
    height = Math.min(height, width / 0.8); // a very tall area shows its top part
    return { width, height };
  };

  /** One side of an area, cut out of its screenshot by position, with the area or the numbered places in it outlined. */
  function crop(kind, label, size, rect, view, boxes) {
    const within = (at, length, total) => Math.min(Math.max(0, at), Math.max(0, total - length));
    const x = within(rect.x + rect.width / 2 - view.width / 2, view.width, size.width);
    const y = within(rect.height > view.height ? rect.y : rect.y + rect.height / 2 - view.height / 2, view.height, size.height);
    const percent = (n, of) => `${(n / of) * 100}%`;
    // No larger than real size, and no taller than 360px.
    const widest = Math.min(view.width / scale, (360 * view.width) / view.height);
    return h(
      'span',
      { class: 'side' },
      h('span', { class: 'muted small' }, label),
      h(
        'span',
        { class: 'area-crop', style: { aspectRatio: `${view.width} / ${view.height}`, maxWidth: `${widest}px` } },
        h('img', { src: image(kind, run.id), alt: '', loading: 'lazy', draggable: 'false', style: { width: percent(size.width, view.width), left: percent(-x, view.width), top: percent(-y, view.height) } }),
        (boxes ?? [rect]).map((r) => h('span', { class: 'outline', style: { left: percent(r.x - x, view.width), top: percent(r.y - y, view.height), width: percent(r.width, view.width), height: percent(r.height, view.height) } }, boxes && h('b', {}, r.label))),
      ),
    );
  }

  const areaButtons = regions.map((r, i) => {
    const view = cutOut(r);
    return h(
      'button',
      { type: 'button', 'aria-pressed': 'false', onclick: () => showArea(i) },
      h(
        'span',
        { class: 'about' },
        h('b', {}, String(i + 1)),
        run.visualOnly && areaIssues(r),
        h('span', {}, `${css(r.width)} × ${css(r.height)} px`),
        h('span', { class: 'muted small' }, `${css(r.x)} from left, ${css(r.y)} from top`),
        r.content && h('span', { class: 'tag match', title: r.content }, 'Content-driven'),
        r.content && h('span', { class: 'muted small' }, r.content),
      ),
      h('span', { class: 'pair' }, crop('design', run.versus ? 'Prod' : run.visualOnly ? 'Your image' : 'Figma', designSize, r, view), crop('stage', 'Site', stageSize, r.site ?? r, view)),
    );
  });

  /** Marks one place of the overview on both pictures; its boxes are in screenshot pixels, those of a check in page pixels. */
  const showOverviewPlace = ({ label, at, site }) => showPlace({ design: inCss(at), site: inCss(site), expected: label, actual: label, named: true });
  /** A section of the page as both have it, with what is wrong in it numbered as in the list. */
  const sectionPair = (section) => {
    const view = { width: union.width, height: Math.min(Math.max(section.at.height, section.site.height), union.width) };
    // Findings of one text share its box, so it carries all their numbers.
    const boxes = (side) => {
      const marks = new Map();
      section.findings.forEach((f, i) => {
        const box = f.places[0][side];
        const key = JSON.stringify(box);
        marks.set(key, { ...box, label: marks.has(key) ? `${marks.get(key).label}, ${i + 1}` : String(i + 1) });
      });
      return [...marks.values()];
    };
    return h('span', { class: 'pair' }, crop('design', 'Your image', designSize, section.at, view, boxes('at')), crop('stage', 'Site', stageSize, section.site, view, boxes('site')));
  };

  // ---- ranked findings
  const issueList = h('ul', { class: 'issues' });
  const tabs = checks
    ? [['all', 'All', checks.findings.length], ...PRIORITIES.map(([id, label]) => [id, label, checks.counts[id]])].map(([id, label, count]) => [
        id,
        h('button', { type: 'button', onclick: () => ((state.priority = id), listFindings()) }, `${label} ${count}`),
      ])
    : [];

  /** Marks one place on both pictures. */
  function showPlace(place, button) {
    focus = place;
    selected = undefined;
    state.view = 'side';
    draw();
    for (const other of issueList.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
    reveal('.box.focus');
  }

  function listFindings() {
    const shown = checks.findings.filter((f) => state.priority === 'all' || f.priority === state.priority);
    tabs.forEach(([id, button]) => button.setAttribute('aria-pressed', String(id === state.priority)));
    const label = Object.fromEntries(PRIORITIES);
    issueList.replaceChildren(
      ...(shown.length
        ? shown.map((finding) => {
            const [first, ...others] = finding.places.filter((p) => p.design || p.site);
            const head = h(
              first ? 'button' : 'div',
              {
                type: first && 'button',
                class: 'finding',
                'aria-pressed': first && 'false',
                onclick: first && ((event) => showPlace(first, event.currentTarget)),
              },
              h('span', { class: `tag ${finding.priority}` }, label[finding.priority]),
              h(
                'span',
                {},
                h('strong', {}, finding.title),
                h('span', { class: 'muted small where' }, `${AREA_NAMES[finding.area]}${finding.places[0] ? ` · ${finding.places[0].section}` : ''}`),
                finding.detail && h('span', { class: 'detail' }, finding.detail),
                finding.places[0]?.reason && h('span', { class: 'reason' }, finding.places[0].reason),
                finding.expected &&
                  h('span', { class: 'values' }, h('span', {}, `${run.versus ? 'Prod' : 'Figma'}: ${finding.expected}`), finding.actual && h('span', {}, `Site: ${finding.actual}`)),
                finding.places[0]?.json && h('span', { class: 'muted small json' }, jsonPath(finding.places[0])),
              ),
            );
            return h(
              'li',
              {},
              head,
              others.length > 0 &&
                h(
                  'div',
                  { class: 'places' },
                  h('span', { class: 'muted small' }, 'Also here:'),
                  others.slice(0, 12).map((place) =>
                    h('button', { type: 'button', class: 'chip', onclick: (event) => showPlace(place, event.currentTarget) }, place.element),
                  ),
                ),
            );
          })
        : [h('li', { class: 'muted none' }, 'Nothing to report here.')]),
    );
  }

  const [symbol, title] = VERDICTS[result.verdict];
  const metric = (label, value, share) =>
    h('div', { class: 'card' }, h('dt', {}, label), h('dd', {}, value, share !== undefined && meter(share)));
  const size = (s) => `${css(s.width)} × ${css(s.height)}`;
  const compared = (area) => (run.visualOnly ? run.settings.areas : checks?.areas)?.includes(area) ?? true;
  const scores = () =>
    AREAS.filter(([id]) => id !== 'pixels' && checks.summary[id]?.checked > 0).map(([id, name]) => {
      const { checked, failed } = checks.summary[id];
      return metric(`${name} matching`, `${checked - failed} of ${checked}`, (checked - failed) / checked);
    });

  draw();
  if (checks) listFindings();

  return h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: `verdict ${result.verdict}`, role: 'status' },
      (checks && scoreRing(checks)) || h('span', { class: 'symbol', 'aria-hidden': 'true' }, symbol),
      h(
        'div',
        {},
        heading(title),
        checks &&
          h(
            'p',
            { class: 'headline' },
            h('span', { class: 'must' }, `${checks.counts.must} must fix`),
            ' · ',
            h('span', { class: 'should' }, `${checks.counts.should} should fix`),
            ' · ',
            h('span', { class: 'minor' }, `${checks.counts.minor} minor`),
          ),
        h('p', { class: 'muted small' }, `${run.url} · ${run.visualOnly ? IMAGE_CHECKS.filter(([id]) => run.settings.areas.includes(id)).map(([, name]) => name).join(', ') : scopeText(run.settings)}`),
      ),
    ),
    reviewCard(run),
    state.suite?.id &&
      h('button', { type: 'button', class: 'btn back', onclick: backToSuite }, run.component ? '← All components' : '← All screens'),
    run.component &&
      h(
        'p',
        { class: 'summary' },
        `${run.target.device} · ${run.target.browser}${run.component.state ? `, ${run.component.state} state` : ''}. Compared at ${run.target.viewport.width} × ${run.target.viewport.height}.`,
      ),
    run.target && !run.component &&
      h(
        'p',
        { class: run.positional ? 'summary' : 'warning' },
        `${run.target.device} · ${run.target.browser}. ${run.visualOnly ? 'Picture comparison.' : run.positional ? 'Full comparison.' : 'No design at this width, so only wording, fonts, text colours and hover were checked.'}`,
      ),
    (checks || run.visualOnly) && reportCard(run),
    run.alt && altCard(run.alt, image('stage', run.id), stageSize, scale, showPlace, checks && !run.versus),
    result.overview && overviewCard(result.overview, showOverviewPlace, sectionPair),
    h(
      'dl',
      { class: 'metrics' },
      checks && scores(),
      compared('pixels') && metric('Matching pixels', matchText(result.diffRatio), 1 - result.diffRatio),
      compared('pixels') && result.contentDriven?.areas > 0 && metric(`Matching pixels without ${result.contentDriven.areas} content-driven area${result.contentDriven.areas > 1 ? 's' : ''}`, matchText(result.contentDriven.ratio), 1 - result.contentDriven.ratio),
      checks?.extras && metric('Not in the design', String(checks.extras.length)),
      !checks && [metric('Different areas', String(result.regionCount)), metric('Design size', size(designSize)), metric('Site size', size(stageSize))],
    ),
    !run.component && !run.visualOnly && !lined && sizeNote(result, scale) && compared('pixels') && h('p', { class: 'warning' }, sizeNote(result, scale)),
    checks?.unchecked.length > 0 &&
      h(
        'p',
        { class: 'warning' },
        `${plural(checks.unchecked.length, 'design text')} had no counterpart on the page, so ${checks.unchecked.length === 1 ? 'it was' : 'they were'} not compared: ${checks.unchecked.slice(0, 5).join(', ')}${checks.unchecked.length > 5 ? '…' : ''}`,
      ),
    run.warnings.map((w) => h('p', { class: 'warning' }, w)),
    h('div', { class: 'toolbar' }, h('div', { class: 'views', role: 'group', 'aria-label': 'View' }, viewButtons.map(([, b]) => b)), rangeBox, zoomBox),
    issueBar,
    panes,
    checks && [
      h('div', { class: 'toolbar' }, h('div', {}, h('h3', {}, 'What to fix'), h('p', { class: 'muted small' }, `Click an item to jump to it on the ${run.versus ? 'Prod page' : 'Figma design'} and the site, where it is outlined.`)), h('div', { class: 'views', role: 'group', 'aria-label': 'Priority' }, tabs.map(([, b]) => b))),
      issueList,
      picturesCard(checks.rows.filter((r) => r.area === 'image' && !r.property.startsWith('Alt text')), image('stage', run.id), stageSize, scale, showPlace),
      checks.extras && extrasCard(checks.extras, showPlace, run.versus ? 'on Prod' : undefined),
      typographyCard(checks.typography, showPlace),
      checks.coverage?.length > 0 && coverageCard(checks.coverage, run.url, checks.rows, showPlace),
      checks.inventory?.length > 0 && checklistCard(checks.inventory, run.versus ? 'On Prod' : undefined),
      checks.motion && movementCard(checks.motion, run.id),
    ],
    run.faults && [
      picturesCard(run.faults.filter((r) => r.area === 'image' && !r.property.startsWith('Alt text')), image('stage', run.id), stageSize, scale, showPlace),
      healthCard(run.faults.filter((r) => r.area === 'health')),
    ],
    (compared('pixels') || run.visualOnly) && regions.length > 0 &&
      h(
        'details',
        { class: 'help', open: !checks && !result.overview },
        h('summary', {}, (result.regionCount > regions.length ? `Largest ${regions.length} of ${result.regionCount} different pixel areas` : `Different pixel areas (${regions.length})`) + (result.contentDriven?.areas ? `, ${result.contentDriven.areas} only because content changed a block's height` : '')),
        run.visualOnly && issueCounts(regions),
        h('ol', { class: 'areas' }, areaButtons.map((b) => h('li', {}, b))),
      ),
    h('div', { class: 'actions end' }, run.visualOnly
      ? h('button', { class: 'btn', onclick: () => go('picture') }, 'New picture check')
      : h('button', { class: 'btn', onclick: () => go('pages') }, 'Back to pages')),
    alert(state.error),
  );
}

/** Everything that can be shared from a finished check, in one place. */
function reportCard(run) {
  const address = (path, extra = '') => `${path}?id=${encodeURIComponent(run.id)}${extra}`;
  const link = (label, href, props = {}) => h('a', { class: 'btn', href, download: '', ...props }, label);
  return h(
    'section',
    { class: 'card reports' },
    h('div', {}, h('h3', {}, 'Reports'), h('p', { class: 'muted small' }, run.visualOnly ? 'The page section by section, what to look at first, and close-ups of each difference.' : 'Summary, marked pictures of both pages and close-ups of each difference.')),
    h(
      'div',
      { class: 'links' },
      h('a', { class: 'btn primary', href: address('/api/report/business', '&view=1'), target: '_blank', rel: 'noreferrer' }, 'View report'),
      link('Download PDF', address('/api/report/pdf')),
      link('Summary image (PNG)', address('/api/report/image')),
      link('Web page (HTML)', address('/api/report/business')),
    ),
    !run.visualOnly && h(
      'p',
      { class: 'small' },
      'For analysis: ',
      h('a', { class: 'link', href: address('/api/report/values'), download: '' }, 'spreadsheet (CSV)'),
      ' · ',
      h('a', { class: 'link', href: address('/api/report'), download: '' }, 'technical data (JSON)'),
    ),
  );
}

// ---------------------------------------------------------------- results across screens

async function watchSuite(id) {
  const mine = ++watching;
  let shown;
  while (mine === watching) {
    try {
      const suite = await api(`/api/suite?id=${encodeURIComponent(id)}`);
      // Redraw only on progress, so open details stay open.
      const signature = JSON.stringify([suite.items.map((i) => [i.status, i.step, i.verdict, i.review?.state]), suite.pull?.reviewed?.at, suite.pull?.recommended]);
      if (signature !== shown) {
        shown = signature;
        set({ screen: 'suite', suite });
      }
      if (suite.done) {
        // One screen needs no overview.
        if (state.openWhenDone && suite.items.length === 1 && suite.items[0].status === 'done') openRun(suite.items[0].runId);
        state.openWhenDone = false;
        return;
      }
    } catch (error) {
      if (mine !== watching) return;
      return set({ screen: 'suite', suite: { gone: error.message } });
    }
    await new Promise((done) => setTimeout(done, 800));
  }
}

/** Opens one screen's full result, with a way back. */
function openRun(runId) {
  const { id } = state.suite;
  history.replaceState(null, '', `#result=${runId}`);
  set({ screen: 'result', run: { id: runId, status: 'running', step: 'Loading the result' }, suite: { id } });
  window.scrollTo(0, 0);
  watch(runId);
}

/** Shows a single check that has just started. */
function showRun(id) {
  history.replaceState(null, '', `#result=${id}`);
  set({ screen: 'result', busy: false, suite: undefined, run: { id, status: 'running', step: 'Starting the browser' } });
  window.scrollTo(0, 0);
  watch(id);
}

/** Shows a set of checks. */
function showSuite(id, openWhenDone = false) {
  history.replaceState(null, '', `#suite=${id}`);
  set({ screen: 'suite', busy: false, suite: undefined, openWhenDone });
  window.scrollTo(0, 0);
  watchSuite(id);
}

function backToSuite() {
  const { id } = state.suite;
  history.replaceState(null, '', `#suite=${id}`);
  set({ screen: 'suite', suite: undefined });
  window.scrollTo(0, 0);
  watchSuite(id);
}

function screenCard(item, finished, components) {
  const label = item.review?.state === 'approved' ? 'Approved difference' : item.review?.state === 'rejected' ? 'Rejected' : item.verdict
    ? VERDICTS[item.verdict][1]
    : item.status === 'error' ? 'Could not be checked' : item.status === 'queued' ? 'Waiting' : `${item.step}…`;
  const tone = item.review?.state === 'rejected' ? 'must' : item.verdict === 'passed' ? 'match' : item.verdict === 'failed' || item.status === 'error' ? 'must' : item.verdict ? 'should' : 'minor';
  const name = `${item.target.device} · ${item.target.browser}`;
  return h(
    'li',
    { class: components ? 'card screen-card component' : 'card screen-card' },
    h(
      'div',
      { class: 'thumb' },
      item.status === 'done'
        ? h('img', { src: image('stage', item.runId), alt: name })
        : h('div', { class: 'placeholder' }, item.status === 'error' ? '✕' : h('div', { class: 'spinner', 'aria-hidden': 'true' })),
    ),
    h(
      'div',
      { class: 'stack tight' },
      h('h3', {}, name),
      h('span', { class: `tag ${tone}` }, label),
      !item.counts && item.difference !== undefined && h('p', { class: 'small' }, `${matchText(item.difference)} of the picture matches`),
      item.counts &&
        h(
          'p',
          { class: 'small' },
          item.pictureOnly && !item.counts.must && !item.counts.should && !item.counts.minor
            ? `${matchText(item.difference)} of the picture matches`
            : `${item.counts.must} must · ${item.counts.should} should · ${item.counts.minor} minor`,
        ),
      h(
        'p',
        { class: 'muted small' },
        components
          ? `Figma frame ${item.target.viewport.width} × ${item.target.viewport.height}`
          : item.positional
            ? `${item.pictureOnly ? 'Picture' : 'Full'} comparison with “${item.frameName}”`
            : `No design at this width: limited check with “${item.frameName}”`,
      ),
      item.altText && h('p', { class: 'small' }, `Alt text: ${item.altText.missing} missing, ${item.altText.empty} empty, ${item.altText.present} with alt text`),
      item.typography?.guide && h('p', { class: 'small' }, `Typography: ${item.typography.wrong} of ${item.typography.values} values differ from the guide${item.typography.absent ? ` · ${plural(item.typography.absent, 'text')} not on the site` : ''}`),
      item.error && h('p', { class: 'alert small' }, item.error),
      finished && item.onlyHere.length > 0 &&
        h(
          'details',
          { class: 'help small' },
          h('summary', {}, `Only in ${item.target.browser}: ${item.onlyHere.length}`),
          h('ul', {}, item.onlyHere.slice(0, 10).map((t) => h('li', {}, t))),
        ),
      item.status === 'done' && h('button', { type: 'button', class: 'btn', onclick: () => openRun(item.runId) }, 'Open details'),
    ),
  );
}

/** The typography guide checked on every page and screen of the run, with the totals. */
function typographyAcrossPages(suite) {
  const rows = suite.items.filter((i) => i.typography?.guide);
  if (!rows.length) return null;
  const sum = (key) => rows.reduce((n, i) => n + i.typography[key], 0);
  const many = suite.kind === 'pages';
  return h(
    'details',
    { class: 'card pad', 'aria-label': 'Typography across all pages' },
    h('summary', {}, `Typography guide across ${plural(rows.length, many ? 'page screen' : 'screen')}: ${sum('wrong')} of ${sum('values')} values differ`, sum('wrong') > 0 ? h('span', { class: 'tag must' }, 'Differences') : h('span', { class: 'tag match' }, 'All match')),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, [many ? 'Page' : 'Screen', 'Device', 'Values checked', 'Differ', 'Texts not on the site', ''].map((c) => h('th', {}, c)))),
        h(
          'tbody',
          {},
          rows.map((i) =>
            h(
              'tr',
              {},
              h('td', {}, i.page ?? i.target.category),
              h('td', {}, `${i.target.device} · ${i.target.browser}`),
              h('td', {}, String(i.typography.values)),
              h('td', {}, h('span', { class: `tag ${i.typography.wrong ? 'must' : 'match'}` }, String(i.typography.wrong))),
              h('td', {}, String(i.typography.absent)),
              h('td', {}, i.runId && h('button', { type: 'button', class: 'link', onclick: () => openRun(i.runId) }, 'Open')),
            ),
          ),
          h('tr', {}, h('td', {}, h('strong', {}, 'Total')), h('td', {}), h('td', {}, String(sum('values'))), h('td', {}, String(sum('wrong'))), h('td', {}, String(sum('absent'))), h('td', {})),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- GitHub pull requests

/** Where the pull request flow stands: signed in, repository, latest pull request, design. */
async function loadGithub() {
  await refresh('github', '/api/github');
  const info = state.github;
  if (info?.waiting) return waitForSignIn();
  if (info?.connected) return loadPulls(state.pullNumber);
  if (info?.signedIn) return loadRepos();
}

async function signInGithub() {
  if (state.busy) return;
  set({ busy: true, error: '' });
  try {
    set({ github: await api('/api/github/sign-in', { method: 'POST', json: { remember: state.ghRemember !== false } }), busy: false });
    waitForSignIn();
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** Follows the sign-in while its code is shown; the flow goes on by itself when GitHub accepts it. */
async function waitForSignIn() {
  const { code } = state.github.waiting ?? {};
  while (code && state.screen === 'github' && state.github?.waiting?.code === code) {
    await new Promise((done) => setTimeout(done, 1500));
    if (state.screen !== 'github' || state.github?.waiting?.code !== code) return;
    const now = await api('/api/github').catch(() => undefined); // tried again
    if (!now || now.waiting?.code === code) continue;
    if (state.github?.waiting?.code !== code) return;
    set({ github: now, error: now.error ?? '' });
    if (now.signedIn) loadGithub();
  }
}

async function cancelSignIn() {
  set({ github: await api('/api/github/sign-in', { method: 'DELETE' }), error: '' });
}

async function connectGithub(event) {
  event.preventDefault();
  if (state.busy) return;
  set({ busy: true, error: '' });
  try {
    const github = await api('/api/github/connect', { method: 'POST', json: { token: state.ghToken ?? '', remember: state.ghRemember !== false } });
    set({ github, busy: false, ghToken: '' });
    await loadGithub();
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

const NO_PULL = { pulls: undefined, pullNumber: undefined, pull: undefined, designs: undefined, only: undefined };

async function disconnectGithub() {
  set({ github: await api('/api/github', { method: 'DELETE' }), repos: undefined, openPulls: undefined, ...NO_PULL, error: '' });
}

/** The repositories to choose from. The one used last, or the only one, is opened at once. */
async function loadRepos(ask = false) {
  state.error = '';
  // Asked for once: redrawing the list would close it while it is being used.
  if (!ask || !state.repos) await refresh('repos', '/api/github/repos');
  if (state.error) return refresh('github', '/api/github'); // signed out by GitHub, perhaps
  const usual = state.repos.length === 1 ? state.repos[0] : state.repos.find((name) => name === recall('gh-repo', ''));
  if (usual && !ask) await chooseRepo(usual);
  else loadOpenPulls();
}

/** Brings the list of repositories up to date where it stands; drawing the screen again would close it. */
let redrawPicker = () => {};

/** The open pull requests of every repository. The list can be used before they arrive. */
async function loadOpenPulls() {
  state.openPulls = undefined;
  redrawPicker();
  // `null` when they could not be read, which is not the same as there being none.
  state.openPulls = await api('/api/github/open').catch(() => null);
  redrawPicker();
}

async function chooseRepo(repo, pull) {
  if (state.busy) return;
  set({ busy: true, error: '', ...NO_PULL });
  try {
    const github = await api('/api/github/repo', { method: 'POST', json: { repo } });
    remember('gh-repo', github.repo);
    set({ github, busy: false, changeRepo: false });
    await loadPulls(pull);
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** Reads the open pull requests again and opens the latest one, unless another is being worked on. */
async function loadPulls(keep) {
  state.error = '';
  await refresh('pulls', '/api/github/pulls');
  if (state.error) return refresh('github', '/api/github');
  await refresh('github', '/api/github'); // now with the person's name
  const wanted = state.pulls.find((p) => p.number === keep) ?? state.pulls[0];
  if (!wanted) return set({ pull: undefined, pullNumber: undefined });
  await loadPull(wanted.number);
}

async function loadPull(number) {
  const again = state.pull?.number === number;
  set({ pullNumber: number, ...(again ? {} : { pull: undefined, designs: undefined }), error: '' });
  try {
    const pull = await api(`/api/github/pull?number=${number}`);
    if (state.pullNumber !== number) return;
    const same = again && state.pull?.sha === pull.sha;
    const design = again ? state.designKey : undefined; // new commits are compared with the same design
    if (!same) Object.assign(state, { designKey: undefined, only: undefined, url: '' });
    else state.url ||= pull.preview ?? ''; // it may have been added since
    if (pull.stories && pull.preview) state.storybook = pull.preview;
    set({ pull });
    await loadDesigns(same ? undefined : design);
  } catch (error) {
    if (state.pullNumber === number) set({ error: error.message });
  }
}

const designKey = (d) => `${d.exportId}\n${d.page ?? ''}`;
const currentDesign = () => state.designs?.find((d) => designKey(d) === state.designKey);

/**
 * Reads the designs again and keeps the one in use. `prefer` is the import, or the design, to use instead.
 * Nothing is chosen from what was stored earlier: every pull request starts with an import from Figma.
 */
async function loadDesigns(prefer) {
  const { pull } = state;
  try {
    const [exports, designs] = await Promise.all([api('/api/exports'), api('/api/github/designs', { method: 'POST', json: { components: pull.components } })]);
    if (state.pull !== pull) return;
    Object.assign(state, { exports, designs });
    const same = !prefer && currentDesign();
    const design = same || (prefer && designs.find((d) => designKey(d) === prefer || d.exportId === prefer));
    if (!design) return set({ export: undefined, designKey: undefined, only: undefined });
    if (same) return set({ ...chosen(exports.find((e) => e.id === design.exportId), design.frame), url: state.url });
    useDesign(design);
  } catch (error) {
    set({ error: error.message });
  }
}

/** Starts from one design: its page on the preview, and the components both sides have. */
function useDesign(design) {
  const exported = state.exports.find((e) => e.id === design.exportId);
  const next = chosen(exported, design.frame);
  const saved = exported.pages.find((p) => p.key === next.pageKey)?.url;
  let url = state.pull.preview ?? '';
  // An address that names a page is used as it is; one of the site gets the path of the design's page.
  if (url && new URL(url).pathname === '/' && saved && URL.canParse(saved)) url = new URL(`${new URL(saved).pathname}${new URL(saved).search}`, url).href;
  set({
    ...next, url: url || state.url, designKey: designKey(design), only: [...new Set(Object.values(design.matches).flat())],
    source: design.library ? 'storybook' : 'site', stories: undefined, rows: {}, error: '',
  });
}

/** Lets go of the design, so that another can be imported. It stays under Pages and Stored data. */
const clearDesignChoice = () => set({ export: undefined, designKey: undefined, only: undefined, rows: {}, error: '' });

/** On the pull request screen, once one is open. */
const inPull = () => state.screen === 'github' && Boolean(state.pull);
const checkPull = (what) => api('/api/github/check', { method: 'POST', json: { number: state.pull.number, sha: state.pull.sha, ...what } });

/** For a change that can reach any page, such as a shared style. */
async function checkSavedPages() {
  if (state.busy) return;
  set({ busy: true, error: '' });
  try {
    showSuite((await checkPull({ address: state.url })).suiteId);
  } catch (error) {
    set({ busy: false, error: error.message });
  }
}

/** One step of the flow, with a tick once it is done. */
const flowStep = (number, name, done, ...children) =>
  h('section', { class: `card pad stack narrow flow${done ? ' done' : ''}`, 'aria-label': name }, h('h3', {}, h('span', { class: 'flow-no', 'aria-hidden': 'true' }, done ? '✓' : String(number)), name), ...children);
const external = (href, label, props = {}) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...props }, label);

/** The repositories in a searchable list under the field, grouped by owner. Any other can be typed. */
function repoPicker() {
  const repos = state.repos ?? [];
  let active = -1;
  let options = [];
  const list = h('div', { class: 'picker-list', id: 'repo-list', role: 'listbox', 'aria-label': 'Your repositories', hidden: true });
  const input = h('input', {
    id: 'repo-field', type: 'text', role: 'combobox', 'aria-controls': 'repo-list', 'aria-autocomplete': 'list', 'aria-expanded': 'false',
    autocomplete: 'off', spellcheck: 'false', placeholder: repos.length ? 'Search your repositories' : 'owner/name', value: state.ghRepo ?? '',
    oninput: () => ((state.ghRepo = input.value), show(true)),
    onclick: () => show(true),
    onblur: () => show(false),
    onkeydown: (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.hidden) show(true);
        const step = e.key === 'ArrowDown' ? 1 : -1;
        if (options.length) mark(active < 0 && step < 0 ? options.length - 1 : (active + step + options.length) % options.length);
      } else if (e.key === 'Enter' && !list.hidden && options[active]) {
        e.preventDefault();
        options[active].click();
      } else if (e.key === 'Escape' && !list.hidden) show(false);
    },
  });
  const pick = (repo, pull) => {
    if (state.busy) return;
    state.ghRepo = input.value = repo;
    show(false);
    chooseRepo(repo, pull);
  };
  const hint = h('small', {});
  const about = () => {
    const open = state.openPulls;
    hint.textContent = !state.repos ? 'Loading your repositories…'
      : `Choose from your repositories, or type owner/name. ${open === undefined ? 'Looking for open pull requests…' : open === null ? 'Open pull requests could not be read.' : open.length ? `${plural(open.length, 'open pull request')} at the top of the list.` : 'None has an open pull request.'}`;
  };
  function mark(at) {
    options[active]?.setAttribute('aria-selected', 'false');
    active = at;
    options[active]?.setAttribute('aria-selected', 'true');
    options[active]?.scrollIntoView({ block: 'nearest' });
    if (options[active]) input.setAttribute('aria-activedescendant', options[active].id);
    else input.removeAttribute('aria-activedescendant');
  }
  function show(open) {
    // Typed words may be in any order. A repository already chosen does not hide the others.
    const typed = repos.includes(input.value) ? '' : input.value;
    const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
    const found = repos.filter((name) => words.every((word) => name.toLowerCase().includes(word)));
    options = [];
    const pulls = (state.openPulls ?? []).filter((p) => {
      const all = `${p.repo} #${p.number} ${p.title} ${p.url} ${p.preview ?? ''}`.toLowerCase();
      return words.every((word) => all.includes(word));
    });
    const waiting = pulls.length > 0 && h('div', { role: 'group', 'aria-label': 'Open pull requests' },
      h('div', { class: 'picker-owner', 'aria-hidden': 'true' }, `Open pull requests (${pulls.length})`),
      pulls.map((p) => {
        const option = h('div', { class: 'picker-option pull-option', id: `repo-${options.length}`, role: 'option', 'aria-selected': 'false', 'data-key': `${p.repo}#${p.number}`, onclick: () => pick(p.repo, p.number) },
          h('span', {}, `#${p.number} ${p.title}`, p.draft && h('span', { class: 'tag minor' }, 'Draft')),
          h('span', { class: 'muted small' }, p.repo),
          h('span', { class: 'pull-url small' }, p.preview ?? p.url));
        options.push(option);
        return option;
      }));
    const groups = [...new Set(found.map((name) => name.split('/')[0]))].map((owner) =>
      h('div', { role: 'group', 'aria-label': owner },
        h('div', { class: 'picker-owner', 'aria-hidden': 'true' }, owner),
        found.filter((name) => name.split('/')[0] === owner).map((name) => {
          const option = h('div', { class: name === state.github.repo ? 'picker-option current' : 'picker-option', id: `repo-${options.length}`, role: 'option', 'aria-selected': 'false', 'aria-label': name, 'data-key': name, onclick: () => pick(name) }, name.slice(owner.length + 1));
          options.push(option);
          return option;
        })));
    list.replaceChildren(...(waiting || groups.length ? [waiting, ...groups].filter(Boolean) : [h('p', { class: 'muted small' }, 'None of your recent repositories has this name. To open another, type owner/name and press Open.')]));
    list.hidden = !open || !repos.length;
    input.setAttribute('aria-expanded', String(!list.hidden));
    mark(!list.hidden && words.length && options.length ? 0 : -1);
  }
  redrawPicker = () => {
    about();
    if (list.hidden) return;
    const [at, top] = [options[active]?.dataset.key, list.scrollTop];
    show(true);
    list.scrollTop = top;
    if (at) mark(options.findIndex((o) => o.dataset.key === at));
  };
  about();
  // Pressing in the list, or on its scrollbar, must not take the focus from the field.
  list.addEventListener('mousedown', (e) => e.preventDefault());
  return h('div', { class: 'field picker' },
    h('label', { for: 'repo-field' }, 'Repository'),
    h('div', { class: 'picker-box' }, input,
      h('button', { type: 'button', class: 'picker-toggle', tabindex: '-1', 'aria-label': 'Show repositories', disabled: !repos.length, onmousedown: (e) => e.preventDefault(), onclick: () => { const open = list.hidden; input.focus(); show(open); } }),
      list),
    hint);
}

function githubStep() {
  const info = state.github;
  if (!info) return h('p', { class: 'muted' }, 'Loading…');
  if (info.waiting) {
    return [
      h('p', {}, 'Enter this code on GitHub'),
      h('output', { class: 'device-code', 'aria-label': 'GitHub code' }, info.waiting.code),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn', onclick: async (e) => {
          const { target } = e;
          await navigator.clipboard.writeText(info.waiting.code).then(() => (target.textContent = 'Copied'), () => (target.textContent = 'Select the code and copy it'));
        } }, 'Copy code'),
        external(info.waiting.url, 'Open GitHub', { class: 'btn primary' })),
      h('p', { class: 'muted small', role: 'status' }, 'Choose the account there. This page continues when you finish.'),
      h('button', { type: 'button', class: 'link', onclick: cancelSignIn }, 'Cancel'),
    ];
  }
  if (!info.signedIn) {
    const keep = info.canRemember && h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: state.ghRemember !== false, onchange: (e) => (state.ghRemember = e.target.checked) }), 'Keep me connected on this Mac (Keychain)');
    const byToken = h(
      'form',
      { class: 'stack', onsubmit: connectGithub },
      h('label', { class: 'field' }, 'GitHub token', h('input', { type: 'password', autocomplete: 'off', value: state.ghToken ?? '', oninput: (e) => (state.ghToken = e.target.value) }),
        h('small', {}, 'Fine-grained with Pull requests: read and write on the repository, or classic with the repo scope.')),
      h('button', { type: 'submit', class: 'btn', disabled: state.busy }, 'Connect with the token'),
    );
    return [
      info.canSignIn
        ? h('p', { class: 'muted' }, 'You get a short code to enter on github.com. No password or token is typed here.')
        : h('p', { class: 'muted' }, 'To sign in with a code, install the GitHub CLI (', external('https://cli.github.com', 'cli.github.com'), ') and restart the app. Or connect with a token.'),
      keep,
      info.canSignIn && h('div', {}, h('button', { type: 'button', class: 'btn primary', disabled: state.busy, onclick: signInGithub }, state.busy ? 'Asking GitHub for a code…' : 'Connect GitHub')),
      info.canSignIn ? h('details', { class: 'help' }, h('summary', {}, 'Use a token instead'), byToken) : byToken,
    ];
  }
  const choosing = !info.connected || state.changeRepo;
  return [
    h('div', { class: 'connected' },
      h('span', {}, `✓ ${info.user ?? 'Signed in'}${info.repo ? ` on ${info.repo}` : ''}${info.remembered ? ' · kept in your Mac’s Keychain' : ' · until the app stops'}`),
      h('span', { class: 'connected-links' },
        !choosing && h('button', { type: 'button', class: 'link', onclick: () => (set({ changeRepo: true }), loadRepos(true)) }, 'Change repository'),
        h('button', { type: 'button', class: 'link', onclick: disconnectGithub }, 'Disconnect'))),
    choosing &&
      h('form', { class: 'finder', onsubmit: (e) => (e.preventDefault(), chooseRepo(state.ghRepo ?? '')) },
        repoPicker(),
        h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, 'Open')),
  ];
}

function pullStep() {
  const { pulls, pull } = state;
  if (!pulls) return h('p', { class: 'muted' }, 'Getting the latest pull request…');
  const again = h('button', { type: 'button', class: 'link', onclick: () => loadPulls() }, 'Get the latest');
  if (!pulls.length) return [h('p', { class: 'muted' }, `No open pull requests in ${state.github.repo}.`), h('div', {}, again)];
  return [
    h('div', { class: 'finder' },
      h('label', { class: 'field' }, 'Pull request',
        h('select', { 'aria-label': 'Pull request', onchange: (e) => loadPull(Number(e.target.value)) },
          pulls.map((p, i) => h('option', { value: p.number, selected: p.number === state.pullNumber }, `#${p.number} ${p.title}${i ? '' : ' (latest)'}`)))),
      again),
    !pull ? h('p', { class: 'muted' }, `Reading #${state.pullNumber}…`) : [
      h('p', { class: 'small muted' }, `${pull.author} · ${pull.branch} · ${plural(pull.files, 'file')} changed${pull.draft ? ' · draft' : ''} · `, external(pull.url, 'Open on GitHub')),
      pull.components.length
        ? h('p', {}, 'Components it changes: ', pull.components.map((name) => [h('span', { class: 'tag minor' }, name), ' ']))
        : h('p', { class: 'muted' }, 'None of its files is in a components, blocks, sections, widgets or stories folder. Choose what to validate in step 4.'),
      pull.shared && h('p', { class: 'small muted' }, 'It also changes shared styles, which can change other pages.'),
      pull.preview
        ? h('p', { class: 'small' }, `Running at (from ${pull.previews.find((p) => p.url === pull.preview).from}) `, external(pull.preview, pull.preview))
        : h('div', { class: 'callout small' }, h('b', {}, 'This pull request has no address of its own'),
            h('p', {}, 'Its description, comments, checks and deployments were read. Add the address to the description or a comment on GitHub and press Get the latest.', pull.previews.length > 0 && ' Addresses of other versions are listed in step 4; they do not show its changes.'),
            h('p', {}, `Or enter where it runs in step 4. To run it on this computer: gh pr checkout ${pull.number} in your copy of the project, start it, and use its localhost address.`)),
    ],
  ];
}

function figmaStep() {
  const { designs } = state;
  if (!designs) return h('p', { class: 'muted' }, 'Looking for its design…');
  const design = currentDesign();
  if (!design) {
    return [
      figmaSignIn(),
      h('p', { class: 'muted' }, figmaConnected ? 'Now import the Figma page or library that holds the component.' : 'Sign in, or import a file made by the Figma plugin.'),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: figmaConnected ? 'btn primary' : 'btn', onclick: openImport }, 'Import from Figma')),
    ];
  }
  const label = (d) => (d.library ? `${d.name} (component library)` : d.name);
  const pages = designs.filter((d) => d.exportId === design.exportId); // an import can hold several
  const found = Object.entries(design.matches).filter(([, names]) => names.length);
  return [
    h('div', { class: 'connected' },
      h('span', {}, `✓ Comparing with ${label(design)}`),
      h('button', { type: 'button', class: 'btn', disabled: state.busy, title: 'Start again with another design. This one stays under Stored data.', onclick: clearDesignChoice }, 'Clear design')),
    pages.length > 1 &&
      h('label', { class: 'field' }, 'Design to compare with',
        h('select', { onchange: (e) => useDesign(pages.find((d) => designKey(d) === e.target.value)) },
          pages.map((d) => h('option', { value: designKey(d), selected: d === design }, label(d))))),
    state.pull.components.length > 0 &&
      h('p', { class: 'small', role: 'status' }, found.length
        ? `In this design: ${found.map(([name, names]) => `${name} → ${names.join(', ')}`).join('; ')}.`
        : 'This design has no component with the names in the pull request. Clear it and import the page or library that holds them, or choose components in step 4.'),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: openDesignPanel }, 'Design pictures')),
  ];
}

/** GitHub, the latest pull request, Figma, and the pull request's components against Figma: one after the other. */
function githubView() {
  const info = state.github;
  const ready = info?.connected && !state.changeRepo && state.pull;
  const design = ready && currentDesign();
  return [
    pageHeader('GitHub pull requests', 'Connect GitHub, get the latest pull request, and validate its components against Figma.'),
    !design && alert(state.error),
    flowStep(1, 'Connect GitHub', Boolean(info?.connected), githubStep()),
    info?.connected && !state.changeRepo && flowStep(2, 'Latest pull request', Boolean(state.pull), pullStep()),
    ready && flowStep(3, 'Connect Figma', Boolean(design), figmaStep()),
    design && state.export && flowStep(4, 'Validate the components against Figma', false, componentForm()),
  ];
}

/** On the result of a pull request check: what GitHub will be told, and the buttons that tell it. */
function pullCard(suite) {
  const pull = suite.pull;
  if (!pull) return null;
  const send = async (decision) => {
    try {
      await api('/api/github/review', { method: 'POST', json: { suiteId: suite.id, decision } });
      watchSuite(suite.id);
    } catch (error) {
      set({ error: error.message });
    }
  };
  const good = pull.recommended === 'APPROVE';
  return h(
    'section',
    { class: `card pad stack review ${pull.reviewed ? (pull.reviewed.event === 'APPROVE' ? 'approved' : 'rejected') : good ? 'approved' : 'pending'}`, 'aria-label': 'Pull request' },
    h('h3', {}, `Pull request #${pull.number}`),
    !suite.done ? h('p', { class: 'muted' }, 'Waiting for the check to finish…') : [
      h('p', { class: good ? 'muted' : 'alert', role: 'status' }, good ? 'Everything matches Figma or was approved: this pull request can be approved.' : 'Something does not match Figma: this pull request should be rejected until it is fixed.'),
      h('pre', { class: 'json-view' }, pull.summary),
      pull.reviewed
        ? h('p', { role: 'status' }, `${pull.reviewed.event === 'APPROVE' ? 'Approved' : 'Changes requested'} on GitHub. `, h('a', { href: pull.reviewed.url, target: '_blank', rel: 'noreferrer' }, 'Open the review'))
        : h('div', { class: 'actions' },
            h('button', { type: 'button', class: good ? 'btn primary' : 'btn', onclick: () => send('approved') }, 'Approve pull request'),
            h('button', { type: 'button', class: good ? 'btn' : 'btn primary', onclick: () => send('rejected') }, 'Request changes'),
            h('span', { class: 'muted small' }, 'Posts a review on GitHub with this summary.')),
    ],
  );
}

function suiteStep() {
  const { suite } = state;
  if (suite?.gone) {
    return [
      h('section', { class: 'card pad stack' }, heading('Result not available'), alert(suite.gone),
        h('div', { class: 'actions end' }, h('button', { class: 'btn primary', onclick: () => go('pages') }, 'Back to pages'))),
    ];
  }
  if (!suite?.items) {
    return h('section', { class: 'card waiting' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), heading('Starting the checks'));
  }
  const finished = suite.items.filter((i) => i.status === 'done' || i.status === 'error').length;
  const failing = suite.items.filter((i) => i.verdict === 'failed').length;
  const components = suite.kind === 'components';
  const fromComponents = components || suite.components;
  const many = suite.kind === 'pages';
  const what = components ? 'component check' : 'screen';
  // One section for each page, or for each kind of screen.
  const sections = many
    ? [...new Set(suite.items.map((i) => i.page))].map((page) => {
        const items = suite.items.filter((i) => i.page === page);
        return { name: page, address: items[0].url, items };
      })
    : CATEGORY_ORDER.map((category) => ({ name: category, items: suite.items.filter((i) => i.target.category === category) })).filter((section) => section.items.length);
  const title = !suite.done
    ? `Checking ${plural(suite.items.length, what)}: ${finished} done`
    : failing
      ? `${failing} of ${plural(suite.items.length, what)} not ready`
      : suite.items.some((i) => i.status === 'error' || i.verdict === 'review')
        ? 'Review before release'
        : components ? 'Every component matches' : suite.pictures ? 'Every picture matches' : many ? 'Every page is ready' : 'Ready on every screen';
  const address = (extra = '') => `/api/suite/report?id=${encodeURIComponent(suite.id)}${extra}`;
  return [
    h(
      'div',
      { class: 'stack' },
      h('div', {}, heading(title), h('p', { class: 'muted' }, `${suite.pictures ? suite.url : many ? plural(sections.length, 'page') : suite.url} · ${scopeText(suite.settings)}`)),
      pullCard(suite),
      suite.done &&
        h(
          'section',
          { class: 'card reports' },
          h('h3', {}, fromComponents ? 'Component report' : suite.pictures ? 'Picture report' : many ? 'Page report' : 'Cross-browser report'),
          h(
            'div',
            { class: 'links' },
            h('a', { class: 'btn primary', href: address('&view=1'), target: '_blank', rel: 'noreferrer' }, 'View report'),
            h('a', { class: 'btn', href: address(), download: '' }, 'Download PDF'),
            h('a', { class: 'btn', href: `/api/suite/zip?id=${encodeURIComponent(suite.id)}`, download: '' }, 'Download all (grouped ZIP)'),
          ),
        ),
      typographyAcrossPages(suite),
      h(
        'dl',
        { class: 'tally' },
        [
          ['Ready', (i) => i.verdict === 'passed', 'var(--pass)'],
          ['To review', (i) => i.verdict === 'review', 'var(--warn)'],
          ['Not ready', (i) => i.verdict === 'failed' || i.status === 'error', 'var(--fail)'],
          ['In progress', (i) => i.status === 'running' || i.status === 'queued', 'var(--accent)'],
        ].map(([label, matches, tone]) => {
          const card = h('div', { class: 'card' }, h('dt', {}, label), h('dd', {}, String(suite.items.filter(matches).length)));
          card.style.setProperty('--tone', tone);
          return card;
        }),
      ),
      sections.map(({ name, address: url, items }) => {
        const ok = items.filter((i) => i.verdict === 'passed').length;
        return h(
          'section',
          { class: 'category', 'aria-label': name },
          h('h3', {}, name, h('span', { class: 'muted small' }, `${ok} of ${items.length} ready${url ? ` · ${url}` : ''}`)),
          h('ul', { class: 'screens' }, items.map((item) => screenCard(item, suite.done, components))),
        );
      }),
      h(
        'div',
        { class: 'actions end' },
        h('button', { class: 'btn', onclick: () => go(suite.pull ? 'github' : suite.pictures ? 'picture' : fromComponents ? 'components' : 'pages') },
          suite.pull ? 'Back to the pull request' : suite.pictures ? 'New picture check' : fromComponents ? 'Back to components' : 'Back to pages'),
      ),
    ),
  ];
}

function resultStep() {
  const { run } = state;
  if (run.status === 'done') return resultView(run);
  if (run.status === 'running') {
    return h(
      'section',
      { class: 'card waiting' },
      h('div', { class: 'spinner', 'aria-hidden': 'true' }),
      heading('Validating your site'),
      h('p', { id: 'step', class: 'muted', role: 'status' }, `${run.step}…`),
    );
  }
  return h(
    'section',
    { class: 'card pad stack' },
    heading('The check could not finish'),
    alert(run.error),
    h('div', { class: 'actions end' }, h('button', { class: 'btn primary', onclick: () => go('pages') }, 'Back to pages')),
  );
}

// ---------------------------------------------------------------- start

const SCREENS = {
  pages: pagesView, components: componentsView, results: resultsView, devices: devicesView, settings: settingsView, storage: storageView, figma: figmaView,
  result: resultStep, suite: suiteStep, typography: typographyView, picture: pictureView, github: githubView,
};

let shownScreen;
let shownDialog;
/** Enough about a control to find it again after the screen is redrawn. */
const identity = (el) =>
  el && (app.contains(el) || overlay.contains(el) || nav.contains(el)) && el.matches('input, select, textarea, button')
    ? [el.tagName, el.type, el.getAttribute('aria-label'), el.name, el.tagName === 'BUTTON' ? el.textContent : el.type === 'checkbox' || el.type === 'radio' ? el.value : el.getAttribute('placeholder')].join('|')
    : undefined;

function render() {
  const focused = identity(document.activeElement);
  // A view opens with an entrance effect; updates to it do not.
  const now = [state.screen, state.screen === 'result' && state.run?.status, state.screen === 'suite' && Boolean(state.suite?.items)].join();
  const entering = now !== shownScreen;
  shownScreen = now;
  if (entering) delete app.dataset.shown;
  const view = [SCREENS[state.screen]()].flat(Infinity).filter(Boolean);

  nav.replaceChildren(...menu().flat().filter(Boolean));
  if (entering) app.className = 'enter';
  app.dataset.view = state.screen;
  app.replaceChildren(...view);
  app.dataset.shown = 'yes';

  const scrolled = overlay.querySelector('.dialog-body')?.scrollTop ?? 0;
  const opening = state.dialog !== shownDialog;
  shownDialog = state.dialog;
  const shown = state.dialog && dialog();
  overlay.replaceChildren(...(shown ? [shown] : []));
  if (shown) {
    shown.classList.toggle('enter', opening);
    shown.querySelector('.dialog-body').scrollTop = opening ? 0 : scrolled;
  }
  // The rest of the app cannot be reached while a panel is open.
  for (const part of [app, nav.parentElement]) part.inert = Boolean(shown);
  document.body.classList.toggle('locked', Boolean(shown));

  if (focused && !entering && !opening) {
    [...document.querySelectorAll('input, select, textarea, button')].find((el) => identity(el) === focused && !el.closest('[inert]'))?.focus({ preventScroll: true });
  }
}
// Once the entrance has played, redrawing parts of the view must not replay it.
app.addEventListener('animationend', () => {
  clearTimeout(app.settle);
  app.settle = setTimeout(() => app.classList.remove('enter'), 600);
});

document.querySelector('#brand').addEventListener('click', () => go('pages'));
window.addEventListener('keydown', (event) => event.key === 'Escape' && state.dialog && closeDialog());
// Dropping a file outside a drop area must not navigate away from the app; say where it goes.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => {
  event.preventDefault();
  if (event.dataTransfer?.files.length && (state.dialog === 'designs' || (!state.dialog && state.screen === 'pages'))) {
    set({ error: 'Drop the picture on a Desktop, Tablet or Mobile box.' });
  }
});

/** Says so when the app was restarted with newer screens than the ones open. */
function watchForUpdate(instance) {
  const check = async () => {
    if (document.hidden || document.querySelector('#outdated')) return;
    const config = await api('/api/config').catch(() => undefined);
    if (!config || config.instance === instance) return;
    document.body.prepend(
      h(
        'div',
        { id: 'outdated', role: 'alert' },
        'The app was restarted. Reload to use the current version.',
        h('button', { type: 'button', class: 'btn primary', onclick: () => location.reload() }, 'Reload'),
      ),
    );
  };
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
}

api('/api/config').then(
  (config) => {
    watchForUpdate(config.instance);
    figmaConnected = config.figmaConnected;
    figmaRemembered = Boolean(config.remembered);
    canRemember = Boolean(config.canRemember);
    devices = config;
    // Told once in each tab, not again after every reload.
    let told = '';
    try { told = sessionStorage.getItem('visual-compare.combined') ?? ''; } catch {}
    if (config.combined?.length && told !== config.instance) {
      state.combined = config.combined;
      try { sessionStorage.setItem('visual-compare.combined', config.instance); } catch {}
    }
    render();
  },
  () => {},
);
const openedSuite = location.hash.match(/^#suite=([\w-]+)$/)?.[1];
const opened = location.hash.match(/^#result=([\w-]+)$/)?.[1];
if (openedSuite) showSuite(openedSuite);
else if (opened) showRun(opened);
else go(['components', 'picture', 'results', 'devices', 'settings', 'storage', 'figma', 'typography', 'github'].find((view) => location.hash === `#${view}`) ?? 'pages');
