// Deep session capture: what a play keeps, one measurement per minute, the
// hourly rollup and the retention settings. Time is moved by hand.
import type { StreamSession } from '@wardarr/core';
import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { StreamHistoryService } from '../src/streams/history.js';

const T0 = Date.UTC(2026, 2, 28, 20, 0, 0); // a Saturday evening, the night before the clocks change
let clock = T0;
const minutes = (n: number) => n * 60_000;

const session = (over: Partial<StreamSession> = {}): StreamSession => ({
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

function setup() {
  const { db, sqlite } = openDatabase(':memory:');
  const history = new StreamHistoryService(db, { onPolled() {} } as never, () => new Date(clock));
  const all = (q: string) => sqlite.prepare(q).all() as Array<Record<string, number | string | null>>;
  return { db, sqlite, history, all };
}

beforeEach(() => {
  clock = T0;
});

describe('what a play keeps', () => {
  it('stores the file, the way it was delivered, the device and the item once', () => {
    const { history, all } = setup();
    const play = session({
      playMethod: 'directStream',
      sourceKbps: 8000,
      targetKbps: 7800,
      container: 'mkv',
      videoCodec: 'hevc',
      audioCodec: 'eac3',
      audioChannels: 6,
      subtitles: 'external',
      hdr: 'hdr10',
      library: 'Films',
      address: '203.0.113.7',
      deviceId: 'device-1',
      device: 'Living room TV',
      client: 'Example Player',
      platform: 'Android TV',
      appVersion: '1.2.3',
      item: { key: 'm1', year: 1922, imdb: 'tt0000001', tmdb: '1' },
    });
    history.record('i1', [play]);
    clock += minutes(30);
    history.record('i1', []);
    // The same film on another night, from the same device after a rename: nothing new is added.
    clock += minutes(600);
    history.record('i1', [{ ...play, id: 's2', device: 'TV (renamed)' }]);

    expect(all('select * from stream_items')).toHaveLength(1);
    const devices = all('select * from stream_devices');
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ name: 'TV (renamed)', platform: 'Android TV', app_version: '1.2.3' });
    const [row] = all('select * from stream_history order by id limit 1');
    expect(row).toMatchObject({
      play_method: 'directStream',
      source_kbps: 8000,
      peak_kbps: 7800,
      container: 'mkv',
      video_codec: 'hevc',
      audio_channels: 6,
      subtitles: 'external',
      hdr: 'hdr10',
      library: 'Films',
      address: '203.0.113.7',
      source: 'live',
    });
    expect(all('select count(*) as n from stream_history where item_ref is not null')[0]!.n).toBe(2);
  });

  it('keeps nothing it was not told, instead of a confident zero', () => {
    const { history, all } = setup();
    history.record('i1', [session()]);
    const [row] = all('select * from stream_history');
    for (const k of [
      'play_method',
      'source_kbps',
      'peak_kbps',
      'container',
      'video_codec',
      'address',
      'item_ref',
      'device_ref',
    ]) {
      expect(row![k], k).toBeNull();
    }
    expect(all('select kbps from stream_samples')[0]!.kbps).toBeNull();
  });

  it('counts a play that starts direct and converts later as converted, and fills in what comes later', () => {
    const { history, all } = setup();
    history.record('i1', [session({ playMethod: 'directPlay', targetKbps: 4000, subtitles: 'none' })]);
    clock += minutes(2);
    history.record('i1', [
      session({
        playMethod: 'videoTranscode',
        targetKbps: 2500,
        videoCodecOut: 'h264',
        subtitles: 'burned',
        hdr: 'hdr10',
        tonemapped: true,
      }),
    ]);
    clock += minutes(2);
    // Back to direct: the play stays marked as converted, and the highest bitrate stays.
    history.record('i1', [session({ playMethod: 'directPlay', targetKbps: 1000 })]);
    const [row] = all('select * from stream_history');
    expect(row).toMatchObject({
      play_method: 'videoTranscode',
      peak_kbps: 4000,
      video_codec_out: 'h264',
      subtitles: 'burned',
      tonemapped: 1,
    });
  });

  it('stores the address the privacy setting allows, and none when it allows none', () => {
    const { history, all } = setup();
    history.protectAddress = (a) => a.replace(/\.\d+$/, '.0');
    history.record('i1', [session({ address: '203.0.113.77' })]);
    expect(all('select address from stream_history')[0]!.address).toBe('203.0.113.0');
    history.protectAddress = () => null;
    history.record('i1', [session({ id: 's2', title: 'Other', address: '203.0.113.78' })]);
    expect(all("select address from stream_history where title = 'Other'")[0]!.address).toBeNull();
  });

  it('fills in ids a later play knows, and never erases what an earlier one knew', () => {
    const { history, all } = setup();
    history.record('i1', [session({ item: { key: 'm1', imdb: 'tt0000001' } })]);
    history.record('i1', []);
    history.record('i1', [session({ id: 's2', item: { key: 'm1', tmdb: '42' } })]);
    expect(all('select imdb, tmdb from stream_items')).toEqual([{ imdb: 'tt0000001', tmdb: '42' }]);
  });
});

describe('writes to the play row', () => {
  it('rewrites an open play once a minute, or at once when its state or delivery changes', () => {
    const { sqlite, history } = setup();
    let writes = 0;
    sqlite.function('count_write', () => ++writes);
    sqlite.exec('create temp trigger tw after update on stream_history begin select count_write(); end');
    history.record('i1', [session({ playMethod: 'directPlay' })]);
    for (let i = 0; i < 5; i++) {
      clock += 10_000;
      history.record('i1', [session({ playMethod: 'directPlay' })]);
    }
    expect(writes).toBe(0);
    clock += 15_000;
    history.record('i1', [session({ playMethod: 'directPlay' })]);
    expect(writes).toBe(1);
    clock += 5_000;
    history.record('i1', [session({ state: 'paused', playMethod: 'directPlay' })]);
    expect(writes).toBe(2);
    clock += 5_000;
    history.record('i1', [session({ state: 'paused', playMethod: 'videoTranscode' })]);
    expect(writes).toBe(3);
  });

  it('keeps the highest bit rate of reads that were not written', () => {
    const { history, all } = setup();
    history.record('i1', [session({ targetKbps: 2000 })]);
    clock += 10_000;
    history.record('i1', [session({ targetKbps: 9000 })]);
    clock += 10_000;
    history.record('i1', [session({ targetKbps: 3000 })]);
    // The spike was between two writes and the play ends without another one.
    history.record('i1', []);
    expect(all('select peak_kbps from stream_history')[0]!.peak_kbps).toBe(9000);
  });

  it('keeps a known \"not tone-mapped\" through later writes, and does not write on every flap of delivery', () => {
    const { sqlite, history, all } = setup();
    let writes = 0;
    sqlite.function('count_write', () => ++writes);
    sqlite.exec('create temp trigger tw after update on stream_history begin select count_write(); end');
    history.record('i1', [session({ hdr: 'hdr10', tonemapped: false, playMethod: 'directStream' })]);
    for (let i = 0; i < 6; i++) {
      clock += 10_000;
      history.record('i1', [
        session({ hdr: 'hdr10', tonemapped: false, playMethod: i % 2 ? 'directStream' : 'directPlay' }),
      ]);
    }
    expect(writes).toBe(1);
    clock += 61_000;
    history.record('i1', [session({ hdr: 'hdr10', tonemapped: false, playMethod: 'directStream' })]);
    expect(all('select tonemapped as t from stream_history')[0]!.t).toBe(0);
  });

  it('counts the time before a pause as played, and the time in a pause as not', () => {
    const { history, all } = setup();
    history.record('i1', [session()]);
    clock += 50_000;
    history.record('i1', [session({ state: 'paused' })]);
    clock += 50_000;
    history.record('i1', [session({ state: 'playing' })]);
    // 50 s were played, the next 50 s were a pause.
    expect(all('select played_ms from stream_history')[0]!.played_ms).toBe(50_000);
  });
});

describe('what the clock and the media server can do to the recorder', () => {
  it('keeps writing when the clock steps back', () => {
    const { history, all } = setup();
    history.record('i1', [session()]);
    clock -= 3_600_000;
    for (let i = 0; i < 4; i++) {
      clock += 20_000;
      history.record('i1', [session()]);
    }
    history.record('i1', []);
    const [row] = all('select started_at, ended_at from stream_history');
    expect(String(row!.ended_at) >= String(row!.started_at)).toBe(true);
  });

  it('writes a row once a minute even when no address is stored', () => {
    const { sqlite, history } = setup();
    history.protectAddress = () => null;
    let writes = 0;
    sqlite.function('count_write', () => ++writes);
    sqlite.exec('create temp trigger tw after update on stream_history begin select count_write(); end');
    for (let i = 0; i < 12; i++) {
      history.record('i1', [session({ address: '203.0.113.7' })]);
      clock += 10_000;
    }
    expect(writes).toBeLessThanOrEqual(2);
  });

  it('fills in file facts a later read has, and keeps a pause out of the bandwidth', () => {
    const { history, all } = setup();
    history.record('i1', [session({ targetKbps: 5000 })]);
    clock += 61_000;
    history.record('i1', [session({ container: 'mkv', videoCodec: 'hevc', hdr: 'dv', library: 'Films' })]);
    expect(all('select container, video_codec, hdr, library from stream_history')[0]).toEqual({
      container: 'mkv',
      video_codec: 'hevc',
      hdr: 'dv',
      library: 'Films',
    });
    clock += 61_000;
    history.record('i1', [session({ state: 'paused', targetKbps: 5000 })]);
    expect(all('select kbps from stream_samples order by minute desc limit 1')[0]!.kbps).toBeNull();
  });

  it('never lets an impossible bit rate stop the clean-up, and says so when a roll-up fails', () => {
    const { history, sqlite, all } = setup();
    history.record('i1', [session({ targetKbps: 5000 })]);
    sqlite.exec('update stream_samples set kbps = 9000000000000000000');
    sqlite.exec(
      'insert into stream_samples (play_id, minute, kbps, state, method) select play_id, minute + 1, 9000000000000000000, 0, 0 from stream_samples',
    );
    clock += 30 * 86_400_000;
    expect(() => history.prune()).toThrow();
    // Plays are still cleaned up, and the samples that were not folded are kept.
    expect(all('select count(*) as n from stream_samples')[0]!.n).toBe(2);
  });
});

describe('per-minute samples', () => {
  it('writes one sample per play and minute, however often the server is asked', () => {
    const { history, all } = setup();
    for (let i = 0; i < 12; i++) {
      history.record('i1', [session({ targetKbps: 1000 + i, playMethod: 'directPlay' })]);
      clock += 10_000;
    }
    const rows = all('select * from stream_samples order by minute');
    expect(rows).toHaveLength(2);
    // The highest bitrate of the minute is the one kept.
    expect(rows[0]!.kbps).toBe(1005);
  });

  it('keeps a stall that happens between two polls of the same minute', () => {
    const { history, all } = setup();
    history.record('i1', [session({ state: 'playing' })]);
    clock += 10_000;
    history.record('i1', [session({ state: 'buffering' })]);
    clock += 10_000;
    history.record('i1', [session({ state: 'playing' })]);
    expect(all('select state from stream_samples')).toEqual([{ state: 2 }]);
  });

  it('survives a restart in the middle of a minute and ends nothing twice', () => {
    const { db, history, all } = setup();
    history.record('i1', [session()]);
    const afterRestart = new StreamHistoryService(
      db,
      { onPolled() {} } as never,
      () => new Date(clock + 5_000),
    );
    afterRestart.record('i1', [session()]);
    expect(all('select * from stream_samples')).toHaveLength(1);
    afterRestart.record('i1', []);
    expect(all('select ended_at from stream_history')[0]!.ended_at).not.toBeNull();
  });

  it('does not grow its memory with plays that ended', () => {
    const { history } = setup();
    for (let i = 0; i < 50; i++) {
      history.record('i1', [session({ id: `s${i}`, title: `T${i}` })]);
      clock += 5_000;
      history.record('i1', []);
    }
    expect((history as unknown as { lastSample: Map<number, unknown> }).lastSample.size).toBe(0);
  });
});

describe('hourly rollup and retention', () => {
  /** Three streams for 90 minutes: two direct, one converted, one stall, over a clock-change night. */
  function evening() {
    const { history, ...rest } = setup();
    for (let m = 0; m < 90; m++) {
      history.record('i1', [
        session({ id: 'a', title: 'A', playMethod: 'directPlay', targetKbps: 5000 }),
        session({
          id: 'b',
          title: 'B',
          playMethod: 'videoTranscode',
          targetKbps: 2000,
          state: m === 10 ? 'buffering' : 'playing',
        }),
        ...(m >= 30 && m < 60
          ? [session({ id: 'c', title: 'C', playMethod: 'directStream', targetKbps: 3000 })]
          : []),
      ]);
      clock += minutes(1);
    }
    history.record('i1', []);
    return { history, ...rest };
  }

  it('folds finished hours into one row each and leaves the running hour alone', () => {
    const { history, all } = evening();
    // The evening ends at 21:30: the 21:00 hour is still running.
    history.rollup();
    const rows = all('select * from stream_hourly order by hour');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hour: T0 / 3_600_000,
      direct_play_min: 60,
      transcode_min: 60,
      direct_stream_min: 30,
      buffering_min: 1,
      peak_kbps: 5000,
      peak_streams: 3,
    });
    // 60 minutes with 2 streams at 7 000 kbit/s, 30 more with a third at 10 000.
    expect(rows[0]!.kbps_n).toBe(60 * 2 + 30);
    expect(rows[0]!.kbps_sum).toBe(60 * 7000 + 30 * 3000);
  });

  it('is idempotent and catches up after the server was off for days', () => {
    const { history, all } = evening();
    clock += 3 * 86_400_000;
    history.rollup();
    const first = all('select * from stream_hourly order by hour');
    expect(first).toHaveLength(2);
    history.rollup();
    expect(all('select * from stream_hourly order by hour')).toEqual(first);
  });

  it('drops samples after the retention but keeps the hourly sums and the plays', () => {
    const { history, all } = evening();
    expect(history.saveSettings({ sampleKeepDays: 7, historyKeepDays: 365 })).toEqual({
      sampleKeepDays: 7,
      historyKeepDays: 365,
    });
    clock += 6 * 86_400_000;
    history.prune();
    expect(all('select count(*) as n from stream_samples')[0]!.n).toBeGreaterThan(0);
    clock += 2 * 86_400_000;
    history.prune();
    expect(all('select count(*) as n from stream_samples')[0]!.n).toBe(0);
    expect(all('select count(*) as n from stream_hourly')[0]!.n).toBe(2);
    expect(all('select count(*) as n from stream_history')[0]!.n).toBe(3);
  });

  it('never loses an hour that was not rolled up yet when samples get old', () => {
    const { history, all } = evening();
    // Nothing ran for three weeks; one prune rolls up first, then deletes.
    clock += 21 * 86_400_000;
    history.prune();
    expect(all('select count(*) as n from stream_samples')[0]!.n).toBe(0);
    expect(all('select sum(direct_play_min) as n from stream_hourly')[0]!.n).toBe(90);
  });

  it('deletes old plays with their samples, unused items and devices, and keeps all with 0', () => {
    const { history, all } = setup();
    history.record('i1', [session({ item: { key: 'm1' }, deviceId: 'd1', device: 'TV' })]);
    clock += minutes(5);
    history.record('i1', []);
    clock += 400 * 86_400_000;
    history.saveSettings({ historyKeepDays: 0, sampleKeepDays: 14 });
    history.prune();
    expect(all('select count(*) as n from stream_history')[0]!.n).toBe(1);
    history.saveSettings({ historyKeepDays: 365, sampleKeepDays: 14 });
    history.prune();
    for (const t of ['stream_history', 'stream_samples', 'stream_items', 'stream_devices']) {
      expect(all(`select count(*) as n from ${t}`)[0]!.n, t).toBe(0);
    }
  });
});

describe('the migration on an existing install', () => {
  it('keeps the plays recorded before and gives them the defaults', () => {
    // A database as the last release left it: every migration but the new one, one play, then the new one.
    const dir = path.resolve(import.meta.dirname, '../drizzle');
    const files = readdirSync(dir)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f))
      .sort();
    const last = files.findIndex((f) => f.includes('session_capture'));
    expect(last).toBeGreaterThan(0);
    const raw = new Database(':memory:');
    const run = (file: string) => {
      for (const part of readFileSync(path.join(dir, file), 'utf8').split('--> statement-breakpoint'))
        raw.exec(part);
    };
    files.slice(0, last).forEach(run);
    raw
      .prepare(
        "insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at) values ('i1','s','u','Old play','movie','2026-01-01T00:00:00.000Z','2026-01-01T00:10:00.000Z')",
      )
      .run();
    run(files[last]!);
    expect(
      raw.prepare('select title, source, play_method, address, peak_kbps from stream_history').get(),
    ).toEqual({
      title: 'Old play',
      source: 'live',
      play_method: null,
      address: null,
      peak_kbps: null,
    });
    raw.close();
  });
});
