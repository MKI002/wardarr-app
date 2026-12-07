// The catalog's migrations: a new database gets every column, and a database that stopped at an earlier
// release gets the later ones added without losing a row. The journal's dates must also keep rising, because
// the migrator applies a migration only when it is newer than the last one the database has.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase } from '../src/db/index.js';

const full = migrationsFolder();
const journal = JSON.parse(readFileSync(path.join(full, 'meta/_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; when: number; tag: string }>;
};
const dirs: string[] = [];
const saved = process.env.WARDARR_MIGRATIONS_DIR;
afterEach(() => {
  if (saved === undefined) delete process.env.WARDARR_MIGRATIONS_DIR;
  else process.env.WARDARR_MIGRATIONS_DIR = saved;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The migrations as a release that ended at `lastTag` knew them. */
function releaseUpTo(lastTag: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'wardarr-mig-'));
  dirs.push(dir);
  cpSync(full, path.join(dir, 'm'), { recursive: true });
  const at = journal.entries.findIndex((e) => e.tag === lastTag);
  expect(at).toBeGreaterThan(-1);
  writeFileSync(
    path.join(dir, 'm/meta/_journal.json'),
    JSON.stringify({
      ...JSON.parse(readFileSync(path.join(full, 'meta/_journal.json'), 'utf8')),
      entries: journal.entries.slice(0, at + 1),
    }),
  );
  return path.join(dir, 'm');
}

const columns = (sqlite: ReturnType<typeof openDatabase>['sqlite'], table: string) =>
  (sqlite.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

describe('the journal', () => {
  it('lists the migrations with rising dates and unique numbers', () => {
    const whens = journal.entries.map((e) => e.when);
    expect([...whens].sort((a, b) => a - b)).toEqual(whens);
    expect(new Set(whens).size).toBe(whens.length);
    expect(new Set(journal.entries.map((e) => e.tag.slice(0, 4))).size).toBe(journal.entries.length);
    const catalog = journal.entries.find((e) => e.tag === '0021_catalog')!;
    const genres = journal.entries.find((e) => e.tag === '0024_catalog_genres')!;
    expect(genres.when).toBeGreaterThan(catalog.when);
  });
});

describe('the genres column', () => {
  it('is there in a new database', () => {
    const { sqlite, close } = openDatabase(':memory:');
    expect(columns(sqlite, 'catalog_titles')).toContain('genres');
    close();
  });

  it.each(['0021_catalog', '0022_live_tv_music', '0023_read_api'])(
    'is added to a database that stopped at %s, keeping what it had',
    (tag) => {
      const work = mkdtempSync(path.join(tmpdir(), 'wardarr-db-'));
      dirs.push(work);
      const file = path.join(work, 'wardarr.db');
      process.env.WARDARR_MIGRATIONS_DIR = releaseUpTo(tag);
      const old = openDatabase(file);
      old.sqlite
        .prepare(
          "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
        )
        .run();
      const hadCatalog = columns(old.sqlite, 'catalog_titles').length > 0;
      expect(hadCatalog).toBe(true);
      if (hadCatalog)
        old.sqlite
          .prepare(
            "insert into catalog_titles (instance_id, item_key, kind, title, norm, seen_gen) values ('i1', 'k', 'movie', 'Old', 'old', 1)",
          )
          .run();
      expect(columns(old.sqlite, 'catalog_titles')).not.toContain('genres');
      old.close();

      process.env.WARDARR_MIGRATIONS_DIR = full;
      const now = openDatabase(file);
      expect(columns(now.sqlite, 'catalog_titles')).toContain('genres');
      expect(now.sqlite.prepare('select count(*) as n from instances').get()).toEqual({ n: 1 });
      if (hadCatalog)
        expect(now.sqlite.prepare('select title, genres from catalog_titles').all()).toEqual([
          { title: 'Old', genres: null },
        ]);
      now.close();
    },
  );
});

describe('the standing tables', () => {
  it('are there in a new database, after the signals migration', () => {
    const tags = journal.entries.map((e) => e.tag);
    expect(tags.indexOf('0026_standing')).toBeGreaterThan(tags.indexOf('0025_signals'));
    const { sqlite, close } = openDatabase(':memory:');
    expect(columns(sqlite, 'standing_events')).toContain('ends_at');
    expect(columns(sqlite, 'standing_settings')).toContain('config');
    close();
  });

  it.each(['0024_catalog_genres', '0025_signals'])(
    'are added to a database that stopped at %s, keeping what it had',
    (tag) => {
      const work = mkdtempSync(path.join(tmpdir(), 'wardarr-db-'));
      dirs.push(work);
      const file = path.join(work, 'wardarr.db');
      process.env.WARDARR_MIGRATIONS_DIR = releaseUpTo(tag);
      const old = openDatabase(file);
      old.sqlite
        .prepare(
          "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
        )
        .run();
      old.sqlite
        .prepare("insert into viewers (name, created_at) values ('Ada', '2026-01-01T00:00:00Z')")
        .run();
      expect(columns(old.sqlite, 'standing_events')).toEqual([]);
      old.close();

      process.env.WARDARR_MIGRATIONS_DIR = full;
      const now = openDatabase(file);
      expect(columns(now.sqlite, 'standing_events')).toContain('withdrawn_at');
      expect(now.sqlite.prepare('select count(*) as n from instances').get()).toEqual({ n: 1 });
      expect(now.sqlite.prepare('select name from viewers').all()).toEqual([{ name: 'Ada' }]);
      now.close();
    },
  );
});

describe('the automations tables', () => {
  it('are there in a new database, after the standing migration', () => {
    const tags = journal.entries.map((e) => e.tag);
    expect(tags.indexOf('0027_automations')).toBeGreaterThan(tags.indexOf('0026_standing'));
    const { sqlite, close } = openDatabase(':memory:');
    expect(columns(sqlite, 'automation_rules')).toEqual(
      expect.arrayContaining(['hash', 'previewed_hash', 'previewed_at', 'previewed_days']),
    );
    expect(columns(sqlite, 'automation_runs')).toContain('ended');
    expect(columns(sqlite, 'automation_settings')).toContain('config');
    close();
  });

  it.each(['0025_signals', '0026_standing'])(
    'are added to a database that stopped at %s, keeping what it had',
    (tag) => {
      const work = mkdtempSync(path.join(tmpdir(), 'wardarr-db-'));
      dirs.push(work);
      const file = path.join(work, 'wardarr.db');
      process.env.WARDARR_MIGRATIONS_DIR = releaseUpTo(tag);
      const old = openDatabase(file);
      old.sqlite
        .prepare(
          "insert into instances (id, adapter, name, base_url) values ('i1', 'jellyfin', 'J', 'http://x.test')",
        )
        .run();
      old.sqlite
        .prepare("insert into viewers (name, created_at) values ('Ada', '2026-01-01T00:00:00Z')")
        .run();
      old.sqlite
        .prepare(
          "insert into signals (rule, viewer_id, key, first_at, last_at, confidence, evidence, detected_at, updated_at) values ('deviceChurn', 1, 'k', '2026-01-01', '2026-01-01', 'low', '{}', '2026-01-01', '2026-01-01')",
        )
        .run();
      expect(columns(old.sqlite, 'automation_rules')).toEqual([]);
      old.close();

      process.env.WARDARR_MIGRATIONS_DIR = full;
      const now = openDatabase(file);
      expect(now.sqlite.prepare('select count(*) as n from instances').get()).toEqual({ n: 1 });
      expect(now.sqlite.prepare('select name from viewers').all()).toEqual([{ name: 'Ada' }]);
      expect(now.sqlite.prepare('select count(*) as n from signals').get()).toEqual({ n: 1 });
      // A rule can be written with only what it must say: it starts watching, with the default limits.
      now.sqlite
        .prepare(
          "insert into automation_rules (name, trigger, conditions, actions, hash, created_at, updated_at) values ('R', 'signalRaised', '{}', '[]', 'h', '2026-01-01', '2026-01-01')",
        )
        .run();
      expect(
        now.sqlite
          .prepare('select mode, cooldown_min, max_per_day, previewed_days from automation_rules')
          .all(),
      ).toEqual([{ mode: 'watch', cooldown_min: 60, max_per_day: 10, previewed_days: null }]);
      now.close();
    },
  );
});

describe('the history import tables', () => {
  it('are there in a new database, with the partial index', () => {
    const { sqlite, close } = openDatabase(':memory:');
    expect(columns(sqlite, 'history_imports')).toEqual(
      expect.arrayContaining(['options', 'source_info', 'mapping', 'cursor']),
    );
    expect(columns(sqlite, 'stream_history')).toContain('import_id');
    const index = sqlite
      .prepare("select sql from sqlite_master where type = 'index' and name = 'stream_history_import'")
      .get() as { sql: string };
    expect(index.sql).toContain('import_id is not null');
    close();
  });

  it('come after the violations log in the journal', () => {
    const tags = journal.entries.map((e) => e.tag);
    const mine = journal.entries.find((e) => e.tag === '0029_history_import')!;
    const before = journal.entries.find((e) => e.tag === '0028_violations')!;
    expect(mine.when).toBeGreaterThan(before.when);
    expect(mine.idx).toBe(before.idx + 1);
    expect(tags.indexOf('0029_history_import')).toBeGreaterThan(tags.indexOf('0028_violations'));
  });

  it.each([
    '0022_live_tv_music',
    '0023_read_api',
    '0024_catalog_genres',
    '0025_signals',
    '0026_standing',
    '0027_automations',
    '0028_violations',
  ])('are added to a database that stopped at %s, keeping what it had', (tag) => {
    const work = mkdtempSync(path.join(tmpdir(), 'wardarr-db-'));
    dirs.push(work);
    const file = path.join(work, 'wardarr.db');
    process.env.WARDARR_MIGRATIONS_DIR = releaseUpTo(tag);
    const old = openDatabase(file);
    expect(columns(old.sqlite, 'stream_history')).not.toContain('import_id');
    old.sqlite
      .prepare(
        "insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at) values ('i1', 's1', 'mira', 'Old', 'movie', '2025-01-01T20:00:00Z', '2025-01-01T21:00:00Z')",
      )
      .run();
    old.sqlite.prepare("insert into viewers (name, created_at) values ('Ada', '2026-01-01T00:00:00Z')").run();
    old.close();

    process.env.WARDARR_MIGRATIONS_DIR = full;
    const now = openDatabase(file);
    expect(columns(now.sqlite, 'stream_history')).toContain('import_id');
    expect(columns(now.sqlite, 'history_imports')).toContain('source_info');
    expect(now.sqlite.prepare('select title, source, import_id from stream_history').all()).toEqual([
      { title: 'Old', source: 'live', import_id: null },
    ]);
    expect(now.sqlite.prepare('select name from viewers').all()).toEqual([{ name: 'Ada' }]);
    now.close();
  });
});
