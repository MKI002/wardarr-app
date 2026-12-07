// Pause while streaming: Wardarr pauses a download client and transcode
// nodes while people watch, and gives back only what it paused itself. The
// media server, the download client and the transcode server are fakes.
import { defineAdapter, type StreamSession, type TranscodeNode } from '@wardarr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestApp, setupAdmin } from './helpers.js';

const media: { sessions: StreamSession[] } = { sessions: [] };
const sab: { paused: boolean; minutesLeft: number | null; limit: number | null; calls: string[] } = {
  paused: false,
  minutesLeft: null,
  limit: null,
  calls: [],
};
const tdarr: { nodes: TranscodeNode[]; calls: string[] } = { nodes: [], calls: [] };

const stream = (over: Partial<StreamSession> = {}): StreamSession => ({
  id: `s${Math.random()}`,
  user: 'viewer',
  title: 'Example Film',
  mediaType: 'movie',
  state: 'playing',
  progress: 0.2,
  durationMs: 1,
  positionMs: 0,
  transcoding: false,
  ...over,
});

const node = (name: string, paused = false): TranscodeNode => ({
  id: `id-${name}`,
  name,
  paused,
  workers: [],
  limits: { transcodeCpu: 1, transcodeGpu: 0, healthCheckCpu: 1, healthCheckGpu: 0 },
  cpuPercent: null,
  memoryUsedBytes: null,
  memoryTotalBytes: null,
});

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
    testConnection: async () => ({ version: '10.11.0' }),
    sessions: async () => structuredClone(media.sessions),
  }),
});

const fakeSab = defineAdapter({
  id: 'fakesab',
  name: 'Fake SAB',
  category: 'downloader',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['downloads', 'playbackPause'],
  create: () => ({
    testConnection: async () => ({ version: '4.5.0' }),
    downloads: async () => [],
    downloadThrottle: async () => ({
      paused: sab.paused,
      pauseMinutesLeft: sab.paused ? sab.minutesLeft : null,
      speedLimit: sab.limit,
    }),
    pauseDownloads: async (minutes?: number) => {
      sab.calls.push(`pause:${minutes ?? 'forever'}`);
      sab.paused = true;
      sab.minutesLeft = minutes ?? null;
    },
    resumeDownloads: async () => {
      sab.calls.push('resume');
      sab.paused = false;
      sab.minutesLeft = null;
    },
    setSpeedLimit: async (bps: number | null) => {
      sab.calls.push(`limit:${bps}`);
      sab.limit = bps;
    },
  }),
});

const fakeTdarr = defineAdapter({
  id: 'faketdarr',
  name: 'Fake Tdarr',
  category: 'transcoder',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['transcoding', 'playbackPause'],
  create: () => ({
    testConnection: async () => ({ version: '2.27.01' }),
    transcoding: async () => ({ nodes: structuredClone(tdarr.nodes), totals: null }),
    transcodeNodes: async () => structuredClone(tdarr.nodes),
    setNodePaused: async (id: string, paused: boolean) => {
      tdarr.calls.push(`${paused ? 'pause' : 'resume'}:${id}`);
      const n = tdarr.nodes.find((x) => x.id === id)!;
      n.paused = paused;
    },
  }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let headers: Record<string, string>;
const ids: Record<'media' | 'sab' | 'tdarr', string> = { media: '', sab: '', tdarr: '' };
let clock: number;

const tick = (minutes: number) => {
  clock += minutes * 60_000;
  vi.setSystemTime(clock);
};

async function add(adapter: string, name: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers,
    payload: { adapter, name, baseUrl: `http://${adapter}.example.test`, fields: {} },
  });
  return res.json().id as string;
}

const rule = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  streams: 'any',
  place: 'anywhere',
  minStreams: 1,
  action: 'pause',
  limitBytes: 5 * 1024 * 1024,
  nodes: [],
  ...over,
});

async function settings(over: Record<string, unknown> = {}, targets: Record<string, unknown> = {}) {
  const res = await t.app.inject({
    method: 'PUT',
    url: '/api/stream-pause/settings',
    headers,
    payload: {
      enabled: true,
      ignoredServers: [],
      countPaused: false,
      resumeDelayMinutes: 5,
      targets: { [ids.sab]: rule(), [ids.tdarr]: rule(), ...targets },
      ...over,
    },
  });
  expect(res.statusCode).toBe(200);
}

/** The media server is read, then Wardarr acts. */
async function round() {
  await t.runtime.pollSessions(ids.media);
  await t.runtime.poll(ids.media);
  await t.playback.tick();
}

const view = async () => (await t.app.inject({ url: '/api/stream-pause', headers })).json();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock = Date.parse('2026-03-02T20:00:00Z');
  vi.setSystemTime(clock);
  media.sessions = [];
  Object.assign(sab, { paused: false, minutesLeft: null, limit: null, calls: [] });
  tdarr.nodes = [node('Server node'), node('Desktop')];
  tdarr.calls = [];
  t = await createTestApp({ adapters: [fakeMedia, fakeSab, fakeTdarr] });
  headers = await setupAdmin(t);
  ids.media = await add('fakemedia', 'Media');
  ids.sab = await add('fakesab', 'Downloads');
  ids.tdarr = await add('faketdarr', 'Transcoder');
  await Promise.all(Object.values(ids).map((id) => t.runtime.poll(id)));
});
afterEach(async () => {
  await t.close();
  vi.useRealTimers();
});

describe('pause while streaming', () => {
  it('shows its section in Delivery where something can be paused', async () => {
    const caps = (await t.app.inject({ url: '/api/capabilities', headers })).json();
    expect(caps.tabs).toContain('delivery');
    // It is a section of Delivery now, not a page of its own.
    expect(caps.tabs).not.toContain('streamPause');
    const v = await view();
    expect(v.configured).toBe(false);
    expect(v.targets.map((x: { name: string }) => x.name)).toEqual(['Downloads', 'Transcoder']);
  });

  it('does nothing before it is switched on', async () => {
    media.sessions = [stream()];
    await round();
    expect(sab.calls).toEqual([]);
    expect(tdarr.calls).toEqual([]);
  });

  it('pauses while someone watches and resumes after the delay', async () => {
    await settings();
    media.sessions = [stream()];
    await round();
    expect(sab.calls).toEqual(['pause:10']);
    expect(tdarr.calls.sort()).toEqual(['pause:id-Desktop', 'pause:id-Server node']);
    let v = await view();
    expect(v.targets.map((x: { status: string }) => x.status)).toEqual(['holding', 'holding']);
    expect(v.streams[0].countsFor).toEqual([ids.sab, ids.tdarr]);
    expect((await t.app.inject({ url: '/api/overview', headers })).json().streamPause.holding).toHaveLength(
      2,
    );

    // The timed pause is renewed while playback goes on.
    sab.minutesLeft = 3;
    tick(1);
    await round();
    expect(sab.calls).toEqual(['pause:10', 'pause:10']);

    media.sessions = [];
    tick(1);
    await round();
    v = await view();
    expect(v.targets[0].status).toBe('waiting');
    expect(sab.paused).toBe(true);

    tick(5);
    await round();
    expect(sab.paused).toBe(false);
    expect(tdarr.nodes.every((n) => !n.paused)).toBe(true);
    v = await view();
    expect(v.targets.map((x: { status: string }) => x.status)).toEqual(['idle', 'idle']);
    expect(v.episodes[0]).toMatchObject({ endedBy: 'playback', peak: 1 });
    expect(v.episodes[0].end).not.toBeNull();
    expect(v.week.count).toBe(1);
  });

  it('keeps holding when a new stream starts within the delay', async () => {
    await settings();
    media.sessions = [stream()];
    await round();
    media.sessions = [];
    tick(2);
    await round();
    media.sessions = [stream({ title: 'Next episode' })];
    tick(2);
    await round();
    tick(4);
    await round();
    expect(sab.calls).toEqual(['pause:10']);
    expect((await view()).episodes).toHaveLength(1);
  });

  it('leaves a client alone that was paused before', async () => {
    sab.paused = true;
    await settings();
    media.sessions = [stream()];
    await round();
    media.sessions = [];
    tick(10);
    await round();
    expect(sab.calls).toEqual([]);
    expect(sab.paused).toBe(true);
  });

  it('steps back when a person resumes by hand, until playback has ended', async () => {
    await settings();
    media.sessions = [stream()];
    await round();
    sab.paused = false; // resumed in SABnzbd itself
    sab.minutesLeft = null;
    tick(1);
    await round();
    tick(1);
    await round();
    expect(sab.calls).toEqual(['pause:10']);
    expect((await view()).targets[0]).toMatchObject({ status: 'yielded', yieldReason: 'resumedByHand' });

    // After playback (and the delay) the next stream is paused again.
    media.sessions = [];
    tick(6);
    await round();
    media.sessions = [stream()];
    tick(1);
    await round();
    expect(sab.calls).toEqual(['pause:10', 'pause:10']);
  });

  it('treats a pause made open-ended by a person as theirs', async () => {
    await settings();
    media.sessions = [stream()];
    await round();
    sab.minutesLeft = null; // paused "until resumed" in SABnzbd
    tick(1);
    await round();
    media.sessions = [];
    tick(10);
    await round();
    expect(sab.calls).toEqual(['pause:10']);
    expect(sab.paused).toBe(true);
  });

  it('limits the speed and puts the old limit back', async () => {
    sab.limit = 50 * 1024 * 1024;
    await settings({}, { [ids.sab]: rule({ action: 'limit', limitBytes: 2 * 1024 * 1024 }) });
    media.sessions = [stream()];
    await round();
    expect(sab.limit).toBe(2 * 1024 * 1024);
    media.sessions = [];
    tick(6);
    await round();
    await round();
    expect(sab.limit).toBe(50 * 1024 * 1024);
    expect(sab.calls).toEqual([`limit:${2 * 1024 * 1024}`, `limit:${50 * 1024 * 1024}`]);
  });

  it('keeps a limit a person changed meanwhile', async () => {
    await settings({}, { [ids.sab]: rule({ action: 'limit' }) });
    media.sessions = [stream()];
    await round();
    sab.limit = 1024 * 1024;
    tick(1);
    await round();
    media.sessions = [];
    tick(10);
    await round();
    expect(sab.limit).toBe(1024 * 1024);
  });

  it('only resumes the nodes it paused, and pauses nodes that come online', async () => {
    tdarr.nodes = [node('Server node', true), node('Desktop')];
    await settings({}, { [ids.sab]: rule({ enabled: false }) });
    media.sessions = [stream()];
    await round();
    expect(tdarr.calls).toEqual(['pause:id-Desktop']);
    tdarr.nodes.push(node('Laptop'));
    tick(1);
    await round();
    expect(tdarr.calls).toEqual(['pause:id-Desktop', 'pause:id-Laptop']);
    media.sessions = [];
    tick(6);
    await round();
    expect(tdarr.nodes.map((n) => [n.name, n.paused])).toEqual([
      ['Server node', true],
      ['Desktop', false],
      ['Laptop', false],
    ]);
  });

  it('pauses only the chosen nodes', async () => {
    await settings({}, { [ids.tdarr]: rule({ nodes: ['Server node'] }) });
    media.sessions = [stream()];
    await round();
    expect(tdarr.calls).toEqual(['pause:id-Server node']);
  });

  it('counts only the streams the rule asks for', async () => {
    await settings(
      {},
      {
        [ids.tdarr]: rule({ streams: 'converted' }),
        [ids.sab]: rule({ place: 'outside', minStreams: 2 }),
      },
    );
    media.sessions = [stream(), stream({ remote: true }), stream({ state: 'paused', transcoding: true })];
    await round();
    expect(tdarr.calls).toEqual([]);
    expect(sab.calls).toEqual([]);
    media.sessions = [stream({ transcoding: true, remote: true }), stream({ remote: true })];
    tick(1);
    await round();
    expect(tdarr.calls).toHaveLength(2);
    expect(sab.calls).toEqual(['pause:10']);
  });

  it('ignores the servers it is told to', async () => {
    await settings({ ignoredServers: [ids.media] });
    media.sessions = [stream()];
    await round();
    expect(sab.calls).toEqual([]);
  });

  it('resumes everything now and stays out until playback has ended', async () => {
    await settings();
    media.sessions = [stream()];
    await round();
    const res = await t.app.inject({ method: 'POST', url: '/api/stream-pause/resume', headers });
    expect(res.statusCode).toBe(200);
    expect(sab.paused).toBe(false);
    expect(tdarr.nodes.every((n) => !n.paused)).toBe(true);
    tick(1);
    await round();
    expect(sab.calls).toEqual(['pause:10', 'resume']);
    const v = await view();
    expect(v.targets[0]).toMatchObject({ status: 'yielded', yieldReason: 'resumedByHand' });
    expect(v.episodes[0].endedBy).toBe('hand');
  });

  it('lets go at once when it is switched off', async () => {
    await settings();
    media.sessions = [stream()];
    await round();
    await settings({ enabled: false });
    expect(sab.paused).toBe(false);
    expect(tdarr.nodes.every((n) => !n.paused)).toBe(true);
  });

  it('rejects settings out of range', async () => {
    const res = await t.app.inject({
      method: 'PUT',
      url: '/api/stream-pause/settings',
      headers,
      payload: {
        enabled: true,
        ignoredServers: [],
        countPaused: false,
        resumeDelayMinutes: 500,
        targets: {},
      },
    });
    expect(res.statusCode).toBe(400);
  });
});
