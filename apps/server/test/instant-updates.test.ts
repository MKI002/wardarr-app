// Instant updates: a media server calls Wardarr's webhook and Wardarr reads
// that server's sessions right away. The call itself is never trusted: only
// the token in its path counts, and what it says is dropped unread.
import { AdapterError, CADENCE, defineAdapter, type StreamSession } from '@wardarr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loggerOptions } from '../src/app.js';
import { HOOK_DEBOUNCE_MS, HOOK_MIN_GAP_MS } from '../src/instances/runtime.js';
import { HOOK_BODY_LIMIT } from '../src/instances/webhook.js';
import { Scheduler } from '../src/jobs/scheduler.js';
import { createTestApp, setupAdmin } from './helpers.js';

const media: { sessions: StreamSession[]; reads: number; failing: boolean; down: boolean } = {
  sessions: [],
  reads: 0,
  failing: false,
  down: false,
};

const stream = (id: string): StreamSession => ({
  id,
  user: 'viewer',
  title: 'Example Film',
  mediaType: 'movie',
  state: 'playing',
  progress: 0.1,
  durationMs: 1,
  positionMs: 0,
  transcoding: false,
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
    testConnection: async () => {
      if (media.down) throw new AdapterError('unreachable', 'down');
      return { version: '1.0.0' };
    },
    sessions: async () => {
      media.reads++;
      if (media.failing) throw new AdapterError('unreachable', 'down');
      return structuredClone(media.sessions);
    },
  }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let headers: Record<string, string>;
let media1: string;
let media2: string;

async function add(adapter: string, name: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers,
    payload: { adapter, name, baseUrl: `http://${adapter}.example.test`, fields: { apiKey: 'x' } },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function makeHook(id: string) {
  const res = await t.app.inject({ method: 'POST', url: `/api/instances/${id}/webhook`, headers });
  expect(res.statusCode).toBe(201);
  expect(res.headers['cache-control']).toBe('no-store');
  return res.json() as { path: string; url: string | null; webhook: { isSet: boolean } };
}

/** A call the way a media server makes it: no cookie, no Wardarr header. */
const call = (url: string, payload: string | Buffer = '{}', contentType = 'application/json') =>
  t.app.inject({ method: 'POST', url, payload, headers: { 'content-type': contentType } });

const detection = async (id: string) => {
  const res = await t.app.inject({ url: '/api/overview', headers });
  return res.json().instances.find((i: { id: string }) => i.id === id).detection;
};

beforeEach(async () => {
  Object.assign(media, { sessions: [], reads: 0, failing: false, down: false });
  t = await createTestApp({ adapters: [fakeMedia] });
  headers = await setupAdmin(t);
  media1 = await add('fakemedia', 'Media');
  media2 = await add('fakemedia', 'Media two');
  await t.runtime.pollMany([media1, media2]);
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

describe('webhook token', () => {
  it('is shown once, kept only as a hash and never returned again', async () => {
    const { path, webhook } = await makeHook(media1);
    const token = path.split('/').pop()!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(webhook.isSet).toBe(true);
    const list = await t.app.inject({ url: '/api/instances', headers });
    expect(list.body).not.toContain(token);
    expect(list.body).not.toContain('webhookTokenHash');
    expect(list.json().find((i: { id: string }) => i.id === media1).webhook.isSet).toBe(true);
    const overview = await t.app.inject({ url: '/api/overview', headers });
    expect(overview.body).not.toContain(token);
  });

  it('stops working when it is replaced or removed', async () => {
    const first = await makeHook(media1);
    const second = await makeHook(media1);
    expect((await call(first.path)).statusCode).toBe(404);
    expect((await call(second.path)).statusCode).toBe(204);
    await t.app.inject({ method: 'DELETE', url: `/api/instances/${media1}/webhook`, headers });
    expect((await call(second.path)).statusCode).toBe(404);
  });

  it('is only for media servers and only for admins', async () => {
    const other = await add('fake', 'Not a media server');
    const res = await t.app.inject({ method: 'POST', url: `/api/instances/${other}/webhook`, headers });
    expect(res.statusCode).toBe(400);
    const anon = await t.app.inject({
      method: 'POST',
      url: `/api/instances/${media1}/webhook`,
      headers: { 'x-wardarr-request': '1' },
    });
    expect(anon.statusCode).toBe(401);
  });
});

describe('webhook calls', () => {
  it('answers a wrong, missing or foreign token the same way and reads nothing', async () => {
    const hook = vi.spyOn(t.runtime, 'hook');
    const { path } = await makeHook(media1);
    const token = path.split('/').pop()!;
    const other = await makeHook(media2);
    const wrong = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    for (const url of [
      `/api/hooks/media/${media1}/${wrong}`,
      `/api/hooks/media/${media1}/`,
      `/api/hooks/media/${media1}/${other.path.split('/').pop()}`,
      `/api/hooks/media/unknown-id/${token}`,
      `/api/hooks/media/${media1}/${'A'.repeat(100)}`,
    ]) {
      const res = await call(url);
      expect(res.statusCode, url).toBe(404);
    }
    // Without any token segment there is no such route: refused before anything runs.
    expect((await call(`/api/hooks/media/${media1}`)).statusCode).toBeGreaterThanOrEqual(400);
    // A connection without a webhook takes no call at all.
    await t.app.inject({ method: 'DELETE', url: `/api/instances/${media2}/webhook`, headers });
    expect((await call(other.path)).statusCode).toBe(404);
    expect(hook).not.toHaveBeenCalled();
  });

  it('takes what Plex, Emby and the Jellyfin plugin send, without reading it', async () => {
    const hook = vi.spyOn(t.runtime, 'hook');
    const { path } = await makeHook(media1);
    const boundary = 'ExampleBoundary';
    const plex = Buffer.from(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="payload"',
        'Content-Type: application/json',
        '',
        '{"event":"media.play","Metadata":{"title":"Example Film"}}',
        `--${boundary}`,
        'Content-Disposition: form-data; name="thumb"; filename="thumb.jpg"',
        'Content-Type: image/jpeg',
        '',
        'x'.repeat(40_000),
        `--${boundary}--`,
        '',
      ].join('\r\n'),
    );
    expect((await call(path, plex, `multipart/form-data; boundary=${boundary}`)).statusCode).toBe(204);
    expect((await call(path, '{"Event":"playback.start"}')).statusCode).toBe(204);
    expect((await call(path, 'not json at all {', 'application/json')).statusCode).toBe(204);
    expect((await call(path, 'event=play', 'application/x-www-form-urlencoded')).statusCode).toBe(204);
    expect((await t.app.inject({ method: 'POST', url: path })).statusCode).toBe(204);
    expect(hook).toHaveBeenCalledTimes(5);
  });

  it('refuses an oversized body', async () => {
    const hook = vi.spyOn(t.runtime, 'hook');
    const { path } = await makeHook(media1);
    const res = await call(path, Buffer.alloc(HOOK_BODY_LIMIT + 1, 120), 'application/octet-stream');
    expect(res.statusCode).toBe(413);
    expect(hook).not.toHaveBeenCalled();
  });

  it('slows a flood of calls down, per connection', async () => {
    const { path } = await makeHook(media1);
    const other = await makeHook(media2);
    const codes: number[] = [];
    for (let i = 0; i < 130; i++) codes.push((await call(path)).statusCode);
    expect(codes.slice(0, 120).every((c) => c === 204)).toBe(true);
    expect(codes.slice(120).every((c) => c === 429)).toBe(true);
    // Another connection behind the same address keeps its own calls.
    expect((await call(other.path)).statusCode).toBe(204);
  });

  it('throttles wrong tokens too, before checking them', async () => {
    await makeHook(media1);
    const verify = vi.spyOn(t.store, 'verifyWebhook');
    const codes: number[] = [];
    for (let i = 0; i < 125; i++)
      codes.push((await call(`/api/hooks/media/${media1}/${'B'.repeat(43)}`)).statusCode);
    expect(codes.slice(0, 120).every((c) => c === 404)).toBe(true);
    expect(codes.slice(120).every((c) => c === 429)).toBe(true);
    expect(verify).toHaveBeenCalledTimes(120);
  });

  it('keeps the token out of the log', async () => {
    const { path } = await makeHook(media1);
    const token = path.split('/').pop()!;
    const options = loggerOptions('info') as { serializers: { req: (r: object) => object } };
    const logged = JSON.stringify(options.serializers.req({ method: 'POST', url: `${path}?x=1` }));
    expect(logged).not.toContain(token);
    expect(logged).toContain('/api/hooks/media/');
  });

  it('cannot invent a stream: only the server is believed', async () => {
    const { path } = await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    media.sessions = [stream('real')];
    const forged = JSON.stringify({ event: 'media.play', sessions: [stream('forged')] });
    expect((await call(path, forged)).statusCode).toBe(204);
    await vi.advanceTimersByTimeAsync(HOOK_DEBOUNCE_MS);
    // The call made Wardarr ask the server; what the call claimed is nowhere.
    const overview = (await t.app.inject({ url: '/api/overview', headers })).json();
    expect(overview.streams.map((s: { id: string }) => s.id)).toEqual(['real']);
    expect(JSON.stringify(overview)).not.toContain('forged');
  });
});

describe('reading after a call', () => {
  it('turns a burst of calls into one read', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const before = media.reads;
    for (let i = 0; i < 50; i++) t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(HOOK_DEBOUNCE_MS - 1);
    expect(media.reads).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(media.reads).toBe(before + 1);
    // The next call starts a new window, at least 3 s after the last read.
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(HOOK_DEBOUNCE_MS);
    expect(media.reads).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(HOOK_MIN_GAP_MS - HOOK_DEBOUNCE_MS);
    expect(media.reads).toBe(before + 2);
  });

  it('measures how fast a new stream showed and says the webhook announced it', async () => {
    await makeHook(media1);
    expect((await detection(media1)).instant).toBe('waiting');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    media.sessions = [stream('a')];
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(HOOK_DEBOUNCE_MS);
    const d = await detection(media1);
    expect(d).toMatchObject({ instant: 'instant', pace: 'live', everySeconds: 5 });
    expect(d.recent).toHaveLength(1);
    expect(d.recent[0].viaHook).toBe(true);
    expect(d.recent[0].ms).toBeLessThan(5_000);
    expect(d.lastCallAt).not.toBeNull();
  });

  it('notices when calls stop while reads still find new streams', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(CADENCE.liveMs * 2);
    // Two reads that found new streams no call announced; three at once count as one.
    media.sessions = [stream('a'), stream('a2'), stream('a3')];
    await t.runtime.pollSessions(media1);
    expect((await detection(media1)).instant).toBe('instant');
    media.sessions = [stream('a'), stream('b')];
    await t.runtime.pollSessions(media1);
    const quiet = await detection(media1);
    expect(quiet.instant).toBe('quiet');
    // Polled while quiet: not the slow pace that trusts the webhook.
    expect(quiet.everySeconds).toBe(5);
    // A call alone does not clear it; a call that leads to a new stream does.
    t.runtime.hook(media1);
    expect((await detection(media1)).instant).toBe('quiet');
    media.sessions = [stream('a'), stream('b'), stream('c')];
    await vi.advanceTimersByTimeAsync(HOOK_MIN_GAP_MS);
    expect((await detection(media1)).instant).toBe('instant');
  });

  it('never trusts a webhook that only reports stops', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settle = () => vi.advanceTimersByTimeAsync(CADENCE.liveMs * 2);
    t.runtime.hook(media1);
    await settle();
    for (const id of ['a', 'b']) {
      // A stream starts and no call comes: a read finds it.
      media.sessions = [stream(id)];
      await t.runtime.pollSessions(media1);
      // It stops, and the stop is announced: that read finds nothing new.
      media.sessions = [];
      t.runtime.hook(media1);
      await settle();
    }
    const d = await detection(media1);
    expect(d.instant).toBe('quiet');
    expect(d.recent.every((x: { viaHook: boolean }) => !x.viaHook)).toBe(true);
    expect(t.runtime.cadence(media1).delayMs).toBeLessThan(60_000);
  });

  it('does not credit a pause call with a stream an ordinary read found', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(CADENCE.liveMs * 2);
    // A call for something else, and before its read runs, a regular read finds a new stream.
    t.runtime.hook(media1);
    media.sessions = [stream('unrelated')];
    await t.runtime.pollSessions(media1);
    await vi.advanceTimersByTimeAsync(CADENCE.liveMs * 2);
    expect((await detection(media1)).recent).toEqual([{ ms: expect.any(Number), viaHook: false }]);
  });

  it('looks again soon when the call came before the stream was listed', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(CADENCE.liveMs * 2);
    const before = media.reads;
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(HOOK_MIN_GAP_MS);
    expect(media.reads).toBe(before + 1);
    // The server lists the stream only now, still starting when it called.
    media.sessions = [stream('slow')];
    await vi.advanceTimersByTimeAsync(CADENCE.liveMs);
    expect(media.reads).toBe(before + 2);
    const d = await detection(media1);
    expect(d.instant).toBe('instant');
    expect(d.recent).toEqual([{ ms: expect.any(Number), viaHook: true }]);
  });

  it('starts over when a connection points at another server', async () => {
    media.sessions = [stream('a')];
    await t.runtime.pollSessions(media1);
    media.sessions = [stream('a'), stream('b')];
    await t.runtime.pollSessions(media1);
    expect((await detection(media1)).recent).toHaveLength(2);
    const res = await t.app.inject({
      method: 'PATCH',
      url: `/api/instances/${media1}`,
      headers,
      payload: { baseUrl: 'http://elsewhere.example.test' },
    });
    expect(res.statusCode).toBe(200);
    expect((await detection(media1)).recent).toEqual([]);
  });

  it('says polled for a server without webhook, at the idle pace', async () => {
    const d = await detection(media2);
    expect(d).toMatchObject({ instant: 'off', recent: [] });
    expect(d.everySeconds).toBe(30);
    media.sessions = [stream('x')];
    await t.runtime.pollSessions(media2);
    const after = await detection(media2);
    expect(after).toMatchObject({ instant: 'off', pace: 'live' });
    expect(after.recent).toEqual([{ ms: expect.any(Number), viaHook: false }]);
  });

  it('backs off while the server fails and recovers after', async () => {
    media.failing = true;
    for (let i = 0; i < 2; i++) await t.runtime.pollSessions(media1);
    expect(t.runtime.cadence(media1)).toEqual({ delayMs: 120_000, mode: 'backoff' });
    media.failing = false;
    await t.runtime.pollSessions(media1);
    expect(t.runtime.cadence(media1).mode).toBe('resting');
  });

  it('raises no alarm and measures no delay after an outage', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(HOOK_DEBOUNCE_MS);
    media.down = true;
    await t.runtime.poll(media1);
    // Two days later the server is back, with two streams that started meanwhile.
    const later = performance.now() + 2 * 86_400_000;
    vi.spyOn(performance, 'now').mockImplementation(() => later);
    media.down = false;
    media.sessions = [stream('x'), stream('y')];
    await t.runtime.poll(media1);
    await t.runtime.pollSessions(media1);
    const d = await detection(media1);
    expect(d.instant).toBe('instant');
    expect(d.recent).toEqual([]);
  });

  it('stops trusting a webhook that has been silent for hours', async () => {
    await makeHook(media1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    t.runtime.hook(media1);
    await vi.advanceTimersByTimeAsync(HOOK_DEBOUNCE_MS);
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => start + 3 * 60_000);
    expect(t.runtime.cadence(media1)).toEqual({ delayMs: 60_000, mode: 'resting' });
    clock.mockImplementation(() => start + 7 * 3600_000);
    expect(t.runtime.cadence(media1).delayMs).toBe(30_000);
  });

  it('keeps no detection for services without streams', async () => {
    const other = await add('fake', 'Not a media server');
    expect(t.runtime.detection(other)).toBeNull();
  });
});

describe('scheduler pace', () => {
  it('asks a job for its next wait after every run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const scheduler = new Scheduler({ warn: () => {} });
    let runs = 0;
    let pace = 5_000;
    scheduler.schedule(
      'pace',
      () => pace,
      async () => void runs++,
      0,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toBe(1);
    // The wait after a run is decided when it ends: the next one still comes in 5 s.
    pace = 60_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(runs).toBe(2);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(runs).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(3);
    scheduler.stop();
  });
});
