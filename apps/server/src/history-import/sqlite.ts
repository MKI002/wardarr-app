// Reading a database file an admin uploaded, as a source of plays. The file is untrusted, so:
// - it is read in a worker thread that is stopped when it takes too long or says nothing for too long, so a
//   hostile file can slow neither the server nor the event loop;
// - it is opened read-only (the file must exist; nothing is created), with the schema untrusted and queries
//   limited to reading, no extension is loaded and nothing is attached;
// - the only SQL is a fixed text with table and column names from the file's own schema, quoted as identifiers,
//   and values passed as parameters; no text the admin typed ever reaches a query (a table is chosen by name from
//   the list the file itself gave, and checked against that list again);
// - only real tables are read (no view, virtual table or trigger, which could run code of their own), in pages of
//   a few hundred rows by row number, so every statement is short and memory is a page.
// What is read goes to a file of plays as JSON Lines (column name to text), which the normal import path reads.
import { closeSync, openSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';

/** Tables listed, columns kept per table, and the longest text kept from a cell. */
export const MAX_TABLES = 200;
export const MAX_TABLE_COLUMNS = 64;
const CELL = 400;
const PAGE_ROWS = 500;

export interface SqliteTable {
  name: string;
  rows: number;
  columns: string[];
  /** False for a table that cannot be read in pages (no row number, or a column that hides it). */
  readable: boolean;
}

export class SqliteError extends Error {
  constructor(
    readonly code:
      'notDatabase' | 'noTable' | 'unsupportedTable' | 'tooMany' | 'stagingFull' | 'unreadable' | 'stopped',
  ) {
    super(code);
  }
}

/** The first bytes of a SQLite database file. */
export function isSqliteFile(file: string): boolean {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    return head.toString('latin1') === 'SQLite format 3\u0000';
  } finally {
    closeSync(fd);
  }
}

// The worker's code. It is text so that it works the same from source, tests and the bundle.
const WORKER = String.raw`
const { parentPort, workerData: w } = require('node:worker_threads');
const fs = require('node:fs');
const Database = require(w.module);
const q = (n) => '"' + String(n).replace(/"/g, '""') + '"';
const fail = (code) => { parentPort.postMessage({ type: 'error', code }); };
const hidden = /^(rowid|oid|_rowid_)$/i;
let db;
try {
  db = new Database(w.file, { readonly: true, fileMustExist: true });
  try { db.pragma('trusted_schema = OFF'); } catch {}
  try { db.pragma('query_only = ON'); } catch {}
  const only = "type = 'table' and name not like 'sqlite!_%' escape '!' and coalesce(sql, '') not like 'CREATE VIRTUAL%'";
  const real = db.prepare('select name, sql from sqlite_master where ' + only + ' order by name limit ?');
  const one = db.prepare('select name, sql from sqlite_master where ' + only + ' and name = ?');
  const columnsOf = db.prepare('select name from pragma_table_info(?)');
  const describe = (t) => {
    const columns = columnsOf.all(t.name).map((c) => String(c.name));
    return { columns, readable: !/without\s+rowid/i.test(t.sql || '') && !columns.some((c) => hidden.test(c)) && columns.length > 0 };
  };
  if (w.mode === 'inspect') {
    const all = real.all(w.maxTables + 1);
    const tables = all.slice(0, w.maxTables).map((t) => {
      const d = describe(t);
      let rows = 0;
      try { rows = db.prepare('select count(*) as n from ' + q(t.name)).get().n; } catch {}
      return { name: String(t.name).slice(0, 100), rows, columns: d.columns.slice(0, w.maxColumns).map((c) => c.slice(0, 100)), readable: d.readable };
    });
    parentPort.postMessage({ type: 'tables', tables, more: all.length > w.maxTables });
  } else {
    const t = one.get(w.table);
    if (!t) { fail('noTable'); }
    else {
      const d = describe(t);
      if (!d.readable) { fail('unsupportedTable'); }
      else {
        const cols = d.columns.slice(0, w.maxColumns);
        parentPort.postMessage({ type: 'total', n: db.prepare('select count(*) as n from ' + q(t.name)).get().n });
        const page = db.prepare('select rowid, ' + cols.map(q).join(', ') + ' from ' + q(t.name) + ' where rowid > ? order by rowid limit ' + w.page).raw(true);
        const fd = fs.openSync(w.out, 'w', 0o600);
        let rows = 0, bytes = 0, last = Number.MIN_SAFE_INTEGER, buf = [], size = 0, stop = false;
        const flush = () => { if (buf.length) { fs.writeSync(fd, buf.join('')); buf = []; size = 0; } };
        try {
          while (!stop) {
            const got = page.all(last);
            if (!got.length) break;
            for (const r of got) {
              const o = {};
              for (let i = 0; i < cols.length; i++) {
                const v = r[i + 1];
                if (typeof v === 'string') o[cols[i]] = v.slice(0, w.cell);
                else if (typeof v === 'number' || typeof v === 'bigint') o[cols[i]] = String(v);
              }
              const line = JSON.stringify(o) + '\n';
              const n = Buffer.byteLength(line); rows++; bytes += n; size += n;
              if (rows > w.maxRows) { fail('tooMany'); stop = true; break; }
              if (bytes > w.maxBytes) { fail(w.byteCode); stop = true; break; }
              buf.push(line);
              if (size > 1 << 20) flush();
            }
            if (stop) break;
            const next = got[got.length - 1][0];
            if (typeof next !== 'number' || next <= last) { fail('unreadable'); stop = true; }
            last = next;
            parentPort.postMessage({ type: 'progress', rows });
          }
          flush();
        } finally { fs.closeSync(fd); }
        if (!stop) parentPort.postMessage({ type: 'done', rows, columns: cols });
      }
    }
  }
} catch (e) {
  fail(e && (e.code === 'SQLITE_NOTADB' || e.code === 'SQLITE_CORRUPT') ? 'notDatabase' : 'unreadable');
} finally {
  try { db && db.close(); } catch {}
}
`;

type Message =
  | { type: 'tables'; tables: SqliteTable[]; more: boolean }
  | { type: 'total'; n: number }
  | { type: 'progress'; rows: number }
  | { type: 'done'; rows: number; columns: string[] }
  | { type: 'error'; code: SqliteError['code'] };

interface Run {
  /** Longest the whole job may take, and longest it may be silent. */
  totalMs: number;
  silentMs: number;
  stopped: () => boolean;
  onMessage?: (m: Message) => void;
}

const require_ = createRequire(import.meta.url);

async function run(data: Record<string, unknown>, how: Run): Promise<Message> {
  const worker = new Worker(WORKER, {
    eval: true,
    workerData: { module: require_.resolve('better-sqlite3'), page: PAGE_ROWS, cell: CELL, ...data },
    resourceLimits: { maxOldGenerationSizeMb: 192 },
    stdout: false,
    stderr: false,
  });
  let last: Message | null = null;
  let heard = Date.now();
  const started = Date.now();
  worker.on('message', (m: Message) => {
    heard = Date.now();
    how.onMessage?.(m);
    if (m.type === 'tables' || m.type === 'done' || m.type === 'error') last = m;
  });
  const watch = setInterval(() => {
    const now = Date.now();
    if (how.stopped() || now - started > how.totalMs || now - heard > how.silentMs) void worker.terminate();
  }, 250);
  try {
    await new Promise<void>((done) => {
      worker.once('exit', () => done());
      worker.once('error', () => done());
    });
  } finally {
    clearInterval(watch);
    void worker.terminate();
  }
  if (how.stopped()) throw new SqliteError('stopped');
  const result = last as Message | null;
  if (!result) throw new SqliteError('unreadable');
  if (result.type === 'error') throw new SqliteError(result.code);
  return result;
}

/** The tables of the file with their row counts and column names. */
export async function inspectSqlite(
  file: string,
  stopped: () => boolean,
): Promise<{ tables: SqliteTable[]; more: boolean }> {
  const m = await run(
    { mode: 'inspect', file, maxTables: MAX_TABLES, maxColumns: MAX_TABLE_COLUMNS },
    { totalMs: 60_000, silentMs: 60_000, stopped },
  );
  if (m.type !== 'tables') throw new SqliteError('unreadable');
  return { tables: m.tables, more: m.more };
}

/** Writes the rows of one table to `out` as JSON Lines and says how many. */
export async function extractTable(
  file: string,
  table: string,
  out: string,
  limits: { maxRows: number; maxBytes: number; byteCode: 'tooMany' | 'stagingFull' },
  stopped: () => boolean,
  progress: (rows: number, total: number | null) => void,
): Promise<{ rows: number; columns: string[] }> {
  let total: number | null = null;
  const m = await run(
    { mode: 'extract', file, table, out, maxColumns: MAX_TABLE_COLUMNS, ...limits },
    {
      totalMs: 30 * 60_000,
      silentMs: 120_000,
      stopped,
      onMessage: (x) => {
        if (x.type === 'total') total = x.n;
        else if (x.type === 'progress') progress(x.rows, total);
      },
    },
  );
  if (m.type !== 'done') throw new SqliteError('unreadable');
  return { rows: m.rows, columns: m.columns };
}
