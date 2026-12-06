// How often Wardarr asks a media server who is playing. Fast while someone
// watches or just stopped (the next episode starts within seconds), slower the
// longer nothing plays, slowest when the server's own instant updates already
// announce new streams, and backing off while the server fails to answer.
//
// Pure: the caller passes durations from a monotonic clock, so a wall clock
// that jumps (NTP, DST, a NAS that wakes up) cannot speed reads up or stall them.

export interface CadenceInput {
  /** The last read found at least one session. */
  live: boolean;
  /** Milliseconds since a read last found a session; null when none was seen since start. */
  sinceLiveMs: number | null;
  /** Session reads that failed in a row. */
  failures: number;
  /** The server's instant updates arrive, so new streams are announced without asking. */
  instant: boolean;
}

export type CadenceMode = 'live' | 'recent' | 'idle' | 'resting' | 'backoff';

export interface CadenceLimits {
  /** While something plays, and for `recentMs` after. */
  liveMs: number;
  recentMs: number;
  /** Idle, until `restAfterMs` without any stream. */
  idleMs: number;
  restAfterMs: number;
  restMs: number;
  /** Idle while instant updates arrive: reads are only the safety net. */
  instantIdleMs: number;
  /** Ceiling for every delay, backoff included. */
  maxMs: number;
}

export const CADENCE: CadenceLimits = {
  liveMs: 5_000,
  recentMs: 2 * 60_000,
  idleMs: 15_000,
  restAfterMs: 30 * 60_000,
  restMs: 30_000,
  instantIdleMs: 60_000,
  maxMs: 5 * 60_000,
};

/** The doubling stops here; together with `maxMs` no input makes the delay grow without end. */
const MAX_DOUBLINGS = 8;

export function sessionCadence(
  input: CadenceInput,
  limits: CadenceLimits = CADENCE,
): { delayMs: number; mode: CadenceMode } {
  // A negative span can only come from a clock that went back: treat it as "just now".
  const since =
    input.sinceLiveMs === null || Number.isNaN(input.sinceLiveMs) ? Infinity : Math.max(0, input.sinceLiveMs);
  let delayMs: number;
  let mode: CadenceMode;
  if (input.live) [delayMs, mode] = [limits.liveMs, 'live'];
  else if (since <= limits.recentMs) [delayMs, mode] = [limits.liveMs, 'recent'];
  else if (input.instant) [delayMs, mode] = [limits.instantIdleMs, 'resting'];
  else if (since <= limits.restAfterMs) [delayMs, mode] = [limits.idleMs, 'idle'];
  else [delayMs, mode] = [limits.restMs, 'resting'];

  const failures = Number.isNaN(input.failures) ? 0 : Math.max(0, Math.floor(input.failures));
  if (failures > 0) {
    delayMs *= 2 ** Math.min(failures, MAX_DOUBLINGS);
    mode = 'backoff';
  }
  return { delayMs: Math.min(delayMs, limits.maxMs), mode };
}

/**
 * Whether a media server's instant updates work.
 * - `off`: no webhook is set up, Wardarr only asks.
 * - `waiting`: set up, but no call has come in since Wardarr started.
 * - `quiet`: the last reads that found new streams all did so without a call before them.
 * - `instant`: calls arrive.
 */
export type InstantState = 'off' | 'waiting' | 'quiet' | 'instant';

/** Reads in a row that found new streams no call announced, before Wardarr says so. */
export const QUIET_AFTER = 2;

export function instantState(input: { configured: boolean; heard: boolean; missed: number }): InstantState {
  if (!input.configured) return 'off';
  // New streams twice without a word: a broken webhook, whether it ever worked or not.
  if (input.missed >= QUIET_AFTER) return 'quiet';
  return input.heard ? 'instant' : 'waiting';
}
