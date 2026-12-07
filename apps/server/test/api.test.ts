// The read API: keys (made once, stored hashed, scoped, revocable, limited), what each scope reaches, that
// every /api/v1 route needs a key and refuses a key without its scope, paging, and the OpenAPI document.
import { createHash, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineAdapter, type StreamSession } from '@wardarr/core';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { z } from 'zod';
import { Api } from '../src/api/define.js';
import { buildOpenApi } from '../src/api/openapi.js';
import { SCOPE_IDS } from '../src/api/scopes.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';

const client = (db: unknown) => (db as { $client: Database.Database }).$client;

const stream = (id: string, over: Partial<StreamSession> = {}): StreamSession => ({
  id,
  user: 'Example Viewer',
  title: 'Example Film',
  mediaType: 'movie',
  state: 'playing',
  progress: 0.4,
  durationMs: 6_000_000,
  positionMs: 2_400_000,
  transcoding: true,
  playMethod: 'videoTranscode',
  targetKbps: 2800,
  sourceKbps: 9000,
  address: '203.0.113.9',
  deviceId: 'device-secret-1',
  device: 'Living room TV',
  ...over,
});

const media: { sessions: StreamSession[] } = { sessions: [] };
const fakeMedia = defineAdapter({
  id: 'fakemedia',
  name: 'Fake Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['sessions'],
  create: () => ({
    testConnection: async () => ({ version: '1.0.0' }),
    sessions: async () => structuredClone(media.sessions),
  }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: Record<string, string>;
let server: string;

beforeEach(async () => {
  media.sessions = [stream('s1')];
  t = await createTestApp({ adapters: [fakeMedia] });
  admin = await setupAdmin(t);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers: admin,
    payload: {
      adapter: 'fakemedia',
      name: 'Main server',
      baseUrl: 'http://fakemedia.example.test',
      fields: {},
    },
  });
  server = res.json().id as string;
  await t.runtime.pollMany([server]);
});
afterEach(async () => t.close());

/** Makes a key as the admin does, and returns its secret and row. */
async function makeKey(
  scopes: string[],
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = admin,
) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/api-keys',
    headers,
    // No expiry unless a test asks for one: the default of a year is tested on its own.
    payload: { name: 'Example key', scopes, expiresInDays: null, ...extra },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { secret: string; key: { id: string; prefix: string } };
}

const call = (url: string, secret: string | null, headers: Record<string, string> = {}) =>
  t.app.inject({
    url,
    headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...headers },
  });

const v1Routes = () => t.routes.filter((r) => r.url.startsWith('/api/v1/'));
/** The routes the document describes: everything that is not a catch-all or the document itself. */
const documented = () =>
  v1Routes().filter((r) => r.method === 'GET' && !r.url.endsWith('/*') && r.url !== '/api/v1/openapi.json');
const concrete = (url: string) => url.replace(/:([a-zA-Z]+)/g, '1').replaceAll('*', 'anything');

describe('every /api/v1 route', () => {
  it('is declared as a key route, or is the one public document', () => {
    const odd = v1Routes().filter((r) => r.access !== 'key');
    expect(odd.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/v1/openapi.json']);
  });

  it('answers 401 without a key, even for an admin who is signed in', async () => {
    let n = 0;
    for (const r of v1Routes().filter((r) => r.access === 'key')) {
      for (const headers of [{}, admin]) {
        const res = await t.app.inject({
          method: r.method as 'GET',
          url: concrete(r.url),
          headers: { ...headers, 'x-wardarr-request': '1' },
          // A new address each time: twenty wrong keys from one address are turned away (tested below).
          remoteAddress: `10.1.${n >> 8}.${n++ & 255}`,
        });
        expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
        expect(res.headers['www-authenticate']).toContain('Bearer');
      }
    }
  });

  it('refuses a key that holds every scope but its own, and serves a key that holds only its own', async () => {
    const scoped = v1Routes().filter((r) => r.access === 'key' && r.scope && r.method === 'GET');
    expect(scoped.length).toBeGreaterThan(6);
    for (const r of scoped) {
      const others = SCOPE_IDS.filter((s) => s !== r.scope && s !== 'addresses:read');
      const lacking = await makeKey(others);
      const no = await call(concrete(r.url), lacking.secret);
      expect(no.statusCode, `${r.url} with ${others.join()}`).toBe(403);
      expect(no.json()).toEqual({ error: 'insufficientScope', details: { needs: r.scope } });

      const own = await makeKey([r.scope!]);
      const yes = await call(concrete(r.url), own.secret);
      // 404 is a person or device that does not exist: the scope was accepted.
      expect([200, 404], `${r.url}: ${yes.body}`).toContain(yes.statusCode);
    }
  });

  it('serves any valid key an unscoped route, says 404 for a path that is not there, 405 for a write', async () => {
    const k = await makeKey(['usage:read']);
    const me = await call('/api/v1/key', k.secret);
    expect(me.json()).toEqual({
      data: {
        id: k.key.id,
        name: 'Example key',
        scopes: ['usage:read'],
        ratePerMinute: 60,
        expiresAt: null,
        lastUsedAt: null,
      },
    });
    expect((await call('/api/v1/nothing-here', k.secret)).statusCode).toBe(404);
    const write = await t.app.inject({
      method: 'DELETE',
      url: '/api/v1/plays',
      headers: { authorization: `Bearer ${k.secret}` },
    });
    expect(write.statusCode).toBe(405);
    expect(write.headers.allow).toBe('GET');
    // Without a key a path that does not exist says nothing about what does.
    expect((await call('/api/v1/nothing-here', null)).statusCode).toBe(401);
  });

  it('takes the key as a Bearer token or an X-API-Key header, and never from the address', async () => {
    const k = await makeKey(['usage:read']);
    expect((await call('/api/v1/key', null, { 'x-api-key': k.secret })).statusCode).toBe(200);
    expect((await call(`/api/v1/key?key=${k.secret}`, null)).statusCode).toBe(401);
  });
});

describe('keys', () => {
  it('shows the secret once and stores only its hash', async () => {
    const k = await makeKey(['usage:read']);
    expect(k.secret).toMatch(/^wdr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    const row = client(t.db).prepare('select * from api_keys').get() as Record<string, string>;
    expect(JSON.stringify(row)).not.toContain(k.secret.slice(-43));
    // Salted scrypt of the secret: a copy of the database holds no plain or fast hash to check a guess against.
    expect(row.secret_salt).toMatch(/^[0-9a-f]{32}$/);
    expect(row.secret_hash).toBe(
      scryptSync(k.secret.slice(-43), Buffer.from(row.secret_salt!, 'hex'), 32, {
        N: 1024,
        r: 8,
        p: 1,
      }).toString('hex'),
    );
    expect(row.secret_hash).not.toBe(createHash('sha256').update(k.secret.slice(-43)).digest('hex'));
    const list = await t.app.inject({ url: '/api/api-keys', headers: admin });
    expect(list.body).not.toContain(k.secret.slice(-43));
    expect(list.body).not.toContain(row.secret_hash);
    expect(list.json().keys[0]).toMatchObject({ id: k.key.id, prefix: k.key.prefix, lastUsedAt: null });
    expect(list.json().keys[0]).not.toHaveProperty('secret');
    // The creating answer is not cached.
    const again = await t.app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: admin,
      payload: { name: 'Other', scopes: ['usage:read'] },
    });
    expect(again.headers['cache-control']).toBe('no-store');
  });

  it('only accepts known scopes, at least one, and an address scope together with the sessions it adds to', async () => {
    const post = (payload: Record<string, unknown>) =>
      t.app.inject({
        method: 'POST',
        url: '/api/api-keys',
        headers: admin,
        payload: { name: 'x', ...payload },
      });
    expect((await post({ scopes: [] })).statusCode).toBe(400);
    expect((await post({ scopes: ['everything'] })).json().error).toBe('invalidScopes');
    expect((await post({ scopes: ['users:write'] })).json().error).toBe('invalidScopes');
    const alone = await post({ scopes: ['addresses:read'] });
    expect(alone.json()).toMatchObject({ error: 'scopeNeedsOther', details: { needs: 'sessions:read' } });
    expect((await post({ scopes: ['usage:read'], ratePerMinute: 100000 })).statusCode).toBe(400);
    expect((await post({ scopes: ['usage:read'], name: '  ' })).statusCode).toBe(400);
  });

  it('is managed by admins with a session only', async () => {
    const k = await makeKey(['usage:read']);
    // A key cannot make, list or revoke keys.
    for (const [method, url] of [
      ['GET', '/api/api-keys'],
      ['POST', '/api/api-keys'],
      ['POST', `/api/api-keys/${k.key.id}/revoke`],
      ['DELETE', `/api/api-keys/${k.key.id}`],
    ] as const) {
      const res = await t.app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${k.secret}`, 'x-wardarr-request': '1' },
        payload: method === 'POST' ? {} : undefined,
      });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    // A normal user is not an admin.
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
    expect((await t.app.inject({ url: '/api/api-keys', headers: user })).statusCode).toBe(403);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: '/api/api-keys',
          headers: user,
          payload: { name: 'x', scopes: ['usage:read'] },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('stops at once when revoked, and says so only to a caller who has the whole secret', async () => {
    const k = await makeKey(['usage:read']);
    expect((await call('/api/v1/key', k.secret)).statusCode).toBe(200);
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/api-keys/${k.key.id}/revoke`,
      headers: admin,
    });
    expect(res.statusCode).toBe(200);
    expect((await call('/api/v1/key', k.secret)).json()).toEqual({ error: 'keyRevoked' });
    const wrong = await call('/api/v1/key', `${k.secret.slice(0, -1)}${k.secret.endsWith('a') ? 'b' : 'a'}`);
    expect(wrong.json()).toMatchObject({ error: 'unauthenticated' });
    // Revoked keys stay in the list, with when; removing one takes it out.
    const list = (await t.app.inject({ url: '/api/api-keys', headers: admin })).json();
    expect(list.keys[0].revokedAt).toBeTruthy();
    // Revoking again changes nothing: the record says when it was first stopped.
    await t.app.inject({ method: 'POST', url: `/api/api-keys/${k.key.id}/revoke`, headers: admin });
    const again = (await t.app.inject({ url: '/api/api-keys', headers: admin })).json();
    expect(again.keys[0].revokedAt).toBe(list.keys[0].revokedAt);
    expect(
      (await t.app.inject({ method: 'DELETE', url: `/api/api-keys/${k.key.id}`, headers: admin })).statusCode,
    ).toBe(200);
    expect((await t.app.inject({ url: '/api/api-keys', headers: admin })).json().keys).toEqual([]);
    expect(
      (await t.app.inject({ method: 'POST', url: '/api/api-keys/abcdef012345/revoke', headers: admin }))
        .statusCode,
    ).toBe(404);
    expect(
      (await t.app.inject({ method: 'POST', url: '/api/api-keys/..%2F..%2Fx/revoke', headers: admin }))
        .statusCode,
    ).toBeGreaterThanOrEqual(400);
  });

  it('stops when it expires', async () => {
    const k = await makeKey(['usage:read'], { expiresInDays: 1 });
    expect((await call('/api/v1/key', k.secret)).statusCode).toBe(200);
    client(t.db).prepare("update api_keys set expires_at = '2020-01-01T00:00:00.000Z'").run();
    expect((await call('/api/v1/key', k.secret)).json()).toEqual({ error: 'keyExpired' });
  });

  it('writes its last-used time once, not on every request', async () => {
    const k = await makeKey(['usage:read']);
    const lastUsed = () =>
      (client(t.db).prepare('select last_used_at as at from api_keys').get() as { at: string | null }).at;
    expect(lastUsed()).toBeNull();
    await call('/api/v1/key', k.secret);
    const first = lastUsed();
    expect(first).toBeTruthy();
    client(t.db).prepare("update api_keys set last_used_at = 'marker'").run();
    await call('/api/v1/key', k.secret);
    expect(lastUsed()).toBe('marker');
    // The list shows it.
    client(t.db).prepare('update api_keys set last_used_at = ?').run(first);
    const list = (await t.app.inject({ url: '/api/api-keys', headers: admin })).json();
    expect(list.keys[0].lastUsedAt).toBe(first);
  });

  it('never reaches further than the admin who made it: demoted or disabled, the key follows', async () => {
    await t.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { username: 'second', password: 'second-password-1', role: 'admin' },
    });
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-wardarr-request': '1' },
      payload: { username: 'second', password: 'second-password-1' },
    });
    const k = await makeKey(['usage:read', 'people:read'], {}, authHeaders(login));
    expect((await call('/api/v1/people', k.secret)).statusCode).toBe(200);
    const users = (await t.app.inject({ url: '/api/users', headers: admin })).json() as Array<{
      id: string;
      username: string;
    }>;
    const second = users.find((u) => u.username === 'second')!;
    await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${second.id}`,
      headers: admin,
      payload: { role: 'user' },
    });
    const after = await call('/api/v1/people', k.secret);
    expect(after.statusCode).toBe(403);
    expect((await call('/api/v1/key', k.secret)).json().data.scopes).toEqual([]);
    await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${second.id}`,
      headers: admin,
      payload: { disabled: true },
    });
    expect((await call('/api/v1/key', k.secret)).json()).toEqual({ error: 'ownerDisabled' });
    // Deleting the user takes the key with it.
    await t.app.inject({ method: 'DELETE', url: `/api/users/${second.id}`, headers: admin });
    expect(client(t.db).prepare('select count(*) as n from api_keys').get()).toEqual({ n: 0 });
  });

  it('counts a report as ten requests, so a key cannot ask for many at once', async () => {
    const k = await makeKey(['usage:read'], { ratePerMinute: 30 });
    const first = await call('/api/v1/origins', k.secret);
    expect(first.statusCode).toBe(200);
    expect(first.headers['ratelimit-remaining']).toBe('20');
    await call('/api/v1/origins', k.secret);
    await call('/api/v1/origins', k.secret);
    const fourth = await call('/api/v1/origins', k.secret);
    expect(fourth.statusCode).toBe(429);
    // The cheap ones are still held back for the rest of the minute: the budget is the key's, not the route's.
    expect((await call('/api/v1/key', k.secret)).statusCode).toBe(429);
  });

  it('limits a key per minute, with the headers a client needs, and turns away an address that keeps guessing', async () => {
    const k = await makeKey(['usage:read'], { ratePerMinute: 10 });
    let last = await call('/api/v1/key', k.secret);
    expect(last.headers['ratelimit-limit']).toBe('10');
    expect(last.headers['ratelimit-remaining']).toBe('9');
    for (let i = 0; i < 9; i++) last = await call('/api/v1/key', k.secret);
    expect(last.statusCode).toBe(200);
    const over = await call('/api/v1/key', k.secret);
    expect(over.statusCode).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect(over.json().error).toBe('tooManyRequests');
    // Another key is not held back by it.
    const other = await makeKey(['usage:read']);
    expect((await call('/api/v1/key', other.secret)).statusCode).toBe(200);
    expect(over.json().details).toMatchObject({ cause: 'keyLimit' });
  });

  it('turns away an address that keeps sending keys that do not exist, but never a right key', async () => {
    const good = await makeKey(['usage:read']);
    const revoked = await makeKey(['usage:read']);
    await t.app.inject({ method: 'POST', url: `/api/api-keys/${revoked.key.id}/revoke`, headers: admin });
    for (let i = 0; i < 20; i++)
      expect((await call('/api/v1/key', 'wdr_000000000000_wrong')).statusCode).toBe(401);
    const turned = await call('/api/v1/key', 'wdr_000000000000_wrong');
    expect(turned.statusCode).toBe(429);
    expect(turned.json().details).toMatchObject({ cause: 'wrongKeys' });
    expect(Number(turned.headers['retry-after'])).toBeGreaterThan(0);
    // Behind a proxy every client shares one address: a right key still gets through, and says what is wrong
    // with a revoked one instead of being counted as a guess.
    expect((await call('/api/v1/key', good.secret)).statusCode).toBe(200);
    expect((await call('/api/v1/key', revoked.secret)).json()).toEqual({ error: 'keyRevoked' });
    expect((await call('/api/v1/key', null)).statusCode).toBe(429);
  });

  it('charges a refused or mistyped call one request, not the cost of a report', async () => {
    const k = await makeKey(['usage:read'], { ratePerMinute: 20 });
    const wrongInput = await call('/api/v1/origins?days=3', k.secret);
    expect(wrongInput.statusCode).toBe(400);
    expect(wrongInput.headers['ratelimit-remaining']).toBe('19');
    const refused = await call('/api/v1/people', k.secret);
    expect(refused.statusCode).toBe(403);
    expect(refused.headers['ratelimit-remaining']).toBe('18');
    expect((await call('/api/v1/origins', k.secret)).headers['ratelimit-remaining']).toBe('8');
  });

  it('holds all keys together to a budget for reports, and says it is the server that is busy', async () => {
    const a = await makeKey(['usage:read'], { ratePerMinute: 600 });
    const b = await makeKey(['usage:read'], { ratePerMinute: 600 });
    for (let i = 0; i < 12; i++)
      expect((await call('/api/v1/origins', i % 2 ? a.secret : b.secret)).statusCode).toBe(200);
    const busy = await call('/api/v1/origins', a.secret);
    expect(busy.statusCode).toBe(429);
    expect(busy.json().details).toMatchObject({ cause: 'busy' });
    expect(Number(busy.headers['retry-after'])).toBeGreaterThan(0);
    // The cheap reads are not held back by it.
    expect((await call('/api/v1/key', b.secret)).statusCode).toBe(200);
  });

  it('keeps a key its minute when the server is busy, and weighs a year of history more than a month', async () => {
    const a = await makeKey(['usage:read'], { ratePerMinute: 600 });
    const c = await makeKey(['usage:read'], { ratePerMinute: 60 });
    // Three reports of a year take 3 x 40 of the shared 120 units; the fourth is turned away.
    for (let i = 0; i < 3; i++)
      expect((await call('/api/v1/origins?days=365', a.secret)).statusCode).toBe(200);
    const before = await call('/api/v1/key', c.secret);
    expect(before.headers['ratelimit-remaining']).toBe('59');
    for (let i = 0; i < 6; i++) {
      const busy = await call('/api/v1/origins?days=365', c.secret);
      expect(busy.statusCode).toBe(429);
      expect(busy.json().details.cause).toBe('busy');
      // Nothing of its own minute is spent by a refusal.
      expect(busy.headers['ratelimit-remaining']).toBe('59');
    }
    const after = await call('/api/v1/key', c.secret);
    expect(after.headers['ratelimit-remaining']).toBe('58');
    // Cheap reads are not held back by it.
    expect((await call('/api/v1/key', c.secret)).statusCode).toBe(200);
  });

  it('gives a key made without an expiry one year, and no expiry only when asked', async () => {
    const left = await t.app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: admin,
      payload: { name: 'No choice', scopes: ['usage:read'] },
    });
    const days = (Date.parse(left.json().key.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(364);
    expect(days).toBeLessThan(366);
    const never = await makeKey(['usage:read']);
    expect((await call('/api/v1/key', never.secret)).json().data.expiresAt).toBeNull();
  });

  it('checks a key in about a millisecond, whether the id exists or not', async () => {
    const k = await makeKey(['usage:read'], { ratePerMinute: 600 });
    const time = async (secret: string, n: number) => {
      const start = performance.now();
      for (let i = 0; i < n; i++)
        await t.app.inject({
          url: '/api/v1/key',
          headers: { authorization: `Bearer ${secret}` },
          remoteAddress: `10.9.${i >> 8}.${i & 255}`,
        });
      return (performance.now() - start) / n;
    };
    await time(k.secret, 5);
    const right = await time(k.secret, 40);
    const unknown = await time('wdr_ffffffffffff_' + 'a'.repeat(43), 40);
    // A request through the whole server, scrypt included: a few milliseconds at most, and no cheaper for an unknown id.
    expect(right).toBeLessThan(15);
    expect(unknown).toBeGreaterThan(right / 3);
  });

  it('says where a key goes when it is sent in the wrong place, without repeating it', async () => {
    const k = await makeKey(['usage:read']);
    const inAddress = await call(`/api/v1/key?key=${k.secret}`, null);
    expect(inAddress.json().details.hint).toContain('Authorization: Bearer');
    expect(inAddress.json().details.hint).toContain('address');
    expect(inAddress.body).not.toContain(k.secret);
    const noBearer = await call('/api/v1/key', null, { authorization: k.secret });
    expect(noBearer.json().details.hint).toContain('Bearer <key>');
    expect(noBearer.body).not.toContain(k.secret);
    expect((await call('/api/v1/key', null)).json().details.hint).toContain('X-API-Key');
  });

  it('says what is allowed when the input is wrong', async () => {
    const k = await makeKey(['usage:read', 'sessions:read']);
    const days = await call('/api/v1/origins?days=3', k.secret);
    expect(days.statusCode).toBe(400);
    expect(days.json().details[0]).toMatchObject({ path: 'days', message: 'One of 7, 30, 90, 365.' });
    expect(days.body).not.toContain('"3"');
    const limit = await call('/api/v1/plays?limit=0', k.secret);
    expect(limit.json().details[0]).toMatchObject({ path: 'limit' });
    expect(limit.json().details[0].message).toBe('Whole number from 1 to 100.');
    // Not a number at all: still in plain words, not zod's.
    const nan = await call('/api/v1/plays?limit=lots', k.secret);
    expect(nan.json().details[0].message).toBe('Whole number from 1 to 100.');
    expect(days.json().details[0].allowed).toEqual([7, 30, 90, 365]);
    // A cursor of the id kind that names no row would start again at the newest page: refused.
    const zero = Buffer.from('i0').toString('base64url');
    expect((await call(`/api/v1/plays?cursor=${zero}`, k.secret)).json()).toMatchObject({
      error: 'invalidCursor',
    });
  });
});

describe('what a key sees', () => {
  it('names the fields of a session and leaves out the server-reported address, device id and artwork', async () => {
    const k = await makeKey(['sessions:read']);
    const res = await call('/api/v1/sessions/live', k.secret);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).not.toContain('device-secret-1');
    expect(res.body).not.toContain('203.0.113.9');
    const { data } = res.json();
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]).toMatchObject({
      id: `${server}:s1`,
      serverId: server,
      serverName: 'Main server',
      user: 'Example Viewer',
      playMethod: 'videoTranscode',
      targetKbps: 2800,
      progress: 0.4,
    });
    expect(data.sessions[0]).not.toHaveProperty('address');
    expect(data.servers[0]).toMatchObject({ id: server, kind: 'fakemedia', streams: 1, totalKbps: 2800 });
    // Not controllable from here: the read API has no `canEnd`.
    expect(data.servers[0]).not.toHaveProperty('canEnd');
  });

  it('gives the address only to a key that holds addresses:read, in the form the privacy setting keeps', async () => {
    const plain = await makeKey(['sessions:read']);
    const withAddr = await makeKey(['sessions:read', 'addresses:read']);
    const body = (secret: string) =>
      call('/api/v1/sessions/live', secret).then((r) => r.json().data.sessions[0] as Record<string, unknown>);

    // Kept in full.
    t.history.protectAddress = (a) => a;
    client(t.db).prepare('delete from stream_history').run();
    t.history.record(server, media.sessions);
    expect(await body(plain.secret)).not.toHaveProperty('address');
    expect(await body(withAddr.secret)).toMatchObject({ address: '203.0.113.9', addressForm: 'full' });

    // Only the network.
    client(t.db).prepare('delete from stream_history').run();
    t.history.protectAddress = () => '203.0.113.0/24';
    t.history.record(server, media.sessions);
    expect(await body(withAddr.secret)).toMatchObject({ address: '203.0.113.0/24', addressForm: 'network' });

    // A fingerprint is a fingerprint, not an address.
    client(t.db).prepare('delete from stream_history').run();
    t.history.protectAddress = () => 'h:abcdefghijklmnopqrstuv';
    t.history.record(server, media.sessions);
    expect(await body(withAddr.secret)).toMatchObject({ addressForm: 'fingerprint' });

    // No address kept: none is invented from what the server just said.
    client(t.db).prepare('delete from stream_history').run();
    t.history.protectAddress = () => null;
    t.history.record(server, media.sessions);
    const none = await body(withAddr.secret);
    expect(none).toMatchObject({ address: null, addressForm: null });
    expect(JSON.stringify(none)).not.toContain('203.0.113.9');
  });

  it('pages the history by id, with a bound, a cursor that fits only this list, and no repeat or skip', async () => {
    t.history.record(
      server,
      [stream('a'), stream('b'), stream('c'), stream('d'), stream('e')].map((s, i) => ({
        ...s,
        title: `Film ${i}`,
      })),
    );
    const k = await makeKey(['sessions:read']);
    const first = (await call('/api/v1/plays?limit=2', k.secret)).json();
    expect(first.data).toHaveLength(2);
    expect(first.next).toEqual(expect.any(String));
    // A new play arrives between pages: the next page still continues where this one ended.
    t.history.record(server, [stream('z', { title: 'Newest' })]);
    const second = (await call(`/api/v1/plays?limit=2&cursor=${first.next}`, k.secret)).json();
    const third = (await call(`/api/v1/plays?limit=2&cursor=${second.next}`, k.secret)).json();
    const ids = [...first.data, ...second.data, ...third.data].map((p: { id: number }) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(third.next).toBeNull();
    expect(third.data).toHaveLength(2);
    expect(ids).toHaveLength(6);
    expect(first.data[0]).toMatchObject({
      serverId: server,
      user: 'Example Viewer',
      progress: 0.4,
      source: 'live',
    });
    for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'cursor=!!!', 'cursor=bwo', 'cursor=bzE']) {
      const res = await call(`/api/v1/plays?${bad}`, k.secret);
      expect(res.statusCode, bad).toBe(400);
    }
    // An offset cursor from another list is not an id cursor.
    const people = await makeKey(['people:read']);
    const listed = (await call('/api/v1/people?limit=1', people.secret)).json();
    expect(listed.data).toHaveLength(1);
  });

  it('answers people only with people:read, ordered by id and paged', async () => {
    client(t.db).prepare('delete from stream_history').run();
    t.history.record(server, [
      stream('a', { user: 'Ann' }),
      stream('b', { user: 'Ben' }),
      stream('c', { user: 'Cy' }),
    ]);
    const k = await makeKey(['people:read']);
    const noPeople = await makeKey(['sessions:read', 'usage:read']);
    expect((await call('/api/v1/people', noPeople.secret)).statusCode).toBe(403);
    const one = (await call('/api/v1/people?limit=2', k.secret)).json();
    expect(one.data).toHaveLength(2);
    const two = (await call(`/api/v1/people?limit=2&cursor=${one.next}`, k.secret)).json();
    expect(two.data).toHaveLength(1);
    expect(two.next).toBeNull();
    const all = [...one.data, ...two.data] as Array<{
      id: number;
      name: string;
      accounts: Array<{ account: string; serverId: string }>;
    }>;
    expect(all.map((p) => p.id)).toEqual([...all.map((p) => p.id)].sort((a, b) => a - b));
    expect(all.map((p) => p.accounts[0]!.account).sort()).toEqual(['Ann', 'Ben', 'Cy']);
    expect(all[0]!.accounts[0]!.serverId).toBe(server);
    const person = (await call(`/api/v1/people/${all[0]!.id}`, k.secret)).json();
    expect(person.data).toMatchObject({ id: all[0]!.id, plays: 1 });
    expect((await call('/api/v1/people/99999', k.secret)).statusCode).toBe(404);
    expect((await call('/api/v1/people/abc', k.secret)).statusCode).toBe(400);
  });

  it('says where a play time is unknown instead of showing a confident zero', async () => {
    client(t.db).prepare('delete from stream_history').run();
    const day = new Date(Date.now() - 86_400_000).toISOString();
    const put = client(t.db).prepare(
      `insert into stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at,
         ended_at, played_ms, progress, source, import_id) values (?, ?, 'Ann', ?, 'movie', ?, ?, ?, ?, ?, 'import', 1)`,
    );
    put.run(server, 'i1', 'Unknown Time', day, day, day, 0, 0);
    put.run(server, 'i2', 'Known Time', day, day, day, 3_600_000, 50);
    const plays = await makeKey(['sessions:read']);
    const listed = (await call('/api/v1/plays', plays.secret)).json().data as Array<{
      title: string;
      playedMs: number | null;
      progress: number | null;
    }>;
    expect(listed.find((p) => p.title === 'Unknown Time')).toMatchObject({ playedMs: null, progress: null });
    expect(listed.find((p) => p.title === 'Known Time')).toMatchObject({
      playedMs: 3_600_000,
      progress: 0.5,
    });

    const ppl = await makeKey(['people:read']);
    const people = (await call('/api/v1/people', ppl.secret)).json().data as Array<{
      id: number;
      playedMs: number;
      noTimePlays: number;
    }>;
    expect(people[0]).toMatchObject({ playedMs: 3_600_000, noTimePlays: 1 });
    const one = (await call(`/api/v1/people/${people[0]!.id}`, ppl.secret)).json().data;
    expect(one).toMatchObject({ plays: 2, playedMs: 3_600_000, noTimePlays: 1 });
    expect(one.recentPlays.find((p: { title: string }) => p.title === 'Unknown Time').playedMs).toBeNull();
    const moved = (await call('/api/v1/delivery/moved', ppl.secret)).json().data;
    expect(moved.people[0]).toMatchObject({ noTimePlays: 1 });
    expect(moved.total).toMatchObject({ noTimePlays: 1 });

    const usage = await makeKey(['usage:read']);
    const origins = (await call('/api/v1/origins', usage.secret)).json().data;
    expect(origins.noTimePlays).toBe(1);
    expect(origins.places.reduce((n: number, p: { noTimePlays: number }) => n + p.noTimePlays, 0)).toBe(1);
  });

  it('answers totals with usage:read and no names', async () => {
    t.history.record(server, [stream('a', { user: 'Ann Example' })]);
    const k = await makeKey(['usage:read'], { ratePerMinute: 600 });
    for (const url of ['/api/v1/origins', '/api/v1/delivery', '/api/v1/converted']) {
      const res = await call(url, k.secret);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain('Ann Example');
      expect(res.body, url).not.toContain('203.0.113');
    }
    expect((await call('/api/v1/delivery?days=8', k.secret)).statusCode).toBe(400);
    expect((await call('/api/v1/delivery?server=nope', k.secret)).statusCode).toBe(404);
    const moved = await call('/api/v1/delivery/moved', k.secret);
    expect(moved.statusCode).toBe(403);
    const delivery = (await call('/api/v1/delivery?days=7', k.secret)).json().data;
    expect(delivery.servers[0]).toMatchObject({ id: server, kind: 'fakemedia' });
    // The load is unknown, not zero, when no rate was measured: null stays null.
    expect(delivery.uplinkKbps).toBeNull();
  });
});

describe('the OpenAPI document', () => {
  it('is public, describes every route with its scope, and carries no data of the install', async () => {
    const res = await t.app.inject({ url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toBe('3.1.0');
    const routes = documented()
      .map((r) => r.url.replace(/:([A-Za-z]+)/g, '{$1}'))
      .sort();
    expect(Object.keys(doc.paths).sort()).toEqual(routes);
    const ids = new Set<string>();
    for (const [p, item] of Object.entries<Record<string, Record<string, unknown>>>(doc.paths)) {
      const op = item.get!;
      expect(ids.has(op.operationId as string), `${p} operationId unique`).toBe(false);
      ids.add(op.operationId as string);
      const route = v1Routes().find((r) => r.url.replace(/:([A-Za-z]+)/g, '{$1}') === p)!;
      expect(op['x-wardarr-scope'] ?? undefined).toBe(route.scope);
      // The codes that route can answer, and no others: a 403 only where a scope is asked, a 404 only where
      // something is looked up, a 400 only where there is input.
      const hasInput = ((op.parameters as unknown[]) ?? []).length > 0;
      expect(Object.keys(op.responses as object), p).toEqual(
        [
          '200',
          hasInput && '400',
          '401',
          route.scope && '403',
          (/\{/.test(p) || p === '/api/v1/delivery') && '404',
          '405',
          '429',
        ].filter(Boolean),
      );
    }
    expect(Object.keys(doc['x-wardarr-scopes']).sort()).toEqual([...SCOPE_IDS].sort());
    expect(res.body).not.toContain('Main server');
    // A list says it is paged; the limit is bounded in the document too.
    const plays = doc.paths['/api/v1/plays'].get;
    expect(plays.parameters.find((p: { name: string }) => p.name === 'limit').schema).toMatchObject({
      minimum: 1,
      maximum: 100,
    });
    expect(plays.responses['200'].content['application/json'].schema.required).toContain('next');
    // The headers and the error codes are in the document, and so are formats and allowed values.
    expect(plays.responses['429'].headers['Retry-After']).toBeDefined();
    expect(doc.components.headers['RateLimit-Remaining']).toBeDefined();
    expect(doc.paths['/api/v1/delivery'].get.responses['404']).toBeDefined();
    expect(doc.paths['/api/v1/key'].get.responses['403']).toBeUndefined();
    const origins = doc.paths['/api/v1/origins'].get;
    expect(origins.parameters.find((p: { name: string }) => p.name === 'days').schema.enum).toEqual([
      7, 30, 90, 365,
    ]);
    expect(
      origins.responses['200'].content['application/json'].schema.properties.data.properties.since.format,
    ).toBe('date-time');
    expect(res.body).not.toContain('9007199254740991');
  });

  it('is listed in the guide, endpoint by endpoint, scope by scope', () => {
    const guide = readFileSync(fileURLToPath(new URL('../../../docs/guide/api.md', import.meta.url)), 'utf8');
    for (const r of documented()) expect(guide, r.url).toContain(r.url.replace('/api/v1', ''));
    for (const s of SCOPE_IDS) expect(guide, s).toContain(`\`${s}\``);
  });
});

describe('deprecation', () => {
  it('says so in the headers of every answer and in the document, and only for that route', async () => {
    const app = Fastify();
    app.decorateRequest('apiKey', null);
    app.addHook('onRequest', async (req) => {
      req.apiKey = {
        id: 'k',
        name: 'k',
        userId: 'u',
        role: 'admin',
        scopes: new Set(),
        ratePerMinute: 60,
        expiresAt: null,
        lastUsedAt: null,
      };
    });
    const api = new Api(app);
    const spec = { tag: 'Old', scope: null, summary: 's', data: z.object({ ok: z.boolean() }) };
    api.get({ ...spec, id: 'getOld', path: '/old', deprecated: { sunset: '2027-12-31' } }, () => ({
      ok: true,
    }));
    api.get({ ...spec, id: 'getNew', path: '/new' }, () => ({ ok: true }));
    const old = await app.inject({ url: '/api/v1/old' });
    expect(old.headers.deprecation).toBe('true');
    expect(old.headers.sunset).toBe('Fri, 31 Dec 2027 00:00:00 GMT');
    expect((await app.inject({ url: '/api/v1/new' })).headers.deprecation).toBeUndefined();
    const doc = buildOpenApi(api.endpoints, '0.0.0') as {
      paths: Record<string, { get: Record<string, unknown> }>;
    };
    expect(doc.paths['/api/v1/old']!.get.deprecated).toBe(true);
    expect(doc.paths['/api/v1/new']!.get.deprecated).toBeUndefined();
  });

  it('refuses two endpoints with the same operation id or path', () => {
    const app = Fastify();
    const api = new Api(app);
    const spec = { tag: 'T', scope: null, summary: 's', data: z.object({}) };
    api.get({ ...spec, id: 'a', path: '/a' }, () => ({}));
    expect(() => api.get({ ...spec, id: 'a', path: '/b' }, () => ({}))).toThrow();
    expect(() => api.get({ ...spec, id: 'b', path: '/a' }, () => ({}))).toThrow();
  });
});
