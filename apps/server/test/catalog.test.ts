// The catalog: titles from the library count, the same title matched across
// servers, and the three reports (duplicates, stale, never finished). Time is
// moved by hand; plays are written straight into the history table so each case
// states exactly what happened.
import { AdapterError, defineAdapter, type CatalogEntry } from '@wardarr/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CatalogService, MAX_PAGE, type RunwayDisk } from '../src/catalog/service.js';
import { openDatabase } from '../src/db/index.js';
import { StreamHistoryService } from '../src/streams/history.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const GB = 1024 ** 3;

interface Srv {
  id: string;
  name: string;
  /** When Wardarr first read the server's libraries (the start of what it can vouch for). */
  createdAt: string;
  enabled?: boolean;
}

function setup(servers: Srv[] = [{ id: 'a', name: 'Alpha', createdAt: ago(400) }]) {
  const { db, sqlite } = openDatabase(':memory:');
  const reloads: Array<() => void> = [];
  const runtime = {
    onPolled() {},
    onReload: (l: () => void) => reloads.push(l),
    snapshots: () =>
      servers.map((s) => ({
        row: { id: s.id, name: s.name, enabled: s.enabled ?? true, createdAt: s.createdAt },
        def: { id: 'jellyfin', name: 'Jellyfin', capabilities: ['library'] },
      })),
  } as never;
  const history = new StreamHistoryService(db, runtime, () => new Date(NOW));
  const catalog = new CatalogService(db, runtime, history, { publish() {} } as never, () => new Date(NOW));
  const begun = new Set<string>();
  /** When each opened count is dated: the first one of a server is the day Wardarr first read it (`createdAt`). */
  const dated = new Map<string, string>();
  /** Opens a count. */
  const open = (instance: string) => {
    const first = !begun.has(instance);
    begun.add(instance);
    const gen = catalog.begin(instance);
    dated.set(`${instance}:${gen}`, first ? servers.find((s) => s.id === instance)!.createdAt : ago(0));
    return gen;
  };
  /** Ends an opened count at its date. */
  const finish = (instance: string, gen: number, outcome: { failed?: boolean; truncated?: boolean } = {}) =>
    catalog.finish(instance, gen, outcome, dated.get(`${instance}:${gen}`) ?? ago(0));
  /** Takes in a complete count of one server (or one that ended the way `outcome` says). */
  const count = async (
    instance: string,
    titles: CatalogEntry[],
    outcome: { failed?: boolean; truncated?: boolean } = {},
  ) => {
    const gen = open(instance);
    catalog.add(instance, gen, titles);
    return finish(instance, gen, outcome);
  };
  const play = (o: {
    instance?: string;
    key?: string;
    title: string;
    type?: 'movie' | 'episode';
    user?: string;
    daysAgo?: number;
    playedMin?: number;
    progress?: number;
    ended?: boolean;
    source?: string;
  }) => {
    const instance = o.instance ?? 'a';
    let ref: number | null = null;
    if (o.key) {
      sqlite
        .prepare(
          'insert or ignore into stream_items (instance_id, item_key, media_type, title) values (?, ?, ?, ?)',
        )
        .run(instance, o.key, o.type ?? 'movie', o.title);
      ref = (
        sqlite
          .prepare('select id from stream_items where instance_id = ? and item_key = ?')
          .get(instance, o.key) as {
          id: number;
        }
      ).id;
    }
    const at = ago(o.daysAgo ?? 1);
    sqlite
      .prepare(
        `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
           ended_at, played_ms, progress, item_ref, source) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        instance,
        `s${Math.random()}`,
        o.user ?? 'Example Viewer',
        o.title,
        o.type ?? 'movie',
        at,
        at,
        o.ended === false ? null : at,
        (o.playedMin ?? 60) * 60_000,
        o.progress ?? 100,
        ref,
        o.source ?? 'live',
      );
  };
  return {
    db,
    sqlite,
    history,
    catalog,
    count,
    open,
    finish,
    play,
    reload: () => reloads.forEach((l) => l()),
  };
}

const film = (
  key: string,
  title: string,
  year: number | undefined,
  over: Partial<CatalogEntry> = {},
): CatalogEntry => ({
  key,
  kind: 'movie',
  title,
  year,
  files: 1,
  sizeBytes: 10 * GB,
  extraBytes: 0,
  resolution: '1080p',
  videoCodec: 'hevc',
  library: 'Films',
  addedAt: ago(700),
  ...over,
});
const series = (key: string, title: string, year: number | undefined, over: Partial<CatalogEntry> = {}) =>
  film(key, title, year, { kind: 'show', seasons: 2, episodes: 20, files: 20, sizeBytes: 80 * GB, ...over });

const list = (c: CatalogService, over: Partial<Parameters<CatalogService['titles']>[0]> = {}) =>
  c.titles({ days: 180, sort: 'title', dir: 'asc', offset: 0, limit: 50, ...over });

describe('filling the catalog', () => {
  it('keeps one row per title and server, updates it on the next count and drops what the server no longer has', async () => {
    const { catalog, count } = setup();
    await count('a', [film('1', 'Example Film', 2001), film('2', 'Other Film', 2002)]);
    expect(list(catalog).total).toBe(2);
    await count('a', [film('1', 'Example Film', 2001, { sizeBytes: 12 * GB })]);
    const { titles, total } = list(catalog);
    expect(total).toBe(1);
    expect(titles[0]!.sizeBytes).toBe(12 * GB);
  });

  it('keeps what it had when a count fails half way (nothing is finished)', async () => {
    const { catalog, count, open } = setup();
    await count('a', [film('1', 'Example Film', 2001), film('2', 'Other Film', 2002)]);
    // A count that adds a batch but never finishes leaves the old titles.
    catalog.add('a', open('a'), [film('1', 'Example Film', 2001)]);
    expect(list(catalog).total).toBe(2);
  });

  it('skips titles without a key or a name, and keeps a size it was not told as unknown, not zero', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('', 'No key', 2000),
      film('9', '   ', 2000),
      film('3', 'Unsized', 2003, { sizeBytes: null }),
    ]);
    const { titles } = list(catalog);
    expect(titles.map((t) => t.title)).toEqual(['Unsized']);
    expect(titles[0]!.sizeBytes).toBeNull();
  });

  it('hides titles of a server that is switched off, and forgets a server that was removed', async () => {
    const servers: Srv[] = [
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ];
    const { catalog, count } = setup(servers);
    await count('a', [film('1', 'Example Film', 2001)]);
    await count('b', [film('1', 'Example Film', 2001)]);
    servers[1]!.enabled = false;
    expect(list(catalog).total).toBe(1);
    servers.pop();
    catalog.prune();
    servers.push({ id: 'b', name: 'Beta', createdAt: ago(400) });
    expect(list(catalog).total).toBe(1);
  });
});

describe('duplicates', () => {
  it('finds the same film on two servers by id and says what the smaller copy costs', async () => {
    const { catalog, count } = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ]);
    await count('a', [film('1', 'Example Film', 2001, { tmdb: '55', resolution: '4K', sizeBytes: 40 * GB })]);
    await count('b', [film('9', 'Beispielfilm', 2002, { tmdb: '55', sizeBytes: 9 * GB })]);
    const { groups, total } = catalog.duplicates({ offset: 0, limit: 10 });
    expect(total).toBe(1);
    const g = groups[0]!;
    expect(g.basis).toBe('id');
    expect(g.servers).toBe(2);
    // The Beta copy may be the very files Alpha shows: it is named, but it is not what "frees" counts.
    expect(g.redundantBytes).toBe(0);
    expect(g.elsewhereBytes).toBe(9 * GB);
    expect(g.exact).toBe(true);
    expect(g.copies.filter((c) => c.keep).map((c) => c.serverName)).toEqual(['Alpha']);
  });

  it('never merges the same name with a different year, nor a film with a series', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('1', 'Example Film', 1998),
      film('2', 'Example Film', 2019),
      series('3', 'Example Film', 1998),
      film('4', 'Nameless', undefined),
      film('5', 'Nameless', undefined),
    ]);
    expect(catalog.duplicates({ offset: 0, limit: 10 }).total).toBe(0);
    expect(catalog.overview().servers[0]!.unmatchable).toBe(2);
  });

  it('falls back to name and year, and marks it as less sure than an id', async () => {
    const { catalog, count } = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ]);
    await count('a', [film('1', 'The Example Film', 2001)]);
    await count('b', [film('7', 'Example Film', 2001)]);
    const g = catalog.duplicates({ offset: 0, limit: 10 }).groups[0]!;
    expect(g.basis).toBe('name');
    expect(catalog.overview().duplicates!.byName.groups).toBe(1);
    expect(catalog.overview().duplicates!.byId.groups).toBe(0);
  });

  it('counts a film held in two qualities on one server as a duplicate of its own', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('1', 'Example Film', 2001, { files: 2, sizeBytes: 50 * GB, extraBytes: 10 * GB, tmdb: '5' }),
    ]);
    const g = catalog.duplicates({ offset: 0, limit: 10 }).groups[0]!;
    expect(g.servers).toBe(1);
    expect(g.copyCount).toBe(2);
    expect(g.redundantBytes).toBe(10 * GB);
    // A film kept in two versions is deliberate: it is not in the certain duplicates.
    expect(g.basis).toBe('versions');
    const d = catalog.overview().duplicates!;
    expect(d.sameServer).toBe(1);
    expect(d.byId.groups).toBe(0);
    expect(d.versions).toMatchObject({ groups: 1, bytes: 10 * GB });
  });

  it('says "at least" when one copy has no size', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('1', 'Example Film', 2001, { tmdb: '5' }),
      film('2', 'Copy', 2001, { tmdb: '5', sizeBytes: null }),
    ]);
    const g = catalog.duplicates({ offset: 0, limit: 10 }).groups[0]!;
    expect(g.exact).toBe(false);
  });

  it('gives a series on two servers to the most complete one, and ranks by what is freed', async () => {
    const { catalog, count } = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ]);
    await count('a', [
      series('1', 'Example Show', 2010, { tvdb: '1', episodes: 6, sizeBytes: 20 * GB, resolution: '4K' }),
      film('3', 'Small Film', 2000, { tvdb: '8', sizeBytes: 1 * GB }),
    ]);
    await count('b', [
      series('2', 'Example Show', 2010, { tvdb: '1', episodes: 24, sizeBytes: 90 * GB }),
      film('4', 'Small Film', 2000, { tvdb: '8', sizeBytes: 1 * GB }),
    ]);
    const { groups } = catalog.duplicates({ offset: 0, limit: 10 });
    expect(groups.map((g) => g.title)).toEqual(['Example Show', 'Small Film']);
    expect(groups[0]!.copies.find((c) => c.keep)!.serverName).toBe('Beta');
    // On two servers, so what the smaller copy takes is "elsewhere", not freed.
    expect(groups[0]!.redundantBytes).toBe(0);
    expect(groups[0]!.elsewhereBytes).toBe(20 * GB);
  });
});

describe('stale content', () => {
  it('says what it cannot say when Wardarr has watched the server for only 41 days', async () => {
    const { catalog, count, play } = setup([{ id: 'a', name: 'Alpha', createdAt: ago(41) }]);
    await count('a', [film('1', 'Never Played', 2001), film('2', 'Played', 2002)]);
    play({ key: '2', title: 'Played', daysAgo: 5 });
    await catalog.rollup();
    const r = catalog.stale({ days: 90, offset: 0, limit: 10 });
    expect(r.titles).toEqual([]);
    expect(r.total).toBe(0);
    expect(r.notes).toMatchObject([{ name: 'Alpha', reason: 'coverage', observedDays: 41 }]);
    // Everything that is not a play is "cannot say yet", not "unwatched".
    const o = catalog.overview();
    expect(o.stale['90']!.sure.titles).toBe(0);
    expect(o.stale['90']!.unknown.titles).toBe(1);
    expect(o.stale['90']!.recent.titles).toBe(1);
  });

  it('lists unplayed titles the largest first once the server was watched long enough, with how sure it is', async () => {
    const { catalog, count, play } = setup();
    await count('a', [
      film('1', 'Small Unplayed', 2001, { sizeBytes: 2 * GB }),
      film('2', 'Big Unplayed', 2002, { sizeBytes: 30 * GB }),
      film('3', 'Played Lately', 2003, { sizeBytes: 50 * GB }),
      film('4', 'Played Long Ago', 2004, { sizeBytes: 5 * GB }),
      film('5', 'Brand New', 2005, { sizeBytes: 60 * GB, addedAt: ago(10) }),
      film('6', 'No Date', 2006, { sizeBytes: 3 * GB, addedAt: undefined }),
    ]);
    play({ key: '3', title: 'Played Lately', daysAgo: 20 });
    play({ key: '4', title: 'Played Long Ago', daysAgo: 300 });
    // Plenty of plays on other titles, so the server's plays are known to match.
    for (let i = 0; i < 10; i++) play({ key: '3', title: 'Played Lately', daysAgo: 20 + i });
    await catalog.rollup();
    const r = catalog.stale({ days: 180, offset: 0, limit: 10 });
    expect(r.notes).toEqual([]);
    expect(r.titles.map((t) => t.title)).toEqual([
      'Big Unplayed',
      'Played Long Ago',
      'No Date',
      'Small Unplayed',
    ]);
    const sure = Object.fromEntries(r.titles.map((t) => [t.title, t.idleSure]));
    expect(sure['Big Unplayed']).toBe(true);
    expect(sure['No Date']).toBe(false);
    expect(r.titles.find((t) => t.title === 'Played Long Ago')!.lastPlayedAt).toBe(ago(300));
    const o = catalog.overview().stale['180']!;
    expect(o.tooNew.titles).toBe(1);
    expect(o.recent.titles).toBe(1);
    expect(o.sure.titles).toBe(3);
    expect(o.likely.titles).toBe(1);
  });

  it('does not call everything unwatched on a server with no recorded plays at all', async () => {
    const { catalog, count } = setup();
    await count('a', [film('1', 'One', 2001), film('2', 'Two', 2002)]);
    await catalog.rollup();
    const r = catalog.stale({ days: 90, offset: 0, limit: 10 });
    expect(r.total).toBe(0);
    expect(r.notes[0]!.reason).toBe('noPlays');
  });

  it('does not judge a server whose plays it could hardly attach to titles', async () => {
    const { catalog, count, play } = setup();
    await count('a', [film('1', 'One', 2001), film('2', 'Two', 2002)]);
    // Ten plays of titles the library does not know under that name.
    for (let i = 0; i < 10; i++) play({ title: `Renamed ${i}`, key: `x${i}`, daysAgo: 3 });
    await catalog.rollup();
    const r = catalog.stale({ days: 90, offset: 0, limit: 10 });
    expect(r.total).toBe(0);
    expect(r.notes[0]).toMatchObject({ reason: 'unmatched', matchRate: 0 });
  });

  it('finds the plays of a series by its name, and leaves two series of one name unjudged', async () => {
    const { catalog, count, play } = setup();
    await count('a', [
      series('s1', 'Example Show', 2010),
      series('s2', 'Same Name', 1990),
      series('s3', 'Same Name', 2020),
      film('f1', 'Film', 2001),
    ]);
    play({ key: 'e1', type: 'episode', title: 'example show', daysAgo: 4 });
    play({ key: 'e2', type: 'episode', title: 'Same Name', daysAgo: 4 });
    play({ key: 'f1', title: 'Film', daysAgo: 4 });
    await catalog.rollup();
    const { titles } = catalog.stale({ days: 90, offset: 0, limit: 10 });
    // The first series was played; the two of one name cannot be told apart, so neither is called unplayed.
    expect(titles.map((t) => t.title)).toEqual([]);
    expect(catalog.overview().stale['90']!.unknown.titles).toBe(2);
  });

  it('keeps a title unjudged when only an imported play, older than the retention, is there', async () => {
    const { catalog, count, play } = setup([{ id: 'a', name: 'Alpha', createdAt: ago(30) }]);
    await count('a', [film('1', 'One', 2001), film('2', 'Two', 2002)]);
    play({ key: '1', title: 'One', daysAgo: 800, source: 'import' });
    // The match rate is measured over the last year: one recent play that finds its title is what lets the server speak.
    play({ key: '2', title: 'Two', daysAgo: 5 });
    await catalog.rollup();
    // The imported play reaches back 800 days: the server is covered, and the title was played long ago.
    const r = catalog.stale({ days: 365, offset: 0, limit: 10 });
    expect(r.titles.map((t) => t.title)).toEqual(['One']);
  });
});

describe('titles nobody finished', () => {
  it('lists a title that was started and left by several people and finished by none, with counts and no names', async () => {
    const { catalog, count, play } = setup();
    await count('a', [
      film('1', 'Left Alone', 2001),
      film('2', 'Loved', 2002),
      film('3', 'Mixed', 2003),
      film('4', 'Glanced', 2004),
    ]);
    for (const [user, progress] of [
      ['Ann', 30],
      ['Ben', 55],
      ['Cy', 40],
    ] as const)
      play({ key: '1', title: 'Left Alone', user, progress, playedMin: 30 });
    play({ key: '2', title: 'Loved', user: 'Ann', progress: 100 });
    play({ key: '2', title: 'Loved', user: 'Ben', progress: 20, playedMin: 20 });
    // One viewer left it, another got through it.
    play({ key: '3', title: 'Mixed', user: 'Ann', progress: 40, playedMin: 20 });
    play({ key: '3', title: 'Mixed', user: 'Ben', progress: 96 });
    // A glance of a few seconds, a play that is still running and an imported one are not "left".
    play({ key: '4', title: 'Glanced', user: 'Ann', progress: 2, playedMin: 0.5 });
    play({ key: '4', title: 'Glanced', user: 'Ben', progress: 10, playedMin: 30, ended: false });
    play({ key: '4', title: 'Glanced', user: 'Cy', progress: 0, source: 'import' });
    await catalog.rollup();
    const r = catalog.unfinished({ offset: 0, limit: 10 });
    expect(r.titles.map((t) => [t.title, t.quitViewers, t.quitAt])).toEqual([['Left Alone', 3, 42]]);
    expect(JSON.stringify(r)).not.toMatch(/Ann|Ben|Cy/);
    expect(catalog.overview().unfinished).toMatchObject({ titles: 1, severalViewers: 1 });
  });

  it('counts a viewer who left it once and later finished it as a viewer who finished', async () => {
    const { catalog, count, play } = setup();
    await count('a', [film('1', 'Second Try', 2001)]);
    play({ key: '1', title: 'Second Try', user: 'Ann', progress: 50, playedMin: 40, daysAgo: 3 });
    play({ key: '1', title: 'Second Try', user: 'Ann', progress: 100, daysAgo: 2 });
    await catalog.rollup();
    expect(catalog.unfinished({ offset: 0, limit: 10 }).total).toBe(0);
  });
});

describe('browsing', () => {
  it('filters by server, kind, resolution, year, size and name, and sorts with unknowns last', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('1', 'Alpha Film', 1999, { sizeBytes: 5 * GB, resolution: '720p' }),
      film('2', 'Beta Film', 2010, { sizeBytes: 20 * GB, resolution: '4K' }),
      film('3', 'Gamma Film', 2020, { sizeBytes: null, resolution: undefined }),
      series('4', 'Delta Show', 2015),
    ]);
    expect(list(catalog, { kind: 'show' }).titles.map((t) => t.title)).toEqual(['Delta Show']);
    expect(list(catalog, { resolution: '4K' }).titles.map((t) => t.title)).toEqual(['Beta Film']);
    expect(list(catalog, { resolution: 'unknown' }).titles.map((t) => t.title)).toEqual(['Gamma Film']);
    expect(list(catalog, { yearFrom: 2000, yearTo: 2015 }).total).toBe(2);
    expect(list(catalog, { minBytes: 10 * GB }).total).toBe(2);
    expect(list(catalog, { q: 'ETA' }).titles.map((t) => t.title)).toEqual(['Beta Film']);
    expect(list(catalog, { q: 'FILM' }).total).toBe(3);
    expect(list(catalog, { sort: 'size', dir: 'desc' }).titles.map((t) => t.title)).toEqual([
      'Delta Show',
      'Beta Film',
      'Alpha Film',
      'Gamma Film',
    ]);
    expect(list(catalog, { sort: 'size', dir: 'asc' }).titles.at(-1)!.title).toBe('Gamma Film');
  });

  it('takes a search with SQL wildcards as plain text', async () => {
    const { catalog, count } = setup();
    await count('a', [film('1', '100% Wolf', 2020), film('2', 'Other', 2020)]);
    expect(list(catalog, { q: '%' }).total).toBe(0);
    expect(list(catalog, { q: '_' }).total).toBe(0);
    expect(list(catalog, { q: "x' or 1=1 --" }).total).toBe(0);
  });

  it('pages without ever returning more than the cap, and an offset past the end is empty, not an error', async () => {
    const { catalog, count } = setup();
    count(
      'a',
      Array.from({ length: 250 }, (_, i) =>
        film(`k${i}`, `Title ${String(i).padStart(3, '0')}`, 2000 + (i % 20)),
      ),
    );
    expect(list(catalog, { limit: 100_000 }).titles).toHaveLength(MAX_PAGE);
    const second = list(catalog, { offset: 100, limit: 100 });
    expect(second.titles[0]!.title).toBe('Title 100');
    expect(second.total).toBe(250);
    expect(list(catalog, { offset: 5000 }).titles).toEqual([]);
    expect(list(catalog, { offset: 5000 }).total).toBe(250);
  });
});

const many = (n: number, over: Partial<CatalogEntry> = {}) =>
  Array.from({ length: n }, (_, i) => film(`m${i}`, `Film ${i}`, 1950 + (i % 70), over));

describe('a count that must not empty the catalog', () => {
  it('keeps every title when a batch could not be stored, however the count ends', async () => {
    const { catalog, count } = setup();
    await count('a', many(100));
    expect(await count('a', many(60), { failed: true })).toBe('failed');
    expect(list(catalog).total).toBe(100);
    expect(catalog.overview().servers[0]!.countState).toBe('failed');
  });

  it('survives a batch that throws: the library service marks the count failed', async () => {
    const { catalog, count, open } = setup();
    await count('a', many(100));
    const gen = open('a');
    const broken = { ...film('x', 'Broken', 2000), kind: 'oops' as never, files: Symbol('x') as never };
    expect(() => catalog.add('a', gen, [broken])).toThrow();
    expect(await catalog.finish('a', gen, { failed: true })).toBe('failed');
    expect(list(catalog).total).toBe(100);
  });

  it('does not believe an empty or far smaller list at once, but does when the next count says the same', async () => {
    const { catalog, count } = setup();
    await count('a', many(100));
    expect(await count('a', [])).toBe('short');
    expect(list(catalog).total).toBe(100);
    expect(catalog.overview().servers[0]!.countState).toBe('short');
    // An empty answer is never believed over a catalog of this size, however often it comes.
    expect(await count('a', [])).toBe('short');
    expect(list(catalog).total).toBe(100);
    expect(await count('a', many(49))).toBe('short');
    expect(list(catalog).total).toBe(100);
    // Half is fine: a library is allowed to shrink by less than half in one go.
    expect(await count('a', many(50))).toBe('ok');
    expect(list(catalog).total).toBe(50);
  });

  it('lets a small catalog go to zero at once, and a good count resets the doubt', async () => {
    const { catalog, count } = setup();
    await count('a', many(15));
    expect(await count('a', [])).toBe('ok');
    expect(list(catalog).total).toBe(0);
    await count('a', many(100));
    expect(await count('a', many(10))).toBe('short');
    await count('a', many(100));
    expect(await count('a', many(10))).toBe('short');
  });

  it('keeps the titles and says "partial" when the adapter ran out of pages', async () => {
    const { catalog, count } = setup();
    await count('a', many(100));
    expect(await count('a', many(80), { truncated: true })).toBe('partial');
    expect(list(catalog).total).toBe(100);
    expect(catalog.overview().servers[0]).toMatchObject({ countState: 'partial' });
    expect(await count('a', many(80))).toBe('ok');
    expect(list(catalog).total).toBe(80);
  });

  it('numbers counts instead of dating them, so a clock that jumps back deletes nothing it should not', async () => {
    const { catalog, open } = setup();
    const g1 = open('a');
    catalog.add('a', g1, many(30));
    await catalog.finish('a', g1, {}, ago(0));
    const g2 = open('a');
    expect(g2).toBeGreaterThan(g1);
    catalog.add('a', g2, many(25));
    // The clock jumped back a year: only what the count did not meet goes.
    await catalog.finish('a', g2, {}, ago(365));
    expect(list(catalog).total).toBe(25);
  });

  it('shows when the titles are from, once counts fail', async () => {
    const { catalog, count } = setup();
    await count('a', many(30));
    catalog.failed('a');
    const s = catalog.overview().servers[0]!;
    expect(s.countState).toBe('failed');
    expect(s.countedAt).toBe(ago(400));
  });
});

describe('what duplicates free', () => {
  const two: Srv[] = [
    { id: 'a', name: 'Alpha', createdAt: ago(400) },
    { id: 'b', name: 'Beta', createdAt: ago(400) },
  ];
  it('counts a copy as freed only in the same library of the same server', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('1', 'Example Film', 2001, { tmdb: '5', sizeBytes: 30 * GB }),
      film('2', 'Example Film', 2001, { tmdb: '5', sizeBytes: 10 * GB }),
    ]);
    const g = catalog.duplicates({ offset: 0, limit: 10 }).groups[0]!;
    expect(g).toMatchObject({ redundantBytes: 10 * GB, elsewhereBytes: 0 });
    expect(g.copies.map((c) => c.role).sort()).toEqual(['extra', 'keep']);
  });

  it('keeps the same files seen through two servers, and in two libraries, out of the figure', async () => {
    const { catalog, count } = setup(two);
    await count('a', [
      film('1', 'Example Film', 2001, { tmdb: '5', sizeBytes: 30 * GB }),
      film('2', 'Example Film', 2001, { tmdb: '5', sizeBytes: 30 * GB, library: 'Kids' }),
    ]);
    await count('b', [film('9', 'Example Film', 2001, { tmdb: '5', sizeBytes: 30 * GB })]);
    const o = catalog.overview().duplicates!;
    expect(o.byId).toMatchObject({ groups: 1, bytes: 0, elsewhere: 60 * GB, multi: 1 });
    const g = catalog.duplicates({ offset: 0, limit: 10 }).groups[0]!;
    expect(g.copies.filter((c) => c.role === 'elsewhere')).toHaveLength(2);
  });

  it('frees a surplus copy of a second server and names that server’s best copy as elsewhere', async () => {
    const { catalog, count } = setup(two);
    await count('a', [film('1', 'Example Film', 2001, { tmdb: '5', sizeBytes: 40 * GB, resolution: '4K' })]);
    await count('b', [
      film('2', 'Example Film', 2001, { tmdb: '5', sizeBytes: 12 * GB }),
      film('3', 'Example Film', 2001, { tmdb: '5', sizeBytes: 5 * GB, resolution: '720p' }),
    ]);
    const o = catalog.overview().duplicates!;
    expect(o.byId).toMatchObject({ bytes: 5 * GB, elsewhere: 12 * GB });
  });
});

describe('judging a title by every copy of it', () => {
  const two: Srv[] = [
    { id: 'a', name: 'Alpha', createdAt: ago(400) },
    { id: 'b', name: 'Beta', createdAt: ago(400) },
  ];
  /** Both servers with enough plays of other titles to be judged. */
  async function mirrored(playedDaysAgo: number) {
    const t = setup(two);
    await t.count('a', [film('1', 'Mirrored Film', 2001, { tmdb: '5' }), film('2', 'Alpha Only', 2002)]);
    await t.count('b', [film('9', 'Mirrored Film', 2001, { tmdb: '5' }), film('8', 'Beta Only', 2003)]);
    for (let i = 0; i < 20; i++) {
      t.play({ instance: 'a', key: '2', title: 'Alpha Only', daysAgo: 3 + i });
      t.play({ instance: 'b', key: '8', title: 'Beta Only', daysAgo: 3 + i });
    }
    t.play({ instance: 'a', key: '1', title: 'Mirrored Film', daysAgo: playedDaysAgo });
    await t.catalog.rollup();
    return t;
  }
  it('is not stale on the mirror of a film that was played on the other server', async () => {
    const { catalog } = await mirrored(20);
    const r = catalog.stale({ days: 90, offset: 0, limit: 10 });
    expect(r.titles.map((t) => t.title)).toEqual([]);
    // The mirrored film counts once: three titles, not four.
    expect(catalog.overview().stale['90']!.recent.titles).toBe(3);
  });
  it('is stale when nobody played it for long, and then says where it was last played and where else it is held', async () => {
    const { catalog } = await mirrored(300);
    const r = catalog.stale({ days: 90, offset: 0, limit: 10 });
    // One row for the title, on the copy that would be kept; the other copy is named, with what it takes.
    const rows = r.titles.filter((t) => t.title === 'Mirrored Film');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ serverName: 'Alpha', alsoOn: ['Beta'], alsoBytes: 10 * GB });
    expect(rows[0]!.lastPlayedAt).toBe(ago(300));
    expect(rows[0]!.playedElsewhere).toBeNull();
  });
  it('answers "no play recorded" about the records, with or without coverage', async () => {
    const { catalog } = await mirrored(20);
    expect(list(catalog, { played: 'never' }).titles.map((t) => t.title)).toEqual([]);
    const young = setup([{ id: 'a', name: 'Alpha', createdAt: ago(2) }]);
    await young.count('a', many(3));
    expect(list(young.catalog, { played: 'never' }).total).toBe(3);
  });
});

describe('what stale totals count', () => {
  const two: Srv[] = [
    { id: 'a', name: 'Alpha', createdAt: ago(400) },
    { id: 'b', name: 'Beta', createdAt: ago(400) },
  ];
  /** Both servers have plenty of plays of other titles, so both are judged. */
  const playOthers = (t: ReturnType<typeof setup>) => {
    for (let i = 0; i < 40; i++) {
      t.play({ instance: 'a', key: '2', title: 'Alpha Only', daysAgo: 3 + i });
      t.play({ instance: 'b', key: '8', title: 'Beta Only', daysAgo: 3 + i });
    }
  };
  it('counts a film on two servers once, and puts the bytes of its other copy apart', async () => {
    const t = setup(two);
    await t.count('a', [film('1', 'Mirrored Film', 2001, { tmdb: '5' }), film('2', 'Alpha Only', 2002)]);
    await t.count('b', [film('9', 'Mirrored Film', 2001, { tmdb: '5' }), film('8', 'Beta Only', 2003)]);
    playOthers(t);
    await t.catalog.rollup();
    const b = t.catalog.overview().stale['365']!;
    expect(b.sure).toMatchObject({ titles: 1, bytes: 10 * GB, also: 10 * GB });
    const r = t.catalog.stale({ days: 365, offset: 0, limit: 10 });
    expect(r.total).toBe(1);
    expect(r.titles[0]).toMatchObject({ title: 'Mirrored Film', alsoOn: ['Beta'], alsoBytes: 10 * GB });
    // The list "never played" in the title list shows the same one title the stale report counts.
    expect(list(t.catalog, { played: 'stale', days: 365 }).total).toBe(1);
  });
  it('does not call a film sure on one server while another copy was only watched for a short while', async () => {
    const t = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(410) },
      { id: 'b', name: 'Beta', createdAt: ago(37) },
    ]);
    await t.count('a', [film('1', 'Mirrored Film', 2001, { tmdb: '5' }), film('2', 'Alpha Only', 2002)]);
    await t.count('b', [film('9', 'Mirrored Film', 2001, { tmdb: '5' }), film('8', 'Beta Only', 2003)]);
    playOthers(t);
    await t.catalog.rollup();
    const o = t.catalog.overview().stale['90']!;
    // Beta has seen 37 days: a copy of this title may well have been played there before that.
    expect(o.sure.titles).toBe(0);
    expect(t.catalog.stale({ days: 90, offset: 0, limit: 10 }).titles.map((x) => x.title)).not.toContain(
      'Mirrored Film',
    );
  });
  it('does not judge a copy while the other server’s plays hardly match its titles', async () => {
    const t = setup(two);
    await t.count('a', [film('1', 'Mirrored Film', 2001, { tmdb: '5' }), film('2', 'Alpha Only', 2002)]);
    await t.count('b', [film('9', 'Mirrored Film', 2001, { tmdb: '5' }), film('8', 'Beta Only', 2003)]);
    for (let i = 0; i < 40; i++) {
      t.play({ instance: 'a', key: '2', title: 'Alpha Only', daysAgo: 3 + i });
      t.play({ instance: 'b', title: 'Something Elsewhere', daysAgo: 3 + i });
    }
    await t.catalog.rollup();
    const o = t.catalog.overview().stale['365']!;
    expect(o.sure.titles + o.likely.titles).toBe(0);
    expect(o.unknown.titles).toBeGreaterThan(0);
  });
  it('is "sure" only when every copy’s server reaches the bar', async () => {
    const t = setup(two);
    await t.count('a', [film('1', 'Mirrored Film', 2001, { tmdb: '5' }), film('2', 'Alpha Only', 2002)]);
    await t.count('b', [film('9', 'Mirrored Film', 2001, { tmdb: '5' }), film('8', 'Beta Only', 2003)]);
    // Beta: 30 plays, 25 matched (83 %), above the minimum, below the bar.
    for (let i = 0; i < 40; i++) t.play({ instance: 'a', key: '2', title: 'Alpha Only', daysAgo: 3 + i });
    for (let i = 0; i < 25; i++) t.play({ instance: 'b', key: '8', title: 'Beta Only', daysAgo: 3 + i });
    for (let i = 0; i < 5; i++) t.play({ instance: 'b', title: 'Not In The Library', daysAgo: 3 + i });
    await t.catalog.rollup();
    const o = t.catalog.overview().stale['365']!;
    expect(o.sure.titles).toBe(0);
    expect(o.likely.titles).toBe(1);
  });
});

describe('titles that share a name', () => {
  it('does not list a title as never played when its plays could not be told apart', async () => {
    const { catalog, count, play } = setup();
    await count('a', [
      series('1', 'Same Name', 2001, { tvdb: '1' }),
      series('2', 'Same Name', 2010, { tvdb: '2' }),
      series('3', 'Quiet Show', 2012, { tvdb: '3' }),
      series('4', 'Busy Show', 2013, { tvdb: '4' }),
    ]);
    for (let i = 0; i < 10; i++) play({ title: 'Same Name', type: 'episode', daysAgo: 5 + i });
    for (let i = 0; i < 30; i++) play({ title: 'Busy Show', type: 'episode', daysAgo: 5 + i });
    await catalog.rollup();
    const never = list(catalog, { played: 'never' });
    expect(never.titles.map((t) => t.title)).toEqual(['Quiet Show']);
    const both = list(catalog, { q: 'same name' }).titles;
    expect(both.map((t) => t.ambiguous)).toEqual([true, true]);
    expect(catalog.stale({ days: 90, offset: 0, limit: 10 }).titles.map((t) => t.title)).toEqual([
      'Quiet Show',
    ]);
  });
});

describe('sizes that are only partly known', () => {
  it('marks a title as a floor, and a duplicate group with one as not exact', async () => {
    const { catalog, count } = setup();
    await count('a', [
      series('1', 'Partly Sized', 2001, { tvdb: '1', sizePartial: true, sizeBytes: 10 * GB }),
      series('2', 'Partly Sized', 2001, {
        tvdb: '1',
        sizePartial: false,
        sizeBytes: 10 * GB,
        library: 'More',
      }),
      film('3', 'Whole Film', 2003),
    ]);
    const rows = list(catalog).titles;
    expect(rows.find((t) => t.title === 'Whole Film')!.sizePartial).toBe(false);
    expect(
      rows
        .filter((t) => t.title === 'Partly Sized')
        .map((t) => t.sizePartial)
        .sort(),
    ).toEqual([false, true]);
    const o = catalog.overview();
    expect(o.composition.all!.kind.find((k) => k.key === 'show')).toMatchObject({ titles: 2, unsized: 1 });
    expect(catalog.duplicates({ offset: 0, limit: 5 }).groups[0]!.exact).toBe(false);
  });
});

describe('when a far smaller count is believed', () => {
  it('needs the next count to agree with it within a fifth, not just any later count', async () => {
    const { catalog, count } = setup();
    await count('a', many(100));
    expect(await count('a', many(30))).toBe('short');
    // Not the same finding: 45 is neither near 30 nor above half of 100.
    expect(await count('a', many(45))).toBe('short');
    expect(await count('a', many(33))).toBe('short');
    expect(list(catalog).total).toBe(100);
    // 35 is within a fifth of 33: the server really is that small now.
    expect(await count('a', many(35))).toBe('ok');
    expect(list(catalog).total).toBe(35);
  });
  it('forgets the doubt when a count fails or is cut short in between', async () => {
    const { catalog, count } = setup();
    await count('a', many(100));
    expect(await count('a', many(30))).toBe('short');
    expect(await count('a', many(30), { failed: true })).toBe('failed');
    expect(await count('a', many(30))).toBe('short');
    expect(await count('a', many(30), { truncated: true })).toBe('partial');
    expect(await count('a', many(30))).toBe('short');
    expect(list(catalog).total).toBe(100);
    expect(await count('a', many(31))).toBe('ok');
  });
});

describe('a server with nothing to count', () => {
  it('is counted, not "building" for ever, and is not read again at every reload', async () => {
    const { catalog, count } = setup();
    expect(catalog.has('a')).toBe(false);
    expect(catalog.overview().building).toBe(true);
    expect(await count('a', [])).toBe('ok');
    expect(catalog.has('a')).toBe(true);
    expect(catalog.overview().building).toBe(false);
    expect(catalog.overview().titles).toBe(0);
  });
  it('is still "building" while the first count runs, and after a count that failed it is not', async () => {
    const { catalog, open, finish } = setup();
    const gen = open('a');
    expect(catalog.overview().building).toBe(true);
    expect(await finish('a', gen, { failed: true })).toBe('failed');
    expect(catalog.overview().building).toBe(false);
    expect(catalog.has('a')).toBe(true);
  });
  it('sets the day Wardarr first read the server only when a count ends well', async () => {
    const { sqlite, count } = setup();
    const first = () =>
      (sqlite.prepare('select first_counted_at as at from catalog_servers').get() as { at: string | null })
        .at;
    expect(await count('a', many(10), { failed: true })).toBe('failed');
    expect(first()).toBeNull();
    expect(await count('a', many(10), { truncated: true })).toBe('partial');
    expect(first()).toBeNull();
    expect(await count('a', many(10))).toBe('ok');
    expect(first()).not.toBeNull();
  });
});

describe('plays read in windows', () => {
  it('counts a viewer who watched in two windows once, and different viewers apart', async () => {
    const { catalog, count, play } = setup();
    await count('a', [film('1', 'Watched Often', 2001)]);
    play({ key: '1', title: 'Watched Often', user: 'one', daysAgo: 100 });
    play({ key: '1', title: 'Watched Often', user: 'one', daysAgo: 60, progress: 20 });
    play({ key: '1', title: 'Watched Often', user: 'one', daysAgo: 20, progress: 20 });
    play({ key: '1', title: 'Watched Often', user: 'two', daysAgo: 59 });
    await catalog.rollup();
    expect(list(catalog).titles[0]).toMatchObject({ plays: 4, viewers: 2, lastPlayedAt: ago(20) });
    const quit = catalog.unfinished({ offset: 0, limit: 5 });
    // Viewer one finished it once, so the later glances do not make it "left".
    expect(quit.total).toBe(0);
  });
  it('finds a series by name across windows, and the servers’ reach across them too', async () => {
    const { catalog, count, play } = setup();
    await count('a', [series('s1', 'Long Show', 2001, { tvdb: '9' })]);
    for (const d of [200, 150, 90, 30, 2]) play({ title: 'Long Show', type: 'episode', daysAgo: d });
    await catalog.rollup();
    expect(list(catalog).titles[0]).toMatchObject({ plays: 5, viewers: 1, lastPlayedAt: ago(2) });
    expect(catalog.overview().servers[0]).toMatchObject({ plays: 5 });
  });
});

describe('how far the plays can be trusted', () => {
  it('says "sure" only from 95 % of plays matched', async () => {
    for (const [unmatched, sure] of [
      [2, 0],
      [0, 1],
    ] as const) {
      const { catalog, count, play } = setup();
      await count('a', [film('1', 'Never Played', 2001), film('2', 'Often Played', 2002)]);
      // 20 plays; two of them of something that is not in the library (10 %): below the bar.
      for (let i = 0; i < 20 - unmatched; i++) play({ key: '2', title: 'Often Played', daysAgo: 5 });
      for (let i = 0; i < unmatched; i++) play({ title: 'Not In The Library', daysAgo: 5 });
      await catalog.rollup();
      const row = catalog.stale({ days: 90, offset: 0, limit: 5 }).titles[0]!;
      expect(row.title).toBe('Never Played');
      expect(Number(row.idleSure)).toBe(sure);
    }
  });

  it('counts the observed time from the first count, not from when the server was added', async () => {
    const { catalog, count } = setup([{ id: 'a', name: 'Alpha', createdAt: ago(30) }]);
    await count('a', many(3));
    expect(catalog.overview().servers[0]!.observedDays).toBe(30);
  });

  it('drops the totals at once when a server is removed', async () => {
    const servers: Srv[] = [
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ];
    const { catalog, count, reload } = setup(servers);
    await count('a', many(10));
    await count('b', many(5, { library: 'Other' }));
    reload();
    await catalog.rollup();
    expect(catalog.overview().titles).toBe(15);
    servers.pop();
    reload();
    await new Promise((r) => setTimeout(r, 50));
    expect(catalog.overview().titles).toBe(10);
  });
});

describe('what each server reports', () => {
  it('counts the fields a server fills in, so the page can say which server lacks what', async () => {
    const { catalog, count } = setup();
    await count('a', [
      film('1', 'With All', 2001, { tmdb: '1' }),
      film('2', 'Bare', undefined, { sizeBytes: null, resolution: undefined, addedAt: undefined }),
    ]);
    const s = catalog.overview().servers[0]!;
    expect(s.titles).toBe(2);
    expect(s.fields).toEqual({ size: 1, year: 1, ids: 1, added: 1, resolution: 1 });
    expect(s.unmatchable).toBe(1);
  });
});

describe('a library of 50 000 titles', () => {
  it('fills, rolls up and answers every list within a bounded time', async () => {
    const { sqlite, catalog, open, finish, play } = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(500) },
      { id: 'b', name: 'Beta', createdAt: ago(500) },
    ]);
    const gens = { a: open('a'), b: open('b') };
    const GENRES = [
      'Drama',
      'Comedy',
      'Horror',
      'Western',
      'Crime',
      'Family',
      'War',
      'History',
      'Music',
      'Mystery',
    ];
    const make = (server: string, from: number, to: number) => {
      for (let start = from; start < to; start += 500) {
        const batch: CatalogEntry[] = [];
        for (let i = start; i < Math.min(to, start + 500); i++) {
          // The first 5 000 of each server share ids: 5 000 duplicate groups.
          const shared = i < 5000;
          batch.push(
            i % 3 === 0
              ? series(`s${i}`, `Show ${i}`, 1990 + (i % 30), { tvdb: shared ? `v${i}` : undefined })
              : film(`m${i}`, `Film ${server}${i}`, 1950 + (i % 70), {
                  tmdb: shared ? `${i}` : `${server}${i}`,
                  addedAt: ago(i % 800),
                  resolution: ['4K', '1080p', '720p', 'SD'][i % 4],
                  library: i % 2 ? 'Films' : 'Films 4K',
                  genres: i % 5 === 4 ? undefined : [GENRES[i % 10]!, GENRES[(i * 7) % 10]!],
                }),
          );
        }
        catalog.add(server, gens[server as 'a' | 'b'], batch);
      }
    };
    const t0 = Date.now();
    make('a', 0, 25_000);
    make('b', 0, 25_000);
    const filled = Date.now() - t0;
    // 30 000 plays, a third of them left unfinished.
    sqlite.transaction(() => {
      for (let i = 0; i < 30_000; i++)
        play({
          key: `m${(i * 7) % 25_000 || 1}`,
          title: `Film a${(i * 7) % 25_000}`,
          user: `viewer ${i % 40}`,
          daysAgo: i % 400,
          progress: i % 3 === 0 ? 30 : 100,
          playedMin: 40,
        });
    })();

    const t1 = Date.now();
    await finish('a', gens.a);
    await finish('b', gens.b);
    const rolled = Date.now() - t1;

    const timings: Record<string, number> = {};
    const time = <T>(name: string, fn: () => T): T => {
      const s = Date.now();
      const r = fn();
      timings[name] = Date.now() - s;
      return r;
    };
    const o = time('overview', () => catalog.overview());
    expect(o.titles).toBe(50_000);
    expect(time('titles page', () => list(catalog, { limit: 50 })).total).toBe(50_000);
    time('titles deep + sorted', () =>
      list(catalog, { sort: 'size', dir: 'desc', offset: 49_000, limit: 100 }),
    );
    time('titles filtered', () =>
      list(catalog, { resolution: '4K', kind: 'movie', q: 'film', minBytes: GB }),
    );
    expect(time('stale', () => catalog.stale({ days: 180, offset: 0, limit: 50 })).total).toBeGreaterThan(0);
    expect(time('duplicates', () => catalog.duplicates({ offset: 0, limit: 50 })).total).toBeGreaterThan(
      1000,
    );
    time('unfinished', () => catalog.unfinished({ offset: 0, limit: 50 }));
    expect(time('genre filter', () => list(catalog, { genre: 'Drama' })).total).toBeGreaterThan(1000);
    expect(time('genre filter, none', () => list(catalog, { genre: 'unknown' })).total).toBeGreaterThan(1000);
    time('genre filter + codec + year', () =>
      list(catalog, { genre: 'Crime', codec: 'hevc', yearFrom: 1980, yearTo: 2000, minBytes: GB }),
    );
    // The genre cut and the filters' choices are read from the summary the rollup wrote.
    const cuts = time('composition and facets', () => catalog.overview());
    expect(cuts.composition.all!.genre.length).toBeGreaterThan(5);
    expect(cuts.facets.genres).toContain('Drama');
    expect(cuts.facets.libraries).toEqual(['Films', 'Films 4K']);
    catalog.runwaySource = {
      libraryFolders: async () => new Map([['a', new Map([['Films', ['/data/media/movies']]])]]),
      disks: () => [
        {
          key: 'd',
          label: '/data',
          roots: ['/data/media/movies'],
          status: 'filling',
          bytesPerDay: 10 * GB,
          daysLeft: 30,
          freeBytes: 300 * GB,
        },
      ],
    };
    const r0 = Date.now();
    const runway = await catalog.runway({ days: 365 });
    timings.runway = Date.now() - r0;
    expect(runway.total.titles).toBeGreaterThanOrEqual(0);
    // A second rollup with nothing new changes nothing and is quicker still.
    const t2 = Date.now();
    await catalog.rollup();
    const again = Date.now() - t2;

    // eslint-disable-next-line no-console
    console.log(
      `50k titles: fill ${filled} ms, rollup ${rolled} ms (second ${again} ms), queries ${JSON.stringify(timings)}`,
    );
    expect(rolled).toBeLessThan(15_000);
    for (const [name, ms] of Object.entries(timings)) expect(ms, name).toBeLessThan(750);
  }, 60_000);
});

// ------------------------------------------------------------ over the API

const fakeMedia = defineAdapter({
  id: 'fakelib',
  name: 'Fake Library',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['sessions', 'library'],
  create: () => ({
    testConnection: async () => ({ version: '1.0.0' }),
    sessions: async () => [],
    artwork: async (ref: string) => {
      state.art.push(ref);
      return { type: 'image/jpeg', body: new Uint8Array([1, 2, 3]) };
    },
    libraries: async (onTitles) => {
      if (state.fail) throw new AdapterError('unreachable', 'down');
      onTitles?.([film('1', 'Example Film', 2001, { tmdb: '5' }), series('2', 'Example Show', 2010)]);
      return [
        {
          id: 'l',
          name: 'Films',
          kind: 'movie' as const,
          items: 1,
          files: 1,
          sizeBytes: 10 * GB,
          resolutions: {},
          videoCodecs: {},
        },
      ];
    },
  }),
});
const state = { fail: false, art: [] as string[] };

describe('over the API', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: Record<string, string>;
  let id: string;
  beforeEach(async () => {
    state.fail = false;
    t = await createTestApp({ adapters: [fakeMedia] });
    admin = await setupAdmin(t);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/instances',
      headers: admin,
      payload: { adapter: 'fakelib', name: 'Media', baseUrl: 'http://media.example.test', fields: {} },
    });
    id = res.json().id as string;
  });
  afterEach(() => t.close());

  it('fills from the library count that already runs, and a failed count leaves the catalog as it was', async () => {
    expect(t.catalog.has(id)).toBe(false);
    await t.library.refresh(id);
    expect(t.catalog.has(id)).toBe(true);
    const res = await t.app.inject({ url: '/api/catalog', headers: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ titles: 2, building: false, servers: [{ name: 'Media', titles: 2 }] });
    state.fail = true;
    await t.library.refresh(id);
    expect(list(t.catalog).total).toBe(2);
  });

  it('is for admins only, in every endpoint', async () => {
    await t.library.refresh(id);
    await t.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
    });
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-wardarr-request': '1' },
      payload: { username: 'viewer', password: 'viewer-password-1' },
    });
    const user = authHeaders(login);
    for (const url of [
      '/api/catalog',
      '/api/catalog/titles',
      '/api/catalog/duplicates',
      '/api/catalog/stale',
      '/api/catalog/unfinished',
      '/api/catalog/runway',
    ]) {
      expect((await t.app.inject({ url, headers: user })).statusCode, url).toBe(403);
      expect((await t.app.inject({ url })).statusCode, url).toBe(401);
      expect((await t.app.inject({ url, headers: admin })).statusCode, url).toBe(200);
    }
    // The page's tab is offered to admins only.
    const tabs = (headers: Record<string, string>) =>
      t.app.inject({ url: '/api/capabilities', headers }).then((r) => r.json().tabs as string[]);
    expect(await tabs(admin)).toContain('catalog');
    expect(await tabs(user)).not.toContain('catalog');
  });

  it('serves the poster of a title it holds through the server it came from, to admins only', async () => {
    await t.library.refresh(id);
    const first = list(t.catalog).titles[0]!;
    state.art.length = 0;
    const res = await t.app.inject({ url: `/api/images/catalog/${first.id}`, headers: admin });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toContain('private');
    expect(first.title).toBe('Example Film');
    expect(state.art).toEqual(['1']);
    // The same poster again comes from the cache; an id the catalog does not hold is not found.
    await t.app.inject({ url: `/api/images/catalog/${first.id}`, headers: admin });
    expect(state.art).toHaveLength(1);
    for (const bad of ['0', '-1', '999999', 'abc', '1.5'])
      expect(
        (await t.app.inject({ url: `/api/images/catalog/${bad}`, headers: admin })).statusCode,
        bad,
      ).toBe(404);
    expect((await t.app.inject({ url: `/api/images/catalog/${first.id}` })).statusCode).toBe(401);
    // A viewer (not an admin) is refused, like every other endpoint of the catalog.
    await t.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
    });
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-wardarr-request': '1' },
      payload: { username: 'viewer', password: 'viewer-password-1' },
    });
    const viewer = authHeaders(login);
    expect((await t.app.inject({ url: `/api/images/catalog/${first.id}`, headers: viewer })).statusCode).toBe(
      403,
    );
  });

  it('refuses a page size or period it does not offer', async () => {
    const get = (q: string) => t.app.inject({ url: `/api/catalog/titles?${q}`, headers: admin });
    expect((await get('limit=101')).statusCode).toBe(400);
    expect((await get('limit=0')).statusCode).toBe(400);
    expect((await get('offset=-1')).statusCode).toBe(400);
    expect((await get('days=45')).statusCode).toBe(400);
    expect((await get('sort=password')).statusCode).toBe(400);
    expect((await get('played=never&days=90&limit=100')).statusCode).toBe(200);
  });
});

describe('one server asked for, and what the figures are measured over', () => {
  const two: Srv[] = [
    { id: 'a', name: 'Alpha', createdAt: ago(400) },
    { id: 'b', name: 'Beta', createdAt: ago(400) },
  ];
  const mirrored = async (t: ReturnType<typeof setup>, over: Partial<CatalogEntry> = {}) => {
    await t.count('a', [film('1', 'Mirrored Film', 2001, { tmdb: '5' }), film('2', 'Alpha Only', 2002)]);
    await t.count('b', [
      film('9', 'Mirrored Film', 2001, { tmdb: '5', ...over }),
      film('8', 'Beta Only', 2003),
    ]);
    for (let i = 0; i < 40; i++) {
      t.play({ instance: 'a', key: '2', title: 'Alpha Only', daysAgo: 3 + i });
      t.play({ instance: 'b', key: '8', title: 'Beta Only', daysAgo: 3 + i });
    }
    await t.catalog.rollup();
  };
  it('lists the stale copy on the server asked for, though another server holds the copy to keep', async () => {
    const t = setup(two);
    await mirrored(t);
    const all = t.catalog.stale({ days: 365, offset: 0, limit: 10 });
    expect(all.total).toBe(1);
    expect(all.titles[0]).toMatchObject({ serverName: 'Alpha', alsoOn: ['Beta'] });
    // Beta holds the other copy of it: asked for Beta, it is listed there too, not "nothing".
    const beta = t.catalog.stale({ days: 365, offset: 0, limit: 10, server: 'b' });
    expect(beta.total).toBe(1);
    expect(beta.titles[0]).toMatchObject({ title: 'Mirrored Film', serverName: 'Beta', alsoOn: ['Alpha'] });
    expect(t.catalog.stale({ days: 365, offset: 0, limit: 10, server: 'a' }).total).toBe(1);
    expect(list(t.catalog, { played: 'stale', days: 365, server: 'b' }).total).toBe(1);
    expect(list(t.catalog, { played: 'stale', days: 365 }).total).toBe(1);
  });
  it('measures the match rate over the last year, not over a history that predates the library', async () => {
    const t = setup();
    await t.count('a', [film('1', 'One', 2001), film('2', 'Two', 2002)]);
    for (let i = 0; i < 20; i++) t.play({ key: '2', title: 'Two', daysAgo: 3 + i });
    // Two hundred plays of titles that have long left the library.
    for (let i = 0; i < 200; i++) t.play({ title: 'Long Gone', daysAgo: 500 + i, source: 'import' });
    await t.catalog.rollup();
    const s = t.catalog.overview().servers[0]!;
    expect(s.plays).toBe(20);
    expect(s.matchRate).toBe(1);
  });
  it('calls a title too new by the newest arrival of any copy, not only the one to keep', async () => {
    const t = setup(two);
    await mirrored(t, { addedAt: ago(10) });
    const o = t.catalog.overview().stale['365']!;
    expect(o.tooNew.titles).toBe(1);
    expect(o.sure.titles + o.likely.titles).toBe(0);
  });
  it('counts titles nobody finished once, and not when another server finished them', async () => {
    const t = setup(two);
    await t.count('a', [
      film('1', 'Left Here', 2001, { tmdb: '5' }),
      film('3', 'Left Twice', 2003, { tmdb: '7' }),
    ]);
    await t.count('b', [
      film('9', 'Left Here', 2001, { tmdb: '5' }),
      film('4', 'Left Twice', 2003, { tmdb: '7' }),
    ]);
    t.play({ instance: 'a', key: '1', title: 'Left Here', user: 'Ann', progress: 30, playedMin: 30 });
    t.play({ instance: 'b', key: '9', title: 'Left Here', user: 'Ben', progress: 100 });
    t.play({ instance: 'a', key: '3', title: 'Left Twice', user: 'Ann', progress: 30, playedMin: 30 });
    t.play({ instance: 'b', key: '4', title: 'Left Twice', user: 'Ben', progress: 40, playedMin: 30 });
    await t.catalog.rollup();
    const u = t.catalog.unfinished({ offset: 0, limit: 10 });
    expect(u.titles.map((x) => x.title)).toEqual(['Left Twice']);
    expect(u.total).toBe(1);
    expect(t.catalog.overview().unfinished).toMatchObject({ titles: 1, quitPlays: 2 });
  });
});

describe('genres and the other filters', () => {
  const fill = async () => {
    const t = setup();
    await t.count('a', [
      film('1', 'Old Drama', 1985, {
        genres: ['Drama', 'History'],
        videoCodec: 'h264',
        library: 'Films',
        addedAt: ago(10),
      }),
      film('2', 'New Comedy', 2020, { genres: ['Comedy'], videoCodec: 'hevc', library: 'Films 4K' }),
      film('3', 'Plain', 2010, { videoCodec: 'av1', addedAt: ago(200) }),
    ]);
    await t.catalog.rollup();
    return t;
  };
  it('keeps the genres of a title, filters by one, and offers the ones that exist', async () => {
    const { catalog } = await fill();
    expect(list(catalog, { genre: 'Drama' }).titles.map((x) => x.title)).toEqual(['Old Drama']);
    expect(list(catalog, { genre: 'Drama' }).titles[0]!.genres).toEqual(['Drama', 'History']);
    expect(list(catalog, { genre: 'Dram' }).total).toBe(0);
    expect(list(catalog, { genre: '%' }).total).toBe(0);
    expect(catalog.overview().facets.genres).toEqual(['Comedy', 'Drama', 'History']);
  });
  it('filters by codec, library and how long ago a title was added', async () => {
    const { catalog } = await fill();
    expect(list(catalog, { codec: 'hevc' }).titles.map((x) => x.title)).toEqual(['New Comedy']);
    expect(list(catalog, { library: 'Films 4K' }).total).toBe(1);
    expect(list(catalog, { added: '30' }).titles.map((x) => x.title)).toEqual(['Old Drama']);
    expect(list(catalog, { added: '365' }).total).toBe(2);
    // Longer ago than a year: only the one that carries the default date of 700 days.
    expect(list(catalog, { added: 'older' }).titles.map((x) => x.title)).toEqual(['New Comedy']);
  });
  it('cuts what the servers hold five ways, per server, and counts a title once in each genre it has', async () => {
    const t = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ]);
    await t.count('a', [
      film('1', 'One', 1985, { genres: ['Drama', 'History'], resolution: '4K', sizeBytes: 30 * GB }),
      film('2', 'Two', 2020, { genres: ['Drama'], sizeBytes: 10 * GB }),
    ]);
    await t.count('b', [film('7', 'Seven', 1999, { resolution: '720p', sizeBytes: 5 * GB })]);
    await t.catalog.rollup();
    const comp = t.catalog.overview().composition;
    const cut = (scope: string, by: 'resolution' | 'genre' | 'decade' | 'codec' | 'kind') =>
      Object.fromEntries(comp[scope]![by].map((s) => [s.key, s.titles]));
    expect(cut('all', 'resolution')).toEqual({ '4K': 1, '1080p': 1, '720p': 1 });
    expect(cut('b', 'resolution')).toEqual({ '720p': 1 });
    expect(cut('all', 'genre')).toMatchObject({ Drama: 2, History: 1, unknown: 1 });
    expect(cut('all', 'decade')).toEqual({ '1980': 1, '1990': 1, '2020': 1 });
    expect(cut('all', 'kind')).toEqual({ movie: 3 });
    expect(comp.all!.resolution.reduce((n, s) => n + s.bytes, 0)).toBe(45 * GB);
  });
  it('takes the same genre in another case as one, and never lets a genre called Unknown pass for none', async () => {
    const t = setup([
      { id: 'a', name: 'Alpha', createdAt: ago(400) },
      { id: 'b', name: 'Beta', createdAt: ago(400) },
    ]);
    await t.count('a', [
      film('1', 'One', 2001, { genres: ['Drama'] }),
      film('2', 'Two', 2002, { genres: ['Unknown', 'Comedy'] }),
      film('3', 'Three', 2003),
    ]);
    await t.count('b', [film('9', 'Nine', 2004, { genres: ['drama'] })]);
    await t.catalog.rollup();
    const genre = Object.fromEntries(
      t.catalog.overview().composition.all!.genre.map((s) => [s.key, s.titles]),
    );
    expect(genre).toEqual({ Drama: 2, Comedy: 1, unknown: 1 });
    expect(list(t.catalog, { genre: 'drama' }).total).toBe(2);
    expect(list(t.catalog, { genre: 'unknown' }).titles.map((x) => x.title)).toEqual(['Three']);
    expect(t.catalog.overview().facets.genres).toEqual(['Comedy', 'Drama']);
  });
  it('removes the titles a count did not meet when the rollup writes the groups', async () => {
    const t = setup();
    await t.count('a', [film('1', 'Stays', 2001), film('2', 'Goes', 2002)]);
    await t.count('a', [film('1', 'Stays', 2001)]);
    const rows = () =>
      (t.sqlite.prepare('select count(*) as n from catalog_titles').get() as { n: number }).n;
    expect(list(t.catalog).total).toBe(1);
    await t.catalog.rollup();
    expect(rows()).toBe(1);
  });
});

describe('how long clearing the unplayed titles lasts', () => {
  const disk = (over: Partial<RunwayDisk> = {}): RunwayDisk => ({
    key: 'd1',
    label: '/data',
    roots: ['/data/media/movies'],
    status: 'filling',
    bytesPerDay: 10 * GB,
    daysLeft: 40,
    freeBytes: 400 * GB,
    ...over,
  });
  const fill = async (disks: RunwayDisk[], folders: Record<string, string[]>) => {
    const t = setup();
    await t.count('a', [
      film('1', 'Idle On Data', 2001, { sizeBytes: 50 * GB, library: 'Films' }),
      film('2', 'Idle Elsewhere', 2002, { sizeBytes: 20 * GB, library: 'Mystery' }),
      film('3', 'Played', 2003, { library: 'Films' }),
    ]);
    for (let i = 0; i < 20; i++) t.play({ key: '3', title: 'Played', daysAgo: 5 });
    await t.catalog.rollup();
    t.catalog.runwaySource = {
      libraryFolders: async () => new Map([['a', new Map(Object.entries(folders))]]),
      disks: () => disks,
    };
    return t.catalog;
  };
  it('gives days only for a library whose disk is known and fills, and says the rest is unknown', async () => {
    const c = await fill([disk()], { Films: ['/data/media/movies'], Mystery: ['/mnt/mystery'] });
    const r = await c.runway({ days: 365 });
    expect(r.total).toMatchObject({ titles: 2, bytes: 70 * GB });
    expect(r.disks).toHaveLength(1);
    expect(r.disks[0]).toMatchObject({
      label: '/data',
      titles: 1,
      bytes: 50 * GB,
      days: 5,
      status: 'filling',
    });
    expect(r.unknown).toMatchObject({ titles: 1, bytes: 20 * GB });
  });
  it('never makes up days for a disk that is stable, still collecting or full', async () => {
    for (const status of ['stable', 'collecting', 'full'] as const) {
      const c = await fill([disk({ status, bytesPerDay: null, daysLeft: null })], {
        Films: ['/data/media/movies'],
        Mystery: ['/data/media/movies'],
      });
      const r = await c.runway({ days: 365 });
      expect(r.disks[0], status).toMatchObject({ status, days: null });
    }
  });
  it('leaves a library unknown when two disks could be its home, or nothing says where it is', async () => {
    const two = [disk(), disk({ key: 'd2', label: '/other', roots: ['/data/media'], bytesPerDay: 5 * GB })];
    const c = await fill(two, { Films: ['/data/media/movies', '/elsewhere'], Mystery: [] });
    const r = await c.runway({ days: 365 });
    expect(r.disks).toEqual([]);
    expect(r.unknown.titles).toBe(2);
  });
  it('is all unknown without a source for the disks, and empty for a server that is not there', async () => {
    const t = setup();
    await t.count('a', [film('1', 'Idle', 2001), film('2', 'Played', 2002)]);
    for (let i = 0; i < 20; i++) t.play({ key: '2', title: 'Played', daysAgo: 5 });
    await t.catalog.rollup();
    t.catalog.runwaySource = null;
    expect((await t.catalog.runway({ days: 365 })).unknown.titles).toBe(1);
    expect((await t.catalog.runway({ days: 365, server: 'nobody' })).total.titles).toBe(0);
  });
});
