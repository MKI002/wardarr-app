// Pause while streaming: when people watch on a media server, Wardarr pauses
// download clients and transcode servers (or limits a client's speed), and
// lets them go again once playback has ended. This module holds the settings,
// which streams count for a rule, and when to hold or let go. The server does
// the calls to the services.
import type { StreamSession } from '../adapter/types.js';

/** Which streams count: every one, or only those the server converts for playback. */
export type StreamKind = 'any' | 'converted';
/** Where the player is: anywhere, outside the server's network, or at home. */
export type StreamPlace = 'anywhere' | 'outside' | 'home';
/** What Wardarr does to a download client. Transcode servers are always paused. */
export type PlaybackAction = 'pause' | 'limit';

/** When a rule holds and what it does to one connection. */
export interface PlaybackTargetConfig {
  enabled: boolean;
  streams: StreamKind;
  place: StreamPlace;
  /** At least this many counting streams at once. */
  minStreams: number;
  action: PlaybackAction;
  /** The speed limit for `limit`, in bytes per second. */
  limitBytes: number;
  /** Transcode servers: the nodes to pause, by name. Empty means every node. */
  nodes: string[];
}

export interface PlaybackPauseConfig {
  enabled: boolean;
  /** Media servers whose streams do not count, by connection id. */
  ignoredServers: string[];
  /** Whether a stream the viewer paused still counts. */
  countPaused: boolean;
  /** How long after the last counting stream Wardarr lets go. */
  resumeDelayMinutes: number;
  /** One rule per download client or transcode server, by connection id. */
  targets: Record<string, PlaybackTargetConfig>;
}

export const PLAYBACK_LIMITS = {
  minStreams: { min: 1, max: 20 },
  resumeDelayMinutes: { min: 0, max: 120 },
  /** 0.1 MB/s to 10 GB/s. */
  limitBytes: { min: 100 * 1024, max: 10 * 1024 ** 3 },
  nodes: 50,
} as const;

export const DEFAULT_LIMIT_BYTES = 5 * 1024 * 1024;

export const DEFAULT_PLAYBACK_CONFIG: PlaybackPauseConfig = {
  enabled: false,
  ignoredServers: [],
  countPaused: false,
  resumeDelayMinutes: 5,
  targets: {},
};

/** The rule a connection starts with: pause it for any stream. */
export function defaultPlaybackTarget(enabled = false): PlaybackTargetConfig {
  return {
    enabled,
    streams: 'any',
    place: 'anywhere',
    minStreams: 1,
    action: 'pause',
    limitBytes: DEFAULT_LIMIT_BYTES,
    nodes: [],
  };
}

const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.min(max, Math.max(min, n));
};

function normalizeTarget(input: unknown): PlaybackTargetConfig {
  const t = (input && typeof input === 'object' ? input : {}) as Partial<PlaybackTargetConfig>;
  const base = defaultPlaybackTarget();
  const L = PLAYBACK_LIMITS;
  return {
    enabled: t.enabled === true,
    streams: t.streams === 'converted' ? 'converted' : 'any',
    place: t.place === 'outside' || t.place === 'home' ? t.place : 'anywhere',
    minStreams: clamp(t.minStreams, L.minStreams.min, L.minStreams.max, base.minStreams),
    action: t.action === 'limit' ? 'limit' : 'pause',
    limitBytes: clamp(t.limitBytes, L.limitBytes.min, L.limitBytes.max, base.limitBytes),
    nodes: Array.isArray(t.nodes)
      ? [...new Set(t.nodes.filter((n): n is string => typeof n === 'string' && n.trim() !== ''))]
          .map((n) => n.slice(0, 200))
          .slice(0, L.nodes)
      : [],
  };
}

/** Settings as stored or sent, with every field in its range. */
export function normalizePlaybackConfig(input: unknown): PlaybackPauseConfig {
  const c = (input && typeof input === 'object' ? input : {}) as Partial<PlaybackPauseConfig>;
  const L = PLAYBACK_LIMITS;
  const targets: Record<string, PlaybackTargetConfig> = {};
  if (c.targets && typeof c.targets === 'object')
    for (const [id, t] of Object.entries(c.targets)) targets[id] = normalizeTarget(t);
  return {
    enabled: c.enabled === true,
    ignoredServers: Array.isArray(c.ignoredServers)
      ? [...new Set(c.ignoredServers.filter((s): s is string => typeof s === 'string'))]
      : [],
    countPaused: c.countPaused === true,
    resumeDelayMinutes: clamp(
      c.resumeDelayMinutes,
      L.resumeDelayMinutes.min,
      L.resumeDelayMinutes.max,
      DEFAULT_PLAYBACK_CONFIG.resumeDelayMinutes,
    ),
    targets,
  };
}

// ------------------------------------------------------------------ streams

/**
 * A player address without port, brackets or IPv6 zone, lowercase; IPv4
 * mapped into IPv6 becomes plain IPv4. Undefined for anything that is not an
 * IP address.
 */
export function normalizeAddress(raw: string | undefined | null): string | undefined {
  // Addresses are short; anything longer is not one.
  if (typeof raw !== 'string' || !raw || raw.length > 64) return undefined;
  let ip = raw.trim().toLowerCase();
  // "[::1]:8096" or an IPv4 address with a port.
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracket) ip = bracket[1]!;
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(':'));
  // Drop an IPv6 zone such as "%eth0".
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.startsWith('::ffff:') && ip.includes('.')) ip = ip.slice(7);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) return v4.slice(1).some((n) => Number(n) > 255) ? undefined : ip;
  // IPv6: hex groups of up to four digits, at most eight, at most one "::", and not only colons.
  if (!ip.includes(':') || !/^[0-9a-f:]+$/.test(ip) || ip.includes(':::') || ip.split('::').length > 2)
    return undefined;
  // A lone colon at either end ("1:2:…:8:") is not a "::".
  if ((ip.startsWith(':') && !ip.startsWith('::')) || (ip.endsWith(':') && !ip.endsWith('::')))
    return undefined;
  const groups = ip.split(':').filter(Boolean);
  const ok = groups.length > 0 && groups.length <= 8 && groups.every((g) => g.length <= 4);
  return ok && (ip.includes('::') || groups.length === 8) ? ip : undefined;
}

/**
 * Whether an address belongs to a home network: private IPv4 ranges,
 * loopback, link-local and IPv6 unique local addresses. Carrier-grade NAT
 * (the 100.64/10 block, also used by VPN meshes) counts as outside. Undefined when
 * the text is not an address.
 */
export function isLocalAddress(raw: string | undefined | null): boolean | undefined {
  const ip = normalizeAddress(raw);
  if (!ip) return undefined;
  if (!ip.includes(':')) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  if (ip === '::1') return true;
  const first = parseInt(ip.split(':')[0] || '0', 16);
  // fe80::/10 link-local, fc00::/7 unique local.
  return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00;
}

export interface Trigger {
  streams: StreamKind;
  place: StreamPlace;
  minStreams: number;
}

/**
 * Whether a stream counts for a rule. A stream whose place the server does
 * not report counts only for "anywhere".
 */
export function streamCounts(
  s: Pick<StreamSession, 'state' | 'transcoding' | 'remote'>,
  rule: Pick<Trigger, 'streams' | 'place'>,
  countPaused: boolean,
): boolean {
  if (s.state === 'paused' && !countPaused) return false;
  if (rule.streams === 'converted' && !s.transcoding) return false;
  if (rule.place === 'outside') return s.remote === true;
  if (rule.place === 'home') return s.remote === false;
  return true;
}

export function countingStreams(
  streams: ReadonlyArray<Pick<StreamSession, 'state' | 'transcoding' | 'remote'>>,
  rule: Pick<Trigger, 'streams' | 'place'>,
  countPaused: boolean,
): number {
  return streams.filter((s) => streamCounts(s, rule, countPaused)).length;
}

// ------------------------------------------------------------------- timing

export interface HoldTiming {
  /** Wardarr holds the connection now. */
  holding: boolean;
  /** The last time the rule held (ISO). */
  lastMatchAt: string | null;
  /**
   * Wardarr stepped back for this playback: a person resumed by hand, or
   * changed what Wardarr set. It holds again only after playback ended.
   */
  yielded: boolean;
}

export type HoldStep = 'start' | 'hold' | 'wait' | 'release' | 'idle';

/**
 * What to do with one connection now. `wait` holds on during the resume
 * delay after the last counting stream ended; a stream that starts again in
 * that time keeps the hold without a gap.
 */
export function holdStep(t: HoldTiming, wanted: boolean, now: number, delayMs: number): HoldStep {
  if (wanted) {
    if (t.yielded) return 'idle';
    return t.holding ? 'hold' : 'start';
  }
  if (!t.holding) return 'idle';
  const last = t.lastMatchAt ? Date.parse(t.lastMatchAt) : NaN;
  if (Number.isFinite(last) && now - last < delayMs) return 'wait';
  return 'release';
}

/** A step back ends once playback has been over for the resume delay. */
export function yieldEnds(t: HoldTiming, wanted: boolean, now: number, delayMs: number): boolean {
  if (!t.yielded || wanted) return false;
  const last = t.lastMatchAt ? Date.parse(t.lastMatchAt) : NaN;
  return !Number.isFinite(last) || now - last >= delayMs;
}
