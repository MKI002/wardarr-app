/* global document, window, getComputedStyle */
// Captures every page of the demo build for a UI review: desktop in both
// themes and both languages, a phone, every tab inside a page, and an
// inventory (size, words, controls, overlapping labels) as JSON.
//
//   pnpm --filter @wardarr/web build:demo
//   node scripts/ui-review/capture.mjs <out dir> [route ...]
//
// The review itself (three scorers per page) reads the files this writes.
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(repo, 'apps/e2e/package.json'))('@playwright/test');
const site = process.env.SITE ? path.resolve(process.env.SITE) : path.join(repo, 'apps/web/dist-demo');
const [outArg, ...routeArgs] = process.argv.slice(2);
if (!outArg) {
  console.error('Usage: node scripts/ui-review/capture.mjs <out dir> [route ...]');
  process.exit(1);
}
if (!fs.existsSync(path.join(site, 'index.html'))) {
  console.error('Build the demo first: pnpm --filter @wardarr/web build:demo');
  process.exit(1);
}
const out = path.resolve(outArg);
fs.mkdirSync(out, { recursive: true });

const ROUTES = routeArgs.length
  ? routeArgs
  : [
      '/',
      '/issues',
      '/map',
      '/discover',
      '/requests',
      '/live-tv',
      '/music',
      '/library',
      '/quality',
      '/calendar',
      '/cleaner',
      '/hunting',
      '/gatekeeper',
      '/trash',
      '/tdarr',
      '/delivery',
      '/history',
      '/history?import=2',
      '/delivery?view=moved',
      '/delivery?view=pause',
      '/indexers',
      '/indexer-insights',
      '/indexer-priorities',
      '/storage',
      '/settings',
    ];

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};
const FILES = new Map(
  fs
    .readdirSync(site, { recursive: true })
    .map((rel) => path.join(site, rel))
    .filter((file) => fs.statSync(file).isFile())
    .map((file) => ['/' + path.relative(site, file).split(path.sep).join('/'), file]),
);
const server = http.createServer((req, res) => {
  const file = FILES.get((req.url ?? '/').split('?')[0]) ?? path.join(site, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const slug = (route) => (route === '/' ? 'overview' : route.slice(1).replace(/[/?=&]/g, '_'));

async function settle(page) {
  await page.waitForTimeout(2200);
  await page.evaluate(() => document.querySelectorAll('body > [role=note]').forEach((n) => n.remove()));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
}

// Size, words, controls and labels that overlap each other inside <main>.
function inventory() {
  const main = document.querySelector('main') ?? document.body;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const label = (el) =>
    (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const controls = [
    ...main.querySelectorAll('button, a[href], input, select, textarea, [role=tab], [role=switch]'),
  ]
    .filter(visible)
    .map((el) => ({ tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), label: label(el) }));
  const headings = [...main.querySelectorAll('h1, h2, h3, h4')].filter(visible).map(label);
  // Text nobody sees: hidden for screen readers' sake, faded out, or one
  // of the rolling digits an odometer keeps outside its window.
  const hidden = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      if (n.getAttribute('aria-hidden') === 'true') return true;
      const s = getComputedStyle(n);
      if (Number(s.opacity) < 0.05 || s.visibility === 'hidden') return true;
      if (s.position === 'absolute' && s.clip !== 'auto' && s.clip !== '') return true;
      if (n.classList?.contains('sr-only')) return true;
    }
    return false;
  };
  const clipped = (el, r) => {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.overflow === 'visible' && s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const c = n.getBoundingClientRect();
      const w = Math.min(r.right, c.right) - Math.max(r.left, c.left);
      const h = Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top);
      if (w <= 0 || h <= 0 || (w * h) / (r.width * r.height) < 0.5) return true;
    }
    return false;
  };
  // Leaf text boxes: elements whose own text nodes are not empty, plus svg text.
  const boxes = [];
  const walker = document.createTreeWalker(main, 4);
  const seen = new Set();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.textContent.trim()) continue;
    const el = node.parentElement;
    if (!el || seen.has(el) || !visible(el) || hidden(el)) continue;
    seen.add(el);
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || clipped(el, r)) continue;
    boxes.push({ el, text: node.textContent.trim().slice(0, 40), r });
  }
  const overlaps = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w <= 1 || h <= 1) continue;
      const share = (w * h) / Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
      if (share > 0.15) overlaps.push([a.text, b.text, Math.round(share * 100)]);
    }
  }
  return {
    height: document.documentElement.scrollHeight,
    words: (main.innerText || '').split(/\s+/).filter(Boolean).length,
    headings,
    controls,
    overlaps: overlaps.slice(0, 40),
    horizontalScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

const browser = await chromium.launch();
const VARIANTS = [
  { id: 'desktop-dark-en', locale: 'en-US', colorScheme: 'dark', viewport: { width: 1440, height: 900 } },
  { id: 'desktop-light-de', locale: 'de-DE', colorScheme: 'light', viewport: { width: 1440, height: 900 } },
  {
    id: 'phone-dark-de',
    locale: 'de-DE',
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
];
const report = {};
for (const variant of VARIANTS) {
  const { id, ...options } = variant;
  const context = await browser.newContext({ ...options, reducedMotion: 'reduce', deviceScaleFactor: 1 });
  const page = await context.newPage();
  for (const route of ROUTES) {
    const name = slug(route);
    await page.goto(base + route);
    await settle(page);
    // The first screen as a person sees it, then the whole page.
    await page.screenshot({ path: path.join(out, `${name}--${id}--fold.png`) });
    await page.screenshot({ path: path.join(out, `${name}--${id}--full.png`), fullPage: true });
    const entry = (report[name] ??= {});
    entry[id] = await page.evaluate(inventory);
    // Tabs inside the page: capture each one on the main desktop variant.
    if (id === 'desktop-dark-en') {
      const tabs = await page.locator('main [role=tab]').all();
      entry.tabs = [];
      for (const [i, tab] of tabs.entries()) {
        const text = ((await tab.textContent()) ?? `tab${i}`).replace(/\s+/g, ' ').trim();
        if (!(await tab.isVisible())) continue;
        await tab.click().catch(() => {});
        await page.waitForTimeout(900);
        const file = `${name}--${id}--tab${i}.png`;
        await page.screenshot({ path: path.join(out, file), fullPage: true });
        entry.tabs.push({ text, file, ...(await page.evaluate(inventory)) });
      }
    }
  }
  await context.close();
}
fs.writeFileSync(path.join(out, 'inventory.json'), JSON.stringify(report, null, 2));
await browser.close();
server.close();
console.log(`Captured ${ROUTES.length} routes into ${out}`);
