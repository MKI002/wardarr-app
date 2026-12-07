// Pause while streaming. When people watch on a media server, Wardarr pauses
// download clients and transcode nodes, or limits a client's speed, and lets
// them go once playback has ended and the resume delay has passed.
//
// Wardarr only ever undoes what it did itself. It remembers what it paused
// or limited (and the limit that was there before), and checks each time
// whether that is still so: a client someone resumed by hand, a limit
// someone changed, or a node someone switched back on is theirs again, and
// Wardarr stays out of it until the playback has ended. SABnzbd is paused
// with a timer that Wardarr renews, so a pause ends by itself if Wardarr
// stops.
import {
  AdapterError,
  countingStreams,
  holdStep,
  normalizePlaybackConfig,
  defaultPlaybackTarget,
  yieldEnds,
  type AdapterDefinition,
  type DownloadThrottle,
  type PlaybackPauseConfig,
  type PlaybackTargetConfig,
  type StreamSession,
  type TranscodeNode,
} from '@wardarr/core';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/index.js';
import { playbackPause } from '../db/schema.js';
import type { EventBus } from '../events/bus.js';
import type { InstanceRuntime } from '../instances/runtime.js';

const JOB = 'playback:pause';
/** As often as the media servers are asked who is playing. */
const TICK_MS = 10_000;
/** SABnzbd's timed pause; renewed while playback goes on. */
export const PAUSE_MINUTES = 10;
/** Renew the timed pause when less than this is left. */
const RENEW_BELOW_MINUTES = 7;
export const KEEP_EPISODES = 50;
/** Episodes older than this are dropped. */
export const KEEP_EPISODE_DAYS = 90;
const MINUTE = 60_000;
const DAY = 86_400_000;

export type HeldThing =
  | { kind: 'pause'; until: string }
  | { kind: 'limit'; previous: number | null; set: number }
  | { kind: 'nodes'; nodes: string[]; skip: string[] };

/** Why Wardarr stays out of a connection for the current playback. */
export type YieldReason = 'resumedByHand' | 'changedOutside' | 'alreadyPaused' | 'alreadyLimited';

export interface TargetState {
  held: HeldThing | null;
  /** When the hold began. */
  since: string | null;
  lastMatchAt: string | null;
  yielded: boolean;
  yieldReason: YieldReason | null;
  error: { at: string; kind: string; while: 'pause' | 'resume' } | null;
}

export interface Episode {
  start: string;
  end: string | null;
  /** Connections Wardarr held, by id, with their names when it held them. */
  targets: Array<{ id: string; name: string; adapter: string }>;
  /** Most counting streams at once. */
  peak: number;
  endedBy: 'playback' | 'hand' | 'settings' | null;
}

interface State {
  targets: Record<string, TargetState>;
  episodes: Episode[];
}

const EMPTY: State = { targets: {}, episodes: [] };

const emptyTarget = (): TargetState => ({
  held: null,
  since: null,
  lastMatchAt: null,
  yielded: false,
  yieldReason: null,
  error: null,
});

const kindOf = (err: unknown) => (err instanceof AdapterError ? err.kind : 'badResponse');

/** Two speed limits are the same when they differ by the rounding a client does. */
const sameLimit = (a: number | null, b: number) => a !== null && Math.abs(a - b) <= Math.max(4096, b * 0.03);

type TargetKind = 'downloader' | 'transcoder';

interface Eligible {
  id: string;
  name: string;
  adapter: string;
  kind: TargetKind;
  enabled: boolean;
  status: string;
}

export interface StreamView {
  serverId: string;
  serverName: string;
  adapter: string;
  title: string;
  subtitle: string | null;
  user: string;
  state: StreamSession['state'];
  transcoding: boolean;
  remote: boolean | null;
  /** The connections this stream counts for. */
  countsFor: string[];
}

export class PlaybackPauseService {
  private running: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly runtime: InstanceRuntime,
    private readonly bus: EventBus,
    private readonly log: FastifyBaseLogger,
    private readonly now: () => number = () => Date.now(),
  ) {
    runtime.onReload(() => this.reschedule());
    // A stream that starts shows within one session poll; act on it right away.
    runtime.onPolled((_row, _snapshot, fresh) => {
      if (fresh.has('sessions') && this.active()) void this.tick();
    });
  }

  // -------------------------------------------------------------- storage

  private row() {
    return this.db.select().from(playbackPause).where(eq(playbackPause.id, 1)).get();
  }

  configured(): boolean {
    return !!this.row();
  }

  config(): PlaybackPauseConfig {
    return normalizePlaybackConfig(this.row()?.config ?? {});
  }

  /** The times downloads were held back, newest first (the last {@link KEEP_EPISODES}), for Delivery's headroom chart. */
  heldEpisodes(): Episode[] {
    return this.state().episodes;
  }

  private state(): State {
    const s = (this.row()?.state ?? {}) as Partial<State>;
    return { targets: { ...(s.targets ?? {}) }, episodes: [...(s.episodes ?? [])] };
  }

  private save(patch: { config?: PlaybackPauseConfig; state?: State }): void {
    const current = this.row();
    const config = (patch.config ?? current?.config ?? this.config()) as unknown as Record<string, unknown>;
    const state = (patch.state ?? current?.state ?? EMPTY) as unknown as Record<string, unknown>;
    const updatedAt = new Date(this.now()).toISOString();
    this.db
      .insert(playbackPause)
      .values({ id: 1, config, state, updatedAt })
      .onConflictDoUpdate({ target: playbackPause.id, set: { config, state, updatedAt } })
      .run();
  }

  /** Something to do: the feature is on, or Wardarr still holds something to give back. */
  private active(): boolean {
    if (!this.row()) return false;
    if (this.config().enabled) return true;
    return Object.values(this.state().targets).some((t) => t.held);
  }

  private reschedule(): void {
    const scheduler = this.runtime.schedulerRef;
    if (!scheduler) return;
    if (this.active()) scheduler.schedule(JOB, TICK_MS, () => this.tick(), 2_000);
    else scheduler.cancel(JOB);
  }

  private publish(): void {
    this.bus.publish({ type: 'playback.updated', audience: 'admin' });
  }

  // ------------------------------------------------------------- settings

  async saveConfig(input: unknown): Promise<PlaybackPauseConfig> {
    const next = normalizePlaybackConfig(input);
    const known = new Set(this.eligible().map((e) => e.id));
    next.targets = Object.fromEntries(Object.entries(next.targets).filter(([id]) => known.has(id)));
    this.save({ config: next });
    this.reschedule();
    // A rule switched off lets go at once; a new one acts on the streams that play now.
    await this.tick();
    this.publish();
    return next;
  }

  // ------------------------------------------------------------- sources

  /** Download clients and transcode servers Wardarr can pause. */
  eligible(): Eligible[] {
    return this.runtime
      .snapshots()
      .filter(({ def }) => def.capabilities.includes('playbackPause'))
      .filter(({ def }) => def.category === 'downloader' || def.category === 'transcoder')
      .map(({ row, def, snapshot }) => ({
        id: row.id,
        name: row.name,
        adapter: def.id,
        kind: def.category === 'transcoder' ? ('transcoder' as const) : ('downloader' as const),
        enabled: row.enabled,
        status: snapshot.status,
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  }

  /** Media servers and the streams they report now. A server that is down plays nothing. */
  servers(config: PlaybackPauseConfig) {
    return this.runtime
      .snapshots()
      .filter(({ def }) => def.capabilities.includes('sessions'))
      .map(({ row, def, snapshot }) => {
        const reachable = row.enabled && (snapshot.status === 'ok' || snapshot.status === 'degraded');
        return {
          id: row.id,
          name: row.name,
          adapter: def.id,
          enabled: row.enabled,
          reachable,
          ignored: config.ignoredServers.includes(row.id),
          sessions: reachable ? (snapshot.sessions ?? []) : [],
        };
      });
  }

  private streams(config: PlaybackPauseConfig) {
    return this.servers(config)
      .filter((s) => !s.ignored)
      .flatMap((s) => s.sessions);
  }

  rule(config: PlaybackPauseConfig, id: string): PlaybackTargetConfig {
    return config.targets[id] ?? defaultPlaybackTarget();
  }

  // ---------------------------------------------------------------- loop

  /** One round: every connection is checked, held, renewed or let go. Never runs twice at once. */
  tick(opts: { resumeByHand?: boolean } = {}): Promise<void> {
    if (this.running) {
      // A "Resume now" waits for the round that runs, then runs its own.
      if (!opts.resumeByHand) return this.running;
      return this.running.then(() => this.tick(opts));
    }
    this.running = this.round(opts).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(opts: { resumeByHand?: boolean }): Promise<void> {
    if (!this.row()) return;
    const config = this.config();
    const state = this.state();
    const before = JSON.stringify(state);
    const now = this.now();
    const at = new Date(now).toISOString();
    const streams = this.streams(config);
    const eligible = this.eligible();
    const ids = new Set(eligible.map((e) => e.id));
    // Connections that were removed: nothing left to give back.
    for (const id of Object.keys(state.targets)) if (!ids.has(id)) delete state.targets[id];

    let peak = 0;
    await Promise.allSettled(
      eligible.map(async (e) => {
        const rule = this.rule(config, e.id);
        const ts = { ...emptyTarget(), ...state.targets[e.id] };
        const on = config.enabled && rule.enabled && e.enabled;
        const count = on ? countingStreams(streams, rule, config.countPaused) : 0;
        const matches = on && count >= rule.minStreams;
        const wanted = matches && !opts.resumeByHand;
        if (wanted) peak = Math.max(peak, count);
        if (matches || (opts.resumeByHand && ts.held)) ts.lastMatchAt = at;
        // Switched off or resumed by hand: let go now, without the delay.
        const delay = on && !opts.resumeByHand ? config.resumeDelayMinutes * MINUTE : 0;
        if (
          yieldEnds(
            { holding: !!ts.held, lastMatchAt: ts.lastMatchAt, yielded: ts.yielded },
            wanted,
            now,
            delay,
          )
        ) {
          ts.yielded = false;
          ts.yieldReason = null;
        }
        // "Resume now" also keeps Wardarr from pausing again during this playback.
        if (opts.resumeByHand && (matches || ts.held)) {
          ts.yielded = true;
          ts.yieldReason = 'resumedByHand';
        }
        const step = holdStep(
          { holding: !!ts.held, lastMatchAt: ts.lastMatchAt, yielded: ts.yielded },
          wanted,
          now,
          delay,
        );
        try {
          if (step === 'start') await this.start(e, rule, ts, at);
          else if (step === 'hold' || step === 'wait') await this.keep(e, rule, ts, at);
          else if (step === 'release') await this.release(e, ts);
          if (step !== 'idle') ts.error = null;
        } catch (err) {
          const kind = kindOf(err);
          ts.error = { at, kind, while: step === 'release' ? 'resume' : 'pause' };
          this.log.debug({ instance: e.id, kind, step }, 'pause while streaming failed');
        }
        state.targets[e.id] = ts;
      }),
    );

    this.episodes(
      state,
      eligible,
      peak,
      at,
      opts.resumeByHand ? 'hand' : config.enabled ? 'playback' : 'settings',
    );
    if (JSON.stringify(state) !== before) {
      this.save({ state });
      this.publish();
    }
    if (!this.active()) this.reschedule();
  }

  /** Keeps the list of times Wardarr held something, newest first. */
  private episodes(
    state: State,
    eligible: Eligible[],
    peak: number,
    at: string,
    endedBy: Episode['endedBy'],
  ) {
    const held = eligible.filter((e) => state.targets[e.id]?.held);
    const open = state.episodes[0] && state.episodes[0].end === null ? state.episodes[0] : null;
    if (held.length) {
      const ep: Episode = open ?? { start: at, end: null, targets: [], peak: 0, endedBy: null };
      for (const e of held)
        if (!ep.targets.some((t) => t.id === e.id))
          ep.targets.push({ id: e.id, name: e.name, adapter: e.adapter });
      ep.peak = Math.max(ep.peak, peak);
      if (!open) state.episodes.unshift(ep);
    } else if (open) {
      open.end = at;
      open.endedBy = endedBy;
    }
    const cutoff = new Date(this.now() - KEEP_EPISODE_DAYS * DAY).toISOString();
    state.episodes = state.episodes
      .filter((ep) => ep.end === null || ep.end >= cutoff)
      .slice(0, KEEP_EPISODES);
  }

  private use(id: string) {
    const a = this.runtime.adapter(id);
    if (!a) throw new AdapterError('notFound', 'connection is gone');
    return a;
  }

  private stepBack(ts: TargetState, reason: YieldReason) {
    ts.held = null;
    ts.since = null;
    ts.yielded = true;
    ts.yieldReason = reason;
  }

  private async throttle(id: string): Promise<DownloadThrottle> {
    const { adapter, gate } = this.use(id);
    if (!adapter.downloadThrottle) throw new AdapterError('unsupported', 'cannot pause');
    return gate.run(() => adapter.downloadThrottle!());
  }

  private async nodes(id: string): Promise<TranscodeNode[]> {
    const { adapter, gate } = this.use(id);
    if (adapter.transcodeNodes) return gate.run(() => adapter.transcodeNodes!());
    if (adapter.transcoding) return (await gate.run(() => adapter.transcoding!())).nodes;
    throw new AdapterError('unsupported', 'cannot list nodes');
  }

  private async setNode(id: string, node: TranscodeNode, paused: boolean) {
    const { adapter, gate } = this.use(id);
    if (!adapter.setNodePaused) throw new AdapterError('unsupported', 'cannot pause nodes');
    await gate.run(() => adapter.setNodePaused!(node.id, paused));
  }

  /** Reads the service again soon, so its page shows the new state. */
  private refresh(id: string) {
    void this.runtime.poll(id).catch(() => undefined);
  }

  private async start(e: Eligible, rule: PlaybackTargetConfig, ts: TargetState, at: string) {
    if (e.kind === 'transcoder') return this.keepNodes(e, rule, ts, at, true);
    const { adapter, gate } = this.use(e.id);
    const now = this.now();
    const st = await this.throttle(e.id);
    if (rule.action === 'limit') {
      if (st.speedLimit !== null && st.speedLimit <= rule.limitBytes)
        return this.stepBack(ts, 'alreadyLimited');
      await gate.run(() => adapter.setSpeedLimit!(rule.limitBytes));
      ts.held = { kind: 'limit', previous: st.speedLimit, set: rule.limitBytes };
    } else {
      if (st.paused) return this.stepBack(ts, 'alreadyPaused');
      await gate.run(() => adapter.pauseDownloads!(PAUSE_MINUTES));
      ts.held = { kind: 'pause', until: new Date(now + PAUSE_MINUTES * MINUTE).toISOString() };
    }
    ts.since = at;
    this.refresh(e.id);
  }

  /** While holding: renew, follow changed settings, and notice what a person changed. */
  private async keep(e: Eligible, rule: PlaybackTargetConfig, ts: TargetState, at: string) {
    const held = ts.held!;
    if (e.kind === 'transcoder') return this.keepNodes(e, rule, ts, at, false);
    // The rule now wants the other action: give back what is held, take the other on the next round.
    if (held.kind !== rule.action) return this.release(e, ts);
    const { adapter, gate } = this.use(e.id);
    const now = this.now();
    const st = await this.throttle(e.id);
    if (held.kind === 'pause') {
      if (!st.paused) {
        // A timer that ran out (Wardarr was away) is renewed; a resume before it ran out was a person.
        if (now < Date.parse(held.until) - 30_000) return this.stepBack(ts, 'resumedByHand');
      } else if (st.pauseMinutesLeft === null || st.pauseMinutesLeft > PAUSE_MINUTES + 1) {
        // Paused for good, or for longer than Wardarr does: a person's pause now.
        return this.stepBack(ts, 'changedOutside');
      } else if (st.pauseMinutesLeft >= RENEW_BELOW_MINUTES) return;
      await gate.run(() => adapter.pauseDownloads!(PAUSE_MINUTES));
      ts.held = { kind: 'pause', until: new Date(now + PAUSE_MINUTES * MINUTE).toISOString() };
      return;
    }
    if (held.kind === 'limit') {
      if (!sameLimit(st.speedLimit, held.set)) return this.stepBack(ts, 'changedOutside');
      if (held.set !== rule.limitBytes) {
        await gate.run(() => adapter.setSpeedLimit!(rule.limitBytes));
        ts.held = { ...held, set: rule.limitBytes };
      }
    }
  }

  /**
   * Pauses the chosen nodes that run, and follows them: a node that comes
   * online is paused too, a node someone switched back on is left alone, a
   * node no longer chosen is resumed.
   */
  private async keepNodes(
    e: Eligible,
    rule: PlaybackTargetConfig,
    ts: TargetState,
    at: string,
    first: boolean,
  ) {
    const nodes = await this.nodes(e.id);
    const chosen = (n: TranscodeNode) => rule.nodes.length === 0 || rule.nodes.includes(n.name);
    const held =
      ts.held?.kind === 'nodes'
        ? { kind: 'nodes' as const, nodes: [...ts.held.nodes], skip: [...ts.held.skip] }
        : { kind: 'nodes' as const, nodes: [] as string[], skip: [] as string[] };
    const byName = new Map(nodes.map((n) => [n.name, n]));
    if (first) held.skip = nodes.filter((n) => chosen(n) && n.paused).map((n) => n.name);
    let resumedByHand = false;
    for (const name of [...held.nodes]) {
      const n = byName.get(name);
      if (!n) continue; // Offline for now; given back when it returns.
      if (!n.paused) {
        held.nodes = held.nodes.filter((x) => x !== name);
        held.skip.push(name);
        resumedByHand = true;
      } else if (!chosen(n)) {
        await this.setNode(e.id, n, false);
        held.nodes = held.nodes.filter((x) => x !== name);
      }
    }
    let changed = false;
    for (const n of nodes) {
      if (!chosen(n) || n.paused || held.nodes.includes(n.name) || held.skip.includes(n.name)) continue;
      await this.setNode(e.id, n, true);
      held.nodes.push(n.name);
      changed = true;
    }
    if (held.nodes.length === 0) {
      // No chosen node is online: nothing to do yet, try again on the next round.
      if (first && !nodes.some(chosen)) return;
      this.stepBack(ts, resumedByHand ? 'resumedByHand' : 'alreadyPaused');
      return;
    }
    if (!ts.held) ts.since = at;
    ts.held = held;
    if (changed || first) this.refresh(e.id);
  }

  /** Gives back what Wardarr holds, if it is still as Wardarr left it. */
  private async release(e: Eligible, ts: TargetState) {
    const held = ts.held;
    if (!held) return;
    if (held.kind === 'nodes') {
      const nodes = await this.nodes(e.id);
      const left: string[] = [];
      for (const name of held.nodes) {
        const n = nodes.find((x) => x.name === name);
        if (!n) {
          // A node that is away keeps its claim, so it is resumed when it is back.
          left.push(name);
          continue;
        }
        if (n.paused) await this.setNode(e.id, n, false);
      }
      ts.held = left.length ? { ...held, nodes: left } : null;
    } else {
      const { adapter, gate } = this.use(e.id);
      const st = await this.throttle(e.id);
      if (held.kind === 'pause') {
        if (st.paused && st.pauseMinutesLeft !== null && st.pauseMinutesLeft <= PAUSE_MINUTES + 1)
          await gate.run(() => adapter.resumeDownloads!());
      } else if (sameLimit(st.speedLimit, held.set)) {
        await gate.run(() => adapter.setSpeedLimit!(held.previous));
      }
      ts.held = null;
    }
    if (!ts.held) ts.since = null;
    this.refresh(e.id);
  }

  // ---------------------------------------------------------------- page

  /** Gives everything back now, and holds nothing again until this playback has ended. */
  async resumeNow(): Promise<void> {
    await this.tick({ resumeByHand: true });
  }

  view() {
    const config = this.config();
    const state = this.state();
    const now = this.now();
    const servers = this.servers(config);
    const eligible = this.eligible();
    const snapshots = new Map(this.runtime.snapshots().map((s) => [s.row.id, s]));
    const delay = config.resumeDelayMinutes * MINUTE;

    const targets = eligible.map((e) => {
      const rule = this.rule(config, e.id);
      const ts = { ...emptyTarget(), ...state.targets[e.id] };
      const on = config.enabled && rule.enabled && e.enabled;
      const counting = on
        ? countingStreams(
            servers.filter((s) => !s.ignored).flatMap((s) => s.sessions),
            rule,
            config.countPaused,
          )
        : 0;
      const wanted = on && counting >= rule.minStreams;
      const last = ts.lastMatchAt ? Date.parse(ts.lastMatchAt) : NaN;
      const status = ts.held
        ? wanted
          ? 'holding'
          : 'waiting'
        : ts.yielded && on
          ? 'yielded'
          : on
            ? 'idle'
            : 'off';
      const definition = snapshots.get(e.id)?.def as AdapterDefinition<Record<string, unknown>> | undefined;
      return {
        instanceId: e.id,
        name: e.name,
        adapter: e.adapter,
        adapterName: definition?.name ?? e.adapter,
        kind: e.kind,
        reachable: e.enabled && (e.status === 'ok' || e.status === 'degraded'),
        rule,
        nodes:
          e.kind === 'transcoder'
            ? (snapshots.get(e.id)?.snapshot.transcoding?.nodes ?? []).map((n) => ({
                name: n.name,
                paused: n.paused,
              }))
            : undefined,
        counting,
        status,
        held: ts.held,
        since: ts.since,
        resumesAt:
          status === 'waiting' && Number.isFinite(last) ? new Date(last + delay).toISOString() : null,
        yieldReason: status === 'yielded' ? ts.yieldReason : null,
        error: ts.error,
      };
    });

    const streams: StreamView[] = servers
      .filter((s) => !s.ignored)
      .flatMap((s) =>
        s.sessions.map((x) => ({
          serverId: s.id,
          serverName: s.name,
          adapter: s.adapter,
          title: x.title,
          subtitle: x.subtitle ?? null,
          user: x.user,
          state: x.state,
          transcoding: x.transcoding,
          remote: x.remote ?? null,
          countsFor: targets
            .filter((t) => t.status !== 'off' && countingStreams([x], t.rule, config.countPaused) > 0)
            .map((t) => t.instanceId),
        })),
      );

    const week = now - 7 * DAY;
    const recent = state.episodes.filter((ep) => Date.parse(ep.end ?? new Date(now).toISOString()) >= week);
    const minutes = recent.reduce((sum, ep) => {
      const start = Math.max(Date.parse(ep.start), week);
      const end = ep.end ? Date.parse(ep.end) : now;
      return sum + Math.max(0, end - start) / MINUTE;
    }, 0);

    return {
      configured: this.configured(),
      config,
      servers: servers.map(({ sessions, ...s }) => ({ ...s, streams: sessions.length })),
      streams,
      targets,
      episodes: state.episodes.slice(0, 20),
      week: { count: recent.length, minutes: Math.round(minutes) },
      pauseMinutes: PAUSE_MINUTES,
      at: new Date(now).toISOString(),
    };
  }

  /** What Wardarr holds now, for the home page: names and how many streams count. */
  summary(): { holding: Array<{ name: string; adapter: string }> } | null {
    if (!this.row()) return null;
    const state = this.state();
    const holding = this.eligible()
      .filter((e) => state.targets[e.id]?.held)
      .map((e) => ({ name: e.name, adapter: e.adapter }));
    return { holding };
  }
}
