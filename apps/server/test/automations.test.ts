// People > Automations: that a rule only watches until it is turned on, that what can reach a player needs a
// test and a confirmation, that a signal marked as expected never fires, that every limit holds, that nothing
// an action does is an event, and that no address ever lands in the log or in what is sent. Media servers,
// people, places and addresses are invented; calls are recorded, not sent.
import { AdapterError, defineAdapter, type StreamSession } from '@wardarr/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AUTOMATION_ACTIONS } from '@wardarr/core';
import {
  automationRules,
  automationRuns,
  signals,
  streamActions,
  streamHistory,
  users,
  viewers,
} from '../src/db/schema.js';
import { MAX_RUNS } from '../src/automations/service.js';
import { authHeaders, createTestApp, FAKE_KEY, setupAdmin } from './helpers.js';

interface Call {
  what: 'message' | 'end';
  id: string;
  text: string;
}
const media: {
  sessions: StreamSession[];
  calls: Call[];
  fail: AdapterError | null;
  readFail: AdapterError | null;
} = {
  sessions: [],
  calls: [],
  fail: null,
  readFail: null,
};
const stream = (
  id: string,
  user: string,
  title: string,
  over: Partial<StreamSession> = {},
): StreamSession => ({
  id,
  user,
  title,
  mediaType: 'movie',
  state: 'playing',
  progress: 0.2,
  durationMs: 6_000_000,
  positionMs: 1_200_000,
  transcoding: false,
  playMethod: 'directPlay',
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
  fields: [{ key: 'apiKey', kind: 'secret', label: 'fields.apiKey', required: true }],
  credentials: z.object({ apiKey: z.string().min(1) }),
  capabilities: ['sessions', 'sessionControl'],
  create: () => ({
    testConnection: async () => ({ version: '10.11.0' }),
    sessions: async () => {
      if (media.readFail) throw media.readFail;
      return structuredClone(media.sessions);
    },
    control: {
      async message(id: string, text: string) {
        if (media.fail) throw media.fail;
        media.calls.push({ what: 'message', id, text });
      },
      async end(id: string, reason?: string) {
        if (media.fail) throw media.fail;
        media.calls.push({ what: 'end', id, text: reason ?? '' });
      },
    },
  }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: Record<string, string>;
let user: Record<string, string>;
let server = '';
const sent: Array<{ request: { json?: unknown } }> = [];

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.now();
let n = 0;

const send = (
  headers: Record<string, string>,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) => t.app.inject({ method, url, headers, payload: payload as never });
const iso = (ms: number) => new Date(ms).toISOString();

/** A play of `user`: started `ago` ms before now; open (still running) unless it has a length. */
function play(
  userName: string,
  ago: number,
  minutes: number | null,
  over: Partial<typeof streamHistory.$inferInsert> = {},
) {
  const started = NOW - ago;
  return t.db
    .insert(streamHistory)
    .values({
      instanceId: server,
      sessionId: `p${++n}`,
      user: userName,
      title: `Example Film ${n}`,
      mediaType: 'movie',
      startedAt: iso(started),
      lastSeenAt: iso(minutes === null ? NOW : started + minutes * MIN),
      endedAt: minutes === null ? null : iso(started + minutes * MIN),
      playedMs: (minutes ?? 10) * MIN,
      address: '203.0.113.7',
      ...over,
    })
    .returning()
    .get();
}

const people = async () =>
  (
    (await send(admin, 'GET', '/api/people?days=365')).json().people as Array<{ id: number; name: string }>
  ).reduce((m, p) => m.set(p.name, p.id), new Map<string, number>());

interface RuleBody {
  name?: string;
  trigger?: string;
  conditions?: Record<string, unknown>;
  actions?: Array<Record<string, unknown>>;
  limits?: Record<string, unknown>;
}
const make = async (b: RuleBody) => {
  const res = await send(admin, 'POST', '/api/automations', {
    name: b.name ?? 'Test rule',
    definition: {
      trigger: b.trigger ?? 'signalRaised',
      conditions: b.conditions ?? {},
      actions: b.actions ?? [],
    },
    limits: b.limits ?? {},
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: number; mode: string; hash: string; tested: boolean };
};
/** The page sends the version it tried; by default so does this, from what is saved. */
const mode = (id: number, m: string, confirm?: boolean, hash?: string) =>
  send(admin, 'POST', `/api/automations/${id}/mode`, {
    mode: m,
    confirm,
    hash: hash ?? t.db.select().from(automationRules).where(eq(automationRules.id, id)).get()?.hash,
  });
let gate: Promise<void> | null = null;
/** How old the accounts of this install are, so a test has (or has not) that much history to look at. */
const oldInstall = (days = 120) =>
  t.db
    .update(users)
    .set({ createdAt: iso(Date.now() - days * DAY) })
    .run();
/** What a test of the whole saved rule over a month leaves, without spending the preview's rate limit. */
const trust = (id: number) =>
  t.db
    .update(automationRules)
    .set({ previewedHash: automationRules.hash, previewedAt: new Date().toISOString(), previewedDays: 30 })
    .where(eq(automationRules.id, id))
    .run();
const runs = (ruleId?: number) =>
  t.db
    .select()
    .from(automationRuns)
    .all()
    .filter((r) => ruleId === undefined || r.ruleId === ruleId);
const calls = () => media.calls.splice(0);

type Notifier = { notify: (l: unknown[], row: unknown) => void; raised: unknown[]; decided: unknown[] };
/** A signal is raised the way the detection pass raises it: a row, and the listeners told. */
function raise(
  viewerId: number,
  confidence: 'low' | 'medium' | 'high',
  playIds: number[],
  over: Partial<typeof signals.$inferInsert> = {},
) {
  const row = t.db
    .insert(signals)
    .values({
      rule: 'concurrentPlaces',
      viewerId,
      key: `k${++n}`,
      firstAt: iso(NOW - 10 * MIN),
      lastAt: iso(NOW - MIN),
      count: 2,
      confidence,
      evidence: { plays: playIds.map((id) => ({ id })), facts: {}, caveats: [] },
      detectedAt: iso(NOW),
      updatedAt: iso(NOW),
      ...over,
    })
    .returning()
    .get();
  const s = t.signals as unknown as Notifier;
  s.notify(s.raised, row);
  return row;
}

let ada = 0;
let bo = 0;
let adaPlays: number[] = [];
let boPlay = 0;

beforeAll(async () => {
  t = await createTestApp({
    adapters: [fakeMedia],
    publicUrl: 'https://wardarr.example.test',
    notificationOptions: {
      graceMs: 5,
      retryMs: 1,
      send: async (out) => {
        sent.push(out as never);
        if (gate) await gate;
        return { status: 200 };
      },
    },
  });
  admin = await setupAdmin(t);
  // The install is months old: a test of a month has a month to look at.
  oldInstall();
  await send(admin, 'POST', '/api/users', {
    username: 'viewer',
    password: 'viewer-password-1',
    role: 'user',
  });
  user = authHeaders(
    await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-wardarr-request': '1' },
      payload: { username: 'viewer', password: 'viewer-password-1' },
    }),
  );
  server = (
    await send(admin, 'POST', '/api/instances', {
      adapter: 'fakemedia',
      name: 'Example Server',
      baseUrl: 'http://svc.example.test',
      fields: { apiKey: FAKE_KEY },
    })
  ).json().id as string;
  const channel = await send(admin, 'POST', '/api/notifications', {
    name: 'Phone',
    kind: 'ntfy',
    config: { server: 'https://ntfy.example.test', topic: 'example-topic' },
    secret: { token: 'tk_example_token' },
    events: { issueOpened: 'off', issueResolved: false, requestPending: false },
  });
  expect(channel.statusCode).toBe(201);
});
afterAll(async () => t.close());

beforeEach(async () => {
  await t.automations.idle();
  sent.length = 0;
  media.calls = [];
  media.fail = null;
  media.readFail = null;
  t.db.delete(automationRuns).run();
  t.db.delete(automationRules).run();
  t.db.delete(signals).run();
  t.db.delete(streamHistory).run();
  t.db.delete(streamActions).run();
  t.automations.saveSettings({ enabled: true, perHour: 30, endsPerHour: 3, keepDays: 90 });
  // Ada watches two streams that are open now; Bo watches one. The server reports exactly these.
  const a1 = play('ada', 40 * MIN, null, { sessionId: 'a1', title: 'Example Film A' });
  const a2 = play('ada', 20 * MIN, null, { sessionId: 'a2', title: 'Example Film B' });
  const b1 = play('bo', 10 * MIN, null, { sessionId: 'b1', title: 'Example Film C' });
  adaPlays = [a1.id, a2.id];
  boPlay = b1.id;
  media.sessions = [
    stream('a1', 'ada', 'Example Film A'),
    stream('a2', 'ada', 'Example Film B'),
    stream('b1', 'bo', 'Example Film C'),
  ];
  await t.runtime.pollSessions(server);
  const ids = await people();
  ada = ids.get('ada')!;
  bo = ids.get('bo')!;
  // Everything the poll wrote is the starting point: no rule exists yet, so nothing was said about it.
  t.db.delete(automationRuns).run();
  sent.length = 0;
  media.calls = [];
});

describe('who may ask', () => {
  it('is for admins only, on every route', async () => {
    const calls: Array<[string, string, unknown?]> = [
      ['GET', '/api/automations'],
      ['GET', '/api/automations/runs'],
      ['PUT', '/api/automations/settings', {}],
      ['POST', '/api/automations/preview', { definition: { trigger: 'signalRaised' } }],
      ['POST', '/api/automations', { name: 'x', definition: { trigger: 'signalRaised' } }],
      ['PUT', '/api/automations/1', { name: 'x', definition: { trigger: 'signalRaised' } }],
      ['POST', '/api/automations/1/mode', { mode: 'off' }],
      ['DELETE', '/api/automations/1'],
    ];
    for (const [method, url, payload] of calls) {
      expect((await send(user, method as 'GET', url, payload)).statusCode, `${method} ${url} as a user`).toBe(
        403,
      );
      const anon = await t.app.inject({
        method: method as 'GET',
        url,
        headers: { 'x-wardarr-request': '1' },
        payload: payload as never,
      });
      expect(anon.statusCode, `${method} ${url} anonymous`).toBe(401);
    }
    const mine = t.routes.filter((r) => r.url.startsWith('/api/automations'));
    expect(mine.length).toBeGreaterThanOrEqual(calls.length);
    expect(mine.every((r) => r.access === 'admin')).toBe(true);
  });

  it('has no action that touches an account of a media server', () => {
    expect([...AUTOMATION_ACTIONS]).toEqual(['notify', 'message', 'end']);
    // The routes of the feature are the rule routes only: nothing that names a user of a media server.
    const urls = t.routes.filter((r) => r.url.startsWith('/api/automations')).map((r) => r.url);
    expect(urls.some((u) => /user|account|disable|access/i.test(u))).toBe(false);
  });
});

describe('a rule only watches until it is turned on', () => {
  it('starts watching: it logs what it would have done, tells nobody, touches no stream', async () => {
    const r = await make({
      actions: [{ kind: 'notify' }, { kind: 'end', reason: 'This account looks shared.' }],
      conditions: { minConfidence: 'low' },
    });
    expect(r.mode).toBe('watch');
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    const rows = runs(r.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'watched', personName: 'ada' });
    expect(rows[0]!.results.map((x) => x.action)).toEqual(['notify', 'end']);
    expect(sent).toHaveLength(0);
    expect(media.calls).toHaveLength(0);
    expect(t.db.select().from(streamActions).all()).toHaveLength(0);
  });

  it('does nothing for a rule that is off, and nothing at all with the master switch off', async () => {
    const r = await make({ actions: [{ kind: 'notify' }] });
    await mode(r.id, 'off');
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(runs()).toHaveLength(0);
    await mode(r.id, 'act');
    expect((await send(admin, 'PUT', '/api/automations/settings', { enabled: false })).statusCode).toBe(200);
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(runs()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('tells the channels it names, in their language, with no address and a link into Wardarr', async () => {
    const r = await make({ name: 'Far apart', actions: [{ kind: 'notify' }] });
    expect((await mode(r.id, 'act')).statusCode).toBe(200);
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(sent).toHaveLength(1);
    const text = JSON.stringify(sent[0]);
    expect(text).toContain('Far apart');
    expect(text).toContain('ada');
    expect(text).toContain('https://wardarr.example.test/signals?signal=');
    expect(text).not.toMatch(/203\.0\.113/);
    const [row] = runs(r.id);
    expect(row).toMatchObject({ outcome: 'fired' });
    expect(row!.results[0]).toMatchObject({ action: 'notify', result: 'sent', sent: 1, channels: 1 });
    expect(JSON.stringify(row)).not.toMatch(/203\.0\.113/);
  });

  it('says so when it named no channel that is on', async () => {
    const r = await make({ actions: [{ kind: 'notify', channels: ['not-a-channel'] }] });
    await mode(r.id, 'act');
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ action: 'notify', result: 'noChannel' });
    expect(sent).toHaveLength(0);
  });
});

describe('turning on what can reach a player', () => {
  const ending = { actions: [{ kind: 'end', reason: 'This account looks shared.' }] };

  it('needs a test of this very rule and a confirmation', async () => {
    const r = await make(ending);
    expect((await mode(r.id, 'act', true)).json().error).toBe('testFirst');
    const preview = await send(admin, 'POST', '/api/automations/preview', {
      definition: { trigger: 'signalRaised', conditions: {}, actions: ending.actions },
      limits: {},
      days: 30,
      ruleId: r.id,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().hash).toBe(r.hash);
    expect((await mode(r.id, 'act')).json().error).toBe('confirm');
    const on = await mode(r.id, 'act', true);
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ mode: 'act', actedBy: 'admin', tested: true });
  });

  it('is not satisfied by a test of something else', async () => {
    const r = await make(ending);
    await send(admin, 'POST', '/api/automations/preview', {
      definition: { trigger: 'signalRaised', conditions: { minConfidence: 'high' }, actions: ending.actions },
      limits: {},
      ruleId: r.id,
    });
    expect((await mode(r.id, 'act', true)).json().error).toBe('testFirst');
  });

  it('goes back to watching when what it says changes, but a rule that only tells you keeps going', async () => {
    const r = await make(ending);
    trust(r.id);
    await mode(r.id, 'act', true);
    const edit = (id: number, def: object, limits = {}) =>
      send(admin, 'PUT', `/api/automations/${id}`, { name: 'Test rule', definition: def, limits });
    expect(
      (
        await edit(r.id, { trigger: 'signalRaised', actions: [{ kind: 'end', reason: 'Another reason.' }] })
      ).json().mode,
    ).toBe('watch');
    const tell = await make({ actions: [{ kind: 'notify' }] });
    await mode(tell.id, 'act');
    expect(
      (
        await edit(tell.id, { trigger: 'signalRaised', actions: [{ kind: 'notify' }] }, { cooldownMin: 5 })
      ).json().mode,
    ).toBe('act');
  });

  it('refuses a rule that is not one: an ending without a reason, a message beside an ending, nothing to start it', async () => {
    for (const definition of [
      { trigger: 'signalRaised', actions: [{ kind: 'end', reason: '' }] },
      {
        trigger: 'signalRaised',
        actions: [
          { kind: 'end', reason: 'x' },
          { kind: 'message', text: 'y' },
        ],
      },
      { trigger: 'whenever', actions: [] },
      { trigger: 'signalRaised', actions: [{ kind: 'disableUser' }] },
    ]) {
      const res = await send(admin, 'POST', '/api/automations', { name: 'x', definition, limits: {} });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalidRule');
    }
    expect(
      (await send(admin, 'POST', '/api/automations', { name: '  ', definition: { trigger: 'signalRaised' } }))
        .statusCode,
    ).toBe(400);
  });
});

describe('what was confirmed is what turns on', () => {
  const reason = 'This account looks shared.';
  const ending = { actions: [{ kind: 'end', reason }] };
  const tryIt = (id: number, days = 30) =>
    send(admin, 'POST', '/api/automations/preview', {
      definition: { trigger: 'signalRaised', conditions: {}, actions: ending.actions },
      limits: {},
      days,
      ruleId: id,
    });
  const edit = (id: number, why: string) =>
    send(admin, 'PUT', `/api/automations/${id}`, {
      name: 'Test rule',
      definition: { trigger: 'signalRaised', conditions: {}, actions: [{ kind: 'end', reason: why }] },
      limits: {},
    });

  it('refuses a version that is not the one the admin confirmed', async () => {
    const r = await make(ending);
    await tryIt(r.id);
    const stale = await mode(r.id, 'act', true, 'the-version-another-tab-saw');
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('ruleChanged');
    // Nothing was turned on by the refusal, and the right version is accepted.
    expect(t.db.select().from(automationRules).get()!.mode).toBe('watch');
    expect((await mode(r.id, 'act', true, r.hash)).statusCode).toBe(200);
  });

  it('wants a test that looked back a month, and one that is recent', async () => {
    const r = await make(ending);
    await tryIt(r.id, 7);
    expect((await mode(r.id, 'act', true)).json().error).toBe('testFirst');
    await tryIt(r.id, 30);
    t.db
      .update(automationRules)
      .set({ previewedAt: iso(NOW - 25 * HOUR) })
      .where(eq(automationRules.id, r.id))
      .run();
    const old = await mode(r.id, 'act', true);
    expect(old.statusCode).toBe(409);
    expect(old.json().error).toBe('testFirst');
    await tryIt(r.id, 30);
    expect((await mode(r.id, 'act', true)).statusCode).toBe(200);
  });

  it('does not count B and then back to A as A tried again', async () => {
    const r = await make(ending);
    await tryIt(r.id);
    expect((await edit(r.id, 'Another reason.')).json().tested).toBe(false);
    const back = await edit(r.id, reason);
    expect(back.json().hash).toBe(r.hash);
    expect(back.json().tested).toBe(false);
    expect((await mode(r.id, 'act', true)).json().error).toBe('testFirst');
  });
});

describe('while a firing waits', () => {
  it('does not carry on to the next action when the rule is edited or automations are turned off', async () => {
    for (const how of ['edit', 'master']) {
      t.db.delete(automationRuns).run();
      t.db.delete(automationRules).run();
      sent.length = 0;
      media.calls = [];
      const body = [{ kind: 'notify' }, { kind: 'end', reason: 'This account looks shared.' }];
      const r = await make({ actions: body });
      trust(r.id);
      expect((await mode(r.id, 'act', true)).statusCode).toBe(200);
      let release!: () => void;
      gate = new Promise<void>((res) => {
        release = res;
      });
      raise(ada, 'high', adaPlays, { key: `gate-${how}` });
      for (let i = 0; i < 300 && sent.length === 0; i++) await new Promise((res) => setTimeout(res, 10));
      expect(sent).toHaveLength(1);
      if (how === 'edit')
        await send(admin, 'PUT', `/api/automations/${r.id}`, {
          name: 'Test rule',
          definition: {
            trigger: 'signalRaised',
            conditions: {},
            actions: [body[0], { kind: 'end', reason: 'A reason nobody confirmed.' }],
          },
          limits: {},
        });
      else await send(admin, 'PUT', '/api/automations/settings', { enabled: false });
      gate = null;
      release();
      await t.automations.idle();
      expect(calls(), how).toHaveLength(0);
      const row = runs(r.id)[0]!;
      expect(
        row.results.map((x) => x.result),
        how,
      ).toEqual(['sent', 'stopped']);
      expect(row.ended, how).toBe(false);
      await send(admin, 'PUT', '/api/automations/settings', { enabled: true });
    }
  });

  it('keeps automations off when only a limit is saved', async () => {
    await send(admin, 'PUT', '/api/automations/settings', { enabled: false });
    const res = await send(admin, 'PUT', '/api/automations/settings', { perHour: 5 });
    expect(res.json().settings).toMatchObject({ enabled: false, perHour: 5, endsPerHour: 3, keepDays: 90 });
  });
});

describe('ending a stream', () => {
  const act = async (extra: RuleBody = {}, reason = 'This account looks shared. Please ask the owner.') => {
    const r = await make({
      name: 'End it',
      actions: [{ kind: 'end', reason, ...(extra.actions?.[0] ?? {}) }],
      conditions: extra.conditions,
      trigger: extra.trigger,
      limits: extra.limits,
    });
    trust(r.id);
    expect((await mode(r.id, 'act', true)).statusCode).toBe(200);
    return r;
  };

  it('ends the newest stream of the signal that still runs, with the reason, and writes who did it', async () => {
    const r = await act();
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(calls()).toEqual([
      { what: 'end', id: 'a2', text: 'This account looks shared. Please ask the owner.' },
    ]);
    const log = t.db.select().from(streamActions).all();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actorName: 'Automation: End it',
      action: 'end',
      result: 'sent',
      viewer: 'ada',
    });
    expect(runs(r.id)[0]).toMatchObject({ outcome: 'fired', ended: true });
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ action: 'end', result: 'sent' });
  });

  it('never ends a stream on a first, low-confidence signal unless the rule says so', async () => {
    const r = await act();
    raise(ada, 'low', adaPlays);
    await t.automations.idle();
    expect(calls()).toHaveLength(0);
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ action: 'end', result: 'lowConfidence' });
    // With the opt-in, it does.
    t.db.delete(automationRuns).run();
    const opt = await act({ actions: [{ allowLow: true }], limits: { cooldownMin: 5 } });
    t.db.delete(automationRuns).where(eq(automationRuns.ruleId, r.id)).run();
    await mode(r.id, 'off');
    raise(ada, 'low', adaPlays);
    await t.automations.idle();
    expect(calls()).toHaveLength(1);
    expect(runs(opt.id)[0]!.results[0]).toMatchObject({ result: 'sent' });
  });

  it('acts on what a person decided at any confidence: a confirmed signal', async () => {
    const r = await act({ trigger: 'signalConfirmed' });
    const row = raise(ada, 'low', adaPlays, { status: 'confirmed' });
    // The rule that started from a raise is not this one: nothing yet.
    await t.automations.idle();
    expect(calls()).toHaveLength(0);
    const s = t.signals as unknown as Notifier;
    s.notify(s.decided, row);
    await t.automations.idle();
    expect(calls()).toEqual([
      { what: 'end', id: 'a2', text: 'This account looks shared. Please ask the owner.' },
    ]);
    expect(runs(r.id)[0]).toMatchObject({ outcome: 'fired', trigger: 'signalConfirmed' });
  });

  it('says so when no stream of the signal still runs, and when the stream has changed', async () => {
    const r = await act();
    t.db
      .update(streamHistory)
      .set({ endedAt: iso(NOW) })
      .where(eq(streamHistory.id, adaPlays[0]!))
      .run();
    t.db
      .update(streamHistory)
      .set({ endedAt: iso(NOW) })
      .where(eq(streamHistory.id, adaPlays[1]!))
      .run();
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ action: 'end', result: 'noStream' });
    expect(calls()).toHaveLength(0);
    // The player started something else under the same session id: the stream is not the one the signal was about.
    t.db.delete(automationRuns).run();
    t.db.update(streamHistory).set({ endedAt: null }).where(eq(streamHistory.id, adaPlays[1]!)).run();
    media.sessions = media.sessions.map((s) => (s.id === 'a2' ? { ...s, title: 'Something else' } : s));
    await t.runtime.pollSessions(server);
    t.db.delete(automationRuns).run();
    raise(ada, 'high', adaPlays, { key: 'again' });
    await t.automations.idle();
    expect(calls()).toHaveLength(0);
    expect(['gone', 'noStream', 'changed']).toContain(runs(r.id)[0]!.results[0]!.result);
  });

  it('reports a server that fails, and does not try twice', async () => {
    const r = await act();
    media.fail = new AdapterError('unreachable', 'down');
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ action: 'end', result: 'failed' });
    expect(runs(r.id)[0]!.ended).toBe(true);
    raise(ada, 'high', adaPlays, { key: 'second' });
    await t.automations.idle();
    expect(runs(r.id).filter((x) => x.outcome === 'fired')).toHaveLength(1);
  });

  it('says nothing was sent when the streams cannot be read, and keeps the hour allowance', async () => {
    t.automations.saveSettings({ endsPerHour: 1 });
    const r = await act();
    media.readFail = new AdapterError('unreachable', 'down');
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ action: 'end', result: 'notSent' });
    expect(runs(r.id)[0]).toMatchObject({ ended: false });
    expect((await send(admin, 'GET', '/api/automations')).json().used.endsPerHour).toBe(0);
  });

  it('does not use the hour allowance on an ending nobody was asked for', async () => {
    t.automations.saveSettings({ endsPerHour: 1 });
    const r = await act();
    // Bo's stream is over: the rule has nothing to end, and says so.
    t.db
      .update(streamHistory)
      .set({ endedAt: iso(NOW) })
      .where(eq(streamHistory.id, boPlay))
      .run();
    raise(bo, 'high', [boPlay], { key: 'bo-over' });
    await t.automations.idle();
    expect(runs(r.id)[0]).toMatchObject({ ended: false });
    expect(runs(r.id)[0]!.results[0]).toMatchObject({ result: 'noStream' });
    expect((await send(admin, 'GET', '/api/automations')).json().used.endsPerHour).toBe(0);
    // So the one ending the hour allows is still there for Ada.
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    expect(calls()).toHaveLength(1);
    expect((await send(admin, 'GET', '/api/automations')).json().used.endsPerHour).toBe(1);
  });

  it('keeps to an hourly limit on endings over all rules', async () => {
    t.automations.saveSettings({ endsPerHour: 1 });
    const r = await act();
    raise(ada, 'high', adaPlays);
    raise(bo, 'high', [boPlay], { key: 'bo' });
    await t.automations.idle();
    expect(calls()).toHaveLength(1);
    const results = runs(r.id).map((x) => x.results[0]!.result);
    expect(results.sort()).toEqual(['endLimit', 'sent']);
  });
});

describe('a message to the player', () => {
  it('starts from a stream that starts: the person has a third stream open', async () => {
    const r = await make({
      name: 'Third stream',
      trigger: 'streamStarted',
      conditions: { minPersonStreams: 3 },
      actions: [{ kind: 'message', text: 'Please close one.' }],
    });
    trust(r.id);
    expect((await mode(r.id, 'act', true)).statusCode).toBe(200);
    // Bo starts a second stream: not yet. Ada starts a third: yes.
    media.sessions.push(stream('b2', 'bo', 'Example Film D'));
    await t.runtime.pollSessions(server);
    await t.automations.idle();
    expect(runs(r.id)).toHaveLength(0);
    media.sessions.push(stream('a3', 'ada', 'Example Film E'));
    await t.runtime.pollSessions(server);
    await t.automations.idle();
    expect(calls()).toEqual([{ what: 'message', id: 'a3', text: 'Please close one.' }]);
    expect(runs(r.id)).toHaveLength(1);
    expect(runs(r.id)[0]).toMatchObject({ outcome: 'fired', personName: 'ada', trigger: 'streamStarted' });
    // Nothing the action did is an event: another look at the server starts nothing.
    await t.runtime.pollSessions(server);
    await t.automations.idle();
    expect(runs(r.id)).toHaveLength(1);
    expect(JSON.stringify(runs(r.id))).not.toMatch(/203\.0\.113|device-secret/);
  });

  it('knows whether a stream is converted, and only the ones a rule describes fire', async () => {
    const r = await make({
      trigger: 'streamStarted',
      conditions: { delivery: 'converted' },
      actions: [{ kind: 'notify' }],
    });
    await mode(r.id, 'act');
    media.sessions.push(stream('b2', 'bo', 'Direct One'));
    media.sessions.push(
      stream('b3', 'bo', 'Converted One', { playMethod: 'videoTranscode', transcoding: true }),
    );
    await t.runtime.pollSessions(server);
    await t.automations.idle();
    expect(runs(r.id)).toHaveLength(1);
    expect(runs(r.id)[0]!.cause).toMatchObject({
      kind: 'stream',
      title: 'Converted One',
      delivery: 'converted',
    });
    expect(sent).toHaveLength(1);
  });
});

describe('limits', () => {
  it('keeps quiet for the same person for the cool-down and says how often it did', async () => {
    const r = await make({ actions: [{ kind: 'notify' }], limits: { cooldownMin: 60 } });
    await mode(r.id, 'act');
    for (let i = 0; i < 4; i++) raise(ada, 'high', adaPlays);
    raise(bo, 'high', [boPlay]);
    await t.automations.idle();
    const rows = runs(r.id);
    expect(
      rows
        .filter((x) => x.outcome === 'fired')
        .map((x) => x.personName)
        .sort(),
    ).toEqual(['ada', 'bo']);
    const held = rows.filter((x) => x.outcome === 'held');
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ held: 'cooldown', count: 3, personName: 'ada' });
    expect(sent).toHaveLength(2);
  });

  it('holds a rule to its daily cap, and all rules to an hourly cap', async () => {
    const day = await make({ name: 'Capped', actions: [], limits: { cooldownMin: 1, maxPerDay: 2 } });
    await mode(day.id, 'act');
    const people = [ada, bo];
    // Three people-less events are impossible, so use the same person with the cool-down moved out of the way.
    for (let i = 0; i < 3; i++) {
      raise(people[i % 2]!, 'high', adaPlays);
      await t.automations.idle();
      t.db
        .update(automationRuns)
        .set({ at: iso(NOW - 5 * MIN) })
        .where(eq(automationRuns.ruleId, day.id))
        .run();
    }
    expect(runs(day.id).filter((x) => x.outcome === 'fired')).toHaveLength(2);
    expect(runs(day.id).find((x) => x.outcome === 'held')).toMatchObject({ held: 'ruleLimit' });
    t.db.delete(automationRuns).run();
    t.db.delete(automationRules).run();
    t.automations.saveSettings({ perHour: 1 });
    const all = await make({ name: 'All', actions: [], limits: { cooldownMin: 1 } });
    await mode(all.id, 'act');
    raise(ada, 'high', adaPlays);
    raise(bo, 'high', [boPlay]);
    await t.automations.idle();
    expect(
      runs(all.id)
        .map((x) => `${x.outcome}:${x.held ?? ''}`)
        .sort(),
    ).toEqual(['fired:', 'held:globalLimit']);
  });

  it('never fires on a signal marked as expected, nor on one that is history', async () => {
    const r = await make({ actions: [{ kind: 'notify' }] });
    await mode(r.id, 'act');
    raise(ada, 'high', adaPlays, { status: 'expected' });
    raise(bo, 'high', [boPlay], { lastAt: iso(NOW - 8 * HOUR) });
    await t.automations.idle();
    expect(sent).toHaveLength(0);
    expect(runs(r.id).map((x) => `${x.outcome}:${x.held}`)).toEqual(['held:expected']);
  });

  it('turns a signal that was marked as expected between raising and acting into no action', async () => {
    const r = await make({ actions: [{ kind: 'notify' }] });
    await mode(r.id, 'act');
    const row = raise(ada, 'high', adaPlays);
    // The admin marks it before the queue gets to it.
    t.db.update(signals).set({ status: 'expected' }).where(eq(signals.id, row.id)).run();
    await t.automations.idle();
    expect(sent).toHaveLength(0);
  });

  it('bounds the queue: a flood is dropped and counted, not kept', async () => {
    const r = await make({ actions: [], limits: { cooldownMin: 1, maxPerDay: 200 } });
    await mode(r.id, 'watch');
    for (let i = 0; i < 260; i++) raise(ada, 'high', adaPlays);
    await t.automations.idle();
    const overview = (await send(admin, 'GET', '/api/automations')).json();
    expect(overview.dropped).toBeGreaterThanOrEqual(60);
  });
});

describe('what a rule would have done', () => {
  it('tries a rule on the plays of the last days with its limits, and writes nothing', async () => {
    // Bo started converted streams at night on three days, twice in one evening; one direct.
    const night = (daysAgo: number, hour: number, delivery: string) => {
      const at = new Date(NOW - daysAgo * DAY);
      at.setUTCHours(hour, 0, 0, 0);
      return play('bo', NOW - at.getTime(), 30, {
        playMethod: delivery,
        transcoding: delivery === 'videoTranscode',
      });
    };
    night(5, 23, 'videoTranscode');
    night(5, 23, 'videoTranscode');
    night(3, 1, 'videoTranscode');
    night(2, 12, 'videoTranscode');
    night(1, 23, 'directPlay');
    const before = runs().length;
    const res = await send(admin, 'POST', '/api/automations/preview', {
      definition: {
        trigger: 'streamStarted',
        conditions: { delivery: 'converted', hours: { from: 22, to: 6 }, tz: 0 },
        actions: [{ kind: 'notify' }],
      },
      limits: { cooldownMin: 60, maxPerDay: 10 },
      days: 30,
    });
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r).toMatchObject({
      matched: 3,
      wouldFire: 2,
      held: { cooldown: 1, ruleLimit: 0 },
      partial: false,
    });
    expect(r.samples).toHaveLength(2);
    expect(r.perDay).toHaveLength(30);
    expect(r.perDay.reduce((a: number, b: number) => a + b, 0)).toBe(2);
    expect(runs()).toHaveLength(before);
    expect(JSON.stringify(r)).not.toMatch(/203\.0\.113/);
  });

  it('tries a rule on the signals that were raised, and leaves out the ones marked as expected', async () => {
    raise(ada, 'high', adaPlays, { detectedAt: iso(NOW - 2 * DAY), lastAt: iso(NOW - 2 * DAY) });
    raise(ada, 'low', adaPlays, { detectedAt: iso(NOW - 3 * DAY), lastAt: iso(NOW - 3 * DAY), key: 'low' });
    raise(bo, 'high', [boPlay], {
      detectedAt: iso(NOW - 4 * DAY),
      lastAt: iso(NOW - 4 * DAY),
      status: 'expected',
    });
    raise(bo, 'high', [boPlay], { detectedAt: iso(NOW - 40 * DAY), lastAt: iso(NOW - 40 * DAY), key: 'old' });
    const r = (
      await send(admin, 'POST', '/api/automations/preview', {
        definition: { trigger: 'signalRaised', conditions: { minConfidence: 'medium' }, actions: [] },
        limits: {},
        days: 30,
      })
    ).json();
    expect(r).toMatchObject({ looked: 2, matched: 1, wouldFire: 1, expected: 1 });
    expect(r.samples[0].cause).toMatchObject({ kind: 'signal', confidence: 'high' });
  });

  it('is bounded: days from 7 to 90, and a rate limit', async () => {
    const body = (days: number) => ({ definition: { trigger: 'signalRaised' }, limits: {}, days });
    expect((await send(admin, 'POST', '/api/automations/preview', body(3))).statusCode).toBe(400);
    expect((await send(admin, 'POST', '/api/automations/preview', body(91))).statusCode).toBe(400);
    expect((await send(admin, 'POST', '/api/automations/preview', body(90))).statusCode).toBe(200);
  });
});

describe('the log, and who is who', () => {
  it('shows the overview with a day-by-day count, and pages the log', async () => {
    const r = await make({ actions: [], limits: { cooldownMin: 1 } });
    await mode(r.id, 'watch');
    raise(ada, 'high', adaPlays);
    raise(bo, 'high', [boPlay]);
    await t.automations.idle();
    const o = (await send(admin, 'GET', '/api/automations?tz=60')).json();
    expect(o.rules).toHaveLength(1);
    expect(o.rules[0]).toMatchObject({ mode: 'watch', tested: false, reaches: false });
    expect(o.rules[0].perDay).toHaveLength(30);
    expect(o.rules[0].perDay.at(-1)).toEqual([0, 2, 0]);
    expect(o.days.at(-1).counts).toEqual([0, 2, 0]);
    expect(o.runs).toHaveLength(2);
    const older = (await send(admin, 'GET', `/api/automations/runs?before=${o.runs[0].id}&limit=1`)).json();
    expect(older.runs).toHaveLength(1);
    expect(older.runs[0].id).toBeLessThan(o.runs[0].id);
  });

  it('forgets a person with their log, and a rule about them is turned off, never widened to everyone', async () => {
    const r = await make({ actions: [{ kind: 'notify' }], conditions: { people: [bo] } });
    await mode(r.id, 'act');
    raise(bo, 'high', [boPlay]);
    await t.automations.idle();
    expect(runs(r.id)).toHaveLength(1);
    expect((await send(admin, 'DELETE', `/api/people/${bo}`)).statusCode).toBe(200);
    expect(runs(r.id)).toHaveLength(0);
    const after = t.db.select().from(automationRules).where(eq(automationRules.id, r.id)).get()!;
    expect(after.mode).toBe('off');
    expect(after.conditions.people).toEqual([]);
    expect(t.db.select().from(viewers).where(eq(viewers.id, bo)).get()).toBeUndefined();
  });

  it('keeps the log for the days it says and no more than its cap, and a deleted rule takes its log', async () => {
    const r = await make({ actions: [] });
    await mode(r.id, 'watch');
    raise(ada, 'high', adaPlays);
    await t.automations.idle();
    t.db
      .update(automationRuns)
      .set({ at: iso(NOW - 100 * DAY) })
      .run();
    raise(bo, 'high', [boPlay]);
    await t.automations.idle();
    t.automations.prune();
    expect(runs(r.id).map((x) => x.personName)).toEqual(['bo']);
    expect(MAX_RUNS).toBe(20_000);
    expect((await send(admin, 'DELETE', `/api/automations/${r.id}`)).statusCode).toBe(200);
    expect(runs()).toHaveLength(0);
    expect((await send(admin, 'DELETE', `/api/automations/${r.id}`)).statusCode).toBe(404);
  });

  it('returns a rule about the person who stays to watching when another account is merged into them', async () => {
    const second = (
      await send(admin, 'POST', '/api/instances', {
        adapter: 'fakemedia',
        name: 'Second Server',
        baseUrl: 'http://svc2.example.test',
        fields: { apiKey: FAKE_KEY },
      })
    ).json().id as string;
    t.db
      .insert(streamHistory)
      .values({
        instanceId: second,
        sessionId: 'x-bo2',
        user: 'bo-on-two',
        title: 'Example Film',
        mediaType: 'movie',
        startedAt: iso(NOW - HOUR),
        lastSeenAt: iso(NOW),
        playedMs: 600_000,
      })
      .run();
    const other = (await people()).get('bo-on-two')!;
    expect(other).toBeGreaterThan(0);
    const body = [{ kind: 'end', reason: 'This account looks shared.' }];
    const r = await make({ actions: body, conditions: { people: [bo] } });
    trust(r.id);
    expect((await mode(r.id, 'act', true)).statusCode).toBe(200);
    expect((await send(admin, 'POST', '/api/people/merge', { into: bo, from: other })).statusCode).toBe(200);
    // It is about more accounts than the admin confirmed it for: it watches until it is tried again.
    const after = (await send(admin, 'GET', '/api/automations')).json().rules[0];
    expect(after).toMatchObject({ mode: 'watch', tested: false });
    expect(after.definition.conditions.people).toEqual([bo]);
  });

  it('keeps no more than fifty rules', async () => {
    for (let i = 0; i < 50; i++) await make({ actions: [] });
    const res = await send(admin, 'POST', '/api/automations', {
      name: 'One too many',
      definition: { trigger: 'signalRaised' },
      limits: {},
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('tooManyRules');
  });
});

describe('the detection pass starts rules, as it does for the page', () => {
  it('raises a signal from the plays and a watching rule writes what it would have done', async () => {
    // Lisbon is Ada's home (six days of plays); two streams open now are in Lisbon and in Berlin.
    for (let d = 12; d >= 7; d--)
      play('ada', d * DAY, 60, {
        geoKind: 'public',
        country: 'PT',
        region: 'Lisbon',
        city: 'Lisbon',
        lat: 38.72,
        lon: -9.14,
        accuracyKm: 20,
      });
    t.db
      .update(streamHistory)
      .set({
        geoKind: 'public',
        country: 'PT',
        region: 'Lisbon',
        city: 'Lisbon',
        lat: 38.72,
        lon: -9.14,
        accuracyKm: 20,
      })
      .where(eq(streamHistory.id, adaPlays[0]!))
      .run();
    t.db
      .update(streamHistory)
      .set({
        geoKind: 'public',
        country: 'DE',
        region: 'Berlin',
        city: 'Berlin',
        lat: 52.52,
        lon: 13.4,
        accuracyKm: 25,
      })
      .where(eq(streamHistory.id, adaPlays[1]!))
      .run();
    (t.signals as unknown as { env: { available: () => unknown } }).env.available = () => ({
      places: true,
      networks: true,
    });
    const r = await make({
      name: 'Far apart',
      actions: [{ kind: 'notify' }],
      conditions: { minConfidence: 'low' },
    });
    await t.signals.run({ full: true });
    await t.automations.idle();
    const rows = runs(r.id).filter((x) => x.personName === 'ada');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ outcome: 'watched', trigger: 'signalRaised' });
    expect(rows[0]!.cause).toMatchObject({ kind: 'signal' });
    expect(sent).toHaveLength(0);
  });
});

describe('a test that did not look far enough', () => {
  const ending = [{ kind: 'end', reason: 'This account looks shared.' }];
  const body = (trigger: string, actions: object[]) => ({ trigger, conditions: {}, actions });

  it('counts only the days it really covered, and says so', async () => {
    const r = await make({ actions: ending });
    oldInstall(10);
    try {
      const p = t.automations.preview({ definition: body('signalRaised', ending), limits: {} }, 30, 0, r.id);
      expect(p.coveredDays).toBe(10);
      expect(p.partial).toBe(false);
      const res = await mode(r.id, 'act', true);
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('testFirst');
      // A rule that only tells you needs no test at all.
      const tell = await make({ actions: [{ kind: 'notify' }] });
      expect((await mode(tell.id, 'act')).statusCode).toBe(200);
    } finally {
      oldInstall();
    }
    const again = t.automations.preview(
      { definition: body('signalRaised', ending), limits: {} },
      30,
      0,
      r.id,
    );
    expect(again.coveredDays).toBeGreaterThanOrEqual(30);
    expect((await mode(r.id, 'act', true)).statusCode).toBe(200);
  });

  it('does not count the years an import reaches back as days Wardarr looked', async () => {
    const r = await make({ actions: ending });
    oldInstall(10);
    const at = iso(NOW - 200 * DAY);
    t.db
      .insert(streamHistory)
      .values({
        instanceId: server,
        sessionId: 'imported-old',
        user: 'zed',
        title: 'Example Film',
        mediaType: 'movie',
        startedAt: at,
        lastSeenAt: at,
        endedAt: at,
        playedMs: 0,
        source: 'import',
        importId: 3,
      })
      .run();
    try {
      const p = t.automations.preview({ definition: body('signalRaised', ending), limits: {} }, 30, 0, r.id);
      expect(p.coveredDays).toBe(10);
    } finally {
      oldInstall();
      t.db.delete(streamHistory).where(eq(streamHistory.sessionId, 'imported-old')).run();
    }
  });

  it('does not count a test that had to stop at its newest rows as a test of the window', async () => {
    const watch = [{ kind: 'message', text: 'Please close one.' }];
    const r = await make({ trigger: 'streamStarted', actions: watch });
    const started = iso(NOW - 2 * DAY);
    const rows = Array.from({ length: 20_000 }, (_, i) => ({
      instanceId: server,
      sessionId: `bulk${i}`,
      user: 'zed',
      title: 'Example Film',
      mediaType: 'movie' as const,
      startedAt: iso(NOW - 2 * DAY + i * 1000),
      lastSeenAt: started,
      endedAt: started,
      playedMs: 60_000,
    }));
    for (let i = 0; i < rows.length; i += 1000)
      t.db
        .insert(streamHistory)
        .values(rows.slice(i, i + 1000))
        .run();
    const p = t.automations.preview({ definition: body('streamStarted', watch), limits: {} }, 30, 0, r.id);
    expect(p.partial).toBe(true);
    expect(p.coveredDays).toBeLessThan(3);
    expect((await mode(r.id, 'act', true)).json().error).toBe('testFirst');
  });
});

describe('settings take a real switch', () => {
  it('refuses a switch that is not true or false, and keeps automations as they were', async () => {
    await send(admin, 'PUT', '/api/automations/settings', { enabled: false });
    for (const enabled of [0, 'false', null, 'no']) {
      const res = await send(admin, 'PUT', '/api/automations/settings', { enabled });
      expect(res.statusCode, String(enabled)).toBe(400);
    }
    expect(t.automations.settings().enabled).toBe(false);
    expect(
      (await send(admin, 'PUT', '/api/automations/settings', { enabled: true })).json().settings.enabled,
    ).toBe(true);
  });
});

describe('the test is rate limited', () => {
  // Last: the limit is for the whole minute, so what comes after it would be limited too.
  it('answers 429 after twenty tests in a minute', async () => {
    const one = () =>
      send(admin, 'POST', '/api/automations/preview', {
        definition: { trigger: 'signalRaised', conditions: {}, actions: [] },
        limits: {},
      });
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await one()).statusCode);
    expect(codes).toContain(429);
    expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(20);
  });
});
