// The adapter contract. Every connected service implements this shape, so new
// services can be contributed without touching the rest of Wardarr.
import type { z } from 'zod';
import type { HttpClient } from './http.js';
import type { Signal } from '../issues/types.js';
import type { ProfileSyncApi } from '../trash/types.js';
import type { DiskReport } from '../storage/disks.js';
import type { QualityScan, QualityScanProgress, QualitySearchFile } from '../quality/types.js';
import type { CatalogEntry } from '../catalog/index.js';

export type AdapterCategory = 'arr' | 'indexer' | 'downloader' | 'mediaServer' | 'requests' | 'transcoder';

/** Capabilities drive which parts of the UI are shown. */
export const CAPABILITIES = [
  'health',
  'queue',
  'queueActions',
  'manualImport',
  'wanted',
  'search',
  'history',
  'settings',
  'sessions',
  'library',
  'discover',
  'requests',
  'downloads',
  'indexers',
  'trashSync',
  'calendar',
  'storage',
  'transcoding',
  'qualityScore',
  'extensionBlock',
  'playbackPause',
  'sessionControl',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type AdapterLifecycle = 'active' | 'upstreamDiscontinued';

/** One input on the "add instance" form. Secret fields are write-only. */
export interface CredentialField {
  key: string;
  kind: 'url' | 'text' | 'secret' | 'number' | 'boolean';
  /** i18n key for the label. */
  label: string;
  /** i18n key for help text. */
  help?: string;
  required: boolean;
  placeholder?: string;
}

export interface AdapterLogger {
  debug(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
}

export interface AdapterContext<C> {
  instanceId: string;
  instanceName: string;
  /** Base URL without trailing slash. */
  baseUrl: string;
  credentials: C;
  http: HttpClient;
  log: AdapterLogger;
}

export interface ConnectionInfo {
  version: string | null;
  /** Product name as reported by the service, if any. */
  product?: string;
  /** Adapter specific variant, for example `v3` for Whisparr Eros. */
  variant?: string;
  /** API version Wardarr detected and uses, for example `v3`. */
  apiVersion?: string;
  /** Set when Wardarr talks to a version it was not tested with. */
  compatibility?: 'untestedVersion' | 'newerApi' | 'both';
}

export type QueueItemState =
  | 'downloading'
  | 'queued'
  | 'paused'
  | 'completed'
  | 'importPending'
  | 'importBlocked'
  | 'failed'
  | 'warning'
  | 'unknown';

/** A normalized queue entry of an *arr instance. */
export interface QueueItem {
  /** The *arr queue record id. */
  id: number;
  /** Download client id, shared by all records of a season pack. */
  downloadId: string | null;
  title: string;
  /** Kind of media for labels, for example `episode` or `album`. */
  mediaKind: MediaKind;
  /** Whether the item is matched to a library entry. */
  matched: boolean;
  /** Library entry the item belongs to, when matched. */
  mediaId?: number;
  state: QueueItemState;
  /** Raw tracked download state and status of the *arr. */
  trackedState?: string;
  trackedStatus?: string;
  statusMessages: string[];
  errorMessage?: string;
  sizeBytes?: number;
  sizeLeftBytes?: number;
  downloadClient?: string;
  protocol?: 'usenet' | 'torrent' | 'unknown';
  added?: string;
  estimatedCompletion?: string;
  /** The library entry already has a file, so a failed download is an upgrade. */
  inLibrary?: boolean;
  /** Tag labels of the library entry (series, movie, artist, author). */
  tags?: string[];
  /** Ids used to search the title again, for example episode ids. */
  searchTarget?: SearchTarget;
  /** Stable key of the title, for example `episode:12`, for attempt counting. */
  titleKey?: string;
  /** Series, artist or author id. */
  parentId?: number;
  seasonNumber?: number;
}

/** A file in a manual import preview. */
export interface ImportPreviewFile {
  path: string;
  name: string;
  /** Where the file would go, for example `Example Show S01E01`. Null when unmapped. */
  target: string | null;
  rejections: string[];
  /** The preview record as the service sent it, needed to start the import. */
  raw: Record<string, unknown>;
}

/** What a search command targets. */
export type SearchTarget =
  | { kind: 'episodes'; ids: number[] }
  | { kind: 'season'; seriesId: number; seasonNumber: number; episodeIds: number[] }
  | { kind: 'movies'; ids: number[] }
  | { kind: 'albums'; ids: number[] }
  | { kind: 'books'; ids: number[] };

/** One release an indexer search offered, as the *arr app judged it. */
export interface ReleaseCandidate {
  guid: string;
  indexerId: number;
  title: string;
  indexer: string;
  /** The app would grab it: not blocklisted, allowed by the quality profile. */
  approved: boolean;
  /** Held back only for now, for example by a delay profile. */
  temporarilyRejected: boolean;
  downloadAllowed: boolean;
  rejections: string[];
}

export interface WantedOptions {
  monitoredOnly: boolean;
  max: number;
  onRequest?: () => void;
}

/** A title on the wanted list (missing or below cutoff). */
export interface WantedItem {
  /** Stable key, for example `episode:12`. */
  key: string;
  title: string;
  mediaKind: MediaKind;
  /** Ids the search command takes, for example the episode id. */
  mediaId: number;
  /** Series, artist or author id. */
  parentId?: number;
  parentTitle?: string;
  seasonNumber?: number;
  monitored: boolean;
  tags: number[];
  qualityProfileId?: number;
  year?: number;
  /** Air or release date. */
  releaseDate?: string;
}

/** What a calendar entry is about. */
export type CalendarKind = 'episode' | 'movie' | 'album' | 'book';
/** Which release a date stands for. Movies have up to three. */
export type CalendarRelease = 'airing' | 'cinema' | 'digital' | 'physical' | 'release';

/** One upcoming (or recent) release from an *arr calendar. */
export interface CalendarEntry {
  /** Stable within the instance, for example `episode:12` or `movie:5:digital`. */
  id: string;
  kind: CalendarKind;
  release: CalendarRelease;
  /** Series, movie, artist or author. */
  title: string;
  /** Episode, album or book title. */
  subtitle: string | null;
  seasonNumber?: number;
  episodeNumber?: number;
  /** An ISO time for airings, `YYYY-MM-DD` for releases that only have a day. */
  date: string;
  allDay: boolean;
  runtimeMinutes: number | null;
  hasFile: boolean;
  monitored: boolean;
  /** First episode of a series or a season. */
  premiere?: 'series' | 'season';
  finale?: 'series' | 'season' | 'midseason';
  year: number | null;
  /** Poster for the image proxy: a TMDB path such as `/abc.jpg`, or `tvdb:/banners/…`. */
  posterPath: string | null;
  /** TMDB id of the movie or series, used to merge duplicates across instances. */
  tmdbId: number | null;
  network: string | null;
  overview: string | null;
}

export interface HistoryEvent {
  at: string;
  type: 'grabbed' | 'imported' | 'failed' | 'other';
  mediaId: number | null;
  downloadId: string | null;
  /** Indexer name as the *arr knows it, on grab events. */
  indexer?: string;
  /** Release size in bytes, on grab events. */
  sizeBytes?: number;
  /** Why the download failed, on failed events. */
  message?: string;
  /** Release name, when the app records one. */
  sourceTitle?: string;
}

/**
 * What a service blocks by file extension itself (capability
 * `extensionBlock`). Download clients hold a free list; Sonarr v4 and Radarr
 * only know fixed groups that are switched on per indexer.
 */
export interface ExtensionBlockStatus {
  style: 'list' | 'groups';
  /** Whether the service acts on the list at all. */
  active: boolean;
  /** Extensions the service blocks now (lowercase, no dot). */
  extensions: string[];
  /** Extensions the service could block at most; absent when any list works. */
  possible?: string[];
  /** SABnzbd: what happens to a download with an unwanted file. */
  action?: 'off' | 'pause' | 'abort';
  /** Groups style: indexers that fail downloads with blocked files, of all that could. */
  indexers?: { covered: number; total: number };
  /** Set when Wardarr must not write, for example SABnzbd in whitelist mode. */
  blocker?: 'whitelist' | 'tooOld' | 'noIndexers';
  /** Product version, for the page. */
  version?: string | null;
}

/**
 * Settings → Download Clients → Failed Download Handling of an *arr app.
 * With `redownload` on, a failed download (also one a download client
 * aborted for a blocked file) goes on the blocklist and the app searches again.
 */
export interface FailedDownloadHandling {
  redownload: boolean;
  /** Completed Download Handling; without it the app never sees the failure. */
  completedHandling: boolean;
}

export interface ExtensionBlockChange {
  /** The complete list Wardarr wants the service to block. */
  extensions: string[];
  /** Entries Wardarr may take away (it added them earlier). */
  remove: string[];
  /** SABnzbd: pause or abort. */
  action?: 'pause' | 'abort';
}

/** A download a service kept out because of a blocked file. */
export interface BlockedDownload {
  /** Download id as the *arr apps know it (SABnzbd nzo_id, torrent hash). */
  downloadId: string;
  name: string;
  /** ISO time. */
  at: string;
  extensions: string[];
  /** The blocked files themselves, as the client names them (path inside the download). */
  files?: string[];
  /** aborted: the client gave up the download; skipped: only the files were left out. */
  outcome: 'aborted' | 'paused' | 'skipped' | 'failed' | 'held';
}

/** A client named the file it blocked in a download, before or after it ended. */
export interface BlockedFileHint {
  /** Download name as the client shows it in its history. */
  name: string;
  file: string;
  /** ISO time the client reported it. */
  at: string;
}

export interface TagInfo {
  id: number;
  label: string;
}

export interface QualityProfileInfo {
  id: number;
  name: string;
}

export type MediaKind = 'episode' | 'movie' | 'album' | 'book' | 'scene' | 'item';

/** A job on a download client. */
export interface DownloadJob {
  id: string;
  name: string;
  state:
    | 'downloading'
    | 'queued'
    | 'paused'
    | 'seeding'
    | 'completed'
    | 'checking'
    | 'failed'
    | 'stalled'
    | 'unknown';
  progress: number;
  sizeBytes: number | null;
  downloadedBytes: number | null;
  speedBytesPerSecond: number | null;
  etaSeconds: number | null;
  category: string | null;
  addedAt: string | null;
  /** Labels or tags set on the job in the client. */
  tags?: string[];
}

/** A playback session on a media server. */
export interface StreamSession {
  id: string;
  user: string;
  title: string;
  subtitle?: string;
  /** `track` is music; `live` is a live TV channel (the programme is the subtitle); `other` is any other video. */
  mediaType: 'movie' | 'episode' | 'track' | 'live' | 'other';
  /**
   * The live TV channel being watched, where the server names it. For a live stream `title` is this name too, so
   * one stay on a channel is one play however many programmes pass; absent when the server does not say.
   */
  channel?: string;
  state: 'playing' | 'paused' | 'buffering';
  progress: number;
  durationMs: number | null;
  positionMs: number | null;
  transcoding: boolean;
  /**
   * Played from outside the server's own network, as far as the server says:
   * Plex reports it, Jellyfin and Emby give the player's address. Undefined
   * when the server does not tell.
   */
  remote?: boolean;
  device?: string;
  client?: string;
  resolution?: string;
  /**
   * The cover of what plays (the show's poster for an episode, the album for a
   * track), as a reference only the same adapter's `artwork()` understands.
   */
  artwork?: string;
  /** The player's address as the server sees it (IPv4 or IPv6, no port). */
  address?: string;
  /** The server's stable id for the player device; survives renames. */
  deviceId?: string;
  /** Operating system or platform of the player ("Android", "tvOS"). */
  platform?: string;
  /** Version of the player app. */
  appVersion?: string;
  /** How the file reaches the player; `transcoding` stays true for both transcodes. */
  playMethod?: PlayMethod;
  /** Bitrate of the file, in kbit/s. */
  sourceKbps?: number;
  /** Bitrate sent to the player right now, in kbit/s. */
  targetKbps?: number;
  /** Container of the file ("mkv"), lowercase. */
  container?: string;
  /** Codecs of the file, lowercase ("hevc", "eac3"). */
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  /** Codecs the server converts to; only while it converts that stream. */
  videoCodecOut?: string;
  audioCodecOut?: string;
  subtitles?: SubtitleMode;
  /** The file's dynamic range when it is not SDR. */
  hdr?: 'hdr10' | 'hdr10+' | 'dv' | 'hlg';
  /**
   * The server's reason for converting is that the player does not support this HDR range, only where the
   * server says so; absent when it does not say (never guessed). It does not say the HDR was tone-mapped: the
   * server may also have converted Dolby Vision to HDR10, or left the HDR out.
   */
  tonemapped?: boolean;
  /** Name of the library on the server. */
  library?: string;
  /** What plays, as the server knows it, to tell plays of the same title apart and match it across servers. */
  item?: SessionItem;
  /**
   * Why the server converts this stream, as far as it says: absent when it does
   * not say (or nothing is converted), never an empty list.
   */
  reasons?: ConvertReason[];
  /** The conversion runs on a graphics card (true) or the processor (false); absent when not said. */
  hardware?: boolean;
  /** How fast the conversion runs, in times real time; below 1 the player starves. Only where the server reports it. */
  speed?: number;
  /**
   * The player takes commands (messages, stop) from the server, as far as the server says.
   * Absent when it does not say; false means a command would be accepted and show nothing.
   */
  controllable?: boolean;
}

/** Why a stream is converted, in the few kinds a person can act on. */
export type ConvertReason =
  | 'container'
  | 'videoCodec'
  | 'audioCodec'
  | 'subtitle'
  | 'videoFormat'
  | 'dynamicRange'
  | 'resolution'
  | 'audioFormat'
  | 'bitrate'
  | 'playbackError'
  | 'other';

export type PlayMethod = 'directPlay' | 'directStream' | 'videoTranscode' | 'audioTranscode';
export type SubtitleMode = 'none' | 'embedded' | 'external' | 'burned';

export interface SessionItem {
  /** The server's id of the item (Plex rating key, Jellyfin/Emby item id). */
  key: string;
  /** Series for an episode, artist for a track. */
  grandparentTitle?: string;
  /** Season name for an episode, album for a track. */
  parentTitle?: string;
  season?: number;
  episode?: number;
  year?: number;
  /** External ids, for the same title on another server. */
  imdb?: string;
  tmdb?: string;
  tvdb?: string;
  /** MusicBrainz id of the track (or recording). */
  mbid?: string;
}

/**
 * What a media server says about its live TV tuners (read on demand, never polled). `tuners` is how many channels
 * it can tune at once; null when it does not say, and then nothing may be concluded from it (a server that
 * streams IPTV without a limit says 0 or nothing, which is "not said", not "none").
 */
export interface LiveTvInfo {
  tuners: number | null;
  /** Some tuner source did not say how many it has, so `tuners` is a floor. */
  atLeast: boolean;
}

/**
 * One play from a server's own record of what was watched (not a running session). Only what the
 * record says is filled in; a field it does not have stays null and is never made up.
 */
export interface HistoricPlay {
  /** ISO time the play started, or the time the server recorded it at. */
  startedAt: string;
  user: string;
  /** The film, the show for an episode, the artist for a track. */
  title: string;
  /** `S01E02 · Name` for an episode, the same form a live session uses. */
  subtitle: string | null;
  mediaType: 'movie' | 'episode' | 'track' | 'other';
  /** Time actually played; null when the record has no play time. */
  playedMs: number | null;
  durationMs: number | null;
  /** Device name and player app, as the record names them. */
  device: string | null;
  app: string | null;
  library: string | null;
  /** The server's id of the item, when the record has one. */
  itemKey: string | null;
  /** All the record says of how it was delivered; `converted` does not say video or audio. */
  delivery: 'directPlay' | 'directStream' | 'converted' | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  imdb: string | null;
  tmdb: string | null;
  tvdb: string | null;
  mbid: string | null;
}

/** A page of a server's play record, oldest first, so a later play never shifts the pages already read. */
export interface HistoryPage {
  plays: HistoricPlay[];
  /** How many plays the record holds, when the server says. */
  total: number | null;
  /** Where the next page starts; null at the end. */
  next: number | null;
}

/**
 * Whether a download client downloads right now, and how fast it may
 * (capability `playbackPause`).
 */
export interface DownloadThrottle {
  /** Every download is paused. */
  paused: boolean;
  /** Minutes until a timed pause ends by itself; null for a pause without a timer, or none. */
  pauseMinutesLeft: number | null;
  /** The speed limit in bytes per second; null without one. */
  speedLimit: number | null;
}

/**
 * Actions on a running stream (capability `sessionControl`). An action the
 * server cannot do is left out, and the page says so instead of failing.
 * Ids are the `StreamSession.id` the adapter itself reported; text is already
 * cleaned (see `cleanMessage`), and the adapter checks both again.
 */
export interface SessionControl {
  /** Shows a message on the player and keeps playing. */
  message?(id: string, text: string): Promise<void>;
  /**
   * Stops the stream; with a reason the viewer sees it as playback stops. If the reason
   * was shown but the stop failed, the error is a `ControlStepError` (`step: 'stop'`).
   */
  end?(id: string, reason?: string): Promise<void>;
}

/** An image read from a service. */
export interface ArtworkImage {
  type: 'image/jpeg' | 'image/png' | 'image/webp';
  body: Uint8Array;
}

export interface IndexerInfo {
  id: number;
  name: string;
  enabled: boolean;
  protocol: 'usenet' | 'torrent' | 'unknown';
  failing: boolean;
  disabledUntil?: string;
  mostRecentFailure?: string;
  /** Site addresses of the indexer, used to spot the same site added twice. */
  urls?: string[];
  privacy?: 'public' | 'semiPrivate' | 'private';
  /** Newznab category ids the indexer offers. */
  categories?: number[];
  /** Prowlarr priority, 1 (first) to 50 (last); 25 is the default. */
  priority?: number;
}

/** Query and grab statistics of one indexer (Prowlarr). */
export interface IndexerStats {
  indexerId: number;
  name: string;
  queries: number;
  grabs: number;
  failedQueries: number;
  failedGrabs: number;
  averageResponseMs: number | null;
  rssQueries?: number;
  authQueries?: number;
  averageGrabResponseMs?: number | null;
}

/** Prowlarr statistics for one time window, per indexer and per calling app. */
export interface IndexerStatsWindow {
  indexers: IndexerStats[];
  /** Calls per user agent, for example `Sonarr/4.0.15`. */
  userAgents: Array<{ agent: string; queries: number; grabs: number }>;
}

/** An app Prowlarr syncs indexers to, with the indexers it receives. */
export interface IndexerApp {
  id: number;
  name: string;
  implementation: string;
  baseUrl: string | null;
  enabled: boolean;
  /** Indexer ids synced to this app. */
  indexerIds: number[];
  /** Prowlarr address as the app reaches it; synced indexers point there. */
  prowlarrUrl?: string | null;
  syncLevel?: 'disabled' | 'addOnly' | 'fullSync';
  /** Categories the app syncs; indexers without any of them are not synced. */
  syncCategories?: number[];
}

/** An indexer as it is set up inside an *arr app (Sonarr, Radarr, ...). */
export interface ArrIndexerInfo {
  id: number;
  name: string;
  /** For example `Torznab` or `Newznab`. */
  implementation: string;
  protocol: 'usenet' | 'torrent' | 'unknown';
  /** Site or Prowlarr proxy address from the indexer settings. */
  baseUrl: string | null;
  enableRss: boolean;
  enableAutomaticSearch: boolean;
  enableInteractiveSearch: boolean;
  priority: number | null;
  tags: number[];
}

/**
 * Where a title stands for one quality. `declined` and `failed` come from its
 * latest request when nothing of it is in the library, so Discover says the
 * same as Requests; a new request is still possible then.
 */
export type MediaAvailability =
  'unknown' | 'requested' | 'processing' | 'partial' | 'available' | 'declined' | 'failed';

/** A title on a Discover list (Seerr). Music is never included. */
export interface DiscoverItem {
  /** TMDB id. */
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  title: string;
  year: number | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  rating: number | null;
  status: MediaAvailability;
  status4k: MediaAvailability;
}

export interface DiscoverPage {
  page: number;
  totalPages: number;
  results: DiscoverItem[];
}

export interface DiscoverDetails extends DiscoverItem {
  /** Seasons of a series, without specials. */
  seasons: Array<{
    seasonNumber: number;
    name: string;
    episodeCount: number;
    status: MediaAvailability;
    status4k: MediaAvailability;
  }>;
  tvdbId: number | null;
}

/** An *arr server Seerr can send requests to. */
export interface RequestServer {
  id: number;
  name: string;
  type: 'radarr' | 'sonarr';
  is4k: boolean;
  isDefault: boolean;
  profiles: Array<{ id: number; name: string }>;
  rootFolders: string[];
  defaultProfileId: number | null;
  defaultRootFolder: string | null;
}

export type RequestStatus = 'pending' | 'approved' | 'declined' | 'failed' | 'completed';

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
  mediaStatus: MediaAvailability;
}

export interface RequestFilter {
  status?: 'all' | 'pending' | 'approved' | 'processing' | 'available' | 'failed' | 'declined';
  requestedBy?: number;
  take: number;
  skip: number;
}

export interface NewRequest {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  tvdbId?: number;
  seasons?: number[] | 'all';
  is4k: boolean;
  serverId?: number;
  profileId?: number;
  rootFolder?: string;
}

export interface RequestEdit {
  seasons?: number[];
  is4k?: boolean;
  serverId?: number;
  profileId?: number;
  rootFolder?: string;
}

export interface ExternalUser {
  id: number;
  name: string;
  /** Names to match against Wardarr users, for example the Plex or Jellyfin user name. */
  aliases: string[];
}

/** Library statistics of a media server. */
export interface LibraryStats {
  id: string;
  name: string;
  kind: 'movie' | 'show' | 'music' | 'other';
  items: number;
  /** Movies or episodes counted for size, resolution and codec. */
  files: number;
  sizeBytes: number | null;
  resolutions: Record<string, number>;
  videoCodecs: Record<string, number>;
  /** The title list ended early (it ran out of pages): what was read is not all of it. */
  truncated?: boolean;
}

/** What a transcode worker does: convert files or check that they play. */
export type TranscodeWorkKind = 'transcode' | 'healthCheck';

/** One worker on a transcode node (Tdarr). */
export interface TranscodeWorker {
  id: string;
  kind: TranscodeWorkKind;
  gpu: boolean;
  /** Path of the file being worked on, as the service reports it. */
  file: string | null;
  /** 0-1. */
  progress: number;
  fps: number | null;
  /** Remaining time as the service reports it, for example `0:12:03`. */
  eta: string | null;
  /** Current step, for example the plugin or flow step that runs. */
  step: string | null;
  /** When the job started. */
  startedAt: string | null;
  originalBytes: number | null;
  /** Expected size of the output, while the job runs. */
  estimatedBytes: number | null;
}

/** Worker slots of a node per kind of work. */
export interface TranscodeWorkerLimits {
  transcodeCpu: number;
  transcodeGpu: number;
  healthCheckCpu: number;
  healthCheckGpu: number;
}

/** A machine that runs transcode workers for a server (a Tdarr node). */
export interface TranscodeNode {
  id: string;
  name: string;
  paused: boolean;
  workers: TranscodeWorker[];
  limits: TranscodeWorkerLimits;
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
}

/** Totals of a transcode server. Counters cover the whole library. */
export interface TranscodeTotals {
  files: number;
  transcodes: number;
  healthChecks: number;
  /** Space saved by transcodes so far; negative when files grew. */
  savedBytes: number;
  queued: { transcode: number; healthCheck: number };
  /** Transcoded or not required, healthy. */
  done: { transcode: number; healthCheck: number };
  /** Errors and cancelled jobs. */
  failed: { transcode: number; healthCheck: number };
}

/** What a transcode server is doing right now (capability `transcoding`). */
export interface TranscodeStatus {
  nodes: TranscodeNode[];
  totals: TranscodeTotals | null;
}

/** A library a transcode server watches, with its own totals when known. */
export interface TranscodeLibrary {
  id: string;
  name: string;
  folder: string | null;
  files: number | null;
  transcodes: number | null;
  healthChecks: number | null;
  savedBytes: number | null;
  /**
   * What Tdarr's library statistics (its "pies") say about the files; `null`
   * when Tdarr did not report them (see `statsUnavailable`), never an empty
   * set that reads as "nothing".
   */
  stats: TranscodeLibraryStats | null;
  /**
   * Why `stats` is missing: Tdarr is too old to report them, answered without
   * any, or could not be read.
   */
  statsUnavailable: 'version' | 'unreported' | 'read' | null;
  /** The names of the fields Tdarr sent when no statistics could be read; names only, never values. */
  statsFields: string[];
}

/** One slice of a library statistic: a codec, a container, a resolution or a status. */
export interface TranscodeSlice {
  name: string;
  count: number;
  /** Everything beyond the largest slices, folded together by the adapter. */
  other?: boolean;
}

/** A status slice, with what Wardarr made of Tdarr's wording. */
export interface TranscodeStatusSlice extends TranscodeSlice {
  /** `cancelled` is a choice, not a failure; `held` is on hold or pending. */
  state: 'done' | 'notRequired' | 'queued' | 'held' | 'failed' | 'cancelled' | 'other';
}

/**
 * A library's statistics. Each part is `null` when Tdarr did not send that
 * statistic: unknown stays unknown.
 */
export interface TranscodeLibraryStats {
  transcodeStatus: TranscodeStatusSlice[] | null;
  healthStatus: TranscodeStatusSlice[] | null;
  videoCodecs: TranscodeSlice[] | null;
  videoContainers: TranscodeSlice[] | null;
  videoResolutions: TranscodeSlice[] | null;
  audioCodecs: TranscodeSlice[] | null;
  /** Statistics Tdarr sent that Wardarr does not know and left out. */
  skipped: number;
  /** Names (`group.name`, bounded) of lists with data that Wardarr does not know; names only. */
  unknown: string[];
}

/** A file whose transcode or health check failed. */
export interface TranscodeFailure {
  file: string;
  kind: TranscodeWorkKind;
  /** `error` or `cancelled`. */
  outcome: 'error' | 'cancelled';
  at: string | null;
  sizeBytes: number | null;
}

/** What a reported connection between two services is for (stack map). */
export type LinkKind = 'indexers' | 'downloads' | 'requests' | 'subtitles' | 'mediaServer' | 'libraryUpdate';

/**
 * A connection a service reports to another service, for example a download
 * client configured in Sonarr. Wardarr matches it to a connected instance.
 */
export interface ServiceLink {
  kind: LinkKind;
  /** Wardarr adapter ids the other side can be, most likely first. Empty when unknown. */
  products: string[];
  /** Implementation as the service names it, for example `QBittorrent`. */
  implementation: string;
  /** Name the link has in the service. */
  name: string;
  /** Address configured in the service, without credentials. */
  url: string | null;
  enabled: boolean;
  /** Ids of the indexers a Prowlarr app receives. */
  indexerIds?: number[];
  is4k?: boolean;
}

/** A folder a service reads or writes, with the space of its disk when known. */
export interface StorageFolder {
  path: string;
  /** `media`: *arr root folder, `downloads`: download client folder, `library`: media server library. */
  use: 'media' | 'downloads' | 'library';
  kind?: 'movie' | 'show' | 'music' | 'book' | 'other';
  /** Library or folder name, when the service gives one. */
  name?: string;
  freeBytes: number | null;
  totalBytes: number | null;
  /** Mount point the space figures belong to, when the service reports one. */
  mount?: string;
  accessible?: boolean;
}

/** Everything a service reports about its neighbours. */
export interface ServiceTopology {
  links: ServiceLink[];
  folders: StorageFolder[];
}

export interface SettingsEntry {
  key: string;
  value: string | number | boolean | null;
  secret: boolean;
}

export interface SettingsSection {
  id: string;
  entries: SettingsEntry[];
}

export interface AdapterInstance {
  /** Checks reachability and credentials. Throws AdapterError on failure. */
  testConnection(): Promise<ConnectionInfo>;
  /** Health messages of the service, normalized into issue signals. */
  health?(): Promise<Signal[]>;
  /** Full *arr queue, including entries without a library match. */
  queue?(): Promise<QueueItem[]>;
  downloads?(): Promise<DownloadJob[]>;
  sessions?(): Promise<StreamSession[]>;
  /** The live TV tuners of a media server; throws when the server cannot say. */
  liveTv?(): Promise<LiveTvInfo>;

  /**
   * Reads one page of the server's own record of past plays, oldest first, from position `from`: 0 for the
   * first page, then the `next` the page before gave (a count of plays, or a row number; the caller does not
   * tell them apart). Capability `sessions`. Absent when the server keeps no such record.
   */
  playHistory?(from: number, limit: number): Promise<HistoryPage>;
  /** What can be done to a running stream (capability `sessionControl`). */
  control?: SessionControl;
  /** Reads the cover a session's `artwork` names, small enough for a list. */
  artwork?(ref: string): Promise<ArtworkImage>;
  /**
   * Reads the profile picture of an account, by the account name plays record (`StreamSession.user`).
   * Throws `notFound` when the account has none.
   */
  avatar?(account: string): Promise<ArtworkImage>;
  indexers?(): Promise<IndexerInfo[]>;
  testIndexer?(indexerId: number): Promise<{ ok: boolean; message?: string }>;
  // Queue actions (capability `queueActions`).
  /** Removes a queue record. Removing one record of a season pack removes the whole download. */
  removeQueueItem?(queueId: number, opts: { removeFromClient: boolean; blocklist: boolean }): Promise<void>;
  // Manual import (capability `manualImport`).
  importPreview?(downloadId: string): Promise<ImportPreviewFile[]>;
  importFiles?(downloadId: string, files: ImportPreviewFile[]): Promise<void>;
  // Wanted lists and searches (capabilities `wanted`, `search`, `history`).
  /**
   * Reads up to `max` titles of a wanted list. `onRequest` runs before every
   * API call, so callers can count paged reads against a budget.
   */
  wanted?(list: 'missing' | 'cutoff', opts: WantedOptions): Promise<WantedItem[]>;
  search?(target: SearchTarget): Promise<void>;
  /**
   * Asks the indexers for the releases of one title (an interactive search),
   * in the order the app prefers them. Only single-title targets and seasons.
   */
  releases?(target: SearchTarget): Promise<ReleaseCandidate[]>;
  /** Grabs a release from the last `releases` call of the same title. */
  grabRelease?(release: Pick<ReleaseCandidate, 'guid' | 'indexerId'>): Promise<void>;
  historySince?(since: string): Promise<HistoryEvent[]>;
  /** Releases between two ISO times, monitored titles only (capability `calendar`). */
  calendar?(start: string, end: string): Promise<CalendarEntry[]>;
  tags?(): Promise<TagInfo[]>;
  qualityProfiles?(): Promise<QualityProfileInfo[]>;
  // Prowlarr (capability `indexers`).
  indexerStats?(): Promise<IndexerStats[]>;
  indexerApps?(): Promise<IndexerApp[]>;
  /** Statistics for one time window (ISO dates). */
  indexerStatsWindow?(start: string, end: string): Promise<IndexerStatsWindow>;
  // *arr apps: the indexers set up in the app itself, synced or added by hand.
  arrIndexers?(): Promise<ArrIndexerInfo[]>;
  /**
   * Sets the priority of one indexer (1 first to 50 last), in Prowlarr or in an
   * *arr app. Everything else of the indexer stays as it is, and the indexer is
   * not tested, so a site that is down right now does not block the change.
   */
  setIndexerPriority?(indexerId: number, priority: number): Promise<void>;
  // Seerr (capabilities `discover`, `requests`). `asUser` is the Seerr user id
  // the request is made for (X-API-User); without it the API key owner acts.
  discover?(list: 'trending' | 'movies' | 'tv', page: number, asUser?: number): Promise<DiscoverPage>;
  searchMedia?(query: string, page: number, asUser?: number): Promise<DiscoverPage>;
  mediaDetails?(mediaType: 'movie' | 'tv', tmdbId: number, asUser?: number): Promise<DiscoverDetails>;
  requestServers?(): Promise<RequestServer[]>;
  requests?(filter: RequestFilter): Promise<{ total: number; results: MediaRequest[] }>;
  createRequest?(req: NewRequest, asUser?: number): Promise<MediaRequest>;
  setRequestStatus?(id: number, status: 'approve' | 'decline'): Promise<MediaRequest>;
  editRequest?(id: number, edit: RequestEdit): Promise<MediaRequest>;
  retryRequest?(id: number): Promise<MediaRequest>;
  users?(): Promise<ExternalUser[]>;
  // Media servers (capability `library`).
  /**
   * Counts every library. With `onTitles` the titles met on the way (a movie, a
   * series with its episodes) are handed over in batches, so the catalog fills
   * from the one read that counts, and nothing is read twice.
   */
  libraries?(onTitles?: (titles: CatalogEntry[]) => void): Promise<LibraryStats[]>;
  // Transcode servers (capability `transcoding`).
  transcoding?(): Promise<TranscodeStatus>;
  transcodeLibraries?(): Promise<TranscodeLibrary[]>;
  transcodeFailures?(limit: number): Promise<TranscodeFailure[]>;
  /** The nodes of a transcode server alone, cheaper than `transcoding`. */
  transcodeNodes?(): Promise<TranscodeNode[]>;
  /** Pauses or resumes one node of a transcode server (capability `playbackPause`). */
  setNodePaused?(nodeId: string, paused: boolean): Promise<void>;
  // Download clients.
  /** Pause state and speed limit (capability `playbackPause`). */
  downloadThrottle?(): Promise<DownloadThrottle>;
  /**
   * Pauses every download. With `minutes` the client resumes by itself after
   * that time, so a pause never outlives Wardarr by long.
   */
  pauseDownloads?(minutes?: number): Promise<void>;
  resumeDownloads?(): Promise<void>;
  /** Sets the speed limit in bytes per second; null takes it away. */
  setSpeedLimit?(bytesPerSecond: number | null): Promise<void>;
  removeDownload?(jobId: string, opts: { deleteFiles: boolean }): Promise<void>;
  /** Read-only settings. Secrets must already be masked. */
  settings?(): Promise<SettingsSection[]>;
  /** Mounts and root folders with their free space (capability `storage`). */
  storage?(): Promise<DiskReport>;
  /** Custom formats, quality profiles, sizes and naming (capability `trashSync`). */
  profileSync?: ProfileSyncApi;
  /**
   * Every file with its custom formats, the profiles' scores and what the
   * file contains (capability `qualityScore`). Heavy: one call per series in
   * Sonarr, so it runs in the background.
   */
  qualityScan?(onProgress?: QualityScanProgress): Promise<QualityScan>;
  /**
   * Searches a better release for these files (capability `qualityScore`).
   * Returns how many episodes or movies the search covers.
   */
  qualitySearch?(files: QualitySearchFile[]): Promise<number>;
  /** Connections and folders for the stack map. Parts that fail are left out. */
  topology?(): Promise<ServiceTopology>;
  // Gatekeeper (capability `extensionBlock`).
  extensionBlock?(): Promise<ExtensionBlockStatus>;
  setExtensionBlock?(change: ExtensionBlockChange): Promise<ExtensionBlockStatus>;
  /** Downloads the service kept out since an ISO time, newest first. */
  blockedDownloads?(since: string): Promise<BlockedDownload[]>;
  /**
   * File names the client reported for blocked downloads, for clients that keep
   * them apart from the download (SABnzbd only names them in its short warnings list).
   */
  blockedFiles?(): Promise<BlockedFileHint[]>;
  /** Empties the client's own warnings list (SABnzbd keeps it until a restart). */
  clearWarnings?(): Promise<void>;
  /** Whether an *arr app blocklists a failed download and searches again. */
  failedDownloadHandling?(): Promise<FailedDownloadHandling>;
  setFailedDownloadHandling?(redownload: boolean): Promise<FailedDownloadHandling>;
  /** Deep link into the service UI. */
  webUrl?(target?: { kind: 'indexer' | 'queue' | 'settings' | 'system'; id?: string | number }): string;
}

export interface AdapterDefinition<C = Record<string, unknown>> {
  /** Stable id, lowercase, used in the database. */
  id: string;
  /** Product name shown in the UI. */
  name: string;
  category: AdapterCategory;
  lifecycle: AdapterLifecycle;
  /** Public project homepage. */
  homepage: string;
  fields: CredentialField[];
  credentials: z.ZodType<C>;
  capabilities: readonly Capability[];
  /** Media kind of queue entries, for labels. */
  mediaKind?: MediaKind;
  create(ctx: AdapterContext<C>): AdapterInstance;
}

/** Helper that keeps the generic credential type when defining an adapter. */
export function defineAdapter<C>(def: AdapterDefinition<C>): AdapterDefinition<C> {
  for (const cap of def.capabilities) {
    if (!(CAPABILITIES as readonly string[]).includes(cap)) {
      throw new Error(`Adapter ${def.id} declares unknown capability ${cap}`);
    }
  }
  return def;
}

export type AdapterErrorKind =
  'unreachable' | 'timeout' | 'unauthorized' | 'notFound' | 'badResponse' | 'blocked' | 'unsupported';

/** Error type adapters throw, so callers can classify failures. */
export class AdapterError extends Error {
  readonly kind: AdapterErrorKind;
  readonly status?: number;
  constructor(kind: AdapterErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'AdapterError';
    this.kind = kind;
    this.status = status;
  }
}

/** A command that did part of its work: the viewer already saw the message, the stop failed. */
export class ControlStepError extends AdapterError {
  readonly step = 'stop' as const;
  constructor(cause: AdapterError) {
    super(cause.kind, cause.message, cause.status);
    this.name = 'ControlStepError';
  }
}
