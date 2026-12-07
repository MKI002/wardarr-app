// Shared helpers for media server library statistics.
import {
  AdapterError,
  isSessionId,
  RESOLUTION_RANK,
  type CatalogEntry,
  type LibraryStats,
  type LiveTvInfo,
} from '@wardarr/core';

export const MAX_LIBRARY_PAGES = 200;

export interface FileFacts {
  sizeBytes: number | null;
  resolution: string | undefined;
  codec: string | undefined;
}

const CODEC_NAMES: Record<string, string> = {
  avc: 'h264',
  h264: 'h264',
  x264: 'h264',
  hevc: 'hevc',
  h265: 'hevc',
  x265: 'hevc',
  av1: 'av1',
  vp9: 'vp9',
  mpeg2video: 'mpeg2',
  mpeg4: 'mpeg4',
  vc1: 'vc1',
};

export function normalizeCodec(codec: string | undefined): string | undefined {
  if (!codec) return undefined;
  const c = codec.toLowerCase();
  return CODEC_NAMES[c] ?? c;
}

/** Collects file facts into the counters of one library. */
export function accumulate(lib: LibraryStats, f: FileFacts): void {
  lib.files++;
  if (f.sizeBytes !== null) lib.sizeBytes = (lib.sizeBytes ?? 0) + f.sizeBytes;
  const r = f.resolution ?? 'unknown';
  lib.resolutions[r] = (lib.resolutions[r] ?? 0) + 1;
  const c = f.codec ?? 'unknown';
  lib.videoCodecs[c] = (lib.videoCodecs[c] ?? 0) + 1;
}

export function emptyLibrary(id: string, name: string, kind: LibraryStats['kind']): LibraryStats {
  return { id, name, kind, items: 0, files: 0, sizeBytes: null, resolutions: {}, videoCodecs: {} };
}

/** A lowercase codec or container name; blank becomes undefined. */
export const lower = (v: string | undefined | null): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : undefined;

/** A positive whole number, or undefined. */
export const count = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  // Nothing real is as big as 10^10 (a bit rate in kbit/s, a size in seconds): that is garbage, not data.
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 1e10 ? Math.round(n) : undefined;
};

/**
 * The dynamic range from what servers report about a video stream: a range
 * type ("DOVI", "HDR10Plus"), a transfer ("smpte2084", "arib-std-b67") or a
 * Dolby Vision flag. SDR and unknown are undefined.
 */
export function hdrOf(v: {
  rangeType?: string;
  transfer?: string;
  dolbyVision?: boolean;
}): 'hdr10' | 'hdr10+' | 'dv' | 'hlg' | undefined {
  const type = v.rangeType?.toLowerCase() ?? '';
  if (v.dolbyVision || type.startsWith('dovi') || type === 'dv') return 'dv';
  if (type.includes('hdr10plus') || type.includes('hdr10+')) return 'hdr10+';
  if (type === 'hlg' || v.transfer?.toLowerCase() === 'arib-std-b67') return 'hlg';
  if (type.startsWith('hdr') || v.transfer?.toLowerCase() === 'smpte2084') return 'hdr10';
  return undefined;
}

/** External ids are short tokens; anything else is ignored rather than stored. */
export const externalId = (v: unknown): string | undefined =>
  typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v)
    ? v
    : typeof v === 'number' && Number.isSafeInteger(v) && v > 0
      ? String(v)
      : undefined;

/** A small cache whose entries expire: a file replaced under the same item id is read again within the hour. */
export class ItemCache<T> {
  private readonly map = new Map<string, { value: T; until: number }>();
  constructor(
    private readonly max = 500,
    private readonly ttlMs = 3_600_000,
    private readonly now: () => number = Date.now,
  ) {}
  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    this.map.delete(key);
    if (hit.until <= this.now()) return undefined;
    this.map.set(key, hit);
    return hit.value;
  }
  /** `ttlMs` shorter than the default is for a failed read: not asked again on every poll, but soon. */
  set(key: string, value: T, ttlMs = this.ttlMs): void {
    this.map.delete(key);
    this.map.set(key, { value, until: this.now() + ttlMs });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
}

/** Runs `fn` for each distinct key with at most `limit` in flight. */
export async function eachDistinct(
  keys: Array<string | undefined>,
  limit: number,
  fn: (k: string) => Promise<void>,
) {
  const queue = [...new Set(keys.filter((k): k is string => !!k))];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let k = queue.shift(); k !== undefined; k = queue.shift()) await fn(k);
    }),
  );
}

/** A positive number with decimals (a speed in times real time), or undefined. */
export const ratio = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 1000
    ? Math.round(n * 100) / 100
    : undefined;
};

/**
 * A request path with a session id inside it. The id is the one the server
 * itself reported, but it is checked again and encoded, so nothing that came
 * from a browser can change where a request goes.
 */
export function sessionPath(prefix: string, id: string, tail: string): string {
  if (!isSessionId(id)) throw new AdapterError('badResponse', 'not a session id');
  return `${prefix}/Sessions/${encodeURIComponent(id)}/${tail}`;
}

/** A channel or programme name as the server gives it: trimmed, short, or nothing. */
export const nameOf = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : undefined;

/**
 * The tuners of a live TV setup from the counts its sources report. A source that does not say (a missing or
 * zero count: IPTV lists often have no limit, and an HDHomeRun may be left to ask the box) makes the sum a
 * floor; without any count the answer is "not said", never zero.
 */
export function tunersOf(counts: unknown[]): LiveTvInfo {
  const known = counts.map(count).filter((n): n is number => n !== undefined);
  const sum = known.reduce((s, n) => s + n, 0);
  return sum > 0
    ? { tuners: Math.min(sum, 1000), atLeast: known.length < counts.length }
    : { tuners: null, atLeast: false };
}

/** The first of these that does not throw: a session with odd details still shows, with fewer of them. */
export function firstThatWorks<T>(...attempts: Array<() => T>): T | undefined {
  for (const run of attempts) {
    try {
      return run();
    } catch {
      // Try the next, plainer one.
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ catalog

/** Titles go to the catalog in batches this big, so a 50 000 title library never sits in memory whole. */
export const CATALOG_BATCH = 500;

/** A date a server reports (ISO text, or Unix seconds) as ISO; the "unknown" dates servers fill in (1970) are dropped. */
export function isoDate(v: unknown): string | undefined {
  const ms = typeof v === 'number' ? v * 1000 : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && ms > Date.UTC(1990, 0, 1) && ms <= Date.now() + 86_400_000
    ? new Date(ms).toISOString()
    : undefined;
}

type Base = Pick<
  CatalogEntry,
  'key' | 'title' | 'year' | 'imdb' | 'tmdb' | 'tvdb' | 'library' | 'addedAt' | 'genres'
>;

/** A movie with all its versions: the best one counts as the film, the rest as what a second copy costs. */
export function movieEntry(base: Base, versions: FileFacts[]): CatalogEntry {
  const rank = (v: FileFacts) => RESOLUTION_RANK[v.resolution ?? ''] ?? 0;
  const best = [...versions].sort((a, b) => rank(b) - rank(a) || (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))[0];
  const known = versions.filter((v) => v.sizeBytes !== null);
  const total = known.reduce((sum, v) => sum + v.sizeBytes!, 0);
  return {
    ...base,
    kind: 'movie',
    files: versions.length,
    sizeBytes: known.length ? total : null,
    sizePartial: known.length > 0 && known.length < versions.length,
    extraBytes: known.length && best?.sizeBytes != null ? total - best.sizeBytes : known.length ? 0 : null,
    resolution: best?.resolution,
    videoCodec: best?.codec,
  };
}

/** What the episode files of one series add up to. */
export class ShowTally {
  episodes = 0;
  size = 0;
  sized = 0;
  readonly seasons = new Set<number>();
  private readonly res: Record<string, number> = {};
  private readonly codecs: Record<string, number> = {};
  add(f: FileFacts, season: number | undefined): void {
    this.episodes++;
    if (f.sizeBytes !== null) {
      this.size += f.sizeBytes;
      this.sized++;
    }
    if (season !== undefined) this.seasons.add(season);
    if (f.resolution) this.res[f.resolution] = (this.res[f.resolution] ?? 0) + 1;
    if (f.codec) this.codecs[f.codec] = (this.codecs[f.codec] ?? 0) + 1;
  }
  entry(base: Base): CatalogEntry {
    const most = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1])[0]?.[0];
    return {
      ...base,
      kind: 'show',
      files: this.episodes,
      episodes: this.episodes,
      seasons: this.seasons.size,
      sizeBytes: this.sized ? this.size : null,
      // Some episodes without a size: what is known is a floor.
      sizePartial: this.sized > 0 && this.sized < this.episodes,
      extraBytes: this.sized ? 0 : null,
      resolution: most(this.res),
      videoCodec: most(this.codecs),
    };
  }
}
