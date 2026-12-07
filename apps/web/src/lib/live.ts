// What the Now page reads from /api/streams/live, and the small pure steps of
// turning a play's minutes into the moments worth marking and a finding.
import type { ConvertReason, PlayMethod } from '@wardarr/core';

/** One minute of a play: [minute since 1970, kbit/s or null, state 0 playing / 1 paused / 2 buffering, method code or null]. */
export type RawSample = [number, number | null, number, number | null];

export interface LiveSession {
  /** `<server>:<session>`, stable while the stream runs. */
  key: string;
  instanceId: string;
  instanceName: string;
  adapter: string;
  id: string;
  user: string;
  title: string;
  subtitle?: string;
  mediaType: 'movie' | 'episode' | 'track' | 'live' | 'other';
  state: 'playing' | 'paused' | 'buffering';
  progress: number;
  durationMs: number | null;
  positionMs: number | null;
  transcoding: boolean;
  remote?: boolean;
  device?: string;
  client?: string;
  platform?: string;
  appVersion?: string;
  resolution?: string;
  artwork: string | null;
  /** As the play keeps it; null when the server did not say or none is kept. */
  address: string | null;
  startedAt: string | null;
  timeline: RawSample[];
  reportsBuffering: boolean;
  library?: string;
  playMethod?: PlayMethod;
  sourceKbps?: number;
  targetKbps?: number;
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  videoCodecOut?: string;
  audioCodecOut?: string;
  subtitles?: 'none' | 'embedded' | 'external' | 'burned';
  hdr?: 'hdr10' | 'hdr10+' | 'dv' | 'hlg';
  tonemapped?: boolean;
  reasons?: ConvertReason[];
  hardware?: boolean;
  speed?: number;
  /** false: the player ignores commands from the server. */
  controllable?: boolean;
}

export interface LiveServer {
  id: string;
  name: string;
  adapter: string;
  status: string;
  streams: number;
  kbps: number | null;
  kbpsFrom: number;
  canMessage: boolean;
  canEnd: boolean;
}

export interface LiveAction {
  id: number;
  at: string;
  actor: string;
  instanceName: string;
  action: 'message' | 'end';
  viewer: string;
  title: string;
  text: string | null;
  result: 'sent' | 'failed';
  error: string | null;
  /** The reason was shown on the player, but the stream was not stopped. */
  partial?: boolean;
}

export interface LiveData {
  servers: LiveServer[];
  sessions: LiveSession[];
  actions: LiveAction[];
}

const CODECS: Record<string, string> = {
  h264: 'H.264',
  hevc: 'HEVC',
  av1: 'AV1',
  vp9: 'VP9',
  mpeg2: 'MPEG-2',
  mpeg4: 'MPEG-4',
  vc1: 'VC-1',
  aac: 'AAC',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
  dts: 'DTS',
  truehd: 'TrueHD',
  mp3: 'MP3',
  opus: 'Opus',
  flac: 'FLAC',
  vorbis: 'Vorbis',
};

/** A codec as people write it ("hevc" is HEVC, "eac3" is E-AC-3); an unknown one in capitals. */
export const codecName = (codec: string | undefined): string | undefined =>
  codec ? (CODECS[codec.toLowerCase()] ?? codec.toUpperCase()) : undefined;

/** The codes of `methodCode` in @wardarr/core: heaviest last. */
export const METHODS: PlayMethod[] = ['directPlay', 'directStream', 'audioTranscode', 'videoTranscode'];
export const methodAt = (code: number | null): PlayMethod | null =>
  code === null ? null : (METHODS[code] ?? null);

export interface Sample {
  minute: number;
  kbps: number | null;
  /** 0 playing, 1 paused, 2 buffering. */
  state: 0 | 1 | 2;
  method: PlayMethod | null;
}

export const samplesOf = (raw: RawSample[]): Sample[] =>
  raw.map(([minute, kbps, state, method]) => ({
    minute,
    kbps,
    state: state === 2 ? 2 : state === 1 ? 1 : 0,
    method: methodAt(method),
  }));

export interface Mark {
  minute: number;
  kind: 'switch' | 'buffering' | 'paused';
  /** For a switch: the way it was delivered before and after. */
  from?: PlayMethod;
  to?: PlayMethod;
}

/**
 * The moments worth a marker, in order: where the delivery changed between two
 * minutes that both said how, where a run of buffering began, where a pause
 * began. A minute that says nothing about its method never makes a switch.
 */
export function marksOf(samples: Sample[]): Mark[] {
  const marks: Mark[] = [];
  let method: PlayMethod | null = null;
  let prev: Sample | null = null;
  for (const s of samples) {
    if (s.method) {
      if (method && s.method !== method)
        marks.push({ minute: s.minute, kind: 'switch', from: method, to: s.method });
      method = s.method;
    }
    if (s.state !== 0 && (!prev || prev.state !== s.state || s.minute - prev.minute > 1))
      marks.push({ minute: s.minute, kind: s.state === 2 ? 'buffering' : 'paused' });
    prev = s;
  }
  return marks;
}

export interface TimelineFacts {
  minutes: number;
  bufferingMinutes: number;
  firstBuffering: number | null;
  pausedMinutes: number;
  switches: Mark[];
  /** The way it was delivered in the last minute that said. */
  lastMethod: PlayMethod | null;
  /** Whether any minute said a bit rate. */
  hasRate: boolean;
  /** Typical rate: the median of the minutes that said one while playing. */
  typicalKbps: number | null;
}

export function factsOf(samples: Sample[]): TimelineFacts {
  const rates = samples
    .filter((s) => s.state !== 1 && s.kbps !== null && s.kbps > 0)
    .map((s) => s.kbps as number)
    .sort((a, b) => a - b);
  const buffering = samples.filter((s) => s.state === 2);
  return {
    minutes: samples.length,
    bufferingMinutes: buffering.length,
    firstBuffering: buffering[0]?.minute ?? null,
    pausedMinutes: samples.filter((s) => s.state === 1).length,
    switches: marksOf(samples).filter((m) => m.kind === 'switch'),
    lastMethod: [...samples].reverse().find((s) => s.method)?.method ?? null,
    hasRate: rates.length > 0,
    typicalKbps: rates.length ? rates[Math.floor(rates.length / 2)]! : null,
  };
}

/** Servers whose reasons for a conversion are only a part of the truth (Plex tells just the subtitle). */
const PARTIAL_REASONS = new Set(['plex']);
export const sayReasonsPartly = (adapter: string) => PARTIAL_REASONS.has(adapter);

/** Whether a stream is converted: the server says it, or says how it plays. */
export const isConverted = (s: Pick<LiveSession, 'transcoding' | 'playMethod'>) =>
  s.transcoding || s.playMethod === 'videoTranscode' || s.playMethod === 'audioTranscode';

/** How it reaches the player, only if the server said it. */
export const reportedMethod = (s: Pick<LiveSession, 'transcoding' | 'playMethod'>): PlayMethod | null =>
  s.playMethod ?? (s.transcoding ? 'videoTranscode' : null);

/** The conversion runs slower than the player plays: it will run dry. Only where the server reports a speed. */
export const isSlow = (s: Pick<LiveSession, 'transcoding' | 'playMethod' | 'speed'>) =>
  isConverted(s) && s.speed !== undefined && s.speed < 1;

/** The ones somebody is waiting on come first, then conversions, then the rest in the order the servers gave. */
export function byTrouble(sessions: LiveSession[]): LiveSession[] {
  const rank = (s: LiveSession) => (s.state === 'buffering' ? 0 : isSlow(s) ? 1 : isConverted(s) ? 2 : 3);
  return sessions
    .map((s, i) => [s, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([s]) => s);
}

export interface Summary {
  total: number;
  /** Converted, direct (the server said so) and not said. They add up to `total`. */
  converted: number;
  direct: number;
  unknown: number;
  /** Viewers waiting on a stall, and conversions slower than real time. */
  waiting: LiveSession[];
  slow: LiveSession[];
  paused: number;
  /** Converted streams whose server did not give (all) the reasons. */
  unexplained: number;
  /** Reasons given by servers that list all of them, the most common first. */
  reasons: ConvertReason[];
  /** Sum of what streams send; null when none says. */
  kbps: number | null;
}

export function summarize(sessions: LiveSession[]): Summary {
  const converted = sessions.filter(isConverted);
  const counts = new Map<ConvertReason, number>();
  for (const s of converted)
    if (!sayReasonsPartly(s.adapter))
      for (const r of s.reasons ?? []) counts.set(r, (counts.get(r) ?? 0) + 1);
  const sending = sessions.filter((s) => s.state !== 'paused' && s.targetKbps !== undefined);
  return {
    total: sessions.length,
    converted: converted.length,
    direct: sessions.filter((s) => !isConverted(s) && reportedMethod(s) !== null).length,
    unknown: sessions.filter((s) => reportedMethod(s) === null).length,
    waiting: sessions.filter((s) => s.state === 'buffering'),
    slow: sessions.filter(isSlow),
    paused: sessions.filter((s) => s.state === 'paused').length,
    unexplained: converted.filter((s) => sayReasonsPartly(s.adapter) || !s.reasons?.length).length,
    reasons: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([r]) => r),
    kbps: sending.length ? sending.reduce((n, s) => n + (s.targetKbps ?? 0), 0) : null,
  };
}
