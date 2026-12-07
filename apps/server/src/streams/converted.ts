// Converted streams: which formats and players make a media server convert
// while people watch, what it costs and what would stop it. Reads plays by
// start time (indexed), the hourly roll-up (small: one row per server and
// hour kept, filtered by hour) and the per-minute samples that are not rolled
// up yet.
import {
  classifyDelivery,
  codecKey,
  middleValue,
  NO_EVIDENCE,
  suggestFix,
  type ClientEvidence,
  type ConvertCause,
  type Fix,
} from '@wardarr/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';

export const CONVERTED_RANGES = [7, 30, 90, 365] as const;

const DAY_MS = 86_400_000;
/** More converted plays than this in a range are cut (newest kept) and the answer says so. */
export const MAX_PLAYS = 20_000;
/** Clusters returned: the biggest overall, and the biggest few of every cause (the rest are in the totals only). */
const MAX_CLUSTERS = 20;
const PER_CAUSE = 5;
const MAX_TITLES = 8;
const MAX_DEVICES = 5;

/** A play was converted: the server said so by method, or only by its flag when it named no method. */
export const CONVERTED = sql`(h.play_method in ('videoTranscode','audioTranscode') or
  (coalesce(h.play_method,'') not in ('directPlay','directStream','videoTranscode','audioTranscode') and h.transcoding = 1))`;

export interface ClusterTitle {
  title: string;
  plays: number;
  minutes: number;
}

export interface Cluster {
  /** Stable for the same data, so a link or a selection survives a reload. */
  id: string;
  reason: ConvertCause;
  /** Other reasons some of these plays also showed (never the leading one). */
  also: ConvertCause[];
  client: string | null;
  platform: string | null;
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
  minutes: number;
  plays: number;
  titleCount: number;
  titles: ClusterTitle[];
  /** Names of the devices (one per device, not per name), most plays first. */
  devices: string[];
  deviceCount: number;
  firstAt: string;
  lastAt: string;
  /** Of `minutes`, those that are the whole play time (at most) because the minute record does not cover the play. */
  estimatedMinutes: number;
  /** What the same player did in this range, which the suggestion was judged on. */
  evidence: ClientEvidence;
  fix: Fix;
}

export interface Cause {
  reason: ConvertCause;
  minutes: number;
  plays: number;
  titleCount: number;
  clusterCount: number;
  /** Share of the converted minutes the plays account for, 0 to 1; null when they account for none. */
  share: number | null;
  /** Of `minutes`, those that are the whole play time (at most) because the minute record does not cover the play. */
  estimatedMinutes: number;
}

export interface TrendDay {
  day: string;
  /** Stream minutes by how they reached the player; null when nothing was recorded that day. */
  direct: number | null;
  repackaged: number | null;
  converted: number | null;
}

export interface ConvertedReport {
  days: number;
  /** Start of the range, in the viewer's local days, as UTC. */
  since: string;
  plays: { total: number; direct: number; repackaged: number; converted: number; unknown: number };
  /**
   * Servers whose latest finished live play has no delivery method: they do not report it. `plays` are the
   * live plays of the range without one, which are left out.
   */
  silent: Array<{ instanceId: string; name: string; plays: number }>;
  /** Stream minutes in the range from the hourly roll-up (and the samples after it). */
  minutes: { direct: number; repackaged: number; converted: number };
  trend: TrendDay[];
  causes: Cause[];
  clusters: Cluster[];
  /** Plays flagged as converted whose recorded minutes were all direct: they cost nothing and have no card. */
  zeroMinutePlays: number;
  /** Minutes of the causes that are whole play time (at most), not from the minute-by-minute record. */
  estimatedMinutes: number;
  /** Plays that started before this have no complete minute record; null when there is no record at all. */
  exactFrom: string | null;
  /**
   * The local day of the oldest play still kept, null when none. The causes and suggestions rest on plays; the
   * minutes and the trend rest on the hourly roll-up, which can reach further back.
   */
  playsFrom: string | null;
  repackaged: { plays: number; containers: Array<{ container: string | null; plays: number }> };
  /** More converted plays than were read: the newest are in the answer. */
  truncated: boolean;
}

export interface PlayRow {
  id: number;
  instanceId: string;
  show: string;
  startedAt: string;
  playedMs: number;
  playMethod: string | null;
  transcoding: number;
  container: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  videoCodecOut: string | null;
  audioCodecOut: string | null;
  subtitles: string | null;
  hdr: string | null;
  tonemapped: number | null;
  sourceKbps: number | null;
  /** Average rate of the minutes in which the play was converted; null without those minutes. */
  sentKbps: number | null;
  app: string | null;
  platform: string | null;
  deviceName: string | null;
  deviceId: number | null;
  /** Samples of the play whose delivery was known, and those of them that were converted. */
  known: number;
  convSamples: number;
}

export interface CapabilityRow {
  app: string | null;
  platform: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  playMethod: string;
  hdr: string | null;
  subtitles: string;
  deviceRef: number | null;
  n: number;
}

/** A capability row with its comparison keys made once, not for every cluster. */
export interface Capable extends CapabilityRow {
  player: string;
  video: string | null;
  audio: string | null;
}

/** NUL cannot be in a name, so two different players never make one key. */
const playerKey = (app: string | null, platform: string | null) => [lower(app), lower(platform)].join('\0');

interface Acc {
  id: string;
  reason: ConvertCause;
  also: Set<ConvertCause>;
  app: string | null;
  platform: string | null;
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
  minutes: number;
  plays: number;
  titles: Map<string, ClusterTitle>;
  devices: Map<string, { name: string; n: number }>;
  /** Rows of the device table behind the plays (a play without one has none). */
  deviceRefs: Set<number>;
  estimatedMinutes: number;
  sourceKbps: Array<number | null>;
  sentKbps: Array<number | null>;
  firstAt: string;
  lastAt: string;
}

export const lower = (v: string | null) => (v ? v.trim().toLowerCase() : '');

/** Local midnight of the first day of the range, as a UTC time in ms. */
export function rangeStart(now: number, days: number, tzMinutes: number): number {
  const local = now + tzMinutes * 60_000;
  return Math.floor(local / DAY_MS) * DAY_MS - tzMinutes * 60_000 - (days - 1) * DAY_MS;
}

/** Local days of the range, oldest first, as YYYY-MM-DD. */
export function dayList(now: number, days: number, tzMinutes: number): string[] {
  const last = Math.floor((now + tzMinutes * 60_000) / DAY_MS) * DAY_MS;
  return Array.from({ length: days }, (_, i) =>
    new Date(last - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
  );
}

/**
 * Imported plays are not in anything on this page: they carry no codecs, no bit rate and often no play time, which
 * is what it is about, and an imported "converted" would show as a play of zero converted minutes.
 *
 * The converted plays since `since`, newest first: what each was played on, what the server converted and
 * how many of its recorded minutes were converted.
 */
export function convertedPlayRows(db: Db, since: string, o: { limit: number }): PlayRow[] {
  return db.all<PlayRow>(sql`
    select h.id as id, h.instance_id as instanceId, coalesce(it.grandparent_title, it.title, h.title) as show,
      h.started_at as startedAt, h.played_ms as playedMs, h.play_method as playMethod, h.transcoding as transcoding,
      h.container as container, h.video_codec as videoCodec, h.audio_codec as audioCodec,
      h.video_codec_out as videoCodecOut, h.audio_codec_out as audioCodecOut, h.subtitles as subtitles,
      h.hdr as hdr, h.tonemapped as tonemapped, h.source_kbps as sourceKbps,
      (select avg(s.kbps) from stream_samples s where s.play_id = h.id and s.method >= 2) as sentKbps,
      coalesce(d.client, h.client) as app, d.platform as platform, coalesce(d.name, h.client) as deviceName,
      d.id as deviceId,
      (select count(*) from stream_samples s where s.play_id = h.id and s.method is not null) as known,
      (select count(*) from stream_samples s where s.play_id = h.id and s.method >= 2) as convSamples
    from stream_history h
      left join stream_devices d on d.id = h.device_ref
      left join stream_items it on it.id = h.item_ref
    where h.started_at >= ${since} and h.import_id is null and ${CONVERTED}
    order by h.started_at desc, h.id desc
    limit ${o.limit}`);
}

/** The oldest minute of the per-minute record still kept: a play that began before it has lost its start. */
export function oldestSampleMinute(db: Db): number | null {
  return db.get<{ m: number | null }>(sql`select min(minute) as m from stream_samples`)?.m ?? null;
}

/**
 * Minutes the server converted in one play. Counted per minute when the play's whole record is kept and told how
 * each minute was delivered (none converted is 0, not the whole play). Otherwise the play's own time: at most
 * that many, and `complete` says which it was.
 */
export function playMinutes(p: PlayRow, oldestSample: number | null): { minutes: number; complete: boolean } {
  const complete =
    p.known > 0 && oldestSample !== null && Math.floor(Date.parse(p.startedAt) / 60_000) >= oldestSample;
  return { minutes: complete ? p.convSamples : Math.max(0, p.playedMs) / 60_000, complete };
}

export interface EvidenceSpec {
  reason: ConvertCause;
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
}

/** A capability row with its comparison keys made once. */
export function toCapable(c: CapabilityRow): Capable {
  return {
    ...c,
    player: playerKey(c.app, c.platform),
    video: codecKey(c.videoCodec),
    audio: codecKey(c.audioCodec),
  };
}

/**
 * What `rows` (the plays of one player, or of one device) say about the cluster `a`: counted per play, with the
 * number of distinct devices behind each count. Only the devices in `ownRefs` say what those devices can do.
 */
export function clientEvidence(rows: Capable[], a: EvidenceSpec, ownRefs: Set<number>): ClientEvidence {
  const e: ClientEvidence = { ...NO_EVIDENCE };
  const devices = {
    player: new Set<number | null>(),
    source: new Set<number | null>(),
    other: new Set<number | null>(),
    target: new Set<number | null>(),
    hdr: new Set<number | null>(),
    sdr: new Set<number | null>(),
    subtitles: new Set<number | null>(),
  };
  const hdrA = a.hdr;
  for (const c of rows) {
    devices.player.add(c.deviceRef);
    // Only a device that was converted says what that device can do. Others of the same app say what the
    // app can do elsewhere (a phone playing HEVC does not show a tablet can), and a play with no device
    // row belongs to none.
    const own = c.deviceRef !== null && ownRefs.has(c.deviceRef);
    if (a.reason === 'audio') {
      // A codec the server did not report is never compared: "unknown" is not the same sound.
      const kept = c.playMethod === 'directPlay' || c.playMethod === 'directStream';
      if (a.audioCodec !== null && c.audio === a.audioCodec && kept) {
        if (own) {
          e.sourceDirect += c.n;
          devices.source.add(c.deviceRef);
        } else {
          e.otherSourceDirect += c.n;
          devices.other.add(c.deviceRef);
        }
      }
      if (a.audioCodec !== null && c.audio === a.audioCodec && c.playMethod === 'audioTranscode')
        e.sourceConverted += c.n;
      if (a.audioCodecOut !== null && c.audio === a.audioCodecOut && kept) {
        e.targetDirect += c.n;
        devices.target.add(c.deviceRef);
      }
      continue;
    }
    // The picture passed through unchanged unless it was converted for video: a play that only had its
    // sound converted shows the player decodes the picture.
    const passed = c.playMethod !== 'videoTranscode';
    const hdr = c.hdr ? lower(c.hdr) : null;
    // An HDR cluster is only answered by plays of the same HDR; an SDR play says nothing about it.
    const sameRange = hdrA === null || hdr === hdrA;
    if (a.videoCodec !== null && c.video === a.videoCodec && sameRange) {
      if (!passed) e.sourceConverted += c.n;
      else if (own) {
        e.sourceDirect += c.n;
        devices.source.add(c.deviceRef);
      } else {
        e.otherSourceDirect += c.n;
        devices.other.add(c.deviceRef);
      }
    }
    if (a.videoCodecOut !== null && c.video === a.videoCodecOut && passed) {
      e.targetDirect += c.n;
      devices.target.add(c.deviceRef);
    }
    // The same HDR format on the same codec: Dolby Vision is not answered by HDR10, nor HEVC by AV1.
    if (own && hdrA !== null && hdr === hdrA && a.videoCodec !== null && c.video === a.videoCodec && passed) {
      e.hdrDirect += c.n;
      devices.hdr.add(c.deviceRef);
    }
    if (own && hdr === null && a.videoCodec !== null && c.video === a.videoCodec && passed) {
      e.sdrDirect += c.n;
      devices.sdr.add(c.deviceRef);
    }
    if ((c.subtitles === 'embedded' || c.subtitles === 'external') && passed) {
      e.subtitlesDirect += c.n;
      devices.subtitles.add(c.deviceRef);
    }
  }
  e.playerDevices = devices.player.size;
  e.sourceDirectDevices = devices.source.size;
  e.otherSourceDirectDevices = devices.other.size;
  e.targetDirectDevices = devices.target.size;
  e.hdrDirectDevices = devices.hdr.size;
  e.sdrDirectDevices = devices.sdr.size;
  e.subtitlesDirectDevices = devices.subtitles.size;
  return e;
}

export function convertedReport(db: Db, o: { days: number; tz: number; now: Date }): ConvertedReport {
  const now = o.now.getTime();
  const start = rangeStart(now, o.days, o.tz);
  const since = new Date(start).toISOString();
  const startMinute = Math.floor(start / 60_000);
  const startHour = Math.floor(startMinute / 60);

  // ---- plays by delivery, per server
  const perServer = db.all<{
    instanceId: string;
    name: string | null;
    plays: number;
    liveNull: number;
    finished: number;
    latest: string | null;
    direct: number;
    repackaged: number;
    converted: number;
  }>(sql`
    select h.instance_id as instanceId, i.name as name, count(*) as plays,
      coalesce(sum(h.source = 'live' and h.play_method is null), 0) as liveNull,
      coalesce(sum(h.source = 'live' and h.ended_at is not null), 0) as finished,
      (select x.play_method from stream_history x where x.instance_id = h.instance_id and x.source = 'live'
        and x.ended_at is not null order by x.id desc limit 1) as latest,
      coalesce(sum(h.play_method = 'directPlay'), 0) as direct,
      coalesce(sum(h.play_method = 'directStream'), 0) as repackaged,
      coalesce(sum(${CONVERTED}), 0) as converted
    from stream_history h left join instances i on i.id = h.instance_id
    where h.started_at >= ${since} and h.import_id is null
    group by h.instance_id`);
  const plays = { total: 0, direct: 0, repackaged: 0, converted: 0, unknown: 0 };
  const silent: ConvertedReport['silent'] = [];
  for (const s of perServer) {
    plays.total += s.plays;
    plays.direct += s.direct;
    plays.repackaged += s.repackaged;
    plays.converted += s.converted;
    // Silent is what the server does now: older plays from before Wardarr kept the method do not count, and
    // neither does a play still running, whose method may not be known yet.
    if (s.liveNull > 0 && s.finished > 0 && s.latest === null)
      silent.push({ instanceId: s.instanceId, name: s.name ?? s.instanceId, plays: s.liveNull });
  }
  plays.unknown = plays.total - plays.direct - plays.repackaged - plays.converted;
  silent.sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name));

  // ---- minutes per day: the roll-up, plus samples of hours it has not folded yet
  // Seconds east of UTC, one fixed offset for the whole range, bound as a parameter.
  const tzSql = sql`${Math.round(o.tz) * 60}`;
  const rolled = db.all<{ day: string; d: number; r: number; c: number; last: number }>(sql`
    select strftime('%Y-%m-%d', hour * 3600 + 1800 + ${tzSql}, 'unixepoch') as day,
      sum(direct_play_min) as d, sum(direct_stream_min) as r, sum(transcode_min) as c, max(hour) as last
    from stream_hourly where hour >= ${startHour} group by day`);
  const lastRolled = rolled.reduce((m, r) => Math.max(m, r.last), startHour - 1);
  const tailFrom = Math.max(startMinute, (lastRolled + 1) * 60);
  const tail = db.all<{ day: string; d: number; r: number; c: number }>(sql`
    select strftime('%Y-%m-%d', (minute / 60) * 3600 + 1800 + ${tzSql}, 'unixepoch') as day,
      coalesce(sum(method = 0), 0) as d, coalesce(sum(method = 1), 0) as r, coalesce(sum(method >= 2), 0) as c
    from stream_samples where minute >= ${tailFrom} group by day`);
  const byDay = new Map<string, { d: number; r: number; c: number }>();
  for (const row of [...rolled, ...tail]) {
    const x = byDay.get(row.day) ?? { d: 0, r: 0, c: 0 };
    x.d += row.d;
    x.r += row.r;
    x.c += row.c;
    byDay.set(row.day, x);
  }
  const minutes = { direct: 0, repackaged: 0, converted: 0 };
  const trend: TrendDay[] = dayList(now, o.days, o.tz).map((day) => {
    const x = byDay.get(day);
    // Streams whose delivery the server did not tell make a day of zeros: that is "not known", not "none".
    if (!x || x.d + x.r + x.c === 0) return { day, direct: null, repackaged: null, converted: null };
    minutes.direct += x.d;
    minutes.repackaged += x.r;
    minutes.converted += x.c;
    return { day, direct: x.d, repackaged: x.r, converted: x.c };
  });

  // ---- what each player did, to say what is shown and what is only usual
  const capability = db.all<CapabilityRow>(sql`
    select coalesce(d.client, h.client) as app, d.platform as platform, h.video_codec as videoCodec,
      h.audio_codec as audioCodec, h.play_method as playMethod, lower(h.hdr) as hdr,
      coalesce(h.subtitles, 'none') as subtitles, h.device_ref as deviceRef, count(*) as n
    from stream_history h left join stream_devices d on d.id = h.device_ref
    where h.started_at >= ${since} and h.import_id is null and h.play_method is not null
    group by 1, 2, 3, 4, 5, 6, 7, 8`);

  // ---- the converted plays
  const rows = convertedPlayRows(db, since, { limit: MAX_PLAYS + 1 });
  // The oldest minute still kept: a play that began before it has lost the start of its record.
  const oldestSample = oldestSampleMinute(db);
  const oldestPlay =
    db.get<{ m: string | null }>(sql`select min(started_at) as m from stream_history where import_id is null`)
      ?.m ?? null;
  const truncated = rows.length > MAX_PLAYS;
  if (truncated) rows.length = MAX_PLAYS;

  const accs = new Map<string, Acc>();
  const titlesByReason = new Map<ConvertCause, Set<string>>();
  let estimatedMinutes = 0;
  let zeroMinutePlays = 0;
  for (const p of rows) {
    const { delivery, reasons } = classifyDelivery({
      playMethod: p.playMethod,
      transcoding: p.transcoding === 1,
      container: p.container,
      videoCodec: p.videoCodec,
      audioCodec: p.audioCodec,
      videoCodecOut: p.videoCodecOut,
      audioCodecOut: p.audioCodecOut,
      subtitles: p.subtitles,
      hdr: p.hdr,
      tonemapped: p.tonemapped === null ? null : p.tonemapped === 1,
    });
    if (delivery !== 'converted' || reasons.length === 0) continue;
    const reason = reasons[0]!;
    // Minutes the server converted. Counted per minute when the play's whole record is kept and told how
    // each minute was delivered (none converted is 0, not the whole play). Otherwise the play's own time:
    // at most that many, and said so.
    const { minutes, complete } = playMinutes(p, oldestSample);
    // Flagged as converted, yet no minute of it was: it cost nothing, so it has no card and no slot.
    if (minutes <= 0) {
      zeroMinutePlays += 1;
      continue;
    }
    if (!complete) estimatedMinutes += minutes;

    const vin = codecKey(p.videoCodec);
    const vout = codecKey(p.videoCodecOut);
    const ain = codecKey(p.audioCodec);
    const aout = codecKey(p.audioCodecOut);
    const hdr = lower(p.hdr) || null;
    const signature =
      reason === 'video'
        ? `${vin}>${vout}|${hdr ?? ''}`
        : reason === 'audio'
          ? `${ain}>${aout}`
          : reason === 'hdr' || reason === 'limit' || reason === 'unclear'
            ? `${vin ?? ''}|${hdr ?? ''}`
            : '';
    // NUL cannot be in a name, so two different players never make one id.
    const id = [reason, lower(p.app), lower(p.platform), signature].join('\0');
    let a = accs.get(id);
    if (!a) {
      a = {
        id,
        reason,
        also: new Set(),
        app: p.app,
        platform: p.platform,
        videoCodec:
          reason === 'video' || reason === 'hdr' || reason === 'limit' || reason === 'unclear' ? vin : null,
        videoCodecOut: reason === 'video' ? vout : null,
        audioCodec: reason === 'audio' ? ain : null,
        audioCodecOut: reason === 'audio' ? aout : null,
        hdr:
          reason === 'video' || reason === 'hdr' || reason === 'limit' || reason === 'unclear' ? hdr : null,
        minutes: 0,
        plays: 0,
        titles: new Map(),
        devices: new Map(),
        deviceRefs: new Set(),
        estimatedMinutes: 0,
        sourceKbps: [],
        sentKbps: [],
        firstAt: p.startedAt,
        lastAt: p.startedAt,
      };
      accs.set(id, a);
    }
    a.minutes += minutes;
    if (!complete) a.estimatedMinutes += minutes;
    a.plays += 1;
    for (const r of reasons.slice(1)) a.also.add(r);
    const t = a.titles.get(p.show) ?? { title: p.show, plays: 0, minutes: 0 };
    t.plays += 1;
    t.minutes += minutes;
    a.titles.set(p.show, t);
    if (p.deviceId !== null) a.deviceRefs.add(p.deviceId);
    if (p.deviceName) {
      // One device is one row of the device table, whatever it is called (two "Chrome" are two devices).
      const key = p.deviceId === null ? `name:${lower(p.deviceName)}` : `id:${p.deviceId}`;
      const d = a.devices.get(key) ?? { name: p.deviceName, n: 0 };
      d.n += 1;
      a.devices.set(key, d);
    }
    a.sourceKbps.push(p.sourceKbps);
    a.sentKbps.push(p.sentKbps);
    if (p.startedAt < a.firstAt) a.firstAt = p.startedAt;
    if (p.startedAt > a.lastAt) a.lastAt = p.startedAt;
    const set = titlesByReason.get(reason) ?? new Set<string>();
    set.add(p.show);
    titlesByReason.set(reason, set);
  }

  // What each player did, with the keys to compare made once.
  const byPlayer = new Map<string, Capable[]>();
  for (const c of capability) {
    const key = playerKey(c.app, c.platform);
    const row = toCapable(c);
    const list = byPlayer.get(key);
    if (list) list.push(row);
    else byPlayer.set(key, [row]);
  }

  const evidenceFor = (a: Acc): ClientEvidence =>
    // A player that names neither app nor platform is not one player: other plays like it say nothing.
    !lower(a.app) && !lower(a.platform)
      ? { ...NO_EVIDENCE }
      : clientEvidence(byPlayer.get(playerKey(a.app, a.platform)) ?? [], a, a.deviceRefs);

  const all: Cluster[] = [...accs.values()].map((a) => {
    const titles = [...a.titles.values()].sort(
      (x, y) => y.minutes - x.minutes || y.plays - x.plays || x.title.localeCompare(y.title),
    );
    const devices = [...a.devices.values()].sort((x, y) => y.n - x.n || x.name.localeCompare(y.name));
    const evidence = evidenceFor(a);
    return {
      id: a.id,
      reason: a.reason,
      also: [...a.also].sort(),
      client: a.app,
      platform: a.platform,
      videoCodec: a.videoCodec,
      videoCodecOut: a.videoCodecOut,
      audioCodec: a.audioCodec,
      audioCodecOut: a.audioCodecOut,
      hdr: a.hdr,
      minutes: Math.round(a.minutes),
      plays: a.plays,
      titleCount: titles.length,
      titles: titles.slice(0, MAX_TITLES).map((t) => ({ ...t, minutes: Math.round(t.minutes) })),
      devices: devices.slice(0, MAX_DEVICES).map((d) => d.name),
      deviceCount: devices.length,
      firstAt: a.firstAt,
      lastAt: a.lastAt,
      estimatedMinutes: Math.round(a.estimatedMinutes),
      evidence,
      fix: suggestFix({
        reason: a.reason,
        sourceVideo: a.videoCodec,
        targetVideo: a.videoCodecOut,
        sourceAudio: a.audioCodec,
        targetAudio: a.audioCodecOut,
        also: [...a.also],
        sourceHdr: a.hdr,
        evidence,
        sourceKbps: middleValue(a.sourceKbps),
        sentKbps: middleValue(a.sentKbps),
      }),
    };
  });
  // Cost first; ties by plays, then by the id, so the same data always gives the same order.
  all.sort((x, y) => y.minutes - x.minutes || y.plays - x.plays || x.id.localeCompare(y.id));

  const total = all.reduce((s, c) => s + c.minutes, 0);
  const causes: Cause[] = [];
  for (const reason of new Set(all.map((c) => c.reason))) {
    const mine = all.filter((c) => c.reason === reason);
    const minutes = mine.reduce((s, c) => s + c.minutes, 0);
    causes.push({
      reason,
      minutes,
      plays: mine.reduce((s, c) => s + c.plays, 0),
      titleCount: titlesByReason.get(reason)?.size ?? 0,
      clusterCount: mine.length,
      share: total > 0 ? minutes / total : null,
      estimatedMinutes: mine.reduce((x, c) => x + c.estimatedMinutes, 0),
    });
  }
  causes.sort((x, y) => y.minutes - x.minutes || y.plays - x.plays || x.reason.localeCompare(y.reason));

  // The biggest overall, plus the biggest few of each cause, so a filter by cause never meets an empty list.
  const seen = new Map<ConvertCause, number>();
  const picked = all.filter((c, i) => {
    const n = (seen.get(c.reason) ?? 0) + 1;
    seen.set(c.reason, n);
    return i < MAX_CLUSTERS || n <= PER_CAUSE;
  });

  const repackaged = db.all<{ container: string | null; plays: number }>(sql`
    select container, count(*) as plays from stream_history h
    where h.started_at >= ${since} and h.import_id is null and h.play_method = 'directStream'
    group by container order by plays desc, container limit 5`);

  return {
    days: o.days,
    since,
    plays,
    silent,
    minutes,
    trend,
    causes,
    clusters: picked,
    zeroMinutePlays,
    estimatedMinutes: Math.round(estimatedMinutes),
    exactFrom: oldestSample === null ? null : new Date(oldestSample * 60_000).toISOString(),
    playsFrom:
      oldestPlay === null
        ? null
        : new Date(Date.parse(oldestPlay) + o.tz * 60_000).toISOString().slice(0, 10),
    repackaged: { plays: plays.repackaged, containers: repackaged },
    truncated,
  };
}
