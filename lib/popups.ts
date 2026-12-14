/** Hides cookie banners, pop-ups and other chosen elements for as long as a page is checked. */
import type { BrowserContext, Page } from '@playwright/test';

export type HideOptions = { popups: boolean; selectors: string[] };

/** Widely used consent tools, recognised by name. */
const KNOWN =
  '#onetrust-consent-sdk, #CybotCookiebotDialog, #CybotCookiebotDialogBodyUnderlay, #usercentrics-root, ' +
  '#didomi-host, #truste-consent-track, .qc-cmp2-container, .osano-cm-window, .cc-window, #cookie-law-info-bar';

/** Keeps the known consent tools from ever showing, from the first moment of every page. */
export const blockKnownBanners = (context: BrowserContext) =>
  context.addInitScript((known) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`${known} { display: none !important }`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    (window as unknown as { __visualCompareSheet?: CSSStyleSheet }).__visualCompareSheet = sheet;
  }, KNOWN);

type Hider = { sweep: () => void; notes: () => string[]; lift: (everything: boolean) => void; restore: () => void };
type Holder = Window & { __visualCompareHider?: Hider; __visualCompareSheet?: CSSStyleSheet };

/**
 * Lets windows open again, for a click. Banners covering the page stay out of the
 * way, unless `everything` is asked for: some consent tools use one element for the
 * banner and for the preferences window. `restoreOverlays` goes back to hiding.
 */
export const liftOverlays = (page: Page, everything = false) =>
  page.evaluate((everything) => (window as unknown as Holder).__visualCompareHider?.lift(everything), everything);
export const restoreOverlays = (page: Page) => page.evaluate(() => (window as unknown as Holder).__visualCompareHider?.restore());

/**
 * Hides what is there now and keeps watching, so a banner that appears later or
 * comes back stays hidden. Elements are hidden, never clicked: nothing is accepted
 * or rejected on the site. Call it again to hear what has been hidden so far.
 */
export function hideOverlays(page: Page, options: HideOptions): Promise<string[]> {
  return page.evaluate(
    ({ popups, selectors, known }) => {
      const holder = window as unknown as Holder;
      if (!holder.__visualCompareHider) {
        const banners = new Set<Element>();
        const dialogs = new Set<Element>();
        const chosen = new Map<string, Set<Element>>();
        const invalid: string[] = [];
        /** How each element's display was set before it was hidden. */
        const original = new Map<Element, [value: string, priority: string]>();
        const hide = (el: Element) => {
          const style = (el as HTMLElement).style;
          if (!style) return;
          if (!original.has(el)) original.set(el, [style.getPropertyValue('display'), style.getPropertyPriority('display')]);
          style.setProperty('display', 'none', 'important');
        };
        const show = (el: Element) => {
          const [value, priority] = original.get(el) ?? ['', ''];
          if (value) (el as HTMLElement).style.setProperty('display', value, priority);
          else (el as HTMLElement).style.removeProperty('display');
          original.delete(el);
        };
        /** While lifted, pop-ups may open; only what the person chose stays hidden. */
        let lifted = false;
        let held: Element[] = [];
        const consentName = /cookie|consent|gdpr|onetrust|cookiebot|usercentrics|didomi|truste|qc-cmp|osano/i;
        const consentText = /\b(cookies?|consent)\b/i;

        const sweep = () => {
          for (const selector of selectors) {
            try {
              const found = chosen.get(selector) ?? new Set<Element>();
              chosen.set(selector, found);
              for (const el of Array.from(document.querySelectorAll(selector))) {
                found.add(el);
                hide(el);
              }
            } catch {
              if (!invalid.includes(selector)) invalid.push(selector);
              chosen.delete(selector);
            }
          }
          if (!popups || !document.body || lifted) return;
          // A known tool is already out of sight; it still belongs in the report.
          for (const el of Array.from(document.querySelectorAll(known))) {
            if (el.childElementCount || el.shadowRoot) banners.add(el);
            hide(el);
          }
          for (const el of Array.from(document.body.querySelectorAll('*'))) {
            // Never hide the page itself or its navigation.
            if (['HEADER', 'NAV', 'MAIN', 'FOOTER'].includes(el.tagName) || el.querySelector('main, h1')) continue;
            if (!el.checkVisibility()) continue;
            const style = getComputedStyle(el);
            const role = el.getAttribute('role');
            const modal = el.getAttribute('aria-modal') === 'true' || role === 'dialog' || role === 'alertdialog';
            const floating = style.position === 'fixed' || style.position === 'sticky';
            if (!floating && !modal) continue;
            const text = `${(el as HTMLElement).innerText ?? ''} ${el.shadowRoot?.textContent ?? ''}`.slice(0, 2000);
            const name = `${el.id} ${el.getAttribute('class') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
            if (consentName.test(name) || consentText.test(text)) {
              hide(el);
              banners.add(el);
            } else if (modal && floating) {
              hide(el);
              dialogs.add(el);
            }
          }
          if (!banners.size && !dialogs.size) return;
          // A pop-up often darkens the page and stops it scrolling.
          for (const el of Array.from(document.body.querySelectorAll('*'))) {
            if (getComputedStyle(el).position !== 'fixed' || !el.checkVisibility()) continue;
            const r = el.getBoundingClientRect();
            if (
              r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.95 && !(el as HTMLElement).innerText?.trim() &&
              /backdrop|overlay|mask|underlay/i.test(`${el.id} ${el.getAttribute('class') ?? ''}`)
            ) hide(el);
          }
          for (const el of [document.documentElement, document.body]) {
            if (getComputedStyle(el).overflow === 'hidden') el.style.setProperty('overflow', 'visible', 'important');
          }
        };

        let due = false;
        new MutationObserver(() => {
          // At once, before the next frame is drawn: put back what was shown again.
          for (const el of [...(lifted ? held : [...banners, ...dialogs]), ...[...chosen.values()].flatMap((set) => [...set])]) {
            if ((el as HTMLElement).style && (el as HTMLElement).style.display !== 'none') hide(el);
          }
          // Shortly after: look for new arrivals.
          if (due) return;
          due = true;
          setTimeout(() => {
            due = false;
            sweep();
          }, 250);
        }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'open', 'aria-modal'] });

        const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
        const lift = (everything: boolean) => {
          lifted = true;
          if (holder.__visualCompareSheet) holder.__visualCompareSheet.disabled = true;
          const popped = [...banners, ...dialogs].filter((el) => original.has(el));
          popped.forEach(show);
          if (everything) return;
          // The banners themselves are on screen again; a window not yet opened is not.
          held = popped.flatMap((el) => [el, ...Array.from(el.querySelectorAll('*'))]).filter((el) => {
            if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
            const style = getComputedStyle(el);
            return style.position === 'fixed' || style.position === 'sticky' || el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true';
          });
          held.forEach(hide);
        };
        const restore = () => {
          held.forEach(show);
          held = [];
          lifted = false;
          if (holder.__visualCompareSheet) holder.__visualCompareSheet.disabled = false;
          for (const el of [...banners, ...dialogs]) hide(el);
          sweep();
        };

        holder.__visualCompareHider = {
          sweep,
          lift,
          restore,
          notes: () => [
            ...selectors.map((selector) =>
              invalid.includes(selector)
                ? `Not a valid selector, so nothing was hidden: ${selector}`
                : chosen.get(selector)?.size ? `Hidden as requested: ${selector}` : `Nothing matched the selector to hide: ${selector}`,
            ),
            ...(banners.size ? [`${count(banners.size, 'A cookie banner was', 'cookie banner elements were')} hidden before the screenshot`] : []),
            ...(dialogs.size ? [`${count(dialogs.size, 'A pop-up was', 'pop-ups were')} hidden before the screenshot`] : []),
          ],
        };
      }
      holder.__visualCompareHider.sweep();
      return holder.__visualCompareHider.notes();
    },
    { ...options, known: KNOWN },
  );
}
