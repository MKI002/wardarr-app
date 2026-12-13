// Builds the map data the interactive map on Watching > Origins draws with, from
// Natural Earth's 1:50m data (public domain, https://www.naturalearthdata.com/about/terms-of-use/).
//
//   node scripts/maps/build-globe.mjs <folder with the Natural Earth GeoJSON files>
//
// The folder holds these files (from github.com/nvkelso/natural-earth-vector, folder geojson):
//   ne_50m_admin_0_countries.geojson
//   ne_50m_populated_places_simple.geojson
//   ne_50m_lakes.geojson
//   ne_50m_admin_1_states_provinces_lines.geojson
//
// Writes apps/web/src/assets/globe.json (not edited by hand): countries, lakes and state lines as
// GeoJSON in longitude and latitude, simplified (Douglas-Peucker) and rounded to 0.01° (about 1 km,
// as fine as the location database ever is), plus the points the map labels countries and towns at.
// The map draws all of it in the browser: no tiles, no map service, no request leaves Wardarr.
// The download is not part of this script: the repository calls nobody, and neither does the app.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/maps/build-globe.mjs <natural-earth-geojson-folder>');
  process.exit(1);
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (name) => JSON.parse(readFileSync(join(dir, `${name}.geojson`), 'utf8'));
/** Simplification distance in degrees. */
const TOLERANCE = Number(process.env.TOL ?? 0.02);
const round = (v) => Math.round(v * 100) / 100;

function simplify(pts, tol) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1;
    let dMax = tol;
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / len;
      if (d > dMax) {
        dMax = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Douglas-Peucker on a closed ring: split at the point farthest from the start, so no piece starts where it ends. */
function simplifyRing(pts, tol) {
  let m = 1;
  let best = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > best) {
      best = d;
      m = i;
    }
  }
  return [...simplify(pts.slice(0, m + 1), tol), ...simplify(pts.slice(m), tol).slice(1)];
}

/** A line or ring, simplified and rounded, without the repeats the rounding made. */
function clean(pts, closed) {
  let s = (closed ? simplifyRing(pts, TOLERANCE) : simplify(pts, TOLERANCE)).map(([x, y]) => [
    round(x),
    round(y),
  ]);
  s = s.filter((p, i) => i === 0 || p[0] !== s[i - 1][0] || p[1] !== s[i - 1][1]);
  if (closed) {
    if (s.length < 4) return null;
    if (s[0][0] !== s.at(-1)[0] || s[0][1] !== s.at(-1)[1]) s.push(s[0]);
  } else if (s.length < 2) return null;
  return s;
}

const polygons = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);

function polygonFeature(geometry, properties) {
  const polys = [];
  for (const poly of polygons(geometry)) {
    const rings = poly.map((r) => clean(r, true));
    if (!rings[0]) continue;
    polys.push(rings.filter(Boolean));
  }
  if (polys.length === 0) return null;
  return {
    type: 'Feature',
    properties,
    geometry:
      polys.length === 1
        ? { type: 'Polygon', coordinates: polys[0] }
        : { type: 'MultiPolygon', coordinates: polys },
  };
}

// Countries: the same codes as the location database (ISO 3166 alpha-2), no Antarctica.
const countries = [];
const labels = [];
const seen = new Set();
for (const f of read('ne_50m_admin_0_countries').features) {
  const iso = f.properties.ISO_A2_EH;
  const code = /^[A-Z]{2}$/.test(iso) && !seen.has(iso) ? iso : '';
  if (iso === 'AQ') continue;
  if (code) seen.add(code);
  const feature = polygonFeature(f.geometry, { c: code });
  if (feature) countries.push(feature);
  if (code && Number.isFinite(f.properties.LABEL_X))
    labels.push({
      type: 'Feature',
      properties: { c: code, z: Math.max(1, Math.floor(f.properties.MIN_LABEL ?? 3)) },
      geometry: { type: 'Point', coordinates: [round(f.properties.LABEL_X), round(f.properties.LABEL_Y)] },
    });
}

// Towns: capitals and big towns, for finding one's way; a lower rank shows at a lower zoom.
const towns = read('ne_50m_populated_places_simple')
  .features.filter((f) => f.properties.pop_max >= 150_000 || f.properties.adm0cap === 1)
  .map((f) => ({
    type: 'Feature',
    properties: {
      n: f.properties.nameascii || f.properties.name,
      r: f.properties.scalerank,
      cap: f.properties.adm0cap === 1 ? 1 : 0,
    },
    geometry: { type: 'Point', coordinates: [round(f.properties.longitude), round(f.properties.latitude)] },
  }));

const lakes = read('ne_50m_lakes')
  .features.filter((f) => f.properties.scalerank <= 2)
  .map((f) => polygonFeature(f.geometry, {}))
  .filter(Boolean);

const states = [];
for (const f of read('ne_50m_admin_1_states_provinces_lines').features) {
  const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const kept = lines.map((l) => clean(l, false)).filter(Boolean);
  if (kept.length)
    states.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiLineString', coordinates: kept },
    });
}

const collection = (features) => ({ type: 'FeatureCollection', features });
const out = {
  countries: collection(countries),
  labels: collection(labels),
  towns: collection(towns),
  lakes: collection(lakes),
  states: collection(states),
};
const file = join(root, 'apps/web/src/assets/globe.json');
writeFileSync(file, JSON.stringify(out));
console.log(
  `globe.json: ${countries.length} countries, ${towns.length} towns, ${lakes.length} lakes, ${states.length} state lines, ${Math.round(readFileSync(file).length / 1024)} KB`,
);
