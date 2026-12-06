import { formatBytes as formatBytesIn } from '@wardarr/i18n';
import i18next from 'i18next';

/** Bytes in binary steps, with the page language's decimal separator (1.2 TB, 1,2 TB). */
export function formatBytes(
  bytes: number | null | undefined,
  lang: string = i18next.language || 'en',
): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '–';
  return formatBytesIn(bytes, lang);
}

/** A bit rate in kbit/s as Mbit/s with the page language's separator (2.8 / 2,8 Mbit/s); kbit/s below one Mbit/s. */
export function formatBitrate(kbps: number, lang: string = i18next.language || 'en'): string {
  if (kbps < 1000) return `${Math.round(kbps)}\u00a0kbit/s`;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(kbps / 1000)}\u00a0Mbit/s`;
}

export function formatSpeed(bps: number | null | undefined, lang?: string): string {
  return bps ? `${formatBytes(bps, lang)}/s` : '–';
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds < 0) return '–';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min`;
  return `${Math.max(1, Math.round(seconds))} s`;
}

const JUST_NOW: Record<string, string> = { en: 'just now', de: 'vor wenigen Sekunden' };

export function formatRelative(iso: string | null, locale: string): string {
  if (!iso) return '–';
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const abs = Math.abs(diff);
  // "now" reads oddly after "Last run"; a moment ago says it plainly.
  if (abs < 45 && diff <= 0) return JUST_NOW[locale.slice(0, 2)] ?? rtf.format(0, 'second');
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

/**
 * A time of day the way the language writes it: "9:00 PM" in English,
 * "21:00" in German. Every clock in the app uses this one format.
 */
export function formatClock(date: Date | number | string, lang: string, withWeekday = false): string {
  return new Intl.DateTimeFormat(lang, {
    ...(withWeekday ? { weekday: 'short' as const } : {}),
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(date));
}
