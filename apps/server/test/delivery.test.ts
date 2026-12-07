// Watching → Delivery: the roll-up learns what the upload carried, the report answers from the roll-up and
// the minutes not folded yet, an unknown rate is never a zero, and only admins ask. Everything is invented.
import type { StreamSession } from '@wardarr/core';
import { defineAdapter } from '@wardarr/core';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openDatabase } from '../src/db/index.js';
import {
  deliveryReport,
  movedReport,
  saveDeliverySettings,
  type DeliveryDeps,
} from '../src/delivery/service.js';
import type { GeoFields } from '../src/geo/privacy.js';
import { StreamHistoryService } from '../src/streams/history.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';

const NOW = Date.UTC(2026, 5, 15, 12, 30, 0); // a Monday, half past noon
const HOUR = 3_600_000;
const DAY = 86_400_000;
const nowHour = Math.floor(NOW / HOUR);

const SERVERS = [
  { id: 'i1', name: 'Jellyfin', adapter: 'jellyfin' },
  { id: 'i2', name: 'Plex', adapter: 'plex' },
];

function world() {
  const { db, sqlite } = openDatabase(':memory:');
  for (const s of SERVERS)
    sqlite
      .prepare('insert into instances (id, adapter, name, base_url) values (?, ?, ?, ?)')
      .run(s.id, s.adapter, s.name, 'http://x.test');
  let n = 0;
  const play = (
    p: {
      instance?: string;
      user?: string;
      hoursAgo?: number;
      minutes?: number;
      method?: string | null;
      kind?: string | null;
      sourceKbps?: number | null;
      address?: string | null;
      /** Samples: one per minute at this rate; `null` is a minute no rate was reported for. */
      kbps?: number | null;
      samples?: number;
      state?: number;
    } = {},
  ) => {
    n++;
    const minutes = p.minutes ?? 60;
    const started = NOW - (p.hoursAgo ?? 3) * HOUR + n * 1000;
    const r = sqlite
      .prepare(
        `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
          ended_at, played_ms, play_method, source_kbps, geo_kind, address)
         values (?, ?, ?, 'Example Film', 'movie', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.instance ?? 'i1',
        `s${n}`,
        p.user ?? 'Example Viewer',
        new Date(started).toISOString(),
        new Date(started + minutes * 60_000).toISOString(),
        new Date(started + minutes * 60_000).toISOString(),
        minutes * 60_000,
        p.method === undefined ? 'directPlay' : p.method,
        p.sourceKbps ?? null,
        p.kind === undefined ? null : p.kind,
        p.address ?? null,
      );
    const id = Number(r.lastInsertRowid);
    for (let m = 0; m < (p.samples ?? 0); m++)
      sqlite
        .prepare('insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, ?, ?, 0)')
        .run(id, Math.floor(started / 60_000) + m, p.kbps === undefined ? 5000 : p.kbps, p.state ?? 0);
    return id;
  };
  const hourly = (
    h: Partial<{
      instance: string;
      hoursAgo: number;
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
    }> = {},
  ) =>
    sqlite
      .prepare(
        `insert into stream_hourly (instance_id, hour, direct_play_min, direct_stream_min, transcode_min, kbps_sum,
          kbps_n, peak_streams, peak_total_kbps, away_peak_kbps, home_kbps_sum, home_kbps_n)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        h.instance ?? 'i1',
        nowHour - (h.hoursAgo ?? 5),
        h.dp ?? 0,
        h.ds ?? 0,
        h.tc ?? 0,
        h.ks ?? 0,
        h.kn ?? 0,
        h.ps ?? 0,
        h.pt === undefined ? null : h.pt,
        h.away === undefined ? null : h.away,
        h.home === undefined ? null : h.home,
        // Unless said, every minute of a rate at home was a minute of a stream at home.
        h.hn !== undefined ? h.hn : h.home ? (h.kn ?? 0) : h.home === 0 ? 0 : null,
      );
  const settings = (config: object) =>
    sqlite.prepare('insert into delivery_settings (id, config) values (1, ?)').run(JSON.stringify(config));
  return { db, sqlite, play, hourly, settings };
}
type World = ReturnType<typeof world>;

const deps = (w: World, extra: Partial<DeliveryDeps> = {}): DeliveryDeps => ({
  db: w.db,
  now: new Date(NOW),
  servers: SERVERS,
  held: [],
  ...extra,
});
const report = (
  w: World,
  days = 7,
  server: string | null = null,
  tz = 0,
  extra: Partial<DeliveryDeps> = {},
) => deliveryReport(deps(w, extra), { days, tz, server });
const bucketOf = (r: ReturnType<typeof report>, hoursAgo: number) => {
  const t = new Date((nowHour - hoursAgo) * HOUR).toISOString();
  return r.buckets.find(
    (b) => Date.parse(b.from) <= Date.parse(t) && Date.parse(t) < Date.parse(b.from) + r.bucketHours * HOUR,
  )!;
};

describe('the roll-up keeps what the upload carried', () => {
  const geo = (kind: string): GeoFields => ({
    geoKind: kind as GeoFields['geoKind'],
    country: null,
    region: null,
    city: null,
    lat: null,
    lon: null,
    accuracyKm: null,
    asn: null,
    org: null,
    hosting: false,
  });
  const session = (id: string, over: Partial<StreamSession> = {}): StreamSession => ({
    id,
    user: 'Example Viewer',
    title: `Film ${id}`,
    mediaType: 'movie',
    state: 'playing',
    progress: 0.1,
    durationMs: 6_000_000,
    positionMs: 600_000,
    transcoding: false,
    playMethod: 'directPlay',
    ...over,
  });
  const T0 = Date.UTC(2026, 2, 28, 20, 0, 0);

  function folded(sessions: (m: number) => StreamSession[]) {
    const { db, sqlite } = openDatabase(':memory:');
    let clock = T0;
    const history = new StreamHistoryService(db, { onPolled() {} } as never, () => new Date(clock));
    history.locate = (address) => geo(address.startsWith('192.168.') ? 'private' : 'public');
    for (let m = 0; m < 30; m++) {
      history.record('i1', sessions(m));
      clock += 60_000;
    }
    history.record('i1', []);
    clock += 2 * HOUR;
    history.rollup();
    return sqlite.prepare('select * from stream_hourly').all() as Array<Record<string, number | null>>;
  }

  it('splits the busiest minute into what stays at home and what is not known to', () => {
    const rows = folded(() => [
      session('a', { address: '192.168.1.20', targetKbps: 6000 }), // privacy-allow
      session('b', { address: '203.0.113.9', targetKbps: 2000 }),
      // No address: the place is not known, so the stream counts as leaving home.
      session('c', { targetKbps: 1000 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      peak_streams: 3,
      peak_total_kbps: 9000,
      away_peak_kbps: 3000,
      home_kbps_sum: 6000 * 30,
      home_kbps_n: 30,
    });
  });

  it('leaves them unknown, not zero, when the server reported no rate', () => {
    const rows = folded(() => [session('a', { address: '192.168.1.20' })]); // privacy-allow
    expect(rows[0]).toMatchObject({
      peak_streams: 1,
      kbps_n: 0,
      peak_total_kbps: null,
      away_peak_kbps: null,
    });
    expect(rows[0]!.home_kbps_sum).toBeNull();
  });

  it('counts a paused play as sending nothing, and a home play as no load on the upload', () => {
    const rows = folded((m) => [
      session('a', { address: '192.168.1.20', targetKbps: 6000 }), // privacy-allow
      session('b', { address: '203.0.113.9', targetKbps: 4000, state: m < 10 ? 'paused' : 'playing' }),
    ]);
    expect(rows[0]).toMatchObject({ peak_total_kbps: 10000, away_peak_kbps: 4000 });
  });
});

describe('the migration fills what the minutes can still say', () => {
  it('gives hours with kept minutes the same numbers the roll-up gives, and leaves the others unknown', () => {
    const { db, sqlite } = openDatabase(':memory:');
    sqlite
      .prepare(
        "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
      )
      .run();
    let clock = Date.UTC(2026, 2, 28, 20, 0, 0);
    const history = new StreamHistoryService(db, { onPolled() {} } as never, () => new Date(clock));
    const kind = (address: string) =>
      ({
        geoKind: address.startsWith('192.168.') ? 'private' : 'public',
        hosting: false,
      }) as unknown as GeoFields;
    history.locate = kind;
    for (let m = 0; m < 30; m++) {
      history.record('i1', [
        {
          id: 'a',
          user: 'u',
          title: 'A',
          mediaType: 'movie',
          state: 'playing',
          progress: 0,
          durationMs: 1,
          positionMs: 0,
          transcoding: false,
          playMethod: 'directPlay',
          address: '192.168.1.5', // privacy-allow
          targetKbps: 6000,
        },
        {
          id: 'b',
          user: 'u',
          title: 'B',
          mediaType: 'movie',
          state: 'playing',
          progress: 0,
          durationMs: 1,
          positionMs: 0,
          transcoding: false,
          playMethod: 'directPlay',
          address: '203.0.113.5',
          targetKbps: m < 15 ? 3000 : 1000,
        },
      ] as StreamSession[]);
      clock += 60_000;
    }
    history.record('i1', []);
    clock += 2 * HOUR;
    history.rollup();
    const want = sqlite
      .prepare(
        'select peak_total_kbps as pt, away_peak_kbps as away, home_kbps_sum as home, home_kbps_n as hn from stream_hourly',
      )
      .all();
    expect(want).toEqual([{ pt: 9000, away: 3000, home: 6000 * 30, hn: 30 }]);
    // An old hour, folded before the columns existed, whose minutes are gone: stays unknown.
    sqlite
      .prepare(
        "insert into stream_hourly (instance_id, hour, direct_play_min, kbps_sum, kbps_n) values ('i1', 1, 5, 500, 5)",
      )
      .run();
    sqlite
      .prepare(
        'update stream_hourly set peak_total_kbps = null, away_peak_kbps = null, home_kbps_sum = null, home_kbps_n = null',
      )
      .run();
    const file = readdirSync(path.join(__dirname, '../drizzle')).find((f) => f.includes('_delivery.sql'))!;
    const fill = readFileSync(path.join(__dirname, '../drizzle', file), 'utf8')
      .split('--> statement-breakpoint')
      .find((chunk) => chunk.includes('UPDATE `stream_hourly`'))!;
    sqlite.exec(fill);
    const got = sqlite
      .prepare(
        'select hour, peak_total_kbps as pt, away_peak_kbps as away, home_kbps_sum as home, home_kbps_n as hn from stream_hourly order by hour',
      )
      .all();
    expect(got).toEqual([
      { hour: 1, pt: null, away: null, home: null, hn: null },
      { hour: Math.floor(Date.UTC(2026, 2, 28, 20) / HOUR), pt: 9000, away: 3000, home: 6000 * 30, hn: 30 },
    ]);
  });
});

describe('the migration is one pass', () => {
  it('fills 14 days of kept minutes in seconds, not minutes, and keeps hours without minutes null', () => {
    const { sqlite } = openDatabase(':memory:');
    sqlite
      .prepare(
        "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
      )
      .run();
    const hours = 14 * 24;
    const base = Math.floor(NOW / HOUR) - hours;
    const insertPlay = sqlite.prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
        played_ms, geo_kind) values ('i1', ?, 'u', 't', 'movie', ?, ?, 3600000, ?)`,
    );
    const insertSample = sqlite.prepare(
      'insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, 4000, 0, 0)',
    );
    const insertHour = sqlite.prepare(
      "insert into stream_hourly (instance_id, hour, direct_play_min, kbps_sum, kbps_n) values ('i1', ?, 600, 2400000, 600)",
    );
    sqlite.transaction(() => {
      // Ten plays an hour, five at home and five outside, a rate every minute: 200 000 samples.
      for (let h = 0; h < hours; h++) {
        insertHour.run(base + h);
        for (let p = 0; p < 10; p++) {
          const at = new Date((base + h) * HOUR).toISOString();
          const id = Number(
            insertPlay.run(`s${h}-${p}`, at, at, p < 5 ? 'private' : 'public').lastInsertRowid,
          );
          for (let m = 0; m < 60; m++) insertSample.run(id, (base + h) * 60 + m);
        }
      }
      // An hour whose minutes are long gone.
      insertHour.run(base - 5000);
    })();
    const file = readdirSync(path.join(__dirname, '../drizzle')).find((f) => f.includes('_delivery.sql'))!;
    const fill = readFileSync(path.join(__dirname, '../drizzle', file), 'utf8')
      .split('--> statement-breakpoint')
      .find((chunk) => chunk.includes('UPDATE `stream_hourly`'))!;
    const t0 = Date.now();
    sqlite.exec(fill);
    const took = Date.now() - t0;
    // The old version scanned the samples four times per hour (162 s at 950 000 samples); this scans them once.
    expect(took).toBeLessThan(5_000);
    const rows = sqlite
      .prepare(
        'select hour, peak_total_kbps as pt, away_peak_kbps as away, home_kbps_sum as home, home_kbps_n as hn from stream_hourly order by hour',
      )
      .all() as Array<Record<string, number | null>>;
    expect(rows[0]).toEqual({ hour: base - 5000, pt: null, away: null, home: null, hn: null });
    expect(rows).toHaveLength(hours + 1);
    for (const r of rows.slice(1))
      expect(r).toMatchObject({ pt: 40_000, away: 20_000, home: 5 * 4000 * 60, hn: 300 });
  });
});

describe('an empty history', () => {
  it('answers every range with the right number of buckets and no invented numbers', () => {
    const w = world();
    for (const [days, n, hours] of [
      [7, 157, 1], // the hours of today that have not begun are not there
      [30, 119, 6],
      [90, 90, 24],
      [365, 365, 24],
    ] as const) {
      const r = report(w, days);
      expect(r.buckets).toHaveLength(n);
      expect(r.bucketHours).toBe(hours);
      expect(Date.parse(r.buckets[0]!.from)).toBe(Date.parse(r.since));
    }
    const r = report(w);
    expect(r).toMatchObject({
      streamMinutes: 0,
      usualKbps: null,
      uplink: { kbps: null, shared: null },
      busiest: null,
      places: { home: 0, outside: 0, unknown: 0 },
      silentRate: [],
    });
    expect(r.load).toMatchObject({ peakKbps: null, share: null, more: null, nearFullHours: 0, spells: [] });
    expect(r.peakStreams).toEqual({ streams: 0, at: null, atMost: false });
    // Nothing played: a known zero, not an unknown.
    expect(r.buckets.every((b) => b.load === 0 && b.away === 0 && b.direct === 0)).toBe(true);
    expect(r.week).toHaveLength(7);
  });
});

describe('a server that reports no bit rate', () => {
  it('is named, and its hours are unknown, not zero', () => {
    const w = world();
    w.hourly({ instance: 'i2', hoursAgo: 5, dp: 40, ps: 2 });
    const r = report(w);
    expect(r.silentRate).toEqual(['Plex']);
    expect(r.usualKbps).toBeNull();
    const b = bucketOf(r, 5);
    expect(b).toMatchObject({ away: null, home: null, unplaced: null, load: null, direct: 40 / 60 });
    expect(r.load).toMatchObject({ peakKbps: null, knownFrom: null, more: null });
    expect(r.servers.find((s) => s.id === 'i2')).toMatchObject({ reportsRate: false, streams: true });
  });

  it("does not make a server that did report look silent, and keeps its numbers out of nobody else's", () => {
    const w = world();
    w.hourly({ instance: 'i1', dp: 60, ps: 1, ks: 60 * 4000, kn: 60, pt: 4000, away: 4000, home: 0 });
    w.hourly({ instance: 'i2', dp: 60, ps: 1 });
    const r = report(w);
    expect(r.silentRate).toEqual(['Plex']);
    expect(r.load.peakKbps).toBe(4000);
    expect(r.usualKbps).toBe(4000);
  });
});

describe('what the answer is measured against', () => {
  it('names the hours that show averages only, and none when the range has only full hours', () => {
    const w = world();
    // A year of full columns, with a few old hours that only have an average.
    for (let h = 200; h < 24 * 365; h += 3)
      w.hourly({ hoursAgo: h, dp: 60, ps: 1, ks: 60 * 5_000, kn: 60, pt: 5_000, away: 5_000, home: 0 });
    w.hourly({ hoursAgo: 24 * 300 + 1, dp: 60, ps: 1, ks: 60 * 5_000, kn: 60 });
    // Viewed over 7 days (all hours there are full), the old average-only hour is not in range: no note.
    expect(report(w, 7).load.averageOnlyUntil).toBeNull();
    expect(report(w, 30).load.averageOnlyUntil).toBeNull();
    // Over a year it is in range, and the note runs to the end of that hour.
    expect(report(w, 365).load.averageOnlyUntil).toBe(new Date((nowHour - 24 * 300) * HOUR).toISOString());
  });

  it('counts every time it was nearly full, not only the newest few, and says when the last one ended', () => {
    const w = world();
    w.settings({ uplinkKbps: 50_000, servers: {} });
    // Eight separate hours at 90 %, and one run of three hours at 95 % a little later.
    for (const h of [100, 90, 80, 70, 60, 50, 40, 30])
      w.hourly({ hoursAgo: h, dp: 60, ps: 3, ks: 60 * 45_000, kn: 60, pt: 45_000, away: 45_000, home: 0 });
    for (const h of [12, 11, 10])
      w.hourly({ hoursAgo: h, dp: 60, ps: 3, ks: 60 * 47_500, kn: 60, pt: 47_500, away: 47_500, home: 0 });
    const r = report(w, 30);
    expect(r.load.nearFullTimes).toBe(9);
    expect(r.load.nearFullHours).toBe(11);
    expect(r.load.spells).toHaveLength(5);
    const newest = r.load.spells[0]!;
    expect(newest.hours).toBe(3);
    expect(newest.toAt).toBe(new Date((nowHour - 10) * HOUR).toISOString());
  });

  it('is full when one line is full, though the sum of the lines is not', () => {
    const w = world();
    // Jellyfin has a line of its own at 20 Mbit/s and runs it full; Plex is idle on the shared 100 Mbit/s.
    w.settings({ uplinkKbps: 100_000, servers: { i1: 20_000 } });
    w.hourly({ hoursAgo: 6, dp: 60, ps: 3, ks: 60 * 19_000, kn: 60, pt: 19_000, away: 19_000, home: 0 });
    w.hourly({
      instance: 'i2',
      hoursAgo: 6,
      dp: 60,
      ps: 1,
      ks: 60 * 1_000,
      kn: 60,
      pt: 1_000,
      away: 1_000,
      home: 0,
    });
    const r = report(w);
    expect(r.uplink.lines).toBe(2);
    // Not 20 of 120 Mbit/s (17 %): the fullest line decides.
    expect(r.load.limitKbps).toBe(20_000);
    expect(r.load.share).toBeCloseTo(0.95);
    expect(r.load.line).toEqual(['Jellyfin']);
    expect(r.load.more).toBe(0);
    expect(r.load.nearFullTimes).toBe(1);
    expect(bucketOf(r, 6).worst).toBeCloseTo(0.95);
    // One server alone has one line.
    expect(report(w, 7, 'i2').uplink.lines).toBe(1);
  });
});

describe('load on the upload', () => {
  it('splits the average by place and takes the busiest minute as the load', () => {
    const w = world();
    // 60 minutes, two streams: one at home (6 000) and one outside (4 000), the busiest minute 10 000 in total.
    w.hourly({
      hoursAgo: 5,
      dp: 120,
      ps: 2,
      ks: 60 * 10_000,
      kn: 120,
      pt: 10_000,
      away: 4_000,
      home: 60 * 6_000,
    });
    const r = report(w);
    const b = bucketOf(r, 5);
    expect(b.home).toBe(6_000);
    expect(b.away).toBe(4_000);
    expect(b.unplaced).toBe(0);
    expect(b.load).toBe(4_000);
    expect(b.peakStreams).toBe(2);
    expect(r.load.peakKbps).toBe(4_000);
    expect(r.load.peakTotalKbps).toBe(10_000);
    expect(r.peakStreams.streams).toBe(2);
  });

  it('shows hours folded before the split was kept as their own part, without a load', () => {
    const w = world();
    w.hourly({ hoursAgo: 40, dp: 60, ps: 1, ks: 60 * 5_000, kn: 60 });
    w.hourly({ hoursAgo: 5, dp: 60, ps: 1, ks: 60 * 5_000, kn: 60, pt: 5_000, away: 5_000, home: 0 });
    const r = report(w);
    expect(bucketOf(r, 40)).toMatchObject({ unplaced: 5_000, away: 0, home: 0, load: null });
    // The load is known from the first hour that has it, and the older hour is not counted as room.
    expect(r.load.knownFrom).toBe(new Date((nowHour - 5) * HOUR).toISOString());
    expect(r.load.peakKbps).toBe(5_000);
  });

  it('says how many more streams fit, and when it was nearly full', () => {
    const w = world();
    w.settings({ uplinkKbps: 50_000, servers: {} });
    // A usual stream is 8 Mbit/s. The busiest hour carried 41 Mbit/s, which is 82 % of the upload.
    w.hourly({ hoursAgo: 30, dp: 60, ps: 1, ks: 60 * 8_000, kn: 60, pt: 8_000, away: 8_000, home: 0 });
    w.hourly({ hoursAgo: 6, dp: 300, ps: 5, ks: 60 * 41_000, kn: 300, pt: 41_000, away: 41_000, home: 0 });
    let r = report(w);
    expect(r.uplink.kbps).toBe(50_000);
    expect(r.load.share).toBeCloseTo(0.82);
    expect(r.usualKbps).toBe(Math.round((60 * 8_000 + 60 * 41_000) / (60 + 300)));
    expect(r.load.more).toBe(Math.floor((50_000 - 41_000) / r.usualKbps!));
    expect(r.load.nearFullHours).toBe(0);
    // A second, fuller evening: two hours in a row at 92 % and 100 %.
    w.hourly({ hoursAgo: 3, dp: 300, ps: 6, ks: 60 * 46_000, kn: 300, pt: 46_000, away: 46_000, home: 0 });
    w.hourly({ hoursAgo: 2, dp: 300, ps: 6, ks: 60 * 50_000, kn: 300, pt: 50_000, away: 50_000, home: 0 });
    r = report(w);
    expect(r.load.nearFullHours).toBe(2);
    expect(r.load.spells).toHaveLength(1);
    expect(r.load.spells[0]).toMatchObject({ hours: 2, peakKbps: 50_000, share: 1 });
    expect(r.load.spells[0]!.fromAt).toBe(new Date((nowHour - 3) * HOUR).toISOString());
    expect(r.load.more).toBe(0);
  });

  it('takes the usual stream from the streams that leave home, so a 4K player on the sofa does not shrink the answer', () => {
    const w = world();
    w.settings({ uplinkKbps: 30_000, servers: {} });
    // An hour with a 22 Mbit/s stream at home and a 4 Mbit/s one outside, 60 minutes each.
    w.hourly({
      hoursAgo: 4,
      dp: 120,
      ps: 2,
      ks: 60 * 26_000,
      kn: 120,
      pt: 26_000,
      away: 4_000,
      home: 60 * 22_000,
      hn: 60,
    });
    const r = report(w);
    expect(r.usualKbps).toBe(4_000);
    expect(r.load.more).toBe(Math.floor((30_000 - 4_000) / 4_000));
    // With no stream that left home, any stream is the guide.
    const lan = world();
    lan.hourly({
      hoursAgo: 4,
      dp: 60,
      ps: 1,
      ks: 60 * 22_000,
      kn: 60,
      pt: 22_000,
      away: 0,
      home: 60 * 22_000,
    });
    expect(report(lan).usualKbps).toBe(22_000);
  });

  it('never says how many fit without an upload speed, a load or a usual rate', () => {
    const w = world();
    w.hourly({ hoursAgo: 6, dp: 60, ps: 1, ks: 60 * 8_000, kn: 60, pt: 8_000, away: 8_000, home: 0 });
    expect(report(w).load).toMatchObject({ peakKbps: 8_000, share: null, more: null, spells: [] });
  });

  it('adds the busiest minute of several servers and says it is at most, for one server it is exact', () => {
    const w = world();
    w.hourly({
      instance: 'i1',
      hoursAgo: 5,
      dp: 60,
      ps: 2,
      ks: 60 * 4_000,
      kn: 60,
      pt: 4_000,
      away: 4_000,
      home: 0,
    });
    w.hourly({
      instance: 'i2',
      hoursAgo: 5,
      dp: 60,
      ps: 3,
      ks: 60 * 6_000,
      kn: 60,
      pt: 6_000,
      away: 6_000,
      home: 0,
    });
    const both = report(w);
    expect(bucketOf(both, 5)).toMatchObject({ load: 10_000, atMost: true, peakStreams: 5 });
    expect(both.peakStreams).toMatchObject({ streams: 5, atMost: true });
    const one = report(w, 7, 'i2');
    expect(bucketOf(one, 5)).toMatchObject({ load: 6_000, atMost: false, peakStreams: 3 });
    expect(one.server).toBe('i2');
    expect(one.peakStreams).toMatchObject({ streams: 3, atMost: false });
  });

  it('does not count a server with an unknown load as room: the hour has no load', () => {
    const w = world();
    // One server measured, the other folded before the split was kept.
    w.hourly({
      instance: 'i1',
      hoursAgo: 5,
      dp: 60,
      ps: 1,
      ks: 60 * 4_000,
      kn: 60,
      pt: 4_000,
      away: 4_000,
      home: 0,
    });
    w.hourly({ instance: 'i2', hoursAgo: 5, dp: 60, ps: 1, ks: 60 * 4_000, kn: 60 });
    const r = report(w);
    expect(bucketOf(r, 5).load).toBeNull();
    expect(r.load.peakKbps).toBeNull();
  });

  it('reads the hours that are not folded yet from the minutes', () => {
    const w = world();
    // The current hour, still being written: one play at home and one outside, 20 minutes each.
    w.play({ hoursAgo: 0.5, minutes: 20, samples: 20, kbps: 6_000, kind: 'private' });
    w.play({ hoursAgo: 0.5, minutes: 20, samples: 20, kbps: 3_000, kind: 'public', instance: 'i2' });
    const r = report(w);
    expect(r.streamMinutes).toBe(40);
    expect(bucketOf(r, 0).load).toBe(3_000);
    expect(r.load.peakKbps).toBe(3_000);
    expect(r.load.peakTotalKbps).toBe(9_000);
    // And an hour that is folded is not counted twice.
    const hour = Math.floor((NOW - 0.5 * HOUR) / HOUR);
    w.sqlite
      .prepare(
        "insert into stream_hourly (instance_id, hour, direct_play_min, kbps_sum, kbps_n, peak_streams) values ('i1', ?, 99, 99, 99, 9)",
      )
      .run(hour);
    expect(report(w, 7, 'i1').streamMinutes).toBe(99);
  });
});

describe('streams at once by delivery', () => {
  it('averages the minutes over the bucket, and leaves it unknown when the servers did not say how', () => {
    const w = world();
    w.hourly({ hoursAgo: 5, dp: 30, ds: 15, tc: 15, ps: 2 });
    w.hourly({ hoursAgo: 8, ps: 1, ks: 100, kn: 1 });
    const r = report(w);
    expect(bucketOf(r, 5)).toMatchObject({ direct: 0.5, repackaged: 0.25, converted: 0.25 });
    // Streams ran, but no minute says how they were delivered: not "none".
    expect(bucketOf(r, 8)).toMatchObject({ direct: null, repackaged: null, converted: null });
  });

  it('puts a month in six-hour buckets that add up', () => {
    const w = world();
    for (let h = 5; h < 11; h++) w.hourly({ hoursAgo: h, dp: 60, ps: 1 });
    const r = report(w, 30);
    expect(r.bucketHours).toBe(6);
    // The bucket in which recording began averages the hours it has a record for, not the whole six.
    expect(bucketOf(r, 10).direct).toBe(1);
    // A later bucket mixes busy and quiet hours: 2 busy hours of its 6.
    expect(bucketOf(r, 5).direct).toBeCloseTo(2 / 6, 5);
  });
});

describe('the hours of the week', () => {
  it("finds the busiest hour by the viewer's clock", () => {
    const w = world();
    // 15 June 2026 is a Monday. Seven days back: the previous Monday is also in range; each came with 4 streams at 20:00 UTC.
    for (const days of [1, 8]) {
      const hour = Math.floor((Date.UTC(2026, 5, 15, 20) - days * DAY) / HOUR);
      w.sqlite
        .prepare(
          "insert into stream_hourly (instance_id, hour, direct_play_min, kbps_sum, kbps_n, peak_streams) values ('i1', ?, 60, 1, 1, 4)",
        )
        .run(hour);
    }
    // 14 June 2026 20:00 UTC is a Sunday, and 22:00 in a UTC+2 viewer's day.
    const utc = report(w, 30);
    // Recording began on the first of the two Sundays: only the Sundays since then are counted, and both had 4
    // streams at 20:00, so the average is 4 (not 4 spread over the 4 Sundays of a month, most before any record).
    expect(utc.busiest).toMatchObject({ weekday: 6, hour: 20, streams: 4, times: 2 });
    expect(utc.week[6]![20]).toBe(4);
    const plus2 = report(w, 30, null, 120);
    expect(plus2.busiest).toMatchObject({ weekday: 6, hour: 22 });
    // A viewer whose evening is already Monday morning sees the next weekday.
    const plus5 = report(w, 30, null, 300);
    expect(plus5.busiest).toMatchObject({ weekday: 0, hour: 1 });
  });

  it('is empty without streams', () => {
    expect(report(world(), 30).busiest).toBeNull();
  });

  it('does not count the time before the first record as quiet, in the week or in the charts', () => {
    const w = world();
    const hour = nowHour - 3 * 24; // the first hour anything was recorded: three days ago
    w.sqlite
      .prepare(
        "insert into stream_hourly (instance_id, hour, direct_play_min, kbps_sum, kbps_n, peak_streams) values ('i1', ?, 60, 6000, 60, 2)",
      )
      .run(hour);
    const r = report(w, 30);
    expect(r.busiest!.times).toBe(1);
    expect(r.busiest!.streams).toBe(2);
    // Six-hour buckets of the days before the record are unknown, not zero; after it they are known.
    const before = r.buckets.filter((b) => Date.parse(b.from) + 6 * HOUR <= hour * HOUR);
    expect(before.length).toBeGreaterThan(40);
    for (const b of before) expect([b.away, b.load, b.direct]).toEqual([null, null, null]);
    expect(bucketOf(r, 10).direct).toBe(0);
    expect(bucketOf(r, 3 * 24).direct).not.toBeNull();
  });
});

describe('where players are', () => {
  it('counts plays by the class of the address and names servers that report none', () => {
    const w = world();
    w.play({ kind: 'private' });
    w.play({ kind: 'loopback' });
    w.play({ kind: 'public' });
    w.play({ kind: 'cgnat' });
    w.play({ kind: 'reserved' });
    w.play({ kind: null });
    w.play({ instance: 'i2', kind: null });
    const r = report(w);
    expect(r.places).toEqual({ home: 2, outside: 2, unknown: 3 });
    // The second server has plays and none has a place; the first does.
    expect(r.placeSilent).toEqual(['Plex']);
  });
  it('returns the class and never the address', () => {
    const w = world();
    w.play({ kind: 'public', address: '203.0.113.77' });
    expect(JSON.stringify(report(w))).not.toContain('203.0.113.77');
    expect(
      JSON.stringify(
        movedReport({ db: w.db, now: new Date(NOW), servers: SERVERS }, { days: 7, tz: 0, server: null }),
      ),
    ).not.toContain('203.0.113.77');
  });
});

describe('the upload speed that applies', () => {
  it('gives a server with its own speed a line of its own, and the rest the shared line once', () => {
    const w = world();
    w.settings({ uplinkKbps: 100_000, servers: { i1: 20_000 } });
    expect(report(w).uplink).toEqual({ kbps: 120_000, shared: 100_000, missing: [], lines: 2 });
    expect(report(w, 7, 'i1').uplink.kbps).toBe(20_000);
    expect(report(w, 7, 'i2').uplink.kbps).toBe(100_000);
    expect(report(w).servers.find((s) => s.id === 'i1')!.uplinkKbps).toBe(20_000);
  });
  it('names the server that has no speed when that is why the upload is not known', () => {
    const w = world();
    w.settings({ uplinkKbps: null, servers: { i1: 20_000 } });
    expect(report(w).uplink).toEqual({ kbps: null, shared: null, missing: ['Plex'], lines: 1 });
    expect(report(w, 7, 'i1').uplink.kbps).toBe(20_000);
  });
  it('ignores a stored value that is not wholesome', () => {
    const w = world();
    w.settings({ uplinkKbps: -1, servers: { i1: 'fast' } });
    expect(report(w).uplink.kbps).toBeNull();
  });
});

describe('how far back the held times go', () => {
  it('says where the record of held downloads begins when the range is longer than Wardarr keeps it', () => {
    const w = world();
    expect(report(w, 30).heldFrom).toBeNull();
    const r = report(w, 365);
    expect(Date.parse(r.heldFrom!)).toBe(NOW - 90 * DAY);
    expect(r.sampleKeepDays).toBe(14);
  });
});

describe('when downloads were held back', () => {
  it('lists the episodes of the range, with the names of what was held', () => {
    const w = world();
    const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();
    const r = report(w, 7, null, 0, {
      held: [
        { start: at(3), end: at(2), targets: [{ name: 'SABnzbd' }] },
        { start: at(1), end: null, targets: [{ name: 'SABnzbd' }, { name: 'Tdarr' }] },
        { start: at(24 * 30), end: at(24 * 30 - 1), targets: [{ name: 'SABnzbd' }] },
      ],
    });
    expect(r.held).toEqual([
      { from: at(3), to: at(2), names: ['SABnzbd'] },
      { from: at(1), to: null, names: ['SABnzbd', 'Tdarr'] },
    ]);
  });
});

describe('what people moved', () => {
  const moved = (w: World, days = 30, server: string | null = null) =>
    movedReport({ db: w.db, now: new Date(NOW), servers: SERVERS }, { days, tz: 0, server });

  it('says how many days of plays are kept, so a longer range is known to be cut short', () => {
    const w = world();
    // The default keeps a year; a short setting keeps less; 0 keeps everything.
    expect(moved(w, 365).keptDays).toBe(365);
    const keep = (days: number) =>
      w.sqlite
        .prepare('insert or replace into stream_settings (id, config) values (1, ?)')
        .run(JSON.stringify({ historyKeepDays: days, sampleKeepDays: 14 }));
    keep(30);
    expect(moved(w, 90).keptDays).toBe(30);
    keep(0);
    expect(moved(w, 90).keptDays).toBeNull();
  });

  it('integrates the minutes that are kept, and says so', () => {
    const w = world();
    // 60 minutes at 8 000 kbit/s = 8 000 × 60 × 60 / 8 bytes = 3.6 GB.
    w.play({ user: 'Ada', minutes: 60, samples: 60, kbps: 8_000, kind: 'private' });
    const r = moved(w);
    expect(r.people).toHaveLength(1);
    expect(r.people[0]).toMatchObject({
      name: 'Ada',
      plays: 1,
      measuredBytes: 8_000 * 60 * 7_500,
      estimatedBytes: 0,
      unknownPlays: 0,
    });
    expect(r.where).toEqual([
      expect.objectContaining({ place: 'home', plays: 1, bytes: r.people[0]!.bytes, estimatedBytes: 0 }),
    ]);
  });

  it('scales a play whose server did not report every minute, and skips paused minutes', () => {
    const w = world();
    // 10 minutes measured at 6 000, 10 more with no rate, 10 paused: 20 active minutes at the measured mean.
    const id = w.play({ minutes: 30, samples: 10, kbps: 6_000 });
    for (let m = 10; m < 20; m++)
      w.sqlite
        .prepare(
          'insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, null, 0, 0)',
        )
        .run(id, m + 1_000_000);
    for (let m = 20; m < 30; m++)
      w.sqlite
        .prepare(
          'insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, null, 1, 0)',
        )
        .run(id, m + 1_000_000);
    expect(moved(w).total.measuredBytes).toBe(6_000 * 20 * 7_500);
  });

  it('estimates a play whose minutes are gone from the file rate when it was passed through, else the server mean', () => {
    const w = world();
    // Older than the minutes that are kept: 20 days. One direct play with the file's rate, one converted with none.
    w.play({ user: 'Ada', hoursAgo: 24 * 20, minutes: 60, method: 'directPlay', sourceKbps: 8_000 });
    w.play({ user: 'Bob', hoursAgo: 24 * 20, minutes: 60, method: 'videoTranscode' });
    w.play({ user: 'Cy', hoursAgo: 24 * 20, minutes: 60, method: null });
    // The server's average rate over the range: 4 000 kbit/s.
    w.hourly({ hoursAgo: 24 * 20, dp: 60, ps: 1, ks: 60 * 4_000, kn: 60 });
    // And one recent play with minutes, which sets where the record begins.
    w.play({ user: 'Dee', minutes: 10, samples: 10, kbps: 1_000 });
    const r = moved(w, 90);
    const by = (name: string) => r.people.find((p) => p.name === name)!;
    expect(by('Ada')).toMatchObject({ measuredBytes: 0, estimatedBytes: 8_000 * 125 * 3_600 });
    expect(by('Bob')).toMatchObject({ measuredBytes: 0, estimatedBytes: 4_000 * 125 * 3_600 });
    expect(by('Cy').estimatedBytes).toBe(4_000 * 125 * 3_600);
    expect(by('Dee')).toMatchObject({ estimatedBytes: 0, measuredBytes: 1_000 * 10 * 7_500 });
    expect(r.total.estimatedBytes).toBe(8_000 * 125 * 3_600 + 2 * 4_000 * 125 * 3_600);
  });

  it('counts a play it has no rate for apart, and adds nothing for it', () => {
    const w = world();
    w.play({ user: 'Ada', hoursAgo: 24 * 20, method: 'videoTranscode' });
    w.play({ user: 'Dee', minutes: 10, samples: 10, kbps: 1_000 });
    const r = moved(w, 90);
    expect(r.people.find((p) => p.name === 'Ada')).toMatchObject({ bytes: 0, unknownPlays: 1, plays: 1 });
    expect(r.total.unknownPlays).toBe(1);
    expect(r.where.find((x) => x.place === 'unknown')!.unknownPlays).toBe(1);
  });

  it('puts the accounts of one person together, lists the biggest and sums the rest', () => {
    const w = world();
    w.sqlite.prepare("insert into viewers (id, name) values (1, 'Ada Lovelace')").run();
    w.sqlite
      .prepare(
        "insert into viewer_accounts (viewer_id, kind, instance_id, account) values (1, 'media', 'i1', 'ada'), (1, 'media', 'i2', 'ada_plex')",
      )
      .run();
    w.play({ user: 'ada', samples: 10, minutes: 10, kbps: 2_000 });
    w.play({ user: 'ada_plex', instance: 'i2', samples: 10, minutes: 10, kbps: 2_000 });
    for (let i = 0; i < 14; i++) w.play({ user: `Guest ${i}`, samples: 5, minutes: 5, kbps: 100 + i });
    const r = moved(w);
    expect(r.people[0]).toMatchObject({ viewerId: 1, name: 'Ada Lovelace', plays: 2 });
    expect(r.people).toHaveLength(12);
    expect(r.others.people).toBe(3);
    expect(r.others.plays).toBe(3);
    expect(r.total.plays).toBe(16);
    expect(r.people.reduce((s, p) => s + p.bytes, 0) + r.others.bytes).toBe(r.total.bytes);
  });

  it('filters by server and reads nothing outside the range', () => {
    const w = world();
    w.play({ user: 'Ada', instance: 'i1', samples: 5, minutes: 5, kbps: 1_000 });
    w.play({ user: 'Bob', instance: 'i2', samples: 5, minutes: 5, kbps: 1_000 });
    w.play({ user: 'Old', hoursAgo: 24 * 40, samples: 5, minutes: 5, kbps: 1_000 });
    expect(moved(w, 30, 'i2').people.map((p) => p.name)).toEqual(['Bob']);
    expect(moved(w, 30).total.plays).toBe(2);
    expect(moved(w, 90).total.plays).toBe(3);
  });

  it('is empty without plays', () => {
    const r = moved(world());
    expect(r.people).toEqual([]);
    expect(r.total).toMatchObject({ plays: 0, bytes: 0 });
    expect(r.measuredFrom).toBeNull();
  });
});

// ---------------------------------------------------------------------- the routes

const fakeMedia = defineAdapter({
  id: 'deliverymedia',
  name: 'Delivery Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['sessions'],
  create: () => ({ testConnection: async () => ({ version: '1.0.0' }), sessions: async () => [] }),
});

describe('who may ask, and what may be saved', () => {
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
      payload: {
        adapter: 'deliverymedia',
        name: 'Main server',
        baseUrl: 'http://x.example.test',
        fields: {},
      },
    });
    server = res.json().id as string;
  });
  afterAll(async () => t.close());
  const get = (headers: Record<string, string>, url: string) => t.app.inject({ method: 'GET', url, headers });
  const put = (headers: Record<string, string>, payload: unknown) =>
    t.app.inject({ method: 'PUT', url: '/api/delivery/settings', headers, payload: payload as never });

  it('answers admins, and nobody else', async () => {
    for (const url of ['/api/delivery', '/api/delivery/moved', '/api/delivery/settings']) {
      expect((await get(admin, url)).statusCode, url).toBe(200);
      expect((await get(viewer, url)).statusCode, url).toBe(403);
      expect((await get({}, url)).statusCode, url).toBe(401);
    }
    expect((await put(viewer, { uplinkKbps: 50_000, servers: {} })).statusCode).toBe(403);
    expect((await put({ 'x-wardarr-request': '1' }, { uplinkKbps: 50_000, servers: {} })).statusCode).toBe(
      401,
    );
  });

  it('takes the four ranges and a connected server, nothing else', async () => {
    for (const days of [7, 30, 90, 365]) {
      const r = (await get(admin, `/api/delivery?days=${days}&tz=60`)).json();
      expect(r.days).toBe(days);
      expect(r.servers.map((s: { id: string }) => s.id)).toEqual([server]);
    }
    for (const bad of [
      'days=0',
      'days=8',
      'days=366',
      'days=x',
      'tz=900',
      'tz=1.5',
      'server=' + 'x'.repeat(65),
    ])
      expect((await get(admin, `/api/delivery?${bad}`)).statusCode, bad).toBe(400);
    expect((await get(admin, '/api/delivery?server=nope')).statusCode).toBe(404);
    expect((await get(admin, '/api/delivery/moved?server=nope')).statusCode).toBe(404);
    expect((await get(admin, `/api/delivery?server=${server}`)).json().server).toBe(server);
  });

  it('saves a wholesome upload speed, and refuses everything else without changing what was saved', async () => {
    expect((await get(admin, '/api/delivery/settings')).json().settings).toEqual({
      uplinkKbps: null,
      servers: {},
    });
    const ok = await put(admin, { uplinkKbps: 50_000, servers: { [server]: 20_000 } });
    expect(ok.statusCode).toBe(200);
    expect((await get(admin, '/api/delivery/settings')).json().settings).toEqual({
      uplinkKbps: 50_000,
      servers: { [server]: 20_000 },
    });
    expect((await get(admin, '/api/delivery')).json().uplink).toEqual({
      kbps: 20_000,
      shared: 50_000,
      missing: [],
      lines: 1,
    });
    for (const bad of [
      { uplinkKbps: 0, servers: {} },
      { uplinkKbps: -5, servers: {} },
      { uplinkKbps: 999, servers: {} },
      { uplinkKbps: 100_000_001, servers: {} },
      { uplinkKbps: 1.5, servers: {} },
      { uplinkKbps: '50', servers: {} },
      { uplinkKbps: null },
      { servers: {} },
      { uplinkKbps: 1_000, servers: { [server]: 0 } },
      { uplinkKbps: 1_000, servers: { [server]: 'fast' } },
      { uplinkKbps: 1_000, servers: {}, extra: true },
      [],
    ])
      expect((await put(admin, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    // A connection that is not there has no upload speed.
    expect((await put(admin, { uplinkKbps: 1_000, servers: { nope: 5_000 } })).statusCode).toBe(400);
    // The names every object has are not stored speeds either.
    for (const id of ['toString', 'constructor', '__proto__'])
      expect((await put(admin, { uplinkKbps: 1_000, servers: { [id]: 5_000 } })).statusCode, id).toBe(400);
    expect((await get(admin, '/api/delivery/settings')).json().settings.uplinkKbps).toBe(50_000);
    // A speed stored for a server that is not connected (switched off, removed) survives a save from the form,
    // which does not list it, and does not make the save fail.
    const { db } = t;
    saveDeliverySettings(
      db,
      { uplinkKbps: 50_000, servers: { [server]: 20_000, gone: 8_000 } },
      new Date().toISOString(),
    );
    expect((await put(admin, { uplinkKbps: 60_000, servers: { [server]: 25_000 } })).statusCode).toBe(200);
    expect((await get(admin, '/api/delivery/settings')).json().settings).toEqual({
      uplinkKbps: 60_000,
      servers: { [server]: 25_000, gone: 8_000 },
    });
    expect((await get(admin, '/api/delivery')).json().servers.map((s: { id: string }) => s.id)).toEqual([
      server,
    ]);
    saveDeliverySettings(db, { uplinkKbps: 50_000, servers: {} }, new Date().toISOString());
    // Clearing both is allowed: the headroom view then asks again.
    expect((await put(admin, { uplinkKbps: null, servers: {} })).statusCode).toBe(200);
    expect((await get(admin, '/api/delivery')).json().uplink).toEqual({
      kbps: null,
      shared: null,
      missing: ['Main server'],
      lines: 1,
    });
  });

  it('lists the page for admins only', async () => {
    const tabs = async (h: Record<string, string>) =>
      (await get(h, '/api/capabilities')).json().tabs as string[];
    expect(await tabs(admin)).toContain('delivery');
    expect(await tabs(viewer)).not.toContain('delivery');
    // The old page is gone from the list: Pause while streaming is a section of Delivery now.
    expect(await tabs(admin)).not.toContain('streamPause');
  });
});
