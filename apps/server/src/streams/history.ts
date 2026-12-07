// Stream history. Media servers only report what is playing right now, so
// Wardarr records each play from the session polls.
import {
  deviceKeyOf,
  heavierMethod,
  hourOfMinute,
  methodCode,
  minuteOf,
  normalizeStreamSettings,
  stateCode,
  type PlayMethod,
  type StreamSession,
  type StreamSettings,
} from '@wardarr/core';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { streamDevices, streamHistory, streamItems, streamSamples, streamSettings } from '../db/schema.js';
import type { GeoFields } from '../geo/privacy.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import { rangeStartMs } from './rhythm.js';

/** A gap longer than this between two polls is not counted as play time. */
const MAX_GAP_MS = 5 * 60_000;
/** A play's row is rewritten when its state or delivery changes, and otherwise once a minute (an SD card does not need more). */
const ROW_WRITE_EVERY_MS = 60_000;
const HOUR_MS = 3_600_000;

export interface PlayRow {
  id: number;
  instanceId: string;
  user: string;
  title: string;
  subtitle: string | null;
  mediaType: string;
  startedAt: string;
  endedAt: string | null;
  playedMs: number;
  progress: number;
  transcoding: boolean;
  resolution: string | null;
  client: string | null;
  /** The heaviest way it was delivered; null when the server did not say. */
  playMethod: PlayMethod | null;
  sourceKbps: number | null;
  peakKbps: number | null;
  container: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  subtitles: string | null;
  hdr: string | null;
  library: string | null;
  /** `import` rows come from older history and carry less detail. */
  source: string;
}

export interface StreamStats {
  days: number;
  plays: number;
  playedMs: number;
  transcodes: number;
  /**
   * Plays whose delivery is known: every play Wardarr watched, and an imported one only when its record says.
   * The converted share is of these, so an import that cannot say is not counted as "played directly".
   */
  deliveryKnown: number;
  /** Imported plays in the range, and how many of them have no play time (counted as 0 in `playedMs`, not known). */
  imported: number;
  importedNoTime: number;
  /** Plays per user, admins only. */
  /** `noTime`: imported plays of that user with no play time, which `playedMs` does not include. */
  users: Array<{ user: string; plays: number; playedMs: number; noTime: number }>;
  topTitles: Array<{ title: string; mediaType: string; plays: number }>;
  perDay: Array<{ day: string; plays: number }>;
  /** Plays by local weekday (0 = Monday) and hour of day: 7 rows of 24 counts. */
  perHour: number[][];
  /** Music and live TV of the range, which these numbers leave out: they have their own pages. */
  apart: { music: { plays: number; playedMs: number }; live: { plays: number; playedMs: number } };
}

/** The channel of a live play, trimmed; null for anything else and for a server that does not name it. */
const channelOf = (s: StreamSession): string | null =>
  s.mediaType === 'live' && s.channel?.trim() ? s.channel.trim().slice(0, 120) : null;

/**
 * Plays of films, shows and other video. Music and live TV have their own pages: they are short and many, or long and
 * unending, and would flatten "plays per day" and "most watched" into something that is neither.
 */
const APART = ['track', 'live'];
/** A play that was not in the last read: what a rule needs to know of it. No address. */
export interface StartedPlay {
  playId: number;
  instanceId: string;
  sessionId: string;
  user: string;
  title: string;
  subtitle: string | null;
  startedAt: string;
  playMethod: string | null;
  transcoding: boolean;
}

/** The newest sample written for an open play: enough to write one per minute and keep the worst state. */
interface LastSample {
  minute: number;
  state: number;
  kbps: number;
}

export class StreamHistoryService {
  /**
   * What the privacy setting keeps of a player address: the address as it is,
   * a shortened one, a keyed hash, or nothing (null).
   */
  protectAddress: (address: string) => string | null = (a) => a;
  /** Where a player address is, looked up before the address is protected; null without a lookup. */
  locate: (address: string) => GeoFields | null = () => null;
  /** Plays started before these times lose their address, or keep only their country; null keeps everything. */
  privacyCutoffs: () => { addressBefore: string; cityBefore: string } | null = () => null;
  /** Open plays only; an entry goes when its play ends, so this never outgrows the live sessions. */
  private readonly lastSample = new Map<number, LastSample>();
  /** When an open play's row was last written, and what it said then: rows change at most once a minute unless something does. */
  private readonly lastWrite = new Map<
    number,
    {
      at: number;
      state: string;
      method: string;
      transcoding: boolean;
      /** What a skipped write would have said; written when the play ends. */
      seen?: { at: string; progress: number };
      /** The highest bit rate of the reads that were not written. */
      peak?: number;
    }
  >();

  /** Told once for each play that is new, after its row is written. Nothing an address is in. */
  private readonly startListeners: Array<(play: StartedPlay) => void> = [];

  constructor(
    private readonly db: Db,
    runtime: InstanceRuntime,
    private readonly now: () => Date = () => new Date(),
  ) {
    runtime.onPolled((row, snapshot, fresh) => {
      if (fresh.has('sessions') && snapshot.sessions) this.record(row.id, snapshot.sessions);
    });
  }

  /** For rules and automations: a play that was not there at the last read. */
  onStarted(listener: (play: StartedPlay) => void): void {
    this.startListeners.push(listener);
  }

  /** Updates open plays with the sessions a media server reports right now. */
  record(instanceId: string, sessions: StreamSession[]): void {
    const now = this.now();
    const at = now.toISOString();
    const minute = minuteOf(now.getTime());
    const open = this.db
      .select()
      .from(streamHistory)
      .where(and(eq(streamHistory.instanceId, instanceId), isNull(streamHistory.endedAt)))
      .all();
    const byKey = new Map(open.map((r) => [`${r.sessionId}\u0000${r.title}`, r]));
    const seen = new Set<number>();
    const started: StartedPlay[] = [];

    this.db.transaction((tx) => {
      for (const s of sessions) {
        const progress = Math.round(Math.max(0, Math.min(1, s.progress)) * 100);
        const row = byKey.get(`${s.id}\u0000${s.title}`);
        let playId: number;
        if (row) {
          playId = row.id;
          seen.add(row.id);
          const gap = now.getTime() - Date.parse(row.lastSeenAt);
          const written = this.lastWrite.get(row.id);
          // Compared by the heaviest way so far: a session that flaps between two ways is not a change each time.
          const method0 = heavierMethod((written?.method || null) as PlayMethod | null, s.playMethod) ?? '';
          const converted = row.transcoding || s.transcoding;
          // A paused play sends nothing: its rate is no peak.
          const rate = s.state === 'paused' ? 0 : (s.targetKbps ?? 0);
          // A clock that stepped back makes the time since the last write negative: that is not "quiet".
          const since = written ? now.getTime() - written.at : -1;
          const quiet =
            written !== undefined &&
            since >= 0 &&
            since < ROW_WRITE_EVERY_MS &&
            written.state === s.state &&
            written.method === method0 &&
            written.transcoding === converted &&
            (row.address !== null || !this.addressOf(s));
          if (quiet) {
            written.seen = { at, progress };
            written.peak = Math.max(written.peak ?? 0, rate);
            this.sample(tx, playId, minute, s);
            continue;
          }
          this.lastWrite.set(row.id, {
            at: now.getTime(),
            state: s.state,
            method: heavierMethod(row.playMethod as PlayMethod | null, s.playMethod) ?? '',
            transcoding: converted,
          });
          // The time since the last write counts as played when the play was playing then (the state it had before this change).
          const played = (written?.state ?? s.state) === 'playing' && gap > 0 && gap <= MAX_GAP_MS ? gap : 0;
          const method = heavierMethod(row.playMethod as PlayMethod | null, s.playMethod);
          tx.update(streamHistory)
            .set({
              lastSeenAt: at,
              playedMs: row.playedMs + played,
              progress: Math.max(row.progress, progress),
              transcoding: row.transcoding || s.transcoding,
              resolution: s.resolution ?? row.resolution,
              // What the server only tells once it converts, or once the player settles.
              playMethod: method,
              // What a failed read at the start left empty is filled in when a later read has it.
              container: row.container ?? s.container ?? null,
              videoCodec: row.videoCodec ?? s.videoCodec ?? null,
              audioCodec: row.audioCodec ?? s.audioCodec ?? null,
              audioChannels: row.audioChannels ?? s.audioChannels ?? null,
              hdr: row.hdr ?? s.hdr ?? null,
              library: row.library ?? s.library ?? null,
              channel: row.channel ?? channelOf(s),
              itemRef: row.itemRef ?? this.itemRef(tx, instanceId, s),
              deviceRef: row.deviceRef ?? this.deviceRef(tx, instanceId, s, at),
              peakKbps: Math.max(row.peakKbps ?? 0, written?.peak ?? 0, rate) || null,
              sourceKbps: row.sourceKbps ?? s.sourceKbps ?? null,
              address: row.address ?? this.addressOf(s),
              // An address that arrives after the first read still gets its place.
              ...(row.geoKind === null ? this.placeOf(s) : {}),
              videoCodecOut: row.videoCodecOut ?? s.videoCodecOut ?? null,
              audioCodecOut: row.audioCodecOut ?? s.audioCodecOut ?? null,
              subtitles:
                !row.subtitles || row.subtitles === 'none' ? (s.subtitles ?? row.subtitles) : row.subtitles,
              // A known false stays false; only a later true changes it.
              tonemapped: row.tonemapped || s.tonemapped ? true : (row.tonemapped ?? s.tonemapped ?? null),
            })
            .where(eq(streamHistory.id, row.id))
            .run();
        } else {
          const inserted = tx
            .insert(streamHistory)
            .values({
              instanceId,
              sessionId: s.id,
              user: s.user,
              title: s.title,
              subtitle: s.subtitle ?? null,
              mediaType: s.mediaType,
              startedAt: at,
              lastSeenAt: at,
              durationMs: s.durationMs,
              progress,
              transcoding: s.transcoding,
              resolution: s.resolution ?? null,
              // The device name, as Home's "Now playing" shows it; the player app only without one.
              client: s.device ?? s.client ?? null,
              itemRef: this.itemRef(tx, instanceId, s),
              deviceRef: this.deviceRef(tx, instanceId, s, at),
              address: this.addressOf(s),
              ...this.placeOf(s),
              playMethod: s.playMethod ?? null,
              sourceKbps: s.sourceKbps ?? null,
              peakKbps: s.targetKbps ?? null,
              container: s.container ?? null,
              videoCodec: s.videoCodec ?? null,
              audioCodec: s.audioCodec ?? null,
              audioChannels: s.audioChannels ?? null,
              videoCodecOut: s.videoCodecOut ?? null,
              audioCodecOut: s.audioCodecOut ?? null,
              subtitles: s.subtitles ?? null,
              hdr: s.hdr ?? null,
              tonemapped: s.tonemapped ?? null,
              library: s.library ?? null,
              channel: channelOf(s),
            })
            .returning({ id: streamHistory.id })
            .get();
          playId = inserted.id;
          started.push({
            playId,
            instanceId,
            sessionId: s.id,
            user: s.user,
            title: s.title,
            subtitle: s.subtitle ?? null,
            startedAt: at,
            playMethod: s.playMethod ?? null,
            transcoding: s.transcoding,
          });
          this.lastWrite.set(playId, {
            at: now.getTime(),
            state: s.state,
            method: s.playMethod ?? '',
            transcoding: s.transcoding,
          });
        }
        this.sample(tx, playId, minute, s);
      }
      // A session the server no longer reports has ended.
      for (const row of open) {
        if (seen.has(row.id)) continue;
        this.lastSample.delete(row.id);
        const w = this.lastWrite.get(row.id);
        this.lastWrite.delete(row.id);
        // The last reads were not written: the end carries what they said.
        const late = w?.seen;
        const gap = late ? Date.parse(late.at) - Date.parse(row.lastSeenAt) : 0;
        tx.update(streamHistory)
          .set(
            late
              ? {
                  endedAt: late.at < row.startedAt ? row.startedAt : late.at,
                  lastSeenAt: late.at,
                  progress: Math.max(row.progress, late.progress),
                  peakKbps: Math.max(row.peakKbps ?? 0, w.peak ?? 0) || null,
                  playedMs: row.playedMs + (w.state === 'playing' && gap > 0 && gap <= MAX_GAP_MS ? gap : 0),
                }
              : { endedAt: row.lastSeenAt < row.startedAt ? row.startedAt : row.lastSeenAt },
          )
          .where(eq(streamHistory.id, row.id))
          .run();
      }
    });
    // After the commit, and whatever a listener does, the read has been recorded.
    for (const play of started)
      for (const l of this.startListeners) {
        try {
          l(play);
        } catch {
          // A listener that fails must not stop the recorder.
        }
      }
  }

  private addressOf(s: StreamSession): string | null {
    return s.address ? this.protectAddress(s.address) : null;
  }

  /** The place columns of a play, from the raw address that never reaches the database itself. */
  private placeOf(s: StreamSession): Partial<typeof streamHistory.$inferInsert> {
    const f = s.address ? this.locate(s.address) : null;
    if (!f) return {};
    const { org, ...rest } = f;
    return { ...rest, network: org };
  }

  /** One row per item and server; later plays of the same item reuse it. */
  itemRef(tx: Tx, instanceId: string, s: Pick<StreamSession, 'item' | 'mediaType' | 'title'>): number | null {
    const item = s.item;
    if (!item?.key) return null;
    const values = {
      instanceId,
      itemKey: item.key,
      mediaType: s.mediaType,
      title: item.grandparentTitle ?? s.title,
      grandparentTitle: item.grandparentTitle ?? null,
      parentTitle: item.parentTitle ?? null,
      season: item.season ?? null,
      episode: item.episode ?? null,
      year: item.year ?? null,
      imdb: item.imdb ?? null,
      tmdb: item.tmdb ?? null,
      tvdb: item.tvdb ?? null,
      mbid: item.mbid ?? null,
    };
    // A later play may know more (ids arrive with the item's own metadata): fill gaps, never erase.
    return tx
      .insert(streamItems)
      .values(values)
      .onConflictDoUpdate({
        target: [streamItems.instanceId, streamItems.itemKey],
        set: {
          imdb: sql`coalesce(${streamItems.imdb}, excluded.imdb)`,
          tmdb: sql`coalesce(${streamItems.tmdb}, excluded.tmdb)`,
          tvdb: sql`coalesce(${streamItems.tvdb}, excluded.tvdb)`,
          mbid: sql`coalesce(${streamItems.mbid}, excluded.mbid)`,
          year: sql`coalesce(${streamItems.year}, excluded.year)`,
        },
      })
      .returning({ id: streamItems.id })
      .get().id;
  }

  /** One row per device and server; a rename or an app update changes the row, not the history. */
  private deviceRef(tx: Tx, instanceId: string, s: StreamSession, at: string): number | null {
    const key = deviceKeyOf(s);
    if (!key) return null;
    return tx
      .insert(streamDevices)
      .values({
        instanceId,
        deviceKey: key,
        name: s.device ?? s.client ?? '',
        client: s.client ?? null,
        platform: s.platform ?? null,
        appVersion: s.appVersion ?? null,
        firstSeenAt: at,
        lastSeenAt: at,
      })
      .onConflictDoUpdate({
        target: [streamDevices.instanceId, streamDevices.deviceKey],
        set: {
          name: sql`excluded.name`,
          client: sql`coalesce(excluded.client, ${streamDevices.client})`,
          platform: sql`coalesce(excluded.platform, ${streamDevices.platform})`,
          appVersion: sql`coalesce(excluded.app_version, ${streamDevices.appVersion})`,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      })
      .returning({ id: streamDevices.id })
      .get().id;
  }

  /**
   * One measurement per play and minute. A minute that saw a stall or a pause
   * keeps it, and the highest bitrate of the minute wins, so a short buffering
   * between two polls is not lost.
   */
  private sample(tx: Tx, playId: number, minute: number, s: StreamSession): void {
    const state = stateCode(s.state);
    // A paused play sends nothing: its bit rate would inflate the hour's bandwidth.
    const kbps = s.state === 'paused' ? 0 : (s.targetKbps ?? 0);
    const last = this.lastSample.get(playId);
    if (!last || last.minute !== minute) {
      tx.insert(streamSamples)
        .values({
          playId,
          minute,
          kbps: s.state === 'paused' ? null : (s.targetKbps ?? null),
          state,
          method: methodCode(s.playMethod),
          positionS: s.positionMs === null ? null : Math.round(s.positionMs / 1000),
        })
        .onConflictDoNothing()
        .run();
      this.lastSample.set(playId, { minute, state, kbps });
    } else if (state > last.state || kbps > last.kbps) {
      tx.update(streamSamples)
        .set({
          kbps: Math.max(kbps, last.kbps) || null,
          state: Math.max(state, last.state),
          method: sql`nullif(max(coalesce(${streamSamples.method}, -1), ${methodCode(s.playMethod) ?? -1}), -1)`,
        })
        .where(and(eq(streamSamples.playId, playId), eq(streamSamples.minute, minute)))
        .run();
      last.state = Math.max(state, last.state);
      last.kbps = Math.max(kbps, last.kbps);
    }
  }

  /** Recent plays, newest first. */
  recent(limit = 50, before?: number): PlayRow[] {
    return (
      this.db
        .select({
          id: streamHistory.id,
          instanceId: streamHistory.instanceId,
          user: streamHistory.user,
          title: streamHistory.title,
          subtitle: streamHistory.subtitle,
          mediaType: streamHistory.mediaType,
          startedAt: streamHistory.startedAt,
          endedAt: streamHistory.endedAt,
          playedMs: streamHistory.playedMs,
          progress: streamHistory.progress,
          transcoding: streamHistory.transcoding,
          resolution: streamHistory.resolution,
          client: streamHistory.client,
          playMethod: streamHistory.playMethod,
          sourceKbps: streamHistory.sourceKbps,
          peakKbps: streamHistory.peakKbps,
          container: streamHistory.container,
          videoCodec: streamHistory.videoCodec,
          audioCodec: streamHistory.audioCodec,
          subtitles: streamHistory.subtitles,
          hdr: streamHistory.hdr,
          library: streamHistory.library,
          source: streamHistory.source,
        })
        .from(streamHistory)
        // The list of the film and show page: music and live TV have their own pages.
        .where(
          and(notInArray(streamHistory.mediaType, APART), before ? lt(streamHistory.id, before) : undefined),
        )
        .orderBy(desc(streamHistory.id))
        .limit(Math.min(Math.max(limit, 1), 200))
        .all() as PlayRow[]
    );
  }

  /** Aggregated plays of the last `days` days. `withUsers` adds plays per user. */
  stats(days: number, withUsers: boolean, tzMinutes = 0): StreamStats {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    const where = and(gte(streamHistory.startedAt, since), notInArray(streamHistory.mediaType, APART));
    const apartSince = new Date(rangeStartMs(this.now().getTime(), days, tzMinutes)).toISOString();
    // What this page leaves out, so it can say where it went (the index on kind and time keeps this a short read).
    const left = this.db
      .select({
        kind: streamHistory.mediaType,
        plays: sql<number>`count(*)`,
        playedMs: sql<number>`coalesce(sum(${streamHistory.playedMs}), 0)`,
      })
      .from(streamHistory)
      // The same start as the Music and Live TV pages (the viewer's midnight), so the line here is their total.
      .where(and(gte(streamHistory.startedAt, apartSince), inArray(streamHistory.mediaType, APART)))
      .groupBy(streamHistory.mediaType)
      .all();
    const apart = (kind: string) => {
      const r = left.find((x) => x.kind === kind);
      return { plays: Number(r?.plays ?? 0), playedMs: Number(r?.playedMs ?? 0) };
    };
    const totals = this.db
      .select({
        plays: sql<number>`count(*)`,
        playedMs: sql<number>`coalesce(sum(${streamHistory.playedMs}), 0)`,
        transcodes: sql<number>`coalesce(sum(${streamHistory.transcoding}), 0)`,
        deliveryKnown: sql<number>`coalesce(sum(${streamHistory.importId} is null or ${streamHistory.playMethod} is not null or ${streamHistory.transcoding} = 1), 0)`,
        imported: sql<number>`coalesce(sum(${streamHistory.importId} is not null), 0)`,
        importedNoTime: sql<number>`coalesce(sum(${streamHistory.importId} is not null and ${streamHistory.playedMs} = 0), 0)`,
      })
      .from(streamHistory)
      .where(where)
      .get() ?? { plays: 0, playedMs: 0, transcodes: 0, deliveryKnown: 0, imported: 0, importedNoTime: 0 };
    const users = withUsers
      ? this.db
          .select({
            user: streamHistory.user,
            plays: sql<number>`count(*)`,
            playedMs: sql<number>`coalesce(sum(${streamHistory.playedMs}), 0)`,
            noTime: sql<number>`coalesce(sum(${streamHistory.importId} is not null and ${streamHistory.playedMs} = 0), 0)`,
          })
          .from(streamHistory)
          .where(where)
          .groupBy(streamHistory.user)
          .orderBy(desc(sql`count(*)`))
          .limit(50)
          .all()
      : [];
    const topTitles = this.db
      .select({
        title: streamHistory.title,
        mediaType: streamHistory.mediaType,
        plays: sql<number>`count(*)`,
      })
      .from(streamHistory)
      .where(where)
      .groupBy(streamHistory.title, streamHistory.mediaType)
      .orderBy(desc(sql`count(*)`), streamHistory.title)
      .limit(10)
      .all();
    const day = sql<string>`substr(${streamHistory.startedAt}, 1, 10)`;
    const perDay = this.db
      .select({ day, plays: sql<number>`count(*)` })
      .from(streamHistory)
      .where(where)
      .groupBy(day)
      .orderBy(day)
      .all();
    // SQLite shifts the UTC start to the viewer's local time before bucketing.
    const local = sql`datetime(${streamHistory.startedAt}, ${`${tzMinutes >= 0 ? '+' : ''}${tzMinutes} minutes`})`;
    const weekday = sql<string>`strftime('%w', ${local})`;
    const hour = sql<string>`strftime('%H', ${local})`;
    const hourly = this.db
      .select({ weekday, hour, plays: sql<number>`count(*)` })
      .from(streamHistory)
      .where(where)
      .groupBy(weekday, hour)
      .all();
    const perHour = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    for (const h of hourly) {
      // strftime %w counts from Sunday; the grid starts on Monday.
      const row = (Number(h.weekday) + 6) % 7;
      const col = Number(h.hour);
      if (perHour[row] && col >= 0 && col < 24) perHour[row][col] = Number(h.plays);
    }
    return {
      days,
      perHour,
      apart: { music: apart('track'), live: apart('live') },
      plays: Number(totals.plays),
      playedMs: Number(totals.playedMs),
      transcodes: Number(totals.transcodes),
      deliveryKnown: Number(totals.deliveryKnown),
      imported: Number(totals.imported),
      importedNoTime: Number(totals.importedNoTime),
      users: users.map((u) => ({
        ...u,
        plays: Number(u.plays),
        playedMs: Number(u.playedMs),
        noTime: Number(u.noTime),
      })),
      topTitles: topTitles.map((t) => ({ ...t, plays: Number(t.plays) })),
      perDay: perDay.map((d) => ({ day: d.day, plays: Number(d.plays) })),
    };
  }

  settings(): StreamSettings {
    const row = this.db.select().from(streamSettings).where(eq(streamSettings.id, 1)).get();
    return normalizeStreamSettings(row?.config);
  }

  saveSettings(next: unknown): StreamSettings {
    const settings = normalizeStreamSettings(next);
    const config: Record<string, unknown> = { ...settings };
    const at = this.now().toISOString();
    this.db
      .insert(streamSettings)
      .values({ id: 1, config, updatedAt: at })
      .onConflictDoUpdate({ target: streamSettings.id, set: { config, updatedAt: at } })
      .run();
    return settings;
  }

  /** How much is stored, so the settings can say what a number of days costs. */
  counts(): { plays: number; samples: number; hourly: number; oldestPlay: string | null } {
    const one = (q: string) => Number((this.db.get(sql.raw(q)) as { n: number } | undefined)?.n ?? 0);
    const oldest = this.db.get(sql`select min(started_at) as at from stream_history`) as {
      at: string | null;
    };
    return {
      plays: one('select count(*) as n from stream_history'),
      samples: one('select count(*) as n from stream_samples'),
      hourly: one('select count(*) as n from stream_hourly'),
      oldestPlay: oldest?.at ?? null,
    };
  }

  /**
   * Folds the measurements of every finished hour into one row per server and
   * hour. Each hour is folded once, when it is over, so running this again
   * changes nothing and a server that was off for days catches up in one go.
   */
  rollup(): void {
    const currentHour = hourOfMinute(minuteOf(this.now().getTime()));
    this.db.run(sql`
      insert into stream_hourly (instance_id, hour, direct_play_min, direct_stream_min, transcode_min,
        buffering_min, kbps_sum, kbps_n, peak_kbps, peak_streams, peak_total_kbps, away_peak_kbps, home_kbps_sum,
        home_kbps_n)
      ${hourlyFold(sql`s.minute < ${currentHour * 60}`)}
    `);
    this.db.run(sql`
      insert into stream_live_hourly (instance_id, hour, peak_streams, peak_channels, unnamed)
      ${liveFold(sql`s.minute < ${currentHour * 60}`)}
    `);
  }

  /** Rolls up, then drops measurements and plays that are past the retention settings. */
  prune(): void {
    let failure: unknown;
    try {
      this.rollup();
    } catch (error) {
      // A roll-up that fails keeps the samples (they are not folded yet) but must not stop the rest; it is thrown after it.
      failure = error;
    }
    const { historyKeepDays, sampleKeepDays } = this.settings();
    const now = this.now().getTime();
    // Whole hours only, so an hour is never half rolled up and half gone.
    const sampleCutoff = hourOfMinute(minuteOf(now - sampleKeepDays * 86_400_000 - HOUR_MS)) * 60;
    if (failure === undefined)
      this.db.delete(streamSamples).where(lt(streamSamples.minute, sampleCutoff)).run();
    // What the privacy setting keeps shorter than the play: the address, then town and coordinates.
    // ponytail: rescans already-cleared old rows each day via the started_at index; fine up to a few million plays.
    const privacy = this.privacyCutoffs();
    if (privacy) {
      this.db
        .update(streamHistory)
        .set({ address: null })
        .where(and(lt(streamHistory.startedAt, privacy.addressBefore), isNotNull(streamHistory.address)))
        .run();
      this.db
        .update(streamHistory)
        .set({ region: null, city: null, lat: null, lon: null, accuracyKm: null })
        .where(
          and(
            lt(streamHistory.startedAt, privacy.cityBefore),
            or(isNotNull(streamHistory.region), isNotNull(streamHistory.city), isNotNull(streamHistory.lat)),
          ),
        )
        .run();
    }
    if (historyKeepDays > 0) {
      const cutoff = new Date(now - historyKeepDays * 86_400_000).toISOString();
      // Imported plays are exempt: they are all there is of the time before Wardarr watched, and a person
      // chose to bring them in. They go when the import is rolled back.
      this.db
        .delete(streamHistory)
        .where(and(lt(streamHistory.startedAt, cutoff), isNull(streamHistory.importId)))
        .run();
      // stream_live_hourly stays, like stream_hourly: a day it has no row for must not read as a quiet one.
      // Samples of deleted plays go too, unless the roll-up failed: they are not folded yet.
      if (failure === undefined)
        this.db.run(sql`delete from stream_samples where play_id not in (select id from stream_history)`);
      this.db.run(
        sql`delete from stream_items where id not in (select item_ref from stream_history where item_ref is not null)`,
      );
      this.db.run(
        sql`delete from stream_devices where id not in (select device_ref from stream_history where device_ref is not null)`,
      );
    }
    if (failure !== undefined) throw failure;
  }
}

/**
 * The select that folds the per-minute samples of live TV plays into one row per server and hour, for the hours not
 * folded yet. Per minute it counts the streams and the different channels (see `streamLiveHourly`); per hour it
 * keeps the highest of each. `where` limits the samples (alias `s`); the live TV report reads it for the hours that
 * are not rolled up yet. Starts from the live plays (indexed by kind), so it never scans the samples of films.
 */
export function liveFold(where: SQL) {
  return sql`
    select instance_id, minute / 60 as hour, max(streams) as peak_streams, max(channels) as peak_channels,
      max(unnamed) as unnamed
    from (
      select h.instance_id as instance_id, s.minute as minute, count(*) as streams,
        count(distinct lower(h.channel)) + coalesce(sum(h.channel is null), 0) as channels,
        coalesce(max(h.channel is null), 0) as unnamed
      from stream_history h
      join stream_samples s on s.play_id = h.id
      where h.media_type = 'live' and ${where}
      group by h.instance_id, s.minute
    ) per_minute
    where not exists (
      select 1 from stream_live_hourly r where r.instance_id = per_minute.instance_id and r.hour = per_minute.minute / 60
    )
    group by instance_id, minute / 60
  `;
}

/** A play on a private or loopback address stays at home; its bit rate never reaches the upload. */
const AT_HOME = sql`coalesce(h.geo_kind, '') in ('private', 'loopback')`;

/**
 * The select that folds per-minute samples into one row per server and hour, for the hours not folded yet.
 * `where` limits the samples (an alias `s` for the sample and `h` for its play). The roll-up inserts it;
 * the delivery report reads it for the hours that are not rolled up yet. Columns: instance, hour, minutes by
 * delivery, buffering minutes, bit rate sum and count, highest single rate, most streams at once, the highest
 * total rate in a minute, the highest total of plays not at home, the rate sum of plays at home and
 * how many minutes of them had a rate. The four last are null when the hour measured no rate at all.
 */
export function hourlyFold(where: SQL) {
  return sql`
    select instance_id, minute / 60 as hour,
      sum(direct_play) as direct_play_min, sum(direct_stream) as direct_stream_min,
      sum(transcode) as transcode_min, sum(buffering) as buffering_min,
      sum(kbps_sum) as kbps_sum, sum(kbps_n) as kbps_n, max(peak) as peak_kbps, max(streams) as peak_streams,
      case when sum(kbps_n) > 0 then max(kbps_sum) end as peak_total_kbps,
      case when sum(kbps_n) > 0 then max(away) end as away_peak_kbps,
      case when sum(kbps_n) > 0 then sum(home) end as home_kbps_sum,
      case when sum(kbps_n) > 0 then sum(home_n) end as home_kbps_n
    from (
      select h.instance_id as instance_id, s.minute as minute, count(*) as streams,
        coalesce(sum(s.method = 0), 0) as direct_play, coalesce(sum(s.method = 1), 0) as direct_stream,
        coalesce(sum(s.method >= 2), 0) as transcode, coalesce(sum(s.state = 2), 0) as buffering,
        coalesce(sum(s.kbps), 0) as kbps_sum, count(s.kbps) as kbps_n, coalesce(max(s.kbps), 0) as peak,
        coalesce(sum(case when ${AT_HOME} then 0 else s.kbps end), 0) as away,
        coalesce(sum(case when ${AT_HOME} then s.kbps end), 0) as home,
        count(case when ${AT_HOME} then s.kbps end) as home_n
      from stream_samples s
      join stream_history h on h.id = s.play_id
      where ${where}
      group by h.instance_id, s.minute
    ) per_minute
    where not exists (
      select 1 from stream_hourly r where r.instance_id = per_minute.instance_id and r.hour = per_minute.minute / 60
    )
    group by instance_id, minute / 60
  `;
}

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
