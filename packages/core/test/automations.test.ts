// Rules and automations, the pure part: what a rule may say, what an event has to be to match it, what the
// limits let through, and that the list of actions is closed. Every name and title is invented.
import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_ACTIONS,
  AUTOMATION_MODES,
  AUTOMATION_TRIGGERS,
  automationHash,
  automationMatches,
  DEFAULT_LIMITS,
  FRESH_MS,
  limitFor,
  localHour,
  normalizeAutomation,
  normalizeLimits,
  normalizeSettings,
  reachesPlayers,
  simulateAutomation,
  type AutomationDefinition,
  type AutomationEvent,
} from '../src/index.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

const rule = (raw: unknown): AutomationDefinition => {
  const n = normalizeAutomation(raw);
  if (!n.ok) throw new Error(n.error);
  return n.value;
};

const signal = (
  over: Partial<Extract<AutomationEvent, { kind: 'signalRaised' | 'signalConfirmed' }>['signal']> = {},
  at = T0,
) =>
  ({
    kind: 'signalRaised',
    at,
    person: { id: 1, name: 'Ada' },
    signal: {
      id: 7,
      rule: 'concurrentPlaces',
      confidence: 'medium',
      count: 2,
      lastAt: at - 10 * MIN,
      ...over,
    },
  }) as Extract<AutomationEvent, { signal: unknown }>;

const stream = (
  over: Partial<Extract<AutomationEvent, { kind: 'streamStarted' }>['stream']> = {},
  open = { person: 1, server: 1 },
  at = T0,
  person: { id: number; name: string } | null = { id: 1, name: 'Ada' },
) =>
  ({
    kind: 'streamStarted',
    at,
    person,
    stream: {
      playId: 1,
      instanceId: 's1',
      server: 'Example Server',
      sessionId: 'x',
      title: 'Example Film',
      subtitle: null,
      user: 'ada',
      startedAt: new Date(at).toISOString(),
      delivery: 'direct',
      ...over,
    },
    open,
  }) satisfies AutomationEvent;

describe('what a rule may be', () => {
  it('has a closed list of actions, and none of them touches an account of a media server', () => {
    expect([...AUTOMATION_ACTIONS]).toEqual(['notify', 'message', 'end']);
    expect([...AUTOMATION_MODES]).toEqual(['off', 'watch', 'act']);
    expect([...AUTOMATION_TRIGGERS]).toEqual(['signalRaised', 'signalConfirmed', 'streamStarted']);
    for (const kind of ['disable', 'ban', 'deleteUser', 'setAccess', 'standing']) {
      expect(normalizeAutomation({ trigger: 'signalRaised', actions: [{ kind }] })).toEqual({
        ok: false,
        error: 'action',
      });
    }
  });

  it('needs a reason to end a stream, and text for a message', () => {
    expect(normalizeAutomation({ trigger: 'streamStarted', actions: [{ kind: 'end' }] })).toEqual({
      ok: false,
      error: 'reason',
    });
    expect(
      normalizeAutomation({ trigger: 'streamStarted', actions: [{ kind: 'end', reason: '  ' }] }).ok,
    ).toBe(false);
    expect(
      normalizeAutomation({ trigger: 'streamStarted', actions: [{ kind: 'message', text: '' }] }),
    ).toEqual({
      ok: false,
      error: 'text',
    });
    // One line, no control characters: a newline is folded, a bell is refused.
    expect(
      rule({ trigger: 'streamStarted', actions: [{ kind: 'message', text: 'Please\n close one' }] })
        .actions[0],
    ).toEqual({ kind: 'message', text: 'Please close one' });
    expect(
      normalizeAutomation({ trigger: 'streamStarted', actions: [{ kind: 'message', text: 'bell\u0007' }] })
        .ok,
    ).toBe(false);
    expect(
      normalizeAutomation({ trigger: 'streamStarted', actions: [{ kind: 'message', text: 'x'.repeat(201) }] })
        .ok,
    ).toBe(false);
  });

  it('does not take a message and an ending together, a kind twice, or more than three actions', () => {
    const both = normalizeAutomation({
      trigger: 'signalConfirmed',
      actions: [
        { kind: 'message', text: 'Hello' },
        { kind: 'end', reason: 'Bye' },
      ],
    });
    expect(both).toEqual({ ok: false, error: 'both' });
    expect(
      normalizeAutomation({ trigger: 'signalConfirmed', actions: [{ kind: 'notify' }, { kind: 'notify' }] })
        .ok,
    ).toBe(false);
    expect(normalizeAutomation({ trigger: 'nothing', actions: [] })).toEqual({ ok: false, error: 'trigger' });
    expect(
      normalizeAutomation({ trigger: 'signalRaised', actions: new Array(4).fill({ kind: 'notify' }) }).ok,
    ).toBe(false);
  });

  it('clamps what it is given and drops what it does not know', () => {
    const d = rule({
      trigger: 'streamStarted',
      conditions: {
        people: [3, 3, -1, 2.5, 'x', 4],
        minPersonStreams: 999,
        minServerStreams: 0,
        delivery: 'nonsense',
        hours: { from: 22, to: 22 },
        tz: 99_999,
        secret: 'ignored',
        minConfidence: 'high',
      },
      actions: [],
    });
    expect(d.conditions).toEqual({
      people: [3, 4],
      delivery: 'any',
      minPersonStreams: 20,
      minServerStreams: 1,
      // The same hour twice is no time and no condition.
      hours: null,
      tz: 840,
    });
    expect(normalizeLimits({ cooldownMin: -5, maxPerDay: 9999 })).toEqual({ cooldownMin: 1, maxPerDay: 200 });
    expect(normalizeLimits(null)).toEqual(DEFAULT_LIMITS);
    expect(normalizeSettings({ perHour: 0, endsPerHour: 1000, keepDays: 1 })).toMatchObject({
      enabled: true,
      perHour: 1,
      endsPerHour: 60,
      keepDays: 7,
    });
    expect(normalizeSettings({ enabled: false }).enabled).toBe(false);
  });

  it('knows which rules can reach a player, and hashes what they say and their limits', () => {
    const notify = rule({ trigger: 'signalRaised', actions: [{ kind: 'notify' }] });
    const end = rule({ trigger: 'signalRaised', actions: [{ kind: 'end', reason: 'Bye' }] });
    expect(reachesPlayers(notify)).toBe(false);
    expect(reachesPlayers(end)).toBe(true);
    expect(reachesPlayers(rule({ trigger: 'signalRaised', actions: [] }))).toBe(false);
    const h = automationHash(end, DEFAULT_LIMITS);
    expect(automationHash(end, { ...DEFAULT_LIMITS })).toBe(h);
    expect(automationHash(end, { ...DEFAULT_LIMITS, maxPerDay: 11 })).not.toBe(h);
    expect(
      automationHash(
        rule({ trigger: 'signalRaised', actions: [{ kind: 'end', reason: 'Bye!' }] }),
        DEFAULT_LIMITS,
      ),
    ).not.toBe(h);
  });
});

describe('what matches', () => {
  const raised = rule({
    trigger: 'signalRaised',
    conditions: { signals: ['concurrentPlaces', 'impossibleTravel'], minConfidence: 'medium' },
    actions: [{ kind: 'notify' }],
  });

  it('reads the kind of signal and how sure it is, and not a weaker one', () => {
    expect(automationMatches(signal(), raised)).toBe(true);
    expect(automationMatches(signal({ rule: 'deviceChurn' }), raised)).toBe(false);
    expect(automationMatches(signal({ confidence: 'low' }), raised)).toBe(false);
    expect(automationMatches(signal({ confidence: 'high' }), raised)).toBe(true);
    // No kind chosen is any kind.
    expect(
      automationMatches(signal({ rule: 'dormancy' }), rule({ trigger: 'signalRaised', actions: [] })),
    ).toBe(true);
  });

  it('never fires on a finding that is history', () => {
    expect(automationMatches(signal({ lastAt: T0 - FRESH_MS + MIN }), raised)).toBe(true);
    expect(automationMatches(signal({ lastAt: T0 - FRESH_MS - MIN }), raised)).toBe(false);
    // What an admin confirmed was decided by a person, however long ago it was seen.
    const old = { ...signal({ lastAt: T0 - 3 * FRESH_MS }), kind: 'signalConfirmed' as const };
    expect(automationMatches(old, rule({ trigger: 'signalConfirmed', actions: [] }))).toBe(true);
  });

  it('is about the trigger it names, and the people it names', () => {
    expect(automationMatches(stream(), raised)).toBe(false);
    expect(automationMatches({ ...signal(), kind: 'signalConfirmed' }, raised)).toBe(false);
    const ada = rule({ trigger: 'signalRaised', conditions: { people: [1] }, actions: [] });
    expect(automationMatches(signal(), ada)).toBe(true);
    expect(automationMatches({ ...signal(), person: { id: 2, name: 'Bo' } }, ada)).toBe(false);
    // An account that is nobody's yet is not "everyone but them".
    expect(
      automationMatches(
        stream({}, { person: 1, server: 1 }, T0, null),
        rule({ trigger: 'streamStarted', conditions: { people: [1] }, actions: [] }),
      ),
    ).toBe(false);
  });

  it('judges delivery, and treats a stream the server did not describe as neither direct nor converted', () => {
    const converted = rule({ trigger: 'streamStarted', conditions: { delivery: 'converted' }, actions: [] });
    const direct = rule({ trigger: 'streamStarted', conditions: { delivery: 'direct' }, actions: [] });
    expect(automationMatches(stream({ delivery: 'converted' }), converted)).toBe(true);
    expect(automationMatches(stream({ delivery: 'direct' }), converted)).toBe(false);
    expect(automationMatches(stream({ delivery: 'unknown' }), converted)).toBe(false);
    expect(automationMatches(stream({ delivery: 'unknown' }), direct)).toBe(false);
    expect(automationMatches(stream({ delivery: 'repackaged' }), direct)).toBe(true);
  });

  it('counts streams open for the person and on the server, the new one included', () => {
    const third = rule({
      trigger: 'streamStarted',
      conditions: { minPersonStreams: 3, minServerStreams: 4 },
      actions: [],
    });
    expect(automationMatches(stream({}, { person: 3, server: 4 }), third)).toBe(true);
    expect(automationMatches(stream({}, { person: 2, server: 9 }), third)).toBe(false);
    expect(automationMatches(stream({}, { person: 9, server: 3 }), third)).toBe(false);
    // Nobody to count for: a rule about "the person's third stream" cannot judge it.
    expect(automationMatches(stream({}, { person: 0, server: 9 }, T0, null), third)).toBe(false);
  });

  it('knows the night, across midnight and in the zone it was written for', () => {
    const night = rule({
      trigger: 'streamStarted',
      conditions: { hours: { from: 22, to: 6 }, tz: 120 },
      actions: [],
    });
    const at = (utcHour: number) => Date.UTC(2026, 11, 1, utcHour, 30);
    // 120 minutes east of UTC: 20:30 UTC is 22:30 there, 04:30 UTC is 06:30.
    expect(automationMatches(stream({}, { person: 1, server: 1 }, at(20)), night)).toBe(true);
    expect(automationMatches(stream({}, { person: 1, server: 1 }, at(23)), night)).toBe(true);
    expect(automationMatches(stream({}, { person: 1, server: 1 }, at(3)), night)).toBe(true);
    expect(automationMatches(stream({}, { person: 1, server: 1 }, at(4)), night)).toBe(false);
    expect(automationMatches(stream({}, { person: 1, server: 1 }, at(12)), night)).toBe(false);
    expect(localHour(Date.UTC(2026, 0, 1, 0, 0), -300)).toBe(19);
    expect(localHour(Date.UTC(2026, 0, 1, 23, 59), 840)).toBe(13);
  });
});

describe('what the limits let through', () => {
  it('keeps quiet for a person for the cool-down, and not for another person', () => {
    const l = { cooldownMin: 60, maxPerDay: 10 };
    expect(limitFor(l, { lastAt: null, firedInDay: 0 }, T0)).toBeNull();
    expect(limitFor(l, { lastAt: T0 - 59 * MIN, firedInDay: 1 }, T0)).toBe('cooldown');
    expect(limitFor(l, { lastAt: T0 - 60 * MIN, firedInDay: 1 }, T0)).toBeNull();
    // A clock that stepped back a little still keeps quiet; one that stepped back far is not "just now" for ever.
    expect(limitFor(l, { lastAt: T0 + 10 * MIN, firedInDay: 1 }, T0)).toBe('cooldown');
    expect(limitFor(l, { lastAt: T0 + 5 * HOUR, firedInDay: 1 }, T0)).toBeNull();
    expect(limitFor(l, { lastAt: null, firedInDay: 10 }, T0)).toBe('ruleLimit');
  });

  it('simulates a flood: one per person per cool-down, and never more than the daily cap', () => {
    const d = rule({ trigger: 'signalRaised', actions: [] });
    const flood: AutomationEvent[] = [];
    for (let i = 0; i < 100; i++)
      flood.push({ ...signal({}, T0 + i * MIN), person: { id: 1 + (i % 2), name: 'x' } });
    const s = simulateAutomation(flood, d, { cooldownMin: 10, maxPerDay: 5 });
    expect(s.matched).toBe(100);
    expect(s.fired).toHaveLength(5);
    expect(s.held.ruleLimit).toBeGreaterThan(0);
    expect(s.held.cooldown + s.held.ruleLimit + s.fired.length).toBe(100);
    // The cap is a rolling day: a day later it fires again.
    const later = simulateAutomation([...flood, signal({}, T0 + 25 * HOUR)], d, {
      cooldownMin: 10,
      maxPerDay: 5,
    });
    expect(later.fired).toHaveLength(6);
  });

  it('counts only what matched, so a rule is not held back by events it does not describe', () => {
    const d = rule({ trigger: 'signalRaised', conditions: { minConfidence: 'high' }, actions: [] });
    const events = [signal({ confidence: 'low' }, T0), signal({ confidence: 'high' }, T0 + MIN)];
    const s = simulateAutomation(events, d, { cooldownMin: 60, maxPerDay: 10 });
    expect(s.matched).toBe(1);
    expect(s.fired).toHaveLength(1);
  });
});
