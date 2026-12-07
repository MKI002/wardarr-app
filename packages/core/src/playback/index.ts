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

function v4Bytes(ip: string): number[] | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return undefined;
  const bytes = parts.map(Number);
  return bytes.some((n) => n > 255) ? undefined : bytes;
}

function v6Bytes(ip: string): number[] | undefined {
  if (!/^[0-9a-f:.]+$/.test(ip) || !ip.includes(':')) return undefined;
  // An IPv4 tail ("::ffff:192.0.2.1") becomes the last two groups.
  if (ip.includes('.')) {
    const at = ip.lastIndexOf(':');
    const v4 = v4Bytes(ip.slice(at + 1));
    if (!v4) return undefined;
    ip = `${ip.slice(0, at + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return undefined;
  return groups.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >> 8, n & 0xff];
  });
}

/** The 4 or 16 bytes of an address in canonical text, or undefined. */
export function addressBytes(ip: string): number[] | undefined {
  return ip.includes(':') ? v6Bytes(ip) : v4Bytes(ip);
}

/**
 * An address in one canonical form, so the same player always reads the
 * same: without port, brackets or IPv6 zone, an IPv4-mapped IPv6 address as
 * plain IPv4, IPv6 in lower case and compressed. Undefined when the text is
 * not an address.
 */
export function normalizeAddress(raw: string | undefined | null): string | undefined {
  // Addresses are short; anything longer is not one.
  if (typeof raw !== 'string' || !raw || raw.length > 64) return undefined;
  let ip = raw.trim().toLowerCase();
  // "[::1]:8096" or an IPv4 address with a port.
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracket) ip = bracket[1]!;
  else if (/^[\d.]+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(':'));
  // Drop an IPv6 zone such as "%eth0".
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  const b = addressBytes(ip);
  if (!b) return undefined;
  if (b.length === 4) return b.join('.');
  // "::" (no address at all) is what a server says when it does not know one.
  if (b.every((x) => x === 0)) return undefined;
  // ::ffff:0:0/96 carries an IPv4 address.
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) return b.slice(12).join('.');
  const groups = Array.from({ length: 8 }, (_, i) => (b[i * 2]! << 8) | b[i * 2 + 1]!);
  // The longest run of two or more zero groups becomes "::" (RFC 5952).
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8; i++) {
    let len = 0;
    while (i + len < 8 && groups[i + len] === 0) len++;
    if (len > bestLen) [best, bestLen] = [i, len];
  }
  const hex = groups.map((g) => g.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

export function isLocalAddress(raw: string | undefined | null): boolean | undefined {
  const ip = normalizeAddress(raw);
  if (!ip) return undefined;
  const [a, b] = addressBytes(ip)!;
  if (!ip.includes(':')) {
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b! >= 16 && b! <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  // ::1 loopback, fe80::/10 link-local, fc00::/7 unique local.
  return ip === '::1' || (a === 0xfe && (b! & 0xc0) === 0x80) || (a! & 0xfe) === 0xfc;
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
