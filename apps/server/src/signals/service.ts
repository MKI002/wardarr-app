// Sharing and misuse signals: the store, the detection pass and what an admin decides about a signal.
//
// The rules themselves are pure and live in `@wardarr/core` (`RULES`). This file does the parts that
// touch the world, all bounded:
//   - a pass reads the plays of the people who played since the last pass (one indexed range for
//     who, one indexed range per account for what), at most `MAX_PLAYS_PER_PERSON` each, and yields
//     between people, so a Raspberry Pi stays responsive; an idle server costs one indexed range read;
//   - what it finds is written as one row per pattern (`signals`), updated in place when it recurs;
//   - what an admin teaches (`signal_exceptions`) is read back by the rules on the next pass.
// Nothing here acts on a finding: no message, no stream ended, no standing changed. Those are other
// features' work, and they read `signals` and listen with `onRaised` / `onStatus`.
import {
  CONFIDENCES,
  defaultsOf,
  detectRule,
  LOOKBACK_DAYS,
  MAX_PLAYS_PER_PERSON,
  normalizeGeneral,
  needDaysOf,
  needsOf,
  normalizeRule,
  originOf,
  parseOriginKey,
  PREVIEW_DAYS,
  RULE_IDS,
  RULES,
  SIGNAL_STATUSES,
  spotOf,
  type AnySettings,
  type Confidence,
  type Finding,
  type GeneralSettings,
  type Held,
  type Known,
  type Need,
  type PersonInput,
  type RuleDef,
  type RuleId,
  type SignalEvidence,
  type SignalPlay,
  type SignalStatus,
  type Teach,
  withoutTowns,
} from '@wardarr/core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { signalExceptions, signals, signalSettings, viewers } from '../db/schema.js';
import { HttpError } from '../http/validate.js';
import type { PeopleChange, PeopleService } from '../people/service.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** What one pass may spend: time, and people. The rest waits for the next pass, which resumes where this stopped. */
export const RUN_LIMITS = { runMs: 5000, people: 500 } as const;
/** A rule that looks for absence runs this often, not every pass. */
const STATE_EVERY_MS = 6 * HOUR;
/** Most people a preview looks at, and how long it may take. */
const PREVIEW_LIMITS = { runMs: 8000, people: 500 } as const;
export const MAX_NOTE = 500;
export const MAX_EXCEPTIONS_PER_PERSON = 200;
/** A play shorter than this is a stream that did not start, not a place somebody was at. */
const MIN_PLAY_MS = 60_000;
/** An "expected" signal is opened again when the pattern comes back after this many days without a sighting. */
export const QUIET_DAYS = 30;
/** How far ahead holiday mode may be set, and how long a taught exception may last. */
const MAX_AHEAD_DAYS = 400;
/** A signal whose last sighting is this close to the start of what a pass reads is left alone: some of its plays are out of view. */
const EDGE_DAYS = 2;

export type Offer = Exclude<Teach, { kind: 'away' }> | { kind: 'away' };

/** One signal as the page and other features read it. */
export interface SignalView {
  id: number;
  rule: RuleId;
  person: { id: number; name: string };
  key: string;
  firstAt: string;
  lastAt: string;
  count: number;
  confidence: Confidence;
  score: number;
  evidence: SignalEvidence;
  status: SignalStatus;
  statusAt: string | null;
  statusBy: string | null;
  note: string | null;
  /** Another signal whose decision covered this one. */
  via: number | null;
  /** Set when Wardarr took an "expected" back on its own: it got worse, or it came back after a quiet month. */
  reopened: { at: string; why: 'worse' | 'returned' | 'expired' } | null;
  detectedAt: string;
  resolvedAt: string | null;
  /** What an admin may teach when marking it as expected. */
  offers: Offer[];
}

export interface RunState {
  /** Start of the last pass that looked at everyone it had to. */
  doneAt: string | null;
  /** A pass that ran out of budget: where it started looking, and the last person it finished. */
  sweepFrom: string | null;
  /** The unfinished pass was looking at everyone in the look-back, not only at who played since the last pass. */
  sweepWide: boolean;
  cursor: number;
  /** Set by anything that changes what the rules would say (settings, who is who): the next pass looks at everyone. */
  fullSweep: boolean;
  lastRunAt: string | null;
  durationMs: number;
  people: number;
  partial: boolean;
  raised: number;
  /** Undecided signals the last pass took back because the rules would no longer raise them. */
  withdrawn: number;
  /** What the last pass set aside, by rule and reason: holiday mode, taught places, household places, warm-up. */
  held: Partial<Record<RuleId, Held>>;
  stateAt: string | null;
  pruneAt: string | null;
}

const EMPTY_STATE: RunState = {
  doneAt: null,
  sweepFrom: null,
  sweepWide: false,
  cursor: 0,
  fullSweep: true,
  lastRunAt: null,
  durationMs: 0,
  people: 0,
  partial: false,
  raised: 0,
  withdrawn: 0,
  held: {},
  stateAt: null,
  pruneAt: null,
};

export interface RuleView {
  id: RuleId;
  kind: 'event' | 'state';
  enabled: boolean;
  settings: AnySettings;
  defaults: AnySettings;
  fields: ReadonlyArray<{ key: string; min: number; max: number; unit: string }>;
  needs: readonly Need[];
  /** What the rule needs and this install lacks. */
  missing: Need[];
  counts: { open: number; expected: number; confirmed: number };
  /**
   * How the decisions went, as a measure of false alarms: of `decided` signals somebody decided about
   * (acknowledged, confirmed or expected), `expected` were marked expected.
   */
  decided: { total: number; expected: number };
  held: Held;
}

export interface PreviewResult {
  rule: RuleId;
  days: number;
  /** People looked at, and how many of them the rule would have raised a signal for. */
  people: number;
  flagged: number;
  signals: number;
  /** Signals by week of last sighting, oldest first; null for a rule that is true or not now. */
  perWeek: number[] | null;
  /** Signals of this rule open right now. Not comparable with `signals`: that one counts a whole range. */
  openNow: number;
  /** What the saved settings would have raised over the same days and people, to read `signals` against. */
  saved: { signals: number; flagged: number };
  samples: Array<{
    person: { id: number; name: string };
    confidence: Confidence;
    at: string;
    count: number;
    evidence: SignalEvidence;
  }>;
  held: Held;
  /** Towns are kept on a play this many days; older plays are placed by country only. */
  cityDays: number;
  /** Plays or people were left out for lack of budget: "none" means none among those looked at. */
  partial: boolean;
}

export interface ExceptionView {
  id: number;
  person: { id: number; name: string };
  kind: string;
  value: string;
  rule: string | null;
  /** The end of holiday mode; null for the other kinds and for holiday mode without an end. */
  until: string | null;
  /** When a taught exception stops applying; null means until it is taken back. */
  expires: string | null;
  /** True once `until` or `expires` has passed: kept in the list a while so nothing disappears unseen. */
  ended: boolean;
  /** What a number stands for (a network's or a device's name), and for a place its parts. */
  label: string | null;
  place: { country: string; region: string | null; city: string | null } | null;
  signal: number | null;
  actor: string | null;
  at: string;
}

export interface Actor {
  id: string | null;
  name: string;
}

/** What a sink may write with: the database, or the transaction a change is made in. */
export type Writer = Pick<Db, 'insert' | 'select' | 'update' | 'delete' | 'run' | 'all' | 'get'>;

/**
 * Everything that happens to a signal or to how they are found, for the violations log. A sink is
 * called inside the transaction of a decision (so the record and the decision stand or fall together),
 * and after the write for what a pass finds.
 */
export type SignalEvent =
  | { kind: 'raised' | 'again' | 'ended'; at: string; signal: SignalView }
  | {
      kind: 'status';
      at: string;
      signal: SignalView;
      from: SignalStatus;
      /** Null when Wardarr took the decision back itself (see `why`). */
      actor: Actor | null;
      note: string | null;
      /** The signal whose decision (or taking back) this one follows from. */
      via: number | null;
      teach: Teach[];
      covered: number[];
      /** Why Wardarr opened an "expected" signal again: it got worse, came back after a quiet month, or what was taught ran out. */
      why?: 'worse' | 'returned' | 'expired';
    }
  | { kind: 'settings'; at: string; rule: RuleId; actor: Actor | null }
  | {
      kind: 'exception';
      at: string;
      person: number;
      op: 'add' | 'remove';
      what: { kind: string; value: string; rule: string | null; until: string | null };
      actor: Actor | null;
    };

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type SignalRow = typeof signals.$inferSelect;
type Listener<T> = (event: T) => void;

const rank = (c: Confidence) => CONFIDENCES.indexOf(c);
/** What a decision weighs when two signals of one pattern meet (two people merged): a violation is never the one lost. */
const STATUS_WEIGHT: Record<SignalStatus, number> = { new: 0, expected: 1, acknowledged: 2, confirmed: 3 };
export const cleanNote = (raw: string | undefined | null): string | null => {
  const text = (raw ?? '')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NOTE);
  return text || null;
};
const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));
const addHeld = (into: Held, from: Held) => {
  for (const [k, v] of Object.entries(from)) into[k as keyof Held] = (into[k as keyof Held] ?? 0) + (v ?? 0);
};

/** What an admin could teach from this evidence. The server accepts nothing else, so a request cannot invent a place. */
export function offersFor(rule: RuleId, evidence: SignalEvidence): Offer[] {
  const out: Offer[] = [];
  const seen = new Set<string>();
  const add = (o: Offer) => {
    const k = JSON.stringify(o);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(o);
    }
  };
  const plays = evidence.plays;
  if (rule === 'impossibleTravel' || rule === 'concurrentPlaces') {
    for (const p of plays)
      if (p.level === 'city' || p.level === 'region' || p.level === 'country')
        add({ kind: 'place', value: p.place });
    add({ kind: 'away' });
  } else if (rule === 'geography') {
    const asn = evidence.facts.asn;
    const country = evidence.facts.country;
    if (typeof asn === 'number') add({ kind: 'network', value: asn });
    if (typeof country === 'string' && country) add({ kind: 'country', value: country });
    add({ kind: 'away' });
  } else if (rule === 'deviceChurn') {
    for (const p of plays) if (p.deviceId !== null) add({ kind: 'device', value: p.deviceId });
    // The rule raises at "this many or more", so allowing the count that was seen means raising from one more.
    const n = evidence.facts.newDevices;
    if (typeof n === 'number') add({ kind: 'limit', rule, value: n + 1 });
  } else if (rule === 'concurrentStreams') {
    const n = evidence.facts.peak;
    if (typeof n === 'number') add({ kind: 'limit', rule, value: n });
  }
  return out;
}

export class SignalsService {
  private running: Promise<RunState> | null = null;
  private readonly raised: Array<Listener<SignalView>> = [];
  private readonly decided: Array<Listener<SignalView>> = [];
  private readonly ended: Array<Listener<SignalView>> = [];
  private readonly sinks: Array<(w: Writer, e: SignalEvent) => void> = [];

  constructor(
    private readonly db: Db,
    private readonly people: PeopleService,
    private readonly env: {
      /** Names of the media server connections, by id. */
      serverNames: () => Map<string, string>;
      /** How many days plays are kept; 0 keeps them all. */
      historyKeepDays: () => number;
      /** What the location databases can say. */
      available: () => { places: boolean; networks: boolean };
      /** How long towns are kept on a play. */
      cityDays: () => number;
    },
    private readonly now: () => Date = () => new Date(),
    private readonly limits: { runMs: number; people: number } = RUN_LIMITS,
  ) {
    people.onChange((tx, change) => this.peopleChanged(tx, change));
  }

  // ----------------------------------------------------------- for other features

  /** Called when a signal is raised for the first time, or comes back after it stopped being true. */
  onRaised(listener: Listener<SignalView>): void {
    this.raised.push(listener);
  }

  /** Called when an admin sets a status. Standing and the violations log listen here. */
  onStatus(listener: Listener<SignalView>): void {
    this.decided.push(listener);
  }

  /**
   * Called when a signal ends without anybody deciding: a state that stopped being true (dormancy), or an
   * undecided signal the rules would no longer raise. The view has `resolvedAt` set.
   */
  onEnded(listener: Listener<SignalView>): void {
    this.ended.push(listener);
  }

  /**
   * Called for everything that happens to a signal (see `SignalEvent`): the violations log writes it down.
   * A sink runs inside the transaction that made the change, so it may only write through the `Writer` it is
   * given: no I/O, no message, no call that can wait. If it throws, a decision is not made. Anything that
   * reacts to a change from outside (a message, a stream ended) belongs on `onStatus` / `onRaised`, which run
   * after the commit.
   */
  onEvent(sink: (w: Writer, e: SignalEvent) => void): void {
    this.sinks.push(sink);
  }

  /** A sink that fails in a pass must not stop the pass; one that fails in a decision stops the decision. */
  private emit(w: Writer, e: SignalEvent, strict: boolean): void {
    for (const sink of this.sinks) {
      if (strict) sink(w, e);
      else
        try {
          sink(w, e);
        } catch {
          // The record of a detection is lost this once; the signal itself is kept and the next pass goes on.
        }
    }
  }

  // --------------------------------------------------------------- settings

  general(): GeneralSettings {
    return normalizeGeneral(this.config('general'));
  }

  saveGeneral(raw: unknown): GeneralSettings {
    const next = normalizeGeneral(raw);
    this.writeConfig('general', { ...next });
    return next;
  }

  ruleSettings(id: RuleId): AnySettings {
    return normalizeRule(id, this.config(id));
  }

  /**
   * Saves one rule's settings. Nothing is deleted: the next pass looks at everyone again, takes back
   * (`resolvedAt`) the undecided signals the new settings no longer raise, and leaves the others as they
   * are, without raising them a second time. Signals from before the look-back cannot be judged again and stay.
   */
  saveRule(id: RuleId, raw: unknown, actor: Actor | null = null): RuleView {
    const next = normalizeRule(id, raw);
    this.db.transaction((tx) => {
      this.writeConfig(id, { ...next }, tx);
      this.markSweep(tx);
      this.emit(tx, { kind: 'settings', at: this.now().toISOString(), rule: id, actor }, true);
    });
    return this.ruleViews().find((r) => r.id === id)!;
  }

  ruleViews(): RuleView[] {
    const avail = this.env.available();
    const state = this.state();
    const counts = new Map<string, { open: number; expected: number; confirmed: number }>();
    const decided = new Map<string, { total: number; expected: number }>();
    for (const r of this.db.all(sql`
      select rule, status, count(*) as n, sum(case when resolved_at is null then 1 else 0 end) as live,
        sum(case when via_signal_id is null then 1 else 0 end) as own
      from signals group by rule, status`) as Array<{
      rule: string;
      status: string;
      n: number;
      live: number;
      own: number;
    }>) {
      const c = counts.get(r.rule) ?? counts.set(r.rule, { open: 0, expected: 0, confirmed: 0 }).get(r.rule)!;
      const d = decided.get(r.rule) ?? decided.set(r.rule, { total: 0, expected: 0 }).get(r.rule)!;
      if (r.status === 'new' || r.status === 'acknowledged') c.open += Number(r.live);
      else if (r.status === 'expected') c.expected += Number(r.n);
      else if (r.status === 'confirmed') c.confirmed += Number(r.n);
      // Signals another decision covered were not looked at one by one, so they say nothing about false alarms.
      if (r.status !== 'new') d.total += Number(r.own);
      if (r.status === 'expected') d.expected += Number(r.own);
    }
    return RULE_IDS.map((id) => {
      const rule = RULES[id];
      const settings = this.ruleSettings(id);
      return {
        id,
        kind: rule.kind,
        enabled: settings.enabled,
        settings,
        defaults: defaultsOf(id),
        fields: rule.fields,
        needs: needsOf(id, settings),
        missing: needsOf(id, settings).filter((n) => !avail[n]),
        counts: counts.get(id) ?? { open: 0, expected: 0, confirmed: 0 },
        decided: decided.get(id) ?? { total: 0, expected: 0 },
        held: state.held[id] ?? {},
      };
    });
  }

  enabledRules(): RuleId[] {
    return RULE_IDS.filter((id) => this.ruleSettings(id).enabled);
  }

  state(): RunState {
    return { ...EMPTY_STATE, ...(this.config('state') as Partial<RunState>) };
  }

  private config(id: string): unknown {
    return this.db.select().from(signalSettings).where(eq(signalSettings.id, id)).get()?.config;
  }

  private writeConfig(id: string, config: Record<string, unknown>, tx: Pick<Db, 'insert'> = this.db): void {
    const updatedAt = this.now().toISOString();
    tx.insert(signalSettings)
      .values({ id, config, updatedAt })
      .onConflictDoUpdate({ target: signalSettings.id, set: { config, updatedAt } })
      .run();
  }

  /**
   * The next pass looks at everyone, because what the rules would say may have changed. A pass that was
   * half done starts over: the people it already did were judged under what was true before.
   */
  private markSweep(tx: Pick<Db, 'insert'> = this.db): void {
    this.writeConfig(
      'state',
      { ...this.state(), fullSweep: true, sweepFrom: null, sweepWide: false, cursor: 0 },
      tx,
    );
  }

  // ----------------------------------------------------------------- people

  private peopleChanged(tx: Tx, change: PeopleChange): void {
    if (change.kind === 'forget') {
      tx.delete(signals).where(eq(signals.viewerId, change.id)).run();
      tx.delete(signalExceptions).where(eq(signalExceptions.viewerId, change.id)).run();
    } else if (change.kind === 'merge') {
      for (const row of tx.select().from(signals).where(eq(signals.viewerId, change.from)).all())
        this.moveSignal(tx, row, change.into);
      tx.update(signalExceptions)
        .set({ viewerId: change.into })
        .where(eq(signalExceptions.viewerId, change.from))
        .run();
    } else if (change.kind === 'regroup') {
      this.regroup(tx);
    }
    this.markSweep(tx);
  }

  /**
   * Moves a signal to another person. When that person has the same pattern, the one with the weightier
   * decision stays (confirmed, then acknowledged, then expected, then undecided; the person's own on a tie),
   * and whatever pointed at the other one (what it taught, what it covered) is pointed at the one that stays.
   */
  private moveSignal(tx: Tx, row: SignalRow, target: number): void {
    const same = tx
      .select()
      .from(signals)
      .where(and(eq(signals.rule, row.rule), eq(signals.viewerId, target), eq(signals.key, row.key)))
      .get();
    let keep = row;
    if (same) {
      keep = STATUS_WEIGHT[row.status] > STATUS_WEIGHT[same.status] ? row : same;
      const drop = keep === row ? same : row;
      tx.update(signalExceptions)
        .set({ signalId: keep.id })
        .where(eq(signalExceptions.signalId, drop.id))
        .run();
      tx.update(signals).set({ viaSignalId: keep.id }).where(eq(signals.viaSignalId, drop.id)).run();
      tx.delete(signals).where(eq(signals.id, drop.id)).run();
    }
    if (keep === row) tx.update(signals).set({ viewerId: target }).where(eq(signals.id, row.id)).run();
    tx.update(signalExceptions).set({ viewerId: target }).where(eq(signalExceptions.signalId, keep.id)).run();
  }

  /**
   * After accounts were moved between people (an unlinked account, a merge taken back): a signal belongs to
   * whoever owns the account of its first session now. Decided ones move with it, undecided ones are deleted
   * (the next pass finds them again under the right person), and one whose session is gone stays where it is.
   */
  private regroup(tx: Tx): void {
    const owner = new Map<string, number>();
    for (const a of tx.all(
      sql`select viewer_id as viewerId, instance_id as instanceId, account from viewer_accounts where kind = 'media'`,
    ) as Array<{ viewerId: number; instanceId: string; account: string }>)
      owner.set(`${a.instanceId}\0${a.account}`, a.viewerId);
    const rows = tx.select().from(signals).all();
    const firstPlay = new Map<number, number>();
    for (const r of rows) {
      const id = (r.evidence as unknown as SignalEvidence).plays?.[0]?.id;
      if (typeof id === 'number') firstPlay.set(r.id, id);
    }
    const ids = [...new Set(firstPlay.values())];
    const who = new Map<number, number>();
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      for (const p of tx.all(
        sql`select id, instance_id as instanceId, user from stream_history where id in (${sql.join(
          chunk.map((c) => sql`${c}`),
          sql`, `,
        )})`,
      ) as Array<{ id: number; instanceId: string; user: string }>) {
        const v = owner.get(`${p.instanceId}\0${p.user}`);
        if (v !== undefined) who.set(p.id, v);
      }
    }
    for (const r of rows) {
      const play = firstPlay.get(r.id);
      const v = play === undefined ? undefined : who.get(play);
      if (v === undefined || v === r.viewerId) continue;
      if (r.status === 'new') tx.delete(signals).where(eq(signals.id, r.id)).run();
      else this.moveSignal(tx, r, v);
    }
  }

  // ------------------------------------------------------------------- loading

  /** Accounts of each person: media accounts only; plays are theirs by `(connection, account name)`. */
  private accounts(): Map<number, Array<{ instanceId: string; account: string }>> {
    const rows = this.db.all(
      sql`select viewer_id as viewerId, instance_id as instanceId, account from viewer_accounts where kind = 'media'`,
    ) as Array<{ viewerId: number; instanceId: string; account: string }>;
    const out = new Map<number, Array<{ instanceId: string; account: string }>>();
    for (const r of rows)
      (out.get(r.viewerId) ?? out.set(r.viewerId, []).get(r.viewerId)!).push({
        instanceId: r.instanceId,
        account: r.account,
      });
    return out;
  }

  /** The people who played since `sinceIso`: one indexed range of plays, grouped by account. */
  private activeViewers(
    sinceIso: string,
    accounts: Map<number, Array<{ instanceId: string; account: string }>>,
  ) {
    const owner = new Map<string, number>();
    for (const [id, list] of accounts) for (const a of list) owner.set(`${a.instanceId}\0${a.account}`, id);
    const rows = this.db.all(
      sql`select distinct instance_id as instanceId, user from stream_history where started_at >= ${sinceIso} and import_id is null`,
    ) as Array<{ instanceId: string; user: string }>;
    const ids = new Set<number>();
    for (const r of rows) {
      const id = owner.get(`${r.instanceId}\0${r.user}`);
      if (id !== undefined) ids.add(id);
    }
    return [...ids].sort((a, b) => a - b);
  }

  private known(viewerId: number, extra: Teach[] = [], awayFrom?: string): Known {
    const rows = this.db.select().from(signalExceptions).where(eq(signalExceptions.viewerId, viewerId)).all();
    const places = new Set<string>();
    const networks = new Set<number>();
    const countries = new Set<string>();
    const devices = new Set<number>();
    const limits: Partial<Record<RuleId, number>> = {};
    const away: Array<{ from: number; until: number }> = [];
    const add = (kind: string, value: string, rule: string | null, until: string | null) => {
      if (kind === 'place') places.add(value);
      else if (kind === 'network') networks.add(Number(value));
      else if (kind === 'country') countries.add(value);
      else if (kind === 'device') devices.add(Number(value));
      else if (kind === 'limit' && rule && RULE_IDS.includes(rule as RuleId))
        limits[rule as RuleId] = Number(value);
      else if (kind === 'away') {
        const from = Date.parse(value);
        const to = until ? Date.parse(until) : Infinity;
        if (Number.isFinite(from) && !Number.isNaN(to)) away.push({ from, until: to });
      }
    };
    const nowIso = this.now().toISOString();
    // A teaching that ran out (`expiresAt`) stops applying; it stays in the list until an admin takes it back or it is a month old.
    for (const r of rows) if (!r.expiresAt || r.expiresAt > nowIso) add(r.kind, r.value, r.rule, r.until);
    for (const t of extra) {
      if (t.kind === 'away') add('away', awayFrom ?? this.now().toISOString(), null, endOfDay(t.until));
      else if (t.kind === 'limit') add('limit', String(t.value), t.rule, null);
      else add(t.kind, String(t.value), null, null);
    }
    return { places, networks, countries, devices, limits, away };
  }

  /** One person's input for the rules, read with bounded, indexed queries. */
  private personInput(
    accounts: Array<{ instanceId: string; account: string }>,
    sinceMs: number,
    known: Known,
    general: GeneralSettings,
    names: Map<string, string>,
    wantDevices: boolean,
  ): { input: PersonInput; truncated: boolean } {
    const now = this.now().getTime();
    const since = new Date(sinceMs).toISOString();
    const plays: SignalPlay[] = [];
    let truncated = false;
    let first: number | null = null;
    let last: number | null = null;
    for (const a of accounts) {
      const rows = this.db.all(sql`
        select h.id as id, h.title as title, h.subtitle as subtitle, h.started_at as startedAt,
          coalesce(h.ended_at, h.last_seen_at) as endAt, h.played_ms as playedMs, h.geo_kind as geoKind,
          h.hosting as hosting, h.country as country, h.region as region, h.city as city, h.lat as lat, h.lon as lon,
          h.accuracy_km as acc, h.asn as asn, h.network as network, h.device_ref as device, d.name as deviceName
        from stream_history h left join stream_devices d on d.id = h.device_ref
        where h.user = ${a.account} and h.instance_id = ${a.instanceId} and h.started_at >= ${since} and h.played_ms > 0
          and h.import_id is null
        order by h.started_at desc limit ${MAX_PLAYS_PER_PERSON + 1}
      `) as PlayRow[];
      if (rows.length > MAX_PLAYS_PER_PERSON) {
        truncated = true;
        rows.length = MAX_PLAYS_PER_PERSON;
      }
      for (const r of rows) {
        const p = toPlay(r, names.get(a.instanceId) ?? null);
        if (p) plays.push(p);
      }
      const span = this.db.get(sql`
        select min(started_at) as first, max(started_at) as last from stream_history
        where user = ${a.account} and instance_id = ${a.instanceId} and import_id is null`) as {
        first: string | null;
        last: string | null;
      };
      const f = span.first ? Date.parse(span.first) : NaN;
      const l = span.last ? Date.parse(span.last) : NaN;
      if (Number.isFinite(f)) first = first === null ? f : Math.min(first, f);
      if (Number.isFinite(l)) last = last === null ? l : Math.max(last, l);
    }
    plays.sort((x, y) => x.start - y.start || x.end - y.end);
    if (plays.length > MAX_PLAYS_PER_PERSON) {
      plays.splice(0, plays.length - MAX_PLAYS_PER_PERSON);
      truncated = true;
    }
    const deviceFirstUse = new Map<number, number>();
    const devices = [...new Set(plays.map((p) => p.device).filter((d): d is number => d !== null))];
    if (wantDevices && devices.length > 0) {
      for (const a of accounts) {
        const rows = this.db.all(sql`
          select device_ref as device, min(started_at) as first from stream_history
          where user = ${a.account} and instance_id = ${a.instanceId} and import_id is null and device_ref in (${sql.join(
            devices.map((d) => sql`${d}`),
            sql`, `,
          )})
          group by device_ref`) as Array<{ device: number; first: string }>;
        for (const r of rows) {
          const t = Date.parse(r.first);
          if (Number.isFinite(t))
            deviceFirstUse.set(r.device, Math.min(deviceFirstUse.get(r.device) ?? t, t));
        }
      }
    }
    return {
      truncated,
      input: {
        now,
        plays,
        known,
        firstPlayAt: first,
        lastPlayAt: last,
        deviceFirstUse,
        warmupDays: general.warmupDays,
        keepDays: this.env.historyKeepDays(),
      },
    };
  }

  // -------------------------------------------------------------------- a pass

  /**
   * Looks for new signals. One pass at a time: a call while one runs gets that pass's result. Cheap when
   * nothing happened (one indexed read), bounded when something did, and it picks up where it stopped if
   * it ran out of budget.
   */
  run(opts: { full?: boolean } = {}): Promise<RunState> {
    this.running ??= this.runPass(opts.full === true).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runPass(full: boolean): Promise<RunState> {
    const started = Date.now();
    const nowMs = this.now().getTime();
    const nowIso = new Date(nowMs).toISOString();
    this.people.sync();
    const general = this.general();
    const state = this.state();
    const settings = new Map(RULE_IDS.map((id) => [id, this.ruleSettings(id)] as const));
    const eventRules = RULE_IDS.filter((id) => settings.get(id)!.enabled && RULES[id].kind === 'event');
    const stateRules = RULE_IDS.filter((id) => settings.get(id)!.enabled && RULES[id].kind === 'state');
    // What a pass reads for each person is always the same: the look-back (longer when a rule asks for more).
    // So a rule judges a person the same way in a routine pass and in a full sweep. Only who is judged differs.
    const lookbackFrom = nowMs - needDaysOf(eventRules, settings) * DAY;
    const wide = full || state.fullSweep || state.doneAt === null;
    // A pass that ran out of budget is picked up where it stopped, whatever kind it was, unless this one
    // must look at more people than it was going to (then it starts over: its people are a subset).
    const resume = state.sweepFrom !== null && (state.sweepWide || !wide);
    const sweeping = resume ? state.sweepWide : wide;
    // Who: everybody who played in the look-back, or only those who played since the last finished pass
    // (with a day of margin for plays that were still open).
    const whoFrom = Math.max(
      lookbackFrom,
      resume ? Date.parse(state.sweepFrom!) : sweeping ? 0 : Date.parse(state.doneAt!) - DAY,
    );
    const accounts = this.accounts();
    const names = this.env.serverNames();
    const held: Partial<Record<RuleId, Held>> = {};
    let raised = 0;
    let withdrawn = 0;
    let handled = 0;
    let looked = 0;
    let partial = false;
    let stopped = false;
    let cursor = resume ? state.cursor : 0;

    if (eventRules.length > 0) {
      const todo = this.activeViewers(new Date(whoFrom).toISOString(), accounts).filter((id) => id > cursor);
      for (const id of todo) {
        if (handled >= this.limits.people || Date.now() - started > this.limits.runMs) {
          partial = stopped = true;
          break;
        }
        await yieldNow();
        const r = this.evaluate(
          id,
          accounts.get(id) ?? [],
          eventRules,
          settings,
          general,
          names,
          lookbackFrom,
          true,
        );
        raised += r.raised;
        withdrawn += r.withdrawn;
        for (const [rule, h] of Object.entries(r.held)) addHeld((held[rule as RuleId] ??= {}), h);
        if (r.truncated) partial = true;
        // Somebody who just played is not dormant: their "state" rules are settled now, not at the next six-hourly look.
        if (stateRules.length > 0) {
          const st = this.evaluate(
            id,
            accounts.get(id) ?? [],
            stateRules,
            settings,
            general,
            names,
            nowMs,
            false,
          );
          raised += st.raised;
        }
        cursor = id;
        handled++;
      }
    }

    let stateAt = state.stateAt;
    if (stateRules.length > 0 && (sweeping || !stateAt || nowMs - Date.parse(stateAt) >= STATE_EVERY_MS)) {
      const ids = [...accounts.keys()].sort((a, b) => a - b);
      for (const id of ids) {
        if (Date.now() - started > this.limits.runMs * 2) {
          partial = stopped = true;
          break;
        }
        if (looked++ % 50 === 49) await yieldNow();
        const r = this.evaluate(
          id,
          accounts.get(id) ?? [],
          stateRules,
          settings,
          general,
          names,
          nowMs,
          false,
        );
        raised += r.raised;
        for (const [rule, h] of Object.entries(r.held)) addHeld((held[rule as RuleId] ??= {}), h);
      }
      if (!stopped) stateAt = nowIso;
    }

    // Settings or people changed while this pass ran (it yields between people): what it did is not what is
    // true now, so the next one starts over for everyone.
    const changedMeanwhile = this.state().fullSweep && !state.fullSweep;
    const next: RunState = {
      ...state,
      doneAt: stopped ? state.doneAt : nowIso,
      sweepFrom: stopped && !changedMeanwhile ? new Date(whoFrom).toISOString() : null,
      sweepWide: stopped && !changedMeanwhile ? sweeping : false,
      cursor: stopped && !changedMeanwhile ? cursor : 0,
      fullSweep: changedMeanwhile || (stopped ? sweeping : false),
      lastRunAt: nowIso,
      durationMs: Date.now() - started,
      people: handled,
      partial,
      raised,
      withdrawn,
      // A pass that handled nobody (nothing new) keeps what the last real one said it set aside.
      held: handled + looked > 0 ? held : state.held,
      stateAt,
    };
    this.writeConfig('state', { ...next });
    if (!next.pruneAt || nowMs - Date.parse(next.pruneAt) >= DAY) this.prune();
    return next;
  }

  /** Runs some rules over one person and writes what they find. Bounded by what `personInput` reads. */
  private evaluate(
    viewerId: number,
    accounts: Array<{ instanceId: string; account: string }>,
    rules: RuleId[],
    settings: Map<RuleId, AnySettings>,
    general: GeneralSettings,
    names: Map<string, string>,
    sinceMs: number,
    event: boolean,
  ): { raised: number; withdrawn: number; held: Partial<Record<RuleId, Held>>; truncated: boolean } {
    const { input, truncated } = this.personInput(
      accounts,
      // A rule of the kind "state" needs no plays at all, only when the person last played.
      event ? sinceMs : this.now().getTime(),
      this.known(viewerId),
      general,
      names,
      rules.includes('deviceChurn'),
    );
    const nowIso = this.now().toISOString();
    let raised = 0;
    let withdrawn = 0;
    const held: Partial<Record<RuleId, Held>> = {};
    for (const id of rules) {
      const found = detectRule(id, input, settings.get(id)!);
      held[id] = found.held;
      for (const f of found.findings) if (this.upsert(viewerId, f, nowIso)) raised++;
      const still = new Set(found.findings.map((f) => f.key));
      if (RULES[id].kind === 'state') this.resolve(viewerId, id, still, nowIso);
      // Not with plays that were left out: what is not seen is not "no longer raised".
      else if (!truncated)
        withdrawn += this.withdraw(viewerId, id, still, input, settings.get(id)!, sinceMs, nowIso);
    }
    return { raised, withdrawn, held, truncated };
  }

  /**
   * Takes back (`resolvedAt`) the undecided signals of a rule that it would no longer raise: new settings,
   * something taught since, a place that became a household place. Only signals whose sessions were all in
   * view are judged again. A rule whose finding ages out by itself (`slides`) is judged as it stood when it was last seen.
   */
  private withdraw(
    viewerId: number,
    id: RuleId,
    still: Set<string>,
    input: PersonInput,
    settings: AnySettings,
    sinceMs: number,
    nowIso: string,
  ): number {
    const rule = RULES[id] as unknown as RuleDef<AnySettings>;
    const edge = sinceMs + (rule.slides ? (rule.needDays?.(settings) ?? LOOKBACK_DAYS) : EDGE_DAYS) * DAY;
    const open = this.db
      .select()
      .from(signals)
      .where(
        and(
          eq(signals.rule, id),
          eq(signals.viewerId, viewerId),
          eq(signals.status, 'new'),
          sql`${signals.resolvedAt} is null`,
          sql`${signals.lastAt} >= ${new Date(edge).toISOString()}`,
        ),
      )
      .all()
      .filter((s) => !still.has(s.key));
    const gone: SignalRow[] = [];
    for (const s of open) {
      if (rule.slides) {
        const t = Date.parse(s.lastAt);
        const then = rule.detect(
          { ...input, now: t, plays: input.plays.filter((p) => p.start <= t) },
          settings,
        );
        if (then.findings.some((f) => f.key === s.key)) continue;
      }
      gone.push(s);
    }
    if (gone.length === 0) return 0;
    this.db
      .update(signals)
      .set({ resolvedAt: nowIso, updatedAt: nowIso })
      .where(
        inArray(
          signals.id,
          gone.map((g) => g.id),
        ),
      )
      .run();
    for (const g of gone) this.notify(this.ended, { ...g, resolvedAt: nowIso });
    return gone.length;
  }

  /** Writes a finding: a new row, or the existing pattern updated. True when it is newly raised (or raised again). */
  private upsert(viewerId: number, f: Finding, nowIso: string): boolean {
    const evidence = f.evidence as unknown as Record<string, unknown>;
    const had = this.db
      .select()
      .from(signals)
      .where(and(eq(signals.rule, f.rule), eq(signals.viewerId, viewerId), eq(signals.key, f.key)))
      .get();
    const first = new Date(f.firstAt).toISOString();
    const last = new Date(f.lastAt).toISOString();
    if (!had) {
      const row = this.db
        .insert(signals)
        .values({
          rule: f.rule,
          viewerId,
          key: f.key,
          firstAt: first,
          lastAt: last,
          count: f.count,
          confidence: f.confidence,
          score: f.score,
          evidence,
          detectedAt: nowIso,
          updatedAt: nowIso,
        })
        .returning()
        .get();
      this.notify(this.raised, row);
      this.emitSignal('raised', row, nowIso);
      return true;
    }
    const again = had.resolvedAt !== null;
    const stronger = f.score >= had.score;
    const decidedExpected = !again && had.status === 'expected';
    // "Expected" is not forever: it is taken back when the finding gets stronger than it was when it was
    // decided (an expected row keeps that confidence), comes back after a quiet month, or goes on after what
    // was taught ran out (an end date, a holiday), so a pattern that turns out to be abuse is not hidden.
    const taughtUntil = decidedExpected ? this.taughtUntil(had) : null;
    const reopenWhy = !decidedExpected
      ? null
      : rank(f.confidence) > rank(had.confidence)
        ? 'worse'
        : f.lastAt - Date.parse(had.lastAt) >= QUIET_DAYS * DAY
          ? 'returned'
          : taughtUntil !== null && f.lastAt > taughtUntil
            ? 'expired'
            : null;
    const set: Partial<typeof signals.$inferInsert> =
      decidedExpected && !reopenWhy
        ? {
            // Still expected: the sighting is counted, but the confidence stays what it was at the decision,
            // so a dip and a rise back is not read as "worse".
            firstAt: had.firstAt < first ? had.firstAt : first,
            lastAt: had.lastAt > last ? had.lastAt : last,
            count: Math.max(had.count, f.count),
            score: stronger ? f.score : had.score,
            evidence: stronger ? evidence : had.evidence,
            updatedAt: nowIso,
          }
        : reopenWhy
          ? {
              firstAt: reopenWhy === 'returned' ? first : had.firstAt < first ? had.firstAt : first,
              lastAt: had.lastAt > last ? had.lastAt : last,
              count: f.count,
              confidence: f.confidence,
              score: f.score,
              evidence,
              status: 'new',
              statusAt: null,
              statusBy: null,
              statusById: null,
              viaSignalId: null,
              reopenedAt: nowIso,
              reopenedWhy: reopenWhy,
              updatedAt: nowIso,
            }
          : again
            ? {
                // It stopped being true and is true again: a new episode. A confirmed one stays confirmed (it is the
                // record an admin acts on); any other decision is taken back, with the note kept and the reason shown.
                firstAt: first,
                lastAt: last,
                count: f.count,
                confidence: f.confidence,
                score: f.score,
                evidence,
                ...(had.status === 'confirmed'
                  ? {}
                  : {
                      status: 'new' as const,
                      statusAt: null,
                      statusBy: null,
                      statusById: null,
                      viaSignalId: null,
                      ...(had.status === 'new'
                        ? { note: null }
                        : { reopenedAt: nowIso, reopenedWhy: 'returned' as const }),
                    }),
                detectedAt: nowIso,
                resolvedAt: null,
                updatedAt: nowIso,
              }
            : {
                firstAt: had.firstAt < first ? had.firstAt : first,
                lastAt: had.lastAt > last ? had.lastAt : last,
                count: Math.max(had.count, f.count),
                // The strongest example is the one kept; a weaker sighting never shrinks the confidence.
                confidence: stronger
                  ? f.confidence
                  : rank(f.confidence) > rank(had.confidence)
                    ? f.confidence
                    : had.confidence,
                score: stronger ? f.score : had.score,
                evidence: stronger ? evidence : had.evidence,
                updatedAt: nowIso,
              };
    const unchanged =
      !again &&
      !reopenWhy &&
      set.lastAt === had.lastAt &&
      set.firstAt === had.firstAt &&
      set.count === had.count &&
      (set.confidence ?? had.confidence) === had.confidence &&
      (set.score ?? had.score) === had.score;
    if (unchanged) return false;
    const row = this.db.update(signals).set(set).where(eq(signals.id, had.id)).returning().get();
    if (again || reopenWhy) {
      this.notify(this.raised, row);
      if (reopenWhy) this.emitReopened(row, had.status, reopenWhy, nowIso);
      else this.emitSignal('again', row, nowIso);
      return true;
    }
    return false;
  }

  /**
   * When what an "expected" decision taught ran out (ms), or null when it still applies, was never limited
   * (a taught thing without an end, nothing taught) or this row was covered by a decision with such a teaching.
   */
  private taughtUntil(row: SignalRow): number | null {
    const nowIso = this.now().toISOString();
    const taught = this.db
      .select()
      .from(signalExceptions)
      .where(eq(signalExceptions.signalId, row.viaSignalId ?? row.id))
      .all();
    if (taught.length === 0) return null;
    let latest = 0;
    for (const e of taught) {
      const end = e.expiresAt ?? e.until;
      if (!end || end > nowIso) return null;
      latest = Math.max(latest, Date.parse(end));
    }
    return latest;
  }

  /** The log hears that Wardarr took an "expected" decision back, and why. */
  private emitReopened(
    row: SignalRow,
    from: SignalStatus,
    why: 'worse' | 'returned' | 'expired',
    at: string,
  ): void {
    if (this.sinks.length === 0) return;
    const name = this.db
      .select({ n: viewers.name })
      .from(viewers)
      .where(eq(viewers.id, row.viewerId))
      .get()?.n;
    this.emit(
      this.db,
      {
        kind: 'status',
        at,
        signal: view(row, name ?? ''),
        from,
        actor: null,
        note: null,
        via: null,
        teach: [],
        covered: [],
        why,
      },
      false,
    );
  }

  /** The log hears of a detection with the signal as it now stands. */
  private emitSignal(kind: 'raised' | 'again' | 'ended', row: SignalRow, at: string): void {
    if (this.sinks.length === 0) return;
    const name = this.db
      .select({ n: viewers.name })
      .from(viewers)
      .where(eq(viewers.id, row.viewerId))
      .get()?.n;
    this.emit(this.db, { kind, at, signal: view(row, name ?? '') }, false);
  }

  /** A signal of a rule that is true or not now ends when it stops being true. */
  private resolve(viewerId: number, rule: RuleId, still: Set<string>, nowIso: string): void {
    const open = this.db
      .select()
      .from(signals)
      .where(and(eq(signals.rule, rule), eq(signals.viewerId, viewerId), sql`${signals.resolvedAt} is null`))
      .all();
    const gone = open.filter((o) => !still.has(o.key));
    if (gone.length === 0) return;
    const rows = this.db
      .update(signals)
      .set({ resolvedAt: nowIso, updatedAt: nowIso })
      .where(
        inArray(
          signals.id,
          gone.map((g) => g.id),
        ),
      )
      .returning()
      .all();
    for (const g of gone) this.notify(this.ended, { ...g, resolvedAt: nowIso });
    for (const row of rows) this.emitSignal('ended', row, nowIso);
  }

  // ------------------------------------------------------------------- reading

  list(q: {
    view: 'open' | 'expected' | 'confirmed' | 'all';
    person?: number;
    rule?: RuleId;
    limit: number;
  }) {
    const enabled = this.enabledRules();
    const status =
      q.view === 'open'
        ? sql`${signals.status} in ('new', 'acknowledged') and ${signals.resolvedAt} is null`
        : q.view === 'all'
          ? sql`1 = 1`
          : sql`${signals.status} = ${q.view}`;
    const where = and(
      enabled.length ? inArray(signals.rule, enabled) : sql`0 = 1`,
      status,
      q.person === undefined ? undefined : eq(signals.viewerId, q.person),
      q.rule === undefined ? undefined : eq(signals.rule, q.rule),
    );
    const rows = this.db
      .select({ s: signals, person: viewers.name })
      .from(signals)
      .innerJoin(viewers, eq(viewers.id, signals.viewerId))
      .where(where)
      .orderBy(
        sql`case ${signals.confidence} when 'high' then 3 when 'medium' then 2 else 1 end desc`,
        desc(signals.lastAt),
        desc(signals.id),
      )
      .limit(q.limit + 1)
      .all();
    const more = rows.length > q.limit;
    if (more) rows.length = q.limit;

    // Who has something open and what kind: one grouped read of the open ones.
    const perPerson = new Map<number, { id: number; name: string; rules: Partial<Record<RuleId, number>> }>();
    if (enabled.length) {
      const grouped = this.db
        .select({ id: signals.viewerId, name: viewers.name, rule: signals.rule, n: sql<number>`count(*)` })
        .from(signals)
        .innerJoin(viewers, eq(viewers.id, signals.viewerId))
        .where(
          and(
            inArray(signals.rule, enabled),
            sql`${signals.status} in ('new', 'acknowledged') and ${signals.resolvedAt} is null`,
          ),
        )
        .groupBy(signals.viewerId, signals.rule)
        .all();
      for (const g of grouped) {
        const p =
          perPerson.get(g.id) ?? perPerson.set(g.id, { id: g.id, name: g.name, rules: {} }).get(g.id)!;
        p.rules[g.rule as RuleId] = Number(g.n);
      }
    }
    const total = (p: { rules: Partial<Record<RuleId, number>> }) =>
      Object.values(p.rules).reduce((a, b) => a + (b ?? 0), 0);
    const counts = { open: 0, expected: 0, confirmed: 0 };
    if (enabled.length)
      for (const r of this.db.all(sql`
        select status, count(*) as n, sum(case when resolved_at is null then 1 else 0 end) as live
        from signals where rule in (${sql.join(
          enabled.map((e) => sql`${e}`),
          sql`, `,
        )}) group by status`) as Array<{
        status: string;
        n: number;
        live: number;
      }>) {
        if (r.status === 'new' || r.status === 'acknowledged') counts.open += Number(r.live);
        else if (r.status === 'expected') counts.expected += Number(r.n);
        else if (r.status === 'confirmed') counts.confirmed += Number(r.n);
      }
    const state = this.state();
    const ruleViews = this.ruleViews();
    return {
      signals: rows.map((r) => view(r.s, r.person)),
      more,
      counts,
      people: [...perPerson.values()]
        .sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name))
        .slice(0, 30),
      rules: ruleViews.map((r) => ({ id: r.id, enabled: r.enabled, missing: r.missing })),
      // Of what somebody decided about (in the rules that are on), how much was "expected": one line for the Open page.
      decided: ruleViews
        .filter((r) => r.enabled)
        .reduce(
          (sum, r) => ({
            total: sum.total + r.decided.total,
            expected: sum.expected + r.decided.expected,
          }),
          { total: 0, expected: 0 },
        ),
      run: {
        lastRunAt: state.lastRunAt,
        partial: state.partial,
        people: state.people,
        held: state.held,
      },
      available: this.env.available(),
      hasPlays: !!this.db.get(sql`select 1 as x from stream_history limit 1`),
    };
  }

  get(id: number): SignalView | null {
    const r = this.db
      .select({ s: signals, person: viewers.name })
      .from(signals)
      .innerJoin(viewers, eq(viewers.id, signals.viewerId))
      .where(eq(signals.id, id))
      .get();
    return r ? view(r.s, r.person) : null;
  }

  // ------------------------------------------------------------------ decisions

  /**
   * Sets what an admin decided. `expected` may teach the rules something about this person (a place,
   * a network, a device, a limit, holiday mode); every taught thing is stored with the signal that
   * taught it, and leaving `expected` takes it back. Other open signals that the teaching now covers
   * are marked expected too, and say which signal covered them. With `dryRun` nothing is written and
   * the answer says how many it would cover.
   */
  setStatus(
    id: number,
    status: SignalStatus,
    actor: Actor,
    opts: { note?: string | null; teach?: Teach[]; dryRun?: boolean; expireDays?: number } = {},
  ): { signal: SignalView; covered: number[] } {
    if (!SIGNAL_STATUSES.includes(status)) throw new HttpError(400, 'invalidInput');
    const row = this.get(id);
    if (!row) throw new HttpError(404, 'notFound');
    const teach = opts.teach ?? [];
    if (teach.length > 0 && status !== 'expected') throw new HttpError(400, 'invalidInput');
    if (
      opts.expireDays !== undefined &&
      (!Number.isInteger(opts.expireDays) || opts.expireDays < 1 || opts.expireDays > 730)
    )
      throw new HttpError(400, 'invalidInput');
    this.checkTeach(row, teach);
    // Holiday mode taught from a signal reaches back to where that signal began, so the sessions it was raised for are covered too.
    const awayFrom = Date.parse(row.firstAt) < this.now().getTime() ? row.firstAt : undefined;
    const covered =
      status === 'expected' && teach.length > 0 ? this.covered(row.person.id, teach, id, awayFrom) : [];
    if (opts.dryRun) return { signal: row, covered };
    const at = this.now().toISOString();
    const note = cleanNote(opts.note);
    const known = this.db
      .select()
      .from(signalExceptions)
      .where(eq(signalExceptions.viewerId, row.person.id))
      .all();
    const same = (t: Teach) =>
      known.some((k) =>
        t.kind === 'away'
          ? false
          : k.kind === t.kind &&
            k.value === String(t.value) &&
            (t.kind !== 'limit' || k.rule === t.rule) &&
            (!k.expiresAt || k.expiresAt > at),
      );
    // What is already taught is not taught twice: the list stays one line per thing.
    const fresh = teach.filter((t) => !same(t));
    if (fresh.length > 0 && known.length + fresh.length > MAX_EXCEPTIONS_PER_PERSON)
      throw new HttpError(409, 'tooManyExceptions');
    const expiresAt = opts.expireDays
      ? new Date(this.now().getTime() + opts.expireDays * DAY).toISOString()
      : null;
    this.db.transaction((tx) => {
      let reopened: number[] = [];
      if (row.status === 'expected' && status !== 'expected') {
        // Taking an "expected" back takes back what it taught, and reopens what that covered.
        reopened = tx
          .select({ id: signals.id })
          .from(signals)
          .where(eq(signals.viaSignalId, id))
          .all()
          .map((r) => r.id);
        tx.delete(signalExceptions).where(eq(signalExceptions.signalId, id)).run();
        tx.update(signals)
          .set({ status: 'new', statusAt: null, statusBy: null, statusById: null, viaSignalId: null })
          .where(eq(signals.viaSignalId, id))
          .run();
        this.markSweep(tx);
      }
      tx.update(signals)
        .set({
          status,
          statusAt: status === 'new' ? null : at,
          statusBy: status === 'new' ? null : actor.name,
          statusById: status === 'new' ? null : actor.id,
          note: status === 'new' ? null : note,
          viaSignalId: null,
          reopenedAt: null,
          reopenedWhy: null,
          updatedAt: at,
        })
        .where(eq(signals.id, id))
        .run();
      for (const t of fresh) {
        const [kind, value, rule, until] =
          t.kind === 'away'
            ? ['away', awayFrom ?? at, null, endOfDay(t.until)]
            : t.kind === 'limit'
              ? ['limit', String(t.value), t.rule, null]
              : [t.kind, String(t.value), null, null];
        tx.insert(signalExceptions)
          .values({
            viewerId: row.person.id,
            kind: kind as 'place',
            value: value!,
            rule,
            until,
            expiresAt: t.kind === 'away' ? null : expiresAt,
            label: labelOf(row, t),
            signalId: id,
            actorId: actor.id,
            actorName: actor.name,
            at,
          })
          .run();
      }
      if (covered.length)
        tx.update(signals)
          .set({
            status: 'expected',
            statusAt: at,
            statusBy: actor.name,
            statusById: actor.id,
            viaSignalId: id,
            updatedAt: at,
          })
          .where(inArray(signals.id, covered))
          .run();
      // The log hears of every status that changed, in this transaction: the decision and its record stand or fall together.
      const one = (sid: number, from: SignalStatus, via: number | null, main: boolean) => {
        const s = this.get(sid);
        if (s)
          this.emit(
            tx,
            {
              kind: 'status',
              at,
              signal: s,
              from,
              actor,
              note: main ? note : null,
              via,
              teach: main ? teach : [],
              covered: main ? covered : [],
            },
            true,
          );
      };
      one(id, row.status, null, true);
      for (const c of covered) one(c, 'new', id, false);
      for (const r of reopened) one(r, 'expected', id, false);
    });
    const signal = this.get(id)!;
    this.notify(this.decided, undefined, signal);
    return { signal, covered };
  }

  private checkTeach(row: SignalView, teach: Teach[]): void {
    const offers = offersFor(row.rule, row.evidence);
    for (const t of teach) {
      if (t.kind === 'away') {
        const until = Date.parse(endOfDay(t.until));
        const now = this.now().getTime();
        if (
          !offers.some((o) => o.kind === 'away') ||
          !Number.isFinite(until) ||
          until < now ||
          until > now + 400 * DAY
        )
          throw new HttpError(400, 'invalidInput');
      } else if (
        !offers.some(
          (o) =>
            o.kind === t.kind &&
            'value' in o &&
            o.value === t.value &&
            (o.kind !== 'limit' || (t.kind === 'limit' && o.rule === t.rule)),
        )
      ) {
        // Only what the evidence offers: a request cannot teach a place the signal never saw.
        throw new HttpError(400, 'invalidInput');
      }
    }
  }

  /**
   * Which other open signals of this person the teaching would cover: the ones that, with it applied, the
   * rules no longer find. Read-only; the same detection a pass runs, for this one person.
   */
  private covered(viewerId: number, teach: Teach[], except: number, awayFrom?: string): number[] {
    const open = this.db
      .select()
      .from(signals)
      .where(
        and(
          eq(signals.viewerId, viewerId),
          eq(signals.status, 'new'),
          sql`${signals.resolvedAt} is null`,
          sql`${signals.id} <> ${except}`,
        ),
      )
      .all()
      .filter(
        (s) => RULES[s.rule as RuleId]?.kind === 'event' && this.ruleSettings(s.rule as RuleId).enabled,
      );
    if (open.length === 0) return [];
    const accounts = this.accounts().get(viewerId) ?? [];
    const rules = [...new Set(open.map((s) => s.rule as RuleId))];
    const settings = new Map(RULE_IDS.map((r) => [r, this.ruleSettings(r)] as const));
    const sinceMs = this.now().getTime() - needDaysOf(rules, settings) * DAY;
    const { input, truncated } = this.personInput(
      accounts,
      sinceMs,
      this.known(viewerId, teach, awayFrom),
      this.general(),
      this.env.serverNames(),
      rules.includes('deviceChurn'),
    );
    // Plays that were left out are not "no longer raised": what is not seen is not covered.
    if (truncated) return [];
    const still = new Set<string>();
    for (const id of rules)
      for (const f of detectRule(id, input, settings.get(id)!).findings) still.add(`${id}\0${f.key}`);
    // The same judgement a pass makes (`withdraw`): a signal that reaches back to the edge of what was read has
    // plays out of view and is left alone, and one that only ages out is judged as it stood when last seen.
    return open
      .filter((s) => {
        const rule = RULES[s.rule as RuleId] as unknown as RuleDef<AnySettings>;
        if (rule.slides) {
          const t = Date.parse(s.lastAt);
          if (t < sinceMs + (rule.needDays?.(settings.get(s.rule as RuleId)!) ?? LOOKBACK_DAYS) * DAY)
            return false;
          const then = detectRule(
            s.rule as RuleId,
            { ...input, now: t, plays: input.plays.filter((p) => p.start <= t) },
            settings.get(s.rule as RuleId)!,
          );
          return !then.findings.some((f) => f.key === s.key);
        }
        return Date.parse(s.lastAt) >= sinceMs + EDGE_DAYS * DAY && !still.has(`${s.rule}\0${s.key}`);
      })
      .map((s) => s.id);
  }

  // ----------------------------------------------------------------- exceptions

  exceptions(person?: number): ExceptionView[] {
    const rows = this.db
      .select({ e: signalExceptions, name: viewers.name })
      .from(signalExceptions)
      .innerJoin(viewers, eq(viewers.id, signalExceptions.viewerId))
      .where(person === undefined ? undefined : eq(signalExceptions.viewerId, person))
      .orderBy(desc(signalExceptions.id))
      .limit(300)
      .all();
    const nowIso = this.now().toISOString();
    return rows.map(({ e, name }) => {
      const origin = e.kind === 'place' ? parseOriginKey(e.value) : null;
      return {
        id: e.id,
        person: { id: e.viewerId, name },
        kind: e.kind,
        value: e.value,
        rule: e.rule,
        until: e.until,
        expires: e.expiresAt,
        ended: (e.expiresAt !== null && e.expiresAt <= nowIso) || (e.until !== null && e.until < nowIso),
        label: e.label,
        place:
          origin?.kind === 'place'
            ? { country: origin.country, region: origin.region, city: origin.city }
            : null,
        signal: e.signalId,
        actor: e.actorName,
        at: e.at,
      };
    });
  }

  /**
   * Holiday mode: from a day (default now) until the end of a day, no location signal is raised for this
   * person. Set ahead of a trip, so the first stream from the hotel is not a signal.
   */
  addAway(viewerId: number, until: string, actor: Actor, from?: string): ExceptionView {
    if (!this.db.select().from(viewers).where(eq(viewers.id, viewerId)).get())
      throw new HttpError(404, 'notFound');
    const end = Date.parse(endOfDay(until));
    const now = this.now().getTime();
    const start = from === undefined ? now : Date.parse(startOfDay(from));
    if (
      !Number.isFinite(end) ||
      !Number.isFinite(start) ||
      end < now ||
      end < start ||
      end > now + MAX_AHEAD_DAYS * DAY ||
      start > now + MAX_AHEAD_DAYS * DAY
    )
      throw new HttpError(400, 'invalidInput');
    const count = this.db
      .select()
      .from(signalExceptions)
      .where(eq(signalExceptions.viewerId, viewerId))
      .all().length;
    if (count >= MAX_EXCEPTIONS_PER_PERSON) throw new HttpError(409, 'tooManyExceptions');
    const at = new Date(now).toISOString();
    const row = this.db.transaction((tx) => {
      const made = tx
        .insert(signalExceptions)
        .values({
          viewerId,
          kind: 'away',
          value: new Date(start).toISOString(),
          until: new Date(end).toISOString(),
          actorId: actor.id,
          actorName: actor.name,
          at,
        })
        .returning()
        .get();
      this.markSweep(tx);
      this.emit(
        tx,
        {
          kind: 'exception',
          at,
          person: viewerId,
          op: 'add',
          what: { kind: 'away', value: made.value, rule: null, until: made.until },
          actor,
        },
        true,
      );
      return made;
    });
    return this.exceptions(viewerId).find((e) => e.id === row.id)!;
  }

  removeException(id: number, actor: Actor | null = null): void {
    const row = this.db.select().from(signalExceptions).where(eq(signalExceptions.id, id)).get();
    if (!row) throw new HttpError(404, 'notFound');
    this.db.transaction((tx) => {
      tx.delete(signalExceptions).where(eq(signalExceptions.id, id)).run();
      this.markSweep(tx);
      this.emit(
        tx,
        {
          kind: 'exception',
          at: this.now().toISOString(),
          person: row.viewerId,
          op: 'remove',
          what: { kind: row.kind, value: row.value, rule: row.rule, until: row.until },
          actor,
        },
        true,
      );
    });
  }

  // -------------------------------------------------------------------- preview

  /**
   * What a rule would have raised over the last days with these settings, without writing anything:
   * how many signals, for how many of the people looked at, by week, with a few examples. This is how
   * the false-alarm rate is measured on the history Wardarr has, before a setting is saved.
   */
  async preview(id: RuleId, raw: unknown, days = PREVIEW_DAYS): Promise<PreviewResult> {
    const started = Date.now();
    const settings = { ...normalizeRule(id, raw), enabled: true };
    const rule = RULES[id];
    const nowMs = this.now().getTime();
    const sinceMs = nowMs - Math.min(PREVIEW_DAYS, Math.max(7, days)) * DAY;
    const general = this.general();
    const names = this.env.serverNames();
    this.people.sync();
    const accounts = this.accounts();
    const ids =
      rule.kind === 'state'
        ? [...accounts.keys()].sort((a, b) => a - b)
        : this.activeViewers(new Date(sinceMs).toISOString(), accounts);
    const weeks = Math.ceil((nowMs - sinceMs) / (7 * DAY));
    const perWeek = rule.kind === 'event' ? new Array<number>(weeks).fill(0) : null;
    // A pass judges each person over the look-back that ends now. To see what it would have raised over
    // the range, the rule is judged the same way as of each week's end (the plays up to then, the look-back
    // before them), with the same code a pass runs, and what it finds in any of them is counted once.
    const saved = { ...this.ruleSettings(id), enabled: true };
    const needOf = (set: AnySettings) => needDaysOf([id], new Map([[id, set]])) * DAY;
    const sameSettings = JSON.stringify(saved) === JSON.stringify(settings);
    const need = Math.max(needOf(settings), needOf(saved));
    const nows =
      rule.kind === 'event' ? Array.from({ length: weeks }, (_, k) => nowMs - k * 7 * DAY) : [nowMs];
    const held: Held = {};
    const samples: PreviewResult['samples'] = [];
    let flagged = 0;
    let total = 0;
    let savedFlagged = 0;
    let savedTotal = 0;
    let looked = 0;
    let partial = ids.length > PREVIEW_LIMITS.people;
    for (const viewer of ids.slice(0, PREVIEW_LIMITS.people)) {
      if (Date.now() - started > PREVIEW_LIMITS.runMs) {
        partial = true;
        break;
      }
      await yieldNow();
      const { input, truncated } = this.personInput(
        accounts.get(viewer) ?? [],
        rule.kind === 'event' ? sinceMs - need : nowMs,
        this.known(viewer),
        general,
        names,
        id === 'deviceChurn',
      );
      if (truncated) partial = true;
      // What a set of settings finds in any of the weeks, each pattern counted once.
      const judge = (set: AnySettings, tried: boolean) => {
        const byKey = new Map<string, Finding>();
        const window = needOf(set);
        for (const t of nows) {
          const found = detectRule(
            id,
            t === nowMs && rule.kind === 'state'
              ? input
              : { ...input, now: t, plays: input.plays.filter((p) => p.start <= t && p.start > t - window) },
            set,
          );
          if (tried && t === nowMs) addHeld(held, found.held);
          for (const f of found.findings) {
            if (rule.kind === 'event' && f.lastAt < sinceMs) continue;
            const had = byKey.get(f.key);
            if (!had || f.score > had.score)
              byKey.set(
                f.key,
                had
                  ? {
                      ...f,
                      count: Math.max(f.count, had.count),
                      firstAt: Math.min(f.firstAt, had.firstAt),
                      lastAt: Math.max(f.lastAt, had.lastAt),
                    }
                  : f,
              );
          }
        }
        return byKey;
      };
      const byKey = judge(settings, true);
      const savedKeys = sameSettings ? byKey : judge(saved, false);
      if (savedKeys.size > 0) {
        savedFlagged++;
        savedTotal += savedKeys.size;
      }
      looked++;
      if (byKey.size === 0) continue;
      flagged++;
      total += byKey.size;
      const name =
        this.db.select({ n: viewers.name }).from(viewers).where(eq(viewers.id, viewer)).get()?.n ?? '';
      for (const f of byKey.values()) {
        if (perWeek)
          perWeek[Math.min(weeks - 1, Math.max(0, Math.floor((f.lastAt - sinceMs) / (7 * DAY))))]!++;
        samples.push({
          person: { id: viewer, name },
          confidence: f.confidence,
          at: new Date(f.lastAt).toISOString(),
          count: f.count,
          evidence: f.evidence,
        });
      }
    }
    samples.sort((a, b) => rank(b.confidence) - rank(a.confidence) || (a.at < b.at ? 1 : -1));
    return {
      rule: id,
      days: Math.round((nowMs - sinceMs) / DAY),
      people: looked,
      flagged,
      signals: total,
      perWeek,
      openNow: this.ruleViews().find((r) => r.id === id)?.counts.open ?? 0,
      // The saved settings run over the same days, so "tried" and "now" are the same kind of number.
      saved: { signals: savedTotal, flagged: savedFlagged },
      samples: samples.slice(0, 5),
      held,
      cityDays: this.env.cityDays(),
      partial,
    };
  }

  // ------------------------------------------------------------------ retention

  /**
   * Signals are kept for `keepDays` after they were last seen; a confirmed one stays, because it is the
   * record an admin acts on. Signals and exceptions of people who are gone go, and so do ended
   * "state" signals nobody decided about after a month. Called daily by the pass.
   */
  prune(): void {
    const now = this.now().getTime();
    const keep = new Date(now - this.general().keepDays * DAY).toISOString();
    this.db.run(sql`delete from signals where last_at < ${keep} and status <> 'confirmed'`);
    this.db.run(
      sql`delete from signals where resolved_at is not null and status = 'new' and resolved_at < ${new Date(now - 30 * DAY).toISOString()}`,
    );
    this.db.run(sql`delete from signals where viewer_id not in (select id from viewers)`);
    this.db.run(sql`delete from signal_exceptions where viewer_id not in (select id from viewers)`);
    // A teaching or holiday that ended stays in the person's list for a month, so it never vanishes unseen; an
    // open-ended one is never pruned: only an admin takes it back. One that an "expected" decision still rests on
    // stays too: it is how a pattern that goes on after it ended is asked about again.
    const month = new Date(now - 30 * DAY).toISOString();
    this.db.run(
      sql`delete from signal_exceptions where ((expires_at is not null and expires_at < ${month}) or (kind = 'away' and until < ${month}))
        and (signal_id is null or signal_id not in (select id from signals where status = 'expected'))`,
    );
    this.stripTowns(now);
    this.writeConfig('state', { ...this.state(), pruneAt: new Date(now).toISOString() });
  }

  /**
   * Evidence copies the town and region of a play, so it must not outlive the privacy setting that says how
   * long a play keeps them. Past `cityDays` a signal keeps the country, the times, the distance and what the
   * sentence is made of, and loses the towns (confirmed ones too: they are kept, not kept in full). Its key,
   * which names the places, goes with them; a signal that old is never matched against a new finding.
   */
  private stripTowns(now: number): void {
    // Never sooner than a pass can still see the sessions: a signal inside the look-back is found again, and a
    // stripped (`gone:`) key would let the same moment be raised a second time under a country key.
    const reach = needDaysOf(RULE_IDS, new Map(RULE_IDS.map((r) => [r, this.ruleSettings(r)] as const)));
    const cutoff = new Date(now - Math.max(this.env.cityDays(), reach + EDGE_DAYS) * DAY).toISOString();
    for (;;) {
      const rows = this.db
        .select()
        .from(signals)
        .where(
          and(
            sql`${signals.lastAt} < ${cutoff}`,
            sql`${signals.key} not like 'gone:%'`,
            sql`${signals.rule} <> 'dormancy'`,
          ),
        )
        .limit(500)
        .all();
      if (rows.length === 0) return;
      this.db.transaction((tx) => {
        for (const r of rows)
          tx.update(signals)
            .set({
              evidence: withoutTowns(r.evidence as unknown as SignalEvidence) as never,
              key: `gone:${r.id}`,
            })
            .where(eq(signals.id, r.id))
            .run();
      });
    }
  }

  private notify(list: Array<Listener<SignalView>>, row?: SignalRow, ready?: SignalView): void {
    const v =
      ready ??
      (row
        ? view(
            row,
            (this.db.select({ n: viewers.name }).from(viewers).where(eq(viewers.id, row.viewerId)).get()?.n ??
              '') as string,
          )
        : null);
    if (!v) return;
    for (const l of list) {
      try {
        l(v);
      } catch {
        // A listener that fails must not stop a pass.
      }
    }
  }
}

// ---------------------------------------------------------------------- helpers

interface PlayRow {
  id: number;
  title: string;
  subtitle: string | null;
  startedAt: string;
  endAt: string;
  playedMs: number;
  geoKind: string | null;
  hosting: number | null;
  country: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  acc: number | null;
  asn: number | null;
  network: string | null;
  device: number | null;
  deviceName: string | null;
}

/** A stored play as the rules see it. A play with no usable times is left out: a clock that is wrong is not evidence. */
function toPlay(r: PlayRow, server: string | null): SignalPlay | null {
  const start = Date.parse(r.startedAt);
  if (!Number.isFinite(start)) return null;
  const played = start + Number(r.playedMs);
  const seen = Date.parse(r.endAt);
  // A stream left paused is open for hours but was playing for minutes: it counts for as long as it played.
  const end = Number.isFinite(seen) ? Math.min(seen, played) : played;
  if (end - start < MIN_PLAY_MS) return null;
  const hosting = Boolean(r.hosting);
  const origin = originOf({
    geoKind: r.geoKind,
    hosting,
    country: r.country,
    region: r.region,
    city: r.city,
    lat: r.lat,
    lon: r.lon,
    accuracyKm: r.acc,
  });
  return {
    id: r.id,
    start,
    end,
    title: r.title,
    subtitle: r.subtitle,
    server,
    origin,
    spot:
      origin.kind === 'place'
        ? spotOf({ country: origin.country, lat: r.lat, lon: r.lon, accuracyKm: r.acc }, origin.level)
        : null,
    geoKind: r.geoKind,
    hosting,
    country: r.country,
    region: r.region,
    asn: r.asn,
    network: r.network,
    device: r.device,
    deviceName: r.deviceName,
  };
}

/** `2026-08-01` becomes the last millisecond of that day, UTC. Anything else is not a date. */
export function endOfDay(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'invalid';
  const t = Date.parse(`${date}T23:59:59.999Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : 'invalid';
}

/** `2026-08-01` becomes the first millisecond of that day, UTC. Anything else is not a date. */
export function startOfDay(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'invalid';
  const t = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : 'invalid';
}

/** What a taught number stands for, read from the evidence it was taught from: the network's or the device's name. */
function labelOf(row: SignalView, t: Teach): string | null {
  if (t.kind === 'network') return row.evidence.plays.find((p) => p.asn === t.value)?.network ?? null;
  if (t.kind === 'device') return row.evidence.plays.find((p) => p.deviceId === t.value)?.device ?? null;
  return null;
}

function view(s: SignalRow, person: string): SignalView {
  const evidence = s.evidence as unknown as SignalEvidence;
  return {
    id: s.id,
    rule: s.rule as RuleId,
    person: { id: s.viewerId, name: person },
    key: s.key,
    firstAt: s.firstAt,
    lastAt: s.lastAt,
    count: s.count,
    confidence: s.confidence,
    score: s.score,
    evidence,
    status: s.status,
    statusAt: s.statusAt,
    statusBy: s.statusBy,
    note: s.note,
    via: s.viaSignalId,
    reopened: s.reopenedAt && s.reopenedWhy ? { at: s.reopenedAt, why: s.reopenedWhy } : null,
    detectedAt: s.detectedAt,
    resolvedAt: s.resolvedAt,
    offers: offersFor(s.rule as RuleId, evidence),
  };
}
