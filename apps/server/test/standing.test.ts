// People › Standing: what moves it (only a confirmed signal or a hand adjustment with a note), how it
// wears off, what a merge does, what is kept and for how long, who may ask, and what it costs to read.
// Every name, place and address is invented.
import { DEFAULT_STANDING, defineAdapter, RULE_IDS, standingAt, type StandingLine } from '@wardarr/core';
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { standingEvents, streamHistory } from '../src/db/schema.js';
import type { StandingChange } from '../src/standing/service.js';
import { authHeaders, createTestApp, FAKE_KEY, setupAdmin } from './helpers.js';

const fakeMedia = defineAdapter({
  id: 'fakemedia',
  name: 'Fake Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [{ key: 'apiKey', kind: 'secret', label: 'fields.apiKey', required: true }],
  credentials: z.object({ apiKey: z.string().min(1) }),
  capabilities: ['sessions'],
  create: () => ({ testConnection: async () => ({ version: '10.11.0' }), sessions: async () => [] }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: Record<string, string>;
let viewer: Record<string, string>;
let one = '';
let two = '';
let three = '';

const MIN = 60_000;
const client = (db: unknown) => (db as { $client: Database.Database }).$client;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const REAL = Date.now();
let offset = 0;
let n = 0;

const LISBON = {
  geoKind: 'public',
  country: 'PT',
  region: 'Lisbon',
  city: 'Lisbon',
  lat: 38.72,
  lon: -9.14,
  accuracyKm: 20,
  address: '203.0.113.7',
};
const BERLIN = {
  geoKind: 'public',
  country: 'DE',
  region: 'Berlin',
  city: 'Berlin',
  lat: 52.52,
  lon: 13.4,
  accuracyKm: 25,
  address: '198.51.100.9',
};

function play(server: string, user: string, where: typeof LISBON, ago: number, minutes = 60) {
  const started = REAL - ago;
  t.db
    .insert(streamHistory)
    .values({
      instanceId: server,
      sessionId: `s${++n}`,
      user,
      title: `Example Film ${n}`,
      mediaType: 'movie',
      startedAt: new Date(started).toISOString(),
      lastSeenAt: new Date(started + minutes * MIN).toISOString(),
      endedAt: new Date(started + minutes * MIN).toISOString(),
      playedMs: minutes * MIN,
      ...where,
    })
    .run();
}

const get = (headers: Record<string, string>, url: string) => t.app.inject({ method: 'GET', url, headers });
const send = (
  headers: Record<string, string>,
  method: 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) => t.app.inject({ method, url, headers, payload: payload as never });

interface Line {
  id: number;
  kind: 'signal' | 'manual';
  rule: string | null;
  signal: number | null;
  points: number;
  holdDays: number;
  fadeDays: number;
  occurredAt: string;
  at: string;
  endsAt: string;
  actor: string;
  note: string | null;
  origin: { id: number; name: string };
  withdrawn: { at: string; by: string | null; why: string; note: string | null } | null;
}
interface Detail {
  person: { id: number; name: string };
  standing: {
    standing: number;
    band: string;
    counting: number;
    cleanOn: string | null;
    groups: Array<{ origin: number; name: string; standing: number }>;
  };
  lines: Line[];
  more: boolean;
}
interface Sig {
  id: number;
  rule: string;
  person: { id: number; name: string };
  status: string;
}
const detail = async (id: number) => (await get(admin, `/api/standing/${id}`)).json() as Detail;
const listed = async () =>
  (await get(admin, '/api/standing')).json() as {
    people: Array<{ id: number; standing: number; band: string; counting: number; groups: number }>;
  };
const signalsOf = async (name: string) =>
  (((await get(admin, '/api/signals?view=all&limit=200')).json() as { signals: Sig[] }).signals ?? []).filter(
    (s) => s.person.name === name,
  );
const decide = (id: number, status: string, note?: string) =>
  send(admin, 'POST', `/api/signals/${id}/status`, { status, note });
const later = (ms: number) => {
  offset = ms;
};
const peopleIds = async () => {
  const r = (await get(admin, '/api/people?days=30')).json() as {
    people: Array<{ id: number; name: string }>;
  };
  return new Map(r.people.map((p) => [p.name, p.id]));
};

beforeAll(async () => {
  t = await createTestApp({ adapters: [fakeMedia] });
  admin = await setupAdmin(t);
  const add = async (name: string) =>
    (
      await t.app.inject({
        method: 'POST',
        url: '/api/instances',
        headers: admin,
        payload: {
          adapter: 'fakemedia',
          name,
          baseUrl: `http://${name.replace(/\W/g, '')}.example.test`,
          fields: { apiKey: FAKE_KEY },
        },
      })
    ).json().id as string;
  one = await add('Example Server');
  two = await add('Other Server');
  three = await add('Third Server');
  (t.standing as unknown as { now: () => Date }).now = () => new Date(Date.now() + offset);

  // Ada has a home in Lisbon and, an hour after a Lisbon play, a play in Berlin: one signal of each place kind.
  for (let d = 12; d >= 7; d--) play(one, 'ada', LISBON, d * DAY);
  play(one, 'ada', LISBON, 3 * HOUR, 60);
  play(one, 'ada', BERLIN, 2 * HOUR - 30 * MIN, 30);
  play(one, 'ada', LISBON, 5 * DAY, 60);
  play(one, 'ada', BERLIN, 5 * DAY - 30 * MIN, 60);
  // Bo, Cy and Dee only need to exist as people.
  play(one, 'bo', LISBON, 2 * DAY);
  play(one, 'cy', LISBON, 2 * DAY);
  play(two, 'cy-on-two', LISBON, 2 * DAY);
  play(one, 'dee', LISBON, 2 * DAY);
  // Hal, Ivy and Jo each live on a server of their own: three people that can be merged one into the next.
  play(two, 'hal', LISBON, 2 * DAY);
  play(three, 'ivy', LISBON, 2 * DAY);
  play(one, 'jo', LISBON, 2 * DAY);

  expect(
    (
      await t.app.inject({
        method: 'POST',
        url: '/api/users',
        headers: admin,
        payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
      })
    ).statusCode,
  ).toBeLessThan(300);
  viewer = authHeaders(
    await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-wardarr-request': '1' },
      payload: { username: 'viewer', password: 'viewer-password-1' },
    }),
  );
  (t.signals as unknown as { env: { available: () => unknown } }).env.available = () => ({
    places: true,
    networks: true,
  });
  await send(admin, 'POST', '/api/signals/run', { full: true });
});
afterAll(async () => t.close());
afterEach(() => later(0));

describe('who may ask', () => {
  it('is for admins only, on every route', async () => {
    const calls: Array<['GET' | 'POST' | 'PUT', string, unknown?]> = [
      ['GET', '/api/standing'],
      ['GET', '/api/standing/preview?signal=1'],
      ['GET', '/api/standing/settings'],
      ['PUT', '/api/standing/settings', {}],
      ['GET', '/api/standing/1'],
      ['POST', '/api/standing/1/adjust', { points: -5, note: 'A reason' }],
      ['POST', '/api/standing/lines/1/withdraw', {}],
    ];
    for (const [method, url, payload] of calls) {
      expect(
        (await send(viewer, method as 'POST', url, payload)).statusCode,
        `${method} ${url} as a user`,
      ).toBe(403);
      const anon = await t.app.inject({
        method,
        url,
        headers: { 'x-wardarr-request': '1' },
        payload: payload as never,
      });
      expect(anon.statusCode, `${method} ${url} anonymous`).toBe(401);
    }
    const mine = t.routes.filter((r) => r.url.startsWith('/api/standing'));
    expect(mine.length).toBeGreaterThanOrEqual(calls.length);
    expect(mine.every((r) => r.access === 'admin')).toBe(true);
  });
});

describe('what moves it', () => {
  it('starts clean, and nobody is listed until something counts', async () => {
    const ids = await peopleIds();
    const ada = ids.get('ada')!;
    expect(ada).toBeGreaterThan(0);
    const d = await detail(ada);
    expect(d.standing).toMatchObject({ standing: 100, band: 'clean', counting: 0, cleanOn: null });
    expect(d.lines).toEqual([]);
    expect((await listed()).people).toEqual([]);
    expect((await get(admin, '/api/standing/99999')).statusCode).toBe(404);
  });

  it('is not moved by a signal that is only new, acknowledged or expected', async () => {
    const sigs = await signalsOf('ada');
    expect(sigs.length).toBeGreaterThanOrEqual(2);
    const [a, b] = sigs;
    expect((await decide(a!.id, 'acknowledged')).statusCode).toBe(200);
    expect((await decide(b!.id, 'expected')).statusCode).toBe(200);
    const d = await detail(a!.person.id);
    expect(d.standing.standing).toBe(100);
    expect(d.lines).toEqual([]);
    // Taking those back is no movement either.
    await decide(a!.id, 'new');
    await decide(b!.id, 'new');
    expect((await detail(a!.person.id)).lines).toEqual([]);
  });

  it('shows what confirming would do before it is done, and then does exactly that', async () => {
    const [first] = (await signalsOf('ada')).filter((s) => s.rule === 'impossibleTravel');
    expect(first).toBeTruthy();
    const preview = (await get(admin, `/api/standing/preview?signal=${first!.id}`)).json() as {
      weight: number;
      from: number;
      to: number;
      holdDays: number;
      fadeDays: number;
      counted: unknown;
    };
    expect(preview).toMatchObject({
      weight: 20,
      from: 100,
      to: 80,
      holdDays: 30,
      fadeDays: 150,
      counted: null,
    });
    expect((await get(admin, '/api/standing/preview?signal=99999')).statusCode).toBe(404);
    const changes: StandingChange[] = [];
    t.standing.onChange((c) => changes.push(c));
    expect((await decide(first!.id, 'confirmed', 'Checked the evidence.')).statusCode).toBe(200);
    const d = await detail(first!.person.id);
    expect(d.standing).toMatchObject({ standing: 80, band: 'good', counting: 1 });
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({
      kind: 'signal',
      rule: 'impossibleTravel',
      signal: first!.id,
      points: -20,
      actor: 'admin',
      withdrawn: null,
    });
    expect(Date.parse(d.lines[0]!.endsAt) - Date.parse(d.lines[0]!.occurredAt)).toBe(180 * DAY);
    expect(d.standing.cleanOn).toBe(d.lines[0]!.endsAt);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ from: 100, to: 80, kind: 'added', person: { name: 'ada' } });
    const list = await listed();
    expect(list.people).toEqual([expect.objectContaining({ id: d.person.id, standing: 80, band: 'good' })]);
    // Confirming it again with nothing new does not count twice.
    await decide(first!.id, 'confirmed', 'Again.');
    expect((await detail(first!.person.id)).lines).toHaveLength(1);
    expect(
      (
        (await get(admin, `/api/standing/preview?signal=${first!.id}`)).json() as {
          counted: { points: number };
        }
      ).counted.points,
    ).toBe(-20);
  });

  it('takes the line back, and says why, when the signal is reopened or marked expected', async () => {
    const [first] = (await signalsOf('ada')).filter((s) => s.rule === 'impossibleTravel');
    const person = first!.person.id;
    expect((await decide(first!.id, 'expected')).statusCode).toBe(200);
    let d = await detail(person);
    expect(d.standing.standing).toBe(100);
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]!.withdrawn).toMatchObject({ why: 'expected', by: 'admin' });
    // Confirmed again later: a new line, and the taken-back one stays in the history.
    expect((await decide(first!.id, 'new')).statusCode).toBe(200);
    expect((await decide(first!.id, 'confirmed')).statusCode).toBe(200);
    d = await detail(person);
    expect(d.standing.standing).toBe(80);
    expect(d.lines).toHaveLength(2);
    expect(d.lines.filter((l) => l.withdrawn === null)).toHaveLength(1);
  });

  it('replaces its line when confirmed again, and never counts the old and the new together', async () => {
    const first = (await signalsOf('ada')).find((s) => s.rule === 'impossibleTravel')!;
    expect(first.status).toBe('confirmed');
    const ada = first.person.id;
    // The decision is ten minutes old by the time the service hears of it (its clock is ten minutes on).
    later(10 * MIN);
    const decided = new Date().toISOString();
    const signal = t.signals.get(first.id)!;
    const changes: StandingChange[] = [];
    t.standing.onChange((c) => changes.push(c));
    (
      t.standing as unknown as {
        record: (s: unknown, a: { id: null; name: string }, at: string) => void;
      }
    ).record({ ...signal, lastAt: decided }, { id: null, name: 'admin' }, decided);
    const d = await detail(ada);
    const mine = d.lines.filter((l) => l.signal === first.id);
    const old = mine.find((l) => l.withdrawn)!;
    expect(old.withdrawn).toMatchObject({ why: 'again', at: decided });
    expect(mine.find((l) => !l.withdrawn)!.at).toBe(decided);
    // The series between the two moments: one line counts, never both.
    const lines: StandingLine[] = d.lines.map((l) => ({
      id: l.id,
      origin: l.origin.id,
      points: l.points,
      at: Date.parse(l.at),
      occurredAt: Date.parse(l.occurredAt),
      holdDays: l.holdDays,
      fadeDays: l.fadeDays,
      withdrawnAt: l.withdrawn ? Date.parse(l.withdrawn.at) : null,
    }));
    expect(standingAt(lines, Date.parse(decided) + 5 * MIN)).toBe(d.standing.standing);
    expect(standingAt(lines, Date.parse(decided) + 1)).toBe(d.standing.standing);
    // Heard once the whole replacement is written: the old line leaves, then the new one comes.
    expect(changes.map((c) => c.kind)).toEqual(['withdrawn', 'added']);
    expect(changes[1]!.to).toBe(d.standing.standing);
  });

  it('adds a second confirmed signal, by its own weight', async () => {
    const other = (await signalsOf('ada')).find((s) => s.rule !== 'impossibleTravel' && s.status === 'new');
    expect(other).toBeTruthy();
    await decide(other!.id, 'confirmed');
    const d = await detail(other!.person.id);
    const w = other!.rule === 'concurrentPlaces' ? 15 : 10;
    expect(d.standing.standing).toBe(100 - 20 - w);
    expect(d.standing.counting).toBe(2);
  });
});

describe('time', () => {
  it('holds, fades and comes back to clean on the day it says', async () => {
    const ada = (await peopleIds()).get('ada')!;
    const d0 = await detail(ada);
    const active = d0.lines.filter((l) => l.withdrawn === null);
    const last = Math.max(...active.map((l) => Date.parse(l.endsAt)));
    expect(Date.parse(d0.standing.cleanOn!)).toBe(last);
    const start = d0.standing.standing;
    // The incident was a few hours to days ago: a month on, it still counts in full.
    later(20 * DAY);
    expect((await detail(ada)).standing.standing).toBe(start);
    // In the middle of the fade, some of it is back, and none of it by a different rule.
    later(100 * DAY);
    const mid = (await detail(ada)).standing.standing;
    expect(mid).toBeGreaterThan(start);
    expect(mid).toBeLessThan(100);
    expect((await listed()).people.find((p) => p.id === ada)?.standing).toBe(mid);
    // After the end it is clean and no longer listed, but the history still says what happened.
    later(last + HOUR - Date.now());
    const end = await detail(ada);
    expect(end.standing).toMatchObject({ standing: 100, band: 'clean', counting: 0, cleanOn: null });
    expect(end.lines.length).toBeGreaterThanOrEqual(3);
    expect((await listed()).people).toEqual([]);
    later(0);
  });

  it('weighs an old incident as an old one, whenever it was confirmed', async () => {
    const ids = await peopleIds();
    const bo = ids.get('bo')!;
    // A hand adjustment is dated now; a confirmed signal is dated by its incident. Make a signal for Bo by
    // writing the line the way a confirmation of a five-month-old pattern would (150 days into a 180-day life).
    const at = new Date(REAL).toISOString();
    t.db
      .insert(standingEvents)
      .values({
        viewerId: bo,
        originId: bo,
        originName: 'bo',
        kind: 'signal',
        signalId: null,
        rule: 'geography',
        points: -15,
        holdDays: 30,
        fadeDays: 150,
        occurredAt: new Date(REAL - 150 * DAY).toISOString(),
        at,
        endsAt: new Date(REAL + 30 * DAY).toISOString(),
        actorName: 'admin',
      })
      .run();
    // 120 of 150 fade days gone: 3 of 15 points still count.
    expect((await detail(bo)).standing.standing).toBe(97);
    t.db.run(sql`delete from standing_events where viewer_id = ${bo}`);
  });
});

describe('by hand', () => {
  it('needs a note, a whole number of points inside the limit, and says who did it', async () => {
    const bo = (await peopleIds()).get('bo')!;
    const bad = [
      { points: -10 },
      { points: -10, note: '' },
      { points: -10, note: 'ab' },
      { points: 0, note: 'Nothing to say' },
      { points: 51, note: 'Too much' },
      { points: -51, note: 'Too much' },
      { points: 2.5, note: 'Not whole' },
      { points: '5', note: 'A string' },
    ];
    for (const b of bad)
      expect((await send(admin, 'POST', `/api/standing/${bo}/adjust`, b)).statusCode, JSON.stringify(b)).toBe(
        400,
      );
    expect(
      (await send(admin, 'POST', '/api/standing/99999/adjust', { points: -5, note: 'Nobody' })).statusCode,
    ).toBe(404);
    const ok = await send(admin, 'POST', `/api/standing/${bo}/adjust`, {
      points: -12,
      note: '  Lent the account   to a neighbour\u0000 ',
    });
    expect(ok.statusCode).toBe(200);
    const d = await detail(bo);
    expect(d.standing.standing).toBe(88);
    expect(d.lines[0]).toMatchObject({
      kind: 'manual',
      points: -12,
      actor: 'admin',
      rule: null,
      signal: null,
    });
    expect(d.lines[0]!.note).toBe('Lent the account to a neighbour');
  });

  it('can be credited, never above 100, and taken back with the line kept', async () => {
    const bo = (await peopleIds()).get('bo')!;
    await send(admin, 'POST', `/api/standing/${bo}/adjust`, { points: 40, note: 'Vouched for by a friend' });
    expect((await detail(bo)).standing.standing).toBe(100);
    // Offset by a credit, there is nothing to look at: Bo is not listed as someone below clean.
    expect((await listed()).people.find((p) => p.id === bo)).toBeUndefined();
    const lines = (await detail(bo)).lines;
    const minus = lines.find((l) => l.points === -12)!;
    const r = await send(admin, 'POST', `/api/standing/lines/${minus.id}/withdraw`, { note: 'Mistake' });
    expect(r.statusCode).toBe(200);
    const after = await detail(bo);
    expect(after.lines.find((l) => l.id === minus.id)!.withdrawn).toMatchObject({
      why: 'manual',
      by: 'admin',
      note: 'Mistake',
    });
    expect((await send(admin, 'POST', `/api/standing/lines/${minus.id}/withdraw`, {})).statusCode).toBe(409);
    expect((await send(admin, 'POST', '/api/standing/lines/99999/withdraw', {})).statusCode).toBe(404);
  });

  it('refuses to take back a line a signal made: that is done on the signal', async () => {
    const ada = (await peopleIds()).get('ada')!;
    later(0);
    const line = (await detail(ada)).lines.find((l) => l.kind === 'signal' && l.withdrawn === null)!;
    expect((await send(admin, 'POST', `/api/standing/lines/${line.id}/withdraw`, {})).statusCode).toBe(409);
  });
});

describe('settings', () => {
  it('are clamped, apply to new lines only, and say what each kind weighs', async () => {
    const r = await send(admin, 'PUT', '/api/standing/settings', {
      weights: { impossibleTravel: 99, geography: -4, bogus: 5 },
      holdDays: 10,
      fadeDays: 20,
      keepDays: 5,
    });
    const s = (
      r.json() as { settings: { weights: Record<string, number>; holdDays: number; keepDays: number } }
    ).settings;
    expect(s.weights.impossibleTravel).toBe(50);
    expect(s.weights.geography).toBe(0);
    expect(Object.keys(s.weights).sort()).toEqual([...RULE_IDS].sort());
    expect(s.keepDays).toBe(30);
    // What is already in the ledger keeps the terms it was made under.
    const ada = (await peopleIds()).get('ada')!;
    const first = (await detail(ada)).lines.find(
      (l) => l.rule === 'impossibleTravel' && l.withdrawn === null,
    )!;
    expect(first.points).toBe(-20);
    expect(Date.parse(first.endsAt) - Date.parse(first.occurredAt)).toBe(180 * DAY);
    // A body that leaves things out changes only what it names: the rest stays as saved.
    const read = async () =>
      (
        (await get(admin, '/api/standing/settings')).json() as {
          settings: { holdDays: number; fadeDays: number; weights: Record<string, number> };
        }
      ).settings;
    await send(admin, 'PUT', '/api/standing/settings', { weights: { geography: 7 } });
    expect(await read()).toMatchObject({ holdDays: 10, fadeDays: 20 });
    expect((await read()).weights).toMatchObject({ geography: 7, impossibleTravel: 50 });
    await send(admin, 'PUT', '/api/standing/settings', {});
    expect((await read()).holdDays).toBe(10);
    // Back to the defaults, said in full.
    await send(admin, 'PUT', '/api/standing/settings', {
      weights: DEFAULT_STANDING.weights,
      holdDays: DEFAULT_STANDING.holdDays,
      fadeDays: DEFAULT_STANDING.fadeDays,
      keepDays: DEFAULT_STANDING.keepDays,
    });
    expect(await read()).toMatchObject({ holdDays: 30, fadeDays: 150, weights: DEFAULT_STANDING.weights });
  });
});

describe('merging people', () => {
  it('takes the lowest history, never the sum, and gives each history back when the merge is undone', async () => {
    const ids = await peopleIds();
    const a = ids.get('cy')!;
    const b = ids.get('cy-on-two')!;
    expect(a && b).toBeTruthy();
    await send(admin, 'POST', `/api/standing/${a}/adjust`, { points: -30, note: 'First account' });
    await send(admin, 'POST', `/api/standing/${b}/adjust`, { points: -20, note: 'Second account' });
    await send(admin, 'POST', `/api/standing/${b}/adjust`, { points: -15, note: 'Second account, again' });
    const merged = await send(admin, 'POST', '/api/people/merge', { into: a, from: b });
    expect(merged.statusCode).toBe(200);
    const d = await detail(a);
    // 70 and 65: the lowest, not 100 - 65 - ... summed to 35.
    expect(d.standing.standing).toBe(65);
    expect(d.standing.groups).toEqual([
      { origin: a, name: 'cy', standing: 70 },
      { origin: b, name: 'cy-on-two', standing: 65 },
    ]);
    expect(d.lines).toHaveLength(3);
    expect((await get(admin, `/api/standing/${b}`)).statusCode).toBe(404);
    expect((await listed()).people.find((p) => p.id === a)).toMatchObject({ standing: 65, groups: 2 });
    // A clean account merged with a marked one does not hide it: the marked one stays marked.
    const changeId = ((await get(admin, '/api/people/changes')).json() as { changes: Array<{ id: number }> })
      .changes[0]!.id;
    expect((await send(admin, 'POST', `/api/people/changes/${changeId}/undo`)).statusCode).toBe(200);
    expect((await detail(a)).standing.standing).toBe(70);
    expect((await detail(b)).standing.standing).toBe(65);
    expect((await detail(b)).lines).toHaveLength(2);
  });

  it('gives each history back when a chain of merges is undone, the last merge first', async () => {
    const ids = await peopleIds();
    const [hal, ivy, jo] = [ids.get('hal')!, ids.get('ivy')!, ids.get('jo')!];
    expect(hal && ivy && jo).toBeTruthy();
    await send(admin, 'POST', `/api/standing/${hal}/adjust`, { points: -30, note: 'Hal first' });
    await send(admin, 'POST', `/api/standing/${ivy}/adjust`, { points: -20, note: 'Ivy next' });
    await send(admin, 'POST', `/api/standing/${jo}/adjust`, { points: -10, note: 'Jo last' });
    expect((await send(admin, 'POST', '/api/people/merge', { into: ivy, from: hal })).statusCode).toBe(200);
    expect((await send(admin, 'POST', '/api/people/merge', { into: jo, from: ivy })).statusCode).toBe(200);
    expect((await detail(jo)).lines).toHaveLength(3);
    expect((await detail(jo)).standing.standing).toBe(70);
    const lastChange = async () =>
      (
        (await get(admin, '/api/people/changes')).json() as {
          changes: Array<{ id: number; undoneAt: string | null; kind: string }>;
        }
      ).changes.find((c) => c.kind === 'merge' && !c.undoneAt)!.id;
    // Undo the second merge: Ivy comes back with her own line and Hal's, which came with her. Jo keeps his.
    expect((await send(admin, 'POST', `/api/people/changes/${await lastChange()}/undo`)).statusCode).toBe(
      200,
    );
    expect((await detail(jo)).lines.map((l) => l.origin.id)).toEqual([jo]);
    expect((await detail(jo)).standing.standing).toBe(90);
    expect((await detail(ivy)).lines.map((l) => l.origin.id).sort()).toEqual([hal, ivy].sort());
    expect((await detail(ivy)).standing.standing).toBe(70);
    // Then the first: Hal gets his own back, Ivy keeps hers.
    const undone = await send(admin, 'POST', '/api/people/changes/' + (await lastChange()) + '/undo');
    expect(undone.statusCode).toBe(200);
    expect((await detail(hal)).standing.standing).toBe(70);
    expect((await detail(hal)).lines.map((l) => l.origin.id)).toEqual([hal]);
    expect((await detail(ivy)).standing.standing).toBe(80);
    expect((await detail(ivy)).lines.map((l) => l.origin.id)).toEqual([ivy]);
    expect((await detail(jo)).standing.standing).toBe(90);
  });

  it('forgets a person for good, history included', async () => {
    const dee = (await peopleIds()).get('dee')!;
    await send(admin, 'POST', `/api/standing/${dee}/adjust`, { points: -10, note: 'To be forgotten' });
    expect((await detail(dee)).lines).toHaveLength(1);
    expect((await send(admin, 'DELETE', `/api/people/${dee}`)).statusCode).toBe(200);
    expect(
      t.db
        .select()
        .from(standingEvents)
        .all()
        .filter((l) => l.viewerId === dee),
    ).toEqual([]);
    expect((await get(admin, `/api/standing/${dee}`)).statusCode).toBe(404);
  });
});

describe('upkeep', () => {
  it('fills the gap a failed write left, and takes back a line whose signal is no longer confirmed', async () => {
    const ada = (await peopleIds()).get('ada')!;
    const before = (await detail(ada)).lines.filter((l) => l.withdrawn === null);
    expect(before.length).toBeGreaterThanOrEqual(2);
    const victim = before.find((l) => l.kind === 'signal')!;
    // A line is lost: reconcile writes it again from the signal, counted from the day it was decided.
    t.db.run(sql`delete from standing_events where id = ${victim.id}`);
    expect(t.standing.reconcile()).toMatchObject({ added: 1, withdrawn: 0 });
    expect((await detail(ada)).lines.filter((l) => l.withdrawn === null)).toHaveLength(before.length);
    // A signal changes behind the listener's back: its line is taken back.
    t.db.run(sql`update signals set status = 'new' where id = ${victim.signal}`);
    expect(t.standing.reconcile()).toMatchObject({ withdrawn: 1 });
    const after = (await detail(ada)).lines;
    expect(after.filter((l) => l.withdrawn === null)).toHaveLength(before.length - 1);
    expect(after.find((l) => l.withdrawn?.why === 'gone')).toBeTruthy();
    // Nothing more to do: it is idempotent.
    expect(t.standing.reconcile()).toEqual({ added: 0, withdrawn: 0 });
    t.db.run(sql`update signals set status = 'confirmed' where id = ${victim.signal}`);
    expect(t.standing.reconcile().added).toBe(1);
  });

  it('does not bring an old confirmation back every day after retention removed it', async () => {
    const ada = (await peopleIds()).get('ada')!;
    later(560 * DAY);
    expect(t.standing.prune()).toBeGreaterThan(0);
    expect((await detail(ada)).lines).toEqual([]);
    expect(t.standing.reconcile()).toEqual({ added: 0, withdrawn: 0 });
    expect((await detail(ada)).lines).toEqual([]);
    later(0);
  });

  it('keeps what stopped counting until the retention is over, then drops it', async () => {
    const bo = (await peopleIds()).get('bo')!;
    await send(admin, 'POST', `/api/standing/${bo}/adjust`, { points: -5, note: 'A small one' });
    later(200 * DAY);
    t.standing.prune();
    expect((await detail(bo)).lines.some((l) => l.note === 'A small one')).toBe(true);
    later(180 * DAY + 366 * DAY);
    t.standing.prune();
    expect((await detail(bo)).lines.some((l) => l.note === 'A small one')).toBe(false);
    later(0);
  });
});

describe('cost and privacy', () => {
  it('reads what counts through one index, however long the history is', async () => {
    const bo = (await peopleIds()).get('bo')!;
    const people = (await peopleIds()).size;
    expect(people).toBeGreaterThan(0);
    const insert = client(t.db).prepare(
      `insert into standing_events (viewer_id, origin_id, origin_name, kind, points, hold_days, fade_days, occurred_at, at, ends_at, actor_name)
       values (?, ?, 'x', 'manual', -5, 30, 150, ?, ?, ?, 'admin')`,
    );
    const old = new Date(REAL - 500 * DAY).toISOString();
    const gone = new Date(REAL - 320 * DAY).toISOString();
    const live = new Date(REAL + 90 * DAY).toISOString();
    const now = new Date(REAL).toISOString();
    client(t.db).transaction(() => {
      // 60,000 lines that stopped counting long ago, and 300 spread over 300 people that still count.
      for (let i = 0; i < 60_000; i++)
        insert.run(1_000_000 + (i % 3000), 1_000_000 + (i % 3000), old, old, gone);
      for (let i = 0; i < 300; i++) insert.run(2_000_000 + i, 2_000_000 + i, now, now, live);
    })();
    const plan = (
      client(t.db)
        .prepare(
          `explain query plan select * from standing_events where withdrawn_at is null and ends_at > ?`,
        )
        .all(now) as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join(' ');
    expect(plan).toContain('standing_events_ends');
    const started = performance.now();
    const list = t.standing.list();
    const took = performance.now() - started;
    expect(list.filter((p) => p.id >= 2_000_000)).toHaveLength(300);
    // The 60,000 old lines are never touched: the answer follows the lines that count.
    expect(took).toBeLessThan(250);
    const d0 = performance.now();
    expect((await get(admin, `/api/standing/${bo}`)).statusCode).toBe(200);
    expect(performance.now() - d0).toBeLessThan(250);
    t.db.run(sql`delete from standing_events where viewer_id >= 1000000`);
  });

  it('carries no player address anywhere in what it returns', async () => {
    const ada = (await peopleIds()).get('ada')!;
    await send(admin, 'POST', `/api/standing/${ada}/adjust`, { points: -5, note: 'Shown on the page' });
    const text = [
      (await get(admin, `/api/standing/${ada}`)).body,
      (await get(admin, '/api/standing')).body,
      (await get(admin, '/api/standing/settings')).body,
    ].join('\n');
    expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  });
});
