import { describe, expect, it } from 'vitest';
import { originOf, spotOf } from '../src/geo/origins.js';
import {
  detectRule,
  householdPlaces,
  normalizeGeneral,
  normalizeRule,
  NOTHING_KNOWN,
  parseEntry,
  RULE_IDS,
  RULES,
  type Known,
  type PersonInput,
  type SignalPlay,
} from '../src/signals/index.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.parse('2026-06-15T12:00:00Z');

/** Invented towns at invented points (documentation-style places, nobody's real address). */
const TOWNS = {
  harbour: { country: 'PT', region: 'Example Coast', city: 'Port Alder', lat: 41.14, lon: -8.62, acc: 20 },
  capital: { country: 'DE', region: 'Example State', city: 'Lindenau', lat: 52.44, lon: 13.18, acc: 15 },
  saltmarsh: { country: 'GB', region: 'Example Shire', city: 'Saltmarsh', lat: 51.2, lon: -1.1, acc: 25 },
  nearby: { country: 'PT', region: 'Example Coast', city: 'Little Alder', lat: 41.3, lon: -8.5, acc: 10 },
  farEast: { country: 'JP', region: 'Example Prefecture', city: 'Kitahama', lat: 35.6, lon: 139.7, acc: 20 },
} as const;
type Town = keyof typeof TOWNS | null;

let nextId = 1;
function play(over: Partial<SignalPlay> & { town?: Town; at?: number; minutes?: number } = {}): SignalPlay {
  const { town = 'harbour', at = NOW - HOUR, minutes = 40, ...rest } = over;
  const t = town ? TOWNS[town] : null;
  const origin = originOf({
    geoKind: t ? 'public' : 'unknown',
    hosting: rest.hosting ?? false,
    country: t?.country ?? null,
    region: t?.region ?? null,
    city: t?.city ?? null,
    lat: t?.lat ?? null,
    lon: t?.lon ?? null,
    accuracyKm: t?.acc ?? null,
  });
  return {
    id: nextId++,
    start: at,
    end: at + minutes * MIN,
    title: 'A Trip to the Moon',
    subtitle: null,
    server: 'Server A',
    origin,
    spot:
      origin.kind === 'place' && t
        ? spotOf({ country: t.country, lat: t.lat, lon: t.lon, accuracyKm: t.acc }, origin.level)
        : null,
    geoKind: t ? 'public' : 'unknown',
    hosting: false,
    country: t?.country ?? null,
    region: t?.region ?? null,
    asn: null,
    network: null,
    device: null,
    deviceName: null,
    ...rest,
  };
}

const input = (plays: SignalPlay[], over: Partial<PersonInput> = {}): PersonInput => ({
  now: NOW,
  plays: [...plays].sort((a, b) => a.start - b.start),
  known: NOTHING_KNOWN,
  firstPlayAt: NOW - 200 * DAY,
  lastPlayAt: plays.length ? Math.max(...plays.map((p) => p.start)) : null,
  deviceFirstUse: new Map(),
  warmupDays: 14,
  keepDays: 365,
  ...over,
});

const known = (over: Partial<Known>): Known => ({ ...NOTHING_KNOWN, ...over });
const run = (id: (typeof RULE_IDS)[number], i: PersonInput, settings: unknown = {}) =>
  detectRule(id, i, normalizeRule(id, settings));

/** Five plays on five days: a place that is a habit, not a visit. */
const habit = (town: Town, from = NOW - 10 * DAY, device: number | null = null) =>
  [0, 1, 2, 3, 4].map((d) => play({ town, at: from + d * DAY, device }));

describe('the registry', () => {
  it('has a definition for every id, and the definition knows its own id', () => {
    for (const id of RULE_IDS) expect(RULES[id].id).toBe(id);
  });

  it('keeps wholesome settings, clamps numbers, and drops what it does not know', () => {
    const s = normalizeRule('impossibleTravel', {
      enabled: 'yes',
      minApartKm: -5,
      maxSpeedKmh: 1e9,
      extraPlaces: 2.6,
      evil: '<script>',
    });
    expect(s).toEqual({ enabled: true, minApartKm: 50, maxSpeedKmh: 2000, extraPlaces: 3 });
    expect(normalizeRule('dormancy', null)).toEqual({ enabled: false, days: 120 });
    expect(normalizeRule('concurrentStreams', { limit: NaN })).toMatchObject({ limit: 3 });
  });

  it('starts calm: the two rules that need a decision from the admin are off', () => {
    expect(RULES.geography.defaults.enabled).toBe(false);
    expect(RULES.dormancy.defaults.enabled).toBe(false);
    for (const id of ['impossibleTravel', 'concurrentPlaces', 'concurrentStreams', 'deviceChurn'] as const)
      expect(RULES[id].defaults.enabled).toBe(true);
  });

  it('clamps the general settings', () => {
    expect(normalizeGeneral({ warmupDays: -3, keepDays: 5 })).toEqual({ warmupDays: 0, keepDays: 30 });
    expect(normalizeGeneral(undefined)).toEqual({ warmupDays: 14, keepDays: 365 });
  });
});

describe('impossible travel', () => {
  const stream = (a: Town, b: Town, gapHours: number, over: Partial<PersonInput> = {}, settings = {}) => {
    const first = play({ town: a, at: NOW - 30 * HOUR, minutes: 60 });
    const second = play({ town: b, at: first.end + gapHours * HOUR, minutes: 30 });
    return run('impossibleTravel', input([first, second], over), settings);
  };

  it('flags two far-apart places an hour apart, with both sessions and a lower-bound speed', () => {
    const d = stream('harbour', 'capital', 1);
    expect(d.findings).toHaveLength(1);
    const f = d.findings[0]!;
    expect(f.evidence.plays).toHaveLength(2);
    expect(f.evidence.facts.apartKm).toBeGreaterThan(2000);
    expect(f.evidence.facts.gapMinutes).toBe(60);
    expect(f.evidence.facts.speedKmh).toBeGreaterThan(2000);
    expect(f.evidence.caveats).toContain('lowerBound');
    expect(f.confidence).not.toBe('low');
  });

  it('does not flag what a plane could do, and does not flag places that are close', () => {
    // About 2,600 km in 6 hours is about 430 km/h.
    expect(stream('harbour', 'capital', 6).findings).toHaveLength(0);
    // 40 km apart: not travel at all, however short the gap.
    expect(stream('harbour', 'nearby', 0.05).findings).toHaveLength(0);
  });

  it('says what a faster speed limit would change: the limit is the admin to set', () => {
    expect(stream('harbour', 'saltmarsh', 1, {}, { maxSpeedKmh: 2000 }).findings).toHaveLength(0);
    expect(stream('harbour', 'saltmarsh', 1, {}, { maxSpeedKmh: 900 }).findings).toHaveLength(1);
  });

  it('treats two streams that touch as a minute apart, not as infinitely fast', () => {
    const a = play({ town: 'harbour', at: NOW - 3 * HOUR, minutes: 60 });
    const b = play({ town: 'capital', at: a.end - 2 * MIN, minutes: 30 });
    const d = run('impossibleTravel', input([a, b]));
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]!.evidence.facts.gapMinutes).toBe(0);
  });

  it('leaves real overlaps to the concurrent-places rule', () => {
    const a = play({ town: 'harbour', at: NOW - 3 * HOUR, minutes: 60 });
    const b = play({ town: 'capital', at: a.start + 20 * MIN, minutes: 30 });
    expect(run('impossibleTravel', input([a, b])).findings).toHaveLength(0);
    expect(run('concurrentPlaces', input([a, b])).findings).toHaveLength(1);
  });

  it('is one signal for the same pair of places however often it happens, with the strongest example', () => {
    const plays: SignalPlay[] = [];
    for (let day = 1; day <= 4; day++) {
      const a = play({ town: 'harbour', at: NOW - day * DAY, minutes: 30 });
      plays.push(a, play({ town: 'capital', at: a.end + (day === 3 ? 10 : 90) * MIN, minutes: 20 }));
    }
    const d = run('impossibleTravel', input(plays));
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]!.count).toBeGreaterThanOrEqual(4);
    // The 10-minute day is the strongest example.
    expect(d.findings[0]!.evidence.facts.gapMinutes).toBe(10);
  });

  it('never invents a place: plays without one, home networks and hosting are not compared', () => {
    const a = play({ town: 'harbour', at: NOW - 3 * HOUR });
    const lost = play({ town: null, at: a.end + 5 * MIN });
    const hosted = play({ town: 'capital', at: a.end + 5 * MIN, hosting: true });
    expect(run('impossibleTravel', input([a, lost])).findings).toHaveLength(0);
    // A hosting network is a class: where a server stands says nothing about the viewer.
    expect(run('impossibleTravel', input([a, hosted])).findings).toHaveLength(0);
  });

  it('is only as sure as its places: a country alone never reads "high"', () => {
    const country = (cc: string) => {
      const o = originOf({
        geoKind: 'public',
        hosting: false,
        country: cc,
        region: null,
        city: null,
        lat: null,
        lon: null,
        accuracyKm: null,
      });
      return { origin: o, spot: spotOf({ country: cc, lat: null, lon: null, accuracyKm: null }, 'country') };
    };
    const a = play({ at: NOW - 5 * HOUR, minutes: 30, ...country('PT') });
    const b = play({ at: a.end + 2 * MIN, minutes: 30, ...country('JP') });
    const d = run('impossibleTravel', input([a, b]));
    expect(d.findings[0]!.evidence.caveats).toContain('countryOnly');
    expect(d.findings[0]!.confidence).not.toBe('high');
  });

  it('is quiet inside holiday mode, and says it set something aside', () => {
    const away = known({ away: [{ from: NOW - 3 * DAY, until: NOW + DAY }] });
    const d = stream('harbour', 'capital', 1, { known: away });
    expect(d.findings).toHaveLength(0);
    expect(d.held.away).toBe(1);
  });

  it('forgives a person who really lives in two places, and one that was taught', () => {
    const base = [...habit('harbour'), ...habit('capital', NOW - 11 * DAY)];
    const a = play({ town: 'harbour', at: NOW - 3 * HOUR, minutes: 30 });
    const b = play({ town: 'capital', at: a.end + 30 * MIN, minutes: 30 });
    const all = [...base, a, b];
    // Household tolerance of one extra place: both are usual places.
    const d = run('impossibleTravel', input(all));
    expect(d.findings).toHaveLength(0);
    expect(d.held.household).toBeGreaterThan(0);
    // Without tolerance the same plays are a signal again.
    expect(run('impossibleTravel', input(all), { extraPlaces: 0 }).findings).toHaveLength(1);
    // A place taught as the person's own counts the same way.
    const taught = known({ places: new Set([b.origin.key, a.origin.key]) });
    const t = run('impossibleTravel', input([a, b], { known: taught }));
    expect(t.findings).toHaveLength(0);
    expect(t.held.known).toBe(1);
    // But a third place is still a reason to look.
    const c = play({ town: 'farEast', at: b.end + 60 * MIN });
    expect(run('impossibleTravel', input([a, b, c], { known: taught })).findings).toHaveLength(2);
  });

  it('stays linear on a long history (a bounded look-back)', () => {
    const plays: SignalPlay[] = [];
    for (let i = 0; i < 3000; i++)
      plays.push(
        play({ town: i % 2 ? 'harbour' : 'capital', at: NOW - 30 * DAY + i * 14 * MIN, minutes: 10 }),
      );
    const t = Date.now();
    run('impossibleTravel', input(plays));
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe('concurrent places', () => {
  it('names the two sessions that overlapped longest', () => {
    const a = play({ town: 'harbour', at: NOW - 2 * HOUR, minutes: 60 });
    const b = play({ town: 'saltmarsh', at: NOW - 2 * HOUR + 10 * MIN, minutes: 40 });
    const d = run('concurrentPlaces', input([a, b]));
    expect(d.findings).toHaveLength(1);
    const f = d.findings[0]!;
    expect(f.evidence.plays.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
    expect(f.evidence.facts.overlapMinutes).toBe(40);
    expect(f.firstAt).toBeLessThanOrEqual(f.lastAt);
  });

  it('ignores a short overlap, near places, and places that are no place', () => {
    const a = play({ town: 'harbour', at: NOW - 2 * HOUR, minutes: 60 });
    expect(
      run('concurrentPlaces', input([a, play({ town: 'saltmarsh', at: a.end - 3 * MIN })])).findings,
    ).toHaveLength(0);
    expect(
      run('concurrentPlaces', input([a, play({ town: 'nearby', at: a.start + 5 * MIN })])).findings,
    ).toHaveLength(0);
    expect(
      run('concurrentPlaces', input([a, play({ town: null, at: a.start + 5 * MIN })])).findings,
    ).toHaveLength(0);
  });

  it('accepts one extra household by default and flags a third place', () => {
    const usual = [...habit('harbour'), ...habit('saltmarsh', NOW - 11 * DAY)];
    const a = play({ town: 'harbour', at: NOW - 2 * HOUR, minutes: 60 });
    const b = play({ town: 'saltmarsh', at: NOW - 2 * HOUR + 5 * MIN, minutes: 40 });
    const d = run('concurrentPlaces', input([...usual, a, b]));
    expect(d.findings).toHaveLength(0);
    expect(d.held.household).toBe(1);
    const c = play({ town: 'capital', at: NOW - 2 * HOUR + 10 * MIN, minutes: 30 });
    expect(run('concurrentPlaces', input([...usual, a, b, c])).findings.length).toBeGreaterThan(0);
    expect(run('concurrentPlaces', input([...usual, a, b]), { extraPlaces: 0 }).findings).toHaveLength(1);
  });

  it('holiday mode sets the plays aside, and says how many findings that hid', () => {
    const a = play({ town: 'harbour', at: NOW - 2 * HOUR, minutes: 60 });
    const b = play({ town: 'saltmarsh', at: NOW - 2 * HOUR + 10 * MIN, minutes: 40 });
    const d = run(
      'concurrentPlaces',
      input([a, b], { known: known({ away: [{ from: NOW - DAY, until: NOW + DAY }] }) }),
    );
    expect(d.findings).toHaveLength(0);
    expect(d.held.away).toBe(1);
  });
});

describe('concurrent streams', () => {
  const four = (device: (i: number) => number | null = () => null, minutes = 30) =>
    [0, 1, 2, 3].map((i) =>
      play({
        at: NOW - 2 * HOUR + i * MIN,
        minutes,
        device: device(i),
        town: i < 2 ? 'harbour' : 'saltmarsh',
      }),
    );

  it('flags more streams at once than the limit, with the streams that were open', () => {
    const d = run('concurrentStreams', input(four()));
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]!.evidence.facts).toMatchObject({ peak: 4, limit: 3 });
    expect(d.findings[0]!.evidence.plays).toHaveLength(4);
    // Two places among them: the strongest kind of reason to look.
    expect(d.findings[0]!.confidence).toBe('high');
  });

  it('counts a player that opens a new session before the old one closes once', () => {
    const d = run('concurrentStreams', input(four((i) => (i < 2 ? 7 : null))));
    expect(d.findings).toHaveLength(0);
  });

  it('does not count streams that only touch, or that overlap for a moment', () => {
    const chain = [0, 1, 2, 3].map((i) => play({ at: NOW - 3 * HOUR + i * 30 * MIN, minutes: 30 }));
    expect(run('concurrentStreams', input(chain)).findings).toHaveLength(0);
    // Four at once for two minutes: below the five it takes.
    expect(run('concurrentStreams', input(four(() => null, 3))).findings).toHaveLength(0);
  });

  it('uses the limit taught for this person', () => {
    expect(
      run('concurrentStreams', input(four(), { known: known({ limits: { concurrentStreams: 5 } }) }))
        .findings,
    ).toHaveLength(0);
    expect(run('concurrentStreams', input(four()), { limit: 4 }).findings).toHaveLength(0);
  });

  it('is a low reason when everything runs in one place', () => {
    const one = [0, 1, 2, 3].map((i) => play({ at: NOW - HOUR + i * MIN, minutes: 30 }));
    expect(run('concurrentStreams', input(one)).findings[0]!.confidence).toBe('low');
  });

  it('is one signal for the person however many times, and names its first and last span', () => {
    const later = [0, 1, 2, 3].map((i) => play({ at: NOW - 3 * DAY + i * MIN, minutes: 30 }));
    const d = run('concurrentStreams', input([...later, ...four()]));
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]!.count).toBe(2);
    expect(d.findings[0]!.firstAt).toBeLessThan(d.findings[0]!.lastAt);
  });
});

describe('device churn', () => {
  const fresh = (n: number, first = NOW - 2 * DAY) =>
    Array.from({ length: n }, (_, i) =>
      play({ at: first + i * HOUR, device: 100 + i, deviceName: `Device ${i}` }),
    );
  const firstUse = (plays: SignalPlay[]) => new Map(plays.map((p) => [p.device!, p.start]));

  it('flags many devices the person had never used, with the first play of each', () => {
    const plays = fresh(4);
    const d = run('deviceChurn', input(plays, { deviceFirstUse: firstUse(plays) }));
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]!.evidence.facts).toMatchObject({ newDevices: 4, threshold: 4 });
    expect(d.findings[0]!.evidence.plays.map((p) => p.device)).toContain('Device 3');
  });

  it('does not count a device used before the window, nor one whose first use is unknown', () => {
    const plays = fresh(4);
    const old = firstUse(plays);
    old.set(100, NOW - 40 * DAY);
    expect(run('deviceChurn', input(plays, { deviceFirstUse: old })).findings).toHaveLength(0);
    // Unknown is not new.
    expect(run('deviceChurn', input(plays, { deviceFirstUse: new Map() })).findings).toHaveLength(0);
  });

  it('gives a new account time to settle, and says so', () => {
    const plays = fresh(5);
    const d = run(
      'deviceChurn',
      input(plays, { deviceFirstUse: firstUse(plays), firstPlayAt: NOW - 3 * DAY }),
    );
    expect(d.findings).toHaveLength(0);
    expect(d.held.warmup).toBe(1);
    // Warm-up of zero days turns it off.
    expect(
      run(
        'deviceChurn',
        input(plays, { deviceFirstUse: firstUse(plays), firstPlayAt: NOW - 3 * DAY, warmupDays: 0 }),
      ).findings,
    ).toHaveLength(1);
  });

  it('skips the devices the admin said are theirs, and uses the person own limit', () => {
    const plays = fresh(4);
    const k = known({ devices: new Set([100, 101]) });
    const d = run('deviceChurn', input(plays, { deviceFirstUse: firstUse(plays), known: k }));
    expect(d.findings).toHaveLength(0);
    expect(d.held.known).toBe(2);
    const own = known({ limits: { deviceChurn: 6 } });
    expect(
      run('deviceChurn', input(plays, { deviceFirstUse: firstUse(plays), known: own })).findings,
    ).toHaveLength(0);
  });

  it('is never more than "medium": a new television is a Saturday', () => {
    const plays = fresh(12);
    const d = run('deviceChurn', input(plays, { deviceFirstUse: firstUse(plays) }));
    expect(d.findings[0]!.confidence).toBe('medium');
  });
});

describe('geography', () => {
  const nl = (over: Parameters<typeof play>[0] = {}) =>
    play({
      town: null,
      at: NOW - DAY,
      country: 'NL',
      region: 'Example Province',
      geoKind: 'public',
      ...over,
    });

  it('reads entries by position and refuses garbage', () => {
    expect(parseEntry('de')).toEqual({ kind: 'country', cc: 'DE' });
    expect(parseEntry(' as64496 ')).toEqual({ kind: 'asn', asn: 64496 });
    expect(parseEntry('DE:Bavaria')).toEqual({ kind: 'region', cc: 'DE', region: 'Bavaria' });
    for (const bad of [
      '',
      'D',
      'DEU',
      'DE:',
      'ASx',
      'AS-5',
      '12',
      'DE;Bavaria',
      5,
      null,
      `DE:${'x'.repeat(200)}`,
    ])
      expect(parseEntry(bad)).toBeNull();
    // A hostile string cannot slow the reader down.
    const t = Date.now();
    parseEntry(`DE:${' '.repeat(100)}`);
    expect(Date.now() - t).toBeLessThan(50);
  });

  it('normalises the lists: canonical, unique, bounded', () => {
    const s = normalizeRule('geography', {
      deny: ['de', 'DE', 'as64496', 'nope', 'FR:Île de France'],
      allow: 'x',
    });
    expect(s.deny).toEqual(['DE', 'AS64496', 'FR:Île de France']);
    expect(s.allow).toEqual([]);
    expect(
      (
        normalizeRule('geography', { deny: Array.from({ length: 500 }, (_, i) => `AS${i + 1}`) })
          .deny as string[]
      ).length,
    ).toBe(100);
  });

  it('flags a denied country, a region without regard to accents, and a network', () => {
    const settings = { enabled: true, deny: ['NL', 'FR:Ile de France', 'AS64500'], flagHosting: false };
    expect(run('geography', input([nl()]), settings).findings[0]).toMatchObject({ key: 'deny:NL' });
    const fr = nl({ country: 'FR', region: 'Île-de-France' });
    expect(run('geography', input([fr]), { ...settings, deny: ['FR:Ile-de-France'] }).findings).toHaveLength(
      1,
    );
    const net = nl({ country: 'BE', asn: 64500, network: 'Example Telecom SA' });
    expect(run('geography', input([net]), settings).findings[0]!.key).toBe('deny:AS64500');
  });

  it('with an allow list, only a known country outside it is a signal: unknown is not outside', () => {
    const settings = { allow: ['DE', 'PT'], flagHosting: false };
    expect(run('geography', input([nl()]), settings).findings[0]!.key).toBe('allow:NL');
    expect(run('geography', input([nl({ country: 'DE' })]), settings).findings).toHaveLength(0);
    expect(run('geography', input([play({ town: null })]), settings).findings).toHaveLength(0);
    // An allowed network passes whatever its country.
    expect(
      run('geography', input([nl({ asn: 64496 })]), { allow: ['AS64496'], flagHosting: false }).findings,
    ).toHaveLength(0);
  });

  it('catches a hosting network, once, as a reason that may be a VPN', () => {
    const host = (n: number) =>
      nl({ at: NOW - n * DAY, hosting: true, asn: 64498, network: 'Example Hosting BV' });
    const d = run('geography', input([host(1), host(2), host(3)]), {});
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]).toMatchObject({ key: 'hosting:AS64498', count: 3 });
    expect(d.findings[0]!.evidence.caveats).toContain('vpnPossible');
    expect(d.findings[0]!.confidence).toBe('medium');
    expect(run('geography', input([host(1)]), { flagHosting: false }).findings).toHaveLength(0);
  });

  it('ignores home networks and shared addresses, and honours what was taught', () => {
    const settings = { deny: ['NL'] };
    expect(
      run('geography', input([nl({ geoKind: 'private' }), nl({ geoKind: 'cgnat' })]), settings).findings,
    ).toHaveLength(0);
    const d = run('geography', input([nl()], { known: known({ countries: new Set(['NL']) }) }), settings);
    expect(d.findings).toHaveLength(0);
    expect(d.held.known).toBe(1);
    const away = known({ away: [{ from: NOW - 3 * DAY, until: NOW + DAY }] });
    expect(run('geography', input([nl()], { known: away }), settings).held.away).toBe(1);
  });

  it('is high only for a lot of plays on several days', () => {
    const many = Array.from({ length: 6 }, (_, i) => nl({ at: NOW - i * DAY }));
    expect(run('geography', input(many), { deny: ['NL'] }).findings[0]!.confidence).toBe('high');
    expect(run('geography', input([nl()]), { deny: ['NL'] }).findings[0]!.confidence).toBe('low');
  });
});

describe('dormancy', () => {
  const dormant = (daysAgo: number, over: Partial<PersonInput> = {}) =>
    input([], { lastPlayAt: NOW - daysAgo * DAY, ...over });

  it('names an account with no play for long enough, and recovers when it plays', () => {
    const d = run('dormancy', dormant(150), { enabled: true, days: 120 });
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]).toMatchObject({ key: 'dormant', confidence: 'high' });
    expect(d.findings[0]!.evidence.facts).toMatchObject({ daysSince: 150, threshold: 120 });
    expect(run('dormancy', dormant(100), { days: 120 }).findings).toHaveLength(0);
    expect(run('dormancy', dormant(120), { days: 120 }).findings).toHaveLength(1);
  });

  it('cannot judge past the record: a short history says so and raises nothing', () => {
    const d = run('dormancy', dormant(150, { keepDays: 90 }), { days: 120 });
    expect(d.findings).toHaveLength(0);
    expect(d.held.cannotJudge).toBe(1);
    // Keeping everything (0) is as good as any length.
    expect(run('dormancy', dormant(150, { keepDays: 0 }), { days: 120 }).findings).toHaveLength(1);
  });

  it('says nothing about an account with no play in the record', () => {
    const d = run('dormancy', input([], { lastPlayAt: null }), { days: 30 });
    // Said, not guessed: the account may have never played, or played before the record began.
    expect(d).toEqual({ findings: [], held: { neverPlayed: 1 } });
  });
});

describe('household places', () => {
  it('needs a habit, not a visit: five plays on three days', () => {
    expect(householdPlaces([...habit('harbour'), play({ town: 'capital' })], 1)).toEqual(
      new Set([play({ town: 'harbour' }).origin.key]),
    );
    // Five plays on one day is a binge, not a household.
    const binge = Array.from({ length: 6 }, (_, i) =>
      play({ town: 'capital', at: NOW - DAY + i * 5 * MIN, minutes: 3 }),
    );
    expect(householdPlaces(binge, 1).size).toBe(0);
  });

  it('keeps as many as the tolerance says, most played first', () => {
    const plays = [
      ...habit('harbour'),
      ...habit('harbour', NOW - 20 * DAY),
      ...habit('capital'),
      ...habit('saltmarsh'),
    ];
    const home = householdPlaces(plays, 1);
    expect(home.size).toBe(2);
    expect(home.has(play({ town: 'harbour' }).origin.key)).toBe(true);
    expect(householdPlaces(plays, 0).size).toBe(1);
  });
});
