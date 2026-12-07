// Watching > Origins: places and classes of network over invented plays, people
// and pairs, honest degradation, who may ask, and that no address ever leaves.
// Plays are written straight into the history; every place and address is invented
// (documentation ranges, made-up towns).
import { defineAdapter, originOf, ORIGIN_CLASSES } from '@wardarr/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { streamHistory } from '../src/db/schema.js';
import { MAX_GROUPS } from '../src/streams/origins.js';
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
  create: () => ({
    testConnection: async () => ({ version: '10.11.0' }),
    sessions: async () => [],
  }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: Record<string, string>;
let viewer: Record<string, string>;
let server = '';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.now();
const at = (daysAgo: number, hour = 0) => new Date(NOW - daysAgo * DAY - hour * HOUR).toISOString();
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
  network?: string | null;
  address?: string | null;
}
const PLACES: Record<string, Where> = {
  home: { geoKind: 'private', address: '192.168.1.40' }, // privacy-allow
  cgnat: { geoKind: 'cgnat', country: 'PT', address: '100.64.1.1' }, // privacy-allow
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
  porto: {
    geoKind: 'public',
    country: 'PT',
    region: 'Porto',
    city: 'Porto',
    lat: 41.15,
    lon: -8.61,
    accuracyKm: 20,
    address: 'h:AAAAAAAAAAAAAAAAAAAAAA',
  },
  berlin: {
    geoKind: 'public',
    country: 'DE',
    region: 'Berlin',
    city: 'Berlin',
    lat: 52.52,
    lon: 13.4,
    accuracyKm: 25,
    address: '198.51.100.0/24',
  },
  germany: { geoKind: 'public', country: 'DE' },
  portugal: { geoKind: 'public', country: 'PT' },
  japan: { geoKind: 'public', country: 'JP' },
  vpn: {
    geoKind: 'public',
    country: 'NL',
    city: 'Amsterdam',
    hosting: true,
    network: 'Example Hosting Ltd',
    address: '203.0.113.99',
  },
  outside: { geoKind: 'public', address: '203.0.113.50' },
  unrecorded: { geoKind: null },
};

function play(
  user: string,
  where: Where,
  startDaysAgo = 1,
  minutes = 60,
  startHour = 0,
  over: Partial<typeof streamHistory.$inferInsert> = {},
) {
  const started = NOW - startDaysAgo * DAY - startHour * HOUR;
  t.db
    .insert(streamHistory)
    .values({
      instanceId: server,
      sessionId: `s${++n}`,
      user,
      title: `Example Film ${n}`,
      mediaType: 'movie',
      startedAt: new Date(started).toISOString(),
      lastSeenAt: new Date(started + minutes * 60_000).toISOString(),
      endedAt: new Date(started + minutes * 60_000).toISOString(),
      playedMs: minutes * 60_000,
      ...where,
      ...over,
    })
    .run();
}

const call = (headers: Record<string, string>, url: string) => t.app.inject({ method: 'GET', url, headers });
interface Report {
  days: number;
  total: number;
  places: Array<{
    key: string;
    level: string;
    plays: number;
    people: number;
    lat: number | null;
    lon: number | null;
    accuracyKm: number | null;
    country: string | null;
    city: string | null;
  }>;
  morePlaces: number;
  people: Array<{ id: number; name: string }>;
  cells: Array<{ place: string; person: number | null; plays: number; minutes: number }>;
  truncated: boolean;
  pairs: Array<{
    person: number;
    a: string;
    b: string;
    apartKm: number;
    overlapMs: number;
    overlaps: number;
  }>;
  pairsTotal: number;
  pairsChecked: number;
  pairsPartial: boolean;
  hostingNetworks: Array<{ name: string | null; plays: number }>;
  cityDays: number;
  geo: { city: boolean; asn: boolean };
}
const report = async (days = 30) => (await call(admin, `/api/streams/origins?days=${days}`)).json() as Report;
const level = (r: Report, key: string) => r.places.find((p) => p.key === key);
const byLevel = (r: Report, l: string) => r.places.filter((p) => p.level === l);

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

  // Ada: at home, and in Lisbon; once Lisbon and Berlin at the same time (two devices).
  play('ada', PLACES.home!, 2);
  play('ada', PLACES.lisbon!, 3);
  play('ada', PLACES.lisbon!, 5, 60);
  play('ada', PLACES.berlin!, 5, 60, 0.5); // overlaps the Lisbon play above by 30 minutes
  // Bo: Lisbon, then Porto at the same time: a few hundred km, not far apart.
  play('bo', PLACES.lisbon!, 4, 120);
  play('bo', PLACES.porto!, 4, 120, 0);
  // Cy: only a VPN at the same time as Lisbon: no place for the VPN, so no pair.
  play('cy', PLACES.vpn!, 6, 90);
  play('cy', PLACES.lisbon!, 6, 90);
  // Di: countries only, Germany and Japan at once; and the same later for Portugal.
  play('di', PLACES.germany!, 7, 60);
  play('di', PLACES.japan!, 7, 60);
  // Ed: carrier-grade NAT, outside with no place, no record at all.
  play('ed', PLACES.cgnat!, 8);
  play('ed', PLACES.outside!, 8);
  play('ed', PLACES.unrecorded!, 8);
  // ... and one where the database knew only the country.
  play('ed', PLACES.portugal!, 8);
  // Fay: a play too old for the 30-day range, still in the 365-day one.
  play('fay', PLACES.berlin!, 100);

  const login = await t.app.inject({
    method: 'POST',
    url: '/api/users',
    headers: admin,
    payload: { username: 'viewer', password: 'viewer-password-1', role: 'user' },
  });
  expect(login.statusCode).toBeLessThan(300);
  const res2 = await t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-wardarr-request': '1' },
    payload: { username: 'viewer', password: 'viewer-password-1' },
  });
  viewer = authHeaders(res2);
});
afterAll(async () => t.close());

describe('Origins', () => {
  it('sorts plays into places and into kinds of network that are no place', async () => {
    const r = await report();
    expect(r.total).toBe(14);
    const lisbon = level(r, 'at:PT|Lisbon|Lisbon')!;
    expect(lisbon).toMatchObject({ level: 'city', plays: 4, people: 3, country: 'PT', city: 'Lisbon' });
    expect(level(r, 'home')).toMatchObject({ plays: 1, lat: null, lon: null });
    expect(level(r, 'cgnat')!.plays).toBe(1);
    // A play with no address record and a play outside with no database answer are different findings.
    expect(level(r, 'unrecorded')!.plays).toBe(1);
    expect(level(r, 'outside')!.plays).toBe(1);
    // The VPN is a class, even though the database named a country and a town for its exit.
    expect(level(r, 'hosting')).toMatchObject({ plays: 1, level: 'hosting', city: null, lat: null });
    expect(r.places.some((p) => p.country === 'NL')).toBe(false);
    expect(r.hostingNetworks).toEqual([{ name: 'Example Hosting Ltd', plays: 1 }]);
  });

  it('leaves out plays older than the range, and reads them in a longer one', async () => {
    expect((await report(30)).total).toBe(14);
    const y = await report(365);
    expect(y.total).toBe(15);
    expect(level(y, 'at:DE|Berlin|Berlin')!.plays).toBe(2);
  });

  it('draws a town at the point the database gave, rounded to 1 km, with its own accuracy', async () => {
    const r = await report();
    expect(level(r, 'at:DE|Berlin|Berlin')).toMatchObject({ lat: 52.52, lon: 13.4, accuracyKm: 25 });
    // A country is never given a point.
    const pt = level(r, 'at:PT||')!;
    expect(pt).toMatchObject({ level: 'country', lat: null, lon: null, accuracyKm: null });
  });

  it('joins plays to people and counts people per place', async () => {
    const r = await report();
    const names = Object.fromEntries(r.people.map((p) => [p.id, p.name]));
    const ada = r.people.find((p) => p.name === 'ada')!;
    const adaCells = r.cells.filter((c) => c.person === ada.id);
    expect(adaCells.map((c) => c.place).sort()).toEqual([
      'at:DE|Berlin|Berlin',
      'at:PT|Lisbon|Lisbon',
      'home',
    ]);
    expect(adaCells.find((c) => c.place === 'at:PT|Lisbon|Lisbon')).toMatchObject({ plays: 2, minutes: 120 });
    expect(Object.values(names)).toContain('bo');
  });

  it('finds a person with streams open at once in places far apart, and only those', async () => {
    const r = await report();
    const ada = r.people.find((p) => p.name === 'ada')!;
    const di = r.people.find((p) => p.name === 'di')!;
    const pairs = r.pairs.filter((p) => p.person === ada.id);
    expect(pairs).toHaveLength(1);
    expect([pairs[0]!.a, pairs[0]!.b].sort()).toEqual(['at:DE|Berlin|Berlin', 'at:PT|Lisbon|Lisbon']);
    expect(pairs[0]!.apartKm).toBeGreaterThan(2000);
    expect(pairs[0]!.overlapMs).toBe(30 * 60_000);
    // Two countries on opposite sides of the world, known only as countries: far apart whatever the town.
    expect(r.pairs.filter((p) => p.person === di.id)).toHaveLength(1);
    // Lisbon and Porto are not far apart; a VPN has no place; someone who was not at both at once is not a pair.
    expect(r.pairs.some((p) => p.person === r.people.find((x) => x.name === 'bo')!.id)).toBe(false);
    expect(r.pairs.some((p) => p.person === r.people.find((x) => x.name === 'cy')!.id)).toBe(false);
    expect(r.pairsTotal).toBe(2);
  });

  it('says how many people it could check, so "no pairs" is never claimed for nobody', async () => {
    const r = await report();
    // Ada (home is no place: Lisbon and Berlin), bo (Lisbon, Porto), di (Germany, Japan); cy has one place besides the VPN.
    expect(r.pairsChecked).toBe(3);
    // Nothing was cut, so "none" would mean none.
    expect(r.pairsPartial).toBe(false);
  });

  it('does not count a stream that was left paused as open for as long as it stayed open', async () => {
    // Open for ten hours in Berlin, played for ten minutes; at the same time a play in Lisbon.
    play('zed', PLACES.berlin!, 7, 600, 0, { playedMs: 10 * 60_000, endedAt: at(7, -10) });
    play('zed', PLACES.lisbon!, 7, 60, -1);
    let r = await report();
    const zed = r.people.find((x) => x.name === 'zed')!;
    expect(r.pairs.some((x) => x.person === zed.id)).toBe(false);
    // Played for two hours, it was open in Berlin while the Lisbon stream ran.
    t.db.run(sql`delete from stream_history where user = 'zed'`);
    play('zed', PLACES.berlin!, 7, 600, 0, { playedMs: 2 * 3_600_000, endedAt: at(7, -10) });
    play('zed', PLACES.lisbon!, 7, 60, -1);
    r = await report();
    expect(r.pairs.some((x) => x.person === zed.id)).toBe(true);
    t.db.run(sql`delete from stream_history where user = 'zed'`);
    r = await report();
    expect(r.pairs.some((x) => x.person === zed.id)).toBe(false);
  });

  it('keeps its answer for a minute, and drops it when a play is added', async () => {
    const before = await report();
    const again = await report();
    expect(again).toEqual(before);
    play('memo', PLACES.berlin!, 1);
    const after = await report();
    expect(after.total).toBe(before.total + 1);
    // A change to a play that was already there (it was played further) shows at once as well.
    const minutes = (r: Report) =>
      r.cells.filter((c) => c.place === 'at:DE|Berlin|Berlin').reduce((n, c) => n + c.minutes, 0);
    t.db.run(sql`update stream_history set played_ms = played_ms + 600000 where user = 'memo'`);
    expect(minutes(await report())).toBe(minutes(after) + 10);
    // So does the purge of towns: the place columns go, the play stays.
    t.db.run(
      sql`update stream_history set city = null, region = null, lat = null, lon = null where user = 'memo'`,
    );
    expect((await report()).places.find((p) => p.key === 'at:DE|Berlin|Berlin')!.plays).toBe(
      after.places.find((p) => p.key === 'at:DE|Berlin|Berlin')!.plays - 1,
    );
    t.db.run(sql`delete from stream_history where user = 'memo'`);
  });

  it('tells what the settings keep and which databases it has', async () => {
    const r = await report();
    expect(r).toMatchObject({ cityDays: 90, geo: { city: false, asn: false } });
  });

  it('never returns an address, in any form it is stored', async () => {
    const body = (await call(admin, '/api/streams/origins?days=365')).body;
    for (const a of ['203.0.113', '198.51.100', '192.168.1', '100.64', 'AAAAAAAAAAAAAAAAAAAAAA', 'h:'])
      expect(body).not.toContain(a);
    const here = (
      await call(
        admin,
        `/api/streams/origins/plays?days=365&place=${encodeURIComponent('at:PT|Lisbon|Lisbon')}`,
      )
    ).body;
    for (const a of ['203.0.113', '"address"']) expect(here).not.toContain(a);
  });

  it('answers a normal user and nobody with 403 and 401', async () => {
    for (const url of ['/api/streams/origins', '/api/streams/origins/plays?place=home']) {
      expect((await call(viewer, url)).statusCode, url).toBe(403);
      expect((await t.app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
  });

  it('refuses ranges the page does not offer', async () => {
    for (const d of ['0', '13', '-7', '1000', 'x', '7.5'])
      expect((await call(admin, `/api/streams/origins?days=${d}`)).statusCode, d).toBe(400);
    expect((await call(admin, '/api/streams/origins')).statusCode).toBe(200);
  });
});

describe('plays from one place', () => {
  const here = async (place: string, extra = '') =>
    call(admin, `/api/streams/origins/plays?days=365&place=${encodeURIComponent(place)}${extra}`);

  it('lists the latest plays of a place, newest first, with the person and the network name', async () => {
    const res = await here('at:PT|Lisbon|Lisbon');
    expect(res.statusCode).toBe(200);
    const { plays } = res.json() as { plays: Array<{ startedAt: string; person: { name: string } | null }> };
    expect(plays).toHaveLength(4);
    expect(plays.map((p) => p.startedAt)).toEqual([...plays.map((p) => p.startedAt)].sort().reverse());
    expect(new Set(plays.map((p) => p.person?.name))).toEqual(new Set(['ada', 'bo', 'cy']));
    const vpn = (await here('hosting')).json() as { plays: Array<{ network: string }> };
    expect(vpn.plays[0]!.network).toBe('Example Hosting Ltd');
  });

  it('filters to one person, and bounds the number of rows', async () => {
    const people = (await report(365)).people;
    const bo = people.find((p) => p.name === 'bo')!;
    const one = (await here('at:PT|Lisbon|Lisbon', `&person=${bo.id}`)).json() as { plays: unknown[] };
    expect(one.plays).toHaveLength(1);
    expect(
      ((await here('at:PT|Lisbon|Lisbon', '&limit=2')).json() as { plays: unknown[] }).plays,
    ).toHaveLength(2);
    expect((await here('at:PT|Lisbon|Lisbon', '&limit=26')).statusCode).toBe(400);
  });

  it('agrees with the report for every place and class: one play, one home', async () => {
    const r = await report(365);
    for (const p of r.places) {
      const got = (await here(p.key, '&limit=25')).json() as { plays: unknown[] };
      expect(got.plays.length, p.key).toBe(Math.min(25, p.plays));
    }
    // And every kind of play is found where originOf puts it.
    for (const [name, where] of Object.entries(PLACES)) {
      const key = originOf({
        geoKind: where.geoKind ?? null,
        hosting: where.hosting ?? null,
        country: where.country ?? null,
        region: where.region ?? null,
        city: where.city ?? null,
        lat: where.lat ?? null,
        lon: where.lon ?? null,
        accuracyKm: where.accuracyKm ?? null,
      }).key;
      expect(
        r.places.some((p) => p.key === key),
        name,
      ).toBe(true);
    }
    expect(ORIGIN_CLASSES.every((c) => r.places.some((p) => p.key === c))).toBe(true);
  });

  it('refuses a key that Wardarr did not write, whatever it looks like', async () => {
    for (const bad of [
      '',
      'Lisbon',
      'at:pt||',
      'at:PT|%27%3B drop table stream_history;--|',
      'at:PT|a|b|c',
      'at:%00||',
      'HOME',
    ]) {
      const res = await call(admin, `/api/streams/origins/plays?days=30&place=${encodeURIComponent(bad)}`);
      expect(res.statusCode, bad).toBe(400);
    }
    // The history is still there.
    expect((await report()).total).toBe(14);
  });

  it('treats a name with a quote or a separator as the name it is, not as part of a query', async () => {
    t.db
      .insert(streamHistory)
      .values({
        instanceId: server,
        sessionId: 'quote',
        user: 'ada',
        title: 'Example',
        mediaType: 'movie',
        startedAt: at(1),
        lastSeenAt: at(1),
        geoKind: 'public',
        country: 'IE',
        region: "Co. O'Neil",
        city: 'A|B"; --',
      })
      .run();
    const r = await report();
    const odd = r.places.find((p) => p.country === 'IE')!;
    expect(odd.plays).toBe(1);
    const res = await here(odd.key);
    expect((res.json() as { plays: unknown[] }).plays).toHaveLength(1);
    t.db.run(sql`delete from stream_history where session_id = 'quote'`);
  });
});

describe('what comes of old plays and other settings', () => {
  it('keeps country-only plays as countries, and does not mix them with towns', async () => {
    const r = await report(365);
    expect(level(r, 'at:PT||')!.level).toBe('country');
    expect(level(r, 'at:PT|Lisbon|Lisbon')!.level).toBe('city');
    expect(byLevel(r, 'country').length).toBeGreaterThanOrEqual(3);
  });

  it('cuts the groups it reads, and says so', async () => {
    t.db.transaction((tx) => {
      for (let i = 0; i < MAX_GROUPS + 20; i++)
        tx.insert(streamHistory)
          .values({
            instanceId: server,
            sessionId: `bulk${i}`,
            user: 'bulk',
            title: 'Example',
            mediaType: 'movie',
            startedAt: at(2),
            lastSeenAt: at(2),
            geoKind: 'public',
            country: 'DE',
            region: 'R',
            city: `Town ${i}`,
            lat: 50.1,
            lon: 8.6,
            accuracyKm: 10,
          })
          .run();
    });
    const r = await report();
    expect(r.truncated).toBe(true);
    // Groups were cut, so a pair may be among those left out: the answer must not say "none" without saying so.
    expect(r.pairsPartial).toBe(true);
    expect(r.places.length).toBeLessThanOrEqual(150);
    expect(r.morePlaces).toBeGreaterThan(0);
    expect(r.cells.length).toBeLessThanOrEqual(MAX_GROUPS);
    t.db.run(sql`delete from stream_history where user = 'bulk'`);
  });
});
