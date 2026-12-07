// The detection rules. Each is a pure function of one person's plays and its own settings: it never
// touches a database, a clock or a network. A rule returns findings with the exact sessions that make
// them, and it says what it set aside and why (`held`), so a quiet rule is never a silent one.
import { apartKm, findPairs, type PairPlay } from '../geo/origins.js';
import {
  MAX_EVIDENCE_PLAYS,
  type Caveat,
  type Confidence,
  type Detection,
  type EvidencePlay,
  type Finding,
  type Held,
  type HeldReason,
  type Known,
  type NumberField,
  type RuleDef,
  type SignalPlay,
} from './types.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Half the way round the earth: no two places are further apart, so no gap longer than this at a given speed can matter. */
const EARTH_HALF_KM = 20_040;
/** A place is "usual" for a person with this many plays on this many different days. */
const USUAL_PLAYS = 5;
const USUAL_DAYS = 3;
/** Plays before the current one that travel is compared with. Bounded, so a long history stays linear. */
const LOOK_BACK = 8;
/** Plays that overlap by less than this are one ending as the next starts, not two at once: travel's business. */
const TOUCH_MS = 5 * MIN;
const MAX_ENTRIES = 100;

// ------------------------------------------------------------------ helpers

const record = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
const whole = (raw: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : fallback;
  return Math.min(max, Math.max(min, n));
};
const flag = (raw: unknown, fallback: boolean): boolean => (typeof raw === 'boolean' ? raw : fallback);

const LEVELS: readonly Confidence[] = ['low', 'medium', 'high'];
/** Points make a word: 3 or more is high, 1 or 2 medium, none low; a cap holds it down where the data is thin. */
function confidenceOf(points: number, cap: Confidence = 'high'): Confidence {
  const c: Confidence = points >= 3 ? 'high' : points >= 1 ? 'medium' : 'low';
  return LEVELS.indexOf(c) > LEVELS.indexOf(cap) ? cap : c;
}

const isPlaced = (p: SignalPlay): boolean => p.origin.kind === 'place' && p.spot !== null;
const levelOf = (p: SignalPlay): string => (p.origin.kind === 'place' ? p.origin.level : p.origin.class);

function evidencePlay(p: SignalPlay): EvidencePlay {
  const o = p.origin;
  return {
    id: p.id,
    start: new Date(p.start).toISOString(),
    end: new Date(p.end).toISOString(),
    title: p.title.slice(0, 200),
    subtitle: p.subtitle ? p.subtitle.slice(0, 200) : null,
    server: p.server,
    device: p.deviceName,
    deviceId: p.device,
    asn: p.asn,
    place: o.key,
    level: levelOf(p),
    country: o.kind === 'place' ? o.country : p.country,
    region: o.kind === 'place' ? o.region : null,
    city: o.kind === 'place' ? o.city : null,
    network: p.network,
    radiusKm: p.spot ? Math.round(p.spot.radiusKm) : null,
  };
}

const away = (known: Known, t: number): boolean => known.away.some((w) => t >= w.from && t <= w.until);

const hold = (held: Held, reason: HeldReason, n = 1): void => {
  held[reason] = (held[reason] ?? 0) + n;
};

/**
 * The places that are a person's own: the one with most plays and as many more as the household
 * tolerance says, each with enough plays on enough days to be a habit and not a visit.
 */
export function householdPlaces(plays: readonly SignalPlay[], extra: number): Set<string> {
  const per = new Map<string, { n: number; days: Set<number> }>();
  for (const p of plays) {
    if (!isPlaced(p)) continue;
    const e = per.get(p.origin.key) ?? per.set(p.origin.key, { n: 0, days: new Set() }).get(p.origin.key)!;
    e.n++;
    e.days.add(Math.floor(p.start / DAY));
  }
  return new Set(
    [...per]
      .filter(([, e]) => e.n >= USUAL_PLAYS && e.days.size >= USUAL_DAYS)
      .sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
      .slice(0, 1 + extra)
      .map(([key]) => key),
  );
}

/** Why two places need no signal: both belong to the person (taught) or to the household (usual). */
function pairSet(a: string, b: string, known: Known, home: ReadonlySet<string>): HeldReason | null {
  const mine = (k: string) => known.places.has(k) || home.has(k);
  if (!mine(a) || !mine(b)) return null;
  return home.has(a) && home.has(b) ? 'household' : 'known';
}

const emptyDetection = (held: Held = {}): Detection => ({ findings: [], held });

// ------------------------------------------------------------- impossible travel

export interface ImpossibleTravelSettings {
  enabled: boolean;
  /** Places closer than this (at least) are not travel. */
  minApartKm: number;
  /** Faster than this cannot be a person: a plane is about 900. */
  maxSpeedKmh: number;
  /** A person's own places, besides the first one, that are never "far". */
  extraPlaces: number;
}

const TRAVEL_FIELDS: readonly NumberField[] = [
  { key: 'minApartKm', min: 50, max: 5000, unit: 'km' },
  { key: 'maxSpeedKmh', min: 200, max: 2000, unit: 'kmh' },
  { key: 'extraPlaces', min: 0, max: 3, unit: 'count' },
];

const TRAVEL_DEFAULTS: ImpossibleTravelSettings = {
  enabled: true,
  minApartKm: 500,
  maxSpeedKmh: 900,
  extraPlaces: 1,
};

export const impossibleTravel: RuleDef<ImpossibleTravelSettings> = {
  id: 'impossibleTravel',
  kind: 'event',
  needs: ['places'],
  defaults: TRAVEL_DEFAULTS,
  fields: TRAVEL_FIELDS,
  facts: ['apartKm', 'gapMinutes', 'speedKmh', 'maxSpeedKmh', 'minApartKm'],
  normalize(raw) {
    const r = record(raw);
    const d = TRAVEL_DEFAULTS;
    return {
      enabled: flag(r.enabled, d.enabled),
      minApartKm: whole(r.minApartKm, d.minApartKm, 50, 5000),
      maxSpeedKmh: whole(r.maxSpeedKmh, d.maxSpeedKmh, 200, 2000),
      extraPlaces: whole(r.extraPlaces, d.extraPlaces, 0, 3),
    };
  },
  /**
   * Two plays of one person in places so far apart that nobody could have gone from one to the other in
   * the time between them. The distance is a lower bound (centres less both radii), so the speed is too:
   * the rule never says "far" for places the data cannot tell apart. Plays that overlap are not looked at
   * here (that is `concurrentPlaces`), except an overlap of a few minutes, which is one stream ending as
   * the next starts.
   */
  detect(input, s) {
    const held: Held = {};
    const plays = input.plays.filter(isPlaced).sort((a, b) => a.start - b.start || a.end - b.end);
    const home = householdPlaces(plays, s.extraPlaces);
    const maxGap = Math.ceil((EARTH_HALF_KM / s.maxSpeedKmh) * HOUR) + MIN;
    interface Best {
      prev: SignalPlay;
      cur: SignalPlay;
      apart: number;
      gap: number;
      speed: number;
    }
    const found = new Map<string, { first: number; last: number; count: number; best: Best }>();
    for (let i = 1; i < plays.length; i++) {
      const cur = plays[i]!;
      for (let j = i - 1, seen = 0; j >= 0 && seen < LOOK_BACK; j--, seen++) {
        const prev = plays[j]!;
        if (prev.origin.key === cur.origin.key) continue;
        const gap = cur.start - prev.end;
        if (gap > maxGap || -gap >= TOUCH_MS) continue;
        const apart = apartKm(prev.spot!, cur.spot!);
        if (apart < s.minApartKm) continue;
        // A gap under a minute is a minute: two streams that "touch" are not infinitely fast.
        const speed = apart / (Math.max(gap, MIN) / HOUR);
        if (speed <= s.maxSpeedKmh) continue;
        if (away(input.known, cur.start) || away(input.known, prev.end)) {
          hold(held, 'away');
          continue;
        }
        const [a, b] = prev.origin.key < cur.origin.key ? [prev, cur] : [cur, prev];
        const why = pairSet(a.origin.key, b.origin.key, input.known, home);
        if (why) {
          hold(held, why);
          continue;
        }
        const key = `${a.origin.key} ~ ${b.origin.key}`;
        const had = found.get(key);
        const best: Best = { prev, cur, apart, gap, speed };
        if (!had) found.set(key, { first: prev.start, last: cur.start, count: 1, best });
        else {
          had.count++;
          had.first = Math.min(had.first, prev.start);
          had.last = Math.max(had.last, cur.start);
          if (speed > had.best.speed) had.best = best;
        }
      }
    }
    const findings: Finding[] = [];
    for (const [key, f] of found) {
      const { prev, cur, apart, gap, speed } = f.best;
      const ratio = speed / s.maxSpeedKmh;
      const country = levelOf(prev) === 'country' || levelOf(cur) === 'country';
      const points =
        (ratio >= 1.5 ? 1 : 0) +
        (ratio >= 3 ? 1 : 0) +
        (levelOf(prev) === 'city' && levelOf(cur) === 'city' ? 1 : 0) +
        (f.count >= 3 ? 1 : 0);
      const caveats: Caveat[] = ['lowerBound'];
      if (country) caveats.push('countryOnly');
      findings.push({
        rule: 'impossibleTravel',
        key,
        firstAt: f.first,
        lastAt: f.last,
        count: f.count,
        confidence: confidenceOf(points, country ? 'medium' : 'high'),
        score: Math.round(speed),
        evidence: {
          plays: [prev, cur].map(evidencePlay),
          facts: {
            apartKm: Math.round(apart),
            gapMinutes: Math.round(Math.max(gap, 0) / MIN),
            speedKmh: Math.round(speed),
            maxSpeedKmh: s.maxSpeedKmh,
            minApartKm: s.minApartKm,
          },
          caveats,
        },
      });
    }
    return { findings, held };
  },
};

// ---------------------------------------------------------- concurrent places

export interface ConcurrentPlacesSettings {
  enabled: boolean;
  /** Places closer than this (at least) are one neighbourhood. */
  minApartKm: number;
  /** An overlap shorter than this is one stream ending as the next starts. */
  minOverlapMinutes: number;
  extraPlaces: number;
}

const PLACES_DEFAULTS: ConcurrentPlacesSettings = {
  enabled: true,
  minApartKm: 100,
  minOverlapMinutes: 5,
  extraPlaces: 1,
};

export const concurrentPlaces: RuleDef<ConcurrentPlacesSettings> = {
  id: 'concurrentPlaces',
  kind: 'event',
  needs: ['places'],
  defaults: PLACES_DEFAULTS,
  fields: [
    { key: 'minApartKm', min: 10, max: 5000, unit: 'km' },
    { key: 'minOverlapMinutes', min: 1, max: 120, unit: 'minutes' },
    { key: 'extraPlaces', min: 0, max: 3, unit: 'count' },
  ],
  facts: ['apartKm', 'overlapMinutes', 'overlaps', 'minApartKm', 'minOverlapMinutes'],
  normalize(raw) {
    const r = record(raw);
    const d = PLACES_DEFAULTS;
    return {
      enabled: flag(r.enabled, d.enabled),
      minApartKm: whole(r.minApartKm, d.minApartKm, 10, 5000),
      minOverlapMinutes: whole(r.minOverlapMinutes, d.minOverlapMinutes, 1, 120),
      extraPlaces: whole(r.extraPlaces, d.extraPlaces, 0, 3),
    };
  },
  /**
   * Two streams of one person open at the same time in two places. Reuses the origin map's pair finder
   * (with its work budget), so the pairs here are the pairs "to look at" there, seen with this rule's
   * own distance and overlap. One finding per pair of places; it shows the overlap that lasted longest.
   */
  detect(input, s) {
    const held: Held = {};
    const placed = input.plays.filter(isPlaced);
    const byId = new Map(placed.map((p) => [p.id, p]));
    const find = (list: SignalPlay[]) =>
      findPairs(
        list.map((p): PairPlay => ({
          person: 0,
          id: p.id,
          start: p.start,
          end: p.end,
          key: p.origin.key,
          spot: p.spot!,
        })),
        { minApartKm: s.minApartKm, minOverlapMs: s.minOverlapMinutes * MIN, maxPairs: 50 },
      );
    // Holiday mode sets aside the plays inside it; what that hid is counted by comparing with the whole.
    const kept = placed.filter((p) => !away(input.known, p.start) && !away(input.known, p.end));
    const result = find(kept);
    if (kept.length < placed.length) hold(held, 'away', Math.max(0, find(placed).total - result.total));
    const home = householdPlaces(placed, s.extraPlaces);
    const findings: Finding[] = [];
    for (const pair of result.pairs) {
      const why = pairSet(pair.a, pair.b, input.known, home);
      if (why) {
        hold(held, why);
        continue;
      }
      const [x, y] = (pair.ids ?? []).map((id) => byId.get(id));
      if (!x || !y) continue;
      const overlapMin = Math.round(pair.overlapMs / MIN);
      const country = levelOf(x) === 'country' || levelOf(y) === 'country';
      const points =
        (overlapMin >= 20 ? 1 : 0) +
        (pair.apartKm >= 500 ? 1 : 0) +
        (levelOf(x) === 'city' && levelOf(y) === 'city' ? 1 : 0) +
        (pair.overlaps >= 3 ? 1 : 0);
      const caveats: Caveat[] = ['lowerBound'];
      if (country) caveats.push('countryOnly');
      findings.push({
        rule: 'concurrentPlaces',
        key: `${pair.a} ~ ${pair.b}`,
        firstAt: pair.firstAt,
        lastAt: pair.lastAt,
        count: pair.overlaps,
        confidence: confidenceOf(points, country ? 'medium' : 'high'),
        score: pair.overlapMs / MIN,
        evidence: {
          plays: [x, y].sort((p, q) => p.start - q.start).map(evidencePlay),
          facts: {
            apartKm: pair.apartKm,
            overlapMinutes: overlapMin,
            overlaps: pair.overlaps,
            minApartKm: s.minApartKm,
            minOverlapMinutes: s.minOverlapMinutes,
          },
          caveats,
        },
      });
    }
    return { findings, held };
  },
};

// ------------------------------------------------------------ concurrent streams

export interface ConcurrentStreamsSettings {
  enabled: boolean;
  /** More streams than this at once is a signal. */
  limit: number;
  /** ...for at least this long, so a stream restarting on one player does not count. */
  minMinutes: number;
}

const STREAMS_DEFAULTS: ConcurrentStreamsSettings = { enabled: true, limit: 3, minMinutes: 5 };

export const concurrentStreams: RuleDef<ConcurrentStreamsSettings> = {
  id: 'concurrentStreams',
  kind: 'event',
  needs: [],
  defaults: STREAMS_DEFAULTS,
  fields: [
    { key: 'limit', min: 1, max: 20, unit: 'count' },
    { key: 'minMinutes', min: 1, max: 120, unit: 'minutes' },
  ],
  facts: ['peak', 'limit', 'minutes', 'spans', 'places'],
  normalize(raw) {
    const r = record(raw);
    const d = STREAMS_DEFAULTS;
    return {
      enabled: flag(r.enabled, d.enabled),
      limit: whole(r.limit, d.limit, 1, 20),
      minMinutes: whole(r.minMinutes, d.minMinutes, 1, 120),
    };
  },
  /**
   * More streams at once than the person is allowed (their own limit when one was taught), for long
   * enough to count. Plays of one device that overlap are one stream (a player that opens a new session
   * before the old one closes). A stream counts for as long as it was played, not as long as it stayed open.
   */
  detect(input, s) {
    const limit = input.known.limits.concurrentStreams ?? s.limit;
    interface Stream {
      start: number;
      end: number;
      play: SignalPlay;
    }
    const streams: Stream[] = [];
    const perDevice = new Map<number, SignalPlay[]>();
    for (const p of input.plays) {
      if (p.end <= p.start) continue;
      if (p.device === null) streams.push({ start: p.start, end: p.end, play: p });
      else (perDevice.get(p.device) ?? perDevice.set(p.device, []).get(p.device)!).push(p);
    }
    for (const list of perDevice.values()) {
      list.sort((a, b) => a.start - b.start);
      let cur: Stream | null = null;
      for (const p of list) {
        if (cur && p.start < cur.end) {
          cur.end = Math.max(cur.end, p.end);
          if (p.end - p.start > cur.play.end - cur.play.start) cur.play = p;
        } else {
          cur = { start: p.start, end: p.end, play: p };
          streams.push(cur);
        }
      }
    }
    const events: Array<{ t: number; d: 1 | -1; i: number }> = [];
    streams.forEach((st, i) => {
      events.push({ t: st.start, d: 1, i }, { t: st.end, d: -1, i });
    });
    // An end before a start at the same instant: two streams that touch are not two at once.
    events.sort((a, b) => a.t - b.t || a.d - b.d);
    const active = new Set<number>();
    interface Span {
      from: number;
      to: number;
      peak: number;
      at: number[];
    }
    const spans: Span[] = [];
    let open: Span | null = null;
    for (const e of events) {
      if (e.d === 1) active.add(e.i);
      else active.delete(e.i);
      if (active.size > limit) {
        if (!open) open = { from: e.t, to: e.t, peak: active.size, at: [...active] };
        else if (active.size > open.peak) {
          open.peak = active.size;
          open.at = [...active];
        }
      } else if (open) {
        open.to = e.t;
        spans.push(open);
        open = null;
      }
    }
    const long = spans.filter((sp) => sp.to - sp.from >= s.minMinutes * MIN);
    if (long.length === 0) return emptyDetection();
    const best = long.reduce((a, b) =>
      b.peak > a.peak || (b.peak === a.peak && b.to - b.from > a.to - a.from) ? b : a,
    );
    const shown = best.at
      .map((i) => streams[i]!.play)
      .sort((a, b) => a.start - b.start)
      .slice(0, MAX_EVIDENCE_PLAYS);
    const places = new Set(shown.filter(isPlaced).map((p) => p.origin.key));
    // The same count on other devices is another pattern, so deciding about one never hides the next.
    const devices = [...new Set(best.at.map((i) => streams[i]!.play.device ?? 0))].sort((a, b) => a - b);
    return {
      held: {},
      findings: [
        {
          rule: 'concurrentStreams',
          key: `p${best.peak}:${devices.slice(0, 6).join(',')}`,
          firstAt: long[0]!.from,
          lastAt: long[long.length - 1]!.to,
          count: long.length,
          // Two places among them is a stronger reason to look than five players in one living room.
          confidence: places.size >= 2 ? 'high' : places.size === 1 ? 'low' : 'medium',
          score: best.peak * 1000 + Math.round((best.to - best.from) / MIN),
          evidence: {
            plays: shown.map(evidencePlay),
            facts: {
              peak: best.peak,
              limit,
              minutes: Math.round((best.to - best.from) / MIN),
              spans: long.length,
              places: places.size,
            },
            caveats: ['pausedNotCounted'],
          },
        },
      ],
    };
  },
};

// ------------------------------------------------------------------ device churn

export interface DeviceChurnSettings {
  enabled: boolean;
  /** How far back "new" reaches. */
  windowDays: number;
  /** This many devices the person had never used before, in the window, is a signal. */
  newDevices: number;
}

const CHURN_DEFAULTS: DeviceChurnSettings = { enabled: true, windowDays: 7, newDevices: 4 };

export const deviceChurn: RuleDef<DeviceChurnSettings> = {
  id: 'deviceChurn',
  kind: 'event',
  needs: [],
  defaults: CHURN_DEFAULTS,
  fields: [
    { key: 'windowDays', min: 1, max: 60, unit: 'days' },
    { key: 'newDevices', min: 2, max: 30, unit: 'count' },
  ],
  facts: ['newDevices', 'threshold', 'windowDays', 'places'],
  needDays: (s) => s.windowDays,
  slides: true,
  normalize(raw) {
    const r = record(raw);
    const d = CHURN_DEFAULTS;
    return {
      enabled: flag(r.enabled, d.enabled),
      windowDays: whole(r.windowDays, d.windowDays, 1, 60),
      newDevices: whole(r.newDevices, d.newDevices, 2, 30),
    };
  },
  /**
   * Many devices the person had never used before, in a short time. A new account is given a warm-up
   * period (it has no old devices to be new against), a device the admin said is theirs does not count,
   * and a device whose first use is not known is not counted as new: unknown is not new.
   */
  detect(input, s) {
    const held: Held = {};
    if (input.firstPlayAt !== null && input.now - input.firstPlayAt < input.warmupDays * DAY) {
      hold(held, 'warmup');
      return emptyDetection(held);
    }
    const limit = input.known.limits.deviceChurn ?? s.newDevices;
    const from = input.now - s.windowDays * DAY;
    const fresh = new Map<number, { first: number; play: SignalPlay }>();
    for (const p of input.plays) {
      if (p.device === null || p.start < from) continue;
      const first = input.deviceFirstUse.get(p.device);
      if (first === undefined || first < from) continue;
      if (input.known.devices.has(p.device)) {
        hold(held, 'known');
        continue;
      }
      const had = fresh.get(p.device);
      if (!had || p.start < had.play.start) fresh.set(p.device, { first, play: p });
    }
    if (fresh.size < limit) return emptyDetection(held);
    const list = [...fresh].sort((a, b) => a[1].first - b[1].first || a[0] - b[0]);
    const places = new Set(
      list
        .map(([, f]) => f.play)
        .filter(isPlaced)
        .map((p) => p.origin.key),
    );
    return {
      held,
      findings: [
        {
          rule: 'deviceChurn',
          // One pattern per person: the oldest device in the window changes as the window moves, so it cannot name it.
          key: 'churn',
          firstAt: list[0]![1].first,
          lastAt: list[list.length - 1]![1].first,
          count: fresh.size,
          // A new television and a new phone in one week is a Saturday; only a long run in several places is more than that.
          confidence: confidenceOf((fresh.size >= limit * 2 ? 1 : 0) + (places.size >= 2 ? 1 : 0), 'medium'),
          score: fresh.size,
          evidence: {
            plays: list.slice(0, MAX_EVIDENCE_PLAYS).map(([, f]) => evidencePlay(f.play)),
            facts: {
              newDevices: fresh.size,
              threshold: limit,
              windowDays: s.windowDays,
              places: places.size,
            },
            caveats: [],
          },
        },
      ],
    };
  },
};

// -------------------------------------------------------------------- geography

export interface GeographySettings {
  enabled: boolean;
  /** Plays from a network that rents out servers (where a VPN or a reseller sits). */
  flagHosting: boolean;
  /** `DE`, `DE:Bavaria` or `AS64496`. A play that matches one is a signal. */
  deny: string[];
  /** When not empty, a play from a country that matches none of these is a signal. */
  allow: string[];
}

type Entry =
  | { kind: 'asn'; asn: number }
  | { kind: 'country'; cc: string }
  | { kind: 'region'; cc: string; region: string };

const isLetter = (c: string) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
const isDigits = (s: string) => s.length > 0 && s.length <= 10 && [...s].every((c) => c >= '0' && c <= '9');

/** `DE`, `DE:Bavaria`, `AS64496`: read by position, never by a pattern that could backtrack on what a person typed. */
export function parseEntry(raw: unknown): Entry | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.length < 2 || s.length > 120) return null;
  const head = s.slice(0, 2);
  if (head.toUpperCase() === 'AS' && s.length > 2 && isDigits(s.slice(2))) {
    const asn = Number(s.slice(2));
    return asn > 0 && asn <= 4_294_967_295 ? { kind: 'asn', asn } : null;
  }
  if (!isLetter(head[0]!) || !isLetter(head[1]!)) return null;
  const cc = head.toUpperCase();
  if (s.length === 2) return { kind: 'country', cc };
  if (s[2] !== ':') return null;
  const region = s.slice(3).trim();
  return region ? { kind: 'region', cc, region } : null;
}

const entryText = (e: Entry): string =>
  e.kind === 'asn' ? `AS${e.asn}` : e.kind === 'country' ? e.cc : `${e.cc}:${e.region}`;

function entries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const v of raw) {
    const e = parseEntry(v);
    if (e) out.add(entryText(e));
    if (out.size >= MAX_ENTRIES) break;
  }
  return [...out];
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

function matches(e: Entry, p: SignalPlay): boolean {
  if (e.kind === 'asn') return p.asn === e.asn;
  if (p.country !== e.cc) return false;
  return e.kind === 'country' || (p.region !== null && fold(p.region) === fold(e.region));
}

const LOCAL = new Set(['private', 'loopback', 'cgnat']);

const GEO_DEFAULTS: GeographySettings = { enabled: false, flagHosting: true, deny: [], allow: [] };

export const geography: RuleDef<GeographySettings> = {
  id: 'geography',
  kind: 'event',
  needs: ['places'],
  // Hosting networks and an AS number in a list both come from the network database.
  needsFor: (s) =>
    s.flagHosting || [...s.deny, ...s.allow].some((e) => parseEntry(e)?.kind === 'asn')
      ? ['places', 'networks']
      : ['places'],
  defaults: GEO_DEFAULTS,
  fields: [],
  facts: ['reason', 'subject', 'plays', 'days', 'country', 'asn', 'network'],
  normalize(raw) {
    const r = record(raw);
    const d = GEO_DEFAULTS;
    return {
      enabled: flag(r.enabled, d.enabled),
      flagHosting: flag(r.flagHosting, d.flagHosting),
      deny: entries(r.deny),
      allow: entries(r.allow),
    };
  },
  /**
   * Plays that break the admin's lists (a country, region or network denied; a country outside the
   * allowed ones) or that came from a hosting network. A play whose place is not known is never
   * "outside": unknown stays unknown. One finding per reason and place or network, not per play.
   */
  detect(input, s) {
    const held: Held = {};
    const deny = s.deny.map(parseEntry).filter((e): e is Entry => e !== null);
    const allow = s.allow.map(parseEntry).filter((e): e is Entry => e !== null);
    interface Group {
      reason: 'deny' | 'allow' | 'hosting';
      subject: string;
      plays: SignalPlay[];
    }
    const groups = new Map<string, Group>();
    for (const p of input.plays) {
      if (p.geoKind !== null && LOCAL.has(p.geoKind)) continue;
      if (p.country === null && p.asn === null) continue;
      let reason: Group['reason'] | null = null;
      let subject = '';
      const denied = deny.find((e) => matches(e, p));
      if (denied) {
        reason = 'deny';
        subject = entryText(denied);
      } else if (allow.length > 0 && p.country !== null && !allow.some((e) => matches(e, p))) {
        reason = 'allow';
        subject = p.country;
      } else if (s.flagHosting && p.hosting) {
        reason = 'hosting';
        subject = p.asn !== null ? `AS${p.asn}` : (p.network ?? '?');
      }
      if (!reason) continue;
      if (away(input.known, p.start)) {
        hold(held, 'away');
        continue;
      }
      if (
        (p.country !== null && input.known.countries.has(p.country)) ||
        (p.asn !== null && input.known.networks.has(p.asn))
      ) {
        hold(held, 'known');
        continue;
      }
      const key = `${reason}:${subject}`;
      (groups.get(key) ?? groups.set(key, { reason, subject, plays: [] }).get(key)!).plays.push(p);
    }
    const findings: Finding[] = [];
    for (const [key, g] of groups) {
      g.plays.sort((a, b) => a.start - b.start);
      const days = new Set(g.plays.map((p) => Math.floor(p.start / DAY))).size;
      const n = g.plays.length;
      const last = g.plays[n - 1]!;
      // A hosting network is where a VPN also sits: it is never more than "medium", whatever the count.
      const points = (n >= 2 ? 1 : 0) + (n >= 5 && days >= 3 ? 2 : 0);
      findings.push({
        rule: 'geography',
        key,
        firstAt: g.plays[0]!.start,
        lastAt: last.start,
        count: n,
        confidence: confidenceOf(points, g.reason === 'hosting' ? 'medium' : 'high'),
        score: n,
        evidence: {
          plays: g.plays.slice(-MAX_EVIDENCE_PLAYS).map(evidencePlay),
          facts: {
            reason: g.reason,
            subject: g.subject,
            plays: n,
            days,
            country: last.country,
            asn: last.asn,
            network: last.network,
          },
          caveats: g.reason === 'hosting' ? ['vpnPossible'] : [],
        },
      });
    }
    return { findings, held };
  },
};

// -------------------------------------------------------------------- dormancy

export interface DormancySettings {
  enabled: boolean;
  /** No play for this many days. */
  days: number;
}

const DORMANT_DEFAULTS: DormancySettings = { enabled: false, days: 120 };

export const dormancy: RuleDef<DormancySettings> = {
  id: 'dormancy',
  kind: 'state',
  needs: [],
  defaults: DORMANT_DEFAULTS,
  fields: [{ key: 'days', min: 14, max: 730, unit: 'days' }],
  facts: ['lastPlayAt', 'daysSince', 'threshold', 'keepDays'],
  normalize(raw) {
    const r = record(raw);
    const d = DORMANT_DEFAULTS;
    return { enabled: flag(r.enabled, d.enabled), days: whole(r.days, d.days, 14, 730) };
  },
  /**
   * An account that has not played for a long time: for cleanup, not for abuse. It can only judge as far
   * back as plays are kept: with a shorter record it says so (`cannotJudge`) and raises nothing, because
   * "no play in the record" is not "no play in 120 days".
   */
  detect(input, s) {
    // An account with no play in the record at all may have never played or played before the record began: said, not guessed.
    if (input.lastPlayAt === null) return emptyDetection({ neverPlayed: 1 });
    if (input.keepDays > 0 && input.keepDays < s.days) return emptyDetection({ cannotJudge: 1 });
    const since = input.now - input.lastPlayAt;
    if (since < s.days * DAY) return emptyDetection();
    return {
      held: {},
      findings: [
        {
          rule: 'dormancy',
          key: 'dormant',
          firstAt: input.lastPlayAt,
          lastAt: input.now,
          count: 1,
          confidence: 'high',
          score: Math.floor(since / DAY),
          evidence: {
            plays: [],
            facts: {
              lastPlayAt: new Date(input.lastPlayAt).toISOString(),
              daysSince: Math.floor(since / DAY),
              threshold: s.days,
              keepDays: input.keepDays,
            },
            caveats: [],
          },
        },
      ],
    };
  },
};
