/* global Image, document */
// Builds the README pictures from the raw screenshots of capture.mjs:
// the banner, the hero collage, one picture for each pillar and the social
// preview. Every picture comes in a dark and a light version that the README
// swaps with <picture>. Nothing here needs more than Playwright (from
// apps/e2e), so it runs on Windows without ffmpeg or an image library.
//
//   pnpm screenshots                       (build demo, capture, compose)
//   node scripts/screenshots/compose.mjs   (compose only, after a capture)
//
// Writes docs/assets/{banner,hero,calm,watching,people,library,downloads}-{dark,light}
// and docs/assets/social-preview.png (a PNG, as the repository settings want it). The others are
// lossy WebP, so each one stays well under 600 KB. Colours follow docs/DESIGN.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(repo, 'apps/e2e/package.json'))('@playwright/test');
const shots = path.join(repo, '.screenshots');
const assets = path.join(repo, 'docs/assets');
if (!fs.existsSync(path.join(shots, 'overview.png'))) {
  console.error('Capture the screenshots first: node scripts/screenshots/capture.mjs');
  process.exit(1);
}

const dataUri = (file, type = 'image/png') =>
  `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
const THEMES = {
  dark: {
    bg: '#0b0c13',
    glowA: '#9d8cff',
    glowB: '#4f7cff',
    glow: 0.28,
    frame: '#2a2c40',
    ink: '#e9eaf2',
    soft: '#a3a6bd',
    shadow: 0.6,
  },
  light: {
    bg: '#f3f2fb',
    glowA: '#7b66ff',
    glowB: '#4f9dff',
    glow: 0.22,
    frame: '#d9d8ea',
    ink: '#151628',
    soft: '#55586f',
    shadow: 0.22,
  },
};
const css = (t) => `*{box-sizing:border-box;margin:0}
body{font-family:Inter,system-ui,sans-serif;background:${t.bg}}
.stage{position:relative;overflow:hidden;background:${t.bg}}
.glow{position:absolute;border-radius:50%;filter:blur(90px);opacity:${t.glow}}
.win{position:absolute;overflow:hidden;border-radius:18px;border:1px solid ${t.frame};
  box-shadow:0 30px 80px rgba(8,6,30,${t.shadow}),0 6px 18px rgba(8,6,30,${t.shadow / 2})}
.win img{position:absolute;display:block}
h1{font:700 52px/1.1 Inter,system-ui,sans-serif;letter-spacing:-.02em;color:${t.ink}}
p{font:400 24px/1.45 Inter,system-ui,sans-serif;color:${t.soft};margin-top:22px}`;

// A window showing a whole desktop screenshot (1440 × 900) at width w.
const win = (src, { x, y, w, r = 0, z = 1 }) =>
  `<div class="win" style="left:${x}px;top:${y}px;width:${w}px;height:${w * 0.625}px;z-index:${z};transform:rotate(${r}deg)">
    <img src="${src}" style="left:0;top:0;width:100%"></div>`;
// A window showing only the part of a desktop screenshot that starts at (cx, cy)
// and is cw × ch big (all in the 1440 × 900 coordinates of the page), zoomed
// to fill w × (w * ch / cw).
const crop = (src, { x, y, w, cx, cy, cw, ch, r = 0, z = 1 }) => {
  const k = w / cw;
  return `<div class="win" style="left:${x}px;top:${y}px;width:${w}px;height:${ch * k}px;z-index:${z};transform:rotate(${r}deg)">
    <img src="${src}" style="left:${-cx * k}px;top:${-cy * k}px;width:${1440 * k}px"></div>`;
};
// A phone screenshot (390 × 844) at width w.
const phone = (src, { x, y, w, r = 0, z = 3 }) =>
  `<div class="win" style="left:${x}px;top:${y}px;width:${w}px;height:${(w * 844) / 390}px;z-index:${z};border-radius:${w * 0.13}px;transform:rotate(${r}deg)">
    <img src="${src}" style="left:0;top:0;width:100%"></div>`;

const glows = (t, w, h) => `
  <div class="glow" style="width:${h}px;height:${h}px;left:${-h * 0.36}px;top:${-h * 0.62}px;background:${t.glowA}"></div>
  <div class="glow" style="width:${h}px;height:${h}px;right:${-h * 0.22}px;bottom:${-h * 0.7}px;background:${t.glowB}"></div>`;

// The scenes. W × H is the stage; pic(name) is the screenshot in the theme.
// Windows that sit behind the main one show only the page, without the
// sidebar, so the picture does not repeat it.
const page = (src, o) => crop(src, { cx: 290, cy: 0, cw: 1150, ch: 720, ...o });
const SCENES = {
  // Four pages of the app, fanned out, with the phone in front.
  hero: {
    h: 860,
    html: (pic, ph) =>
      win(pic('map'), { x: -170, y: 220, w: 920, r: -2.5, z: 1 }) +
      win(pic('now'), { x: 850, y: 120, w: 880, r: 2.5, z: 1 }) +
      win(pic('overview'), { x: 250, y: 50, w: 1100, z: 2 }) +
      phone(ph('issues'), { x: 1160, y: 270, w: 270, r: 2, z: 3 }),
  },
  // Home: issues by cause, and the map of the stack.
  calm: {
    h: 760,
    html: (pic, ph) =>
      win(pic('issues'), { x: 80, y: 60, w: 1000, z: 1 }) +
      page(pic('map'), { x: 640, y: 190, w: 860, z: 2 }) +
      phone(ph('overview'), { x: 1330, y: 270, w: 210, z: 3 }),
  },
  // Watching: who, from where, and whether the upload carries it.
  watching: {
    h: 820,
    html: (pic) =>
      win(pic('now'), { x: 60, y: 60, w: 900, z: 1 }) +
      crop(pic('delivery'), { x: 990, y: 40, w: 540, cx: 296, cy: 268, cw: 1090, ch: 632, z: 2 }) +
      crop(pic('origins'), { x: 590, y: 330, w: 900, cx: 296, cy: 380, cw: 1100, ch: 520, z: 3 }),
  },
  // People and devices.
  people: {
    h: 760,
    html: (pic) =>
      win(pic('people'), { x: 70, y: 60, w: 980, z: 1 }) +
      page(pic('devices'), { x: 640, y: 170, w: 880, z: 2 }),
  },
  // Library and quality: catalog, file scores, storage forecast.
  library: {
    h: 780,
    html: (pic) =>
      page(pic('quality'), { x: 0, y: 140, w: 800, r: -2, z: 1 }) +
      page(pic('storage'), { x: 810, y: 120, w: 800, r: 2, z: 1 }) +
      crop(pic('catalog-posters'), { x: 250, y: 100, w: 1100, cx: 0, cy: 0, cw: 1440, ch: 770, z: 2 }),
  },
  // Downloads: the stuck-download queue, what the file filter blocked, the
  // calm auto search, and the queue on a phone.
  downloads: {
    h: 780,
    html: (pic, ph) =>
      win(pic('cleaner'), { x: 40, y: 100, w: 920, z: 1 }) +
      crop(pic('hunting'), { x: 860, y: 40, w: 700, cx: 296, cy: 286, cw: 1100, ch: 620, z: 2 }) +
      crop(pic('gatekeeper'), { x: 720, y: 380, w: 600, cx: 296, cy: 262, cw: 1100, ch: 640, z: 3 }) +
      phone(ph('cleaner'), { x: 1330, y: 262, w: 230, r: 2, z: 4 }),
  },
};

const browser = await chromium.launch();
const canvas = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });

// PNG buffer to lossy WebP, in the browser, so no encoder has to be installed.
async function toWebp(png, quality = 0.94) {
  const b64 = await canvas.evaluate(
    async ([data, q]) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/webp', q).split(',')[1];
    },
    [png.toString('base64'), quality],
  );
  return Buffer.from(b64, 'base64');
}

for (const [scheme, t] of Object.entries(THEMES)) {
  const suffix = scheme === 'light' ? '-light' : '';
  const pic = (name) => dataUri(path.join(shots, `${name}${suffix}.png`));
  const ph = (name) => dataUri(path.join(shots, `phone-${name}${suffix}.png`));

  for (const [name, scene] of Object.entries(SCENES)) {
    await canvas.setViewportSize({ width: 1600, height: scene.h });
    await canvas.setContent(`<style>${css(t)}</style>
      <div class="stage" style="width:1600px;height:${scene.h}px">${glows(t, 1600, scene.h)}${scene.html(pic, ph)}</div>`);
    await canvas.waitForTimeout(300);
    const png = await canvas.screenshot();
    fs.writeFileSync(path.join(assets, `${name}-${scheme}.webp`), await toWebp(png));
  }

  // Banner for the top of the README: the name and the promise on the left,
  // three pages leaning into the picture on the right.
  const lockup = dataUri(path.join(assets, `wardarr-lockup-on-${scheme}.svg`), 'image/svg+xml');
  await canvas.setViewportSize({ width: 1600, height: 560 });
  await canvas.setContent(`<style>${css(t)}
    .deck{position:absolute;left:760px;top:-40px;width:1300px;height:700px;perspective:2200px}
    .card{position:absolute;width:980px;border-radius:16px;overflow:hidden;border:1px solid ${t.frame};
      transform-origin:left center;box-shadow:0 30px 90px rgba(0,0,0,${scheme === 'dark' ? 0.55 : 0.18})}
    .card img{display:block;width:100%}
    .fade{position:absolute;inset:0;background:linear-gradient(90deg,${t.bg} 0%,transparent 9%,transparent 70%,${t.bg} 100%)}
    h1{font-size:54px} p{font-size:23px}</style>
    <div class="stage" style="width:1600px;height:560px">
    <div class="glow" style="width:900px;height:900px;left:-330px;top:-560px;background:${t.glowA}"></div>
    <div class="glow" style="width:900px;height:900px;right:-200px;bottom:-640px;background:${t.glowB}"></div>
    <div class="deck">
      <div class="card" style="left:300px;top:40px;transform:rotateY(-24deg) rotateX(6deg);opacity:.55"><img src="${pic('overview')}"></div>
      <div class="card" style="left:150px;top:90px;transform:rotateY(-24deg) rotateX(6deg);opacity:.8"><img src="${pic('discover')}"></div>
      <div class="card" style="left:0;top:140px;transform:rotateY(-24deg) rotateX(6deg)"><img src="${pic('map')}"></div>
    </div>
    <div class="fade"></div>
    <div style="position:absolute;left:96px;top:118px;width:640px">
      <img src="${lockup}" style="width:250px;margin-bottom:38px">
      <h1>One calm place for your whole media stack.</h1>
      <p>Self-hosted control center for the *arr apps, download clients, media servers, Seerr and Tdarr.</p>
    </div></div>`);
  await canvas.waitForTimeout(300);
  fs.writeFileSync(path.join(assets, `banner-${scheme}.webp`), await toWebp(await canvas.screenshot()));
}

// Social preview for the repository settings (1280 × 640).
{
  const t = THEMES.dark;
  await canvas.setViewportSize({ width: 1280, height: 640 });
  await canvas.setContent(`<style>${css(t)}</style><div class="stage" style="width:1280px;height:640px">
    <div class="glow" style="width:760px;height:760px;left:-260px;top:-380px;background:${t.glowA}"></div>
    <div class="glow" style="width:700px;height:700px;right:-240px;bottom:-420px;background:${t.glowB}"></div>
    <div style="position:absolute;left:80px;top:150px;width:470px">
      <img src="${dataUri(path.join(assets, 'wardarr-lockup-on-dark.svg'), 'image/svg+xml')}" style="width:300px;margin-bottom:44px">
      <h1>One calm place for your whole media stack.</h1>
      <p>Self-hosted control center for the *arr apps, downloaders, media servers and Seerr.</p>
    </div>
    <div class="win" style="left:610px;top:90px;width:900px;border-radius:16px"><img src="${dataUri(path.join(shots, 'overview.png'))}" style="position:static;width:100%"></div></div>`);
  await canvas.waitForTimeout(300);
  await canvas.screenshot({ path: path.join(assets, 'social-preview.png'), scale: 'css' });
}
await browser.close();

// Strip metadata like the rest of the pipeline, when exiftool is installed.
try {
  const files = fs
    .readdirSync(assets)
    .filter((f) => /\.(png|webp)$/.test(f))
    .map((f) => path.join(assets, f));
  execFileSync('exiftool', ['-all=', '-overwrite_original', ...files], { stdio: 'ignore' });
} catch {
  console.warn(
    'exiftool not found: run `exiftool -all= -overwrite_original docs/assets/*.png docs/assets/*.webp`.',
  );
}
console.log('Pictures written to docs/assets.');
