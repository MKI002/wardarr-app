import { describe, expect, it } from 'vitest';
import {
  cleanOnDate,
  DEFAULT_STANDING,
  groupsAt,
  lineCounts,
  normalizeStanding,
  previewConfirm,
  RULE_IDS,
  standingAt,
  standingBand,
  standingLineState,
  standingSeries,
  summarizeStanding,
  type StandingLine,
} from '../src/index.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-06-15T12:00:00Z');

/** A line made `ago` days before NOW for an incident `happened` days before NOW. */
function line(over: Partial<StandingLine> & { ago?: number; happened?: number } = {}): StandingLine {
  const { ago = 0, happened = ago, ...rest } = over;
  return {
    id: 1,
    origin: 1,
    points: -20,
    at: NOW - ago * DAY,
    occurredAt: NOW - happened * DAY,
    holdDays: 30,
    fadeDays: 150,
    withdrawnAt: null,
    ...rest,
  };
}

describe('standing', () => {
  it('starts clean and says so only for exactly 100', () => {
    expect(standingAt([], NOW)).toBe(100);
    expect(standingBand(100)).toBe('clean');
    expect(standingBand(99)).toBe('good');
    expect(standingBand(80)).toBe('good');
    expect(standingBand(79)).toBe('fair');
    expect(standingBand(50)).toBe('fair');
    expect(standingBand(49)).toBe('low');
    expect(standingBand(0)).toBe('low');
  });

  it('takes the points off at once, holds them, then gives them back evenly', () => {
    const l = line({ ago: 0 });
    expect(standingAt([l], NOW)).toBe(80);
    expect(standingAt([l], NOW + 30 * DAY)).toBe(80);
    // Half way through the fade: half the points are back.
    expect(standingAt([l], NOW + 105 * DAY)).toBe(90);
    expect(standingAt([l], NOW + 180 * DAY)).toBe(100);
    expect(standingAt([l], NOW + 400 * DAY)).toBe(100);
  });

  it('weighs an incident by how old it is, not by when it was decided', () => {
    const old = line({ ago: 0, happened: 120 });
    // 120 days old: 90 days into a 150-day fade, so 40% of 20 points is left.
    expect(lineCounts(old, NOW)).toBeCloseTo(-8, 5);
    expect(standingAt([old], NOW)).toBe(92);
    const gone = line({ ago: 0, happened: 400 });
    expect(standingAt([gone], NOW)).toBe(100);
  });

  it('does not move before the decision, whenever the incident was', () => {
    const l = line({ ago: 0, happened: 10 });
    expect(standingAt([l], NOW - DAY)).toBe(100);
    expect(standingAt([l], NOW)).toBe(80);
  });

  it('a line taken back counts only between the decision and the withdrawal', () => {
    const l = line({ ago: 10, withdrawnAt: NOW - 4 * DAY });
    expect(standingAt([l], NOW - 7 * DAY)).toBe(80);
    expect(standingAt([l], NOW - 4 * DAY)).toBe(100);
    expect(standingAt([l], NOW)).toBe(100);
    expect(standingLineState(l, NOW).state).toBe('withdrawn');
  });

  it('adds lines, stops at the floor and recovers from there only once the lines are under 100', () => {
    const many = [1, 2, 3, 4, 5, 6].map((i) => line({ id: i, points: -30 }));
    expect(standingAt(many, NOW)).toBe(0);
    // 180 points count; at the end of the hold, 30 days on, they fade evenly: still above 100 for a while.
    expect(standingAt(many, NOW + 30 * DAY + 50 * DAY)).toBe(0);
    expect(standingAt(many, NOW + 30 * DAY + 100 * DAY)).toBeGreaterThan(0);
  });

  it('never rises above 100 whatever credit is given', () => {
    expect(standingAt([line({ points: 40 })], NOW)).toBe(100);
    // Credit offsets a line, and fades the same way.
    expect(standingAt([line({ points: -20 }), line({ id: 2, points: 15 })], NOW)).toBe(95);
  });

  it('keeps any line that still counts below clean', () => {
    // 149.99 of 150 days into the fade: a few hundredths of a point count, which is still not clean.
    const l = line({ happened: 30 + 149.99 });
    expect(standingAt([l], NOW)).toBe(99);
  });

  it('takes the weakest history of a merged person, and never adds them', () => {
    const a = line({ id: 1, origin: 1, points: -30 });
    const b = line({ id: 2, origin: 2, points: -30 });
    expect(standingAt([a, b], NOW)).toBe(70);
    const worse = line({ id: 3, origin: 2, points: -10 });
    expect(standingAt([a, b, worse], NOW)).toBe(60);
    expect(groupsAt([a, b, worse], NOW)).toEqual([
      { origin: 1, standing: 70 },
      { origin: 2, standing: 60 },
    ]);
    // A clean history merged with a marked one does not hide it.
    expect(standingAt([a], NOW)).toBe(70);
  });

  it('says when it is clean again, assuming nothing else', () => {
    const l = line({ ago: 0 });
    expect(cleanOnDate([l], NOW)).toBe(NOW + 180 * DAY);
    expect(cleanOnDate([], NOW)).toBeNull();
    const two = [l, line({ id: 2, ago: 0, happened: 0, points: -5 })];
    expect(cleanOnDate(two, NOW)).toBe(NOW + 180 * DAY);
    // A zero-point line never keeps anyone from clean.
    expect(cleanOnDate([line({ points: 0 })], NOW)).toBeNull();
  });

  it('says clean for good: a credit that runs out first lets standing fall again', () => {
    // The debit has faded to 28 when the credit (30) is still held, so standing touches 100 on day 20, and the
    // credit fades away by day 30 while 24.5 of the debit still counts. Clean is when the debit is over.
    const debit = line({ points: -35, holdDays: 0, fadeDays: 100 });
    const credit = line({ id: 2, points: 30, holdDays: 20, fadeDays: 10 });
    expect(standingAt([debit, credit], NOW + 20 * DAY)).toBe(100);
    expect(standingAt([debit, credit], NOW + 30 * DAY)).toBeLessThan(100);
    expect(cleanOnDate([debit, credit], NOW)).toBe(NOW + 100 * DAY);
  });

  it('summarizes: count, band, histories', () => {
    const s = summarizeStanding(
      [line({ id: 1 }), line({ id: 2, origin: 2, points: -10 }), line({ id: 3, happened: 400, ago: 0 })],
      NOW,
    );
    expect(s.standing).toBe(80);
    expect(s.band).toBe('good');
    expect(s.counting).toBe(2);
    expect(s.groups).toHaveLength(2);
    expect(summarizeStanding([], NOW)).toMatchObject({ standing: 100, band: 'clean', counting: 0 });
  });

  it('draws a step at a decision and a slope in a fade', () => {
    const l = line({ ago: 20, happened: 20 });
    const s = standingSeries([l], NOW - 40 * DAY, NOW + 200 * DAY);
    const before = s.filter((p) => p.t < l.at).at(-1)!;
    const after = s.find((p) => p.t >= l.at)!;
    expect(before.v).toBe(100);
    expect(after.v).toBe(80);
    expect(s[0]!.t).toBe(NOW - 40 * DAY);
    expect(s.at(-1)!.v).toBe(100);
    // Ordered, no duplicates, one point a day at most plus the turns.
    for (let i = 1; i < s.length; i++) expect(s[i]!.t).toBeGreaterThan(s[i - 1]!.t);
    expect(s.length).toBeLessThan(260);
  });

  it('a line in its fade says so', () => {
    expect(standingLineState(line({ happened: 10 }), NOW).state).toBe('full');
    expect(standingLineState(line({ happened: 60 }), NOW).state).toBe('fading');
    expect(standingLineState(line({ happened: 200 }), NOW).state).toBe('gone');
  });

  it('previews a confirmation without touching the lines', () => {
    const lines = [line({ id: 1 })];
    const p = previewConfirm(lines, DEFAULT_STANDING, 'impossibleTravel', 1, NOW - 2 * DAY, NOW);
    expect(p).toMatchObject({ points: -20, from: 80, to: 60 });
    expect(p.endsAt).toBe(NOW - 2 * DAY + 180 * DAY);
    expect(lines).toHaveLength(1);
    // A future incident date is not honoured: it cannot start in the future.
    expect(previewConfirm([], DEFAULT_STANDING, 'dormancy', 1, NOW + 9 * DAY, NOW).to).toBe(100);
  });
});

describe('standing settings', () => {
  it('fills in, rounds and clamps whatever comes in', () => {
    expect(normalizeStanding(undefined)).toEqual(DEFAULT_STANDING);
    expect(normalizeStanding('x')).toEqual(DEFAULT_STANDING);
    const s = normalizeStanding({
      weights: { impossibleTravel: 12.6, geography: 9999, dormancy: -3, nonsense: 5 },
      holdDays: -4,
      fadeDays: 'many',
      keepDays: 1e9,
    });
    expect(s.weights.impossibleTravel).toBe(13);
    expect(s.weights.geography).toBe(50);
    expect(s.weights.dormancy).toBe(0);
    expect(Object.keys(s.weights).sort()).toEqual([...RULE_IDS].sort());
    expect(s.holdDays).toBe(0);
    expect(s.fadeDays).toBe(DEFAULT_STANDING.fadeDays);
    expect(s.keepDays).toBe(1825);
    expect(Number.isNaN(normalizeStanding({ holdDays: NaN }).holdDays)).toBe(false);
  });

  it('does not let a zero weight for unused accounts move anyone by default', () => {
    expect(DEFAULT_STANDING.weights.dormancy).toBe(0);
    expect(Object.values(DEFAULT_STANDING.weights).every((w) => w >= 0 && w <= 50)).toBe(true);
  });
});
