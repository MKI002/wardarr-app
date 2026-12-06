// Pause while streaming: the calls that pause SABnzbd and Tdarr nodes, and
// how media servers say where a player is. Answers are invented, shaped
// like the real APIs.
import { describe, expect, it } from 'vitest';
import { sabPauseMinutes, sabnzbd } from '../src/downloaders/sabnzbd.js';
import { mapSession } from '../src/media/embyLike.js';
import { mapPlexSession } from '../src/media/plex.js';
import { tdarr } from '../src/transcoders/tdarr.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

function make(def: { create: (ctx: never) => unknown }, credentials: unknown, routes: FixtureRoute[]) {
  const http = createFixtureHttp(routes);
  const adapter = def.create({
    instanceId: 'd1',
    instanceName: 'Client',
    baseUrl: 'http://client.example.test',
    credentials,
    http,
    log: { debug() {}, warn() {} },
  } as never) as Record<string, (...a: unknown[]) => Promise<unknown>>;
  return { adapter, http };
}

describe('SABnzbd', () => {
  it('reads the minutes left of a timed pause', () => {
    expect(sabPauseMinutes('0')).toBeNull();
    expect(sabPauseMinutes('')).toBeNull();
    expect(sabPauseMinutes('9:30')).toBe(9.5);
    expect(sabPauseMinutes('1:02:00')).toBe(62);
  });

  it('reports pause and speed limit', async () => {
    const { adapter } = make(sabnzbd, { apiKey: 'k' }, [
      {
        path: '/api',
        query: { mode: 'queue' },
        json: { queue: { paused: true, pause_int: '7:00', speedlimit_abs: '5242880.0', slots: [] } },
      },
    ]);
    expect(await adapter.downloadThrottle!()).toEqual({
      paused: true,
      pauseMinutesLeft: 7,
      speedLimit: 5242880,
    });
  });

  it('reports no limit as null', async () => {
    const { adapter } = make(sabnzbd, { apiKey: 'k' }, [
      {
        path: '/api',
        query: { mode: 'queue' },
        json: { queue: { paused: false, pause_int: '0', speedlimit_abs: '' } },
      },
    ]);
    expect(await adapter.downloadThrottle!()).toEqual({
      paused: false,
      pauseMinutesLeft: null,
      speedLimit: null,
    });
  });

  it('pauses with a timer, resumes and sets the limit in KB/s', async () => {
    const { adapter, http } = make(sabnzbd, { apiKey: 'k' }, [{ path: '/api', json: { status: true } }]);
    await adapter.pauseDownloads!(10);
    await adapter.resumeDownloads!();
    await adapter.setSpeedLimit!(5 * 1024 * 1024);
    await adapter.setSpeedLimit!(null);
    await adapter.pauseDownloads!();
    expect(http.calls.map((c) => [c.query?.mode, c.query?.name, c.query?.value])).toEqual([
      ['config', 'set_pause', '10'],
      ['resume', undefined, undefined],
      ['config', 'speedlimit', '5120K'],
      ['config', 'speedlimit', '0'],
      ['pause', undefined, undefined],
    ]);
  });
});

describe('Tdarr', () => {
  it('pauses a node with the same call as its own UI', async () => {
    const { adapter, http } = make(tdarr, { apiKey: 'k' }, [
      { method: 'POST', path: '/api/v2/update-node', text: 'OK' },
    ]);
    await adapter.setNodePaused!('node-1', true);
    expect(http.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/v2/update-node',
      json: { data: { nodeID: 'node-1', nodeUpdates: { nodePaused: true } } },
      headers: { 'x-api-key': 'k' },
    });
  });

  it('reports a refused key', async () => {
    const { adapter } = make(tdarr, { apiKey: 'k' }, [
      { method: 'POST', path: '/api/v2/update-node', status: 401 },
    ]);
    await expect(adapter.setNodePaused!('n', false)).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('lists nodes with their pause state', async () => {
    const { adapter } = make(tdarr, { apiKey: 'k' }, [
      {
        path: '/api/v2/get-nodes',
        json: { a1: { _id: 'a1', nodeName: 'Server node', nodePaused: true, workers: {} } },
      },
    ]);
    const nodes = (await adapter.transcodeNodes!()) as Array<{ name: string; paused: boolean }>;
    expect(nodes.map((n) => [n.name, n.paused])).toEqual([['Server node', true]]);
  });
});

describe('where a player is', () => {
  const item = { Id: 'i', Name: 'Example Film', Type: 'Movie' };
  it('Jellyfin and Emby: by the player address', () => {
    expect(mapSession({ Id: 's', NowPlayingItem: item, RemoteEndPoint: '192.168.1.20' })?.remote).toBe(false); // privacy-allow
    expect(mapSession({ Id: 's', NowPlayingItem: item, RemoteEndPoint: '203.0.113.7' })?.remote).toBe(true);
    const mapped = '::ffff:10.0.0.4'; // privacy-allow
    expect(mapSession({ Id: 's', NowPlayingItem: item, RemoteEndPoint: mapped })?.remote).toBe(false);
    expect(mapSession({ Id: 's', NowPlayingItem: item })?.remote).toBeUndefined();
  });

  it('Plex: by the session location, else the player flag', () => {
    expect(mapPlexSession({ type: 'movie', Session: { id: 'a', location: 'wan' } }).remote).toBe(true);
    expect(mapPlexSession({ type: 'movie', Session: { id: 'a', location: 'lan' } }).remote).toBe(false);
    expect(mapPlexSession({ type: 'movie', Player: { local: '1' } }).remote).toBe(false);
    expect(mapPlexSession({ type: 'movie', Player: { local: false } }).remote).toBe(true);
    expect(mapPlexSession({ type: 'movie' }).remote).toBeUndefined();
  });
});
