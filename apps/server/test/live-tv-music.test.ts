// Watching → Live TV and Music: plays of music and live TV are kept apart from films and shows, the roll-up
// learns how many channels were watched at once, the reports answer in the shape of each kind, and what a
// server did not say stays unknown. Everything is invented.
import type { LiveTvInfo, StreamSession } from '@wardarr/core';
import { defineAdapter } from '@wardarr/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openDatabase } from '../src/db/index.js';
import { StreamHistoryService } from '../src/streams/history.js';
import { liveTvReport, type LiveDeps } from '../src/streams/liveTv.js';
import { LEARN_DAYS, lengthClass, musicReport } from '../src/streams/music.js';
import { addToRhythm, emptyRhythm } from '../src/streams/rhythm.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';

const NOW = Date.UTC(2026, 5, 15, 12, 30, 0); // a Monday, half past noon
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function world() {
  const { db, sqlite } = openDatabase(':memory:');
  for (const id of ['i1', 'i2'])
    sqlite
      .prepare('insert into instances (id, adapter, name, base_url) values (?, ?, ?, ?)')
      .run(id, 'jellyfin', id === 'i1' ? 'Main server' : 'Second server', 'http://x.test');
  let n = 0;
  const items = new Map<string, number>();
  const item = (instance: string, artist: string | null, album: string | null, title: string) => {
    const k = `${instance}|${artist}|${album}|${title}`;
    if (!items.has(k))
      items.set(
        k,
        Number(
          sqlite
            .prepare(
              `insert into stream_items (instance_id, item_key, media_type, title, grandparent_title, parent_title)
               values (?, ?, 'track', ?, ?, ?)`,
            )
            .run(instance, `k${items.size}`, artist ?? title, artist, album).lastInsertRowid,
        ),
      );
    return items.get(k)!;
  };
  /** A play at an absolute time (ms since 1970), for `minutes` of play. */
  const insert = (
    p: {
      kind: string;
      at: number;
      minutes: number;
      user?: string;
      instance?: string;
      title?: string;
      artist?: string | null;
      album?: string | null;
      noItem?: boolean;
      channel?: string | null;
      samples?: number;
      source?: string;
      /** An imported play, of the import with this number. */
      importId?: number;
    } = { kind: 'track', at: NOW, minutes: 3 },
  ) => {
    n++;
    const instance = p.instance ?? 'i1';
    const title = p.title ?? (p.kind === 'live' ? (p.channel ?? 'Unnamed') : `Song ${n}`);
    const ref =
      p.kind === 'track' && !p.noItem && p.artist !== undefined
        ? item(instance, p.artist, p.album ?? null, title)
        : null;
    const r = sqlite
      .prepare(
        `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
          ended_at, played_ms, item_ref, channel, source, import_id)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        instance,
        `s${n}`,
        p.user ?? 'Example Viewer',
        title,
        p.kind,
        new Date(p.at).toISOString(),
        new Date(p.at + p.minutes * MIN).toISOString(),
        new Date(p.at + p.minutes * MIN).toISOString(),
        p.minutes * MIN,
        ref,
        p.channel ?? null,
        p.importId === undefined ? (p.source ?? 'live') : 'import',
        p.importId ?? null,
      );
    const id = Number(r.lastInsertRowid);
    for (let m = 0; m < (p.samples ?? 0); m++)
      sqlite
        .prepare(
          'insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, 1000, 0, 0)',
        )
        .run(id, Math.floor(p.at / MIN) + m);
    return id;
  };
  const history = new StreamHistoryService(db, { onPolled() {} } as never, () => new Date(NOW));
  return { db, sqlite, insert, history };
}
type World = ReturnType<typeof world>;

const sessionOf = (over: Partial<StreamSession> = {}): StreamSession => ({
  id: 's1',
  user: 'Example Viewer',
  title: 'Example Film',
  mediaType: 'movie',
  state: 'playing',
  progress: 0.1,
  durationMs: 6_000_000,
  positionMs: 600_000,
  transcoding: false,
  ...over,
});

// ---------------------------------------------------------------------- what is kept

describe('what a live play keeps, and what the film pages leave out', () => {
  it('stores the channel, and a programme change is not a new play', () => {
    let clock = NOW;
    const { db, sqlite } = openDatabase(':memory:');
    const history = new StreamHistoryService(db, { onPolled() {} } as never, () => new Date(clock));
    const live = sessionOf({
      id: 'a',
      title: 'Demo One',
      mediaType: 'live',
      channel: 'Demo One',
      subtitle: 'News',
    });
    history.record('i1', [live]);
    clock += 30 * MIN;
    history.record('i1', [{ ...live, subtitle: 'Weather', progress: 0 }]);
    clock += 30 * MIN;
    // Switching channel in the same session is a new stay.
    history.record('i1', [{ ...live, title: 'Demo Two', channel: 'Demo Two' }]);
    const rows = sqlite.prepare('select title, media_type, channel from stream_history order by id').all();
    expect(rows).toEqual([
      { title: 'Demo One', media_type: 'live', channel: 'Demo One' },
      { title: 'Demo Two', media_type: 'live', channel: 'Demo Two' },
    ]);
  });

  it('keeps a live play whose channel the server did not name, as unknown (null), and a film without one', () => {
    const { db, sqlite } = openDatabase(':memory:');
    const history = new StreamHistoryService(db, { onPolled() {} } as never, () => new Date(NOW));
    history.record('i1', [
      sessionOf({ id: 'a', title: 'Some Programme', mediaType: 'live' }),
      sessionOf({ id: 'b', channel: 'Not a channel', mediaType: 'movie' }),
      sessionOf({ id: 'c', title: 'Demo', mediaType: 'live', channel: '   ' }),
    ]);
    expect(sqlite.prepare('select media_type, channel from stream_history order by id').all()).toEqual([
      { media_type: 'live', channel: null },
      { media_type: 'movie', channel: null },
      { media_type: 'live', channel: null },
    ]);
  });

  it('counts only films and shows on the statistics page, and says what it left out', () => {
    const w = world();
    w.insert({ kind: 'movie', at: NOW - 2 * HOUR, minutes: 90 });
    w.insert({ kind: 'episode', at: NOW - 5 * HOUR, minutes: 40 });
    w.insert({ kind: 'other', at: NOW - 6 * HOUR, minutes: 10 });
    for (let i = 0; i < 20; i++)
      w.insert({ kind: 'track', at: NOW - 3 * HOUR + i * 4 * MIN, minutes: 3, artist: 'A' });
    w.insert({ kind: 'live', at: NOW - 4 * HOUR, minutes: 120, channel: 'Demo One' });
    const stats = w.history.stats(30, true, 0);
    expect(stats.plays).toBe(3);
    expect(stats.playedMs).toBe(140 * MIN);
    expect(stats.perDay.reduce((s, d) => s + d.plays, 0)).toBe(3);
    expect(stats.perHour.flat().reduce((a, b) => a + b, 0)).toBe(3);
    expect(stats.topTitles.map((t) => t.mediaType).sort()).toEqual(['episode', 'movie', 'other']);
    expect(stats.users.reduce((s, u) => s + u.plays, 0)).toBe(3);
    expect(stats.apart).toEqual({
      music: { plays: 20, playedMs: 60 * MIN },
      live: { plays: 1, playedMs: 120 * MIN },
    });
    expect(
      w.history
        .recent(50)
        .map((p) => p.mediaType)
        .sort(),
    ).toEqual(['episode', 'movie', 'other']);
  });

  it('leaves out the same time the Music page counts: both start at the viewer midnight, not 24 hours per day back', () => {
    const w = world();
    // 14 hours before Saturday noon is Friday evening: inside a rolling three days, before the third midnight.
    w.insert({ kind: 'track', at: NOW - 2 * DAY - 14 * HOUR, minutes: 30, artist: 'A', album: 'B' });
    w.insert({ kind: 'track', at: NOW - 3 * HOUR, minutes: 20, artist: 'A', album: 'B' });
    const apart = w.history.stats(3, false, 0).apart.music;
    const page = musicReport(w.db, { days: 3, tz: 0, now: new Date(NOW) });
    expect(apart.playedMs).toBe(page.playedMs);
    expect(apart.playedMs).toBe(20 * MIN);
    expect(apart.plays).toBe(page.plays);
  });

  it('says zero only when it counted: no music in range is zero plays, not a missing field', () => {
    const w = world();
    w.insert({ kind: 'movie', at: NOW - HOUR, minutes: 10 });
    expect(w.history.stats(30, false, 0).apart).toEqual({
      music: { plays: 0, playedMs: 0 },
      live: { plays: 0, playedMs: 0 },
    });
  });
});

// ---------------------------------------------------------------------- the roll-up

describe('the roll-up learns how many channels were watched at once', () => {
  const hours = (w: World) =>
    w.sqlite
      .prepare(
        'select instance_id, hour, peak_streams, peak_channels, unnamed from stream_live_hourly order by hour',
      )
      .all();
  const at = (hoursAgo: number) => NOW - hoursAgo * HOUR - 30 * MIN; // inside an hour, 30 min before its end

  it('counts viewers of one channel as one channel, and different channels as different', () => {
    const w = world();
    // Three streams for 10 minutes: two on the same channel (different case), one on another.
    w.insert({ kind: 'live', at: at(3), minutes: 10, channel: 'Demo One', samples: 10, user: 'A' });
    w.insert({ kind: 'live', at: at(3), minutes: 10, channel: 'demo one', samples: 10, user: 'B' });
    w.insert({ kind: 'live', at: at(3), minutes: 10, channel: 'Demo Two', samples: 10, user: 'C' });
    // A film at the same time is not live TV.
    w.insert({ kind: 'movie', at: at(3), minutes: 10, samples: 10 });
    w.history.rollup();
    expect(hours(w)).toEqual([
      { instance_id: 'i1', hour: Math.floor(at(3) / HOUR), peak_streams: 3, peak_channels: 2, unnamed: 0 },
    ]);
  });

  it('counts a stream without a channel as a channel of its own, and says the number is a ceiling', () => {
    const w = world();
    w.insert({ kind: 'live', at: at(2), minutes: 5, channel: 'Demo One', samples: 5 });
    w.insert({ kind: 'live', at: at(2), minutes: 5, channel: null, samples: 5, user: 'B' });
    w.insert({ kind: 'live', at: at(2), minutes: 5, channel: null, samples: 5, user: 'C' });
    w.history.rollup();
    expect(hours(w)).toEqual([expect.objectContaining({ peak_streams: 3, peak_channels: 3, unnamed: 1 })]);
  });

  it('folds an hour once, keeps nothing for hours without live TV, and skips the hour that is not over', () => {
    const w = world();
    w.insert({ kind: 'live', at: at(4), minutes: 5, channel: 'Demo One', samples: 5 });
    // The current hour (12:00-13:00) is still going.
    w.insert({ kind: 'live', at: NOW - 5 * MIN, minutes: 5, channel: 'Demo One', samples: 5 });
    w.history.rollup();
    w.history.rollup();
    expect(hours(w)).toHaveLength(1);
    // Samples that arrive for a folded hour do not change it: each hour is folded when it is over, once.
    w.insert({ kind: 'live', at: at(4), minutes: 5, channel: 'Demo Two', samples: 5, user: 'B' });
    w.history.rollup();
    expect(hours(w)[0]).toMatchObject({ peak_channels: 1 });
  });

  it('keeps one row per server', () => {
    const w = world();
    w.insert({ kind: 'live', at: at(3), minutes: 5, channel: 'Demo One', samples: 5, instance: 'i1' });
    w.insert({ kind: 'live', at: at(3), minutes: 5, channel: 'Demo One', samples: 5, instance: 'i2' });
    w.history.rollup();
    expect(hours(w).map((h) => (h as { instance_id: string }).instance_id)).toEqual(['i1', 'i2']);
  });

  it('keeps the rows when the plays go, like the hourly rows of every other stream', () => {
    const w = world();
    w.insert({ kind: 'live', at: NOW - 400 * DAY, minutes: 5, channel: 'Old', samples: 5 });
    w.insert({ kind: 'live', at: at(3), minutes: 5, channel: 'New', samples: 5 });
    w.history.rollup();
    expect(hours(w)).toHaveLength(2);
    w.history.prune();
    expect(w.sqlite.prepare('select count(*) as n from stream_history').get()).toEqual({ n: 1 });
    expect(hours(w)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------- the rhythm

describe('the weekly rhythm', () => {
  it('splits a play at the hour boundaries of the viewer, with a Monday that starts the week', () => {
    const g = emptyRhythm();
    // Monday 15 June 2026, 12:50 UTC, 20 minutes: 10 in hour 12, 10 in hour 13.
    addToRhythm(g, Date.UTC(2026, 5, 15, 12, 50), 20 * MIN, 0);
    expect(g[0]![12]).toBeCloseTo(10);
    expect(g[0]![13]).toBeCloseTo(10);
    // The same in Kathmandu time (+5:45): Monday 18:35, all of it inside hour 18.
    const k = emptyRhythm();
    addToRhythm(k, Date.UTC(2026, 5, 15, 12, 50), 20 * MIN, 345);
    expect(k[0]![18]).toBeCloseTo(20);
  });

  it('moves into the next day for a late play, and in the other direction west of UTC', () => {
    const g = emptyRhythm();
    addToRhythm(g, Date.UTC(2026, 5, 14, 23, 50), 20 * MIN, 0); // Sunday night
    expect(g[6]![23]).toBeCloseTo(10);
    expect(g[0]![0]).toBeCloseTo(10);
    const w = emptyRhythm();
    addToRhythm(w, Date.UTC(2026, 5, 15, 1, 0), 10 * MIN, -300); // Sunday 20:00 in New York
    expect(w[6]![20]).toBeCloseTo(10);
  });

  it('ignores nonsense and cannot run away', () => {
    const g = emptyRhythm();
    addToRhythm(g, Number.NaN, 5 * MIN, 0);
    addToRhythm(g, NOW, -5, 0);
    addToRhythm(g, NOW, 0, 0);
    expect(g.flat().every((v) => v === 0)).toBe(true);
    addToRhythm(g, NOW, 10_000 * HOUR, 0);
    expect(g.flat().reduce((a, b) => a + b, 0)).toBeCloseTo(48 * 60);
  });
});

// ---------------------------------------------------------------------- music

describe('Music', () => {
  const report = (w: World, days = 30, tz = 0) => musicReport(w.db, { days, tz, now: new Date(NOW) });

  it('is empty without music, and does not count films', () => {
    const w = world();
    w.insert({ kind: 'movie', at: NOW - HOUR, minutes: 90 });
    const r = report(w);
    expect(r).toMatchObject({ plays: 0, playedMs: 0, sessions: 0, listeners: 0, unnamed: 0 });
    expect(r.artists).toEqual([]);
    expect(r.lengths).toMatchObject({ medianMinutes: null, medianTracks: null, counts: [0, 0, 0, 0, 0] });
    expect(r.discovery).toMatchObject({ fresh: 0, again: 0, unjudged: 0 });
    // Wardarr did see the film: the record starts there.
    expect(r.recordedFrom).toBe(new Date(NOW - HOUR).toISOString());
  });

  it('does not count an imported track of unknown length as zero minutes, and says how many', () => {
    const w = world();
    const base = NOW - 6 * HOUR;
    // Two tracks Wardarr watched, back to back (8 minutes), and three imported ones that do not know their length.
    for (let i = 0; i < 2; i++)
      w.insert({ kind: 'track', at: base + i * 4 * MIN, minutes: 4, artist: 'Band', album: 'LP' });
    for (let i = 0; i < 3; i++)
      w.insert({
        kind: 'track',
        at: base + (40 + i) * MIN,
        minutes: 0,
        artist: 'Band',
        album: 'LP',
        importId: 1,
      });
    // An imported track that does know it (a file said so) counts like any other.
    w.insert({ kind: 'track', at: base + 90 * MIN, minutes: 5, artist: 'Band', album: 'LP', importId: 1 });
    const r = report(w);
    expect(r.plays).toBe(6);
    expect(r.noTimePlays).toBe(3);
    expect(r.playedMs).toBe(13 * MIN);
    // Two sessions of known length (8 and 5 minutes); the unknown ones are in none, not sessions of zero minutes.
    expect(r.sessions).toBe(2);
    expect(r.lengths.medianMinutes).toBeCloseTo(6.5);
    expect(r.artists[0]).toMatchObject({ name: 'Band', plays: 6, playedMs: 13 * MIN });
    expect(r.rhythm.flat().reduce((a, b) => a + b, 0)).toBeCloseTo(13);
  });

  it('turns many short plays into sessions: a break of more than 30 minutes ends one', () => {
    const w = world();
    const base = NOW - 6 * HOUR;
    // Session one: six tracks of 4 minutes, back to back (24 min). Session two: after a 31 minute silence, two tracks.
    for (let i = 0; i < 6; i++)
      w.insert({ kind: 'track', at: base + i * 4 * MIN, minutes: 4, artist: 'Band', album: 'LP' });
    w.insert({ kind: 'track', at: base + 24 * MIN + 31 * MIN, minutes: 4, artist: 'Band', album: 'LP' });
    w.insert({
      kind: 'track',
      at: base + 24 * MIN + 31 * MIN + 4 * MIN,
      minutes: 4,
      artist: 'Band',
      album: 'LP',
    });
    // Another person, at the same time: their own session, not glued to the first.
    w.insert({ kind: 'track', at: base + 2 * MIN, minutes: 4, artist: 'Other', album: 'EP', user: 'Guest' });
    const r = report(w);
    expect(r.plays).toBe(9);
    expect(r.sessions).toBe(3);
    expect(r.listeners).toBe(2);
    expect(r.lengths.counts).toEqual([2, 1, 0, 0, 0]); // 4 min, 8 min (under 10) and 24 min (10 to 30)
    expect(r.lengths.medianMinutes).toBe(8);
    expect(r.lengths.medianTracks).toBe(2);
  });

  it('keeps a break of exactly 30 minutes inside one session', () => {
    const w = world();
    const base = NOW - 6 * HOUR;
    w.insert({ kind: 'track', at: base, minutes: 4, artist: 'Band', album: 'LP' });
    w.insert({ kind: 'track', at: base + 4 * MIN + 30 * MIN, minutes: 4, artist: 'Band', album: 'LP' });
    expect(report(w).sessions).toBe(1);
  });

  it('puts a session on its length class at the edges', () => {
    expect(lengthClass(0)).toBe(0);
    expect(lengthClass(9.99)).toBe(0);
    expect(lengthClass(10)).toBe(1);
    expect(lengthClass(29.9)).toBe(1);
    expect(lengthClass(30)).toBe(2);
    expect(lengthClass(60)).toBe(3);
    expect(lengthClass(120)).toBe(4);
    expect(lengthClass(5_000)).toBe(4);
  });

  it('ranks by time listened, pools one artist across albums and servers, and says how many it pooled', () => {
    const w = world();
    const at = (i: number) => NOW - 20 * HOUR + i * 5 * MIN;
    w.insert({
      kind: 'track',
      at: at(0),
      minutes: 4,
      artist: 'Example Band',
      album: 'First Light',
      title: 'One',
    });
    w.insert({
      kind: 'track',
      at: at(1),
      minutes: 4,
      artist: 'example band',
      album: 'Second Wind',
      title: 'Two',
    });
    w.insert({
      kind: 'track',
      at: at(2),
      minutes: 4,
      artist: 'Example Band',
      album: 'First Light',
      title: 'One',
      instance: 'i2',
    });
    w.insert({
      kind: 'track',
      at: at(3),
      minutes: 9,
      artist: 'Solo Act',
      album: 'Alone',
      title: 'Long Song',
    });
    w.insert({
      kind: 'track',
      at: at(4),
      minutes: 1,
      artist: 'Solo Act',
      album: 'Alone',
      title: 'Short Song',
    });
    const r = report(w);
    expect(r.artists.map((a) => [a.name, a.plays, a.playedMs / MIN, a.tracks, a.albums])).toEqual([
      ['Example Band', 3, 12, 2, 2],
      ['Solo Act', 2, 10, 2, 1],
    ]);
    expect(r.albums.map((a) => [a.name, a.artist, a.plays, a.tracks])).toEqual([
      ['Alone', 'Solo Act', 2, 2],
      ['First Light', 'Example Band', 2, 1],
      ['Second Wind', 'example band', 1, 1],
    ]);
    expect(r.tracks[0]).toMatchObject({ name: 'Long Song', artist: 'Solo Act', album: 'Alone', plays: 1 });
    expect(r.distinct).toEqual({ artists: 2, albums: 3, tracks: 4 });
  });

  it('counts a play whose artist is not known in every total and in no ranking', () => {
    const w = world();
    w.insert({ kind: 'track', at: NOW - 3 * HOUR, minutes: 4, noItem: true });
    w.insert({ kind: 'track', at: NOW - 2 * HOUR, minutes: 4, artist: null, album: null, title: 'Untagged' });
    w.insert({ kind: 'track', at: NOW - HOUR, minutes: 4, artist: 'Band', album: 'LP' });
    const r = report(w);
    expect(r.plays).toBe(3);
    expect(r.playedMs).toBe(12 * MIN);
    expect(r.unnamed).toBe(2);
    expect(r.artists.map((a) => a.name)).toEqual(['Band']);
  });

  it('shows the rhythm by the viewer’s clock', () => {
    const w = world();
    // Sunday 14 June 2026, 20:00 UTC.
    w.insert({ kind: 'track', at: Date.UTC(2026, 5, 14, 20, 0), minutes: 30, artist: 'Band' });
    expect(report(w, 30, 0).rhythm[6]![20]).toBe(30);
    expect(report(w, 30, 120).rhythm[6]![22]).toBe(30);
    expect(report(w, 30, 240).rhythm[0]![0]).toBe(30);
  });

  it('reads only the range', () => {
    const w = world();
    w.insert({ kind: 'track', at: NOW - 2 * DAY, minutes: 4, artist: 'Band' });
    w.insert({ kind: 'track', at: NOW - 20 * DAY, minutes: 4, artist: 'Band' });
    w.insert({ kind: 'track', at: NOW - 60 * DAY, minutes: 4, artist: 'Band' });
    expect(report(w, 7).plays).toBe(1);
    expect(report(w, 30).plays).toBe(2);
    expect(report(w, 90).plays).toBe(3);
  });

  describe('new and familiar', () => {
    it('does not judge anything before Wardarr has listened for two weeks', () => {
      const w = world();
      w.insert({ kind: 'track', at: NOW - 3 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'Same' });
      w.insert({ kind: 'track', at: NOW - 2 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'Same' });
      const r = report(w);
      expect(r.discovery).toMatchObject({ fresh: 0, again: 0, unjudged: 2 });
      expect(r.discovery.judgedFrom).toBe(new Date(NOW - 3 * DAY + LEARN_DAYS * DAY).toISOString());
    });

    it('tells a first play from a repeat once there is history, per person', () => {
      const w = world();
      w.insert({ kind: 'track', at: NOW - 40 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'Old' });
      w.insert({ kind: 'track', at: NOW - 5 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'Old' }); // again
      w.insert({ kind: 'track', at: NOW - 4 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'Fresh' }); // new
      w.insert({ kind: 'track', at: NOW - 3 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'Fresh' }); // again
      // Somebody else's first play of a track one person already knows is new to them.
      w.insert({
        kind: 'track',
        at: NOW - 2 * DAY,
        minutes: 4,
        artist: 'Band',
        album: 'LP',
        title: 'Old',
        user: 'Guest',
      });
      // A play the server did not identify cannot be judged.
      w.insert({ kind: 'track', at: NOW - DAY, minutes: 4, noItem: true });
      const r = report(w, 30);
      expect(r.discovery).toMatchObject({ fresh: 2, again: 2, unjudged: 1 });
    });

    it('does not judge plays inside the learning window even when the range reaches back past it', () => {
      const w = world();
      w.insert({ kind: 'track', at: NOW - 20 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'A' });
      w.insert({ kind: 'track', at: NOW - 10 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'A' });
      w.insert({ kind: 'track', at: NOW - 2 * DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'A' });
      w.insert({ kind: 'track', at: NOW - DAY, minutes: 4, artist: 'Band', album: 'LP', title: 'C' });
      expect(report(w, 30).discovery).toMatchObject({ fresh: 1, again: 1, unjudged: 2 });
    });
  });

  it('answers the same however the plays are ordered in the table', () => {
    const w1 = world();
    const w2 = world();
    const rows = Array.from({ length: 12 }, (_, i) => ({ at: NOW - (3 + i) * 7 * MIN, i }));
    for (const r of rows)
      w1.insert({
        kind: 'track',
        at: r.at,
        minutes: 5,
        artist: `A${r.i % 3}`,
        album: 'LP',
        title: `T${r.i}`,
      });
    for (const r of [...rows].reverse())
      w2.insert({
        kind: 'track',
        at: r.at,
        minutes: 5,
        artist: `A${r.i % 3}`,
        album: 'LP',
        title: `T${r.i}`,
      });
    const a = report(w1);
    const b = report(w2);
    expect(a.sessions).toBe(b.sessions);
    expect(a.lengths).toEqual(b.lengths);
    expect(a.artists.map((x) => [x.name, x.plays])).toEqual(b.artists.map((x) => [x.name, x.plays]));
  });

  it('stays quick at a hundred thousand plays', () => {
    const w = world();
    const ins = w.sqlite.prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, played_ms, item_ref)
       values ('i1', ?, ?, ?, 'track', ?, ?, ?, ?)`,
    );
    const item = w.sqlite.prepare(
      `insert into stream_items (instance_id, item_key, media_type, title, grandparent_title, parent_title)
       values ('i1', ?, 'track', 'x', ?, ?)`,
    );
    w.sqlite.exec('begin');
    for (let i = 0; i < 2_000; i++) item.run(`k${i}`, `Artist ${i % 150}`, `Album ${i % 600}`);
    for (let i = 0; i < 100_000; i++) {
      const at = new Date(NOW - 80 * DAY + i * 69_000).toISOString();
      ins.run(`s${i}`, `User ${i % 7}`, `Song ${i % 2_000}`, at, at, 180_000, (i % 2_000) + 1);
    }
    w.sqlite.exec('commit');
    const t0 = performance.now();
    const r = report(w, 90);
    const ms = performance.now() - t0;
    expect(r.plays).toBe(50_000);
    expect(r.truncated).toBe(true);
    expect(r.coveredFrom).not.toBeNull();
    // Measured on a laptop at well under a second (the read is 0.13 s); the bound is loose so a slow CI machine does not flake.
    expect(ms).toBeLessThan(8_000);
  }, 60_000);
});

// ---------------------------------------------------------------------- live TV

describe('Live TV', () => {
  const tuners =
    (answers: Record<string, LiveTvInfo | 'throws'>) =>
    async (id: string): Promise<LiveTvInfo> => {
      const a = answers[id];
      if (a === 'throws' || a === undefined) throw new Error('down');
      return a;
    };
  const deps = (w: World, answers: Record<string, LiveTvInfo | 'throws'> = {}): LiveDeps => ({
    db: w.db,
    now: new Date(NOW),
    servers: [
      { id: 'i1', name: 'Main server' },
      { id: 'i2', name: 'Second server' },
    ],
    tuners: tuners(answers),
  });
  const report = (
    w: World,
    answers: Record<string, LiveTvInfo | 'throws'> = {},
    days = 7,
    server: string | null = null,
  ) => liveTvReport(deps(w, answers), { days, tz: 0, server });
  const hourAt = (hoursAgo: number) => Math.floor((NOW - hoursAgo * HOUR) / HOUR) * HOUR;

  it('is empty without live TV, with no server and no channel', async () => {
    const w = world();
    w.insert({ kind: 'movie', at: NOW - HOUR, minutes: 10 });
    const r = await report(w);
    expect(r).toMatchObject({
      plays: 0,
      playedMs: 0,
      server: null,
      channels: [],
      daysAtLimit: null,
      peak: null,
    });
    expect(r.liveFrom).toBeNull();
    expect(r.perDay.every((d) => d.channels === null)).toBe(true);
  });

  it('ranks channels by time watched, pools the spelling, and names the viewers it counted', async () => {
    const w = world();
    w.insert({ kind: 'live', at: NOW - 5 * HOUR, minutes: 120, channel: 'Demo One', user: 'A' });
    w.insert({ kind: 'live', at: NOW - 3 * HOUR, minutes: 30, channel: 'demo one', user: 'B' });
    w.insert({ kind: 'live', at: NOW - 150 * MIN, minutes: 10, channel: 'Demo One', user: 'B' });
    w.insert({ kind: 'live', at: NOW - 2 * HOUR, minutes: 45, channel: 'Demo Two', user: 'A' });
    w.insert({ kind: 'live', at: NOW - HOUR, minutes: 20, channel: null, user: 'A' });
    const r = await report(w);
    expect(r.channels.map((c) => [c.name, c.plays, c.playedMs / MIN, c.viewers])).toEqual([
      ['Demo One', 3, 160, 2],
      ['Demo Two', 1, 45, 1],
    ]);
    expect(r.unnamedPlays).toBe(1);
    expect(r.plays).toBe(5);
    expect(r.playedMs).toBe(225 * MIN);
    expect(r.viewers).toBe(2);
    expect(r.more).toEqual({ channels: 0, plays: 0, playedMs: 0 });
  });

  it('lists twelve channels and folds the rest into one line that adds up', async () => {
    const w = world();
    for (let i = 0; i < 15; i++)
      w.insert({ kind: 'live', at: NOW - (i + 1) * HOUR, minutes: 60 - i, channel: `Channel ${i}` });
    const r = await report(w);
    expect(r.channels).toHaveLength(12);
    expect(r.more.channels).toBe(3);
    expect(r.channels.reduce((s, c) => s + c.playedMs, 0) + r.more.playedMs).toBe(r.playedMs);
  });

  it('shows demand against the tuners the server named, and never judges one it did not', async () => {
    const w = world();
    // Hour 1: three viewers on two channels. Hour 2: one viewer.
    for (const [user, ch] of [
      ['A', 'Demo One'],
      ['B', 'Demo One'],
      ['C', 'Demo Two'],
    ] as const)
      w.insert({ kind: 'live', at: hourAt(30) + 5 * MIN, minutes: 10, channel: ch, user, samples: 10 });
    w.insert({ kind: 'live', at: hourAt(5) + 5 * MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    w.history.rollup();
    const known = await report(w, { i1: { tuners: 2, atLeast: false } });
    expect(known.server).toBe('i1');
    expect(known.servers[0]).toMatchObject({
      id: 'i1',
      name: 'Main server',
      tuners: { state: 'known', count: 2 },
    });
    expect(known.peak).toMatchObject({ channels: 2, streams: 3, atMost: false });
    expect(known.daysAtLimit).toBe(1);
    // The same history against a server that did not say: demand is shown, no verdict.
    for (const answer of [{ tuners: null, atLeast: false }, 'throws'] as const) {
      const r = await report(w, { i1: answer });
      expect(r.peak).toMatchObject({ channels: 2 });
      expect(r.daysAtLimit).toBeNull();
      expect(r.servers[0]!.tuners.state).toBe(answer === 'throws' ? 'unreachable' : 'unknown');
    }
    // A floor ("at least 1") proves nothing about reaching the limit.
    const floor = await report(w, { i1: { tuners: 1, atLeast: true } });
    expect(floor.servers[0]!.tuners).toEqual({ state: 'known', count: 1, atLeast: true });
    expect(floor.daysAtLimit).toBeNull();
  });

  it('does not say every tuner was used on a day that may have been', async () => {
    const w = world();
    w.insert({ kind: 'live', at: hourAt(30) + 5 * MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    w.insert({ kind: 'live', at: hourAt(30) + 5 * MIN, minutes: 10, channel: null, samples: 10, user: 'B' });
    w.history.rollup();
    const r = await report(w, { i1: { tuners: 2, atLeast: false } });
    expect(r.peak).toMatchObject({ channels: 2, atMost: true });
    expect(r.perDay.some((d) => d.atMost)).toBe(true);
    expect(r.daysAtLimit).toBe(0);
  });

  it('does not turn an imported film into a day with no channel in use', async () => {
    const w = world();
    w.insert({ kind: 'live', at: NOW - 20 * MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    // Two days earlier an import brought a film: it says nothing about what Wardarr watched that day.
    w.insert({ kind: 'movie', at: NOW - 2 * DAY, minutes: 0, importId: 1 });
    const r = await report(w, { i1: { tuners: 2, atLeast: false } });
    expect(r.perDay.at(-1)?.channels).toBe(1);
    expect(r.perDay.at(-3)?.channels).toBeNull();
    expect(r.perDay.at(-3)?.streams).toBeNull();
  });

  it('reads the hours that are not folded yet', async () => {
    const w = world();
    w.insert({ kind: 'live', at: NOW - 20 * MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    w.insert({ kind: 'live', at: NOW - 20 * MIN, minutes: 10, channel: 'Demo Two', samples: 10, user: 'B' });
    const r = await report(w, { i1: { tuners: 4, atLeast: false } });
    expect(r.peak).toMatchObject({ channels: 2, streams: 2 });
    expect(r.perDay.at(-1)).toMatchObject({ channels: 2, streams: 2 });
    expect(r.daysAtLimit).toBe(0);
  });

  it('draws a day with streams but no channel as zero, and a day nothing was recorded as unknown', async () => {
    const w = world();
    // A film two days ago (Wardarr was there, no live TV), live TV today, nothing else for a week.
    w.insert({ kind: 'movie', at: NOW - 2 * DAY, minutes: 90 });
    w.insert({ kind: 'live', at: NOW - 20 * MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    // The film is the server's only play before, so the server is chosen by its live time: ask for it by name.
    const r = await report(w, {}, 7, 'i1');
    const byAge = [...r.perDay].reverse(); // today first
    expect(byAge[0]).toMatchObject({ channels: 1 });
    expect(byAge[2]).toMatchObject({ channels: 0, streams: 0 });
    expect(byAge[1]).toMatchObject({ channels: null, streams: null });
    expect(byAge[6]).toMatchObject({ channels: null });
  });

  it('reads only the range and the chosen server', async () => {
    const w = world();
    w.insert({ kind: 'live', at: NOW - 2 * DAY, minutes: 60, channel: 'Demo One', instance: 'i1' });
    w.insert({ kind: 'live', at: NOW - 2 * DAY, minutes: 60, channel: 'Elsewhere', instance: 'i2' });
    w.insert({ kind: 'live', at: NOW - 40 * DAY, minutes: 60, channel: 'Old' });
    expect((await report(w, {}, 7)).plays).toBe(2);
    expect((await report(w, {}, 90)).plays).toBe(3);
    const two = await report(w, {}, 7, 'i2');
    expect(two.server).toBe('i2');
    // Both servers were watched; the channels list is of all of them.
    expect(two.servers.map((s) => s.id).sort()).toEqual(['i1', 'i2']);
  });

  it('remembers when live TV was first seen: older plays were stored as other video', async () => {
    const w = world();
    w.insert({ kind: 'live', at: NOW - 3 * DAY, minutes: 10, channel: 'Demo One' });
    expect((await report(w)).liveFrom).toBe(new Date(NOW - 3 * DAY).toISOString());
  });
});

// ---------------------------------------------------------------------- the routes

const asks: string[] = [];
const fakeMedia = defineAdapter({
  id: 'livemedia',
  name: 'Live Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['sessions'],
  create: () => ({
    testConnection: async () => ({ version: '1.0.0' }),
    sessions: async () => [],
    liveTv: async () => {
      asks.push('asked');
      return { tuners: 2, atLeast: false };
    },
  }),
});

describe('a day that is exact once an hour is', () => {
  const tuners = async () => ({ tuners: 2, atLeast: false });
  const run = (w: World) =>
    liveTvReport(
      { db: w.db, now: new Date(NOW), servers: [{ id: 'i1', name: 'Main server' }], tuners },
      { days: 7, tz: 0, server: 'i1' },
    );
  const hourAt = (hoursAgo: number) => Math.floor((NOW - hoursAgo * HOUR) / HOUR) * HOUR;

  it('counts the day at the limit when a later hour has every channel named, though an earlier one had an unnamed stream', async () => {
    const w = world();
    w.insert({ kind: 'live', at: hourAt(5) + MIN, minutes: 10, channel: null, samples: 10 });
    w.insert({ kind: 'live', at: hourAt(2) + MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    w.insert({ kind: 'live', at: hourAt(2) + MIN, minutes: 10, channel: 'Demo Two', samples: 10 });
    w.history.rollup();
    const r = await run(w);
    expect(r.daysAtLimit).toBe(1);
    const day = r.perDay.find((d) => d.channels === 2)!;
    expect(day.atMost).toBe(false);
    expect(r.peak).toMatchObject({ channels: 2, atMost: false });
  });

  it('does not count a day whose busiest hour has an unnamed stream, and says it is a ceiling', async () => {
    const w = world();
    w.insert({ kind: 'live', at: hourAt(5) + MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    w.insert({ kind: 'live', at: hourAt(5) + MIN, minutes: 10, channel: null, samples: 10 });
    w.insert({ kind: 'live', at: hourAt(2) + MIN, minutes: 10, channel: 'Demo One', samples: 10 });
    w.history.rollup();
    const r = await run(w);
    expect(r.daysAtLimit).toBe(0);
    expect(r.perDay.find((d) => d.channels === 2)!.atMost).toBe(true);
    expect(r.peak).toMatchObject({ channels: 2, atMost: true });
  });

  it('does not turn days the plays no longer cover into quiet ones when the history is kept shorter', async () => {
    const w = world();
    for (const ch of ['Demo One', 'Demo Two', 'Demo Three'])
      w.insert({ kind: 'live', at: NOW - 200 * DAY, minutes: 10, channel: ch, samples: 10 });
    w.history.rollup();
    w.sqlite
      .prepare('insert or replace into stream_settings (id, config) values (1, ?)')
      .run(JSON.stringify({ historyKeepDays: 90, sampleKeepDays: 14 }));
    w.history.prune();
    expect(w.sqlite.prepare('select count(*) as n from stream_history').get()).toEqual({ n: 0 });
    const r = await liveTvReport(
      { db: w.db, now: new Date(NOW), servers: [{ id: 'i1', name: 'Main server' }], tuners },
      { days: 365, tz: 0, server: 'i1' },
    );
    expect(r.perDay.filter((d) => d.channels === 3)).toHaveLength(1);
    expect(r.peak).toMatchObject({ channels: 3 });
  });
});

describe('who may ask, and what is asked', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: Record<string, string>;
  let viewer: Record<string, string>;
  let server: string;
  beforeAll(async () => {
    t = await createTestApp({ adapters: [fakeMedia] });
    admin = await setupAdmin(t);
    await t.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
    });
    viewer = authHeaders(
      await t.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-wardarr-request': '1' },
        payload: { username: 'viewer', password: 'viewer-password-1' },
      }),
    );
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/instances',
      headers: admin,
      payload: { adapter: 'livemedia', name: 'Main server', baseUrl: 'http://x.example.test', fields: {} },
    });
    server = res.json().id as string;
    const now = new Date().toISOString();
    t.db.run(sql`insert into stream_history (instance_id, session_id, user, title, media_type, started_at,
      last_seen_at, played_ms, channel) values (${server}, 's1', 'Example Viewer', 'Demo One', 'live', ${now}, ${now},
      600000, 'Demo One')`);
  });
  afterAll(async () => t.close());
  const get = (headers: Record<string, string>, url: string) => t.app.inject({ method: 'GET', url, headers });

  it('answers admins, and nobody else', async () => {
    for (const url of ['/api/streams/music', '/api/streams/live-tv']) {
      expect((await get(admin, url)).statusCode, url).toBe(200);
      expect((await get(viewer, url)).statusCode, url).toBe(403);
      expect((await get({}, url)).statusCode, url).toBe(401);
    }
  });

  it('takes the four ranges and a connected server, nothing else', async () => {
    for (const days of [7, 30, 90, 365])
      for (const url of ['/api/streams/music', '/api/streams/live-tv'])
        expect((await get(admin, `${url}?days=${days}&tz=60`)).json().days, url).toBe(days);
    for (const bad of ['days=0', 'days=8', 'days=366', 'days=x', 'tz=900', 'tz=1.5'])
      for (const url of ['/api/streams/music', '/api/streams/live-tv'])
        expect((await get(admin, `${url}?${bad}`)).statusCode, `${url}?${bad}`).toBe(400);
    expect((await get(admin, '/api/streams/live-tv?server=nope')).statusCode).toBe(404);
    expect((await get(admin, '/api/streams/live-tv?server=' + 'x'.repeat(65))).statusCode).toBe(400);
    expect((await get(admin, `/api/streams/live-tv?server=${server}`)).json().server).toBe(server);
  });

  it('asks the server about its tuners, and not again within a minute', async () => {
    const before = asks.length;
    const first = (await get(admin, '/api/streams/live-tv')).json();
    expect(first.servers[0].tuners).toEqual({ state: 'known', count: 2, atLeast: false });
    await get(admin, '/api/streams/live-tv?days=90');
    expect(asks.length - before).toBeLessThanOrEqual(1);
  });

  it('carries no name, address or device of anyone', async () => {
    for (const url of ['/api/streams/music', '/api/streams/live-tv']) {
      const body = (await get(admin, url)).body;
      expect(body, url).not.toContain('Example Viewer');
      expect(body, url).not.toMatch(/address|deviceId|"user"/);
    }
  });

  it('lists the pages for admins only, and the statistics say what they leave out for everyone', async () => {
    const tabs = async (h: Record<string, string>) =>
      (await get(h, '/api/capabilities')).json().tabs as string[];
    expect(await tabs(admin)).toEqual(expect.arrayContaining(['liveTv', 'music']));
    expect(await tabs(viewer)).not.toContain('liveTv');
    expect(await tabs(viewer)).not.toContain('music');
    const stats = (await get(viewer, '/api/stats?days=30')).json();
    expect(stats.streams.apart.live.plays).toBe(1);
    expect(stats.streams.plays).toBe(0);
  });
});
