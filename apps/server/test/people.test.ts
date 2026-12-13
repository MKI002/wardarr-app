// People: accounts of one person across servers, suggestions with their
// evidence, merge and undo, and the join from plays to people. Plays are
// written straight into the history; servers and Seerr are fakes. All names
// are invented.
import { AdapterError, defineAdapter } from '@wardarr/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { streamDevices, streamHistory } from '../src/db/schema.js';
import { authHeaders, createTestApp, FAKE_KEY, setupAdmin } from './helpers.js';

/** Accounts whose profile picture the fake servers have, and the accounts asked for one. */
const pictures = new Set(['marlene_j']);
const asked: string[] = [];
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
    avatar: async (account: string) => {
      asked.push(account);
      if (!pictures.has(account)) throw new AdapterError('notFound', 'no picture');
      return { type: 'image/png' as const, body: new TextEncoder().encode('png-bytes') };
    },
  }),
});

const seerrUsers = [
  { id: 7, name: 'Marlene Example', aliases: ['marlene_p', 'marlene_j', 'Marlene Example'] },
  { id: 8, name: 'Ole', aliases: ['ole'] },
];
const fakeSeerr = defineAdapter({
  id: 'fakeseerr',
  name: 'Fake Seerr',
  category: 'requests',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [{ key: 'apiKey', kind: 'secret', label: 'fields.apiKey', required: true }],
  credentials: z.object({ apiKey: z.string().min(1) }),
  capabilities: ['requests'],
  create: () => ({
    testConnection: async () => ({ version: '2.0.0' }),
    users: async () => seerrUsers,
  }),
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

let n = 0;
const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(Date.now() - d * DAY).toISOString();
function play(instanceId: string, user: string, over: Partial<typeof streamHistory.$inferInsert> = {}) {
  t.db
    .insert(streamHistory)
    .values({
      instanceId,
      sessionId: `s${++n}`,
      user,
      title: `Example Film ${n}`,
      mediaType: 'movie',
      startedAt: daysAgo(1),
      lastSeenAt: daysAgo(1),
      endedAt: daysAgo(1),
      playedMs: 3_600_000,
      ...over,
    })
    .run();
}
function device(instanceId: string, key: string, name = 'Example Phone') {
  return t.db
    .insert(streamDevices)
    .values({ instanceId, deviceKey: key, name, firstSeenAt: daysAgo(5), lastSeenAt: daysAgo(1) })
    .returning({ id: streamDevices.id })
    .get().id;
}

const call = (
  headers: Record<string, string>,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) => t.app.inject({ method, url, headers, payload });
const get = async (url: string) => (await call(admin, 'GET', url)).json();

beforeAll(async () => {
  t = await createTestApp({ adapters: [fakeMedia, fakeSeerr] });
  admin = await setupAdmin(t);
  ids.plex = await add('fakemedia', 'Plex Home');
  ids.jf = await add('fakemedia', 'Jellyfin Attic');
  ids.seerr = await add('fakeseerr', 'Requests');

  // Marlene: two accounts under two names, Seerr knows both. Same phone on both servers.
  const phoneP = device(ids.plex!, 'id:phone-m');
  const phoneJ = device(ids.jf!, 'id:phone-m');
  play(ids.plex!, 'marlene_p', { deviceRef: phoneP, address: '203.0.113.5' });
  play(ids.plex!, 'marlene_p', { deviceRef: phoneP, address: '203.0.113.5', startedAt: daysAgo(3) });
  play(ids.jf!, 'marlene_j', { deviceRef: phoneJ, address: '203.0.113.5' });
  // Two people called Ole, one on each server, with nothing else in common.
  play(ids.plex!, 'Ole', { address: '198.51.100.20' });
  play(ids.jf!, 'ole', { address: '192.0.2.77' });
  // A household: one living-room TV used by three accounts on one server.
  const tv = device(ids.plex!, 'id:tv-living', 'Living room TV');
  for (const u of ['Mum', 'Dad', 'Kid']) play(ids.plex!, u, { deviceRef: tv, address: '192.168.1.40' }); // privacy-allow
  // Someone with a play too old for the default window.
  play(ids.jf!, 'ancient', { startedAt: daysAgo(200), endedAt: daysAgo(200) });

  const login = await t.app.inject({
    method: 'POST',
    url: '/api/users',
    headers: admin,
    payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
  });
  expect(login.statusCode).toBeLessThan(300);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-wardarr-request': '1' },
    payload: { username: 'viewer', password: 'viewer-password-1' },
  });
  viewer = authHeaders(res);
});
afterAll(async () => t.close());

type Person = {
  id: number;
  name: string;
  plays: number;
  accounts: Array<{ id: number; account: string; kind: string; label?: string | null }>;
  perServer: Record<string, { plays: number }>;
};
const byName = (people: Person[], name: string) => people.find((p) => p.name === name)!;

describe('who may see people', () => {
  it('is admin only: every route answers a normal user with 403', async () => {
    for (const [method, url] of [
      ['GET', '/api/people'],
      ['GET', '/api/people/suggestions'],
      ['GET', '/api/people/changes'],
      ['GET', '/api/people/1'],
      ['POST', '/api/people/merge'],
      ['POST', '/api/people/unlink'],
      ['POST', '/api/people/link-seerr'],
      ['POST', '/api/people/apart'],
      ['PUT', '/api/people/1/name'],
      ['DELETE', '/api/people/1'],
      ['POST', '/api/people/changes/1/undo'],
      ['GET', '/api/images/people/1'],
    ] as const) {
      const res = await call(viewer, method, url, method === 'GET' ? undefined : {});
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });
  it('shows the People page to admins when a media server is connected, and to no one else', async () => {
    expect((await call(admin, 'GET', '/api/capabilities')).json().tabs).toContain('people');
    expect((await call(viewer, 'GET', '/api/capabilities')).json().tabs).not.toContain('people');
  });
});

describe('people from plays', () => {
  it('gives each account a person of its own, once, and joins plays to them per server', async () => {
    const first = await get('/api/people?days=30');
    const again = await get('/api/people?days=30');
    expect(again.people).toHaveLength(first.people.length);
    // marlene_p, marlene_j, Ole, ole, Mum, Dad, Kid, ancient
    expect(first.people).toHaveLength(8);
    expect(first.hasPlays).toBe(true);
    const m = byName(first.people, 'marlene_p');
    expect(m.plays).toBe(2);
    expect(m.perServer[ids.plex!]!.plays).toBe(2);
    // Outside the window: the person is listed, without plays.
    expect(byName(first.people, 'ancient').plays).toBe(0);
    expect(first.servers.map((s: { id: string }) => s.id).sort()).toEqual([ids.plex, ids.jf].sort());
  });
  it('picks up accounts from plays that arrive later and keeps those whose plays are gone', async () => {
    play(ids.jf!, 'latecomer');
    expect(byName((await get('/api/people')).people, 'latecomer')).toBeTruthy();
    t.db.run(sql`delete from stream_history where user = 'latecomer'`);
    expect(byName((await get('/api/people')).people, 'latecomer').plays).toBe(0);
  });
  it('says nothing about addresses or device ids anywhere', async () => {
    const body = JSON.stringify([
      await get('/api/people'),
      await get('/api/people/suggestions'),
      await get(`/api/people/${byName((await get('/api/people')).people, 'marlene_p').id}`),
    ]);
    expect(body).not.toContain('203.0.113.5');
    expect(body).not.toContain('phone-m');
    expect(body).not.toContain('192.168.1.40'); // privacy-allow
  });
});

describe('suggestions', () => {
  it('suggests the two Marlene accounts with their reasons, and ranks it above the Oles', async () => {
    const { suggestions } = await get('/api/people/suggestions');
    const names = (s: { left: { name: string }; right: { name: string } }) =>
      [s.left.name, s.right.name].sort();
    const marlene = suggestions.find(
      (s: { left: { name: string }; right: { name: string } }) => names(s).join() === 'marlene_j,marlene_p',
    );
    expect(marlene.tier).toBe('strong');
    expect(marlene.evidence.map((e: { kind: string }) => e.kind)).toEqual(
      expect.arrayContaining(['seerr', 'device', 'address']),
    );
    const ole = suggestions.find(
      (s: { left: { name: string; kind: string }; right: { name: string; kind: string } }) =>
        names(s).join() === 'Ole,ole' && s.left.kind === 'viewer' && s.right.kind === 'viewer',
    );
    expect(ole.tier).toBe('possible');
    expect(ole.evidence.every((e: { kind: string }) => e.kind === 'name')).toBe(true);
    expect(suggestions.indexOf(marlene)).toBeLessThan(suggestions.indexOf(ole));
  });
  it('keeps looking at the plays Wardarr watched, however many recent plays an import brought', async () => {
    const phone = device(ids.plex!, 'id:phone-pat');
    const phoneJ = device(ids.jf!, 'id:phone-pat');
    play(ids.plex!, 'pat_a', { deviceRef: phone, address: '203.0.113.77', startedAt: daysAgo(30) });
    play(ids.jf!, 'pat_b', { deviceRef: phoneJ, address: '203.0.113.77', startedAt: daysAgo(30) });
    const at = daysAgo(1);
    const rows = Array.from({ length: 20_100 }, (_, i) => ({
      instanceId: ids.plex!,
      sessionId: `imp-bulk-${i}`,
      user: 'bulk_import',
      title: 'Example Film',
      mediaType: 'movie' as const,
      startedAt: new Date(Date.parse(at) + i * 1000).toISOString(),
      lastSeenAt: at,
      endedAt: at,
      playedMs: 0,
      source: 'import',
      importId: 9,
    }));
    for (let i = 0; i < rows.length; i += 1000)
      t.db
        .insert(streamHistory)
        .values(rows.slice(i, i + 1000))
        .run();
    const { suggestions } = await get('/api/people/suggestions');
    const pair = suggestions.find(
      (s: { left: { name: string }; right: { name: string } }) =>
        [s.left.name, s.right.name].sort().join() === 'pat_a,pat_b',
    );
    expect(pair?.evidence.map((e: { kind: string }) => e.kind)).toContain('device');
  });

  it('never offers the household accounts as one person', async () => {
    const { suggestions } = await get('/api/people/suggestions');
    const household = ['Mum', 'Dad', 'Kid'];
    expect(
      suggestions.filter(
        (s: { left: { name: string }; right: { name: string } }) =>
          household.includes(s.left.name) && household.includes(s.right.name),
      ),
    ).toEqual([]);
  });
  it('offers a Seerr user for the accounts it names, and links it only when asked', async () => {
    const { suggestions } = await get('/api/people/suggestions');
    const seerr = suggestions.filter(
      (s: { left: { kind: string }; right: { kind: string } }) =>
        s.left.kind === 'seerr' || s.right.kind === 'seerr',
    );
    expect(seerr.length).toBeGreaterThan(0);
    const people = (await get('/api/people')).people as Person[];
    expect(people.every((p) => p.accounts.every((a) => a.kind === 'media'))).toBe(true);
  });
});

describe('merge, unlink and undo', () => {
  let into = 0;
  let from = 0;
  let change = 0;

  it('merges two people into one with both accounts, plays across both servers, and nothing rewritten', async () => {
    const people = (await get('/api/people')).people as Person[];
    into = byName(people, 'marlene_p').id;
    from = byName(people, 'marlene_j').id;
    const before = t.db.all(sql`select count(*) as n from stream_history`) as Array<{ n: number }>;
    const res = await call(admin, 'POST', '/api/people/merge', { into, from });
    expect(res.statusCode).toBe(200);
    change = res.json().change.id;
    const merged = byName((await get('/api/people')).people, 'marlene_p');
    expect(merged.accounts.map((a) => a.account).sort()).toEqual(['marlene_j', 'marlene_p']);
    expect(merged.plays).toBe(3);
    expect(Object.keys(merged.perServer).sort()).toEqual([ids.plex, ids.jf].sort());
    expect((await get('/api/people')).people.some((p: Person) => p.name === 'marlene_j')).toBe(false);
    expect(t.db.all(sql`select count(*) as n from stream_history`)).toEqual(before);
  });

  it('shows one history and the devices behind it, with the household count', async () => {
    const p = await get(`/api/people/${into}?days=90`);
    expect(p.plays).toBe(3);
    expect(p.recent).toHaveLength(3);
    expect(p.devices).toHaveLength(2);
    expect(p.devices.every((d: { sharedWith: number }) => d.sharedWith === 0)).toBe(true);
    expect(p.perDay.reduce((s: number, d: { plays: number }) => s + d.plays, 0)).toBe(3);
    const mum = byName((await get('/api/people')).people, 'Mum');
    expect((await get(`/api/people/${mum.id}`)).devices[0].sharedWith).toBe(2);
  });

  it('logs the change, undoes it, and refuses to undo it twice', async () => {
    expect((await get('/api/people/changes')).changes[0]).toMatchObject({
      id: change,
      kind: 'merge',
      undoneAt: null,
      names: ['marlene_p', 'marlene_j'],
    });
    expect((await call(admin, 'POST', `/api/people/changes/${change}/undo`, {})).statusCode).toBe(200);
    const people = (await get('/api/people')).people as Person[];
    expect(byName(people, 'marlene_p').accounts).toHaveLength(1);
    expect(byName(people, 'marlene_j').plays).toBe(1);
    expect((await call(admin, 'POST', `/api/people/changes/${change}/undo`, {})).statusCode).toBe(409);
  });

  it('refuses an undo when later changes built on it', async () => {
    const people = (await get('/api/people')).people as Person[];
    const a = byName(people, 'marlene_p').id;
    const b = byName(people, 'marlene_j').id;
    const first = (await call(admin, 'POST', '/api/people/merge', { into: a, from: b })).json().change.id;
    // A later change takes an account of the merged person out again.
    const merged = byName((await get('/api/people')).people, 'marlene_p');
    const out = await call(admin, 'POST', '/api/people/unlink', {
      account: merged.accounts.find((x) => x.account === 'marlene_j')!.id,
    });
    expect(out.statusCode).toBe(200);
    const res = await call(admin, 'POST', `/api/people/changes/${first}/undo`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('changedSince');
  });

  it('takes an account out as a person of its own, and puts it back on undo; the last account of a person cannot leave', async () => {
    const ps = (await get('/api/people')).people as Person[];
    await call(admin, 'POST', '/api/people/merge', {
      into: byName(ps, 'marlene_p').id,
      from: byName(ps, 'marlene_j').id,
    });
    const big = byName((await get('/api/people')).people, 'marlene_p');
    expect(big.accounts).toHaveLength(2);
    const leaving = big.accounts.find((a) => a.account === 'marlene_j')!;
    const out = await call(admin, 'POST', '/api/people/unlink', { account: leaving.id });
    expect(out.statusCode).toBe(200);
    const after = (await get('/api/people')).people as Person[];
    expect(byName(after, 'marlene_j').accounts).toHaveLength(1);
    expect(after.find((p) => p.id === big.id)!.accounts).toHaveLength(1);
    expect((await call(admin, 'POST', '/api/people/unlink', { account: leaving.id })).statusCode).toBe(409);
    expect(
      (await call(admin, 'POST', `/api/people/changes/${out.json().change.id}/undo`, {})).statusCode,
    ).toBe(200);
    expect((await get('/api/people')).people.find((p: Person) => p.id === big.id).accounts).toHaveLength(2);
    // Put them apart again for the tests after this one.
    const again = (await get('/api/people')).people.find((p: Person) => p.id === big.id) as Person;
    await call(admin, 'POST', '/api/people/unlink', {
      account: again.accounts.find((a) => a.account === 'marlene_j')!.id,
      dontSuggest: false,
    });
  });

  it('renames a person and undoes the rename', async () => {
    const id = byName((await get('/api/people')).people, 'Dad').id;
    const res = await call(admin, 'PUT', `/api/people/${id}/name`, { name: 'Father Example' });
    expect(res.statusCode).toBe(200);
    expect(byName((await get('/api/people')).people, 'Father Example')).toBeTruthy();
    await call(admin, 'POST', `/api/people/changes/${res.json().change.id}/undo`, {});
    expect(byName((await get('/api/people')).people, 'Dad')).toBeTruthy();
    expect((await call(admin, 'PUT', `/api/people/${id}/name`, { name: '  ' })).statusCode).toBe(400);
  });

  it('rejects merging a person into themselves and unknown people', async () => {
    expect((await call(admin, 'POST', '/api/people/merge', { into: into, from: into })).statusCode).toBe(400);
    expect((await call(admin, 'POST', '/api/people/merge', { into: into, from: 99999 })).statusCode).toBe(
      404,
    );
    expect((await call(admin, 'GET', '/api/people/99999')).statusCode).toBe(404);
  });
});

describe('not the same person, and Seerr', () => {
  it('remembers "not the same person", and brings the suggestion back on undo', async () => {
    const { suggestions } = await get('/api/people/suggestions');
    const ole = suggestions.find(
      (s: { left: { name: string; kind: string }; right: { name: string; kind: string } }) =>
        [s.left.name, s.right.name].sort().join() === 'Ole,ole' &&
        s.left.kind === 'viewer' &&
        s.right.kind === 'viewer',
    );
    const res = await call(admin, 'POST', '/api/people/apart', { pairs: ole.pairs });
    expect(res.statusCode).toBe(200);
    const after = (await get('/api/people/suggestions')).suggestions;
    expect(after.some((s: { key: string }) => s.key === ole.key)).toBe(false);
    await call(admin, 'POST', `/api/people/changes/${res.json().change.id}/undo`, {});
    expect(
      (await get('/api/people/suggestions')).suggestions.some((s: { key: string }) => s.key === ole.key),
    ).toBe(true);
  });

  it('links a Seerr user to a person, once, and unlinks it again', async () => {
    const id = byName((await get('/api/people')).people, 'Ole').id;
    const link = await call(admin, 'POST', '/api/people/link-seerr', {
      viewer: id,
      instanceId: ids.seerr,
      externalId: 8,
    });
    expect(link.statusCode).toBe(200);
    const person = byName((await get('/api/people')).people, 'Ole');
    const seerr = person.accounts.find((a) => a.kind === 'seerr')!;
    expect(seerr).toBeTruthy();
    expect(
      (
        await call(admin, 'POST', '/api/people/link-seerr', {
          viewer: id,
          instanceId: ids.seerr,
          externalId: 8,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await call(admin, 'POST', '/api/people/link-seerr', {
          viewer: id,
          instanceId: ids.seerr,
          externalId: 999,
        })
      ).statusCode,
    ).toBe(404);
    const out = await call(admin, 'POST', '/api/people/unlink', { account: seerr.id });
    expect(out.statusCode).toBe(200);
    expect(byName((await get('/api/people')).people, 'Ole').accounts.every((a) => a.kind === 'media')).toBe(
      true,
    );
    // Undo of the unlink links it again.
    expect(
      (await call(admin, 'POST', `/api/people/changes/${out.json().change.id}/undo`, {})).statusCode,
    ).toBe(200);
    expect(byName((await get('/api/people')).people, 'Ole').accounts.some((a) => a.kind === 'seerr')).toBe(
      true,
    );
  });
});

describe('the join stays an index range', () => {
  it('answers for 200 000 plays by 600 accounts without reading them all', async () => {
    const s = await createTestApp({ adapters: [fakeMedia] });
    const h = await setupAdmin(s);
    const inst = (
      await s.app.inject({
        method: 'POST',
        url: '/api/instances',
        headers: h,
        payload: {
          adapter: 'fakemedia',
          name: 'Big',
          baseUrl: 'http://big.example.test',
          fields: { apiKey: FAKE_KEY },
        },
      })
    ).json().id as string;
    // Two years of plays, 200 000 rows, one insert.
    s.db.run(sql`
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 200000)
      insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, played_ms)
      select ${inst}, 's' || i, 'user' || (i % 600), 'Example Film', 'movie',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || (i % 730) || ' days', '-' || (i % 1440) || ' minutes'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 3600000
      from n
    `);
    const time = async (url: string) => {
      const t0 = performance.now();
      const res = await s.app.inject({ url, headers: h });
      expect(res.statusCode).toBe(200);
      return { ms: performance.now() - t0, body: res.json() };
    };
    await time('/api/people?days=30'); // includes the one-time account sync
    const warm = await time('/api/people?days=30');
    expect(warm.body.people).toHaveLength(600);
    const one = await time(`/api/people/${warm.body.people[0].id}?days=90`);
    expect((await time('/api/people/suggestions')).ms).toBeLessThan(3000);
    expect(warm.ms).toBeLessThan(1500);
    expect(one.ms).toBeLessThan(1500);
    await s.close();
  }, 60_000);

  it('lists 5000 people in well under a second: people are grouped once, not searched per person', async () => {
    const s = await createTestApp({ adapters: [fakeMedia] });
    const h = await setupAdmin(s);
    const inst = (
      await s.app.inject({
        method: 'POST',
        url: '/api/instances',
        headers: h,
        payload: {
          adapter: 'fakemedia',
          name: 'Wide',
          baseUrl: 'http://wide.example.test',
          fields: { apiKey: FAKE_KEY },
        },
      })
    ).json().id as string;
    s.db.run(sql`
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 10000)
      insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, played_ms)
      select ${inst}, 's' || i, 'viewer' || (i % 5000), 'Example Film', 'movie',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || (i % 20) || ' days'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 3600000
      from n
    `);
    await s.app.inject({ url: '/api/people?days=30', headers: h }); // the one-time sync
    const t0 = performance.now();
    const res = await s.app.inject({ url: '/api/people?days=30', headers: h });
    const ms = performance.now() - t0;
    expect(res.json().people).toHaveLength(5000);
    expect(ms).toBeLessThan(600);
    await s.close();
  }, 60_000);
});

describe('what the routes refuse', () => {
  const people = async () => (await get('/api/people')).people as Person[];
  const suggestions = async () =>
    (await get('/api/people/suggestions')).suggestions as Array<{
      key: string;
      tier: string;
      score: number;
      left: { name: string; id: string };
      right: { name: string; id: string };
      pairs: Array<[string, string]>;
      evidence: Array<{ kind: string; weight: number; ignored: string | null }>;
    }>;
  const offered = async (a: string, b: string) =>
    (await suggestions()).find((x) => [x.left.name, x.right.name].sort().join() === [a, b].sort().join());

  it('will not merge two people who each have an account on the same server, by a direct call', async () => {
    const ps = await people();
    const ole = byName(ps, 'Ole');
    const mum = byName(ps, 'Mum');
    // Both are accounts on the first server.
    const res = await call(admin, 'POST', '/api/people/merge', { into: ole.id, from: mum.id });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sameServer');
    expect(byName(await people(), 'Mum').accounts).toHaveLength(1);
  });

  it('will not link a second Seerr user of the same Seerr to one person', async () => {
    seerrUsers.push({ id: 9, name: 'Tessa', aliases: ['tessa'] });
    // Ole has Seerr user 8 from the test before.
    const ole = byName(await people(), 'Ole');
    expect(ole.accounts.some((a) => a.kind === 'seerr')).toBe(true);
    const second = await call(admin, 'POST', '/api/people/link-seerr', {
      viewer: ole.id,
      instanceId: ids.seerr,
      externalId: 9,
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('sameServer');
  });

  it('never leaves a person with only a Seerr user: the last media account stays', async () => {
    const ole = byName(await people(), 'Ole');
    const media = ole.accounts.find((a) => a.kind === 'media')!;
    const res = await call(admin, 'POST', '/api/people/unlink', { account: media.id });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('alone');
  });

  it('checks the pairs of "not the same person" against real accounts, and names the change itself', async () => {
    const ps = await people();
    const ole = byName(ps, 'Ole');
    const dad = byName(ps, 'Dad');
    const bogus = await call(admin, 'POST', '/api/people/apart', {
      pairs: [['media:nope:x', 'media:nope:y']],
    });
    expect(bogus.statusCode).toBe(400);
    const same = await call(admin, 'POST', '/api/people/apart', {
      pairs: [[`media:${ids.plex}:Ole`, `media:${ids.plex}:Ole`]],
    });
    expect(same.statusCode).toBe(400);
    // The client may send names; they are not used.
    const real = await call(admin, 'POST', '/api/people/apart', {
      pairs: [[`media:${ids.plex}:Ole`, `media:${ids.jf}:ancient`]],
      names: ['<b>x</b>', 'y'],
    });
    expect(real.statusCode).toBe(200);
    expect((await get('/api/people/changes')).changes[0].names).toEqual(['Ole', 'ancient']);
    await call(admin, 'POST', `/api/people/changes/${real.json().change.id}/undo`, {});
    expect(ole.id).not.toBe(dad.id);
  });

  it('undoing a second "not the same person" keeps the pair the first one recorded', async () => {
    const pair = [`media:${ids.plex}:Ole`, `media:${ids.jf}:ancient`] as [string, string];
    const one = await call(admin, 'POST', '/api/people/apart', { pairs: [pair] });
    const two = await call(admin, 'POST', '/api/people/apart', { pairs: [pair] });
    await call(admin, 'POST', `/api/people/changes/${two.json().change.id}/undo`, {});
    const n = t.db.all(sql`select count(*) as n from viewer_apart`) as Array<{ n: number }>;
    expect(n[0]!.n).toBeGreaterThan(0);
    expect(t.db.all(sql`select 1 from viewer_apart where a = ${pair[0]} or b = ${pair[0]}`)).toHaveLength(1);
    await call(admin, 'POST', `/api/people/changes/${one.json().change.id}/undo`, {});
    expect(t.db.all(sql`select 1 from viewer_apart where a = ${pair[0]} or b = ${pair[0]}`)).toHaveLength(0);
  });

  it('refuses to undo a take-out after the person was renamed', async () => {
    play(ids.plex!, 'Rolf');
    play(ids.jf!, 'rolf_j');
    const ps = await people();
    const rolf = byName(ps, 'Rolf');
    const rj = byName(ps, 'rolf_j');
    await call(admin, 'POST', '/api/people/merge', { into: rolf.id, from: rj.id });
    const out = await call(admin, 'POST', '/api/people/unlink', {
      account: byName(await people(), 'Rolf').accounts.find((a) => a.account === 'rolf_j')!.id,
    });
    expect(out.statusCode).toBe(200);
    const alone = byName(await people(), 'rolf_j');
    await call(admin, 'PUT', `/api/people/${alone.id}/name`, { name: 'Rolf Junior' });
    const undo = await call(admin, 'POST', `/api/people/changes/${out.json().change.id}/undo`, {});
    expect(undo.statusCode).toBe(409);
    expect(undo.json().error).toBe('changedSince');
  });

  it('cleans a name: no control, bidi or zero-width characters, one space between words', async () => {
    const id = byName(await people(), 'Kid').id;
    const res = await call(admin, 'PUT', `/api/people/${id}/name`, {
      name: '\u202Ekcid\u200B   Ex\u0007ample \n  Name\u2066',
    });
    expect(res.statusCode).toBe(200);
    // The control character is a space, not nothing.
    expect(byName(await people(), 'kcid Ex ample Name')).toBeTruthy();
    for (const bad of ['\u200B\u202E', '\u0007\u0007', '   ']) {
      expect((await call(admin, 'PUT', `/api/people/${id}/name`, { name: bad })).statusCode).toBe(400);
    }
    await call(admin, 'POST', `/api/people/changes/${res.json().change.id}/undo`, {});
  });

  it('does not make a person of a play with no user name', async () => {
    const before = (await people()).length;
    play(ids.plex!, '');
    play(ids.plex!, '   ');
    expect(await people()).toHaveLength(before);
  });

  it('takes an account out and says it is not to be suggested again; undo brings both back', async () => {
    play(ids.plex!, 'Zed');
    play(ids.jf!, 'zed');
    const ps = await people();
    await call(admin, 'POST', '/api/people/merge', {
      into: byName(ps, 'Zed').id,
      from: byName(ps, 'zed').id,
    });
    expect(await offered('Zed', 'zed')).toBeUndefined();
    const zed = byName(await people(), 'Zed');
    const out = await call(admin, 'POST', '/api/people/unlink', {
      account: zed.accounts.find((a) => a.account === 'zed')!.id,
    });
    expect(await offered('Zed', 'zed')).toBeUndefined();
    await call(admin, 'POST', `/api/people/changes/${out.json().change.id}/undo`, {});
    // Taking it out without that remembers nothing: the match is offered again.
    const again = await call(admin, 'POST', '/api/people/unlink', {
      account: byName(await people(), 'Zed').accounts.find((a) => a.account === 'zed')!.id,
      dontSuggest: false,
    });
    expect(again.statusCode).toBe(200);
    expect(await offered('Zed', 'zed')).toBeDefined();
  });

  it('does not offer a person who only shares a device through an account on a server they both have', async () => {
    // Person 1 = plex:bob + jf:bob. Person 3 = plex:bobby. Same player on jf:bob and plex:bobby.
    play(ids.plex!, 'bob');
    play(ids.jf!, 'bob');
    const tvA = device(ids.jf!, 'id:bob-tv');
    const tvB = device(ids.plex!, 'id:bob-tv');
    play(ids.jf!, 'bob', { deviceRef: tvA });
    play(ids.plex!, 'bobby', { deviceRef: tvB });
    const ps = await people();
    const plexBob = ps.find((p) =>
      p.accounts.some((a) => a.account === 'bob' && a.kind === 'media' && p.perServer[ids.plex!]),
    )!;
    const jfBob = ps.find((p) => p.id !== plexBob.id && p.accounts.some((a) => a.account === 'bob'))!;
    await call(admin, 'POST', '/api/people/merge', { into: plexBob.id, from: jfBob.id });
    expect(await offered('bob', 'bobby')).toBeUndefined();
  });

  it('gives an address kept only as a fingerprint no weight, and says why', async () => {
    play(ids.plex!, 'Kaya', { address: 'h:00c0ffee' });
    play(ids.jf!, 'kaya', { address: 'h:00c0ffee' });
    const s = (await offered('Kaya', 'kaya'))!;
    expect(s.tier).toBe('possible');
    expect(s.evidence).toContainEqual(
      expect.objectContaining({ kind: 'address', weight: 0, ignored: 'addressKept' }),
    );
  });

  it('forgets a person for good: accounts, the pairs said apart, and the log about them; plays stay', async () => {
    play(ids.plex!, 'Forgettable');
    play(ids.jf!, 'forgettable');
    const ps = await people();
    const fg = byName(ps, 'Forgettable');
    const merge = await call(admin, 'POST', '/api/people/merge', {
      into: fg.id,
      from: byName(ps, 'forgettable').id,
    });
    expect(merge.statusCode).toBe(200);
    await call(admin, 'POST', '/api/people/apart', {
      pairs: [[`media:${ids.plex}:Forgettable`, `media:${ids.jf}:ancient`]],
    });
    const plays = (t.db.all(sql`select count(*) as n from stream_history`) as Array<{ n: number }>)[0]!.n;
    const res = await call(admin, 'DELETE', `/api/people/${fg.id}`);
    expect(res.statusCode).toBe(200);
    expect(await people()).not.toContainEqual(expect.objectContaining({ id: fg.id }));
    expect(
      t.db.all(sql`select 1 from viewer_accounts where account like 'forget%' or account like 'Forget%'`),
    ).toEqual([]);
    expect(
      t.db.all(sql`select 1 from viewer_apart where a like '%Forgettable%' or b like '%Forgettable%'`),
    ).toEqual([]);
    const log = JSON.stringify((await get('/api/people/changes')).changes);
    expect(log).not.toContain('Forgettable');
    expect((t.db.all(sql`select count(*) as n from stream_history`) as Array<{ n: number }>)[0]!.n).toBe(
      plays,
    );
    expect((await call(admin, 'DELETE', `/api/people/${fg.id}`)).statusCode).toBe(404);
    // The account is a new person once it plays again, and the plays that stayed are joined to it.
    play(ids.plex!, 'Forgettable');
    const back = byName(await people(), 'Forgettable');
    expect(back.id).not.toBe(fg.id);
    // The play from before it was forgotten is joined to it again: plays are tied to the account name.
    expect(back.plays).toBe(2);
    expect(back.accounts).toHaveLength(1);
  });

  it('forgets the merges that made a person too, however deep, and leaves no pair behind', async () => {
    const third = await add('fakemedia', 'Third Floor');
    play(ids.plex!, 'Alvaro');
    play(ids.jf!, 'alvaro');
    play(third, 'ALVARO');
    play(ids.jf!, 'Bystander');
    const ps = await people();
    const [a, b, c] = [byName(ps, 'Alvaro'), byName(ps, 'alvaro'), byName(ps, 'ALVARO')];
    // B into A, then A into C: change 1 names A and B, change 2 names C and A.
    expect((await call(admin, 'POST', '/api/people/merge', { into: a.id, from: b.id })).statusCode).toBe(200);
    expect((await call(admin, 'POST', '/api/people/merge', { into: c.id, from: a.id })).statusCode).toBe(200);
    await call(admin, 'POST', '/api/people/apart', {
      pairs: [[`media:${third}:ALVARO`, `media:${ids.jf}:Bystander`]],
    });
    const mark = (await get('/api/people/changes')).changes.length;
    expect(mark).toBeGreaterThanOrEqual(3);
    expect((await call(admin, 'DELETE', `/api/people/${c.id}`)).statusCode).toBe(200);
    const left = JSON.stringify((await get('/api/people/changes')).changes);
    for (const name of ['Alvaro', 'alvaro', 'ALVARO']) expect(left).not.toContain(name);
    expect((await get('/api/people/changes')).changes).toHaveLength(mark - 3);
    expect(
      t.db.all(sql`select 1 from viewer_apart where change_id not in (select id from viewer_changes)`),
    ).toEqual([]);
    expect(t.db.all(sql`select 1 from viewer_apart where a like '%ALVARO%' or b like '%ALVARO%'`)).toEqual(
      [],
    );
    // Someone else's lines stay.
    expect(byName(await people(), 'Bystander')).toBeTruthy();
  });

  it('forgets nothing but what it names: a merge undone before is not a link to the person', async () => {
    play(ids.plex!, 'Ilse');
    play(ids.jf!, 'ilse');
    play(ids.plex!, 'Jorun');
    const ps = await people();
    const m = await call(admin, 'POST', '/api/people/merge', {
      into: byName(ps, 'Ilse').id,
      from: byName(ps, 'ilse').id,
    });
    await call(admin, 'POST', `/api/people/changes/${m.json().change.id}/undo`, {});
    const keep = (await get('/api/people/changes')).changes.length;
    await call(admin, 'DELETE', `/api/people/${byName(await people(), 'Jorun').id}`);
    expect((await get('/api/people/changes')).changes).toHaveLength(keep);
  });

  it('turns every name into something readable, whoever sent it', async () => {
    // A tab is a space, not nothing.
    const id = byName(await people(), 'Bystander').id;
    const r = await call(admin, 'PUT', `/api/people/${id}/name`, { name: 'John\tSmith' });
    expect(r.statusCode).toBe(200);
    expect(byName(await people(), 'John Smith')).toBeTruthy();
    // Fillers that draw nothing are nothing; a name of only those is refused.
    for (const bad of ['\u3164\u3164', '\u2800', '\u115F\u1160 \uFFA0']) {
      expect((await call(admin, 'PUT', `/api/people/${id}/name`, { name: bad })).statusCode).toBe(400);
    }
    // 80 characters, counted by code point: no surrogate pair is cut.
    const long = await call(admin, 'PUT', `/api/people/${id}/name`, { name: '😀'.repeat(100) });
    expect(long.statusCode).toBe(200);
    const stored = byName(await people(), [...'😀'.repeat(80)].join('')).name;
    expect([...stored]).toHaveLength(80);
    expect(() => encodeURIComponent(stored)).not.toThrow(); // a lone surrogate would throw
    // A server that sends nothing readable gets a fixed name, never the raw string.
    play(ids.plex!, '\u202E\u200B');
    const odd = (await people()).find((p) => p.accounts.some((a) => a.account === '\u202E\u200B'))!;
    expect(odd.name).toMatch(/^Account [0-9a-z]+$/);
    for (const acc of odd.accounts) expect(acc.label ?? '').not.toMatch(/[\u202E\u200B]/);
  });

  it('lists the pairs said apart, and lets one be suggested again', async () => {
    play(ids.plex!, 'Marks One');
    play(ids.jf!, 'marks one');
    await people();
    const pair: [string, string] = [`media:${ids.plex}:Marks One`, `media:${ids.jf}:marks one`];
    expect(await offered('Marks One', 'marks one')).toBeDefined();
    await call(admin, 'POST', '/api/people/apart', { pairs: [pair] });
    expect(await offered('Marks One', 'marks one')).toBeUndefined();
    const marks = (await get('/api/people/marks')).marks as Array<{ pair: string[]; left: { name: string } }>;
    expect(marks.find((m) => m.left.name.startsWith('Marks') || m.left.name === 'marks one')).toBeTruthy();
    expect((await call(admin, 'POST', '/api/people/marks/remove', { pair })).statusCode).toBe(200);
    expect(await offered('Marks One', 'marks one')).toBeDefined();
    expect((await call(viewer, 'GET', '/api/people/marks')).statusCode).toBe(403);
  });

  it('drops the pairs said apart for accounts of a connection that was deleted', async () => {
    const gone = await add('fakemedia', 'Annex');
    play(gone, 'annex_user');
    play(ids.plex!, 'Annex Friend');
    await people();
    await call(admin, 'POST', '/api/people/apart', {
      pairs: [[`media:${gone}:annex_user`, `media:${ids.plex}:Annex Friend`]],
    });
    expect(
      t.db.all(
        sql`select 1 from viewer_apart where a like ${'%' + gone + '%'} or b like ${'%' + gone + '%'}`,
      ),
    ).toHaveLength(1);
    await call(admin, 'DELETE', `/api/instances/${gone}`);
    await people();
    expect(
      t.db.all(
        sql`select 1 from viewer_apart where a like ${'%' + gone + '%'} or b like ${'%' + gone + '%'}`,
      ),
    ).toEqual([]);
  });

  it('drops the accounts of a connection that was deleted, and anyone left without a media account', async () => {
    const extra = await add('fakemedia', 'Basement');
    play(extra, 'cellar_dweller');
    expect(byName(await people(), 'cellar_dweller')).toBeTruthy();
    const del = await call(admin, 'DELETE', `/api/instances/${extra}`);
    expect(del.statusCode).toBeLessThan(300);
    expect((await people()).some((p) => p.name === 'cellar_dweller')).toBe(false);
    expect(t.db.all(sql`select 1 from viewer_accounts where instance_id = ${extra}`)).toEqual([]);
  });
});

describe('profile pictures', () => {
  it('serves the picture of a person from the server of one of their accounts, and remembers who has none', async () => {
    const people = (await get('/api/people')).people as Person[];
    const marlene = byName(people, 'marlene_j');
    const ole = byName(people, 'Ole');
    const res = await call(admin, 'GET', `/api/images/people/${marlene.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.body).toBe('png-bytes');
    expect((await call(admin, 'GET', `/api/images/people/${ole.id}`)).statusCode).toBe(404);
    asked.length = 0;
    // Both answers are kept: neither server is asked again right away.
    await call(admin, 'GET', `/api/images/people/${marlene.id}`);
    expect((await call(admin, 'GET', `/api/images/people/${ole.id}`)).statusCode).toBe(404);
    expect(asked).toEqual([]);
    for (const bad of ['0', '-1', 'abc', '999999']) {
      expect((await call(admin, 'GET', `/api/images/people/${bad}`)).statusCode, bad).toBe(404);
    }
  });
});
