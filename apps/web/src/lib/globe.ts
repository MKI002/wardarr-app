// The interactive origin map's arithmetic: places that sit too close together on
// the screen become one group, lines between two places follow the shortest way
// over the globe, the doubt around a point is a circle in kilometres, and the
// map's colours are mixed from the theme's tokens. Pure functions, tested
// without a browser.

const RAD = Math.PI / 180;
const EARTH_KM = 6371;

export interface ScreenPoint {
  key: string;
  x: number;
  y: number;
  plays: number;
}

export interface Group<T extends ScreenPoint> {
  /** The key of the busiest member, which the group stands at: it does not wander while the map moves. */
  key: string;
  members: T[];
}

/**
 * Groups points closer than `radius` px to a busier point, busiest first, so a big place keeps its spot and
 * the small ones around it join it. A point off the screen (NaN) stays alone.
 */
export function groupPoints<T extends ScreenPoint>(points: T[], radius: number): Array<Group<T>> {
  const order = [...points].sort((a, b) => b.plays - a.plays || (a.key < b.key ? -1 : 1));
  const groups: Array<Group<T> & { x: number; y: number }> = [];
  const r2 = radius * radius;
  for (const p of order) {
    const home =
      Number.isFinite(p.x) && Number.isFinite(p.y)
        ? groups.find((g) => (g.x - p.x) ** 2 + (g.y - p.y) ** 2 < r2)
        : undefined;
    if (home) home.members.push(p);
    else groups.push({ key: p.key, members: [p], x: p.x, y: p.y });
  }
  return groups.map(({ key, members }) => ({ key, members }));
}

/** Points along the great circle from a to b ([lon, lat]), so a line between two places curves like a flight. */
export function greatCircle(a: [number, number], b: [number, number], steps = 48): Array<[number, number]> {
  const [l1, p1] = [a[0] * RAD, a[1] * RAD];
  const [l2, p2] = [b[0] * RAD, b[1] * RAD];
  const d =
    2 *
    Math.asin(
      Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2),
    );
  if (d < 1e-9) return [a, b];
  const out: Array<[number, number]> = [];
  let prevLon = a[0];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    let lon = Math.atan2(y, x) / RAD;
    // Keep the line continuous across the date line: no jump from 179° to -179°.
    while (lon - prevLon > 180) lon -= 360;
    while (lon - prevLon < -180) lon += 360;
    prevLon = lon;
    out.push([Math.round(lon * 1e4) / 1e4, Math.round((Math.atan2(z, Math.hypot(x, y)) / RAD) * 1e4) / 1e4]);
  }
  return out;
}

/** A closed ring of `km` around a point ([lon, lat]), for the area a place may really be in. */
export function circleRing(center: [number, number], km: number, steps = 64): Array<[number, number]> {
  const [lon0, lat0] = [center[0] * RAD, center[1] * RAD];
  const d = km / EARTH_KM;
  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const bearing = (i / steps) * 2 * Math.PI;
    const lat = Math.asin(Math.sin(lat0) * Math.cos(d) + Math.cos(lat0) * Math.sin(d) * Math.cos(bearing));
    const lon =
      lon0 +
      Math.atan2(
        Math.sin(bearing) * Math.sin(d) * Math.cos(lat0),
        Math.cos(d) - Math.sin(lat0) * Math.sin(lat),
      );
    ring.push([lon / RAD, lat / RAD]);
  }
  return ring;
}

/** The smallest box around [lon, lat] points: [[west, south], [east, north]], or null without points. */
export function boundsOf(points: Array<[number, number]>): [[number, number], [number, number]] | null {
  if (points.length === 0) return null;
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [lon, lat] of points) {
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  }
  return [
    [w, s],
    [e, n],
  ];
}

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** `a` mixed with `b`: 0 is a, 1 is b. Colours are hex tokens; the answer is a hex colour the map can draw. */
export function mix(a: string, b: string, amount: number): string {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  return `#${x
    .map((v, i) => Math.round(v + (y[i]! - v) * amount))
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`;
}

/** A hex colour with transparency, as the map's colour strings take it. */
export function alpha(hex: string, a: number): string {
  const x = rgb(hex);
  return x ? `rgba(${x[0]}, ${x[1]}, ${x[2]}, ${a})` : hex;
}

/** Whether this browser can draw the interactive map at all (WebGL). Without it the page shows the flat map. */
export function canDrawGlobe(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}
