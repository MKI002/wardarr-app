// Watching › Delivery: how playback reaches people. Bandwidth against the upload, streams at once by delivery
// method, when it is busiest, and what each person's plays moved.
//
// Reading cost, stated once (measured numbers are in decision 0023):
//  - Server-wide questions read the hourly roll-up (one row per server and hour kept, about 8 800 a year for
//    one server) through its hour index, plus the per-minute samples of the hours that are not folded yet.
//  - Data per person and per place of players reads the plays of the range by their start time (indexed) and,
//    for plays whose per-minute record is still kept, that play's own samples (primary key prefix).
// Nothing here ever returns a player address: only the class an address fell into (at home, outside, unknown).
import {
  fullSpells,
  moreStreams,
  normalizeDeliverySettings,
  normalizeStreamSettings,
  serversWithoutUplink,
  uplinkFor,
  type DeliverySettings,
  type FullSpell,
} from '@wardarr/core';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { deliverySettings, streamSettings } from '../db/schema.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import { KEEP_EPISODE_DAYS, KEEP_EPISODES } from '../playback/service.js';
import { hourlyFold } from '../streams/history.js';

export const DELIVERY_RANGES = [7, 30, 90, 365] as const;

const DAY_MS = 86_400_000;
/** Hours in one bucket of the charts: a week by the hour, a month by six hours, longer by the day. */
const BUCKET_HOURS: Record<number, number> = { 7: 1, 30: 6, 90: 24, 365: 24 };
/** Bytes of one kbit/s kept for one minute. */
const BYTES_PER_KBPS_MINUTE = 7_500;
/** Newest spells of a nearly full upload that are listed. */
const MAX_SPELLS = 5;
/** People listed by name; the rest is one line. */
export const MAX_PEOPLE = 12;

export interface MediaServer {
  id: string;
  name: string;
  adapter: string;
}

/** The connections that report sessions: the media servers that are switched on. */
export function mediaServers(runtime: InstanceRuntime): MediaServer[] {
  return runtime
    .snapshots()
    .filter(({ row, def }) => row.enabled && def.capabilities.includes('sessions'))
    .map(({ row, def }) => ({ id: row.id, name: row.name, adapter: def.id }));
}

export function readDeliverySettings(db: Db): DeliverySettings {
  const row = db.select().from(deliverySettings).where(eq(deliverySettings.id, 1)).get();
  return normalizeDeliverySettings(row?.config);
}

export function saveDeliverySettings(db: Db, next: DeliverySettings, at: string): DeliverySettings {
  const settings = normalizeDeliverySettings(next);
  const config: Record<string, unknown> = { ...settings };
  db.insert(deliverySettings)
    .values({ id: 1, config, updatedAt: at })
    .onConflictDoUpdate({ target: deliverySettings.id, set: { config, updatedAt: at } })
    .run();
  return settings;
}

/** Local midnight of the first day of the range, as a UTC time in ms (one fixed offset for the whole range). */
export function rangeStart(now: number, days: number, tzMinutes: number): number {
  const local = now + tzMinutes * 60_000;
  return Math.floor(local / DAY_MS) * DAY_MS - tzMinutes * 60_000 - (days - 1) * DAY_MS;
}

/** What one server did in one hour. */
interface Hour {
  inst: string;
  hour: number;
  dp: number;
  ds: number;
  tc: number;
  ks: number;
  kn: number;
  ps: number;
  pt: number | null;
  away: number | null;
  home: number | null;
  hn: number | null;
}

interface HourRow {
  inst: string;
  hour: number;
  dp: number;
  ds: number;
  tc: number;
  ks: number;
  kn: number;
  ps: number;
  pt: number | null;
  away: number | null;
  home: number | null;
  hn: number | null;
}

/** All servers of the scope together, for one hour. */
interface Joined {
  dp: number;
  ds: number;
  tc: number;
  /** Streams were open, in any server. */
  streams: boolean;
  ks: number;
  kn: number;
  /** Rate summed over the minutes whose place is known, and the part of it that was at home. */
  ksSplit: number;
  home: number;
  /** Rate of minutes the roll-up has no place for (hours folded before Wardarr kept it). */
  ksUnsplit: number;
  /** The rate sum and the minutes of streams that leave home (or are not known to stay), for the usual stream. */
  awayKs: number;
  awayKn: number;
  ps: number;
  /** The busiest minute's load on the upload; null when no server measured a rate or one could not say. */
  load: number | null;
  total: number | null;
  /** The numbers add the busiest minute of several servers: at most what happened at once. */
  atMost: boolean;
  /** With several upload lines: each line's busiest-minute load (null when unknown) and whether it adds servers. */
  lines: Map<string, { load: number | null; atMost: boolean }>;
  /** The fullest line's share of its own upload, 0 for an idle hour; null when it cannot be said. */
  worst: number | null;
}

/** Which upload line a server is on, and how fast each line is: only given when there is more than one. */
interface Lines {
  keyOf: (inst: string) => string;
  limitOf: (key: string) => number | null;
}

function join(rows: Hour[], lines?: Lines): Joined {
  const j: Joined = {
    dp: 0,
    ds: 0,
    tc: 0,
    streams: false,
    ks: 0,
    kn: 0,
    ksSplit: 0,
    home: 0,
    ksUnsplit: 0,
    awayKs: 0,
    awayKn: 0,
    ps: 0,
    load: null,
    total: null,
    atMost: false,
    lines: new Map(),
    worst: null,
  };
  let busy = 0;
  let loadKnown = true;
  let totalKnown = true;
  let measured = 0;
  for (const r of rows) {
    j.dp += r.dp;
    j.ds += r.ds;
    j.tc += r.tc;
    j.ps += r.ps;
    if (r.ps > 0) {
      j.streams = true;
      busy += 1;
    }
    j.ks += r.ks;
    j.kn += r.kn;
    if (r.kn > 0) {
      measured += 1;
      if (r.home !== null) {
        j.ksSplit += r.ks;
        j.home += r.home;
        j.awayKs += r.ks - r.home;
        j.awayKn += r.kn - (r.hn ?? 0);
      } else {
        j.ksUnsplit += r.ks;
        j.awayKs += r.ks;
        j.awayKn += r.kn;
      }
      if (r.away === null) loadKnown = false;
      else j.load = (j.load ?? 0) + r.away;
      if (lines) {
        const k = lines.keyOf(r.inst);
        const g = j.lines.get(k);
        j.lines.set(k, {
          load: r.away === null || (g && g.load === null) ? null : (g?.load ?? 0) + r.away,
          atMost: !!g,
        });
      }
      if (r.pt === null) totalKnown = false;
      else j.total = (j.total ?? 0) + r.pt;
    }
  }
  if (measured === 0) {
    // Nothing was measured: idle (no streams) is a known zero, streams without a rate are not.
    j.load = j.total = j.streams ? null : 0;
  } else {
    if (!loadKnown) j.load = null;
    if (!totalKnown) j.total = null;
  }
  j.atMost = busy > 1;
  if (lines) {
    if (measured === 0) j.worst = j.streams ? null : 0;
    else {
      let worst: number | null = 0;
      for (const [k, g] of j.lines) {
        const limit = lines.limitOf(k);
        if (g.load === null || !limit) worst = null;
        else if (worst !== null) worst = Math.max(worst, g.load / limit);
      }
      j.worst = worst;
    }
  }
  return j;
}

export interface Bucket {
  /** Start of the bucket, UTC. */
  from: string;
  /** Average kbit/s sent: leaving home (or not known to stay), staying at home, and where the place is not recorded. */
  away: number | null;
  home: number | null;
  unplaced: number | null;
  /** The busiest minute's load on the upload, and the hour (since 1970) it was in. */
  load: number | null;
  loadAt: number | null;
  /** Streams at once on average by delivery; null when streams ran and the servers did not say how. */
  direct: number | null;
  repackaged: number | null;
  converted: number | null;
  /** The most streams at once. */
  peakStreams: number;
  /** A peak that adds up several servers' busiest minutes: at most. */
  atMost: boolean;
  /** With several upload lines: the fullest line's share of its own upload in the busiest minute; else null. */
  worst: number | null;
}

export interface DeliveryReport {
  days: number;
  since: string;
  /** Hours in each bucket. */
  bucketHours: number;
  /** The connection the numbers are for, or null for all media servers. */
  server: string | null;
  servers: Array<MediaServer & { reportsRate: boolean; streams: boolean; uplinkKbps: number | null }>;
  /** The media servers that had streams and told no bit rate: their load is not in the numbers. */
  silentRate: string[];
  /** The upload that applies, the shared speed, and the servers (names) that lack one when that is why it is not known. */
  uplink: { kbps: number | null; shared: number | null; missing: string[]; lines: number };
  /** The hour (since 1970) of the oldest minute kept; before it the numbers come from the roll-up. */
  exactFrom: string | null;
  buckets: Bucket[];
  /** The usual rate of one stream: the average of the measured minutes; null when no minute had a rate. */
  usualKbps: number | null;
  /** Total stream time of the range, in minutes (whatever the delivery or rate). */
  streamMinutes: number;
  load: {
    /** The busiest minute's load on the upload in the range, and the hour it was in. */
    peakKbps: number | null;
    peakAt: number | null;
    peakTotalKbps: number | null;
    /** From this hour on the load is known; an earlier hour is not zero, it was folded before Wardarr kept it. */
    knownFrom: string | null;
    /** The hours before this show averages only (their busiest minute was not kept); null when none in range. */
    averageOnlyUntil: string | null;
    atMost: boolean;
    /** The speed the share and the room are measured against: the upload, or the fullest line of several. */
    limitKbps: number | null;
    /** With several upload lines: the servers on the fullest one; null with one line. */
    line: string[] | null;
    /** Share of the upload the busiest minute used; null without an upload speed or a load. */
    share: number | null;
    more: number | null;
    nearFullHours: number;
    /** How many separate times it was nearly full (the list keeps the newest few). */
    nearFullTimes: number;
    spells: Array<FullSpell & { fromAt: string; toAt: string }>;
  };
  peakStreams: { streams: number; at: number | null; atMost: boolean };
  /** Mean of the busiest minute's streams in each hour of the week (Monday first), 7 rows of 24. */
  week: Array<Array<number | null>>;
  /** The hour of the week that is busiest on average, and how many times it came round in the range. */
  busiest: { weekday: number; hour: number; streams: number; times: number } | null;
  /** Plays of the range by where the player was: at home, outside, not known. */
  places: { home: number; outside: number; unknown: number };
  /** Servers none of whose plays carry a place: they do not report where players are. */
  placeSilent: string[];
  /** When downloads were held back (Pause while streaming), within the range. */
  held: Array<{ from: string; to: string | null; names: string[] }>;
  /** Earlier than this, Wardarr no longer has the times downloads were held; null when the whole range is covered. */
  heldFrom: string | null;
  /** How many days Wardarr keeps the per-minute record, so the page can say how far back it is exact. */
  sampleKeepDays: number;
}

export interface DeliveryDeps {
  db: Db;
  now: Date;
  servers: MediaServer[];
  held: Array<{ start: string; end: string | null; targets: Array<{ name: string }> }>;
}

const PLACE = sql`case when h.geo_kind in ('private','loopback') then 'home'
  when h.geo_kind in ('public','cgnat') then 'outside' else 'unknown' end`;

/** Plays of the range by where the player was, and the servers none of whose plays say. Classes only, never an address. */
function placesOf(db: Db, since: string, server: string | null, servers: MediaServer[]) {
  const only = server ? sql`and h.instance_id = ${server}` : sql``;
  // An imported play never has a place: it must not make a server look as if it reports none.
  const rows = db.all<{ inst: string; place: 'home' | 'outside' | 'unknown'; n: number; live: number }>(sql`
    select h.instance_id as inst, ${PLACE} as place, count(*) as n, sum(h.import_id is null) as live
    from stream_history h where h.started_at >= ${since} ${only} group by 1, 2`);
  const places = { home: 0, outside: 0, unknown: 0 };
  const placed = new Set<string>();
  const seen = new Set<string>();
  for (const r of rows) {
    places[r.place] += r.n;
    if (r.live > 0) seen.add(r.inst);
    if (r.place !== 'unknown') placed.add(r.inst);
  }
  const nameOf = new Map(servers.map((s) => [s.id, s.name]));
  return { places, silent: [...seen].filter((id) => !placed.has(id)).map((id) => nameOf.get(id) ?? id) };
}

/** The first hour (since 1970) anything was recorded for, in all servers or one; null when nothing was. */
function firstRecordedHour(db: Db, server: string | null): number | null {
  const rolled = db.get<{ h: number | null }>(
    server
      ? sql`select min(hour) as h from stream_hourly where instance_id = ${server}`
      : sql`select min(hour) as h from stream_hourly`,
  )?.h;
  const kept = db.get<{ h: number | null }>(
    server
      ? sql`select min(s.minute) / 60 as h from stream_samples s join stream_history p on p.id = s.play_id where p.instance_id = ${server}`
      : sql`select min(minute) / 60 as h from stream_samples`,
  )?.h;
  const all = [rolled, kept].filter((v): v is number => typeof v === 'number');
  return all.length ? Math.min(...all) : null;
}

/** A bucket before anything was recorded: every number unknown. */
function unrecorded(from: string): Bucket {
  return {
    from,
    away: null,
    home: null,
    unplaced: null,
    load: null,
    loadAt: null,
    direct: null,
    repackaged: null,
    converted: null,
    peakStreams: 0,
    atMost: false,
    worst: null,
  };
}

export function deliveryReport(
  d: DeliveryDeps,
  o: { days: number; tz: number; server: string | null },
): DeliveryReport {
  const { db } = d;
  const now = d.now.getTime();
  const start = rangeStart(now, o.days, o.tz);
  const since = new Date(start).toISOString();
  const startMinute = Math.floor(start / 60_000);
  const startHour = Math.floor(startMinute / 60);
  const nowHour = Math.floor(now / 3_600_000);
  const bh = BUCKET_HOURS[o.days] ?? 24;
  const n = Math.ceil((o.days * 24) / bh);
  const onlyRoll = o.server ? sql`and instance_id = ${o.server}` : sql``;
  const onlyFold = o.server ? sql`and h.instance_id = ${o.server}` : sql``;

  // ---- one row per server and hour: the roll-up, plus the hours it has not folded yet
  const rolled = db.all<HourRow>(sql`
    select instance_id as inst, hour, direct_play_min as dp, direct_stream_min as ds, transcode_min as tc,
      kbps_sum as ks, kbps_n as kn, peak_streams as ps, peak_total_kbps as pt, away_peak_kbps as away,
      home_kbps_sum as home, home_kbps_n as hn
    from stream_hourly where hour >= ${startHour} ${onlyRoll}`);
  // Hours after the last folded one are not in the roll-up yet; older minutes are, and need no second look.
  const lastFolded = db.get<{ h: number | null }>(sql`select max(hour) as h from stream_hourly`)?.h ?? null;
  const tailFrom = Math.max(startHour, (lastFolded ?? startHour - 1) + 1);
  const tail = db.all<HourRow>(sql`
    select inst, hour, dp, ds, tc, ks, kn, ps, pt, away, home, hn from (
      select instance_id as inst, hour, direct_play_min as dp, direct_stream_min as ds, transcode_min as tc,
        kbps_sum as ks, kbps_n as kn, peak_streams as ps, peak_total_kbps as pt, away_peak_kbps as away,
        home_kbps_sum as home, home_kbps_n as hn from (${hourlyFold(sql`s.minute >= ${tailFrom * 60} ${onlyFold}`)})
    )`);
  const byHour = new Map<number, Hour[]>();
  const perServer = new Map<string, { kn: number; ps: number }>();
  for (const r of [...rolled, ...tail]) {
    const list = byHour.get(r.hour);
    if (list) list.push(r);
    else byHour.set(r.hour, [r]);
    const s = perServer.get(r.inst) ?? { kn: 0, ps: 0 };
    s.kn += r.kn;
    s.ps += r.ps;
    perServer.set(r.inst, s);
  }

  // ---- buckets, the busiest times, the week
  const startSec = start / 1000;
  const buckets: Array<{ rows: Joined[]; hours: number[] }> = Array.from({ length: n }, () => ({
    rows: [],
    hours: [],
  }));
  const week = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const times = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const tzSec = o.tz * 60;
  let ksTotal = 0;
  let knTotal = 0;
  let awayKsTotal = 0;
  let awayKnTotal = 0;
  let streamMinutes = 0;
  let peak: { kbps: number; at: number; atMost: boolean } | null = null;
  let peakTotal: number | null = null;
  let knownFrom: number | null = null;
  let peakStreams: { streams: number; at: number | null; atMost: boolean } = {
    streams: 0,
    at: null,
    atMost: false,
  };
  const loads: Array<{ hour: number; kbps: number | null }> = [];
  // The upload: servers with a speed of their own are lines of their own, the rest share one. With several
  // lines the fullest one decides ("full" is a line being full, not the sum of lines being full).
  const settings = readDeliverySettings(db);
  const present = o.server ? [o.server] : [...perServer.keys()];
  const listed = o.server ? [o.server] : d.servers.map((s) => s.id);
  const scope = listed.length ? listed : present;
  const uplink = uplinkFor(settings, scope);
  const keyOf = (id: string) => (scope.includes(id) && settings.servers[id] !== undefined ? id : 'shared');
  const limitOf = (key: string) => (key === 'shared' ? settings.uplinkKbps : (settings.servers[key] ?? null));
  const lineKeys = new Set(scope.map(keyOf));
  const lines: Lines | undefined = uplink !== null && lineKeys.size > 1 ? { keyOf, limitOf } : undefined;
  const lineStats = new Map<string, { peak: number; at: number; atMost: boolean }>();
  let averageOnlyUntil: number | null = null;
  // Wardarr records nothing before its first hour with a stream, so the time before it is unknown, not quiet:
  // it is not drawn as zero and does not water down the busiest hour of the week.
  const first = firstRecordedHour(db, o.server);
  // With nothing recorded at all, nothing played: the page then says so rather than drawing unknown.
  for (let h = Math.max(startHour, first ?? startHour); h <= nowHour; h++) {
    const j = join(byHour.get(h) ?? [], lines);
    const mid = h * 3600 + 1800;
    const i = Math.floor((mid - startSec) / (bh * 3600));
    if (i >= 0 && i < n) {
      buckets[i]!.rows.push(j);
      buckets[i]!.hours.push(h);
    }
    // Hour of the week, by the viewer's clock (Monday first; 1 January 1970 was a Thursday).
    const local = mid + tzSec;
    const weekday = (Math.floor(local / 86400) + 3) % 7;
    const hourOfDay = Math.floor((local % 86400) / 3600);
    const row = week[(weekday + 7) % 7];
    const count = times[(weekday + 7) % 7];
    if (row && count && hourOfDay >= 0 && hourOfDay < 24) {
      row[hourOfDay] = (row[hourOfDay] ?? 0) + j.ps;
      count[hourOfDay] = (count[hourOfDay] ?? 0) + 1;
    }
    ksTotal += j.ks;
    knTotal += j.kn;
    awayKsTotal += j.awayKs;
    awayKnTotal += j.awayKn;
    streamMinutes += j.dp + j.ds + j.tc;
    if (j.ps > peakStreams.streams) peakStreams = { streams: j.ps, at: h, atMost: j.atMost };
    // An hour that has a rate but no busiest minute (folded before Wardarr kept it) shows its average only.
    if (byHour.get(h)?.some((r) => r.kn > 0 && r.away === null)) averageOnlyUntil = h;
    if (j.load !== null) {
      if (knownFrom === null && (byHour.get(h)?.some((r) => r.kn > 0) ?? false)) knownFrom = h;
      if (j.streams && (peak === null || j.load > peak.kbps))
        peak = { kbps: j.load, at: h, atMost: j.atMost };
    }
    for (const [key, g] of j.lines) {
      const s = lineStats.get(key);
      if (g.load !== null && (!s || g.load > s.peak))
        lineStats.set(key, { peak: g.load, at: h, atMost: g.atMost });
    }
    if (j.total !== null && j.streams && (peakTotal === null || j.total > peakTotal)) peakTotal = j.total;
    if (j.streams) loads.push({ hour: h, kbps: lines ? j.worst : j.load });
  }

  const mean = (v: number, hours: number) => (hours > 0 ? v / (60 * hours) : 0);
  const out: Bucket[] = buckets.map((b, i) => {
    if (b.rows.length === 0) return unrecorded(new Date(start + i * bh * 3_600_000).toISOString());
    const hours = b.hours.length;
    const sum = (f: (j: Joined) => number) => b.rows.reduce((s, j) => s + f(j), 0);
    const streams = b.rows.some((j) => j.streams);
    const rateKnown = !streams || b.rows.some((j) => j.kn > 0);
    const deliveryKnown = !streams || sum((j) => j.dp + j.ds + j.tc) > 0;
    let load: number | null = streams ? null : 0;
    let loadAt: number | null = null;
    let atMost = false;
    b.rows.forEach((j, k) => {
      if (j.load !== null && j.streams && (load === null || j.load > load)) {
        load = j.load;
        loadAt = b.hours[k] ?? null;
        atMost = j.atMost;
      }
    });
    let top = 0;
    for (const j of b.rows) top = Math.max(top, j.ps);
    let worst: number | null = null;
    if (lines)
      for (const j of b.rows)
        if (j.worst !== null && (!j.streams || j.worst > 0)) worst = Math.max(worst ?? 0, j.worst);
    return {
      worst,
      from: new Date(start + i * bh * 3_600_000).toISOString(),
      away: rateKnown
        ? mean(
            sum((j) => j.ksSplit - j.home),
            hours,
          )
        : null,
      home: rateKnown
        ? mean(
            sum((j) => j.home),
            hours,
          )
        : null,
      unplaced: rateKnown
        ? mean(
            sum((j) => j.ksUnsplit),
            hours,
          )
        : null,
      load,
      loadAt,
      direct: deliveryKnown
        ? mean(
            sum((j) => j.dp),
            hours,
          )
        : null,
      repackaged: deliveryKnown
        ? mean(
            sum((j) => j.ds),
            hours,
          )
        : null,
      converted: deliveryKnown
        ? mean(
            sum((j) => j.tc),
            hours,
          )
        : null,
      peakStreams: top,
      atMost,
    };
  });

  // ---- the answer, against the upload (with several lines: against the fullest one)
  // The next stream is likely to leave home like the ones that did; when none did, any stream is the guide.
  const usualKbps = awayKnTotal > 0 ? awayKsTotal / awayKnTotal : knTotal > 0 ? ksTotal / knTotal : null;
  let limit = uplink;
  let peakKbps = (peak as { kbps: number; at: number; atMost: boolean } | null)?.kbps ?? null;
  let peakAt = peak ? (peak as { at: number }).at : null;
  let peakAtMost = peak ? (peak as { atMost: boolean }).atMost : false;
  let tightLine: string[] = [];
  if (lines) {
    let tight: { key: string; peak: number; at: number; atMost: boolean } | null = null;
    for (const [key, s] of lineStats) {
      const l = limitOf(key);
      if (l && (!tight || s.peak / l > tight.peak / limitOf(tight.key)!)) tight = { key, ...s };
    }
    if (tight) {
      limit = limitOf(tight.key);
      peakKbps = tight.peak;
      peakAt = tight.at;
      peakAtMost = tight.atMost;
      const on = scope.filter((id) => keyOf(id) === tight.key);
      tightLine = on.map((id) => d.servers.find((s) => s.id === id)?.name ?? id);
    }
  }
  // Against one line the hours are in kbit/s; against several they are shares of each line's own speed.
  const spells =
    limit === null
      ? []
      : fullSpells(
          loads.filter((l) => l.kbps !== null),
          lines ? 1 : limit,
        );
  const nearFullHours = spells.reduce((s, x) => s + x.hours, 0);

  // ---- where players were
  const { places, silent: placeSilent } = placesOf(db, since, o.server, d.servers);

  // Wardarr keeps the last episodes of the last 90 days: before that, "no band" does not mean "not held".
  const keptFrom = Math.max(
    now - KEEP_EPISODE_DAYS * DAY_MS,
    d.held.length >= KEEP_EPISODES ? Math.min(...d.held.map((e) => Date.parse(e.start))) : 0,
  );
  const heldFrom = keptFrom > start ? new Date(keptFrom).toISOString() : null;
  const heldIn = d.held
    .filter((e) => Date.parse(e.end ?? d.now.toISOString()) >= start)
    .map((e) => ({ from: e.start, to: e.end, names: e.targets.map((t) => t.name) }));

  // The busiest hour of the week, on average over the times it came round.
  let busiest: DeliveryReport['busiest'] = null;
  const cells = week.map((row, r) =>
    row.map((sumPeaks, c) => {
      const t = times[r]?.[c] ?? 0;
      // An hour of the week that never came round in the record is not observed: null, not zero.
      if (t === 0) return null;
      const v = sumPeaks / t;
      if (v > 0 && (busiest === null || v > busiest.streams))
        busiest = { weekday: r, hour: c, streams: Math.round(v * 10) / 10, times: t };
      return Math.round(v * 10) / 10;
    }),
  );

  const oldestSample =
    db.get<{ m: number | null }>(sql`select min(minute) as m from stream_samples`)?.m ?? null;
  const servers = d.servers.map((s) => {
    const x = perServer.get(s.id);
    return {
      ...s,
      reportsRate: (x?.kn ?? 0) > 0,
      streams: (x?.ps ?? 0) > 0,
      uplinkKbps: settings.servers[s.id] ?? null,
    };
  });
  // A server that is gone from Wardarr still has hours in the roll-up: they count in the totals, but it is not
  // listed (it has no name to show) and takes no upload speed.
  const silentRate = servers.filter((s) => s.streams && !s.reportsRate).map((s) => s.name);

  return {
    days: o.days,
    since,
    bucketHours: bh,
    server: o.server,
    servers,
    silentRate,
    uplink: {
      kbps: uplink,
      shared: settings.uplinkKbps,
      missing:
        uplink === null
          ? serversWithoutUplink(settings, scope).map((id) => d.servers.find((s) => s.id === id)?.name ?? id)
          : [],
      lines: lines ? lineKeys.size : 1,
    },
    exactFrom: oldestSample === null ? null : new Date(oldestSample * 60_000).toISOString(),
    // A bucket that has not begun is not a quiet one: it is left off.
    buckets: out.filter((b) => Date.parse(b.from) <= now),
    usualKbps: usualKbps === null ? null : Math.round(usualKbps),
    streamMinutes,
    load: {
      peakKbps,
      peakAt,
      peakTotalKbps: peakTotal,
      knownFrom: knownFrom === null ? null : new Date(knownFrom * 3_600_000).toISOString(),
      // Until here the hours show averages only; null when no hour of the range does.
      averageOnlyUntil:
        averageOnlyUntil === null ? null : new Date((averageOnlyUntil + 1) * 3_600_000).toISOString(),
      atMost: peakAtMost,
      // What the share and the room are measured against: the upload, or the fullest line when there are several.
      limitKbps: limit,
      line: lines ? tightLine : null,
      share: limit !== null && peakKbps !== null ? peakKbps / limit : null,
      more: moreStreams(limit, peakKbps, usualKbps),
      nearFullHours,
      // How many separate times it was nearly full; the list below keeps the newest few.
      nearFullTimes: spells.length,
      spells: spells.slice(0, MAX_SPELLS).map((s) => ({
        ...s,
        fromAt: new Date(s.from * 3_600_000).toISOString(),
        // The last hour of the run, so "when it was last nearly full" is its end.
        toAt: new Date((s.from + s.hours - 1) * 3_600_000).toISOString(),
      })),
    },
    peakStreams,
    week: cells,
    busiest,
    places,
    placeSilent,
    held: heldIn,
    heldFrom,
    sampleKeepDays: normalizeStreamSettings(
      db.select().from(streamSettings).where(eq(streamSettings.id, 1)).get()?.config,
    ).sampleKeepDays,
  };
}

// ----------------------------------------------------------------------- data moved

export interface MovedPerson {
  /** The viewer (People), or null for an account no viewer holds. */
  viewerId: number | null;
  name: string;
  plays: number;
  playedMs: number;
  /** Bytes: from the minutes kept and, for older plays, estimated. */
  bytes: number;
  measuredBytes: number;
  estimatedBytes: number;
  /** Plays no rate could be found for: not counted, never zero. */
  unknownPlays: number;
  /** Imported plays that do not say how long they were watched: they add no minutes, and are not minutes of zero. */
  noTimePlays: number;
}

export interface MovedReport {
  days: number;
  since: string;
  server: string | null;
  people: MovedPerson[];
  /** People past the list, as one line. */
  others: { people: number; bytes: number; plays: number };
  total: Omit<MovedPerson, 'viewerId' | 'name'>;
  /** The same by where the player was; plays with no place are their own line. */
  where: Array<{
    place: 'home' | 'outside' | 'unknown';
    plays: number;
    playedMs: number;
    bytes: number;
    estimatedBytes: number;
    unknownPlays: number;
  }>;
  /** Plays that began before this have no complete per-minute record: their data is an estimate. */
  measuredFrom: string | null;
  /** Plays of the range by where the player was, and servers whose plays say nothing about it. */
  places: { home: number; outside: number; unknown: number };
  placeSilent: string[];
  /** How many days of plays Wardarr keeps; null when it keeps them all. A longer range is cut short by it. */
  keptDays: number | null;
}

interface MovedRow {
  viewer: number | null;
  account: string | null;
  name: string | null;
  place: 'home' | 'outside' | 'unknown';
  plays: number;
  ms: number;
  measured: number;
  estimated: number;
  unknown: number;
  noTime: number;
}

/**
 * What each person's plays moved, and where their players were. A play whose per-minute record is complete
 * (the sample days) counts the measured rate of its minutes; an older one is an estimate: the file's rate for
 * a play that was only passed through, else the server's average rate over the range; a play for which
 * neither is known is counted apart and adds nothing.
 */
export function movedReport(
  d: Pick<DeliveryDeps, 'db' | 'now' | 'servers'>,
  o: { days: number; tz: number; server: string | null },
): MovedReport {
  const { db } = d;
  const start = rangeStart(d.now.getTime(), o.days, o.tz);
  const since = new Date(start).toISOString();
  const startHour = Math.floor(start / 3_600_000);
  const oldest = db.get<{ m: number | null }>(sql`select min(minute) as m from stream_samples`)?.m ?? null;
  // Plays that began after this minute started inside the kept record. null: no record, nothing is complete.
  const boundary = oldest === null ? '9999' : new Date(oldest * 60_000).toISOString();
  // The kept minutes belong to the newest plays: only look at the ids from the first play that has them.
  const firstPlay =
    db.get<{ id: number | null }>(
      sql`select min(id) as id from stream_history where started_at >= ${boundary}`,
    )?.id ?? 0;
  const keptDays = normalizeStreamSettings(
    db.select().from(streamSettings).where(eq(streamSettings.id, 1)).get()?.config,
  ).historyKeepDays;
  const only = o.server ? sql`and h.instance_id = ${o.server}` : sql``;
  const onlyHourly = o.server ? sql`and instance_id = ${o.server}` : sql``;
  const rows = db.all<MovedRow>(sql`
    with rate as (
      select instance_id, case when sum(kbps_n) > 0 then 1.0 * sum(kbps_sum) / sum(kbps_n) end as kbps
      from stream_hourly where hour >= ${startHour} ${onlyHourly} group by instance_id
    ), minutes as (
      select play_id, sum(kbps) as ks, count(kbps) as nk, sum(state <> 1) as np from stream_samples
      where play_id >= ${firstPlay} group by play_id
    ), play as (
      select h.id, h.instance_id as inst, h.user as account, h.played_ms as ms, h.play_method as method,
        h.source_kbps as src, h.import_id as imp, ${PLACE} as place,
        m.ks as ks, m.nk as nk, m.np as np
      from stream_history h
        left join minutes m on m.play_id = h.id and h.started_at >= ${boundary}
      where h.started_at >= ${since} ${only}
    ), sized as (
      select p.*,
        case when p.nk > 0 then 1.0 * p.ks / p.nk * p.np * ${BYTES_PER_KBPS_MINUTE} end as measured,
        case when coalesce(p.nk, 0) = 0 and p.imp is null then
          case when p.method in ('directPlay', 'directStream') and p.src > 0 then p.src * 125.0 * p.ms / 1000
            when r.kbps is not null then r.kbps * 125.0 * p.ms / 1000 end
        end as estimated
      from play p left join rate r on r.instance_id = p.inst
    )
    select a.viewer_id as viewer, case when a.viewer_id is null then z.account end as account, v.name as name,
      z.place as place, count(*) as plays, coalesce(sum(z.ms), 0) as ms,
      coalesce(sum(z.measured), 0) as measured, coalesce(sum(z.estimated), 0) as estimated,
      coalesce(sum(z.measured is null and z.estimated is null), 0) as unknown,
      coalesce(sum(z.imp is not null and z.ms = 0), 0) as noTime
    from sized z
      left join viewer_accounts a on a.kind = 'media' and a.instance_id = z.inst and a.account = z.account
      left join viewers v on v.id = a.viewer_id
    group by a.viewer_id, case when a.viewer_id is null then z.account end, z.place`);

  const people = new Map<string, MovedPerson>();
  const empty = () => ({
    plays: 0,
    playedMs: 0,
    bytes: 0,
    measuredBytes: 0,
    estimatedBytes: 0,
    unknownPlays: 0,
    noTimePlays: 0,
  });
  const total = empty();
  const where = new Map<string, MovedReport['where'][number]>();
  for (const r of rows) {
    const key = r.viewer !== null ? `v${r.viewer}` : `a${r.account ?? ''}`;
    const p = people.get(key) ?? { viewerId: r.viewer, name: r.name ?? r.account ?? '', ...empty() };
    const w = where.get(r.place) ?? {
      place: r.place,
      plays: 0,
      playedMs: 0,
      bytes: 0,
      estimatedBytes: 0,
      unknownPlays: 0,
    };
    for (const t of [p, total]) {
      t.plays += r.plays;
      t.playedMs += r.ms;
      t.measuredBytes += r.measured;
      t.estimatedBytes += r.estimated;
      t.bytes += r.measured + r.estimated;
      t.unknownPlays += r.unknown;
      t.noTimePlays += r.noTime;
    }
    w.plays += r.plays;
    w.playedMs += r.ms;
    w.bytes += r.measured + r.estimated;
    w.estimatedBytes += r.estimated;
    w.unknownPlays += r.unknown;
    people.set(key, p);
    where.set(r.place, w);
  }
  const found = placesOf(db, since, o.server, d.servers);
  const ranked = [...people.values()]
    .map((p) => ({
      ...p,
      bytes: Math.round(p.bytes),
      measuredBytes: Math.round(p.measuredBytes),
      estimatedBytes: Math.round(p.estimatedBytes),
    }))
    .sort((a, b) => b.bytes - a.bytes || b.playedMs - a.playedMs || a.name.localeCompare(b.name));
  const rest = ranked.slice(MAX_PEOPLE);
  return {
    days: o.days,
    since,
    server: o.server,
    people: ranked.slice(0, MAX_PEOPLE),
    others: {
      people: rest.length,
      bytes: rest.reduce((s, p) => s + p.bytes, 0),
      plays: rest.reduce((s, p) => s + p.plays, 0),
    },
    total: {
      ...total,
      bytes: Math.round(total.bytes),
      measuredBytes: Math.round(total.measuredBytes),
      estimatedBytes: Math.round(total.estimatedBytes),
    },
    where: (['home', 'outside', 'unknown'] as const)
      .map((p) => where.get(p))
      .filter((x): x is MovedReport['where'][number] => !!x)
      .map((x) => ({ ...x, bytes: Math.round(x.bytes), estimatedBytes: Math.round(x.estimatedBytes) })),
    measuredFrom: oldest === null ? null : new Date(oldest * 60_000).toISOString(),
    places: found.places,
    placeSilent: found.silent,
    // Stream history is pruned after this many days (0 keeps all): a longer range is only that long.
    keptDays: keptDays === 0 ? null : keptDays,
  };
}
