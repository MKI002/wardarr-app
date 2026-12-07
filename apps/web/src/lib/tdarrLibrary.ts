// What a library's Tdarr statistics say, as facts a sentence can state. Every
// fact is `null` when Tdarr did not report what it needs: unknown stays
// unknown, and the page then says nothing or says it is not reported.

export interface Slice {
  name: string;
  count: number;
  other?: boolean;
}

export interface StatusSlice extends Slice {
  state: 'done' | 'notRequired' | 'queued' | 'held' | 'failed' | 'cancelled' | 'other';
}

export interface LibraryStats {
  transcodeStatus: StatusSlice[] | null;
  healthStatus: StatusSlice[] | null;
  videoCodecs: Slice[] | null;
  videoContainers: Slice[] | null;
  videoResolutions: Slice[] | null;
  audioCodecs: Slice[] | null;
  skipped: number;
  /** Missing in answers recorded before it existed: read it with `unknownLists`. */
  unknown?: string[];
}

export interface LibraryView {
  id: string;
  name: string;
  folder: string | null;
  files: number | null;
  transcodes: number | null;
  healthChecks: number | null;
  savedBytes: number | null;
  stats: LibraryStats | null;
  statsUnavailable: 'version' | 'unreported' | 'read' | null;
  /** Names of the fields Tdarr sent when no statistics could be read. Missing in older recorded answers. */
  statsFields?: string[];
}

/** The codecs that already are the modern, smaller choice. */
const MODERN = /^(hevc|h\.?265|av1)$/i;

const NAMES: Record<string, string> = {
  h264: 'H.264',
  avc: 'H.264',
  avc1: 'H.264',
  hevc: 'HEVC',
  h265: 'HEVC',
  av1: 'AV1',
  mpeg4: 'MPEG-4',
  mpeg2video: 'MPEG-2',
  mpeg1video: 'MPEG-1',
  vc1: 'VC-1',
  vp9: 'VP9',
  vp8: 'VP8',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
  dts: 'DTS',
  truehd: 'TrueHD',
  aac: 'AAC',
  flac: 'FLAC',
  opus: 'Opus',
  mp3: 'MP3',
  '4kuhd': '4K',
  mkv: 'MKV',
  mp4: 'MP4',
  avi: 'AVI',
  ts: 'TS',
  m2ts: 'M2TS',
  mov: 'MOV',
  webm: 'WebM',
};

/** A codec, container or resolution as people write it; unknown names stay as Tdarr wrote them. */
export function sliceLabel(name: string): string {
  return NAMES[name.toLowerCase()] ?? name;
}

const sum = (list: Array<{ count: number }>) => list.reduce((s, x) => s + x.count, 0);

/**
 * The largest slices as they are, the rest as one "other" slice, at most `max`
 * parts (the design guide folds more than six parts into one). Slices that
 * share a label (Tdarr's `h264` and `avc`) are added together.
 */
export function foldSlices(list: Slice[], max = 6): Slice[] {
  const merged = new Map<string, Slice>();
  for (const s of list) {
    const key = s.other ? '\u0000other' : sliceLabel(s.name);
    const have = merged.get(key);
    merged.set(key, have ? { ...have, count: have.count + s.count } : { ...s, name: sliceLabel(s.name) });
  }
  const sorted = [...merged.values()].sort(
    (a, b) => Number(a.other ?? false) - Number(b.other ?? false) || b.count - a.count,
  );
  const named = sorted.filter((s) => !s.other);
  const folded = sorted.filter((s) => s.other);
  if (named.length + (folded.length ? 1 : 0) <= max) return [...named, ...folded];
  const head = named.slice(0, max - 1);
  const rest = sum(named.slice(max - 1)) + sum(folded);
  return [...head, { name: 'other', count: rest, other: true }];
}

export interface LibraryFacts {
  /** The video codec mix: the largest codec, and how much is HEVC or AV1. */
  codec: {
    top: string;
    topShare: number;
    topModern: boolean;
    /** HEVC and AV1 together; a lower bound when `exact` is false. */
    modernShare: number;
    /** False when the mix has a folded "other" part that could hold more of them. */
    exact: boolean;
  } | null;
  /** Files waiting to be transcoded, known only when Tdarr sent the status. */
  waiting: number | null;
  /** Files on hold or pending, said apart from the waiting ones. */
  held: number | null;
  /** Transcodes that failed (cancelled ones are not failures). */
  transcodeFailed: number | null;
  /** Files that failed their health check. */
  healthFailed: number | null;
  /**
   * A rough size a full conversion could still save, with what it rests on. Tdarr's tally of a library is
   * lifetime and sticky (files deleted since stay in it), so the figure is only ever "around".
   */
  saving: { bytes: number; perJob: number; jobs: number } | null;
}

/** Fewer conversions than this say too little about what the next one saves. */
const MIN_JOBS_FOR_ESTIMATE = 10;

export function libraryFacts(lib: LibraryView): LibraryFacts {
  const s = lib.stats;
  let codec: LibraryFacts['codec'] = null;
  const mix = s?.videoCodecs ? foldSlices(s.videoCodecs, 99) : null;
  const total = mix ? sum(mix) : 0;
  if (mix && total > 0) {
    const named = mix.filter((x) => !x.other);
    const top = named[0];
    if (top) {
      const modern = sum(named.filter((x) => MODERN.test(x.name)));
      codec = {
        top: top.name,
        topShare: top.count / total,
        topModern: MODERN.test(top.name),
        modernShare: modern / total,
        exact: mix.length === named.length,
      };
    }
  }
  const status = (list: StatusSlice[] | null | undefined, state: StatusSlice['state']) =>
    list ? sum(list.filter((x) => x.state === state)) : null;
  const waiting = status(s?.transcodeStatus, 'queued');
  const held = status(s?.transcodeStatus, 'held');
  const healthFailed = status(s?.healthStatus, 'failed');
  const transcodeFailed = status(s?.transcodeStatus, 'failed');
  let saving: LibraryFacts['saving'] = null;
  if (
    waiting !== null &&
    waiting > 0 &&
    lib.savedBytes !== null &&
    lib.savedBytes > 0 &&
    lib.transcodes !== null &&
    lib.transcodes >= MIN_JOBS_FOR_ESTIMATE
  ) {
    const perJob = lib.savedBytes / lib.transcodes;
    saving = { bytes: Math.round(perJob * waiting), perJob, jobs: lib.transcodes };
  }
  return { codec, waiting, held, transcodeFailed, healthFailed, saving };
}

/**
 * A status as the card words it, one wording in both bars: "Succeeded", "Not required", "Waiting", "On hold",
 * "Failed". Tdarr's "Transcode" and "Health check" prefixes go (the bar's own title says which it is).
 */
export function statusLabel(name: string): string {
  const bare = name.replace(/^(transcode|health\s*check)\s+/i, '');
  const text = bare.charAt(0).toUpperCase() + bare.slice(1);
  return text
    .replace(/^error$/i, 'Failed')
    .replace(/^success$/i, 'Succeeded')
    .replace(/^queued$/i, 'Waiting')
    .replace(/^hold$/i, 'On hold')
    .replace(/error/i, 'failed')
    .replace(/success/i, 'succeeded');
}

/** A share as whole percent text; under one percent it says so instead of "0". */
export function percentText(share: number): string {
  if (share > 0 && share < 0.005) return '<1';
  return String(Math.round(share * 100));
}

/** The lists Wardarr did not know, tolerating answers recorded before this field existed. */
export const unknownLists = (stats: LibraryStats): string[] => stats.unknown ?? [];

/** The field names Tdarr sent, tolerating answers recorded before this field existed. */
export const sentFields = (lib: LibraryView): string[] => lib.statsFields ?? [];
