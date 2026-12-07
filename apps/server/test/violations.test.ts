// People > Signals > Log: the record of what happened to every signal. Detections and decisions are
// written as they happen, the evidence of a confirmation is frozen, notes are appended, the file taken out
// is bounded and safe to open, and what is old is folded into months. Every name, place and address is
// invented (documentation ranges, made-up towns).
import SQLite from 'better-sqlite3';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { briefOf, bucketAt, defineAdapter, MAX_EXPORT_ROWS } from '@wardarr/core';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { signals, streamHistory, violationEvents, violationRollup, viewers } from '../src/db/schema.js';
import { taughtKept, ViolationsService } from '../src/violations/service.js';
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
let server = '';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.now();
let n = 0;

const PLACES = {
  lisbon: {
    geoKind: 'public',
    country: 'PT',
    region: 'Lisbon',
    city: 'Lisbon',
    lat: 38.72,
    lon: -9.14,
    accuracyKm: 20,
    address: '203.0.113.7',
  },
  berlin: {
    geoKind: 'public',
    country: 'DE',
    region: 'Berlin',
    city: 'Berlin',
    lat: 52.52,
    lon: 13.4,
    accuracyKm: 25,
    address: '198.51.100.9',
  },
} as const;
const ADDRESSES = ['203.0.113.7', '198.51.100.9'];

function play(
  user: string,
  where: (typeof PLACES)[keyof typeof PLACES],
  ago: number,
  minutes = 60,
  title?: string,
) {
  const started = NOW - ago;
  t.db
    .insert(streamHistory)
    .values({
      instanceId: server,
      sessionId: `s${++n}`,
      user,
      title: title ?? `Example Film ${n}`,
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

interface Ev {
  id: number;
  at: string;
  kind: string;
  person: { id: number; name: string } | null;
  signal: number | null;
  now: { status: string; resolved: boolean } | null;
  rule: string | null;
  from: string | null;
  to: string | null;
  via: number | null;
  by: string | null;
  note: string | null;
  brief: {
    facts: Record<string, unknown>;
    ends: Array<{ place: string; city: string | null; region: string | null; network: string | null }>;
  } | null;
  detail: Record<string, unknown> | null;
  frozen: boolean;
}
interface Page {
  events: Ev[];
  more: boolean;
  next: number | null;
  oldest: string | null;
  total: number | null;
}
const page = async (q = '') => (await get(admin, `/api/violations${q}`)).json() as Page;
const run = async () => send(admin, 'POST', '/api/signals/run', { full: true });
const decide = (id: number, body: Record<string, unknown>) =>
  send(admin, 'POST', `/api/signals/${id}/status`, body);
const signalOf = (name: string, rule: string) => {
  const row = t.db
    .select({ id: signals.id })
    .from(signals)
    .innerJoin(viewers, eq(viewers.id, signals.viewerId))
    .where(sql`${viewers.name} = ${name} and ${signals.rule} = ${rule}`)
    .get();
  return row!.id;
};
const personId = (name: string) => t.db.select().from(viewers).where(eq(viewers.name, name)).get()!.id;

beforeAll(async () => {
  t = await createTestApp({ adapters: [fakeMedia] });
  admin = await setupAdmin(t);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers: admin,
    payload: {
      adapter: 'fakemedia',
      name: 'Example Server',
      baseUrl: 'http://svc.example.test',
      fields: { apiKey: FAKE_KEY },
    },
  });
  server = res.json().id as string;
  // Ada: Lisbon is home; Berlin half an hour after a Lisbon play (travel) and once while one ran (two places).
  for (let d = 12; d >= 7; d--) play('ada', PLACES.lisbon, d * DAY);
  play('ada', PLACES.lisbon, 3 * HOUR, 60, 'The Salt Archive');
  play('ada', PLACES.berlin, 2 * HOUR - 30 * MIN, 30, 'Kestrel Station');
  play('ada', PLACES.lisbon, 5 * DAY, 60);
  play('ada', PLACES.berlin, 5 * DAY - 30 * MIN, 60);
  // Di: has not played for 150 days (dormancy, switched on below).
  for (const d of [150, 160, 170]) play('di', PLACES.lisbon, d * DAY, 40);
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
});
afterAll(async () => t.close());

describe('who may ask', () => {
  it('is for admins only, on every route, and every route says so', async () => {
    const calls: Array<['GET' | 'POST' | 'PUT', string, unknown?]> = [
      ['GET', '/api/violations'],
      ['GET', '/api/violations/timeline'],
      ['GET', '/api/violations/settings'],
      ['PUT', '/api/violations/settings', {}],
      ['POST', '/api/violations/notes', { signal: 1, note: 'x' }],
      ['POST', '/api/violations/export', { format: 'csv' }],
      ['GET', '/api/violations/1'],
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
    const mine = t.routes.filter((r) => r.url.startsWith('/api/violations'));
    expect(mine.length).toBeGreaterThanOrEqual(calls.length);
    expect(mine.every((r) => r.access === 'admin')).toBe(true);
  });
});

describe('writing what happens', () => {
  it('writes a detection down once, with the numbers of its sentence and no session', async () => {
    expect((await page()).events).toHaveLength(0);
    await run();
    const l = await page();
    const travel = l.events.filter((e) => e.kind === 'raised' && e.rule === 'impossibleTravel');
    expect(travel).toHaveLength(1);
    expect(travel[0]!.person!.name).toBe('ada');
    expect(travel[0]!.brief!.facts.apartKm).toBeGreaterThan(2000);
    // Only the country is kept, never the town, the region or the network.
    expect(travel[0]!.brief!.ends.map((e) => e.place)).toContain('at:DE||');
    expect(JSON.stringify(travel[0]!.brief)).not.toContain('Berlin');
    expect(
      travel[0]!.brief!.ends.every((e) => e.city === null && e.region === null && e.network === null),
    ).toBe(true);
    expect(travel[0]!.frozen).toBe(false);
    // The sessions and the titles are not in a detection's line.
    expect(JSON.stringify(l)).not.toContain('The Salt Archive');
    // A second look finds the same patterns and writes nothing.
    const before = l.events.length;
    await run();
    expect((await page()).events).toHaveLength(before);
  });

  it('writes who decided what, when and why, and keeps every step when a decision is taken back', async () => {
    const id = signalOf('ada', 'impossibleTravel');
    expect((await decide(id, { status: 'acknowledged', note: '  looking\ninto it  ' })).statusCode).toBe(200);
    expect((await decide(id, { status: 'confirmed', note: 'asked her, it was a reseller' })).statusCode).toBe(
      200,
    );
    expect((await decide(id, { status: 'new' })).statusCode).toBe(200);
    const mine = (await page(`?person=${personId('ada')}&group=decisions`)).events
      .filter((e) => e.signal === id)
      .reverse();
    expect(mine.map((e) => [e.from, e.to, e.by, e.note])).toEqual([
      ['new', 'acknowledged', 'admin', 'looking into it'],
      ['acknowledged', 'confirmed', 'admin', 'asked her, it was a reseller'],
      ['confirmed', 'new', 'admin', null],
    ]);
    // The signal itself has forgotten all of it; the log has not.
    const row = t.db.select().from(signals).where(eq(signals.id, id)).get()!;
    expect([row.status, row.note, row.statusBy]).toEqual(['new', null, null]);
    expect(mine[2]!.now).toEqual({ status: 'new', resolved: false });
  });

  it('freezes the evidence when a signal is confirmed, so it outlives the signal and the plays', async () => {
    const id = signalOf('ada', 'concurrentPlaces');
    await decide(id, { status: 'confirmed', note: 'two places at once' });
    const confirm = (await page('?group=confirmed')).events[0]!;
    expect(confirm.signal).toBe(id);
    expect(confirm.frozen).toBe(true);
    // Everything that could change: a stronger sighting rewrites the signal, the plays are pruned, the signal is pruned.
    t.db.run(
      sql`update signals set evidence = '{"plays":[],"facts":{},"caveats":[]}', count = 99 where id = ${id}`,
    );
    t.db
      .delete(streamHistory)
      .where(sql`user = 'ada'`)
      .run();
    t.db.delete(signals).where(eq(signals.id, id)).run();
    const c = (await get(admin, `/api/violations/${confirm.id}`)).json();
    expect(c.open).toBe(false);
    expect(c.evidence.source).toBe('frozen');
    const plays = c.evidence.snapshot.evidence.plays as Array<{ title: string; place: string }>;
    expect(plays.map((p) => p.place).sort()).toEqual(['at:DE|Berlin|Berlin', 'at:PT|Lisbon|Lisbon']);
    expect(c.evidence.snapshot).toMatchObject({
      person: 'ada',
      rule: 'concurrentPlaces',
      confidence: expect.any(String),
    });
    expect(c.event.now).toBeNull();
    // The history of the signal is still all there, in order.
    expect(c.history.map((e: Ev) => e.kind)).toEqual(['raised', 'status']);
    // And no address is anywhere in what the log holds.
    const stored = JSON.stringify(t.db.select().from(violationEvents).all());
    for (const a of ADDRESSES) expect(stored).not.toContain(a);
  });

  it('keeps a confirmed decision when the same thing is raised again (a state that stopped and came back)', async () => {
    await send(admin, 'PUT', '/api/signals/rules/dormancy', { settings: { enabled: true, days: 120 } });
    await run();
    const id = signalOf('di', 'dormancy');
    await decide(id, { status: 'confirmed', note: 'closing the account' });
    // Di plays again: the signal ends. Then goes quiet again: a new episode; a confirmed one stays confirmed, with its note.
    play('di', PLACES.lisbon, 1 * HOUR, 30);
    await run();
    expect(t.db.select().from(signals).where(eq(signals.id, id)).get()!.resolvedAt).not.toBeNull();
    t.db
      .delete(streamHistory)
      .where(sql`user = 'di'`)
      .run();
    for (const d of [150, 160]) play('di', PLACES.lisbon, d * DAY, 40);
    await run();
    const row = t.db.select().from(signals).where(eq(signals.id, id)).get()!;
    expect([row.status, row.note]).toEqual(['confirmed', 'closing the account']);
    const kinds = (await page(`?person=${personId('di')}`)).events.filter((e) => e.signal === id).reverse();
    expect(kinds.map((e) => e.kind + (e.to ? `:${e.to}` : ''))).toEqual([
      'raised',
      'status:confirmed',
      'ended',
      'again',
    ]);
    expect(kinds[1]!.note).toBe('closing the account');
  });

  it('writes what a decision taught and what it covered, and what taking it back reopened', async () => {
    // Ada's remaining Berlin travel signal: mark Berlin as hers.
    const id = signalOf('ada', 'impossibleTravel');
    const one = (await get(admin, `/api/signals/${id}`)).json() as {
      offers: Array<{ kind: string; value?: string }>;
    };
    const berlin = one.offers.find((o) => o.kind === 'place' && String(o.value).includes('Berlin'))!;
    const res = await decide(id, { status: 'expected', note: 'her sister lives there', teach: [berlin] });
    expect(res.statusCode).toBe(200);
    const events = (await page(`?group=expected`)).events;
    const main = events.find((e) => e.signal === id)!;
    // Only the country is kept of a taught place: the town is in the exception, not in the entry.
    expect(main.detail).toMatchObject({
      taught: [{ kind: 'place', value: expect.stringMatching(/^at:[A-Z]{2}\|\|$/) }],
    });
    expect(JSON.stringify(main.detail)).not.toContain('Berlin');
    await decide(id, { status: 'new' });
    const back = (await page(`?person=${personId('ada')}&group=decisions`)).events.find(
      (e) => e.signal === id && e.to === 'new',
    )!;
    expect(back.from).toBe('expected');
  });

  it('writes when Wardarr opens an expected signal again, and why, with nobody as the actor', async () => {
    const id = signalOf('ada', 'impossibleTravel');
    const row = t.db.select().from(signals).where(eq(signals.id, id)).get()!;
    const before = (await page(`?person=${personId('ada')}`)).events.length;
    (
      t.signals as unknown as {
        emitReopened: (r: typeof row, from: string, why: string, at: string) => void;
      }
    ).emitReopened(row, 'expected', 'worse', new Date(NOW).toISOString());
    const events = (await page(`?person=${personId('ada')}`)).events;
    expect(events).toHaveLength(before + 1);
    const e = events[0]!;
    expect([e.kind, e.from, e.to, e.by, e.detail]).toEqual([
      'status',
      'expected',
      'new',
      null,
      { why: 'worse' },
    ]);
  });

  it('writes a decision and its record together: a record that cannot be written stops the decision', async () => {
    const id = signalOf('di', 'dormancy');
    const sinks = (t.signals as unknown as { sinks: Array<(...a: unknown[]) => void> }).sinks;
    const failing = () => {
      throw new Error('disk full');
    };
    sinks.push(failing);
    const was = t.db.select().from(signals).where(eq(signals.id, id)).get()!.status;
    const before = (await page()).events.length;
    const res = await decide(id, { status: 'acknowledged' });
    sinks.pop();
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(t.db.select().from(signals).where(eq(signals.id, id)).get()!.status).toBe(was);
    expect((await page()).events).toHaveLength(before);
  });

  it('writes changes to how things are detected: settings, holiday mode and what it took away', async () => {
    const save = await send(admin, 'PUT', '/api/signals/rules/concurrentStreams', {
      settings: { enabled: true, maxStreams: 5 },
    });
    expect(save.statusCode).toBe(200);
    const away = await send(admin, 'POST', '/api/signals/exceptions', {
      person: personId('ada'),
      until: new Date(NOW + 10 * DAY).toISOString().slice(0, 10),
    });
    expect(away.statusCode).toBe(200);
    await send(admin, 'DELETE', `/api/signals/exceptions/${away.json().exception.id}`);
    const changes = (await page('?group=changes')).events;
    expect(changes.map((e) => e.kind)).toEqual(['exception', 'exception', 'settings', 'settings']);
    expect(changes[0]!.detail).toMatchObject({ op: 'remove', kind: 'away' });
    expect(changes[1]!.detail).toMatchObject({ op: 'add', kind: 'away' });
    expect(changes[2]!.rule).toBe('concurrentStreams');
    expect(changes[0]!.by).toBe('admin');
  });
});

describe('notes', () => {
  it('are appended to the record of a signal and never edited', async () => {
    const id = signalOf('ada', 'impossibleTravel');
    const a = await send(admin, 'POST', '/api/violations/notes', {
      signal: id,
      note: ' Called  her\n on Friday ',
    });
    expect(a.statusCode).toBe(200);
    expect(a.json().event).toMatchObject({
      kind: 'note',
      note: 'Called her on Friday',
      by: 'admin',
      signal: id,
    });
    await send(admin, 'POST', '/api/violations/notes', { signal: id, note: 'Correction: Saturday' });
    const notes = (await page('?group=notes')).events;
    expect(notes.map((e) => e.note)).toEqual(['Correction: Saturday', 'Called her on Friday']);
    // The note is not the decision's note: the signal's own row is untouched.
    expect(t.db.select().from(signals).where(eq(signals.id, id)).get()!.note).toBeNull();
  });

  it('are refused when empty, too long for nothing, or about a signal that is not there', async () => {
    const id = signalOf('ada', 'impossibleTravel');
    expect(
      (await send(admin, 'POST', '/api/violations/notes', { signal: id, note: ' \n ' })).statusCode,
    ).toBe(400);
    expect(
      (await send(admin, 'POST', '/api/violations/notes', { signal: id, note: 'x'.repeat(2001) })).statusCode,
    ).toBe(400);
    expect(
      (await send(admin, 'POST', '/api/violations/notes', { signal: 99999, note: 'x' })).statusCode,
    ).toBe(404);
    const long = await send(admin, 'POST', '/api/violations/notes', { signal: id, note: 'y'.repeat(900) });
    expect(long.json().event.note).toHaveLength(500);
  });

  it('stop at a hundred per signal', async () => {
    const id = signalOf('ada', 'impossibleTravel');
    const at = new Date().toISOString();
    t.db.run(sql`delete from violation_events where kind = 'note' and signal_id = ${id}`);
    for (let i = 0; i < 100; i++)
      t.db.run(
        sql`insert into violation_events (at, kind, signal_id, viewer_id, rule, note) values (${at}, 'note', ${id}, 1, 'impossibleTravel', 'n')`,
      );
    expect(
      (await send(admin, 'POST', '/api/violations/notes', { signal: id, note: 'one more' })).statusCode,
    ).toBe(409);
    t.db.run(sql`delete from violation_events where kind = 'note' and signal_id = ${id}`);
  });
});

describe('reading the log', () => {
  it('filters by person, detection, kind and words, and pages without skipping', async () => {
    const ada = t.db.select().from(signals).all()[0]!.viewerId;
    const all = await page('?limit=100');
    const only = await page(`?person=${ada}&limit=100`);
    expect(only.events.every((e) => e.person?.id === ada)).toBe(true);
    expect(only.events.length).toBeLessThan(all.events.length);
    expect((await page('?rule=dormancy')).events.every((e) => e.rule === 'dormancy')).toBe(true);
    expect(
      (await page('?group=detections')).events.every((e) => ['raised', 'again', 'ended'].includes(e.kind)),
    ).toBe(true);
    // Words match a note, a name or who decided.
    expect((await page('?q=reseller')).events.map((e) => e.note)).toEqual(['asked her, it was a reseller']);
    expect((await page('?q=ADA&group=decisions')).events.length).toBeGreaterThan(0);
    // A percent sign is a letter, not "anything".
    expect((await page('?q=%25')).events).toHaveLength(0);
    // Pages of two cover everything once, newest first.
    const seen: number[] = [];
    let next: number | null = null;
    for (let i = 0; i < 50; i++) {
      const p: Page = await page(`?limit=2${next ? `&before=${next}` : ''}`);
      seen.push(...p.events.map((e) => e.id));
      next = p.next;
      if (!p.more) break;
    }
    expect(seen).toEqual(all.events.map((e) => e.id));
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
  });

  it('refuses nonsense and bounds a page', async () => {
    for (const q of [
      '?group=everything',
      '?rule=nope',
      '?person=-1',
      '?from=yesterday',
      '?limit=0',
      '?limit=101',
    ])
      expect((await get(admin, `/api/violations${q}`)).statusCode, q).toBe(400);
    expect((await get(admin, '/api/violations/timeline?range=7')).statusCode).toBe(400);
    expect((await get(admin, '/api/violations/999999')).statusCode).toBe(404);
  });

  it('draws people as lanes, or one person as their detections', async () => {
    const week = (await get(admin, '/api/violations/timeline?range=90')).json();
    expect(week.bucket).toBe('week');
    expect(week.buckets).toHaveLength(13);
    expect(week.lanes.map((l: { name: string }) => l.name)).toContain('ada');
    // Everything happened in the last week: the last bucket holds it.
    expect(week.cells.every((c: { bucket: number }) => c.bucket === 12)).toBe(true);
    expect(week.totals.raised).toBeGreaterThan(0);
    expect(week.totals.confirmed).toBeGreaterThan(0);
    expect(week.people.map((p: { name: string }) => p.name)).toContain('ada');
    const mine = (await get(admin, `/api/violations/timeline?range=30&person=${personId('ada')}`)).json();
    expect(mine.lanes.map((l: { rule: string }) => l.rule).sort()).toEqual([
      'concurrentPlaces',
      'impossibleTravel',
    ]);
    expect(mine.buckets).toHaveLength(5);
  });

  it('puts an event from the future (a clock that was wrong) in the latest bucket, not nowhere', async () => {
    const at = new Date(NOW + 3 * DAY).toISOString();
    t.db.run(
      sql`insert into violation_events (at, kind, viewer_id, signal_id, rule) values (${at}, 'raised', ${personId('di')}, 1, 'dormancy')`,
    );
    const before = (await get(admin, '/api/violations/timeline?range=30')).json().totals.raised;
    expect(before).toBeGreaterThan(0);
    t.db.run(sql`delete from violation_events where at = ${at}`);
    const after = (await get(admin, '/api/violations/timeline?range=30')).json().totals.raised;
    expect(after).toBe(before - 1);
  });
});

describe('the time axis', () => {
  type Tl = ReturnType<ViolationsService['timeline']>;
  const at = (d: Date, range: 30 | 90 | 365 = 30): Tl =>
    ViolationsService.prototype.timeline.call({ db: t.db, now: () => d } as never, { range });
  const total = (tl: Tl) => Object.values(tl.totals).reduce((a, b) => a + b, 0);
  const put = (when: number, who: string) =>
    t.db.run(
      sql`insert into violation_events (at, kind, viewer_id, signal_id, rule) values (${new Date(when).toISOString()}, 'raised', ${personId(who)}, 9001, 'dormancy')`,
    );

  it('counts exactly the days it says: 30 days is 30 days, 90 is 90', async () => {
    const now = new Date(NOW);
    const midnight = Math.floor(NOW / DAY) * DAY;
    const base30 = total(at(now, 30));
    const base90 = total(at(now, 90));
    expect(at(now, 30).buckets[0]!.from).toBe(new Date(midnight - 29 * DAY).toISOString());
    expect(at(now, 90).buckets[0]!.from).toBe(new Date(midnight - 89 * DAY).toISOString());
    // The oldest day of the window is in; the day before it (which a whole oldest week would count) is not.
    put(midnight - 29 * DAY + HOUR, 'di');
    expect(total(at(now, 30))).toBe(base30 + 1);
    put(midnight - 31 * DAY, 'di');
    put(midnight - 33 * DAY, 'di');
    expect(total(at(now, 30))).toBe(base30 + 1);
    put(midnight - 89 * DAY + HOUR, 'di');
    put(midnight - 91 * DAY, 'di');
    expect(total(at(now, 90))).toBe(base90 + 4);
    t.db.run(sql`delete from violation_events where signal_id = 9001`);
  });

  it('keeps its edges all day and finds a picked bucket again after the clock moved', async () => {
    const a = at(new Date(NOW));
    const later = at(new Date(Math.floor(NOW / DAY) * DAY + DAY - 1000));
    expect(later.buckets).toEqual(a.buckets);
    // A bucket picked now is found on the answer of a day later, where the edges have moved.
    const picked = a.buckets[2]!.from;
    const tomorrow = at(new Date(NOW + DAY));
    const found = bucketAt(tomorrow.buckets, picked);
    expect(found).toBeGreaterThanOrEqual(0);
    expect(tomorrow.buckets[found]!.from <= picked && picked < tomorrow.buckets[found]!.to).toBe(true);
    expect(bucketAt(a.buckets, picked)).toBe(2);
    expect(bucketAt(a.buckets, undefined)).toBe(-1);
    expect(bucketAt(a.buckets, '2001-01-01T00:00:00.000Z')).toBe(-1);
  });

  it('says how many more people there are than lanes, however many that is', async () => {
    const before = at(new Date(NOW));
    const ids = Array.from({ length: 70 }, (_, i) => 5000 + i);
    t.db.run(
      sql`insert into viewers (id, name) values ${sql.join(
        ids.map((i) => sql`(${i}, ${'crowd' + i})`),
        sql`, `,
      )} on conflict do nothing`,
    );
    for (const id of ids)
      t.db.run(
        sql`insert into violation_events (at, kind, viewer_id, signal_id, rule) values (${new Date(NOW - HOUR).toISOString()}, 'raised', ${id}, 9002, 'dormancy')`,
      );
    const tl = at(new Date(NOW));
    expect(tl.lanes).toHaveLength(8);
    expect(tl.more).toBe(before.lanes.length + before.more + 70 - 8);
    t.db.run(sql`delete from violation_events where signal_id = 9002`);
    t.db.run(sql`delete from viewers where id >= 5000`);
  });

  it('counts everyone in what it says, not only the people it draws, and signals, not events', async () => {
    const before = at(new Date(NOW));
    const ids = Array.from({ length: 12 }, (_, i) => 5200 + i);
    t.db.run(
      sql`insert into viewers (id, name) values ${sql.join(
        ids.map((i) => sql`(${i}, ${'many' + i})`),
        sql`, `,
      )} on conflict do nothing`,
    );
    // Twelve people, each with one signal that was found and then found again: 24 events, 12 signals.
    for (const id of ids)
      for (const kind of ['raised', 'again'])
        t.db.run(
          sql`insert into violation_events (at, kind, viewer_id, signal_id, rule) values (${new Date(NOW - HOUR).toISOString()}, ${kind}, ${id}, ${id + 4000}, 'dormancy')`,
        );
    const tl = at(new Date(NOW));
    expect(tl.lanes).toHaveLength(8);
    expect(tl.more).toBeGreaterThanOrEqual(4);
    expect(tl.totals.raised - before.totals.raised).toBe(24);
    expect(tl.signalsFound - before.signalsFound).toBe(12);
    // For one person it is theirs only.
    const one = ViolationsService.prototype.timeline.call({ db: t.db, now: () => new Date(NOW) } as never, {
      range: 90,
      person: ids[0],
    }) as Tl;
    expect(one.totals.raised).toBe(2);
    expect(one.signalsFound).toBe(1);
    t.db.run(sql`delete from violation_events where signal_id >= 9200`);
    t.db.run(sql`delete from viewers where id >= 5200`);
  });

  it('ends the year view at the first of the next month, on any day of any month', async () => {
    const days = [
      '2026-12-31',
      '2027-01-28',
      '2027-01-31',
      '2027-02-28',
      '2027-03-29',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
      '2027-08-31',
      '2028-02-29',
      '2028-12-30',
    ];
    for (const day of days) {
      const tl = at(new Date(`${day}T13:00:00.000Z`), 365);
      expect(tl.buckets).toHaveLength(12);
      const last = tl.buckets.at(-1)!;
      const [y, m] = day.split('-').map(Number) as [number, number];
      expect(last.from, day).toBe(`${day.slice(0, 7)}-01T00:00:00.000Z`);
      expect(last.to, day).toBe(new Date(Date.UTC(y, m, 1)).toISOString());
      // No gap and no overlap from one month to the next.
      tl.buckets.forEach((b, i) => {
        if (i > 0) expect(b.from, day).toBe(tl.buckets[i - 1]!.to);
      });
      // Today is inside the last bucket.
      expect(bucketAt(tl.buckets, `${day}T13:00:00.000Z`), day).toBe(11);
    }
  });
});

describe('what an entry keeps of what was taught', () => {
  it('is the country of a place, and neither the network nor the device', () => {
    expect(taughtKept({ kind: 'place', value: 'at:PT|Example%20Coast|Port%20Alder' })).toEqual({
      kind: 'place',
      value: 'at:PT||',
    });
    expect(taughtKept({ kind: 'network', value: 64496 })).toEqual({ kind: 'network', value: null });
    expect(taughtKept({ kind: 'device', value: 7 })).toEqual({ kind: 'device', value: null });
    expect(taughtKept({ kind: 'country', value: 'PT' })).toEqual({ kind: 'country', value: 'PT' });
    expect(taughtKept({ kind: 'place', value: 'home' })).toEqual({ kind: 'place', value: 'home' });
  });
});

describe('the file', () => {
  it('says how many entries the file holds and how many a list would export', async () => {
    const list = await page('?group=confirmed&limit=1');
    expect(list.total).toBeGreaterThan(0);
    const res = await send(admin, 'POST', '/api/violations/export', { format: 'json', group: 'confirmed' });
    expect(Number(res.headers['x-wardarr-rows'])).toBe(list.total);
    expect(JSON.parse(res.body).events).toHaveLength(list.total as number);
    // Only the first page says it.
    expect((await page('?before=999999&limit=1')).total).toBeNull();
  });

  it('compares times as times: a time without milliseconds is the instant it says', async () => {
    const all = (await page('?limit=100')).events;
    // An event with milliseconds: as text, "…:12Z" sorts after "…:12.345Z" and would drop it.
    const e = all.find((x) => !x.at.endsWith('.000Z'))!;
    const bare = e.at.replace(/\.\d{3}Z$/, 'Z');
    const from = await page(`?from=${encodeURIComponent(bare)}&limit=100`);
    expect(from.events.some((x) => x.id === e.id)).toBe(true);
    const to = await page(`?to=${encodeURIComponent(bare)}&limit=100`);
    expect(to.events.some((x) => x.id === e.id)).toBe(false);
  });

  it('reads dates in one shape only', async () => {
    for (const q of ['?from=2026-01-01', '?to=tomorrow', '?from=1', '?from=yesterday'])
      expect((await get(admin, `/api/violations${q}`)).statusCode, q).toBe(400);
    expect((await get(admin, '/api/violations?from=2026-01-01T00:00:00.000Z')).statusCode).toBe(200);
  });

  const take = (payload: Record<string, unknown>) => send(admin, 'POST', '/api/violations/export', payload);

  it('is a CSV with a header, the frozen sessions of a confirmation, and no address', async () => {
    const res = await take({ format: 'csv', group: 'confirmed' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="wardarr-log-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    expect(res.headers['x-wardarr-truncated']).toBe('0');
    const text = res.body;
    expect(text.startsWith('﻿time,person,detection,event,summary,by,note,')).toBe(true);
    // Words, not codes: the detection and the event are named, and the sentence is there.
    expect(text).toContain('Two places at once,Confirmed,');
    expect(text).toContain('Streams open at once in');
    expect(text).not.toContain('concurrentPlaces');
    expect(Number(res.headers['x-wardarr-rows'])).toBeGreaterThan(0);
    expect(text).toContain('The Salt Archive');
    expect(text).toContain('Lisbon, Lisbon, PT');
    expect(text).toContain('asked her');
    for (const a of ADDRESSES) expect(text).not.toContain(a);
  });

  it('never lets a note or a title run as a formula in a spreadsheet', async () => {
    const id = signalOf('ada', 'impossibleTravel');
    await send(admin, 'POST', '/api/violations/notes', {
      signal: id,
      note: '=HYPERLINK("http://x.test","click")',
    });
    const text = (await take({ format: 'csv', group: 'notes' })).body;
    expect(text).toContain(`"'=HYPERLINK(""http://x.test"",""click"")"`);
    expect(text).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('is JSON with the frozen evidence, and says what it holds', async () => {
    const res = await take({ format: 'json', person: personId('ada') });
    const body = JSON.parse(res.body);
    expect(body.events.length).toBeGreaterThan(0);
    expect(body.filters).toEqual({ person: personId('ada') });
    expect(body.events.find((e: Ev) => e.frozen).evidence.evidence.plays.length).toBe(2);
    for (const a of ADDRESSES) expect(res.body).not.toContain(a);
  });

  it('is itself written to the log: who took what out', async () => {
    const e = (await page('?group=changes&limit=100')).events.filter((x) => x.kind === 'export');
    expect(e.length).toBeGreaterThanOrEqual(3);
    expect(e[0]!.by).toBe('admin');
    expect(
      e.some(
        (x) => x.detail?.format === 'csv' && x.detail?.group === 'confirmed' && x.detail?.truncated === false,
      ),
    ).toBe(true);
  });

  it('refuses a format it does not know and a filter it does not understand', async () => {
    expect((await take({ format: 'xlsx' })).statusCode).toBe(400);
    expect((await take({ person: 'x' })).statusCode).toBe(400);
    // A date that has the shape and is no day is refused, not turned into another.
    expect((await take({ from: '2026-13-45T00:00:00.000Z' })).statusCode).toBe(400);
    expect((await take({ to: '2026-02-30T00:00:00.000Z' })).statusCode).toBe(400);
    expect((await take({ from: '2026-02-28T23:59:59.999Z' })).statusCode).toBe(200);
  });

  it('notes that the list was searched, not what was typed in the search', async () => {
    await take({ format: 'csv', q: 'a-secret-name' });
    const e = (await page('?group=changes&limit=100')).events.filter((x) => x.kind === 'export');
    expect(e.some((x) => x.detail?.q === true)).toBe(true);
    expect(JSON.stringify(e)).not.toContain('a-secret-name');
  });
});

describe('retention', () => {
  const settings = (body: unknown) => send(admin, 'PUT', '/api/violations/settings', body);

  it('is bounded, and a confirmed case is never kept for less than the rest', async () => {
    expect((await get(admin, '/api/violations/settings')).json().settings).toEqual({
      keepDays: 730,
      confirmedDays: 0,
    });
    expect((await settings({ keepDays: 5, confirmedDays: 10 })).json().settings).toEqual({
      keepDays: 90,
      confirmedDays: 90,
    });
    expect((await settings({ keepDays: 730, confirmedDays: 0 })).json().settings).toEqual({
      keepDays: 730,
      confirmedDays: 0,
    });
  });

  it('folds old events into months, keeps the whole history of a confirmed case, and keeps counting', async () => {
    const ada = t.db.select().from(signals).all()[0]!.viewerId;
    const di = personId('di');
    const old = (m: string, d: number) => `${m}-${String(d).padStart(2, '0')}T10:00:00.000Z`;
    const ins = (
      at: string,
      kind: string,
      viewer: number,
      signal: number | null,
      rule: string,
      to: string | null = null,
    ) =>
      t.db.run(
        sql`insert into violation_events (at, kind, viewer_id, signal_id, rule, to_status, from_status) values (${at}, ${kind}, ${viewer}, ${signal}, ${rule}, ${to}, ${to ? 'new' : null})`,
      );
    const y = new Date(NOW - 3 * 365 * DAY).toISOString().slice(0, 4);
    // Ada: signal 7001 was confirmed, its whole history stays; 7002 was only raised and noted, it is folded.
    ins(old(`${y}-02`, 3), 'raised', ada, 7001, 'impossibleTravel');
    ins(old(`${y}-02`, 4), 'status', ada, 7001, 'impossibleTravel', 'confirmed');
    ins(old(`${y}-02`, 5), 'note', ada, 7001, 'impossibleTravel');
    ins(old(`${y}-02`, 6), 'raised', ada, 7002, 'concurrentPlaces');
    ins(old(`${y}-02`, 7), 'raised', ada, 7003, 'concurrentPlaces');
    ins(old(`${y}-02`, 8), 'note', ada, 7002, 'concurrentPlaces');
    ins(old(`${y}-03`, 9), 'status', di, 7004, 'dormancy', 'acknowledged');
    ins(old(`${y}-03`, 9), 'export', 1, null, 'x');
    // A person who is gone.
    ins(old(`${y}-03`, 10), 'raised', 4242, 7005, 'dormancy');
    const before = (await page('?limit=100')).events.length;
    const r = await t.violations.prune();
    expect(r.deleted).toBeGreaterThanOrEqual(5);
    // `rolled` counts events folded into months (two found on one day are two, in one row of counts); a note
    // and an export are deleted and not counted.
    expect(r.rolled).toBeGreaterThanOrEqual(4);
    expect(r.deleted - r.rolled).toBeGreaterThanOrEqual(2);
    const left = t.db
      .select()
      .from(violationEvents)
      .all()
      .filter((e) => e.at.startsWith(y));
    expect(left.map((e) => e.signalId).sort()).toEqual([7001, 7001, 7001]);
    const rolled = t.db.select().from(violationRollup).all();
    expect(
      rolled.find((x) => x.month === `${y}-02` && x.rule === 'concurrentPlaces' && x.mark === 'raised')!.n,
    ).toBe(2);
    expect(
      rolled.find((x) => x.month === `${y}-03` && x.viewerId === di && x.mark === 'acknowledged')!.n,
    ).toBe(1);
    // Nothing of the person who is gone, and exports and notes leave no count.
    expect(rolled.some((x) => x.viewerId === 4242)).toBe(false);
    expect(rolled.some((x) => x.mark === 'note' || x.rule === 'x')).toBe(false);
    // The year chart still counts what is recent, and a second prune changes nothing.
    expect((await page('?limit=100')).events.length).toBeLessThan(before);
    const again = await t.violations.prune();
    expect(again.deleted).toBe(0);
    expect(t.db.select().from(violationRollup).all()).toHaveLength(rolled.length);
  });

  it('lets a confirmed case expire when it is asked to, and reads old months from the counts', async () => {
    await settings({ keepDays: 730, confirmedDays: 400 });
    await t.violations.prune();
    const y = new Date(NOW - 3 * 365 * DAY).toISOString().slice(0, 4);
    expect(
      t.db
        .select()
        .from(violationEvents)
        .all()
        .filter((e) => e.at.startsWith(y)),
    ).toHaveLength(0);
    await settings({ keepDays: 730, confirmedDays: 0 });
    // A month inside the last year, rolled up, is in the year view.
    const m = new Date(NOW - 200 * DAY).toISOString().slice(0, 7);
    t.db.run(
      sql`insert into violation_rollup (month, viewer_id, rule, mark, n) values (${m}, ${personId('ada')}, 'impossibleTravel', 'raised', 4)`,
    );
    const year = (await get(admin, '/api/violations/timeline?range=365')).json();
    expect(year.bucket).toBe('month');
    expect(year.buckets).toHaveLength(12);
    const cell = year.cells.find(
      (c: { lane: string; bucket: number }) =>
        c.lane === String(personId('ada')) && year.buckets[c.bucket].from.startsWith(m),
    );
    expect(cell.counts.raised).toBe(4);
    t.db.run(sql`delete from violation_rollup where month = ${m}`);
  });
});

describe('who is who', () => {
  it('moves the log with a merge, adds the monthly counts, and forgetting a person deletes all of it', async () => {
    const other = await send(admin, 'POST', '/api/instances', {
      adapter: 'fakemedia',
      name: 'Second Server',
      baseUrl: 'http://svc2.example.test',
      fields: { apiKey: FAKE_KEY },
    });
    const second = other.json().id as string;
    t.db
      .insert(streamHistory)
      .values({
        instanceId: second,
        sessionId: 'm1',
        user: 'di2',
        title: 'Example Film',
        mediaType: 'movie',
        startedAt: new Date(NOW - HOUR).toISOString(),
        lastSeenAt: new Date(NOW).toISOString(),
        playedMs: 600_000,
      })
      .run();
    const people = (await get(admin, '/api/people?days=365')).json().people as Array<{
      id: number;
      name: string;
    }>;
    const di = personId('di');
    const di2 = people.find((p) => p.name === 'di2')!.id;
    t.db.run(
      sql`insert into violation_events (at, kind, viewer_id, signal_id, rule, note) values (${new Date().toISOString()}, 'note', ${di2}, 8001, 'dormancy', 'from the second account')`,
    );
    t.db.run(
      sql`insert into violation_rollup (month, viewer_id, rule, mark, n) values ('2025-01', ${di}, 'dormancy', 'raised', 2), ('2025-01', ${di2}, 'dormancy', 'raised', 3)`,
    );
    expect((await send(admin, 'POST', '/api/people/merge', { into: di, from: di2 })).statusCode).toBe(200);
    expect(t.db.select().from(violationEvents).where(eq(violationEvents.viewerId, di2)).all()).toHaveLength(
      0,
    );
    expect(
      t.db.select().from(violationEvents).where(eq(violationEvents.signalId, 8001)).get()!.viewerId,
    ).toBe(di);
    expect(
      t.db
        .select()
        .from(violationRollup)
        .where(sql`month = '2025-01' and viewer_id = ${di}`)
        .get()!.n,
    ).toBe(5);
    expect(t.db.select().from(violationRollup).where(eq(violationRollup.viewerId, di2)).all()).toHaveLength(
      0,
    );
    // Forgetting takes the events, the counts and the frozen copies.
    const ada = t.db.select().from(signals).all()[0]!.viewerId;
    expect(
      t.db
        .select()
        .from(violationEvents)
        .where(sql`viewer_id = ${ada} and snapshot is not null`)
        .all().length,
    ).toBe(2);
    expect((await send(admin, 'DELETE', `/api/people/${ada}`)).statusCode).toBe(200);
    expect(t.db.select().from(violationEvents).where(eq(violationEvents.viewerId, ada)).all()).toHaveLength(
      0,
    );
    expect(t.db.select().from(violationRollup).where(eq(violationRollup.viewerId, ada)).all()).toHaveLength(
      0,
    );
    // What was done to how things are found stays: it is about the server, not the person.
    expect((await page('?group=changes')).events.length).toBeGreaterThan(0);
  });
});

describe('a record of what an automation did', () => {
  it('is written next to the decision, by a name that is not a person', async () => {
    const id = signalOf('di', 'dormancy');
    t.violations.recordAction({
      signal: id,
      action: 'message',
      by: 'Rule: warn on dormancy',
      ok: true,
      note: 'sent',
    });
    t.violations.recordAction({ signal: id, action: 'terminate', by: 'Rule: warn on dormancy', ok: false });
    const a = (await page('?group=changes')).events.filter((e) => e.kind === 'action');
    expect(a.map((e) => e.detail)).toEqual([
      { action: 'terminate', ok: false },
      { action: 'message', ok: true },
    ]);
    expect(a[1]!.by).toBe('Rule: warn on dormancy');
    expect(a[1]!.person!.name).toBe('di');
  });
});

describe('signals that were there before the log', () => {
  it('get the events they would have had, from the migration', async () => {
    const sql0 = readFileSync(new URL('../drizzle/0028_violations.sql', import.meta.url), 'utf8');
    const backfill = sql0
      .split('--> statement-breakpoint')
      .find((s) => s.includes('INSERT INTO `violation_events`'))!;
    t.db.run(sql`delete from violation_events`);
    // A signal with no session and one with a single session, next to the ones the passes made.
    const ada = t.db.select().from(signals).all()[0]!.viewerId;
    const play = (id: number, place: string, country: string) => ({
      id,
      start: '2026-02-01T10:00:00.000Z',
      end: '2026-02-01T11:00:00.000Z',
      title: 'Example Film',
      server: 's',
      device: 'd',
      deviceId: 1,
      asn: 64500,
      place,
      level: place.startsWith('at:') ? 'city' : 'country',
      country,
      region: 'Example Region',
      city: 'Example Town',
      network: 'Example Net',
    });
    // What a geography detection says about a network or an entry the admin typed.
    const geo = (reason: string, subject: string) => ({
      reason,
      subject,
      plays: 5,
      days: 3,
      country: 'DE',
      asn: 64500,
      network: 'Example Net',
    });
    for (const [key, plays, facts] of [
      ['nil', [], { reason: 'deny' }],
      ['one', [play(1, 'at:FR|Example Region|Example Town', 'FR')], { reason: 'deny' }],
      ['home', [play(2, 'home', 'DE'), play(3, 'hosting', 'DE')], { reason: 'deny' }],
      ['host-asn', [play(4, 'hosting', 'DE'), play(5, 'hosting', 'DE')], geo('hosting', 'AS64500')],
      ['host-name', [play(6, 'hosting', 'DE')], geo('hosting', 'Example Net')],
      ['deny-asn', [play(7, 'hosting', 'DE')], geo('deny', 'AS64500')],
      ['deny-region', [play(8, 'at:DE|Example Region|Example Town', 'DE')], geo('deny', 'DE:Example Region')],
      [
        'no-country',
        [{ ...play(11, 'at:DE|Example Region|Example Town', 'DE'), country: null }],
        { reason: 'deny' },
      ],
      ['deny-country', [play(9, 'at:DE|Example Region|Example Town', 'DE')], geo('deny', 'DE')],
      ['allow', [play(10, 'at:DE|Example Region|Example Town', 'DE')], geo('allow', 'DE')],
    ] as const)
      t.db
        .insert(signals)
        .values({
          rule: 'geography',
          viewerId: ada,
          key: `older:${key}`,
          firstAt: '2026-02-01T10:00:00.000Z',
          lastAt: '2026-02-01T11:00:00.000Z',
          count: 1,
          confidence: 'low',
          evidence: { plays: [...plays], facts: { ...facts }, caveats: [] },
          detectedAt: '2026-02-01T12:00:00.000Z',
          updatedAt: '2026-02-01T12:00:00.000Z',
        })
        .run();
    const rows = t.db.select().from(signals).all();
    expect(rows.length).toBeGreaterThan(0);
    t.db.run(sql.raw(backfill));
    const events = t.db.select().from(violationEvents).all();
    const decided = rows.filter((r) => r.status !== 'new' && r.statusAt);
    expect(events).toHaveLength(rows.length + decided.length);
    // Oldest first, so the ids read like the order things happened in.
    expect(events.map((e) => e.at)).toEqual([...events.map((e) => e.at)].sort());
    for (const r of decided) {
      const e = events.find((x) => x.signalId === r.id && x.kind === 'status')!;
      expect([e.toStatus, e.actorName, e.note]).toEqual([r.status, r.statusBy, r.note]);
      expect(e.snapshot !== null).toBe(r.status === 'confirmed');
    }
    // A backfilled brief is the brief a live event would have kept, whatever the number of plays.
    for (const r of rows) {
      const raised = events.find((x) => x.signalId === r.id && x.kind === 'raised')!;
      const expected = briefOf({
        confidence: r.confidence,
        count: r.count,
        firstAt: r.firstAt,
        lastAt: r.lastAt,
        evidence: r.evidence as never,
      });
      expect(raised.brief, `signal ${r.id}`).toEqual(JSON.parse(JSON.stringify(expected)));
    }
    const shape = rows.map((r) => (r.evidence as { plays: unknown[] }).plays.length);
    expect(shape).toContain(0);
    expect(shape).toContain(1);
    expect(shape.some((n) => n >= 2)).toBe(true);
    expect(JSON.stringify(events)).not.toContain('Example Film');
    // No network (name or number), no region and no town in any brief; a country as the subject stays.
    const briefs = JSON.stringify(events.map((e) => e.brief));
    for (const word of ['Example Net', '64500', 'Example Region', 'Example Town', 'Example'])
      expect(briefs, word).not.toContain(word);
    const factsOf = (key: string) => {
      const r = rows.find((x) => x.key === `older:${key}`)!;
      const raised = events.find((x) => x.signalId === r.id && x.kind === 'raised')!;
      return (raised.brief as unknown as { facts: Record<string, unknown> }).facts;
    };
    expect(factsOf('host-asn')).toEqual({ reason: 'hosting', plays: 5, days: 3, country: 'DE' });
    expect(factsOf('host-name')).not.toHaveProperty('subject');
    expect(factsOf('deny-asn')).not.toHaveProperty('subject');
    expect(factsOf('deny-region')).not.toHaveProperty('subject');
    expect(factsOf('deny-country')).toMatchObject({ subject: 'DE' });
    // A place whose country is not known is still cut at "at:", never kept with its town.
    const nc = rows.find((x) => x.key === 'older:no-country')!;
    const ncBrief = events.find((x) => x.signalId === nc.id && x.kind === 'raised')!.brief as unknown as {
      ends: Array<{ place: string }>;
    };
    expect(ncBrief.ends[0]!.place).toBe('at:||');
    expect(factsOf('allow')).toMatchObject({ subject: 'DE' });
  });
});

describe('a database from before the log', () => {
  const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
  const play = (id: number, place: string, country: string | null) => ({
    id,
    start: '2026-02-01T10:00:00.000Z',
    end: '2026-02-01T11:00:00.000Z',
    title: 'Example Film',
    server: 's',
    device: 'd',
    deviceId: 1,
    asn: 64500,
    place,
    level: place.startsWith('at:') ? 'city' : 'country',
    country,
    region: 'Example Region',
    city: 'Example Town',
    network: 'Example Net',
  });
  const rowsOf = (): Array<[string, string, unknown[], Record<string, unknown>, string | null]> => [
    ['nil', 'geography', [], { reason: 'deny' }, null],
    [
      'one',
      'geography',
      [play(1, 'at:FR|Example Region|Example Town', 'FR')],
      { reason: 'deny' },
      'expected',
    ],
    [
      'two',
      'impossibleTravel',
      [
        play(2, 'at:DE|Example Region|Example Town', 'DE'),
        play(3, 'at:FR|Example Region|Example Town', 'FR'),
      ],
      { gapMinutes: 30 },
      'confirmed',
    ],
    [
      'host',
      'geography',
      [play(4, 'hosting', 'DE')],
      {
        reason: 'hosting',
        subject: 'Example Net',
        plays: 5,
        days: 3,
        country: 'DE',
        asn: 64500,
        network: 'Example Net',
      },
      'acknowledged',
    ],
  ];

  /** Builds a database as it was after the migration tagged `upto`, with rows in it, then opens it with every migration. */
  for (const upto of ['0025_signals', '0026_standing', '0027_automations']) {
    it(`keeps its rows and writes the log's first entries when it comes from ${upto}`, () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'wardarr-mig-'));
      try {
        cpSync(folder, dir, { recursive: true });
        const full = JSON.parse(readFileSync(path.join(dir, 'meta/_journal.json'), 'utf8')) as {
          entries: Array<{ tag: string }>;
        };
        const cut = full.entries.findIndex((e) => e.tag === upto);
        expect(cut).toBeGreaterThan(-1);
        const sqlite = new SQLite(':memory:');
        const db = drizzle(sqlite);
        writeFileSync(
          path.join(dir, 'meta/_journal.json'),
          JSON.stringify({ ...full, entries: full.entries.slice(0, cut + 1) }),
        );
        migrate(db, { migrationsFolder: dir });
        expect(
          sqlite.prepare("select 1 from sqlite_master where name = 'violation_events'").get(),
        ).toBeUndefined();
        sqlite.prepare("insert into viewers (id, name) values (1, 'ada')").run();
        const put = sqlite.prepare(
          `insert into signals (rule, viewer_id, key, first_at, last_at, count, confidence, evidence, status, status_at, status_by, note, detected_at, updated_at)
           values (?, 1, ?, '2026-02-01T10:00:00.000Z', '2026-02-01T11:00:00.000Z', 1, 'low', ?, ?, ?, 'ada-admin', ?, '2026-02-01T12:00:00.000Z', '2026-02-01T12:00:00.000Z')`,
        );
        for (const [key, rule, plays, facts, status] of rowsOf())
          put.run(
            rule,
            key,
            JSON.stringify({ plays, facts, caveats: [] }),
            status ?? 'new',
            status ? '2026-02-02T09:00:00.000Z' : null,
            status ? 'seen' : null,
          );
        // The journal is the whole one again: the migrator applies what is missing, on top of the rows.
        writeFileSync(path.join(dir, 'meta/_journal.json'), JSON.stringify(full));
        migrate(db, { migrationsFolder: dir });
        expect(sqlite.prepare('select count(*) n from signals').get()).toEqual({ n: 4 });
        expect(sqlite.prepare('select count(*) n from viewers').get()).toEqual({ n: 1 });
        const events = sqlite.prepare('select * from violation_events order by id').all() as Array<{
          kind: string;
          signal_id: number;
          to_status: string | null;
          brief: string;
          snapshot: string | null;
        }>;
        // One "found" entry per signal, and one more for each that was decided.
        expect(events.filter((e) => e.kind === 'raised')).toHaveLength(4);
        expect(
          events
            .filter((e) => e.kind === 'status')
            .map((e) => e.to_status)
            .sort(),
        ).toEqual(['acknowledged', 'confirmed', 'expected']);
        expect(events.filter((e) => e.snapshot !== null)).toHaveLength(1);
        // Kept as the brief a live event keeps: no network, no region, no town, whatever the plays.
        const briefs = events.map((e) => e.brief).join('');
        for (const word of ['Example Net', '64500', 'Example Region', 'Example Town', 'Example Film'])
          expect(briefs, word).not.toContain(word);
        // The tables are usable after the upgrade.
        sqlite
          .prepare(
            "insert into violation_events (at, kind, brief) values ('2026-03-01T00:00:00.000Z', 'raised', '{}')",
          )
          .run();
        sqlite.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

/* eslint-disable no-console */
describe('cost', () => {
  it(
    'reads a page, filters and draws the year over 200,000 events in a fraction of a second',
    { timeout: 120_000 },
    async () => {
      t.db.run(sql`delete from violation_events`);
      t.db.run(sql`delete from violation_rollup`);
      const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => i + 1000);
      t.db.run(
        sql`insert into viewers (id, name) values ${sql.join(
          ids.map((i) => sql`(${i}, ${'person' + i})`),
          sql`, `,
        )} on conflict do nothing`,
      );
      const raw = (t.db as unknown as { $client: SQLite.Database }).$client;
      // 200,000 events over three years: raised, then (for a fifth) acknowledged, rarely confirmed.
      raw.transaction(() => {
        const stmt = raw.prepare(
          `insert into violation_events (at, kind, viewer_id, signal_id, rule, from_status, to_status, actor_name, note, brief) values (?, ?, ?, ?, ?, ?, ?, ?, ?, '{"confidence":"low","count":1,"firstAt":"x","lastAt":"y","facts":{},"caveats":[],"ends":[]}')`,
        );
        for (let i = 0; i < 200_000; i++) {
          const at = new Date(NOW - Math.floor(((i * 7919) % 1095) * DAY) - (i % 1000) * MIN).toISOString();
          const kind = i % 5 === 0 ? 'status' : 'raised';
          const to = i % 5 !== 0 ? null : i % 500 === 0 ? 'confirmed' : 'acknowledged';
          stmt.run(
            at,
            kind,
            ids[i % ids.length],
            i,
            ['impossibleTravel', 'concurrentPlaces', 'deviceChurn'][i % 3],
            to ? 'new' : null,
            to,
            to ? 'admin' : null,
            to && i % 7 === 0 ? 'a note about the sister' : null,
          );
        }
      })();
      const timed = async (label: string, url: string) => {
        const s = performance.now();
        const res = await get(admin, url);
        const ms = performance.now() - s;
        expect(res.statusCode, label).toBe(200);
        console.info(`violations cost: ${label} ${ms.toFixed(0)} ms`);
        return ms;
      };
      expect(await timed('first page', '/api/violations?limit=50')).toBeLessThan(250);
      expect(await timed('one person', `/api/violations?person=${ids[3]}&limit=50`)).toBeLessThan(250);
      expect(await timed('confirmed only', '/api/violations?group=confirmed&limit=50')).toBeLessThan(250);
      expect(await timed('words that match little', '/api/violations?q=sister&limit=50')).toBeLessThan(500);
      expect(await timed('words that match nothing', '/api/violations?q=nothingmatchesthis')).toBeLessThan(
        1500,
      );
      expect(await timed('90 days', '/api/violations/timeline?range=90')).toBeLessThan(500);
      expect(await timed('one year', '/api/violations/timeline?range=365')).toBeLessThan(800);
      const s = performance.now();
      const file = await send(admin, 'POST', '/api/violations/export', { format: 'csv' });
      console.info(`violations cost: export ${(performance.now() - s).toFixed(0)} ms`);
      expect(file.headers['x-wardarr-truncated']).toBe('1');
      expect(file.body.split('\r\n').length).toBe(MAX_EXPORT_ROWS + 2);
      const p = performance.now();
      await t.violations.prune(60_000);
      console.info(`violations cost: prune ${(performance.now() - p).toFixed(0)} ms`);
      expect(t.db.select().from(violationEvents).all().length).toBeLessThan(150_000);
    },
  );
});

describe('the limit of a file', () => {
  it(
    'does not say it stopped when it just fitted, and says it when it did',
    { timeout: 60_000 },
    async () => {
      t.db.run(sql`delete from violation_events`);
      const raw = (t.db as unknown as { $client: SQLite.Database }).$client;
      const stmt = raw.prepare(
        "insert into violation_events (at, kind, signal_id, rule) values (?, 'ended', 1, 'dormancy')",
      );
      raw.transaction(() => {
        for (let i = 0; i < MAX_EXPORT_ROWS; i++) stmt.run(new Date(NOW - i * MIN).toISOString());
      })();
      const exact = await send(admin, 'POST', '/api/violations/export', {
        format: 'json',
        group: 'detections',
      });
      expect(exact.headers['x-wardarr-rows']).toBe(String(MAX_EXPORT_ROWS));
      expect(exact.headers['x-wardarr-truncated']).toBe('0');
      stmt.run(new Date(NOW - MAX_EXPORT_ROWS * MIN - 1).toISOString());
      const over = await send(admin, 'POST', '/api/violations/export', {
        format: 'json',
        group: 'detections',
      });
      expect(over.headers['x-wardarr-rows']).toBe(String(MAX_EXPORT_ROWS));
      expect(over.headers['x-wardarr-truncated']).toBe('1');
    },
  );
});
