/** Which page text goes with each Figma text, before any value is compared. */
import { expect, test } from '@playwright/test';
import { pairTexts } from '../lib/checks.ts';

const at = (x: number, y: number, width: number, height = 20) => ({ x, y, width, height });
const figma = (text: string, box: ReturnType<typeof at>, fontSize = 14) => ({ text, box, positioned: true, style: { fontSize, lineHeight: fontSize * 1.4 } });
const site = (text: string, box: ReturnType<typeof at>, fontSize = 16) => ({ text, box, style: { fontSize } });
/** For each Figma text, the page text it was paired with and how. */
const paired = (design: ReturnType<typeof figma>[], page: ReturnType<typeof site>[], words = false) => {
  const { matches } = pairTexts(design, page, { words, positional: true });
  return design.map((_, d) => {
    const m = matches.get(d);
    return m ? `${m.kind}: ${page[m.page].text}` : 'none';
  });
};

test('a menu label worded differently on the site goes with the menu item, not with a paragraph that mentions it', () => {
  const design = [
    figma('Investments', at(248, 26, 76)),
    figma('Research', at(407, 26, 59)),
    figma('Allocation', at(1072, 2716, 44), 9.6), // a label inside a mock-up, drawn as a picture on the site
  ];
  const page = [
    site('Invest', at(281, 24, 43)),
    site('Research', at(479, 24, 67)),
    site('Analyse portfolio returns, sector-wise allocation and risk. Compare performance across investments and further investment research.', at(402, 2460, 635, 64)),
  ];
  expect(paired(design, page)).toEqual(['near: Invest', 'exact: Research', 'none']);
});

test('layers side by side in Figma that are one element on the site are all compared with it', () => {
  const box = at(342, 1484, 328, 84);
  const design = [figma('Invest On Your Own With', box, 20), figma('Flat Rs 20/order', box, 20)];
  const page = [site('Invest On Your Own With Flat Rs 20/order', at(110, 1433, 291, 52), 20)];
  expect(paired(design, page)).toEqual(['part: Invest On Your Own With Flat Rs 20/order', 'part: Invest On Your Own With Flat Rs 20/order']);
});

test('words found in a paragraph are not a part of it when the layers that say them are apart in Figma', () => {
  const design = [figma('Investments', at(248, 26, 76)), figma('Allocation', at(1072, 2716, 44))];
  const page = [site('Compare allocation across investments and more.', at(248, 40, 400, 20))];
  expect(paired(design, page)).toEqual(['none', 'none']);
});

test('a text Figma has twice goes with the copy on the site beside it', () => {
  const words = "HDFC Securities' financial literacy initiative helps people understand money.";
  const design = [figma(words, at(336, 6555, 600, 50), 18), figma(words, at(72, 9064, 600, 50), 18)];
  const page = [site(`${words} Read more`, at(72, 9111, 600, 50), 18)];
  expect(paired(design, page)).toEqual(['none', `near: ${words} Read more`]);
});

test('alike words far away are another element; the same long text that moved is still found', () => {
  const design = [
    figma('Investors', at(973, 9767, 80)),
    figma('Investor Charter', at(1198, 9705, 120)),
    figma('Registered Address: I Think Techno Campus, Building B, Floor 8', at(48, 9829, 600)),
  ];
  const page = [
    site('Invest', at(281, 24, 43)),
    site('Investor Charter & Grievance', at(639, 10405, 200), 14),
    site('Registered Address: I Think Techno Campus, Building B, Alpha, Office Floor 8, Near Kanjurmarg', at(72, 10892, 900), 14),
  ];
  expect(paired(design, page)).toEqual(['none', 'none', 'near: Registered Address: I Think Techno Campus, Building B, Alpha, Office Floor 8, Near Kanjurmarg']);
});

test('the same short words far away are another element: a card’s tag is not the footer’s link', () => {
  const design = [figma('IPO', at(101, 8558, 18, 12), 10), figma('MUTUAL FUNDS', at(1066, 8597, 70, 12), 10), figma('Mutual Funds', at(434, 691, 90), 16)];
  const page = [site('IPO', at(446, 10027, 23), 14), site('Mutual Funds', at(235, 10027, 90), 14), site('Mutual Funds', at(415, 679, 90), 16)];
  expect(paired(design, page)).toEqual(['none', 'none', 'exact: Mutual Funds']);
});

test('short words are found lower down with the long text beside them when a section above grew', () => {
  const design = [
    figma('Plans built for every kind of investor', at(72, 3000, 600), 32),
    figma('About us', at(72, 3060, 100)),
    figma('Read more', at(72, 3100, 100)),
  ];
  const page = [
    site('Read more', at(72, 1200, 100)), // another card's link, nearer to where Figma has it
    site('Plans built for every kind of investor', at(72, 3750, 600), 32),
    site('About us', at(72, 3810, 100)),
    site('Read more', at(72, 3850, 100)),
  ];
  expect(paired(design, page)).toEqual(['exact: Plans built for every kind of investor', 'exact: About us', 'exact: Read more']);
  const { matches } = pairTexts(design, page, { words: false, positional: true });
  expect(matches.get(2)?.page).toBe(3);
});

test('with wording not checked, only a text of about the same size covering the same place stands in for a rewritten one', () => {
  const design = [
    figma('Tools built for better decisions.', at(328, 2144, 784, 62), 44),
    figma('Busy? Your Investment advisor will manage it', at(548, 1490, 324, 56), 20),
    figma('One-click IPO & Portfolio Optimization', at(582, 1674, 289, 22), 16),
    figma('Important Information', at(1198, 9643, 185, 22), 18),
  ];
  const page = [
    site('Stock Portfolio Analysis Tools for Investors', at(364, 2093, 711, 125), 48), // the heading, rewritten
    site('Let Experts Manage Your Money', at(550, 1486, 265, 24), 16), // a list item where the card's heading was
    site('Open 3-in-1 Account', at(639, 1713, 163, 22), 18), // the button below the list
    site('Bonds', at(1312, 9683, 39, 17), 14), // a footer link beside the footer heading
  ];
  expect(paired(design, page)).toEqual(['position: Stock Portfolio Analysis Tools for Investors', 'none', 'none', 'none']);
});

test('a value read from other words on the site says which words they are', async () => {
  const { PNG } = await import('pngjs');
  const { emptySpec } = await import('../lib/baseline.ts');
  const { runChecks } = await import('../lib/checks.ts');
  const white = PNG.sync.write(Object.assign(new PNG({ width: 400, height: 120 }), { data: Buffer.alloc(400 * 120 * 4, 255) }));
  const text = (words: string, fontSize: number) => ({ id: '1:2', node: 'Heading', section: 'Plans', text: words, box: at(20, 20, 300, 40), positioned: true, style: { fontSize } });
  const spec = { ...emptySpec({ width: 400, height: 120 }), texts: [text('Tools built for better decisions.', 44)] };
  const page = { texts: [{ text: 'Stock Portfolio Analysis Tools', box: at(20, 18, 320, 44), positioned: true, style: { fontSize: 48 } }], boxes: [], images: [], looks: [], colors: [] };
  const checks = runChecks(spec as never, page, white, white, 1, 'standard', ['typography']);
  const size = checks.rows.find((r) => r.property === 'Font size')!;
  expect(size).toMatchObject({ expected: '44px', actual: '48px', ok: false });
  expect(size.reason).toBe('The site has other words in this place: “Stock Portfolio Analysis Tools”, where Figma has “Tools built for better decisions.”. The site value is read from that text. Figma sets font size to 44px; it shows 48px.');
});

test('when the page got shorter, a card’s tag is not the footer link that came up to its height', () => {
  const design = [
    figma('Know more. Invest better. Learn with HDFC Securities.', at(72, 8035, 808, 51), 36),
    figma('IPO', at(101, 8558, 18, 12), 10),
    figma('Start investing with HDFC Securities today.', at(72, 8942, 526, 106), 36),
    figma('One ecosystem. Three ways to invest.', at(288, 1174, 864, 62), 44),
    figma('Hello there, welcome to the platform', at(72, 444, 600, 30), 20),
  ];
  const page = [
    site('Know more. Invest better. Learn with HDFC Securities.', at(72, 7172, 546, 58), 36),
    site('Start investing with HDFC Securities today.', at(72, 8057, 415, 96), 36),
    site('IPO', at(446, 9091, 23, 17), 14), // the footer's link, about 1,400px below where the card went
    site('One Platform. Three Ways to Invest.', at(477, 1110, 486, 42), 30), // the heading, rewritten smaller in its place
    site('Hello there, welcome to the platform', at(72, 498, 600, 30), 20),
  ];
  expect(paired(design, page)).toEqual([
    'exact: Know more. Invest better. Learn with HDFC Securities.',
    'none',
    'exact: Start investing with HDFC Securities today.',
    'near: One Platform. Three Ways to Invest.',
    'exact: Hello there, welcome to the platform',
  ]);
});

/** A design of three parts checked against a page, with fonts and layout chosen. */
async function sectionCheck(pageTexts: ReturnType<typeof site>[]) {
  const { PNG } = await import('pngjs');
  const { emptySpec } = await import('../lib/baseline.ts');
  const { runChecks } = await import('../lib/checks.ts');
  const white = PNG.sync.write(Object.assign(new PNG({ width: 800, height: 900 }), { data: Buffer.alloc(800 * 900 * 4, 255) }));
  const text = (words: string, section: string, box: ReturnType<typeof at>, fontSize: number, n: number) => ({ id: `1:${n}`, node: words, section, text: words, box, positioned: true, style: { fontSize, lineHeight: fontSize * 1.4 } });
  const spec = {
    ...emptySpec({ width: 800, height: 900 }),
    sections: [
      { name: 'Welcome', box: at(0, 0, 800, 300) },
      { name: 'Our plans', box: at(0, 300, 800, 300) },
      { name: 'Contact us', box: at(0, 600, 800, 300) },
    ],
    texts: [
      text('Welcome to the investing platform for everyone', 'Welcome', at(40, 40, 600, 40), 32, 1),
      text('Open an account in a few minutes from your phone.', 'Welcome', at(40, 100, 600, 24), 16, 2),
      text('No paperwork and no branch visits needed at all.', 'Welcome', at(40, 140, 600, 24), 16, 7),
      text('Our plans', 'Our plans', at(40, 340, 300, 40), 32, 3),
      text('Pick the plan that suits how you invest', 'Our plans', at(40, 400, 600, 24), 16, 4),
      text('Every plan comes with research and live support.', 'Our plans', at(40, 440, 600, 24), 16, 8),
      text('Contact us whenever you need a hand', 'Contact us', at(40, 640, 600, 40), 32, 5),
      text('We answer every message within one working day.', 'Contact us', at(40, 700, 600, 24), 16, 6),
      text('You can also call us on the number below.', 'Contact us', at(40, 740, 600, 24), 16, 9),
    ],
  };
  const page = { texts: pageTexts.map((t) => ({ ...t, positioned: true })), boxes: [], images: [], looks: [], colors: [] };
  return runChecks(spec as never, page, white, white, 1, 'standard', ['typography', 'size']);
}

test('a part of the design the site does not have is one finding, and its texts are not compared with the next part', async () => {
  const checks = await sectionCheck([
    site('Welcome to the investing platform for everyone', at(40, 40, 600, 40), 32),
    site('Open an account in a few minutes from your phone.', at(40, 100, 600, 24), 16),
    site('No paperwork and no branch visits needed at all.', at(40, 140, 600, 24), 16),
    // “Our plans” is not on the site: “Contact us” comes right after the welcome, where the plans were.
    site('Contact us whenever you need a hand', at(40, 340, 600, 40), 32),
    site('Pick the support that suits how you work', at(40, 400, 600, 24), 18),
    site('We answer every message within one working day.', at(40, 440, 600, 24), 16),
    site('You can also call us on the number below.', at(40, 480, 600, 24), 16),
  ]);
  const missing = checks.findings.find((f) => f.title.startsWith('Section is not on the site'));
  expect(missing).toMatchObject({ priority: 'must', title: 'Section is not on the site: “Our plans”' });
  expect(missing!.places[0].design).toEqual({ x: 0, y: 300, width: 800, height: 300 });
  expect(missing!.places[0].reason).toContain('between “Welcome” and “Contact us”');
  // Nothing of the missing part was compared with what stands in its place.
  expect(checks.rows.filter((r) => r.element.startsWith('Pick the plan') || r.element === 'Our plans').map((r) => r.property)).toEqual(['Section is missing']);
  expect(checks.findings.filter((f) => f.area === 'typography')).toEqual([]);
});

test('a part of the site that no part of the design stands for is one finding, outlined on the site', async () => {
  const checks = await sectionCheck([
    site('Welcome to the investing platform for everyone', at(40, 40, 600, 40), 32),
    site('Open an account in a few minutes from your phone.', at(40, 100, 600, 24), 16),
    site('No paperwork and no branch visits needed at all.', at(40, 140, 600, 24), 16),
    site('Our plans', at(40, 340, 300, 40), 32),
    site('Pick the plan that suits how you invest', at(40, 400, 600, 24), 16),
    site('Every plan comes with research and live support.', at(40, 440, 600, 24), 16),
    // A whole block the design does not have, pushing “Contact us” down.
    site('Download our new app today', at(40, 640, 600, 40), 28),
    site('Trade on the go with alerts and live prices.', at(40, 700, 600, 24), 16),
    site('Contact us whenever you need a hand', at(40, 940, 600, 40), 32),
    site('We answer every message within one working day.', at(40, 1000, 600, 24), 16),
    site('You can also call us on the number below.', at(40, 1040, 600, 24), 16),
  ]);
  const extra = checks.findings.find((f) => f.title.startsWith('Section on the site is not in Figma'));
  expect(extra).toMatchObject({ priority: 'should', title: 'Section on the site is not in Figma: “Download our new app today”' });
  expect(extra!.places[0].site).toEqual({ x: 40, y: 640, width: 600, height: 84 });
  expect(checks.findings.filter((f) => f.title.startsWith('Section is not on the site'))).toEqual([]);
});

test('texts are matched in order, top to bottom: each Figma item takes the site item in its own turn', () => {
  const design = [
    figma('Learn with guides, explainers and tools from HDFC Securities.', at(72, 7440, 600), 16),
    figma('Invest smarter', at(72, 7522, 200), 24),
    figma('Plan ahead', at(72, 7663, 200), 24),
    figma('Stay fraud-aware', at(72, 7746, 200), 24),
  ];
  const page = [
    site('Learn with guides, explainers and tools from HDFC Securities.', at(72, 6720, 600), 16),
    site('Smart Investing', at(72, 6800, 200), 24),
    site('Money Plans That Work', at(72, 6916, 260), 24),
    site('Stay Money-Safe', at(72, 6998, 200), 24),
  ];
  expect(paired(design, page).slice(1)).toEqual(['near: Smart Investing', 'position: Money Plans That Work', 'position: Stay Money-Safe']);
});

test('a page of thousands of reworded texts is put in order without running out of stack or time', () => {
  const count = 2500;
  const design = Array.from({ length: count }, (_, i) => figma(`Row ${i}: the quick brown fox jumps over item ${i}`, at(0, i * 30, 300), 16));
  const page = Array.from({ length: count }, (_, i) => site(`Row ${i}: the quick brown fox leaps over item ${i}`, at(0, i * 30 + 4, 300)));
  const started = Date.now();
  const result = paired(design, page, true);
  expect(Date.now() - started).toBeLessThan(30000);
  expect(result.every((r, i) => r === `near: ${page[i].text}`)).toBe(true);
});
