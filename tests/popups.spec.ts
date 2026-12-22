/** Cookie banners and pop-ups stay hidden on every screen size, however they appear. */
import { expect, test as base } from '@playwright/test';
import { createServer } from 'node:http';
import { PNG } from 'pngjs';
import { TARGETS } from '../lib/devices.ts';
import { captureSite } from '../lib/site.ts';

const SCREENS = ['desktop-1440-chrome', 'desktop-1920-safari', 'ipad', 'galaxy-tab', 'iphone', 'android-small'].map((id) => TARGETS.find((t) => t.id === id)!);
const RED = 'position:fixed;left:0;right:0;bottom:0;height:200px;background:#f00;color:#fff;z-index:9';

/** Each address shows its banner in a different way. */
const PAGES: Record<string, string> = {
  '/at-once': `<div class="cookie-notice" style="${RED}">We use cookies</div>`,
  '/late': `<script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div style="${RED}">We use cookies <button>Accept</button></div>'), 2500)</script>`,
  '/on-scroll': `<script>addEventListener('scroll', () => { if (!window.shown) { window.shown = true; setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div class="consent-bar" style="${RED}">Consent</div>'), 100) } })</script>`,
  '/comes-back': `<div id="b" class="cookie-notice" style="${RED}">We use cookies</div><script>setInterval(() => b.style.cssText = '${RED}', 100)</script>`,
  // A banner inside a shadow tree, which page queries do not reach.
  '/shadow': `<div id="host"></div><script>host.attachShadow({ mode: 'open' }).innerHTML = '<div style="${RED}">We and our partners use cookies <button>Manage Preferences</button><button>Accept All</button><button>Reject All</button></div>'</script>`,
  // Not fixed to the screen, nothing in its names, and built from a footer: only what it asks gives it away.
  '/by-wording': `<footer style="position:absolute;left:0;right:0;top:300px;height:200px;background:#f00;color:#fff">We and our partners use cookies and similar technologies. <button>Manage Preferences</button><button>Accept All</button><button>Reject All</button></footer>`,
  // A vendor's banner, which is never visible, not even while the page is scrolled.
  '/vendor': `<script>window.seen = false; new MutationObserver(() => 0)</script><div id="onetrust-consent-sdk"><div style="${RED}">Cookies</div></div>
    <script>setInterval(() => { if (document.querySelector('#onetrust-consent-sdk').checkVisibility()) document.body.style.background = '#00f' }, 20)</script>`,
};

const test = base.extend<{ site: string }>({
  site: async ({}, use) => {
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;background:#fff"><main><h1>Shop</h1><div style="height:2600px"></div></main>${PAGES[req.url!] ?? ''}`,
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    await use(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    server.closeAllConnections();
    server.close();
  },
});

/** Whether any pixel has the banner's colour, or the colour of a banner that was seen. */
function colours(png: Buffer) {
  const { data } = PNG.sync.read(png);
  let red = false;
  let blue = false;
  for (let i = 0; i < data.length; i += 4) {
    red ||= data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0;
    blue ||= data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 255;
  }
  return { red, blue };
}

for (const screen of SCREENS) {
  test(`keeps banners out of the screenshot on ${screen.device} ${screen.browser}`, async ({ playwright, site }) => {
    const browser = await playwright[screen.engine].launch();
    try {
      for (const address of Object.keys(PAGES)) {
        const options = { url: site + address, viewport: screen.viewport, fullPage: true, scale: 1, profile: screen.profile, cssPixels: true, watch: address === '/late' };
        const shot = await captureSite(browser, options);
        expect(colours(shot.png), address).toEqual({ red: false, blue: false });
        expect(shot.warnings.join(), address).toMatch(/cookie banner|pop-up/);
      }
      // Switched off, the banner is part of the picture.
      const kept = await captureSite(browser, { url: `${site}/at-once`, viewport: screen.viewport, fullPage: false, scale: 1, profile: screen.profile, cssPixels: true, hidePopups: false });
      expect(colours(kept.png).red).toBe(true);
    } finally {
      await browser.close();
    }
  });
}
