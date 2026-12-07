// Watching › Music: what people listen to, shaped for music. A track is a play of a few minutes and a session is
// many of them in a row, so the page counts listening time and listening sessions rather than plays: when the
// week is musical, how long a sitting lasts, how much is new, and which artists, albums and tracks carry it.
//
// Reading cost (decision 0024): one read of the music plays of the range (newest first, at most MAX_PLAYS rows) by
// the index on kind and start time, each with its item (primary key) and one lookup by item for "heard before"
// (index on item). Everything else is arithmetic on those rows. A person's name never leaves this file: it is only
// used to tell sessions and listeners apart.
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  addToRhythm,
  emptyRhythm,
  rangeStartMs,
  recordedFrom,
  roundRhythm,
  Spellings,
  type Rhythm,
} from './rhythm.js';

export const MUSIC_RANGES = [7, 30, 90, 365] as const;

/** More music plays than this in a range are cut (the newest kept) and the answer says so. */
export const MAX_PLAYS = 50_000;
/** Music from one person with no break longer than this is one listening session. */
export const SESSION_GAP_MS = 30 * 60_000;
/** Edges of the session length classes, in minutes of music played: under 10, 10-30, 30-60, 60-120, over 120. */
export const LENGTH_EDGES = [10, 30, 60, 120] as const;
/**
 * Whether a play is new or familiar is only said from this many days after Wardarr first saw music: before that,
 * everything looks new because nothing is remembered.
 */
export const LEARN_DAYS = 14;
const TOP = 8;
const DAY_MS = 86_400_000;

export interface TopEntry {
  name: string;
  /** Artist of an album or a track; null for an artist, and where the server did not name one. */
  artist: string | null;
  album: string | null;
  plays: number;
  playedMs: number;
  /** Different tracks and albums behind the entry (artists), or tracks (albums). */
  tracks: number;
  albums: number;
}

export interface MusicReport {
  days: number;
  /** The first play of any kind Wardarr has: time before it is not quiet, it is unknown. */
  recordedFrom: string | null;
  plays: number;
  playedMs: number;
  /** Imported plays with no play time: counted as plays, left out of minutes, sessions and the week. */
  noTimePlays: number;
  listeners: number;
  sessions: number;
  /** The range had more plays than were read; `coveredFrom` is the start of the oldest one read. */
  truncated: boolean;
  coveredFrom: string | null;
  /** Minutes of music by weekday (Monday first) and hour of the viewer's day. */
  rhythm: Rhythm;
  lengths: {
    edges: readonly number[];
    counts: number[];
    medianMinutes: number | null;
    medianTracks: number | null;
  };
  /** Plays of a track the listener had not played before, had played before, and those that cannot be told. */
  discovery: { fresh: number; again: number; unjudged: number; judgedFrom: string | null };
  artists: TopEntry[];
  albums: TopEntry[];
  tracks: TopEntry[];
  distinct: { artists: number; albums: number; tracks: number };
  /** Plays whose artist the server did not name: counted in every total, in no ranking. */
  unnamed: number;
}

interface Row {
  inst: string;
  user: string;
  at: string;
  last: string;
  played: number;
  item: number | null;
  title: string;
  artist: string | null;
  album: string | null;
  heard: number | null;
  /** An imported play that does not know how long it ran: unknown, not zero minutes. */
  noTime: number;
}

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
const key = (v: string) => v.toLowerCase();

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The class a session of this many minutes falls in (the number of edges it reaches). */
export function lengthClass(minutes: number, edges: readonly number[] = LENGTH_EDGES): number {
  let c = 0;
  while (c < edges.length && minutes >= edges[c]!) c++;
  return c;
}

export function musicReport(db: Db, o: { days: number; tz: number; now: Date }): MusicReport {
  const start = rangeStartMs(o.now.getTime(), o.days, o.tz);
  const since = new Date(start).toISOString();
  const rows = db.all<Row>(sql`
    select h.instance_id as inst, h.user as user, h.started_at as at, h.last_seen_at as last, h.played_ms as played,
      (h.import_id is not null and h.played_ms = 0) as noTime,
      h.item_ref as item, h.title as title, i.grandparent_title as artist, i.parent_title as album,
      case when h.item_ref is null then null else exists(
        select 1 from stream_history p indexed by stream_history_item
        where p.item_ref = h.item_ref and p.user = h.user and p.started_at < h.started_at and p.id <> h.id
      ) end as heard
    from stream_history h left join stream_items i on i.id = h.item_ref
    where h.media_type = 'track' and h.started_at >= ${since}
    order by h.started_at desc limit ${MAX_PLAYS + 1}
  `);
  const truncated = rows.length > MAX_PLAYS;
  if (truncated) rows.length = MAX_PLAYS;
  const firstEver =
    db.get<{ m: string | null }>(
      sql`select min(started_at) as m from stream_history where media_type = 'track'`,
    )?.m ?? null;
  // Newer than this, "heard before" means something.
  const judgedFrom = firstEver ? new Date(Date.parse(firstEver) + LEARN_DAYS * DAY_MS).toISOString() : null;

  const rhythm = emptyRhythm();
  const listeners = new Set<string>();
  const discovery = { fresh: 0, again: 0, unjudged: 0, judgedFrom };
  const artists = new Map<
    string,
    { names: Spellings; plays: number; ms: number; tracks: Set<string>; albums: Set<string> }
  >();
  const albums = new Map<
    string,
    { names: Spellings; artists: Spellings; plays: number; ms: number; tracks: Set<string> }
  >();
  const tracks = new Map<
    string,
    { name: string; artist: string; album: string | null; plays: number; ms: number }
  >();
  let unnamed = 0;
  let playedMs = 0;
  let noTimePlays = 0;

  // Sessions: one person's plays in time order, split where the silence is longer than the gap.
  const byPerson = new Map<string, Row[]>();
  for (const r of rows) {
    const who = `${r.inst}\u0000${r.user}`;
    listeners.add(who);
    if (r.noTime) noTimePlays++;
    else {
      playedMs += r.played;
      addToRhythm(rhythm, Date.parse(r.at), r.played, o.tz);
      // A play of unknown length cannot say where a session ends, so it is in none.
      const list = byPerson.get(who);
      if (list) list.push(r);
      else byPerson.set(who, [r]);
    }

    if (r.heard === null || (judgedFrom !== null && r.at < judgedFrom)) discovery.unjudged++;
    else if (r.heard) discovery.again++;
    else discovery.fresh++;

    const artist = clean(r.artist);
    if (!artist) {
      unnamed++;
      continue;
    }
    const album = clean(r.album);
    const title = clean(r.title) ?? '';
    const a = artists.get(key(artist)) ?? {
      names: new Spellings(),
      plays: 0,
      ms: 0,
      tracks: new Set<string>(),
      albums: new Set<string>(),
    };
    a.names.add(artist);
    a.plays++;
    a.ms += r.played;
    a.tracks.add(`${key(album ?? '')}\u0000${key(title)}`);
    if (album) a.albums.add(key(album));
    artists.set(key(artist), a);
    if (album) {
      const k = `${key(artist)}\u0000${key(album)}`;
      const b = albums.get(k) ?? {
        names: new Spellings(),
        artists: new Spellings(),
        plays: 0,
        ms: 0,
        tracks: new Set<string>(),
      };
      b.names.add(album);
      b.artists.add(artist);
      b.plays++;
      b.ms += r.played;
      b.tracks.add(key(title));
      albums.set(k, b);
    }
    const tk = `${key(artist)}\u0000${key(album ?? '')}\u0000${key(title)}`;
    const t = tracks.get(tk) ?? { name: title, artist, album, plays: 0, ms: 0 };
    t.plays++;
    t.ms += r.played;
    tracks.set(tk, t);
  }

  const counts = LENGTH_EDGES.map(() => 0).concat(0);
  const lengths: number[] = [];
  const perSession: number[] = [];
  for (const list of byPerson.values()) {
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    let ms = 0;
    let n = 0;
    let end = -Infinity;
    const close = () => {
      if (n === 0) return;
      lengths.push(ms / 60_000);
      perSession.push(n);
      counts[lengthClass(ms / 60_000)]!++;
    };
    for (const r of list) {
      const at = Date.parse(r.at);
      if (n > 0 && at - end > SESSION_GAP_MS) {
        close();
        ms = 0;
        n = 0;
      }
      ms += r.played;
      n++;
      end = Math.max(end, at + r.played, Date.parse(r.last) || 0);
    }
    close();
  }

  const top = <T extends { ms: number; plays: number }>(m: Map<string, T>, name: (v: T) => string) =>
    [...m.values()]
      .sort((x, y) => y.ms - x.ms || y.plays - x.plays || name(x).localeCompare(name(y)))
      .slice(0, TOP);
  return {
    days: o.days,
    recordedFrom: recordedFrom(db),
    plays: rows.length,
    playedMs,
    noTimePlays,
    listeners: listeners.size,
    sessions: lengths.length,
    truncated,
    coveredFrom: truncated ? (rows[rows.length - 1]?.at ?? null) : null,
    rhythm: roundRhythm(rhythm),
    lengths: {
      edges: LENGTH_EDGES,
      counts,
      medianMinutes: median(lengths),
      medianTracks: median(perSession),
    },
    discovery,
    artists: top(artists, (a) => a.names.best()).map((a) => ({
      name: a.names.best(),
      artist: null,
      album: null,
      plays: a.plays,
      playedMs: a.ms,
      tracks: a.tracks.size,
      albums: a.albums.size,
    })),
    albums: top(albums, (a) => a.names.best()).map((a) => ({
      name: a.names.best(),
      artist: a.artists.best(),
      album: null,
      plays: a.plays,
      playedMs: a.ms,
      tracks: a.tracks.size,
      albums: 1,
    })),
    tracks: top(tracks, (t) => t.name).map((t) => ({
      name: t.name,
      artist: t.artist,
      album: t.album,
      plays: t.plays,
      playedMs: t.ms,
      tracks: 1,
      albums: t.album ? 1 : 0,
    })),
    distinct: { artists: artists.size, albums: albums.size, tracks: tracks.size },
    unnamed,
  };
}
