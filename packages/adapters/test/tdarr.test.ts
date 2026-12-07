// Tdarr specifics: nodes and workers, totals, libraries per version,
// failures and compatibility mode. All data is invented.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpResponse } from '@wardarr/core';
import { describe, expect, it } from 'vitest';
import { tdarr, versionAtLeast } from '../src/transcoders/tdarr.js';
import { readPies, readPieStats, statusState } from '../src/transcoders/tdarrPies.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(path.resolve(here, '../fixtures/tdarr.json'), 'utf8')) as {
  credentials: { apiKey: string };
  routes: FixtureRoute[];
};
const KEY = fixture.credentials.apiKey;
const GB = 1024 ** 3;

function make(routes: FixtureRoute[] = fixture.routes, apiKey = KEY) {
  const http = createFixtureHttp(routes);
  const adapter = tdarr.create({
    instanceId: 't1',
    instanceName: 'Tdarr',
    baseUrl: 'http://tdarr.example.test:8265',
    credentials: tdarr.credentials.parse({ apiKey }),
    http,
    log: { debug() {}, warn() {} },
  });
  return { adapter, http };
}

/** The fixture routes with another version on the status endpoint. */
function withVersion(version: string, extra: FixtureRoute[] = []): FixtureRoute[] {
  return [
    ...extra,
    ...fixture.routes.map((r) =>
      r.path === '/api/v2/status' ? { ...r, json: { ...(r.json as object), version } } : r,
    ),
  ];
}

describe('tdarr adapter', () => {
  it('reads nodes with their busy workers', async () => {
    const { adapter } = make();
    const { nodes } = await adapter.transcoding!();
    expect(nodes.map((n) => [n.name, n.paused, n.workers.length])).toEqual([
      ['Example Node A', false, 2],
      ['Example Node B', true, 0],
    ]);
    const [gpu, check] = nodes[0]!.workers;
    expect(gpu).toMatchObject({ kind: 'transcode', gpu: true, progress: 0.425, fps: 118, eta: '0:08:12' });
    expect(gpu!.originalBytes).toBe(Math.round(8.4 * GB));
    expect(gpu!.startedAt).toBe(new Date(1793990000000).toISOString());
    expect(check).toMatchObject({ kind: 'healthCheck', gpu: false, progress: 0.8 });
    expect(nodes[0]!.limits).toEqual({
      transcodeCpu: 1,
      transcodeGpu: 1,
      healthCheckCpu: 2,
      healthCheckGpu: 0,
    });
    expect(nodes[0]!.cpuPercent).toBe(63.5);
  });

  it('reads totals, preferring the counts Tdarr shows', async () => {
    const { adapter } = make();
    const { totals } = await adapter.transcoding!();
    expect(totals).toEqual({
      files: 1240,
      transcodes: 318,
      healthChecks: 1190,
      savedBytes: Math.round(412.6 * GB),
      queued: { transcode: 57, healthCheck: 12 },
      done: { transcode: 1101, healthCheck: 1180 },
      failed: { transcode: 3, healthCheck: 2 },
    });
  });

  it('sends no key header when no key is set', async () => {
    const { adapter, http } = make(
      fixture.routes.map((r) => ({ ...r, headers: undefined })),
      '',
    );
    await adapter.testConnection();
    expect(http.calls.every((c) => !c.headers?.['x-api-key'])).toBe(true);
  });

  it('reads library totals from the pies endpoint on current versions', async () => {
    const { adapter, http } = make();
    const libs = await adapter.transcodeLibraries!();
    expect(libs.map((l) => [l.name, l.folder, l.files, l.transcodes])).toEqual([
      ['Movies', '/media/movies', 420, 201],
      ['Series', '/media/tv', 820, 117],
    ]);
    expect(http.calls.some((c) => c.path === '/api/v2/stats/get-pies')).toBe(true);
  });

  it('reads library totals from the statistics document before 2.24.01', async () => {
    const stats: FixtureRoute = {
      method: 'POST',
      path: '/api/v2/cruddb',
      body: { data: { collection: 'StatisticsJSONDB', mode: 'getById', docID: 'statistics', obj: {} } },
      json: { pies: [['Movies', 'lib-movies', 400, 190, 300.5, 380]] },
    };
    const { adapter, http } = make(withVersion('2.20.01', [stats]));
    const libs = await adapter.transcodeLibraries!();
    expect(libs[0]).toMatchObject({ name: 'Movies', files: 400, transcodes: 190, healthChecks: 380 });
    expect(libs[1]).toMatchObject({ name: 'Series', files: null });
    expect(http.calls.some((c) => c.path === '/api/v2/stats/get-pies')).toBe(false);
  });

  it('reads the statistics of a library from the nested answer Tdarr 2.2x and 2.7x return', async () => {
    const { adapter, http } = make();
    const [movies, series] = await adapter.transcodeLibraries!();
    // One request per library, and nothing else for the statistics.
    expect(http.calls.filter((c) => c.path === '/api/v2/stats/get-pies')).toHaveLength(2);
    expect(movies!.statsUnavailable).toBeNull();
    expect(movies!.stats!.videoCodecs).toEqual([
      { name: 'h264', count: 260 },
      { name: 'hevc', count: 160 },
      { name: 'mpeg4', count: 10 },
    ]);
    expect(movies!.stats!.transcodeStatus!.map((s) => [s.name, s.count, s.state])).toEqual([
      ['Transcode success', 201, 'done'],
      ['Not required', 150, 'notRequired'],
      ['Queued', 57, 'queued'],
      ['Cancelled', 8, 'cancelled'],
      ['Transcode error', 4, 'failed'],
      ['Hold', 3, 'held'],
    ]);
    expect(movies!.stats!.healthStatus!.map((s) => [s.name, s.state])).toEqual([
      ['Success', 'done'],
      ['Queued', 'queued'],
      ['Error', 'failed'],
    ]);
    expect(movies!.stats!.videoContainers).toHaveLength(2);
    expect(movies!.stats!.videoResolutions![2]).toEqual({ name: '4kUHD', count: 50 });
    expect(movies!.stats!.audioCodecs![0]).toEqual({ name: 'ac3', count: 200 });
    // An empty list (audio resolutions) is a statistic that is not there, not one Wardarr skipped.
    expect(movies!.stats!.skipped).toBe(0);
    // A library whose lists are mostly empty: what is empty is unknown, never a zero, and not "skipped".
    expect(series!.stats).toEqual({
      transcodeStatus: null,
      healthStatus: null,
      videoCodecs: [
        { name: 'h264', count: 700 },
        { name: 'hevc', count: 120 },
      ],
      videoContainers: null,
      videoResolutions: null,
      audioCodecs: null,
      skipped: 0,
      unknown: [],
    });
  });

  it('reads the nested answer straight from pieStats', () => {
    // This payload came back as "no statistics" before the nested form was read.
    const stats = readPieStats({
      totalFiles: 3,
      status: { transcode: [{ name: 'Queued', value: 2 }], healthCheck: [] },
      video: { codecs: [{ name: 'hevc', value: 3 }], containers: [], resolutions: [] },
      audio: { codecs: [], containers: [], resolutions: [] },
    });
    expect(stats).toMatchObject({
      transcodeStatus: [{ name: 'Queued', count: 2, state: 'queued' }],
      healthStatus: null,
      videoCodecs: [{ name: 'hevc', count: 3 }],
      skipped: 0,
    });
    // Lists that only hold zeros or odd entries are skipped and counted, never read as a mix.
    expect(
      readPieStats({
        video: { codecs: [{ name: 'h264', value: 0 }], containers: [{ name: 'mkv', value: 'many' }] },
      }),
    ).toBeNull();
    expect(readPieStats({ video: { codecs: [] }, audio: { codecs: [] } })).toBeNull();
    // A list of zeros (a fresh library) is not an unknown statistic: nothing is counted as skipped.
    const zeros = readPieStats({
      status: { transcode: [{ name: 'Queued', value: 0 }] },
      video: { codecs: [{ name: 'hevc', value: 2 }] },
    })!;
    expect(zeros).toMatchObject({ transcodeStatus: null, skipped: 0 });
  });

  it('reads the health check list under either spelling, and names lists it does not know', () => {
    const answer = (key: string) => ({
      status: {
        transcode: [],
        [key]: [
          { name: 'Success', value: 9 },
          { name: 'Error', value: 1 },
        ],
      },
      video: { codecs: [{ name: 'hevc', value: 3 }], bitrates: [{ name: 'low', value: 3 }] },
      audio: { containers: [{ name: 'mkv', value: 3 }] },
    });
    // The spelling Tdarr uses is not verified against a live server: lowercase fails on code that wants camel case.
    for (const key of ['healthcheck', 'healthCheck', 'HealthCheck']) {
      expect(readPieStats(answer(key))!.healthStatus!.map((x) => [x.name, x.count, x.state])).toEqual([
        ['Success', 9, 'done'],
        ['Error', 1, 'failed'],
      ]);
    }
    // A list under a name Wardarr does not know is named (names only), so a different spelling shows up.
    // Lists it leaves out on purpose (audio containers) are not reported.
    expect(readPieStats(answer('health_check'))!.unknown).toEqual(['status.health_check', 'video.bitrates']);
    expect(readPieStats(answer('healthcheck'))!.unknown).toEqual(['video.bitrates']);
  });

  it('also reads other layouts of the same statistics, which no Tdarr was seen to send', async () => {
    const other = (pies: unknown) =>
      fixture.routes.map((r) =>
        r.path === '/api/v2/stats/get-pies'
          ? { ...r, json: { pieStats: { totalFiles: 10, totalTranscodeCount: 2, sizeDiff: 1, pies } } }
          : r,
      );
    const [lib] = await make(
      other({
        transcodeStatus: {
          title: 'Transcode status',
          data: [
            ['Queued', 3],
            ['Transcode success', 2],
          ],
        },
        videoCodecs: [
          ['hevc', 6],
          ['h264', 4],
        ],
        videoResolutions: { name: 'Video resolutions', values: [{ label: '1080p', count: 10 }] },
      }),
    ).adapter.transcodeLibraries!();
    expect(lib!.stats!.videoCodecs).toEqual([
      { name: 'hevc', count: 6 },
      { name: 'h264', count: 4 },
    ]);
    expect(lib!.stats!.transcodeStatus!.map((s) => s.state)).toEqual(['queued', 'done']);
    expect(lib!.stats!.videoResolutions).toEqual([{ name: '1080p', count: 10 }]);
    expect(lib!.stats!.healthStatus).toBeNull();
  });

  it('says why the statistics are missing, and names what arrived', async () => {
    // A server that answers without any statistics: the names of its fields are reported, never values.
    const bare = fixture.routes.map((r) =>
      r.path === '/api/v2/stats/get-pies' ? { ...r, json: { pieStats: { totalFiles: 5, extra: 'x' } } } : r,
    );
    const [a] = await make(bare).adapter.transcodeLibraries!();
    expect(a).toMatchObject({
      files: 5,
      stats: null,
      statsUnavailable: 'unreported',
      statsFields: ['totalFiles', 'extra'],
    });
    // A server that fails the read: one library's trouble is not the other's.
    const failing = fixture.routes.map((r) =>
      r.path === '/api/v2/stats/get-pies' &&
      (r.body as { data: { libraryId: string } }).data.libraryId === 'lib-tv'
        ? { ...r, status: 500, json: {} }
        : r,
    );
    const libs = await make(failing).adapter.transcodeLibraries!();
    expect(libs[0]!.stats).not.toBeNull();
    expect(libs[1]).toMatchObject({ files: null, stats: null, statsUnavailable: 'read', statsFields: [] });
  });

  it('has no statistics before 2.24.01, and says so', async () => {
    const { adapter } = make(withVersion('2.20.01'));
    const libs = await adapter.transcodeLibraries!();
    expect(libs.every((l) => l.stats === null && l.statsUnavailable === 'version')).toBe(true);
  });

  it('skips statistics it cannot place and bounds the ones it keeps', () => {
    expect(readPies(null)).toBeNull();
    expect(readPies('x')).toBeNull();
    expect(readPies([])).toBeNull();
    // Nothing placed: no statistics at all, so the page can say "not reported".
    expect(readPies([['Mystery', [{ name: 'a', value: 1 }]], { oops: true }, ['Empty', []]])).toBeNull();
    // Empty pies, negative and non-numeric slices are not a zero: they are not read.
    const stats = readPies([
      ['Video codecs', [{ name: 'h264', value: 0 }]],
      ['Audio codecs', [{ name: 'aac', value: -3 }]],
      ['Video containers', [{ name: 'mkv', value: 'many' }]],
      ['Video resolutions', [{ name: '1080p', value: '12' }]],
    ])!;
    expect(stats).toMatchObject({
      videoCodecs: null,
      audioCodecs: null,
      videoContainers: null,
      videoResolutions: [{ name: '1080p', count: 12 }],
      skipped: 3,
    });
    // An untitled pie is placed by what its slices are called; a second pie of a kind is not trusted.
    const untitled = readPies([
      [
        { name: 'hevc', value: 5 },
        { name: 'h264', value: 2 },
      ],
      [{ name: 'av1', value: 1 }],
    ])!;
    expect(untitled.videoCodecs).toEqual([
      { name: 'hevc', count: 5 },
      { name: 'h264', count: 2 },
    ]);
    expect(untitled.skipped).toBe(1);
    // Many slices fold into one "other", so nothing grows without bound.
    const many = Array.from({ length: 300 }, (_, i) => ({ name: `c${i}`, value: i + 1 }));
    const folded = readPies([['Video codecs', many]])!.videoCodecs!;
    expect(folded).toHaveLength(12);
    expect(folded.at(-1)).toMatchObject({ name: 'other', other: true });
    expect(folded.reduce((sum, s) => sum + s.count, 0)).toBe((300 * 301) / 2);
    // Absurdly long names are cut.
    const long = readPies([['Video codecs', [{ name: 'x'.repeat(500), value: 1 }]]])!;
    expect(long.videoCodecs![0]!.name).toHaveLength(40);
  });

  it('reads Tdarr wording of statuses', () => {
    expect(statusState('Not required')).toBe('notRequired');
    expect(statusState('Queued')).toBe('queued');
    expect(statusState('Transcode error')).toBe('failed');
    // Cancelled is a choice, and Hold and Pending are not Queued.
    expect(statusState('Cancelled')).toBe('cancelled');
    expect(statusState('Health check cancelled')).toBe('cancelled');
    // Variants of the wording land in the same states: the Failed count must not depend on exact names.
    expect(statusState('Transcode errored')).toBe('failed');
    expect(statusState('Unhealthy')).toBe('failed');
    expect(statusState('Health check failed')).toBe('failed');
    expect(statusState('Transcode cancelled')).toBe('cancelled');
    expect(statusState('Hold')).toBe('held');
    expect(statusState('Pending')).toBe('held');
    expect(statusState('Ignored')).toBe('other');
    expect(statusState('Transcode success')).toBe('done');
    expect(statusState('Success')).toBe('done');
    expect(statusState('Healthy')).toBe('done');
    expect(statusState('Something new')).toBe('other');
  });

  it('lists failed transcodes and health checks, newest first', async () => {
    const { adapter } = make();
    const list = await adapter.transcodeFailures!(20);
    expect(list.map((f) => [f.kind, f.outcome])).toEqual([
      ['healthCheck', 'error'],
      ['transcode', 'error'],
      ['transcode', 'cancelled'],
    ]);
    expect(list[1]!.sizeBytes).toBe(4300 * 1024 * 1024);
  });

  it('reports library folders for the stack map', async () => {
    const { adapter } = make();
    const topo = await adapter.topology!();
    expect(topo.folders.map((f) => [f.path, f.use])).toEqual([
      ['/media/movies', 'library'],
      ['/media/tv', 'library'],
    ]);
  });

  it('supports Tdarr 3 with authentication on', async () => {
    const v3 = withVersion('3.06.00').map((r) =>
      r.path === '/api/v2/status' ? { ...r, json: { ...(r.json as object), serverEngine: 'rust' } } : r,
    );
    const { adapter } = make(v3);
    const result = await adapter.testConnection();
    expect(result).toMatchObject({ version: '3.06.00', product: 'Tdarr' });
    expect(result).not.toHaveProperty('compatibility');
    expect(await adapter.health!()).toEqual([]);
    expect((await adapter.transcoding!()).nodes.length).toBeGreaterThan(0);
    expect(await adapter.transcodeLibraries!()).toHaveLength(2);

    const { adapter: wrong } = make(v3, 'tapi_wrong0000000001');
    await expect(wrong.testConnection()).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('runs an untested major version in compatibility mode', async () => {
    const { adapter } = make(withVersion('4.00.00'));
    expect(await adapter.testConnection()).toMatchObject({
      version: '4.00.00',
      compatibility: 'untestedVersion',
    });
    const signals = await adapter.health!();
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ source: 'Wardarr.apiCompatibility', data: { product: 'Tdarr' } });
  });

  it('notices an update and detects again', async () => {
    let version = '2.26.01';
    const routes = fixture.routes.map((r) => (r.path === '/api/v2/status' ? { ...r, json: undefined } : r));
    const http = createFixtureHttp(routes);
    const status = (): HttpResponse => ({
      status: 200,
      headers: {},
      text: '',
      json: <T>() => ({ version }) as T,
    });
    const adapter = tdarr.create({
      instanceId: 't1',
      instanceName: 'Tdarr',
      baseUrl: 'http://tdarr.example.test:8265',
      credentials: { apiKey: KEY },
      http: {
        request: (req) => (req.path === '/api/v2/status' ? Promise.resolve(status()) : http.request(req)),
      },
      log: { debug() {}, warn() {} },
    });
    await adapter.transcodeLibraries!();
    expect(http.calls.some((c) => c.path === '/api/v2/stats/get-pies')).toBe(true);
    version = '4.00.00';
    await adapter.transcoding!();
    expect(await adapter.health!()).toHaveLength(1);
  });

  it('rejects something that is not Tdarr', async () => {
    const { adapter } = make([{ path: '/api/v2/status', json: { hello: 'world' } }]);
    await expect(adapter.testConnection()).rejects.toMatchObject({ kind: 'badResponse' });
  });

  it('compares Tdarr versions', () => {
    expect(versionAtLeast('2.24.01', [2, 24, 1])).toBe(true);
    expect(versionAtLeast('2.24.00', [2, 24, 1])).toBe(false);
    expect(versionAtLeast('2.3.0', [2, 24, 1])).toBe(false);
    expect(versionAtLeast('3.00.00', [2, 24, 1])).toBe(true);
  });
});
