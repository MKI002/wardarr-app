// Rules and automations: when something happens (a signal is raised or confirmed, a stream starts),
// and it matches, do something that is safe by default: tell me, message the player, end the stream.
//
// What keeps it safe is structure, not care (decision 0029):
//   - the actions are a closed list in `@wardarr/core`; none touches an account of a media server;
//   - a rule starts in `watch`: it writes what it would have done to the log and does nothing. A rule
//     that can reach a player is turned on only after it was tried on the history and the admin
//     confirmed it, and any change of what it says puts it back to `watch`;
//   - every firing is a row of the log with its cause and result, written before the action runs, so
//     a crash never leaves an action without a record, and the limits read the log;
//   - limits: a cool-down per person and a daily cap per rule, an hourly cap over all rules, a
//     stricter one for endings, the master switch; a signal an admin marked as expected never fires;
//   - no action is an event: telling somebody, messaging and ending a stream write no signal, no status
//     and start no stream, so no rule can start another. The one way back is a player that starts again,
//     and the cool-down per person and the daily cap bound that.
// Stream endings go through `LiveService.act`: the same checks as the Now page (the stream must still be
// the one that was meant, the player must take commands), the same audit table, the reason shown first.
import {
  automationHash,
  automationMatches,
  defaultConditions,
  deliveryOf,
  limitFor,
  MAX_NAME,
  normalizeAutomation,
  normalizeLimits,
  normalizeSettings,
  reachesPlayers,
  simulateAutomation,
  AUTOMATION_MODES,
  type AutomationAction,
  type AutomationDefinition,
  type AutomationEvent,
  type AutomationLimits,
  type AutomationMode,
  type AutomationSettings,
  type Confidence,
  type DefinitionError,
  type PersonRef,
  type RuleId,
  type SignalEvidence,
} from '@wardarr/core';
import type { Language } from '@wardarr/i18n';
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  automationRules,
  automationRuns,
  automationSettings,
  signals,
  streamHistory,
  users,
  viewers,
} from '../db/schema.js';
import { HttpError } from '../http/validate.js';
import type { NotificationService } from '../notifications/service.js';
import { t } from '../notifications/render.js';
import { ownerKey, type PeopleChange, type PeopleService } from '../people/service.js';
import type { SignalsService, SignalView } from '../signals/service.js';
import type { StartedPlay, StreamHistoryService } from '../streams/history.js';
import { MAX_TEXT, type LiveService } from '../streams/live.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** The most rules: an admin writes a handful, and every event is tried against all of them. */
export const MAX_RULES = 50;
/** Events waiting for their turn; more are dropped and counted, so a flood cannot pile up in memory. */
const MAX_QUEUED = 200;
/** The log keeps at most this many rows, whatever `keepDays` says. */
export const MAX_RUNS = 20_000;
/** A test looks at no more than this many plays or signals, the newest ones, and says when it was cut. */
const PREVIEW_ROWS = 20_000;
export const PREVIEW_MAX_DAYS = 90;
/** Held rows of one kind for one person and rule within this long are one row with a count. */
const FOLD_HELD_MS = HOUR;
const SHOWN_RUNS = 25;
/** A rule that can reach a player is turned on only after a test that looked back this many days... */
export const MIN_TEST_DAYS = 30;
/** ...and that ran within this long: what was true a week ago is not what the history says now. */
export const TEST_VALID_MS = 24 * HOUR;
const ACTIVITY_DAYS = 30;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type RuleRow = typeof automationRules.$inferSelect;
type RunRow = typeof automationRuns.$inferSelect;

export type ControlResult =
  | 'sent'
  | 'partial'
  | 'failed'
  | 'noStream'
  | 'gone'
  | 'changed'
  | 'unsupported'
  | 'notControllable'
  | 'rateLimited'
  | 'lowConfidence'
  | 'endLimit'
  /** Another action on this very stream was still running: nothing was sent. */
  | 'busy'
  /** The media server could not be reached (circuit open, streams unreadable): nothing was sent. */
  | 'notSent'
  /** The rule was edited or turned off, or the master switch went off, while it waited its turn. */
  | 'stopped';

export type ActionResult =
  | {
      action: 'notify';
      result: 'sent' | 'partial' | 'failed' | 'rateLimited' | 'noChannel' | 'stopped';
      sent: number;
      channels: number;
    }
  | { action: 'message' | 'end'; result: ControlResult; server?: string };

export interface RuleView {
  id: number;
  name: string;
  mode: AutomationMode;
  definition: AutomationDefinition;
  limits: AutomationLimits;
  hash: string;
  /** What was tried on the history is what is saved. */
  tested: boolean;
  /** It can reach a player: turning it on needs a test and a confirmation. */
  reaches: boolean;
  actedBy: string | null;
  actedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastAt: string | null;
  /** The last `ACTIVITY_DAYS` days, oldest first: [acted, would have acted, held back]. */
  perDay: Array<[number, number, number]>;
}

export interface RunView {
  id: number;
  at: string;
  ruleId: number;
  ruleName: string;
  trigger: string;
  person: PersonRef | null;
  outcome: 'fired' | 'watched' | 'held';
  held: string | null;
  cause: Record<string, unknown>;
  results: Array<Record<string, unknown>>;
  count: number;
}

export interface Overview {
  settings: AutomationSettings;
  rules: RuleView[];
  runs: RunView[];
  /** Over all rules, per day, oldest first: [acted, would have acted, held back]. */
  days: Array<{ day: string; counts: [number, number, number] }>;
  /** Events dropped because too many were waiting. */
  dropped: number;
  /** What the last hour used of the hourly limits. */
  used: { perHour: number; endsPerHour: number };
  maxRules: number;
}

export interface Preview {
  hash: string;
  days: number;
  /** Events looked at (signals, or plays), and how many of them the rule described. */
  looked: number;
  matched: number;
  wouldFire: number;
  held: { cooldown: number; ruleLimit: number };
  /** Signals marked as expected since: they would not have fired. */
  expected: number;
  /** Per day over the look-back, oldest first: how many times it would have fired. */
  perDay: number[];
  samples: Array<{ at: string; person: PersonRef | null; cause: Record<string, unknown> }>;
  /** The first moment really covered: later than the window when the rows were cut, or when Wardarr is younger. */
  coveredFrom: string;
  /** Whole days from `coveredFrom` to now: what a rule that reaches a player is held to (`MIN_TEST_DAYS`). */
  coveredDays: number;
  partial: boolean;
}

interface Actor {
  id: string | null;
  name: string;
}

const clean = (raw: unknown, max: number): string =>
  String(raw ?? '')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

function definitionOf(row: RuleRow): AutomationDefinition {
  const n = normalizeAutomation({ trigger: row.trigger, conditions: row.conditions, actions: row.actions });
  // A row that no longer reads as a rule (written by another version) does nothing rather than something else.
  return n.ok
    ? n.value
    : { trigger: 'signalRaised', conditions: defaultConditions('signalRaised'), actions: [] };
}
const limitsOf = (row: RuleRow): AutomationLimits =>
  normalizeLimits({ cooldownMin: row.cooldownMin, maxPerDay: row.maxPerDay });

const resultOf = (err: unknown): ControlResult => {
  if (!(err instanceof HttpError)) return 'failed';
  switch (err.code) {
    case 'sessionGone':
    case 'notFound':
      return 'gone';
    case 'sessionChanged':
      return 'changed';
    case 'notControllable':
      return 'notControllable';
    case 'unsupported':
      return 'unsupported';
    case 'tooManyRequests':
      return 'rateLimited';
    case 'actionRunning':
      return 'busy';
    case 'controlFailed': {
      const d = err.details as { partial?: boolean; sent?: boolean } | undefined;
      return d?.sent === false ? 'notSent' : d?.partial ? 'partial' : 'failed';
    }
    default:
      return 'failed';
  }
};

export class AutomationsService {
  private chain: Promise<void> = Promise.resolve();
  private waiting = 0;
  private droppedEvents = 0;
  /** Rules that are not off, by trigger. Rebuilt when a rule changes. */
  private active: Map<string, Array<{ row: RuleRow; def: AutomationDefinition }>> | null = null;

  constructor(
    private readonly db: Db,
    private readonly deps: {
      people: PeopleService;
      live: LiveService;
      notifications: NotificationService;
      serverNames: () => Map<string, string>;
    },
    private readonly now: () => Date = () => new Date(),
  ) {
    deps.people.onChange((tx, change) => this.peopleChanged(tx, change));
  }

  /** Listens for what rules start from. Called once, where the services are put together. */
  listen(signalsService: SignalsService, history: StreamHistoryService): void {
    signalsService.onRaised((s) => this.signalEvent('signalRaised', s));
    signalsService.onStatus((s) => {
      if (s.status === 'confirmed') this.signalEvent('signalConfirmed', s);
    });
    history.onStarted((p) => this.streamEvent(p));
  }

  /** For a trigger of another feature (standing, violations): one event, judged in turn like the others. */
  handle(event: AutomationEvent): void {
    this.enqueue(event);
  }

  // --------------------------------------------------------------- settings

  settings(): AutomationSettings {
    const row = this.db.select().from(automationSettings).where(eq(automationSettings.id, 1)).get();
    return normalizeSettings(row?.config);
  }

  /** What is not in `raw` stays as it is: a partial body never switches the master switch back on. */
  saveSettings(raw: unknown): AutomationSettings {
    const body = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {};
    const { enabled, ...rest } = body as Record<string, unknown>;
    const next = normalizeSettings({
      ...this.settings(),
      ...rest,
      ...(typeof enabled === 'boolean' ? { enabled } : {}),
    });
    const at = this.now().toISOString();
    this.db
      .insert(automationSettings)
      .values({ id: 1, config: next as unknown as Record<string, unknown>, updatedAt: at })
      .onConflictDoUpdate({
        target: automationSettings.id,
        set: { config: next as unknown as Record<string, unknown>, updatedAt: at },
      })
      .run();
    return next;
  }

  // ------------------------------------------------------------------ rules

  private rows(): RuleRow[] {
    return this.db.select().from(automationRules).orderBy(automationRules.id).all();
  }

  private row(id: number): RuleRow {
    const row = this.db.select().from(automationRules).where(eq(automationRules.id, id)).get();
    if (!row) throw new HttpError(404, 'notFound');
    return row;
  }

  private invalidate(): void {
    this.active = null;
  }

  private rulesFor(trigger: string) {
    if (!this.active) {
      this.active = new Map();
      for (const row of this.rows()) {
        if (row.mode === 'off') continue;
        const def = definitionOf(row);
        (this.active.get(def.trigger) ?? this.active.set(def.trigger, []).get(def.trigger)!).push({
          row,
          def,
        });
      }
    }
    return this.active.get(trigger) ?? [];
  }

  /**
   * What was tried is what is saved, the test looked back far enough to be worth something, and it is
   * recent: a rule that reaches a player is turned on from a test of the last day over at least a month.
   */
  private isTested(row: RuleRow, def: AutomationDefinition): boolean {
    if (row.previewedHash === null || row.previewedHash !== row.hash) return false;
    if (!reachesPlayers(def)) return true;
    const at = row.previewedAt ? Date.parse(row.previewedAt) : NaN;
    return (
      (row.previewedDays ?? 0) >= MIN_TEST_DAYS &&
      Number.isFinite(at) &&
      this.now().getTime() - at <= TEST_VALID_MS
    );
  }

  private view(
    row: RuleRow,
    activity: Map<number, Array<[number, number, number]>>,
    last: Map<number, string>,
  ): RuleView {
    const definition = definitionOf(row);
    const limits = limitsOf(row);
    return {
      id: row.id,
      name: row.name,
      mode: row.mode,
      definition,
      limits,
      hash: row.hash,
      tested: this.isTested(row, definition),
      reaches: reachesPlayers(definition),
      actedBy: row.actedBy,
      actedAt: row.actedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastAt: last.get(row.id) ?? null,
      perDay: activity.get(row.id) ?? [],
    };
  }

  /** What the page shows: the rules, the latest firings, and the days of the last month. */
  overview(tz = 0): Overview {
    const days = this.dayKeys(ACTIVITY_DAYS, tz);
    const index = new Map(days.map((d, i) => [d, i]));
    const since = new Date(this.now().getTime() - (ACTIVITY_DAYS + 1) * DAY).toISOString();
    const mod = `${tz >= 0 ? '+' : '-'}${Math.abs(tz)} minutes`;
    const groups = this.db.all(sql`
      select rule_id as ruleId, strftime('%Y-%m-%d', at, ${mod}) as day, outcome, sum(count) as n
      from automation_runs where at >= ${since} group by rule_id, day, outcome`) as Array<{
      ruleId: number;
      day: string;
      outcome: string;
      n: number;
    }>;
    const empty = () => days.map((): [number, number, number] => [0, 0, 0]);
    const perRule = new Map<number, Array<[number, number, number]>>();
    const total = empty();
    for (const g of groups) {
      const i = index.get(g.day);
      if (i === undefined) continue;
      const slot = g.outcome === 'fired' ? 0 : g.outcome === 'watched' ? 1 : 2;
      (perRule.get(g.ruleId) ?? perRule.set(g.ruleId, empty()).get(g.ruleId)!)[i]![slot] += g.n;
      total[i]![slot] += g.n;
    }
    const lastRows = this.db.all(sql`
      select rule_id as ruleId, max(at) as at from automation_runs where outcome != 'held' group by rule_id`) as Array<{
      ruleId: number;
      at: string;
    }>;
    const last = new Map(lastRows.map((r) => [r.ruleId, r.at]));
    const hourAgo = new Date(this.now().getTime() - HOUR).toISOString();
    return {
      settings: this.settings(),
      rules: this.rows().map((r) => this.view(r, perRule, last)),
      runs: this.runs({ limit: SHOWN_RUNS }),
      days: days.map((day, i) => ({ day, counts: total[i]! })),
      dropped: this.droppedEvents,
      used: { perHour: this.firedSince(hourAgo, false), endsPerHour: this.firedSince(hourAgo, true) },
      maxRules: MAX_RULES,
    };
  }

  private dayKeys(n: number, tz: number): string[] {
    const t = this.now().getTime() + tz * MIN;
    return Array.from({ length: n }, (_, i) => new Date(t - (n - 1 - i) * DAY).toISOString().slice(0, 10));
  }

  runs(q: { rule?: number; before?: number; limit?: number }): RunView[] {
    const where = [
      q.rule ? eq(automationRuns.ruleId, q.rule) : undefined,
      q.before ? lt(automationRuns.id, q.before) : undefined,
    ].filter((x) => x !== undefined);
    return this.db
      .select()
      .from(automationRuns)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(automationRuns.id))
      .limit(Math.min(Math.max(q.limit ?? SHOWN_RUNS, 1), 100))
      .all()
      .map(runView);
  }

  private parse(raw: { name: unknown; definition: unknown; limits: unknown }) {
    const name = clean(raw.name, MAX_NAME);
    if (!name) throw new HttpError(400, 'invalidInput', [{ path: 'name', code: 'too_small' }]);
    const def = normalizeAutomation(raw.definition);
    if (!def.ok) throw new HttpError(400, 'invalidRule', { reason: def.error satisfies DefinitionError });
    const limits = normalizeLimits(raw.limits);
    return { name, definition: def.value, limits, hash: automationHash(def.value, limits) };
  }

  create(raw: { name: unknown; definition: unknown; limits: unknown }, actor: Actor): RuleView {
    if (this.rows().length >= MAX_RULES) throw new HttpError(409, 'tooManyRules', { count: MAX_RULES });
    const p = this.parse(raw);
    const at = this.now().toISOString();
    // A new rule only watches: nothing it says reaches anybody until it is turned on.
    const row = this.db
      .insert(automationRules)
      .values({
        name: p.name,
        mode: 'watch',
        trigger: p.definition.trigger,
        conditions: p.definition.conditions as unknown as Record<string, unknown>,
        actions: p.definition.actions as unknown as Array<Record<string, unknown>>,
        cooldownMin: p.limits.cooldownMin,
        maxPerDay: p.limits.maxPerDay,
        hash: p.hash,
        createdBy: actor.name.slice(0, 80),
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    this.invalidate();
    return this.view(row, new Map(), new Map());
  }

  update(id: number, raw: { name: unknown; definition: unknown; limits: unknown }): RuleView {
    const was = this.row(id);
    const p = this.parse(raw);
    const changed = p.hash !== was.hash;
    // What a rule says changed: if it can reach a player it goes back to watching until it is tried and confirmed again.
    const mode: AutomationMode =
      changed && was.mode === 'act' && reachesPlayers(p.definition) ? 'watch' : was.mode;
    const row = this.db
      .update(automationRules)
      .set({
        name: p.name,
        mode,
        trigger: p.definition.trigger,
        conditions: p.definition.conditions as unknown as Record<string, unknown>,
        actions: p.definition.actions as unknown as Array<Record<string, unknown>>,
        cooldownMin: p.limits.cooldownMin,
        maxPerDay: p.limits.maxPerDay,
        hash: p.hash,
        // Back to A after B is not A tried: any change of what it says forgets the test.
        ...(changed ? { previewedHash: null, previewedAt: null, previewedDays: null } : {}),
        updatedAt: this.now().toISOString(),
      })
      .where(eq(automationRules.id, id))
      .returning()
      .get();
    this.invalidate();
    return this.view(row, new Map(), new Map());
  }

  /**
   * Turns a rule off, to watching, or on. On, for a rule that can reach a player, needs `confirm` and a test
   * of exactly this rule: the admin saw what it would have done before it can do it.
   */
  setMode(
    id: number,
    mode: AutomationMode,
    opts: { confirm?: boolean; hash?: string },
    actor: Actor,
  ): RuleView {
    if (!AUTOMATION_MODES.includes(mode)) throw new HttpError(400, 'invalidInput');
    const was = this.row(id);
    const def = definitionOf(was);
    if (mode === 'act' && reachesPlayers(def)) {
      if (opts.confirm !== true) throw new HttpError(400, 'confirm');
      // The admin confirmed one version of the rule; another tab or admin may have saved another since.
      if (opts.hash !== was.hash) throw new HttpError(409, 'ruleChanged');
      if (!this.isTested(was, def)) throw new HttpError(409, 'testFirst');
    }
    const at = this.now().toISOString();
    const row = this.db
      .update(automationRules)
      .set({
        mode,
        updatedAt: at,
        ...(mode === 'act' ? { actedBy: actor.name.slice(0, 80), actedAt: at } : {}),
      })
      .where(eq(automationRules.id, id))
      .returning()
      .get();
    this.invalidate();
    return this.view(row, new Map(), new Map());
  }

  remove(id: number): void {
    this.row(id);
    this.db.transaction((tx) => {
      tx.delete(automationRuns).where(eq(automationRuns.ruleId, id)).run();
      tx.delete(automationRules).where(eq(automationRules.id, id)).run();
    });
    this.invalidate();
  }

  // ------------------------------------------------------------------ events

  private signalEvent(kind: 'signalRaised' | 'signalConfirmed', s: SignalView): void {
    this.enqueue({
      kind,
      at: this.now().getTime(),
      person: s.person,
      signal: {
        id: s.id,
        rule: s.rule,
        confidence: s.confidence,
        count: s.count,
        lastAt: Date.parse(s.lastAt),
      },
    });
  }

  private streamEvent(p: StartedPlay): void {
    if (this.rulesFor('streamStarted').length === 0) return;
    const names = this.deps.serverNames();
    const owners = this.deps.people.owners();
    const person = owners.get(ownerKey(p.instanceId, p.user)) ?? null;
    const open = this.db
      .select({ instanceId: streamHistory.instanceId, user: streamHistory.user })
      .from(streamHistory)
      .where(and(inArray(streamHistory.instanceId, [...names.keys()]), isNull(streamHistory.endedAt)))
      .all();
    this.enqueue({
      kind: 'streamStarted',
      at: Date.parse(p.startedAt),
      person: person ? { id: person.id, name: person.name } : null,
      stream: {
        playId: p.playId,
        instanceId: p.instanceId,
        server: names.get(p.instanceId) ?? '',
        sessionId: p.sessionId,
        title: p.title.slice(0, MAX_TEXT),
        subtitle: p.subtitle === null ? null : p.subtitle.slice(0, MAX_TEXT),
        user: p.user.slice(0, MAX_TEXT),
        startedAt: p.startedAt,
        delivery: deliveryOf({ playMethod: p.playMethod, transcoding: p.transcoding }),
      },
      open: {
        person: person
          ? open.filter((o) => owners.get(ownerKey(o.instanceId, o.user))?.id === person.id).length
          : 0,
        server: open.filter((o) => o.instanceId === p.instanceId).length,
      },
    });
  }

  /** One at a time, in order, and never more than `MAX_QUEUED` waiting. */
  private enqueue(e: AutomationEvent): void {
    if (this.rulesFor(e.kind).length === 0 || !this.settings().enabled) return;
    if (this.waiting >= MAX_QUEUED) {
      this.droppedEvents++;
      return;
    }
    this.waiting++;
    this.chain = this.chain
      .then(() => this.process(e))
      .catch(() => undefined)
      .finally(() => {
        this.waiting--;
      });
  }

  /** Resolves when the events so far were handled. For tests. */
  idle(): Promise<void> {
    return this.chain;
  }

  private async process(e: AutomationEvent): Promise<void> {
    if (!this.settings().enabled) return;
    for (const { row, def } of this.rulesFor(e.kind)) {
      if (!automationMatches(e, def)) continue;
      // The rule may have changed while this waited: fire only what is saved now.
      const fresh = this.db.select().from(automationRules).where(eq(automationRules.id, row.id)).get();
      if (!fresh || fresh.mode === 'off' || fresh.hash !== row.hash) continue;
      await this.fire(fresh, def, e);
    }
  }

  // ------------------------------------------------------------------ firing

  private limitState(ruleId: number, personId: number | null, nowMs: number) {
    const mine = and(
      eq(automationRuns.ruleId, ruleId),
      personId === null ? isNull(automationRuns.personId) : eq(automationRuns.personId, personId),
      inArray(automationRuns.outcome, ['fired', 'watched']),
    );
    const last = this.db
      .select({ at: automationRuns.at })
      .from(automationRuns)
      .where(mine)
      .orderBy(desc(automationRuns.at))
      .limit(1)
      .get();
    const day = this.db
      .select({ n: sql<number>`count(*)` })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.ruleId, ruleId),
          inArray(automationRuns.outcome, ['fired', 'watched']),
          gte(automationRuns.at, new Date(nowMs - DAY).toISOString()),
        ),
      )
      .get();
    return { lastAt: last ? Date.parse(last.at) : null, firedInDay: day?.n ?? 0 };
  }

  /** Firings that acted (or ended a stream) since a moment. */
  private firedSince(sinceIso: string, endsOnly: boolean): number {
    return (
      this.db
        .select({ n: sql<number>`count(*)` })
        .from(automationRuns)
        .where(
          and(
            gte(automationRuns.at, sinceIso),
            eq(automationRuns.outcome, 'fired'),
            endsOnly ? eq(automationRuns.ended, true) : undefined,
          ),
        )
        .get()?.n ?? 0
    );
  }

  private causeOf(e: AutomationEvent): Record<string, unknown> {
    return e.kind === 'streamStarted'
      ? {
          kind: 'stream',
          title: e.stream.title,
          subtitle: e.stream.subtitle,
          server: e.stream.server,
          delivery: e.stream.delivery,
          user: e.person ? null : e.stream.user,
          open: e.open,
        }
      : {
          kind: 'signal',
          signalId: e.signal.id,
          rule: e.signal.rule,
          confidence: e.signal.confidence,
          count: e.signal.count,
        };
  }

  private async fire(row: RuleRow, def: AutomationDefinition, e: AutomationEvent): Promise<void> {
    const nowMs = this.now().getTime();
    const at = new Date(nowMs).toISOString();
    const settings = this.settings();
    let held: string | null = null;

    if (e.kind !== 'streamStarted') {
      // What the admin decided is read now, not when the signal was raised: "expected" never fires, and a
      // confirmation that was taken back in the meantime is not one.
      const s = this.db
        .select({ status: signals.status, resolvedAt: signals.resolvedAt })
        .from(signals)
        .where(eq(signals.id, e.signal.id))
        .get();
      if (!s || s.resolvedAt !== null) return;
      if (s.status === 'expected') held = 'expected';
      else if (e.kind === 'signalConfirmed' && s.status !== 'confirmed') return;
    }
    if (!held) held = limitFor(limitsOf(row), this.limitState(row.id, e.person?.id ?? null, nowMs), nowMs);
    if (
      !held &&
      row.mode === 'act' &&
      this.firedSince(new Date(nowMs - HOUR).toISOString(), false) >= settings.perHour
    )
      held = 'globalLimit';
    if (held) return this.logHeld(row, e, held, at);

    const acting = row.mode === 'act';
    const run = this.db
      .insert(automationRuns)
      .values({
        at,
        ruleId: row.id,
        ruleName: row.name,
        trigger: def.trigger,
        personId: e.person?.id ?? null,
        personName: e.person?.name ?? null,
        outcome: acting ? 'fired' : 'watched',
        cause: this.causeOf(e),
        results: def.actions.map((a) => ({ action: a.kind, result: 'watch' })),
      })
      .returning({ id: automationRuns.id })
      .get();
    if (!acting) return;

    const results: ActionResult[] = [];
    for (const a of def.actions) {
      // An action can wait (a notification has its own timeout): what was saved and switched on when the
      // firing began may not be now, and the next action must not outlive that.
      if (!this.stillActing(row)) {
        results.push(
          a.kind === 'notify'
            ? { action: 'notify', result: 'stopped', sent: 0, channels: 0 }
            : { action: a.kind, result: 'stopped' },
        );
        continue;
      }
      if (a.kind === 'notify') results.push(await this.notify(row, a, e));
      else if (
        a.kind === 'end' &&
        this.firedSince(new Date(this.now().getTime() - HOUR).toISOString(), true) >= settings.endsPerHour
      )
        results.push({ action: 'end', result: 'endLimit' });
      else results.push(await this.control(row, a, e, run.id));
    }
    // An ending counts against the hourly allowance only if the server was actually asked.
    const ended = results.some((r) => r.action === 'end' && ['sent', 'partial', 'failed'].includes(r.result));
    this.db
      .update(automationRuns)
      .set({ results: results as unknown as Array<Record<string, unknown>>, ended })
      .where(eq(automationRuns.id, run.id))
      .run();
  }

  /** The rule as saved is still the one that fired, still acting, and automations are still on. */
  private stillActing(row: RuleRow): boolean {
    const now = this.db.select().from(automationRules).where(eq(automationRules.id, row.id)).get();
    return !!now && now.mode === 'act' && now.hash === row.hash && this.settings().enabled;
  }

  /** A firing a limit or a decision held back: one row for a run of them, with a count. */
  private logHeld(row: RuleRow, e: AutomationEvent, why: string, at: string): void {
    const person = e.person?.id ?? null;
    const near = this.db
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.ruleId, row.id),
          person === null ? isNull(automationRuns.personId) : eq(automationRuns.personId, person),
          eq(automationRuns.outcome, 'held'),
          eq(automationRuns.held, why),
          gte(automationRuns.at, new Date(Date.parse(at) - FOLD_HELD_MS).toISOString()),
        ),
      )
      .orderBy(desc(automationRuns.at))
      .limit(1)
      .get();
    if (near) {
      this.db
        .update(automationRuns)
        .set({ count: sql`${automationRuns.count} + 1`, at })
        .where(eq(automationRuns.id, near.id))
        .run();
      return;
    }
    this.db
      .insert(automationRuns)
      .values({
        at,
        ruleId: row.id,
        ruleName: row.name,
        trigger: e.kind,
        personId: person,
        personName: e.person?.name ?? null,
        outcome: 'held',
        held: why,
        cause: this.causeOf(e),
      })
      .run();
  }

  // ------------------------------------------------------------------ actions

  private async notify(
    row: RuleRow,
    a: Extract<AutomationAction, { kind: 'notify' }>,
    e: AutomationEvent,
  ): Promise<ActionResult> {
    try {
      const out = await this.deps.notifications.automation(a.channels, (lang) => this.words(lang, row, e));
      return {
        action: 'notify',
        channels: out.channels,
        sent: out.sent,
        result:
          out.channels === 0
            ? 'noChannel'
            : out.sent === out.channels
              ? 'sent'
              : out.sent > 0
                ? 'partial'
                : out.rateLimited === out.channels
                  ? 'rateLimited'
                  : 'failed',
      };
    } catch {
      return { action: 'notify', channels: 0, sent: 0, result: 'failed' };
    }
  }

  /** What a message says, in the language of the channel. Names and titles only: never an address. */
  private words(lang: Language, row: RuleRow, e: AutomationEvent) {
    if (e.kind === 'streamStarted') {
      const who = e.person?.name ?? e.stream.user;
      return {
        level: 'info' as const,
        title: t(lang, 'automations.notify.stream.title', { rule: row.name }),
        body: t(lang, 'automations.notify.stream.body', {
          person: who,
          title: e.stream.title,
          server: e.stream.server,
          delivery: t(lang, `automations.delivery.${e.stream.delivery}`),
        }),
        path: '/now',
      };
    }
    return {
      level: (e.signal.confidence === 'high' ? 'warning' : 'info') as 'warning' | 'info',
      title: t(lang, 'automations.notify.signal.title', { rule: row.name }),
      body: t(lang, `automations.notify.signal.${e.kind}`, {
        person: e.person.name,
        signal: t(lang, `signals.rules.${e.signal.rule}.name`),
        confidence: t(lang, `signals.confidence.${e.signal.confidence}`),
      }),
      path: `/signals?signal=${e.signal.id}`,
    };
  }

  /** The stream a rule's message or ending is for, as it is recorded; null when none is open. */
  private target(e: AutomationEvent): StartedPlay | null {
    if (e.kind === 'streamStarted')
      return {
        playId: e.stream.playId,
        instanceId: e.stream.instanceId,
        sessionId: e.stream.sessionId,
        user: e.stream.user,
        title: e.stream.title,
        subtitle: e.stream.subtitle,
        startedAt: e.stream.startedAt,
        playMethod: null,
        transcoding: false,
      };
    // A signal names the plays it was made from; the stream to act on is the newest of them that still runs.
    const s = this.db
      .select({ evidence: signals.evidence })
      .from(signals)
      .where(eq(signals.id, e.signal.id))
      .get();
    const ids = ((s?.evidence as unknown as SignalEvidence | undefined)?.plays ?? []).map((p) => p.id);
    if (ids.length === 0) return null;
    const open = this.db
      .select()
      .from(streamHistory)
      .where(and(inArray(streamHistory.id, ids), isNull(streamHistory.endedAt)))
      .orderBy(desc(streamHistory.startedAt))
      .limit(1)
      .get();
    return open
      ? {
          playId: open.id,
          instanceId: open.instanceId,
          sessionId: open.sessionId,
          user: open.user.slice(0, MAX_TEXT),
          title: open.title.slice(0, MAX_TEXT),
          subtitle: open.subtitle === null ? null : open.subtitle.slice(0, MAX_TEXT),
          startedAt: open.startedAt,
          playMethod: null,
          transcoding: false,
        }
      : null;
  }

  private async control(
    row: RuleRow,
    a: Extract<AutomationAction, { kind: 'message' | 'end' }>,
    e: AutomationEvent,
    runId: number,
  ): Promise<ActionResult> {
    // A first sight of something weak is not a reason to end somebody's stream, unless the rule says so.
    if (a.kind === 'end' && e.kind === 'signalRaised' && e.signal.confidence === 'low' && !a.allowLow)
      return { action: 'end', result: 'lowConfidence' };
    const play = this.target(e);
    if (!play) return { action: a.kind, result: 'noStream' };
    const server = this.deps.serverNames().get(play.instanceId);
    // Counted once the server is about to be asked, before the answer, so a crash or a failure does not buy a
    // second try. A refusal before anything was sent (the stream is gone, the player takes no commands, the
    // minute's limit) is not an ending and does not use the hour's allowance: `fire` settles it at the end.
    if (a.kind === 'end')
      this.db.update(automationRuns).set({ ended: true }).where(eq(automationRuns.id, runId)).run();
    try {
      await this.deps.live.act(
        { id: `automation:${row.id}`, name: `Automation: ${row.name}`.slice(0, 80) },
        play.instanceId,
        play.sessionId,
        a.kind === 'end' ? 'end' : 'message',
        a.kind === 'end' ? a.reason : a.text,
        { title: play.title, subtitle: play.subtitle, user: play.user, startedAt: play.startedAt },
      );
      return { action: a.kind, result: 'sent', server };
    } catch (err) {
      return { action: a.kind, result: resultOf(err), server };
    }
  }

  // ------------------------------------------------------------------- test

  /**
   * What a rule would have done over the last days: the signals or plays that were there, the rule's
   * conditions and its limits, applied in the order things happened. It writes only one thing: when it was
   * asked for a saved rule (`ruleId`) and that rule is exactly what was tried, the rule remembers it.
   */
  preview(raw: { definition: unknown; limits: unknown }, days: number, tz = 0, ruleId?: number): Preview {
    const def = normalizeAutomation(raw.definition);
    if (!def.ok) throw new HttpError(400, 'invalidRule', { reason: def.error });
    const limits = normalizeLimits(raw.limits);
    const hash = automationHash(def.value, limits);
    const nowMs = this.now().getTime();
    const sinceMs = nowMs - days * DAY;
    const since = new Date(sinceMs).toISOString();
    let expected = 0;
    let partial = false;
    let covered = since;
    let events: AutomationEvent[];

    if (def.value.trigger === 'streamStarted') {
      const rows = this.db
        .select({
          id: streamHistory.id,
          instanceId: streamHistory.instanceId,
          sessionId: streamHistory.sessionId,
          user: streamHistory.user,
          title: streamHistory.title,
          subtitle: streamHistory.subtitle,
          startedAt: streamHistory.startedAt,
          endedAt: streamHistory.endedAt,
          lastSeenAt: streamHistory.lastSeenAt,
          playMethod: streamHistory.playMethod,
          transcoding: streamHistory.transcoding,
        })
        .from(streamHistory)
        // Plays imported from elsewhere carry no delivery detail a rule could judge; only what Wardarr saw.
        .where(and(gte(streamHistory.startedAt, since), eq(streamHistory.source, 'live')))
        .orderBy(desc(streamHistory.startedAt))
        .limit(PREVIEW_ROWS)
        .all()
        .reverse();
      if (rows.length === PREVIEW_ROWS) {
        partial = true;
        covered = rows[0]!.startedAt;
      }
      const names = this.deps.serverNames();
      const owners = this.deps.people.owners();
      // Streams open at each start: the ones started before it and not ended yet.
      let active: Array<{ end: number; person: number | null; server: string }> = [];
      events = rows.map((r) => {
        const start = Date.parse(r.startedAt);
        const person = owners.get(ownerKey(r.instanceId, r.user)) ?? null;
        active = active.filter((x) => x.end > start);
        active.push({
          end: Date.parse(r.endedAt ?? r.lastSeenAt),
          person: person?.id ?? null,
          server: r.instanceId,
        });
        return {
          kind: 'streamStarted',
          at: start,
          person: person ? { id: person.id, name: person.name } : null,
          stream: {
            playId: r.id,
            instanceId: r.instanceId,
            server: names.get(r.instanceId) ?? '',
            sessionId: r.sessionId,
            title: r.title.slice(0, MAX_TEXT),
            subtitle: r.subtitle === null ? null : r.subtitle.slice(0, MAX_TEXT),
            user: r.user.slice(0, MAX_TEXT),
            startedAt: r.startedAt,
            delivery: deliveryOf({ playMethod: r.playMethod, transcoding: r.transcoding }),
          },
          open: {
            person: person ? active.filter((x) => x.person === person.id).length : 0,
            server: active.filter((x) => x.server === r.instanceId).length,
          },
        } satisfies AutomationEvent;
      });
    } else {
      const confirmed = def.value.trigger === 'signalConfirmed';
      const rows = this.db
        .select({
          id: signals.id,
          rule: signals.rule,
          confidence: signals.confidence,
          count: signals.count,
          lastAt: signals.lastAt,
          detectedAt: signals.detectedAt,
          statusAt: signals.statusAt,
          status: signals.status,
          viewerId: signals.viewerId,
          name: viewers.name,
        })
        .from(signals)
        .innerJoin(viewers, eq(viewers.id, signals.viewerId))
        .where(
          confirmed
            ? and(eq(signals.status, 'confirmed'), gte(signals.statusAt, since))
            : gte(signals.detectedAt, since),
        )
        // The newest first, so a cut drops the oldest and `coveredFrom` is true.
        .orderBy(desc(confirmed ? signals.statusAt : signals.detectedAt))
        .limit(PREVIEW_ROWS)
        .all()
        .reverse();
      partial = rows.length === PREVIEW_ROWS;
      if (partial) covered = (confirmed ? rows[0]!.statusAt : rows[0]!.detectedAt) ?? since;
      const kept = rows.filter((r) => r.status !== 'expected' || confirmed);
      expected = rows.length - kept.length;
      events = kept.map((r) => ({
        kind: def.value.trigger as 'signalRaised' | 'signalConfirmed',
        at: Date.parse((confirmed ? r.statusAt : r.detectedAt) ?? r.detectedAt),
        person: { id: r.viewerId, name: r.name },
        signal: {
          id: r.id,
          rule: r.rule as RuleId,
          confidence: r.confidence as Confidence,
          count: r.count,
          lastAt: Date.parse(r.lastAt),
        },
      }));
    }

    // A test cannot cover what Wardarr never saw: an install younger than the window is tried on its own age.
    if (!partial) covered = new Date(Math.max(sinceMs, this.firstSeen())).toISOString();
    const coveredDays = Math.max(0, Math.floor((nowMs - Date.parse(covered)) / DAY));
    const sim = simulateAutomation(events, def.value, limits);
    const keys = this.dayKeys(days, tz);
    const perDay = keys.map(() => 0);
    for (const f of sim.fired) {
      const i = keys.indexOf(new Date(f.at + tz * MIN).toISOString().slice(0, 10));
      if (i >= 0) perDay[i]!++;
    }
    if (ruleId !== undefined) {
      const saved = this.db
        .select({ hash: automationRules.hash })
        .from(automationRules)
        .where(eq(automationRules.id, ruleId))
        .get();
      if (saved?.hash === hash)
        this.db
          .update(automationRules)
          .set({
            previewedHash: hash,
            previewedAt: new Date(nowMs).toISOString(),
            previewedDays: Math.min(days, coveredDays),
          })
          .where(eq(automationRules.id, ruleId))
          .run();
    }
    return {
      hash,
      days,
      looked: events.length,
      matched: sim.matched,
      wouldFire: sim.fired.length,
      held: sim.held,
      expected,
      perDay,
      samples: sim.fired
        .slice(-8)
        .reverse()
        .map((f) => ({ at: new Date(f.at).toISOString(), person: f.person, cause: this.causeOf(f) })),
      coveredFrom: covered,
      coveredDays,
      partial,
    };
  }

  /** When Wardarr first has anything of this install: the first account, the first play or the first signal. */
  private firstSeen(): number {
    const first = (v: string | null | undefined) => (v ? Date.parse(v) : NaN);
    const at = [
      this.db
        .select({ v: sql<string | null>`min(${users.createdAt})` })
        .from(users)
        .get()?.v,
      this.db
        .select({ v: sql<string | null>`min(${streamHistory.startedAt})` })
        .from(streamHistory)
        // Imported plays reach back before Wardarr watched: they say nothing about how long it has been looking.
        .where(isNull(streamHistory.importId))
        .get()?.v,
      this.db
        .select({ v: sql<string | null>`min(${signals.detectedAt})` })
        .from(signals)
        .get()?.v,
    ]
      .map(first)
      .filter(Number.isFinite);
    return at.length ? Math.min(...at) : 0;
  }

  // ------------------------------------------------------- retention and people

  /** Daily: the log keeps `keepDays` and at most `MAX_RUNS` rows. */
  prune(): void {
    const cutoff = new Date(this.now().getTime() - this.settings().keepDays * DAY).toISOString();
    this.db.delete(automationRuns).where(lt(automationRuns.at, cutoff)).run();
    const edge = this.db
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .orderBy(desc(automationRuns.id))
      .limit(1)
      .offset(MAX_RUNS)
      .get();
    if (edge)
      this.db
        .delete(automationRuns)
        .where(lt(automationRuns.id, edge.id + 1))
        .run();
  }

  /** A merge moves what is about a person; forgetting deletes it. A rule never widens: one about a forgotten person is turned off. */
  private peopleChanged(tx: Tx, change: PeopleChange): void {
    if (change.kind === 'regroup') return;
    if (change.kind === 'forget')
      tx.delete(automationRuns).where(eq(automationRuns.personId, change.id)).run();
    else {
      const to = tx.select({ name: viewers.name }).from(viewers).where(eq(viewers.id, change.into)).get();
      tx.update(automationRuns)
        .set({ personId: change.into, personName: to?.name ?? null })
        .where(eq(automationRuns.personId, change.from))
        .run();
    }
    const gone = change.kind === 'forget' ? change.id : change.from;
    for (const row of tx.select().from(automationRules).all()) {
      const people = (row.conditions.people as number[] | undefined) ?? [];
      // A rule about the person who stays also changes: who it is about now includes the other's accounts.
      const widened = change.kind === 'merge' && people.includes(change.into);
      if (!people.includes(gone) && !widened) continue;
      const next = [
        ...new Set(people.flatMap((p) => (p !== gone ? [p] : change.kind === 'merge' ? [change.into] : []))),
      ];
      const def = definitionOf(row);
      const conditions = { ...row.conditions, people: next };
      const hash = automationHash({ ...def, conditions: { ...def.conditions, people: next } }, limitsOf(row));
      tx.update(automationRules)
        .set({
          conditions,
          hash,
          // Who it is about changed, so what was tried no longer holds.
          previewedHash: null,
          previewedAt: null,
          previewedDays: null,
          // About somebody who is gone and about nobody else: it must not become a rule about everyone.
          mode: next.length === 0 ? 'off' : row.mode === 'act' && reachesPlayers(def) ? 'watch' : row.mode,
          updatedAt: this.now().toISOString(),
        })
        .where(eq(automationRules.id, row.id))
        .run();
    }
    this.active = null;
  }
}

function runView(r: RunRow): RunView {
  return {
    id: r.id,
    at: r.at,
    ruleId: r.ruleId,
    ruleName: r.ruleName,
    trigger: r.trigger,
    person: r.personId === null ? null : { id: r.personId, name: r.personName ?? '' },
    outcome: r.outcome,
    held: r.held,
    cause: r.cause,
    results: r.results,
    count: r.count,
  };
}
