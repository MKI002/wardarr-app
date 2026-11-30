/* global document */
// Records the tour animation for the README (docs/assets/tour.gif) from the
// demo build, so it only ever shows the invented demo setup.
//
//   pnpm --filter @wardarr/web build:demo
//   node scripts/screenshots/tour.mjs
//
// Every frame is a full screenshot at twice the pixel density (not a screen
// video), scaled down once with Lanczos and encoded with its own 256-colour
// palette, so text stays sharp. Needs ffmpeg on the PATH.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(repo, 'apps/e2e/package.json'))('@playwright/test');
const site = path.join(repo, 'apps/web/dist-demo');
const out = path.join(repo, 'docs/assets/tour.gif');
const WIDTH = Number(process.env.TOUR_WIDTH ?? 1600);
if (!fs.existsSync(path.join(site, 'index.html'))) {
  console.error('Build the demo first: pnpm --filter @wardarr/web build:demo');
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wardarr-tour-'));
const browser = await chromium.launch();
const context = await browser.newContext({
  locale: 'en-US',
  colorScheme: 'dark',
  reducedMotion: 'reduce',
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
const page = await context.newPage();

// The tour: one stop per place, the way someone would click through it.
const STOPS = [
  ['/', 2.8],
  ['/issues', 2.4],
  ['/map', 2.6],
  ['/discover', 2.4],
  ['/library', 2.4],
  ['/calendar', 2.2],
  ['/quality', 2.4],
  ['/cleaner', 2.4],
  ['/indexer-insights', 2.4],
];

// Each clip is a still (shown for a while) or a short run of frames.
const clips = [];
let n = 0;
async function shot() {
  const file = path.join(tmp, `f${String(n++).padStart(4, '0')}.png`);
  await page.screenshot({ path: file });
  return file;
}
async function settle() {
  await page.waitForTimeout(1800);
  await page.evaluate(() => document.querySelectorAll('body > [role=note]').forEach((el) => el.remove()));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
}

for (const [route, seconds] of STOPS) {
  await page.goto(base + route);
  await settle();
  clips.push({ file: await shot(), seconds });
}

// Finish with the command palette: open it and type, one frame per key.
await page.goto(base + '/');
await settle();
await page.keyboard.press('Control+k');
await page.waitForTimeout(350);
clips.push({ file: await shot(), seconds: 0.6 });
for (const key of 'radarr') {
  await page.keyboard.type(key);
  await page.waitForTimeout(160);
  clips.push({ file: await shot(), seconds: 0.18, cut: true });
}
clips.at(-1).seconds = 2.6;
await browser.close();
server.close();

// Scale every still once and blend short cross-fades between them (cuts
// while typing). A still is one GIF frame with a long delay, so the file stays
// small; every frame gets its own palette.
const scaled = clips.map((c, i) => {
  const file = path.join(tmp, `s${String(i).padStart(3, '0')}.png`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', c.file, '-vf', `scale=${WIDTH}:-2:flags=lanczos`, file]);
  return { ...c, file };
});
const FADE_STEPS = 2;
const STEP = 0.08;
const list = [];
scaled.forEach((c, i) => {
  if (i > 0 && !c.cut) {
    for (let k = 1; k <= FADE_STEPS; k++) {
      const file = path.join(tmp, `b${String(i).padStart(3, '0')}-${k}.png`);
      const a = (k / (FADE_STEPS + 1)).toFixed(3);
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-i',
        c.file,
        '-i',
        scaled[i - 1].file,
        '-filter_complex',
        `[0][1]blend=all_mode=normal:all_opacity=${a}`,
        file,
      ]);
      list.push([file, STEP]);
    }
  }
  list.push([c.file, c.seconds]);
});
const concat = path.join(tmp, 'list.txt');
fs.writeFileSync(
  concat,
  list.map(([file, d]) => `file '${file}'\nduration ${d}\n`).join('') + `file '${list.at(-1)[0]}'\n`,
);
execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    concat,
    '-filter_complex',
    'split[a][b];[a]palettegen=stats_mode=single:max_colors=256[p];[b][p]paletteuse=new=1:dither=sierra2_4a',
    '-fps_mode',
    'vfr',
    '-loop',
    '0',
    out,
  ],
  { stdio: 'inherit' },
);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`Tour written to ${path.relative(repo, out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB).`);
