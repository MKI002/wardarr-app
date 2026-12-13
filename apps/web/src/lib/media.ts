// Types and helpers shared by Discover, Requests and Library.
import type { Tone } from '../components/ui';

/** `declined` and `failed` are the latest request's state while nothing of it is in the library. */
export type Availability =
  'unknown' | 'requested' | 'processing' | 'partial' | 'available' | 'declined' | 'failed';

/** Nothing of it is in the library or on its way: a new request can be made. */
export const isOpen = (a: Availability) => a === 'unknown' || a === 'declined' || a === 'failed';
export type RequestStatus = 'pending' | 'approved' | 'declined' | 'failed' | 'completed';

export interface DiscoverItem {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  title: string;
  year: number | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  rating: number | null;
  status: Availability;
  status4k: Availability;
}

export interface DiscoverPage {
  instanceId: string;
  page: number;
  totalPages: number;
  results: DiscoverItem[];
}

export interface DiscoverDetails extends DiscoverItem {
  seasons: Array<{
    seasonNumber: number;
    name: string;
    episodeCount: number;
    status: Availability;
    status4k: Availability;
  }>;
  tvdbId: number | null;
}

export interface RequestServer {
  id: number;
  name: string;
  type: 'radarr' | 'sonarr';
  is4k: boolean;
  isDefault: boolean;
  profiles?: Array<{ id: number; name: string }>;
  rootFolders?: string[];
  defaultProfileId?: number | null;
  defaultRootFolder?: string | null;
}

export interface RequestOptions {
  instanceId: string;
  linked: boolean;
  link: { externalId: number | null; externalName: string | null; source: 'manual' | 'auto' | 'none' };
  servers: RequestServer[];
}

export interface MediaRequest {
  id: number;
  status: RequestStatus;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  title: string | null;
  posterPath: string | null;
  is4k: boolean;
  seasons: number[];
  createdAt: string;
  updatedAt: string | null;
  requestedBy: { id: number; name: string };
  serverId: number | null;
  profileId: number | null;
  rootFolder: string | null;
  mediaStatus: Availability;
}

let demoPosters: Record<string, string> | null = null;

/** The public demo serves its own posters instead of the image proxy (see src/demo). */
export function setDemoPosters(posters: Record<string, string>): void {
  demoPosters = posters;
}

const TVDB_PATH = /^banners\/(?:[A-Za-z0-9_-]{1,64}\/){1,6}[A-Za-z0-9_-]{1,96}\.(?:jpg|jpeg|png|webp)$/;

/**
 * Poster URL through Wardarr's own proxy, so TMDB and TheTVDB never see the
 * viewer. `path` is a TMDB path (`/abc.jpg`) or TheTVDB artwork (`tvdb:/banners/…`),
 * which has a single size.
 */
export function posterUrl(path: string | null, size: 'w185' | 'w342' | 'w500' = 'w342'): string | null {
  if (path?.startsWith('tvdb:')) {
    const tvdb = path.slice('tvdb:/'.length);
    if (demoPosters) return demoPosters[(tvdb.split('/').pop() ?? '').replace(/\.\w+$/, '')] ?? null;
    return path.startsWith('tvdb:/') && TVDB_PATH.test(tvdb) ? `/api/images/tvdb/${tvdb}` : null;
  }
  const file = path?.replace(/^\//, '');
  if (demoPosters) return (file && demoPosters[file.replace(/\.\w+$/, '')]) || null;
  return file && /^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(file)
    ? `/api/images/tmdb/${size}/${file}`
    : null;
}

/**
 * A stream's cover, served by Wardarr from the media server. The demo has no
 * server behind it and shows its own posters, named by the item.
 */
export function streamArtUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (demoPosters) {
    const ref = new URL(url, 'http://demo.invalid').searchParams.get('ref') ?? '';
    return demoPosters[ref.split('/')[0] ?? ''] ?? null;
  }
  return url.startsWith('/api/images/streams/') ? url : null;
}

/**
 * A catalog title's poster, served by Wardarr from the title's own media server (so no poster host sees who
 * looks, and no media server address or token reaches the browser). The demo has no server behind it and shows
 * the posters it has, found by the title's name.
 */
export function catalogPosterUrl(id: number, title: string): string | null {
  if (demoPosters) {
    const name = title
      .toLowerCase()
      .replace(/^(?:the|a) /, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    const key = Object.keys(demoPosters).find(
      (k) => k.startsWith('demo-') && name === k.slice('demo-'.length).replace(/-/g, ' '),
    );
    return key ? (demoPosters[key] ?? null) : null;
  }
  return Number.isSafeInteger(id) && id > 0 ? `/api/images/catalog/${id}` : null;
}

let demoAvatars: Record<number, string> | null = null;

/** The public demo draws its own invented profile pictures, by person id. */
export function setDemoAvatars(avatars: Record<number, string>): void {
  demoAvatars = avatars;
}

/**
 * A person's profile picture, served by Wardarr from the media server of one of their accounts (so the
 * server's address and token never reach the browser). Null when there is surely none: in the demo, a
 * person it has no picture for.
 */
export function avatarUrl(personId: number): string | null {
  if (demoAvatars) return demoAvatars[personId] ?? null;
  return Number.isSafeInteger(personId) && personId > 0 ? `/api/images/people/${personId}` : null;
}

export const AVAILABILITY_TONE: Record<Availability, Tone> = {
  unknown: 'neutral',
  // Requested waits for someone, like "Waiting for approval" on Requests.
  requested: 'warning',
  processing: 'info',
  partial: 'neutral',
  // In the library is the steady state, not news: no green (green is for a change worth noticing).
  available: 'neutral',
  // The same tones as these states on Requests.
  declined: 'neutral',
  failed: 'critical',
};

export const REQUEST_TONE: Record<RequestStatus, Tone> = {
  pending: 'warning',
  approved: 'info',
  declined: 'neutral',
  failed: 'critical',
  completed: 'neutral',
};
