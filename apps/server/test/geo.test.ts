// Locations from local databases, and what Wardarr keeps of addresses.
// Every database here is written by the test, with invented data in the
// documentation ranges only.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveAddressKey, geoFields, PrivacyService, protectAddress } from '../src/geo/privacy.js';
import { dbipUrl, GeoService, type GeoDownloadOptions } from '../src/geo/service.js';
import { authHeaders, createTestApp, setupAdmin } from './helpers.js';
import { writeMmdb } from './mmdb.js';

const NOW = new Date('2026-06-30T12:00:00Z');
const epoch = (daysAgo: number) => Math.floor(NOW.getTime() / 1000) - daysAgo * 86_400;

const cityDb = (daysAgo = 20, type = 'GeoLite2-City') =>
  writeMmdb({
    type,
    buildEpoch: epoch(daysAgo),
    records: [
      [
        '203.0.113.0/26',
        {
          city: { names: { en: 'Example City' } },
          subdivisions: [{ names: { en: 'Example Region' } }],
          country: { iso_code: 'DE' },
          location: { latitude: 52.123456, longitude: 13.987654, accuracy_radius: 20 },
        },
      ],
      // The database only knows the country.
      [
        '203.0.113.64/26',
        { country: { iso_code: 'NL' }, location: { latitude: 52.5, longitude: 5.75, accuracy_radius: 1000 } },
      ],
      // A town, but only sure of it within 500 km.
      [
        '203.0.113.128/26',
        {
          city: { names: { en: 'Example Guess' } },
          subdivisions: [{ names: { en: 'Example Province' } }],
          country: { iso_code: 'FR' },
          location: { latitude: 45.5, longitude: 2.5, accuracy_radius: 500 },
        },
      ],
      // Only where the block is registered: no country for the player.
      [
        '2001:db8:3::/48',
        {
          registered_country: { iso_code: 'SE' },
          location: { latitude: 59.5, longitude: 18.5, accuracy_radius: 100 },
        },
      ],
      // A town without an accuracy radius, as in the DB-IP Lite files.
      [
        '2001:db8:4::/48',
        {
          city: { names: { en: 'Example Village' } },
          subdivisions: [{ names: { en: 'Example Valley' } }],
          country: { iso_code: 'AT' },
          location: { latitude: 47.25, longitude: 11.5 },
        },
      ],
      // Fields of the wrong type.
      [
        '2001:db8:5::/48',
        { city: { names: { en: 42 } }, country: { iso_code: 'de' }, location: { accuracy_radius: 10 } },
      ],
      [
        '2001:db8:1::/48',
        {
          city: { names: { en: 'Example Harbor' } },
          country: { iso_code: 'DK' },
          location: { latitude: 55.5, longitude: 10.5, accuracy_radius: 50 },
        },
      ],
    ],
  });

const asnDb = () =>
  writeMmdb({
    type: 'GeoLite2-ASN',
    buildEpoch: epoch(5),
    records: [
      [
        '198.51.100.0/25',
        { autonomous_system_number: 16509, autonomous_system_organization: 'Example Listed Network' },
      ],
      [
        '198.51.100.128/25',
        { autonomous_system_number: 64500, autonomous_system_organization: 'Example Cloud Servers' },
      ],
      [
        '203.0.113.0/24',
        { autonomous_system_number: 64501, autonomous_system_organization: 'Example Telecom' },
      ],
    ],
  });

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'wardarr-geo-'));
  writeFileSync(path.join(dir, 'city.mmdb'), cityDb());
  writeFileSync(path.join(dir, 'asn.mmdb'), asnDb());
  writeFileSync(path.join(dir, 'old-city.mmdb'), cityDb(90));
  writeFileSync(path.join(dir, 'junk.mmdb'), Buffer.from('not a database'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const service = async (over: { cityPath?: string; asnPath?: string; dir?: string } = {}) => {
  const geo = new GeoService(
    {
      dir: path.join(dir, 'uploads'),
      cityPath: path.join(dir, 'city.mmdb'),
      asnPath: path.join(dir, 'asn.mmdb'),
      ...over,
    },
    () => NOW,
  );
  await geo.load();
  return geo;
};

describe('GeoService lookup', () => {
  it('finds a town with its accuracy and its network', async () => {
    const r = (await service()).lookup('203.0.113.7');
    expect(r).toMatchObject({
      // Honest about the address itself, even with a place found.
      kind: 'reserved',
      reason: 'documentation',
      precision: 'city',
      countryCode: 'DE',
      region: 'Example Region',
      city: 'Example City',
      accuracyKm: 20,
      asn: 64501,
      org: 'Example Telecom',
      hosting: false,
    });
  });

  it('reads IPv6 and IPv4-mapped forms', async () => {
    const geo = await service();
    expect(geo.lookup('[2001:db8:1::5]:8920')).toMatchObject({ city: 'Example Harbor', countryCode: 'DK' });
    expect(geo.lookup('::ffff:203.0.113.7')).toMatchObject({ address: '203.0.113.7', city: 'Example City' });
    expect(geo.lookup('2001:db8:2::1')).toMatchObject({ precision: 'none', countryCode: null });
  });

  it('never names a town the database does not know or says it is not sure of', async () => {
    const geo = await service();
    expect(geo.lookup('203.0.113.70')).toMatchObject({
      precision: 'country',
      countryCode: 'NL',
      region: null,
      city: null,
      accuracyKm: 1000,
    });
    // Too coarse: neither town nor region nor point.
    expect(geo.lookup('203.0.113.130')).toMatchObject({
      precision: 'country',
      countryCode: 'FR',
      region: null,
      city: null,
      lat: null,
      accuracyKm: 500,
    });
  });

  it('names the town of a database that gives no radius, as approximate', async () => {
    // As in the DB-IP Lite files: the town and point, with no accuracy of their own.
    expect((await service()).lookup('2001:db8:4::1')).toMatchObject({
      precision: 'city',
      countryCode: 'AT',
      region: 'Example Valley',
      city: 'Example Village',
      lat: 47.25,
      lon: 11.5,
      accuracyKm: null,
    });
  });

  it('never takes the country a block is registered in for where the player is', async () => {
    const geo = await service();
    expect(geo.lookup('2001:db8:3::1')).toMatchObject({ precision: 'none', countryCode: null, lat: null });
  });

  it('keeps nothing of the wrong type', async () => {
    const geo = await service();
    expect(geo.lookup('2001:db8:5::1')).toMatchObject({ precision: 'none', countryCode: null, city: null });
  });

  it('names hosting networks, by list and by name', async () => {
    const geo = await service();
    expect(geo.lookup('198.51.100.10')).toMatchObject({
      hosting: true,
      hostingBy: 'list',
      precision: 'none',
    });
    expect(geo.lookup('198.51.100.200')).toMatchObject({
      hosting: true,
      hostingBy: 'name',
      org: 'Example Cloud Servers',
    });
  });

  it('does not look up private, carrier-grade NAT or broken addresses', async () => {
    const geo = await service();
    expect(geo.lookup('192.168.1.5')).toMatchObject({ kind: 'private', precision: 'none', asn: null }); // privacy-allow
    expect(geo.lookup('100.64.1.1')).toMatchObject({ kind: 'cgnat', reason: 'cgnat', precision: 'none' }); // privacy-allow
    expect(geo.lookup('fe80::1%eth0')).toMatchObject({ kind: 'private', reason: 'linkLocal' });
    expect(geo.lookup('no address')).toMatchObject({ kind: 'unknown', reason: 'invalid', address: null });
    expect(geo.lookup(undefined)).toMatchObject({ kind: 'unknown' });
  });

  it('keeps a bounded cache', async () => {
    const geo = await service();
    for (let i = 0; i < 2100; i++) geo.lookup(`2001:db8:1::${i.toString(16)}`);
    expect((geo as unknown as { cache: Map<string, unknown> }).cache.size).toBeLessThanOrEqual(2000);
  });
});

describe('GeoService databases', () => {
  it('reports type, build date and age', async () => {
    const { databases, staleDays } = (await service()).status();
    expect(staleDays).toBe(60);
    expect(databases).toEqual([
      expect.objectContaining({
        kind: 'city',
        source: 'env',
        type: 'GeoLite2-City',
        ageDays: 20,
        stale: false,
      }),
      expect.objectContaining({ kind: 'asn', source: 'env', type: 'GeoLite2-ASN', ageDays: 5, stale: false }),
    ]);
  });

  it('calls an old database out of date', async () => {
    const city = (await service({ cityPath: path.join(dir, 'old-city.mmdb') })).status().databases[0]!;
    expect(city).toMatchObject({ ageDays: 90, stale: true });
  });

  it('clears what an upload cut short left behind when it starts', async () => {
    const d = path.join(dir, 'sweep');
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, '.upload-left'), 'half a file');
    await service({ dir: d });
    expect(existsSync(path.join(d, '.upload-left'))).toBe(false);
  });

  it('keeps the old database when an upload turns out to be broken', async () => {
    const geo = await service({ dir: path.join(dir, 'keep'), cityPath: undefined, asnPath: undefined });
    await geo.upload(Readable.from([cityDb()]));
    // Its metadata says city, so the old one is let go first; the rest is missing.
    const whole = cityDb(30);
    const cut = whole.subarray(whole.lastIndexOf(Buffer.from('\xAB\xCD\xEFMaxMind.com', 'latin1')));
    await expect(geo.upload(Readable.from([cut]))).rejects.toMatchObject({ status: 400 });
    expect(geo.lookup('203.0.113.7')).toMatchObject({ city: 'Example City' });
    expect(geo.status().databases[0]).toMatchObject({ ageDays: 20, error: null });
  });

  it('degrades when a database is missing, broken or the wrong kind', async () => {
    const none = await service({ cityPath: undefined, asnPath: undefined });
    expect(none.status().databases.map((d) => d.source)).toEqual([null, null]);
    expect(none.lookup('203.0.113.7')).toMatchObject({ precision: 'none', asn: null, kind: 'reserved' });

    const broken = await service({
      cityPath: path.join(dir, 'junk.mmdb'),
      asnPath: path.join(dir, 'city.mmdb'),
    });
    const [city, asn] = broken.status().databases;
    expect(city).toMatchObject({ source: 'env', error: 'unreadable', type: null });
    expect(asn).toMatchObject({ source: 'env', error: 'wrongKind', type: null });
    expect(broken.lookup('203.0.113.7').precision).toBe('none');
    expect((await service({ cityPath: path.join(dir, 'missing.mmdb') })).status().databases[0]!.error).toBe(
      'unreadable',
    );
  });
});

describe('the automatic download', () => {
  // The DB-IP files as the download serves them: gzip, one per month.
  const dbipCity = (month: string) =>
    writeMmdb({
      type: 'DBIP-City-Lite',
      buildEpoch: Math.floor(Date.parse(`${month}-01T00:00:00Z`) / 1000),
      records: [
        [
          '203.0.113.0/24',
          {
            city: { names: { en: `Town ${month}` } },
            subdivisions: [{ names: { en: 'Example State' } }],
            country: { iso_code: 'DE' },
            location: { latitude: 50.5, longitude: 8.25 },
          },
        ],
      ],
    });
  const dbipAsn = (month: string) =>
    writeMmdb({
      type: 'DBIP-ASN-Lite (compat=GeoLite2-ASN)',
      buildEpoch: Math.floor(Date.parse(`${month}-01T00:00:00Z`) / 1000),
      records: [
        [
          '203.0.113.0/24',
          { autonomous_system_number: 64501, autonomous_system_organization: 'Example Telecom' },
        ],
      ],
    });

  /** A download server with the given months; records what was asked. */
  const server = (months: string[], over: Partial<Record<string, () => Response>> = {}) => {
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      asked.push(url);
      if (over[url]) return over[url]();
      for (const m of months) {
        if (url === dbipUrl('city', m)) return new Response(gzipSync(dbipCity(m)));
        if (url === dbipUrl('asn', m)) return new Response(gzipSync(dbipAsn(m)));
      }
      return new Response('not here', { status: 404 });
    }) as typeof globalThis.fetch;
    return { fetch, asked };
  };

  const downloader = async (
    d: string,
    download: GeoDownloadOptions,
    now: () => Date,
    extra: { cityPath?: string } = {},
  ) => {
    const geo = new GeoService({ dir: d, download, ...extra }, now);
    await geo.load();
    return geo;
  };

  it('fetches both files on the first start and finds towns with them', async () => {
    const d = path.join(dir, 'dl-first');
    const { fetch, asked } = server(['2026-06']);
    const geo = await downloader(d, { fetch }, () => NOW);
    expect(geo.status().databases.map((x) => x.source)).toEqual([null, null]);
    await geo.refresh();
    expect(asked).toEqual([dbipUrl('asn', '2026-06'), dbipUrl('city', '2026-06')]);
    expect(geo.lookup('203.0.113.9')).toMatchObject({
      precision: 'city',
      city: 'Town 2026-06',
      lat: 50.5,
      accuracyKm: null,
      asn: 64501,
    });
    const status = geo.status();
    expect(status.databases).toEqual([
      expect.objectContaining({ kind: 'city', source: 'download', type: 'DBIP-City-Lite', error: null }),
      expect.objectContaining({ kind: 'asn', source: 'download', error: null }),
    ]);
    expect(status.download).toMatchObject({ enabled: true, running: false, error: null });
    // Kept on disk: a restart reads it and asks nothing.
    const again = await downloader(d, { fetch }, () => NOW);
    await again.refresh();
    expect(asked).toHaveLength(2);
    expect(again.lookup('203.0.113.9').city).toBe('Town 2026-06');
  });

  it("takes last month's file while the new month is not out, then the new one once it is", async () => {
    const d = path.join(dir, 'dl-month');
    const early = server(['2026-05']);
    let now = new Date('2026-06-01T08:00:00Z');
    const geo = await downloader(d, { fetch: early.fetch }, () => now);
    await geo.refresh();
    expect(geo.lookup('203.0.113.9').city).toBe('Town 2026-05');
    expect(geo.status().download.error).toBeNull();
    // Asked again only after a day.
    now = new Date('2026-06-01T20:00:00Z');
    await geo.refresh();
    expect(early.asked.filter((u) => u.endsWith('2026-06.mmdb.gz'))).toHaveLength(2);
    const later = server(['2026-05', '2026-06']);
    const geo2 = await downloader(d, { fetch: later.fetch }, () => new Date('2026-06-02T09:00:00Z'));
    await geo2.refresh();
    expect(later.asked).toEqual([dbipUrl('asn', '2026-06'), dbipUrl('city', '2026-06')]);
    expect(geo2.lookup('203.0.113.9').city).toBe('Town 2026-06');
  });

  it('keeps the file in place when a download fails, and says why', async () => {
    const d = path.join(dir, 'dl-fail');
    const ok = server(['2026-05']);
    const geo = await downloader(d, { fetch: ok.fetch }, () => new Date('2026-05-20T00:00:00Z'));
    await geo.refresh();
    const broken = server([], {
      [dbipUrl('asn', '2026-06')]: () => new Response(gzipSync(Buffer.from('not a database'))),
      [dbipUrl('city', '2026-06')]: () => new Response(Buffer.from('not gzip at all')),
    });
    const geo2 = await downloader(d, { fetch: broken.fetch }, () => NOW);
    await geo2.refresh();
    expect(geo2.lookup('203.0.113.9')).toMatchObject({ city: 'Town 2026-05', asn: 64501 });
    expect(geo2.status().download.error).toBe('notADatabase');
    expect(readFileSync(path.join(d, 'download.json'), 'utf8')).toContain('2026-05');

    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof globalThis.fetch;
    const empty = await downloader(path.join(dir, 'dl-offline'), { fetch: offline }, () => NOW);
    await empty.refresh();
    expect(empty.status().download).toMatchObject({ error: 'network', running: false });
    expect(empty.lookup('203.0.113.9').precision).toBe('none');
  });

  it('never downloads when turned off, by the setting or the environment, or for a slot the admin filled', async () => {
    const { fetch, asked } = server(['2026-06']);
    const off = await downloader(path.join(dir, 'dl-off'), { fetch }, () => NOW);
    off.downloadSetting = () => false;
    await off.refresh(true);
    const env = await downloader(path.join(dir, 'dl-env'), { fetch, forcedOff: true }, () => NOW);
    await env.refresh(true);
    expect(asked).toEqual([]);
    expect(env.status().download).toMatchObject({ enabled: false, forcedOff: true });
    // The environment's town file stays; only the network file is fetched.
    const mixed = await downloader(path.join(dir, 'dl-mixed'), { fetch }, () => NOW, {
      cityPath: path.join(dir, 'city.mmdb'),
    });
    await mixed.refresh(true);
    expect(asked).toEqual([dbipUrl('asn', '2026-06')]);
    expect(mixed.status().databases.map((x) => x.source)).toEqual(['env', 'download']);
  });

  it('lets an upload win over the download, and the download come back when it is removed', async () => {
    const d = path.join(dir, 'dl-upload');
    const { fetch } = server(['2026-06']);
    const geo = await downloader(d, { fetch }, () => NOW);
    await geo.refresh();
    await geo.upload(Readable.from([cityDb()]));
    expect(geo.status().databases[0]).toMatchObject({ source: 'upload', type: 'GeoLite2-City' });
    expect(geo.lookup('203.0.113.7').city).toBe('Example City');
    await geo.remove('city');
    expect(geo.status().databases[0]).toMatchObject({ source: 'download', type: 'DBIP-City-Lite' });
    // A downloaded file is removed only while downloads are off.
    await expect(geo.remove('city')).rejects.toMatchObject({ status: 409 });
    geo.downloadSetting = () => false;
    await geo.remove('city');
    expect(geo.status().databases[0]).toMatchObject({ source: null });
  });
});

describe('protectAddress', () => {
  const key = deriveAddressKey(Buffer.alloc(32, 1));

  it('stores the address, its network or a fingerprint', () => {
    expect(protectAddress('[::ffff:203.0.113.7]:51000', { addressMode: 'full' }, key)).toBe('203.0.113.7');
    expect(protectAddress('203.0.113.7', { addressMode: 'truncated' }, key)).toBe('203.0.113.0/24');
    expect(protectAddress('2001:db8:aa:bb::1', { addressMode: 'truncated' }, key)).toBe('2001:db8:aa::/48');
    const hash = protectAddress('203.0.113.7', { addressMode: 'hashed' }, key)!;
    expect(hash).toMatch(/^h:[A-Za-z0-9_-]{22}$/);
    expect(hash).not.toContain('203');
  });

  it('matches the same address in any form, and only with the same key', () => {
    const hashed = { addressMode: 'hashed' } as const;
    const a = protectAddress('203.0.113.7', hashed, key);
    expect(protectAddress('::ffff:cb00:7107', hashed, key)).toBe(a);
    expect(protectAddress('203.0.113.8', hashed, key)).not.toBe(a);
    expect(protectAddress('203.0.113.7', hashed, deriveAddressKey(Buffer.alloc(32, 2)))).not.toBe(a);
    expect(protectAddress('2001:DB8::1', hashed, key)).toBe(protectAddress('2001:db8:0::1', hashed, key));
  });

  it('never stores a broken network, whatever the address', () => {
    const odd = ['::1', '[::1]:80', '::1:8096', '::ffff:0:1.2.3.4', '0:0:1::5', '::2', 'fe80::1%eth0']; // privacy-allow
    for (const ip of odd)
      for (const mode of ['full', 'truncated', 'hashed', 'none'] as const)
        expect(String(protectAddress(ip, { addressMode: mode }, key)), `${mode} ${ip}`).not.toContain(
          'undefined',
        );
    expect(protectAddress('::1', { addressMode: 'truncated' }, key)).toBe('::/48');
  });

  it('stores nothing for text that is no address, or when the setting says none', () => {
    expect(protectAddress('203.0.113.7', { addressMode: 'none' }, key)).toBeNull();
    for (const mode of ['full', 'truncated', 'hashed', 'none'] as const) {
      expect(protectAddress('player.example.test', { addressMode: mode }, key)).toBeNull();
      expect(protectAddress(undefined, { addressMode: mode }, key)).toBeNull();
    }
  });

  it('keeps compact place fields, rounded to what the database can know', async () => {
    expect(geoFields((await service()).lookup('203.0.113.7'))).toEqual({
      geoKind: 'reserved',
      country: 'DE',
      region: 'Example Region',
      city: 'Example City',
      lat: 52.12,
      lon: 13.99,
      accuracyKm: 20,
      asn: 64501,
      org: 'Example Telecom',
      hosting: false,
    });
  });
});

describe('privacy routes', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: Record<string, string>;
  let user: Record<string, string>;
  const octet = (h: Record<string, string>) => ({ ...h, 'content-type': 'application/octet-stream' });

  beforeAll(async () => {
    t = await createTestApp();
    admin = await setupAdmin(t);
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
    user = authHeaders(login);
  });
  afterAll(async () => t.close());

  it('keeps everything from normal users', async () => {
    const calls = [
      { method: 'GET', url: '/api/privacy' },
      {
        method: 'PUT',
        url: '/api/privacy/settings',
        payload: { addressMode: 'full', addressDays: 1, cityDays: 1 },
      },
      {
        method: 'POST',
        url: '/api/privacy/impact',
        payload: { addressMode: 'full', addressDays: 1, cityDays: 1 },
      },
      { method: 'POST', url: '/api/geo/lookup', payload: { address: '203.0.113.7' } },
      { method: 'DELETE', url: '/api/geo/databases/city' },
      { method: 'PUT', url: '/api/geo/download', payload: { enabled: false } },
      { method: 'POST', url: '/api/geo/download/run' },
    ] as const;
    for (const c of calls) {
      const res = await t.app.inject({ ...c, headers: user });
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(403);
    }
    const upload = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: octet(user),
      payload: cityDb(),
    });
    expect(upload.statusCode).toBe(403);
  });

  it('shows the defaults and saves new settings', async () => {
    const view = (await t.app.inject({ url: '/api/privacy', headers: admin })).json();
    expect(view.settings).toEqual({ addressMode: 'hashed', addressDays: 90, cityDays: 90 });
    expect(view.historyDays).toBe(365);
    expect(view.geo.databases.map((d: { source: unknown }) => d.source)).toEqual([null, null]);

    const saved = await t.app.inject({
      method: 'PUT',
      url: '/api/privacy/settings',
      headers: admin,
      payload: { addressMode: 'truncated', addressDays: 14, cityDays: 30 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().settings).toEqual({ addressMode: 'truncated', addressDays: 14, cityDays: 30 });
    expect(t.privacy.protect('203.0.113.7')).toBe('203.0.113.0/24');
  });

  it('turns the automatic download off and on, and keeps that apart from the other settings', async () => {
    const off = await t.app.inject({
      method: 'PUT',
      url: '/api/geo/download',
      headers: admin,
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().geo.download).toMatchObject({ setting: false, enabled: false });
    expect(t.privacy.downloadDatabases()).toBe(false);
    // Saving the other settings leaves it as it is.
    await t.app.inject({
      method: 'PUT',
      url: '/api/privacy/settings',
      headers: admin,
      payload: { addressMode: 'truncated', addressDays: 14, cityDays: 30 },
    });
    const fresh = new PrivacyService(t.db, randomBytes(32));
    expect(fresh.downloadDatabases()).toBe(false);
    expect(fresh.settings()).toMatchObject({ addressMode: 'truncated' });
    const on = await t.app.inject({
      method: 'PUT',
      url: '/api/geo/download',
      headers: admin,
      payload: { enabled: true },
    });
    expect(on.json().geo.download).toMatchObject({ setting: true });
    const bad = await t.app.inject({ method: 'PUT', url: '/api/geo/download', headers: admin, payload: {} });
    expect(bad.statusCode).toBe(400);
  });

  it('refuses settings out of range', async () => {
    for (const payload of [
      { addressMode: 'plain', addressDays: 14, cityDays: 30 },
      { addressMode: 'full', addressDays: 0, cityDays: 30 },
      { addressMode: 'full', addressDays: 14, cityDays: 366 },
      { addressMode: 'full', addressDays: 14, cityDays: 30, extra: true },
    ]) {
      const res = await t.app.inject({
        method: 'PUT',
        url: '/api/privacy/settings',
        headers: admin,
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it('takes an uploaded database, tells its kind and removes it again', async () => {
    const up = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: octet(admin),
      payload: cityDb(),
    });
    expect(up.statusCode).toBe(201);
    expect(up.json().geo.databases[0]).toMatchObject({
      kind: 'city',
      source: 'upload',
      type: 'GeoLite2-City',
    });

    const asn = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: octet(admin),
      payload: asnDb(),
    });
    expect(asn.json().geo.databases[1]).toMatchObject({ kind: 'asn', source: 'upload' });

    const found = await t.app.inject({
      method: 'POST',
      url: '/api/geo/lookup',
      headers: admin,
      payload: { address: '203.0.113.7' },
    });
    expect(found.json()).toMatchObject({ city: 'Example City', org: 'Example Telecom' });

    const gone = await t.app.inject({ method: 'DELETE', url: '/api/geo/databases/city', headers: admin });
    expect(gone.json().geo.databases[0]).toMatchObject({ source: null });
    const after = await t.app.inject({
      method: 'POST',
      url: '/api/geo/lookup',
      headers: admin,
      payload: { address: '203.0.113.7' },
    });
    expect(after.json()).toMatchObject({ precision: 'none', org: 'Example Telecom' });
    expect(
      (await t.app.inject({ method: 'DELETE', url: '/api/geo/databases/other', headers: admin })).statusCode,
    ).toBe(400);
  });

  it('refuses files that are no location database', async () => {
    const junk = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: octet(admin),
      payload: Buffer.from('definitely not an mmdb file'),
    });
    expect(junk.statusCode).toBe(400);
    expect(junk.json().error).toBe('notADatabase');

    const other = writeMmdb({ type: 'GeoIP2-Anonymous-IP', buildEpoch: epoch(1), records: [] });
    const wrong = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: octet(admin),
      payload: other,
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('unknownDatabase');

    const json = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: admin,
      payload: {},
    });
    expect(json.statusCode).toBe(400);

    const huge = await t.app.inject({
      method: 'POST',
      url: '/api/geo/databases',
      headers: { ...octet(admin), 'content-length': String(300 * 1024 * 1024) },
      payload: Buffer.alloc(10),
    });
    expect(huge.statusCode).toBe(413);
  });

  it('answers a lookup without a database, and refuses long input', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/geo/lookup',
      headers: admin,
      payload: { address: '100.64.0.1' }, // privacy-allow
    });
    expect(res.json()).toMatchObject({ kind: 'cgnat', precision: 'none' });
    const long = await t.app.inject({
      method: 'POST',
      url: '/api/geo/lookup',
      headers: admin,
      payload: { address: 'x'.repeat(101) },
    });
    expect(long.statusCode).toBe(400);
  });
});

describe('a database set in the environment', () => {
  it('cannot be replaced or removed from the interface', async () => {
    const t = await createTestApp({
      geo: { dir: path.join(dir, 'env-uploads'), cityPath: path.join(dir, 'city.mmdb') },
    });
    try {
      const admin = await setupAdmin(t);
      const up = await t.app.inject({
        method: 'POST',
        url: '/api/geo/databases',
        headers: { ...admin, 'content-type': 'application/octet-stream' },
        payload: cityDb(),
      });
      expect(up.statusCode).toBe(409);
      const del = await t.app.inject({ method: 'DELETE', url: '/api/geo/databases/city', headers: admin });
      expect(del.statusCode).toBe(409);
      // The other slot still takes an upload.
      const asn = await t.app.inject({
        method: 'POST',
        url: '/api/geo/databases',
        headers: { ...admin, 'content-type': 'application/octet-stream' },
        payload: asnDb(),
      });
      expect(asn.statusCode).toBe(201);
    } finally {
      await t.close();
    }
  });
});

describe('what the recorder keeps of a player', () => {
  type T = Awaited<ReturnType<typeof createTestApp>>;
  const play = (address: string, id = 's1') => ({
    id,
    user: 'Example Viewer',
    title: `Example Film ${id}`,
    mediaType: 'movie' as const,
    state: 'playing' as const,
    progress: 0.1,
    durationMs: 6_000_000,
    positionMs: 600_000,
    transcoding: false,
    address,
  });
  const rows = (t: T) =>
    t.db.all(sql`select * from stream_history order by id`) as Array<Record<string, unknown>>;
  const age = (t: T, days: number) =>
    t.db.run(
      sql`update stream_history set started_at = ${new Date(Date.now() - days * 86_400_000).toISOString()}`,
    );
  const app = () =>
    createTestApp({
      geo: {
        dir: path.join(dir, 'recorder-uploads'),
        cityPath: path.join(dir, 'city.mmdb'),
        asnPath: path.join(dir, 'asn.mmdb'),
      },
    });

  it('stores the place with the protected address, then forgets address and town after their days', async () => {
    const t = await app();
    try {
      t.privacy.save({ addressMode: 'hashed', addressDays: 30, cityDays: 60 });
      t.history.record('i1', [play('[::ffff:203.0.113.7]:51000')]);
      const [row] = rows(t);
      expect(row!.address).toMatch(/^h:/);
      expect(row).toMatchObject({
        geo_kind: 'reserved',
        country: 'DE',
        region: 'Example Region',
        city: 'Example City',
        lat: 52.12,
        lon: 13.99,
        asn: 64501,
        network: 'Example Telecom',
        hosting: 0,
      });
      expect(JSON.stringify(rows(t))).not.toContain('203.0.113.7');

      age(t, 45);
      // What shorter times would remove, counted before anything goes.
      expect(t.privacy.impact({ addressMode: 'hashed', addressDays: 30, cityDays: 60 })).toEqual({
        addresses: 1,
        places: 0,
      });
      expect(t.privacy.impact({ addressMode: 'hashed', addressDays: 30, cityDays: 40 })).toEqual({
        addresses: 1,
        places: 1,
      });
      t.history.prune();
      expect(rows(t)[0]).toMatchObject({ address: null, city: 'Example City', country: 'DE' });

      age(t, 61);
      t.history.prune();
      expect(rows(t)[0]).toMatchObject({
        address: null,
        region: null,
        city: null,
        lat: null,
        lon: null,
        accuracy_km: null,
        country: 'DE',
        asn: 64501,
        network: 'Example Telecom',
      });
    } finally {
      await t.close();
    }
  });

  it('stores the network only, or no address at all, and still the country', async () => {
    const t = await app();
    try {
      t.privacy.save({ addressMode: 'truncated', addressDays: 90, cityDays: 90 });
      t.history.record('i1', [play('203.0.113.7')]);
      t.privacy.save({ addressMode: 'none', addressDays: 90, cityDays: 90 });
      t.history.record('i1', [play('203.0.113.7'), play('203.0.113.8', 's2')]);
      const [a, b] = rows(t);
      expect(a).toMatchObject({ address: '203.0.113.0/24', country: 'DE' });
      expect(b).toMatchObject({ address: null, country: 'DE', city: 'Example City' });
    } finally {
      await t.close();
    }
  });

  it('marks a home address as such and looks nothing up', async () => {
    const t = await app();
    try {
      t.history.record('i1', [play('192.168.1.20')]); // privacy-allow
      expect(rows(t)[0]).toMatchObject({ geo_kind: 'private', country: null, asn: null });
    } finally {
      await t.close();
    }
  });
});
