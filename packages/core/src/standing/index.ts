// Standing: what a person carries from the evidence an admin accepted, and how it wears off.
//
// Everything here is a pure function of a person's ledger lines and a clock, so the server (the list,
// the detail), the web page (the chart replays the same lines) and the demo give the same numbers.
//
// The model, in four sentences:
//   - A person starts clean at 100. Nothing moves it except a line in the ledger: a signal an admin
//     confirmed, or an adjustment an admin made by hand with a note.
//   - A line takes its points off at once, keeps them for `holdDays` after the incident, then gives
//     them back in a straight line over `fadeDays`. After that it counts for nothing, but stays in the
//     history. Age is the incident's age, not the decision's: confirming an old signal weighs what an
//     old signal weighs.
//   - Standing is 100 minus what the lines count now, never below 0 and never above 100. 100 means no
//     line counts: it is the absence of accepted evidence, not a proof of anything.
//   - Merged people keep their histories apart (`origin`); the person's standing is the lowest of them,
//     so a merge never hides a problem and never adds two small ones into a big one.
import { RULE_IDS, type RuleId } from '../signals/types.js';

const DAY = 86_400_000;

/** Where everyone starts, and the most standing can be. */
export const STANDING_START = 100;
/** The least standing can be: the floor. */
export const STANDING_FLOOR = 0;

/** The bands, best first. A band is a plain word for a stretch of the number; neither is a verdict. */
export const STANDING_BANDS = ['clean', 'good', 'fair', 'low'] as const;
export type StandingBand = (typeof STANDING_BANDS)[number];
/** The lowest standing in each band below clean (clean is exactly 100). */
export const STANDING_BAND_FROM: Record<Exclude<StandingBand, 'clean'>, number> = {
  good: 80,
  fair: 50,
  low: 0,
};

export function standingBand(standing: number): StandingBand {
  if (standing >= STANDING_START) return 'clean';
  if (standing >= STANDING_BAND_FROM.good) return 'good';
  if (standing >= STANDING_BAND_FROM.fair) return 'fair';
  return 'low';
}

// ------------------------------------------------------------------ settings

export const STANDING_MAX_WEIGHT = 50;
/** The most a hand adjustment may move, either way. */
export const STANDING_MAX_ADJUST = 50;
export const STANDING_MAX_NOTE = 500;

export interface StandingSettings {
  /** Points a confirmed signal of each kind takes off. 0 records the confirmation and moves nothing. */
  weights: Record<RuleId, number>;
  /** Days after the incident a line counts in full. */
  holdDays: number;
  /** Days after that in which it gives its points back, evenly. */
  fadeDays: number;
  /** Days a line that no longer counts stays in the history. */
  keepDays: number;
}

export const DEFAULT_STANDING: StandingSettings = {
  weights: {
    impossibleTravel: 20,
    concurrentPlaces: 15,
    concurrentStreams: 10,
    deviceChurn: 10,
    geography: 15,
    // Unused accounts are for tidying up, not misuse: confirming one is noted and moves nothing.
    dormancy: 0,
  },
  holdDays: 30,
  fadeDays: 150,
  keepDays: 365,
};

export const STANDING_LIMITS = {
  holdDays: { min: 0, max: 365 },
  fadeDays: { min: 1, max: 730 },
  keepDays: { min: 30, max: 1825 },
} as const;

const whole = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

/** Any stored or posted value as valid settings: unknown keys dropped, numbers whole and in range. */
export function normalizeStanding(raw: unknown): StandingSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const w = (o.weights && typeof o.weights === 'object' ? o.weights : {}) as Record<string, unknown>;
  const weights = {} as Record<RuleId, number>;
  for (const id of RULE_IDS) weights[id] = whole(w[id], 0, STANDING_MAX_WEIGHT, DEFAULT_STANDING.weights[id]);
  const L = STANDING_LIMITS;
  return {
    weights,
    holdDays: whole(o.holdDays, L.holdDays.min, L.holdDays.max, DEFAULT_STANDING.holdDays),
    fadeDays: whole(o.fadeDays, L.fadeDays.min, L.fadeDays.max, DEFAULT_STANDING.fadeDays),
    keepDays: whole(o.keepDays, L.keepDays.min, L.keepDays.max, DEFAULT_STANDING.keepDays),
  };
}

// --------------------------------------------------------------------- lines

/**
 * One movement, as the functions see it. The terms it was made under (`points`, `holdDays`, `fadeDays`)
 * are part of the line, so changing the settings later never rewrites what happened.
 */
export interface StandingLine {
  id: number;
  /** The person whose history this line began in; after a merge the lines of each stay apart. */
  origin: number;
  /** Negative lowers standing, positive raises it. */
  points: number;
  /** When it entered the ledger (ms since 1970): standing moves here. */
  at: number;
  /** When the incident happened: the line wears off from here. */
  occurredAt: number;
  holdDays: number;
  fadeDays: number;
  /** When it was taken back; null while it stands. */
  withdrawnAt: number | null;
}

/** When a line stops counting for anything. */
export const lineEndsAt = (l: Pick<StandingLine, 'occurredAt' | 'holdDays' | 'fadeDays'>): number =>
  l.occurredAt + (l.holdDays + l.fadeDays) * DAY;

/** The points a line counts at a moment: its own sign, from nothing before it was made to nothing after it ends. */
export function lineCounts(l: StandingLine, t: number): number {
  if (t < l.at || (l.withdrawnAt !== null && t >= l.withdrawnAt)) return 0;
  const age = (t - l.occurredAt) / DAY;
  if (age <= l.holdDays) return l.points;
  if (age >= l.holdDays + l.fadeDays) return 0;
  return l.points * (1 - (age - l.holdDays) / l.fadeDays);
}

/** One history's standing: 100 minus what it counts, whole, so any line still counting keeps it below clean. */
function groupStanding(load: number): number {
  return Math.max(STANDING_FLOOR, Math.min(STANDING_START, STANDING_START - Math.ceil(load - 1e-9)));
}

function loads(lines: readonly StandingLine[], t: number): Map<number, number> {
  const load = new Map<number, number>();
  for (const l of lines) load.set(l.origin, (load.get(l.origin) ?? 0) - lineCounts(l, t));
  return load;
}

/** The standing of a set of lines at a moment: the lowest of the merged histories, 100 when there are none. */
export function standingAt(lines: readonly StandingLine[], t: number): number {
  let low = STANDING_START;
  for (const v of loads(lines, t).values()) low = Math.min(low, groupStanding(v));
  return low;
}

/** Each history's own standing, for a person who is the merge of several. Only histories with lines. */
export function groupsAt(
  lines: readonly StandingLine[],
  t: number,
): Array<{ origin: number; standing: number }> {
  return [...loads(lines, t)]
    .map(([origin, v]) => ({ origin, standing: groupStanding(v) }))
    .sort((a, b) => a.origin - b.origin);
}

/** The moments a line changes how it counts: made, taken back, starts to fade, stops counting. */
export function lineTurningPoints(l: StandingLine): number[] {
  const hold = l.occurredAt + l.holdDays * DAY;
  return [l.at, ...(l.withdrawnAt === null ? [] : [l.withdrawnAt]), hold, lineEndsAt(l)];
}

export interface StandingSummary {
  standing: number;
  band: StandingBand;
  /** Lines that count something right now. */
  counting: number;
  /** When standing is back to 100 if nothing else is confirmed; null when it is clean already (or never would be). */
  cleanOn: number | null;
  /** The histories behind a merged person; more than one means the lowest was taken. */
  groups: Array<{ origin: number; standing: number }>;
}

/**
 * When standing is back to 100 for good, assuming nothing new is added: the first moment after which it never
 * dips below again. A credit that runs out before the debit it covers lets standing fall again, so the first
 * time it touches 100 is not always the answer. Checked at the moments a line changes how it counts.
 */
export function cleanOnDate(lines: readonly StandingLine[], now: number): number | null {
  if (standingAt(lines, now) >= STANDING_START) return null;
  const later = [...new Set(lines.flatMap(lineTurningPoints))].filter((t) => t > now).sort((a, b) => a - b);
  let clean: number | null = null;
  for (const t of later) {
    if (standingAt(lines, t) < STANDING_START) clean = null;
    else clean ??= t;
  }
  return clean;
}

export function summarizeStanding(lines: readonly StandingLine[], now: number): StandingSummary {
  const standing = standingAt(lines, now);
  const groups = groupsAt(lines, now);
  return {
    standing,
    band: standingBand(standing),
    counting: lines.filter((l) => lineCounts(l, now) !== 0).length,
    cleanOn: cleanOnDate(lines, now),
    groups: groups.length > 1 ? groups : [],
  };
}

/**
 * Standing over a stretch of time, for a chart: a point every day, and a point either side of each
 * moment a line changes how it counts, so a decision is a step and a fade is a slope.
 */
export function standingSeries(
  lines: readonly StandingLine[],
  from: number,
  to: number,
): Array<{ t: number; v: number }> {
  const times = new Set<number>([from, to]);
  for (let t = from + DAY; t < to; t += DAY) times.add(t);
  for (const l of lines)
    for (const p of lineTurningPoints(l))
      if (p > from && p < to) {
        times.add(p);
        times.add(p - 1);
      }
  return [...times]
    .filter((t) => t >= from && t <= to)
    .sort((a, b) => a - b)
    .map((t) => ({ t, v: standingAt(lines, t) }));
}

/** Where a line is in its life, for the history. */
export type StandingLineState = 'withdrawn' | 'full' | 'fading' | 'gone';

export function standingLineState(
  l: StandingLine,
  now: number,
): { state: StandingLineState; counts: number } {
  if (l.withdrawnAt !== null && l.withdrawnAt <= now) return { state: 'withdrawn', counts: 0 };
  const age = (now - l.occurredAt) / DAY;
  if (age >= l.holdDays + l.fadeDays) return { state: 'gone', counts: 0 };
  return { state: age <= l.holdDays ? 'full' : 'fading', counts: lineCounts(l, now) };
}

/** What a confirmation of this kind would do to a person, for showing before it is made. */
export function previewConfirm(
  lines: readonly StandingLine[],
  settings: StandingSettings,
  rule: RuleId,
  origin: number,
  occurredAt: number,
  now: number,
): { points: number; from: number; to: number; endsAt: number } {
  const line: StandingLine = {
    id: -1,
    origin,
    points: -settings.weights[rule],
    at: now,
    occurredAt: Math.min(occurredAt, now),
    holdDays: settings.holdDays,
    fadeDays: settings.fadeDays,
    withdrawnAt: null,
  };
  return {
    points: line.points,
    from: standingAt(lines, now),
    to: standingAt([...lines, line], now),
    endsAt: lineEndsAt(line),
  };
}
