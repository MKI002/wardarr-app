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
import {
  DEFAULT_DELIVERY_SETTINGS,
  UPLINK_MAX_KBPS,
  UPLINK_MIN_KBPS,
  fullSpells,
  moreStreams,
  normalizeDeliverySettings,
  serversWithoutUplink,
  uplinkFor,
} from '../src/streams/delivery.js';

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

describe('delivery settings', () => {
  it('keeps only wholesome upload speeds', () => {
    expect(normalizeDeliverySettings(undefined)).toEqual(DEFAULT_DELIVERY_SETTINGS);
    expect(normalizeDeliverySettings({ uplinkKbps: 0, servers: { a: -5, b: NaN, c: '50' } })).toEqual(
      DEFAULT_DELIVERY_SETTINGS,
    );
    expect(normalizeDeliverySettings({ uplinkKbps: 50_000.4, servers: { a: 20_000, '': 9_000 } })).toEqual({
      uplinkKbps: 50_000,
      servers: { a: 20_000 },
    });
    expect(normalizeDeliverySettings({ uplinkKbps: UPLINK_MAX_KBPS + 1 }).uplinkKbps).toBeNull();
    expect(normalizeDeliverySettings({ uplinkKbps: UPLINK_MIN_KBPS - 1 }).uplinkKbps).toBeNull();
  });

  it('picks the upload that applies to a group of servers', () => {
    const s = { uplinkKbps: 100_000, servers: { a: 20_000, b: 30_000 } };
    expect(uplinkFor(s, ['a'])).toBe(20_000);
    expect(uplinkFor(s, ['c'])).toBe(100_000);
    // Each server with its own speed has a line of its own; the shared line is added once, for those without.
    expect(uplinkFor(s, ['a', 'b'])).toBe(50_000);
    expect(uplinkFor(s, ['a', 'c'])).toBe(120_000);
    expect(uplinkFor(s, ['c', 'd'])).toBe(100_000);
    expect(uplinkFor({ uplinkKbps: null, servers: s.servers }, ['a', 'b'])).toBe(50_000);
    // A server without a speed and no shared one: it cannot be said, and the server is named.
    expect(uplinkFor({ uplinkKbps: null, servers: s.servers }, ['a', 'c'])).toBeNull();
    expect(serversWithoutUplink({ uplinkKbps: null, servers: s.servers }, ['a', 'c', 'd'])).toEqual([
      'c',
      'd',
    ]);
    expect(serversWithoutUplink(s, ['c'])).toEqual([]);
    expect(uplinkFor(DEFAULT_DELIVERY_SETTINGS, [])).toBeNull();
  });

  it('counts the streams that still fit, and nothing when something is unknown', () => {
    expect(moreStreams(50_000, 30_000, 8_000)).toBe(2);
    expect(moreStreams(50_000, 60_000, 8_000)).toBe(0);
    expect(moreStreams(null, 30_000, 8_000)).toBeNull();
    expect(moreStreams(50_000, null, 8_000)).toBeNull();
    expect(moreStreams(50_000, 30_000, null)).toBeNull();
    expect(moreStreams(50_000, 30_000, 0)).toBeNull();
  });

  it('groups hours at or above the threshold into spells, newest first, and an unmeasured hour breaks one', () => {
    const hours = [
      { hour: 10, kbps: 45_000 },
      { hour: 11, kbps: 50_000 },
      { hour: 12, kbps: null },
      { hour: 13, kbps: 44_000 },
      { hour: 20, kbps: 10_000 },
      { hour: 30, kbps: 43_000 },
      { hour: 29, kbps: 43_000 },
    ];
    const spells = fullSpells(hours, 50_000);
    expect(spells.map((s) => [s.from, s.hours])).toEqual([
      [29, 2],
      [13, 1],
      [10, 2],
    ]);
    expect(spells[2]!.peakKbps).toBe(50_000);
    expect(spells[2]!.share).toBe(1);
    expect(fullSpells(hours, 0)).toEqual([]);
  });
});
