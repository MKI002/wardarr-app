import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STREAM_SETTINGS,
  deviceKeyOf,
  heavierMethod,
  hourOfMinute,
  methodCode,
  methodOf,
  minuteOf,
  normalizeStreamSettings,
  stateCode,
} from '../src/streams/index.js';

describe('stream settings', () => {
  it('falls back to the defaults for anything that is not a number', () => {
    for (const raw of [undefined, null, 'x', [], { historyKeepDays: '30' }, { historyKeepDays: NaN }]) {
      expect(normalizeStreamSettings(raw)).toEqual(DEFAULT_STREAM_SETTINGS);
    }
  });
  it('keeps 0 as "keep every play" and never keeps plays for less than a month', () => {
    expect(normalizeStreamSettings({ historyKeepDays: 0 }).historyKeepDays).toBe(0);
    expect(normalizeStreamSettings({ historyKeepDays: 3 }).historyKeepDays).toBe(30);
    expect(normalizeStreamSettings({ historyKeepDays: 99999 }).historyKeepDays).toBe(3650);
    expect(normalizeStreamSettings({ sampleKeepDays: 0 }).sampleKeepDays).toBe(1);
    expect(normalizeStreamSettings({ sampleKeepDays: 500 }).sampleKeepDays).toBe(90);
    expect(normalizeStreamSettings({ sampleKeepDays: 7.6 }).sampleKeepDays).toBe(8);
  });
});

describe('play methods', () => {
  it('keeps the heaviest method and ignores unknown ones', () => {
    expect(heavierMethod('directPlay', 'videoTranscode')).toBe('videoTranscode');
    expect(heavierMethod('videoTranscode', 'directStream')).toBe('videoTranscode');
    expect(heavierMethod('audioTranscode', 'directStream')).toBe('audioTranscode');
    expect(heavierMethod(null, 'directStream')).toBe('directStream');
    expect(heavierMethod('directPlay', undefined)).toBe('directPlay');
    expect(heavierMethod(null, null)).toBeNull();
  });
  it('round-trips the stored code', () => {
    for (const m of ['directPlay', 'directStream', 'audioTranscode', 'videoTranscode'] as const) {
      expect(methodOf(methodCode(m))).toBe(m);
    }
    expect(methodOf(null)).toBeNull();
    expect(methodOf(99)).toBeNull();
  });
});

describe('time and state buckets', () => {
  it('buckets by the second the clock says, also around midnight and before 1970', () => {
    expect(minuteOf(59_999)).toBe(0);
    expect(minuteOf(60_000)).toBe(1);
    expect(hourOfMinute(59)).toBe(0);
    expect(hourOfMinute(60)).toBe(1);
    expect(minuteOf(Date.UTC(2026, 2, 29, 1, 30))).toBe(Date.UTC(2026, 2, 29, 1, 30) / 60_000);
  });
  it('ranks buffering over paused over playing', () => {
    expect(stateCode('playing')).toBeLessThan(stateCode('paused'));
    expect(stateCode('paused')).toBeLessThan(stateCode('buffering'));
  });
});

describe('device keys', () => {
  it('prefers the server id and survives a rename', () => {
    expect(deviceKeyOf({ deviceId: 'abc', device: 'Phone' })).toBe(
      deviceKeyOf({ deviceId: 'abc', device: 'Mira phone' }),
    );
  });
  it('tells devices without an id apart by device and app, case-insensitively', () => {
    const a = deviceKeyOf({ device: 'Living room TV', client: 'Jellyfin Web' });
    expect(a).toBe(deviceKeyOf({ device: 'living room tv', client: 'JELLYFIN WEB' }));
    expect(a).not.toBe(deviceKeyOf({ device: 'Phone', client: 'Jellyfin Web' }));
  });
  it('has no key when the server says nothing', () => {
    expect(deviceKeyOf({})).toBeNull();
  });
});
