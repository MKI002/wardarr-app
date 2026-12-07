// The weekly rhythm of listening or watching: minutes by weekday and hour of the viewer's day. Shared by the music
// and the live TV pages, which both read plays by their start time and spread what was played over the hours.
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** 7 rows (Monday first) of 24 hours, in minutes. */
export type Rhythm = number[][];

export const emptyRhythm = (): Rhythm => Array.from({ length: 7 }, () => Array<number>(24).fill(0));

/**
 * Adds a play to the week: `playedMs` of play, assumed to run from `startMs` without a break (a track does; a
 * channel left on while paused would shift by the pause), split at the hour boundaries of the viewer's clock
 * (`tzMinutes` east of UTC, one fixed offset for the range). At most 48 slices: a stuck row cannot make this long.
 */
export function addToRhythm(grid: Rhythm, startMs: number, playedMs: number, tzMinutes: number): void {
  if (!Number.isFinite(startMs) || !(playedMs > 0)) return;
  const offset = tzMinutes * 60_000;
  let at = startMs;
  let left = Math.min(playedMs, 48 * HOUR_MS);
  for (let i = 0; i < 49 && left > 0; i++) {
    const local = at + offset;
    const toNextHour = HOUR_MS - (((local % HOUR_MS) + HOUR_MS) % HOUR_MS);
    const part = Math.min(left, toNextHour);
    // 1 January 1970 was a Thursday: day 0 is weekday 3 with Monday as 0.
    const weekday = (((Math.floor(local / DAY_MS) + 3) % 7) + 7) % 7;
    const hour = Math.floor((((local % DAY_MS) + DAY_MS) % DAY_MS) / HOUR_MS);
    const row = grid[weekday];
    if (row) row[hour] = (row[hour] ?? 0) + part / 60_000;
    at += part;
    left -= part;
  }
}

/** The grid in whole minutes, for sending. */
export const roundRhythm = (grid: Rhythm): Rhythm => grid.map((r) => r.map((v) => Math.round(v)));

/** The ways one name was spelled (letter case); the one used most is the name shown, the first seen on a tie. */
export class Spellings {
  private readonly counts = new Map<string, number>();
  add(name: string): void {
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
  }
  best(): string {
    let best = '';
    let most = 0;
    for (const [name, n] of this.counts)
      if (n > most) {
        best = name;
        most = n;
      }
    return best;
  }
}

/** The first of the range, as the viewer's local midnight in UTC ms (the same rule Delivery uses). */
export function rangeStartMs(now: number, days: number, tzMinutes: number): number {
  const local = now + tzMinutes * 60_000;
  return Math.floor(local / DAY_MS) * DAY_MS - tzMinutes * 60_000 - (days - 1) * DAY_MS;
}

/** The earliest recorded play of any kind, or null on an empty history: where "counted since" begins. */
export function recordedFrom(db: Db): string | null {
  return db.get<{ m: string | null }>(sql`select min(started_at) as m from stream_history`)?.m ?? null;
}
