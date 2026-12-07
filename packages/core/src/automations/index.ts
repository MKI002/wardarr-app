// Rules and automations: trigger, conditions, actions. This file is pure (no clock, no I/O) so the
// server's engine, the test over the last days and the tests all use the same functions.
//
// A trigger is a kind of event; adding one (a person's standing, a violation) is an entry in
// `AUTOMATION_TRIGGERS`, a case in `automationMatches` and the words of the page. Nothing here
// can do anything: an action is a description, run by the server, behind its own limits.
import { CONFIDENCES, RULE_IDS, type Confidence, type RuleId } from '../signals/types.js';
import { cleanMessage } from '../streams/control.js';
import type { Delivery } from '../streams/conversion.js';

/** What can start a rule. The order is the order the form lists them in. */
export const AUTOMATION_TRIGGERS = ['signalRaised', 'signalConfirmed', 'streamStarted'] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

/**
 * What a rule may do. There is no action that touches an account of a media server (disabling,
 * deleting, changing access): the list is closed, and a test reads it. A rule with no action only
 * writes the log.
 */
export const AUTOMATION_ACTIONS = ['notify', 'message', 'end'] as const;
export type AutomationActionKind = (typeof AUTOMATION_ACTIONS)[number];

/** `watch` records what would have been done and does nothing; `act` does it. */
export const AUTOMATION_MODES = ['off', 'watch', 'act'] as const;
export type AutomationMode = (typeof AUTOMATION_MODES)[number];

/** A finding that was last seen longer ago than this is history, not news: no rule fires on it. */
export const FRESH_MS = 6 * 3_600_000;
export const MAX_ACTIONS = 3;
export const MAX_PEOPLE = 50;
export const MAX_CHANNELS = 10;
export const MAX_NAME = 80;

export type DeliveryChoice = 'any' | 'converted' | 'direct';

export interface AutomationConditions {
  /** People it is about (viewer ids); empty is anyone. */
  people: number[];
  // Signals.
  signals?: RuleId[];
  minConfidence?: Confidence;
  // Streams.
  delivery?: DeliveryChoice;
  /** The person has at least this many streams open, the new one included. */
  minPersonStreams?: number;
  /** The server has at least this many streams open, the new one included. */
  minServerStreams?: number;
  /** Local hours (0 to 23); the first may be larger than the second (22 to 6 is the night). */
  hours?: { from: number; to: number } | null;
  /** Minutes east of UTC when the rule was written; it does not follow daylight saving time. */
  tz?: number;
}

export type AutomationAction =
  /** Every enabled channel when `channels` is empty. */
  | { kind: 'notify'; channels: string[] }
  | { kind: 'message'; text: string }
  /** `reason` is shown to the viewer as the stream stops. `allowLow` lets it act on a first, low-confidence signal. */
  | { kind: 'end'; reason: string; allowLow: boolean };

export interface AutomationDefinition {
  trigger: AutomationTrigger;
  conditions: AutomationConditions;
  actions: AutomationAction[];
}

export interface AutomationLimits {
  /** After it fires for a person, it stays quiet for them this long. */
  cooldownMin: number;
  /** At most this many firings of one rule in 24 hours. */
  maxPerDay: number;
}
export const DEFAULT_LIMITS: AutomationLimits = { cooldownMin: 60, maxPerDay: 10 };

export interface AutomationSettings {
  /** The master switch: off, no rule looks at anything. */
  enabled: boolean;
  /** Most firings that act, over all rules, in an hour. */
  perHour: number;
  /** Most streams ended, over all rules, in an hour. */
  endsPerHour: number;
  /** Days the log of firings is kept. */
  keepDays: number;
}
export const DEFAULT_SETTINGS: AutomationSettings = {
  enabled: true,
  perHour: 30,
  endsPerHour: 3,
  keepDays: 90,
};

export interface PersonRef {
  id: number;
  name: string;
}

export type AutomationEvent =
  | {
      kind: 'signalRaised' | 'signalConfirmed';
      /** When it happened (ms since 1970). */
      at: number;
      person: PersonRef;
      signal: { id: number; rule: RuleId; confidence: Confidence; count: number; lastAt: number };
    }
  | {
      kind: 'streamStarted';
      at: number;
      /** Null for an account no person is known for yet. */
      person: PersonRef | null;
      stream: {
        playId: number;
        instanceId: string;
        server: string;
        sessionId: string;
        title: string;
        subtitle: string | null;
        user: string;
        startedAt: string;
        delivery: Delivery;
      };
      open: { person: number; server: number };
    };

const num = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function defaultConditions(trigger: AutomationTrigger): AutomationConditions {
  return normalizeConditions(trigger, {});
}

/** Keeps what the trigger reads and clamps it; unknown keys are dropped. */
export function normalizeConditions(trigger: AutomationTrigger, raw: unknown): AutomationConditions {
  const r = rec(raw);
  const people = [
    ...new Set(
      (Array.isArray(r.people) ? r.people : []).filter(
        (n): n is number => Number.isInteger(n) && (n as number) > 0,
      ),
    ),
  ].slice(0, MAX_PEOPLE);
  if (trigger !== 'streamStarted') {
    const signals = RULE_IDS.filter((id) => Array.isArray(r.signals) && r.signals.includes(id));
    const min = CONFIDENCES.find((c) => c === r.minConfidence) ?? 'low';
    return { people, signals, minConfidence: min };
  }
  const h = rec(r.hours);
  const from = num(h.from, 0, 23, -1);
  const to = num(h.to, 0, 23, -1);
  return {
    people,
    delivery: r.delivery === 'converted' || r.delivery === 'direct' ? r.delivery : 'any',
    minPersonStreams: num(r.minPersonStreams, 1, 20, 1),
    minServerStreams: num(r.minServerStreams, 1, 100, 1),
    // Equal hours would mean "no time" or "always": neither is a condition.
    hours: from >= 0 && to >= 0 && from !== to ? { from, to } : null,
    tz: num(r.tz, -720, 840, 0),
  };
}

export type DefinitionError = 'trigger' | 'action' | 'tooMany' | 'duplicate' | 'text' | 'reason' | 'both';

/** The definition made wholesome, or what is wrong with it. */
export function normalizeAutomation(
  raw: unknown,
): { ok: true; value: AutomationDefinition } | { ok: false; error: DefinitionError } {
  const r = rec(raw);
  const trigger = AUTOMATION_TRIGGERS.find((t) => t === r.trigger);
  if (!trigger) return { ok: false, error: 'trigger' };
  const list = Array.isArray(r.actions) ? r.actions : [];
  if (list.length > MAX_ACTIONS) return { ok: false, error: 'tooMany' };
  const actions: AutomationAction[] = [];
  for (const item of list) {
    const a = rec(item);
    const kind = AUTOMATION_ACTIONS.find((k) => k === a.kind);
    if (!kind) return { ok: false, error: 'action' };
    if (actions.some((x) => x.kind === kind)) return { ok: false, error: 'duplicate' };
    if (kind === 'notify') {
      const channels = [
        ...new Set(
          (Array.isArray(a.channels) ? a.channels : []).filter(
            (c): c is string => typeof c === 'string' && c.length > 0 && c.length <= 64,
          ),
        ),
      ].slice(0, MAX_CHANNELS);
      actions.push({ kind, channels });
    } else if (kind === 'message') {
      const text = cleanMessage(a.text);
      if (!text) return { ok: false, error: 'text' };
      actions.push({ kind, text });
    } else {
      // The reason is not optional: whoever is stopped is told why.
      const reason = cleanMessage(a.reason);
      if (!reason) return { ok: false, error: 'reason' };
      actions.push({ kind, reason, allowLow: a.allowLow === true });
    }
  }
  // Ending a stream already shows its reason first; a message beside it would be shown twice.
  if (actions.some((a) => a.kind === 'message') && actions.some((a) => a.kind === 'end'))
    return { ok: false, error: 'both' };
  return { ok: true, value: { trigger, conditions: normalizeConditions(trigger, r.conditions), actions } };
}

export function normalizeLimits(raw: unknown): AutomationLimits {
  const r = rec(raw);
  return {
    cooldownMin: num(r.cooldownMin, 1, 10_080, DEFAULT_LIMITS.cooldownMin),
    maxPerDay: num(r.maxPerDay, 1, 200, DEFAULT_LIMITS.maxPerDay),
  };
}

export function normalizeSettings(raw: unknown): AutomationSettings {
  const r = rec(raw);
  return {
    enabled: r.enabled !== false,
    perHour: num(r.perHour, 1, 200, DEFAULT_SETTINGS.perHour),
    endsPerHour: num(r.endsPerHour, 1, 60, DEFAULT_SETTINGS.endsPerHour),
    keepDays: num(r.keepDays, 7, 365, DEFAULT_SETTINGS.keepDays),
  };
}

/** The local hour (0 to 23) of a moment, for a rule written at `tz` minutes east of UTC. */
export const localHour = (at: number, tz: number): number =>
  Math.floor(((((Math.floor(at / 60_000) + tz) % 1440) + 1440) % 1440) / 60);

const inHours = (h: number, from: number, to: number) =>
  from < to ? h >= from && h < to : h >= from || h < to;

/** Whether an event is what a rule's trigger and conditions describe. The limits are not looked at here. */
export function automationMatches(e: AutomationEvent, def: AutomationDefinition): boolean {
  if (e.kind !== def.trigger) return false;
  const c = def.conditions;
  if (c.people.length > 0 && (!e.person || !c.people.includes(e.person.id))) return false;
  if (e.kind === 'streamStarted') {
    if (c.delivery === 'converted' && e.stream.delivery !== 'converted') return false;
    // A stream the server did not describe is neither "direct" nor "converted".
    if (c.delivery === 'direct' && e.stream.delivery !== 'direct' && e.stream.delivery !== 'repackaged')
      return false;
    if ((c.minPersonStreams ?? 1) > 1 && (!e.person || e.open.person < c.minPersonStreams!)) return false;
    if (e.open.server < (c.minServerStreams ?? 1)) return false;
    if (c.hours && !inHours(localHour(e.at, c.tz ?? 0), c.hours.from, c.hours.to)) return false;
    return true;
  }
  // A finding that is history never fires on being raised; one an admin confirms was decided by a person.
  if (e.kind === 'signalRaised' && e.at - e.signal.lastAt > FRESH_MS) return false;
  if (c.signals && c.signals.length > 0 && !c.signals.includes(e.signal.rule)) return false;
  return CONFIDENCES.indexOf(e.signal.confidence) >= CONFIDENCES.indexOf(c.minConfidence ?? 'low');
}

/** Why a matching event did not fire. */
export type LimitReason = 'cooldown' | 'ruleLimit';

/** Where a rule stands for one person: when it last fired for them, and how often in the last 24 hours. */
export interface LimitState {
  lastAt: number | null;
  firedInDay: number;
}

export function limitFor(l: AutomationLimits, s: LimitState, now: number): LimitReason | null {
  // A clock that stepped back a little is still "just now"; one that stepped back further is not "just now" for ever.
  if (s.lastAt !== null && Math.abs(now - s.lastAt) < l.cooldownMin * 60_000) return 'cooldown';
  if (s.firedInDay >= l.maxPerDay) return 'ruleLimit';
  return null;
}

export interface Simulation {
  /** Events that matched, and those of them that would have fired. */
  matched: number;
  fired: AutomationEvent[];
  held: Record<LimitReason, number>;
}

/** What a rule's limits would have let through, for events in the order they happened. */
export function simulateAutomation(
  events: readonly AutomationEvent[],
  def: AutomationDefinition,
  limits: AutomationLimits,
): Simulation {
  const out: Simulation = { matched: 0, fired: [], held: { cooldown: 0, ruleLimit: 0 } };
  const last = new Map<number, number>();
  const times: number[] = [];
  let from = 0;
  for (const e of events) {
    if (!automationMatches(e, def)) continue;
    out.matched++;
    const who = e.person?.id ?? 0;
    while (times[from] !== undefined && e.at - times[from]! >= 86_400_000) from++;
    const why = limitFor(limits, { lastAt: last.get(who) ?? null, firedInDay: times.length - from }, e.at);
    if (why) {
      out.held[why]++;
      continue;
    }
    last.set(who, e.at);
    times.push(e.at);
    out.fired.push(e);
  }
  return out;
}

/** A short hash of a definition and its limits, to tell whether what was tried is what is about to be turned on. 53 bits: a slip guard, not a seal. */
export function automationHash(def: AutomationDefinition, limits: AutomationLimits): string {
  const s = JSON.stringify([def, limits]);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** A rule that can reach a player: it needs to have been tried, and turning it on is confirmed. */
export const reachesPlayers = (def: AutomationDefinition): boolean =>
  def.actions.some((a) => a.kind === 'message' || a.kind === 'end');
