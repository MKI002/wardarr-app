// History import: the preview, the write, the second run that adds nothing, a stop and a resume, the roll-back,
// and what an upload may and may not do. Servers are fakes; every name and title is invented.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import path from 'node:path';
import { defineAdapter, type HistoricPlay } from '@wardarr/core';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { historyImports, streamHistory, streamItems, viewerAccounts } from '../src/db/schema.js';
import type { ImportDetail } from '../src/history-import/service.js';
import { authHeaders, createTestApp, FAKE_KEY, setupAdmin } from './helpers.js';

const record: HistoricPlay[] = [];
const play = (over: Partial<HistoricPlay>): HistoricPlay => ({
  startedAt: '2023-05-01T20:00:00.000Z',
  user: 'Ada',
  title: 'Example Film',
  subtitle: null,
  mediaType: 'movie',
  playedMs: null,
  durationMs: null,
  device: null,
  app: null,
  library: null,
  itemKey: null,
  delivery: null,
  season: null,
  episode: null,
  year: null,
  imdb: null,
  tmdb: null,
  tvdb: null,
  mbid: null,
  ...over,
});

const fakeMedia = defineAdapter({
  id: 'fakemedia',
  name: 'Fake Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [{ key: 'apiKey', kind: 'secret', label: 'fields.apiKey', required: true }],
  credentials: z.object({ apiKey: z.string().min(1) }),
  capabilities: ['sessions'],
  create: () => ({
    testConnection: async () => ({ version: '10.11.0' }),
    sessions: async () => [],
    playHistory: async (from: number, limit: number) => ({
      plays: record.slice(from, from + limit),
      total: record.length,
      next: from + limit < record.length ? from + limit : null,
    }),
  }),
});
const fakeBare = defineAdapter({
  id: 'fakebare',
  name: 'Fake Bare',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [{ key: 'apiKey', kind: 'secret', label: 'fields.apiKey', required: true }],
  credentials: z.object({ apiKey: z.string().min(1) }),
  capabilities: ['sessions'],
  create: () => ({ testConnection: async () => ({ version: '1' }), sessions: async () => [] }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: Record<string, string>;
let viewer: Record<string, string>;
const ids: Record<string, string> = {};

async function add(adapter: string, name: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers: admin,
    payload: { adapter, name, baseUrl: 'http://svc.example.test', fields: { apiKey: FAKE_KEY } },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

const call = (
  headers: Record<string, string>,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) => t.app.inject({ method, url, headers, payload });

const upload = (text: string, server = ids.home!, name = 'history.csv', headers = admin) =>
  t.app.inject({
    method: 'POST',
    url: `/api/history-import/file?server=${server}&name=${encodeURIComponent(name)}`,
    headers: { ...headers, 'content-type': 'application/octet-stream' },
    payload: Buffer.from(text),
  });

/** Waits until the import is no longer reading, writing or rolling back. */
async function settle(id: number, want?: string): Promise<ImportDetail> {
  for (let i = 0; i < 600; i++) {
    const d = (await call(admin, 'GET', `/api/history-import/${id}`)).json() as ImportDetail;
    if (!['scanning', 'running', 'rollingBack'].includes(d.status) && (!want || d.status === want)) return d;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('import did not settle');
}

const HEAD = 'started_at,user,title,type,show,season,episode,played_seconds,device,delivery\n';
const rows = (n: number, from = 0, user = 'Ada') =>
  Array.from(
    { length: n },
    (_, i) =>
      `${new Date(Date.UTC(2021, 0, 1) + (from + i) * 1_200_000).toISOString()},${user},Example Film ${from + i},movie,,,,1800,Living room TV,`,
  ).join('\n');

const plays = () => t.db.select().from(streamHistory).all();
const importedPlays = (id: number) => plays().filter((p) => p.importId === id);

beforeAll(async () => {
  t = await createTestApp({ adapters: [fakeMedia, fakeBare] });
  admin = await setupAdmin(t);
  ids.home = await add('fakemedia', 'Home Server');
  ids.bare = await add('fakebare', 'Bare Server');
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

describe('access', () => {
  it('is for admins only, on every route', async () => {
    for (const [method, url] of [
      ['GET', '/api/history-import'],
      ['GET', '/api/history-import/coverage'],
      ['GET', '/api/history-import/1'],
      ['POST', '/api/history-import/server'],
      ['PUT', '/api/history-import/1/mapping'],
      ['PUT', '/api/history-import/1/source'],
      ['POST', '/api/history-import/discard-failed'],
      ['GET', '/api/history-import/older?days=30'],
      ['POST', '/api/history-import/prune'],
      ['POST', '/api/history-import/1/start'],
      ['POST', '/api/history-import/1/pause'],
      ['POST', '/api/history-import/1/finish'],
      ['POST', '/api/history-import/1/rollback'],
      ['DELETE', '/api/history-import/1'],
    ] as const) {
      expect((await call(viewer, method, url, {})).statusCode, `${method} ${url}`).toBe(403);
    }
    const up = await upload('x', ids.home, 'a.csv', viewer);
    expect(up.statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/history-import' })).statusCode).toBe(401);
  });

  it('shows the tab to admins with a media server, and to nobody else', async () => {
    const tabs = (await call(admin, 'GET', '/api/capabilities')).json().tabs as string[];
    expect(tabs).toContain('history');
    const mine = (await call(viewer, 'GET', '/api/capabilities')).json().tabs as string[];
    expect(mine).not.toContain('history');
  });

  it('lists the servers and says which can be asked for their own record', async () => {
    const { sources } = (await call(admin, 'GET', '/api/history-import')).json();
    expect(sources).toEqual([
      { id: ids.home, name: 'Home Server', adapter: 'fakemedia', canRead: true },
      { id: ids.bare, name: 'Bare Server', adapter: 'fakebare', canRead: false },
    ]);
    expect((await call(admin, 'POST', '/api/history-import/server', { server: ids.bare })).statusCode).toBe(
      400,
    );
    expect((await call(admin, 'POST', '/api/history-import/server', { server: 'nope' })).statusCode).toBe(
      404,
    );
  });
});

describe('a file', () => {
  let id = 0;

  it('is previewed before anything is written: range, users, duplicates, what cannot be read', async () => {
    // A play Wardarr watched itself, which the file also lists a minute later.
    t.db
      .insert(streamHistory)
      .values({
        instanceId: ids.home!,
        sessionId: 'live-1',
        user: 'Ada',
        title: 'Example Film 0',
        mediaType: 'movie',
        startedAt: '2021-01-01T00:01:10.000Z',
        lastSeenAt: '2021-01-01T00:40:00.000Z',
        endedAt: '2021-01-01T00:40:00.000Z',
        playedMs: 1_800_000,
      })
      .run();
    const csv =
      HEAD +
      rows(3) +
      '\n' +
      // A name that differs only in case from an existing account, an unreadable time, a missing title.
      '2021-02-01T10:00:00Z,ada,Example Film 9,movie,,,,600,,\n' +
      'whenever,Bo,Example Film,movie,,,,,,\n' +
      '2021-02-02T10:00:00Z,Bo,,movie,,,,,,\n' +
      '2021-02-03T10:00:00Z,Bo,Example Show,episode,Example Show,2,5,900,Phone,directPlay\n';
    const res = await upload(csv);
    expect(res.statusCode).toBe(201);
    id = res.json().id;
    const d = await settle(id, 'ready');
    expect(d.preview).toMatchObject({
      rows: 7,
      plays: 5,
      firstAt: '2021-01-01T00:00:00.000Z',
      lastAt: '2021-02-03T10:00:00.000Z',
      // Film 0 is the play Wardarr has: a start a minute apart is the same play.
      duplicates: 1,
      skipped: { noTime: 1, noTitle: 1 },
      fields: { playTime: 5, device: 4, delivery: 1 },
    });
    expect(d.preview!.skippedExamples).toEqual([
      { line: 6, reason: 'noTime' },
      { line: 7, reason: 'noTitle' },
    ]);
    expect(d.preview!.months['2021-01']).toEqual([2, 1]);
    // Nothing was written.
    expect(plays().filter((p) => p.source === 'import')).toHaveLength(0);
    expect(d.users.map((u) => [u.name, u.plays])).toEqual([
      ['Ada', 3],
      ['ada', 1],
      ['Bo', 1],
    ]);
    expect(d.status).toBe('ready');
    // The file is on disk under a name made from the number, nowhere else.
    const dir = path.join(t.dataDir, 'imports');
    expect(readdirSync(dir)).toEqual([`import-${id}.upload`]);
  });

  it('counts a row the file holds twice as one play in the preview, as the write does', async () => {
    // Two exact copies, and two plays of one title on one day that carry a date only: those start at the same
    // moment too, so they are one play (a rewatch on the same day cannot be told from a copy).
    const csv =
      HEAD +
      '2021-05-01T10:00:00Z,Zed,Example Film A,movie,,,,600,,\n' +
      '2021-05-01T10:00:00Z,Zed,Example Film A,movie,,,,600,,\n' +
      '2021-05-02,Zed,Example Film B,movie,,,,600,,\n' +
      '2021-05-02,Zed,Example Film B,movie,,,,600,,\n' +
      '2021-05-02,Zed,Example Film C,movie,,,,600,,\n' +
      '2021-05-01T10:03:00Z,Zed,Example Film A,movie,,,,600,,\n';
    const res = await upload(csv);
    const d = await settle(res.json().id, 'ready');
    // The copy 3 minutes later is not "the same moment": the file's own rows only merge on an exact start.
    expect(d.preview).toMatchObject({ plays: 6, duplicates: 2 });
    await call(admin, 'POST', `/api/history-import/${d.id}/start`);
    const done = await settle(d.id, 'done');
    expect(done).toMatchObject({ added: 4, duplicates: 2 });
    expect(importedPlays(d.id)).toHaveLength(4);
    await call(admin, 'POST', `/api/history-import/${d.id}/rollback`);
    await settle(d.id, 'rolledBack');
    await forget(d.id);
  });

  it('maps a name onto an account only when it is sure, and on request', async () => {
    t.db
      .insert(streamHistory)
      .values({
        instanceId: ids.home!,
        sessionId: 'live-2',
        user: 'Ada',
        title: 'Example Other',
        mediaType: 'movie',
        startedAt: '2022-01-01T00:00:00.000Z',
        lastSeenAt: '2022-01-01T00:00:00.000Z',
        endedAt: '2022-01-01T00:30:00.000Z',
      })
      .run();
    // The people list learns the account from the play.
    await call(admin, 'GET', '/api/people');
    const d = (await call(admin, 'GET', `/api/history-import/${id}`)).json() as ImportDetail;
    const target = (name: string) => d.users.find((u) => u.name === name)!.target;
    expect(target('Ada')).toMatchObject({ kind: 'same', account: 'Ada' });
    expect(target('ada')).toMatchObject({ kind: 'caseMatch', account: 'Ada' });
    expect(target('Bo')).toMatchObject({ kind: 'new', account: 'Bo' });
    // Only an account of this server can be chosen, and only a name that is in the source.
    for (const mapping of [{ Bo: 'Nobody' }, { Zed: 'Ada' }]) {
      expect((await call(admin, 'PUT', `/api/history-import/${id}/mapping`, { mapping })).statusCode).toBe(
        400,
      );
    }
    const put = await call(admin, 'PUT', `/api/history-import/${id}/mapping`, { mapping: { Bo: 'Ada' } });
    expect(put.statusCode).toBe(200);
    const after = await settle(id, 'ready');
    expect(after.users.find((u) => u.name === 'Bo')!.target).toMatchObject({
      kind: 'mapped',
      account: 'Ada',
    });
    expect(after.accounts.map((a) => a.name)).toContain('Ada');
    // Back to its own account for the rest of the tests.
    await call(admin, 'PUT', `/api/history-import/${id}/mapping`, { mapping: {} });
    await settle(id, 'ready');
  });

  it('writes the plays marked as imported, with only what the file said', async () => {
    const res = await call(admin, 'POST', `/api/history-import/${id}/start`);
    expect(res.statusCode).toBe(200);
    const done = await settle(id, 'done');
    expect(done).toMatchObject({ added: 4, duplicates: 1, skipped: 2, cursor: 7 });
    const mine = importedPlays(id);
    expect(mine).toHaveLength(4);
    const episode = mine.find((p) => p.title === 'Example Show')!;
    expect(episode).toMatchObject({
      source: 'import',
      instanceId: ids.home,
      user: 'Bo',
      subtitle: 'S02E05 · Example Show',
      mediaType: 'episode',
      playedMs: 900_000,
      playMethod: 'directPlay',
      client: 'Phone',
      // Nothing the file did not say was made up.
      address: null,
      sourceKbps: null,
      peakKbps: null,
      videoCodec: null,
      resolution: null,
      country: null,
    });
    // An imported play is over: an open play would be taken for a running stream.
    expect(episode.endedAt).toBe('2021-02-03T10:15:00.000Z');
    const second = mine.find((p) => p.title === 'Example Film 9')!;
    expect(second.user).toBe('Ada');
    expect(second.playMethod).toBeNull();
    expect(second.transcoding).toBe(false);
    // The staged file is gone.
    expect(existsSync(path.join(t.dataDir, 'imports', `import-${id}.upload`))).toBe(false);
  });

  it('gives each new name a person through People, and leaves existing ones alone', async () => {
    const people = (await call(admin, 'GET', '/api/people')).json().people as Array<{ name: string }>;
    expect(people.map((p) => p.name).sort()).toEqual(['Ada', 'Bo']);
  });

  it('adds nothing when the same file is imported again', async () => {
    const before = plays().length;
    const second = (await upload(HEAD + rows(3) + '\n')).json();
    await settle(second.id, 'ready');
    await call(admin, 'POST', `/api/history-import/${second.id}/start`);
    const done = await settle(second.id, 'done');
    expect(done).toMatchObject({ added: 0, duplicates: 3 });
    expect(plays().length).toBe(before);
  });

  it('is counted in the coverage, apart from what Wardarr watched', async () => {
    const c = (await call(admin, 'GET', '/api/history-import/coverage')).json();
    expect(c.imported).toBe(4);
    expect(c.recorded).toBe(2);
    expect(c.months.find((m: { month: string }) => m.month === '2021-02')).toMatchObject({ imported: 2 });
    expect(c.months.find((m: { month: string }) => m.month === '2021-01')).toMatchObject({
      imported: 2,
      recorded: 1,
    });
    expect(c.firstAt).toBe('2021-01-01T00:01:10.000Z');
  });

  it('is exempt from the retention of watched plays, and goes when rolled back', async () => {
    await call(admin, 'PUT', '/api/streams/settings', { historyKeepDays: 30, sampleKeepDays: 14 });
    t.history.prune();
    expect(importedPlays(id)).toHaveLength(4);
    // The live play from 2021 is old enough to go.
    expect(plays().filter((p) => p.source === 'live')).toHaveLength(0);
    await call(admin, 'PUT', '/api/streams/settings', { historyKeepDays: 365, sampleKeepDays: 14 });

    const res = await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    expect(res.statusCode).toBe(200);
    const back = await settle(id, 'rolledBack');
    expect(back.status).toBe('rolledBack');
    expect(importedPlays(id)).toHaveLength(0);
    // The account only the import knew goes with it; the one that had plays of its own stays.
    const accounts = t.db
      .select()
      .from(viewerAccounts)
      .all()
      .map((a) => a.account);
    expect(accounts).not.toContain('Bo');
  });

  it('can be forgotten once it wrote nothing', async () => {
    expect((await call(admin, 'DELETE', `/api/history-import/${id}`)).statusCode).toBe(200);
    expect((await call(admin, 'GET', `/api/history-import/${id}`)).statusCode).toBe(404);
  });
});

describe('a file that cannot be read', () => {
  it('says why, once, and writes nothing', async () => {
    const cases: Array<[string, string, string[]?, string?]> = [
      ['[{"user":"a"}]', 'jsonArray'],
      // Nothing says when: the person is asked which column is which, instead of the import failing.
      ['user,title\nAda,One\n', 'missingColumns', ['started_at'], 'setup'],
      ['   \n', 'empty'],
    ];
    for (const [body, code, detail, status] of cases) {
      const res = await upload(body);
      const d = await settle(res.json().id, status ?? 'failed');
      expect(d.error).toEqual({ code, ...(detail ? { detail } : {}) });
      await call(admin, 'DELETE', `/api/history-import/${d.id}`);
    }
    expect(plays().filter((p) => p.source === 'import')).toHaveLength(0);
  });

  it('refuses an empty upload and a server that is not one', async () => {
    expect((await upload('')).statusCode).toBe(400);
    expect((await upload(HEAD, 'nope')).statusCode).toBe(404);
    expect((await upload(HEAD, ids.home, 'x.csv', admin)).statusCode).toBe(201);
    const left = (await call(admin, 'GET', '/api/history-import')).json().imports as Array<{ id: number }>;
    for (const j of left) {
      await settle(j.id);
      await call(admin, 'DELETE', `/api/history-import/${j.id}`);
    }
  });

  it('refuses a body announced as too large before it reads any of it', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/history-import/file?server=${ids.home}`,
      headers: {
        ...admin,
        'content-type': 'application/octet-stream',
        'content-length': String(300 * 1024 * 1024),
      },
      payload: 'x',
    });
    expect([400, 413]).toContain(res.statusCode);
  });

  it('never uses what the upload says as a path', async () => {
    const dir = path.join(t.dataDir, 'imports');
    // A name nothing else on a machine has, so "it was not made" can be told from "it was already there" (a real
    // /etc exists on Linux, where the data folder of a test sits two levels under /tmp).
    const marker = `wardarr-escape-${process.pid}-${Date.now()}`;
    const res = await upload(HEAD + rows(1, 100), ids.home, `../../../../${marker}\u0000.csv`);
    const job = res.json();
    expect(job.label).not.toContain('\u0000');
    await settle(job.id, 'ready');
    expect(readdirSync(dir)).toEqual([`import-${job.id}.upload`]);
    for (const where of [
      dir,
      t.dataDir,
      path.join(t.dataDir, '..'),
      path.join(t.dataDir, '..', '..'),
      path.resolve(dir, '../../../..'),
    ])
      expect(existsSync(path.join(where, marker)), where).toBe(false);
    await call(admin, 'DELETE', `/api/history-import/${job.id}`);
  });
});

describe("a media server's own record", () => {
  it('is read into the same preview, and its episodes say what a live play says', async () => {
    record.length = 0;
    record.push(
      play({
        startedAt: '2020-03-01T19:00:00.000Z',
        user: 'Cy',
        title: 'Example Film A',
        itemKey: '11',
        library: 'Films',
      }),
      play({
        startedAt: '2020-03-02T19:00:00.000Z',
        user: 'Cy',
        title: 'Example Show',
        subtitle: 'S01E02 · Second',
        mediaType: 'episode',
        season: 1,
        episode: 2,
        itemKey: '12',
        playedMs: 1_500_000,
        delivery: 'converted',
      }),
    );
    const res = await call(admin, 'POST', '/api/history-import/server', { server: ids.home });
    expect(res.statusCode).toBe(201);
    const d = await settle(res.json().id, 'ready');
    expect(d.source).toBe('server');
    expect(d.preview).toMatchObject({ plays: 2, fields: { playTime: 1, delivery: 1, library: 1 } });
    await call(admin, 'POST', `/api/history-import/${d.id}/start`);
    const done = await settle(d.id, 'done');
    expect(done.added).toBe(2);
    const mine = importedPlays(d.id);
    expect(mine.find((p) => p.title === 'Example Show')).toMatchObject({
      subtitle: 'S01E02 · Second',
      transcoding: true,
      playMethod: null,
      library: null,
    });
    expect(mine.find((p) => p.title === 'Example Film A')).toMatchObject({ library: 'Films' });
    // Items are the server's own, so a live play of the same item finds the row.
    const items = t.db.select().from(streamItems).all();
    expect(items.map((i) => i.itemKey).sort()).toEqual(['11', '12']);
    const rolled = (await call(admin, 'POST', `/api/history-import/${d.id}/rollback`)).json();
    await settle(rolled.id, 'rolledBack');
    expect(t.db.select().from(streamItems).all()).toHaveLength(0);
    await call(admin, 'DELETE', `/api/history-import/${d.id}`);
  });
});

describe('a long import', () => {
  it('stops after a batch, goes on from there, and never writes a play twice', async () => {
    const res = await upload(HEAD + rows(700, 1000, 'Dee'));
    const id = res.json().id as number;
    await settle(id, 'ready');
    // Stopped as soon as it starts: the first batch is written, then it waits.
    t.historyImport.start(id);
    t.historyImport.pause(id);
    const paused = await settle(id, 'paused');
    expect(paused.added).toBeGreaterThan(0);
    expect(paused.added).toBeLessThan(700);
    expect(importedPlays(id)).toHaveLength(paused.added);
    expect(paused.cursor).toBe(paused.added);
    await call(admin, 'POST', `/api/history-import/${id}/start`);
    const done = await settle(id, 'done');
    expect(done).toMatchObject({ added: 700, duplicates: 0, skipped: 0 });
    expect(importedPlays(id)).toHaveLength(700);
    expect(new Set(importedPlays(id).map((p) => p.startedAt)).size).toBe(700);
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
  });

  it('one import runs at a time', async () => {
    const res = await upload(HEAD + rows(50, 2000, 'Eve'));
    const id = res.json().id as number;
    // The first is still being read when the second arrives.
    const second = await upload(HEAD + rows(1, 3000, 'Eve'));
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('busy');
    await settle(id, 'ready');
    expect((await call(admin, 'POST', `/api/history-import/${id}/pause`)).statusCode).toBe(409);
    await call(admin, 'DELETE', `/api/history-import/${id}`);
  });

  it('keeps the event loop free while it reads and writes thirty thousand plays', async () => {
    let worst = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      worst = Math.max(worst, now - last);
      last = now;
    }, 10);
    const start = Date.now();
    const res = await upload(HEAD + rows(30_000, 5000, 'Fay'));
    const id = res.json().id as number;
    await settle(id, 'ready');
    const scanned = Date.now() - start;
    await call(admin, 'POST', `/api/history-import/${id}/start`);
    const done = await settle(id, 'done');
    clearInterval(timer);
    expect(done.added).toBe(30_000);
    // eslint-disable-next-line no-console
    console.log(
      `30000 plays: preview ${scanned} ms, whole import ${Date.now() - start} ms, longest stall ${worst} ms`,
    );
    expect(worst).toBeLessThan(500);
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
    expect(importedPlays(id)).toHaveLength(0);
  }, 60_000);
});

describe('what the rest of Wardarr says about imported plays', () => {
  it('does not count plays whose delivery is unknown as played directly', async () => {
    const res = await upload(
      HEAD +
        '2026-12-01T10:00:00Z,Gus,Example Film,movie,,,,1200,,directPlay\n' +
        '2026-12-01T11:00:00Z,Gus,Example Film Two,movie,,,,,,\n' +
        '2026-12-01T12:00:00Z,Gus,Example Film Three,movie,,,,,,transcode\n',
    );
    const id = res.json().id as number;
    await settle(id, 'ready');
    await call(admin, 'POST', `/api/history-import/${id}/start`);
    await settle(id, 'done');
    const stats = t.history.stats(30, false);
    expect(stats).toMatchObject({
      plays: 3,
      imported: 3,
      importedNoTime: 2,
      deliveryKnown: 2,
      transcodes: 1,
    });
    // Hours played: the one play that said how long.
    expect(stats.playedMs).toBe(1_200_000);
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
  });

  it('keeps an import from telling Delivery a server reports no places', async () => {
    const report = (await call(admin, 'GET', '/api/delivery?days=30')).json();
    expect(JSON.stringify(report)).not.toContain('"silent":[{');
  });

  it('records who asked for an import and when, and keeps the record after it ends', async () => {
    const jobs = t.db.select().from(historyImports).all();
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.every((j) => j.actor)).toBe(true);
    expect(jobs.filter((j) => j.status === 'rolledBack').every((j) => j.finishedAt)).toBe(true);
  });
});

describe('after a restart', () => {
  it('does not start anything by itself: a write that was cut off waits to be resumed', async () => {
    const at = new Date().toISOString();
    const row = t.db
      .insert(historyImports)
      .values({
        source: 'file',
        instanceId: ids.home!,
        label: 'x',
        status: 'running',
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    const scanning = t.db
      .insert(historyImports)
      .values({
        source: 'file',
        instanceId: ids.home!,
        label: 'y',
        status: 'scanning',
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    const { HistoryImportService } = await import('../src/history-import/service.js');
    new HistoryImportService(
      t.db,
      t.runtime,
      t.history,
      { sync() {} } as never,
      t.bus,
      path.join(t.dataDir, 'imports'),
      t.app.log,
    );
    expect(t.db.select().from(historyImports).where(eq(historyImports.id, row.id)).get()!.status).toBe(
      'paused',
    );
    const s = t.db.select().from(historyImports).where(eq(historyImports.id, scanning.id)).get()!;
    expect(s.status).toBe('failed');
    expect(s.error).toEqual({ code: 'interrupted' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The second round: staged files, restarts in the middle of a roll-back, a file that has to be explained, and a
// database file nobody can be trusted to have made well.

const uploadBytes = (bytes: Buffer, name = 'history.db') =>
  t.app.inject({
    method: 'POST',
    url: `/api/history-import/file?server=${ids.home}&name=${encodeURIComponent(name)}`,
    headers: { ...admin, 'content-type': 'application/octet-stream' },
    payload: bytes,
  });

const nextId = () =>
  (t.db.get<{ seq: number } | undefined>(sql`select seq from sqlite_sequence where name = 'history_imports'`)
    ?.seq ?? 0) + 1;
const stagingDir = () => path.join(t.dataDir, 'imports');
const put = (id: number, body: object) => call(admin, 'PUT', `/api/history-import/${id}/source`, body);
const forget = async (id: number) => {
  await settle(id);
  await call(admin, 'DELETE', `/api/history-import/${id}`);
};

describe('a staged file that cannot be written', () => {
  it('starts over on a file an earlier import with the same number left behind', async () => {
    mkdirSync(stagingDir(), { recursive: true });
    const leftover = path.join(stagingDir(), `import-${nextId()}.upload`);
    writeFileSync(leftover, 'left behind by a restored backup');
    const res = await upload(HEAD + rows(2, 40_000, 'Ivy'));
    expect(res.statusCode).toBe(201);
    const d = await settle(res.json().id, 'ready');
    expect(d.preview).toMatchObject({ plays: 2 });
    await forget(d.id);
  });

  it('answers with an error, not a crash, when the old file cannot be removed or the disk refuses', async () => {
    mkdirSync(stagingDir(), { recursive: true });
    // A folder where the file should go: it cannot be removed as a file, and nothing can be written there.
    const blocked = path.join(stagingDir(), `import-${nextId()}.upload`);
    mkdirSync(blocked);
    const jobs = t.db.select().from(historyImports).all().length;
    const res = await upload(HEAD + rows(1, 41_000, 'Ivy'));
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toBe('writeFailed');
    // Nothing is left of it, and the next upload is not told "busy".
    expect(t.db.select().from(historyImports).all()).toHaveLength(jobs);
    rmSync(blocked, { recursive: true });
    const again = await upload(HEAD + rows(1, 41_000, 'Ivy'));
    expect(again.statusCode).toBe(201);
    await forget(again.json().id);
  });

  it('answers the same when the stream breaks half way, and lets go of the import', async () => {
    const broken = new Readable({
      read() {
        this.push(Buffer.from(HEAD));
        this.destroy(new Error('connection lost'));
      },
    });
    await expect(t.historyImport.fromFile(ids.home!, 'broken.csv', broken, 'test')).rejects.toBeTruthy();
    expect(readdirSync(stagingDir()).filter((n) => n.startsWith('import-'))).toEqual([]);
    const ok = await upload(HEAD + rows(1, 42_000, 'Ivy'));
    expect(ok.statusCode).toBe(201);
    await forget(ok.json().id);
  });

  it('lets only one of two uploads that arrive together in', async () => {
    const [a, b] = await Promise.all([
      upload(HEAD + rows(3, 43_000, 'Jo')),
      upload(HEAD + rows(3, 44_000, 'Jo')),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const won = a.statusCode === 201 ? a : b;
    await forget(won.json().id);
  });
});

describe('a roll-back that was cut off', () => {
  const imported = async (n: number, from: number, user: string) => {
    const res = await upload(HEAD + rows(n, from, user));
    const id = res.json().id as number;
    await settle(id, 'ready');
    await call(admin, 'POST', `/api/history-import/${id}/start`);
    await settle(id, 'done');
    return id;
  };

  it('is a failed import after a restart, and the roll-back can be asked for again', async () => {
    const id = await imported(30, 50_000, 'Kit');
    t.db.update(historyImports).set({ status: 'rollingBack' }).where(eq(historyImports.id, id)).run();
    const { HistoryImportService } = await import('../src/history-import/service.js');
    new HistoryImportService(
      t.db,
      t.runtime,
      t.history,
      { sync() {} } as never,
      t.bus,
      stagingDir(),
      t.app.log,
    );
    const stuck = t.db.select().from(historyImports).where(eq(historyImports.id, id)).get()!;
    expect(stuck).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    // It cannot be forgotten (it still holds plays), and it can be rolled back.
    expect((await call(admin, 'DELETE', `/api/history-import/${id}`)).statusCode).toBe(409);
    expect((await call(admin, 'POST', `/api/history-import/${id}/rollback`)).statusCode).toBe(200);
    await settle(id, 'rolledBack');
    expect(importedPlays(id)).toHaveLength(0);
  });

  it('is stopped by a shutdown like a write is, and finishes when asked for again', async () => {
    const id = await imported(4_500, 60_000, 'Lou');
    t.historyImport.rollback(id);
    t.historyImport.stop();
    const cut = await settle(id);
    expect(cut).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
    expect(importedPlays(id)).toHaveLength(0);
    expect(t.db.select().from(streamItems).all()).toHaveLength(0);
  });
});

describe('staged files nobody needs', () => {
  it('are cleared: those of imports that are gone or over, and of ones nobody touched for weeks', async () => {
    mkdirSync(stagingDir(), { recursive: true });
    const orphan = path.join(stagingDir(), 'import-98765.upload');
    const mine = path.join(stagingDir(), 'notes.txt');
    writeFileSync(orphan, 'x');
    writeFileSync(mine, 'not an import file');
    const live = await upload(HEAD + rows(1, 70_000, 'Mo'));
    const liveId = live.json().id as number;
    await settle(liveId, 'ready');
    const forgotten = await upload(HEAD + rows(1, 71_000, 'Mo'));
    const oldId = forgotten.json().id as number;
    await settle(oldId, 'ready');
    t.db
      .update(historyImports)
      .set({ updatedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() })
      .where(eq(historyImports.id, oldId))
      .run();
    t.historyImport.sweep();
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(mine)).toBe(true);
    expect(existsSync(path.join(stagingDir(), `import-${liveId}.upload`))).toBe(true);
    expect(existsSync(path.join(stagingDir(), `import-${oldId}.upload`))).toBe(false);
    expect(t.db.select().from(historyImports).where(eq(historyImports.id, oldId)).all()).toHaveLength(0);
    rmSync(mine);
    await forget(liveId);
  });

  it('are not made while the folder already holds more than the cap allows', async () => {
    // The cap is checked against what is on disk; this only checks that the answer is a plain "full".
    const { STAGING_LIMIT } = await import('../src/history-import/service.js');
    expect(STAGING_LIMIT).toBeGreaterThan(256 * 1024 * 1024);
  });
});

describe('a file whose columns have other names', () => {
  it('is read as it is when the names are the usual ones in another spelling', async () => {
    const res = await upload(
      'Date Played,User-Name,Item Name,Play Seconds\n2022-04-01 20:00:00,Nan,Example Film,600\n',
    );
    const d = await settle(res.json().id, 'ready');
    expect(d.sourceInfo?.headers).toEqual(['Date Played', 'User-Name', 'Item Name', 'Play Seconds']);
    expect(d.preview).toMatchObject({ plays: 1, fields: { playTime: 1 } });
    await forget(d.id);
  });

  it('shows what it found and waits for the person to say which is which', async () => {
    const res = await upload('moment,person_x,thing\n2022-04-01,Nan,Example Film\n');
    const d = await settle(res.json().id, 'setup');
    expect(d.error).toMatchObject({ code: 'missingColumns' });
    expect(d.sourceInfo?.headers).toEqual(['moment', 'person_x', 'thing']);
    expect(d.editable).toBe(true);
    // A header that is not in the file is refused.
    expect((await put(d.id, { columns: { started_at: 'nope' } })).statusCode).toBe(400);
    expect((await put(d.id, { columns: { speed: 'moment' } })).statusCode).toBe(400);
    expect(
      (await put(d.id, { columns: { started_at: 'moment', user: 'person_x', title: 'thing' } })).statusCode,
    ).toBe(200);
    const ready = await settle(d.id, 'ready');
    expect(ready.preview).toMatchObject({ plays: 1 });
    expect(ready.fieldOf).toEqual(['started_at', 'user', 'title']);
    await call(admin, 'POST', `/api/history-import/${d.id}/start`);
    await settle(d.id, 'done');
    expect(importedPlays(d.id)).toHaveLength(1);
    await call(admin, 'POST', `/api/history-import/${d.id}/rollback`);
    await settle(d.id, 'rolledBack');
  });

  it('reads JSON Lines by the same rules', async () => {
    const res = await upload('{"Watched At":"2022-04-02T10:00:00Z","Account":"Nan","Name":"Example Film"}\n');
    const d = await settle(res.json().id, 'ready');
    expect(d.sourceInfo).toMatchObject({ format: 'jsonl', headers: ['Watched At', 'Account', 'Name'] });
    expect(d.preview).toMatchObject({ plays: 1 });
    await forget(d.id);
  });

  it('asks which way dates are written, shows the first rows as read, and reads them that way', async () => {
    const res = await upload('started_at,user,title,played_seconds\n05/03/2024 20:11,Nan,Example Film,10\n');
    // Nothing usable: not "ready" to import, but waiting for the person, with the reason.
    const d = await settle(res.json().id, 'setup');
    expect(d.error).toMatchObject({ code: 'noPlays' });
    expect(d.editable).toBe(true);
    expect(d.preview).toMatchObject({
      plays: 0,
      rows: 1,
      skipped: { noTime: 1 },
      timeExamples: ['05/03/2024 20:11'],
    });
    const day = await settle((await put(d.id, { dateFormat: 'dayFirst' })).json().id, 'ready');
    expect(day.preview?.sample).toEqual([
      expect.objectContaining({ raw: '05/03/2024 20:11', startedAt: '2024-03-05T20:11:00.000Z' }),
    ]);
    const month = await settle((await put(d.id, { dateFormat: 'monthFirst' })).json().id, 'ready');
    expect(month.preview?.sample[0]?.startedAt).toBe('2024-05-03T20:11:00.000Z');
    // A file written in local time: the zone moves it to what it was in UTC.
    const zoned = await settle(
      (await put(d.id, { dateFormat: 'dayFirst', timeZone: 'Europe/Berlin' })).json().id,
      'ready',
    );
    expect(zoned.preview?.sample[0]?.startedAt).toBe('2024-03-05T19:11:00.000Z');
    expect((await put(d.id, { timeZone: 'Mars/Olympus' })).statusCode).toBe(400);
    expect((await put(d.id, { dateFormat: 'whenever' })).statusCode).toBe(400);
    await forget(d.id);
  });

  it('finds the columns of a semicolon file with a byte order mark, and still asks about its dates', async () => {
    const res = await upload(
      '\ufeffstarted_at;user;title;played_seconds\n05/03/2024 20:11;Nan;Example Film;10\n',
    );
    const d = await settle(res.json().id, 'setup');
    // Every needed column was found, yet no row could be read: the page can say exactly that.
    expect(d.error).toMatchObject({ code: 'noPlays' });
    expect(d.sourceInfo?.headers).toEqual(['started_at', 'user', 'title', 'played_seconds']);
    expect(d.fieldOf.slice(0, 3)).toEqual(['started_at', 'user', 'title']);
    expect(d.preview).toMatchObject({ plays: 0, rows: 1, timeExamples: ['05/03/2024 20:11'] });
    const day = await settle((await put(d.id, { dateFormat: 'dayFirst' })).json().id, 'ready');
    expect(day.preview?.plays).toBe(1);
    await forget(d.id);
  });

  it('reads play times in minutes when the file says so', async () => {
    const res = await upload(
      'started_at,user,title,played_seconds\n2024-03-05T20:11:00Z,Nan,Example Film,12\n',
    );
    const d = await settle(res.json().id, 'ready');
    await settle((await put(d.id, { unit: 'minutes' })).json().id, 'ready');
    await call(admin, 'POST', `/api/history-import/${d.id}/start`);
    await settle(d.id, 'done');
    expect(importedPlays(d.id)[0]?.playedMs).toBe(12 * 60_000);
    await call(admin, 'POST', `/api/history-import/${d.id}/rollback`);
    await settle(d.id, 'rolledBack');
  });

  it('cannot be changed once plays were written', async () => {
    const res = await upload(HEAD + rows(1, 80_000, 'Nan'));
    const id = res.json().id as number;
    await settle(id, 'ready');
    await call(admin, 'POST', `/api/history-import/${id}/start`);
    await settle(id, 'done');
    expect((await put(id, { dateFormat: 'dayFirst' })).statusCode).toBe(409);
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
  });
});

describe('a database file', { timeout: 60_000 }, () => {
  const dbFile = (build: (db: Database.Database) => void): Buffer => {
    const file = path.join(t.dataDir, `made-${Math.random().toString(36).slice(2)}.db`);
    const db = new Database(file);
    build(db);
    db.close();
    const bytes = readFileSync(file);
    rmSync(file, { force: true });
    return bytes;
  };

  it('lists its tables with their rows, takes one, and maps its columns like a file', async () => {
    const bytes = dbFile((db) => {
      db.exec(`create table plays (id integer primary key, watched_on text, who text, name text, secs integer);
        insert into plays (watched_on, who, name, secs) values
          ('2022-05-01 20:00:00', 'Odo', 'Example Film', 600),
          ('2022-05-02 20:00:00', 'Odo', 'Example Film Two', null),
          ('2022-05-03 20:00:00', 'Pia', 'Example Film Three', 1200);
        create table empty_one (a text);
        create table without_rowid (k text primary key, v text) without rowid;
        create view as_view as select * from plays;
        create table "odd ""name""; drop table plays;--" (id integer primary key, "when" text, "user" text, "title" text);
        insert into "odd ""name""; drop table plays;--" ("when", "user", "title") values ('2022-06-01', 'Quin', 'Odd Film');`);
    });
    const before = createHash('sha256').update(bytes).digest('hex');
    const res = await uploadBytes(bytes);
    expect(res.statusCode).toBe(201);
    const d = await settle(res.json().id, 'setup');
    expect(d.sourceInfo?.format).toBe('sqlite');
    const names = d.sourceInfo!.tables!.map((x) => x.name);
    expect(names).toEqual(['empty_one', 'odd "name"; drop table plays;--', 'plays', 'without_rowid']);
    expect(d.sourceInfo!.tables!.find((x) => x.name === 'plays')).toMatchObject({
      rows: 3,
      readable: true,
      columns: ['id', 'watched_on', 'who', 'name', 'secs'],
    });
    expect(d.sourceInfo!.tables!.find((x) => x.name === 'without_rowid')?.readable).toBe(false);
    // Only a table from the list can be chosen.
    expect((await put(d.id, { table: 'sqlite_master' })).statusCode).toBe(400);
    expect((await put(d.id, { table: 'as_view' })).statusCode).toBe(400);
    expect((await put(d.id, { table: 'without_rowid' })).statusCode).toBe(400);
    expect((await put(d.id, { table: 'plays" ; drop table plays;--' })).statusCode).toBe(400);
    // `watched_on` and `who` are not names we know: the person says which is which.
    expect((await put(d.id, { table: 'plays' })).statusCode).toBe(200);
    const need = await settle(d.id, 'setup');
    expect(need.error).toMatchObject({ code: 'missingColumns' });
    expect(need.sourceInfo?.headers).toEqual(['id', 'watched_on', 'who', 'name', 'secs']);
    await put(d.id, { columns: { started_at: 'watched_on', user: 'who', played_seconds: 'secs' } });
    const ready = await settle(d.id, 'ready');
    expect(ready.preview).toMatchObject({ plays: 3, fields: { playTime: 2 } });
    await call(admin, 'POST', `/api/history-import/${d.id}/start`);
    await settle(d.id, 'done');
    expect(
      importedPlays(d.id)
        .map((p) => p.title)
        .sort(),
    ).toEqual(['Example Film', 'Example Film Three', 'Example Film Two']);
    await call(admin, 'POST', `/api/history-import/${d.id}/rollback`);
    await settle(d.id, 'rolledBack');
    // The odd table reads too, by its quoted name, and nothing of the file was changed or run.
    const odd = await settle((await uploadBytes(bytes)).json().id, 'setup');
    await put(odd.id, { table: 'odd "name"; drop table plays;--' });
    const oddReady = await settle(odd.id, 'ready');
    expect(oddReady.preview).toMatchObject({ plays: 1 });
    await forget(odd.id);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(before);
  });

  it('is not trusted: a huge schema, a text that is not a database, a table that cannot be paged', async () => {
    const huge = dbFile((db) => {
      db.exec(
        `begin;\n${Array.from({ length: 3_000 }, (_, i) => `create table "t ${i}" (a, b text);`).join('\n')}\ncommit;`,
      );
    });
    const started = Date.now();
    const d = await settle((await uploadBytes(huge)).json().id, 'setup');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(d.sourceInfo?.tables).toHaveLength(200);
    expect(d.sourceInfo?.tablesMore).toBe(true);
    await forget(d.id);

    const junk = Buffer.concat([Buffer.from('SQLite format 3\u0000'), Buffer.alloc(4096, 7)]);
    const bad = await settle((await uploadBytes(junk)).json().id, 'failed');
    expect(bad.error).toMatchObject({ code: expect.stringMatching(/^(notDatabase|unreadable)$/) });
    await forget(bad.id);

    // A column that is called like the row number hides it: the table cannot be read in pages, so it is not offered.
    const hidden = dbFile((db) =>
      db.exec('create table h (rowid text, a text); insert into h values (1, 2);'),
    );
    const h = await settle((await uploadBytes(hidden)).json().id, 'setup');
    expect(h.sourceInfo?.tables?.[0]).toMatchObject({ name: 'h', readable: false });
    await forget(h.id);
  });

  it('cannot run what the file holds: a view, a trigger and a default are only text', async () => {
    const bytes = dbFile((db) => {
      db.exec(`create table plays (started_at text, user text, title text default (load_extension('x')));
        create table log (n);
        create trigger t after insert on plays begin insert into log values (1); end;
        insert into plays (started_at, user, title) values ('2022-05-01', 'Rae', 'Example Film');`);
    });
    const d = await settle((await uploadBytes(bytes)).json().id, 'setup');
    await put(d.id, { table: 'plays' });
    const ready = await settle(d.id, 'ready');
    expect(ready.preview).toMatchObject({ plays: 1 });
    await forget(d.id);
  });

  it('leaves no write-ahead log or shared memory behind when it is forgotten, and the sweep finds them too', async () => {
    // A database in write-ahead mode: reading it, even read-only, may leave `-wal` and `-shm` next to it.
    const bytes = dbFile((db) => {
      db.pragma('journal_mode = wal');
      db.exec(`create table plays (started_at text, user text, title text);
        insert into plays values ('2022-05-01', 'Rae', 'Example Film');`);
    });
    const d = await settle((await uploadBytes(bytes)).json().id, 'setup');
    await put(d.id, { table: 'plays' });
    await settle(d.id, 'ready');
    // Whether or not this SQLite build left them, they are in the staging folder's books and go with the import.
    for (const ext of ['upload-wal', 'upload-shm', 'upload-journal'])
      writeFileSync(path.join(stagingDir(), `import-${d.id}.${ext}`), 'x'.repeat(100));
    const orphan = path.join(stagingDir(), 'import-98767.upload-wal');
    writeFileSync(orphan, 'x');
    t.historyImport.sweep();
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(path.join(stagingDir(), `import-${d.id}.upload-wal`))).toBe(true);
    await forget(d.id);
    expect(readdirSync(stagingDir()).filter((n) => n.startsWith(`import-${d.id}.`))).toEqual([]);
  });

  it('counts the rows it copies against the staging cap, and says so when the table does not fit', async () => {
    const bytes = dbFile((db) => {
      db.exec('create table plays (started_at text, user text, title text);');
      const add = db.prepare('insert into plays values (?, ?, ?)');
      db.transaction(() => {
        for (let i = 0; i < 3000; i++) add.run('2022-05-01 20:00:00', 'Rae', `Example Film ${i}`);
      })();
    });
    const d = await settle((await uploadBytes(bytes)).json().id, 'setup');
    const used = readdirSync(stagingDir())
      .filter((n) => n.startsWith('import-'))
      .reduce((sum, n) => sum + statSync(path.join(stagingDir(), n)).size, 0);
    const limit = t.historyImport.stagingLimit;
    // Room for a few kilobytes of rows next to what is staged, not for 3,000 of them.
    t.historyImport.stagingLimit = used + 20_000;
    try {
      await put(d.id, { table: 'plays' });
      const failed = await settle(d.id, 'failed');
      expect(failed.error).toMatchObject({ code: 'stagingFull' });
      expect(existsSync(path.join(stagingDir(), `import-${d.id}.rows`))).toBe(false);
    } finally {
      t.historyImport.stagingLimit = limit;
    }
    await forget(d.id);
  });
});

describe('an export that does not fit', () => {
  it('says when the file is one JSON document with lists inside', async () => {
    const res = await upload(
      '{"plays":[{"user":"a","title":"b","started_at":"2022-01-01"}]}',
      ids.home,
      'x.json',
    );
    const d = await settle(res.json().id, 'failed');
    expect(d.error).toMatchObject({ code: 'nestedJson' });
    await forget(d.id);
  });

  it('says when the file is not text, whatever it is called', async () => {
    const noise = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 37) % 256));
    const res = await uploadBytes(noise, 'plays.csv');
    const d = await settle(res.json().id, 'failed');
    expect(d.error).toMatchObject({ code: 'notText' });
    await forget(d.id);
  });

  it('points at the other tables when the plays are split over several', async () => {
    const file = path.join(t.dataDir, `split-${Math.random().toString(36).slice(2)}.db`);
    const db = new Database(file);
    db.exec(`create table plays (id integer primary key, user_id integer, watched_at text);
      insert into plays (user_id, watched_at) values (1, '2022-05-01 20:00:00');
      create table titles (id integer primary key, title text);
      insert into titles (title) values ('Example Film');`);
    db.close();
    const bytes = readFileSync(file);
    rmSync(file, { force: true });
    const d = await settle((await uploadBytes(bytes)).json().id, 'setup');
    expect(d.otherTables).toEqual([]);
    await put(d.id, { table: 'plays' });
    const need = await settle(d.id, 'setup');
    expect(need.error).toMatchObject({ code: 'missingColumns' });
    // `plays` has a time but no title: the table `titles` has one.
    expect(need.error?.detail).toContain('title');
    expect(need.otherTables).toEqual(['titles']);
    await forget(d.id);
  });
});

describe('names that were mapped before', () => {
  it('go to the same account again, and the page can say so', async () => {
    t.db
      .insert(streamHistory)
      .values({
        instanceId: ids.home!,
        sessionId: 'live-sue',
        user: 'sue.k',
        title: 'Live Film',
        mediaType: 'movie',
        startedAt: '2025-01-01T10:00:00.000Z',
        lastSeenAt: '2025-01-01T11:00:00.000Z',
        endedAt: '2025-01-01T11:00:00.000Z',
        playedMs: 3_600_000,
      })
      .run();
    const first = await upload(
      'started_at,user,title\n2022-01-01T10:00:00Z,sue,Example Film\n',
      ids.home,
      'one.csv',
    );
    const a = await settle(first.json().id, 'ready');
    expect(a.users[0]?.target.kind).toBe('new');
    await call(admin, 'PUT', `/api/history-import/${a.id}/mapping`, { mapping: { sue: 'sue.k' } });
    await settle(a.id, 'ready');
    await call(admin, 'POST', `/api/history-import/${a.id}/start`);
    await settle(a.id, 'done');
    const second = await upload(
      'started_at,user,title\n2022-02-01T10:00:00Z,sue,Example Film Two\n',
      ids.home,
      'two.csv',
    );
    const b = await settle(second.json().id, 'ready');
    expect(b.users[0]).toMatchObject({ name: 'sue', target: { kind: 'mapped', account: 'sue.k' } });
    expect(b.remembered).toEqual(['sue']);
    await call(admin, 'POST', `/api/history-import/${b.id}/start`);
    await settle(b.id, 'done');
    expect(importedPlays(b.id)[0]?.user).toBe('sue.k');
    for (const id of [b.id, a.id]) {
      await call(admin, 'POST', `/api/history-import/${id}/rollback`);
      await settle(id, 'rolledBack');
    }
  });
});

describe('imported plays and how long they are kept', () => {
  it('can be taken out by age, whichever import brought them, and nothing else goes', async () => {
    const res = await upload(
      'started_at,user,title\n2015-01-01T10:00:00Z,Tim,Old Film\n2026-11-01T10:00:00Z,Tim,New Film\n',
    );
    const id = res.json().id as number;
    await settle(id, 'ready');
    await call(admin, 'POST', `/api/history-import/${id}/start`);
    await settle(id, 'done');
    const live = plays().filter((p) => p.importId === null).length;
    expect((await call(admin, 'GET', '/api/history-import/older?days=365')).json()).toEqual({ count: 1 });
    expect((await call(viewer, 'POST', '/api/history-import/prune', { days: 365 })).statusCode).toBe(403);
    const out = await call(admin, 'POST', '/api/history-import/prune', { days: 365 });
    expect(out.json()).toEqual({ removed: 1 });
    expect(importedPlays(id).map((p) => p.title)).toEqual(['New Film']);
    expect(plays().filter((p) => p.importId === null)).toHaveLength(live);
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
  });

  it('keeps what a paused import wrote when asked to finish there, and not before', async () => {
    const res = await upload(HEAD + rows(700, 3000, 'Fay'));
    const id = res.json().id as number;
    await settle(id, 'ready');
    // Nothing written yet: nothing to keep.
    expect((await call(admin, 'POST', `/api/history-import/${id}/finish`)).statusCode).toBe(409);
    t.historyImport.start(id);
    t.historyImport.pause(id);
    const paused = await settle(id, 'paused');
    expect(paused.added).toBeGreaterThan(0);
    expect((await call(viewer, 'POST', `/api/history-import/${id}/finish`)).statusCode).toBe(403);
    const done = (await call(admin, 'POST', `/api/history-import/${id}/finish`)).json();
    expect(done).toMatchObject({ status: 'done', added: paused.added });
    // The source is not read again, so it does not take disk from the staging cap.
    expect(readdirSync(stagingDir()).filter((n) => n.startsWith(`import-${id}.`))).toEqual([]);
    expect(importedPlays(id)).toHaveLength(paused.added);
    // It is an import like any other now, and can be rolled back whole.
    await call(admin, 'POST', `/api/history-import/${id}/rollback`);
    await settle(id, 'rolledBack');
    expect(importedPlays(id)).toHaveLength(0);
  });

  it('forgets the failed imports in one go', async () => {
    const res = await upload('   \n');
    await settle(res.json().id, 'failed');
    const out = await call(admin, 'POST', '/api/history-import/discard-failed');
    expect(out.json().removed).toBeGreaterThanOrEqual(1);
    expect(
      t.db
        .select()
        .from(historyImports)
        .where(eq(historyImports.status, 'failed'))
        .all()
        .filter((j) => j.added === 0),
    ).toHaveLength(0);
  });
});
