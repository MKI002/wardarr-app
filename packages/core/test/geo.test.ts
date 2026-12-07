import { describe, expect, it } from 'vitest';
import {
  classifyAddress,
  DEFAULT_PRIVACY,
  hostingNetwork,
  normalizePrivacy,
  privacyCutoffs,
  truncateAddress,
} from '../src/geo/index.js';
import { normalizeAddress } from '../src/playback/index.js';

describe('normalizeAddress', () => {
  it('writes every form of one address the same way', () => {
    expect(normalizeAddress('203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeAddress(' 203.0.113.7:51000 ')).toBe('203.0.113.7');
    expect(normalizeAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeAddress('::FFFF:cb00:7107')).toBe('203.0.113.7');
    expect(normalizeAddress('[::ffff:203.0.113.7]:8096')).toBe('203.0.113.7');
    expect(normalizeAddress('2001:DB8:0:0:0:0:0:1')).toBe('2001:db8::1');
    expect(normalizeAddress('2001:0db8:0000:0000:0001:0000:0000:0001')).toBe('2001:db8::1:0:0:1');
    expect(normalizeAddress('[2001:db8::1]:8920')).toBe('2001:db8::1');
    expect(normalizeAddress('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeAddress('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2:3:4:5:6');
    expect(normalizeAddress('2001:db8:0:1:1:1:1:1')).toBe('2001:db8:0:1:1:1:1:1');
    expect(normalizeAddress('::')).toBeUndefined();
    expect(normalizeAddress('::1')).toBe('::1');
  });

  it('says nothing about text that is no address', () => {
    for (const raw of [
      '',
      null,
      undefined,
      'player.example.test',
      '300.1.1.1',
      '1.2.3',
      '1.2.3.4.5',
      '1..2.3',
      ':::',
      '1::2::3',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7',
      '::12345',
      '::ffff:1.2.3.256',
      'g::1',
      '[::1',
      '1'.repeat(65),
      '203.0.113.7/24',
    ])
      expect(normalizeAddress(raw), String(raw)).toBeUndefined();
  });
});

describe('classifyAddress', () => {
  const kind = (ip: string) => {
    const c = classifyAddress(ip);
    return `${c.kind}/${c.reason}`;
  };

  it('names home networks, loopback and link-local', () => {
    expect(kind('10.0.0.1')).toBe('private/private'); // privacy-allow
    expect(kind('172.31.255.255')).toBe('private/private'); // privacy-allow
    expect(kind('192.168.1.5')).toBe('private/private'); // privacy-allow
    expect(kind('169.254.10.1')).toBe('private/linkLocal'); // privacy-allow
    expect(kind('127.0.0.1')).toBe('loopback/loopback'); // privacy-allow
    expect(kind('::1')).toBe('loopback/loopback');
    expect(kind('fe80::1%en0')).toBe('private/linkLocal');
    expect(kind('fd00:1::5')).toBe('private/uniqueLocal');
    expect(kind('::ffff:192.168.1.5')).toBe('private/private'); // privacy-allow
  });

  it('keeps carrier-grade NAT apart, to its exact edges', () => {
    expect(kind('100.64.0.0')).toBe('cgnat/cgnat'); // privacy-allow
    expect(kind('100.127.255.255')).toBe('cgnat/cgnat'); // privacy-allow
    expect(kind('[::ffff:100.100.1.1]:32400')).toBe('cgnat/cgnat'); // privacy-allow
    expect(kind('100.63.255.255')).toBe('public/public'); // privacy-allow
    expect(kind('100.128.0.0')).toBe('public/public'); // privacy-allow
    expect(kind('172.32.0.1')).toBe('public/public'); // privacy-allow
  });

  it('marks documentation and other reserved ranges', () => {
    expect(kind('192.0.2.1')).toBe('reserved/documentation');
    expect(kind('198.51.100.20')).toBe('reserved/documentation');
    expect(kind('203.0.113.7')).toBe('reserved/documentation');
    expect(kind('2001:db8::7')).toBe('reserved/documentation');
    expect(kind('3fff:0fff::1')).toBe('reserved/documentation');
    expect(kind('0.0.0.0')).toBe('reserved/reserved'); // privacy-allow
    expect(kind('198.18.0.1')).toBe('reserved/reserved'); // privacy-allow
    expect(kind('224.0.0.251')).toBe('reserved/multicast'); // privacy-allow
    expect(kind('255.255.255.255')).toBe('reserved/reserved'); // privacy-allow
    expect(kind('ff02::1')).toBe('reserved/multicast');
    expect(kind('::')).toBe('unknown/invalid');
    expect(kind('100::1')).toBe('reserved/reserved');
  });

  it('calls everything else public, and garbage unknown', () => {
    expect(kind('9.9.9.9')).toBe('public/public'); // privacy-allow
    expect(kind('2a00:1::1')).toBe('public/public');
    expect(kind('3fff:1000::1')).toBe('public/public');
    expect(classifyAddress('9.9.9.9:443').address).toBe('9.9.9.9'); // privacy-allow
    expect(classifyAddress('not an address')).toEqual({ kind: 'unknown', reason: 'invalid' });
    expect(classifyAddress(undefined)).toEqual({ kind: 'unknown', reason: 'invalid' });
  });
});

describe('hostingNetwork', () => {
  it('knows listed networks by number and others by their name', () => {
    expect(hostingNetwork(16509, 'Some Name')).toEqual({ by: 'list' });
    expect(hostingNetwork(64500, 'Example Cloud Servers GmbH')).toEqual({ by: 'name' });
    expect(hostingNetwork(64501, 'Example VPN Ltd')).toEqual({ by: 'name' });
    expect(hostingNetwork(64502, 'Example Data Center AB')).toEqual({ by: 'name' });
  });

  it('leaves home providers alone', () => {
    expect(hostingNetwork(64503, 'Example Telecom')).toBeNull();
    expect(hostingNetwork(64504, 'Hostinger Example')).toBeNull();
    expect(hostingNetwork(64505, 'Observer Cable')).toBeNull();
    expect(hostingNetwork(null, null)).toBeNull();
  });
});

describe('privacy settings', () => {
  it('cuts addresses to their network', () => {
    expect(truncateAddress('203.0.113.7')).toBe('203.0.113.0/24');
    expect(truncateAddress('::ffff:203.0.113.7')).toBe('203.0.113.0/24');
    expect(truncateAddress('2001:db8:aa:bb:cc::1')).toBe('2001:db8:aa::/48');
    expect(truncateAddress('2001:db8::1')).toBe('2001:db8::/48');
    expect(truncateAddress('nonsense')).toBeUndefined();
    // Networks whose first 48 bits are (partly) zero, such as a server on the same host.
    expect(truncateAddress('::1')).toBe('::/48');
    expect(truncateAddress('[::1]:80')).toBe('::/48');
    expect(truncateAddress('::1:8096')).toBe('::/48');
    expect(truncateAddress('0:0:1::5')).toBe('0:0:1::/48');
    expect(truncateAddress('2001::7')).toBe('2001::/48');
    expect(truncateAddress('::ffff:0:1.2.3.4')).toBe('::/48'); // privacy-allow
  });

  it('fills gaps and clamps days', () => {
    expect(normalizePrivacy(undefined)).toEqual(DEFAULT_PRIVACY);
    expect(normalizePrivacy({ addressMode: 'plain', addressDays: 0, cityDays: 9999 })).toEqual({
      addressMode: DEFAULT_PRIVACY.addressMode,
      addressDays: 1,
      cityDays: 365,
    });
    expect(normalizePrivacy({ addressMode: 'full', addressDays: 7.4 }).addressDays).toBe(7);
    expect(normalizePrivacy({ addressMode: 'none' }).addressMode).toBe('none');
  });

  it('says from when on a detail is dropped', () => {
    const now = new Date('2026-06-30T12:00:00Z');
    expect(privacyCutoffs({ addressMode: 'full', addressDays: 30, cityDays: 1 }, now)).toEqual({
      addressBefore: '2026-05-31T12:00:00.000Z',
      cityBefore: '2026-06-29T12:00:00.000Z',
    });
  });
});
