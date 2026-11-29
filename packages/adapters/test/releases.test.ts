// Interactive search and grab of the next release. All titles are invented.
import { describe, expect, it } from 'vitest';
import { normalizeRelease } from '../src/arr/base.js';
import { lidarr } from '../src/arr/lidarr.js';
import { sonarr } from '../src/arr/sonarr.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

const KEY = '00000000000000000000000000000001';
const headers = { 'X-Api-Key': KEY };

function make(def: typeof sonarr | typeof lidarr, api: string, appName: string, routes: FixtureRoute[]) {
  const http = createFixtureHttp([
    { path: '/api', headers, json: { current: api, deprecated: [] } },
    { path: `/api/${api}/system/status`, headers, json: { appName, version: '2.5.0.1' } },
    ...routes,
  ]);
  return def.create({
    instanceId: 'i1',
    instanceName: 'Test',
    baseUrl: 'http://arr.example.test',
    credentials: { apiKey: KEY },
    http,
    log: { debug() {}, warn() {} },
  });
}

describe('next release lookup', () => {
  it('reads the releases of an album and grabs one by guid and indexer', async () => {
    const adapter = make(lidarr, 'v1', 'Lidarr', [
      {
        path: '/api/v1/release',
        headers,
        query: { albumId: '7' },
        json: [
          {
            guid: 'a',
            indexerId: 2,
            title: 'Example Artist - Example Album (blocked)',
            indexer: 'Example Indexer',
            approved: false,
            rejected: true,
            rejections: ['Release is blocklisted'],
            downloadAllowed: true,
          },
          {
            guid: 'b',
            indexerId: 2,
            title: 'Example Artist - Example Album',
            indexer: 'Example Indexer',
            approved: true,
            rejected: false,
            rejections: [],
            downloadAllowed: true,
          },
        ],
      },
      { method: 'POST', path: '/api/v1/release', headers, body: { guid: 'b', indexerId: 2 }, json: {} },
    ]);
    const list = await adapter.releases!({ kind: 'albums', ids: [7] });
    expect(list.map((r) => [r.guid, r.approved, r.rejections])).toEqual([
      ['a', false, ['Release is blocklisted']],
      ['b', true, []],
    ]);
    await expect(adapter.grabRelease!({ guid: 'b', indexerId: 2 })).resolves.toBeUndefined();
  });

  it('looks up a whole season in Sonarr', async () => {
    const adapter = make(sonarr, 'v3', 'Sonarr', [
      { path: '/api/v3/release', headers, query: { seriesId: '3', seasonNumber: '1' }, json: [] },
    ]);
    const list = await adapter.releases!({
      kind: 'season',
      seriesId: 3,
      seasonNumber: 1,
      episodeIds: [1, 2],
    });
    expect(list).toEqual([]);
    await expect(adapter.releases!({ kind: 'episodes', ids: [1, 2] })).rejects.toThrow();
  });

  it('reads rejections as text or as objects with a reason', () => {
    const r = normalizeRelease({
      guid: 'x',
      indexerId: 1,
      approved: true,
      rejections: [{ reason: 'Release is blocklisted', type: 'permanent' }],
    });
    expect(r).toMatchObject({ approved: false, rejections: ['Release is blocklisted'] });
  });
});
