// Devices and client health: every device that played in a range, what it
// plays, how much it makes the server convert and why, and what would stop it.
// Reads plays by start time (indexed) and the per-minute samples of converted
// plays only. The analysis writes nothing and no table is added: a device is a row of
// `stream_devices`, as the recorder keeps it. (Asking who the accounts are, `people.owners()`, first brings
// the viewer list up to date, so a request can add a viewer that was not there yet; nothing else is stored.) Admin only; names of devices and
// people never leave through anything a normal user can fetch.
import {
  classifyDelivery,
  codecKey,
  CONVERT_WEIGHT,
  DOMINANT_SHARE,
  findLead,
  isNewDevice,
  middleValue,
  MIN_PLAYS,
  NEW_DAYS,
  reach,
  scoreDevice,
  SHARED_PEOPLE,
  suggestFix,
  type ConvertCause,
  type ConvertedPlayCost,
  type DeviceScore,
  type Fix,
  type Lead,
} from '@wardarr/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { ownerKey, safe } from '../people/service.js';
import {
  clientEvidence,
  CONVERTED,
  convertedPlayRows,
  dayList,
  lower,
  MAX_PLAYS,
  oldestSampleMinute,
  playMinutes,
  rangeStart,
  toCapable,
  type Capable,
  type CapabilityRow,
} from './converted.js';

export const DEVICE_RANGES = [7, 30, 90, 365] as const;
/** The most devices one answer lists; the counts above them still cover every device. */
export const MAX_ROWS = 200;
/** Devices in the lead chart. */
const MAX_TOP = 8;
const MAX_FIXES = 3;
const MAX_TITLES = 8;
const MAX_PEOPLE = 20;
/** People named on a row: the search of the page reads them, so it finds a person on a shared device too. */
const MAX_PEOPLE_ROW = 10;
const DAY_MS = 86_400_000;

export const DEVICE_FILTERS = ['all', 'converted', 'new', 'shared'] as const;
export type DeviceFilter = (typeof DEVICE_FILTERS)[number];

export interface DeviceCluster {
  reason: ConvertCause;
  also: ConvertCause[];
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
  minutes: number;
  plays: number;
  /** Share of the device's converted minutes, 0 to 1; null when it has none recorded. */
  share: number | null;
  /** Of `minutes`, the whole play time (at most) of plays whose minute record is gone. */
  estimatedMinutes: number;
  /** Its share of the device's weighted load, 0 to 1: "mostly" is only said above one half. */
  pointShare: number | null;
  /**
   * The share of the device's converted time this fix would end, "up to": only for a fix that removes the cause
   * and is backed by the device's own plays, and only plays with no other cause left. Null says nothing.
   */
  reach: number | null;
  /** The fix judged on this device's own plays only. */
  fix: Fix;
}

export interface DeviceRow {
  id: number;
  name: string;
  /**
   * What the page calls it everywhere: the name, and when another device has the same name who plays on it (or its
   * app), and when that still is not enough its number. Two devices never share a label.
   */
  label: string;
  app: string | null;
  platform: string | null;
  appVersion: string | null;
  server: { id: string; name: string | null };
  people: { count: number; list: Array<{ id: number | null; name: string }> };
  /** Distinct addresses seen on its plays; null when none were kept (privacy setting or age). */
  addresses: { count: number; withAddress: number; kind: 'full' | 'network' } | null;
  plays: number;
  playedMs: number;
  firstSeenAt: string;
  lastPlayAt: string;
  isNew: boolean;
  shared: boolean;
  /** What it mostly plays: the most common picture format of its plays, and the share of plays that had one. */
  usual: {
    container: string | null;
    video: string | null;
    resolution: string | null;
    hdr: string | null;
    share: number | null;
  };
  delivery: { direct: number; repackaged: number; converted: number; unknown: number };
  /** Converted plays over plays whose delivery is known; null when none is. */
  convertedShare: number | null;
  score: DeviceScore;
  /** Its share of the server's weighted conversion time (plays without a device included); null when none. */
  loadShare: number | null;
  /** The cause that weighs most on this device, with the fix judged on this device's plays; null when none. */
  main: DeviceCluster | null;
}

export interface DevicesReport {
  days: number;
  since: string;
  rules: {
    minPlays: number;
    dominantShare: number;
    newDays: number;
    weights: Record<ConvertCause, number>;
  };
  plays: { total: number; withoutDevice: number; known: number; converted: number };
  /** What this answer is limited to, so the page need not repeat the numbers. */
  limits: { rows: number; plays: number };
  /**
   * Devices that cannot be judged and still hold some of the load: too few plays with a known delivery, or more
   * converted plays than were read (their share is what was read, at least). Any of them could be the culprit.
   */
  unjudged: { devices: number; share: number | null; partialDevices: number; partialShare: number | null };
  /** Weighted conversion time over the range, all plays together (devices and plays without a device). */
  points: number;
  /** How much of that rests on whole play times (the minute record only reaches back `exactDays`). */
  estimated: { share: number | null; exactFrom: string | null; exactDays: number | null };
  /**
   * `cut` is the lead when no device can be judged only because the plays beyond the read limit are missing:
   * "no device has enough plays" would be false then.
   */
  lead: Omit<Lead, 'kind'> & { kind: Lead['kind'] | 'cut'; device: DeviceRow | null };
  counts: { all: number; converted: number; new: number; shared: number; unjudged: number };
  /** The first day Wardarr knows a device from; `new` is only said when this is long enough ago. */
  recordingSince: string | null;
  newKnown: boolean;
  top: DeviceRow[];
  rows: DeviceRow[];
  /** More devices matched the filter than the rows hold. */
  truncated: boolean;
  /** More converted plays than were read: the newest are in the answer. */
  cut: boolean;
}

export interface DeviceDetail {
  days: number;
  since: string;
  rules: DevicesReport['rules'];
  device: DeviceRow;
  /** Whole days the minute record reaches back: older plays are counted by their whole play time. */
  exactDays: number | null;
  /** What it plays, by field: the most common values with their plays; unknown is counted apart. */
  profile: Record<
    'container' | 'video' | 'audio' | 'resolution' | 'hdr',
    { values: Array<{ value: string; plays: number }>; unknown: number }
  >;
  trend: Array<{ day: string; direct: number | null; repackaged: number | null; converted: number | null }>;
  causes: Array<{ reason: ConvertCause; plays: number; minutes: number; share: number | null }>;
  fixes: DeviceCluster[];
  titles: Array<{ title: string; plays: number; minutes: number }>;
  people: Array<{ id: number | null; name: string; plays: number; lastAt: string }>;
  cut: boolean;
}

interface Base {
  id: number;
  instanceId: string;
  instanceName: string | null;
  name: string;
  client: string | null;
  platform: string | null;
  appVersion: string | null;
  firstSeenAt: string;
  plays: number;
  playedMs: number;
  lastAt: string;
  direct: number;
  repackaged: number;
  converted: number;
  addresses: number;
  withAddress: number;
  shortened: number;
}

interface Acc {
  reason: ConvertCause;
  also: Set<ConvertCause>;
  vin: string | null;
  vout: string | null;
  ain: string | null;
  aout: string | null;
  hdr: string | null;
  minutes: number;
  /** Of `minutes`, those of plays that needed nothing else converted: what a fix for this cause alone would end. */
  soleMinutes: number;
  points: number;
  plays: number;
  estimated: number;
  sourceKbps: Array<number | null>;
  sentKbps: Array<number | null>;
}

interface ConvPlay {
  startedAt: string;
  playedMin: number;
  minutes: number;
  complete: boolean;
  method: string | null;
}

/** What ranks, counts and filters a device, for all of them at once. */
interface Light {
  w: Work;
  known: number;
  score: DeviceScore;
  isNew: boolean;
  shared: boolean;
}

interface Work {
  base: Base;
  /** Converted plays of the device that were read, whatever came of them (the rest were cut). */
  read: number;
  costs: ConvertedPlayCost[];
  clusters: Map<string, Acc>;
  titles: Map<string, { title: string; plays: number; minutes: number }>;
  plays: ConvPlay[];
  capable: Capable[];
  people: Map<string, { id: number | null; name: string; plays: number; lastAt: string }>;
  combos: Array<{
    container: string | null;
    video: string | null;
    resolution: string | null;
    hdr: string | null;
    n: number;
  }>;
}

const clean = (v: string | null | undefined): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s === '' ? null : s;
};

const share = (n: number, whole: number): number | null => (whole > 0 ? n / whole : null);

/** The app on its platform, unless the app's name already says the platform. */
function playerOf(app: string | null, platform: string | null): string | null {
  if (!app) return platform;
  return platform && !app.toLowerCase().includes(platform.toLowerCase()) ? `${app} (${platform})` : app;
}

/**
 * A label for every device: its name, and where several devices have one name the person who plays on it most (or
 * else its app) behind it; where even that is the same, its number too, so no two labels are alike.
 */
function labelsOf(work: Map<number, Work>): Map<number, string> {
  const groups = new Map<string, Work[]>();
  for (const w of work.values()) {
    const key = safe(w.base.name, 'Device').toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), w]);
  }
  const out = new Map<number, string>();
  for (const group of groups.values()) {
    const label = (w: Work, level: number): string => {
      const name = safe(w.base.name, 'Device');
      if (level === 0) return name;
      const top = [...w.people.values()].sort((x, y) => y.plays - x.plays || x.name.localeCompare(y.name))[0];
      const app = clean(w.base.client);
      const who = top?.name ?? playerOf(app, clean(w.base.platform));
      const more = level === 1 ? [who] : [who, app];
      const text = [...new Set(more.filter(Boolean))].join(', ');
      return text ? `${name} (${text})` : name;
    };
    // The least that tells the group apart: the name, then who plays on it, then who and which app, then its number.
    const level =
      group.length === 1
        ? 0
        : ([1, 2].find((l) => new Set(group.map((w) => label(w, l).toLowerCase())).size === group.length) ??
          3);
    for (const w of group) out.set(w.base.id, level === 3 ? `${label(w, 2)} #${w.base.id}` : label(w, level));
  }
  return out;
}

/** Everything about every device in the range, once: the list and one device's page both read it. */
function analyse(
  db: Db,
  owners: Map<string, { id: number; name: string }>,
  o: { days: number; tz: number; now: Date },
) {
  const now = o.now.getTime();
  const since = new Date(rangeStart(now, o.days, o.tz)).toISOString();

  const bases = db.all<Base>(sql`
    select h.device_ref as id, d.instance_id as instanceId, i.name as instanceName, d.name as name,
      d.client as client, d.platform as platform, d.app_version as appVersion, d.first_seen_at as firstSeenAt,
      count(*) as plays, coalesce(sum(h.played_ms), 0) as playedMs, max(h.started_at) as lastAt,
      coalesce(sum(h.play_method = 'directPlay'), 0) as direct,
      coalesce(sum(h.play_method = 'directStream'), 0) as repackaged,
      coalesce(sum(${CONVERTED}), 0) as converted,
      count(distinct h.address) as addresses, coalesce(sum(h.address is not null), 0) as withAddress,
      coalesce(sum(h.address like '%/%'), 0) as shortened
    from stream_history h
      join stream_devices d on d.id = h.device_ref
      left join instances i on i.id = d.instance_id
    where h.started_at >= ${since}
    group by h.device_ref`);
  const work = new Map<number, Work>();
  for (const b of bases)
    work.set(b.id, {
      base: b,
      read: 0,
      costs: [],
      clusters: new Map(),
      titles: new Map(),
      plays: [],
      capable: [],
      people: new Map(),
      combos: [],
    });

  const outside = db.get<{ plays: number; converted: number; known: number }>(sql`
    select count(*) as plays, coalesce(sum(${CONVERTED}), 0) as converted,
      coalesce(sum(h.play_method in ('directPlay', 'directStream') or ${CONVERTED}), 0) as known
    from stream_history h
    where h.started_at >= ${since} and h.device_ref is null and h.import_id is null`) ?? {
    plays: 0,
    converted: 0,
    known: 0,
  };
  // The first play Wardarr watched in the range (an import reaches back further and says nothing about when recording began): a recording that began later covers fewer days than the range
  // names, and a week of load is counted over the days it covers (never over less than one week).
  const firstPlay =
    db.get<{ m: string | null }>(
      sql`select min(h.started_at) as m from stream_history h where h.started_at >= ${since} and h.import_id is null`,
    )?.m ?? null;
  const covered = Math.min(
    o.days,
    Math.max(7, firstPlay === null ? o.days : Math.ceil((now - Date.parse(firstPlay)) / DAY_MS)),
  );

  // ---- who used each device (accounts, joined to people)
  const users = db.all<{ ref: number; instanceId: string; user: string; plays: number; lastAt: string }>(sql`
    select h.device_ref as ref, h.instance_id as instanceId, h.user as user, count(*) as plays,
      max(h.started_at) as lastAt
    from stream_history h
    where h.started_at >= ${since} and h.device_ref is not null and trim(coalesce(h.user, '')) <> ''
    group by h.device_ref, h.instance_id, h.user`);
  for (const u of users) {
    const w = work.get(u.ref);
    if (!w) continue;
    const owner = owners.get(ownerKey(u.instanceId, u.user));
    const key = owner ? `p${owner.id}` : `a${u.instanceId}\u0000${u.user}`;
    const p = w.people.get(key) ?? {
      id: owner?.id ?? null,
      name: owner?.name ?? safe(u.user, 'Account'),
      plays: 0,
      lastAt: u.lastAt,
    };
    p.plays += u.plays;
    if (u.lastAt > p.lastAt) p.lastAt = u.lastAt;
    w.people.set(key, p);
  }

  // ---- what the shown devices play, and what they were shown to play without conversion (evidence for a fix).
  // Read for the devices that are shown only, by their index on the device: the rest need neither.
  const filled = new Set<number>();
  const fill = (ids: number[]) => {
    const fresh = [...new Set(ids)].filter((id) => work.has(id) && !filled.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) filled.add(id);
    const list = sql.join(
      fresh.map((id) => sql`${id}`),
      sql`, `,
    );
    const combos = db.all<{
      ref: number;
      container: string | null;
      video: string | null;
      resolution: string | null;
      hdr: string | null;
      n: number;
    }>(sql`
      select h.device_ref as ref, lower(h.container) as container, h.video_codec as video,
        h.resolution as resolution, lower(h.hdr) as hdr, count(*) as n
      from stream_history h where h.device_ref in (${list}) and h.started_at >= ${since}
      group by 1, 2, 3, 4, 5`);
    for (const c of combos) work.get(c.ref)?.combos.push({ ...c, video: codecKey(c.video) });
    // The app and platform are not compared here: the evidence is the device's own plays.
    const caps = db.all<CapabilityRow>(sql`
      select null as app, null as platform, h.video_codec as videoCodec,
        h.audio_codec as audioCodec, h.play_method as playMethod, lower(h.hdr) as hdr,
        coalesce(h.subtitles, 'none') as subtitles, h.device_ref as deviceRef, count(*) as n
      from stream_history h
      where h.device_ref in (${list}) and h.started_at >= ${since} and h.play_method is not null
      group by 3, 4, 5, 6, 7, 8`);
    for (const c of caps) if (c.deviceRef !== null) work.get(c.deviceRef)?.capable.push(toCapable(c));
  };

  // ---- the converted plays, classified
  const rows = convertedPlayRows(db, since, { limit: MAX_PLAYS + 1 });
  const cut = rows.length > MAX_PLAYS;
  if (cut) rows.length = MAX_PLAYS;
  const oldest = oldestSampleMinute(db);
  let points = 0;
  let estimatedPoints = 0;
  for (const p of rows) {
    const read = p.deviceId === null ? undefined : work.get(p.deviceId);
    if (read) read.read += 1;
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
    const { minutes, complete } = playMinutes(p, oldest);
    // Flagged as converted and no minute of it was: it cost nothing (as on the converted streams page), but it
    // still is a converted play, so the filter, the counts and the row agree; its time counts as direct.
    const spent = Math.max(0, minutes);
    points += spent * CONVERT_WEIGHT[reason];
    if (!complete) estimatedPoints += spent * CONVERT_WEIGHT[reason];
    const w = read;
    if (!w) continue;
    w.costs.push({ reason, minutes: spent, estimated: !complete && spent > 0 });
    w.plays.push({
      startedAt: p.startedAt,
      playedMin: Math.max(0, p.playedMs) / 60_000,
      minutes: spent,
      complete: complete || spent === 0,
      method: p.playMethod,
    });
    if (spent === 0) continue;
    const vin = codecKey(p.videoCodec);
    const vout = codecKey(p.videoCodecOut);
    const ain = codecKey(p.audioCodec);
    const aout = codecKey(p.audioCodecOut);
    const hdr = lower(p.hdr) || null;
    const picture = reason === 'video' || reason === 'hdr' || reason === 'limit' || reason === 'unclear';
    const signature =
      reason === 'video'
        ? `${vin}>${vout}|${hdr ?? ''}`
        : reason === 'audio'
          ? `${ain}>${aout}`
          : picture
            ? `${vin ?? ''}|${hdr ?? ''}`
            : '';
    const id = `${reason}\u0000${signature}`;
    let a = w.clusters.get(id);
    if (!a) {
      a = {
        reason,
        also: new Set(),
        vin: picture ? vin : null,
        vout: reason === 'video' ? vout : null,
        ain: reason === 'audio' ? ain : null,
        aout: reason === 'audio' ? aout : null,
        hdr: picture ? hdr : null,
        minutes: 0,
        soleMinutes: 0,
        points: 0,
        plays: 0,
        estimated: 0,
        sourceKbps: [],
        sentKbps: [],
      };
      w.clusters.set(id, a);
    }
    a.minutes += minutes;
    a.points += minutes * CONVERT_WEIGHT[reason];
    a.plays += 1;
    if (!complete) a.estimated += minutes;
    const others = reasons.slice(1);
    for (const r of others) a.also.add(r);
    // Repackaging is no conversion: only another conversion keeps a play converting after this one is fixed.
    if (others.every((r) => r === 'container')) a.soleMinutes += minutes;
    a.sourceKbps.push(p.sourceKbps);
    a.sentKbps.push(p.sentKbps);
    const t = w.titles.get(p.show) ?? { title: p.show, plays: 0, minutes: 0 };
    t.plays += 1;
    t.minutes += minutes;
    w.titles.set(p.show, t);
  }

  // ---- one row per device
  const recordingSince =
    db.get<{ m: string | null }>(sql`select min(first_seen_at) as m from stream_devices`)?.m ?? null;
  // Cheap facts for every device (ranking, counting, filtering); the full row is built only for the few that are shown.
  const lights: Light[] = [...work.values()].map((w) => {
    const b = w.base;
    const known = b.direct + b.repackaged + b.converted;
    return {
      w,
      known,
      score: scoreDevice({
        knownPlays: known,
        converted: w.costs,
        days: covered,
        // More converted plays than were read, and the device lost a tenth or more of its own: what was read
        // is only part of its load, so it is not judged (a few plays beyond the cut change nothing).
        partial: cut && w.read < b.converted * 0.9,
      }),
      isNew: isNewDevice({ firstSeenAt: b.firstSeenAt, recordingSince, now }),
      shared: w.people.size >= SHARED_PEOPLE,
    };
  });
  // The score first (a device with none after the ones with one), then the busier, then the id: always the same order.
  lights.sort(
    (x, y) =>
      (y.score.perWeek ?? -1) - (x.score.perWeek ?? -1) ||
      y.score.points - x.score.points ||
      y.w.base.plays - x.w.base.plays ||
      x.w.base.id - y.w.base.id,
  );
  const labels = labelsOf(work);
  const build = (l: Light): DeviceRow & { clusterList: DeviceCluster[] } => {
    const { w, known, score } = l;
    const b = w.base;
    const clusters: DeviceCluster[] = [...w.clusters.values()]
      .sort((x, y) => y.points - x.points || y.minutes - x.minutes || x.reason.localeCompare(y.reason))
      .map((a) => {
        const spec = {
          reason: a.reason,
          videoCodec: a.vin,
          videoCodecOut: a.vout,
          audioCodec: a.ain,
          audioCodecOut: a.aout,
          hdr: a.hdr,
        };
        // This device's own plays only: nothing here is pooled over an app, so the evidence is exact.
        const evidence = clientEvidence(w.capable, spec, new Set([b.id]));
        const fix = suggestFix({
          reason: a.reason,
          sourceVideo: a.vin,
          targetVideo: a.vout,
          sourceAudio: a.ain,
          targetAudio: a.aout,
          also: [...a.also],
          sourceHdr: a.hdr,
          evidence,
          sourceKbps: middleValue(a.sourceKbps),
          sentKbps: middleValue(a.sentKbps),
        });
        return {
          reason: a.reason,
          also: [...a.also].sort(),
          videoCodec: a.vin,
          videoCodecOut: a.vout,
          audioCodec: a.ain,
          audioCodecOut: a.aout,
          hdr: a.hdr,
          minutes: Math.round(a.minutes),
          plays: a.plays,
          share: share(a.minutes, score.minutes),
          estimatedMinutes: Math.round(a.estimated),
          pointShare: share(a.points, score.points),
          // A device that cannot be judged has no proof that a fix would end anything.
          reach: score.judged ? reach(fix, a.soleMinutes, score.minutes) : null,
          fix,
        };
      });
    const people = [...w.people.values()].sort((x, y) => y.plays - x.plays || x.name.localeCompare(y.name));
    const named = people.slice(0, MAX_PEOPLE_ROW).map((p) => ({ id: p.id, name: p.name }));
    // The most common picture format, and the container most plays came in.
    const top = [...w.combos]
      .filter((c) => c.video !== null)
      .sort((x, y) => y.n - x.n || String(x.video).localeCompare(String(y.video)))[0];
    const containers = new Map<string, number>();
    for (const c of w.combos)
      if (c.container) containers.set(c.container, (containers.get(c.container) ?? 0) + c.n);
    const container = [...containers.entries()].sort(
      (x, y) => y[1] - x[1] || x[0].localeCompare(y[0]),
    )[0]?.[0];
    const withVideo = w.combos.filter((c) => c.video !== null).reduce((s, c) => s + c.n, 0);
    const row = {
      id: b.id,
      // A name is whatever a server sent: cleaned like a person's name is.
      name: safe(b.name, 'Device'),
      label: labels.get(b.id) ?? safe(b.name, 'Device'),
      app: clean(b.client),
      platform: clean(b.platform),
      appVersion: clean(b.appVersion),
      server: { id: b.instanceId, name: b.instanceName },
      people: { count: people.length, list: named },
      addresses:
        b.withAddress > 0
          ? {
              count: b.addresses,
              withAddress: b.withAddress,
              kind: b.shortened > 0 ? ('network' as const) : ('full' as const),
            }
          : null,
      plays: b.plays,
      playedMs: b.playedMs,
      firstSeenAt: b.firstSeenAt,
      lastPlayAt: b.lastAt,
      isNew: l.isNew,
      shared: l.shared,
      usual: {
        container: container ?? null,
        video: top?.video ?? null,
        resolution: top ? clean(top.resolution) : null,
        hdr: top?.hdr ?? null,
        share: top ? share(top.n, withVideo) : null,
      },
      delivery: {
        direct: b.direct,
        repackaged: b.repackaged,
        converted: b.converted,
        unknown: b.plays - known,
      },
      convertedShare: share(b.converted, known),
      score,
      loadShare: points > 0 ? Math.min(1, score.points / points) : null,
      main: clusters[0] ?? null,
      clusterList: clusters,
    };
    return row;
  };
  const exactFrom = oldest === null ? null : new Date(oldest * 60_000).toISOString();
  // Whole days the minute record reaches back, so the page can say "the last N days".
  const exactDays = oldest === null ? null : Math.max(1, Math.round((now - oldest * 60_000) / DAY_MS));
  return {
    since,
    lights,
    build,
    fill,
    work,
    points,
    estimatedPoints,
    outside,
    recordingSince,
    exactFrom,
    exactDays,
    cut,
    now,
  };
}

const strip = ({ clusterList: _c, ...row }: DeviceRow & { clusterList: DeviceCluster[] }): DeviceRow => row;

const rules = (): DevicesReport['rules'] => ({
  minPlays: MIN_PLAYS,
  dominantShare: DOMINANT_SHARE,
  newDays: NEW_DAYS,
  weights: { ...CONVERT_WEIGHT },
});

export function devicesReport(
  db: Db,
  owners: Map<string, { id: number; name: string }>,
  o: { days: number; tz: number; now: Date; filter?: DeviceFilter },
): DevicesReport {
  const a = analyse(db, owners, o);
  const L = a.lights;
  const lead: Omit<Lead, 'kind'> & { kind: Lead['kind'] | 'cut' } = findLead(
    L.map((l) => ({ judged: l.score.judged, points: l.score.points })),
    a.points,
  );
  const newKnown = a.recordingSince !== null && a.now - Date.parse(a.recordingSince) >= 2 * NEW_DAYS * DAY_MS;
  const unjudged = unjudgedOf(L, a.points);
  if (lead.kind === 'unjudged' && unjudged.partialDevices > 0) lead.kind = 'cut';
  const filter = o.filter ?? 'all';
  const matching = L.filter((l) =>
    filter === 'converted'
      ? l.w.base.converted > 0
      : filter === 'new'
        ? l.isNew
        : filter === 'shared'
          ? l.shared
          : true,
  );
  if (filter === 'new')
    matching.sort(
      (x, y) => y.w.base.firstSeenAt.localeCompare(x.w.base.firstSeenAt) || x.w.base.id - y.w.base.id,
    );
  if (filter === 'shared')
    matching.sort((x, y) => y.w.people.size - x.w.people.size || x.w.base.id - y.w.base.id);
  const shown = matching.slice(0, MAX_ROWS);
  const top = L.filter((l) => l.score.judged && l.score.points > 0).slice(0, MAX_TOP);
  const leader = lead.index === null ? null : L[lead.index]!;
  a.fill([...shown, ...top, ...(leader ? [leader] : [])].map((l) => l.w.base.id));
  const sum = (f: (b: Base) => number) => L.reduce((s, l) => s + f(l.w.base), 0);
  return {
    days: o.days,
    since: a.since,
    rules: rules(),
    limits: { rows: MAX_ROWS, plays: MAX_PLAYS },
    unjudged,
    plays: {
      total: sum((b) => b.plays) + a.outside.plays,
      withoutDevice: a.outside.plays,
      // Plays without a device count here too, or a server that reports only those would look silent.
      known: sum((b) => b.direct + b.repackaged + b.converted) + a.outside.known,
      converted: sum((b) => b.converted) + a.outside.converted,
    },
    points: a.points,
    estimated: {
      share: a.points > 0 ? Math.min(1, a.estimatedPoints / a.points) : null,
      exactFrom: a.exactFrom,
      exactDays: a.exactDays,
    },
    lead: { ...lead, device: leader ? strip(a.build(leader)) : null },
    counts: {
      all: L.length,
      converted: L.filter((l) => l.w.base.converted > 0).length,
      new: L.filter((l) => l.isNew).length,
      shared: L.filter((l) => l.shared).length,
      unjudged: L.filter((l) => !l.score.judged).length,
    },
    recordingSince: a.recordingSince,
    newKnown,
    top: top.map((l) => strip(a.build(l))),
    rows: shown.map((l) => strip(a.build(l))),
    truncated: matching.length > MAX_ROWS,
    cut: a.cut,
  };
}

/** What the devices that cannot be judged hold of the load (a share of the whole, 0 to 1). */
function unjudgedOf(L: Light[], total: number): DevicesReport['unjudged'] {
  const part = (list: Light[]) => {
    const points = list.reduce((s, l) => s + l.score.points, 0);
    return total > 0 && points > 0 ? Math.min(1, points / total) : null;
  };
  const few = L.filter((l) => !l.score.judged && !l.score.partial && l.score.points > 0);
  const cut = L.filter((l) => l.score.partial);
  return { devices: few.length, share: part(few), partialDevices: cut.length, partialShare: part(cut) };
}

const FIELDS = ['container', 'video', 'audio', 'resolution', 'hdr'] as const;

/** One device: the same facts as its row, and what the row has no room for. Null when no such device exists. */
export function deviceDetail(
  db: Db,
  owners: Map<string, { id: number; name: string }>,
  o: { id: number; days: number; tz: number; now: Date },
): DeviceDetail | null {
  const a = analyse(db, owners, o);
  const light = a.lights.find((l) => l.w.base.id === o.id);
  a.fill([o.id]);
  const found = light ? a.build(light) : undefined;
  if (!found) {
    // A device that exists but did not play in this range still has a page.
    const d = db.get<{ id: number }>(sql`select id from stream_devices where id = ${o.id}`);
    if (!d) return null;
    return emptyDetail(db, o, a.since);
  }
  const w = a.work.get(o.id)!;

  const prof = db.all<{
    container: string | null;
    video: string | null;
    audio: string | null;
    resolution: string | null;
    hdr: string | null;
    n: number;
  }>(sql`
    select lower(h.container) as container, h.video_codec as video, h.audio_codec as audio,
      h.resolution as resolution, lower(h.hdr) as hdr, count(*) as n
    from stream_history h where h.device_ref = ${o.id} and h.started_at >= ${a.since}
    group by 1, 2, 3, 4, 5`);
  const profile = {} as DeviceDetail['profile'];
  for (const f of FIELDS) {
    const m = new Map<string, number>();
    let unknown = 0;
    for (const r of prof) {
      const raw = r[f];
      const v = f === 'video' || f === 'audio' ? codecKey(raw) : clean(raw);
      if (v === null) unknown += r.n;
      else m.set(v, (m.get(v) ?? 0) + r.n);
    }
    profile[f] = {
      values: [...m.entries()]
        .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
        .slice(0, 5)
        .map(([value, plays]) => ({ value, plays })),
      unknown,
    };
  }

  // Minutes per local day: direct and repackaged plays by their played time; converted ones by the minutes the
  // server converted (the rest of such a play counts as direct).
  const offset = `${o.tz >= 0 ? '+' : '-'}${Math.abs(Math.round(o.tz))} minutes`;
  const perDay = db.all<{ day: string; d: number | null; r: number | null }>(sql`
    select date(h.started_at, ${offset}) as day,
      sum(case when h.play_method = 'directPlay' then h.played_ms end) as d,
      sum(case when h.play_method = 'directStream' then h.played_ms end) as r
    from stream_history h where h.device_ref = ${o.id} and h.started_at >= ${a.since}
    group by day`);
  const byDay = new Map<string, { d: number; r: number; c: number }>();
  const slot = (day: string) => byDay.get(day) ?? byDay.set(day, { d: 0, r: 0, c: 0 }).get(day)!;
  for (const r of perDay) {
    const s = slot(r.day);
    s.d += (r.d ?? 0) / 60_000;
    s.r += (r.r ?? 0) / 60_000;
  }
  for (const p of w.plays) {
    const s = slot(new Date(Date.parse(p.startedAt) + o.tz * 60_000).toISOString().slice(0, 10));
    s.c += p.minutes;
    if (p.complete) s.d += Math.max(0, p.playedMin - p.minutes);
  }
  const trend = dayList(o.now.getTime(), o.days, o.tz).map((day) => {
    const x = byDay.get(day);
    // A day of plays whose delivery the server did not say is "not known", not a day of zeros.
    if (!x || x.d + x.r + x.c <= 0) return { day, direct: null, repackaged: null, converted: null };
    return { day, direct: Math.round(x.d), repackaged: Math.round(x.r), converted: Math.round(x.c) };
  });

  const people = [...w.people.values()]
    .sort((x, y) => y.plays - x.plays || x.name.localeCompare(y.name))
    .slice(0, MAX_PEOPLE);
  const titles = [...w.titles.values()]
    .sort((x, y) => y.minutes - x.minutes || y.plays - x.plays || x.title.localeCompare(y.title))
    .slice(0, MAX_TITLES)
    .map((t) => ({ ...t, minutes: Math.round(t.minutes) }));
  return {
    days: o.days,
    since: a.since,
    rules: rules(),
    device: strip(found),
    exactDays: a.exactDays,
    profile,
    trend,
    // A cause whose plays all cost nothing is not a cause.
    causes: found.score.parts
      .filter((p) => p.minutes > 0)
      .map((p) => ({
        reason: p.reason,
        plays: p.plays,
        minutes: Math.round(p.minutes),
        share: share(p.minutes, found.score.minutes),
      })),
    fixes: found.clusterList.slice(0, MAX_FIXES),
    titles,
    people,
    cut: a.cut,
  };
}

/** A known device with no plays in the range: its identity and nothing it cannot say. */
function emptyDetail(
  db: Db,
  o: { id: number; days: number; tz: number; now: Date },
  since: string,
): DeviceDetail {
  const d = db.get<{
    name: string;
    client: string | null;
    platform: string | null;
    appVersion: string | null;
    firstSeenAt: string;
    lastSeenAt: string;
    instanceId: string;
    instanceName: string | null;
  }>(sql`
    select d.name as name, d.client as client, d.platform as platform, d.app_version as appVersion,
      d.first_seen_at as firstSeenAt, d.last_seen_at as lastSeenAt, d.instance_id as instanceId, i.name as instanceName
    from stream_devices d left join instances i on i.id = d.instance_id where d.id = ${o.id}`)!;
  const score = scoreDevice({ knownPlays: 0, converted: [], days: o.days });
  const empty = { values: [], unknown: 0 };
  return {
    days: o.days,
    since,
    rules: rules(),
    exactDays: null,
    device: {
      id: o.id,
      name: safe(d.name, 'Device'),
      label: safe(d.name, 'Device'),
      app: clean(d.client),
      platform: clean(d.platform),
      appVersion: clean(d.appVersion),
      server: { id: d.instanceId, name: d.instanceName },
      people: { count: 0, list: [] },
      addresses: null,
      plays: 0,
      playedMs: 0,
      firstSeenAt: d.firstSeenAt,
      lastPlayAt: d.lastSeenAt,
      isNew: false,
      shared: false,
      usual: { container: null, video: null, resolution: null, hdr: null, share: null },
      delivery: { direct: 0, repackaged: 0, converted: 0, unknown: 0 },
      convertedShare: null,
      score,
      loadShare: null,
      main: null,
    },
    profile: { container: empty, video: empty, audio: empty, resolution: empty, hdr: empty },
    trend: dayList(o.now.getTime(), o.days, o.tz).map((day) => ({
      day,
      direct: null,
      repackaged: null,
      converted: null,
    })),
    causes: [],
    fixes: [],
    titles: [],
    people: [],
    cut: false,
  };
}
