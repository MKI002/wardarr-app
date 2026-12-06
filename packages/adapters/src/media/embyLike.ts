// Jellyfin and Emby share the session API inherited from Emby.
import {
  AdapterError,
  isLocalAddress,
  type AdapterContext,
  type AdapterInstance,
  type LibraryStats,
  type StreamSession,
} from '@wardarr/core';
import { folder } from '../shared/topology.js';
import { ARTWORK_HEIGHT, imageOf, jsonOf } from '../shared/http.js';
import { MAX_LIBRARY_PAGES, accumulate, emptyLibrary, normalizeCodec } from './library.js';

const TICKS_PER_MS = 10_000;

interface SessionInfo {
  Id: string;
  UserName?: string;
  Client?: string;
  DeviceName?: string;
  /** The player's address as the server sees it. */
  RemoteEndPoint?: string;
  NowPlayingItem?: {
    Id?: string;
    Name?: string;
    ImageTags?: Record<string, string>;
    SeriesId?: string;
    SeriesPrimaryImageTag?: string;
    AlbumId?: string;
    AlbumPrimaryImageTag?: string;
    SeriesName?: string;
    Type?: string;
    RunTimeTicks?: number;
    IndexNumber?: number;
    ParentIndexNumber?: number;
    Width?: number;
    Height?: number;
  };
  PlayState?: { PositionTicks?: number; IsPaused?: boolean };
  TranscodingInfo?: { IsVideoDirect?: boolean; IsAudioDirect?: boolean } | null;
  PlayMethod?: string;
}

export function resolutionLabel(height: number | undefined): string | undefined {
  if (!height) return undefined;
  if (height >= 2000) return '4K';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  return 'SD';
}

const ART_PART = /^[A-Za-z0-9-]{1,64}$/;

/** `<item id>/<image tag>`; the tag changes with the image, so caches follow. */
function artworkRef(id: string | undefined, tag: string | undefined): string | undefined {
  return id && tag && ART_PART.test(id) && ART_PART.test(tag) ? `${id}/${tag}` : undefined;
}

/** The series poster for an episode, the album cover for a track, else the item's own. */
function embyArtwork(item: NonNullable<SessionInfo['NowPlayingItem']>): string | undefined {
  const own = artworkRef(item.Id, item.ImageTags?.Primary);
  if (item.Type === 'Episode') return artworkRef(item.SeriesId, item.SeriesPrimaryImageTag) ?? own;
  if (item.Type === 'Audio') return artworkRef(item.AlbumId, item.AlbumPrimaryImageTag) ?? own;
  return own;
}

/** Outside the home network, judged by the player's address. */
function remoteOf(address: string | undefined): { remote?: boolean } {
  const local = isLocalAddress(address);
  return local === undefined ? {} : { remote: !local };
}

export function mapSession(s: SessionInfo): StreamSession | null {
  const item = s.NowPlayingItem;
  if (!item) return null;
  const durationMs = item.RunTimeTicks ? item.RunTimeTicks / TICKS_PER_MS : null;
  const positionMs =
    s.PlayState?.PositionTicks !== undefined ? s.PlayState.PositionTicks / TICKS_PER_MS : null;
  const isEpisode = item.Type === 'Episode';
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, '0');
  return {
    id: s.Id,
    user: s.UserName ?? '',
    title: isEpisode && item.SeriesName ? item.SeriesName : (item.Name ?? ''),
    subtitle: isEpisode
      ? `S${pad(item.ParentIndexNumber)}E${pad(item.IndexNumber)} · ${item.Name ?? ''}`
      : undefined,
    mediaType:
      item.Type === 'Movie' ? 'movie' : isEpisode ? 'episode' : item.Type === 'Audio' ? 'track' : 'other',
    state: s.PlayState?.IsPaused ? 'paused' : 'playing',
    progress: durationMs && positionMs !== null ? Math.min(1, positionMs / durationMs) : 0,
    durationMs,
    positionMs,
    transcoding:
      s.PlayMethod === 'Transcode' || (!!s.TranscodingInfo && s.TranscodingInfo.IsVideoDirect === false),
    ...remoteOf(s.RemoteEndPoint),
    device: s.DeviceName,
    client: s.Client,
    resolution: resolutionLabel(item.Height),
    artwork: embyArtwork(item),
  };
}

interface VirtualFolder {
  Name?: string;
  CollectionType?: string;
  ItemId?: string;
  Locations?: string[];
}

interface LibraryItem {
  MediaSources?: Array<{
    Size?: number;
    MediaStreams?: Array<{ Type?: string; Height?: number; Codec?: string }>;
  }>;
}

const PAGE = 500;

function libraryKind(type: string | undefined): LibraryStats['kind'] {
  if (type === 'movies') return 'movie';
  if (type === 'tvshows') return 'show';
  if (type === 'music') return 'music';
  return 'other';
}

export function createEmbyLike(
  ctx: AdapterContext<{ apiKey: string }>,
  opts: {
    prefix: string;
    headers: Record<string, string>;
    productCheck: (info: Record<string, unknown>) => boolean;
  },
): AdapterInstance {
  const get = async <T>(path: string, query?: Record<string, string | number>) =>
    jsonOf<T>(await ctx.http.request({ path: `${opts.prefix}${path}`, query, headers: opts.headers }));

  return {
    async testConnection() {
      const info = await get<Record<string, unknown>>('/System/Info');
      if (typeof info.Version !== 'string' || !opts.productCheck(info))
        throw new AdapterError('badResponse', 'unexpected server');
      return {
        version: info.Version,
        product: typeof info.ProductName === 'string' ? info.ProductName : undefined,
      };
    },
    async topology() {
      const folders = await get<VirtualFolder[]>('/Library/VirtualFolders');
      return {
        links: [],
        folders: folders.flatMap((f) =>
          (f.Locations ?? []).map((path) =>
            folder(path, 'library', {}, { name: f.Name, kind: libraryKind(f.CollectionType) }),
          ),
        ),
      };
    },
    async sessions() {
      const list = await get<SessionInfo[]>('/Sessions', { ActiveWithinSeconds: 960 });
      return list.map(mapSession).filter((s): s is StreamSession => s !== null);
    },
    async artwork(ref) {
      const [id, tag, ...rest] = ref.split('/');
      if (!id || !tag || rest.length || !ART_PART.test(id) || !ART_PART.test(tag))
        throw new AdapterError('notFound', 'unknown artwork');
      const res = await ctx.http.request({
        path: `${opts.prefix}/Items/${id}/Images/Primary`,
        query: { tag, maxHeight: ARTWORK_HEIGHT, quality: 90 },
        headers: { ...opts.headers, accept: 'image/jpeg,image/png,image/webp' },
      });
      return imageOf(res);
    },
    async libraries() {
      const folders = await get<VirtualFolder[]>('/Library/VirtualFolders');
      const out: LibraryStats[] = [];
      for (const f of folders) {
        if (!f.ItemId) continue;
        const lib = emptyLibrary(f.ItemId, f.Name ?? '', libraryKind(f.CollectionType));
        const fileType = lib.kind === 'movie' ? 'Movie' : lib.kind === 'show' ? 'Episode' : null;
        const titleType = lib.kind === 'show' ? 'Series' : lib.kind === 'music' ? 'MusicAlbum' : fileType;
        if (titleType) {
          const count = await get<{ TotalRecordCount?: number }>('/Items', {
            ParentId: f.ItemId,
            Recursive: 'true',
            IncludeItemTypes: titleType,
            Limit: 0,
          });
          lib.items = count.TotalRecordCount ?? 0;
        }
        if (fileType) {
          for (let page = 0; page < MAX_LIBRARY_PAGES; page++) {
            const res = await get<{ Items?: LibraryItem[]; TotalRecordCount?: number }>('/Items', {
              ParentId: f.ItemId,
              Recursive: 'true',
              IncludeItemTypes: fileType,
              Fields: 'MediaSources',
              EnableImages: 'false',
              EnableUserData: 'false',
              StartIndex: page * PAGE,
              Limit: PAGE,
            });
            for (const item of res.Items ?? []) {
              const src = item.MediaSources?.[0];
              const video = src?.MediaStreams?.find((m) => m.Type === 'Video');
              accumulate(lib, {
                sizeBytes: typeof src?.Size === 'number' ? src.Size : null,
                resolution: resolutionLabel(video?.Height),
                codec: normalizeCodec(video?.Codec),
              });
            }
            if ((res.Items ?? []).length < PAGE || (page + 1) * PAGE >= (res.TotalRecordCount ?? 0)) break;
          }
        }
        out.push(lib);
      }
      return out;
    },
    webUrl(target) {
      return `${ctx.baseUrl}${target?.kind === 'settings' || target?.kind === 'system' ? '/web/#/dashboard' : '/web/'}`;
    },
  };
}
