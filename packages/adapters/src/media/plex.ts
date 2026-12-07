// Plex Media Server. Uses an X-Plex-Token instead of an API key.
import {
  AdapterError,
  cleanGenres,
  cleanMessage,
  defineAdapter,
  isSessionId,
  normalizeAddress,
  type CatalogEntry,
  type LibraryStats,
  type PlayMethod,
  type SessionItem,
  type StreamSession,
  type SubtitleMode,
} from '@wardarr/core';
import { z } from 'zod';
import { ARTWORK_HEIGHT, ensureOk, imageOf, jsonOf } from '../shared/http.js';
import { folder } from '../shared/topology.js';
import { mapPlexHistory } from './history.js';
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
  ratio,
  tunersOf,
} from './library.js';

interface PlexStream {
  streamType?: number;
  codec?: string;
  channels?: number;
  selected?: boolean | number | string;
  /** "burn" for subtitles drawn into the picture. */
  decision?: string;
  /** Set for a subtitle file beside the video. */
  key?: string;
  external?: boolean | number | string;
  DOVIPresent?: boolean | number | string;
  colorTrc?: string;
}

interface PlexMedia {
  videoResolution?: string;
  bitrate?: number;
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  Part?: Array<{ Stream?: PlexStream[] }>;
  /** Live TV only: the channel the stream is tuned to. */
  channelTitle?: string;
  channelCallSign?: string;
}

/** What the file is, from the item's own metadata; the session only says what is sent. */
export interface PlexItemFacts {
  media?: PlexMedia;
  guids?: string[];
}

interface PlexSession {
  sessionKey?: string;
  ratingKey?: string;
  year?: number;
  parentTitle?: string;
  librarySectionTitle?: string;
  Guid?: Array<{ id?: string }>;
  type?: string;
  /** "1" while the stream is live TV. */
  live?: boolean | number | string;
  title?: string;
  grandparentTitle?: string;
  thumb?: string;
  parentThumb?: string;
  grandparentThumb?: string;
  parentIndex?: number;
  index?: number;
  duration?: number;
  viewOffset?: number;
  User?: { title?: string };
  Player?: {
    title?: string;
    product?: string;
    state?: string;
    local?: boolean | string | number;
    address?: string;
    machineIdentifier?: string;
    platform?: string;
    version?: string;
  };
  /** `bandwidth` is what the stream uses now, in kbit/s. */
  Session?: { id?: string; location?: string; bandwidth?: number };
  TranscodeSession?: {
    videoDecision?: string;
    audioDecision?: string;
    videoCodec?: string;
    audioCodec?: string;
    sourceVideoCodec?: string;
    sourceAudioCodec?: string;
    /** "burn" when the subtitles are drawn into the picture. */
    subtitleDecision?: string;
    /** Times real time; below 1 the player starves. */
    speed?: number;
    transcodeHwRequested?: boolean | number | string;
    transcodeHwFullPipeline?: boolean | number | string;
    transcodeHwEncoding?: string;
    transcodeHwDecoding?: string;
  };
  Media?: PlexMedia[];
}

const yes = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/** Direct play without a transcode session; copy of both streams is a direct stream. */
function plexPlayMethod(t: PlexSession['TranscodeSession']): PlayMethod {
  if (!t) return 'directPlay';
  if (t.videoDecision === 'transcode') return 'videoTranscode';
  if (t.audioDecision === 'transcode') return 'audioTranscode';
  return 'directStream';
}

/**
 * Plex says what it converts (video, audio, burned subtitles) but not why, so
 * the only reason that can be told is the burned subtitle. For the rest the
 * session simply has no reasons, and the page says Plex does not tell.
 */
function plexConversion(t: PlexSession['TranscodeSession']): Partial<StreamSession> {
  if (!t) return {};
  const encoder = typeof t.transcodeHwEncoding === 'string' && t.transcodeHwEncoding !== '';
  const decoder = typeof t.transcodeHwDecoding === 'string' && t.transcodeHwDecoding !== '';
  const said =
    t.transcodeHwRequested !== undefined || encoder || decoder || t.transcodeHwFullPipeline !== undefined;
  return {
    reasons: t.subtitleDecision === 'burn' ? ['subtitle'] : undefined,
    hardware: said
      ? yes(t.transcodeHwRequested) || yes(t.transcodeHwFullPipeline) || encoder || decoder
      : undefined,
    speed: ratio(t.speed),
  };
}

/** Plex leaves `selected` off the streams that are not chosen, so only a stream marked selected counts. */
function plexSubtitles(streams: PlexStream[]): SubtitleMode {
  const sub = streams.find((s) => s.streamType === 3 && yes(s.selected));
  if (!sub) return 'none';
  if (sub.decision === 'burn') return 'burned';
  return sub.key || yes(sub.external) ? 'external' : 'embedded';
}

const GUID = /^(imdb|tmdb|tvdb|mbid):\/\/(.+)$/;

function plexIds(guids: string[]): Pick<SessionItem, 'imdb' | 'tmdb' | 'tvdb' | 'mbid'> {
  const out: Record<string, string> = {};
  for (const g of guids) {
    const m = GUID.exec(g);
    const id = m && externalId(m[2]);
    if (m && id && !out[m[1]!]) out[m[1]!] = id;
  }
  return out;
}

function resolution(r: string | undefined): string | undefined {
  if (!r) return undefined;
  const v = r.toLowerCase();
  if (v === '4k') return '4K';
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    return n >= 2000 ? '4K' : n >= 1000 ? '1080p' : n >= 700 ? '720p' : 'SD';
  }
  return v === 'sd' ? 'SD' : r.toUpperCase();
}

/** Plex's own artwork paths only; posters from elsewhere are not fetched. */
const PLEX_ART = /^\/library\/metadata\/\d{1,12}\/(?:thumb|art)(?:\/\d{1,14})?$/;

/** The show's poster for an episode, the album for a track, else the item's own. */
function plexArtwork(s: PlexSession): string | undefined {
  const candidates =
    s.type === 'episode'
      ? [s.grandparentThumb, s.parentThumb, s.thumb]
      : s.type === 'track'
        ? [s.parentThumb, s.thumb]
        : [s.thumb];
  return candidates.find((c): c is string => typeof c === 'string' && PLEX_ART.test(c));
}

/** Plex says "lan" or "wan" per session, and whether the player is local. */
function plexRemote(s: PlexSession): { remote?: boolean } {
  const where = s.Session?.location?.toLowerCase();
  if (where === 'wan') return { remote: true };
  if (where === 'lan') return { remote: false };
  const local = s.Player?.local;
  if (local === undefined || local === null || local === '') return {};
  return { remote: !(local === true || local === 1 || local === '1' || local === 'true') };
}

export function mapPlexSession(s: PlexSession, facts: PlexItemFacts = {}): StreamSession {
  // Live TV is an episode or a movie to Plex, with the channel on its media: it is not a film or a show here.
  const live = yes(s.live);
  const channel = live
    ? (nameOf(s.Media?.[0]?.channelTitle) ?? nameOf(s.Media?.[0]?.channelCallSign))
    : undefined;
  const isEpisode = s.type === 'episode' && !live;
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, '0');
  const state =
    s.Player?.state === 'paused' ? 'paused' : s.Player?.state === 'buffering' ? 'buffering' : 'playing';
  // What is on: the show's name for an episode, else the title.
  const programme = nameOf(s.type === 'episode' ? (s.grandparentTitle ?? s.title) : s.title);
  return {
    id: s.Session?.id ?? s.sessionKey ?? '',
    // Terminate wants the session id; the session key is another number and would stop the wrong stream.
    ...(s.Session?.id ? {} : { controllable: false }),
    user: s.User?.title ?? '',
    // A live stream is named by its channel: a programme change is no new play.
    title: live
      ? (channel ?? programme ?? '')
      : isEpisode
        ? (s.grandparentTitle ?? s.title ?? '')
        : (s.title ?? ''),
    subtitle: live
      ? channel
        ? programme
        : undefined
      : isEpisode
        ? `S${pad(s.parentIndex)}E${pad(s.index)} · ${s.title ?? ''}`
        : undefined,
    mediaType: live
      ? 'live'
      : s.type === 'movie'
        ? 'movie'
        : isEpisode
          ? 'episode'
          : s.type === 'track'
            ? 'track'
            : 'other',
    ...(channel ? { channel } : {}),
    state,
    progress: s.duration && s.viewOffset !== undefined ? Math.min(1, s.viewOffset / s.duration) : 0,
    durationMs: s.duration ?? null,
    positionMs: s.viewOffset ?? null,
    transcoding: s.TranscodeSession?.videoDecision === 'transcode',
    ...plexRemote(s),
    device: s.Player?.title,
    client: s.Player?.product,
    resolution: resolution((facts.media ?? s.Media?.[0])?.videoResolution),
    artwork: plexArtwork(s),
    ...plexDetails(s, facts),
  };
}

/** Address, device, how it plays and what the file is. */
function plexDetails(s: PlexSession, facts: PlexItemFacts): Partial<StreamSession> {
  const sent = s.Media?.[0];
  // Without the item's metadata, a direct play's session media is the file.
  const file = facts.media ?? (s.TranscodeSession ? undefined : sent);
  const fileStreams = file?.Part?.[0]?.Stream ?? [];
  const video = fileStreams.find((x) => x.streamType === 1);
  const t = s.TranscodeSession;
  const playMethod = plexPlayMethod(t);
  const hdr = hdrOf({ transfer: video?.colorTrc, dolbyVision: yes(video?.DOVIPresent) });
  const isEpisode = s.type === 'episode';
  const isTrack = s.type === 'track';
  // A live programme is not a library item: no item to match across servers, and no row per programme.
  const item: SessionItem | undefined =
    s.ratingKey && !yes(s.live)
      ? {
          key: String(s.ratingKey),
          grandparentTitle: isEpisode || isTrack ? s.grandparentTitle : undefined,
          parentTitle: isEpisode || isTrack ? s.parentTitle : undefined,
          season: isEpisode ? s.parentIndex : undefined,
          episode: isEpisode ? s.index : undefined,
          year: count(s.year),
          ...plexIds([...(facts.guids ?? []), ...(s.Guid ?? []).map((g) => g.id ?? '')]),
        }
      : undefined;
  const sourceKbps = count(file?.bitrate);
  return {
    address: normalizeAddress(s.Player?.address),
    deviceId: s.Player?.machineIdentifier || undefined,
    platform: s.Player?.platform || undefined,
    appVersion: s.Player?.version || undefined,
    playMethod,
    sourceKbps,
    targetKbps: count(s.Session?.bandwidth) ?? (t ? count(sent?.bitrate) : sourceKbps),
    container: lower(file?.container),
    videoCodec: normalizeCodec(lower(t?.sourceVideoCodec) ?? lower(file?.videoCodec)),
    audioCodec: lower(t?.sourceAudioCodec) ?? lower(file?.audioCodec),
    audioChannels: count(file?.audioChannels),
    videoCodecOut: t?.videoDecision === 'transcode' ? normalizeCodec(lower(t.videoCodec)) : undefined,
    audioCodecOut: t?.audioDecision === 'transcode' ? lower(t.audioCodec) : undefined,
    // Only the session says which subtitle track is chosen; the item's own file list does not.
    subtitles: sent?.Part?.[0]?.Stream ? plexSubtitles(sent.Part[0].Stream) : undefined,
    hdr,
    // Plex does not give the reason for converting an HDR video: it is not guessed to be the HDR range.
    tonemapped: hdr && playMethod !== 'videoTranscode' ? false : undefined,
    library: s.librarySectionTitle || undefined,
    item,
    ...plexConversion(t),
  };
}

interface PlexSection {
  key?: string;
  title?: string;
  type?: string;
  Location?: Array<{ path?: string }>;
}

interface PlexItem {
  ratingKey?: string;
  title?: string;
  year?: number;
  /** Unix seconds. */
  addedAt?: number;
  Guid?: Array<{ id?: string }>;
  Genre?: Array<{ tag?: string }>;
  /** Episodes: the series and the season number. */
  grandparentRatingKey?: string;
  parentIndex?: number;
  Media?: Array<{ videoResolution?: string; videoCodec?: string; Part?: Array<{ size?: number }> }>;
}

/** The file a Plex item's media entry describes. */
function plexFile(media: NonNullable<PlexItem['Media']>[number] | undefined): FileFacts {
  const size = media?.Part?.reduce((sum, p) => sum + (p.size ?? 0), 0);
  return {
    sizeBytes: media?.Part?.length ? (size ?? null) : null,
    resolution: resolution(media?.videoResolution),
    codec: normalizeCodec(media?.videoCodec),
  };
}

function plexBase(item: PlexItem, library: string) {
  return {
    key: String(item.ratingKey ?? ''),
    title: item.title ?? '',
    year: count(item.year),
    ...plexIds((item.Guid ?? []).map((g) => g.id ?? '')),
    library,
    addedAt: isoDate(item.addedAt),
    genres: cleanGenres((item.Genre ?? []).map((g) => g.tag)),
  };
}

/** Plex type numbers: 1 movie, 2 show, 4 episode, 9 album. */
const PLEX_TYPES: Record<string, { kind: LibraryStats['kind']; titles: number; files: number | null }> = {
  movie: { kind: 'movie', titles: 1, files: 1 },
  show: { kind: 'show', titles: 2, files: 4 },
  artist: { kind: 'music', titles: 9, files: null },
};
const PAGE = 500;

export const plex = defineAdapter({
  id: 'plex',
  name: 'Plex',
  category: 'mediaServer',
  lifecycle: 'active',
  homepage: 'https://www.plex.tv',
  fields: [
    {
      key: 'token',
      kind: 'secret',
      label: 'adapters.fields.plexToken',
      help: 'adapters.help.plexToken',
      required: true,
    },
  ],
  credentials: z.object({ token: z.string().trim().min(1).max(256) }),
  capabilities: ['sessions', 'library', 'sessionControl'],
  create(ctx) {
    const headers = { 'X-Plex-Token': ctx.credentials.token, accept: 'application/json' };
    const get = async <T>(
      path: string,
      query?: Record<string, string | number>,
      extra?: Record<string, string>,
    ) => jsonOf<T>(await ctx.http.request({ path, query, headers: { ...headers, ...extra } }));
    type Container = {
      MediaContainer?: {
        totalSize?: number;
        size?: number;
        Metadata?: PlexItem[];
        Directory?: PlexSection[];
      };
    };
    // The file behind each item, read once: a transcode session only describes what is sent.
    const facts = new ItemCache<PlexItemFacts>();
    const itemFacts = async (key: string) => {
      if (!/^\d{1,12}$/.test(key) || facts.get(key)) return;
      try {
        const res = await get<{
          MediaContainer?: { Metadata?: Array<PlexSession & { Media?: PlexMedia[] }> };
        }>(`/library/metadata/${key}`, { includeGuids: 1 });
        const m = res.MediaContainer?.Metadata?.[0];
        facts.set(key, {
          media: m?.Media?.[0],
          guids: (m?.Guid ?? []).map((g) => g.id ?? '').filter(Boolean),
        });
      } catch {
        // The session's own facts are enough to go on; ask again in five minutes, not on every read.
        facts.set(key, {}, 300_000);
      }
    };
    // Who, where and on what a past play was: read once for a run of pages, not for every page.
    let known: { at: number; names: Awaited<ReturnType<typeof readHistoryNames>> } | null = null;
    const readHistoryNames = async () => {
      const list = async <K extends string>(path: string, key: K) =>
        new Map(
          (
            ((await get<{ MediaContainer?: Record<string, unknown> }>(path)).MediaContainer?.[key] as
              Array<{ id?: number | string; key?: string; name?: string; title?: string }> | undefined) ?? []
          )
            .map((x) => [String(x.id ?? x.key ?? ''), x.name ?? x.title ?? ''] as const)
            .filter(([k, v]) => k !== '' && v !== ''),
        );
      const settled = await Promise.allSettled([
        list('/accounts', 'Account'),
        list('/devices', 'Device'),
        list('/library/sections', 'Directory'),
      ]);
      const map = (i: number) => {
        const r = settled[i]!;
        return r.status === 'fulfilled' ? r.value : new Map<string, string>();
      };
      return { accounts: map(0), devices: map(1), libraries: map(2) };
    };
    const historyNames = async () => {
      if (!known || Date.now() - known.at > 300_000)
        known = { at: Date.now(), names: await readHistoryNames() };
      return known.names;
    };
    return {
      async testConnection() {
        const res = await get<{ MediaContainer?: { version?: string } }>('/');
        const version = res.MediaContainer?.version;
        if (typeof version !== 'string') throw new AdapterError('badResponse', 'not a Plex server');
        return { version };
      },
      async sessions() {
        const res = await get<{ MediaContainer?: { Metadata?: PlexSession[] } }>('/status/sessions');
        const list = res.MediaContainer?.Metadata ?? [];
        await eachDistinct(
          list.map((s) => (s.ratingKey && !yes(s.live) ? String(s.ratingKey) : undefined)),
          4,
          itemFacts,
        );
        return list
          .map((s) =>
            firstThatWorks(
              () => mapPlexSession(s, (s.ratingKey && facts.get(String(s.ratingKey))) || {}),
              // Without the details nothing is known of how it was delivered.
              () => ({
                ...mapPlexSession({ ...s, Media: undefined, TranscodeSession: undefined }),
                playMethod: undefined,
                targetKbps: undefined,
              }),
            ),
          )
          .filter((s): s is StreamSession => s !== undefined);
      },
      // The tuners of the DVRs: each tuner box says how many it has, or the answer is "not said".
      async liveTv() {
        const res = await get<{
          MediaContainer?: { Dvr?: Array<{ Device?: Array<{ tuners?: unknown }> | null }> };
        }>('/livetv/dvrs');
        const dvrs = res.MediaContainer?.Dvr;
        if (!Array.isArray(dvrs)) throw new AdapterError('badResponse', 'no DVR list');
        return tunersOf(dvrs.flatMap((d) => (Array.isArray(d.Device) ? d.Device : []).map((x) => x?.tuners)));
      },
      async playHistory(from, limit) {
        const res = await get<{
          MediaContainer?: { totalSize?: number; size?: number; Metadata?: Array<Record<string, unknown>> };
        }>(
          '/status/sessions/history/all',
          { sort: 'viewedAt:asc' },
          { 'X-Plex-Container-Start': String(from), 'X-Plex-Container-Size': String(limit) },
        );
        const names = await historyNames();
        const rows = res.MediaContainer?.Metadata ?? [];
        const plays = rows.flatMap((r) => mapPlexHistory(r, names) ?? []);
        const total = res.MediaContainer?.totalSize;
        const next = from + rows.length;
        return {
          plays,
          total: typeof total === 'number' ? total : null,
          next: rows.length === 0 || (typeof total === 'number' && next >= total) ? null : next,
        };
      },
      // Plex has no command that shows a message on a player, so only ending a stream is offered.
      // The reason is shown by the player when Plex stops the stream (as far as we know this needs Plex Pass on the server).
      control: {
        async end(id, reason) {
          if (!isSessionId(id)) throw new AdapterError('badResponse', 'not a session id');
          const text = reason === undefined ? undefined : cleanMessage(reason);
          if (text === null) throw new AdapterError('badResponse', 'invalid reason');
          await ctx.http
            .request({
              path: '/status/sessions/terminate',
              query: { sessionId: id, reason: text },
              headers,
              followRedirects: false,
            })
            .then(ensureOk);
        },
      },
      async artwork(ref) {
        if (!PLEX_ART.test(ref)) throw new AdapterError('notFound', 'unknown artwork');
        // Plex scales the image itself, so a full-size poster never travels.
        const res = await ctx.http.request({
          path: '/photo/:/transcode',
          query: {
            url: ref,
            width: Math.round((ARTWORK_HEIGHT * 2) / 3),
            height: ARTWORK_HEIGHT,
            minSize: 1,
            upscale: 0,
          },
          headers: { ...headers, accept: 'image/jpeg,image/png,image/webp' },
        });
        return imageOf(res);
      },
      async topology() {
        const sections = (await get<Container>('/library/sections')).MediaContainer?.Directory ?? [];
        return {
          links: [],
          folders: sections.flatMap((sec) =>
            (sec.Location ?? [])
              .filter((l) => typeof l.path === 'string' && l.path)
              .map((l) =>
                folder(
                  l.path!,
                  'library',
                  {},
                  { name: sec.title, kind: PLEX_TYPES[sec.type ?? '']?.kind ?? 'other' },
                ),
              ),
          ),
        };
      },
      async libraries(onTitles) {
        const sections = (await get<Container>('/library/sections')).MediaContainer?.Directory ?? [];
        const out: LibraryStats[] = [];
        /** Pages through one type of item of a section; stops at the last page. */
        async function* pages(
          sec: string,
          type: number,
          lib: LibraryStats,
          extra: Record<string, string | number> = {},
        ) {
          for (let page = 0; ; page++) {
            // Out of pages while the server still has more: the list is cut short, and says so.
            if (page >= MAX_LIBRARY_PAGES) {
              lib.truncated = true;
              return;
            }
            const res = await get<Container>(
              `/library/sections/${sec}/all`,
              { type, ...extra },
              { 'X-Plex-Container-Start': String(page * PAGE), 'X-Plex-Container-Size': String(PAGE) },
            );
            const items = res.MediaContainer?.Metadata ?? [];
            yield items;
            if (items.length < PAGE || (page + 1) * PAGE >= (res.MediaContainer?.totalSize ?? 0)) return;
          }
        }
        for (const sec of sections) {
          if (!sec.key) continue;
          const t = PLEX_TYPES[sec.type ?? ''];
          const lib = emptyLibrary(sec.key, sec.title ?? '', t?.kind ?? 'other');
          if (t) {
            const count = await get<Container>(
              `/library/sections/${sec.key}/all`,
              { type: t.titles },
              {
                'X-Plex-Container-Start': '0',
                'X-Plex-Container-Size': '0',
              },
            );
            lib.items = count.MediaContainer?.totalSize ?? count.MediaContainer?.size ?? 0;
          }
          if (t?.files) {
            // Series are read first (their ids and year), then their episodes add up to them.
            const shows = new Map<string, { base: ReturnType<typeof plexBase>; tally: ShowTally }>();
            if (onTitles && lib.kind === 'show')
              for await (const items of pages(sec.key, t.titles, lib, { includeGuids: 1 }))
                for (const it of items)
                  if (it.ratingKey)
                    shows.set(String(it.ratingKey), { base: plexBase(it, lib.name), tally: new ShowTally() });
            const extra: Record<string, number> = onTitles && lib.kind === 'movie' ? { includeGuids: 1 } : {};
            for await (const items of pages(sec.key, t.files, lib, extra)) {
              const movies: CatalogEntry[] = [];
              for (const item of items) {
                accumulate(lib, plexFile(item.Media?.[0]));
                if (lib.kind === 'movie' && item.ratingKey)
                  movies.push(
                    movieEntry(plexBase(item, lib.name), (item.Media ?? [undefined]).map(plexFile)),
                  );
                else if (item.grandparentRatingKey)
                  shows
                    .get(String(item.grandparentRatingKey))
                    ?.tally.add(plexFile(item.Media?.[0]), item.parentIndex);
              }
              if (movies.length) onTitles?.(movies);
            }
            // A cut-short list adds up to less than the series hold: no tally is given from it.
            const all = lib.truncated ? [] : [...shows.values()].map((x) => x.tally.entry(x.base));
            for (let i = 0; i < all.length; i += CATALOG_BATCH) onTitles?.(all.slice(i, i + CATALOG_BATCH));
          }
          out.push(lib);
        }
        return out;
      },
      webUrl: () => `${ctx.baseUrl}/web/index.html`,
    };
  },
});
