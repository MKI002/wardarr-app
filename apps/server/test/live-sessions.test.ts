// Watching → Now and stream control: who may see and do what, what is written
// down, and that nothing reaches a media server without a confirmed, valid,
// current stream. Media servers are invented; calls are recorded, not sent.
import { AdapterError, ControlStepError, defineAdapter, type StreamSession } from '@wardarr/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { createTestApp, authHeaders, setupAdmin } from './helpers.js';

/** The raw connection behind the typed database, for reading and clearing tables directly. */
const client = (db: unknown) => (db as { $client: Database.Database }).$client;

interface Call {
  server: string;
  what: 'message' | 'end';
  id: string;
  text?: string;
}

const media: {
  sessions: StreamSession[];
  calls: Call[];
  fail: AdapterError | null;
  /** The stop fails after the reason was shown. */
  failStop: boolean;
  messages: boolean;
  /** Held until released, to see two actions at once. */
  hold: Promise<void> | null;
  /** Runs when the server is asked for its streams, to change them at the worst moment. */
  onRead: (() => void) | null;
} = { sessions: [], calls: [], fail: null, failStop: false, messages: true, hold: null, onRead: null };

const stream = (id: string, over: Partial<StreamSession> = {}): StreamSession => ({
  id,
  user: 'Example Viewer',
  title: 'Example Film',
  mediaType: 'movie',
  state: 'playing',
  progress: 0.4,
  durationMs: 6_000_000,
  positionMs: 2_400_000,
  transcoding: true,
  playMethod: 'videoTranscode',
  targetKbps: 2800,
  sourceKbps: 9000,
  reasons: ['videoCodec', 'subtitle'],
  hardware: false,
  address: '203.0.113.9',
  deviceId: 'device-secret-1',
  device: 'Living room TV',
  ...over,
});

const fakeMedia = defineAdapter({
  id: 'fakemedia',
  name: 'Fake Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['sessions', 'sessionControl'],
  create: (ctx) => ({
    testConnection: async () => ({ version: '1.0.0' }),
    sessions: async () => {
      media.onRead?.();
      return structuredClone(media.sessions);
    },
    control: {
      ...(media.messages
        ? {
            async message(id: string, text: string) {
              if (media.fail) throw media.fail;
              media.calls.push({ server: ctx.instanceName, what: 'message', id, text });
            },
          }
        : {}),
      async end(id: string, reason?: string) {
        await media.hold;
        if (media.fail) throw media.fail;
        if (media.failStop) {
          media.calls.push({ server: ctx.instanceName, what: 'message', id, text: reason });
          throw new ControlStepError(new AdapterError('badResponse', 'HTTP 500', 500));
        }
        media.calls.push({ server: ctx.instanceName, what: 'end', id, text: reason });
      },
    },
  }),
});

// A media server that cannot be controlled at all.
const quietMedia = defineAdapter({
  id: 'quietmedia',
  name: 'Quiet Media',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://example.com',
  fields: [],
  credentials: z.object({}),
  capabilities: ['sessions'],
  create: () => ({
    testConnection: async () => ({ version: '1.0.0' }),
    sessions: async () => [stream('q1', { reasons: undefined, address: undefined })],
  }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: Record<string, string>;
let userHeaders: Record<string, string>;
let server: string;

async function add(adapter: string, name: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers: admin,
    payload: { adapter, name, baseUrl: `http://${adapter}.example.test`, fields: { apiKey: 'x' } },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

const url = (id: string, session: string, action: 'message' | 'end') =>
  `/api/streams/sessions/${id}/${encodeURIComponent(session)}/${action}`;
/** What the dialog sends along: the title it showed. Tests override it to change what the admin saw. */
const send = (path: string, payload: Record<string, unknown>, headers = admin) =>
  t.app.inject({
    method: 'POST',
    url: path,
    headers,
    payload: { expectedTitle: 'Example Film', expectedUser: 'Example Viewer', ...payload } as never,
  });
const rows = () =>
  client(t.db).prepare('select * from stream_actions order by id').all() as Array<Record<string, unknown>>;

beforeEach(async () => {
  Object.assign(media, {
    sessions: [stream('s1')],
    calls: [],
    fail: null,
    failStop: false,
    messages: true,
    hold: null,
    onRead: null,
  });
  t = await createTestApp({ adapters: [fakeMedia, quietMedia] });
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
  userHeaders = authHeaders(login);
  server = await add('fakemedia', 'Main server');
  await t.runtime.pollMany([server]);
});
afterEach(async () => t.close());

describe('who sees Now', () => {
  it('shows an admin every stream with how it is delivered, and the server totals', async () => {
    const res = await t.app.inject({ url: '/api/streams/live', headers: admin });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { sessions, servers } = res.json();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      key: `${server}:s1`,
      user: 'Example Viewer',
      playMethod: 'videoTranscode',
      reasons: ['videoCodec', 'subtitle'],
      hardware: false,
      targetKbps: 2800,
      instanceName: 'Main server',
    });
    expect(servers[0]).toMatchObject({
      streams: 1,
      kbps: 2800,
      kbpsFrom: 1,
      canMessage: true,
      canEnd: true,
    });
  });

  it('never sends the server-reported address or device id, and shows the address a play keeps', async () => {
    // A play that keeps no address (the privacy setting keeps none) shows none, whatever the server says.
    t.history.protectAddress = () => null;
    client(t.db).prepare('delete from stream_history').run();
    t.history.record(server, media.sessions);
    let res = await t.app.inject({ url: '/api/streams/live', headers: admin });
    expect(res.body).not.toContain('device-secret-1');
    expect(res.body).not.toContain('203.0.113.9');
    expect(res.json().sessions[0].address).toBeNull();
    // The kept address is what the privacy setting made of it, not what the server said.
    t.history.protectAddress = (a) => a.replace(/\.\d+$/, '.0');
    client(t.db).prepare('delete from stream_history').run();
    t.history.record(server, media.sessions);
    res = await t.app.inject({ url: '/api/streams/live', headers: admin });
    expect(res.json().sessions[0].address).toBe('203.0.113.0');
    expect(res.body).not.toContain('203.0.113.9');
  });

  it('turns away a normal user and an anonymous caller, for every route', async () => {
    const routes: Array<['GET' | 'POST', string]> = [
      ['GET', '/api/streams/live'],
      ['GET', '/api/streams/actions'],
      ['POST', url(server, 's1', 'message')],
      ['POST', url(server, 's1', 'end')],
    ];
    for (const [method, path] of routes) {
      const as = (headers: Record<string, string>) =>
        t.app.inject({
          method,
          url: path,
          headers,
          payload: method === 'POST' ? { confirm: true, text: 'hi' } : undefined,
        });
      expect((await as(userHeaders)).statusCode, `${method} ${path} as user`).toBe(403);
      expect((await as({ 'x-wardarr-request': '1' })).statusCode, `${method} ${path} anonymous`).toBe(401);
    }
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('adds Now to the pages of an admin who has a media server, and to nobody else', async () => {
    const tabs = async (h: Record<string, string>) =>
      (await t.app.inject({ url: '/api/capabilities', headers: h })).json().tabs;
    expect(await tabs(admin)).toContain('now');
    expect(await tabs(userHeaders)).not.toContain('now');
  });
});

describe('the strip of this play', () => {
  it('has the minutes of the play so far, with bit rate, state and method', async () => {
    await t.runtime.pollSessions(server);
    t.history.record(server, [stream('s1', { state: 'buffering' })]);
    const [live] = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json().sessions;
    expect(live.startedAt).toBeTruthy();
    expect(live.timeline.length).toBeGreaterThanOrEqual(1);
    const [minute, kbps, state, method] = live.timeline.at(-1);
    expect(Number.isInteger(minute)).toBe(true);
    expect(kbps).toBe(2800);
    expect(state).toBe(2);
    expect(method).toBe(3);
  });

  it('is empty, not made up, when the play is not recorded yet', async () => {
    client(t.db).prepare('delete from stream_history').run();
    const [live] = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json().sessions;
    expect(live.timeline).toEqual([]);
    expect(live.startedAt).toBeNull();
  });
});

describe('acting on a stream', () => {
  it('needs the confirm flag', async () => {
    for (const body of [{ text: 'hi' }, { text: 'hi', confirm: false }, { text: 'hi', confirm: 'true' }]) {
      const res = await send(url(server, 's1', 'message'), body);
      expect(res.statusCode).toBe(400);
    }
    expect((await send(url(server, 's1', 'end'), {})).statusCode).toBe(400);
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('sends a message, and writes who did it, to whom and what', async () => {
    const res = await send(url(server, 's1', 'message'), { text: '  Dinner is\n ready ', confirm: true });
    expect(res.statusCode).toBe(200);
    expect(media.calls).toEqual([
      { server: 'Main server', what: 'message', id: 's1', text: 'Dinner is ready' },
    ]);
    expect(rows()).toEqual([
      expect.objectContaining({
        actor_name: 'admin',
        instance_id: server,
        instance_name: 'Main server',
        action: 'message',
        viewer: 'Example Viewer',
        title: 'Example Film',
        text: 'Dinner is ready',
        result: 'sent',
        error: null,
      }),
    ]);
    const log = (await t.app.inject({ url: '/api/streams/actions', headers: admin })).json().actions;
    expect(log[0]).toMatchObject({ actor: 'admin', action: 'message', result: 'sent' });
    // No address of the player is kept in the log.
    expect(JSON.stringify(rows())).not.toContain('203.0.113');
  });

  it('ends a stream, with or without a reason the viewer reads first', async () => {
    expect((await send(url(server, 's1', 'end'), { reason: 'Bedtime', confirm: true })).statusCode).toBe(200);
    expect((await send(url(server, 's1', 'end'), { confirm: true })).statusCode).toBe(200);
    expect((await send(url(server, 's1', 'end'), { reason: '', confirm: true })).statusCode).toBe(200);
    expect(media.calls.map((c) => [c.what, c.text])).toEqual([
      ['end', 'Bedtime'],
      ['end', undefined],
      ['end', undefined],
    ]);
    expect(rows().map((r) => r.text)).toEqual(['Bedtime', null, null]);
  });

  it('refuses ids and text that are not safe, before any call', async () => {
    const bad = ['../x', 'a b', 'a%00b', 'x'.repeat(129)];
    for (const id of bad) {
      const res = await send(url(server, id, 'message'), { text: 'hi', confirm: true });
      expect([400, 404, 414], id).toContain(res.statusCode);
    }
    for (const text of ['', '   ', 'x'.repeat(201), 'a‮b', 'a\u0000b', 'x'.repeat(5000)]) {
      const res = await send(url(server, 's1', 'message'), { text, confirm: true });
      expect(res.statusCode, JSON.stringify(text).slice(0, 20)).toBe(400);
    }
    expect(
      (await send(url(server, 's1', 'end'), { reason: 'x'.repeat(201), confirm: true })).statusCode,
    ).toBe(400);
    expect((await send(url(server, 's1', 'message'), { text: 7, confirm: true })).statusCode).toBe(400);
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('only acts on a stream the server reports right now, and says when it is gone', async () => {
    const res = await send(url(server, 'other-stream', 'end'), { confirm: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sessionGone');
    expect((await send(url('no-such-server', 's1', 'end'), { confirm: true })).statusCode).toBe(404);
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('says so when the server cannot do it, and does not pretend', async () => {
    const quiet = await add('quietmedia', 'Quiet server');
    await t.runtime.pollMany([quiet]);
    const view = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json();
    expect(view.servers.find((s: { id: string }) => s.id === quiet)).toMatchObject({
      canMessage: false,
      canEnd: false,
    });
    const res = await send(url(quiet, 'q1', 'end'), { confirm: true });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('unsupported');
    expect(rows()).toHaveLength(0);
  });

  it('offers only what an adapter can do: a server without messages can still end a stream', async () => {
    media.messages = false;
    const other = await add('fakemedia', 'Ends only');
    await t.runtime.pollMany([other]);
    const view = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json();
    expect(view.servers.find((s: { id: string }) => s.id === other)).toMatchObject({
      canMessage: false,
      canEnd: true,
    });
    expect((await send(url(other, 's1', 'message'), { text: 'hi', confirm: true })).statusCode).toBe(422);
    expect((await send(url(other, 's1', 'end'), { confirm: true })).statusCode).toBe(200);
  });

  it('writes a failed action too, with the kind of failure and without the server error text', async () => {
    media.fail = new AdapterError('unauthorized', 'HTTP 403 secret detail', 403);
    const res = await send(url(server, 's1', 'end'), { reason: 'Bedtime', confirm: true });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: 'controlFailed',
      details: { kind: 'unauthorized', partial: false },
    });
    expect(res.body).not.toContain('secret detail');
    expect(rows()).toEqual([
      expect.objectContaining({ action: 'end', result: 'failed', error: 'unauthorized' }),
    ]);
  });

  it('does not act on another play that took over the same session id', async () => {
    media.sessions = [stream('s1', { title: 'Another Film' })];
    await t.runtime.pollMany([server]);
    for (const action of ['message', 'end'] as const) {
      const res = await send(url(server, 's1', action), { text: 'hi', confirm: true });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('sessionChanged');
    }
    // The next episode of the same show is another play too.
    media.sessions = [stream('s1', { title: 'Example Series', subtitle: 'S01E02' })];
    await t.runtime.pollMany([server]);
    const episode = await send(url(server, 's1', 'end'), {
      confirm: true,
      expectedTitle: 'Example Series',
      expectedSubtitle: 'S01E01',
    });
    expect(episode.json().error).toBe('sessionChanged');
    // So is the same title started again.
    const again = await send(url(server, 's1', 'end'), {
      confirm: true,
      expectedTitle: 'Example Series',
      expectedSubtitle: 'S01E02',
      expectedStartedAt: '2020-01-01T00:00:00.000Z',
    });
    expect(again.json().error).toBe('sessionChanged');
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
    // What the dialog showed is what is acted on.
    const play = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json().sessions[0];
    const ok = await send(url(server, 's1', 'end'), {
      confirm: true,
      expectedTitle: 'Example Series',
      expectedSubtitle: 'S01E02',
      expectedStartedAt: play.startedAt,
    });
    expect(ok.statusCode).toBe(200);
    expect(media.calls).toHaveLength(1);
  });

  it('does not act when somebody else took the device over and plays the same title', async () => {
    media.sessions = [stream('s1', { user: 'Another Viewer' })];
    await t.runtime.pollMany([server]);
    const res = await send(url(server, 's1', 'end'), { confirm: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sessionChanged');
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('asks the server again right before sending, so a change after the first check is caught', async () => {
    // The first check passes against the snapshot; the server's own answer, asked inside the
    // limit, says the player has moved on.
    media.onRead = () => {
      media.sessions = [stream('s1', { title: 'Another Film' })];
      media.onRead = null;
    };
    const res = await send(url(server, 's1', 'end'), { confirm: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sessionChanged');
    media.onRead = () => {
      media.sessions = [];
      media.onRead = null;
    };
    const gone = await send(url(server, 's1', 'end'), { confirm: true });
    expect(gone.json().error).toBe('sessionGone');
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('does not log an attempt when the circuit is open and nothing could be sent', async () => {
    const gate = t.runtime.adapter(server)!.gate;
    for (let i = 0; i < 20; i++)
      await gate.run(async () => Promise.reject(new AdapterError('unreachable', 'down'))).catch(() => {});
    expect(gate.isOpen).toBe(true);
    const res = await send(url(server, 's1', 'end'), { confirm: true });
    expect(res.statusCode).toBe(502);
    expect(res.json().details).toEqual({ kind: 'unreachable', sent: false });
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('accepts a stream without a title, and a very long title the page cut short', async () => {
    media.sessions = [stream('s1', { title: '' })];
    await t.runtime.pollMany([server]);
    expect((await send(url(server, 's1', 'end'), { confirm: true, expectedTitle: '' })).statusCode).toBe(200);
    media.sessions = [stream('s1', { title: 'x'.repeat(500) })];
    await t.runtime.pollMany([server]);
    const live = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json();
    expect(live.sessions[0].title).toBe('x'.repeat(300));
    const res = await send(url(server, 's1', 'end'), {
      confirm: true,
      expectedTitle: live.sessions[0].title,
    });
    expect(res.statusCode).toBe(200);
  });

  it('needs the title the dialog showed', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: url(server, 's1', 'end'),
      headers: admin,
      payload: { confirm: true },
    });
    expect(res.statusCode).toBe(400);
    expect(media.calls).toHaveLength(0);
  });

  it('does not send commands to a player that ignores them', async () => {
    media.sessions = [stream('s1', { controllable: false })];
    await t.runtime.pollMany([server]);
    const live = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json();
    expect(live.sessions[0].controllable).toBe(false);
    for (const action of ['message', 'end'] as const) {
      const res = await send(url(server, 's1', action), { text: 'hi', confirm: true });
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe('notControllable');
    }
    expect(media.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('turns away the same action while it is still running, and answers after the next read', async () => {
    let release!: () => void;
    media.hold = new Promise<void>((r) => (release = r));
    const first = send(url(server, 's1', 'end'), { confirm: true });
    await new Promise((r) => setTimeout(r, 30));
    const second = await send(url(server, 's1', 'end'), { confirm: true });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('actionRunning');
    // The stream leaves the server while the first command is on its way.
    media.sessions = [];
    release();
    expect((await first).statusCode).toBe(200);
    expect(media.calls).toHaveLength(1);
    // Answered after the re-read: the page's next fetch no longer has the stream.
    const live = (await t.app.inject({ url: '/api/streams/live', headers: admin })).json();
    expect(live.sessions).toHaveLength(0);
    expect(rows()).toHaveLength(1);
  });

  it('records an ending whose reason was shown but whose stop failed as partial', async () => {
    media.failStop = true;
    const res = await send(url(server, 's1', 'end'), { reason: 'Bedtime', confirm: true });
    expect(res.statusCode).toBe(502);
    expect(res.json().details).toEqual({ kind: 'badResponse', partial: true });
    expect(rows()).toEqual([
      expect.objectContaining({ result: 'failed', error: 'badResponse', partial: 1, text: 'Bedtime' }),
    ]);
    const log = (await t.app.inject({ url: '/api/streams/actions', headers: admin })).json().actions;
    expect(log[0]).toMatchObject({ partial: true, result: 'failed' });
  });

  it('does not turn a log that cannot be written into a failed action', async () => {
    client(t.db).exec('drop table stream_actions');
    const res = await send(url(server, 's1', 'message'), { text: 'hi', confirm: true });
    expect(res.statusCode).toBe(200);
    expect(media.calls).toHaveLength(1);
  });

  it('limits an admin to ten actions a minute, and counts failures too', async () => {
    for (let i = 0; i < 10; i++)
      expect((await send(url(server, 's1', 'message'), { text: `hi ${i}`, confirm: true })).statusCode).toBe(
        200,
      );
    const res = await send(url(server, 's1', 'message'), { text: 'one more', confirm: true });
    expect(res.statusCode).toBe(429);
    expect(media.calls).toHaveLength(10);
    expect(rows()).toHaveLength(10);
  });

  it('limits by address as well', async () => {
    let last = 0;
    for (let i = 0; i < 40; i++) {
      // Refused before it reaches the media server: the stream does not exist.
      last = (await send(url(server, 'gone', 'message'), { text: 'hi', confirm: true })).statusCode;
      if (last === 429) break;
    }
    expect(last).toBe(429);
  });

  it('keeps only the newest actions', async () => {
    client(t.db)
      .prepare(
        `insert into stream_actions (at, actor_name, instance_id, instance_name, action, viewer, title, result)
         values ('2020-01-01T00:00:00.000Z', 'old', 'x', 'x', 'end', 'v', 't', 'sent')`,
      )
      .run();
    await send(url(server, 's1', 'message'), { text: 'hi', confirm: true });
    expect(rows().map((r) => r.actor_name)).toEqual(['admin']);
  });
});
