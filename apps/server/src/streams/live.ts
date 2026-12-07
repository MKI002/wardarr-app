// Watching → Now: every current stream with how it is delivered and the
// minutes of this play so far, and the few things an admin may do to a stream.
// Everything here is admin only. The player address is shown only as the play
// keeps it (the privacy setting decides what that is), never as the server
// just reported it, and an action is written down whether it worked or not.
import {
  AdapterError,
  cleanMessage,
  ControlStepError,
  isSessionId,
  minuteOf,
  reportsBuffering,
  type ControlAction,
  type StreamSession,
} from '@wardarr/core';
import { and, desc, gte, inArray, isNull, lt, lte } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { streamActions, streamHistory, streamSamples } from '../db/schema.js';
import { HttpError, parse } from '../http/validate.js';
import { streamArtworkUrl } from '../images/streams.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import type { EventBus } from '../events/bus.js';

/** The minutes of a play the strip shows: the last six hours at most, so a long film stays small. */
const TIMELINE_MINUTES = 360;
/** Actions are kept this long. */
const KEEP_ACTIONS_DAYS = 365;
const KEEP_ACTIONS_ROWS = 5000;
const SHOWN_ACTIONS = 10;

/** One minute of a play: [minute, kbps or null, state 0 playing / 1 paused / 2 buffering, method code or null]. */
export type TimelineSample = [number, number | null, number, number | null];

export interface LiveSession extends Omit<StreamSession, 'artwork' | 'address' | 'deviceId' | 'item'> {
  /** `<server>:<session>`, stable while the stream runs. */
  key: string;
  instanceId: string;
  instanceName: string;
  adapter: string;
  artwork: string | null;
  /** As this play keeps it; absent when the server did not say or the privacy setting keeps none. */
  address: string | null;
  /** When Wardarr first saw this play, and its minutes since (until the last six hours). */
  startedAt: string | null;
  timeline: TimelineSample[];
  /** The server tells buffering apart from playing. */
  reportsBuffering: boolean;
}

export interface LiveServer {
  id: string;
  name: string;
  adapter: string;
  status: string;
  streams: number;
  /** Sum of what the streams use now; null when no stream of this server says its rate. */
  kbps: number | null;
  /** How many of the streams said their rate. */
  kbpsFrom: number;
  /** What can be done to a stream of this server. */
  canMessage: boolean;
  canEnd: boolean;
}

export interface ActionRow {
  id: number;
  at: string;
  actor: string;
  instanceName: string;
  action: ControlAction;
  viewer: string;
  title: string;
  text: string | null;
  result: 'sent' | 'failed';
  error: string | null;
  /** The reason was shown on the player but the stream was not stopped. */
  partial: boolean;
}

/** What the admin saw when the dialog opened: the action only goes ahead if the stream still is that. */
export interface Expected {
  title: string;
  subtitle: string | null;
  /** Who watches: on Jellyfin and Emby another user can take over a device and play the same title. */
  user: string;
  /** When Wardarr first saw this play, as the live view said; null when it had not recorded it yet. */
  startedAt: string | null;
}

/** Titles and names are cut here, so what the page shows is what the action compares. */
export const MAX_TEXT = 300;
const cap = (text: string) => text.slice(0, MAX_TEXT);

/** The stream is not (or no longer) the one the admin saw: nothing was sent. */
class Refused extends Error {
  constructor(readonly code: 'sessionGone' | 'sessionChanged') {
    super(code);
  }
}

export class LiveService {
  /** Actions on their way (server, session, action): a second one for the same is turned away. */
  private readonly inFlight = new Set<string>();
  /** Actions per admin in the last minute, for the limit; at most one entry per admin. */
  private readonly recent = new Map<string, number[]>();

  constructor(
    private readonly db: Db,
    private readonly runtime: InstanceRuntime,
    private readonly bus: EventBus,
    private readonly now: () => Date = () => new Date(),
  ) {}

  view(): { servers: LiveServer[]; sessions: LiveSession[]; actions: ActionRow[] } {
    const snaps = this.runtime
      .snapshots()
      .filter(({ row, def }) => row.enabled && def.capabilities.includes('sessions'));
    const open = this.openPlays(snaps.filter((s) => s.snapshot.sessions?.length).map((s) => s.row.id));
    const nowMinute = minuteOf(this.now().getTime());
    const samples = this.samples(
      [...open.values()].map((p) => p.id),
      nowMinute - TIMELINE_MINUTES,
    );
    const sessions: LiveSession[] = [];
    const servers: LiveServer[] = [];
    for (const { row, def, snapshot } of snaps) {
      const control = this.runtime.adapter(row.id)?.adapter.control;
      const list = snapshot.sessions ?? [];
      const rates = list.filter((s) => s.state !== 'paused' && s.targetKbps !== undefined);
      servers.push({
        id: row.id,
        name: row.name,
        adapter: def.id,
        status: snapshot.status,
        streams: list.length,
        kbps: rates.length ? rates.reduce((sum, s) => sum + (s.targetKbps ?? 0), 0) : null,
        kbpsFrom: rates.length,
        canMessage: !!control?.message,
        canEnd: !!control?.end,
      });
      for (const s of list) {
        // Home never needs these: the id is the server's, the address is read from the play below.
        const { address: _a, deviceId: _d, item: _i, artwork, ...rest } = s;
        const play = open.get(`${row.id}\u0000${s.id}\u0000${s.title}`);
        sessions.push({
          ...rest,
          title: cap(s.title),
          subtitle: s.subtitle === undefined ? undefined : cap(s.subtitle),
          user: cap(s.user),
          key: `${row.id}:${s.id}`,
          instanceId: row.id,
          instanceName: row.name,
          adapter: def.id,
          artwork: streamArtworkUrl(row.id, artwork),
          address: play?.address ?? null,
          startedAt: play?.startedAt ?? null,
          timeline: play ? (samples.get(play.id) ?? []) : [],
          reportsBuffering: reportsBuffering(def.id),
        });
      }
    }
    return { servers, sessions, actions: this.actions() };
  }

  /** Open plays by server, session and title, the way the recorder tells them apart. */
  private openPlays(instanceIds: string[]) {
    const out = new Map<string, { id: number; address: string | null; startedAt: string }>();
    if (!instanceIds.length) return out;
    const rows = this.db
      .select({
        id: streamHistory.id,
        instanceId: streamHistory.instanceId,
        sessionId: streamHistory.sessionId,
        title: streamHistory.title,
        address: streamHistory.address,
        startedAt: streamHistory.startedAt,
      })
      .from(streamHistory)
      .where(and(inArray(streamHistory.instanceId, instanceIds), isNull(streamHistory.endedAt)))
      .all();
    for (const r of rows)
      out.set(`${r.instanceId}\u0000${r.sessionId}\u0000${r.title}`, {
        id: r.id,
        address: r.address,
        startedAt: r.startedAt,
      });
    return out;
  }

  private samples(playIds: number[], sinceMinute: number) {
    const out = new Map<number, TimelineSample[]>();
    if (!playIds.length) return out;
    const rows = this.db
      .select()
      .from(streamSamples)
      .where(and(inArray(streamSamples.playId, playIds), gte(streamSamples.minute, sinceMinute)))
      .orderBy(streamSamples.minute)
      .all();
    for (const r of rows) {
      const list = out.get(r.playId) ?? [];
      list.push([r.minute, r.kbps, r.state, r.method]);
      out.set(r.playId, list);
    }
    return out;
  }

  actions(limit = SHOWN_ACTIONS): ActionRow[] {
    return this.db
      .select()
      .from(streamActions)
      .orderBy(desc(streamActions.id))
      .limit(Math.min(Math.max(limit, 1), 50))
      .all()
      .map((r) => ({
        id: r.id,
        at: r.at,
        actor: r.actorName,
        instanceName: r.instanceName,
        action: r.action as ControlAction,
        viewer: r.viewer,
        title: r.title,
        text: r.text,
        result: r.result as 'sent' | 'failed',
        error: r.error,
        partial: r.partial,
      }));
  }

  /** At most this many actions per admin and minute. */
  static readonly LIMIT_PER_MINUTE = 10;

  private limited(actor: string): boolean {
    const t = this.now().getTime();
    const mine = (this.recent.get(actor) ?? []).filter((at) => t - at >= 0 && t - at < 60_000);
    if (mine.length >= LiveService.LIMIT_PER_MINUTE) {
      this.recent.set(actor, mine);
      return true;
    }
    mine.push(t);
    this.recent.set(actor, mine);
    // Admins who stopped acting do not stay in memory.
    if (this.recent.size > 100)
      for (const [k, v] of this.recent) if (!v.some((at) => t - at < 60_000)) this.recent.delete(k);
    return false;
  }

  /**
   * Sends a message to a stream, or ends it (with an optional reason the viewer
   * sees as playback stops). The stream must be the one the admin saw: a player
   * keeps its session id from one play to the next, so the title (and the start
   * of the play) must still match. Text and id are checked here and again by the adapter.
   */
  async act(
    actor: { id: string; name: string },
    instanceId: string,
    sessionId: string,
    action: ControlAction,
    rawText: string | undefined,
    expected: Expected,
  ): Promise<void> {
    if (!isSessionId(sessionId)) throw new HttpError(400, 'invalidInput');
    const text = rawText === undefined || rawText === '' ? undefined : cleanMessage(rawText);
    if (text === null || (action === 'message' && text === undefined))
      throw new HttpError(400, 'invalidText');
    const snap = this.runtime.snapshots().find(({ row }) => row.id === instanceId && row.enabled);
    const entry = this.runtime.adapter(instanceId);
    if (!snap || !entry) throw new HttpError(404, 'notFound');
    const session = snap.snapshot.sessions?.find((s) => s.id === sessionId);
    // The stream may have ended while the admin read the dialog.
    if (!session) throw new HttpError(409, 'sessionGone');
    // ... or the player may have started something else, or somebody else may have taken the
    // device over, under the same session id. The start of the play is known only if Wardarr
    // had recorded it when the dialog opened; without it, title, episode and viewer are the guard.
    const play = this.openPlays([instanceId]).get(`${instanceId}\u0000${sessionId}\u0000${session.title}`);
    if (!same(session, expected) || (expected.startedAt !== null && play?.startedAt !== expected.startedAt))
      throw new HttpError(409, 'sessionChanged');
    // A player that ignores remote commands would accept them and show nothing.
    if (session.controllable === false) throw new HttpError(422, 'notControllable');
    const control = entry.adapter.control;
    const run = action === 'message' ? control?.message : control?.end;
    if (!run) throw new HttpError(422, 'unsupported');
    // An open circuit means nothing can be sent, and nothing is: this is not an attempt.
    if (entry.gate.isOpen) throw new HttpError(502, 'controlFailed', { kind: 'unreachable', sent: false });
    const flight = `${instanceId}\u0000${sessionId}\u0000${action}`;
    if (this.inFlight.has(flight)) throw new HttpError(409, 'actionRunning');
    if (this.limited(actor.id)) throw new HttpError(429, 'tooManyRequests', { retryAfter: 60 });

    this.inFlight.add(flight);
    let error: string | null = null;
    let partial = false;
    let attempted = false;
    try {
      await entry.gate.run(async () => {
        // The snapshot can be seconds old and this call may have queued behind slow reads: ask the
        // server for the streams now, inside the limit, and check once more right before sending.
        const now = entry.adapter.sessions ? await entry.adapter.sessions() : snap.snapshot.sessions;
        const current = now?.find((x) => x.id === sessionId);
        if (!current) throw new Refused('sessionGone');
        if (!same(current, expected) || current.controllable === false) throw new Refused('sessionChanged');
        attempted = true;
        return action === 'message' ? control!.message!(sessionId, text!) : control!.end!(sessionId, text);
      });
    } catch (err) {
      if (err instanceof Refused) throw new HttpError(409, err.code);
      error = err instanceof AdapterError ? err.kind : 'failed';
      partial = err instanceof ControlStepError;
      // The streams could not even be read: nothing was sent, so there is nothing to log.
      if (!attempted) throw new HttpError(502, 'controlFailed', { kind: error, sent: false });
    } finally {
      this.inFlight.delete(flight);
    }
    // The command already reached the server: the log must not turn that into a 500.
    try {
      this.record(actor, snap.row.id, snap.row.name, action, session, text ?? null, error, partial);
    } catch {
      // The action stands; only its log line is missing.
    }
    // Try to read again before answering, so the page's next fetch is as fresh as can be (a read
    // that is already running is not waited for).
    try {
      await this.runtime.pollSessions(instanceId);
    } catch {
      // The next scheduled read catches up.
    }
    this.bus.publish({ type: 'streams.updated', audience: 'admin' });
    if (error) throw new HttpError(502, 'controlFailed', { kind: error, partial });
  }

  private record(
    actor: { id: string; name: string },
    instanceId: string,
    instanceName: string,
    action: ControlAction,
    session: StreamSession,
    text: string | null,
    error: string | null,
    partial: boolean,
  ): void {
    const at = this.now();
    this.db
      .insert(streamActions)
      .values({
        at: at.toISOString(),
        actorId: actor.id,
        actorName: actor.name.slice(0, 80),
        instanceId,
        instanceName,
        action,
        viewer: session.user.slice(0, 120),
        title: session.title.slice(0, 200),
        text,
        result: error ? 'failed' : 'sent',
        error,
        partial,
      })
      .run();
    // A year, and never more than a few thousand rows.
    const cutoff = new Date(at.getTime() - KEEP_ACTIONS_DAYS * 86_400_000).toISOString();
    this.db.delete(streamActions).where(lt(streamActions.at, cutoff)).run();
    const oldest = this.db
      .select({ id: streamActions.id })
      .from(streamActions)
      .orderBy(desc(streamActions.id))
      .limit(1)
      .offset(KEEP_ACTIONS_ROWS)
      .get();
    if (oldest) this.db.delete(streamActions).where(lte(streamActions.id, oldest.id)).run();
  }
}

/** Whether a stream is what the dialog showed: title, episode and viewer. */
function same(s: StreamSession, e: Expected): boolean {
  return (
    cap(s.title) === e.title &&
    (s.subtitle === undefined ? null : cap(s.subtitle)) === e.subtitle &&
    cap(s.user) === e.user
  );
}

const instanceId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
const confirmed = z.literal(true, { message: 'confirm' });
/** What the dialog showed, so a stream that changed underneath it is not acted on. */
const expected = {
  // Can be empty: a server may report a stream without a title.
  expectedTitle: z.string().max(MAX_TEXT),
  expectedUser: z.string().max(MAX_TEXT),
  expectedSubtitle: z.string().max(MAX_TEXT).nullable().default(null),
  expectedStartedAt: z.string().max(40).nullable().default(null),
};
const expectedOf = (b: {
  expectedTitle: string;
  expectedUser: string;
  expectedSubtitle: string | null;
  expectedStartedAt: string | null;
}): Expected => ({
  title: b.expectedTitle,
  user: b.expectedUser,
  subtitle: b.expectedSubtitle,
  startedAt: b.expectedStartedAt,
});

export function registerLiveRoutes(app: FastifyInstance, deps: { live: LiveService }): void {
  const { live } = deps;

  // Admin only (the default): addresses and control never reach a normal user.
  app.get('/api/streams/live', { config: { access: 'admin' } }, async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return live.view();
  });

  app.get('/api/streams/actions', { config: { access: 'admin' } }, async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) }), req.query);
    return { actions: live.actions(q.limit) };
  });

  // Acting on a stream is rate limited by address on top of the per-admin limit in the service.
  const limit = { access: 'admin' as const, rateLimit: { max: 30, timeWindow: '1 minute' } };

  app.post<{ Params: { instanceId: string; sessionId: string } }>(
    '/api/streams/sessions/:instanceId/:sessionId/message',
    { config: limit },
    async (req) => {
      const p = parse(z.object({ instanceId, sessionId: z.string().min(1).max(128) }), req.params);
      const body = parse(z.object({ text: z.string().max(2000), confirm: confirmed, ...expected }), req.body);
      await live.act(
        { id: req.user!.id, name: req.user!.displayName ?? req.user!.username },
        p.instanceId,
        p.sessionId,
        'message',
        body.text,
        expectedOf(body),
      );
      return { ok: true };
    },
  );

  app.post<{ Params: { instanceId: string; sessionId: string } }>(
    '/api/streams/sessions/:instanceId/:sessionId/end',
    { config: limit },
    async (req) => {
      const p = parse(z.object({ instanceId, sessionId: z.string().min(1).max(128) }), req.params);
      const body = parse(
        z.object({ reason: z.string().max(2000).optional(), confirm: confirmed, ...expected }),
        req.body,
      );
      await live.act(
        { id: req.user!.id, name: req.user!.displayName ?? req.user!.username },
        p.instanceId,
        p.sessionId,
        'end',
        body.reason,
        expectedOf(body),
      );
      return { ok: true };
    },
  );
}
