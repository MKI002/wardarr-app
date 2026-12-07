// Player addresses: what kind of address it is, whether it belongs to a
// hosting network, and the privacy settings for what Wardarr keeps of it.
// Pure functions; the server looks addresses up in a local database and
// stores what these settings allow.
import { addressBytes, normalizeAddress } from '../playback/index.js';

/** What an address is, before any database is asked. */
export type AddressKind = 'private' | 'cgnat' | 'loopback' | 'reserved' | 'public' | 'unknown';

/** Why an address has its kind, in a word the interface can explain. */
export type AddressReason =
  | 'private'
  | 'linkLocal'
  | 'uniqueLocal'
  | 'loopback'
  | 'cgnat'
  | 'documentation'
  | 'multicast'
  | 'reserved'
  | 'public'
  | 'invalid';

export interface AddressClass {
  kind: AddressKind;
  reason: AddressReason;
  /** The canonical address; absent when the text is not one. */
  address?: string;
}

type V4Net = [number, number, number, number];

function inV4(b: number[], net: V4Net, bits: number): boolean {
  for (let i = 0; i < 4; i++) {
    const keep = Math.max(0, Math.min(8, bits - i * 8));
    const mask = (0xff << (8 - keep)) & 0xff;
    if ((b[i]! & mask) !== (net[i]! & mask)) return false;
  }
  return true;
}

const V4: Array<[V4Net, number, AddressKind, AddressReason]> = [
  [[0, 0, 0, 0], 8, 'reserved', 'reserved'],
  [[10, 0, 0, 0], 8, 'private', 'private'],
  [[100, 64, 0, 0], 10, 'cgnat', 'cgnat'],
  [[127, 0, 0, 0], 8, 'loopback', 'loopback'],
  [[169, 254, 0, 0], 16, 'private', 'linkLocal'],
  [[172, 16, 0, 0], 12, 'private', 'private'],
  [[192, 0, 2, 0], 24, 'reserved', 'documentation'],
  [[192, 0, 0, 0], 24, 'reserved', 'reserved'],
  [[192, 168, 0, 0], 16, 'private', 'private'],
  [[198, 18, 0, 0], 15, 'reserved', 'reserved'],
  [[198, 51, 100, 0], 24, 'reserved', 'documentation'],
  [[203, 0, 113, 0], 24, 'reserved', 'documentation'],
  [[224, 0, 0, 0], 4, 'reserved', 'multicast'],
  [[240, 0, 0, 0], 4, 'reserved', 'reserved'],
];

/**
 * Sorts an address into private, carrier-grade NAT, loopback, reserved or
 * public, with the reason. Only a public address can have a place.
 */
export function classifyAddress(raw: string | undefined | null): AddressClass {
  const address = normalizeAddress(raw);
  if (!address) return { kind: 'unknown', reason: 'invalid' };
  const b = addressBytes(address)!;
  const is = (kind: AddressKind, reason: AddressReason): AddressClass => ({ kind, reason, address });
  if (b.length === 4) {
    const hit = V4.find(([net, bits]) => inV4(b, net, bits));
    return hit ? is(hit[2], hit[3]) : is('public', 'public');
  }
  if (address === '::1') return is('loopback', 'loopback');
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return is('private', 'linkLocal');
  if ((b[0]! & 0xfe) === 0xfc) return is('private', 'uniqueLocal');
  if (b[0] === 0xff) return is('reserved', 'multicast');
  // 2001:db8::/32 and 3fff::/20 are for documentation.
  const doc =
    (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) ||
    (b[0] === 0x3f && b[1] === 0xff && b[2]! < 0x10);
  if (doc) return is('reserved', 'documentation');
  // Only 2000::/3 is handed out on the internet.
  return (b[0]! & 0xe0) === 0x20 ? is('public', 'public') : is('reserved', 'reserved');
}

// ------------------------------------------------------------------ hosting

/**
 * Networks that rent out servers. A player whose address belongs to one is
 * almost never at home: it is a VPN, a proxy or a server. Kept short on
 * purpose: calling a home connection "hosting" is worse than missing one.
 */
export const HOSTING_ASNS: ReadonlyMap<number, string> = new Map([
  [8075, 'Microsoft'],
  [9009, 'M247'],
  [12876, 'Scaleway'],
  [13335, 'Cloudflare'],
  [14061, 'DigitalOcean'],
  [14618, 'Amazon'],
  [16276, 'OVH'],
  [16509, 'Amazon'],
  [20473, 'Vultr'],
  [24940, 'Hetzner'],
  [31898, 'Oracle Cloud'],
  [51167, 'Contabo'],
  [60068, 'Datacamp'],
  [63949, 'Akamai Connected Cloud'],
  [212238, 'Datacamp'],
  [396982, 'Google Cloud'],
]);

const HOSTING_WORDS =
  /\b(?:hosting|hoster|cloud|datacenters?|data cent(?:er|re)s?|servers?|vps|colocation|vpn|dedicated)\b/i;

/** Whether a network rents out servers, and how Wardarr knows; null when it does not look so. */
export function hostingNetwork(
  asn: number | null | undefined,
  org: string | null | undefined,
): { by: 'list' | 'name' } | null {
  if (asn != null && HOSTING_ASNS.has(asn)) return { by: 'list' };
  if (org && org.length <= 200 && HOSTING_WORDS.test(org)) return { by: 'name' };
  return null;
}

// ------------------------------------------------------------------ privacy

/**
 * How a player's address is stored: as it is, cut to its network, as a
 * keyed fingerprint that matches the same address again but cannot be read
 * back, or not at all (the place is still looked up while it is in memory).
 */
export type AddressMode = 'full' | 'truncated' | 'hashed' | 'none';

export interface PrivacySettings {
  addressMode: AddressMode;
  /** Days the stored address stays with a play; then it is cleared. */
  addressDays: number;
  /** Days the town and coordinates stay; then only the country is left. */
  cityDays: number;
}

export const PRIVACY_LIMITS = { days: { min: 1, max: 365 } } as const;

export const DEFAULT_PRIVACY: PrivacySettings = { addressMode: 'hashed', addressDays: 90, cityDays: 90 };

export function normalizePrivacy(input: unknown): PrivacySettings {
  const p = (input && typeof input === 'object' ? input : {}) as Partial<PrivacySettings>;
  const days = (v: unknown, fallback: number) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
    return Math.min(PRIVACY_LIMITS.days.max, Math.max(PRIVACY_LIMITS.days.min, n));
  };
  const modes: AddressMode[] = ['full', 'truncated', 'hashed', 'none'];
  return {
    addressMode: modes.includes(p.addressMode as AddressMode)
      ? (p.addressMode as AddressMode)
      : DEFAULT_PRIVACY.addressMode,
    addressDays: days(p.addressDays, DEFAULT_PRIVACY.addressDays),
    cityDays: days(p.cityDays, DEFAULT_PRIVACY.cityDays),
  };
}

/** The network an address belongs to: /24 for IPv4, /48 for IPv6. */
export function truncateAddress(raw: string | undefined | null): string | undefined {
  const ip = normalizeAddress(raw);
  if (!ip) return undefined;
  const b = addressBytes(ip)!;
  if (b.length === 4) return `${b[0]}.${b[1]}.${b[2]}.0/24`;
  const groups = [0, 1, 2].map((i) => ((b[i * 2]! << 8) | b[i * 2 + 1]!).toString(16));
  // The last five groups are zero, the longest run, so "::" goes at the end (RFC 5952).
  while (groups.at(-1) === '0') groups.pop();
  return `${groups.join(':')}::/48`;
}

/**
 * The oldest play that may still hold each detail: a play that started
 * before `addressBefore` loses its address, one before `cityBefore` keeps
 * only its country.
 */
export function privacyCutoffs(s: PrivacySettings, now: Date): { addressBefore: string; cityBefore: string } {
  const back = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  return { addressBefore: back(s.addressDays), cityBefore: back(s.cityDays) };
}
