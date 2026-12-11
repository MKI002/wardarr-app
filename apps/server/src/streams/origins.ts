// Watching > Origins: where plays came from. Reads the place columns of plays
// by start time (indexed), grouped by person and place in one pass, and never
// reads or returns an address. A play without a place is a kind of network,
// not a point on a map; a place is drawn no finer than the lookup was sure of.
import {
  findPairs,
  originOf,
  parseOriginKey,
  spotOf,
  type Origin,
  type OriginClass,
  type PairPlay,
  type PlaceLevel,
} from '@wardarr/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';

export const ORIGIN_RANGES = [7, 30, 90, 365] as const;

const DAY_MS = 86_400_000;
/** Groups of person and place read at most; more are cut (the smallest go) and the answer says so. */
export const MAX_GROUPS = 5000;
/** Places listed: the biggest; the rest are counted. */
export const MAX_PLACES = 150;
/** Plays the pair finder reads at most, newest first: when there are more, the oldest are not read. */
export const MAX_PAIR_PLAYS = 50_000;
/** People whose plays the pair finder reads: only those seen in more than one place. */
const MAX_PAIR_PEOPLE = 500;

export interface OriginPlace {
  key: string;
  /** A place at this level, or a kind of network that has no place. */
  level: PlaceLevel | OriginClass;
  country: string | null;
  region: string | null;
  city: string | null;
  /** Where the database put it, for a town or region; null for a country and for every class. */
  lat: number | null;
  lon: number | null;
  /** The database's own radius around the point, null when it gave none. */
  accuracyKm: number | null;
  plays: number;
  /** Minutes of the plays that say how long they ran. */
  minutes: number;
  /** Imported plays here that do not say how long they ran: their minutes are not zero, they are not known. */
  noTimePlays: number;
  /** People matched to plays here; plays of an account without a person are in `plays` only. */
  people: number;
}

export interface OriginCell {
  place: string;
  /** The person, null for plays of an account that belongs to nobody. */
  person: number | null;
  plays: number;
  minutes: number;
}

export interface OriginPair {
  person: number;
  a: string;
  b: string;
  apartKm: number;
  overlapMs: number;
  at: string;
  overlaps: number;
}

export interface OriginsReport {
  days: number;
  since: string;
  total: number;
  places: OriginPlace[];
  /** Places left out because the list is cut at `MAX_PLACES`. */
  morePlaces: number;
  people: Array<{ id: number; name: string }>;
  cells: OriginCell[];
  /** Plays are missing from `cells` because there were more groups than were read. */
  truncated: boolean;
  pairs: OriginPair[];
  pairsTotal: number;
  /** People with plays in two or more places whose plays the pair finder read. */
  pairsChecked: number;
  /** Something was cut on the way (groups, places, people, plays or work): a pair may be missing. */
  pairsPartial: boolean;
  /** Names of the networks plays from hosting came from, biggest first. */
  hostingNetworks: Array<{ name: string | null; plays: number }>;
  /** What the settings keep: the town and coordinates go after this many days, the country stays. */
  cityDays: number;
  /** The location databases Wardarr has now: without one, new plays get no place. */
  geo: { city: boolean; asn: boolean; dbip: boolean };
}

interface Group {
  person: number | null;
  geoKind: string | null;
  hosting: number | null;
  country: string | null;
  region: string | null;
  city: string | null;
  plays: number;
  playedMs: number;
  noTime: number;
  points: number;
  lat: number | null;
  lon: number | null;
  acc: number | null;
}

export interface OriginInputs {
  days: number;
  now: Date;
  cityDays: number;
  geo: OriginsReport['geo'];
}

const cutoff = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();

export function originsReport(db: Db, input: OriginInputs): OriginsReport {
  const since = cutoff(input.now, input.days);
  // One pass over the range by start time; the account index gives each play its person.
  const groups = db.all(sql`
    select a.viewer_id as person, h.geo_kind as geoKind, h.hosting as hosting, h.country as country,
      h.region as region, h.city as city, count(*) as plays, coalesce(sum(h.played_ms), 0) as playedMs,
      coalesce(sum(h.import_id is not null and h.played_ms = 0), 0) as noTime, count(h.lat) as points, avg(h.lat) as lat, avg(h.lon) as lon, max(h.accuracy_km) as acc
    from stream_history h
    left join viewer_accounts a on a.kind = 'media' and a.instance_id = h.instance_id and a.account = h.user
    where h.started_at >= ${since}
    group by a.viewer_id, h.geo_kind, h.hosting, h.country, h.region, h.city
    order by plays desc
    limit ${MAX_GROUPS + 1}
  `) as Group[];
  const truncated = groups.length > MAX_GROUPS;
  if (truncated) groups.length = MAX_GROUPS;
  const total = Number(
    (db.get(sql`select count(*) as n from stream_history where started_at >= ${since}`) as { n: number }).n,
  );

  const places = new Map<
    string,
    OriginPlace & { sumLat: number; sumLon: number; pts: number; who: Set<number> }
  >();
  const cells = new Map<string, OriginCell>();
  for (const g of groups) {
    const o = originOf({ ...g, accuracyKm: g.acc, lat: g.lat, lon: g.lon });
    let p = places.get(o.key);
    if (!p) {
      p = {
        key: o.key,
        level: o.kind === 'class' ? o.class : o.level,
        country: o.kind === 'place' ? o.country : null,
        region: o.kind === 'place' ? o.region : null,
        city: o.kind === 'place' ? o.city : null,
        lat: null,
        lon: null,
        accuracyKm: null,
        plays: 0,
        minutes: 0,
        noTimePlays: 0,
        people: 0,
        sumLat: 0,
        sumLon: 0,
        pts: 0,
        who: new Set(),
      };
      places.set(o.key, p);
    }
    const plays = Number(g.plays);
    const minutes = Number(g.playedMs) / 60_000;
    p.plays += plays;
    p.minutes += minutes;
    p.noTimePlays += Number(g.noTime);
    if (o.kind === 'place' && o.level !== 'country' && g.points > 0 && g.lat !== null && g.lon !== null) {
      p.sumLat += g.lat * g.points;
      p.sumLon += g.lon * g.points;
      p.pts += Number(g.points);
      if (g.acc !== null) p.accuracyKm = Math.max(p.accuracyKm ?? 0, g.acc);
    }
    if (g.person !== null) p.who.add(g.person);
    const id = `${g.person ?? ''}\u0000${o.key}`;
    const c = cells.get(id) ?? { place: o.key, person: g.person, plays: 0, minutes: 0 };
    c.plays += plays;
    c.minutes += minutes;
    cells.set(id, c);
  }

  const ranked = [...places.values()].sort((a, b) => b.plays - a.plays || (a.key < b.key ? -1 : 1));
  const kept = ranked.slice(0, MAX_PLACES);
  const keep = new Set(kept.map((p) => p.key));
  const outPlaces: OriginPlace[] = kept.map(({ sumLat, sumLon, pts, who, ...p }) => ({
    ...p,
    // Rounded to 0.01° (about 1 km): the databases are never finer, and neither is the answer.
    lat: pts > 0 ? Math.round((sumLat / pts) * 100) / 100 : null,
    lon: pts > 0 ? Math.round((sumLon / pts) * 100) / 100 : null,
    minutes: Math.round(p.minutes),
    people: who.size,
  }));
  const outCells = [...cells.values()]
    .filter((c) => keep.has(c.place))
    .map((c) => ({ ...c, minutes: Math.round(c.minutes) }));

  const ids = [...new Set(outCells.map((c) => c.person).filter((x): x is number => x !== null))];
  const names = ids.length
    ? (db.all(
        sql`select id, name from viewers where id in (${sql.join(
          ids.map((i) => sql`${i}`),
          sql`, `,
        )})`,
      ) as Array<{
        id: number;
        name: string;
      }>)
    : [];

  const hostingNetworks = (
    db.all(sql`
      select network as name, count(*) as plays from stream_history
      where started_at >= ${since} and coalesce(hosting, 0) <> 0 and coalesce(geo_kind, '') not in ('private', 'loopback', 'cgnat')
      group by network order by plays desc limit 5
    `) as Array<{ name: string | null; plays: number }>
  ).map((r) => ({ name: r.name, plays: Number(r.plays) }));

  // Pairs: only people seen in at least two places that have a spot.
  const placed = new Map<number, { keys: Set<string>; plays: number }>();
  for (const c of outCells) {
    const p = places.get(c.place)!;
    if (c.person === null || p.level === 'home' || ORIGIN_NON_PLACES.has(p.level)) continue;
    const s = placed.get(c.person) ?? placed.set(c.person, { keys: new Set(), plays: 0 }).get(c.person)!;
    s.keys.add(c.place);
    s.plays += c.plays;
  }
  // The busiest people first, so that the cut at MAX_PAIR_PEOPLE leaves out the quietest.
  const candidates = [...placed]
    .filter(([, s]) => s.keys.size >= 2)
    .sort((a, b) => b[1].plays - a[1].plays || a[0] - b[0])
    .map(([id]) => id);
  const looked = candidates.slice(0, MAX_PAIR_PEOPLE);
  const pair = pairsFor(db, since, looked);

  return {
    days: input.days,
    since,
    total,
    places: outPlaces,
    morePlaces: ranked.length - kept.length,
    people: names,
    cells: outCells,
    truncated,
    pairs: pair.pairs,
    pairsTotal: pair.total,
    pairsChecked: looked.length - Math.min(pair.unfinished, looked.length),
    // Anything cut anywhere makes "none found" mean "none found in what was read": groups, places, people, plays, work.
    pairsPartial:
      pair.partial || candidates.length > looked.length || truncated || ranked.length > kept.length,
    hostingNetworks,
    cityDays: input.cityDays,
    geo: input.geo,
  };
}

const ORIGIN_NON_PLACES = new Set<string>(['home', 'cgnat', 'hosting', 'outside', 'unrecorded']);

interface PairRow {
  person: number;
  startedAt: string;
  endAt: string;
  playedMs: number;
  country: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  acc: number | null;
}

function pairsFor(db: Db, since: string, people: number[]) {
  if (people.length === 0) return { pairs: [] as OriginPair[], total: 0, partial: false, unfinished: 0 };
  const rows = db.all(sql`
    select a.viewer_id as person, h.started_at as startedAt, coalesce(h.ended_at, h.last_seen_at) as endAt,
      h.played_ms as playedMs,
      h.country as country, h.region as region, h.city as city, h.lat as lat, h.lon as lon, h.accuracy_km as acc
    from stream_history h
    join viewer_accounts a on a.kind = 'media' and a.instance_id = h.instance_id and a.account = h.user
    where h.started_at >= ${since} and h.country is not null and coalesce(h.hosting, 0) = 0 and h.played_ms > 0
      and coalesce(h.geo_kind, '') not in ('private', 'loopback', 'cgnat')
      and a.viewer_id in (${sql.join(
        people.map((i) => sql`${i}`),
        sql`, `,
      )})
    order by h.started_at desc
    limit ${MAX_PAIR_PLAYS + 1}
  `) as PairRow[];
  const partial = rows.length > MAX_PAIR_PLAYS;
  if (partial) rows.length = MAX_PAIR_PLAYS;
  const plays: PairPlay[] = [];
  for (const r of rows) {
    const o = originOf({
      geoKind: 'public',
      hosting: 0,
      country: r.country,
      region: r.region,
      city: r.city,
      lat: r.lat,
      lon: r.lon,
      accuracyKm: r.acc,
    });
    if (o.kind !== 'place') continue;
    const spot = spotOf({ country: o.country, lat: r.lat, lon: r.lon, accuracyKm: r.acc }, o.level);
    if (!spot) continue;
    const start = Date.parse(r.startedAt);
    plays.push({
      person: r.person,
      start,
      // A stream left paused is open for hours but was playing for minutes: it counts for as long as it played.
      end: Math.min(Date.parse(r.endAt), start + Number(r.playedMs)),
      key: o.key,
      spot,
    });
  }
  const found = findPairs(plays);
  const { pairs, total } = found;
  return {
    pairs: pairs.map((p) => ({
      person: p.person,
      a: p.a,
      b: p.b,
      apartKm: p.apartKm,
      overlapMs: p.overlapMs,
      at: new Date(p.at).toISOString(),
      overlaps: p.overlaps,
    })),
    total,
    partial: partial || found.partial,
    unfinished: found.unfinished,
  };
}

// ----------------------------------------------------------------- plays here

export interface OriginPlay {
  id: number;
  title: string;
  subtitle: string | null;
  mediaType: string;
  startedAt: string;
  playedMs: number;
  client: string | null;
  person: { id: number; name: string } | null;
  /** The network's name as the database gives it; never an address. */
  network: string | null;
  accuracyKm: number | null;
}

/** The SQL for "this play belongs to that place or class": one spelling per kind, tested against `originOf`. */
function belongs(o: Origin) {
  const outside = sql`coalesce(h.geo_kind, '') not in ('private', 'loopback', 'cgnat')`;
  const noHost = sql`coalesce(h.hosting, 0) = 0`;
  const validCountry = sql`coalesce(h.country glob '[A-Z][A-Z]', 0)`;
  if (o.kind === 'place')
    return sql`${outside} and ${noHost} and h.country = ${o.country} and coalesce(h.region, '') = ${o.region ?? ''} and coalesce(h.city, '') = ${o.city ?? ''}`;
  switch (o.class) {
    case 'home':
      return sql`h.geo_kind in ('private', 'loopback')`;
    case 'cgnat':
      return sql`h.geo_kind = 'cgnat'`;
    case 'hosting':
      return sql`${outside} and coalesce(h.hosting, 0) <> 0`;
    case 'outside':
      return sql`h.geo_kind = 'public' and ${noHost} and not ${validCountry}`;
    case 'unrecorded':
      return sql`coalesce(h.geo_kind, '') not in ('private', 'loopback', 'cgnat', 'public') and ${noHost} and not ${validCountry}`;
  }
}

export const MAX_PLAYS_HERE = 25;

/** The latest plays from one place or class in the range, optionally of one person. Bounded and read newest first. */
export function playsFrom(
  db: Db,
  input: { days: number; now: Date; place: string; person?: number; limit?: number },
): { place: string; plays: OriginPlay[] } | null {
  const origin = parseOriginKey(input.place);
  if (!origin) return null;
  const since = cutoff(input.now, input.days);
  const limit = Math.min(MAX_PLAYS_HERE, Math.max(1, input.limit ?? 10));
  const who = input.person === undefined ? sql`` : sql`and a.viewer_id = ${input.person}`;
  const rows = db.all(sql`
    select h.id as id, h.title as title, h.subtitle as subtitle, h.media_type as mediaType, h.started_at as startedAt,
      h.played_ms as playedMs, h.client as client, a.viewer_id as personId, v.name as personName,
      h.network as network, h.accuracy_km as accuracyKm
    from stream_history h
    left join viewer_accounts a on a.kind = 'media' and a.instance_id = h.instance_id and a.account = h.user
    left join viewers v on v.id = a.viewer_id
    where h.started_at >= ${since} and ${belongs(origin)} ${who}
    order by h.started_at desc
    limit ${limit}
  `) as Array<Omit<OriginPlay, 'person'> & { personId: number | null; personName: string | null }>;
  return {
    place: origin.key,
    plays: rows.map(({ personId, personName, ...r }) => ({
      ...r,
      playedMs: Number(r.playedMs),
      person: personId === null ? null : { id: personId, name: personName ?? '' },
    })),
  };
}
