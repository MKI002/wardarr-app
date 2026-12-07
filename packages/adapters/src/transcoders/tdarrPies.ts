// Reads the "pies" Tdarr keeps per library: how its files split by transcode
// status, health check status, video codec, container, resolution and audio
// codec. Tdarr does not document this response. The shape Tdarr 2.2x and 2.7x
// return, observed from public sample data, is nested objects in `pieStats`
// (`status.transcode`, `video.codecs`, ...); that is read first. Other layouts
// (titled pies, a list of pies) are read as a fallback, found by title or by
// what the slices are called, because the shape may differ in other versions.
// Anything Wardarr cannot place is skipped and counted, never guessed. Missing
// stays missing (`null`), never a zero.
import type { TranscodeLibraryStats, TranscodeSlice, TranscodeStatusSlice } from '@wardarr/core';

/** Slices kept per statistic; the rest is folded into one "other" slice. */
const MAX_SLICES = 12;
/** Pies and slices looked at per response: a bound for odd or hostile input. */
const MAX_PIES = 24;
const MAX_ENTRIES = 400;
const MAX_NAME = 40;

type Kind = keyof Omit<TranscodeLibraryStats, 'skipped' | 'unknown'>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const count = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

const NAME_KEYS = ['name', 'label', 'title', 'id', '_id', 'key', 'x'] as const;
const VALUE_KEYS = ['value', 'count', 'total', 'y', 'files'] as const;
const DATA_KEYS = ['data', 'values', 'items', 'entries', 'series', 'pie', 'slices'] as const;

function firstString(o: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return null;
}

/** One slice: `{ name, value }` or `[name, value]`. */
function slice(raw: unknown): { name: string; count: number } | null {
  let name: string | null = null;
  let value: number | null = null;
  if (Array.isArray(raw) && raw.length === 2) {
    name = typeof raw[0] === 'string' || typeof raw[0] === 'number' ? String(raw[0]).trim() : null;
    value = count(raw[1]);
  } else if (isRecord(raw)) {
    name = firstString(raw, NAME_KEYS);
    for (const k of VALUE_KEYS) {
      value = count(raw[k]);
      if (value !== null) break;
    }
  }
  return name && value !== null ? { name: name.slice(0, MAX_NAME), count: value } : null;
}

/** The slices of one pie, or null when it does not look like a list of slices. */
function slices(raw: unknown): Array<{ name: string; count: number }> | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ENTRIES) return null;
  const out = raw.map(slice);
  // A pie with unreadable slices is not trusted at all: half a pie would mislead.
  if (out.some((s) => s === null)) return null;
  const merged = new Map<string, number>();
  for (const s of out as Array<{ name: string; count: number }>) {
    merged.set(s.name, (merged.get(s.name) ?? 0) + s.count);
  }
  return [...merged].map(([name, c]) => ({ name, count: c }));
}

interface Candidate {
  title: string | null;
  slices: Array<{ name: string; count: number }>;
}

/** Splits a response's pies into titled candidates. Unreadable ones are counted. */
function candidates(raw: unknown): { found: Candidate[]; unreadable: number } {
  const found: Candidate[] = [];
  let unreadable = 0;
  const add = (title: string | null, data: unknown) => {
    // An empty pie is a statistic that is not there (a video library has no audio codecs): not skipped.
    if (Array.isArray(data) && data.length === 0) return;
    const s = slices(data);
    if (s) found.push({ title, slices: s });
    else unreadable++;
  };
  const one = (item: unknown, key: string | null) => {
    if (Array.isArray(item)) {
      // `[title, [slices]]` or an untitled list of slices.
      if (item.length === 2 && typeof item[0] === 'string' && Array.isArray(item[1])) add(item[0], item[1]);
      else add(key, item);
    } else if (isRecord(item)) {
      const dataKey = DATA_KEYS.find((k) => Array.isArray(item[k]));
      if (dataKey) add(firstString(item, NAME_KEYS) ?? key, item[dataKey]);
      else unreadable++;
    } else unreadable++;
  };
  if (Array.isArray(raw)) {
    // A list of pies, or (the old statistics rows) a list holding one library's pies after its totals.
    for (const item of raw.slice(0, MAX_PIES)) one(item, null);
  } else if (isRecord(raw)) {
    for (const [key, item] of Object.entries(raw).slice(0, MAX_PIES)) one(item, key);
  }
  return { found, unreadable };
}

const TITLE: Array<[RegExp, Kind]> = [
  [/health/i, 'healthStatus'],
  [/audio/i, 'audioCodecs'],
  [/container/i, 'videoContainers'],
  [/resolution/i, 'videoResolutions'],
  [/codec/i, 'videoCodecs'],
  [/transcode|status/i, 'transcodeStatus'],
];

const VIDEO_CODECS =
  /^(h\.?26[45]|avc1?|hevc|av1|vp[89]|mpeg[124]?(video)?|mpeg-?4|vc-?1|wmv\d?|xvid|divx|theora|mjpeg|prores)$/i;
const AUDIO_CODECS = /^(aac|ac-?3|e-?ac-?3|dts(-hd)?|truehd|flac|opus|mp[23]|vorbis|pcm.*|wma.*|alac)$/i;
const CONTAINERS = /^(mkv|mp4|m4v|avi|mov|ts|m2ts|webm|wmv|flv|mpe?g|ogm|vob|iso)$/i;
const RESOLUTIONS = /^(\d{3,4}p|[48]k.*|sd|hd|dvd|480p|other)$/i;
const TRANSCODE_WORDS = /transcode|not required|queued|success|error|cancel/i;
const HEALTH_WORDS = /health|queued|success|error/i;

const majority = (names: string[], re: RegExp) => names.filter((n) => re.test(n)).length * 2 > names.length;

/** What an untitled pie is, judged by what its slices are called. */
function byContent(names: string[]): Kind | null {
  if (majority(names, VIDEO_CODECS)) return 'videoCodecs';
  if (majority(names, AUDIO_CODECS)) return 'audioCodecs';
  if (majority(names, CONTAINERS)) return 'videoContainers';
  if (majority(names, RESOLUTIONS)) return 'videoResolutions';
  // Status pies name results; telling a health check from a transcode takes a title.
  if (names.some((n) => /^transcode|not required/i.test(n)) && majority(names, TRANSCODE_WORDS))
    return 'transcodeStatus';
  if (names.some((n) => /health/i.test(n)) && majority(names, HEALTH_WORDS)) return 'healthStatus';
  return null;
}

function kindOf(c: Candidate): Kind | null {
  const names = c.slices.map((s) => s.name);
  if (c.title) {
    for (const [re, kind] of TITLE) if (re.test(c.title)) return kind;
  }
  return byContent(names);
}

/** Tdarr's wording of a status slice, as one of a few states. */
export function statusState(name: string): TranscodeStatusSlice['state'] {
  if (/not\s*required|skipped/i.test(name)) return 'notRequired';
  // Cancelled is a choice, not a failure.
  if (/cancel/i.test(name)) return 'cancelled';
  if (/queue|waiting|required/i.test(name)) return 'queued';
  if (/hold|pending/i.test(name)) return 'held';
  if (/error|fail|unhealthy/i.test(name)) return 'failed';
  if (/success|health(y)?\b|pass|\bok\b|complete|done/i.test(name) && !/unhealthy/i.test(name)) return 'done';
  return 'other';
}

/** Largest first, the tail folded into one "other" slice. */
function fold(list: Array<{ name: string; count: number }>): TranscodeSlice[] {
  const sorted = list.filter((s) => s.count > 0).sort((a, b) => b.count - a.count);
  if (sorted.length <= MAX_SLICES) return sorted;
  const head = sorted.slice(0, MAX_SLICES - 1);
  const rest = sorted.slice(MAX_SLICES - 1).reduce((sum, s) => sum + s.count, 0);
  return [...head, { name: 'other', count: rest, other: true }];
}

/**
 * Reads the pies out of one response (`pieStats.pies`, or the tail of an old
 * statistics row). Returns null when nothing usable was found, so the page
 * says "not reported" instead of drawing an empty chart.
 */
export function readPies(raw: unknown): TranscodeLibraryStats | null {
  const { found, unreadable } = candidates(raw);
  const stats: TranscodeLibraryStats = {
    transcodeStatus: null,
    healthStatus: null,
    videoCodecs: null,
    videoContainers: null,
    videoResolutions: null,
    audioCodecs: null,
    skipped: unreadable,
    unknown: [],
  };
  let placed = 0;
  for (const c of found) {
    const kind = kindOf(c);
    const total = c.slices.reduce((sum, s) => sum + s.count, 0);
    // A pie with nothing in it says nothing: unknown, not zero.
    if (!kind || stats[kind] !== null || total <= 0) {
      stats.skipped++;
      continue;
    }
    const folded = fold(c.slices);
    if (kind === 'transcodeStatus' || kind === 'healthStatus') {
      stats[kind] = folded.map((s) => ({ ...s, state: s.other ? 'other' : statusState(s.name) }));
    } else {
      stats[kind] = folded;
    }
    placed++;
  }
  return placed > 0 ? stats : null;
}

const NESTED: Array<[string, string, Kind]> = [
  ['status', 'transcode', 'transcodeStatus'],
  ['status', 'healthcheck', 'healthStatus'],
  ['video', 'codecs', 'videoCodecs'],
  ['video', 'containers', 'videoContainers'],
  ['video', 'resolutions', 'videoResolutions'],
  ['audio', 'codecs', 'audioCodecs'],
];

/** Lists Tdarr sends that Wardarr knows and leaves out on purpose, so they are not reported as unknown. */
const LEFT_OUT = new Set(['audio.containers', 'audio.resolutions']);
const MAX_UNKNOWN = 12;

/** A field of an object by name, ignoring case: the spelling of `healthcheck` is not verified against a live server. */
function field(o: Record<string, unknown>, name: string): unknown {
  const key = Object.keys(o).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : o[key];
}

/** The answer's nested form: `status`, `video` and `audio`, each holding lists of `{ name, value }`. */
function readNested(p: Record<string, unknown>): TranscodeLibraryStats | null {
  const groups = ['status', 'video', 'audio'].map((g) => [g, field(p, g)] as const);
  if (!groups.some(([, v]) => isRecord(v))) return null;
  const stats: TranscodeLibraryStats = {
    transcodeStatus: null,
    healthStatus: null,
    videoCodecs: null,
    videoContainers: null,
    videoResolutions: null,
    audioCodecs: null,
    skipped: 0,
    unknown: [],
  };
  let placed = 0;
  for (const [group, key, kind] of NESTED) {
    const g = field(p, group);
    const list = isRecord(g) ? field(g, key) : undefined;
    // An empty list is a statistic that is not there, not a zero and not an unknown one.
    if (!Array.isArray(list) || list.length === 0) continue;
    const read = slices(list);
    const total = read ? read.reduce((sum, x) => sum + x.count, 0) : 0;
    if (!read) {
      stats.skipped++;
      continue;
    }
    // Only zeros (a fresh library): nothing to say, and not an unknown statistic either.
    if (total <= 0) continue;
    const folded = fold(read);
    if (kind === 'transcodeStatus' || kind === 'healthStatus') {
      stats[kind] = folded.map((x) => ({ ...x, state: x.other ? 'other' : statusState(x.name) }));
    } else {
      stats[kind] = folded;
    }
    placed++;
  }
  // Lists with data under names Wardarr does not know: named, so a spelling that differs from the one
  // expected shows up instead of passing as "not reported".
  const known = new Set(NESTED.map(([g, k]) => `${g}.${k}`));
  for (const [group, g] of groups) {
    if (!isRecord(g)) continue;
    for (const [key, list] of Object.entries(g)) {
      const name = `${group}.${key.toLowerCase()}`;
      if (known.has(name) || LEFT_OUT.has(name)) continue;
      if (Array.isArray(list) && list.length > 0 && stats.unknown.length < MAX_UNKNOWN)
        stats.unknown.push(`${group}.${key.slice(0, 40)}`);
    }
  }
  return placed > 0 ? stats : null;
}

/**
 * The statistics of one `get-pies` answer (`pieStats`): the nested form first,
 * then the other layouts. Null when nothing could be read.
 */
export function readPieStats(p: unknown): TranscodeLibraryStats | null {
  if (!isRecord(p)) return null;
  const nested = readNested(p);
  if (nested) return nested;
  if (p.pies !== undefined) return readPies(p.pies);
  return readPies(Object.fromEntries(Object.entries(p).filter(([, v]) => Array.isArray(v))));
}

/** The names of the fields of an answer (names only, bounded), to say what arrived when none could be read. */
export function fieldNames(p: unknown): string[] {
  return isRecord(p)
    ? Object.keys(p)
        .slice(0, 20)
        .map((k) => k.slice(0, 40))
    : [];
}
