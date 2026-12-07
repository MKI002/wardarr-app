// What Wardarr keeps about plays, and the small pure steps of recording one.
import type { PlayMethod, StreamSession } from '../adapter/types.js';

export interface StreamSettings {
  /** Days a play is kept; 0 keeps every play. */
  historyKeepDays: number;
  /** Days the per-minute measurements are kept before only the hourly sums stay. */
  sampleKeepDays: number;
}

export const DEFAULT_STREAM_SETTINGS: StreamSettings = { historyKeepDays: 365, sampleKeepDays: 14 };

/** Wholesome values only: anything else falls back to the default, a number is pulled into range. */
export function normalizeStreamSettings(raw: unknown): StreamSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const whole = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  const days = whole(r.historyKeepDays, DEFAULT_STREAM_SETTINGS.historyKeepDays, 0, 3650);
  return {
    // Keeping a play for less than a month would empty every chart on the Library page.
    historyKeepDays: days === 0 ? 0 : Math.max(30, days),
    sampleKeepDays: whole(r.sampleKeepDays, DEFAULT_STREAM_SETTINGS.sampleKeepDays, 1, 90),
  };
}

/** Heaviest last: a play that starts direct and later converts counts as converted. */
const METHODS: PlayMethod[] = ['directPlay', 'directStream', 'audioTranscode', 'videoTranscode'];

export const methodCode = (m: PlayMethod | null | undefined): number | null => {
  const i = m ? METHODS.indexOf(m) : -1;
  return i < 0 ? null : i;
};
export const methodOf = (code: number | null | undefined): PlayMethod | null =>
  code === null || code === undefined ? null : (METHODS[code] ?? null);

export function heavierMethod(a: PlayMethod | null | undefined, b: PlayMethod | null | undefined) {
  const [x, y] = [methodCode(a), methodCode(b)];
  if (x === null) return b ?? null;
  if (y === null) return a ?? null;
  return METHODS[Math.max(x, y)]!;
}

/** 0 playing, 1 paused, 2 buffering: the higher one is the one worth keeping when a minute holds two. */
export const stateCode = (state: StreamSession['state']): number =>
  state === 'buffering' ? 2 : state === 'paused' ? 1 : 0;

/** Whole minutes and hours since 1970, from the server's own clock only. */
export const minuteOf = (ms: number): number => Math.floor(ms / 60_000);
export const hourOfMinute = (minute: number): number => Math.floor(minute / 60);

/**
 * The key that tells one device from another on a server: the server's own
 * device id; without one, the device and app name together, so two phones with
 * different names stay apart and a renamed app does not look like a new phone.
 */
export const deviceKeyOf = (s: Pick<StreamSession, 'deviceId' | 'device' | 'client'>): string | null => {
  if (s.deviceId) return `id:${s.deviceId}`;
  if (!s.device && !s.client) return null;
  return `name:${s.device ?? ''}|${s.client ?? ''}`.toLowerCase();
};

export * from './conversion.js';
export * from './devices.js';
