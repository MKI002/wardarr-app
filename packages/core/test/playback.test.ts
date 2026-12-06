import { describe, expect, it } from 'vitest';
import {
  countingStreams,
  holdStep,
  isLocalAddress,
  normalizePlaybackConfig,
  streamCounts,
  yieldEnds,
} from '../src/playback/index.js';

describe('isLocalAddress', () => {
  it('knows home networks', () => {
    for (const ip of [
      '10.1.2.3', // privacy-allow
      '172.16.0.1', // privacy-allow
      '172.31.255.1', // privacy-allow
      '192.168.178.20', // privacy-allow
      '127.0.0.1', // privacy-allow
      '169.254.1.1', // privacy-allow
    ])
      expect(isLocalAddress(ip), ip).toBe(true);
    for (const ip of [
      '::1',
      'fe80::1',
      'fd12:3456::1',
      '[::1]:8096',
      '::ffff:192.168.1.5', // privacy-allow
      '192.168.1.5:51000', // privacy-allow
    ])
      expect(isLocalAddress(ip), ip).toBe(true);
  });

  it('treats public and carrier-grade NAT addresses as outside', () => {
    for (const ip of [
      '203.0.113.7',
      '172.32.0.1', // privacy-allow
      '100.64.1.2', // privacy-allow
      '2001:db8::1',
    ])
      expect(isLocalAddress(ip), ip).toBe(false);
  });

  it('says nothing about text that is no address', () => {
    expect(isLocalAddress('')).toBeUndefined();
    expect(isLocalAddress('player.example.test')).toBeUndefined();
    expect(isLocalAddress('300.1.1.1')).toBeUndefined();
  });
});

describe('streamCounts', () => {
  const s = (
    over: Partial<{ state: 'playing' | 'paused' | 'buffering'; transcoding: boolean; remote: boolean }>,
  ) => ({
    state: 'playing' as const,
    transcoding: false,
    ...over,
  });
  const any = { streams: 'any', place: 'anywhere' } as const;

  it('leaves out paused playback unless asked', () => {
    expect(streamCounts(s({ state: 'paused' }), any, false)).toBe(false);
    expect(streamCounts(s({ state: 'paused' }), any, true)).toBe(true);
    expect(streamCounts(s({ state: 'buffering' }), any, false)).toBe(true);
  });

  it('counts only converted streams for that rule', () => {
    const rule = { streams: 'converted', place: 'anywhere' } as const;
    expect(streamCounts(s({}), rule, false)).toBe(false);
    expect(streamCounts(s({ transcoding: true }), rule, false)).toBe(true);
  });

  it('counts a stream of unknown place only for anywhere', () => {
    expect(streamCounts(s({}), { streams: 'any', place: 'outside' }, false)).toBe(false);
    expect(streamCounts(s({}), { streams: 'any', place: 'home' }, false)).toBe(false);
    expect(streamCounts(s({ remote: true }), { streams: 'any', place: 'outside' }, false)).toBe(true);
    expect(streamCounts(s({ remote: false }), { streams: 'any', place: 'home' }, false)).toBe(true);
  });

  it('counts the streams of a rule', () => {
    expect(countingStreams([s({}), s({ transcoding: true }), s({ state: 'paused' })], any, false)).toBe(2);
  });
});

describe('holdStep', () => {
  const now = Date.parse('2026-12-06T20:00:00Z');
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const delay = 5 * 60_000;

  it('starts, holds, waits through the delay, then lets go', () => {
    expect(holdStep({ holding: false, lastMatchAt: null, yielded: false }, true, now, delay)).toBe('start');
    expect(holdStep({ holding: true, lastMatchAt: ago(0), yielded: false }, true, now, delay)).toBe('hold');
    expect(holdStep({ holding: true, lastMatchAt: ago(2), yielded: false }, false, now, delay)).toBe('wait');
    expect(holdStep({ holding: true, lastMatchAt: ago(6), yielded: false }, false, now, delay)).toBe(
      'release',
    );
    expect(holdStep({ holding: false, lastMatchAt: ago(6), yielded: false }, false, now, delay)).toBe('idle');
  });

  it('stays back after a person took over, until playback has ended', () => {
    const t = { holding: false, lastMatchAt: ago(1), yielded: true };
    expect(holdStep(t, true, now, delay)).toBe('idle');
    expect(yieldEnds(t, true, now, delay)).toBe(false);
    expect(yieldEnds(t, false, now, delay)).toBe(false);
    expect(yieldEnds({ ...t, lastMatchAt: ago(5) }, false, now, delay)).toBe(true);
  });
});

describe('normalizePlaybackConfig', () => {
  it('fills defaults and keeps values in range', () => {
    const c = normalizePlaybackConfig({
      enabled: true,
      resumeDelayMinutes: 999,
      targets: { a: { enabled: true, minStreams: 0, action: 'limit', limitBytes: 5, nodes: ['x', 'x', ''] } },
    });
    expect(c.enabled).toBe(true);
    expect(c.resumeDelayMinutes).toBe(120);
    expect(c.countPaused).toBe(false);
    expect(c.targets.a).toMatchObject({ minStreams: 1, action: 'limit', limitBytes: 102400, nodes: ['x'] });
    expect(normalizePlaybackConfig(null).resumeDelayMinutes).toBe(5);
  });
});
