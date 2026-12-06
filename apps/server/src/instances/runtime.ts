// Polls instances in isolation and keeps their latest state in memory.
import {
  AdapterError,
  CADENCE,
  instantState,
  sessionCadence,
  sourceKey,
  type AdapterDefinition,
  type AdapterInstance,
  type ConnectionInfo,
  type CadenceMode,
  type DownloadJob,
  type InstantState,
  type IndexerInfo,
  type QueueItem,
  type Signal,
  type StreamSession,
  type TranscodeStatus,
} from '@wardarr/core';
import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../events/bus.js';
import type { IssueService } from '../issues/service.js';
import { InstanceGate } from '../jobs/gate.js';
import type { Scheduler } from '../jobs/scheduler.js';
import { createHttpClient } from '../net/httpClient.js';
import { redact } from '../security/redact.js';
import type { InstanceOptions, InstanceRow, InstanceStore } from './store.js';

export type InstanceHealth = 'ok' | 'degraded' | 'down' | 'unknown' | 'disabled';

export interface InstanceSnapshot {
  instanceId: string;
  status: InstanceHealth;
  connection: ConnectionInfo | null;
  checkedAt: string | null;
  errorKind: AdapterError['kind'] | null;
  signals: Signal[];
  queue: QueueItem[] | null;
  sessions: StreamSession[] | null;
  downloads: DownloadJob[] | null;
  indexers: IndexerInfo[] | null;
  transcoding: TranscodeStatus | null;
}

/**
 * How a media server's new streams are found. A fixed handful of numbers per
 * connection; times are from the monotonic clock.
 */
interface Detect {
  /** A webhook token is set for this connection. */
  configured: boolean;
  /** Start of the last successful session read. */
  lastReadAt: number | null;
  /** Start of the last read that found a session. */
  lastLiveAt: number | null;
  live: boolean;
  failures: number;
  /** The last authenticated webhook call, monotonic and as a date for people. */
  hookAt: number | null;
  hookAtIso: string | null;
  hookTimer: NodeJS.Timeout | null;
  /** A second look after a call whose read found nothing new yet. */
  followTimer: NodeJS.Timeout | null;
  /** Start of the last read a webhook call caused. */
  hookReadAt: number | null;
  /** The next read still belongs to the last call: its first read found nothing new yet. */
  followUp: boolean;
  /** Reads in a row that found new streams no call had announced. */
  missed: number;
  /** How long the last new streams took to show up, newest last. */
  delays: Array<{ ms: number; viaHook: boolean }>;
}

/** What the API says about how one media server's streams are found. */
export interface DetectionView {
  instant: InstantState;
  /** Seconds until the next read at the current pace. */
  everySeconds: number;
  pace: CadenceMode;
  lastCallAt: string | null;
  /** The last new streams, oldest first: how long each took to show, and whether a call announced it. */
  recent: Array<{ ms: number; viaHook: boolean }>;
}

/** Webhook calls this close together become one read. */
export const HOOK_DEBOUNCE_MS = 1_000;
/** Reads a webhook causes are at least this far apart, however often it calls. */
export const HOOK_MIN_GAP_MS = 3_000;
/**
 * Without any call for this long, the webhook no longer earns the slow idle
 * pace: a webhook that died quietly must not leave new streams waiting 60 s.
 */
export const HOOK_TRUST_MS = 6 * 3600_000;
const MAX_DELAYS = 20;

const freshDetect = (configured: boolean): Detect => ({
  configured,
  lastReadAt: null,
  lastLiveAt: null,
  live: false,
  failures: 0,
  hookAt: null,
  hookAtIso: null,
  hookTimer: null,
  followTimer: null,
  hookReadAt: null,
  followUp: false,
  missed: 0,
  delays: [],
});

interface Entry {
  row: InstanceRow;
  def: AdapterDefinition<Record<string, unknown>>;
  adapter: AdapterInstance;
  gate: InstanceGate;
  snapshot: InstanceSnapshot;
  /** Last poll fully succeeded, so its signals are current. */
  current: boolean;
  inflight: Promise<void> | null;
  sessionsInflight: Promise<boolean> | null;
  detect: Detect;
}

const DEFAULT_POLL_SECONDS = 60;

function emptySnapshot(id: string, status: InstanceHealth): InstanceSnapshot {
  return {
    instanceId: id,
    status,
    connection: null,
    checkedAt: null,
    errorKind: null,
    signals: [],
    queue: null,
    sessions: null,
    downloads: null,
    indexers: null,
    transcoding: null,
  };
}

function errorKind(err: unknown): AdapterError['kind'] {
  return err instanceof AdapterError ? err.kind : 'badResponse';
}

/** `fresh` names the parts (queue, sessions, ...) this poll read successfully. */
export type PollListener = (row: InstanceRow, snapshot: InstanceSnapshot, fresh: ReadonlySet<string>) => void;

export class InstanceRuntime {
  private readonly entries = new Map<string, Entry>();
  private scheduler: Scheduler | null = null;
  private readonly signalSources = new Map<string, () => { signals: Signal[]; checked: string[] }>();
  private readonly reloadListeners: Array<() => void> = [];
  private readonly pollListeners: Array<PollListener> = [];

  constructor(
    private readonly store: InstanceStore,
    private readonly issues: IssueService,
    private readonly bus: EventBus,
    private readonly log: FastifyBaseLogger,
    private readonly defaultTimeoutMs: number,
    private readonly now: () => Date = () => new Date(),
    /** Monotonic milliseconds, for spans a wall-clock jump must not bend. */
    private readonly mono: () => number = () => performance.now(),
  ) {}

  /** Creates an adapter for a row, wired to an isolated HTTP client. */
  createAdapter(
    row: Pick<InstanceRow, 'id' | 'name' | 'baseUrl' | 'allowInsecureTls' | 'options'>,
    def: AdapterDefinition<Record<string, unknown>>,
    credentials: Record<string, unknown>,
  ): AdapterInstance {
    const options = row.options as InstanceOptions;
    const http = createHttpClient({
      baseUrl: row.baseUrl,
      timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
      allowInsecureTls: row.allowInsecureTls,
    });
    const child = this.log.child({ instance: row.id, adapter: def.id });
    return def.create({
      instanceId: row.id,
      instanceName: row.name,
      baseUrl: row.baseUrl,
      credentials,
      http,
      log: {
        debug: (msg, data) => child.debug(redact(data ?? {}) as object, msg),
        warn: (msg, data) => child.warn(redact(data ?? {}) as object, msg),
      },
    });
  }

  /** Syncs adapters with the stored instances. Call after any change. */
  reload(): void {
    const rows = this.store.list();
    const seen = new Set<string>();
    for (const row of rows) {
      seen.add(row.id);
      const existing = this.entries.get(row.id);
      if (existing && existing.row.updatedAt === row.updatedAt) continue;
      const def = this.store.definition(row);
      const entry: Entry = {
        row,
        def,
        adapter: this.createAdapter(row, def, this.store.credentials(row)),
        gate: new InstanceGate({ concurrency: 4, failureThreshold: 3, openMs: 30_000 }),
        snapshot: emptySnapshot(row.id, row.enabled ? 'unknown' : 'disabled'),
        current: false,
        inflight: null,
        sessionsInflight: null,
        // What was learned about finding streams survives an edit of the connection,
        // unless it now points at another server.
        detect:
          existing && existing.row.baseUrl === row.baseUrl
            ? existing.detect
            : freshDetect(!!row.webhookTokenHash),
      };
      if (existing && existing.detect !== entry.detect) this.clearTimers(existing.detect);
      this.entries.set(row.id, entry);
      this.scheduleEntry(entry);
    }
    for (const id of [...this.entries.keys()]) {
      if (!seen.has(id)) {
        const gone = this.entries.get(id);
        if (gone) this.clearTimers(gone.detect);
        this.entries.delete(id);
        this.scheduler?.cancel(`poll:${id}`);
        this.scheduler?.cancel(`sessions:${id}`);
      }
    }
    for (const listener of this.reloadListeners) listener();
    this.publishIssues();
    this.bus.publish({ type: 'instances.updated', audience: 'admin' });
  }

  /** Called after each successful poll, for example to record stream history. */
  onPolled(listener: PollListener): void {
    this.pollListeners.push(listener);
  }

  /** Called after instances were added, changed or removed. */
  onReload(listener: () => void): void {
    this.reloadListeners.push(listener);
  }

  /**
   * Adds signals from a feature such as the Queue Cleaner. `checked` lists
   * the source keys the feature checked in its last run.
   */
  registerSignalSource(name: string, source: () => { signals: Signal[]; checked: string[] }): void {
    this.signalSources.set(name, source);
  }

  /** Recomputes issues, for example after a feature run. */
  refreshIssues(): void {
    this.publishIssues();
  }

  get schedulerRef(): Scheduler | null {
    return this.scheduler;
  }

  start(scheduler: Scheduler): void {
    this.scheduler = scheduler;
    this.reload();
  }

  private scheduleEntry(entry: Entry): void {
    if (!this.scheduler) return;
    const id = entry.row.id;
    if (!entry.row.enabled) {
      this.scheduler.cancel(`poll:${id}`);
      this.scheduler.cancel(`sessions:${id}`);
      return;
    }
    const seconds = (entry.row.options as InstanceOptions).pollIntervalSeconds ?? DEFAULT_POLL_SECONDS;
    this.scheduler.schedule(`poll:${id}`, seconds * 1000, () => this.poll(id), 500);
    // Streams are read at their own pace between full polls: fast while people
    // watch, slow when nobody does, backing off while the server fails.
    if (entry.adapter.sessions) this.scheduleSessions(id, 5_000);
    else this.scheduler.cancel(`sessions:${id}`);
  }

  private scheduleSessions(id: string, firstDelayMs: number): void {
    this.scheduler?.schedule(
      `sessions:${id}`,
      () => this.cadence(id).delayMs,
      async () => void (await this.pollSessions(id)),
      firstDelayMs,
    );
  }

  snapshots(): Array<{
    row: InstanceRow;
    def: AdapterDefinition<Record<string, unknown>>;
    snapshot: InstanceSnapshot;
  }> {
    return [...this.entries.values()].map((e) => ({ row: e.row, def: e.def, snapshot: e.snapshot }));
  }

  adapter(
    id: string,
  ):
    | { adapter: AdapterInstance; gate: InstanceGate; def: AdapterDefinition<Record<string, unknown>> }
    | undefined {
    const e = this.entries.get(id);
    return e && { adapter: e.adapter, gate: e.gate, def: e.def };
  }

  private readonly recheckHooks: Array<(ids: string[]) => Promise<void>> = [];

  /** Features such as the Queue Cleaner re-run their checks on "Recheck". */
  onRecheck(hook: (ids: string[]) => Promise<void>): void {
    this.recheckHooks.push(hook);
  }

  /** Polls the instances, then lets features check them again. */
  async recheck(ids: string[]): Promise<void> {
    await this.pollMany(ids);
    await Promise.allSettled(this.recheckHooks.map((h) => h(ids)));
    this.publishIssues();
  }

  /** Polls several instances in parallel; each one is isolated from the others. */
  async pollMany(ids: string[]): Promise<void> {
    await Promise.allSettled(ids.map((id) => this.poll(id)));
  }

  async poll(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || !entry.row.enabled) return;
    if (entry.inflight) return entry.inflight;
    entry.inflight = this.doPoll(entry).finally(() => {
      entry.inflight = null;
    });
    return entry.inflight;
  }

  /**
   * Reads only the streams of a media server, between full polls. Problems
   * stay with the full poll: a failed read here changes nothing.
   */
  async pollSessions(id: string, called = false): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry || !entry.row.enabled || !entry.adapter.sessions) return false;
    // Wait for the full poll to know the server is there.
    if (entry.inflight || entry.sessionsInflight) return false;
    if (entry.snapshot.status !== 'ok' && entry.snapshot.status !== 'degraded') return false;
    if (entry.gate.isOpen) return false;
    entry.sessionsInflight = this.doPollSessions(entry, called).finally(() => {
      entry.sessionsInflight = null;
    });
    return entry.sessionsInflight;
  }

  /** True when the read found new streams. `called`: a webhook call caused it. */
  private async doPollSessions(entry: Entry, called: boolean): Promise<boolean> {
    const { adapter, gate } = entry;
    const startedAt = this.mono();
    let sessions: StreamSession[];
    try {
      sessions = await gate.run(() => adapter.sessions!());
    } catch (err) {
      entry.detect.failures++;
      this.log.debug({ instance: entry.row.id, kind: errorKind(err) }, 'session poll failed');
      return false;
    }
    // A full poll that started meanwhile has the newer word.
    if (entry.inflight) return false;
    const changed = JSON.stringify(sessions) !== JSON.stringify(entry.snapshot.sessions);
    const found = this.sessionsRead(entry, sessions, startedAt, called);
    entry.snapshot = { ...entry.snapshot, sessions };
    const fresh = new Set(['sessions']);
    for (const listener of this.pollListeners) {
      try {
        listener(entry.row, entry.snapshot, fresh);
      } catch (err) {
        this.log.warn({ instance: entry.row.id, err: errorKind(err) }, 'poll listener failed');
      }
    }
    if (changed) this.bus.publish({ type: 'streams.updated', audience: 'all' });
    return found;
  }

  private async doPoll(entry: Entry): Promise<void> {
    const ref = { id: entry.row.id, name: entry.row.name, adapter: entry.def.id };
    const { adapter, gate } = entry;
    const snap: InstanceSnapshot = { ...entry.snapshot, checkedAt: this.now().toISOString() };
    const signals: Signal[] = [];
    let complete = true;

    try {
      snap.connection = await gate.run(() => adapter.testConnection());
      snap.errorKind = null;
    } catch (err) {
      const kind = errorKind(err);
      snap.status = 'down';
      snap.errorKind = kind;
      // Keep the last known service signals so their issues stay visible.
      const kept = entry.snapshot.signals.filter((s) => s.kind !== 'connection');
      snap.signals = [
        ...kept,
        {
          origin: 'service',
          instance: ref,
          kind: 'connection',
          level: 'error',
          message: kind,
          data: { errorKind: kind },
        },
      ];
      entry.snapshot = snap;
      entry.current = false;
      // A gap in what Wardarr saw: streams found after it are not "new", their start is unknown.
      entry.detect.failures++;
      entry.detect.lastReadAt = null;
      this.log.debug({ instance: ref.id, kind }, 'instance poll failed');
      this.publishIssues();
      return;
    }

    const fresh = new Set<string>();
    const startedAt = this.mono();
    const step = async <T>(name: string, fn: (() => Promise<T>) | undefined): Promise<T | null> => {
      if (!fn) return null;
      try {
        const out = await gate.run(fn);
        fresh.add(name);
        return out;
      } catch (err) {
        complete = false;
        signals.push({
          origin: 'wardarr',
          instance: ref,
          kind: 'health',
          source: `adapter.${name}`,
          level: 'warning',
          message: `Wardarr could not read ${name} from ${entry.row.name}: ${errorKind(err)}`,
        });
        return null;
      }
    };

    const [health, queue, sessions, downloads, indexers, transcoding] = await Promise.all([
      step('health', adapter.health?.bind(adapter)),
      step('queue', adapter.queue?.bind(adapter)),
      step('sessions', adapter.sessions?.bind(adapter)),
      step('downloads', adapter.downloads?.bind(adapter)),
      step('indexers', adapter.indexers?.bind(adapter)),
      step('transcoding', adapter.transcoding?.bind(adapter)),
    ]);

    if (health) signals.push(...health);
    if (queue) {
      for (const item of queue) {
        if (item.state !== 'failed') continue;
        signals.push({
          origin: 'service',
          instance: ref,
          kind: 'queueItem',
          source: 'Queue',
          level: 'warning',
          message: [item.title, item.errorMessage, ...item.statusMessages].filter(Boolean).join('. '),
          data: {
            state: 'failed',
            title: item.title,
            mediaKind: item.mediaKind,
            downloadId: item.downloadId ?? String(item.id),
          },
        });
      }
    }

    if (sessions) this.sessionsRead(entry, sessions, startedAt);
    else if (adapter.sessions) entry.detect.failures++;
    snap.queue = queue ?? entry.snapshot.queue;
    snap.sessions = sessions ?? entry.snapshot.sessions;
    snap.downloads = downloads ?? entry.snapshot.downloads;
    snap.indexers = indexers ?? entry.snapshot.indexers;
    snap.transcoding = transcoding ?? entry.snapshot.transcoding;
    snap.signals = signals;
    const hasProblems = signals.some((s) => s.level === 'error' || s.level === 'warning');
    snap.status = complete && !hasProblems ? 'ok' : 'degraded';
    entry.snapshot = snap;
    entry.current = complete;
    for (const listener of this.pollListeners) {
      try {
        listener(entry.row, snap, fresh);
      } catch (err) {
        this.log.warn({ instance: ref.id, err: errorKind(err) }, 'poll listener failed');
      }
    }
    this.publishIssues();
    this.bus.publish({ type: 'overview.updated', audience: 'all' });
  }

  /**
   * Notes what a session read found: whether something plays, and for every
   * new stream how long it took to show and whether the webhook announced it.
   * `called`: a webhook call caused this read. True when it found new streams.
   */
  private sessionsRead(entry: Entry, sessions: StreamSession[], startedAt: number, called = false): boolean {
    const d = entry.detect;
    const before = entry.snapshot.sessions;
    // Announced: a call caused this read, or the follow-up of one. Any other
    // call (a pause, a stop) says nothing about a stream an ordinary read finds.
    const viaHook = d.hookAt !== null && (called || d.followUp);
    d.followUp = false;
    let found = false;
    // Only a read right after a good one can tell what is new. Streams already
    // playing at start, or after an outage or a failed read, began at an unknown time.
    const continuous =
      before !== null &&
      d.lastReadAt !== null &&
      d.failures === 0 &&
      startedAt - d.lastReadAt <= CADENCE.maxMs;
    if (continuous) {
      const known = new Set(before.map((s) => s.id));
      const fresh = sessions.filter((s) => !known.has(s.id));
      const at = this.mono();
      found = fresh.length > 0;
      for (let i = 0; i < fresh.length; i++) {
        // Announced: Wardarr's reaction time to the call. Not announced: the
        // stream began somewhere between two reads, so the gap is the upper bound.
        d.delays.push({ viaHook, ms: Math.max(0, at - (viaHook ? d.hookAt! : d.lastReadAt!)) });
        if (d.delays.length > MAX_DELAYS) d.delays.shift();
      }
      // Counted per read: three streams found at once are one missed call, not three.
      // Only a call that led to a new stream clears the warning.
      if (found) d.missed = viaHook || !d.configured ? 0 : d.missed + 1;
    }
    const wasLive = d.live;
    d.lastReadAt = startedAt;
    d.failures = 0;
    d.live = sessions.length > 0;
    if (d.live) d.lastLiveAt = startedAt;
    // Someone started watching: do not let the job sleep out a long idle wait.
    if (d.live && !wasLive && entry.adapter.sessions) this.scheduleSessions(entry.row.id, CADENCE.liveMs);
    return found;
  }

  private instantOf(d: Detect): InstantState {
    return instantState({ configured: d.configured, heard: d.hookAt !== null, missed: d.missed });
  }

  /** The pace of session reads for one connection right now. */
  cadence(id: string): { delayMs: number; mode: CadenceMode } {
    const d = this.entries.get(id)?.detect;
    if (!d) return sessionCadence({ live: false, sinceLiveMs: null, failures: 0, instant: false });
    const now = this.mono();
    return sessionCadence({
      live: d.live,
      sinceLiveMs: d.lastLiveAt === null ? null : now - d.lastLiveAt,
      failures: d.failures,
      instant: this.instantOf(d) === 'instant' && now - d.hookAt! < HOOK_TRUST_MS,
    });
  }

  /** How a media server's streams are found; null for other services. */
  detection(id: string): DetectionView | null {
    const entry = this.entries.get(id);
    if (!entry?.adapter.sessions) return null;
    const d = entry.detect;
    const { delayMs, mode } = this.cadence(id);
    return {
      instant: this.instantOf(d),
      everySeconds: Math.round(delayMs / 1000),
      pace: mode,
      lastCallAt: d.hookAtIso,
      recent: d.delays.map((x) => ({ ms: Math.round(x.ms), viaHook: x.viaHook })),
    };
  }

  /** A webhook token was made or removed: start over with what is known about it. */
  webhookChanged(id: string, configured: boolean): void {
    const d = this.entries.get(id)?.detect;
    if (!d) return;
    d.configured = configured;
    d.hookAt = null;
    d.hookAtIso = null;
    d.followUp = false;
    d.missed = 0;
    this.bus.publish({ type: 'overview.updated', audience: 'all' });
  }

  /**
   * An authenticated webhook call: read this server's streams soon. What the
   * call says is never used, only that it came. Calls within a second become
   * one read, and such reads are at least 3 s apart. False when the
   * connection cannot take calls.
   */
  hook(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || !entry.row.enabled || !entry.adapter.sessions) return false;
    const d = entry.detect;
    d.hookAt = this.mono();
    d.hookAtIso = this.now().toISOString();
    if (d.hookTimer) return true;
    // This call's own read replaces a pending second look.
    if (d.followTimer) clearTimeout(d.followTimer);
    d.followTimer = null;
    const sinceRead = d.hookReadAt === null ? Infinity : d.hookAt - d.hookReadAt;
    d.hookTimer = setTimeout(
      () => {
        d.hookTimer = null;
        d.hookReadAt = this.mono();
        void this.readAfterHook(id);
      },
      Math.max(HOOK_DEBOUNCE_MS, HOOK_MIN_GAP_MS - sinceRead),
    );
    d.hookTimer.unref();
    return true;
  }

  private async readAfterHook(id: string, followUp = false): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    // A read that started before the call may have missed the new stream: wait for it, then read.
    await Promise.allSettled([entry.inflight, entry.sessionsInflight]);
    const found = await this.pollSessions(id, true);
    const d = entry.detect;
    if (found || followUp || d.hookTimer || this.entries.get(id) !== entry) return;
    // A server may call before the stream is in its list (a transcode still
    // starting): look once more soon. The next read, whichever, counts for the call.
    d.followUp = true;
    d.followTimer = setTimeout(() => {
      d.followTimer = null;
      void this.readAfterHook(id, true);
    }, CADENCE.liveMs);
    d.followTimer.unref();
  }

  private clearTimers(d: Detect): void {
    if (d.hookTimer) clearTimeout(d.hookTimer);
    if (d.followTimer) clearTimeout(d.followTimer);
    d.hookTimer = d.followTimer = null;
  }

  /** Stops pending webhook reads, on shutdown. */
  stop(): void {
    for (const e of this.entries.values()) this.clearTimers(e.detect);
  }

  /** Feeds all current signals into the issue service. */
  private publishIssues(): void {
    const signals: Signal[] = [];
    const checked = new Set<string>();
    const active = new Set<string>();
    for (const e of this.entries.values()) {
      if (!e.row.enabled) continue;
      active.add(e.row.id);
      signals.push(...e.snapshot.signals);
      if (e.current) {
        checked.add(sourceKey('service', e.row.id));
        checked.add(sourceKey('wardarr', e.row.id));
      }
    }
    for (const source of this.signalSources.values()) {
      const out = source();
      signals.push(...out.signals.filter((sig) => active.has(sig.instance.id)));
      for (const key of out.checked) checked.add(key);
    }
    // Issues of removed or disabled instances can never be checked again,
    // so they count as checked and resolve.
    for (const issue of this.issues.list({ status: 'open' })) {
      for (const source of issue.group.sources) {
        const instanceId = source.split(':')[1];
        if (instanceId && !active.has(instanceId)) checked.add(source);
      }
    }
    this.issues.update(signals, checked);
  }
}
