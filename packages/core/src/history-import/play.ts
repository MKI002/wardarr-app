// What a play in an import file looks like, and how a row becomes one. Only what the row says is kept: a column
// that is empty or cannot be read stays null, and the play is then recorded as one that does not know it.
import type { HistoricPlay } from '../adapter/types.js';

/** The columns of Wardarr's import format. Anything else in a file is ignored. */
export const IMPORT_COLUMNS = [
  'started_at',
  'user',
  'title',
  'type',
  'show',
  'season',
  'episode',
  'year',
  'played_seconds',
  'duration_seconds',
  'device',
  'app',
  'library',
  'item_id',
  'delivery',
  'imdb',
  'tmdb',
  'tvdb',
  'mbid',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Two plays of one account and title that start this close are one play: a record's time is not the poll's. */
export const DUPLICATE_WINDOW_MS = 5 * 60_000;
/** Plays older than this are refused as a wrong date (a missing date reads as 1970). */
export const OLDEST_PLAY = Date.UTC(1990, 0, 1);
/** A play can start a little in the future (a clock that is ahead), not a day. */
const FUTURE_SLACK_MS = 24 * 3_600_000;
/** No play is longer than this; a longer time is a mistake in the row. */
const MAX_PLAY_MS = 48 * 3_600_000;

export type SkipReason = 'noTime' | 'future' | 'tooOld' | 'noUser' | 'noTitle' | 'tooLong' | 'notJson';

/** Strips control characters and cuts to a length; null for nothing left. */
export function cleanText(v: string | undefined | null, max: number): string | null {
  if (!v) return null;
  let out = '';
  for (const ch of v) {
    const c = ch.codePointAt(0)!;
    out += c < 32 || c === 127 ? ' ' : ch;
    if (out.length >= max * 2) break;
  }
  const t = out.replace(/\s+/g, ' ').trim().slice(0, max);
  return t === '' ? null : t;
}

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d{1,9})?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;
/** Day, month, year with . / or - between, then an optional time (24 hour, or 12 hour with am/pm). */
const DMY =
  /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T,]+(\d{1,2})[:.](\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/;

/** How the dates of a file are written. `auto`: ISO 8601, or an epoch of nine to thirteen digits. */
export const DATE_FORMATS = ['auto', 'dayFirst', 'monthFirst', 'epochSeconds', 'epochMillis'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
/** The unit of the play time and length columns. */
export const TIME_UNITS = ['seconds', 'minutes', 'milliseconds'] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

/** How a file writes its times: the format, and the zone its wall-clock times are in (IANA name; UTC when not said). */
export interface ParseOptions {
  dateFormat?: DateFormat;
  timeZone?: string;
  unit?: TimeUnit;
}

const zones = new Map<string, Intl.DateTimeFormat | null>();
function zoneFormat(zone: string): Intl.DateTimeFormat | null {
  let f = zones.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      f = null;
    }
    if (zones.size > 50) zones.clear();
    zones.set(zone, f);
  }
  return f;
}

/** Whether a name is a time zone this runtime knows (`UTC`, `Europe/Berlin`). */
export const isTimeZone = (zone: string): boolean => zone.length <= 64 && zoneFormat(zone) !== null;

/** How far the zone is ahead of UTC at an instant, in ms. */
function zoneOffset(at: number, f: Intl.DateTimeFormat): number {
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(at)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return (
    Date.UTC(p.year!, p.month! - 1, p.day!, p.hour! % 24, p.minute!, p.second!) - Math.floor(at / 1000) * 1000
  );
}

/** A wall-clock time (given as if it were UTC) in a zone, as the instant it names. */
function inZone(wall: number, zone: string | undefined): number {
  const f = !zone || zone === 'UTC' ? null : zoneFormat(zone);
  if (!f) return wall;
  const first = wall - zoneOffset(wall, f);
  return wall - zoneOffset(first, f);
}

function fromParts(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  zone: string | undefined,
): number | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  // 31 February is not March 3rd.
  if (new Date(wall).getUTCDate() !== d) return null;
  return inZone(wall, zone);
}

/**
 * A time as milliseconds since 1970, in the format the file says it uses. ISO 8601 with a zone is exact; without
 * one (and for day-first and month-first dates) it is wall-clock time in `timeZone`, UTC when not said. null for
 * anything else. Positional and anchored, so it runs in linear time.
 */
export function parseTime(raw: string | undefined, opts: ParseOptions = {}): number | null {
  const v = raw?.trim();
  if (!v || v.length > 40) return null;
  const format = opts.dateFormat ?? 'auto';
  if (format === 'epochSeconds' || format === 'epochMillis') {
    if (!/^\d{1,14}(?:\.\d{1,9})?$/.test(v)) return null;
    return Math.floor(Number(v) * (format === 'epochSeconds' ? 1000 : 1));
  }
  if (/^\d{9,13}(?:\.\d{1,9})?$/.test(v)) {
    const whole = v.split('.')[0]!;
    const n = Number(v);
    // Seconds have 9 or 10 digits until 2286; milliseconds have 12 or 13.
    return whole.length <= 10 ? Math.floor(n * 1000) : whole.length >= 12 ? Math.floor(n) : null;
  }
  const m = ISO.exec(v);
  if (m) {
    const [y, mo, d, h = 0, mi = 0, s = 0] = [m[1], m[2], m[3], m[4], m[5], m[6]].map((x) => Number(x ?? 0));
    const zone = m[7];
    let at = fromParts(y!, mo!, d!, h, mi, s, zone ? 'UTC' : opts.timeZone);
    if (at === null) return null;
    const frac = /[.,](\d{1,9})/.exec(v.slice(10));
    if (frac) at += Math.floor(Number(`0.${frac[1]}`) * 1000);
    if (zone && zone !== 'Z') {
      const sign = zone[0] === '-' ? -1 : 1;
      const digits = zone.slice(1).replace(':', '');
      const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0);
      at -= sign * offset * 60_000;
    }
    return at;
  }
  if (format === 'dayFirst' || format === 'monthFirst') {
    const t = DMY.exec(v);
    if (!t) return null;
    const [a, b, y, h = 0, mi = 0, s = 0] = [t[1], t[2], t[3], t[4], t[5], t[6]].map((x) => Number(x ?? 0));
    const ampm = t[7]?.toLowerCase();
    let hour = h;
    if (ampm) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (ampm === 'pm' ? 12 : 0);
    }
    return format === 'dayFirst'
      ? fromParts(y!, b!, a!, hour, mi, s, opts.timeZone)
      : fromParts(y!, a!, b!, hour, mi, s, opts.timeZone);
  }
  return null;
}

const whole = (v: string | undefined, max: number): number | null => {
  if (!v || v.length > 12 || !/^\d+(?:[.,]\d+)?$/.test(v)) return null;
  const n = Math.floor(Number(v.replace(',', '.')));
  return n >= 0 && n <= max ? n : null;
};

/** A play time or length in ms, from a number in the unit of the file; null when it is not a number or longer than any play. */
const span = (v: string | undefined, unit: TimeUnit | undefined): number | null => {
  if (!v || v.length > 14 || !/^\d+(?:[.,]\d+)?$/.test(v)) return null;
  const factor = unit === 'minutes' ? 60_000 : unit === 'milliseconds' ? 1 : 1000;
  const ms = Math.floor(Number(v.replace(',', '.')) * factor);
  return ms >= 0 && ms <= MAX_PLAY_MS ? ms : null;
};

const TYPES: Record<string, HistoricPlay['mediaType']> = {
  movie: 'movie',
  film: 'movie',
  episode: 'episode',
  track: 'track',
  audio: 'track',
  song: 'track',
};

const DELIVERY: Record<string, NonNullable<HistoricPlay['delivery']>> = {
  directplay: 'directPlay',
  direct_play: 'directPlay',
  directstream: 'directStream',
  direct_stream: 'directStream',
  converted: 'converted',
  transcode: 'converted',
};

/** `S01E02 · Name`, as a live session of Jellyfin, Emby and Plex says it. */
export function episodeLabel(season: number | null, episode: number | null, name: string | null): string {
  const pad = (n: number | null) => String(n ?? 0).padStart(2, '0');
  return `S${pad(season)}E${pad(episode)} · ${name ?? ''}`;
}

const digits = (v: string | undefined, min: number, max: number) =>
  v && v.length >= min && v.length <= max && /^\d+$/.test(v) ? v : null;
const imdbOf = (v: string | undefined) => (v && v.length <= 12 && /^tt\d{5,10}$/.test(v) ? v : null);
const mbidOf = (v: string | undefined) =>
  v && v.length === 36 && /^[0-9a-fA-F-]+$/.test(v) && v[8] === '-' && v[13] === '-' ? v.toLowerCase() : null;

export type Parsed =
  { ok: true; play: HistoricPlay; ignored: ImportColumn[] } | { ok: false; reason: SkipReason };

/**
 * Turns the columns of one row into a play. A row needs a time, a user and a title; everything else is
 * optional, and a column that is there but cannot be read is left out (and named in `ignored`) rather than
 * guessed. `now` is the clock, so a play in the future can be refused.
 */
export function toPlay(
  row: Partial<Record<ImportColumn, string>>,
  now: number,
  opts: ParseOptions = {},
): Parsed {
  const at = parseTime(row.started_at, opts);
  if (at === null) return { ok: false, reason: 'noTime' };
  if (at < OLDEST_PLAY) return { ok: false, reason: 'tooOld' };
  if (at > now + FUTURE_SLACK_MS) return { ok: false, reason: 'future' };
  const user = cleanText(row.user, 100);
  if (!user) return { ok: false, reason: 'noUser' };
  const name = cleanText(row.title, 300);
  if (!name) return { ok: false, reason: 'noTitle' };

  const ignored: ImportColumn[] = [];
  const present = (c: ImportColumn, v: unknown) => {
    if (row[c] && v === null) ignored.push(c);
    return v;
  };
  const season = present('season', whole(row.season, 9999)) as number | null;
  const episode = present('episode', whole(row.episode, 99999)) as number | null;
  const show = cleanText(row.show, 300);
  const kind = row.type ? TYPES[row.type.toLowerCase()] : undefined;
  if (row.type && !kind && row.type.toLowerCase() !== 'other') ignored.push('type');
  // A row with a show and an episode number is an episode even when it does not say so.
  const mediaType = kind ?? (show && (season !== null || episode !== null) ? 'episode' : 'other');
  const episodic = mediaType === 'episode' && show !== null;
  const delivery = row.delivery ? (DELIVERY[row.delivery.toLowerCase()] ?? null) : null;
  present('delivery', delivery);
  const played = present('played_seconds', span(row.played_seconds, opts.unit)) as number | null;
  const duration = present('duration_seconds', span(row.duration_seconds, opts.unit)) as number | null;

  return {
    ok: true,
    ignored,
    play: {
      startedAt: new Date(at).toISOString(),
      user,
      // An episode is the show's title with the episode as its subtitle, as a live play is.
      title: episodic ? show : name,
      subtitle: episodic ? episodeLabel(season, episode, name) : null,
      mediaType,
      playedMs: played,
      durationMs: duration,
      device: cleanText(row.device, 100),
      app: cleanText(row.app, 100),
      library: cleanText(row.library, 100),
      itemKey: cleanText(row.item_id, 100),
      delivery,
      season,
      episode,
      year: present('year', whole(row.year, 2200)) as number | null,
      imdb: present('imdb', imdbOf(row.imdb)) as string | null,
      tmdb: present('tmdb', digits(row.tmdb, 1, 10)) as string | null,
      tvdb: present('tvdb', digits(row.tvdb, 1, 10)) as string | null,
      mbid: present('mbid', mbidOf(row.mbid)) as string | null,
    },
  };
}

/** The month of an ISO time, `2024-03`: what the preview and the coverage chart group by. */
export const playMonth = (iso: string): string => iso.slice(0, 7);
