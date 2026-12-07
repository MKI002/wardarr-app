// A media server's own record of past plays: what is read, what is left empty, and what is never invented.
// All data is invented.
import type { AdapterInstance } from '@wardarr/core';
import { describe, expect, it } from 'vitest';
import { emby } from '../src/media/emby.js';
import { splitEpisodeName } from '../src/media/history.js';
import { jellyfin } from '../src/media/jellyfin.js';
import { plex } from '../src/media/plex.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

const ctx = (http: ReturnType<typeof createFixtureHttp>, credentials: Record<string, string>) =>
  ({
    instanceId: 'i1',
    instanceName: 'T',
    baseUrl: 'http://svc.example.test',
    credentials,
    http,
    log: { debug() {}, warn() {} },
  }) as never;

const plexRoutes: FixtureRoute[] = [
  {
    path: '/status/sessions/history/all',
    query: { sort: 'viewedAt:asc' },
    json: {
      MediaContainer: {
        totalSize: 3,
        Metadata: [
          {
            ratingKey: '10',
            type: 'movie',
            title: 'Example Film',
            viewedAt: 1709669460,
            accountID: 2,
            deviceID: 7,
            librarySectionID: 1,
          },
          {
            ratingKey: '11',
            type: 'episode',
            title: 'Pilot',
            grandparentTitle: 'Example Show',
            parentIndex: 1,
            index: 1,
            viewedAt: 1709755860,
            accountID: 99,
          },
          { type: 'movie', title: 'No time' },
        ],
      },
    },
  },
  { path: '/accounts', json: { MediaContainer: { Account: [{ id: 2, name: 'Ada' }] } } },
  { path: '/devices', json: { MediaContainer: { Device: [{ id: 7, name: 'Living room TV' }] } } },
  { path: '/library/sections', json: { MediaContainer: { Directory: [{ key: '1', title: 'Films' }] } } },
];

describe('Plex history', () => {
  it('reads plays oldest first with names for accounts, devices and libraries, and invents nothing else', async () => {
    const http = createFixtureHttp(plexRoutes);
    const a = plex.create(ctx(http, { token: 'x' })) as AdapterInstance;
    const page = await a.playHistory!(0, 100);
    expect(page.total).toBe(3);
    expect(page.next).toBeNull();
    expect(page.plays).toHaveLength(2);
    expect(page.plays[0]).toMatchObject({
      startedAt: '2024-03-05T20:11:00.000Z',
      user: 'Ada',
      title: 'Example Film',
      mediaType: 'movie',
      device: 'Living room TV',
      library: 'Films',
      itemKey: '10',
      playedMs: null,
      durationMs: null,
      delivery: null,
    });
    // An account the server does not list is kept under its number, to be mapped in the preview.
    expect(page.plays[1]).toMatchObject({
      user: 'Account 99',
      title: 'Example Show',
      subtitle: 'S01E01 · Pilot',
    });
    const asked = http.calls.find((c) => c.path === '/status/sessions/history/all')!;
    expect(asked.headers).toMatchObject({ 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '100' });
  });

  it('continues from where a page ended', async () => {
    const http = createFixtureHttp([
      {
        path: '/status/sessions/history/all',
        json: {
          MediaContainer: {
            totalSize: 500,
            Metadata: [{ type: 'movie', title: 'A', viewedAt: 1709669460, accountID: 1 }],
          },
        },
      },
    ]);
    const a = plex.create(ctx(http, { token: 'x' })) as AdapterInstance;
    expect((await a.playHistory!(200, 1)).next).toBe(201);
  });

  it('still reads plays when the name lookups fail', async () => {
    const http = createFixtureHttp([plexRoutes[0]!]);
    const a = plex.create(ctx(http, { token: 'x' })) as AdapterInstance;
    const page = await a.playHistory!(0, 100);
    expect(page.plays[0]).toMatchObject({ user: 'Account 2', device: null, library: null });
  });
});

describe('Jellyfin and Emby history', () => {
  const report = (rows: unknown[][], count = rows.length, prefix = ''): FixtureRoute[] => [
    {
      method: 'POST',
      path: `${prefix}/user_usage_stats/submit_custom_query`,
      body: { CustomQueryString: 'SELECT COUNT(*) FROM PlaybackActivity' },
      json: { results: [[count]] },
    },
    { method: 'POST', path: `${prefix}/user_usage_stats/submit_custom_query`, json: { results: rows } },
    { path: `${prefix}/Users`, json: [{ Id: '0a1b2c3d4e5f60718293a4b5c6d7e8f9', Name: 'Ada' }] },
  ];

  it('asks a fixed query with whole numbers and reads the rows', async () => {
    const http = createFixtureHttp(
      report(
        [
          [
            11,
            '2024-03-05 20:11:00',
            '0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9',
            'abc123',
            'Episode',
            'Example Show - s02e05 - A Title - With Dash',
            'DirectPlay',
            'Example App',
            'Phone',
            1800,
          ],
          [
            12,
            '2024-03-06 20:11:00',
            'someone-else',
            'def456',
            'Movie',
            'Example Film',
            'Transcode (v:h264 a:aac)',
            null,
            null,
            0,
          ],
          [13, 'not a date', 'x', 'y', 'Movie', 'Bad', null, null, null, 5],
        ],
        100,
      ),
    );
    const a = jellyfin.create(ctx(http, { apiKey: 'k' })) as AdapterInstance;
    const page = await a.playHistory!(10, 50);
    expect(page.total).toBe(100);
    const query = http.calls.find((c) =>
      (c.json as { CustomQueryString?: string })?.CustomQueryString?.includes('LIMIT'),
    )!;
    expect((query.json as { CustomQueryString: string }).CustomQueryString).toBe(
      'SELECT rowid, DateCreated, UserId, ItemId, ItemType, ItemName, PlaybackMethod, ClientName, DeviceName, PlayDuration FROM PlaybackActivity WHERE rowid > 10 ORDER BY rowid LIMIT 50',
    );
    expect(page.plays).toHaveLength(2);
    expect(page.plays[0]).toMatchObject({
      startedAt: '2024-03-05T20:11:00.000Z',
      user: 'Ada',
      title: 'Example Show',
      subtitle: 'S02E05 · A Title - With Dash',
      playedMs: 1_800_000,
      delivery: 'directPlay',
      app: 'Example App',
      device: 'Phone',
    });
    // No play time is "not known", never zero; a transcode is said as converted and no more.
    expect(page.plays[1]).toMatchObject({ playedMs: null, delivery: 'converted', user: 'User someone-' });
    // The next page starts after the last row number of this one, however many rows were readable.
    expect(page.next).toBe(13);
  });

  it('never puts a number from outside into the query', async () => {
    const http = createFixtureHttp(report([], 0, '/emby'));
    const a = emby.create(ctx(http, { apiKey: 'k' })) as AdapterInstance;
    await a.playHistory!(Number.NaN, 1e30);
    const sent = http.calls
      .map((c) => (c.json as { CustomQueryString?: string } | undefined)?.CustomQueryString)
      .find((q) => q?.includes('LIMIT'))!;
    expect(sent).toMatch(/WHERE rowid > 0 ORDER BY rowid LIMIT 1000000000$/);
  });

  it('says plainly when the add-on is not there', async () => {
    const http = createFixtureHttp([]);
    const a = jellyfin.create(ctx(http, { apiKey: 'k' })) as AdapterInstance;
    await expect(a.playHistory!(0, 10)).rejects.toMatchObject({ kind: 'notFound' });
  });

  it('splits an episode name by position and leaves anything else whole', () => {
    expect(splitEpisodeName('Show - s01e02 - Name')).toEqual({
      show: 'Show',
      season: 1,
      episode: 2,
      name: 'Name',
    });
    expect(splitEpisodeName('A - B - C')).toBeNull();
    expect(splitEpisodeName('Movie - Part 2')).toBeNull();
    expect(splitEpisodeName('Show - sxe1 - Name')).toBeNull();
  });
});
