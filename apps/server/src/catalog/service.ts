// The catalog: what the media servers hold, and three reports on it
// (duplicates, stale content, titles nobody finished).
//
// Titles come from the library count Wardarr already runs, never from a read on
// the request path. Plays are folded into the title rows once an hour (and after
// each count): the page then reads indexed columns and one summary row, and a
// library of 50 000 titles is paged, not loaded.
import {
  FINISHED_PERCENT,
  GLANCE_MS,
  MIN_MATCH_RATE,
  STALE_DAYS,
  SURE_MATCH_RATE,
  daysSince,
  groupTitles,
  idleSince,
  isMatchable,
  normalizeTitle,
  observedSince,
  pickKeeper,
  redundantBytes,
  type CatalogEntry,
  type CatalogKind,
  type CopyFacts,
} from '@wardarr/core';
import type Database from 'better-sqlite3';
import type { EventBus } from '../events/bus.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import type { Db } from '../db/index.js';
import type { StreamHistoryService } from '../streams/history.js';

/** Rows read from the title table at a time while rolling up. */
const PAGE = 5000;
/** Lets other work run: a rollup of a big library must not hold the process for seconds. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
export const MAX_PAGE = 100;

interface Agg {
  plays: number;
  viewers: number;
  last: string | null;
  finishedViewers: number;
  quitViewers: number;
  quitPlays: number;
  quitProgress: number;
}

const EMPTY_AGG: Agg = {
  plays: 0,
  viewers: 0,
  last: null,
  finishedViewers: 0,
  quitViewers: 0,
  quitPlays: 0,
  quitProgress: 0,
};

function merge(a: Agg | undefined, b: Agg | undefined): Agg {
  if (!a) return b ?? EMPTY_AGG;
  if (!b) return a;
  return {
    plays: a.plays + b.plays,
    // Distinct viewers cannot be added up exactly across two ways of finding a title; the larger is the floor.
    viewers: Math.max(a.viewers, b.viewers),
    last: a.last && b.last ? (a.last > b.last ? a.last : b.last) : (a.last ?? b.last),
    finishedViewers: Math.max(a.finishedViewers, b.finishedViewers),
    quitViewers: Math.max(a.quitViewers, b.quitViewers),
    quitPlays: a.quitPlays + b.quitPlays,
    quitProgress: a.quitProgress + b.quitProgress,
  };
}

export interface Bucket {
  titles: number;
  bytes: number;
  /** Titles in it whose size the server did not report, so `bytes` is a floor. */
  unsized: number;
}

export interface ServerSummary {
  instanceId: string;
  titles: number;
  bytes: number;
  /** How many titles carry each field: what this server reports. */
  fields: { size: number; year: number; ids: number; added: number; resolution: number };
  unmatchable: number;
  observedSince: string | null;
  plays: number;
  matched: number;
}

export interface Summary {
  at: string;
  titles: number;
  bytes: number;
  byKind: Record<string, Bucket>;
  byResolution: Array<{ key: string } & Bucket>;
  servers: ServerSummary[];
  duplicates: { byId: Bucket & { groups: number }; byName: Bucket & { groups: number }; sameServer: number };
  /** Per number of days: where every title stands. */
  stale: Record<string, Record<'recent' | 'tooNew' | 'sure' | 'likely' | 'unknown', Bucket>>;
  unfinished: { titles: number; severalViewers: number; quitPlays: number };
}

const emptyBucket = (): Bucket => ({ titles: 0, bytes: 0, unsized: 0 });

type FieldCounts = ServerSummary['fields'] & { titles: number; bytes: number; unmatchable: number };
const emptyFields = (): FieldCounts => ({
  titles: 0,
  bytes: 0,
  unmatchable: 0,
  size: 0,
  year: 0,
  ids: 0,
  added: 0,
  resolution: 0,
});

export interface TitleRow {
  id: number;
  instanceId: string;
  serverName: string;
  kind: CatalogKind;
  title: string;
  year: number | null;
  library: string | null;
  seasons: number | null;
  episodes: number | null;
  files: number;
  sizeBytes: number | null;
  extraBytes: number | null;
  resolution: string | null;
  videoCodec: string | null;
  addedAt: string | null;
  lastPlayedAt: string | null;
  plays: number;
  viewers: number;
  groupKey: string | null;
  /** Score in Radarr or Sonarr (percent of the best file the profile allows), where found by name and year. */
  arrScore: number | null;
}

export interface TitleQuery {
  server?: string;
  kind?: CatalogKind;
  library?: string;
  resolution?: string;
  codec?: string;
  q?: string;
  yearFrom?: number;
  yearTo?: number;
  minBytes?: number;
  played?: 'never' | 'recent' | 'stale' | 'unfinished' | 'duplicate';
  days: number;
  sort: 'title' | 'size' | 'added' | 'played' | 'year';
  dir: 'asc' | 'desc';
  offset: number;
  limit: number;
}

const SORTS: Record<TitleQuery['sort'], string> = {
  title: 't.norm',
  size: 't.size_bytes',
  added: 't.added_at',
  played: 't.last_played_at',
  year: 't.year',
};

/** Columns every list reads, camel-cased. */
const COLS = `t.id, t.instance_id as instanceId, t.kind, t.title, t.norm, t.year, t.library, t.seasons, t.episodes,
  t.files, t.size_bytes as sizeBytes, t.extra_bytes as extraBytes, t.resolution, t.video_codec as videoCodec,
  t.added_at as addedAt, t.last_played_at as lastPlayedAt, t.plays, t.viewers, t.group_key as groupKey,
  t.quit_viewers as quitViewers, t.quit_plays as quitPlays, t.quit_at as quitAt, t.idle_sure as idleSure,
  t.finished_viewers as finishedViewers`;

type Raw = Omit<TitleRow, 'serverName' | 'arrScore'> & {
  norm: string;
  quitViewers: number;
  quitPlays: number;
  quitAt: number | null;
  idleSure: number;
  finishedViewers: number;
};

export class CatalogService {
  /** A rollup in progress; a second one asked for meanwhile waits for the next. */
  private rolling = false;
  private pending = false;
  /** Looks a title up in Radarr and Sonarr's scores; set by the app. */
  scoreLookup: () => (kind: CatalogKind, norm: string, year: number | null) => number | null = () => () =>
    null;
  /** The disk that fills fastest, for "this buys N days"; set by the app. */
  growth: () => { label: string; bytesPerDay: number; daysLeft: number | null } | null = () => null;

  constructor(
    private readonly db: Db,
    private readonly runtime: InstanceRuntime,
    private readonly history: StreamHistoryService,
    private readonly bus: EventBus,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private get sqlite(): Database.Database {
    // Bulk work uses prepared statements; drizzle keeps the connection it was given.
    return (this.db as unknown as { $client: Database.Database }).$client;
  }

  /** Media servers that are connected and enabled. */
  servers() {
    return this.runtime
      .snapshots()
      .filter(({ row, def }) => row.enabled && def.capabilities.includes('library'))
      .map(({ row, def }) => ({
        id: row.id,
        name: row.name,
        adapter: def.id,
        adapterName: def.name,
        createdAt: row.createdAt,
      }));
  }

  // ----------------------------------------------------------------- filling

  /** Whether the server's titles are known already (the first count after an update has not run yet if not). */
  has(instanceId: string): boolean {
    return !!this.sqlite
      .prepare('select 1 from catalog_titles where instance_id = ? limit 1')
      .get(instanceId);
  }

  /** Takes in a batch of titles met during a count; `stamp` marks the count they belong to. */
  add(instanceId: string, stamp: string, titles: CatalogEntry[]): void {
    const upsert = this.sqlite.prepare(`
      insert into catalog_titles (instance_id, item_key, kind, title, norm, year, imdb, tmdb, tvdb, library,
        seasons, episodes, files, size_bytes, extra_bytes, resolution, video_codec, added_at, seen_at)
      values (@instanceId, @key, @kind, @title, @norm, @year, @imdb, @tmdb, @tvdb, @library,
        @seasons, @episodes, @files, @sizeBytes, @extraBytes, @resolution, @videoCodec, @addedAt, @stamp)
      on conflict (instance_id, item_key) do update set
        kind = excluded.kind, title = excluded.title, norm = excluded.norm, year = excluded.year,
        imdb = excluded.imdb, tmdb = excluded.tmdb, tvdb = excluded.tvdb, library = excluded.library,
        seasons = excluded.seasons, episodes = excluded.episodes, files = excluded.files,
        size_bytes = excluded.size_bytes, extra_bytes = excluded.extra_bytes, resolution = excluded.resolution,
        video_codec = excluded.video_codec, added_at = excluded.added_at, seen_at = excluded.seen_at
    `);
    this.sqlite.transaction(() => {
      for (const t of titles) {
        if (!t.key || !t.title.trim()) continue;
        upsert.run({
          instanceId,
          key: t.key,
          kind: t.kind,
          title: t.title.slice(0, 300),
          norm: normalizeTitle(t.title),
          year: t.year ?? null,
          imdb: t.imdb ?? null,
          tmdb: t.tmdb ?? null,
          tvdb: t.tvdb ?? null,
          library: t.library ?? null,
          seasons: t.seasons ?? null,
          episodes: t.episodes ?? null,
          files: Math.max(1, t.files),
          sizeBytes: t.sizeBytes,
          extraBytes: t.extraBytes,
          resolution: t.resolution ?? null,
          videoCodec: t.videoCodec ?? null,
          addedAt: t.addedAt ?? null,
          stamp,
        });
      }
    })();
  }

  /** A count ended well: what it did not meet is gone from the server. Then the numbers are worked out again. */
  finish(instanceId: string, stamp: string): Promise<void> {
    this.sqlite
      .prepare('delete from catalog_titles where instance_id = ? and seen_at < ?')
      .run(instanceId, stamp);
    return this.rollup();
  }

  /** Forgets titles of servers that were removed. */
  prune(): void {
    const ids = this.runtime.snapshots().map(({ row }) => row.id);
    const marks = ids.map(() => '?').join(',');
    const where = ids.length ? `instance_id not in (${marks})` : '1 = 1';
    this.sqlite.prepare(`delete from catalog_titles where ${where}`).run(...ids);
    this.sqlite.prepare(`delete from catalog_servers where ${where}`).run(...ids);
  }

  // ----------------------------------------------------------------- rollup

  /** Plays per title, as numbers only: one row per title that was played. */
  private playsBy(from: string, where: string, key: string): Map<string, Agg> {
    const rows = this.sqlite
      .prepare(
        `select iid, k, sum(n) as plays, count(*) as viewers, max(last) as last,
           sum(fin) as finV, sum(case when ab > 0 and fin = 0 then 1 else 0 end) as quitV,
           sum(ab) as quitP, sum(abp) as abp
         from (
           select ${key} as k, h.instance_id as iid, h.user as u, count(*) as n, max(h.started_at) as last,
             max(case when h.source = 'live' and h.ended_at is not null and h.progress >= ${FINISHED_PERCENT} then 1 else 0 end) as fin,
             sum(case when h.source = 'live' and h.ended_at is not null and h.progress < ${FINISHED_PERCENT} and h.played_ms >= ${GLANCE_MS} then 1 else 0 end) as ab,
             sum(case when h.source = 'live' and h.ended_at is not null and h.progress < ${FINISHED_PERCENT} and h.played_ms >= ${GLANCE_MS} then h.progress else 0 end) as abp
           from stream_history h ${from}
           where ${where}
           group by iid, k, u
         ) group by iid, k`,
      )
      .all() as Array<{
      iid: string;
      k: string;
      plays: number;
      viewers: number;
      last: string | null;
      finV: number;
      quitV: number;
      quitP: number;
      abp: number;
    }>;
    const out = new Map<string, Agg>();
    for (const r of rows) {
      out.set(`${r.iid}\u0000${r.k}`, {
        plays: r.plays,
        viewers: r.viewers,
        last: r.last,
        finishedViewers: r.finV,
        quitViewers: r.quitV,
        quitPlays: r.quitP,
        quitProgress: r.abp,
      });
    }
    return out;
  }

  /** The same plays, found by name: series are only ever found this way, and so are films a server gave no id. */
  private byName(from: string, where: string, kind: string): Map<string, Agg> {
    const raw = this.playsBy(from, where, 'lower(h.title)');
    const out = new Map<string, Agg>();
    for (const [key, agg] of raw) {
      const [iid, title] = key.split('\u0000') as [string, string];
      const k = `${iid}\u0000${kind}\u0000${normalizeTitle(title)}`;
      out.set(k, merge(out.get(k), agg));
    }
    return out;
  }

  /**
   * Folds plays, the arrival date and Wardarr's own watching time into every
   * title, groups the same title across servers, and rebuilds the summary.
   * Runs hourly and after each library count, off the request path. It gives
   * way to other work between pages of titles, so a small NAS keeps answering.
   * A rollup asked for while one runs makes the running one go round again.
   */
  async rollup(): Promise<void> {
    if (this.rolling) {
      this.pending = true;
      return;
    }
    this.rolling = true;
    try {
      do {
        this.pending = false;
        await this.work();
      } while (this.pending);
    } finally {
      this.rolling = false;
    }
    this.bus.publish({ type: 'catalog.updated', audience: 'admin' });
  }

  private async work(): Promise<void> {
    const nowMs = this.now().getTime();
    const { historyKeepDays } = this.history.settings();
    const servers = this.servers();

    // How far each server's plays reach, and how many there are.
    const seen = new Map(
      (
        this.sqlite
          .prepare(
            `select instance_id as iid, min(started_at) as first,
               sum(case when media_type in ('movie', 'episode') then 1 else 0 end) as plays
             from stream_history group by instance_id`,
          )
          .all() as Array<{ iid: string; first: string | null; plays: number }>
      ).map((r) => [r.iid, r]),
    );

    // Plays by the server's own id (films), and by name (series, and films without an id).
    const movies = this.playsBy(
      'join stream_items i on i.id = h.item_ref',
      `h.media_type = 'movie'`,
      `i.item_key`,
    );
    await tick();
    const movieNames = this.byName('', `h.media_type = 'movie' and h.item_ref is null`, 'movie');
    const showNames = this.byName('', `h.media_type = 'episode'`, 'show');
    await tick();
    // The key above is `instance + item key`; the join form groups by the item's own instance, which is the play's.
    const ambiguous = new Set(
      (
        this.sqlite
          .prepare(
            `select instance_id as iid, kind, norm from catalog_titles group by instance_id, kind, norm having count(*) > 1`,
          )
          .all() as Array<{ iid: string; kind: string; norm: string }>
      ).map((r) => `${r.iid}\u0000${r.kind}\u0000${r.norm}`),
    );

    const coverage = new Map<string, { since: string | null; plays: number; matched: number }>();
    for (const s of servers) {
      const r = seen.get(s.id);
      coverage.set(s.id, {
        since: observedSince({
          connectedAt: s.createdAt,
          oldestPlay: r?.first ?? null,
          keepDays: historyKeepDays,
          nowMs,
        }),
        plays: r?.plays ?? 0,
        matched: 0,
      });
    }

    // Pass over every title, a page at a time: attach its plays and count what each server reports.
    interface Row extends CopyFacts {
      files: number;
      instanceId: string;
      itemKey: string;
      title: string;
      norm: string;
      year: number | null;
      tmdb: string | null;
      imdb: string | null;
      tvdb: string | null;
      addedAt: string | null;
      groupKey: string | null;
      plays: number;
      viewers: number;
      last: string | null;
      quitViewers: number;
      finishedViewers: number;
      quitPlays: number;
      quitAt: number | null;
      ambiguous: number;
      idle: string | null;
      sure: number;
    }
    interface Seen extends Row {
      agg: Agg;
      isAmbiguous: boolean;
    }
    const seenTitles: Seen[] = [];
    const fieldCounts = new Map<string, FieldCounts>();
    const matchedPlays = new Map<string, number>();
    let after = 0;
    for (;;) {
      const page = this.sqlite
        .prepare(
          `select id, instance_id as instanceId, item_key as itemKey, kind, title, norm, year, imdb, tmdb, tvdb,
             size_bytes as sizeBytes, extra_bytes as extraBytes, resolution, episodes, files, added_at as addedAt, group_key as groupKey,
             plays, viewers, last_played_at as last, quit_viewers as quitViewers, finished_viewers as finishedViewers,
             quit_plays as quitPlays, quit_at as quitAt, ambiguous, idle_since as idle, idle_sure as sure
           from catalog_titles where id > ? order by id limit ${PAGE}`,
        )
        .all(after) as Row[];
      if (!page.length) break;
      after = page[page.length - 1]!.id;
      await tick();
      for (const t of page) {
        const nameKey = `${t.instanceId}\u0000${t.kind}\u0000${t.norm}`;
        const dupName = ambiguous.has(nameKey);
        const byKey = t.kind === 'movie' ? movies.get(`${t.instanceId}\u0000${t.itemKey}`) : undefined;
        const named = (t.kind === 'movie' ? movieNames : showNames).get(nameKey);
        // Plays found by name cannot be given to one of two titles of one name.
        const agg = merge(byKey, dupName ? undefined : named);
        matchedPlays.set(t.instanceId, (matchedPlays.get(t.instanceId) ?? 0) + agg.plays);
        const f = fieldCounts.get(t.instanceId) ?? emptyFields();
        f.titles++;
        f.bytes += t.sizeBytes ?? 0;
        if (t.sizeBytes !== null) f.size++;
        if (t.year) f.year++;
        if (t.tmdb || t.imdb || t.tvdb) f.ids++;
        if (t.addedAt) f.added++;
        if (t.resolution) f.resolution++;
        if (!isMatchable(t)) f.unmatchable++;
        fieldCounts.set(t.instanceId, f);
        seenTitles.push({ ...t, agg, isAmbiguous: dupName && !!named });
      }
    }
    for (const [id, n] of matchedPlays) {
      const c = coverage.get(id);
      if (c) c.matched = Math.min(n, c.plays);
    }

    // Now that every server's match rate is known, work out what each title's numbers are and write what changed.
    const changed: Array<Record<string, unknown>> = [];
    const update = this.sqlite.prepare(
      `update catalog_titles set plays = @plays, viewers = @viewers, last_played_at = @last,
         quit_viewers = @quitViewers, finished_viewers = @finishedViewers, quit_plays = @quitPlays,
         quit_at = @quitAt, ambiguous = @ambiguous, idle_since = @idle, idle_sure = @sure
       where id = @id`,
    );
    for (const t of seenTitles) {
      const cov = coverage.get(t.instanceId);
      const rate = cov && cov.plays > 0 ? cov.matched / cov.plays : null;
      const judged = !t.isAmbiguous && !!cov?.since && rate !== null && rate >= MIN_MATCH_RATE;
      const next = {
        id: t.id,
        plays: t.agg.plays,
        viewers: t.agg.viewers,
        last: t.agg.last,
        quitViewers: t.agg.quitViewers,
        finishedViewers: t.agg.finishedViewers,
        quitPlays: t.agg.quitPlays,
        quitAt: t.agg.quitPlays > 0 ? Math.round(t.agg.quitProgress / t.agg.quitPlays) : null,
        ambiguous: t.isAmbiguous ? 1 : 0,
        idle: judged ? idleSince({ lastPlayedAt: t.agg.last, addedAt: t.addedAt }, cov!.since) : null,
        sure: judged && !!t.addedAt && rate! >= SURE_MATCH_RATE ? 1 : 0,
      };
      if (
        next.plays !== t.plays ||
        next.viewers !== t.viewers ||
        next.last !== t.last ||
        next.quitViewers !== t.quitViewers ||
        next.finishedViewers !== t.finishedViewers ||
        next.quitPlays !== t.quitPlays ||
        next.quitAt !== t.quitAt ||
        next.ambiguous !== t.ambiguous ||
        next.idle !== t.idle ||
        next.sure !== t.sure
      )
        changed.push(next);
    }

    // Groups: the same title on several servers, or in several versions on one. Titles of servers that are off are left out.
    const live = seenTitles.filter((t) => coverage.has(t.instanceId));
    const grouped = groupTitles(live);
    const members = new Map<string, Seen[]>();
    const groupWrites: Array<[number, string | null]> = [];
    for (const t of seenTitles) {
      const key = !coverage.has(t.instanceId)
        ? null
        : (grouped.get(t.id) ?? (t.kind === 'movie' && (t.extraBytes ?? 0) > 0 ? `v:${t.id}` : null));
      if (key !== t.groupKey) groupWrites.push([t.id, key]);
      if (key) members.set(key, [...(members.get(key) ?? []), t]);
    }

    const groupRows = [...members].map(([key, list]) => {
      const keeper = pickKeeper(list);
      const redundant = redundantBytes(list, keeper);
      return {
        key,
        kind: keeper.kind,
        title: keeper.title,
        year: keeper.year,
        // A movie held in two versions is two copies; a series on two servers is two.
        copies: list.reduce((n, c) => n + (c.kind === 'movie' ? c.files : 1), 0),
        servers: new Set(list.map((c) => c.instanceId)).size,
        keeperId: keeper.id,
        bytes: redundant.bytes,
        exact: redundant.exact ? 1 : 0,
      };
    });

    const stamp = this.now().toISOString();
    this.sqlite.transaction(() => {
      for (const w of changed) update.run(w);
      const setGroup = this.sqlite.prepare('update catalog_titles set group_key = ? where id = ?');
      for (const [id, key] of groupWrites) setGroup.run(key, id);

      // Groups: write what differs, drop what is gone.
      const existing = new Map(
        (this.sqlite.prepare('select * from catalog_groups').all() as Array<Record<string, unknown>>).map(
          (r) => [r.group_key as string, r],
        ),
      );
      const put = this.sqlite.prepare(`
        insert into catalog_groups (group_key, kind, title, year, copies, servers, keeper_id, redundant_bytes, exact)
        values (@key, @kind, @title, @year, @copies, @servers, @keeperId, @bytes, @exact)
        on conflict (group_key) do update set kind = excluded.kind, title = excluded.title, year = excluded.year,
          copies = excluded.copies, servers = excluded.servers, keeper_id = excluded.keeper_id,
          redundant_bytes = excluded.redundant_bytes, exact = excluded.exact`);
      for (const g of groupRows) {
        const e = existing.get(g.key);
        existing.delete(g.key);
        if (
          e &&
          e.kind === g.kind &&
          e.title === g.title &&
          e.year === g.year &&
          e.copies === g.copies &&
          e.servers === g.servers &&
          e.keeper_id === g.keeperId &&
          e.redundant_bytes === g.bytes &&
          e.exact === g.exact
        )
          continue;
        put.run(g);
      }
      const drop = this.sqlite.prepare('delete from catalog_groups where group_key = ?');
      for (const key of existing.keys()) drop.run(key);

      // Per server: how far the plays reach and how well they match.
      const putServer = this.sqlite.prepare(`
        insert into catalog_servers (instance_id, observed_since, plays, matched, unmatchable)
        values (?, ?, ?, ?, ?)
        on conflict (instance_id) do update set observed_since = excluded.observed_since, plays = excluded.plays,
          matched = excluded.matched, unmatchable = excluded.unmatchable`);
      for (const s of servers) {
        const c = coverage.get(s.id)!;
        putServer.run(s.id, c.since, c.plays, c.matched, fieldCounts.get(s.id)?.unmatchable ?? 0);
      }
      this.writeSummary(
        stamp,
        servers.map((s) => s.id),
        fieldCounts,
        coverage,
      );
    })();
  }

  /** The numbers of the page, from indexed columns, kept as one row. */
  private writeSummary(
    at: string,
    ids: string[],
    fieldCounts: Map<string, FieldCounts>,
    coverage: Map<string, { since: string | null; plays: number; matched: number }>,
  ): void {
    const nowMs = Date.parse(at);
    const marks = ids.map(() => '?').join(',');
    const bucket = (
      r: { titles: number; bytes: number | null; unsized: number | null } | undefined,
    ): Bucket => ({
      titles: r?.titles ?? 0,
      bytes: r?.bytes ?? 0,
      unsized: r?.unsized ?? 0,
    });
    const summary: Summary = {
      at,
      titles: 0,
      bytes: 0,
      byKind: {},
      byResolution: [],
      servers: [],
      duplicates: {
        byId: { ...emptyBucket(), groups: 0 },
        byName: { ...emptyBucket(), groups: 0 },
        sameServer: 0,
      },
      stale: {},
      unfinished: { titles: 0, severalViewers: 0, quitPlays: 0 },
    };
    if (ids.length) {
      const agg = `count(*) as titles, sum(size_bytes) as bytes, sum(size_bytes is null) as unsized`;
      for (const r of this.sqlite
        .prepare(`select kind, ${agg} from catalog_titles where instance_id in (${marks}) group by kind`)
        .all(...ids) as Array<{
        kind: string;
        titles: number;
        bytes: number | null;
        unsized: number | null;
      }>) {
        summary.byKind[r.kind] = bucket(r);
        summary.titles += r.titles;
        summary.bytes += r.bytes ?? 0;
      }
      summary.byResolution = (
        this.sqlite
          .prepare(
            `select coalesce(resolution, 'unknown') as key, ${agg} from catalog_titles
             where instance_id in (${marks}) group by key order by sum(size_bytes) desc`,
          )
          .all(...ids) as Array<{ key: string; titles: number; bytes: number | null; unsized: number | null }>
      ).map((r) => ({ key: r.key, ...bucket(r) }));

      for (const days of STALE_DAYS) {
        const cutoff = new Date(nowMs - days * 86_400_000).toISOString();
        const rows = this.sqlite
          .prepare(
            `select b, count(*) as titles, sum(size_bytes) as bytes, sum(size_bytes is null) as unsized from (
               select t.size_bytes as size_bytes,
                 case
                   when t.last_played_at > @cutoff then 'recent'
                   when t.idle_since is null then 'unknown'
                   when t.idle_since <= @cutoff then (case t.idle_sure when 1 then 'sure' else 'likely' end)
                   when t.added_at > @cutoff and s.observed_since <= @cutoff then 'tooNew'
                   else 'unknown'
                 end as b
               from catalog_titles t left join catalog_servers s on s.instance_id = t.instance_id
               where t.instance_id in (${ids.map((_, i) => `@i${i}`).join(',')})
             ) group by b`,
          )
          .all({ cutoff, ...Object.fromEntries(ids.map((id, i) => [`i${i}`, id])) }) as Array<{
          b: string;
          titles: number;
          bytes: number | null;
          unsized: number | null;
        }>;
        const out = {
          recent: emptyBucket(),
          tooNew: emptyBucket(),
          sure: emptyBucket(),
          likely: emptyBucket(),
          unknown: emptyBucket(),
        };
        for (const r of rows) out[r.b as keyof typeof out] = bucket(r);
        summary.stale[String(days)] = out;
      }

      const dup = (cond: string) =>
        this.sqlite
          .prepare(
            `select count(*) as groups, sum(copies) as titles, sum(redundant_bytes) as bytes,
               sum(not exact) as unsized from catalog_groups where ${cond}`,
          )
          .get() as { groups: number; titles: number; bytes: number | null; unsized: number | null };
      const byName = dup(`instr(group_key, ':t:') > 0`);
      const byId = dup(`instr(group_key, ':t:') = 0`);
      summary.duplicates = {
        byId: { groups: byId.groups, ...bucket(byId) },
        byName: { groups: byName.groups, ...bucket(byName) },
        sameServer: (
          this.sqlite.prepare('select count(*) as n from catalog_groups where servers = 1').get() as {
            n: number;
          }
        ).n,
      };
      const un = this.sqlite
        .prepare(
          `select count(*) as titles, sum(quit_viewers >= 2) as several, sum(quit_plays) as plays
           from catalog_titles where instance_id in (${marks}) and quit_viewers > 0 and finished_viewers = 0`,
        )
        .get(...ids) as { titles: number; several: number | null; plays: number | null };
      summary.unfinished = { titles: un.titles, severalViewers: un.several ?? 0, quitPlays: un.plays ?? 0 };
    }
    for (const id of ids) {
      const f = fieldCounts.get(id);
      const c = coverage.get(id);
      summary.servers.push({
        instanceId: id,
        titles: f?.titles ?? 0,
        bytes: f?.bytes ?? 0,
        fields: {
          size: f?.size ?? 0,
          year: f?.year ?? 0,
          ids: f?.ids ?? 0,
          added: f?.added ?? 0,
          resolution: f?.resolution ?? 0,
        },
        unmatchable: f?.unmatchable ?? 0,
        observedSince: c?.since ?? null,
        plays: c?.plays ?? 0,
        matched: c?.matched ?? 0,
      });
    }
    this.sqlite
      .prepare(
        `insert into catalog_summary (id, at, data) values (1, ?, ?)
         on conflict (id) do update set at = excluded.at, data = excluded.data`,
      )
      .run(at, JSON.stringify(summary));
  }

  // ---------------------------------------------------------------- queries

  summary(): Summary | null {
    const row = this.sqlite.prepare('select data from catalog_summary where id = 1').get() as
      { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Summary) : null;
  }

  /** What the page opens with: every server's coverage, and the three reports in numbers. */
  overview() {
    const servers = this.servers();
    const summary = this.summary();
    const nowMs = this.now().getTime();
    const mine = new Set(servers.map((s) => s.id));
    const bySrv = new Map(
      (summary?.servers ?? []).filter((s) => mine.has(s.instanceId)).map((s) => [s.instanceId, s]),
    );
    const stored = new Map(
      (
        this.sqlite
          .prepare('select instance_id as id, count(*) as n from catalog_titles group by instance_id')
          .all() as Array<{
          id: string;
          n: number;
        }>
      ).map((r) => [r.id, r.n]),
    );
    return {
      at: summary?.at ?? null,
      // The first count after an update has not finished: titles are on their way.
      building: servers.some((s) => !stored.get(s.id)),
      servers: servers.map((s) => {
        const x = bySrv.get(s.id);
        const observedDays = daysSince(x?.observedSince ?? null, nowMs);
        return {
          instanceId: s.id,
          name: s.name,
          adapter: s.adapter,
          adapterName: s.adapterName,
          titles: x?.titles ?? stored.get(s.id) ?? 0,
          bytes: x?.bytes ?? 0,
          fields: x?.fields ?? null,
          unmatchable: x?.unmatchable ?? 0,
          observedSince: x?.observedSince ?? null,
          observedDays,
          plays: x?.plays ?? 0,
          matchRate: x && x.plays > 0 ? Math.round((x.matched / x.plays) * 100) / 100 : null,
        };
      }),
      titles: summary?.titles ?? 0,
      bytes: summary?.bytes ?? 0,
      byKind: summary?.byKind ?? {},
      byResolution: summary?.byResolution ?? [],
      stale: summary?.stale ?? {},
      staleDays: [...STALE_DAYS],
      duplicates: summary?.duplicates ?? null,
      unfinished: summary?.unfinished ?? null,
      /** Where room is running out, so a saving can be put in days. */
      runway: this.growth(),
    };
  }

  /** Libraries, resolutions and codecs the browse filters offer. */
  facets() {
    const ids = this.servers().map((s) => s.id);
    if (!ids.length) return { libraries: [], resolutions: [], codecs: [] };
    const marks = ids.map(() => '?').join(',');
    const col = (c: string) =>
      (
        this.sqlite
          .prepare(
            `select distinct ${c} as v from catalog_titles where instance_id in (${marks}) and ${c} is not null order by ${c} limit 200`,
          )
          .all(...ids) as Array<{ v: string }>
      ).map((r) => r.v);
    return { libraries: col('library'), resolutions: col('resolution'), codecs: col('video_codec') };
  }

  private enrich(rows: Raw[]): Array<
    TitleRow & {
      quitViewers: number;
      quitPlays: number;
      quitAt: number | null;
      idleSure: boolean;
      finishedViewers: number;
    }
  > {
    const names = new Map(this.servers().map((s) => [s.id, s.name]));
    const score = this.scoreLookup();
    return rows.map(({ norm, ...r }) => ({
      ...r,
      idleSure: !!r.idleSure,
      serverName: names.get(r.instanceId) ?? '',
      arrScore: score(r.kind, norm, r.year),
    }));
  }

  /** One page of the browse list, with the total behind it. */
  titles(q: TitleQuery): { total: number; titles: TitleRow[] } {
    const ids = this.servers()
      .map((s) => s.id)
      .filter((id) => !q.server || id === q.server);
    if (!ids.length) return { total: 0, titles: [] };
    const where: string[] = [`t.instance_id in (${ids.map(() => '?').join(',')})`];
    const args: unknown[] = [...ids];
    const cutoff = new Date(this.now().getTime() - q.days * 86_400_000).toISOString();
    const add = (cond: string, ...a: unknown[]) => {
      where.push(cond);
      args.push(...a);
    };
    if (q.kind) add('t.kind = ?', q.kind);
    if (q.library) add('t.library = ?', q.library);
    if (q.resolution)
      add(
        q.resolution === 'unknown' ? 't.resolution is null' : 't.resolution = ?',
        ...(q.resolution === 'unknown' ? [] : [q.resolution]),
      );
    if (q.codec) add('t.video_codec = ?', q.codec);
    if (q.yearFrom) add('t.year >= ?', q.yearFrom);
    if (q.yearTo) add('t.year <= ?', q.yearTo);
    if (q.minBytes) add('t.size_bytes >= ?', q.minBytes);
    if (q.q) {
      const needle = normalizeTitle(q.q);
      // A search of nothing but punctuation finds nothing, rather than everything.
      if (!needle) add('1 = 0');
      else add(`t.norm like ? escape '\\'`, `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    if (q.played === 'never') add('t.last_played_at is null');
    else if (q.played === 'recent') add('t.last_played_at > ?', cutoff);
    else if (q.played === 'stale') add('t.idle_since <= ?', cutoff);
    else if (q.played === 'unfinished') add('t.quit_viewers > 0 and t.finished_viewers = 0');
    else if (q.played === 'duplicate') add('t.group_key is not null');
    const sort = SORTS[q.sort];
    const order = `(${sort} is null), ${sort} ${q.dir === 'asc' ? 'asc' : 'desc'}, t.id`;
    const clause = where.join(' and ');
    const total = (
      this.sqlite.prepare(`select count(*) as n from catalog_titles t where ${clause}`).get(...args) as {
        n: number;
      }
    ).n;
    const rows = this.sqlite
      .prepare(`select ${COLS} from catalog_titles t where ${clause} order by ${order} limit ? offset ?`)
      .all(...args, Math.min(q.limit, MAX_PAGE), q.offset) as Raw[];
    return {
      total,
      titles: this.enrich(rows).map(
        ({ quitViewers: _a, quitPlays: _b, quitAt: _c, idleSure: _d, finishedViewers: _e, ...r }) => r,
      ),
    };
  }

  /** Titles that have been idle for `days`, the largest first. Only servers Wardarr has watched long enough speak. */
  stale(q: { days: number; server?: string; offset: number; limit: number }) {
    const servers = this.servers().filter((s) => !q.server || s.id === q.server);
    const overview = this.overview();
    const nowMs = this.now().getTime();
    const cutoff = new Date(nowMs - q.days * 86_400_000).toISOString();
    const notes = overview.servers
      .filter((s) => servers.some((x) => x.id === s.instanceId))
      .flatMap((s) => {
        const reason =
          s.observedDays === null || s.observedDays < q.days
            ? 'coverage'
            : s.plays === 0
              ? 'noPlays'
              : s.matchRate === null || s.matchRate < MIN_MATCH_RATE
                ? 'unmatched'
                : null;
        return reason
          ? [
              {
                instanceId: s.instanceId,
                name: s.name,
                reason,
                observedDays: s.observedDays,
                plays: s.plays,
                matchRate: s.matchRate,
              },
            ]
          : [];
      });
    const ids = servers.map((s) => s.id);
    if (!ids.length)
      return { days: q.days, notes, total: 0, titles: [] as ReturnType<CatalogService['enrich']> };
    const marks = ids.map(() => '?').join(',');
    const total = (
      this.sqlite
        .prepare(
          `select count(*) as n from catalog_titles t where t.instance_id in (${marks}) and t.idle_since <= ?`,
        )
        .get(...ids, cutoff) as { n: number }
    ).n;
    const rows = this.sqlite
      .prepare(
        `select ${COLS} from catalog_titles t where t.instance_id in (${marks}) and t.idle_since <= ?
         order by (t.size_bytes is null), t.size_bytes desc, t.id limit ? offset ?`,
      )
      .all(...ids, cutoff, Math.min(q.limit, MAX_PAGE), q.offset) as Raw[];
    return { days: q.days, notes, total, titles: this.enrich(rows) };
  }

  /** Titles somebody started and nobody finished. */
  unfinished(q: { offset: number; limit: number }) {
    const ids = this.servers().map((s) => s.id);
    if (!ids.length) return { total: 0, titles: [] as ReturnType<CatalogService['enrich']> };
    const marks = ids.map(() => '?').join(',');
    const where = `t.instance_id in (${marks}) and t.quit_viewers > 0 and t.finished_viewers = 0`;
    const total = (
      this.sqlite.prepare(`select count(*) as n from catalog_titles t where ${where}`).get(...ids) as {
        n: number;
      }
    ).n;
    const rows = this.sqlite
      .prepare(
        `select ${COLS} from catalog_titles t where ${where}
         order by t.quit_viewers desc, t.quit_plays desc, (t.size_bytes is null), t.size_bytes desc, t.id limit ? offset ?`,
      )
      .all(...ids, Math.min(q.limit, MAX_PAGE), q.offset) as Raw[];
    return { total, titles: this.enrich(rows) };
  }

  /** Titles held more than once, the costliest first, each with its copies and the one to keep. */
  duplicates(q: { offset: number; limit: number }) {
    if (!this.servers().length) return { total: 0, groups: [] };
    const total = (this.sqlite.prepare('select count(*) as n from catalog_groups').get() as { n: number }).n;
    const groups = this.sqlite
      .prepare(
        `select group_key as key, kind, title, year, copies, servers, keeper_id as keeperId,
           redundant_bytes as redundantBytes, exact from catalog_groups
         order by redundant_bytes desc, group_key limit ? offset ?`,
      )
      .all(Math.min(q.limit, MAX_PAGE), q.offset) as Array<{
      key: string;
      kind: CatalogKind;
      title: string;
      year: number | null;
      copies: number;
      servers: number;
      keeperId: number;
      redundantBytes: number;
      exact: number;
    }>;
    if (!groups.length) return { total, groups: [] };
    const keys = groups.map((g) => g.key);
    const rows = this.sqlite
      .prepare(
        `select ${COLS} from catalog_titles t where t.group_key in (${keys.map(() => '?').join(',')})
         order by t.group_key, t.id`,
      )
      .all(...keys) as Raw[];
    const copies = this.enrich(rows);
    return {
      total,
      groups: groups.map((g) => ({
        ...g,
        exact: !!g.exact,
        // Found by an id (sure) or only by name and year (likely).
        byId: !g.key.includes(':t:'),
        copies: copies
          .filter((c) => c.groupKey === g.key)
          .map(({ quitViewers: _a, quitPlays: _b, quitAt: _c, idleSure: _d, finishedViewers: _e, ...c }) => ({
            ...c,
            keep: c.id === g.keeperId,
          })),
        copyCount: g.copies,
      })),
    };
  }
}
