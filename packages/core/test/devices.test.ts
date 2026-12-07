import { describe, expect, it } from 'vitest';
import type { ConvertCause } from '../src/streams/conversion.js';
import {
  CONVERT_WEIGHT,
  DOMINANT_SHARE,
  findLead,
  isNewDevice,
  MIN_PLAYS,
  reach,
  scoreDevice,
  type ConvertedPlayCost,
} from '../src/streams/devices.js';

const play = (reason: ConvertCause, minutes: number, estimated = false): ConvertedPlayCost => ({
  reason,
  minutes,
  estimated,
});

describe('scoreDevice', () => {
  it('adds weighted minutes and keeps every part, heaviest first', () => {
    const s = scoreDevice({
      knownPlays: 10,
      days: 14,
      converted: [play('audio', 80), play('video', 60), play('video', 30), play('subtitles', 40)],
    });
    expect(s.judged).toBe(true);
    expect(s.minutes).toBe(210);
    // 90 x 1 + 40 x 1.5 + 80 x 0.25
    expect(s.points).toBe(170);
    expect(s.perWeek).toBe(85);
    expect(s.parts.map((p) => [p.reason, p.plays, p.minutes, p.weight, p.points])).toEqual([
      ['video', 2, 90, 1, 90],
      ['subtitles', 1, 40, 1.5, 60],
      ['audio', 1, 80, 0.25, 20],
    ]);
    // The parts always add up to the whole.
    expect(s.parts.reduce((t, p) => t + p.points, 0)).toBe(s.points);
  });

  it('has no score, not zero, below the minimum number of plays', () => {
    const s = scoreDevice({ knownPlays: MIN_PLAYS - 1, days: 30, converted: [play('video', 600)] });
    expect(s.judged).toBe(false);
    expect(s.perWeek).toBeNull();
    // What was seen is still said.
    expect(s.minutes).toBe(600);
  });

  it('gives a judged device that converted nothing a real zero', () => {
    const s = scoreDevice({ knownPlays: 12, days: 30, converted: [] });
    expect(s).toMatchObject({ judged: true, perWeek: 0, points: 0, parts: [] });
  });

  it('judges at exactly the minimum and not one play before', () => {
    expect(scoreDevice({ knownPlays: MIN_PLAYS, days: 7, converted: [] }).judged).toBe(true);
    expect(scoreDevice({ knownPlays: MIN_PLAYS - 1, days: 7, converted: [] }).judged).toBe(false);
  });

  it('never judges on plays the server did not describe: an unknown count is not a count', () => {
    for (const bad of [Number.NaN, -3, Infinity, undefined as unknown as number]) {
      const s = scoreDevice({ knownPlays: bad, days: 7, converted: [] });
      expect(s.judged).toBe(false);
      expect(s.perWeek).toBeNull();
    }
  });

  it('counts converted plays as known even when the known count is lower', () => {
    const s = scoreDevice({
      knownPlays: 1,
      days: 7,
      converted: Array.from({ length: 6 }, () => play('video', 5)),
    });
    expect(s.knownPlays).toBe(6);
    expect(s.judged).toBe(true);
  });

  it('ignores minutes that are negative, not a number or infinite, but still counts the play', () => {
    const s = scoreDevice({
      knownPlays: 9,
      days: 7,
      converted: [play('video', -50), play('video', Number.NaN), play('video', Infinity), play('video', 10)],
    });
    expect(s.points).toBe(10);
    expect(s.convertedPlays).toBe(4);
    expect(Number.isFinite(s.perWeek)).toBe(true);
  });

  it('counts a reason it does not know as "not reported", with the weight of a picture', () => {
    const s = scoreDevice({
      knownPlays: 6,
      days: 7,
      converted: [{ reason: 'something-new' as ConvertCause, minutes: 20 }],
    });
    expect(s.parts[0]).toMatchObject({ reason: 'unclear', weight: CONVERT_WEIGHT.unclear, points: 20 });
  });

  it('does not count repackaging as a conversion', () => {
    const s = scoreDevice({ knownPlays: 8, days: 7, converted: [play('container', 300)] });
    expect(s.points).toBe(0);
    expect(s.convertedPlays).toBe(0);
    expect(s.parts).toEqual([]);
  });

  it('says how much of the time is a whole play (estimated)', () => {
    const s = scoreDevice({
      knownPlays: 8,
      days: 7,
      converted: [play('video', 30, true), play('video', 20)],
    });
    expect(s.estimatedMinutes).toBe(30);
  });

  it('gives no per-week figure for a range of no length, and never divides by zero', () => {
    for (const days of [0, -7, Number.NaN]) {
      const s = scoreDevice({ knownPlays: 10, days, converted: [play('video', 10)] });
      expect(s.perWeek).toBeNull();
    }
  });

  it('is exact with huge input and does not depend on the order of plays', () => {
    const list = Array.from({ length: 5000 }, (_, i) => play(i % 2 ? 'video' : 'audio', 1e6 + i));
    const a = scoreDevice({ knownPlays: 5000, days: 365, converted: list });
    const b = scoreDevice({ knownPlays: 5000, days: 365, converted: [...list].reverse() });
    expect(a.parts.map((p) => p.reason)).toEqual(b.parts.map((p) => p.reason));
    expect(Math.abs(a.points - b.points)).toBeLessThan(1e-3);
  });

  it('weighs subtitles heaviest and sound lightest', () => {
    const max = Math.max(...Object.values(CONVERT_WEIGHT));
    expect(CONVERT_WEIGHT.subtitles).toBe(max);
    const converted = Object.entries(CONVERT_WEIGHT).filter(([k]) => k !== 'container');
    expect(Math.min(...converted.map(([, w]) => w))).toBe(CONVERT_WEIGHT.audio);
    expect(CONVERT_WEIGHT.container).toBe(0);
  });
});

describe('findLead', () => {
  it('names the biggest judged device and its share of the whole server', () => {
    const l = findLead(
      [
        { judged: true, points: 620 },
        { judged: true, points: 300 },
        { judged: true, points: 80 },
      ],
      1000,
    );
    expect(l).toEqual({ kind: 'dominant', index: 0, share: 0.62 });
  });

  it('says "spread" below the dominant share', () => {
    const l = findLead(
      [
        { judged: true, points: 30 },
        { judged: true, points: 35 },
        { judged: true, points: 35 },
      ],
      100,
    );
    expect(l.kind).toBe('spread');
    expect(l.share).toBeLessThan(DOMINANT_SHARE);
    expect(l.index).toBe(1);
    // Exactly the dominant share is dominant.
    expect(findLead([{ judged: true, points: 40 }], 100).kind).toBe('dominant');
  });

  it('takes plays without a device into the whole: a share is never of what is attributed alone', () => {
    // 50 of 200 total is 25%, not 100% of the 50 attributed.
    expect(findLead([{ judged: true, points: 50 }], 200)).toMatchObject({ kind: 'spread', share: 0.25 });
  });

  it('never makes an unjudged device the lead, however much it converted', () => {
    const l = findLead(
      [
        { judged: false, points: 900 },
        { judged: true, points: 100 },
      ],
      1000,
    );
    expect(l).toMatchObject({ kind: 'spread', index: 1, share: 0.1 });
    expect(findLead([{ judged: false, points: 900 }], 900).kind).toBe('unjudged');
  });

  it('says "none" when nothing was converted, with no share rather than 0 %', () => {
    expect(findLead([{ judged: true, points: 0 }], 0)).toEqual({ kind: 'none', index: null, share: null });
    expect(findLead([], 0).kind).toBe('none');
  });

  it('survives garbage: negative and non-finite points, a total that is too small', () => {
    expect(findLead([{ judged: true, points: Number.NaN }], 10).kind).toBe('none');
    expect(findLead([{ judged: true, points: -5 }], 10).kind).toBe('none');
    expect(findLead([{ judged: true, points: 10 }], Number.NaN).kind).toBe('none');
    // A total smaller than the device cannot give a share above 100 %.
    expect(findLead([{ judged: true, points: 10 }], 4).share).toBe(1);
  });

  it('breaks a tie towards the earlier device, so the same data always gives the same lead', () => {
    const l = findLead(
      [
        { judged: true, points: 50 },
        { judged: true, points: 50 },
      ],
      100,
    );
    expect(l.index).toBe(0);
  });
});

describe('isNewDevice', () => {
  const now = Date.UTC(2026, 5, 15);
  const day = 86_400_000;
  const iso = (ago: number) => new Date(now - ago * day).toISOString();
  it('is new when first seen within a week, once Wardarr has recorded for long enough', () => {
    expect(isNewDevice({ firstSeenAt: iso(2), recordingSince: iso(60), now })).toBe(true);
    expect(isNewDevice({ firstSeenAt: iso(9), recordingSince: iso(60), now })).toBe(false);
  });
  it('does not call everything new on a fresh install', () => {
    expect(isNewDevice({ firstSeenAt: iso(1), recordingSince: iso(3), now })).toBe(false);
    expect(isNewDevice({ firstSeenAt: iso(1), recordingSince: iso(13), now })).toBe(false);
    expect(isNewDevice({ firstSeenAt: iso(1), recordingSince: iso(15), now })).toBe(true);
  });
  it('says nothing for dates it cannot read, and not for a date in the far future', () => {
    expect(isNewDevice({ firstSeenAt: 'nope', recordingSince: iso(60), now })).toBe(false);
    expect(isNewDevice({ firstSeenAt: iso(1), recordingSince: null, now })).toBe(false);
    expect(isNewDevice({ firstSeenAt: iso(-30), recordingSince: iso(60), now })).toBe(false);
  });
});

describe('estimates and partial reads', () => {
  it('keeps the weighted minutes that rest on whole play times apart', () => {
    const s = scoreDevice({
      knownPlays: 8,
      converted: [play('video', 10), play('subtitles', 10, true), play('audio', 40, true)],
      days: 7,
    });
    expect(s.points).toBe(10 + 15 + 10);
    expect(s.estimatedPoints).toBe(15 + 10);
    expect(scoreDevice({ knownPlays: 8, converted: [], days: 7 }).estimatedPoints).toBe(0);
  });

  it('does not judge a device whose converted plays were only partly read, however many plays it has', () => {
    const s = scoreDevice({ knownPlays: 50, converted: [], days: 7, partial: true });
    expect(s).toMatchObject({ judged: false, partial: true, perWeek: null });
    expect(scoreDevice({ knownPlays: 50, converted: [], days: 7 })).toMatchObject({
      judged: true,
      perWeek: 0,
    });
  });

  it('counts a week over the days given, so a short recording is not stretched', () => {
    const c = [play('video', 70)];
    expect(scoreDevice({ knownPlays: 6, converted: c, days: 7 }).perWeek).toBe(70);
    expect(scoreDevice({ knownPlays: 6, converted: c, days: 14 }).perWeek).toBe(35);
  });
});

describe('reach', () => {
  const copy = { kind: 'copy', strength: 'supported' } as const;
  it('is the part of the converted time a fix would end, only for a proven fix that removes its cause', () => {
    expect(reach(copy, 30, 120)).toBe(0.25);
    expect(reach({ kind: 'sdrCopy', strength: 'supported' }, 120, 120)).toBe(1);
    // A guess, a setting to check, a cause with no single remedy: no share.
    expect(reach({ kind: 'copy', strength: 'unconfirmed' }, 30, 120)).toBeNull();
    expect(reach({ kind: 'textSubtitles', strength: 'unconfirmed' }, 30, 120)).toBeNull();
    expect(reach({ kind: 'checkClient', strength: 'supported' }, 30, 120)).toBeNull();
    expect(reach({ kind: 'sameCodec', strength: 'none' }, 30, 120)).toBeNull();
  });
  it('says nothing when nothing is left to end, and never more than all', () => {
    expect(reach(copy, 0, 120)).toBeNull();
    expect(reach(copy, 30, 0)).toBeNull();
    expect(reach(copy, Number.NaN, 120)).toBeNull();
    expect(reach(copy, -5, 120)).toBeNull();
    expect(reach(copy, Infinity, 120)).toBeNull();
    expect(reach(copy, 200, 120)).toBe(1);
  });
});
