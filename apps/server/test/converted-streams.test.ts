// Converted streams: the diagnosis over invented plays, the trend from the
// hourly roll-up, honest answers for servers that say nothing, and who may ask.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { convertedReport, MAX_PLAYS } from '../src/streams/converted.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0); // a Monday noon
const DAY = 86_400_000;
const now = new Date(NOW);

interface Play {
  instance?: string;
  daysAgo?: number;
  title?: string;
  method?: string | null;
  transcoding?: boolean;
  container?: string;
  video?: string;
  audio?: string;
  videoOut?: string;
  audioOut?: string;
  subtitles?: string;
  hdr?: string | null;
  tonemapped?: boolean | null;
  source?: string;
  minutes?: number;
  /** Per-minute samples written for this play (method code for each). */
  samples?: number;
  sampleMethod?: number | null;
  /** Rate written on each converted minute, and the number of leading direct minutes (at `sourceKbps`). */
  sampleKbps?: number;
  directFirst?: number;
  sourceKbps?: number;
  peakKbps?: number;
  device?: string;
  app?: string;
  platform?: string;
  item?: string;
  /** Still running: no end time yet. */
  running?: boolean;
}

function world() {
  const { db, sqlite } = openDatabase(':memory:');
  const devices = new Map<string, number>();
  const items = new Map<string, number>();
  let n = 0;
  sqlite
    .prepare(
      "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'Jellyfin', 'http://x.test')",
    )
    .run();
  sqlite
    .prepare(
      "insert into instances (id, adapter, name, base_url) values ('i2', 'plex', 'Plex', 'http://y.test')",
    )
    .run();
  const device = (name: string, app: string, platform: string) => {
    const key = `${name}|${app}|${platform}`;
    if (!devices.has(key)) {
      const r = sqlite
        .prepare(
          "insert into stream_devices (instance_id, device_key, name, client, platform, first_seen_at, last_seen_at) values ('i1', ?, ?, ?, ?, 'a', 'a')",
        )
        .run(key, name, app, platform);
      devices.set(key, Number(r.lastInsertRowid));
    }
    return devices.get(key)!;
  };
  const item = (title: string) => {
    if (!items.has(title)) {
      const r = sqlite
        .prepare(
          "insert into stream_items (instance_id, item_key, media_type, title) values ('i1', ?, 'movie', ?)",
        )
        .run(title, title);
      items.set(title, Number(r.lastInsertRowid));
    }
    return items.get(title)!;
  };
  const add = (p: Play = {}) => {
    n++;
    const started = NOW - (p.daysAgo ?? 1) * DAY - 3 * 3_600_000 + n * 1000;
    const minutes = p.minutes ?? 60;
    const r = sqlite
      .prepare(
        `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
          played_ms, transcoding, play_method, container, video_codec, audio_codec, video_codec_out,
          audio_codec_out, subtitles, hdr, tonemapped, source_kbps, peak_kbps, client, device_ref, item_ref, source,
          ended_at)
         values (?, ?, 'Example Viewer', ?, 'movie', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.instance ?? 'i1',
        `s${n}`,
        p.title ?? 'Example Film',
        new Date(started).toISOString(),
        new Date(started + minutes * 60_000).toISOString(),
        minutes * 60_000,
        (p.transcoding ??
          (p.method === undefined || p.method === 'videoTranscode' || p.method === 'audioTranscode'))
          ? 1
          : 0,
        p.method === undefined ? 'videoTranscode' : p.method,
        p.container ?? 'mkv',
        p.video ?? 'hevc',
        p.audio ?? 'eac3',
        p.videoOut ?? null,
        p.audioOut ?? null,
        p.subtitles ?? 'none',
        p.hdr ?? null,
        p.tonemapped === undefined ? null : p.tonemapped ? 1 : 0,
        p.sourceKbps ?? null,
        p.peakKbps ?? null,
        p.device ?? 'Living room TV',
        device(p.device ?? 'Living room TV', p.app ?? 'Example TV App', p.platform ?? 'Android TV'),
        item(p.item ?? p.title ?? 'Example Film'),
        p.source ?? 'live',
        p.running ? null : new Date(started + minutes * 60_000).toISOString(),
      );
    const id = Number(r.lastInsertRowid);
    const samples = p.samples ?? 0;
    for (let m = 0; m < samples; m++) {
      const direct = m < (p.directFirst ?? 0);
      sqlite
        .prepare('insert into stream_samples (play_id, minute, kbps, state, method) values (?, ?, ?, 0, ?)')
        .run(
          id,
          Math.floor(started / 60_000) + m,
          direct ? (p.sourceKbps ?? null) : (p.sampleKbps ?? null),
          direct ? 0 : p.sampleMethod === undefined ? 3 : p.sampleMethod,
        );
    }
    return id;
  };
  const hourly = (daysAgo: number, hour: number, direct: number, stream: number, converted: number) =>
    sqlite
      .prepare(
        "insert into stream_hourly (instance_id, hour, direct_play_min, direct_stream_min, transcode_min) values ('i1', ?, ?, ?, ?)",
      )
      .run(Math.floor((NOW - daysAgo * DAY) / 3_600_000) - hour, direct, stream, converted);
  return { db, sqlite, add, hourly };
}

const report = (w: ReturnType<typeof world>, days = 30, tz = 0) => convertedReport(w.db, { days, tz, now });

describe('a server that says nothing about delivery', () => {
  it('is named, and its plays are never counted as direct or as converted', () => {
    const w = world();
    for (let i = 0; i < 5; i++) w.add({ method: null, video: 'hevc' });
    const r = report(w);
    expect(r.plays).toMatchObject({ total: 5, direct: 0, repackaged: 0, converted: 0, unknown: 5 });
    expect(r.silent).toEqual([{ instanceId: 'i1', name: 'Jellyfin', plays: 5 }]);
    expect(r.causes).toEqual([]);
    expect(r.clusters).toEqual([]);
  });
  it('is named by what it does now: old plays without a method do not make a server silent', () => {
    const w = world();
    w.add({ method: null });
    w.add({ method: 'directPlay' });
    expect(report(w).silent).toEqual([]);
    const v = world();
    v.add({ method: 'directPlay' });
    v.add({ method: null });
    expect(report(v).silent).toEqual([{ instanceId: 'i1', name: 'Jellyfin', plays: 1 }]);
  });
  it('judges by the latest finished play: one still running without a method does not make a server silent', () => {
    const w = world();
    w.add({ method: 'directPlay' });
    w.add({ method: null, running: true });
    expect(report(w).silent).toEqual([]);
    // A server whose finished plays say nothing is silent, whatever a running play says.
    const v = world();
    v.add({ method: null });
    v.add({ method: 'directPlay', running: true });
    expect(report(v).silent.map((x) => x.instanceId)).toEqual(['i1']);
    // Only a play that has not finished: too early to say.
    const u = world();
    u.add({ method: null, running: true });
    expect(report(u).silent).toEqual([]);
  });
  it('is not named when it only has imported plays, and a server that does report stays out of it', () => {
    const w = world();
    w.add({ method: null, source: 'import' });
    w.add({ instance: 'i2', method: 'directPlay' });
    expect(report(w).silent).toEqual([]);
    w.add({ method: null });
    expect(report(w).silent.map((s) => s.instanceId)).toEqual(['i1']);
  });
  it('uses the converted flag of a server that gives a flag but no method, and says it could not tell why', () => {
    const w = world();
    w.add({ method: null, transcoding: true, minutes: 20 });
    const r = report(w);
    expect(r.plays.converted).toBe(1);
    expect(r.clusters[0]).toMatchObject({ reason: 'unclear', plays: 1, minutes: 20 });
    expect(r.clusters[0]!.fix.kind).toBe('none');
  });
});

describe('no plays', () => {
  it('answers with empty lists and a full list of days that have no record, not zeros', () => {
    const w = world();
    const r = report(w, 7);
    expect(r.plays.total).toBe(0);
    expect(r.silent).toEqual([]);
    expect(r.trend).toHaveLength(7);
    expect(r.trend.every((d) => d.converted === null && d.direct === null)).toBe(true);
    expect(r.minutes).toEqual({ direct: 0, repackaged: 0, converted: 0 });
    expect(r.trend.at(-1)!.day).toBe('2026-06-15');
    expect(r.trend[0]!.day).toBe('2026-06-09');
  });
});

describe('the diagnosis', () => {
  it('ranks clusters by converted minutes and names the cause, the client and the evidence', () => {
    const w = world();
    // 14 plays of 3 titles: HEVC HDR10 converted to H.264 on one TV app that plays H.264 directly.
    for (let i = 0; i < 14; i++)
      w.add({
        title: ['Alpha', 'Bravo', 'Charlie'][i % 3],
        video: 'hevc',
        videoOut: 'h264',
        hdr: 'hdr10',
        tonemapped: true,
        minutes: 60,
        samples: 60,
        daysAgo: 2 + (i % 5),
        sourceKbps: 20000,
        peakKbps: 8000,
      });
    for (let i = 0; i < 9; i++) w.add({ video: 'h264', method: 'directPlay', title: 'Delta' });
    // A smaller, different cause on another player: burned-in subtitles.
    for (let i = 0; i < 3; i++)
      w.add({
        video: 'h264',
        videoOut: 'h264',
        subtitles: 'burned',
        device: 'Phone',
        app: 'Example Phone App',
        platform: 'Android',
        minutes: 30,
        samples: 30,
        title: `Echo ${i}`,
      });
    const r = report(w);
    expect(r.clusters.map((c) => [c.reason, c.plays, c.minutes])).toEqual([
      ['video', 14, 840],
      ['subtitles', 3, 90],
    ]);
    const first = r.clusters[0]!;
    expect(first).toMatchObject({
      client: 'Example TV App',
      platform: 'Android TV',
      videoCodec: 'hevc',
      videoCodecOut: 'h264',
      hdr: 'hdr10',
      titleCount: 3,
      also: ['hdr'],
      deviceCount: 1,
      devices: ['Living room TV'],
    });
    // The same player played H.264 directly 9 times: the suggestion is backed by its own plays.
    expect(first.fix).toMatchObject({
      kind: 'copy',
      strength: 'supported',
      facts: { codec: 'hevc', to: 'h264', n: 9 },
    });
    expect(first.titles.map((t) => t.title).sort()).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(r.causes.map((c) => [c.reason, c.plays, c.titleCount])).toEqual([
      ['video', 14, 3],
      ['subtitles', 3, 3],
    ]);
    expect(r.causes[0]!.share).toBeCloseTo(840 / 930);
    expect(r.causes[0]).toMatchObject({ minutes: 840, estimatedMinutes: 0 });
    expect(first.evidence).toMatchObject({ targetDirect: 9, sourceDirect: 0 });
    expect(r.estimatedMinutes).toBe(0);
  });

  it('does not blame the codec of a player that plays it directly, and says the suggestion is unconfirmed without proof', () => {
    const w = world();
    w.add({ video: 'hevc', videoOut: 'h264', samples: 10, minutes: 10 });
    w.add({ video: 'hevc', method: 'directPlay' });
    expect(report(w).clusters[0]!.fix).toMatchObject({ kind: 'checkClient', strength: 'unconfirmed' });
    const w2 = world();
    w2.add({ video: 'hevc', videoOut: 'h264', samples: 10, minutes: 10 });
    expect(report(w2).clusters[0]!.fix).toMatchObject({ kind: 'copy', strength: 'unconfirmed' });
  });

  it('takes proof of a codec only from the devices that were converted, not from another device of the app', () => {
    const w = world();
    // The tablet was converted; the phone of the same app plays HEVC directly. That says nothing about the tablet.
    w.add({
      video: 'hevc',
      videoOut: 'h264',
      app: 'Pool App',
      platform: 'Box',
      device: 'Tablet',
      title: 'a',
    });
    w.add({
      video: 'hevc',
      method: 'directPlay',
      app: 'Pool App',
      platform: 'Box',
      device: 'Phone',
      title: 'b',
    });
    const a = report(w).clusters[0]!;
    expect(a.evidence).toMatchObject({ sourceDirect: 0, otherSourceDirect: 1, otherSourceDirectDevices: 1 });
    expect(a.fix).toMatchObject({ kind: 'copy', strength: 'unconfirmed', facts: { other: 1 } });
    // The converted device itself played it directly at another time: that is proof.
    w.add({
      video: 'hevc',
      method: 'directPlay',
      app: 'Pool App',
      platform: 'Box',
      device: 'Tablet',
      title: 'c',
    });
    const b = report(w).clusters[0]!;
    expect(b.evidence).toMatchObject({ sourceDirect: 1, sourceDirectDevices: 1, otherSourceDirect: 1 });
    expect(b.fix.kind).toBe('checkClient');
    // Sound follows the same rule.
    const v = world();
    v.add({
      method: 'audioTranscode',
      audio: 'eac3',
      audioOut: 'aac',
      app: 'Pool App',
      platform: 'Box',
      device: 'Tablet',
    });
    v.add({
      method: 'directPlay',
      audio: 'eac3',
      app: 'Pool App',
      platform: 'Box',
      device: 'Phone',
      title: 'b',
    });
    expect(report(v).clusters[0]!.fix).toMatchObject({
      kind: 'copy',
      strength: 'unconfirmed',
      facts: { other: 1 },
    });
  });

  it('counts only the minutes the server converted, and falls back to the whole play without samples', () => {
    const w = world();
    // 40 minutes of a 90 minute play were converted (it started direct).
    const id = w.add({ videoOut: 'h264', minutes: 90, samples: 0 });
    for (let m = 0; m < 90; m++)
      w.sqlite
        .prepare('insert into stream_samples (play_id, minute, state, method) values (?, ?, 0, ?)')
        .run(id, 1_000_000 + m, m < 50 ? 0 : 3);
    w.add({ videoOut: 'h264', minutes: 30, samples: 0, title: 'Older' });
    const r = report(w);
    expect(r.clusters[0]).toMatchObject({ plays: 2, minutes: 70 });
    expect(r.estimatedMinutes).toBe(30);
  });

  it('counts a converted play whose recorded minutes were all unconverted as zero, not as its whole time', () => {
    const w = world();
    // The server named an audio conversion, but 120 recorded minutes were direct: nothing to charge.
    w.add({
      method: 'audioTranscode',
      audio: 'truehd',
      audioOut: 'aac',
      minutes: 120,
      samples: 120,
      sampleMethod: 0,
    });
    const r = report(w);
    // It cost nothing: no card and no slot, and the page can say how many were left out.
    expect(r.clusters).toEqual([]);
    expect(r.causes).toEqual([]);
    expect(r.zeroMinutePlays).toBe(1);
    expect(r.plays.converted).toBe(1);
    expect(r.estimatedMinutes).toBe(0);
  });

  it('estimates a play that began before the oldest kept minute, and says it is at most that long', () => {
    const w = world();
    // A recent play keeps the minute record from 2 days ago; a play from 20 days ago lost its minutes.
    w.add({ videoOut: 'h264', daysAgo: 2, minutes: 30, samples: 30, title: 'Recent' });
    w.add({ videoOut: 'h264', daysAgo: 20, minutes: 90, samples: 0, title: 'Old' });
    const r = report(w);
    expect(r.clusters[0]).toMatchObject({ plays: 2, minutes: 120, estimatedMinutes: 90 });
    expect(r.estimatedMinutes).toBe(90);
    expect(r.causes[0]!.estimatedMinutes).toBe(90);
    expect(r.exactFrom).toBe(
      new Date(Math.floor((NOW - 2 * DAY - 3 * 3_600_000) / 60_000) * 60_000).toISOString(),
    );
    // A play older than the record, with samples that survive elsewhere in the table, is also estimated.
    expect(report(world()).exactFrom).toBeNull();
  });

  it('never compares a codec the server did not report', () => {
    const w = world();
    w.add({ method: 'audioTranscode', audio: undefined, audioOut: 'aac', minutes: 10 });
    const id = w.add({ method: 'directPlay', title: 'x' });
    w.sqlite.prepare('update stream_history set audio_codec = null, video_codec = null where id = ?').run(id);
    w.sqlite.prepare('update stream_history set audio_codec = null where id = 1').run();
    const c = report(w).clusters.find((x) => x.reason === 'audio')!;
    expect(c.evidence).toMatchObject({ sourceDirect: 0, targetDirect: 0 });
    expect(c.fix).toMatchObject({ kind: 'none', strength: 'unconfirmed' });
  });

  it('answers an HDR cluster only with plays of the same HDR, and takes a converted sound as proof of the picture', () => {
    const w = world();
    // HEVC HDR10 converted to H.264 on a player that plays plain HEVC directly: that is no proof for HDR10.
    w.add({ video: 'hevc', videoOut: 'h264', hdr: 'hdr10', tonemapped: true, minutes: 20, samples: 20 });
    for (let i = 0; i < 4; i++) w.add({ video: 'hevc', method: 'directPlay', hdr: null, title: `sdr ${i}` });
    const a = report(w).clusters[0]!;
    expect(a.evidence).toMatchObject({ sourceDirect: 0, sdrDirect: 4, sdrDirectDevices: 1 });
    // The codec plays plain: the HDR format is what differs, and no H.264 copy is offered.
    expect(a.fix).toMatchObject({ kind: 'hdrFormat', strength: 'unconfirmed', facts: { hdr: 'hdr10' } });
    // With no plain HEVC plays either, a copy in H.264 is offered and says it gives up HDR.
    const b = world();
    b.add({ video: 'hevc', videoOut: 'h264', hdr: 'hdr10', minutes: 20, samples: 20 });
    b.add({ video: 'h264', method: 'directPlay', title: 'h264 direct' });
    expect(report(b).clusters[0]!.fix).toMatchObject({
      kind: 'copy',
      strength: 'supported',
      facts: { to: 'h264', hdrLost: 1, devices: 1 },
    });
    // The same player plays HEVC HDR10 directly elsewhere: it is not the codec.
    const v = world();
    v.add({ video: 'hevc', videoOut: 'h264', hdr: 'hdr10', tonemapped: true, minutes: 20, samples: 20 });
    v.add({ video: 'hevc', method: 'directPlay', hdr: 'hdr10', title: 'hdr direct' });
    expect(report(v).clusters[0]!.fix).toMatchObject({ kind: 'checkClient', strength: 'unconfirmed' });
    // A play with only its sound converted passed the picture through: the player decodes HEVC.
    const x = world();
    x.add({ video: 'hevc', videoOut: 'h264', minutes: 20, samples: 20 });
    x.add({ video: 'hevc', method: 'audioTranscode', audio: 'truehd', audioOut: 'aac', title: 'sound only' });
    const c = report(x).clusters.find((y) => y.reason === 'video')!;
    expect(c.evidence.sourceDirect).toBe(1);
    expect(c.fix.kind).toBe('checkClient');
  });

  it('does not call an HDR conversion tone-mapping unless the server said so', () => {
    const w = world();
    // HEVC HDR10 to HEVC with nothing said about the range: same codec, converted anyway.
    w.add({ video: 'hevc', videoOut: 'hevc', hdr: 'hdr10', minutes: 20, samples: 20, title: 'a' });
    // HEVC HDR10 with an unknown codec out: not reported, not HDR.
    w.add({ video: 'hevc', hdr: 'hdr10', minutes: 20, samples: 20, app: 'Other App', title: 'b' });
    const r = report(w);
    expect(r.causes.map((c) => c.reason).sort()).toEqual(['limit', 'unclear']);
    const limit = r.clusters.find((c) => c.reason === 'limit')!;
    expect(limit.hdr).toBe('hdr10');
    expect(limit.fix).toMatchObject({ kind: 'sameCodec', strength: 'unconfirmed', facts: { hdr: 1 } });
  });

  it('answers a tone-mapped cluster only with the same HDR format on the same codec', () => {
    const base = { video: 'hevc', videoOut: 'hevc', hdr: 'dv', tonemapped: true, minutes: 20, samples: 20 };
    // HDR10 and AV1 plays on the same player are no proof for Dolby Vision on HEVC.
    const w = world();
    w.add(base);
    w.add({ video: 'hevc', method: 'directPlay', hdr: 'hdr10', title: 'x' });
    w.add({ video: 'av1', method: 'directPlay', hdr: 'dv', title: 'y' });
    const a = report(w).clusters[0]!;
    expect(a.evidence).toMatchObject({ hdrDirect: 0 });
    expect(a.fix.kind).toBe('sdrCopy');
    // The same format on the same codec is.
    const v = world();
    v.add(base);
    v.add({ video: 'hevc', method: 'directPlay', hdr: 'dv', title: 'z' });
    expect(report(v).clusters[0]!.fix).toMatchObject({ kind: 'checkClient' });
  });

  it('says how many devices the evidence covers, and never pools players that name nothing', () => {
    const w = world();
    w.add({ videoOut: 'h264', app: 'Pool App', platform: 'Box', device: 'One', title: 'a' });
    w.add({
      video: 'h264',
      method: 'directPlay',
      app: 'Pool App',
      platform: 'Box',
      device: 'One',
      title: 'b',
    });
    w.add({
      video: 'h264',
      method: 'directPlay',
      app: 'Pool App',
      platform: 'Box',
      device: 'Two',
      title: 'c',
    });
    const a = report(w).clusters[0]!;
    expect(a.evidence).toMatchObject({ playerDevices: 2, targetDirect: 2, targetDirectDevices: 2 });
    // Two players with no app and no platform are not one player.
    const v = world();
    v.add({ videoOut: 'h264', app: '', platform: '', device: 'Mystery', title: 'a' });
    v.add({ video: 'h264', method: 'directPlay', app: '', platform: '', device: 'Other', title: 'b' });
    const u = report(v).clusters[0]!;
    expect(u.evidence).toMatchObject({ targetDirect: 0, playerDevices: 0 });
    expect(u.fix).toMatchObject({ kind: 'copy', strength: 'unconfirmed' });
  });

  it('says from which day the plays reach back, since the minutes can reach further', () => {
    const w = world();
    expect(report(w).playsFrom).toBeNull();
    w.add({ videoOut: 'h264', daysAgo: 12 });
    w.add({ videoOut: 'h264', daysAgo: 3 });
    expect(report(w, 30).playsFrom).toBe('2026-06-03');
    // In the viewer's own day: 09:00 UTC is still the evening before at UTC-12.
    expect(report(w, 30, -720).playsFrom).toBe('2026-06-02');
  });

  it('leaves imported plays out: no minutes of their own, and no say in how far the plays reach back', () => {
    const w = world();
    w.add({ videoOut: 'h264', daysAgo: 3 });
    const before = report(w, 30);
    // An import that says "converted" and reaches back 25 days, with no play time and no method.
    w.sqlite
      .prepare(
        `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
           played_ms, transcoding, source, import_id) values ('i1', 'imp', 'u', 'Old', 'movie', ?, ?, 0, 1, 'import', 1)`,
      )
      .run(new Date(NOW - 25 * DAY).toISOString(), new Date(NOW - 25 * DAY).toISOString());
    const after = report(w, 30);
    expect(after.playsFrom).toBe(before.playsFrom);
    expect(after.plays).toEqual(before.plays);
    expect(after.zeroMinutePlays).toBe(before.zeroMinutePlays);
    expect(after.minutes).toEqual(before.minutes);
  });

  it('keeps the evidence of players apart whatever their names contain', () => {
    const w = world();
    w.add({ videoOut: 'h264', app: 'a|b', platform: 'c', device: 'D1', title: 'x' });
    w.add({ video: 'hevc', method: 'directPlay', app: 'a', platform: 'b|c', device: 'D2', title: 'y' });
    const c = report(w).clusters[0]!;
    expect(c.evidence).toMatchObject({ playerDevices: 1, sourceDirect: 0, otherSourceDirect: 0 });
  });

  it('keeps players apart whatever their names contain', () => {
    const w = world();
    w.add({ videoOut: 'h264', app: 'a|b', platform: 'c', device: 'D1', title: 'x' });
    w.add({ videoOut: 'h264', app: 'a', platform: 'b|c', device: 'D2', title: 'y' });
    w.add({ videoOut: 'h264', app: 'a:b', platform: 'c', device: 'D3', title: 'z' });
    const ids = report(w).clusters.map((c) => c.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => id.includes('\0'))).toBe(true);
  });

  it('judges a bit rate on what was sent while converting, not on the peak of the whole play', () => {
    const w = world();
    // The play started direct at the file's rate (peak 8000) and was converted at 2000 for 30 minutes.
    w.add({
      video: 'h264',
      videoOut: 'h264',
      minutes: 40,
      samples: 40,
      directFirst: 10,
      sourceKbps: 8000,
      peakKbps: 8000,
      sampleKbps: 2000,
    });
    const c = report(w).clusters[0]!;
    expect(c.minutes).toBe(30);
    expect(c.fix).toMatchObject({ kind: 'sameCodec', facts: { source: 8000, sent: 2000, nearFile: 0 } });
    // A play converted at nearly the file's rate: the cap is unlikely, but the card stays.
    const v = world();
    v.add({ video: 'h264', videoOut: 'h264', minutes: 20, samples: 20, sourceKbps: 8000, sampleKbps: 7800 });
    expect(report(v).clusters[0]!.fix).toMatchObject({ kind: 'sameCodec', facts: { nearFile: 1 } });
  });

  it('says that subtitles are not the only thing to fix when some of the plays also changed the picture', () => {
    const w = world();
    w.add({ video: 'hevc', videoOut: 'h264', subtitles: 'burned', minutes: 20, samples: 20, title: 'a' });
    w.add({ video: 'h264', videoOut: 'h264', subtitles: 'burned', minutes: 20, samples: 20, title: 'b' });
    const c = report(w).clusters.find((x) => x.reason === 'subtitles')!;
    expect(c.also).toContain('video');
    expect(c.fix.facts).toMatchObject({ alsoVideo: 1 });
  });

  it('leaves the share of a cause unknown, not zero, when the plays account for no minutes', () => {
    const w = world();
    // Under half a minute of converted time: it rounds to no minutes at all.
    w.add({ videoOut: 'h264', minutes: 0.2 });
    const r = report(w);
    expect(r.causes).toHaveLength(1);
    expect(r.causes[0]).toMatchObject({ minutes: 0, share: null });
  });

  it('counts devices by their own row, so two devices with one name are two', () => {
    const w = world();
    w.add({ videoOut: 'h264', device: 'Chrome', title: 'a' });
    w.sqlite
      .prepare(
        "insert into stream_devices (instance_id, device_key, name, client, platform, first_seen_at, last_seen_at) values ('i1', 'other-chrome', 'Chrome', 'Example TV App', 'Android TV', 'a', 'a')",
      )
      .run();
    const other = Number(
      w.sqlite.prepare("select id from stream_devices where device_key = 'other-chrome'").pluck().get(),
    );
    const id = w.add({ videoOut: 'h264', device: 'Chrome', title: 'b' });
    w.sqlite.prepare('update stream_history set device_ref = ? where id = ?').run(other, id);
    const c = report(w).clusters[0]!;
    expect(c.deviceCount).toBe(2);
    expect(c.devices).toEqual(['Chrome', 'Chrome']);
  });

  it('breaks ties by plays and then by id, so the same data always gives the same order', () => {
    const w = world();
    // Two clusters of 60 minutes each: one play of 60, and two plays of 30.
    w.add({ videoOut: 'h264', app: 'Zed App', device: 'Z', minutes: 60 });
    w.add({ videoOut: 'h264', app: 'Abe App', device: 'A', minutes: 30, title: 'T1' });
    w.add({ videoOut: 'h264', app: 'Abe App', device: 'A', minutes: 30, title: 'T2' });
    const a = report(w);
    expect(a.clusters.map((c) => c.client)).toEqual(['Abe App', 'Zed App']);
    expect(report(w).clusters.map((c) => c.id)).toEqual(a.clusters.map((c) => c.id));
    // Equal in plays too: the id decides.
    const v = world();
    v.add({ videoOut: 'h264', app: 'Zed App', device: 'Z', minutes: 60 });
    v.add({ videoOut: 'h264', app: 'Abe App', device: 'A', minutes: 60 });
    expect(report(v).clusters.map((c) => c.client)).toEqual(['Abe App', 'Zed App']);
  });

  it('keeps one huge cluster as one cluster, shows its top titles and counts every title', () => {
    const w = world();
    for (let i = 0; i < 300; i++)
      w.add({ videoOut: 'h264', title: `Title ${i % 40}`, minutes: 1 + (i % 7), daysAgo: 1 + (i % 25) });
    const r = report(w);
    expect(r.clusters).toHaveLength(1);
    expect(r.clusters[0]).toMatchObject({ plays: 300, titleCount: 40 });
    expect(r.clusters[0]!.titles).toHaveLength(8);
    const minutes = r.clusters[0]!.titles.map((t) => t.minutes);
    expect([...minutes].sort((a, b) => b - a)).toEqual(minutes);
    expect(r.causes[0]).toMatchObject({
      reason: 'video',
      plays: 300,
      titleCount: 40,
      clusterCount: 1,
      share: 1,
    });
    expect(r.truncated).toBe(false);
  });

  it('names a cause per kind of conversion', () => {
    const w = world();
    w.add({ videoOut: 'h264', title: 'a' });
    w.add({ method: 'audioTranscode', audio: 'truehd', audioOut: 'aac', title: 'b', app: 'Audio App' });
    w.add({
      video: 'h264',
      videoOut: 'h264',
      title: 'c',
      app: 'Limit App',
      sourceKbps: 20000,
      peakKbps: 4000,
    });
    w.add({ video: 'hevc', videoOut: 'hevc', hdr: 'dv', tonemapped: true, title: 'd', app: 'Hdr App' });
    w.add({ video: 'hevc', title: 'e', app: 'Vague App' });
    const r = report(w);
    expect(new Set(r.causes.map((c) => c.reason))).toEqual(
      new Set(['video', 'audio', 'limit', 'hdr', 'unclear']),
    );
    expect(r.clusters.find((c) => c.reason === 'limit')!.fix).toMatchObject({
      kind: 'sameCodec',
      strength: 'unconfirmed',
    });
    expect(r.clusters.find((c) => c.reason === 'audio')!.fix).toMatchObject({ kind: 'copy' });
  });

  it('counts repackaged plays apart from converted ones', () => {
    const w = world();
    for (let i = 0; i < 4; i++)
      w.add({ method: 'directStream', container: 'mkv', samples: 10, sampleMethod: 1 });
    w.add({ method: 'directStream', container: 'avi' });
    const r = report(w);
    expect(r.plays).toMatchObject({ converted: 0, repackaged: 5 });
    expect(r.repackaged.containers).toEqual([
      { container: 'mkv', plays: 4 },
      { container: 'avi', plays: 1 },
    ]);
    expect(r.clusters).toEqual([]);
  });

  it('cuts a range that holds more converted plays than it reads, and says so', () => {
    const w = world();
    const insert = w.sqlite.prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, played_ms, transcoding, play_method, video_codec, video_codec_out)
       values ('i1', ?, 'u', 't', 'movie', ?, ?, 60000, 1, 'videoTranscode', 'hevc', 'h264')`,
    );
    w.sqlite.transaction(() => {
      for (let i = 0; i < MAX_PLAYS + 5; i++) {
        const at = new Date(NOW - DAY - i * 1000).toISOString();
        insert.run(`s${i}`, at, at);
      }
    })();
    const r = report(w);
    expect(r.truncated).toBe(true);
    expect(r.clusters[0]!.plays).toBe(MAX_PLAYS);
    // The totals still count every play.
    expect(r.plays.converted).toBe(MAX_PLAYS + 5);
  });
});

describe('ranges', () => {
  it('reads only plays inside the range, in the viewer’s own days', () => {
    const w = world();
    w.add({ videoOut: 'h264', daysAgo: 3, title: 'in' });
    w.add({ videoOut: 'h264', daysAgo: 20, title: 'out' });
    expect(report(w, 7).plays.converted).toBe(1);
    expect(report(w, 30).plays.converted).toBe(2);
    expect(report(w, 90).trend).toHaveLength(90);
    expect(report(w, 365).trend).toHaveLength(365);
  });
  it('starts on the viewer’s midnight: a play before it is out, after it is in', () => {
    const w = world();
    // 2026-06-15 12:00 UTC at UTC+2 is 14:00; the first of 7 days starts 2026-06-09 00:00 local = 06-08 22:00 UTC.
    const at = (iso: string) =>
      w.sqlite
        .prepare(
          `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, transcoding, play_method)
           values ('i1', ?, 'u', 't', 'movie', ?, ?, 1, 'videoTranscode')`,
        )
        .run(iso, iso, iso);
    at('2026-06-08T21:59:00.000Z');
    at('2026-06-08T22:01:00.000Z');
    expect(report(w, 7, 120).plays.converted).toBe(1);
    // At UTC the range starts two hours later: both plays are before it.
    expect(report(w, 7, 0).plays.converted).toBe(0);
    expect(report(w, 7, 0).since).toBe('2026-06-09T00:00:00.000Z');
    expect(report(w, 7, 120).since).toBe('2026-06-08T22:00:00.000Z');
  });
});

describe('the trend', () => {
  it('sums the hourly roll-up by the viewer’s day and leaves days without a record empty', () => {
    const w = world();
    w.hourly(2, 3, 30, 10, 20);
    w.hourly(2, 4, 20, 0, 40);
    w.hourly(5, 3, 0, 0, 0); // streams whose delivery was not told: not a zero
    const r = report(w, 7);
    const day = r.trend.find((d) => d.day === '2026-06-13')!;
    expect(day).toEqual({ day: '2026-06-13', direct: 50, repackaged: 10, converted: 60 });
    expect(r.trend.find((d) => d.day === '2026-06-10')).toMatchObject({ direct: null, converted: null });
    expect(r.minutes).toEqual({ direct: 50, repackaged: 10, converted: 60 });
  });
  it('adds the samples of hours the roll-up has not folded yet, without counting an hour twice', () => {
    const w = world();
    w.hourly(2, 3, 5, 0, 5);
    const id = w.add({ videoOut: 'h264', daysAgo: 0, minutes: 10 });
    const lastHour = Math.floor((NOW - 2 * DAY) / 3_600_000) - 3;
    // An old sample inside the rolled hour, and four new ones after it.
    w.sqlite
      .prepare('insert into stream_samples (play_id, minute, state, method) values (?, ?, 0, 3)')
      .run(id, lastHour * 60 + 1);
    for (let m = 0; m < 4; m++)
      w.sqlite
        .prepare('insert into stream_samples (play_id, minute, state, method) values (?, ?, 0, ?)')
        .run(id, Math.floor(NOW / 60_000) - 30 + m, m === 0 ? 0 : 3);
    const r = report(w, 7);
    expect(r.minutes).toEqual({ direct: 5 + 1, repackaged: 0, converted: 5 + 3 });
  });
  it('gives each hour to the day most of it is in at a half-hour offset, and keeps the first partial hour', () => {
    const w = world();
    const put = (y: number, m: number, d: number, h: number, c: number) =>
      w.sqlite
        .prepare("insert into stream_hourly (instance_id, hour, transcode_min) values ('i1', ?, ?)")
        .run(Math.floor(Date.UTC(y, m, d, h) / 3_600_000), c);
    // UTC+5:30: 17:00 UTC is 22:30 local on the 13th; 18:00 UTC is 23:30, most of it on the 14th.
    put(2026, 5, 13, 17, 7);
    put(2026, 5, 13, 18, 9);
    // The range of 7 days starts 2026-06-09 00:00 local = 06-08 18:30 UTC: the 18:00 UTC hour is half in.
    put(2026, 5, 8, 18, 11);
    put(2026, 5, 8, 17, 99); // wholly before it
    const r = report(w, 7, 330);
    const at = (day: string) => r.trend.find((d) => d.day === day)!.converted;
    expect(at('2026-06-13')).toBe(7);
    expect(at('2026-06-14')).toBe(9);
    expect(at('2026-06-09')).toBe(11);
    expect(r.minutes.converted).toBe(27);
  });
  it('shifts the day with the time zone', () => {
    const w = world();
    // 23:30 UTC on the 13th is already the 14th at UTC+2.
    const hour = Math.floor(Date.UTC(2026, 5, 13, 23, 0) / 3_600_000);
    w.sqlite
      .prepare("insert into stream_hourly (instance_id, hour, transcode_min) values ('i1', ?, 12)")
      .run(hour);
    expect(report(w, 7, 0).trend.find((d) => d.converted === 12)!.day).toBe('2026-06-13');
    expect(report(w, 7, 120).trend.find((d) => d.converted === 12)!.day).toBe('2026-06-14');
    expect(report(w, 7, -300).trend.find((d) => d.converted === 12)!.day).toBe('2026-06-13');
  });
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
    const ok = await get(admin, '/api/streams/converted');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ days: 30, plays: { total: 0 }, causes: [], clusters: [] });
    expect((await get(viewer, '/api/streams/converted')).statusCode).toBe(403);
    expect((await get({}, '/api/streams/converted')).statusCode).toBe(401);
  });
  it('takes the four ranges and nothing else', async () => {
    for (const days of [7, 30, 90, 365])
      expect((await get(admin, `/api/streams/converted?days=${days}&tz=60`)).json().trend).toHaveLength(days);
    for (const bad of [
      'days=0',
      'days=8',
      'days=366',
      'days=x',
      'days=1000000',
      'tz=900',
      'tz=-900',
      'tz=1.5',
    ])
      expect((await get(admin, `/api/streams/converted?${bad}`)).statusCode).toBe(400);
  });
  it('lists the page only for admins, and only with a media server connected', async () => {
    const tabs = async (h: Record<string, string>) =>
      (await get(h, '/api/capabilities')).json().tabs as string[];
    // No media server connected in this app: nobody sees the page.
    expect(await tabs(admin)).not.toContain('convertedStreams');
    expect(await tabs(viewer)).not.toContain('convertedStreams');
  });
});
