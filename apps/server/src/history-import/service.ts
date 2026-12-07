// History import: bringing older plays into Wardarr's record. Two doors, one engine. A media server's own record
// is read page by page into a file of its own; an upload is written to disk as it arrives. Either way the plays
// are then read from that file in one bounded pass to make a preview (nothing is written to the history), and
// again in batches to write them. A play that is already there is skipped, so running the same import twice
// adds nothing; every play carries the import that brought it, so one import can be taken out again.
// Nothing here is held whole in memory: the preview is a few counters, a month histogram and a capped list of
// names, and a batch is a few hundred plays.
import BetterSqlite from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AdapterError,
  DATE_FORMATS,
  DUPLICATE_WINDOW_MS,
  IMPORT_COLUMNS,
  ImportFormatError,
  TIME_UNITS,
  cleanText,
  isTimeZone,
  matchColumns,
  playMonth,
  readRows,
  toPlay,
  type ColumnChoice,
  type DateFormat,
  type HistoricPlay,
  type ImportColumn,
  type SkipReason,
  type TimeUnit,
} from '@wardarr/core';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/index.js';
import { historyImports, streamHistory, viewerAccounts, viewers } from '../db/schema.js';
import type { EventBus } from '../events/bus.js';
import { HttpError } from '../http/validate.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import type { PeopleService } from '../people/service.js';
import type { StreamHistoryService } from '../streams/history.js';
import { extractTable, inspectSqlite, isSqliteFile, SqliteError, type SqliteTable } from './sqlite.js';

/** The largest upload: a million plays in the import format is about 150 MB. */
export const UPLOAD_LIMIT = 256 * 1024 * 1024;
/** All staged files together; a new import is refused while they take more than this less one upload. */
export const STAGING_LIMIT = 2 * 1024 * 1024 * 1024;
/** The rows read out of a database table go to a file of their own, no larger than this. */
const ROWS_LIMIT = 1024 * 1024 * 1024;
/** An import nobody touched for this long, that wrote nothing, is forgotten with its file. */
const STALE_MS = 14 * 86_400_000;
/** Plays read from a server per request, and the most a server record may hold before the import stops. */
const PAGE = 200;
const MAX_PLAYS = 5_000_000;
/** Plays written in one transaction, and rows scanned between two looks at the event loop. */
const BATCH = 300;
/** More distinct names than this is not a household: the import says so instead of listing them. */
const MAX_USERS = 2_000;
/** The accounts offered in the mapping list. */
const MAX_ACCOUNTS = 500;
const SKIP_EXAMPLES = 5;

type Job = typeof historyImports.$inferSelect;
export type ImportStatus = Job['status'];

/** What the scan found; small whatever the size of the source. */
export interface Preview {
  /** Rows the source held, and the plays among them that can be imported. */
  rows: number;
  plays: number;
  firstAt: string | null;
  lastAt: string | null;
  /** Plays already in Wardarr (live, or from another import) when the preview was made. */
  duplicates: number;
  skipped: Partial<Record<SkipReason, number>>;
  skippedExamples: Array<{ line: number; reason: SkipReason }>;
  /** Columns that were there but could not be read, with how many rows. */
  ignored: Partial<Record<ImportColumn, number>>;
  /** What the plays say, so the page can say what will stay unknown. */
  fields: { playTime: number; device: number; delivery: number; library: number };
  /** By month: new plays and plays already there. */
  months: Record<string, [number, number]>;
  /** The names in the source, most plays first. */
  users: Array<{ name: string; plays: number }>;
  /** The first plays as they were read: what the file said for the time, and what Wardarr made of it. */
  sample: Array<{
    line: number;
    raw: string;
    startedAt: string;
    user: string;
    title: string;
    subtitle: string | null;
  }>;
  /** A few times of rows that were left out because the time could not be read, as written. */
  timeExamples: string[];
}

/** How to read a file, as the person chose. Nothing here is used as a path or in a query. */
export type ImportOptions = {
  /** The table of a database file. */
  table?: string;
  columns?: ColumnChoice;
  dateFormat?: DateFormat;
  timeZone?: string;
  unit?: TimeUnit;
};

/** What the file turned out to be. */
export type SourceInfo = {
  format?: 'csv' | 'jsonl' | 'sqlite';
  /** The names the file uses for its columns (or the columns of the chosen table). */
  headers?: string[];
  tables?: SqliteTable[];
  tablesMore?: boolean;
  /** The table whose rows are in the staged rows file. */
  extracted?: string;
  /** The whole source is on disk, so it can be read again. */
  staged?: boolean;
};

export type Target = {
  kind: 'same' | 'caseMatch' | 'mapped' | 'new';
  account: string;
  person: string | null;
};

export interface ImportView {
  id: number;
  source: Job['source'];
  instanceId: string;
  serverName: string | null;
  label: string;
  status: ImportStatus;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  cursor: number;
  total: number | null;
  added: number;
  duplicates: number;
  skipped: number;
  error: Job['error'];
  preview: Preview | null;
  /** Whether the way the file is read can still be changed. */
  editable: boolean;
}

export interface ImportDetail extends ImportView {
  options: ImportOptions;
  sourceInfo: SourceInfo | null;
  /** For each name in `sourceInfo.headers`, the field it is read as, or null. */
  fieldOf: Array<ImportColumn | null>;
  /** Names that went to an account chosen in an earlier import, not in this one. */
  remembered: string[];
  /** Other tables of the database that do have a column this one is missing (the plays may be split over tables). */
  otherTables: string[];
  /** Each name in the source and the account of this server its plays go to. */
  users: Array<{ name: string; plays: number; target: Target }>;
  /** The accounts of the server a name can be mapped to. */
  accounts: Array<{ name: string; person: string | null }>;
}

type Item =
  | { play: HistoricPlay; ignored: ImportColumn[]; line: number; raw?: string }
  | { skip: SkipReason; line: number; raw?: string };

/** The scan was told to stop, or the server is shutting down. */
class Stopped extends Error {}

const tick = () => new Promise<void>((r) => setImmediate(r));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class HistoryImportService {
  /** The one import that is reading or writing now. Imports run one at a time, below the rate of live capture. */
  private active: { id: number; stop: boolean } | null = null;
  private lastPublish = 0;
  private sweeper: NodeJS.Timeout | null = null;
  /** The most all staged files may take together; a field so that a test can make it small. */
  stagingLimit = STAGING_LIMIT;

  constructor(
    private readonly db: Db,
    private readonly runtime: InstanceRuntime,
    private readonly history: StreamHistoryService,
    private readonly people: PeopleService,
    private readonly bus: EventBus,
    private readonly dir: string,
    private readonly log: FastifyBaseLogger,
    private readonly now: () => Date = () => new Date(),
  ) {
    // An import that was reading or writing when Wardarr stopped is not started again behind anyone's back:
    // writing stops where it was and waits to be resumed; reading starts over when asked.
    db.update(historyImports)
      .set({ status: 'paused', updatedAt: this.now().toISOString() })
      .where(eq(historyImports.status, 'running'))
      .run();
    // Reading that was cut off is over; what was written by a roll-back that was cut off stays taken out, and the
    // roll-back can be asked for again (it is safe to repeat).
    for (const j of db
      .select()
      .from(historyImports)
      .where(inArray(historyImports.status, ['scanning', 'rollingBack']))
      .all()) {
      db.update(historyImports)
        .set({ status: 'failed', error: { code: 'interrupted' }, updatedAt: this.now().toISOString() })
        .where(eq(historyImports.id, j.id))
        .run();
      // A source that was only half on disk is of no use; one that was complete can be read again.
      if (j.status === 'scanning' && !(j.sourceInfo as SourceInfo | null)?.staged) this.removeStaged(j.id);
    }
    this.sweep();
    this.sweeper = setInterval(() => this.sweep(), 86_400_000);
    this.sweeper.unref();
  }

  // ---------------------------------------------------------------- reads

  /** Media servers a history can be brought in for, and whether the server itself can be asked. */
  sources(): Array<{ id: string; name: string; adapter: string; canRead: boolean }> {
    return this.runtime
      .snapshots()
      .filter(({ def }) => def.capabilities.includes('sessions'))
      .map(({ row, def }) => ({
        id: row.id,
        name: row.name,
        adapter: def.id,
        canRead: typeof this.runtime.adapter(row.id)?.adapter.playHistory === 'function',
      }));
  }

  list(): { imports: ImportView[]; busy: number | null } {
    const rows = this.db.select().from(historyImports).orderBy(desc(historyImports.id)).limit(30).all();
    return { imports: rows.map((r) => this.view(r)), busy: this.active?.id ?? null };
  }

  detail(id: number): ImportDetail {
    const job = this.job(id);
    const preview = (job.preview as Preview | null) ?? null;
    this.people.sync();
    const known = this.accountsOf(job.instanceId);
    const earlier = this.remembered(job);
    const resolve = this.resolver(known, { ...earlier, ...job.mapping });
    const info = (job.sourceInfo as SourceInfo | null) ?? null;
    const options = job.options as ImportOptions;
    return {
      ...this.view(job),
      options,
      sourceInfo: info,
      fieldOf: info?.headers ? matchColumns(info.headers, options.columns) : [],
      otherTables: this.otherTables(job, info, options),
      remembered: (preview?.users ?? [])
        .map((u) => u.name)
        .filter((n) => !Object.hasOwn(job.mapping, n) && Object.hasOwn(earlier, n) && known.has(earlier[n]!)),
      users: (preview?.users ?? []).map((u) => ({ ...u, target: resolve(u.name) })),
      accounts: [...known.entries()]
        .slice(0, MAX_ACCOUNTS)
        .map(([name, person]) => ({ name, person }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /** The tables, other than the chosen one, that hold a column the chosen one is missing: a hint that the plays are split. */
  private otherTables(job: Job, info: SourceInfo | null, options: ImportOptions): string[] {
    const missing = job.error?.code === 'missingColumns' ? (job.error.detail ?? []) : [];
    if (!info?.tables || missing.length === 0) return [];
    return info.tables
      .filter((t) => t.readable && t.name !== options.table)
      .filter((t) => matchColumns(t.columns).some((c) => c !== null && missing.includes(c)))
      .slice(0, 5)
      .map((t) => t.name);
  }

  /**
   * How far the record reaches and how much of it was imported, by month: the plays Wardarr watched against the
   * plays brought in. Two index-only reads (all plays by start time; imported plays by the import index).
   */
  coverage(): {
    months: Array<{ month: string; recorded: number; imported: number }>;
    recorded: number;
    imported: number;
    firstAt: string | null;
    /** Of the imported plays that are there: how many carry a play time, a device or a delivery. */
    known: { plays: number; playTime: number; device: number; delivery: number };
    /** Days the history keeps the plays Wardarr watched; 0 keeps them all. Imported plays are not pruned by it. */
    keepDays: number;
  } {
    const all = this.db.all<{ m: string; n: number }>(
      sql`select substr(started_at, 1, 7) as m, count(*) as n from stream_history group by m order by m`,
    );
    const imported = new Map(
      this.db
        .all<{ m: string; n: number }>(
          sql`select substr(started_at, 1, 7) as m, count(*) as n from stream_history where import_id is not null group by m`,
        )
        .map((r) => [r.m, r.n]),
    );
    const months = all.map((r) => ({
      month: r.m,
      recorded: r.n - (imported.get(r.m) ?? 0),
      imported: imported.get(r.m) ?? 0,
    }));
    // Counted from the plays that are there, so what a prune or a roll-back took out is not counted.
    const row = this.db.get<{ plays: number; playTime: number; device: number; delivery: number }>(
      sql`select count(*) as plays, coalesce(sum(played_ms > 0), 0) as playTime,
        coalesce(sum(client is not null), 0) as device,
        coalesce(sum(play_method is not null or transcoding = 1), 0) as delivery
        from stream_history where import_id is not null`,
    );
    const known = {
      plays: Number(row?.plays ?? 0),
      playTime: Number(row?.playTime ?? 0),
      device: Number(row?.device ?? 0),
      delivery: Number(row?.delivery ?? 0),
    };
    return {
      months,
      recorded: months.reduce((s, m) => s + m.recorded, 0),
      imported: months.reduce((s, m) => s + m.imported, 0),
      firstAt: all[0]
        ? this.db.get<{ m: string }>(sql`select min(started_at) as m from stream_history`).m
        : null,
      known,
      keepDays: this.history.settings().historyKeepDays,
    };
  }

  // -------------------------------------------------------------- starting

  /** Reads the record of a media server into a file and makes the preview. Answers at once; the work follows. */
  fromServer(instanceId: string, actor: string): ImportView {
    const entry = this.runtime.adapter(instanceId);
    if (!entry || !entry.def.capabilities.includes('sessions')) throw new HttpError(404, 'notFound');
    if (typeof entry.adapter.playHistory !== 'function') throw new HttpError(400, 'noHistory');
    const name = this.runtime.snapshots().find((s) => s.row.id === instanceId)?.row.name ?? instanceId;
    const job = this.create('server', instanceId, name, actor);
    void this.scan(job.id, true);
    return this.view(this.job(job.id));
  }

  /**
   * Writes an upload to disk as it arrives (never held whole) and makes the preview. The file's name is made from
   * the import's number; nothing the uploader sent is used as a path. The import is claimed before the first byte
   * arrives, so a second upload meets "busy" instead of racing this one; a write that fails (a full disk, a file
   * that cannot be made) ends this upload with an error and nothing else.
   */
  async fromFile(instanceId: string, label: string, body: Readable, actor: string): Promise<ImportView> {
    const entry = this.runtime.adapter(instanceId);
    if (!entry || !entry.def.capabilities.includes('sessions')) throw new HttpError(404, 'notFound');
    const job = this.create('file', instanceId, cleanText(label, 80) ?? 'import', actor);
    const me = this.claim(job.id);
    let out: ReturnType<typeof createWriteStream> | null = null;
    try {
      mkdirSync(this.dir, { recursive: true });
      let size = 0;
      const cap = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          if (size > UPLOAD_LIMIT) done(new HttpError(413, 'tooLarge'));
          else if (me.stop) done(new Stopped());
          else done(null, chunk);
        },
      });
      out = createWriteStream(this.fileOf(job), { flags: 'wx', mode: 0o600 });
      await pipeline(body, cap, out);
      if (size === 0) throw new HttpError(400, 'empty');
    } catch (error) {
      // A stream that broke before its file was opened still opens it: wait for it to close, or the file is made
      // after it was removed (where a file in use can be removed, such as on Linux, it would stay behind).
      if (out && !out.closed) await new Promise<void>((done) => out!.once('close', () => done()));
      this.removeStaged(job.id);
      this.db.delete(historyImports).where(eq(historyImports.id, job.id)).run();
      if (this.active?.id === job.id) this.active = null;
      throw this.stageError(error);
    }
    this.markStaged(job.id);
    void this.scan(job.id, false);
    return this.view(this.job(job.id));
  }

  /** Saves which account each name goes to and reads the source again, so the counts follow the mapping. */
  setMapping(id: number, mapping: Record<string, string>): ImportView {
    const job = this.job(id);
    if (!this.editable(job)) throw new HttpError(409, 'notEditable');
    const preview = job.preview as Preview | null;
    const names = new Set((preview?.users ?? []).map((u) => u.name));
    const known = this.accountsOf(job.instanceId);
    const clean: Record<string, string> = {};
    for (const [from, to] of Object.entries(mapping)) {
      if (!names.has(from) || !known.has(to)) throw new HttpError(400, 'invalidInput');
      clean[from] = to;
    }
    this.busyCheck();
    this.db
      .update(historyImports)
      .set({ mapping: clean, status: 'scanning', updatedAt: this.now().toISOString() })
      .where(eq(historyImports.id, id))
      .run();
    void this.scan(id, false);
    return this.view(this.job(id));
  }

  /**
   * Saves how to read the file (the table of a database, which column is which field, how dates and play times
   * are written, the time zone) and reads it again. What is not in `patch` stays as it was.
   */
  setSource(
    id: number,
    patch: {
      table?: string;
      columns?: ColumnChoice;
      dateFormat?: DateFormat;
      timeZone?: string;
      unit?: TimeUnit;
      /** Names to accounts, saved with the rest so one request makes one new preview. */
      mapping?: Record<string, string>;
    },
  ): ImportView {
    const job = this.job(id);
    if (!this.editable(job) || job.source !== 'file') throw new HttpError(409, 'notEditable');
    const info = (job.sourceInfo as SourceInfo | null) ?? {};
    const options: ImportOptions = { ...(job.options as ImportOptions) };
    if (patch.table !== undefined) {
      const t = info.tables?.find((x) => x.name === patch.table);
      if (!t?.readable) throw new HttpError(400, 'invalidInput');
      // Another table has other columns: what was chosen for the last one does not carry over.
      if (options.table !== patch.table) delete options.columns;
      options.table = patch.table;
    }
    if (patch.columns !== undefined) {
      const headers = new Set(info.headers ?? []);
      for (const [field, header] of Object.entries(patch.columns)) {
        if (!(IMPORT_COLUMNS as readonly string[]).includes(field)) throw new HttpError(400, 'invalidInput');
        if (header !== '' && !headers.has(header)) throw new HttpError(400, 'invalidInput');
      }
      options.columns = patch.columns;
    }
    if (patch.dateFormat !== undefined) {
      if (!DATE_FORMATS.includes(patch.dateFormat)) throw new HttpError(400, 'invalidInput');
      options.dateFormat = patch.dateFormat;
    }
    if (patch.timeZone !== undefined) {
      if (patch.timeZone !== '' && !isTimeZone(patch.timeZone)) throw new HttpError(400, 'invalidInput');
      if (patch.timeZone === '') delete options.timeZone;
      else options.timeZone = patch.timeZone;
    }
    if (patch.unit !== undefined) {
      if (!TIME_UNITS.includes(patch.unit)) throw new HttpError(400, 'invalidInput');
      options.unit = patch.unit;
    }
    let mapping = job.mapping;
    if (patch.mapping !== undefined) {
      const known = this.accountsOf(job.instanceId);
      for (const to of Object.values(patch.mapping))
        if (!known.has(to)) throw new HttpError(400, 'invalidInput');
      mapping = patch.mapping;
    }
    this.busyCheck();
    this.db
      .update(historyImports)
      .set({ options, mapping, status: 'scanning', error: null, updatedAt: this.now().toISOString() })
      .where(eq(historyImports.id, id))
      .run();
    void this.scan(id, false);
    return this.view(this.job(id));
  }

  /** Writes the plays. Safe to call again after a stop: what was written stays, and the rest follows. */
  start(id: number): ImportView {
    const job = this.job(id);
    if (!['ready', 'paused'].includes(job.status)) throw new HttpError(409, 'notStartable');
    this.busyCheck();
    this.db
      .update(historyImports)
      // The reading that made the preview counted rows too; writing counts its own from the start.
      .set({
        status: 'running',
        error: null,
        ...(job.status === 'ready' ? { cursor: 0 } : {}),
        updatedAt: this.now().toISOString(),
      })
      .where(eq(historyImports.id, id))
      .run();
    void this.write(id);
    return this.view(this.job(id));
  }

  /** Stops writing after the batch in hand; what was written stays and `start` goes on from there. */
  pause(id: number): ImportView {
    const job = this.job(id);
    if (this.active?.id === id) this.active.stop = true;
    else if (job.status !== 'running') throw new HttpError(409, 'notRunning');
    return this.view(this.job(id));
  }

  /** Keeps what a paused import has written and ends it there: the rest of the source is not imported. */
  finish(id: number): ImportView {
    const job = this.job(id);
    if (job.status !== 'paused' || job.added === 0) throw new HttpError(409, 'notFinishable');
    // Nothing reads the source again: its disk is free at once.
    this.removeStaged(id);
    const at = this.now().toISOString();
    this.db
      .update(historyImports)
      .set({ status: 'done', error: null, finishedAt: at, updatedAt: at })
      .where(eq(historyImports.id, id))
      .run();
    this.publish(true);
    return this.view(this.job(id));
  }

  /**
   * Takes out every play this import brought in, and the accounts it introduced that have no other play. A
   * roll-back that was cut off (a restart, an error) is asked for again the same way: what is gone is gone.
   */
  rollback(id: number): ImportView {
    const job = this.job(id);
    if (!['done', 'paused', 'failed', 'ready'].includes(job.status)) throw new HttpError(409, 'notRollable');
    this.busyCheck();
    this.db
      .update(historyImports)
      .set({ status: 'rollingBack', error: null, updatedAt: this.now().toISOString() })
      .where(eq(historyImports.id, id))
      .run();
    void this.undo(id);
    return this.view(this.job(id));
  }

  /** Forgets an import that wrote nothing (or whose plays are already taken out). */
  discard(id: number): void {
    const job = this.job(id);
    if (
      ['scanning', 'running', 'rollingBack'].includes(job.status) ||
      (job.added > 0 && job.status !== 'rolledBack')
    )
      throw new HttpError(409, 'notDiscardable');
    this.removeStaged(id);
    this.db.delete(historyImports).where(eq(historyImports.id, id)).run();
    this.publish(true);
  }

  /** Forgets every import that failed without writing anything. Says how many. */
  discardFailed(): number {
    const rows = this.db
      .select({ id: historyImports.id })
      .from(historyImports)
      .where(and(eq(historyImports.status, 'failed'), eq(historyImports.added, 0)))
      .all();
    for (const r of rows) {
      this.removeStaged(r.id);
      this.db.delete(historyImports).where(eq(historyImports.id, r.id)).run();
    }
    this.publish(true);
    return rows.length;
  }

  /** How many imported plays are older than a number of days: what `removeImportedBefore` would take out. */
  importedOlderThan(days: number): number {
    const cutoff = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    return this.db.get<{ n: number }>(
      sql`select count(*) as n from stream_history where import_id is not null and started_at < ${cutoff}`,
    ).n;
  }

  /**
   * Takes out the imported plays older than a number of days, whichever import brought them. The history's own
   * retention does not touch imported plays (they are the only record of those years), so this is how they go.
   */
  async removeImportedBefore(days: number): Promise<number> {
    this.busyCheck();
    const me = (this.active = { id: 0, stop: false });
    try {
      const cutoff = new Date(this.now().getTime() - days * 86_400_000).toISOString();
      const items = this.db.all<{ r: number }>(
        sql`select distinct item_ref as r from stream_history where import_id is not null and started_at < ${cutoff} and item_ref is not null`,
      );
      let removed = 0;
      while (!me.stop) {
        const gone = this.db.run(
          sql`delete from stream_history where id in (select id from stream_history where import_id is not null and started_at < ${cutoff} limit 2000)`,
        ).changes;
        if (gone === 0) break;
        removed += gone;
        this.publish();
        await tick();
      }
      this.dropItems(items.map((r) => r.r));
      return removed;
    } finally {
      this.active = null;
      this.publish(true);
    }
  }

  /** Stops what is running when Wardarr shuts down, so a batch is not cut in the middle of its transaction. */
  stop(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    if (this.active) this.active.stop = true;
  }

  /**
   * Clears the staging folder of what no import needs: files of an import that no longer exists (a restored
   * backup starts the numbers over), of one that is over, and of one nobody has touched for weeks that wrote
   * nothing (that import is forgotten with its file). Files of the import at work are left alone.
   */
  sweep(): number {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    const jobs = new Map(
      this.db
        .select({
          id: historyImports.id,
          status: historyImports.status,
          added: historyImports.added,
          updatedAt: historyImports.updatedAt,
        })
        .from(historyImports)
        .all()
        .map((j) => [j.id, j]),
    );
    const stale = this.now().getTime() - STALE_MS;
    let removed = 0;
    for (const name of names) {
      const m = STAGED.exec(name);
      if (!m) continue;
      const id = Number(m[1]);
      if (this.active?.id === id) continue;
      const job = jobs.get(id);
      const idle =
        job &&
        ['ready', 'failed', 'setup'].includes(job.status) &&
        job.added === 0 &&
        Date.parse(job.updatedAt) < stale;
      if (job && !idle && !['done', 'rolledBack'].includes(job.status)) continue;
      rmSync(path.join(this.dir, name), { force: true });
      removed++;
      if (idle) this.db.delete(historyImports).where(eq(historyImports.id, id)).run();
    }
    if (removed > 0) this.log.info({ files: removed }, 'history import: staged files cleared');
    return removed;
  }

  // ------------------------------------------------------------------ work

  private busyCheck(): void {
    if (this.active) throw new HttpError(409, 'busy');
  }

  /** The import at work: the one that was claimed when it was made, or this one now. */
  private claim(id: number): { id: number; stop: boolean } {
    if (this.active?.id !== id) this.active = { id, stop: false };
    return this.active;
  }

  /** An import can be read differently while nothing was written and its source is whole on disk. */
  private editable(job: Job): boolean {
    return (
      ['ready', 'failed', 'setup'].includes(job.status) &&
      job.added === 0 &&
      (job.sourceInfo as SourceInfo | null)?.staged === true
    );
  }

  private create(source: Job['source'], instanceId: string, label: string, actor: string): Job {
    this.busyCheck();
    if (this.stagedBytes() + UPLOAD_LIMIT > this.stagingLimit) throw new HttpError(409, 'stagingFull');
    const at = this.now().toISOString();
    const job = this.db
      .insert(historyImports)
      .values({ source, instanceId, label, status: 'scanning', createdAt: at, updatedAt: at, actor })
      .returning()
      .get();
    // Claimed in the same breath as it is made, before anything is awaited. Whatever an earlier import with this
    // number (a restored backup) left on disk is not this one's.
    this.active = { id: job.id, stop: false };
    try {
      this.removeStaged(job.id);
    } catch (error) {
      // A leftover that cannot be removed (no permission, a folder in its place) ends this import, not the server.
      this.db.delete(historyImports).where(eq(historyImports.id, job.id)).run();
      this.active = null;
      throw this.stageError(error);
    }
    return job;
  }

  /** The error of a failed upload as the one the client is told: a full or unwritable disk is said, not thrown. */
  private stageError(error: unknown): unknown {
    if (error instanceof HttpError) return error;
    if (error instanceof Stopped) return new HttpError(503, 'stopped');
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ENOSPC' || code === 'EDQUOT') return new HttpError(507, 'storageFull');
    if (typeof code === 'string' && /^(?:E[A-Z]+|ERR_FS_[A-Z_]+)$/.test(code)) {
      this.log.warn({ err: error }, 'history import: the upload could not be written');
      return new HttpError(500, 'writeFailed');
    }
    return error;
  }

  private markStaged(id: number): void {
    const job = this.job(id);
    this.db
      .update(historyImports)
      .set({ sourceInfo: { ...(job.sourceInfo as SourceInfo | null), staged: true } })
      .where(eq(historyImports.id, id))
      .run();
  }

  /** The preview: one pass over the source, nothing written to the history. For a server it first reads its record into a file. */
  private async scan(id: number, download: boolean): Promise<void> {
    const me = this.claim(id);
    let seen: SeenPlays | null = null;
    try {
      const job = this.job(id);
      if (download) {
        await this.download(job, me);
        this.markStaged(id);
      } else if (!(await this.prepare(job, me))) return;
      this.people.sync();
      const known = this.accountsOf(job.instanceId);
      const resolve = this.resolver(known, this.mappingOf(job));
      const preview = emptyPreview();
      const users = new Map<string, number>();
      const exists = this.exists();
      seen = this.seenPlays();
      let cursor = 0;
      this.db.update(historyImports).set({ cursor: 0 }).where(eq(historyImports.id, id)).run();
      for await (const item of this.items(this.job(id), (h) => this.noteHeaders(id, h))) {
        if (me.stop) throw new Stopped();
        cursor++;
        preview.rows++;
        if ('skip' in item) {
          preview.skipped[item.skip] = (preview.skipped[item.skip] ?? 0) + 1;
          if (preview.skippedExamples.length < SKIP_EXAMPLES)
            preview.skippedExamples.push({ line: item.line, reason: item.skip });
          if (item.skip === 'noTime' && item.raw && preview.timeExamples.length < 3)
            preview.timeExamples.push(item.raw.slice(0, 40));
        } else {
          const p = item.play;
          preview.plays++;
          if (preview.sample.length < SAMPLES)
            preview.sample.push({
              line: item.line,
              raw: (item.raw ?? '').slice(0, 40),
              startedAt: p.startedAt,
              user: p.user,
              title: p.title,
              subtitle: p.subtitle,
            });
          if (!preview.firstAt || p.startedAt < preview.firstAt) preview.firstAt = p.startedAt;
          if (!preview.lastAt || p.startedAt > preview.lastAt) preview.lastAt = p.startedAt;
          for (const c of item.ignored) preview.ignored[c] = (preview.ignored[c] ?? 0) + 1;
          if (p.playedMs) preview.fields.playTime++;
          if (p.device || p.app) preview.fields.device++;
          if (p.delivery) preview.fields.delivery++;
          if (p.library) preview.fields.library++;
          if (!users.has(p.user)) {
            if (users.size >= MAX_USERS) throw new ImportFormatError('tooManyUsers');
          }
          users.set(p.user, (users.get(p.user) ?? 0) + 1);
          // What the write will do: a row the file holds twice (same account, title and start) is written once.
          const account = resolve(p.user).account;
          const first = seen.add(account, p);
          const dup = exists(job.instanceId, account, p, id) || !first;
          if (dup) preview.duplicates++;
          const m = (preview.months[playMonth(p.startedAt)] ??= [0, 0]);
          m[dup ? 1 : 0]++;
        }
        if (cursor % BATCH === 0) {
          this.db.update(historyImports).set({ cursor }).where(eq(historyImports.id, id)).run();
          this.publish();
          await tick();
        }
      }
      preview.users = [...users.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, plays]) => ({ name, plays }));
      const newAccounts = preview.users
        .map((u) => resolve(u.name))
        .filter((t) => t.kind === 'new')
        .map((t) => t.account);
      // Nothing usable in what was read: not "ready". A file waits for the person to say how to read it (most often
      // the dates); a server's record has nothing to change and is said to have failed.
      const usable = preview.plays > 0;
      this.db
        .update(historyImports)
        .set({
          status: usable ? 'ready' : job.source === 'file' ? 'setup' : 'failed',
          cursor,
          total: preview.rows,
          preview: preview as unknown as Record<string, unknown>,
          newAccounts: [...new Set(newAccounts)],
          error: usable ? null : { code: 'noPlays' },
          updatedAt: this.now().toISOString(),
        })
        .where(eq(historyImports.id, id))
        .run();
    } catch (error) {
      // A file with no column for who, what or when waits for the person to say which is which.
      const needsSay = error instanceof ImportFormatError && error.code === 'missingColumns';
      this.fail(id, error, needsSay ? 'setup' : 'failed');
    } finally {
      seen?.close();
      this.active = null;
      this.publish(true);
    }
  }

  /**
   * What an upload is before it can be read as plays: a database file has to say which table, and the rows of that
   * table are copied to a file of their own first. False when the person has to choose before the preview can be made.
   */
  private async prepare(job: Job, me: { stop: boolean }): Promise<boolean> {
    if (job.source !== 'file') return true;
    const file = this.fileOf(job);
    let info = (job.sourceInfo as SourceInfo | null) ?? {};
    if (info.format !== 'sqlite' && !(info.format === undefined && isSqliteFile(file))) return true;
    const stopped = () => me.stop;
    const save = (next: SourceInfo, status?: ImportStatus) => {
      info = next;
      this.db
        .update(historyImports)
        .set({ sourceInfo: next, ...(status ? { status } : {}), updatedAt: this.now().toISOString() })
        .where(eq(historyImports.id, job.id))
        .run();
    };
    try {
      const table = (job.options as ImportOptions).table;
      if (!info.tables) {
        const found = await inspectSqlite(file, stopped);
        save({ ...info, format: 'sqlite', tables: found.tables, tablesMore: found.more });
      }
      if (!table) {
        // The person picks one (a database with a single readable table still asks: it is one click).
        save({ ...info, headers: [] }, 'setup');
        this.db.update(historyImports).set({ error: null }).where(eq(historyImports.id, job.id)).run();
        return false;
      }
      if (info.extracted !== table) {
        const rows = this.rowsOf(job.id);
        rmSync(rows, { force: true });
        // The rows count against the staging cap like the upload next to them: what is left of it is all they get.
        const room = Math.max(0, this.stagingLimit - this.stagedBytes());
        const done = await extractTable(
          file,
          table,
          rows,
          {
            maxRows: MAX_PLAYS,
            maxBytes: Math.min(ROWS_LIMIT, room),
            byteCode: room < ROWS_LIMIT ? 'stagingFull' : 'tooMany',
          },
          stopped,
          (n, total) => {
            this.db
              .update(historyImports)
              .set({ cursor: n, total })
              .where(eq(historyImports.id, job.id))
              .run();
            this.publish();
          },
        );
        save({ ...info, format: 'sqlite', extracted: table, headers: done.columns });
      }
      return true;
    } catch (error) {
      if (error instanceof SqliteError && error.code === 'stopped') throw new Stopped();
      // A table that did not fit leaves nothing of itself behind to take room.
      if (error instanceof SqliteError && ['tooMany', 'stagingFull'].includes(error.code))
        rmSync(this.rowsOf(job.id), { force: true });
      throw error;
    }
  }

  /** Remembers the column names the file uses, so the page can show them and let the person say which is which. */
  private noteHeaders(id: number, found: { format: 'csv' | 'jsonl'; headers: string[] }): void {
    const info = (this.job(id).sourceInfo as SourceInfo | null) ?? {};
    // The columns of a database table are known from its schema; rows that leave a cell empty do not list it.
    const next: SourceInfo =
      info.format === 'sqlite' ? info : { ...info, format: found.format, headers: found.headers };
    this.db.update(historyImports).set({ sourceInfo: next }).where(eq(historyImports.id, id)).run();
  }

  /** Reads a server's record page by page into a file of plays, one JSON object a line. */
  private async download(job: Job, me: { stop: boolean }): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    try {
      await pipeline(
        Readable.from(this.pages(job, me)),
        createWriteStream(this.fileOf(job), { flags: 'w', mode: 0o600 }),
      );
    } catch (error) {
      this.removeStaged(job.id);
      throw this.stageError(error);
    }
  }

  private async *pages(job: Job, me: { stop: boolean }): AsyncGenerator<string> {
    const entry = this.runtime.adapter(job.instanceId);
    const read = entry?.adapter.playHistory;
    if (!entry || !read) throw new HttpError(400, 'noHistory');
    let from: number | null = 0;
    let total: number | null = null;
    let count = 0;
    while (from !== null) {
      if (me.stop) throw new Stopped();
      const page = await entry.gate.run(() => read.call(entry.adapter, from!, PAGE));
      total = page.total ?? total;
      let text = '';
      for (const play of page.plays) {
        if (++count > MAX_PLAYS) throw new ImportFormatError('tooMany');
        text += `${JSON.stringify(play)}\n`;
      }
      yield text;
      from = page.next !== null && page.next > from ? page.next : null;
      this.db.update(historyImports).set({ cursor: count, total }).where(eq(historyImports.id, job.id)).run();
      this.publish();
      // Gentle on the server being asked, and on the event loop.
      await sleep(20);
    }
  }

  /** Writes the plays in batches. Each batch is one transaction that also moves the counters, so a stop at any point is exact. */
  private async write(id: number): Promise<void> {
    const me = this.claim(id);
    try {
      const job = this.job(id);
      const known = this.accountsOf(job.instanceId);
      const resolve = this.resolver(known, this.mappingOf(job));
      const exists = this.exists();
      let { cursor, added, duplicates, skipped } = job;
      let seen = 0;
      let batch: Array<{ play: HistoricPlay; at: number }> = [];
      const flush = () => {
        this.db.transaction((tx) => {
          for (const { play, at } of batch) {
            const account = resolve(play.user).account;
            if (exists(job.instanceId, account, play, id)) {
              duplicates++;
              continue;
            }
            const itemRef = play.itemKey
              ? this.history.itemRef(tx, job.instanceId, {
                  mediaType: play.mediaType,
                  title: play.title,
                  item: {
                    key: play.itemKey,
                    grandparentTitle: play.mediaType === 'episode' ? play.title : undefined,
                    season: play.season ?? undefined,
                    episode: play.episode ?? undefined,
                    year: play.year ?? undefined,
                    imdb: play.imdb ?? undefined,
                    tmdb: play.tmdb ?? undefined,
                    tvdb: play.tvdb ?? undefined,
                    mbid: play.mbid ?? undefined,
                  },
                })
              : null;
            const played = play.playedMs ?? 0;
            const ended = new Date(Date.parse(play.startedAt) + played).toISOString();
            tx.insert(streamHistory)
              .values({
                instanceId: job.instanceId,
                sessionId: `import-${id}-${at}`,
                user: account,
                title: play.title,
                subtitle: play.subtitle,
                mediaType: play.mediaType,
                startedAt: play.startedAt,
                lastSeenAt: ended,
                // An open play is one without an end; an imported play is over.
                endedAt: ended,
                playedMs: played,
                durationMs: play.durationMs,
                progress:
                  play.durationMs && play.playedMs
                    ? Math.min(100, Math.round((play.playedMs / play.durationMs) * 100))
                    : 0,
                transcoding: play.delivery === 'converted',
                client: play.device ?? play.app,
                source: 'import',
                importId: id,
                itemRef,
                playMethod:
                  play.delivery === 'directPlay' || play.delivery === 'directStream' ? play.delivery : null,
                library: play.library,
              })
              .run();
            added++;
          }
          tx.update(historyImports)
            .set({ cursor, added, duplicates, skipped, updatedAt: this.now().toISOString() })
            .where(eq(historyImports.id, id))
            .run();
        });
        batch = [];
      };
      for await (const item of this.items(job)) {
        seen++;
        // Rows before the cursor were handled by an earlier run.
        if (seen <= job.cursor) continue;
        cursor = seen;
        if ('skip' in item) skipped++;
        else batch.push({ play: item.play, at: seen });
        if (batch.length >= BATCH) {
          flush();
          this.publish();
          if (me.stop) throw new Stopped();
          // Below the rate of live capture: the writer lets go of the database between batches.
          await sleep(10);
        }
      }
      cursor = seen;
      flush();
      this.people.sync();
      this.db
        .update(historyImports)
        .set({ status: 'done', finishedAt: this.now().toISOString(), error: null })
        .where(eq(historyImports.id, id))
        .run();
      this.removeStaged(id);
      this.log.info({ import: id, added, duplicates, skipped }, 'history import finished');
    } catch (error) {
      this.fail(id, error, 'paused');
    } finally {
      this.active = null;
      this.publish(true);
    }
  }

  /** Removes the plays of one import in chunks, then what only they brought. */
  private async undo(id: number): Promise<void> {
    const me = this.claim(id);
    try {
      const job = this.job(id);
      // Chunk by chunk, each with the items only its plays used, so a roll-back that is cut off and asked for
      // again leaves nothing behind.
      for (;;) {
        if (me.stop) throw new Stopped();
        const chunk = this.db.all<{ id: number; r: number | null }>(
          sql`select id, item_ref as r from stream_history where import_id = ${id} order by id limit 2000`,
        );
        if (chunk.length === 0) break;
        this.db.run(
          sql`delete from stream_history where import_id = ${id} and id <= ${chunk[chunk.length - 1]!.id}`,
        );
        this.dropItems(chunk.map((c) => c.r));
        this.publish();
        await tick();
      }
      // An account the import introduced goes again when nothing else of it remains and nobody joined it to anyone.
      for (const account of job.newAccounts) {
        const left = this.db.get<{ n: number }>(
          sql`select count(*) as n from stream_history where instance_id = ${job.instanceId} and user = ${account}`,
        ).n;
        if (left > 0) continue;
        const row = this.db
          .select()
          .from(viewerAccounts)
          .where(
            and(
              eq(viewerAccounts.kind, 'media'),
              eq(viewerAccounts.instanceId, job.instanceId),
              eq(viewerAccounts.account, account),
            ),
          )
          .get();
        if (!row) continue;
        const siblings = this.db
          .select({ id: viewerAccounts.id })
          .from(viewerAccounts)
          .where(eq(viewerAccounts.viewerId, row.viewerId))
          .all().length;
        if (siblings > 1) continue;
        this.db.delete(viewerAccounts).where(eq(viewerAccounts.id, row.id)).run();
        this.db.delete(viewers).where(eq(viewers.id, row.viewerId)).run();
      }
      this.db
        .update(historyImports)
        .set({
          status: 'rolledBack',
          finishedAt: this.now().toISOString(),
          updatedAt: this.now().toISOString(),
        })
        .where(eq(historyImports.id, id))
        .run();
      this.removeStaged(id);
      this.log.info({ import: id }, 'history import rolled back');
    } catch (error) {
      this.fail(id, error, 'failed');
    } finally {
      this.active = null;
      this.publish(true);
    }
  }

  // --------------------------------------------------------------- helpers

  /**
   * Which plays of one pass were seen before, by account, title, subtitle and start. Kept in a private temporary
   * database on disk (it goes when it is closed), a short sha-256 prefix a play, so a file of millions of rows costs disk and
   * no memory.
   */
  private seenPlays(): SeenPlays {
    const db = new BetterSqlite('');
    db.pragma('journal_mode = off');
    db.pragma('synchronous = off');
    db.exec('create table seen (k blob primary key) without rowid');
    const insert = db.prepare('insert or ignore into seen (k) values (?)');
    return {
      add: (account, p) =>
        insert.run(
          createHash('sha256')
            .update(`${account}\0${p.title}\0${p.subtitle ?? ''}\0${p.startedAt}`)
            .digest()
            .subarray(0, 16),
        ).changes === 1,
      close: () => db.close(),
    };
  }

  /** A play of the same account and title within the window of this one, or exactly this one from the same import. */
  private exists(): (instanceId: string, account: string, p: HistoricPlay, importId: number) => boolean {
    // One prepared statement for the whole pass: it runs once per play.
    const stmt = (this.db as unknown as { $client: BetterSqlite.Database }).$client.prepare(
      `select 1 from stream_history where user = @user and started_at between @from and @to
         and instance_id = @instance and title = @title and coalesce(subtitle, '') = @subtitle
         and (import_id is null or import_id <> @import or started_at = @at) limit 1`,
    );
    return (instance, user, p, importId) => {
      const at = Date.parse(p.startedAt);
      return (
        stmt.get({
          user,
          from: new Date(at - DUPLICATE_WINDOW_MS).toISOString(),
          to: new Date(at + DUPLICATE_WINDOW_MS).toISOString(),
          instance,
          title: p.title,
          subtitle: p.subtitle ?? '',
          import: importId,
          at: p.startedAt,
        }) !== undefined
      );
    };
  }

  /** The accounts of a server (those with plays) and the person each belongs to. */
  private accountsOf(instanceId: string): Map<string, string | null> {
    const rows = this.db
      .select({ account: viewerAccounts.account, person: viewers.name })
      .from(viewerAccounts)
      .leftJoin(viewers, eq(viewers.id, viewerAccounts.viewerId))
      .where(and(eq(viewerAccounts.kind, 'media'), eq(viewerAccounts.instanceId, instanceId)))
      .all();
    return new Map(rows.map((r) => [r.account, r.person]));
  }

  /**
   * Which account a name goes to: the one the person chose; else the account of that exact name; else the only
   * account that differs from it in case; else a new account of that name. Never a guess between two.
   */
  private resolver(
    known: Map<string, string | null>,
    mapping: Record<string, string>,
  ): (name: string) => Target {
    const lower = new Map<string, string[]>();
    for (const name of known.keys()) {
      const k = name.toLowerCase();
      lower.set(k, [...(lower.get(k) ?? []), name]);
    }
    return (name) => {
      const chosen = Object.hasOwn(mapping, name) ? mapping[name] : undefined;
      if (chosen !== undefined && known.has(chosen))
        return { kind: 'mapped', account: chosen, person: known.get(chosen) ?? null };
      if (known.has(name)) return { kind: 'same', account: name, person: known.get(name) ?? null };
      const alike = lower.get(name.toLowerCase());
      if (alike?.length === 1)
        return { kind: 'caseMatch', account: alike[0]!, person: known.get(alike[0]!) ?? null };
      return { kind: 'new', account: name, person: null };
    };
  }

  /** The plays of the source, in order, from its file. Rows that cannot be read come as skips with their reason. */
  private async *items(
    job: Job,
    onHeader?: (found: { format: 'csv' | 'jsonl'; headers: string[] }) => void,
  ): AsyncGenerator<Item> {
    const database = (job.sourceInfo as SourceInfo | null)?.format === 'sqlite';
    const stream = createReadStream(database ? this.rowsOf(job.id) : this.fileOf(job), {
      highWaterMark: 64 * 1024,
    });
    try {
      if (job.source === 'file') {
        const now = this.now().getTime();
        const options = job.options as ImportOptions;
        const how = { dateFormat: options.dateFormat, timeZone: options.timeZone, unit: options.unit };
        for await (const row of readRows(stream, { columns: options.columns, onHeader })) {
          if ('skip' in row) {
            yield { skip: row.skip, line: row.line };
            continue;
          }
          const raw = row.values.started_at;
          const parsed = toPlay(row.values, now, how);
          if (parsed.ok) yield { play: parsed.play, ignored: parsed.ignored, line: row.line, raw };
          else yield { skip: parsed.reason, line: row.line, raw };
        }
        return;
      }
      let line = 0;
      for await (const text of createInterface({ input: stream, crlfDelay: Infinity })) {
        line++;
        const play = shapeOf(text);
        yield play ? { play, ignored: [], line } : { skip: 'notJson', line };
      }
    } finally {
      stream.destroy();
    }
  }

  private fail(id: number, error: unknown, status: ImportStatus): void {
    if (error instanceof Stopped) {
      // Writing stops where it is and can go on; reading and rolling back stopped by a shutdown are said to be cut off.
      this.db
        .update(historyImports)
        .set(
          status === 'paused'
            ? { status: 'paused', updatedAt: this.now().toISOString() }
            : { status: 'failed', error: { code: 'interrupted' }, updatedAt: this.now().toISOString() },
        )
        .where(eq(historyImports.id, id))
        .run();
      return;
    }
    const code =
      error instanceof ImportFormatError
        ? error.code
        : error instanceof HttpError || error instanceof SqliteError
          ? error.code
          : error instanceof AdapterError
            ? error.kind === 'notFound'
              ? 'noHistory'
              : error.kind === 'unauthorized'
                ? 'unauthorized'
                : error.kind === 'unreachable'
                  ? 'unreachable'
                  : 'serverFailed'
            : 'failed';
    const detail = error instanceof ImportFormatError ? error.detail : undefined;
    if (code === 'failed') this.log.warn({ import: id, err: error }, 'history import failed');
    this.db
      .update(historyImports)
      .set({ status, error: { code, ...(detail ? { detail } : {}) }, updatedAt: this.now().toISOString() })
      .where(eq(historyImports.id, id))
      .run();
  }

  private job(id: number): Job {
    const job = this.db.select().from(historyImports).where(eq(historyImports.id, id)).get();
    if (!job) throw new HttpError(404, 'notFound');
    return job;
  }

  /** Always a name made here from the import's number. */
  private fileOf(job: Pick<Job, 'id' | 'source'>): string {
    return path.join(this.dir, `import-${Math.trunc(job.id)}.${job.source === 'file' ? 'upload' : 'jsonl'}`);
  }

  /** The rows read out of a database table. */
  private rowsOf(id: number): string {
    return path.join(this.dir, `import-${Math.trunc(id)}.rows`);
  }

  /** Every staged file of one import. */
  private removeStaged(id: number): void {
    for (const ext of ['upload', 'upload-wal', 'upload-shm', 'upload-journal', 'jsonl', 'rows'])
      rmSync(path.join(this.dir, `import-${Math.trunc(id)}.${ext}`), { force: true });
  }

  /** What the staged files take on disk, all imports together. */
  private stagedBytes(): number {
    let total = 0;
    try {
      for (const name of readdirSync(this.dir))
        if (STAGED.test(name)) total += statSync(path.join(this.dir, name)).size;
    } catch {
      // No folder yet: nothing staged.
    }
    return total;
  }

  /** The names that went to an account in earlier imports of this server, newest choice last. */
  private remembered(job: Job): Record<string, string> {
    const out: Record<string, string> = {};
    const rows = this.db
      .select({ mapping: historyImports.mapping })
      .from(historyImports)
      .where(and(eq(historyImports.instanceId, job.instanceId), ne(historyImports.id, job.id)))
      .orderBy(desc(historyImports.id))
      .limit(20)
      .all();
    // Newest first, so an older choice does not overwrite a newer one.
    for (const r of rows)
      for (const [from, to] of Object.entries(r.mapping)) if (!Object.hasOwn(out, from)) out[from] = to;
    return out;
  }

  /** The mapping this import is read with: what an earlier import of the server settled, then this one's own. */
  private mappingOf(job: Job): Record<string, string> {
    return { ...this.remembered(job), ...job.mapping };
  }

  /** Removes the items no play refers to any more, out of those given. */
  private dropItems(refs: Array<number | null>): void {
    const ids = [...new Set(refs.filter((r): r is number => r !== null))];
    for (let i = 0; i < ids.length; i += 400) {
      this.db.run(
        sql`delete from stream_items where id in (${sql.join(
          ids.slice(i, i + 400).map((r) => sql`${r}`),
          sql`, `,
        )})
          and not exists (select 1 from stream_history h where h.item_ref = stream_items.id)`,
      );
    }
  }

  /** Progress reaches the page at most twice a second. */
  private publish(force = false): void {
    const t = Date.now();
    if (!force && t - this.lastPublish < 500) return;
    this.lastPublish = t;
    this.bus.publish({ type: 'import.updated', audience: 'admin' });
  }

  private view(j: Job): ImportView {
    return {
      id: j.id,
      source: j.source,
      instanceId: j.instanceId,
      serverName: this.runtime.snapshots().find((s) => s.row.id === j.instanceId)?.row.name ?? null,
      label: j.label,
      status: j.status,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
      finishedAt: j.finishedAt,
      cursor: j.cursor,
      total: j.total,
      added: j.added,
      duplicates: j.duplicates,
      skipped: j.skipped,
      error: j.error,
      preview: (j.preview as Preview | null) ?? null,
      editable: this.editable(j),
    };
  }
}

/** Which plays of a pass were met before; `add` is true for one that is new. */
interface SeenPlays {
  add(account: string, p: HistoricPlay): boolean;
  close(): void;
}

/** A file this service makes in the staging folder. Nothing else in the folder is touched. */
// A database file opened for reading can leave its write-ahead log and shared memory next to it.
const STAGED = /^import-(\d{1,9})\.(?:upload(?:-wal|-shm|-journal)?|jsonl|rows)$/;
const SAMPLES = 5;

const emptyPreview = (): Preview => ({
  rows: 0,
  plays: 0,
  firstAt: null,
  lastAt: null,
  duplicates: 0,
  skipped: {},
  skippedExamples: [],
  ignored: {},
  fields: { playTime: 0, device: 0, delivery: 0, library: 0 },
  months: {},
  users: [],
  sample: [],
  timeExamples: [],
});

/** A line of a staged server record, checked: it is our own file, but a damaged line must not become a play. */
function shapeOf(text: string): HistoricPlay | null {
  try {
    const v = JSON.parse(text) as Partial<HistoricPlay>;
    if (
      typeof v.startedAt === 'string' &&
      Number.isFinite(Date.parse(v.startedAt)) &&
      typeof v.user === 'string' &&
      v.user !== '' &&
      typeof v.title === 'string' &&
      v.title !== '' &&
      typeof v.mediaType === 'string'
    )
      return v as HistoricPlay;
  } catch {
    // Not a play.
  }
  return null;
}
