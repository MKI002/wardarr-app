#!/usr/bin/env node
// Draws the posters of the invented films of the demo (apps/web/src/demo/posters). Each is a flat
// gradient with one simple shape and the title: made for this project, nothing is copied from a real
// poster. Every fifth film is left without one on purpose, so the demo also shows what the poster view
// does when a title has none.
//
// Usage: node scripts/demo/posters.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INVENTED } from './catalog.mjs';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/web/src/demo/posters');
mkdirSync(out, { recursive: true });

const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The title in lines of at most `max` letters. */
function wrap(title, max) {
  const lines = [];
  for (const word of title.toUpperCase().split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

const shapes = [
  (c) => `<circle cx="200" cy="230" r="110" fill="${c}"/>`,
  (c) => `<path d="M200 110 L320 340 L80 340Z" fill="${c}"/>`,
  (c) => `<rect x="90" y="120" width="220" height="220" rx="18" fill="${c}"/>`,
  (c) => `<path d="M0 340 C100 220 300 220 400 340 L400 600 L0 600Z" fill="${c}"/>`,
  (c) =>
    `<g fill="${c}"><rect x="70" y="150" width="40" height="190"/><rect x="130" y="110" width="40" height="230"/><rect x="190" y="170" width="40" height="170"/><rect x="250" y="130" width="40" height="210"/></g>`,
];

INVENTED.forEach(([name, year], i) => {
  if (i % 5 === 4) return;
  const h = hash(name);
  const hue = h % 360;
  const dark = `hsl(${hue} 38% 16%)`;
  const mid = `hsl(${(hue + 40) % 360} 45% 34%)`;
  const light = `hsl(${(hue + 20) % 360} 70% 82%)`;
  const lines = wrap(name, 13);
  const size = lines.length > 3 ? 30 : 36;
  const y0 = 470 - (lines.length - 1) * 20;
  const text = lines
    .map(
      (l, k) =>
        `<text x="200" y="${y0 + k * (size + 6)}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="${size}" letter-spacing="4" fill="#fffaf0">${esc(l)}</text>`,
    )
    .join('');
  const slug = name
    .toLowerCase()
    .replace(/^(?:the|a) /, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" role="img" aria-label="${esc(name.toUpperCase())}">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>
<rect width="400" height="600" fill="url(#g)"/>${shapes[h % shapes.length](light)}${text}
<text x="200" y="${y0 + lines.length * (size + 6) + 14}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="15" letter-spacing="5" fill="#fffaf0">${year}</text>
</svg>
`;
  writeFileSync(path.join(out, `demo-${slug}.svg`), svg);
});
