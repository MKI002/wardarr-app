// Builds the world map Wardarr draws on Watching > Origins, from Natural Earth's
// 1:50m country outlines (public domain, https://www.naturalearthdata.com/about/terms-of-use/).
//
//   node scripts/maps/build-world.mjs <ne_50m_admin_0_countries.geojson>
//
// Writes two files; neither is edited by hand:
//   apps/web/src/assets/world.json                outlines as SVG path data, in map units
//   packages/core/src/geo/countries.generated.ts  where each country is and how far it reaches,
//                                                 which the server needs to tell how far apart two countries are
// The outlines are projected with the Natural Earth polynomial (Savric, Jenny, Patterson, Petrovic,
// 2011), simplified (Douglas-Peucker) and written as whole-number steps, so the file stays small.
// The download is not part of this script: the repository calls nobody, and neither does the app.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/maps/build-world.mjs <ne_50m_admin_0_countries.geojson>');
  process.exit(1);
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const RAD = Math.PI / 180;
/** Map units per unit of the projection: one map unit is about 10 km at the equator. */
const K = Number(process.env.K ?? 640);
/** Simplification distance, in map units. */
const TOLERANCE = Number(process.env.TOL ?? 0.6);
/** Rings of a country smaller than this (square map units) are dropped, unless it is the country's biggest. */
const MIN_AREA = Number(process.env.MINAREA ?? 6);

// Same formula as packages/core/src/geo/origins.ts, kept in step by a test.
function project(latDeg, lonDeg) {
  const p = latDeg * RAD;
  const l = lonDeg * RAD;
  const p2 = p * p;
  const p4 = p2 * p2;
  return {
    x: l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * p2 * p2 * (0.003971 - 0.001529 * p2))),
    y: p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4))),
  };
}

function distanceKm(aLat, aLon, bLat, bLon) {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const area = (ring) => {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
};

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

const geo = JSON.parse(readFileSync(src, 'utf8'));
const seen = new Set();
const countries = [];
for (const f of geo.features) {
  const iso = f.properties.ISO_A2_EH;
  // Without a code (disputed areas), Antarctica, and a second feature for a code already drawn.
  if (!/^[A-Z]{2}$/.test(iso) || iso === 'AQ' || seen.has(iso)) continue;
  seen.add(iso);
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const rings = polys.map((p) => p[0]); // outer rings; lakes and holes are not drawn
  // The biggest ring gives the centre; the reach below runs to the farthest point of all rings.
  let biggest = rings[0];
  for (const r of rings) if (Math.abs(area(r)) > Math.abs(area(biggest))) biggest = r;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, n = biggest.length - 1; i < n; i++) {
    const [x1, y1] = biggest[i];
    const [x2, y2] = biggest[i + 1];
    const c = x1 * y2 - x2 * y1;
    a += c;
    cx += (x1 + x2) * c;
    cy += (y1 + y2) * c;
  }
  let lon;
  let lat;
  if (Math.abs(a) < 1e-9) {
    [lon, lat] = biggest[0];
  } else {
    lon = cx / (3 * a);
    lat = cy / (3 * a);
  }
  let reach = 0;
  // Every piece of land counts, not only the biggest: Madeira, Alaska, Bornholm and Naha are inside their country,
  // and a reach that stopped at the mainland would put them outside it and make a distance to them too large.
  for (const ring of rings) for (const [x, y] of ring) reach = Math.max(reach, distanceKm(lat, lon, y, x));
  // How far the biggest piece alone reaches: what the map zooms to for a country, so a far-off island does not zoom out to the world.
  let main = 0;
  for (const [x, y] of biggest) main = Math.max(main, distanceKm(lat, lon, y, x));
  countries.push({
    iso,
    rings,
    lat,
    lon,
    reach: Math.ceil(reach / 10) * 10,
    main: Math.ceil(main / 10) * 10,
    big: biggest,
  });
}

// Projected extent of everything drawn: Greenland and Siberia reach the top, Tierra del Fuego the bottom.
let minX = Infinity;
let maxX = -Infinity;
let minY = Infinity;
let maxY = -Infinity;
for (const c of countries)
  for (const r of c.rings)
    for (const [lon, lat] of r) {
      const { x, y } = project(lat, lon);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
const x0 = Math.floor(minX * 100) / 100;
const y0 = Math.ceil(maxY * 100) / 100;
const W = Math.ceil((maxX - x0) * K);
const H = Math.ceil((y0 - minY) * K);
const toUnits = (lon, lat) => {
  const { x, y } = project(lat, lon);
  return [(x - x0) * K, (y0 - y) * K];
};

const out = {};
let points = 0;
for (const c of countries) {
  const parts = [];
  for (const ring of c.rings) {
    const units = ring.map(([lon, lat]) => toUnits(lon, lat));
    if (ring !== c.big && Math.abs(area(units)) < MIN_AREA) continue;
    let s = simplifyRing(units, TOLERANCE).map(([x, y]) => [Math.round(x), Math.round(y)]);
    // Drop repeats the rounding made, and the closing point (z closes the ring).
    s = s.filter((p, i) => i === 0 || p[0] !== s[i - 1][0] || p[1] !== s[i - 1][1]);
    if (s.length > 1 && s[0][0] === s.at(-1)[0] && s[0][1] === s.at(-1)[1]) s.pop();
    // A piece with fewer than three points has no area: a small country keeps a tiny triangle instead.
    if (s.length < 3) {
      if (ring !== c.big) continue;
      const [x, y] = s[0];
      s = [
        [x, y],
        [x + 1, y],
        [x, y + 1],
      ];
    }
    points += s.length;
    let d = `M${s[0][0]} ${s[0][1]}l`;
    for (let i = 1; i < s.length; i++) {
      const dx = s[i][0] - s[i - 1][0];
      const dy = s[i][1] - s[i - 1][1];
      // A minus sign already separates two numbers, so only a positive one needs a space before it.
      d += `${i > 1 && dx >= 0 ? ' ' : ''}${dx}${dy >= 0 ? ' ' : ''}${dy}`;
    }
    parts.push(`${d}z`);
  }
  out[c.iso] = parts.join('');
}

const world = {
  source: 'Natural Earth 1:50m admin 0 countries (public domain), projected, simplified',
  /** Map units per unit of the projection, and the projected position of the top-left corner. */
  k: K,
  x0,
  y0,
  width: W,
  height: H,
  countries: out,
};
writeFileSync(`${root}apps/web/src/assets/world.json`, JSON.stringify(world));

const rows = countries
  .sort((a, b) => a.iso.localeCompare(b.iso))
  .map((c) => `  ${c.iso}: [${c.lat.toFixed(1)}, ${c.lon.toFixed(1)}, ${c.reach}, ${c.main}],`);
writeFileSync(
  `${root}packages/core/src/geo/countries.generated.ts`,
  `// Generated by scripts/maps/build-world.mjs from Natural Earth (public domain). Do not edit.
// Each country: latitude and longitude of the middle of its biggest piece of land, how far ALL its land reaches
// from that middle (islands and overseas parts too), and how far the biggest piece alone reaches, in km. The
// first reach says how far apart two countries are at least; the second is only for zooming the map. No border.
export const COUNTRY_CENTRES: Readonly<
  Record<string, readonly [lat: number, lon: number, reachKm: number, mainKm: number]>
> = {
${rows.join('\n')}
};
`,
);
console.log(`${countries.length} countries, ${points} points, ${W} x ${H} units`);
