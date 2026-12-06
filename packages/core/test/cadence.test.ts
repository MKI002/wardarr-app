import { describe, expect, it } from 'vitest';
import { CADENCE, instantState, sessionCadence } from '../src/index.js';

const MIN = 60_000;
const at = (over: Partial<Parameters<typeof sessionCadence>[0]>) =>
  sessionCadence({ live: false, sinceLiveMs: null, failures: 0, instant: false, ...over });

describe('session cadence', () => {
  it('reads fast while something plays', () => {
    expect(at({ live: true, sinceLiveMs: 0 })).toEqual({ delayMs: 5_000, mode: 'live' });
  });

  it('stays fast right after playback ended, for the next episode', () => {
    expect(at({ sinceLiveMs: 90_000 })).toEqual({ delayMs: 5_000, mode: 'recent' });
  });

  it('slows down when idle, and further after half an hour', () => {
    expect(at({ sinceLiveMs: 5 * MIN })).toEqual({ delayMs: 15_000, mode: 'idle' });
    expect(at({ sinceLiveMs: 31 * MIN })).toEqual({ delayMs: 30_000, mode: 'resting' });
    // Nothing seen since start counts as long idle.
    expect(at({ sinceLiveMs: null })).toEqual({ delayMs: 30_000, mode: 'resting' });
  });

  it('rests longest while instant updates announce new streams', () => {
    expect(at({ sinceLiveMs: 5 * MIN, instant: true })).toEqual({ delayMs: 60_000, mode: 'resting' });
    // But never while something plays or just stopped.
    expect(at({ live: true, sinceLiveMs: 0, instant: true }).delayMs).toBe(5_000);
    expect(at({ sinceLiveMs: 10_000, instant: true }).delayMs).toBe(5_000);
  });

  it('backs off exponentially when the server fails, within a ceiling', () => {
    const delays = [1, 2, 3, 4, 5, 6].map((failures) => at({ live: true, sinceLiveMs: 0, failures }).delayMs);
    expect(delays).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000]);
    expect(at({ failures: 1 }).mode).toBe('backoff');
    // A huge or broken count stays bounded and finite.
    expect(at({ failures: 1e9 }).delayMs).toBe(CADENCE.maxMs);
    expect(at({ failures: Number.POSITIVE_INFINITY }).delayMs).toBe(CADENCE.maxMs);
    expect(at({ failures: Number.NaN }).delayMs).toBe(30_000);
    expect(at({ failures: -3 }).mode).toBe('resting');
  });

  it('recovers to the normal pace once a read succeeds again', () => {
    expect(at({ sinceLiveMs: 5 * MIN, failures: 4 }).delayMs).toBe(240_000);
    expect(at({ sinceLiveMs: 5 * MIN, failures: 0 })).toEqual({ delayMs: 15_000, mode: 'idle' });
  });

  it('survives a clock that went back or garbage spans', () => {
    // A negative span (clock skew) is "just now", never an endless wait.
    expect(at({ sinceLiveMs: -3_600_000 })).toEqual({ delayMs: 5_000, mode: 'recent' });
    expect(at({ sinceLiveMs: Number.NaN }).delayMs).toBe(30_000);
    expect(at({ sinceLiveMs: Number.POSITIVE_INFINITY }).delayMs).toBe(30_000);
  });

  it('never leaves its bounds', () => {
    for (const live of [true, false])
      for (const instant of [true, false])
        for (const since of [null, -1, 0, 1e3, 1e5, 1e7, 1e12])
          for (const failures of [0, 1, 3, 50]) {
            const { delayMs } = at({ live, instant, sinceLiveMs: since, failures });
            expect(delayMs).toBeGreaterThanOrEqual(CADENCE.liveMs);
            expect(delayMs).toBeLessThanOrEqual(CADENCE.maxMs);
          }
  });
});

describe('instant state', () => {
  it('is off without a webhook', () => {
    expect(instantState({ configured: false, heard: true, missed: 5 })).toBe('off');
  });
  it('waits for the first call, then is instant', () => {
    expect(instantState({ configured: true, heard: false, missed: 0 })).toBe('waiting');
    expect(instantState({ configured: true, heard: true, missed: 1 })).toBe('instant');
  });
  it('goes quiet after two new streams nobody announced', () => {
    expect(instantState({ configured: true, heard: true, missed: 2 })).toBe('quiet');
    expect(instantState({ configured: true, heard: false, missed: 2 })).toBe('quiet');
  });
});
