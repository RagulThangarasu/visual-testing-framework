/**
 * Clicks the controls that open or move things on the same page (menus, tabs,
 * accordions, carousels) and records what happens, with a picture before and after.
 *
 * Clicking can change things, so it is fenced in: only controls of those kinds are
 * clicked (and any the person names), never forms or controls that sound like they
 * buy, send, delete or sign in or out; and while clicking, the browser is not
 * allowed to send data or leave the page.
 */
import type { ElementHandle, Page, Route } from '@playwright/test';
import { PNG } from 'pngjs';
import { liftOverlays, restoreOverlays } from './popups.ts';
import type { Known } from './motion.ts';

export type Clicked = {
  key: string;
  label: string;
  /** How many controls look the same, this one standing for all of them. */
  similar: number;
  /** "current": it shows what is already showing, such as the first slide's dot. */
  result: 'reacts' | 'nothing' | 'blocked' | 'current';
  /** For controls that should open a window, such as “Cookie preferences”: whether one did. */
  window?: { opened: boolean; title?: string };
  /** In words, for example "opened (aria-expanded false → true)". */
  changes: string[];
  /** Animations and transitions the click started. */
  motion: string[];
  /** Pictures of the screen, as JPEG. */
  before?: Buffer;
  after?: Buffer;
};

const MAX_CLICKS = 25;
const CLICK_TIME = 60_000;
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
/** How long a window may take to appear, for example while its script loads. */
const WINDOW_TIME = 4000;

/** The controls to click, one of each kind. */
async function candidates(page: Page, selectors: string[], known?: Known) {
  const picked = await page.evaluateHandle(({ selectors, known }) => {
    const AUTO = [
      'summary', '[aria-expanded]', '[aria-haspopup]:not([aria-haspopup="false"])', '[role="tab"]', '[data-toggle]', '[data-bs-toggle]',
      '[data-bs-slide]', 'button[aria-controls]', 'button[aria-label*="next" i]', 'button[aria-label*="prev" i]', 'button[aria-label*="slide" i]',
    ].join(',');
    const OPENS = /^(show|read|view|load|see) (more|less|all)\b|^(menu|open|close|expand|collapse|next|previous)\b/i;
    // Words that mean the click does something beyond this page.
    const RISKY = /delete|remove|buy|purchase|pay\b|order|checkout|submit|send|sign[ -]?(in|out|up)|log[ -]?(in|out)|subscribe|accept|agree|decline|reject|\ballow\b|opt[ -]?(in|out)\b|download|reset|confirm|cancel/i;
    // Controls whose whole purpose is to open a window on this page.
    const CONSENT = /cookie\s*(preferences?|settings|choices|options)|(manage|customi[sz]e|change)\s+(my\s+)?cookies?\b|privacy\s+(choices|settings|preferences|options)/i;
    const OPENER = '[aria-haspopup="dialog"], [data-toggle="modal"], [data-bs-toggle="modal"], .ot-sdk-show-settings, #ot-sdk-btn';
    const CURRENT_CLASS = /(^|[-_])(active|current|selected)$/i;
    const wordsOf = (el: Element) => `${el.getAttribute('aria-label') ?? ''} ${(el as HTMLElement).innerText ?? ''} ${el.getAttribute('title') ?? ''}`.replace(/\s+/g, ' ').trim();
    const safe = (el: Element) => {
      const link = el.closest('a[href]')?.getAttribute('href');
      if (link !== undefined && link !== null && !/^(#|javascript:|$)/i.test(link)) return false;
      if (el.closest('form') && el.matches('button:not([type="button"]), input')) return false;
      return !el.matches('input, select, textarea') && !RISKY.test(wordsOf(el));
    };
    const usable = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !(el as HTMLButtonElement).disabled;
    };
    const opensWindow = (el: Element) => el.matches(OPENER) || CONSENT.test(wordsOf(el));
    /** Showing already: pressing it again has nothing to change. */
    const isCurrent = (el: Element) =>
      el.matches('[aria-selected="true"], [aria-current]:not([aria-current="false"])') ||
      Array.from(el.classList).some((c) => CURRENT_CLASS.test(c)) || /\b(slide|item)\s*0*1\b|\bfirst slide\b/i.test(wordsOf(el));
    const wanted = new Set<Element>();
    for (const selector of selectors) {
      try {
        document.querySelectorAll(selector).forEach((el) => usable(el) && wanted.add(el));
      } catch {
        // an invalid selector matches nothing
      }
    }
    for (const el of Array.from(document.querySelectorAll(AUTO))) if (usable(el) && safe(el)) wanted.add(el);
    for (const el of Array.from(document.querySelectorAll('button, [role="button"], a[href^="#"]'))) {
      if (usable(el) && safe(el) && OPENS.test(wordsOf(el))) wanted.add(el);
    }
    for (const el of Array.from(document.querySelectorAll(`a, button, [role="button"], ${OPENER}`))) {
      // A link to another page is left alone, unless the consent tool takes it over.
      if (usable(el) && opensWindow(el) && (safe(el) || el.matches('.ot-sdk-show-settings'))) wanted.add(el);
    }
    // With a design to go by, a control counts only if the design has it: by its words, or by a layer of about its size in its place.
    const plain = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    const words = new Set(known?.texts.map(plain));
    const designed = (el: Element) => {
      if (!known || selectors.some((s) => { try { return el.matches(s); } catch { return false; } })) return true;
      if ([(el as HTMLElement).innerText, el.getAttribute('aria-label')].some((t) => t && words.has(plain(t)))) return true;
      const r = el.getBoundingClientRect();
      const alike = (a: number, b: number) => a / b >= 0.5 && a / b <= 2;
      return known.boxes.some((b) => {
        const gap = Math.hypot(r.x + scrollX + r.width / 2 - b.x - b.width / 2, r.y + scrollY + r.height / 2 - b.y - b.height / 2);
        // An icon button is bigger than the icon drawn on it, such as an accordion's small chevron.
        if (r.width <= 64 && r.height <= 64 && b.width <= 64 && b.height <= 64 && gap <= 40) return true;
        return alike(r.width, b.width) && alike(r.height, b.height) && gap <= 80;
      });
    };
    for (const el of Array.from(wanted)) if (!designed(el)) wanted.delete(el);
    const groups = new Map<string, { element: Element; other?: Element; similar: number; opener: boolean; current: boolean }>();
    for (const element of wanted) {
      const opener = opensWindow(element);
      const current = isCurrent(element);
      const classes = Array.from(element.classList).filter((c) => !CURRENT_CLASS.test(c)).join(' ');
      const kind = [element.tagName, classes, element.getAttribute('role'), element.hasAttribute('aria-expanded'), opener ? wordsOf(element).toLowerCase() : ''].join('|');
      const group = groups.get(kind);
      if (!group) groups.set(kind, { element, similar: 1, opener, current });
      else {
        group.similar++;
        // The dot of another slide shows more than the one of the slide on screen.
        if (group.current && !current) Object.assign(group, { element, current, other: group.element });
        else group.other ??= element;
      }
    }
    // Windows first, so the limits never leave them out.
    return [...groups.values()].sort((a, b) => Number(b.opener) - Number(a.opener));
  }, { selectors, known });
  const length = await picked.evaluate((list) => list.length);
  const found: { element: ElementHandle<Element>; other?: ElementHandle<Element>; similar: number; opener: boolean; current: boolean }[] = [];
  for (let i = 0; i < Math.min(length, MAX_CLICKS); i++) {
    const element = (await picked.evaluateHandle((list, i) => list[i].element, i)) as ElementHandle<Element>;
    const other = ((await picked.evaluateHandle((list, i) => list[i].other ?? null, i)) as ElementHandle<Element | null>).asElement() as ElementHandle<Element> | null;
    found.push({ element, other: other ?? undefined, ...(await picked.evaluate((list, i) => ({ similar: list[i].similar, opener: list[i].opener, current: list[i].current }), i)) });
  }
  return found;
}

/** The parts of the page a click usually changes. */
const stateOf = (element: ElementHandle<Element>) =>
  element.evaluate((el) => {
    const words = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || el.getAttribute('class') || '').replace(/\s+/g, ' ').trim();
    const first = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
    const shown = Array.from(document.body.querySelectorAll('*')).slice(0, 25_000).filter((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).length;
    return {
      key: `${el.tagName.toLowerCase()}|${words.toLowerCase().slice(0, 100)}`,
      label: `${el.tagName.toLowerCase()}${first ? `.${first}` : ''}${words ? ` “${words.slice(0, 30)}”` : ''}`,
      attributes: ['aria-expanded', 'aria-selected', 'aria-pressed', 'open'].map((name) => [name, (name === 'open' ? el.closest('details') : el)?.getAttribute(name) ?? null] as const),
      shown,
      text: document.body.innerText.length,
    };
  });

const running = (page: Page) =>
  page.evaluate(() =>
    document.getAnimations().filter((a) => a.playState === 'running').map((a) => {
      const duration = Math.round(Number(a.effect?.getComputedTiming().duration) || 0);
      if (a instanceof CSSTransition) return `transition of ${a.transitionProperty}, ${duration}ms`;
      return `animation “${a instanceof CSSAnimation ? a.animationName : a.id || 'script'}”, ${duration}ms`;
    }),
  );

/**
 * Windows on screen: dialogs, and large boxes floating over the page. With
 * `remember` they are noted; otherwise one that was not there before is described.
 */
const windows = (page: Page, remember: boolean, resized = false) =>
  page.evaluate(({ remember, resized }) => {
    const holder = window as unknown as { __visualCompareWindows?: Map<Element, number>; __visualCompareWindow?: Element };
    // Consent tools often build their windows inside a shadow root.
    const elements: Element[] = [];
    const visit = (root: ParentNode) => {
      for (const el of Array.from(root.querySelectorAll('*'))) {
        if (elements.length >= 25_000) return;
        elements.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(document.body);
    const area = (el: Element) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
    const open = elements.filter((el) => {
      const r = el.getBoundingClientRect();
      const width = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const height = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      if (width < 120 || height < 80 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      if (el.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]')) return true;
      if (getComputedStyle(el).position !== 'fixed' || width * height < innerWidth * innerHeight * 0.15) return false;
      return el.tagName === 'IFRAME' || Boolean(el.querySelector('iframe')) || ((el as HTMLElement).innerText ?? '').trim().length > 20;
    });
    if (remember) {
      holder.__visualCompareWindows = new Map(open.map((el) => [el, area(el)]));
      return null;
    }
    // With `resized`, a banner that turns into a larger window counts as opening it.
    const added = open.filter((el) => {
      const before = holder.__visualCompareWindows?.get(el);
      return before === undefined || (resized && Math.abs(area(el) / (before || 1) - 1) > 0.25);
    });
    const found = added.find((el) => el.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog')) ?? added[0];
    holder.__visualCompareWindow = found;
    if (!found) return null;
    const heading = found.querySelector<HTMLElement>('h1, h2, h3, h4, [id*="title" i], [class*="title" i]');
    const title = heading?.innerText || found.getAttribute('aria-label') || (found as HTMLElement).innerText || '';
    return { title: title.trim().split('\n')[0].slice(0, 80) };
  }, { remember, resized });

/** Closes the window just opened: Escape, or else its own close button. Nothing else in it is pressed. */
async function closeWindow(page: Page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const open = (window as unknown as { __visualCompareWindow?: Element }).__visualCompareWindow;
    if (!open?.isConnected || !open.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    Array.from(open.querySelectorAll<HTMLElement>('button, [role="button"], a[aria-label]')).find(
      (el) => /^close\b/i.test(el.getAttribute('aria-label') ?? '') || /^(close|×|✕|✖)$/i.test((el.innerText ?? '').trim()),
    )?.click();
  });
  await page.waitForTimeout(250);
}

/** Whether the screen looks different away from the control itself, whose focus ring always does. */
function changedElsewhere(before: Buffer, after: Buffer, own: { x: number; y: number; width: number; height: number }) {
  const a = PNG.sync.read(before);
  const b = PNG.sync.read(after);
  if (a.width !== b.width || a.height !== b.height) return true;
  let different = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      if (x >= own.x - 8 && x <= own.x + own.width + 8 && y >= own.y - 8 && y <= own.y + own.height + 8) continue;
      const i = (y * a.width + x) * 4;
      if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 30 && ++different > 80) return true;
    }
  }
  return false;
}

export async function clickThrough(page: Page, selectors: string[] = [], watch = false, known?: Known) {
  const clicked: Clicked[] = [];
  let blocked = 0;
  const guard = (route: Route) => {
    const request = route.request();
    const leaving = request.isNavigationRequest() && request.frame() === page.mainFrame();
    if (leaving || !SAFE_METHODS.includes(request.method())) {
      blocked++;
      return route.abort('aborted');
    }
    return route.fallback();
  };
  const dismiss = (dialog: { dismiss: () => Promise<void> }) => void dialog.dismiss();
  const closePopup = (popup: Page) => void popup.close();
  await page.route('**/*', guard);
  page.on('dialog', dismiss);
  page.on('popup', closePopup);
  try {
    const picture = () => page.screenshot({ type: 'jpeg', quality: 55, scale: 'css', caret: 'hide' });
    const until = Date.now() + CLICK_TIME;
    const queue = await candidates(page, selectors, known);
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { element, other, similar, opener, current } = next;
      if (Date.now() > until) break;
      try {
        await element.scrollIntoViewIfNeeded({ timeout: 1000 });
        await page.mouse.move(0, 0);
        // A focus ring left on the last control would otherwise count as a change.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        // From here until the window is closed, pop-ups may open.
        await liftOverlays(page, opener);
        await page.waitForTimeout(250);
        await windows(page, true);
        const was = await stateOf(element);
        const address = page.url();
        const before = await picture();
        const own = await element.boundingBox();
        const plainBefore = await page.screenshot({ scale: 'css', caret: 'hide' });
        const already = await running(page);
        const sent = blocked;
        await element.click({ timeout: 2000 }).catch(async (error) => {
          // A banner may lie over the very link that opens its preferences.
          if (!opener) throw error;
          await element.dispatchEvent('click');
        });
        await page.waitForTimeout(80);
        const motion = (await running(page)).filter((m) => !already.includes(m));
        await page.waitForTimeout(watch ? 1200 : 600);
        let popup = await windows(page, false, opener);
        for (const end = Date.now() + WINDOW_TIME; opener && !popup && Date.now() < end; popup = await windows(page, false, opener)) {
          await page.waitForTimeout(200);
        }
        // A window fading in is given time to be seen properly.
        if (popup) await page.waitForTimeout(400);
        const now = await stateOf(element).catch(() => was);
        const after = await picture();
        const changes: string[] = popup ? [`a window opened${popup.title ? `: “${popup.title}”` : ''}`] : [];
        for (const [i, [name, value]] of now.attributes.entries()) {
          const old = was.attributes[i][1];
          if (old === value) continue;
          const meaning = name === 'aria-expanded' || name === 'open' ? (value === 'false' || value === null ? 'closed' : 'opened') : 'switched';
          changes.push(`${meaning} (${name} ${old ?? 'off'} → ${value ?? 'off'})`);
        }
        const more = now.shown - was.shown;
        if (more) changes.push(`${Math.abs(more)} ${more > 0 ? 'more' : 'fewer'} elements shown`);
        if (now.text !== was.text) changes.push('text on the page changed');
        const moved = page.url() !== address;
        if (moved) changes.push(`address changed to ${page.url()}`);
        const stopped = blocked - sent;
        if (stopped) changes.push(`${stopped} request${stopped > 1 ? 's' : ''} to send data or leave the page stopped`);
        if (!changes.length && !motion.length && own && changedElsewhere(plainBefore, await page.screenshot({ scale: 'css', caret: 'hide' }), own)) {
          changes.push('the screen changed');
        }
        const reacted = changes.some((c) => !c.includes('stopped')) || motion.length > 0;
        // An earlier click (an arrow, say) may have made this one show what is already there.
        const idle = !opener && !reacted && !stopped;
        if (idle && other) {
          queue.unshift({ element: other, similar, opener, current: false });
          continue;
        }
        clicked.push({
          key: was.key, label: was.label, similar, motion: [...new Set(motion)].slice(0, 6), changes, before, after,
          window: opener ? { opened: Boolean(popup), title: popup?.title } : undefined,
          // A control meant to open a window works only if one opens.
          result: (opener ? popup : reacted) ? 'reacts' : stopped ? 'blocked' : current && !opener ? 'current' : 'nothing',
        });
        // Put the page back before the next control is tried.
        if (popup) await closeWindow(page);
        if (moved) await page.goBack({ timeout: 5000 }).catch(() => {});
        else if (changes.length && !popup) {
          const open = now.attributes.some(([name, value]) => (name === 'aria-expanded' && value === 'true') || (name === 'open' && value !== null));
          if (open) await element.click({ timeout: 1000 }).catch(() => {});
          await page.keyboard.press('Escape');
        }
        await page.waitForTimeout(250);
      } catch {
        // covered, removed or hidden meanwhile
      } finally {
        await restoreOverlays(page).catch(() => {});
      }
    }
  } finally {
    page.off('dialog', dismiss);
    page.off('popup', closePopup);
    await page.unroute('**/*', guard).catch(() => {});
  }
  return clicked;
}
