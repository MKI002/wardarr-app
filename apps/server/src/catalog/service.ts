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
  cleanGenres,
  daysBought,
  diskOfLibrary,
  packGenres,
  unpackGenres,
  daysSince,
  groupTitles,
  idleSince,
  isMatchable,
  normalizeTitle,
  observedSince,
  groupSavings,
  pickKeeper,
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
/** Rows written in one transaction while rolling up; the loop gets a turn between chunks. */
const WRITE_CHUNK = 2000;
/** A count that finds less than this share of the last one is not believed at once (a scan in progress, a glitch). */
export const MIN_KEEP_SHARE = 0.5;
/** A catalog this small (or smaller) is judged by no earlier count: there is little to lose. */
export const SMALL_CATALOG = 20;
/** A far smaller count is believed when the next one agrees with it to within this share (it is really that small now). */
export const SHORT_AGREES = 0.2;
/** The match rate is measured over the plays of this many days: the longest period the page judges. */
export const RATE_DAYS = 365;
/** Plays are read one viewer at a time, and a viewer with more plays than this in several windows of time: no single query holds the process for long. */
const QUERY_ROWS = 25_000;
/** How a count ended: taken over whole, cut short, far smaller than before, or failed. */
export type CountState = 'ok' | 'partial' | 'short' | 'failed';
/** Lets other work run: a rollup of a big library must not hold the process for seconds. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
export const MAX_PAGE = 100;

interface Agg {
  plays: number;
  /** Plays within the longest period (the match rate is measured over these, not over a history that may predate the library). */
  recent: number;
  viewers: number;
  last: string | null;
  finishedViewers: number;
  quitViewers: number;
  quitPlays: number;
  quitProgress: number;
}

const EMPTY_AGG: Agg = {
  plays: 0,
  recent: 0,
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
    recent: a.recent + b.recent,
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

/**
 * Where a title stands for one period. One title counts once, even when it is held on several servers: the
 * copy the duplicates report would keep carries the figures, and the bytes of its other copies are `also`
 * (they are freed only if those are files of their own, and are never part of the headline).
 */
export type StaleBucket = Bucket & { also: number };

/** A disk as Storage knows it: its root folders, and how fast it fills when that is known. */
export interface RunwayDisk {
  key: string;
  label: string;
  roots: string[];
  status: 'collecting' | 'stable' | 'filling' | 'full';
  bytesPerDay: number | null;
  daysLeft: number | null;
  freeBytes: number;
}

/** What the runway needs from outside: where each library lives, and the disks with their growth. */
export interface RunwaySource {
  /** Folders of every media server's libraries, by server and library name. */
  libraryFolders(): Promise<Map<string, Map<string, string[]>>>;
  disks(): RunwayDisk[];
}

/** The unplayed titles Wardarr is sure of, by the disk their library is on, and what clearing them buys there. */
export interface Runway {
  days: number;
  /** Everything it covers: the sure titles of the chosen servers, once each. */
  total: Bucket;
  disks: Array<
    Bucket & {
      key: string;
      label: string;
      status: RunwayDisk['status'];
      bytesPerDay: number | null;
      daysLeft: number | null;
      /** Days of growth the bytes make up on this disk; null when the disk is not known to fill. */
      days: number | null;
    }
  >;
  /** Titles in libraries whose disk Wardarr cannot tell: no number of days is made up for them. */
  unknown: Bucket;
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
  /** What the servers hold, cut five ways, for all servers (`all`) and for each one. A copy counts where it is held. */
  composition: Record<string, Composition>;
  /** What the browse filters offer, worked out by the rollup so no request scans the titles for them. */
  facets?: Facets;
  servers: ServerSummary[];
  /**
   * `bytes` of each class is what deleting its surplus copies in one library of one server frees; `elsewhere`
   * is what the best copies in other libraries or servers take, which is a saving only if those are separate files.
   * `multi` counts the groups that span several servers. `versions` are movies a server holds in several versions.
   */
  duplicates: {
    byId: DupBucket;
    byName: DupBucket;
    versions: DupBucket;
    sameServer: number;
  };
  /** Per number of days: where every title stands. */
  stale: Record<string, Record<'recent' | 'tooNew' | 'sure' | 'likely' | 'unknown', StaleBucket>>;
  unfinished: { titles: number; severalViewers: number; quitPlays: number };
}

/** The libraries, picture qualities, codecs and genres the filters offer (the genres: the most common ones). */
export interface Facets {
  libraries: string[];
  resolutions: string[];
  codecs: string[];
  genres: string[];
}
/** Genres offered in the filter: a longer list is not a menu. Any genre can still be asked for by name. */
const MAX_GENRE_FACETS = 100;

/** One part of a cut: a picture quality, a codec, a decade, a kind or a genre. */
export type Slice = { key: string } & Bucket;
export type CompositionBy = 'resolution' | 'codec' | 'decade' | 'kind' | 'genre';
export type Composition = Record<CompositionBy, Slice[]>;

export type DupBucket = Bucket & { groups: number; elsewhere: number; multi: number };

const emptyBucket = (): Bucket => ({ titles: 0, bytes: 0, unsized: 0 });
const emptyStale = (): StaleBucket => ({ ...emptyBucket(), also: 0 });
/** A title whose size is not known, or only partly: what is added up is a floor. */
const UNSIZED = '(size_bytes is null or size_partial = 1)';
/** The one copy of a title that counts in a total: the keeper of its group, or the title itself when it has none. */
const KEEPER = `(t.group_key is null or t.id = coalesce((select g.keeper_id from catalog_groups g where g.group_key = t.group_key), t.id))`;
const emptyDup = (): DupBucket => ({ ...emptyBucket(), groups: 0, elsewhere: 0, multi: 0 });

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
  /** Some of its files had no size: `sizeBytes` is what is known, a floor. */
  sizePartial: boolean;
  resolution: string | null;
  videoCodec: string | null;
  /** What the server lists as its genres; empty when it lists none. */
  genres: string[];
  addedAt: string | null;
  lastPlayedAt: string | null;
  plays: number;
  viewers: number;
  groupKey: string | null;
  /** Two titles of this name sit on the server, so its plays cannot be told apart: it can look unplayed when it is not. */
  ambiguous: boolean;
  /** What the same title's other copies take (known sizes), a saving only if those are files of their own. */
  alsoBytes: number;
  /** Score in Radarr or Sonarr (percent of the best file the profile allows), where found by name and year. */
  arrScore: number | null;
  /** Other servers that hold the same title (by the group it is in). */
  alsoOn: string[];
  /** A later play of the same title on another server, where this copy has none as late. */
  playedElsewhere: { at: string; server: string } | null;
}

export interface TitleQuery {
  server?: string;
  kind?: CatalogKind;
  library?: string;
  resolution?: string;
  codec?: string;
  genre?: string;
  /** Added to the server in the last 30, 90 or 365 days, or longer ago than a year. */
  added?: '30' | '90' | '365' | 'older';
  q?: string;
  yearFrom?: number;
  yearTo?: number;
  minBytes?: number;
  played?: 'never' | 'recent' | 'stale' | 'unfinished' | 'duplicate';
  days: number;
  sort: 'title' | 'size' | 'added' | 'played' | 'year' | 'quit';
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
  quit: 't.quit_viewers',
};

/** Columns every list reads, camel-cased. */
const COLS = `t.id, t.instance_id as instanceId, t.kind, t.title, t.norm, t.year, t.library, t.seasons, t.episodes,
  t.files, t.size_bytes as sizeBytes, t.extra_bytes as extraBytes, t.size_partial as sizePartial, t.ambiguous,
  t.resolution, t.video_codec as videoCodec, t.genres,
  t.added_at as addedAt, t.last_played_at as lastPlayedAt, t.plays, t.viewers, t.group_key as groupKey,
  t.quit_viewers as quitViewers, t.quit_plays as quitPlays, t.quit_at as quitAt, t.idle_sure as idleSure,
  t.finished_viewers as finishedViewers, t.elsewhere_played_at as elsewhereAt, t.elsewhere_played_on as elsewhereOn`;

type Raw = Omit<
  TitleRow,
  | 'serverName'
  | 'arrScore'
  | 'alsoOn'
  | 'alsoBytes'
  | 'playedElsewhere'
  | 'sizePartial'
  | 'ambiguous'
  | 'genres'
> & {
  genres: string | null;
  sizePartial: number;
  ambiguous: number;
  elsewhereAt: string | null;
  elsewhereOn: string | null;
  norm: string;
  quitViewers: number;
  quitPlays: number;
  quitAt: number | null;
  idleSure: number;
  finishedViewers: number;
};

/** One viewer's plays of one title key on one server, over the windows read so far. */
interface UserPlays {
  iid: string;
  k: string;
  n: number;
  /** How many of the `n` plays fall within the longest period. */
  nr: number;
  last: string;
  /** 1 when one of the plays was finished. */
  fin: number;
  /** Plays left early (more than a glance), and the sum of the positions where they were left. */
  ab: number;
  abp: number;
}

/** Plays found by title text, as the title is normalized: series are only ever found this way, and so are films a server gave no id. */
function byName(raw: Map<string, Agg>, kind: string): Map<string, Agg> {
  const out = new Map<string, Agg>();
  for (const [key, agg] of raw) {
    const [iid, title] = key.split('\u0000') as [string, string];
    const k = `${iid}\u0000${kind}\u0000${normalizeTitle(title)}`;
    out.set(k, merge(out.get(k), agg));
  }
  return out;
}

export class CatalogService {
  /** Servers whose count is running now, so the page can say "checking" until the numbers are in. */
  private readonly counting = new Set<string>();
  /** A rollup in progress; a second one asked for meanwhile waits for the next. */
  private running: Promise<void> | null = null;
  private pending = false;
  /**
   * Titles a whole count did not meet (server, count number): gone from the server. They are deleted by the
   * rollup in the same transaction that writes the groups, so a title is never gone while a group still
   * holds it, and the rollup does not see them meanwhile.
   */
  private readonly doomed = new Map<string, number>();
  /** Where libraries live and how the disks grow (Topology and Storage); set by the app. */
  runwaySource: RunwaySource | null = null;
  /** Looks a title up in Radarr and Sonarr's scores; set by the app. */
  scoreLookup: () => (kind: CatalogKind, norm: string, year: number | null) => number | null = () => () =>
    null;

  constructor(
    private readonly db: Db,
    private readonly runtime: InstanceRuntime,
    private readonly history: StreamHistoryService,
    private readonly bus: EventBus,
    private readonly now: () => Date = () => new Date(),
  ) {
    // A server removed, switched off or switched on changes every total at once; the page must not wait for the hourly job.
    runtime.onReload(() => this.serversChanged());
  }

  /** The servers the last reload saw; null before the first. */
  private lastServers: string | null = null;

  private serversChanged(): void {
    const key = this.servers()
      .map((s) => s.id)
      .sort()
      .join(',');
    const changed = this.lastServers !== null && key !== this.lastServers;
    this.lastServers = key;
    let pruned = 0;
    try {
      pruned = this.prune();
    } catch {
      /* the daily prune tries again */
    }
    if (changed || pruned > 0) void this.rollup().catch(() => undefined);
  }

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

  /**
   * Whether a count of the server has ended, in whatever way (the first count after an update has not run
   * yet if not). A server with no titles (empty, or only music) has been counted all the same: it is not read
   * again at every reload.
   */
  has(instanceId: string): boolean {
    return !!this.sqlite
      .prepare(
        `select 1 from catalog_servers where instance_id = ? and (counted_at is not null or count_state <> 'ok')`,
      )
      .get(instanceId);
  }

  /**
   * Opens a count of one server and returns its number. Counts are numbered per server, not dated:
   * a clock that jumps back must not make a fresh title look older than the count that missed it.
   * Beginning a count claims nothing yet: the day Wardarr first read the server is set by the first
   * count that ends well (`finish`), not by one that failed.
   */
  begin(instanceId: string): number {
    this.counting.add(instanceId);
    const row = this.sqlite
      .prepare(
        `insert into catalog_servers (instance_id, generation) values (?, 1)
         on conflict (instance_id) do update set generation = generation + 1
         returning generation`,
      )
      .get(instanceId) as { generation: number };
    return row.generation;
  }

  /** Takes in a batch of titles met during count `gen`. Throws when it cannot: the caller then calls `finish` with `failed`. */
  add(instanceId: string, gen: number, titles: CatalogEntry[]): void {
    const upsert = this.sqlite.prepare(`
      insert into catalog_titles (instance_id, item_key, kind, title, norm, year, imdb, tmdb, tvdb, library,
        seasons, episodes, files, size_bytes, extra_bytes, size_partial, resolution, video_codec, added_at, genres, seen_gen)
      values (@instanceId, @key, @kind, @title, @norm, @year, @imdb, @tmdb, @tvdb, @library,
        @seasons, @episodes, @files, @sizeBytes, @extraBytes, @sizePartial, @resolution, @videoCodec, @addedAt, @genres, @gen)
      on conflict (instance_id, item_key) do update set
        kind = excluded.kind, title = excluded.title, norm = excluded.norm, year = excluded.year,
        imdb = excluded.imdb, tmdb = excluded.tmdb, tvdb = excluded.tvdb, library = excluded.library,
        seasons = excluded.seasons, episodes = excluded.episodes, files = excluded.files,
        size_bytes = excluded.size_bytes, extra_bytes = excluded.extra_bytes, size_partial = excluded.size_partial,
        resolution = excluded.resolution,
        video_codec = excluded.video_codec, added_at = excluded.added_at, genres = excluded.genres,
        seen_gen = excluded.seen_gen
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
          sizePartial: t.sizePartial ? 1 : 0,
          resolution: t.resolution ?? null,
          videoCodec: t.videoCodec ?? null,
          addedAt: t.addedAt ?? null,
          genres: packGenres(cleanGenres(t.genres)),
          gen,
        });
      }
    })();
  }

  /**
   * A count ended. Only a whole, believable count may delete: what it did not meet is then gone from the
   * server. It does not delete (the old titles stay, the state says why) when
   * - a batch could not be stored (`failed`), or the adapter says the list was cut short (`truncated`), or
   * - it found less than half of the titles of the last accepted count (unless that was small): a server
   *   that answers 200 with an empty list while it scans, or after a permissions glitch, must not empty the
   *   catalog. The count is kept; the next one is believed if it lands within a fifth of it (the server
   *   really is that small now). A failed or cut-short count in between starts that over.
   * A count that ends well is also the day Wardarr first read the server (`at`), the start of what it can vouch for.
   * Then the numbers are worked out again.
   */
  async finish(
    instanceId: string,
    gen: number,
    outcome: { failed?: boolean; truncated?: boolean } = {},
    at: string = this.now().toISOString(),
  ): Promise<CountState> {
    try {
      return await this.settle(instanceId, gen, outcome, at);
    } finally {
      // Counting ends with the numbers: the page says "checking" until then.
      this.counting.delete(instanceId);
    }
  }

  private async settle(
    instanceId: string,
    gen: number,
    outcome: { failed?: boolean; truncated?: boolean },
    at: string,
  ): Promise<CountState> {
    const counted = (
      this.sqlite
        .prepare('select count(*) as n from catalog_titles where instance_id = ? and seen_gen = ?')
        .get(instanceId, gen) as { n: number }
    ).n;
    const srv = this.sqlite
      .prepare(
        'select last_count as last, short_count as shortCount from catalog_servers where instance_id = ?',
      )
      .get(instanceId) as { last: number | null; shortCount: number | null } | undefined;
    const last = srv?.last ?? null;
    // An empty answer is never believed over a catalog of any size: nothing says "empty" as well as "not now".
    const agrees =
      counted > 0 &&
      srv?.shortCount != null &&
      Math.abs(counted - srv.shortCount) <= srv.shortCount * SHORT_AGREES;
    let state: CountState = 'ok';
    if (outcome.failed) state = 'failed';
    else if (outcome.truncated) state = 'partial';
    else if (last !== null && last > SMALL_CATALOG && counted < last * MIN_KEEP_SHARE && !agrees)
      state = 'short';
    if (state === 'ok') {
      this.doomed.set(instanceId, gen);
      this.sqlite
        .prepare(
          `update catalog_servers set last_count = ?, counted_at = ?, short_count = null, count_state = 'ok',
             first_counted_at = coalesce(first_counted_at, ?)
           where instance_id = ?`,
        )
        .run(counted, at, at, instanceId);
    } else {
      // A short count is remembered, so the next one can be compared with it; any other failure forgets it.
      this.sqlite
        .prepare(`update catalog_servers set count_state = ?, short_count = ? where instance_id = ?`)
        .run(state, state === 'short' ? counted : null, instanceId);
    }
    await this.rollup();
    return state;
  }

  /** A count could not be read at all (the server did not answer): the page says its titles are as of the last good count. */
  failed(instanceId: string): void {
    this.counting.delete(instanceId);
    this.sqlite
      .prepare(`update catalog_servers set count_state = 'failed', short_count = null where instance_id = ?`)
      .run(instanceId);
  }

  /** Forgets titles of servers that were removed; returns how many rows went. */
  prune(): number {
    const ids = this.runtime.snapshots().map(({ row }) => row.id);
    const marks = ids.map(() => '?').join(',');
    const where = ids.length ? `instance_id not in (${marks})` : '1 = 1';
    const n = this.sqlite.prepare(`delete from catalog_titles where ${where}`).run(...ids).changes;
    return n + this.sqlite.prepare(`delete from catalog_servers where ${where}`).run(...ids).changes;
  }

  // ----------------------------------------------------------------- rollup

  /** One viewer's plays of one kind in a window of time, a row per server and title key, as numbers only. */
  private playsIn(
    from: string,
    where: string,
    key: string,
    user: string,
    lo: string,
    hi: string,
    recentFrom: string,
  ): UserPlays[] {
    return this.sqlite
      .prepare(
        `select h.instance_id as iid, ${key} as k, count(*) as n, sum(h.started_at >= ?) as nr, max(h.started_at) as last,
           max(case when h.source = 'live' and h.ended_at is not null and h.progress >= ${FINISHED_PERCENT} then 1 else 0 end) as fin,
           sum(case when h.source = 'live' and h.ended_at is not null and h.progress < ${FINISHED_PERCENT} and h.played_ms >= ${GLANCE_MS} then 1 else 0 end) as ab,
           sum(case when h.source = 'live' and h.ended_at is not null and h.progress < ${FINISHED_PERCENT} and h.played_ms >= ${GLANCE_MS} then h.progress else 0 end) as abp
         from stream_history h ${from}
         where h.user = ? and h.started_at >= ? and h.started_at < ? and ${where}
         group by h.instance_id, k`,
      )
      .all(recentFrom, user, lo, hi) as UserPlays[];
  }

  /**
   * Every play of films and episodes, read one viewer at a time (the user index bounds each query), a long
   * history of one viewer in several windows of time, and with a turn for other work after each query. A
   * viewer's plays are folded into the figures of each title the moment they are read, so only the titles of
   * one viewer are held, not every viewer of every title. Returns how far each server's plays reach and how
   * many there are, and the plays per title key: films by the server's own id, films and series by name.
   */
  private async readPlays() {
    const seen = new Map<string, { first: string | null; plays: number; recent: number }>();
    const recentFrom = new Date(this.now().getTime() - RATE_DAYS * 86_400_000).toISOString();
    const kinds = {
      movies: {
        from: 'join stream_items i on i.id = h.item_ref',
        where: `h.media_type = 'movie'`,
        key: 'i.item_key',
      },
      movieNames: { from: '', where: `h.media_type = 'movie' and h.item_ref is null`, key: 'h.title' },
      showNames: { from: '', where: `h.media_type = 'episode'`, key: 'h.title' },
    } as const;
    const out = {
      movies: new Map<string, Agg>(),
      movieNames: new Map<string, Agg>(),
      showNames: new Map<string, Agg>(),
    };
    const range = this.sqlite.prepare('select min(started_at) as at from stream_history where user = ?');
    const rangeEnd = this.sqlite.prepare('select max(started_at) as at from stream_history where user = ?');
    const howMany = this.sqlite.prepare('select count(*) as n from stream_history where user = ?');
    const nextUser = this.sqlite.prepare(
      'select user from stream_history where user > ? order by user limit 1',
    );
    const reach = this.sqlite.prepare(
      `select instance_id as iid, min(started_at) as first, count(*) as n, sum(started_at >= ?) as nr from stream_history
       where user = ? and started_at >= ? and started_at < ? and media_type in ('movie', 'episode') group by instance_id`,
    );
    let user = (
      this.sqlite.prepare('select min(user) as user from stream_history').get() as { user: string | null }
    ).user;
    while (user !== null) {
      const first = (range.get(user) as { at: string | null }).at;
      const lastAt = (rangeEnd.get(user) as { at: string | null }).at;
      const lo = first ? Date.parse(first) : NaN;
      const end = lastAt ? Date.parse(lastAt) + 1 : NaN;
      if (Number.isFinite(lo) && Number.isFinite(end)) {
        const windows = Math.max(1, Math.ceil((howMany.get(user) as { n: number }).n / QUERY_ROWS));
        const step = Math.max(1, Math.ceil((end - lo) / windows));
        const mine = {
          movies: new Map<string, UserPlays>(),
          movieNames: new Map<string, UserPlays>(),
          showNames: new Map<string, UserPlays>(),
        };
        for (let a = lo; a < end; a += step) {
          const from = new Date(a).toISOString();
          const to = new Date(a + step).toISOString();
          for (const r of reach.all(recentFrom, user, from, to) as Array<{
            iid: string;
            first: string;
            n: number;
            nr: number;
          }>) {
            const e = seen.get(r.iid) ?? { first: null, plays: 0, recent: 0 };
            e.plays += r.n;
            e.recent += r.nr;
            if (!e.first || r.first < e.first) e.first = r.first;
            seen.set(r.iid, e);
          }
          await tick();
          for (const kind of Object.keys(kinds) as Array<keyof typeof kinds>) {
            const k = kinds[kind];
            // The same title may be met in two windows: this viewer's plays of it are added up before they count as a viewer.
            for (const r of this.playsIn(k.from, k.where, k.key, user, from, to, recentFrom)) {
              const id = `${r.iid}\u0000${r.k}`;
              const e = mine[kind].get(id);
              if (!e) mine[kind].set(id, r);
              else {
                e.n += r.n;
                e.nr += r.nr;
                e.fin = Math.max(e.fin, r.fin);
                e.ab += r.ab;
                e.abp += r.abp;
                if (r.last > e.last) e.last = r.last;
              }
            }
            await tick();
          }
        }
        for (const kind of Object.keys(kinds) as Array<keyof typeof kinds>)
          for (const [id, u] of mine[kind]) {
            const a = out[kind].get(id) ?? { ...EMPTY_AGG };
            a.plays += u.n;
            a.recent += u.nr;
            a.viewers++;
            if (!a.last || u.last > a.last) a.last = u.last;
            a.finishedViewers += u.fin;
            if (u.ab > 0 && u.fin === 0) a.quitViewers++;
            a.quitPlays += u.ab;
            a.quitProgress += u.abp;
            out[kind].set(id, a);
          }
      }
      user = (nextUser.get(user) as { user: string } | undefined)?.user ?? null;
    }
    return {
      seen,
      movies: out.movies,
      movieNames: byName(out.movieNames, 'movie'),
      showNames: byName(out.showNames, 'show'),
    };
  }

  /**
   * Folds plays, the arrival date and Wardarr's own watching time into every
   * title, groups the same title across servers, and rebuilds the summary.
   * Runs hourly and after each library count, off the request path. It gives
   * way to other work between pages of titles, so a small NAS keeps answering.
   * A rollup asked for while one runs makes the running one go round again.
   */
  async rollup(): Promise<void> {
    if (this.running) {
      this.pending = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.pending = false;
        await this.work();
      } while (this.pending);
    })().finally(() => {
      this.running = null;
    });
    await this.running;
    this.bus.publish({ type: 'catalog.updated', audience: 'admin' });
  }

  private async work(): Promise<void> {
    const nowMs = this.now().getTime();
    const { historyKeepDays } = this.history.settings();
    const servers = this.servers();
    // Titles the latest whole counts did not meet: not part of this rollup, deleted when its groups are written.
    const gone = [...this.doomed];
    const goneSql = gone.length ? gone.map(() => '(instance_id = ? and seen_gen < ?)').join(' or ') : '0';
    const goneArgs = gone.flatMap(([id, gen]) => [id, gen]);

    // The day Wardarr first read each server's libraries: it cannot vouch for plays before it was looking.
    const firstCounted = new Map(
      (
        this.sqlite
          .prepare('select instance_id as iid, first_counted_at as at from catalog_servers')
          .all() as Array<{
          iid: string;
          at: string | null;
        }>
      ).map((r) => [r.iid, r.at]),
    );
    // How far each server's plays reach, and how many there are; plays by the server's own id (films)
    // and by name (series, and films without an id), read a window at a time.
    const { seen, movies, movieNames, showNames } = await this.readPlays();
    const ambiguous = new Set(
      (
        this.sqlite
          .prepare(
            `select instance_id as iid, kind, norm from catalog_titles where not (${goneSql})
             group by instance_id, kind, norm having count(*) > 1`,
          )
          .all(...goneArgs) as Array<{ iid: string; kind: string; norm: string }>
      ).map((r) => `${r.iid}\u0000${r.kind}\u0000${r.norm}`),
    );

    const coverage = new Map<string, { since: string | null; plays: number; matched: number }>();
    for (const s of servers) {
      const r = seen.get(s.id);
      coverage.set(s.id, {
        since: observedSince({
          firstCountedAt: firstCounted.get(s.id) ?? null,
          oldestPlay: r?.first ?? null,
          keepDays: historyKeepDays,
          nowMs,
        }),
        // What the rate is measured over: the plays of the longest period. A history older than that says
        // nothing about today's library (titles that have since left it would look "unmatched").
        plays: r?.recent ?? 0,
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
      library: string | null;
      elsewhereAt: string | null;
      elsewhereOn: string | null;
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
          `select id, instance_id as instanceId, item_key as itemKey, kind, title, norm, year, imdb, tmdb, tvdb, library,
             elsewhere_played_at as elsewhereAt, elsewhere_played_on as elsewhereOn,
             size_bytes as sizeBytes, extra_bytes as extraBytes, size_partial as sizePartial, resolution, episodes, files,
             added_at as addedAt, group_key as groupKey,
             plays, viewers, last_played_at as last, quit_viewers as quitViewers, finished_viewers as finishedViewers,
             quit_plays as quitPlays, quit_at as quitAt, ambiguous, idle_since as idle, idle_sure as sure
           from catalog_titles where id > ? and not (${goneSql}) order by id limit ${PAGE}`,
        )
        .all(after, ...goneArgs) as Row[];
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
        matchedPlays.set(t.instanceId, (matchedPlays.get(t.instanceId) ?? 0) + agg.recent);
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

    // Groups first: a title played on one server of its group is a played title on all of them.
    const live = seenTitles.filter((t) => coverage.has(t.instanceId));
    const grouped = groupTitles(live);
    const keyOf = new Map<number, string | null>();
    const members = new Map<string, Seen[]>();
    for (const t of seenTitles) {
      const key = !coverage.has(t.instanceId)
        ? null
        : (grouped.get(t.id) ?? (t.kind === 'movie' && (t.extraBytes ?? 0) > 0 ? `v:${t.id}` : null));
      keyOf.set(t.id, key);
      if (key) members.set(key, [...(members.get(key) ?? []), t]);
    }
    /** The latest play of each group and the server it was on. */
    const lastOf = new Map<string, { at: string; on: string }>();
    for (const [key, list] of members)
      for (const c of list)
        if (c.agg.last && (!lastOf.get(key) || c.agg.last > lastOf.get(key)!.at))
          lastOf.set(key, { at: c.agg.last, on: c.instanceId });

    // Now that every server's match rate is known, work out what each title's numbers are and write what changed.
    // A title is judged on the plays Wardarr saw of it: on its own server and, for a title held on several, on all
    // of them. A copy whose sibling sits on a server Wardarr cannot vouch for is not judged: that sibling may
    // well have been played where nothing was recorded.
    interface Own {
      last: string | null;
      other: { at: string; on: string } | null;
      judged: boolean;
      sure: boolean;
      idle: string | null;
    }
    const own = new Map<number, Own>();
    for (const t of seenTitles) {
      const cov = coverage.get(t.instanceId);
      const rate = cov && cov.plays > 0 ? cov.matched / cov.plays : null;
      const judged = !t.isAmbiguous && !!cov?.since && rate !== null && rate >= MIN_MATCH_RATE;
      const key = keyOf.get(t.id) ?? null;
      const g = key ? lastOf.get(key) : undefined;
      // Another copy was played later than this one: that play counts for the title.
      const other = g && (!t.agg.last || g.at > t.agg.last) ? g : null;
      const last = other ? other.at : t.agg.last;
      own.set(t.id, {
        last,
        other,
        judged,
        sure: judged && !!t.addedAt && rate! >= SURE_MATCH_RATE,
        idle: judged ? idleSince({ lastPlayedAt: last, addedAt: t.addedAt }, cov!.since) : null,
      });
    }
    /** A group is idle since the latest of its copies' own idle dates, and only when every copy is judged. */
    const groupIdle = new Map<string, { idle: string | null; sure: boolean }>();
    for (const [key, list] of members) {
      const all = list.map((c) => own.get(c.id)!);
      const every = all.every((o) => o.judged);
      groupIdle.set(key, {
        idle: every
          ? all
              .map((o) => o.idle!)
              .sort()
              .at(-1)!
          : null,
        sure: every && all.every((o) => o.sure),
      });
    }
    // "Started, not finished" is about the title: given up on one server and finished on another is finished.
    const groupAgg = new Map<string, Agg>();
    for (const [key, list] of members)
      groupAgg.set(
        key,
        list.reduce<Agg | undefined>((a, c) => merge(a, c.agg), undefined)!,
      );
    const changed: Array<Record<string, unknown>> = [];
    /** Titles whose group changed: written with the groups, in one transaction, so the two never disagree. */
    const regroup: Array<{ id: number; groupKey: string | null }> = [];
    for (const t of seenTitles) {
      const o = own.get(t.id)!;
      const key = keyOf.get(t.id) ?? null;
      const gi = key ? groupIdle.get(key) : undefined;
      const qa = (key ? groupAgg.get(key) : undefined) ?? t.agg;
      const next = {
        id: t.id,
        plays: t.agg.plays,
        viewers: t.agg.viewers,
        last: t.agg.last,
        quitViewers: qa.quitViewers,
        finishedViewers: qa.finishedViewers,
        quitPlays: qa.quitPlays,
        quitAt: qa.quitPlays > 0 ? Math.round(qa.quitProgress / qa.quitPlays) : null,
        ambiguous: t.isAmbiguous ? 1 : 0,
        idle: gi ? gi.idle : o.idle,
        sure: (gi ? gi.sure : o.sure) ? 1 : 0,
        groupKey: key,
        elsewhereAt: o.other?.at ?? null,
        elsewhereOn: o.other?.on ?? null,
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
        next.sure !== t.sure ||
        next.elsewhereAt !== t.elsewhereAt ||
        next.elsewhereOn !== t.elsewhereOn
      )
        changed.push(next);
      if (next.groupKey !== t.groupKey) regroup.push({ id: t.id, groupKey: next.groupKey });
    }

    const groupRows = [...members].map(([key, list]) => {
      // A place is one library of one server: copies there are surely files of their own, copies elsewhere may be shared.
      const facts = list.map((c) => ({
        ...c,
        lastPlayedAt: c.agg.last,
        place: `${c.instanceId}\u0000${c.library ?? ''}`,
      }));
      const keeper = pickKeeper(facts);
      const saved = groupSavings(facts, keeper);
      return {
        key,
        kind: keeper.kind,
        title: keeper.title,
        year: keeper.year,
        // A movie held in two versions is two copies; a series on two servers is two.
        copies: list.reduce((n, c) => n + (c.kind === 'movie' ? c.files : 1), 0),
        servers: new Set(list.map((c) => c.instanceId)).size,
        keeperId: keeper.id,
        // A film held in several versions is one title: what its other versions take is the whole of it.
        bytes: key.startsWith('v:') ? saved.versions : saved.freed,
        elsewhere: saved.elsewhere,
        exact: saved.exact ? 1 : 0,
      };
    });

    // Written in chunks, each its own transaction, with a turn for other work in between: the page reads
    // the summary, which is written last, so a half-written rollup is never shown as numbers. What belongs
    // together (the titles that are gone, the group of each title, the groups) waits for the last transaction.
    const update = this.sqlite.prepare(
      `update catalog_titles set plays = @plays, viewers = @viewers, last_played_at = @last,
         quit_viewers = @quitViewers, finished_viewers = @finishedViewers, quit_plays = @quitPlays,
         quit_at = @quitAt, ambiguous = @ambiguous, idle_since = @idle, idle_sure = @sure,
         elsewhere_played_at = @elsewhereAt, elsewhere_played_on = @elsewhereOn
       where id = @id`,
    );
    const writeChunk = this.sqlite.transaction((rows: Array<Record<string, unknown>>) => {
      for (const w of rows) update.run(w);
    });
    for (let i = 0; i < changed.length; i += WRITE_CHUNK) {
      writeChunk(changed.slice(i, i + WRITE_CHUNK));
      await tick();
    }

    const stamp = this.now().toISOString();
    this.sqlite.transaction(() => {
      // The titles a whole count did not meet go in the same transaction that regroups the rest.
      if (gone.length) this.sqlite.prepare(`delete from catalog_titles where ${goneSql}`).run(...goneArgs);
      const setGroup = this.sqlite.prepare('update catalog_titles set group_key = ? where id = ?');
      for (const r of regroup) setGroup.run(r.groupKey, r.id);
      // Groups: write what differs, drop what is gone.
      const existing = new Map(
        (this.sqlite.prepare('select * from catalog_groups').all() as Array<Record<string, unknown>>).map(
          (r) => [r.group_key as string, r],
        ),
      );
      const put = this.sqlite.prepare(`
        insert into catalog_groups (group_key, kind, title, year, copies, servers, keeper_id, redundant_bytes, elsewhere_bytes, exact)
        values (@key, @kind, @title, @year, @copies, @servers, @keeperId, @bytes, @elsewhere, @exact)
        on conflict (group_key) do update set kind = excluded.kind, title = excluded.title, year = excluded.year,
          copies = excluded.copies, servers = excluded.servers, keeper_id = excluded.keeper_id,
          redundant_bytes = excluded.redundant_bytes, elsewhere_bytes = excluded.elsewhere_bytes, exact = excluded.exact`);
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
          e.elsewhere_bytes === g.elsewhere &&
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
    for (const [id, gen] of gone) if (this.doomed.get(id) === gen) this.doomed.delete(id);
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
      composition: {},
      servers: [],
      duplicates: { byId: emptyDup(), byName: emptyDup(), versions: emptyDup(), sameServer: 0 },
      stale: {},
      unfinished: { titles: 0, severalViewers: 0, quitPlays: 0 },
    };
    if (ids.length) {
      const agg = `count(*) as titles, sum(size_bytes) as bytes, sum(${UNSIZED}) as unsized`;
      type Raw3 = { iid: string; key: string; titles: number; bytes: number | null; unsized: number | null };
      const cut = (key: string): Raw3[] =>
        this.sqlite
          .prepare(
            `select instance_id as iid, ${key} as key, ${agg} from catalog_titles
             where instance_id in (${marks}) group by instance_id, key`,
          )
          .all(...ids) as Raw3[];
      const scopes = ['all', ...ids];
      const parts = new Map<string, Map<string, Bucket>>();
      // A genre is one genre whatever its case (one server says "Drama", another "drama"), as the filter takes it.
      const shown = new Map<string, string>();
      const put = (scope: string, by: CompositionBy, name: string, r: Bucket) => {
        let key = name;
        if (by === 'genre')
          key = shown.get(name.toLowerCase()) ?? (shown.set(name.toLowerCase(), name), name);
        const m = parts.get(`${scope}|${by}`) ?? new Map<string, Bucket>();
        const o = m.get(key) ?? emptyBucket();
        m.set(key, { titles: o.titles + r.titles, bytes: o.bytes + r.bytes, unsized: o.unsized + r.unsized });
        parts.set(`${scope}|${by}`, m);
      };
      const cuts: Array<[CompositionBy, string]> = [
        ['resolution', `coalesce(resolution, 'unknown')`],
        ['codec', `coalesce(video_codec, 'unknown')`],
        ['decade', `case when year is null then 'unknown' else cast((year / 10) * 10 as text) end`],
        ['kind', 'kind'],
      ];
      for (const [by, expr] of cuts)
        for (const r of cut(expr)) for (const scope of ['all', r.iid]) put(scope, by, r.key, bucket(r));
      // A title with several genres is counted in each of them: the genre cut adds up to more than the whole.
      for (const r of cut("coalesce(genres, '')")) {
        const names = unpackGenres(r.key || null);
        for (const scope of ['all', r.iid])
          for (const name of names.length ? names : ['unknown']) put(scope, 'genre', name, bucket(r));
      }
      for (const scope of scopes) {
        const comp = {} as Composition;
        for (const [by] of cuts.concat([['genre', '']]))
          comp[by] = [...(parts.get(`${scope}|${by}`) ?? [])]
            .map(([key, v]) => ({ key, ...v }))
            .sort((x, y) => y.bytes - x.bytes || y.titles - x.titles || x.key.localeCompare(y.key));
        summary.composition[scope] = comp;
      }
      for (const k of summary.composition.all?.kind ?? []) {
        summary.titles += k.titles;
        summary.bytes += k.bytes;
      }
      summary.facets = this.facetsOf(ids, summary.composition.all?.genre ?? []);

      for (const days of STALE_DAYS) {
        const cutoff = new Date(nowMs - days * 86_400_000).toISOString();
        const rows = this.sqlite
          .prepare(
            `select b, sum(mirror = 0) as titles, sum(case when mirror = 0 then size_bytes end) as bytes,
               sum(mirror = 0 and ${UNSIZED}) as unsized, sum(case when mirror = 1 then size_bytes end) as also
             from (
               select t.size_bytes as size_bytes, t.size_partial as size_partial,
                 case when ${KEEPER} then 0 else 1 end as mirror,
                 case
                   when t.last_played_at > @cutoff or t.elsewhere_played_at > @cutoff then 'recent'
                   when t.idle_since is null then 'unknown'
                   when t.idle_since <= @cutoff then (case t.idle_sure when 1 then 'sure' else 'likely' end)
                   when coalesce((select max(m.added_at) from catalog_titles m where m.group_key = t.group_key), t.added_at) > @cutoff
                     and s.observed_since <= @cutoff then 'tooNew'
                   else 'unknown'
                 end as b
               from catalog_titles t left join catalog_servers s on s.instance_id = t.instance_id
               where t.instance_id in (${ids.map((_, i) => `@i${i}`).join(',')})
             ) group by b`,
          )
          .all({ cutoff, ...Object.fromEntries(ids.map((id, i) => [`i${i}`, id])) }) as Array<{
          b: string;
          titles: number | null;
          bytes: number | null;
          unsized: number | null;
          also: number | null;
        }>;
        const out = {
          recent: emptyStale(),
          tooNew: emptyStale(),
          sure: emptyStale(),
          likely: emptyStale(),
          unknown: emptyStale(),
        };
        for (const r of rows)
          out[r.b as keyof typeof out] = { ...bucket({ ...r, titles: r.titles ?? 0 }), also: r.also ?? 0 };
        summary.stale[String(days)] = out;
      }

      const dup = (cond: string): DupBucket => {
        const r = this.sqlite
          .prepare(
            `select count(*) as groups, sum(copies) as titles, sum(redundant_bytes) as bytes,
               sum(not exact) as unsized, sum(elsewhere_bytes) as elsewhere, sum(servers > 1) as multi
             from catalog_groups where ${cond}`,
          )
          .get() as {
          groups: number;
          titles: number;
          bytes: number | null;
          unsized: number | null;
          elsewhere: number | null;
          multi: number | null;
        };
        return { groups: r.groups, elsewhere: r.elsewhere ?? 0, multi: r.multi ?? 0, ...bucket(r) };
      };
      summary.duplicates = {
        // By an id a server reports; by name and year only; and one film held in several versions on purpose.
        byId: dup(`instr(group_key, ':t:') = 0 and group_key not like 'v:%'`),
        byName: dup(`instr(group_key, ':t:') > 0`),
        versions: dup(`group_key like 'v:%'`),
        sameServer: (
          this.sqlite.prepare('select count(*) as n from catalog_groups where servers = 1').get() as {
            n: number;
          }
        ).n,
      };
      const un = this.sqlite
        .prepare(
          `select count(*) as titles, sum(t.quit_viewers >= 2) as several, sum(t.quit_plays) as plays
           from catalog_titles t where t.instance_id in (${marks}) and t.quit_viewers > 0 and t.finished_viewers = 0 and ${KEEPER}`,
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
    const counts = new Map(
      (
        this.sqlite
          .prepare('select instance_id as id, count_state as state, counted_at as at from catalog_servers')
          .all() as Array<{ id: string; state: CountState; at: string | null }>
      ).map((r) => [r.id, r]),
    );
    return {
      at: summary?.at ?? null,
      /** The numbers the verdicts rest on, so the page can print them instead of guessing. */
      rules: {
        minMatchRate: MIN_MATCH_RATE,
        sureMatchRate: SURE_MATCH_RATE,
        glanceMinutes: GLANCE_MS / 60_000,
        finishedPercent: FINISHED_PERCENT,
      },
      /** A count is running on a server now: the numbers below are about to change. */
      counting: servers.some((s) => this.counting.has(s.id)),
      // The first count of a server has not ended: titles are on their way. A server that was counted and
      // holds nothing (empty, or only music) is not "building".
      building: servers.some((s) => {
        const c = counts.get(s.id);
        return !c || (c.at === null && c.state === 'ok');
      }),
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
          /** How the latest count of the titles ended; anything but "ok" means the titles are as of `countedAt`. */
          countState: counts.get(s.id)?.state ?? ('ok' as CountState),
          countedAt: counts.get(s.id)?.at ?? null,
        };
      }),
      titles: summary?.titles ?? 0,
      bytes: summary?.bytes ?? 0,
      composition: summary?.composition ?? {},
      facets: summary?.facets ?? { libraries: [], resolutions: [], codecs: [], genres: [] },
      stale: summary?.stale ?? {},
      staleDays: [...STALE_DAYS],
      duplicates: summary?.duplicates ?? null,
      unfinished: summary?.unfinished ?? null,
    };
  }

  /**
   * What the filters offer. Worked out by the rollup (never on a request): the libraries, picture qualities and
   * codecs that exist, and the most common genres, taken from the genre cut that is already counted.
   */
  private facetsOf(ids: string[], genres: Slice[]): Facets {
    const marks = ids.map(() => '?').join(',');
    const col = (c: string) =>
      (
        this.sqlite
          .prepare(
            `select distinct ${c} as v from catalog_titles where instance_id in (${marks}) and ${c} is not null order by ${c} limit 200`,
          )
          .all(...ids) as Array<{ v: string }>
      ).map((r) => r.v);
    return {
      libraries: col('library'),
      resolutions: col('resolution'),
      codecs: col('video_codec'),
      genres: genres
        .filter((g) => g.key !== 'unknown')
        .sort((a, b) => b.titles - a.titles || a.key.localeCompare(b.key))
        .slice(0, MAX_GENRE_FACETS)
        .map((g) => g.key)
        .sort((a, b) => a.localeCompare(b)),
    };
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
    const keys = [...new Set(rows.map((r) => r.groupKey).filter((k): k is string => !!k))];
    const holders = new Map<string, Set<string>>();
    const bytesOf = new Map<string, number>();
    if (keys.length) {
      for (const r of this.sqlite
        .prepare(
          `select group_key as k, instance_id as iid from catalog_titles
           where group_key in (${keys.map(() => '?').join(',')}) group by group_key, instance_id`,
        )
        .all(...keys) as Array<{ k: string; iid: string }>)
        holders.set(r.k, (holders.get(r.k) ?? new Set()).add(r.iid));
      for (const r of this.sqlite
        .prepare(
          `select group_key as k, sum(size_bytes) as b from catalog_titles
           where group_key in (${keys.map(() => '?').join(',')}) group by group_key`,
        )
        .all(...keys) as Array<{ k: string; b: number | null }>)
        bytesOf.set(r.k, r.b ?? 0);
    }
    return rows.map(({ norm, elsewhereAt, elsewhereOn, genres, ...r }) => ({
      ...r,
      genres: unpackGenres(genres),
      idleSure: !!r.idleSure,
      sizePartial: !!r.sizePartial,
      ambiguous: !!r.ambiguous,
      alsoBytes: r.groupKey ? Math.max(0, (bytesOf.get(r.groupKey) ?? 0) - (r.sizeBytes ?? 0)) : 0,
      serverName: names.get(r.instanceId) ?? '',
      arrScore: score(r.kind, norm, r.year),
      alsoOn: [...(holders.get(r.groupKey ?? '') ?? [])]
        .filter((id) => id !== r.instanceId && names.has(id))
        .map((id) => names.get(id)!),
      playedElsewhere:
        elsewhereAt && elsewhereOn && names.has(elsewhereOn)
          ? { at: elsewhereAt, server: names.get(elsewhereOn)! }
          : null,
    }));
  }

  /** Which server and item a catalog title is, for its poster; null when it is gone or its server is off. */
  posterOf(id: number): { instanceId: string; key: string; adapter: string } | null {
    const row = this.sqlite
      .prepare('select instance_id as iid, item_key as k from catalog_titles where id = ?')
      .get(id) as { iid: string; k: string } | undefined;
    const server = row && this.servers().find((s) => s.id === row.iid);
    return row && server ? { instanceId: row.iid, key: row.k, adapter: server.adapter } : null;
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
    if (q.codec)
      add(
        q.codec === 'unknown' ? 't.video_codec is null' : 't.video_codec = ?',
        ...(q.codec === 'unknown' ? [] : [q.codec]),
      );
    // A genre is found whole inside `|a|b|`; the name is escaped so it cannot act as a pattern.
    if (q.genre)
      add(
        q.genre === 'unknown' ? 't.genres is null' : `t.genres like ? escape '\\'`,
        ...(q.genre === 'unknown' ? [] : [`%|${q.genre.replace(/[\\%_]/g, (c) => `\\${c}`)}|%`]),
      );
    if (q.added) {
      const ago = (d: number) => new Date(this.now().getTime() - d * 86_400_000).toISOString();
      if (q.added === 'older') add('t.added_at <= ?', ago(365));
      else add('t.added_at > ?', ago(Number(q.added)));
    }
    if (q.yearFrom) add('t.year >= ?', q.yearFrom);
    if (q.yearTo) add('t.year <= ?', q.yearTo);
    if (q.minBytes) add('t.size_bytes >= ?', q.minBytes);
    if (q.q) {
      const needle = normalizeTitle(q.q);
      // A search of nothing but punctuation finds nothing, rather than everything.
      if (!needle) add('1 = 0');
      else add(`t.norm like ? escape '\\'`, `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    // "No play recorded" is a statement about the records, not about the title: it needs no coverage.
    // An ambiguous title (two of one name on the server) lost its name-matched plays: it is not "never played".
    if (q.played === 'never')
      add('t.last_played_at is null and t.elsewhere_played_at is null and t.ambiguous = 0');
    else if (q.played === 'recent')
      add('(t.last_played_at > ? or t.elsewhere_played_at > ?)', cutoff, cutoff);
    // A title held on several servers is listed once (its keeper) unless one server is asked for: there, every
    // copy that is idle is listed, so a stale mirror on the second server is not "nothing".
    else if (q.played === 'stale') add(`t.idle_since <= ?${q.server ? '' : ` and ${KEEPER}`}`, cutoff);
    else if (q.played === 'unfinished') add(`t.quit_viewers > 0 and t.finished_viewers = 0 and ${KEEPER}`);
    else if (q.played === 'duplicate') add('t.group_key is not null');
    const sort = SORTS[q.sort];
    const dir = q.dir === 'asc' ? 'asc' : 'desc';
    // The report of titles given up on runs by people, then by plays, then by size: so does "show all" for it.
    const order =
      q.sort === 'quit'
        ? `t.quit_viewers ${dir}, t.quit_plays ${dir}, (t.size_bytes is null), t.size_bytes desc, t.id`
        : `(${sort} is null), ${sort} ${dir}, t.id`;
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
      return {
        days: q.days,
        notes,
        total: 0,
        sure: emptyBucket(),
        likely: emptyBucket(),
        titles: [] as ReturnType<CatalogService['enrich']>,
      };
    const marks = ids.map(() => '?').join(',');
    // One server asked for: every idle copy on it. All servers: one copy per title.
    const keep = q.server ? '1 = 1' : KEEPER;
    // What the list is made of, for the servers it speaks for: the sure part and the less sure part, apart.
    const parts = this.sqlite
      .prepare(
        `select t.idle_sure as sure, count(*) as titles, sum(t.size_bytes) as bytes, sum(${UNSIZED}) as unsized
         from catalog_titles t where t.instance_id in (${marks}) and t.idle_since <= ? and ${keep} group by t.idle_sure`,
      )
      .all(...ids, cutoff) as Array<{
      sure: number;
      titles: number;
      bytes: number | null;
      unsized: number | null;
    }>;
    const part = (sure: number): Bucket => {
      const r = parts.find((x) => x.sure === sure);
      return { titles: r?.titles ?? 0, bytes: r?.bytes ?? 0, unsized: r?.unsized ?? 0 };
    };
    const sureBucket = part(1);
    const likelyBucket = part(0);
    const total = sureBucket.titles + likelyBucket.titles;
    const rows = this.sqlite
      .prepare(
        `select ${COLS} from catalog_titles t where t.instance_id in (${marks}) and t.idle_since <= ? and ${keep}
         order by (t.size_bytes is null), t.size_bytes desc, t.id limit ? offset ?`,
      )
      .all(...ids, cutoff, Math.min(q.limit, MAX_PAGE), q.offset) as Raw[];
    return { days: q.days, notes, total, sure: sureBucket, likely: likelyBucket, titles: this.enrich(rows) };
  }

  /**
   * What clearing the unplayed titles Wardarr is sure of buys, per disk. A library is put on a disk only
   * where the media server and an *arr app name the same folder for it; anything else is "unknown", and no
   * days are made up for it. Days are the bytes over what the disk has grown per day (Storage's forecast),
   * and exist only for a disk that is known to fill.
   */
  async runway(q: { days: number; server?: string }): Promise<Runway> {
    const ids = this.servers()
      .map((s) => s.id)
      .filter((id) => !q.server || id === q.server);
    const out: Runway = { days: q.days, total: emptyBucket(), disks: [], unknown: emptyBucket() };
    if (!ids.length) return out;
    const marks = ids.map(() => '?').join(',');
    const cutoff = new Date(this.now().getTime() - q.days * 86_400_000).toISOString();
    const rows = this.sqlite
      .prepare(
        `select t.instance_id as iid, t.library as library, count(*) as titles, sum(t.size_bytes) as bytes,
           sum(${UNSIZED}) as unsized
         from catalog_titles t
         where t.instance_id in (${marks}) and t.idle_since <= ? and t.idle_sure = 1 and ${q.server ? '1 = 1' : KEEPER}
         group by t.instance_id, t.library`,
      )
      .all(...ids, cutoff) as Array<{
      iid: string;
      library: string | null;
      titles: number;
      bytes: number | null;
      unsized: number | null;
    }>;
    let folders = new Map<string, Map<string, string[]>>();
    let disks: RunwayDisk[] = [];
    try {
      if (this.runwaySource && rows.length) {
        folders = await this.runwaySource.libraryFolders();
        disks = this.runwaySource.disks();
      }
    } catch {
      /* what cannot be read is unknown */
    }
    const byDisk = new Map<string, Bucket>();
    const add = (to: Bucket, r: Bucket) => {
      to.titles += r.titles;
      to.bytes += r.bytes;
      to.unsized += r.unsized;
    };
    for (const r of rows) {
      const b: Bucket = { titles: r.titles, bytes: r.bytes ?? 0, unsized: r.unsized ?? 0 };
      add(out.total, b);
      const paths = r.library ? folders.get(r.iid)?.get(r.library) : undefined;
      const key = paths ? diskOfLibrary(paths, disks) : null;
      if (!key) add(out.unknown, b);
      else {
        const to = byDisk.get(key) ?? emptyBucket();
        add(to, b);
        byDisk.set(key, to);
      }
    }
    for (const [key, b] of byDisk) {
      const d = disks.find((x) => x.key === key)!;
      out.disks.push({
        ...b,
        key,
        label: d.label,
        status: d.status,
        bytesPerDay: d.bytesPerDay,
        daysLeft: d.daysLeft,
        days: daysBought(b.bytes, d.bytesPerDay),
      });
    }
    out.disks.sort((a, b) => b.bytes - a.bytes);
    return out;
  }

  /** Titles somebody started and nobody finished; of one server when asked, else one copy per title. */
  unfinished(q: { offset: number; limit: number; server?: string }) {
    const ids = this.servers()
      .map((s) => s.id)
      .filter((id) => !q.server || id === q.server);
    const none = { total: 0, several: 0, plays: 0, titles: [] as ReturnType<CatalogService['enrich']> };
    if (!ids.length) return none;
    const marks = ids.map(() => '?').join(',');
    const keep = q.server ? '1 = 1' : KEEPER;
    const where = `t.instance_id in (${marks}) and t.quit_viewers > 0 and t.finished_viewers = 0 and ${keep}`;
    const sums = this.sqlite
      .prepare(
        `select count(*) as n, sum(t.quit_viewers >= 2) as several, sum(t.quit_plays) as plays from catalog_titles t where ${where}`,
      )
      .get(...ids) as { n: number; several: number | null; plays: number | null };
    const rows = this.sqlite
      .prepare(
        `select ${COLS} from catalog_titles t where ${where}
         order by t.quit_viewers desc, t.quit_plays desc, (t.size_bytes is null), t.size_bytes desc, t.id limit ? offset ?`,
      )
      .all(...ids, Math.min(q.limit, MAX_PAGE), q.offset) as Raw[];
    return { total: sums.n, several: sums.several ?? 0, plays: sums.plays ?? 0, titles: this.enrich(rows) };
  }

  /** Titles held more than once, the costliest first, each with its copies and the one to keep. */
  duplicates(q: { offset: number; limit: number; server?: string }) {
    if (!this.servers().length) return { total: 0, groups: [] };
    // For one server: the groups it holds a copy of (the figures of a group are about all its copies).
    const has = q.server
      ? 'where exists (select 1 from catalog_titles c where c.group_key = catalog_groups.group_key and c.instance_id = ?)'
      : '';
    const mine = q.server ? [q.server] : [];
    const total = (
      this.sqlite.prepare(`select count(*) as n from catalog_groups ${has}`).get(...mine) as { n: number }
    ).n;
    const groups = this.sqlite
      .prepare(
        `select group_key as key, kind, title, year, copies, servers, keeper_id as keeperId,
           redundant_bytes as redundantBytes, elsewhere_bytes as elsewhereBytes, exact from catalog_groups ${has}
         order by redundant_bytes desc, elsewhere_bytes desc, group_key limit ? offset ?`,
      )
      .all(...mine, Math.min(q.limit, MAX_PAGE), q.offset) as Array<{
      key: string;
      kind: CatalogKind;
      title: string;
      year: number | null;
      copies: number;
      servers: number;
      keeperId: number;
      redundantBytes: number;
      elsewhereBytes: number;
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
      groups: groups.map((g) => {
        const mine = copies.filter((c) => c.groupKey === g.key);
        const facts = mine.map((c) => ({ ...c, place: `${c.instanceId}\u0000${c.library ?? ''}` }));
        const roles = groupSavings(facts, facts.find((c) => c.id === g.keeperId) ?? pickKeeper(facts)).roles;
        return {
          ...g,
          exact: !!g.exact,
          // Found by an id the server reports, only by name and year, or one film held in several versions.
          basis: (g.key.includes(':t:') ? 'name' : g.key.startsWith('v:') ? 'versions' : 'id') as
            'id' | 'name' | 'versions',
          copies: mine.map(
            ({ quitViewers: _a, quitPlays: _b, quitAt: _c, idleSure: _d, finishedViewers: _e, ...c }) => ({
              ...c,
              keep: c.id === g.keeperId,
              /** Keep it, an extra copy in the same library, or the best copy of another library or server (maybe the same files). */
              role: roles.get(c.id) ?? ('extra' as const),
            }),
          ),
          copyCount: g.copies,
        };
      }),
    };
  }
}
