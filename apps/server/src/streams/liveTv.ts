// Watching › Live TV: which channels are watched, when, and whether the tuners are enough. A tuner serves one
// channel to everyone watching it, so what asks for tuners is the number of different channels at once, not the
// number of viewers (see `streamLiveHourly`). What a server says about its tuners is read on demand and can be
// "not said": then the page shows the demand and does not judge it.
//
// Reading cost (decision 0024): one read of the live plays of the range (newest first, at most MAX_PLAYS rows) by
// the index on kind and start time; the hourly roll-up of live TV through its hour index (about 8 800 rows a year
// for a server that is always watched, far fewer in practice); the live samples of the hours not folded yet,
// starting from the live plays. Never a person's name: viewers are only counted.
import type { LiveTvInfo } from '@wardarr/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { liveFold } from './history.js';
import {
  addToRhythm,
  emptyRhythm,
  rangeStartMs,
  recordedFrom,
  roundRhythm,
  Spellings,
  type Rhythm,
} from './rhythm.js';

export const LIVE_RANGES = [7, 30, 90, 365] as const;
/** More live plays than this in a range are cut (the newest kept) and the answer says so. */
export const MAX_PLAYS = 20_000;
/** Channels listed; the rest is one line. */
export const MAX_CHANNELS = 12;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export interface LiveServer {
  id: string;
  name: string;
}

/** What a server says about its tuners: a count, or why there is none. */
export type TunerState =
  { state: 'known'; count: number; atLeast: boolean } | { state: 'unknown' } | { state: 'unreachable' };

export interface ChannelRow {
  /** The name as the server gives it; null for plays whose server did not name the channel. */
  name: string | null;
  plays: number;
  playedMs: number;
  /** Accounts that watched it. */
  viewers: number;
}

export interface DayRow {
  /** UTC start of the viewer's day. */
  day: string;
  /** Most different channels at once in any minute of the day; null where nothing was recorded. */
  channels: number | null;
  /** Most streams at once (viewers); null where nothing was recorded. */
  streams: number | null;
  /** A stream with no channel name counted as a channel of its own that day: the number is a ceiling. */
  atMost: boolean;
}

export interface LiveTvReport {
  days: number;
  recordedFrom: string | null;
  /** First live play ever recorded: older ones were stored as other video and cannot be told apart. */
  liveFrom: string | null;
  plays: number;
  playedMs: number;
  viewers: number;
  truncated: boolean;
  coveredFrom: string | null;
  /** Servers that were watched (or said they have tuners), most watched first. */
  servers: Array<{ id: string; name: string; playedMs: number; tuners: TunerState }>;
  /** The server the tuner chart is about. */
  server: string | null;
  channels: ChannelRow[];
  /** Channels beyond the list, and plays whose channel is not named. */
  more: { channels: number; plays: number; playedMs: number };
  unnamedPlays: number;
  rhythm: Rhythm;
  perDay: DayRow[];
  /** The busiest minute of the range for the chosen server. */
  peak: { channels: number; streams: number; at: string; atMost: boolean } | null;
  /** Days on which every tuner was in use; null when the server does not say how many it has (never zero then). */
  daysAtLimit: number | null;
}

export interface LiveDeps {
  db: Db;
  now: Date;
  /** The media servers, for names. */
  servers: LiveServer[];
  /** What a server says about its tuners; may throw. */
  tuners: (id: string) => Promise<LiveTvInfo>;
}

interface PlayRow {
  inst: string;
  user: string;
  channel: string | null;
  at: string;
  played: number;
}

/** Tuner state of one server, from what it said: a count of zero or none is "not said". */
export async function tunerState(deps: LiveDeps['tuners'], id: string): Promise<TunerState> {
  try {
    const info = await Promise.race([
      deps(id),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 4_000).unref()),
    ]);
    return info.tuners !== null && info.tuners > 0
      ? { state: 'known', count: info.tuners, atLeast: info.atLeast }
      : { state: 'unknown' };
  } catch {
    return { state: 'unreachable' };
  }
}

export async function liveTvReport(
  d: LiveDeps,
  o: { days: number; tz: number; server: string | null },
): Promise<LiveTvReport> {
  const { db } = d;
  const now = d.now.getTime();
  const start = rangeStartMs(now, o.days, o.tz);
  const since = new Date(start).toISOString();
  const rows = db.all<PlayRow>(sql`
    select h.instance_id as inst, h.user as user, h.channel as channel, h.started_at as at, h.played_ms as played
    from stream_history h
    where h.media_type = 'live' and h.started_at >= ${since}
    order by h.started_at desc limit ${MAX_PLAYS + 1}
  `);
  const truncated = rows.length > MAX_PLAYS;
  if (truncated) rows.length = MAX_PLAYS;

  const rhythm = emptyRhythm();
  const viewers = new Set<string>();
  const byChannel = new Map<string, { names: Spellings; plays: number; ms: number; who: Set<string> }>();
  const perServer = new Map<string, number>();
  let playedMs = 0;
  let unnamedPlays = 0;
  for (const r of rows) {
    playedMs += r.played;
    viewers.add(`${r.inst}\u0000${r.user}`);
    perServer.set(r.inst, (perServer.get(r.inst) ?? 0) + r.played);
    addToRhythm(rhythm, Date.parse(r.at), r.played, o.tz);
    const name = r.channel?.trim();
    if (!name) {
      unnamedPlays++;
      continue;
    }
    const k = name.toLowerCase();
    const c = byChannel.get(k) ?? { names: new Spellings(), plays: 0, ms: 0, who: new Set<string>() };
    c.names.add(name);
    c.plays++;
    c.ms += r.played;
    c.who.add(`${r.inst}\u0000${r.user}`);
    byChannel.set(k, c);
  }
  const ranked = [...byChannel.values()]
    .map((c) => ({ ...c, name: c.names.best() }))
    .sort((a, b) => b.ms - a.ms || b.plays - a.plays || a.name.localeCompare(b.name));
  const listed = ranked.slice(0, MAX_CHANNELS);
  const rest = ranked.slice(MAX_CHANNELS);

  // Servers: the ones that were watched, most first; each says what it knows of its tuners.
  const named = new Map(d.servers.map((s) => [s.id, s.name]));
  const order = [...perServer.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const server = o.server ?? order[0] ?? null;
  const ids = server && !order.includes(server) ? [...order, server] : order;
  const states = await Promise.all(ids.map((id) => tunerState(d.tuners, id)));
  const servers = ids.map((id, i) => ({
    id,
    name: named.get(id) ?? id,
    playedMs: perServer.get(id) ?? 0,
    tuners: states[i]!,
  }));
  const tuners = servers.find((s) => s.id === server)?.tuners ?? ({ state: 'unknown' } as TunerState);

  // Days of the range with the most channels at once, for the chosen server.
  const n = o.days;
  const startHour = Math.floor(start / HOUR_MS);
  const nowHour = Math.floor(now / HOUR_MS);
  const perDay: DayRow[] = Array.from({ length: n }, (_, i) => ({
    day: new Date(start + i * DAY_MS).toISOString(),
    channels: null,
    streams: null,
    atMost: false,
  }));
  let peak: LiveTvReport['peak'] = null;
  /** Per day: the most channels in an hour where every stream named its channel. */
  const sure: Array<number | undefined> = [];
  if (server) {
    const rolled = db.all<{ hour: number; streams: number; channels: number; unnamed: number }>(sql`
      select hour, peak_streams as streams, peak_channels as channels, unnamed
      from stream_live_hourly where instance_id = ${server} and hour >= ${startHour}`);
    const lastFolded =
      db.get<{ h: number | null }>(
        sql`select max(hour) as h from stream_live_hourly where instance_id = ${server}`,
      )?.h ?? null;
    const tailFrom = Math.max(startHour, (lastFolded ?? startHour - 1) + 1);
    const tail = db.all<{ hour: number; streams: number; channels: number; unnamed: number }>(sql`
      select hour, peak_streams as streams, peak_channels as channels, unnamed from (${liveFold(
        sql`s.minute >= ${tailFrom * 60} and h.instance_id = ${server}`,
      )})`);
    // Wardarr was looking in an hour when it saw any stream of this server: a day with such an hour and no live
    // stream is a day with no channel in use (zero); a day with none is a gap (unknown).
    const seen = new Set<number>(
      db
        .all<{ hour: number }>(
          sql`select hour from stream_hourly where instance_id = ${server} and hour >= ${startHour}`,
        )
        .map((r) => r.hour),
    );
    for (const r of db.all<{ hour: number }>(sql`
      select distinct cast(strftime('%s', started_at) as integer) / 3600 as hour from stream_history
      where instance_id = ${server} and started_at >= ${since} and import_id is null`))
      seen.add(r.hour);
    const dayOf = (hour: number) => Math.floor((hour * HOUR_MS + HOUR_MS / 2 - start) / DAY_MS);
    for (const h of seen) {
      const day = perDay[dayOf(h)];
      if (day && h <= nowHour) {
        day.channels ??= 0;
        day.streams ??= 0;
      }
    }
    for (const r of [...rolled, ...tail]) {
      const i = dayOf(r.hour);
      const day = perDay[i];
      if (!day) continue;
      day.channels = Math.max(day.channels ?? 0, r.channels);
      day.streams = Math.max(day.streams ?? 0, r.streams);
      // An hour with an unnamed stream only gives a ceiling; one with every channel named is exact.
      if (!r.unnamed) sure[i] = Math.max(sure[i] ?? 0, r.channels);
      // The busiest hour; on a tie the exact one wins over a ceiling, then the one with more streams.
      const exact = !r.unnamed;
      if (
        !peak ||
        r.channels > peak.channels ||
        (r.channels === peak.channels &&
          (exact && peak.atMost ? true : exact === !peak.atMost && r.streams > peak.streams))
      )
        peak = {
          channels: r.channels,
          streams: r.streams,
          at: new Date(r.hour * HOUR_MS).toISOString(),
          atMost: !exact,
        };
    }
    // A day is a ceiling only where its busiest hour is: a later exact hour that reaches as many settles it.
    perDay.forEach((day, i) => {
      day.atMost = day.channels !== null && day.channels > (sure[i] ?? 0);
    });
  }
  // "Every tuner in use" is only said against a number the server gave in full: a floor proves nothing, and an
  // hour with an unnamed stream proves nothing either. A day counts when some hour with every channel named did.
  const daysAtLimit =
    tuners.state === 'known' && !tuners.atLeast
      ? sure.filter((c) => c !== undefined && c >= tuners.count).length
      : null;
  const liveFrom =
    db.get<{ m: string | null }>(
      sql`select min(started_at) as m from stream_history where media_type = 'live'`,
    )?.m ?? null;
  return {
    days: o.days,
    recordedFrom: recordedFrom(db),
    liveFrom,
    plays: rows.length,
    playedMs,
    viewers: viewers.size,
    truncated,
    coveredFrom: truncated ? (rows[rows.length - 1]?.at ?? null) : null,
    servers,
    server,
    channels: listed.map((c) => ({ name: c.name, plays: c.plays, playedMs: c.ms, viewers: c.who.size })),
    more: {
      channels: rest.length,
      plays: rest.reduce((s, c) => s + c.plays, 0),
      playedMs: rest.reduce((s, c) => s + c.ms, 0),
    },
    unnamedPlays,
    rhythm: roundRhythm(rhythm),
    perDay,
    peak,
    daysAtLimit,
  };
}
