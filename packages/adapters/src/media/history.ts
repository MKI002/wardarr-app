// A media server's own record of past plays, read page by page. Only what the record says is filled in.
import { cleanText, episodeLabel, type HistoricPlay } from '@wardarr/core';
import { count, externalId } from './library.js';

/** A play with nothing known but who, what and when. */
export function historicPlay(
  p: Pick<HistoricPlay, 'startedAt' | 'user' | 'title'> & Partial<HistoricPlay>,
): HistoricPlay {
  return {
    subtitle: null,
    mediaType: 'other',
    playedMs: null,
    durationMs: null,
    device: null,
    app: null,
    library: null,
    itemKey: null,
    delivery: null,
    season: null,
    episode: null,
    year: null,
    imdb: null,
    tmdb: null,
    tvdb: null,
    mbid: null,
    ...p,
  };
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? cleanText(v, max) : null);

interface PlexHistoryRow {
  ratingKey?: string | number;
  title?: string;
  grandparentTitle?: string;
  type?: string;
  viewedAt?: number | string;
  accountID?: number | string;
  deviceID?: number | string;
  librarySectionID?: number | string;
  parentIndex?: number;
  index?: number;
}

/**
 * One row of the server's history. The record has no play time, no bit rate and no address: those stay null.
 * Names of accounts, devices and libraries come from the lookups the caller has read; one that is not there
 * is named by its number, so the play is kept and can be mapped in the preview.
 */
export function mapPlexHistory(
  r: PlexHistoryRow,
  names: { accounts: Map<string, string>; devices: Map<string, string>; libraries: Map<string, string> },
): HistoricPlay | null {
  const viewed = Number(r.viewedAt);
  if (!Number.isFinite(viewed) || viewed <= 0) return null;
  const isEpisode = r.type === 'episode';
  const name = text(r.title, 300);
  const show = text(r.grandparentTitle, 300);
  if (!name && !show) return null;
  const account = r.accountID === undefined ? '' : String(r.accountID);
  const season = isEpisode ? (count(r.parentIndex) ?? null) : null;
  const episode = isEpisode ? (count(r.index) ?? null) : null;
  return historicPlay({
    startedAt: new Date(viewed * 1000).toISOString(),
    user: names.accounts.get(account) ?? (account ? `Account ${account.slice(0, 20)}` : 'Unknown'),
    title: (isEpisode && show ? show : (name ?? show))!,
    subtitle: isEpisode && show ? episodeLabel(season, episode, name) : null,
    mediaType: r.type === 'movie' ? 'movie' : isEpisode ? 'episode' : r.type === 'track' ? 'track' : 'other',
    device: r.deviceID === undefined ? null : (names.devices.get(String(r.deviceID)) ?? null),
    library:
      r.librarySectionID === undefined ? null : (names.libraries.get(String(r.librarySectionID)) ?? null),
    itemKey: r.ratingKey === undefined ? null : (externalId(String(r.ratingKey)) ?? null),
    season,
    episode,
  });
}

/**
 * The record of a Jellyfin or Emby server's reporting add-on holds a name per play, not the series and episode
 * apart: an episode is "Show - s01e02 - Name". Split by position, never by pattern, so a title with dashes in it
 * is not cut wrongly: anything that does not fit stays whole as the title.
 */
export function splitEpisodeName(
  name: string,
): { show: string; season: number; episode: number; name: string } | null {
  const parts = name.split(' - ');
  if (parts.length < 3) return null;
  const tag = parts[1]!.toLowerCase();
  const e = tag.indexOf('e');
  if (tag[0] !== 's' || e < 2 || tag.length > 12) return null;
  const s = tag.slice(1, e);
  const n = tag.slice(e + 1);
  if (!/^\d{1,4}$/.test(s) || !/^\d{1,5}$/.test(n)) return null;
  return { show: parts[0]!, season: Number(s), episode: Number(n), name: parts.slice(2).join(' - ') };
}

/** The columns the reporting add-on is asked for, in this order. */
export const REPORT_COLUMNS = [
  'DateCreated',
  'UserId',
  'ItemId',
  'ItemType',
  'ItemName',
  'PlaybackMethod',
  'ClientName',
  'DeviceName',
  'PlayDuration',
] as const;

/** Ids come with and without dashes, in either case. */
export const userKey = (id: unknown): string => String(id).replaceAll('-', '').toLowerCase();

export function mapReportRow(row: unknown[], users: Map<string, string>): HistoricPlay | null {
  const [date, userId, itemId, type, rawName, method, client, device, duration] = row;
  const at = typeof date === 'string' ? Date.parse(`${date.replace(' ', 'T').replace(/Z$/, '')}Z`) : NaN;
  if (!Number.isFinite(at)) return null;
  const name = text(rawName, 400);
  if (!name) return null;
  const user = users.get(userKey(userId)) ?? null;
  const kind =
    type === 'Movie' ? 'movie' : type === 'Episode' ? 'episode' : type === 'Audio' ? 'track' : 'other';
  const ep = kind === 'episode' ? splitEpisodeName(name) : null;
  const how = typeof method === 'string' ? method.toLowerCase() : '';
  const secs = Number(duration);
  return historicPlay({
    startedAt: new Date(at).toISOString(),
    user: user ?? `User ${String(userId).slice(0, 8)}`,
    title: ep ? ep.show : name,
    subtitle: ep ? episodeLabel(ep.season, ep.episode, ep.name) : null,
    mediaType: kind,
    // The add-on records how long the play ran; zero is a play it did not time.
    playedMs: Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : null,
    app: text(client, 100),
    device: text(device, 100),
    itemKey: typeof itemId === 'string' ? (externalId(itemId) ?? null) : null,
    delivery: how.startsWith('directplay')
      ? 'directPlay'
      : how.startsWith('directstream')
        ? 'directStream'
        : how.startsWith('transcode')
          ? 'converted'
          : null,
    season: ep?.season ?? null,
    episode: ep?.episode ?? null,
  });
}
