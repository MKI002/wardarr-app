// Jellyfin and Emby share the session API inherited from Emby.
import {
  AdapterError,
  ControlStepError,
  cleanGenres,
  cleanMessage,
  convertReasonsOf,
  isLocalAddress,
  normalizeAddress,
  type AdapterContext,
  type PlayMethod,
  type SessionItem,
  type SubtitleMode,
  type AdapterInstance,
  type CatalogEntry,
  type LibraryStats,
  type StreamSession,
} from '@wardarr/core';
import { folder } from '../shared/topology.js';
import { REPORT_COLUMNS, mapReportRow, userKey } from './history.js';
import { ARTWORK_HEIGHT, ensureOk, imageOf, jsonOf } from '../shared/http.js';
import {
  CATALOG_BATCH,
  ItemCache,
  MAX_LIBRARY_PAGES,
  ShowTally,
  accumulate,
  count,
  isoDate,
  movieEntry,
  type FileFacts,
  eachDistinct,
  firstThatWorks,
  emptyLibrary,
  externalId,
  hdrOf,
  lower,
  nameOf,
  normalizeCodec,
  sessionPath,
  tunersOf,
} from './library.js';

const TICKS_PER_MS = 10_000;

interface MediaStream {
  Type?: string;
  Index?: number;
  Codec?: string;
  Channels?: number;
  BitRate?: number;
  IsExternal?: boolean;
  VideoRange?: string;
  VideoRangeType?: string;
}

interface SessionInfo {
  Id: string;
  UserName?: string;
  Client?: string;
  DeviceName?: string;
  DeviceId?: string;
  ApplicationVersion?: string;
  /** The player takes remote commands (messages, stop). Some TV clients do not and ignore them. */
  SupportsRemoteControl?: boolean;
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
    ProductionYear?: number;
    SeasonName?: string;
    Album?: string;
    AlbumArtist?: string;
    Container?: string;
    ProviderIds?: Record<string, string>;
    MediaStreams?: MediaStream[];
    /** Live TV: a channel plays as itself; a programme names the channel it is on. */
    ChannelName?: string;
    CurrentProgram?: { Name?: string };
  };
  PlayState?: {
    PositionTicks?: number;
    IsPaused?: boolean;
    PlayMethod?: string;
    SubtitleStreamIndex?: number;
  };
  TranscodingInfo?: {
    IsVideoDirect?: boolean;
    IsAudioDirect?: boolean;
    /** Bits per second sent to the player. */
    Bitrate?: number;
    VideoCodec?: string;
    AudioCodec?: string;
    TranscodeReasons?: string[] | string;
    /** "vaapi", "nvenc" and so on; "none" or empty for the processor. */
    HardwareAccelerationType?: string;
    /** Emby says it per encoder. */
    VideoEncoderIsHardware?: boolean;
  } | null;
  /** Older Emby versions report the play method here instead of in PlayState. */
  PlayMethod?: string;
  /** Platform of the player, where the server knows it (Emby). */
  AppPlatform?: string;
}

export function resolutionLabel(height: number | undefined): string | undefined {
  if (!height) return undefined;
  if (height >= 2000) return '4K';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  return 'SD';
}

const ART_PART = /^[A-Za-z0-9-]{1,64}$/;
/** Profile pictures are drawn at most 64 px wide, twice that for sharp screens. */
const AVATAR_HEIGHT = 128;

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

/** A channel plays as itself, a programme (a recording in progress is not live) as part of its channel. */
const LIVE_CHANNEL = new Set(['TvChannel', 'LiveTvChannel']);
const LIVE_PROGRAMME = new Set(['Program', 'LiveTvProgram']);

/** The channel and programme of a live TV stream, where the server names them. Null for anything else. */
function liveOf(
  item: NonNullable<SessionInfo['NowPlayingItem']>,
): { channel: string | undefined; programme: string | undefined } | null {
  const type = item.Type ?? '';
  if (LIVE_CHANNEL.has(type))
    return { channel: nameOf(item.Name), programme: nameOf(item.CurrentProgram?.Name) };
  if (LIVE_PROGRAMME.has(type)) return { channel: nameOf(item.ChannelName), programme: nameOf(item.Name) };
  return null;
}

export function mapSession(s: SessionInfo, library?: string): StreamSession | null {
  const item = s.NowPlayingItem;
  if (!item) return null;
  const live = liveOf(item);
  const durationMs = item.RunTimeTicks ? item.RunTimeTicks / TICKS_PER_MS : null;
  const positionMs =
    s.PlayState?.PositionTicks !== undefined ? s.PlayState.PositionTicks / TICKS_PER_MS : null;
  const isEpisode = item.Type === 'Episode';
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, '0');
  return {
    id: s.Id,
    user: s.UserName ?? '',
    // A live stream is named by its channel, so one stay on a channel is one play however many programmes pass.
    title: live
      ? (live.channel ?? live.programme ?? item.Name ?? '')
      : isEpisode && item.SeriesName
        ? item.SeriesName
        : (item.Name ?? ''),
    subtitle: live
      ? live.channel
        ? live.programme
        : undefined
      : isEpisode
        ? `S${pad(item.ParentIndexNumber)}E${pad(item.IndexNumber)} · ${item.Name ?? ''}`
        : undefined,
    mediaType: live
      ? 'live'
      : item.Type === 'Movie'
        ? 'movie'
        : isEpisode
          ? 'episode'
          : item.Type === 'Audio'
            ? 'track'
            : 'other',
    ...(live?.channel ? { channel: live.channel } : {}),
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
    ...embyDetails(s, item, library),
  };
}

/** DirectPlay, DirectStream or Transcode; a transcode says which streams it converts. */
function embyPlayMethod(s: SessionInfo): PlayMethod | undefined {
  const method = s.PlayState?.PlayMethod ?? s.PlayMethod;
  const t = s.TranscodingInfo;
  if (method === 'DirectPlay') return 'directPlay';
  if (method === 'DirectStream') return 'directStream';
  if (method !== 'Transcode' && !t) return undefined;
  if (t?.IsVideoDirect === false) return 'videoTranscode';
  if (t?.IsAudioDirect === false) return 'audioTranscode';
  return t?.IsVideoDirect === true && t.IsAudioDirect === true ? 'directStream' : 'videoTranscode';
}

function embySubtitles(s: SessionInfo, streams: MediaStream[], method: PlayMethod | undefined): SubtitleMode {
  const index = s.PlayState?.SubtitleStreamIndex;
  if (index === undefined || index === null || index < 0) return 'none';
  const sub = streams.find((m) => m.Type === 'Subtitle' && m.Index === index);
  const reasons = s.TranscodingInfo?.TranscodeReasons;
  const forSubs = (Array.isArray(reasons) ? reasons.join(',') : (reasons ?? '')).includes('Subtitle');
  if (method === 'videoTranscode' && forSubs) return 'burned';
  return sub?.IsExternal ? 'external' : 'embedded';
}

/**
 * Whether the server's reason is that the player does not support the HDR range, only where the server says
 * so: Jellyfin names it in the reasons of a conversion ("VideoRangeTypeNotSupported"). That is not "tone
 * mapping happened" (it may be off, or the server converted Dolby Vision to HDR10). A conversion whose reasons
 * do not include it is "no"; without reasons (Emby, older servers) it is not known, and an HDR video
 * conversion is not guessed to be it.
 */
function tonemapped(
  hdr: string | undefined,
  method: string | undefined,
  s: SessionInfo,
): boolean | undefined {
  if (!hdr) return undefined;
  if (method !== 'videoTranscode') return false;
  const reasons = s.TranscodingInfo?.TranscodeReasons;
  const text = Array.isArray(reasons) ? reasons.join(',') : reasons;
  return text ? /VideoRange/i.test(text) : undefined;
}

function embyDetails(
  s: SessionInfo,
  item: NonNullable<SessionInfo['NowPlayingItem']>,
  library: string | undefined,
): Partial<StreamSession> {
  const streams = item.MediaStreams ?? [];
  const video = streams.find((m) => m.Type === 'Video');
  const audio = streams.find((m) => m.Type === 'Audio');
  const t = s.TranscodingInfo ?? undefined;
  const playMethod = embyPlayMethod(s);
  const kbps = (bps: number | undefined) => count(bps === undefined ? undefined : bps / 1000);
  const sourceKbps = kbps(
    streams.reduce((sum, m) => sum + (m.Type === 'Video' || m.Type === 'Audio' ? (m.BitRate ?? 0) : 0), 0),
  );
  const hdr = hdrOf({ rangeType: video?.VideoRangeType ?? video?.VideoRange });
  const ids = Object.fromEntries(
    Object.entries(item.ProviderIds ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const isEpisode = item.Type === 'Episode';
  const isTrack = item.Type === 'Audio';
  const sessionItem: SessionItem | undefined = item.Id
    ? {
        key: item.Id,
        grandparentTitle: isEpisode ? item.SeriesName : isTrack ? item.AlbumArtist : undefined,
        parentTitle: isEpisode ? item.SeasonName : isTrack ? item.Album : undefined,
        season: isEpisode ? item.ParentIndexNumber : undefined,
        episode: isEpisode ? item.IndexNumber : undefined,
        year: count(item.ProductionYear),
        imdb: externalId(ids.imdb),
        tmdb: externalId(ids.tmdb),
        tvdb: externalId(ids.tvdb),
        mbid: externalId(ids.musicbrainztrack ?? ids.musicbrainzrecording),
      }
    : undefined;
  return {
    address: normalizeAddress(s.RemoteEndPoint),
    deviceId: s.DeviceId || undefined,
    controllable: typeof s.SupportsRemoteControl === 'boolean' ? s.SupportsRemoteControl : undefined,
    platform: s.AppPlatform || undefined,
    appVersion: s.ApplicationVersion || undefined,
    playMethod,
    sourceKbps,
    // A conversion without a reported rate says nothing about what was sent.
    targetKbps: t ? kbps(t.Bitrate) : sourceKbps,
    container: lower(item.Container?.split(',')[0]),
    videoCodec: normalizeCodec(lower(video?.Codec)),
    audioCodec: lower(audio?.Codec),
    audioChannels: count(audio?.Channels),
    videoCodecOut: playMethod === 'videoTranscode' ? normalizeCodec(lower(t?.VideoCodec)) : undefined,
    audioCodecOut: t && t.IsAudioDirect === false ? lower(t.AudioCodec) : undefined,
    subtitles: embySubtitles(s, streams, playMethod),
    hdr,
    tonemapped: tonemapped(hdr, playMethod, s),
    library,
    item: sessionItem,
    ...embyConversion(t, playMethod),
  };
}

/** Why the server converts and what it converts with, from the conversion's own report. */
function embyConversion(
  t: NonNullable<SessionInfo['TranscodingInfo']> | undefined,
  method: PlayMethod | undefined,
): Partial<StreamSession> {
  if (!t || (method !== 'videoTranscode' && method !== 'audioTranscode')) return {};
  const hw = t.HardwareAccelerationType;
  const hardware =
    typeof hw === 'string'
      ? hw.trim() !== '' && hw.trim().toLowerCase() !== 'none'
      : typeof t.VideoEncoderIsHardware === 'boolean'
        ? t.VideoEncoderIsHardware
        : undefined;
  return { reasons: convertReasonsOf(t.TranscodeReasons), hardware };
}

interface VirtualFolder {
  Name?: string;
  CollectionType?: string;
  ItemId?: string;
  Locations?: string[];
}

interface LibraryItem {
  Id?: string;
  Name?: string;
  ProductionYear?: number;
  DateCreated?: string;
  ProviderIds?: Record<string, string>;
  Genres?: string[];
  /** Episodes: the series and the season they belong to. */
  SeriesId?: string;
  ParentIndexNumber?: number;
  MediaSources?: Array<{
    Size?: number;
    MediaStreams?: Array<{ Type?: string; Height?: number; Codec?: string }>;
  }>;
}

type LibraryPage = { Items?: LibraryItem[]; TotalRecordCount?: number };

/** What a library item says about itself, as far as the catalog needs it. */
function catalogBase(item: LibraryItem, library: string) {
  const ids = Object.fromEntries(
    Object.entries(item.ProviderIds ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    key: item.Id ?? '',
    title: item.Name ?? '',
    year: count(item.ProductionYear),
    imdb: externalId(ids.imdb),
    tmdb: externalId(ids.tmdb),
    tvdb: externalId(ids.tvdb),
    library,
    addedAt: isoDate(item.DateCreated),
    genres: cleanGenres(item.Genres),
  };
}

function fileFacts(src: NonNullable<LibraryItem['MediaSources']>[number] | undefined): FileFacts {
  const video = src?.MediaStreams?.find((m) => m.Type === 'Video');
  return {
    sizeBytes: typeof src?.Size === 'number' ? src.Size : null,
    resolution: resolutionLabel(video?.Height),
    codec: normalizeCodec(video?.Codec),
  };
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

  // The library an item sits in, read once per item: sessions do not name it.
  const libraries = new ItemCache<string>();
  const libraryOf = async (id: string) => {
    if (!ART_PART.test(id) || libraries.get(id) !== undefined) return;
    try {
      const ancestors = await get<Array<{ Type?: string; Name?: string }>>(`/Items/${id}/Ancestors`);
      libraries.set(id, ancestors.find((a) => a.Type === 'CollectionFolder')?.Name ?? '');
    } catch {
      // Without it the play simply has no library; ask again in five minutes, not on every read.
      libraries.set(id, '', 300_000);
    }
  };

  // Names of accounts for the ids a play record holds, read again when one is missing.
  const users = new Map<string, string>();
  let usersAt = 0;
  const usersKnown = async () => users.size > 0 && Date.now() - usersAt < 300_000;
  // Profile pictures by account name: the id and image tag of each account that has one.
  const pictures = new Map<string, { id: string; tag: string }>();
  const readUsers = async () => {
    const list = await get<Array<{ Id?: string; Name?: string; PrimaryImageTag?: string }>>('/Users');
    users.clear();
    pictures.clear();
    for (const u of list) {
      if (!u.Id || !u.Name) continue;
      users.set(userKey(u.Id), u.Name);
      if (u.PrimaryImageTag && ART_PART.test(u.Id) && ART_PART.test(u.PrimaryImageTag))
        pictures.set(u.Name, { id: u.Id, tag: u.PrimaryImageTag });
    }
    usersAt = Date.now();
  };

  const post = async (id: string, tail: string, json?: unknown) =>
    ensureOk(
      await ctx.http.request({
        method: 'POST',
        path: sessionPath(opts.prefix, id, tail),
        headers: opts.headers,
        json,
        // A moved endpoint must not turn the command into some other request.
        followRedirects: false,
      }),
    );
  const message = async (id: string, raw: string) => {
    const text = cleanMessage(raw);
    if (text === null) throw new AdapterError('badResponse', 'invalid message');
    // Shown for ten seconds, then it goes by itself.
    await post(id, 'Message', { Header: 'Wardarr', Text: text, TimeoutMs: 10_000 });
  };

  return {
    // Both servers show a message on the player and stop playback on request.
    control: {
      message,
      async end(id, reason) {
        // The viewer sees the reason as playback stops. If it cannot be sent, nothing is stopped.
        if (reason !== undefined) await message(id, reason);
        try {
          await post(id, 'Playing/Stop');
        } catch (err) {
          // The message is already on the player: say so, so it is not retried blindly.
          throw reason !== undefined && err instanceof AdapterError ? new ControlStepError(err) : err;
        }
      },
    },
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
      await eachDistinct(
        list.map((s) => s.NowPlayingItem?.Id),
        4,
        libraryOf,
      );
      return list
        .map((s) =>
          firstThatWorks(
            () =>
              mapSession(
                s,
                s.NowPlayingItem?.Id ? libraries.get(s.NowPlayingItem.Id) || undefined : undefined,
              ),
            // Odd details (a stream list that is not a list): the session still shows, with fewer of them.
            () =>
              mapSession({
                ...s,
                NowPlayingItem: s.NowPlayingItem && {
                  ...s.NowPlayingItem,
                  MediaStreams: undefined,
                  ProviderIds: undefined,
                },
                TranscodingInfo: undefined,
              }),
          ),
        )
        .filter((s): s is StreamSession => !!s);
    },
    // The tuner sources of Live TV: each says how many streams it can serve at once, or nothing (see `tunersOf`).
    async liveTv() {
      const conf = await get<{ TunerHosts?: Array<{ TunerCount?: unknown } | null> }>(
        '/System/Configuration/livetv',
      );
      if (!Array.isArray(conf.TunerHosts)) throw new AdapterError('badResponse', 'no live TV settings');
      return tunersOf(conf.TunerHosts.map((h) => h?.TunerCount));
    },
    async playHistory(from, limit) {
      // The server's reporting add-on answers a query over its own record. The query is fixed text: the
      // two numbers in it are whole numbers made here, never anything that came from a browser.
      const n = (v: number) => String(Math.max(0, Math.min(Math.trunc(Number(v)) || 0, 1e9)));
      const ask = async (query: string) =>
        jsonOf<{ results?: unknown[][]; message?: string }>(
          await ctx.http.request({
            method: 'POST',
            path: `${opts.prefix}/user_usage_stats/submit_custom_query`,
            headers: opts.headers,
            json: { CustomQueryString: query, ReplaceUserId: false },
          }),
        );
      // Paged by row number, not by offset: an offset makes the server count past every row already read, so a
      // long record would take longer with every page. `from` is the row number the last page ended at.
      const page = await ask(
        `SELECT rowid, ${REPORT_COLUMNS.join(', ')} FROM PlaybackActivity WHERE rowid > ${n(from)} ORDER BY rowid LIMIT ${n(limit)}`,
      );
      const rows = Array.isArray(page.results) ? page.results : [];
      let total: number | null = null;
      try {
        const t = Number((await ask('SELECT COUNT(*) FROM PlaybackActivity')).results?.[0]?.[0]);
        total = Number.isFinite(t) && t >= 0 ? t : null;
      } catch {
        // A count the add-on will not give is not needed: the pages end when they are empty.
      }
      if (!(await usersKnown())) await readUsers();
      const plays = rows.flatMap((r) => (Array.isArray(r) ? (mapReportRow(r.slice(1), users) ?? []) : []));
      const last = Number((rows.at(-1) as unknown[] | undefined)?.[0]);
      // The pages end when one comes back empty (or its numbers do not go forward, which would loop for ever).
      return {
        plays,
        total,
        next: rows.length === 0 || !Number.isFinite(last) || last <= from ? null : last,
      };
    },
    async artwork(ref) {
      // `<id>/<tag>` for what plays now; a bare `<id>` for a title of the catalog (no tag to follow, so the poster is kept by the caller).
      const [id, tag, ...rest] = ref.split('/');
      if (!id || rest.length || !ART_PART.test(id) || (tag !== undefined && !ART_PART.test(tag)))
        throw new AdapterError('notFound', 'unknown artwork');
      const res = await ctx.http.request({
        path: `${opts.prefix}/Items/${id}/Images/Primary`,
        query: { ...(tag ? { tag } : {}), maxHeight: ARTWORK_HEIGHT, quality: 90 },
        headers: { ...opts.headers, accept: 'image/jpeg,image/png,image/webp' },
      });
      return imageOf(res);
    },
    async avatar(account) {
      if (!(await usersKnown())) await readUsers();
      const picture = pictures.get(account);
      if (!picture) throw new AdapterError('notFound', 'no picture');
      const res = await ctx.http.request({
        path: `${opts.prefix}/Users/${picture.id}/Images/Primary`,
        query: { tag: picture.tag, maxHeight: AVATAR_HEIGHT, quality: 90 },
        headers: { ...opts.headers, accept: 'image/jpeg,image/png,image/webp' },
      });
      return imageOf(res);
    },
    async libraries(onTitles) {
      const folders = await get<VirtualFolder[]>('/Library/VirtualFolders');
      const out: LibraryStats[] = [];
      /** Pages through the items of one library; stops at the last page. */
      async function* pages(parentId: string, type: string, fields: string, lib: LibraryStats) {
        for (let page = 0; ; page++) {
          // Out of pages while the server still has more: the list is cut short, and says so.
          if (page >= MAX_LIBRARY_PAGES) {
            lib.truncated = true;
            return;
          }
          const res = await get<LibraryPage>('/Items', {
            ParentId: parentId,
            Recursive: 'true',
            IncludeItemTypes: type,
            Fields: fields,
            EnableImages: 'false',
            EnableUserData: 'false',
            StartIndex: page * PAGE,
            Limit: PAGE,
          });
          yield res.Items ?? [];
          if ((res.Items ?? []).length < PAGE || (page + 1) * PAGE >= (res.TotalRecordCount ?? 0)) return;
        }
      }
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
          // Series are read first (their ids and year), then their episodes add up to them.
          const shows = new Map<string, { base: ReturnType<typeof catalogBase>; tally: ShowTally }>();
          if (onTitles && lib.kind === 'show') {
            for await (const items of pages(
              f.ItemId,
              'Series',
              'ProviderIds,ProductionYear,DateCreated,Genres',
              lib,
            ))
              for (const it of items)
                if (it.Id) shows.set(it.Id, { base: catalogBase(it, lib.name), tally: new ShowTally() });
          }
          for await (const items of pages(
            f.ItemId,
            fileType,
            onTitles && lib.kind === 'movie'
              ? 'MediaSources,ProviderIds,ProductionYear,DateCreated,Genres'
              : 'MediaSources',
            lib,
          )) {
            const movies: CatalogEntry[] = [];
            for (const item of items) {
              accumulate(lib, fileFacts(item.MediaSources?.[0]));
              if (lib.kind === 'movie' && item.Id)
                movies.push(
                  movieEntry(catalogBase(item, lib.name), (item.MediaSources ?? [undefined]).map(fileFacts)),
                );
              else if (item.SeriesId)
                shows
                  .get(item.SeriesId)
                  ?.tally.add(fileFacts(item.MediaSources?.[0]), item.ParentIndexNumber);
            }
            if (movies.length) onTitles?.(movies);
          }
          // A cut-short list adds up to less than the series hold: a tally from it is not given, so it
          // cannot replace a good one (size, episodes) with a smaller one.
          const all = lib.truncated ? [] : [...shows.values()].map((s) => s.tally.entry(s.base));
          for (let i = 0; i < all.length; i += CATALOG_BATCH) onTitles?.(all.slice(i, i + CATALOG_BATCH));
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
