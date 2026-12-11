// Watching > Origins: what the page derives from the server's answer. The server
// groups plays by person and place once; choosing a place or a person only
// re-adds those groups here, so the whole page follows a click without
// another request. Pure functions, tested without a browser.
import { ORIGIN_CLASSES, spotOf, type OriginClass, type PlaceLevel, type Spot } from '@wardarr/core';

export type Level = PlaceLevel | OriginClass;

export interface ReportPlace {
  key: string;
  level: Level;
  country: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  accuracyKm: number | null;
  /** Plays of this place that are imported and have no play time (their minutes are unknown, not zero). */
  noTimePlays?: number;
  plays: number;
  minutes: number;
  people: number;
}

export interface ReportCell {
  place: string;
  person: number | null;
  plays: number;
  minutes: number;
}

export interface ReportPair {
  person: number;
  a: string;
  b: string;
  apartKm: number;
  overlapMs: number;
  at: string;
  overlaps: number;
}

export interface Report {
  days: number;
  since: string;
  total: number;
  places: ReportPlace[];
  morePlaces: number;
  people: Array<{ id: number; name: string }>;
  cells: ReportCell[];
  truncated: boolean;
  pairs: ReportPair[];
  pairsTotal: number;
  pairsChecked: number;
  pairsPartial: boolean;
  hostingNetworks: Array<{ name: string | null; plays: number }>;
  cityDays: number;
  /** dbip: places come from the DB-IP Lite files, which ask for a credit. */
  geo: { city: boolean; asn: boolean; dbip?: boolean };
}

/** What the page is narrowed to: one place or kind of network, one person, both or neither. */
export interface Filter {
  place: string | null;
  person: number | null;
}

export const isClass = (level: Level): level is OriginClass =>
  (ORIGIN_CLASSES as readonly string[]).includes(level);

/** The cells that match a filter. */
export function cellsFor(r: Report, f: Filter): ReportCell[] {
  return r.cells.filter(
    (c) => (f.place === null || c.place === f.place) && (f.person === null || c.person === f.person),
  );
}

export interface PlaceRow {
  place: ReportPlace;
  plays: number;
  minutes: number;
  people: number;
}

/** Places ranked by plays, counting only the chosen person's plays when there is one; places without any are left out. */
export function placeRows(r: Report, person: number | null): PlaceRow[] {
  const sums = new Map<string, { plays: number; minutes: number; who: Set<number> }>();
  for (const c of r.cells) {
    if (person !== null && c.person !== person) continue;
    const s = sums.get(c.place) ?? sums.set(c.place, { plays: 0, minutes: 0, who: new Set() }).get(c.place)!;
    s.plays += c.plays;
    s.minutes += c.minutes;
    if (c.person !== null) s.who.add(c.person);
  }
  const rows: PlaceRow[] = [];
  for (const p of r.places) {
    const s = sums.get(p.key);
    if (s && s.plays > 0) rows.push({ place: p, plays: s.plays, minutes: s.minutes, people: s.who.size });
  }
  return rows.sort((a, b) => b.plays - a.plays || (a.place.key < b.place.key ? -1 : 1));
}

export interface PersonRow {
  id: number;
  name: string;
  plays: number;
  minutes: number;
  /** Places (towns, regions, countries) the person was seen in; kinds of network are not counted. */
  places: number;
  countries: number;
  /** Plays in kinds of network that are no place (home network, hosting, ...). */
  unplaced: number;
}

/** People ranked by plays, counting only the chosen place's plays when there is one. */
export function personRows(r: Report, place: string | null): PersonRow[] {
  const byKey = new Map(r.places.map((p) => [p.key, p]));
  const rows = new Map<number, PersonRow & { seen: Set<string>; lands: Set<string> }>();
  const names = new Map(r.people.map((p) => [p.id, p.name]));
  // The places a person was seen in count in full, whatever place is chosen: the filter narrows plays, not who they are.
  for (const c of r.cells) {
    if (c.person === null) continue;
    const row =
      rows.get(c.person) ??
      rows
        .set(c.person, {
          id: c.person,
          name: names.get(c.person) ?? '',
          plays: 0,
          minutes: 0,
          places: 0,
          countries: 0,
          unplaced: 0,
          seen: new Set(),
          lands: new Set(),
        })
        .get(c.person)!;
    const p = byKey.get(c.place);
    if (!p) continue;
    if (isClass(p.level)) {
      if (place === null || place === c.place) row.unplaced += c.plays;
    } else {
      row.seen.add(c.place);
      if (p.country) row.lands.add(p.country);
    }
    if (place === null || place === c.place) {
      row.plays += c.plays;
      row.minutes += c.minutes;
    }
  }
  return [...rows.values()]
    .filter((p) => p.plays > 0)
    .map(({ seen, lands, ...p }) => ({ ...p, places: seen.size, countries: lands.size }))
    .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name));
}

export interface Totals {
  plays: number;
  minutes: number;
  people: number;
  /** Plays per kind of network that is no place. */
  classes: Record<OriginClass, number>;
  /** Plays that have a place (a town, region or country). */
  placed: number;
  places: number;
  countries: number;
}

export function totals(r: Report, f: Filter): Totals {
  const byKey = new Map(r.places.map((p) => [p.key, p]));
  const out: Totals = {
    plays: 0,
    minutes: 0,
    people: 0,
    classes: { home: 0, cgnat: 0, hosting: 0, outside: 0, unrecorded: 0 },
    placed: 0,
    places: 0,
    countries: 0,
  };
  const who = new Set<number>();
  const keys = new Set<string>();
  const lands = new Set<string>();
  for (const c of cellsFor(r, f)) {
    const p = byKey.get(c.place);
    if (!p) continue;
    out.plays += c.plays;
    out.minutes += c.minutes;
    if (c.person !== null) who.add(c.person);
    if (isClass(p.level)) out.classes[p.level] += c.plays;
    else {
      out.placed += c.plays;
      keys.add(p.key);
      if (p.country) lands.add(p.country);
    }
  }
  return { ...out, people: who.size, places: keys.size, countries: lands.size };
}

/** The share of plays with an address that came from outside the home network, null without any such play. */
export function outsideShare(t: Totals): { outside: number; known: number } | null {
  const known = t.plays - t.classes.unrecorded;
  if (known <= 0) return null;
  return { outside: known - t.classes.home, known };
}

/** Pairs to look at that the filter leaves: of the chosen person, and touching the chosen place. */
export function visiblePairs(r: Report, f: Filter): ReportPair[] {
  return r.pairs.filter(
    (p) =>
      (f.person === null || p.person === f.person) &&
      (f.place === null || p.a === f.place || p.b === f.place),
  );
}

/** Where a place is on the earth and how unsure, or null for a kind of network and a country the map does not know. */
export function spotOfPlace(p: ReportPlace): Spot | null {
  if (isClass(p.level)) return null;
  return spotOf({ country: p.country, lat: p.lat, lon: p.lon, accuracyKm: p.accuracyKm }, p.level);
}
