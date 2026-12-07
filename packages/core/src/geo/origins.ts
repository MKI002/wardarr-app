// Where plays came from, as the origin map needs it: which plays have a place
// and which are only a kind of network, how sure the place is, how far apart
// two places are at least, and which pairs of plays of one person ran at the
// same time in places too far apart for one player. Pure functions; the server
// feeds them stored plays and the web draws what they say.
import { COUNTRY_CENTRES } from './countries.generated.js';

/**
 * What a play's address says when it is not a place: inside the home network, a carrier-grade NAT
 * (shared by many customers), a network that rents out servers, outside with no place known, or no
 * address at all (before places were looked up, or a server that did not say).
 */
export type OriginClass = 'home' | 'cgnat' | 'hosting' | 'outside' | 'unrecorded';

/** How much of a place the database was sure of. */
export type PlaceLevel = 'city' | 'region' | 'country';

export const ORIGIN_CLASSES: readonly OriginClass[] = ['home', 'cgnat', 'hosting', 'outside', 'unrecorded'];

/** The radius assumed for a point whose accuracy was not kept: the widest the location lookup still trusts. */
export const UNSURE_KM = 250;

/** What a stored play says about where it came from (the place columns of `stream_history`). */
export interface PlayPlace {
  geoKind: string | null;
  hosting: boolean | number | null;
  country: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  accuracyKm: number | null;
}

export type Origin =
  | { kind: 'class'; key: OriginClass; class: OriginClass }
  | {
      kind: 'place';
      key: string;
      level: PlaceLevel;
      country: string;
      region: string | null;
      city: string | null;
    };

const CODE = /^[A-Z]{2}$/;

/** The key of a place: country, region and town, each percent-encoded so "|" only ever separates them. */
export function placeKey(country: string, region: string | null, city: string | null): string {
  return `at:${[country, region ?? '', city ?? ''].map(encodeURIComponent).join('|')}`;
}

/** The place or class a key stands for, or null when it is neither: a key comes from a request and is never trusted. */
export function parseOriginKey(key: string): Origin | null {
  if ((ORIGIN_CLASSES as readonly string[]).includes(key))
    return { kind: 'class', key: key as OriginClass, class: key as OriginClass };
  if (!key.startsWith('at:') || key.length > 700) return null;
  const parts = key.slice(3).split('|');
  if (parts.length !== 3) return null;
  try {
    const [country, region, city] = parts.map(decodeURIComponent) as [string, string, string];
    if (!CODE.test(country) || region.length > 200 || city.length > 200) return null;
    const origin: Origin = {
      kind: 'place',
      key: placeKey(country, region || null, city || null),
      level: city ? 'city' : region ? 'region' : 'country',
      country,
      region: region || null,
      city: city || null,
    };
    // Only keys Wardarr itself writes are accepted, so one place has one spelling.
    return origin.key === key ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Sorts a play into a place or a class. A place needs a country; a town or region only when the
 * lookup was sure of it (it was cleared otherwise). A hosting network is a class even with a
 * country: where a VPN or a rented server stands says nothing about where the viewer is.
 */
export function originOf(p: PlayPlace): Origin {
  const cls = (c: OriginClass): Origin => ({ kind: 'class', key: c, class: c });
  if (p.geoKind === 'private' || p.geoKind === 'loopback') return cls('home');
  if (p.geoKind === 'cgnat') return cls('cgnat');
  if (p.hosting) return cls('hosting');
  if (p.country && CODE.test(p.country)) {
    const region = p.region || null;
    const city = p.city || null;
    return {
      kind: 'place',
      key: placeKey(p.country, region, city),
      level: city ? 'city' : region ? 'region' : 'country',
      country: p.country,
      region,
      city,
    };
  }
  return cls(p.geoKind === 'public' ? 'outside' : 'unrecorded');
}

// ------------------------------------------------------------------ geometry

const RAD = Math.PI / 180;

/** Great-circle distance in km. */
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The Natural Earth projection (Savric, Jenny, Patterson, Petrovic 2011): a world map that is neither
 * stretched at the poles nor cut, and a few lines of arithmetic. x grows east, y grows north.
 */
export function naturalEarth(latDeg: number, lonDeg: number): { x: number; y: number } {
  const p = latDeg * RAD;
  const l = lonDeg * RAD;
  const p2 = p * p;
  const p4 = p2 * p2;
  return {
    x: l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * p2 * p2 * (0.003971 - 0.001529 * p2))),
    y: p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4))),
  };
}

/** A place on the earth with how far off it may be: the radius of the doubt, not of the town. */
export interface Spot {
  lat: number;
  lon: number;
  radiusKm: number;
}

const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Where a place is, and how sure. A town or region is the point the database gave, with its own
 * accuracy radius (a kept point without one counts as the widest the lookup trusts). A country is
 * the middle of its biggest piece of land with that piece's reach: a country alone says "somewhere
 * in there", and the radius says how much. Null when nothing can be said (an unknown country).
 */
export function spotOf(
  place: Pick<PlayPlace, 'country' | 'lat' | 'lon' | 'accuracyKm'>,
  level: PlaceLevel,
): Spot | null {
  if (
    level !== 'country' &&
    finite(place.lat) &&
    finite(place.lon) &&
    Math.abs(place.lat) <= 90 &&
    Math.abs(place.lon) <= 180
  )
    return {
      lat: place.lat,
      lon: place.lon,
      radiusKm: finite(place.accuracyKm) ? Math.max(1, place.accuracyKm) : UNSURE_KM,
    };
  const c = place.country ? COUNTRY_CENTRES[place.country] : undefined;
  return c ? { lat: c[0], lon: c[1], radiusKm: c[2] } : null;
}

/** How far the biggest piece of a country reaches from its centre, for zooming the map to it; 0 for an unknown country. */
export function countryMainKm(country: string): number {
  return COUNTRY_CENTRES[country]?.[3] ?? 0;
}

/** The centre and reach of a country, null for one the map does not know. */
export function countrySpot(country: string): Spot | null {
  const c = COUNTRY_CENTRES[country];
  return c ? { lat: c[0], lon: c[1], radiusKm: c[2] } : null;
}

/**
 * How far apart two places are at least: the distance of their centres less both radii. Two places
 * that may overlap are 0 km apart; it is never more than the truth, so it never says "far" for places
 * the data cannot tell apart.
 */
export function apartKm(a: Spot, b: Spot): number {
  return Math.max(0, distanceKm(a.lat, a.lon, b.lat, b.lon) - a.radiusKm - b.radiusKm);
}

// --------------------------------------------------------------------- pairs

/** One play of a person with a place the pair finder may use. Times in ms since the epoch. */
export interface PairPlay {
  person: number;
  /** Which stored play this is, so a pair can say which two plays overlapped longest. Optional: the map does not need it. */
  id?: number;
  start: number;
  end: number;
  key: string;
  spot: Spot;
}

/** Two far-apart places of one person with a stream open in both at once: a pair to look at, not a verdict. */
export interface TravelPair {
  person: number;
  /** The two place keys, in key order. */
  a: string;
  b: string;
  /** At least this far apart: the centres' distance less both radii. */
  apartKm: number;
  /** The longest time a stream was open in both places at once. */
  overlapMs: number;
  /** When that overlap began, in ms. */
  at: number;
  /** How many pairs of plays overlapped like this in the range (the numbers above are the longest). */
  overlaps: number;
  /** When the first and the last overlap began, in ms. */
  firstAt: number;
  lastAt: number;
  /** The ids of the two plays that overlapped longest (first the one that started first); only when plays carried ids. */
  ids?: [number, number];
}

export const PAIR_LIMITS = {
  /** Places closer than this (at least) are one neighbourhood of the data, not two places. */
  minApartKm: 500,
  /** An overlap shorter than this is a stream ending as another starts, or a clock a few minutes off. */
  minOverlapMs: 5 * 60_000,
  /** Rows of the answer. */
  maxPairs: 30,
  /** Work per person, in comparisons and in plays dropped from the open list: thousands of streams open at once is a fault, not a pair. */
  comparisonsPerPerson: 100_000,
  /** The same for everyone together, so that a few such people cannot take the server's time. */
  comparisonsInAll: 2_000_000,
  /** Streams of one person that are looked at as open at once; the oldest fall out of the list. */
  openAtOnce: 200,
  /** Rows of place pairs kept while searching, so that a person in thousands of places cannot grow the memory without end. */
  maxFound: 100_000,
} as const;

/**
 * Pairs of plays of one person that were open at the same time in places at least `minApartKm`
 * apart (less both radii), one row per person and place pair. Plays without a start before their
 * end, or with a time that is not a number, are skipped. Sorted by distance, then overlap.
 */
export function findPairs(
  plays: readonly PairPlay[],
  opts: { [K in 'minApartKm' | 'minOverlapMs' | 'maxPairs' | 'maxFound']?: number } = {},
): { pairs: TravelPair[]; total: number; partial: boolean; unfinished: number } {
  const maxFound = opts.maxFound ?? PAIR_LIMITS.maxFound;
  const minApart = opts.minApartKm ?? PAIR_LIMITS.minApartKm;
  const minOverlap = opts.minOverlapMs ?? PAIR_LIMITS.minOverlapMs;
  const byPerson = new Map<number, PairPlay[]>();
  for (const p of plays) {
    if (!Number.isFinite(p.start) || !Number.isFinite(p.end) || p.end <= p.start) continue;
    (byPerson.get(p.person) ?? byPerson.set(p.person, []).get(p.person)!).push(p);
  }
  const found = new Map<string, TravelPair>();
  // Set when any limit stopped the search: "none found" then means none found in what was looked at.
  let partial = false;
  let all = PAIR_LIMITS.comparisonsInAll;
  // People whose plays were all compared; the rest were cut off by a budget.
  let finished = 0;
  for (const [person, list] of byPerson) {
    list.sort((x, y) => x.start - y.start || x.end - y.end);
    let active: PairPlay[] = [];
    let budget = PAIR_LIMITS.comparisonsPerPerson;
    let cut = false;
    for (const cur of list) {
      // Dropping the finished streams costs as much as comparing, so it is paid for from the same budget.
      budget -= active.length + 1;
      all -= active.length + 1;
      if (budget < 0 || all < 0) {
        partial = true;
        cut = true;
        break;
      }
      active = active.filter((o) => o.end > cur.start);
      for (const o of active) {
        if (o.key === cur.key) continue;
        const overlap = Math.min(o.end, cur.end) - cur.start;
        if (overlap < minOverlap) continue;
        const apart = apartKm(o.spot, cur.spot);
        if (apart < minApart) continue;
        const [a, b] = o.key < cur.key ? [o.key, cur.key] : [cur.key, o.key];
        const id = `${person}\u0000${a}\u0000${b}`;
        const had = found.get(id);
        if (!had) {
          if (found.size >= maxFound) {
            partial = true;
            continue;
          }
          found.set(id, {
            person,
            a,
            b,
            apartKm: Math.round(apart),
            overlapMs: overlap,
            at: cur.start,
            firstAt: cur.start,
            lastAt: cur.start,
            overlaps: 1,
            ...(o.id !== undefined && cur.id !== undefined
              ? { ids: [o.id, cur.id] as [number, number] }
              : {}),
          });
        } else {
          had.overlaps++;
          // Plays are visited by start, so the latest overlap is the one found last.
          had.lastAt = cur.start;
          if (overlap > had.overlapMs) {
            had.overlapMs = overlap;
            had.at = cur.start;
            if (o.id !== undefined && cur.id !== undefined) had.ids = [o.id, cur.id];
          }
        }
      }
      active.push(cur);
      if (active.length > PAIR_LIMITS.openAtOnce) {
        active.shift();
        partial = true;
      }
    }
    if (!cut) finished++;
    if (all < 0) break;
  }
  const sorted = [...found.values()].sort(
    (x, y) =>
      y.apartKm - x.apartKm || y.overlapMs - x.overlapMs || x.person - y.person || (x.a < y.a ? -1 : 1),
  );
  return {
    pairs: sorted.slice(0, opts.maxPairs ?? PAIR_LIMITS.maxPairs),
    total: sorted.length,
    partial,
    unfinished: byPerson.size - finished,
  };
}
