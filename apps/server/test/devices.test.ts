// Devices and client health over invented plays: the one bad client, honest
// "not enough plays", exact per-device evidence, people and addresses, new and
// shared, bounds, and who may ask.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { MAX_PLAYS } from '../src/streams/converted.js';
import { deviceDetail, devicesReport, MAX_ROWS, type DeviceFilter } from '../src/streams/devices.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0); // a Monday noon
const DAY = 86_400_000;
const now = new Date(NOW);

interface Play {
  daysAgo?: number;
  title?: string;
  method?: string | null;
  container?: string;
  video?: string;
  audio?: string;
  videoOut?: string;
  audioOut?: string;
  subtitles?: string;
  hdr?: string | null;
  resolution?: string;
  minutes?: number;
  /** Per-minute samples written (converted unless `directFirst`). */
  samples?: number;
  directFirst?: number;
  device?: string;
  app?: string;
  platform?: string;
  user?: string;
  address?: string | null;
  firstSeen?: string;
  tonemapped?: boolean;
  /** A play with no device row at all. */
  noDevice?: boolean;
}

function world() {
  const { db, sqlite } = openDatabase(':memory:');
  const devices = new Map<string, number>();
  let n = 0;
  sqlite
    .prepare(
      "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'Jellyfin', 'http://x.test')",
    )
    .run();
  const device = (name: string, app: string, platform: string, firstSeen: string) => {
    const key = `${name}|${app}|${platform}`;
    if (!devices.has(key)) {
      const r = sqlite
        .prepare(
          "insert into stream_devices (instance_id, device_key, name, client, platform, first_seen_at, last_seen_at) values ('i1', ?, ?, ?, ?, ?, 'a')",
        )
        .run(key, name, app, platform, firstSeen);
      devices.set(key, Number(r.lastInsertRowid));
    }
    return devices.get(key)!;
  };
  const add = (p: Play = {}) => {
    n++;
    const started = NOW - (p.daysAgo ?? 1) * DAY - 3 * 3_600_000 + n * 1000;
    const minutes = p.minutes ?? 60;
    const method = p.method === undefined ? 'videoTranscode' : p.method;
    const dev = p.noDevice
      ? null
      : device(
          p.device ?? 'Living room TV',
          p.app ?? 'Example TV App',
          p.platform ?? 'Android TV',
          p.firstSeen ?? new Date(NOW - 200 * DAY).toISOString(),
        );
    const r = sqlite
      .prepare(
        `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
          played_ms, transcoding, play_method, container, video_codec, audio_codec, video_codec_out,
          audio_codec_out, subtitles, hdr, resolution, client, device_ref, address, tonemapped, source, ended_at)
         values ('i1', ?, ?, ?, 'movie', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', ?)`,
      )
      .run(
        `s${n}`,
        p.user ?? 'Example Viewer',
        p.title ?? 'Example Film',
        new Date(started).toISOString(),
        new Date(started + minutes * 60_000).toISOString(),
        minutes * 60_000,
        method === 'videoTranscode' || method === 'audioTranscode' ? 1 : 0,
        method,
        p.container ?? 'mkv',
        p.video ?? 'hevc',
        p.audio ?? 'eac3',
        p.videoOut ?? (method === 'videoTranscode' ? 'h264' : null),
        p.audioOut ?? null,
        p.subtitles ?? 'none',
        p.hdr ?? null,
        p.resolution ?? '1080p',
        p.device ?? 'Living room TV',
        dev,
        p.address ?? null,
        p.tonemapped === undefined ? null : p.tonemapped ? 1 : 0,
        new Date(started + minutes * 60_000).toISOString(),
      );
    const id = Number(r.lastInsertRowid);
    for (let m = 0; m < (p.samples ?? 0); m++)
      sqlite
        .prepare('insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, ?, 0, ?)')
        .run(
          id,
          Math.floor(started / 60_000) + m,
          4000,
          m < (p.directFirst ?? 0) ? 0 : method === 'audioTranscode' ? 2 : 3,
        );
    return id;
  };
  const owners = new Map<string, { id: number; name: string }>();
  const report = (o: { days?: number; tz?: number; filter?: DeviceFilter } = {}) =>
    devicesReport(db, owners, { days: o.days ?? 30, tz: o.tz ?? 0, now, filter: o.filter });
  const detail = (id: number, o: { days?: number; tz?: number } = {}) =>
    deviceDetail(db, owners, { id, days: o.days ?? 30, tz: o.tz ?? 0, now });
  return { db, sqlite, add, owners, report, detail, devices };
}

/** Plays that make a device judged and a clean one. */
const direct = (w: ReturnType<typeof world>, device: string, n = 12, extra: Play = {}) => {
  for (let i = 0; i < n; i++) w.add({ method: 'directPlay', video: 'h264', device, ...extra });
};

describe('the one bad client', () => {
  it('names the device that causes most of the conversions, with its share, cause and own evidence', () => {
    const w = world();
    // The TV converts HEVC to H.264 for every play; it has also played H.264 directly (the target codec).
    for (let i = 0; i < 12; i++) w.add({ samples: 60, minutes: 60, video: 'hevc', daysAgo: 2 + (i % 5) });
    for (let i = 0; i < 3; i++) w.add({ method: 'directPlay', video: 'h264' });
    // A phone converts a little, and plays direct otherwise.
    for (let i = 0; i < 2; i++)
      w.add({ device: 'Phone', app: 'Phone App', platform: 'Android', samples: 30, minutes: 30 });
    direct(w, 'Phone', 10, { app: 'Phone App', platform: 'Android' });
    direct(w, 'Tablet', 8);
    const r = w.report();
    expect(r.lead.kind).toBe('dominant');
    expect(r.lead.device).toMatchObject({ name: 'Living room TV' });
    // 720 of 780 converted minutes, all at the weight of a picture.
    expect(r.lead.share).toBeCloseTo(720 / 780, 5);
    const tv = r.rows[0]!;
    expect(tv.name).toBe('Living room TV');
    expect(tv.score).toMatchObject({ judged: true, convertedPlays: 12, minutes: 720, points: 720 });
    // The plays of the last week: a week of load is counted over a week, not over the 30 days named.
    expect(tv.score.perWeek).toBeCloseTo(720, 5);
    expect(tv.convertedShare).toBeCloseTo(12 / 15, 5);
    expect(tv.main).toMatchObject({
      reason: 'video',
      videoCodec: 'hevc',
      videoCodecOut: 'h264',
      share: 1,
      plays: 12,
    });
    // The TV's own plays say it plays H.264 directly: a copy is "supported", by its own plays and on one device.
    expect(tv.main!.fix).toMatchObject({ kind: 'copy', strength: 'supported' });
    expect(tv.main!.fix.facts).toMatchObject({ n: 3, devices: 1 });
    expect(r.top.map((d) => d.name)).toEqual(['Living room TV', 'Phone']);
  });

  it('counts a week of load over the days Wardarr watched, not over how far an import reaches back', () => {
    const w = world();
    for (let i = 0; i < 12; i++) w.add({ samples: 60, minutes: 60, video: 'hevc', daysAgo: 2 + (i % 5) });
    for (let i = 0; i < 3; i++) w.add({ method: 'directPlay', video: 'h264' });
    direct(w, 'Tablet', 8);
    const first = w.report();
    const before = first.rows[0]!.score.perWeek;
    // An import that reaches back the whole range: no device, no play method, a play time it does not know.
    for (let i = 0; i < 5; i++)
      w.sqlite
        .prepare(
          `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
             played_ms, source, import_id) values ('i1', ?, 'Example Viewer', 'Old', 'movie', ?, ?, 0, 'import', 1)`,
        )
        .run(
          `imp${i}`,
          new Date(NOW - (25 + i) * DAY).toISOString(),
          new Date(NOW - (25 + i) * DAY).toISOString(),
        );
    const after = w.report();
    expect(after.rows[0]!.score.perWeek).toBeCloseTo(before as number, 5);
    expect(after.rows[0]!.score.perWeek).toBeCloseTo(720, 5);
    // Nor are they plays without a device: Converted streams leaves them out, and so does this.
    expect(after.plays.withoutDevice).toBe(first.plays.withoutDevice);
    expect(after.plays.total).toBe(first.plays.total);
  });

  it('judges a fix on this device only, never on another device of the same app', () => {
    const w = world();
    // Two devices of one app on one platform. The phone plays HEVC directly; the tablet is converted.
    for (let i = 0; i < 8; i++)
      w.add({ device: 'Tablet', app: 'One App', platform: 'Android', samples: 40, minutes: 40 });
    for (let i = 0; i < 8; i++)
      w.add({ device: 'Phone', app: 'One App', platform: 'Android', method: 'directPlay', video: 'hevc' });
    const tablet = w.report().rows.find((d) => d.name === 'Tablet')!;
    // The phone's plays do not say what the tablet can do: no "this device plays HEVC directly".
    expect(tablet.main!.fix.kind).toBe('copy');
    expect(tablet.main!.fix.strength).toBe('unconfirmed');
    expect(tablet.main!.fix.facts).toMatchObject({ other: 0, n: 0 });
  });

  it('says the codec is not what stops it when the same device plays it directly at other times', () => {
    const w = world();
    for (let i = 0; i < 6; i++) w.add({ samples: 20, minutes: 20 });
    for (let i = 0; i < 4; i++) w.add({ method: 'directPlay', video: 'hevc' });
    const tv = w.report().rows[0]!;
    expect(tv.main!.fix).toMatchObject({ kind: 'checkClient', strength: 'unconfirmed' });
    expect(tv.main!.fix.facts).toMatchObject({ n: 4, devices: 1 });
  });

  it('counts plays without a device in the whole, so a share is never of the attributed part only', () => {
    const w = world();
    for (let i = 0; i < 6; i++) w.add({ samples: 10, minutes: 10 });
    for (let i = 0; i < 6; i++) w.add({ samples: 10, minutes: 10, noDevice: true, device: 'Gone' });
    const r = w.report();
    expect(r.plays.withoutDevice).toBe(6);
    expect(r.points).toBe(120);
    expect(r.rows[0]!.loadShare).toBeCloseTo(0.5, 5);
    // 50 % is not "the one": it is dominant (>= 40 %), but the share said is the honest 50, not 100.
    expect(r.lead.share).toBeCloseTo(0.5, 5);
  });

  it('says "spread" when no device is the one', () => {
    const w = world();
    for (const d of ['A', 'B', 'C'])
      for (let i = 0; i < 6; i++) w.add({ device: d, samples: 10, minutes: 10 });
    const r = w.report();
    expect(r.lead.kind).toBe('spread');
    expect(r.lead.share).toBeCloseTo(1 / 3, 5);
  });
});

describe('what is not known stays unknown', () => {
  it('gives a device with too few plays no score and never makes it the lead', () => {
    const w = world();
    for (let i = 0; i < 3; i++) w.add({ samples: 600, minutes: 600 });
    const r = w.report();
    expect(r.rows[0]!.score).toMatchObject({ judged: false, perWeek: null, convertedPlays: 3 });
    expect(r.lead).toMatchObject({ kind: 'unjudged', device: null, share: null });
    expect(r.counts.unjudged).toBe(1);
  });

  it('never calls plays of a server that says nothing direct, converted, or a zero share', () => {
    const w = world();
    for (let i = 0; i < 9; i++) w.add({ method: null, video: 'hevc' });
    const d = w.report().rows[0]!;
    expect(d.delivery).toEqual({ direct: 0, repackaged: 0, converted: 0, unknown: 9 });
    expect(d.convertedShare).toBeNull();
    expect(d.score.judged).toBe(false);
    expect(d.score.perWeek).toBeNull();
    expect(d.main).toBeNull();
  });

  it('gives a judged device that converted nothing a real zero and no cause', () => {
    const w = world();
    direct(w, 'TV', 8);
    const d = w.report().rows[0]!;
    expect(d.score).toMatchObject({ judged: true, perWeek: 0, points: 0 });
    expect(d.convertedShare).toBe(0);
    expect(d.main).toBeNull();
    expect(w.report().lead.kind).toBe('none');
  });

  it('leaves the share of a cause unknown when its plays account for no minutes', () => {
    const w = world();
    // Converted by the flag, but every recorded minute was direct: it cost nothing and has no cause.
    for (let i = 0; i < 6; i++) w.add({ samples: 10, minutes: 10, directFirst: 10 });
    const d = w.report().rows[0]!;
    expect(d.main).toBeNull();
    expect(d.score.points).toBe(0);
    expect(w.report().lead.share).toBeNull();
  });

  it('weighs sound lightly and burned-in subtitles heaviest, and shows the parts', () => {
    const w = world();
    for (let i = 0; i < 6; i++)
      w.add({ device: 'Sound', method: 'audioTranscode', samples: 40, minutes: 40, audioOut: 'aac' });
    for (let i = 0; i < 6; i++)
      w.add({
        device: 'Burn',
        video: 'h264',
        videoOut: 'h264',
        subtitles: 'burned',
        samples: 40,
        minutes: 40,
      });
    const r = w.report();
    const burn = r.rows.find((d) => d.name === 'Burn')!;
    const sound = r.rows.find((d) => d.name === 'Sound')!;
    expect(burn.score.points).toBe(240 * 1.5);
    expect(sound.score.points).toBe(240 * 0.25);
    expect(burn.score.parts).toEqual([
      { reason: 'subtitles', plays: 6, minutes: 240, weight: 1.5, points: 360 },
    ]);
    expect(r.rules.weights.audio).toBe(0.25);
  });

  it('counts a play whose minute record is gone as its whole time, marked as an estimate', () => {
    const w = world();
    for (let i = 0; i < 6; i++) w.add({ minutes: 30 });
    const d = w.report().rows[0]!;
    expect(d.score.minutes).toBe(180);
    expect(d.score.estimatedMinutes).toBe(180);
    expect(d.main!.estimatedMinutes).toBe(180);
  });
});

describe('people, addresses, new and shared', () => {
  it('names the people who used a device, joining accounts of one person, and flags several people', () => {
    const w = world();
    w.owners.set('i1\0anna', { id: 1, name: 'Anna' });
    w.owners.set('i1\0anna2', { id: 1, name: 'Anna' });
    w.owners.set('i1\0ben', { id: 2, name: 'Ben' });
    w.add({ user: 'anna', method: 'directPlay' });
    w.add({ user: 'anna2', method: 'directPlay' });
    w.add({ user: 'ben', method: 'directPlay' });
    w.add({ user: 'unlisted', method: 'directPlay', device: 'Solo', app: 'App', platform: 'Web' });
    const r = w.report();
    const tv = r.rows.find((d) => d.name === 'Living room TV')!;
    expect(tv.people.count).toBe(2);
    expect(tv.people.list.map((p) => p.name)).toEqual(['Anna', 'Ben']);
    expect(tv.shared).toBe(true);
    const solo = r.rows.find((d) => d.name === 'Solo')!;
    expect(solo.shared).toBe(false);
    expect(solo.people.list).toEqual([{ id: null, name: 'unlisted' }]);
    expect(r.counts.shared).toBe(1);
    expect(r.rows.every((d) => !JSON.stringify(d).includes('"user"'))).toBe(true);
  });

  it('counts addresses only when they were kept, and never returns one', () => {
    const w = world();
    w.add({ method: 'directPlay', address: '203.0.113.5' });
    w.add({ method: 'directPlay', address: '203.0.113.5' });
    w.add({ method: 'directPlay', address: '198.51.100.7' });
    w.add({ method: 'directPlay', device: 'Quiet', app: 'App', platform: 'Web', address: null });
    const r = w.report();
    expect(r.rows.find((d) => d.name === 'Living room TV')!.addresses).toEqual({
      count: 2,
      withAddress: 3,
      kind: 'full',
    });
    expect(r.rows.find((d) => d.name === 'Quiet')!.addresses).toBeNull();
    const text = JSON.stringify(r) + JSON.stringify(w.detail(r.rows[0]!.id));
    expect(text).not.toContain('203.0.113');
    expect(text).not.toContain('198.51.100');
    expect(text).not.toContain('device_key');
    expect(text).not.toContain('deviceKey');
  });

  it('says a shortened address counts networks, and a fingerprint counts as an address', () => {
    const w = world();
    w.add({ method: 'directPlay', address: '203.0.113.0/24' });
    w.add({ method: 'directPlay', device: 'Other', app: 'App', platform: 'Web', address: 'h:AbCdEf' });
    const r = w.report();
    expect(r.rows.find((d) => d.name === 'Living room TV')!.addresses!.kind).toBe('network');
    expect(r.rows.find((d) => d.name === 'Other')!.addresses!.kind).toBe('full');
  });

  it('marks a device new only when it appeared in the last week and Wardarr has recorded for longer', () => {
    const w = world();
    const first = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
    w.add({ method: 'directPlay', device: 'Old', firstSeen: first(100) });
    w.add({ method: 'directPlay', device: 'Fresh', app: 'App', platform: 'Web', firstSeen: first(2) });
    w.add({ method: 'directPlay', device: 'Lastmonth', app: 'App2', platform: 'Web', firstSeen: first(20) });
    const r = w.report({ filter: 'new' });
    expect(r.rows.map((d) => d.name)).toEqual(['Fresh']);
    expect(r.counts.new).toBe(1);
    expect(r.newKnown).toBe(true);
    // A fresh install met every device a day ago: none of them is "new".
    const v = world();
    v.add({ method: 'directPlay', device: 'A', firstSeen: first(1) });
    v.add({ method: 'directPlay', device: 'B', app: 'App', platform: 'Web', firstSeen: first(1) });
    const f = v.report();
    expect(f.counts.new).toBe(0);
    expect(f.newKnown).toBe(false);
  });
});

describe('what a device plays', () => {
  it('reports the usual picture format with its share, and unknown as unknown', () => {
    const w = world();
    for (let i = 0; i < 6; i++)
      w.add({ method: 'directPlay', video: 'H265', resolution: '4K', hdr: 'HDR10', container: 'MKV' });
    for (let i = 0; i < 2; i++) w.add({ method: 'directPlay', video: 'h264', resolution: '1080p' });
    w.add({ method: 'directPlay', video: undefined as unknown as string });
    const d = w.report().rows[0]!;
    expect(d.usual).toMatchObject({ container: 'mkv', video: 'hevc', resolution: '4K', hdr: 'hdr10' });
    expect(d.usual.share).toBeCloseTo(6 / 9, 5);
  });

  it('keeps a device with no video codec at all without a "usual" format, not an empty one', () => {
    const w = world();
    sqlLessPlay(w);
    const d = w.report().rows[0]!;
    expect(d.usual.video).toBeNull();
    expect(d.usual.share).toBeNull();
  });
});

function sqlLessPlay(w: ReturnType<typeof world>) {
  const id = w.add({ method: 'directPlay' });
  w.sqlite.prepare('update stream_history set video_codec = null where id = ?').run(id);
}

describe('the list', () => {
  it('only lists devices that played in the range, newest range first, and filters', () => {
    const w = world();
    direct(w, 'In', 6, { daysAgo: 3 });
    direct(w, 'Out', 6, { daysAgo: 20, app: 'App', platform: 'Web' });
    expect(w.report({ days: 7 }).rows.map((d) => d.name)).toEqual(['In']);
    expect(
      w
        .report({ days: 30 })
        .rows.map((d) => d.name)
        .sort(),
    ).toEqual(['In', 'Out']);
    expect(w.report({ filter: 'converted' }).rows).toEqual([]);
  });

  it('orders by score, then plays, then id, and puts unjudged devices after judged ones', () => {
    const w = world();
    for (let i = 0; i < 6; i++) w.add({ device: 'Small', samples: 10, minutes: 10 });
    for (let i = 0; i < 6; i++) w.add({ device: 'Big', samples: 30, minutes: 30 });
    for (let i = 0; i < 2; i++) w.add({ device: 'Few', samples: 900, minutes: 900 });
    expect(w.report().rows.map((d) => d.name)).toEqual(['Big', 'Small', 'Few']);
  });

  it('cuts the rows at the limit and says so, while the counts still cover every device', () => {
    const w = world();
    for (let i = 0; i < MAX_ROWS + 20; i++) w.add({ method: 'directPlay', device: `d${i}`, app: `a${i}` });
    const r = w.report();
    expect(r.rows).toHaveLength(MAX_ROWS);
    expect(r.truncated).toBe(true);
    expect(r.counts.all).toBe(MAX_ROWS + 20);
  });

  it('is empty without plays, with no lead and no zero share', () => {
    const r = world().report();
    expect(r).toMatchObject({
      rows: [],
      top: [],
      counts: { all: 0 },
      lead: { kind: 'none', share: null, device: null },
    });
    expect(r.plays.total).toBe(0);
  });

  it('cleans device names the way people names are cleaned', () => {
    const w = world();
    w.add({ method: 'directPlay', device: 'Anna‮​s\tiPhone\n' });
    expect(w.report().rows[0]!.name).toBe('Annas iPhone');
    const x = world();
    x.add({ method: 'directPlay', device: '​ㅤ' });
    expect(x.report().rows[0]!.name).toBe('Device');
  });
});

describe('one device', () => {
  it('shows its profile, minutes per day, causes, titles and people', () => {
    const w = world();
    w.owners.set('i1\0anna', { id: 1, name: 'Anna' });
    for (let i = 0; i < 4; i++)
      w.add({
        user: 'anna',
        title: i % 2 ? 'Alpha' : 'Bravo',
        samples: 60,
        minutes: 60,
        daysAgo: 1,
        hdr: 'hdr10',
      });
    for (let i = 0; i < 2; i++)
      w.add({ user: 'anna', method: 'directPlay', video: 'h264', minutes: 30, daysAgo: 3 });
    w.add({ user: 'anna', method: 'directStream', video: 'h264', minutes: 20, daysAgo: 3 });
    w.add({ user: 'anna', method: 'directPlay', video: 'h264', minutes: 10, daysAgo: 0 });
    direct(w, 'Other', 6);
    const id = w.report().rows.find((d) => d.name === 'Living room TV')!.id;
    const d = w.detail(id)!;
    expect(d.profile.video.values).toEqual([
      { value: 'h264', plays: 4 },
      { value: 'hevc', plays: 4 },
    ]);
    expect(d.profile.hdr.unknown).toBe(4);
    expect(d.profile.resolution.values[0]!.value).toBe('1080p');
    expect(d.causes).toEqual([{ reason: 'video', plays: 4, minutes: 240, share: 1 }]);
    expect(d.titles.map((t) => [t.title, t.minutes])).toEqual([
      ['Alpha', 120],
      ['Bravo', 120],
    ]);
    expect(d.people).toEqual([expect.objectContaining({ id: 1, name: 'Anna', plays: 8 })]);
    expect(d.trend).toHaveLength(30);
    const byDay = new Map(d.trend.map((x) => [x.day, x]));
    expect(byDay.get('2026-06-14')).toMatchObject({ direct: 0, repackaged: 0, converted: 240 });
    expect(byDay.get('2026-06-12')).toMatchObject({ direct: 60, repackaged: 20, converted: 0 });
    // A day with no plays is a gap, not a zero.
    expect(byDay.get('2026-06-01')).toMatchObject({ direct: null, converted: null });
    expect(d.fixes[0]!.fix.kind).toBe('copy');
  });

  it('counts the direct rest of a partly converted play as direct, not converted', () => {
    const w = world();
    for (let i = 0; i < 6; i++) w.add({ samples: 60, minutes: 60, directFirst: 40, daysAgo: 1 });
    const d = w.detail(w.report().rows[0]!.id)!;
    const day = d.trend.find((x) => x.converted !== null)!;
    expect(day.converted).toBe(120);
    expect(day.direct).toBe(240);
  });

  it('shifts the days with the viewer’s offset', () => {
    const w = world();
    for (let i = 0; i < 6; i++) w.add({ method: 'directPlay', minutes: 30, daysAgo: 1 });
    const id = w.report().rows[0]!.id;
    const days = (tz: number) =>
      w
        .detail(id, { tz })!
        .trend.filter((x) => x.direct !== null)
        .map((x) => x.day);
    // Plays start about 09:00 UTC on 14 June: ten hours west of UTC they started the evening before.
    expect(days(0)).toEqual(['2026-06-14']);
    expect(days(-600)).toEqual(['2026-06-13']);
  });

  it('answers a known device that did not play in the range, and null for one that does not exist', () => {
    const w = world();
    direct(w, 'Gone', 6, { daysAgo: 100 });
    const id = (w.sqlite.prepare("select id from stream_devices where name = 'Gone'").get() as { id: number })
      .id;
    const d = w.detail(id, { days: 7 })!;
    expect(d.device).toMatchObject({ name: 'Gone', plays: 0, convertedShare: null });
    expect(d.device.score).toMatchObject({ judged: false, perWeek: null });
    expect(d.trend.every((x) => x.direct === null)).toBe(true);
    expect(w.detail(99999)).toBeNull();
  });
});

describe('what the numbers rest on', () => {
  it('counts a week of load over the days the plays cover, never over less than a week', () => {
    const w = world();
    // The first play is 20 days old: a 90-day range holds 21 days of plays (three weeks), a 7-day one a week.
    for (let i = 0; i < 6; i++) w.add({ samples: 60, minutes: 60, daysAgo: 20 - i });
    expect(w.report({ days: 90 }).rows[0]!.score.perWeek).toBeCloseTo(360 / 3, 5);
    expect(w.report({ days: 365 }).rows[0]!.score.perWeek).toBeCloseTo(360 / 3, 5);
    // Six plays within three days: a week of load over one week, not over a scaled-up fraction of it.
    const x = world();
    for (let i = 0; i < 6; i++) x.add({ samples: 60, minutes: 60, daysAgo: 1 + (i % 3) });
    expect(x.report({ days: 30 }).rows[0]!.score.perWeek).toBeCloseTo(360, 5);
  });

  it('says how much of a headline rests on whole play times, so old plays cannot win it unnoticed', () => {
    const w = world();
    // B: three recent plays whose minute record is kept: 180 converted minutes, exact.
    for (let i = 0; i < 3; i++)
      w.add({ device: 'B', app: 'B App', platform: 'Android', samples: 60, minutes: 60, daysAgo: 2 });
    direct(w, 'B', 3, { app: 'B App', platform: 'Android' });
    // A: forty plays from before the minute record began. Each converted five minutes, which nobody recorded:
    // only the whole play (120 minutes) can be counted, at most.
    for (let i = 0; i < 40; i++)
      w.add({ device: 'A', app: 'A App', platform: 'Android', minutes: 120, daysAgo: 20 + (i % 5) });
    const r = w.report();
    expect(r.lead.kind).toBe('dominant');
    expect(r.lead.device!.name).toBe('A');
    // The report says it: nearly all of the load is estimated, and the minute record reaches back two days.
    expect(r.estimated.share).toBeCloseTo(4800 / 4980, 5);
    expect(r.estimated.exactDays).toBe(2);
    const a = r.lead.device!.score;
    expect(a.estimatedPoints / a.points).toBe(1);
    expect(r.lead.device!.main!.estimatedMinutes).toBeGreaterThan(0);
    const b = r.rows.find((d) => d.name === 'B')!;
    expect(b.score.estimatedPoints).toBe(0);
    expect(b.main!.estimatedMinutes).toBe(0);
  });

  it('says "mostly" only through the share of the leading cause, which is given', () => {
    const w = world();
    // Three causes, none above one half: 180 + 180 + 150 weighted minutes.
    for (let i = 0; i < 3; i++) w.add({ samples: 60, minutes: 60, video: 'hevc' });
    for (let i = 0; i < 3; i++) w.add({ samples: 60, minutes: 60, video: 'av1' });
    for (let i = 0; i < 2; i++)
      w.add({
        samples: 50,
        minutes: 50,
        subtitles: 'burned',
        method: 'videoTranscode',
        video: 'h264',
        videoOut: 'h264',
      });
    const main = w.report().rows[0]!.main!;
    expect(main.pointShare).toBeCloseTo(180 / 510, 5);
    expect(main.pointShare!).toBeLessThanOrEqual(0.5);
  });

  it('reaches only the plays that have nothing else to convert, and only with the device’s own proof', () => {
    const w = world();
    // Eight plays convert the picture; four of them are also tone-mapped, which a copy would not stop.
    for (let i = 0; i < 4; i++) w.add({ samples: 60, minutes: 60, hdr: 'hdr10' });
    for (let i = 0; i < 4; i++) w.add({ samples: 60, minutes: 60, hdr: 'hdr10', tonemapped: true });
    for (let i = 0; i < 3; i++) w.add({ method: 'directPlay', video: 'h264' });
    const main = w.report().rows[0]!.main!;
    expect(main.fix).toMatchObject({ kind: 'copy', strength: 'supported' });
    expect(main.also).toContain('hdr');
    expect(main.reach).toBeCloseTo(0.5, 5);
    // Without a direct play of the target on this device the fix is a guess: no share is promised.
    const x = world();
    for (let i = 0; i < 6; i++) x.add({ samples: 60, minutes: 60 });
    const guess = x.report().rows[0]!.main!;
    expect(guess.fix.strength).toBe('unconfirmed');
    expect(guess.reach).toBeNull();
    // Nothing left to end when every play needs something else too.
    const y = world();
    for (let i = 0; i < 6; i++) y.add({ samples: 60, minutes: 60, hdr: 'hdr10', tonemapped: true });
    for (let i = 0; i < 3; i++) y.add({ method: 'directPlay', video: 'h264' });
    expect(y.report().rows[0]!.main!.reach).toBeNull();
  });

  it('promises no reach for a device that cannot be judged yet', () => {
    const w = world();
    // Three converted plays and one direct play of the target codec: a supported fix, but only four plays.
    for (let i = 0; i < 3; i++) w.add({ samples: 60, minutes: 60 });
    w.add({ method: 'directPlay', video: 'h264' });
    const row = w.report().rows[0]!;
    expect(row.score.judged).toBe(false);
    expect(row.main!.fix.strength).toBe('supported');
    expect(row.main!.reach).toBeNull();
  });

  it('counts a converted play that converted no minute: the filter, the row and the days agree', () => {
    const w = world();
    // Flagged as converted, and every minute of every play was direct.
    for (let i = 0; i < 5; i++) w.add({ samples: 30, minutes: 30, directFirst: 30, daysAgo: 1 });
    const r = w.report({ filter: 'converted' });
    expect(r.counts.converted).toBe(1);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.delivery.converted).toBe(5);
    expect(r.rows[0]!.score).toMatchObject({ convertedPlays: 5, points: 0 });
    const d = w.detail(r.rows[0]!.id)!;
    expect(d.causes).toEqual([]);
    expect(d.trend.find((x) => x.direct !== null)).toMatchObject({ direct: 150, converted: 0 });
  });

  it('counts the plays without a device as known, so a server that reports only those is not called silent', () => {
    const w = world();
    w.add({ noDevice: true, samples: 10, minutes: 10 });
    w.add({ noDevice: true, method: 'directPlay' });
    const r = w.report();
    expect(r.plays).toMatchObject({ total: 2, withoutDevice: 2, known: 2, converted: 1 });
  });

  it('does not let a blank account make a device look shared', () => {
    const w = world();
    direct(w, 'Living room TV', 6, { user: 'Anna' });
    w.add({ method: 'directPlay', user: '' });
    w.add({ method: 'directPlay', user: '   ' });
    const row = w.report().rows[0]!;
    expect(row.people.count).toBe(1);
    expect(row.shared).toBe(false);
  });

  it('labels devices that share a name by who plays on them, and by their number when even that is alike', () => {
    const w = world();
    direct(w, 'Phone', 6, { app: 'One App', platform: 'Android', user: 'Jonas' });
    direct(w, 'Phone', 6, { app: 'Other App', platform: 'iOS' });
    direct(w, 'Tablet', 6);
    const by = new Map(w.report().rows.map((d) => [`${d.name}|${d.app}`, d.label]));
    expect(by.get('Phone|One App')).toBe('Phone (Jonas)');
    // A person on each tells them apart (this one has only the default viewer).
    expect(by.get('Phone|Other App')).toBe('Phone (Example Viewer)');
    expect(by.get('Tablet|Example TV App')).toBe('Tablet');
    // The same person on both: the app tells them apart, without a number.
    const x = world();
    direct(x, 'Phone', 6, { app: 'One App', platform: 'Android', user: 'Jonas' });
    direct(x, 'Phone', 6, { app: 'Other App', platform: 'iOS', user: 'Jonas' });
    expect(
      x
        .report()
        .rows.map((d) => d.label)
        .sort(),
    ).toEqual(['Phone (Jonas, One App)', 'Phone (Jonas, Other App)']);
    // Nothing tells them apart but the platform: the number does, so no two labels are alike.
    const y = world();
    direct(y, 'Phone', 6, { app: 'App', platform: 'Android', user: 'Jonas' });
    direct(y, 'Phone', 6, { app: 'App', platform: 'iOS', user: 'Jonas' });
    const labels = y.report().rows.map((d) => d.label);
    expect(new Set(labels).size).toBe(2);
    expect(labels.every((l) => /^Phone \(Jonas, App\) #\d+$/.test(l))).toBe(true);
  });

  it('says how much of the load the devices hold that cannot be judged, so "nobody stands out" is not false', () => {
    const w = world();
    // A new TV: four plays, all converted, 240 weighted minutes. Too few to be judged, and it holds most of the load.
    for (let i = 0; i < 4; i++)
      w.add({ device: 'New TV', app: 'N', platform: 'Android TV', samples: 60, minutes: 60 });
    // A judged device with a smaller share.
    for (let i = 0; i < 6; i++) w.add({ device: 'Old', app: 'O', platform: 'Web', samples: 20, minutes: 20 });
    const r = w.report();
    expect(r.lead.device!.name).toBe('Old');
    expect(r.unjudged.devices).toBe(1);
    expect(r.unjudged.share).toBeCloseTo(240 / 360, 5);
    expect(r.unjudged.partialDevices).toBe(0);
    expect(r.limits).toEqual({ rows: MAX_ROWS, plays: MAX_PLAYS });
    expect(world().report().unjudged).toEqual({
      devices: 0,
      share: null,
      partialDevices: 0,
      partialShare: null,
    });
  });

  it('finds a person on a shared device by name, and says how far the minute record reaches (a day at least)', () => {
    const w = world();
    for (const u of ['a', 'b', 'c', 'd', 'e']) direct(w, 'Family TV', 2, { user: u });
    expect(w.report().rows[0]!.people.list.map((p) => p.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
    const x = world();
    x.add({ samples: 60, minutes: 60, daysAgo: 0 });
    expect(x.report().estimated.exactDays).toBe(1);
  });

  it('does not judge a device whose converted plays were cut off, instead of giving it a confident zero', () => {
    const w = world();
    // Six old converted plays of one device, under more converted plays than Wardarr reads.
    for (let i = 0; i < 6; i++)
      w.add({ device: 'Old', app: 'Old App', platform: 'Android', samples: 30, minutes: 30, daysAgo: 25 });
    w.add({ device: 'Busy', app: 'Busy App', platform: 'Android', samples: 1, minutes: 1, daysAgo: 1 });
    const busy = (
      w.sqlite.prepare("select id from stream_devices where name = 'Busy'").get() as { id: number }
    ).id;
    const insert = w.sqlite.prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
        played_ms, transcoding, play_method, container, video_codec, audio_codec, video_codec_out, subtitles,
        device_ref, source, ended_at)
       values ('i1', ?, 'u', 't', 'movie', ?, ?, 1800000, 1, 'videoTranscode', 'mkv', 'hevc', 'eac3', 'h264',
        'none', ?, 'live', ?)`,
    );
    w.sqlite.exec('begin');
    for (let i = 0; i < MAX_PLAYS + 10; i++) {
      const at = new Date(NOW - DAY + i * 1000).toISOString();
      insert.run(`bulk${i}`, at, at, busy, at);
    }
    w.sqlite.exec('commit');
    const r = w.report({ days: 90 });
    expect(r.cut).toBe(true);
    const old = r.rows.find((d) => d.name === 'Old')!;
    expect(old.score).toMatchObject({ partial: true, judged: false, perWeek: null });
    expect(r.rows.find((d) => d.name === 'Busy')!.score).toMatchObject({ partial: false, judged: true });
    // The page is told, so it can say that the devices left out could be the culprit.
    expect(r.unjudged).toMatchObject({ devices: 0, partialDevices: 1 });
    // Everything of the old device was cut: what was read holds nothing, which is not what it holds.
    expect(r.unjudged.partialShare).toBeNull();
  }, 60_000);
});

describe('cost at scale', () => {
  it('answers 100 000 plays on 20 000 devices well inside a second or two, and keeps the answer bounded', () => {
    const { db, sqlite } = openDatabase(':memory:');
    sqlite
      .prepare(
        "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
      )
      .run();
    const dev = sqlite.prepare(
      "insert into stream_devices (instance_id, device_key, name, client, platform, first_seen_at, last_seen_at) values ('i1', ?, ?, ?, ?, ?, ?)",
    );
    const play = sqlite.prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, played_ms,
        transcoding, play_method, container, video_codec, video_codec_out, resolution, client, device_ref, address, source)
       values ('i1', ?, ?, 'T', 'movie', ?, ?, 3600000, ?, ?, 'mkv', 'hevc', ?, '1080p', 'App', ?, ?, 'live')`,
    );
    sqlite.exec('begin');
    for (let d = 1; d <= 20_000; d++)
      dev.run(`k${d}`, `Device ${d}`, 'App', 'Web', new Date(NOW - 300 * DAY).toISOString(), 'a');
    for (let i = 0; i < 100_000; i++) {
      const at = new Date(NOW - (i % 360) * DAY - (i % 86_400) * 1000).toISOString();
      const converted = i % 5 === 0;
      play.run(
        `s${i}`,
        `u${i % 400}`,
        at,
        at,
        converted ? 1 : 0,
        converted ? 'videoTranscode' : 'directPlay',
        converted ? 'h264' : null,
        1 + (i % 20_000),
        `10.0.${i % 200}.1`,
      );
    }
    sqlite.exec('commit');
    const t0 = performance.now();
    const r = devicesReport(db, new Map(), { days: 365, tz: 0, now });
    const ms = performance.now() - t0;
    process.stdout.write(`devices: 100000 plays, 20000 devices, 365 days: ${Math.round(ms)} ms` + '\n');
    expect(r.counts.all).toBe(20_000);
    expect(r.rows).toHaveLength(MAX_ROWS);
    expect(r.top.length).toBeLessThanOrEqual(8);
    expect(r.cut).toBe(false);
    expect(ms).toBeLessThan(6000);
    const t1 = performance.now();
    const one = deviceDetail(db, new Map(), { id: 5, days: 365, tz: 0, now });
    process.stdout.write(`device detail, same data: ${Math.round(performance.now() - t1)} ms` + '\n');
    expect(one?.device.id).toBe(5);
    const t2 = performance.now();
    devicesReport(db, new Map(), { days: 30, tz: 0, now });
    process.stdout.write(`devices 30 days: ${Math.round(performance.now() - t2)} ms` + '\n');
  }, 60_000);

  it('reads at most 20 000 converted plays with their minute samples, says so, and stays fast', () => {
    const { db, sqlite } = openDatabase(':memory:');
    sqlite
      .prepare(
        "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
      )
      .run();
    const dev = sqlite.prepare(
      "insert into stream_devices (instance_id, device_key, name, client, platform, first_seen_at, last_seen_at) values ('i1', ?, ?, 'App', 'Web', ?, 'a')",
    );
    const play = sqlite.prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, played_ms,
        transcoding, play_method, container, video_codec, video_codec_out, resolution, client, device_ref, source)
       values ('i1', ?, 'u', 'T', 'movie', ?, ?, 1800000, 1, 'videoTranscode', 'mkv', 'hevc', 'h264', '1080p', 'App', ?, 'live')`,
    );
    const sample = sqlite.prepare(
      'insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, 4000, 0, 3)',
    );
    sqlite.exec('begin');
    for (let d = 1; d <= 400; d++) dev.run(`k${d}`, `Device ${d}`, new Date(NOW - 300 * DAY).toISOString());
    // 25 000 converted plays over 30 days, three minutes of record each: 75 000 samples.
    for (let i = 0; i < 25_000; i++) {
      const started = NOW - 29 * DAY + i * 90_000;
      const at = new Date(started).toISOString();
      const id = Number(play.run(`s${i}`, at, at, 1 + (i % 400)).lastInsertRowid);
      for (let m = 0; m < 3; m++) sample.run(id, Math.floor(started / 60_000) + m);
    }
    sqlite.exec('commit');
    const t0 = performance.now();
    const r = devicesReport(db, new Map(), { days: 30, tz: 0, now });
    const ms = performance.now() - t0;
    process.stdout.write(`devices: 25000 converted plays with 75000 samples: ${Math.round(ms)} ms` + '\n');
    expect(r.cut).toBe(true);
    expect(r.counts.all).toBe(400);
    // Every device has the same share of plays: those below nine tenths of their own are left unjudged, never zero.
    expect(r.rows.every((d) => d.score.partial === (d.score.perWeek === null))).toBe(true);
    expect(r.unjudged.partialDevices).toBe(400);
    // Nobody can be judged because of the read limit, not because plays are few: the lead says that.
    expect(r.lead.kind).toBe('cut');
    expect(r.estimated.exactDays).toBeGreaterThan(0);
    expect(ms).toBeLessThan(8000);
  }, 60_000);
});

describe('who may ask', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: Record<string, string>;
  let viewer: Record<string, string>;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await setupAdmin(t);
    await t.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
    });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-wardarr-request': '1' },
      payload: { username: 'viewer', password: 'viewer-password-1' },
    });
    viewer = authHeaders(res);
  });
  afterAll(async () => t.close());
  const get = (headers: Record<string, string>, url: string) => t.app.inject({ method: 'GET', url, headers });

  it('answers admins, and nobody else', async () => {
    const ok = await get(admin, '/api/devices');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ days: 30, rows: [], lead: { kind: 'none' } });
    expect((await get(viewer, '/api/devices')).statusCode).toBe(403);
    expect((await get({}, '/api/devices')).statusCode).toBe(401);
    expect((await get(viewer, '/api/devices/1')).statusCode).toBe(403);
    expect((await get({}, '/api/devices/1')).statusCode).toBe(401);
  });
  it('takes the four ranges and the known filters, and a device that does not exist is a 404', async () => {
    for (const days of [7, 30, 90, 365])
      expect((await get(admin, `/api/devices?days=${days}&tz=60`)).statusCode).toBe(200);
    for (const f of ['all', 'converted', 'new', 'shared'])
      expect((await get(admin, `/api/devices?filter=${f}`)).statusCode).toBe(200);
    for (const bad of [
      'days=0',
      'days=8',
      'days=366',
      'days=x',
      'tz=900',
      'tz=1.5',
      'filter=everything',
      'filter=',
    ])
      expect((await get(admin, `/api/devices?${bad}`)).statusCode).toBe(400);
    expect((await get(admin, '/api/devices/9999')).statusCode).toBe(404);
    for (const id of ['0', '-1', 'x', '1.5'])
      expect((await get(admin, `/api/devices/${id}`)).statusCode).toBe(400);
  });
  it('lists the page only for admins, and only with a media server connected', async () => {
    const tabs = async (h: Record<string, string>) =>
      (await get(h, '/api/capabilities')).json().tabs as string[];
    expect(await tabs(admin)).not.toContain('devices');
    expect(await tabs(viewer)).not.toContain('devices');
  });
});
