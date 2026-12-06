// Shared helpers for media server library statistics.
import type { LibraryStats } from '@wardarr/core';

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
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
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
  typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : typeof v === 'number' ? String(v) : undefined;

/** A small cache of what a server said about an item, so each one is read once. */
export class ItemCache<T> {
  private readonly map = new Map<string, T>();
  constructor(private readonly max = 500) {}
  get(key: string): T | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, value: T): void {
    this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
}
