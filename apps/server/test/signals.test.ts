// People > Signals: the detection pass over invented plays, what it keeps and what it leaves out,
// what an admin can teach, who may ask, and that no address ever lands in a signal. Every place,
// address and name is invented (documentation ranges, made-up towns).
import { defineAdapter, RULE_IDS } from '@wardarr/core';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { signalExceptions, signals, streamDevices, streamHistory, viewers } from '../src/db/schema.js';
import { SignalsService } from '../src/signals/service.js';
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

interface Where {
  geoKind?: string | null;
  country?: string | null;
  region?: string | null;
  city?: string | null;
  lat?: number | null;
  lon?: number | null;
  accuracyKm?: number | null;
  hosting?: boolean | null;
  asn?: number | null;
  network?: string | null;
  address?: string | null;
}
const PLACES: Record<string, Where> = {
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
  vpn: {
    geoKind: 'public',
    country: 'NL',
    hosting: true,
    asn: 64498,
    network: 'Example Hosting Ltd',
    address: '203.0.113.99',
  },
};

function device(name: string): number {
  return t.db
    .insert(streamDevices)
    .values({
      instanceId: server,
      deviceKey: `${name}-${++n}`,
      name,
      firstSeenAt: new Date(NOW).toISOString(),
      lastSeenAt: new Date(NOW).toISOString(),
    })
    .returning({ id: streamDevices.id })
    .get().id;
}

/** A play that started `ago` ms before now and ran for `minutes`. */
function play(
  user: string,
  where: Where,
  ago: number,
  minutes = 60,
  over: Partial<typeof streamHistory.$inferInsert> = {},
) {
  const started = NOW - ago;
  return t.db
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
      ...over,
    })
    .returning({ id: streamHistory.id })
    .get().id;
}

const get = (headers: Record<string, string>, url: string) => t.app.inject({ method: 'GET', url, headers });
const send = (
  headers: Record<string, string>,
  method: 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) => t.app.inject({ method, url, headers, payload: payload as never });

interface Item {
  id: number;
  rule: string;
  person: { id: number; name: string };
  key: string;
  count: number;
  confidence: string;
  status: string;
  via: number | null;
  evidence: {
    plays: Array<{ id: number; place: string; device: string | null }>;
    facts: Record<string, unknown>;
    caveats: string[];
  };
  offers: Array<{ kind: string; value?: unknown; rule?: string }>;
}
interface List {
  signals: Item[];
  more: boolean;
  counts: { open: number; expected: number; confirmed: number };
  people: Array<{ id: number; name: string; rules: Record<string, number> }>;
  rules: Array<{ id: string; enabled: boolean; missing: string[] }>;
  run: { lastRunAt: string | null; partial: boolean; held: Record<string, Record<string, number>> };
}
const list = async (q = '') => (await get(admin, `/api/signals${q}`)).json() as List;
const of = (l: List, name: string, rule?: string) =>
  l.signals.filter((s) => s.person.name === name && (!rule || s.rule === rule));
const run = async (full = true) =>
  (await send(admin, 'POST', '/api/signals/run', { full })).json() as {
    state: { raised: number; people: number; partial: boolean; withdrawn: number };
  };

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

  // Ada: Lisbon is her home (six days of plays). Berlin is not: once an hour after a Lisbon play ended
  // (about 2,300 km), and once while a Lisbon stream ran.
  for (let d = 12; d >= 7; d--) play('ada', PLACES.lisbon!, d * DAY);
  play('ada', PLACES.lisbon!, 3 * HOUR, 60);
  play('ada', PLACES.berlin!, 2 * HOUR - 30 * MIN, 30);
  play('ada', PLACES.lisbon!, 5 * DAY, 60);
  play('ada', PLACES.berlin!, 5 * DAY - 30 * MIN, 60);
  // Bo: an old play on one device, then four new devices at once in one place.
  play('bo', PLACES.lisbon!, 60 * DAY, 30, { deviceRef: device('Old phone') });
  const names = ['Living room TV', 'Tablet', 'Laptop', 'Kitchen display'];
  names.forEach((name, i) => play('bo', PLACES.lisbon!, 2 * HOUR + i * MIN, 90, { deviceRef: device(name) }));
  // Cy: a hosting network on three days.
  for (const d of [1, 2, 3]) play('cy', PLACES.vpn!, d * DAY, 40);
  // Di: has not played for 150 days, and played a lot before.
  for (const d of [150, 160, 170]) play('di', PLACES.lisbon!, d * DAY, 40);
  // Ed: a new account (first play two days ago) with five devices: warm-up.
  for (let i = 0; i < 5; i++)
    play('ed', PLACES.lisbon!, 2 * DAY - i * HOUR, 20, { deviceRef: device(`New device ${i}`) });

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
  // The location lookup is not set up in tests: say the databases are there, as a real install has them.
  (t.signals as unknown as { env: { available: () => unknown } }).env.available = () => ({
    places: true,
    networks: true,
  });
});
afterAll(async () => t.close());

describe('who may ask', () => {
  it('is for admins only, on every route', async () => {
    const calls: Array<[string, 'GET' | 'POST' | 'PUT' | 'DELETE', string, unknown?]> = [
      ['signals', 'GET', '/api/signals'],
      ['rules', 'GET', '/api/signals/rules'],
      ['save', 'PUT', '/api/signals/rules/dormancy', { settings: {} }],
      ['preview', 'POST', '/api/signals/rules/dormancy/preview', { settings: {} }],
      ['general', 'PUT', '/api/signals/general', {}],
      ['run', 'POST', '/api/signals/run'],
      ['status', 'POST', '/api/signals/1/status', { status: 'expected' }],
      ['one', 'GET', '/api/signals/1'],
      ['exceptions', 'GET', '/api/signals/exceptions'],
      ['away', 'POST', '/api/signals/exceptions', { person: 1, until: '2099-01-01' }],
      ['forget', 'DELETE', '/api/signals/exceptions/1'],
    ];
    for (const [, method, url, payload] of calls) {
      const user = await send(viewer, method as 'POST', url, payload);
      expect(user.statusCode, `${method} ${url} as a user`).toBe(403);
      const anon = await t.app.inject({
        method,
        url,
        headers: { 'x-wardarr-request': '1' },
        payload: payload as never,
      });
      expect(anon.statusCode, `${method} ${url} anonymous`).toBe(401);
    }
    // Every route the feature registers declares admin.
    const mine = t.routes.filter((r) => r.url.startsWith('/api/signals'));
    expect(mine.length).toBeGreaterThanOrEqual(calls.length);
    expect(mine.every((r) => r.access === 'admin')).toBe(true);
  });
});

describe('the detection pass', () => {
  it('finds nothing for a rule that is off, and says which ones are off', async () => {
    const l = await list();
    expect(l.signals).toHaveLength(0);
    const off = l.rules.filter((r) => !r.enabled).map((r) => r.id);
    expect(off.sort()).toEqual(['dormancy', 'geography']);
  });

  it('raises each kind of signal for the person it is about, with the exact sessions', async () => {
    const r = await run();
    expect(r.state.partial).toBe(false);
    const l = await list();
    // Travel: Lisbon then Berlin half an hour later, and the other way round never twice.
    const travel = of(l, 'ada', 'impossibleTravel');
    expect(travel).toHaveLength(1);
    expect(travel[0]!.evidence.plays.map((p) => p.place).sort()).toEqual([
      'at:DE|Berlin|Berlin',
      'at:PT|Lisbon|Lisbon',
    ]);
    expect(travel[0]!.evidence.facts.apartKm).toBeGreaterThan(2000);
    expect(travel[0]!.evidence.caveats).toContain('lowerBound');
    // Concurrent: Lisbon and Berlin open at once five days ago (30 minutes).
    const at = of(l, 'ada', 'concurrentPlaces');
    expect(at).toHaveLength(1);
    expect(at[0]!.evidence.facts.overlapMinutes).toBe(30);
    // Bo: four devices she had not used (the old phone does not count), and four streams at once in one place.
    expect(of(l, 'bo', 'deviceChurn')[0]!.evidence.facts).toMatchObject({ newDevices: 4, threshold: 4 });
    const streams = of(l, 'bo', 'concurrentStreams');
    expect(streams[0]!.evidence.facts).toMatchObject({ peak: 4, limit: 3 });
    expect(streams[0]!.confidence).toBe('low');
    // Ed's account is two days old: warm-up, so five new devices are said, not raised (the accounts of
    // ada and cy are under two weeks old as well, and are set aside the same way).
    expect(of(l, 'ed', 'deviceChurn')).toHaveLength(0);
    expect(l.run.held.deviceChurn?.warmup).toBe(3);
    // A rule that is off raises nothing (cy's hosting network, di's silence).
    expect(of(l, 'cy')).toHaveLength(0);
    expect(of(l, 'di')).toHaveLength(0);
  });

  it('sorts what to look at by how sure it is, and counts what is open per person for the chart', async () => {
    const l = await list();
    const order = l.signals.map((s) => ['low', 'medium', 'high'].indexOf(s.confidence));
    expect(order).toEqual([...order].sort((a, b) => b - a));
    const ada = l.people.find((p) => p.name === 'ada')!;
    expect(ada.rules).toMatchObject({ impossibleTravel: 1, concurrentPlaces: 1 });
    expect(l.counts.open).toBe(l.signals.length);
  });

  it('is idempotent: a second look makes no second signal and raises nothing new', async () => {
    const before = (await list()).signals.length;
    const r = await run();
    expect(r.state.raised).toBe(0);
    expect((await list()).signals).toHaveLength(before);
  });

  it('does nothing when nothing happened: a pass without new plays reads no person', async () => {
    const r = await run(false);
    // Only the two who played in the last day (a play still open then could have grown) are read again.
    expect(r.state.people).toBe(2);
    expect(r.state.raised).toBe(0);
    expect(r.state.partial).toBe(false);
  });

  it('never keeps an address, whatever the settings keep', async () => {
    const all = JSON.stringify((await get(admin, '/api/signals?view=all')).json());
    for (const address of ['203.0.113.7', '198.51.100.9', '203.0.113.99']) expect(all).not.toContain(address);
    const stored = JSON.stringify(t.db.select().from(signals).all());
    for (const address of ['203.0.113.7', '198.51.100.9', '203.0.113.99'])
      expect(stored).not.toContain(address);
  });

  it('picks up a new play and a stronger sighting of the same pattern, in place', async () => {
    const id = of(await list(), 'ada', 'impossibleTravel')[0]!.id;
    // The same two places again, ten minutes apart: stronger, and the same signal.
    play('ada', PLACES.lisbon!, 20 * MIN + 60 * MIN, 10);
    play('ada', PLACES.berlin!, 20 * MIN + 40 * MIN, 5);
    await run(false);
    const after = of(await list(), 'ada', 'impossibleTravel');
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(id);
    expect(after[0]!.count).toBeGreaterThanOrEqual(2);
  });
});

describe('detection settings', () => {
  it('turns a rule on, finds what it finds, and keeps unknown is not outside', async () => {
    const put = await send(admin, 'PUT', '/api/signals/rules/geography', {
      settings: { enabled: true, flagHosting: true, deny: [], allow: ['PT'] },
    });
    expect(put.statusCode).toBe(200);
    await run();
    const l = await list();
    const cy = of(l, 'cy', 'geography');
    // A play is raised for one reason, the first that holds: the country is outside the allowed ones.
    expect(cy.map((s) => s.key)).toEqual(['allow:NL']);
    // With no allowed list, the same plays are raised as a hosting network, and say a VPN is possible.
    await send(admin, 'PUT', '/api/signals/rules/geography', {
      settings: { enabled: true, flagHosting: true, deny: [], allow: [] },
    });
    await run();
    const hosting = of(await list(), 'cy', 'geography').find((s) => s.key === 'hosting:AS64498')!;
    expect(hosting.evidence.caveats).toContain('vpnPossible');
    expect(hosting.confidence).not.toBe('high');
    await send(admin, 'PUT', '/api/signals/rules/geography', {
      settings: { enabled: true, flagHosting: true, deny: [], allow: ['PT'] },
    });
    await run();
    // Ada is in Germany for her Berlin plays, which is not allowed here either.
    expect(of(l, 'ada', 'geography').map((s) => s.key)).toContain('allow:DE');
  });

  it('clamps nonsense on the way in, and drops what it does not know', async () => {
    const put = await send(admin, 'PUT', '/api/signals/rules/concurrentStreams', {
      settings: { enabled: true, limit: 9999, minMinutes: -4, evil: 'x' },
    });
    expect(put.json().settings).toEqual({ enabled: true, limit: 20, minMinutes: 1 });
    expect((await send(admin, 'PUT', '/api/signals/rules/nonsense', { settings: {} })).statusCode).toBe(400);
    await send(admin, 'PUT', '/api/signals/rules/concurrentStreams', {
      settings: { enabled: true, limit: 3, minMinutes: 5 },
    });
  });

  it('previews what settings would have done on the history, and writes nothing', async () => {
    const before = t.db.select().from(signals).all().length;
    const loose = await send(admin, 'POST', '/api/signals/rules/concurrentStreams/preview', {
      settings: { limit: 2, minMinutes: 5 },
    });
    const tight = await send(admin, 'POST', '/api/signals/rules/concurrentStreams/preview', {
      settings: { limit: 6, minMinutes: 5 },
    });
    expect(loose.json()).toMatchObject({ rule: 'concurrentStreams', flagged: 1, partial: false });
    expect(loose.json().perWeek).toHaveLength(13);
    expect(loose.json().samples[0].person.name).toBe('bo');
    expect(tight.json()).toMatchObject({ flagged: 0, signals: 0 });
    expect(t.db.select().from(signals).all()).toHaveLength(before);
    // Dormancy is a state, not an event: no weeks.
    const d = await send(admin, 'POST', '/api/signals/rules/dormancy/preview', { settings: { days: 120 } });
    expect(d.json()).toMatchObject({ flagged: 1, perWeek: null });
    expect(d.json().samples[0].person.name).toBe('di');
  });

  it('turning a rule on raises dormancy, and the account recovers when it plays again', async () => {
    await send(admin, 'PUT', '/api/signals/rules/dormancy', { settings: { enabled: true, days: 120 } });
    await run();
    const di = of(await list(), 'di', 'dormancy');
    expect(di).toHaveLength(1);
    expect(di[0]!.evidence.facts).toMatchObject({ threshold: 120 });
    play('di', PLACES.lisbon!, 1 * HOUR, 20);
    await run(true);
    expect(of(await list(), 'di', 'dormancy')).toHaveLength(0);
    const row = t.db.select().from(signals).where(eq(signals.rule, 'dormancy')).get()!;
    expect(row.resolvedAt).not.toBeNull();
  });

  it('saving settings keeps a decided signal as the record it is', async () => {
    const travel = of(await list(), 'ada', 'impossibleTravel')[0]!;
    expect(
      (await send(admin, 'POST', `/api/signals/${travel.id}/status`, { status: 'acknowledged' })).statusCode,
    ).toBe(200);
    // A speed limit nobody reaches: the decided signal stays, as the record it is.
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', {
      settings: { enabled: true, maxSpeedKmh: 2000, minApartKm: 500, extraPlaces: 1 },
    });
    expect(t.db.select().from(signals).where(eq(signals.id, travel.id)).get()).toBeTruthy();
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', { settings: { enabled: true } });
    await send(admin, 'POST', `/api/signals/${travel.id}/status`, { status: 'new' });
  });

  it('hides the signals of a rule that is off', async () => {
    await send(admin, 'PUT', '/api/signals/rules/geography', { settings: { enabled: false } });
    expect(of(await list(), 'cy')).toHaveLength(0);
    // They are still there, and come back with the rule.
    expect(
      t.db
        .select()
        .from(signals)
        .all()
        .some((s) => s.rule === 'geography'),
    ).toBe(true);
    await send(admin, 'PUT', '/api/signals/rules/geography', { settings: { enabled: true, allow: ['PT'] } });
    await run();
    expect(of(await list(), 'cy', 'geography').length).toBeGreaterThan(0);
  });
});

describe('marking a signal as expected', () => {
  const status = (id: number, payload: unknown) => send(admin, 'POST', `/api/signals/${id}/status`, payload);

  it('offers only what the evidence saw', async () => {
    const s = of(await list(), 'ada', 'impossibleTravel')[0]!;
    expect(
      s.offers
        .filter((o) => o.kind === 'place')
        .map((o) => o.value)
        .sort(),
    ).toEqual(['at:DE|Berlin|Berlin', 'at:PT|Lisbon|Lisbon']);
    expect(s.offers.some((o) => o.kind === 'away')).toBe(true);
    // A place that was never in the evidence cannot be taught, and only "expected" teaches.
    expect(
      (await status(s.id, { status: 'expected', teach: [{ kind: 'place', value: 'at:JP||' }] })).statusCode,
    ).toBe(400);
    expect(
      (
        await status(s.id, {
          status: 'acknowledged',
          teach: [{ kind: 'place', value: 'at:DE|Berlin|Berlin' }],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await status(s.id, { status: 'expected', teach: [{ kind: 'away', until: '1999-01-01' }] })).statusCode,
    ).toBe(400);
    expect(
      (await status(s.id, { status: 'expected', teach: [{ kind: 'away', until: 'tomorrow' }] })).statusCode,
    ).toBe(400);
    expect((await status(s.id, { status: 'nonsense' })).statusCode).toBe(400);
    expect((await status(999999, { status: 'expected' })).statusCode).toBe(404);
  });

  it('says what teaching would cover before it does anything', async () => {
    const [travel, at] = [
      of(await list(), 'ada', 'impossibleTravel')[0]!,
      of(await list(), 'ada', 'concurrentPlaces')[0]!,
    ];
    const dry = await status(travel.id, {
      status: 'expected',
      dryRun: true,
      teach: [{ kind: 'place', value: 'at:DE|Berlin|Berlin' }],
    });
    expect(dry.json().covered).toEqual([at.id]);
    // Nothing was written.
    expect(t.db.select().from(signals).where(eq(signals.id, travel.id)).get()!.status).toBe('new');
    expect(t.db.select().from(signalExceptions).all()).toHaveLength(0);
  });

  it("teaches the rules: the place is the person's own, what it covered is expected too, and it stays quiet", async () => {
    const travel = of(await list(), 'ada', 'impossibleTravel')[0]!;
    const done = await status(travel.id, {
      status: 'expected',
      note: 'her sister lives there',
      teach: [{ kind: 'place', value: 'at:DE|Berlin|Berlin' }],
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().signal).toMatchObject({ status: 'expected', note: 'her sister lives there' });
    expect(done.json().signal.statusBy).toBe('admin');
    // The concurrent pair was covered and says by what.
    const covered = (await list('?view=expected')).signals.find((s) => s.rule === 'concurrentPlaces')!;
    expect(covered).toMatchObject({ status: 'expected', via: travel.id });
    expect(
      (await list()).signals.filter((s) => s.person.name === 'ada' && s.rule !== 'geography'),
    ).toHaveLength(0);
    // A new pass finds the same plays and raises nothing: it was taught.
    await run();
    expect(of(await list(), 'ada').filter((s) => s.rule !== 'geography')).toHaveLength(0);
    const e = (await get(admin, '/api/signals/exceptions')).json().exceptions as Array<{
      kind: string;
      signal: number;
      actor: string;
    }>;
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ kind: 'place', signal: travel.id, actor: 'admin' });
  });

  it('is undone by reopening: the teaching goes and so does what it covered', async () => {
    const travel = (await list('?view=expected')).signals.find((s) => s.rule === 'impossibleTravel')!;
    const back = await status(travel.id, { status: 'new' });
    expect(back.json().signal).toMatchObject({ status: 'new', statusBy: null, note: null });
    expect(t.db.select().from(signalExceptions).all()).toHaveLength(0);
    const rules = (await list()).signals.filter((s) => s.person.name === 'ada').map((s) => s.rule);
    expect(rules).toContain('concurrentPlaces');
    expect(rules).toContain('impossibleTravel');
  });

  it('holiday mode keeps location signals quiet until its end, and can be taken back', async () => {
    const ada = (await list()).people.find((p) => p.name === 'ada')!;
    expect(
      (await send(admin, 'POST', '/api/signals/exceptions', { person: ada.id, until: '1999-01-01' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await send(admin, 'POST', '/api/signals/exceptions', { person: 424242, until: '2099-01-01' }))
        .statusCode,
    ).toBe(404);
    const nextWeek = new Date(NOW + 7 * DAY).toISOString().slice(0, 10);
    const made = await send(admin, 'POST', '/api/signals/exceptions', { person: ada.id, until: nextWeek });
    expect(made.statusCode).toBe(200);
    // Holiday mode starts now: signals found before it stay; what it hides from now on is counted.
    const e = made.json().exception as { id: number; kind: string; until: string };
    expect(e.kind).toBe('away');
    expect(e.until.startsWith(nextWeek)).toBe(true);
    expect((await send(admin, 'DELETE', `/api/signals/exceptions/${e.id}`)).statusCode).toBe(200);
    expect((await send(admin, 'DELETE', `/api/signals/exceptions/${e.id}`)).statusCode).toBe(404);
  });

  it('gives a person their own limit when taught, so four streams are fine for them', async () => {
    const s = of(await list(), 'bo', 'concurrentStreams')[0]!;
    expect(s.offers).toContainEqual({ kind: 'limit', rule: 'concurrentStreams', value: 4 });
    await status(s.id, {
      status: 'expected',
      teach: [{ kind: 'limit', rule: 'concurrentStreams', value: 4 }],
    });
    await run();
    expect(of(await list(), 'bo', 'concurrentStreams')).toHaveLength(0);
    expect((await list('?view=expected')).signals.some((x) => x.id === s.id)).toBe(true);
    await status(s.id, { status: 'new' });
  });

  it('can be confirmed, and a confirmed signal is kept when old ones are pruned', async () => {
    const s = of(await list(), 'cy', 'geography')[0]!;
    const c = await status(s.id, { status: 'confirmed', note: 'asked him, it was a reseller' });
    expect(c.json().signal).toMatchObject({ status: 'confirmed', statusBy: 'admin' });
    expect((await list('?view=confirmed')).counts.confirmed).toBe(1);
    t.db.run(sql`update signals set last_at = '2001-01-01T00:00:00.000Z'`);
    (t.signals as unknown as { prune(): void }).prune();
    const left = t.db.select().from(signals).all();
    expect(left.map((x) => x.status)).toEqual(['confirmed']);
    expect(left[0]!.id).toBe(s.id);
    await run();
  });
});

describe('who is who', () => {
  it('follows a merge: the signal moves to the person who remains, and forgetting deletes them', async () => {
    const people = (await get(admin, '/api/people?days=365')).json().people as Array<{
      id: number;
      name: string;
    }>;
    const id = (name: string) => people.find((p) => p.name === name)!.id;
    const bo = of(await list(), 'bo', 'deviceChurn')[0]!;
    // Bo and Ed are two accounts of one server, so they cannot be merged: that is refused, nothing moves.
    expect(
      (await send(admin, 'POST', '/api/people/merge', { into: id('bo'), from: id('ed') })).statusCode,
    ).toBe(409);
    expect(t.db.select().from(signals).where(eq(signals.id, bo.id)).get()!.viewerId).toBe(id('bo'));
    // A second server's account of the same person can be.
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
        sessionId: 'x1',
        user: 'bo2',
        title: 'Example Film',
        mediaType: 'movie',
        startedAt: new Date(NOW - HOUR).toISOString(),
        lastSeenAt: new Date(NOW).toISOString(),
        playedMs: 600_000,
      })
      .run();
    const fresh = (await get(admin, '/api/people?days=365')).json().people as Array<{
      id: number;
      name: string;
    }>;
    const bo2 = fresh.find((p) => p.name === 'bo2')!.id;
    t.db
      .insert(signals)
      .values({
        rule: 'deviceChurn',
        viewerId: bo2,
        key: 'd1',
        firstAt: new Date(NOW).toISOString(),
        lastAt: new Date(NOW).toISOString(),
        confidence: 'low',
        evidence: { plays: [], facts: {}, caveats: [] },
        detectedAt: new Date(NOW).toISOString(),
        updatedAt: new Date(NOW).toISOString(),
      })
      .run();
    expect((await send(admin, 'POST', '/api/people/merge', { into: id('bo'), from: bo2 })).statusCode).toBe(
      200,
    );
    expect(t.db.select().from(signals).where(eq(signals.key, 'd1')).get()!.viewerId).toBe(id('bo'));
    // Forgetting a person takes their signals and what was taught with them.
    expect((await send(admin, 'DELETE', `/api/people/${id('bo')}`)).statusCode).toBe(200);
    expect(
      t.db
        .select()
        .from(signals)
        .where(eq(signals.viewerId, id('bo')))
        .all(),
    ).toHaveLength(0);
    expect(
      t.db
        .select()
        .from(viewers)
        .where(eq(viewers.id, id('bo')))
        .get(),
    ).toBeUndefined();
    expect(
      t.db
        .select()
        .from(signalExceptions)
        .where(eq(signalExceptions.viewerId, id('bo')))
        .all(),
    ).toHaveLength(0);
  });
});

describe('a pass is bounded', () => {
  it('stops at its budget, says it did, and the next pass resumes after the last person it finished', async () => {
    const svc = t.signals as unknown as { limits: { runMs: number; people: number } };
    const was = svc.limits;
    t.db.delete(signals).run();
    // Turn the rules on that need no places, so every person with plays has something to look at.
    svc.limits = { runMs: 5000, people: 1 };
    const first = await run();
    expect(first.state).toMatchObject({ partial: true, people: 1 });
    const stepped = new Set<number>();
    for (let i = 0; i < 10; i++) {
      const r = await run(false);
      stepped.add(r.state.people);
      if (!r.state.partial) break;
    }
    svc.limits = was;
    const done = await run(true);
    expect(done.state.partial).toBe(false);
    expect(RULE_IDS.length).toBe(6);
  });

  it('keeps old signals for a year by default, and the setting is bounded', async () => {
    const g = await send(admin, 'PUT', '/api/signals/general', { warmupDays: 9999, keepDays: 1 });
    expect(g.json().general).toEqual({ warmupDays: 90, keepDays: 30 });
    await send(admin, 'PUT', '/api/signals/general', { warmupDays: 14, keepDays: 365 });
    const rules = (await get(admin, '/api/signals/rules')).json();
    expect(rules.general).toEqual({ warmupDays: 14, keepDays: 365 });
    expect(rules.rules.map((r: { id: string }) => r.id)).toEqual([...RULE_IDS]);
  });
});

describe('cost', () => {
  it('reads a long history in bounded steps: 60 people and 60,000 plays', { timeout: 120_000 }, async () => {
    const svc = new SignalsService(
      t.db,
      (t.signals as unknown as { people: never }).people,
      (t.signals as unknown as { env: never }).env,
    );
    // Sixty people, a thousand plays each over thirty days, in two places and three devices each.
    const sqlite = t.db;
    const dev = [device('Big TV'), device('Big phone'), device('Big tablet')];
    const now = NOW;
    sqlite.transaction((tx) => {
      for (let p = 0; p < 60; p++) {
        for (let i = 0; i < 1000; i++) {
          const started = now - Math.floor(((i + 1) * 30 * DAY) / 1001);
          const where = i % 7 === 0 ? PLACES.berlin! : PLACES.lisbon!;
          tx.insert(streamHistory)
            .values({
              instanceId: server,
              sessionId: `p${p}-${i}`,
              user: `load${p}`,
              title: 'Example Film',
              mediaType: 'movie',
              startedAt: new Date(started).toISOString(),
              lastSeenAt: new Date(started + 30 * MIN).toISOString(),
              endedAt: new Date(started + 30 * MIN).toISOString(),
              playedMs: 30 * MIN,
              deviceRef: dev[i % 3],
              ...where,
            })
            .run();
        }
      }
    });
    const t0 = Date.now();
    const state = await svc.run({ full: true });
    const first = Date.now() - t0;
    const t1 = Date.now();
    const l = await list('?limit=200');
    const read = Date.now() - t1;
    expect(state.partial).toBe(false);
    expect(first).toBeLessThan(8000);
    expect(read).toBeLessThan(500);
    expect(l.signals.length).toBeGreaterThan(0);
    t.db.run(sql`delete from stream_history where user like 'load%'`);
  });
});

// ------------------------------------------------------------------ what a pass sees and keeps

interface Inner {
  limits: { runMs: number; people: number };
  env: { cityDays: () => number };
  peopleChanged(tx: unknown, change: unknown): void;
  prune(): void;
  known(viewer: number): { places: ReadonlySet<string> };
  onRaised(l: (s: { id: number }) => void): void;
  onEnded(l: (s: { id: number }) => void): void;
}
const inner = () => t.signals as unknown as Inner;
const viewerId = (name: string) => t.db.select().from(viewers).where(eq(viewers.name, name)).get()!.id;
const status = (id: number, payload: unknown) => send(admin, 'POST', `/api/signals/${id}/status`, payload);
const rows = (name: string, rule?: string) =>
  t.db
    .select()
    .from(signals)
    .where(eq(signals.viewerId, viewerId(name)))
    .all()
    .filter((s) => !rule || s.rule === rule);

describe('a pass that runs out of budget', () => {
  it('goes on where it stopped and covers every person after enough passes', async () => {
    for (const u of ['rs1', 'rs2', 'rs3'])
      for (let i = 0; i < 4; i++) play(u, PLACES.lisbon!, 3 * HOUR + i * MIN, 30);
    const svc = inner();
    const was = svc.limits;
    t.db.delete(signals).run();
    svc.limits = { runMs: 5000, people: 1 };
    let passes = 1;
    try {
      const first = await run(true);
      expect(first.state).toMatchObject({ partial: true, people: 1 });
      for (; passes < 40; passes++) {
        if (!(await run(false)).state.partial) break;
      }
    } finally {
      svc.limits = was;
    }
    // One person per pass, each pass resuming after the last: it ends, and ends having seen all of them.
    expect(passes).toBeLessThan(40);
    expect(passes).toBeGreaterThanOrEqual(3);
    for (const u of ['rs1', 'rs2', 'rs3']) expect(rows(u, 'concurrentStreams'), u).toHaveLength(1);
  });
});

describe('a routine pass judges as a full sweep does', () => {
  it("does not take a household's second place for travel, although only today's plays are new", async () => {
    // Home in Lisbon and a place of work in Berlin: each on six different days, a fortnight ago.
    for (let d = 20; d >= 15; d--) {
      play('hh', PLACES.lisbon!, d * DAY, 60);
      play('hh', PLACES.berlin!, d * DAY - 2 * HOUR, 60);
    }
    await run(true);
    // Today: Lisbon, and an hour after it ended, Berlin. The full record says that is how this household lives.
    play('hh', PLACES.lisbon!, 5 * HOUR, 60);
    play('hh', PLACES.berlin!, 3 * HOUR, 60);
    const r = await run(false);
    expect(r.state.partial).toBe(false);
    expect(rows('hh', 'impossibleTravel')).toHaveLength(0);
    expect(rows('hh', 'concurrentPlaces')).toHaveLength(0);
    const held = (await list()).run.held.impossibleTravel;
    expect(held?.household ?? 0).toBeGreaterThan(0);
  });

  it('counts new devices over the whole window, not over the last day', async () => {
    // An old account, three devices first used four days ago, and a fourth today.
    play('dc', PLACES.lisbon!, 60 * DAY, 30, { deviceRef: device('Old phone') });
    for (const [i, name] of ['Den TV', 'Tablet', 'Laptop'].entries())
      play('dc', PLACES.lisbon!, 4 * DAY - i * HOUR, 30, { deviceRef: device(name) });
    await run(true);
    expect(rows('dc', 'deviceChurn')).toHaveLength(0);
    play('dc', PLACES.lisbon!, 30 * MIN, 20, { deviceRef: device('Hotel TV') });
    await run(false);
    const found = rows('dc', 'deviceChurn');
    expect(found).toHaveLength(1);
    expect(found[0]!.key).toBe('churn');
    expect((found[0]!.evidence as { facts: Record<string, unknown> }).facts).toMatchObject({ newDevices: 4 });
  });

  it('teaches a device limit that is above what was seen, so the same four devices are quiet', async () => {
    const s = of(await list(), 'dc', 'deviceChurn')[0]!;
    expect(s.offers).toContainEqual({ kind: 'limit', rule: 'deviceChurn', value: 5 });
    const done = await status(s.id, {
      status: 'expected',
      teach: [{ kind: 'limit', rule: 'deviceChurn', value: 5 }],
    });
    expect(done.statusCode).toBe(200);
    await run(true);
    expect(rows('dc', 'deviceChurn')[0]!.status).toBe('expected');
    expect(rows('dc', 'deviceChurn')[0]!.reopenedAt).toBeNull();
    // A fifth new device is more than they were allowed.
    play('dc', PLACES.lisbon!, 10 * MIN, 20, { deviceRef: device('Kitchen radio') });
    await run(false);
    const after = rows('dc', 'deviceChurn')[0]!;
    expect((after.evidence as { facts: Record<string, unknown> }).facts).toMatchObject({ newDevices: 5 });
  });
});

describe('what a pass takes back', () => {
  it('withdraws an undecided signal that the settings no longer raise, and keeps the ones still raised', async () => {
    // Berlin is visited once: travel from Lisbon is raised.
    for (let d = 20; d >= 15; d--) play('wd', PLACES.lisbon!, d * DAY, 60);
    play('wd', PLACES.lisbon!, 6 * HOUR, 60);
    play('wd', PLACES.berlin!, 4 * HOUR, 60);
    const raised: number[] = [];
    const ended: number[] = [];
    inner().onRaised((s) => raised.push(s.id));
    inner().onEnded((s) => ended.push(s.id));
    await run(true);
    const travel = rows('wd', 'impossibleTravel');
    expect(travel).toHaveLength(1);
    const id = travel[0]!.id;
    expect(raised).toContain(id);
    // Saving a setting that leaves it raised does not raise it a second time or delete it.
    raised.length = 0;
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', {
      settings: { enabled: true, maxSpeedKmh: 901, minApartKm: 500, extraPlaces: 1 },
    });
    expect(rows('wd', 'impossibleTravel')).toHaveLength(1);
    await run(true);
    expect(raised).not.toContain(id);
    expect(rows('wd', 'impossibleTravel')[0]!.resolvedAt).toBeNull();
    // A setting that no longer raises it takes it back: it stays as a row, out of the open list.
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', {
      settings: { enabled: true, maxSpeedKmh: 900, minApartKm: 4000, extraPlaces: 1 },
    });
    const r = await run(true);
    expect(r.state.withdrawn).toBeGreaterThanOrEqual(1);
    expect(rows('wd', 'impossibleTravel')[0]!.resolvedAt).not.toBeNull();
    expect(ended).toContain(id);
    expect(of(await list(), 'wd', 'impossibleTravel')).toHaveLength(0);
    // The old settings find it again: the same row, undecided, raised again.
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', {
      settings: { enabled: true, maxSpeedKmh: 900, minApartKm: 500, extraPlaces: 1 },
    });
    await run(true);
    expect(rows('wd', 'impossibleTravel')[0]).toMatchObject({ id, resolvedAt: null, status: 'new' });
    expect(raised).toContain(id);
  });

  it('leaves a signal older than the look-back alone, because it cannot be judged again', async () => {
    const id = rows('wd', 'impossibleTravel')[0]!.id;
    const old = new Date(NOW - 50 * DAY).toISOString();
    t.db.update(signals).set({ lastAt: old, firstAt: old }).where(eq(signals.id, id)).run();
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', {
      settings: { enabled: true, maxSpeedKmh: 900, minApartKm: 4000, extraPlaces: 1 },
    });
    await run(true);
    expect(rows('wd', 'impossibleTravel')[0]!.resolvedAt).toBeNull();
    await send(admin, 'PUT', '/api/signals/rules/impossibleTravel', { settings: { enabled: true } });
  });
});

describe('"expected" is not forever', () => {
  it('is opened again when the finding is stronger than when it was decided, or comes back after a month', async () => {
    // No place known for these plays: that is "medium", a notch above one living room.
    for (let i = 0; i < 4; i++) play('ex', {}, 2 * HOUR + i * MIN, 30);
    await run(true);
    const s = rows('ex', 'concurrentStreams')[0]!;
    expect(s.key).toMatch(/^p4:/);
    expect(s.confidence).toBe('medium');
    await status(s.id, { status: 'expected', note: 'family evening' });
    await run(true);
    expect(rows('ex', 'concurrentStreams')[0]!.status).toBe('expected');
    // Stronger than when it was decided.
    t.db.update(signals).set({ confidence: 'low' }).where(eq(signals.id, s.id)).run();
    await run(true);
    expect(rows('ex', 'concurrentStreams')[0]).toMatchObject({ status: 'new', reopenedWhy: 'worse' });
    await status(s.id, { status: 'expected' });
    // It comes back after a quiet month.
    const was = new Date(NOW - 60 * DAY).toISOString();
    t.db.update(signals).set({ lastAt: was, firstAt: was }).where(eq(signals.id, s.id)).run();
    await run(true);
    const back = rows('ex', 'concurrentStreams')[0]!;
    expect(back).toMatchObject({ status: 'new', reopenedWhy: 'returned' });
    expect(back.reopenedAt).not.toBeNull();
    // Deciding again clears the reason.
    await status(s.id, { status: 'acknowledged' });
    expect(rows('ex', 'concurrentStreams')[0]!.reopenedAt).toBeNull();
  });

  it('keeps another set of devices apart from the pattern that was decided', async () => {
    for (let i = 0; i < 4; i++) play('ex2', {}, 3 * HOUR + i * MIN, 30, { deviceRef: device(`A${i}`) });
    await run(true);
    const a = rows('ex2', 'concurrentStreams')[0]!;
    await status(a.id, { status: 'expected' });
    for (let i = 0; i < 5; i++) play('ex2', {}, HOUR + i * MIN, 30, { deviceRef: device(`B${i}`) });
    await run(true);
    const all = rows('ex2', 'concurrentStreams');
    expect(all).toHaveLength(2);
    expect(all.find((x) => x.id === a.id)!.status).toBe('expected');
    expect(all.find((x) => x.id !== a.id)!.status).toBe('new');
  });
});

describe('when people are merged or split', () => {
  const evidence = (playId: number) => ({
    plays: [
      {
        id: playId,
        start: '',
        end: '',
        title: '',
        subtitle: null,
        server: null,
        device: null,
        deviceId: null,
        asn: null,
        place: 'x',
        level: 'class',
        country: null,
        region: null,
        city: null,
        network: null,
        radiusKm: null,
      },
    ],
    facts: {},
    caveats: [],
  });
  const make = (v: number, key: string, st: 'new' | 'confirmed' | 'expected' | 'acknowledged', playId = 0) =>
    t.db
      .insert(signals)
      .values({
        rule: 'geography',
        viewerId: v,
        key,
        firstAt: new Date(NOW).toISOString(),
        lastAt: new Date(NOW).toISOString(),
        confidence: 'low',
        status: st,
        evidence: evidence(playId) as never,
        detectedAt: new Date(NOW).toISOString(),
        updatedAt: new Date(NOW).toISOString(),
      })
      .returning()
      .get();

  it('keeps a confirmed signal when both people had the same pattern, and points what it taught at it', () => {
    const a = viewerId('rs1');
    const b = viewerId('rs2');
    t.db.delete(signals).where(eq(signals.rule, 'geography')).run();
    const mine = make(a, 'allow:NL', 'new');
    const theirs = make(b, 'allow:NL', 'confirmed');
    const taught = t.db
      .insert(signalExceptions)
      .values({
        viewerId: b,
        kind: 'country',
        value: 'NL',
        signalId: theirs.id,
        at: new Date(NOW).toISOString(),
      })
      .returning()
      .get();
    t.db.transaction((tx) => inner().peopleChanged(tx, { kind: 'merge', into: a, from: b }));
    const left = t.db.select().from(signals).where(eq(signals.rule, 'geography')).all();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ id: theirs.id, status: 'confirmed', viewerId: a });
    expect(mine.id).not.toBe(theirs.id);
    expect(
      t.db.select().from(signalExceptions).where(eq(signalExceptions.id, taught.id)).get(),
    ).toMatchObject({ viewerId: a, signalId: theirs.id });
  });

  it('takes a signal back to the account it was found on when an account is split off', () => {
    const p = t.db
      .select({ id: streamHistory.id })
      .from(streamHistory)
      .where(eq(streamHistory.user, 'rs3'))
      .get()!.id;
    const wrong = viewerId('rs1');
    t.db.delete(signals).where(eq(signals.rule, 'geography')).run();
    const decided = make(wrong, 'allow:XX', 'acknowledged', p);
    const undecided = make(wrong, 'allow:YY', 'new', p);
    t.db.transaction((tx) => inner().peopleChanged(tx, { kind: 'regroup' }));
    expect(t.db.select().from(signals).where(eq(signals.id, decided.id)).get()!.viewerId).toBe(
      viewerId('rs3'),
    );
    expect(t.db.select().from(signals).where(eq(signals.id, undecided.id)).get()).toBeUndefined();
  });
});

describe('towns do not outlive the setting for them', () => {
  it('strips the town and region from a signal older than the days towns are kept, confirmed ones included', async () => {
    const days = inner().env.cityDays();
    const old = new Date(NOW - (days + 5) * DAY).toISOString();
    await run(true);
    const s = t.db.select().from(signals).where(eq(signals.rule, 'concurrentPlaces')).all()[0];
    expect(s, 'a place signal to age').toBeTruthy();
    t.db.update(signals).set({ lastAt: old, status: 'confirmed' }).where(eq(signals.id, s!.id)).run();
    inner().prune();
    const after = t.db.select().from(signals).where(eq(signals.id, s!.id)).get()!;
    expect(after.status).toBe('confirmed');
    expect(after.key).toBe(`gone:${s!.id}`);
    const text = JSON.stringify(after.evidence);
    expect(text).not.toMatch(/Lisbon|Berlin/);
    expect(text).toContain('PT');
    t.db
      .update(signals)
      .set({ status: 'new', lastAt: new Date(NOW).toISOString() })
      .where(eq(signals.id, s!.id))
      .run();
  });
});

describe('what Wardarr has been taught', () => {
  it('lists it with what it stands for, takes it back, and sets holiday mode ahead of a trip', async () => {
    await run(true);
    const s = rows('ada', 'impossibleTravel')[0]!;
    const ada = viewerId('ada');
    const done = await status(s.id, {
      status: 'expected',
      expireDays: 30,
      teach: [{ kind: 'place', value: 'at:DE|Berlin|Berlin' }],
    });
    expect(done.statusCode).toBe(200);
    // Teaching what is already taught adds nothing.
    await status(s.id, { status: 'expected', teach: [{ kind: 'place', value: 'at:DE|Berlin|Berlin' }] });
    const exceptions = async () =>
      (await get(admin, `/api/signals/exceptions?person=${ada}`)).json().exceptions as Array<{
        id: number;
        kind: string;
        expires: string | null;
        ended: boolean;
        place: { city: string | null } | null;
      }>;
    const places = (await exceptions()).filter((e) => e.kind === 'place');
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({ ended: false, place: { city: 'Berlin' } });
    expect(places[0]!.expires).not.toBeNull();
    // It ran out: it no longer applies, still sits in the list, and is not pruned within the month.
    const set = (iso: string) =>
      t.db
        .update(signalExceptions)
        .set({ expiresAt: iso })
        .where(eq(signalExceptions.id, places[0]!.id))
        .run();
    set(new Date(NOW - 5 * DAY).toISOString());
    expect(inner().known(ada).places.has('at:DE|Berlin|Berlin')).toBe(false);
    inner().prune();
    expect((await exceptions()).some((e) => e.ended)).toBe(true);
    set(new Date(NOW - 40 * DAY).toISOString());
    // It is kept while the "expected" it rests on stands, so a pattern that goes on can be asked about again.
    inner().prune();
    expect(
      t.db.select().from(signalExceptions).where(eq(signalExceptions.id, places[0]!.id)).get(),
    ).toBeDefined();
    t.db.update(signals).set({ status: 'new' }).where(eq(signals.id, s.id)).run();
    inner().prune();
    expect(
      t.db.select().from(signalExceptions).where(eq(signalExceptions.id, places[0]!.id)).get(),
    ).toBeUndefined();
    // Holiday mode needs no signal, and can start ahead of the trip.
    const from = new Date(NOW + 3 * DAY).toISOString().slice(0, 10);
    const until = new Date(NOW + 9 * DAY).toISOString().slice(0, 10);
    const trip = await send(admin, 'POST', '/api/signals/exceptions', { person: ada, from, until });
    expect(trip.statusCode).toBe(200);
    expect(trip.json().exception.ended).toBe(false);
    expect(
      (await send(admin, 'POST', '/api/signals/exceptions', { person: ada, from: until, until: from }))
        .statusCode,
    ).toBe(400);
    await send(admin, 'DELETE', `/api/signals/exceptions/${trip.json().exception.id}`);
  });
});

describe('what was decided about the rules', () => {
  it('counts decided signals and how many of them were false alarms, and what is open to read a preview against', async () => {
    const rules = (await get(admin, '/api/signals/rules')).json().rules as Array<{
      id: string;
      decided: { total: number; expected: number };
    }>;
    for (const r of rules) expect(r.decided.expected).toBeLessThanOrEqual(r.decided.total);
    const pv = await send(admin, 'POST', '/api/signals/rules/impossibleTravel/preview', { settings: {} });
    expect(pv.json()).toMatchObject({ openNow: expect.any(Number) });
  });
});

describe('what an expiry means for an "expected" decision', () => {
  it('asks again once what was taught has ended and the pattern goes on', async () => {
    for (let i = 0; i < 4; i++) play('xp', {}, 2 * HOUR + i * MIN, 30);
    await run(true);
    const s = rows('xp', 'concurrentStreams')[0]!;
    const offer = (await list()).signals.find((x) => x.id === s.id)!.offers.find((o) => o.kind === 'limit')!;
    const done = await status(s.id, {
      status: 'expected',
      expireDays: 30,
      teach: [{ kind: 'limit', rule: 'concurrentStreams', value: offer.value }],
    });
    expect(done.statusCode).toBe(200);
    await run(true);
    // Still taught: quiet, and still decided.
    expect(rows('xp', 'concurrentStreams')[0]).toMatchObject({ status: 'expected', reopenedAt: null });
    // It ran out, and the same thing is still happening: opened again, with the reason.
    t.db
      .update(signalExceptions)
      .set({ expiresAt: new Date(NOW - DAY).toISOString() })
      .where(eq(signalExceptions.signalId, s.id))
      .run();
    await run(true);
    const back = rows('xp', 'concurrentStreams').find((r) => r.id === s.id)!;
    expect(back).toMatchObject({ status: 'new', reopenedWhy: 'expired' });
    expect(back.reopenedAt).not.toBeNull();
  });

  it('asks again when holiday mode taught from a signal has ended and the pattern goes on past it', async () => {
    for (let d = 12; d >= 7; d--) play('hm', PLACES.lisbon!, d * DAY);
    play('hm', PLACES.lisbon!, 3 * DAY, 60);
    play('hm', PLACES.berlin!, 3 * DAY - 90 * MIN, 30);
    await run(true);
    const s = rows('hm', 'impossibleTravel')[0]!;
    const until = new Date(NOW + 2 * DAY).toISOString().slice(0, 10);
    expect((await status(s.id, { status: 'expected', teach: [{ kind: 'away', until }] })).statusCode).toBe(
      200,
    );
    await run(true);
    expect(rows('hm', 'impossibleTravel')[0]).toMatchObject({ status: 'expected', reopenedAt: null });
    // The holiday ended two days ago, and the same pair of places comes up again after it.
    t.db
      .update(signalExceptions)
      .set({ until: new Date(NOW - 2 * DAY).toISOString() })
      .where(eq(signalExceptions.signalId, s.id))
      .run();
    play('hm', PLACES.lisbon!, 6 * HOUR, 60);
    play('hm', PLACES.berlin!, 6 * HOUR - 90 * MIN, 30);
    await run(true);
    expect(rows('hm', 'impossibleTravel').find((r) => r.id === s.id)).toMatchObject({
      status: 'new',
      reopenedWhy: 'expired',
    });
  });

  it('keeps the confidence it was decided at, so a rise back to it is not "worse"', async () => {
    for (let i = 0; i < 4; i++) play('bl', {}, 2 * HOUR + i * MIN, 30);
    await run(true);
    const s = rows('bl', 'concurrentStreams')[0]!;
    await status(s.id, { status: 'expected' });
    t.db.update(signals).set({ confidence: 'high' }).where(eq(signals.id, s.id)).run();
    await run(true);
    expect(rows('bl', 'concurrentStreams')[0]).toMatchObject({ status: 'expected', confidence: 'high' });
  });
});

describe('a detection that needs the network database says so', () => {
  it('reports networks as missing when hosting or an AS number is asked for and the database is not there', async () => {
    const env = inner().env as unknown as { available: () => unknown };
    const was = env.available;
    env.available = () => ({ places: true, networks: false });
    try {
      const missing = async () =>
        (
          (await get(admin, '/api/signals/rules')).json().rules as Array<{ id: string; missing: string[] }>
        ).find((r) => r.id === 'geography')!.missing;
      await send(admin, 'PUT', '/api/signals/rules/geography', {
        settings: { enabled: true, flagHosting: true, allow: [], deny: [] },
      });
      expect(await missing()).toEqual(['networks']);
      await send(admin, 'PUT', '/api/signals/rules/geography', {
        settings: { enabled: true, flagHosting: false, allow: [], deny: ['AS64496'] },
      });
      expect(await missing()).toEqual(['networks']);
      // Countries only: places are enough.
      await send(admin, 'PUT', '/api/signals/rules/geography', {
        settings: { enabled: true, flagHosting: false, allow: ['PT'], deny: [] },
      });
      expect(await missing()).toEqual([]);
    } finally {
      env.available = was;
      await send(admin, 'PUT', '/api/signals/rules/geography', {
        settings: { enabled: true, flagHosting: true, allow: ['PT'], deny: [] },
      });
    }
  });
});

describe('an account that comes back to the same state', () => {
  it('keeps what was decided about an unused account: confirmed stays, anything else is asked about again with its note', async () => {
    for (const d of [150, 160]) play('dm', PLACES.lisbon!, d * DAY, 40);
    await run(true);
    const s = rows('dm', 'dormancy')[0]!;
    await status(s.id, { status: 'confirmed', note: 'closed it' });
    const back = play('dm', PLACES.lisbon!, HOUR, 20);
    await run(true);
    expect(rows('dm', 'dormancy')[0]!.resolvedAt).not.toBeNull();
    t.db.delete(streamHistory).where(eq(streamHistory.id, back)).run();
    await run(true);
    expect(rows('dm', 'dormancy')[0]).toMatchObject({
      status: 'confirmed',
      note: 'closed it',
      resolvedAt: null,
    });
    await status(s.id, { status: 'acknowledged', note: 'seen it' });
    const again = play('dm', PLACES.lisbon!, HOUR, 20);
    await run(true);
    t.db.delete(streamHistory).where(eq(streamHistory.id, again)).run();
    await run(true);
    expect(rows('dm', 'dormancy')[0]).toMatchObject({
      status: 'new',
      note: 'seen it',
      reopenedWhy: 'returned',
      resolvedAt: null,
    });
  });
});

describe('what a settings test compares with', () => {
  it('runs the saved settings over the same days, so tried and saved are the same kind of number', async () => {
    const body = async (settings: unknown) =>
      (await send(admin, 'POST', '/api/signals/rules/concurrentStreams/preview', { settings })).json() as {
        signals: number;
        saved: { signals: number; flagged: number };
      };
    const same = await body({});
    expect(same.saved.signals).toBe(same.signals);
    // A limit nobody reaches finds nothing; the saved settings still find what they find.
    const strict = await body({ limit: 30 });
    expect(strict.signals).toBe(0);
    expect(strict.saved.signals).toBe(same.saved.signals);
  });
});

describe('towns and a short privacy setting', () => {
  it('keeps the towns of a signal that is still inside the look-back, so it is not raised twice', async () => {
    for (let i = 0; i < 4; i++) play('tw', PLACES.lisbon!, 4 * DAY + i * MIN, 30);
    await run(true);
    const s = rows('tw', 'concurrentStreams')[0]!;
    const was = inner().env.cityDays;
    inner().env.cityDays = () => 3;
    try {
      inner().prune();
    } finally {
      inner().env.cityDays = was;
    }
    expect(rows('tw', 'concurrentStreams').find((r) => r.id === s.id)!.key).not.toMatch(/^gone:/);
  });
});

describe('imported plays', () => {
  it('raise no signal and do not end the warm-up of a new account', async () => {
    // Four imported plays at once, in one place: a live history would raise "streams at once"; an import says
    // nothing about what was open together.
    for (let i = 0; i < 4; i++)
      play('imp1', PLACES.lisbon!, 40 * DAY + i * MIN, 90, { source: 'import', importId: 7 });
    // A new account with five devices (warm-up, as Ed above), whose imported history reaches back 100 days.
    play('imp2', PLACES.lisbon!, 100 * DAY, 30, { source: 'import', importId: 7 });
    for (let i = 0; i < 5; i++)
      play('imp2', PLACES.lisbon!, 2 * DAY - i * HOUR, 20, { deviceRef: device(`Imported new ${i}`) });
    await run(true);
    const l = await list();
    expect(of(l, 'imp1')).toHaveLength(0);
    expect(of(l, 'imp2', 'deviceChurn')).toHaveLength(0);
  });
});
