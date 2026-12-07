/* global document */
// Takes the raw page screenshots from the demo build, so every picture shows
// the invented demo setup and matches the current UI. They go to .screenshots/
// (not committed); scripts/screenshots/compose.mjs builds the README pictures
// from them.
//
//   pnpm screenshots          (builds the demo, captures, composes)
//
// or step by step:
//
//   pnpm --filter @wardarr/web build:demo
//   node scripts/screenshots/capture.mjs
//   node scripts/screenshots/compose.mjs
//
// Playwright comes from apps/e2e.
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(repo, 'apps/e2e/package.json'))('@playwright/test');
const site = path.join(repo, 'apps/web/dist-demo');
const shots = path.join(repo, '.screenshots');
fs.mkdirSync(shots, { recursive: true });
if (!fs.existsSync(path.join(site, 'index.html'))) {
  console.error('Build the demo first: pnpm --filter @wardarr/web build:demo');
  process.exit(1);
}

// Desktop pages, in the order of the sidebar, in both themes (name-light.png
// for the light one).
const PAGES = [
  ['overview', '/'],
  ['issues', '/issues'],
  ['map', '/map'],
  ['discover', '/discover'],
  ['requests', '/requests'],
  ['now', '/now'],
  ['origins', '/origins'],
  ['live-tv', '/live-tv'],
  ['music', '/music'],
  ['history', '/history'],
  ['people', '/people'],
  ['devices', '/devices'],
  ['library', '/library'],
  ['quality', '/quality'],
  ['catalog', '/catalog'],
  ['catalog-posters', '/catalog?view=list&layout=poster'],
  ['converted-streams', '/converted-streams'],
  ['calendar', '/calendar'],
  ['cleaner', '/cleaner'],
  ['gatekeeper', '/gatekeeper'],
  ['hunting', '/hunting'],
  ['trash', '/trash'],
  ['tdarr', '/tdarr'],
  ['stream-pause', '/delivery?view=pause'],
  ['delivery', '/delivery'],
  ['indexers', '/indexers'],
  ['indexer-insights', '/indexer-insights'],
  ['indexer-priorities', '/indexer-priorities'],
  ['storage', '/storage'],
];

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

// Serve only the files the build produced; every other path gets the app
// shell, so a request path never reaches the file system.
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

// Let the demo answer its first requests, then drop the demo banner.
async function settle(page) {
  await page.waitForTimeout(2200);
  await page.evaluate(() => document.querySelectorAll('body > [role=note]').forEach((n) => n.remove()));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
}

const browser = await chromium.launch();
const options = { locale: 'en-US', reducedMotion: 'reduce' };

for (const scheme of ['dark', 'light']) {
  const desktop = await browser.newContext({
    ...options,
    colorScheme: scheme,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await desktop.newPage();
  for (const [name, route] of PAGES) {
    await page.goto(base + route);
    await settle(page);
    await page.screenshot({ path: path.join(shots, `${name}${scheme === 'light' ? '-light' : ''}.png`) });
  }
  if (scheme === 'dark') {
    await page.goto(base + '/');
    await settle(page);
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(400);
    await page.keyboard.type('rad', { delay: 60 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(shots, 'palette.png') });
  }
  await desktop.close();

  const phone = await browser.newContext({
    ...options,
    colorScheme: scheme,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const mobile = await phone.newPage();
  for (const [name, route] of [
    ['overview', '/'],
    ['now', '/now'],
    ['issues', '/issues'],
    ['cleaner', '/cleaner'],
  ]) {
    await mobile.goto(base + route);
    await settle(mobile);
    await mobile.screenshot({
      path: path.join(shots, `phone-${name}${scheme === 'light' ? '-light' : ''}.png`),
    });
  }
  await phone.close();
}

await browser.close();
server.close();
console.log('Screenshots written to .screenshots.');
