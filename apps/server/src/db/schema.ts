// Database schema. Migrations in ../../drizzle are generated from this file.
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  displayName: text('display_name'),
  role: text('role', { enum: ['admin', 'user'] }).notNull(),
  disabled: integer('disabled', { mode: 'boolean' }).notNull().default(false),
  /** UI preferences such as language and theme, as JSON. */
  preferences: text('preferences', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: text('created_at').notNull().default(now),
});

/**
 * Login methods of a user. `local` stores an argon2id hash; OIDC will add
 * rows with provider `oidc` and the subject claim, without schema changes.
 */
export const authIdentities = sqliteTable(
  'auth_identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    passwordHash: text('password_hash'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('auth_identities_provider_subject').on(t.provider, t.subject)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    /** SHA-256 of the session token; the token itself is never stored. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

export const instances = sqliteTable('instances', {
  id: text('id').primaryKey(),
  adapter: text('adapter').notNull(),
  name: text('name').notNull().unique(),
  baseUrl: text('base_url').notNull(),
  /** Non-secret credential fields as JSON. */
  publicFields: text('public_fields', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  /** Secret credential fields, AES-256-GCM encrypted JSON. */
  secretFields: text('secret_fields'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  allowInsecureTls: integer('allow_insecure_tls', { mode: 'boolean' }).notNull().default(false),
  /** Per-instance options such as poll interval and timeout. */
  options: text('options', { mode: 'json' })
    .$type<{ pollIntervalSeconds?: number; timeoutMs?: number }>()
    .notNull()
    .default({}),
  sortOrder: integer('sort_order').notNull().default(0),
  /** SHA-256 of the media server's webhook token; the token itself is shown once and never kept. */
  webhookTokenHash: text('webhook_token_hash'),
  webhookCreatedAt: text('webhook_created_at'),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
});

export const issues = sqliteTable(
  'issues',
  {
    fingerprint: text('fingerprint').primaryKey(),
    status: text('status', { enum: ['open', 'resolved'] }).notNull(),
    origin: text('origin', { enum: ['service', 'wardarr'] }).notNull(),
    severity: text('severity', { enum: ['critical', 'warning', 'info'] }).notNull(),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    resolvedAt: text('resolved_at'),
    mutedUntil: text('muted_until'),
    mutedForever: integer('muted_forever', { mode: 'boolean' }).notNull().default(false),
    /** The full group as JSON. */
    group: text('group_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (t) => [index('issues_status').on(t.status)],
);

export const issueEvents = sqliteTable(
  'issue_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fingerprint: text('fingerprint').notNull(),
    type: text('type').notNull(),
    severity: text('severity').notNull(),
    at: text('at').notNull(),
    actorUserId: text('actor_user_id'),
  },
  (t) => [index('issue_events_fingerprint').on(t.fingerprint, t.at)],
);

/** Settings and remembered state of a feature (cleaner, hunting) per instance. */
export const featureSettings = sqliteTable(
  'feature_settings',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    feature: text('feature').notNull(),
    config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    state: text('state', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [uniqueIndex('feature_settings_instance_feature').on(t.instanceId, t.feature)],
);

/** Every decision and action of the Queue Cleaner, with its rule and reason. */
export const cleanerHistory = sqliteTable(
  'cleaner_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id').notNull(),
    at: text('at').notNull(),
    downloadKey: text('download_key').notNull(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    rule: text('rule').notNull(),
    reason: text('reason', { mode: 'json' })
      .$type<{ key: string; params?: Record<string, string | number> }>()
      .notNull(),
    dryRun: integer('dry_run', { mode: 'boolean' }).notNull(),
    ok: integer('ok', { mode: 'boolean' }).notNull(),
    error: text('error'),
    actorUserId: text('actor_user_id'),
  },
  (t) => [index('cleaner_history_instance_at').on(t.instanceId, t.at)],
);

/** Searches started by Hunting and their result from the *arr history. */
export const huntSearches = sqliteTable(
  'hunt_searches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id').notNull(),
    key: text('key').notNull(),
    itemKeys: text('item_keys', { mode: 'json' }).$type<string[]>().notNull(),
    title: text('title').notNull(),
    list: text('list', { enum: ['missing', 'cutoff'] }).notNull(),
    mediaIds: text('media_ids', { mode: 'json' }).$type<number[]>().notNull(),
    reason: text('reason', { mode: 'json' })
      .$type<{ key: string; params?: Record<string, string | number> }>()
      .notNull(),
    at: text('at').notNull(),
    manual: integer('manual', { mode: 'boolean' }).notNull().default(false),
    result: text('result', { enum: ['pending', 'nothing', 'grabbed', 'imported', 'failed'] }).notNull(),
  },
  (t) => [
    index('hunt_searches_instance_at').on(t.instanceId, t.at),
    index('hunt_searches_instance_key').on(t.instanceId, t.key),
  ],
);

/** Titles the user excluded from Hunting. */
export const huntExclusions = sqliteTable(
  'hunt_exclusions',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    title: text('title').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('hunt_exclusions_instance_key').on(t.instanceId, t.key)],
);

/**
 * Plays seen on media servers. Wardarr records them from the session polls;
 * a play ends when its session is gone.
 */
export const streamHistory = sqliteTable(
  'stream_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id').notNull(),
    sessionId: text('session_id').notNull(),
    user: text('user').notNull(),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    mediaType: text('media_type').notNull(),
    startedAt: text('started_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    endedAt: text('ended_at'),
    /** Time seen playing, from the polls. */
    playedMs: integer('played_ms').notNull().default(0),
    durationMs: integer('duration_ms'),
    /** Furthest position seen, in percent. */
    progress: integer('progress').notNull().default(0),
    transcoding: integer('transcoding', { mode: 'boolean' }).notNull().default(false),
    resolution: text('resolution'),
    client: text('client'),
    /** `live` for plays Wardarr watched, `import` for rows brought in from older history. */
    source: text('source').notNull().default('live'),
    /** The import that brought this play in (`history_imports.id`); null for a play Wardarr watched. */
    importId: integer('import_id'),
    /** What played, and on which device: shared rows, so a play stays small. */
    itemRef: integer('item_ref'),
    deviceRef: integer('device_ref'),
    /** The player's address as the privacy setting keeps it (full, shortened or a keyed hash). */
    address: text('address'),
    /** directPlay, directStream, videoTranscode or audioTranscode: the heaviest one seen. */
    playMethod: text('play_method'),
    /** Bitrate of the file and the highest sent to the player, in kbit/s. */
    sourceKbps: integer('source_kbps'),
    peakKbps: integer('peak_kbps'),
    container: text('container'),
    videoCodec: text('video_codec'),
    audioCodec: text('audio_codec'),
    audioChannels: integer('audio_channels'),
    /** What the server converted to, when it converted. */
    videoCodecOut: text('video_codec_out'),
    audioCodecOut: text('audio_codec_out'),
    subtitles: text('subtitles'),
    hdr: text('hdr'),
    tonemapped: integer('tonemapped', { mode: 'boolean' }),
    library: text('library'),
    /** The live TV channel, for plays of media type `live` when the server names it; null otherwise (unknown, not "no channel"). */
    channel: text('channel'),
    /**
     * Where the player was, looked up while the address was in memory (`geoFields`):
     * the kind of address, country code, region, town, coordinates rounded to
     * 0.01°, the database's accuracy radius, the network and whether it rents out servers.
     */
    geoKind: text('geo_kind'),
    country: text('country'),
    region: text('region'),
    city: text('city'),
    lat: real('lat'),
    lon: real('lon'),
    accuracyKm: integer('accuracy_km'),
    asn: integer('asn'),
    network: text('network'),
    hosting: integer('hosting', { mode: 'boolean' }),
  },
  (t) => [
    index('stream_history_started').on(t.startedAt),
    index('stream_history_open').on(t.instanceId, t.endedAt),
    index('stream_history_user').on(t.user, t.startedAt),
    index('stream_history_device').on(t.deviceRef, t.startedAt),
    index('stream_history_item').on(t.itemRef),
    // Music and live TV are read apart from films and shows: by kind, then by time.
    index('stream_history_kind').on(t.mediaType, t.startedAt),

    // Only imported plays are in it: a roll-back and the coverage chart read it, a live play costs nothing.
    index('stream_history_import')
      .on(t.importId, t.startedAt)
      .where(sql`import_id is not null`),
  ],
);

/**
 * One import of older history: where it came from, how far it got and what it found. The file an upload
 * is read from lives in the data directory under a name made from `id` and is deleted when the import
 * ends. Kept for good (a few hundred bytes a row): it is the record of what a roll-back would undo.
 */
export const historyImports = sqliteTable(
  'history_imports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** `server`: read from the media server's own record. `file`: Wardarr's import format. */
    source: text('source', { enum: ['server', 'file'] }).notNull(),
    /** The connection the plays are recorded under. */
    instanceId: text('instance_id').notNull(),
    /** A name for the list: the server's name, or the file name as it was sent (text only, never a path). */
    label: text('label').notNull(),
    status: text('status', {
      enum: [
        'scanning',
        'setup',
        'ready',
        'running',
        'paused',
        'rollingBack',
        'done',
        'failed',
        'rolledBack',
      ],
    }).notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    finishedAt: text('finished_at'),
    actor: text('actor'),
    /** Rows of the source read so far (the scan, then the run), and how many it holds when known. */
    cursor: integer('cursor').notNull().default(0),
    total: integer('total'),
    added: integer('added').notNull().default(0),
    duplicates: integer('duplicates').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    /** What the scan found: counts, range, users, months. Small and bounded. */
    preview: text('preview', { mode: 'json' }).$type<Record<string, unknown>>(),
    /** Source name to account name, set by the person in the preview. */
    mapping: text('mapping', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    /** Accounts the import brought in that Wardarr had not seen, so a roll-back can take them out again. */
    newAccounts: text('new_accounts', { mode: 'json' }).$type<string[]>().notNull().default([]),
    error: text('error', { mode: 'json' }).$type<{ code: string; detail?: string[] }>(),
    /** How to read the file, as chosen: the table of a database, which column is which field, the date format, the zone. */
    options: text('options', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    /** What the file turned out to be: its kind, the column names it uses, the tables of a database. Small and bounded. */
    sourceInfo: text('source_info', { mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (t) => [index('history_imports_created').on(t.createdAt)],
);

/** What was played, once per item and server: titles, episode numbers and ids that match across servers. */
export const streamItems = sqliteTable(
  'stream_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id').notNull(),
    itemKey: text('item_key').notNull(),
    mediaType: text('media_type').notNull(),
    title: text('title').notNull(),
    grandparentTitle: text('grandparent_title'),
    parentTitle: text('parent_title'),
    season: integer('season'),
    episode: integer('episode'),
    year: integer('year'),
    imdb: text('imdb'),
    tmdb: text('tmdb'),
    tvdb: text('tvdb'),
    mbid: text('mbid'),
  },
  (t) => [
    uniqueIndex('stream_items_instance_key').on(t.instanceId, t.itemKey),
    index('stream_items_tmdb').on(t.tmdb),
    index('stream_items_imdb').on(t.imdb),
  ],
);

/** Players seen on a server, once per device. A rename or an app update changes the row, not the history. */
export const streamDevices = sqliteTable(
  'stream_devices',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id').notNull(),
    /** The server's device id; without one, the device and app name together. */
    deviceKey: text('device_key').notNull(),
    name: text('name').notNull(),
    client: text('client'),
    platform: text('platform'),
    appVersion: text('app_version'),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (t) => [uniqueIndex('stream_devices_instance_key').on(t.instanceId, t.deviceKey)],
);

/**
 * One measurement per minute of a play: what was sent, and whether it played,
 * paused or buffered. Rolled up by the hour, then deleted after a few days.
 */
export const streamSamples = sqliteTable(
  'stream_samples',
  {
    playId: integer('play_id').notNull(),
    /** Whole minutes since 1970 (UTC). */
    minute: integer('minute').notNull(),
    kbps: integer('kbps'),
    /** 0 playing, 1 paused, 2 buffering. */
    state: integer('state').notNull(),
    /** 0 direct play, 1 direct stream, 2 audio transcode, 3 video transcode; null when the server did not say. */
    method: integer('method'),
    positionS: integer('position_s'),
  },
  (t) => [primaryKey({ columns: [t.playId, t.minute] }), index('stream_samples_minute').on(t.minute)],
);

/** Samples folded into one row per server and hour; these stay when the samples are gone. */
export const streamHourly = sqliteTable(
  'stream_hourly',
  {
    instanceId: text('instance_id').notNull(),
    /** Whole hours since 1970 (UTC). */
    hour: integer('hour').notNull(),
    /** Stream-minutes in the hour, by how they were delivered. */
    directPlayMin: integer('direct_play_min').notNull().default(0),
    directStreamMin: integer('direct_stream_min').notNull().default(0),
    transcodeMin: integer('transcode_min').notNull().default(0),
    bufferingMin: integer('buffering_min').notNull().default(0),
    /** Sum of the measured kbit/s over `kbpsN` minutes: divide for the average. */
    kbpsSum: integer('kbps_sum').notNull().default(0),
    kbpsN: integer('kbps_n').notNull().default(0),
    peakKbps: integer('peak_kbps').notNull().default(0),
    /** The most streams at once in any minute of the hour. */
    peakStreams: integer('peak_streams').notNull().default(0),
    /**
     * What all streams sent together in the busiest minute of the hour, and the part of that load which
     * was not known to stay at home (what the upload carries); and the kbit/s summed over the minutes of
     * plays that were at home, and how many minutes of plays at home that is. Null for hours folded before Wardarr kept them: unknown, not zero.
     */
    peakTotalKbps: integer('peak_total_kbps'),
    awayPeakKbps: integer('away_peak_kbps'),
    homeKbpsSum: integer('home_kbps_sum'),
    homeKbpsN: integer('home_kbps_n'),
  },
  (t) => [primaryKey({ columns: [t.instanceId, t.hour] }), index('stream_hourly_hour').on(t.hour)],
);

/**
 * What live TV needed in each hour, folded from the per-minute samples of live plays like `stream_hourly`. An hour
 * with no live stream has no row (the samples say nothing happened, so a missing row is quiet, not unknown, wherever
 * Wardarr was recording at all).
 */
export const streamLiveHourly = sqliteTable(
  'stream_live_hourly',
  {
    instanceId: text('instance_id').notNull(),
    /** Whole hours since 1970 (UTC). */
    hour: integer('hour').notNull(),
    /** The most live streams at once in any minute of the hour. */
    peakStreams: integer('peak_streams').notNull(),
    /**
     * The most different channels at once in any minute: viewers of one channel share a tuner, so this, not the
     * number of streams, is what asks for tuners. A stream whose channel the server did not name counts as a
     * channel of its own, so the number is a ceiling then, and `unnamed` says so.
     */
    peakChannels: integer('peak_channels').notNull(),
    unnamed: integer('unnamed', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.instanceId, t.hour] }), index('stream_live_hourly_hour').on(t.hour)],
);

/** What the upload speed is, for the headroom view. A single row with id 1; kept for good. */
export const deliverySettings = sqliteTable('delivery_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/** How long Wardarr keeps plays and measurements. A single row with id 1. */
export const streamSettings = sqliteTable('stream_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * A person who watches: one or more accounts on media servers (and a Seerr
 * user), under one name. Tiny and kept for good; plays are not changed by
 * linking, the join is made when asked.
 */
export const viewers = sqliteTable('viewers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull().default(now),
});

/**
 * An account of a viewer: the name a media server shows (`stream_history.user`,
 * per connection) or a Seerr user (its id as text). Each account belongs to
 * exactly one viewer. The unique index is the account → viewer lookup a play
 * is joined through; the other one is the way back.
 */
export const viewerAccounts = sqliteTable(
  'viewer_accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    viewerId: integer('viewer_id').notNull(),
    kind: text('kind', { enum: ['media', 'seerr'] }).notNull(),
    instanceId: text('instance_id').notNull(),
    account: text('account').notNull(),
    /** Seerr: the user's display name. */
    label: text('label'),
    email: text('email'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('viewer_accounts_account').on(t.kind, t.instanceId, t.account),
    index('viewer_accounts_viewer').on(t.viewerId),
  ],
);

/** What a person decided about who is who, so any of it can be undone. */
export const viewerChanges = sqliteTable(
  'viewer_changes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    kind: text('kind', { enum: ['merge', 'unlink', 'linkSeerr', 'rename', 'apart'] }).notNull(),
    /** The user who did it. */
    actor: text('actor'),
    /** The names it was about (`names`) for the list, and the ids before and after, which undo needs. */
    data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    undoneAt: text('undone_at'),
  },
  (t) => [index('viewer_changes_at').on(t.at)],
);

/** Pairs of accounts a person said are not the same: they are not suggested again. */
export const viewerApart = sqliteTable(
  'viewer_apart',
  {
    a: text('a').notNull(),
    b: text('b').notNull(),
    at: text('at').notNull(),
    /** The change that made it. A pair can be recorded by several changes; undo takes back only its own. */
    changeId: integer('change_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.a, t.b, t.changeId] }), index('viewer_apart_change').on(t.changeId)],
);

/** Which plays were folded into viewers: everything with a higher id still needs its accounts looked up. */
export const viewerState = sqliteTable('viewer_state', {
  id: integer('id').primaryKey(),
  syncedPlayId: integer('synced_play_id').notNull().default(0),
});

/** Which Seerr user a Wardarr user requests as. */
export const requestLinks = sqliteTable(
  'request_links',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    externalId: integer('external_id').notNull(),
    externalName: text('external_name').notNull(),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [uniqueIndex('request_links_user_instance').on(t.userId, t.instanceId)],
);

/** Where Wardarr sends notifications, and which events it sends there. */
export const notificationChannels = sqliteTable('notification_channels', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  kind: text('kind', { enum: ['webhook', 'discord', 'ntfy', 'gotify', 'telegram', 'email'] }).notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** Non-secret settings such as the server address or topic. */
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  /** Secret settings (tokens, webhook URLs), AES-256-GCM encrypted JSON. */
  secret: text('secret'),
  events: text('events', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  language: text('language').notNull().default('en'),
  lastSentAt: text('last_sent_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
});

/** Cached TRaSH Guides JSON files, by path below the product folder (`radarr/cf/x.json`). */
export const trashFiles = sqliteTable('trash_files', {
  path: text('path').primaryKey(),
  /** Git blob id, so unchanged files are not downloaded again. */
  sha: text('sha').notNull(),
  content: text('content', { mode: 'json' }).$type<unknown>().notNull(),
});

/** State of the TRaSH Guides sync: guide version, settings, changelog. */
export const trashMeta = sqliteTable('trash_meta', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).$type<unknown>().notNull(),
  updatedAt: text('updated_at').notNull().default(now),
});

/** Templates: which TRaSH profiles, formats, sizes and naming an instance gets. */
export const trashTemplates = sqliteTable('trash_templates', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  product: text('product', { enum: ['radarr', 'sonarr'] }).notNull(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
});

/** Template of an instance, its guard mode and what Wardarr manages there. */
export const trashAssignments = sqliteTable('trash_assignments', {
  instanceId: text('instance_id')
    .primaryKey()
    .references(() => instances.id, { onDelete: 'cascade' }),
  templateId: text('template_id')
    .notNull()
    .references(() => trashTemplates.id),
  guardMode: text('guard_mode', { enum: ['off', 'notify', 'auto', 'strict'] })
    .notNull()
    .default('notify'),
  /** Instance ids of the objects Wardarr created or adopted, by sync key. */
  managed: text('managed', { mode: 'json' }).$type<Record<string, number>>().notNull().default({}),
  /** Fields as of the last sync, to tell guide changes from local changes. */
  applied: text('applied', { mode: 'json' }).$type<Record<string, Record<string, unknown>>>(),
  /** Last check: drift counts, pause reason, errors. */
  state: text('state', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  lastSyncAt: text('last_sync_at'),
  updatedAt: text('updated_at').notNull().default(now),
});

/** Every sync and rollback, with the backup taken before it. */
export const trashHistory = sqliteTable(
  'trash_history',
  {
    id: text('id').primaryKey(),
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    templateName: text('template_name'),
    at: text('at').notNull(),
    /** `guard` or the id of the user. */
    actor: text('actor').notNull(),
    kind: text('kind', { enum: ['sync', 'rollback'] }).notNull(),
    status: text('status', { enum: ['ok', 'partial', 'failed'] }).notNull(),
    summary: text('summary', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    backup: text('backup', { mode: 'json' }).$type<Record<string, unknown>>(),
    error: text('error'),
    rolledBackAt: text('rolled_back_at'),
  },
  (t) => [index('trash_history_instance_at').on(t.instanceId, t.at)],
);

// ------------------------------------------------------- indexer insights

/** Prowlarr query and grab counts per indexer and time window (hour or day). */
export const indexerStatBuckets = sqliteTable(
  'indexer_stat_buckets',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    indexerId: integer('indexer_id').notNull(),
    indexerName: text('indexer_name').notNull(),
    bucketStart: text('bucket_start').notNull(),
    bucketMinutes: integer('bucket_minutes').notNull(),
    queries: integer('queries').notNull().default(0),
    grabs: integer('grabs').notNull().default(0),
    failedQueries: integer('failed_queries').notNull().default(0),
    failedGrabs: integer('failed_grabs').notNull().default(0),
    rssQueries: integer('rss_queries').notNull().default(0),
    authQueries: integer('auth_queries').notNull().default(0),
    avgResponseMs: real('avg_response_ms'),
    avgGrabResponseMs: real('avg_grab_response_ms'),
  },
  (t) => [
    primaryKey({ columns: [t.instanceId, t.indexerId, t.bucketStart] }),
    index('indexer_stat_buckets_start').on(t.bucketStart),
  ],
);

/** Prowlarr calls per calling app (user agent) and time window. */
export const indexerAgentBuckets = sqliteTable(
  'indexer_agent_buckets',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    agent: text('agent').notNull(),
    bucketStart: text('bucket_start').notNull(),
    bucketMinutes: integer('bucket_minutes').notNull(),
    queries: integer('queries').notNull().default(0),
    grabs: integer('grabs').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.instanceId, t.agent, t.bucketStart] })],
);

/** Indexer state changes seen while polling Prowlarr; outages are derived from these. */
export const indexerStatusLog = sqliteTable(
  'indexer_status_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    indexerId: integer('indexer_id').notNull(),
    indexerName: text('indexer_name').notNull(),
    at: text('at').notNull(),
    failing: integer('failing', { mode: 'boolean' }).notNull(),
  },
  (t) => [index('indexer_status_log_lookup').on(t.instanceId, t.indexerId, t.at)],
);

/** Grabs from *arr history and what became of them. */
export const indexerGrabs = sqliteTable(
  'indexer_grabs',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    downloadId: text('download_id').notNull(),
    /** Indexer name as the app knows it, for example `Lantern (Prowlarr)`. */
    indexer: text('indexer').notNull(),
    grabbedAt: text('grabbed_at').notNull(),
    importedAt: text('imported_at'),
    failedAt: text('failed_at'),
    sizeBytes: integer('size_bytes'),
  },
  (t) => [
    primaryKey({ columns: [t.instanceId, t.downloadId] }),
    index('indexer_grabs_grabbed').on(t.grabbedAt),
  ],
);

/** Daily record of where each app's indexers come from. */
export const indexerSourceDaily = sqliteTable(
  'indexer_source_daily',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    mode: text('mode').notNull(),
    total: integer('total').notNull(),
    synced: integer('synced').notNull(),
    direct: integer('direct').notNull(),
    duplicate: integer('duplicate').notNull(),
    missing: integer('missing').notNull(),
    orphan: integer('orphan').notNull(),
  },
  (t) => [primaryKey({ columns: [t.instanceId, t.day] })],
);

/** Settings and last run of the indexer priority watchdog. A single row with id 1. */
export const indexerPrioritySettings = sqliteTable('indexer_priority_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  state: text('state', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/** Every priority the watchdog wrote, or would have written in preview mode. */
export const indexerPriorityLog = sqliteTable(
  'indexer_priority_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    /** `prowlarr` or `app`. */
    target: text('target').notNull(),
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    indexerId: integer('indexer_id').notNull(),
    indexerName: text('indexer_name').notNull(),
    fromPriority: integer('from_priority'),
    toPriority: integer('to_priority').notNull(),
    score: real('score'),
    preview: integer('preview', { mode: 'boolean' }).notNull().default(false),
    error: text('error'),
  },
  (t) => [index('indexer_priority_log_at').on(t.at)],
);

/**
 * Calendar feed links (iCal). The link carries a random token; the database
 * holds only its SHA-256. One link per user; a new link replaces the old one.
 */
export const calendarFeeds = sqliteTable('calendar_feeds', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
});

/** An app's view of a disk: mount path and the root folders on it. */
export interface DiskMemberRow {
  instanceId: string;
  path: string;
  rootFolders: string[];
}

/** Disks of the *arr apps, one row per physical disk however many apps share it. */
export const disks = sqliteTable('disks', {
  key: text('key').primaryKey(),
  label: text('label').notNull(),
  totalBytes: integer('total_bytes').notNull(),
  freeBytes: integer('free_bytes').notNull(),
  /** An app keeps a root folder on the disk. */
  media: integer('media', { mode: 'boolean' }).notNull().default(false),
  members: text('members', { mode: 'json' }).$type<DiskMemberRow[]>().notNull().default([]),
  firstSeenAt: text('first_seen_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
});

/** Free space of each disk over time, about once an hour, for the forecast. */
export const diskSamples = sqliteTable(
  'disk_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    diskKey: text('disk_key')
      .notNull()
      .references(() => disks.key, { onDelete: 'cascade' }),
    at: text('at').notNull(),
    freeBytes: integer('free_bytes').notNull(),
    totalBytes: integer('total_bytes').notNull(),
  },
  (t) => [index('disk_samples_disk_at').on(t.diskKey, t.at)],
);

/** Thresholds of the disk issue. A single row with id 1. */
export const storageSettings = sqliteTable('storage_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * Transcode nodes (Tdarr) Wardarr has seen. Nodes that disconnect simply
 * vanish from the server's list, so Wardarr remembers them to notice that.
 */
export const transcodeNodes = sqliteTable(
  'transcode_nodes',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    name: text('name').notNull(),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (t) => [uniqueIndex('transcode_nodes_instance_node').on(t.instanceId, t.nodeId)],
);

/**
 * The counters of a transcode server at the end of each day. Tdarr only
 * keeps running totals; the differences between days give the history.
 */
export const transcodeDaily = sqliteTable(
  'transcode_daily',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    /** UTC day, `YYYY-MM-DD`. */
    day: text('day').notNull(),
    transcodes: integer('transcodes').notNull(),
    healthChecks: integer('health_checks').notNull(),
    savedBytes: integer('saved_bytes').notNull(),
    failedTranscodes: integer('failed_transcodes').notNull(),
    failedHealthChecks: integer('failed_health_checks').notNull(),
    queued: integer('queued').notNull(),
  },
  (t) => [uniqueIndex('transcode_daily_instance_day').on(t.instanceId, t.day)],
);

/** Gatekeeper: the wanted block list, targets and what Wardarr wrote where. */
export const gatekeeperSettings = sqliteTable('gatekeeper_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  state: text('state', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * Downloads kept out because of a blocked file, from whichever service saw
 * it first. One row per download; the indexer comes from the *arr grab
 * history when the report is built.
 */
export const gatekeeperCatches = sqliteTable(
  'gatekeeper_catches',
  {
    /** Lowercase download id (SABnzbd nzo_id, torrent hash). */
    downloadId: text('download_id').primaryKey(),
    name: text('name').notNull(),
    at: text('at').notNull(),
    extensions: text('extensions', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** The blocked files by name, when the client said which ones. */
    files: text('files', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** Services that reported it, by instance id. */
    seenBy: text('seen_by', { mode: 'json' }).$type<string[]>().notNull().default([]),
    outcome: text('outcome').notNull(),
    /** executable | dangerous | userDefined | unwanted | list */
    reason: text('reason').notNull(),
  },
  (t) => [index('gatekeeper_catches_at').on(t.at)],
);

/**
 * What each media server holds, one row per title and server (a movie, or a
 * series with its episodes added up). Filled by the library count, never read
 * from the server on a request. Rows the server stops reporting go with the
 * next complete count; the columns from `groupKey` on are derived by the
 * hourly rollup from plays and are rebuilt, not kept.
 */
export const catalogTitles = sqliteTable(
  'catalog_titles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id').notNull(),
    itemKey: text('item_key').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    /** The title as two servers agree on it (no case, accents or punctuation). */
    norm: text('norm').notNull(),
    year: integer('year'),
    imdb: text('imdb'),
    tmdb: text('tmdb'),
    tvdb: text('tvdb'),
    library: text('library'),
    seasons: integer('seasons'),
    episodes: integer('episodes'),
    files: integer('files').notNull().default(1),
    /** Null when the server did not say how big it is. */
    sizeBytes: integer('size_bytes'),
    /** Of it, what lies outside the best version. */
    extraBytes: integer('extra_bytes'),
    /** Some of its files had no size: `sizeBytes` is a floor. */
    sizePartial: integer('size_partial', { mode: 'boolean' }).notNull().default(false),
    resolution: text('resolution'),
    videoCodec: text('video_codec'),
    addedAt: text('added_at'),
    /** Genres as `|Drama|Horror|` (so one is found whole); null when the server lists none. */
    genres: text('genres'),
    /** The count (a per-server counter, never a clock) that last saw it; an older one is gone from the server. */
    seenGen: integer('seen_gen').notNull().default(0),
    // ---- derived by the rollup
    groupKey: text('group_key'),
    plays: integer('plays').notNull().default(0),
    /** Distinct viewers, as a number only. */
    viewers: integer('viewers').notNull().default(0),
    lastPlayedAt: text('last_played_at'),
    /** Viewers who tried it, left, and never finished it (nor did they finish it another time). */
    quitViewers: integer('quit_viewers').notNull().default(0),
    finishedViewers: integer('finished_viewers').notNull().default(0),
    quitPlays: integer('quit_plays').notNull().default(0),
    /** Average position (percent) of the plays that were left. */
    quitAt: integer('quit_at'),
    /** More than one title of this name on the server: its plays cannot be told apart. */
    ambiguous: integer('ambiguous', { mode: 'boolean' }).notNull().default(false),
    /** The latest of last play, arrival and the day Wardarr began watching; null when it cannot say. */
    idleSince: text('idle_since'),
    /** A later play of the same title on another server of its group (the server's id), where this copy has none as late. */
    elsewherePlayedAt: text('elsewhere_played_at'),
    elsewherePlayedOn: text('elsewhere_played_on'),
    /** Whether the idle statement rests on a known arrival date and a server whose plays match well. */
    idleSure: integer('idle_sure', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    uniqueIndex('catalog_titles_item').on(t.instanceId, t.itemKey),
    index('catalog_titles_group').on(t.groupKey),
    index('catalog_titles_idle').on(t.idleSince),
    index('catalog_titles_size').on(t.sizeBytes),
    index('catalog_titles_norm').on(t.norm),
    index('catalog_titles_quit').on(t.quitViewers),
  ],
);

/** The titles held more than once (on several servers, or in several versions), one row per group. */
export const catalogGroups = sqliteTable(
  'catalog_groups',
  {
    groupKey: text('group_key').primaryKey(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    copies: integer('copies').notNull(),
    servers: integer('servers').notNull(),
    keeperId: integer('keeper_id').notNull(),
    /** What deleting the surplus copies in the same library of one server would free; a lower bound when `exact` is off. */
    redundantBytes: integer('redundant_bytes').notNull(),
    /** What the best copies elsewhere (another server or library) take: the same files, if they are shared. */
    elsewhereBytes: integer('elsewhere_bytes').notNull().default(0),
    exact: integer('exact', { mode: 'boolean' }).notNull(),
  },
  (t) => [index('catalog_groups_bytes').on(t.redundantBytes)],
);

/** How far Wardarr can vouch for each server's plays, and how well they match its titles. One row per server. */
export const catalogServers = sqliteTable('catalog_servers', {
  instanceId: text('instance_id').primaryKey(),
  /** Since when Wardarr has seen plays on the server. */
  observedSince: text('observed_since'),
  plays: integer('plays').notNull().default(0),
  matched: integer('matched').notNull().default(0),
  /** Titles on this server that have neither an id nor a year, so they cannot be matched. */
  unmatchable: integer('unmatchable').notNull().default(0),
  /** Counts begun on this server; titles carry the one that last saw them. */
  generation: integer('generation').notNull().default(0),
  /** When Wardarr first read this server's libraries: the start of what it can vouch for. */
  firstCountedAt: text('first_counted_at'),
  /** When the titles were last taken over as a whole count. */
  countedAt: text('counted_at'),
  /** Titles the last accepted count held; the next count is judged against it. */
  lastCount: integer('last_count'),
  /** How many titles the last count found when that was far fewer than before and not believed yet; the next count within about a fifth of it is. */
  shortCount: integer('short_count'),
  /** What the latest count was: ok, partial (the list was cut short), short (far fewer titles, not believed yet) or failed. */
  countState: text('count_state').notNull().default('ok'),
});

/** The numbers of the report page, worked out once per rollup so the page reads one row. */
export const catalogSummary = sqliteTable('catalog_summary', {
  id: integer('id').primaryKey(),
  at: text('at').notNull(),
  data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
});

/** Pause while streaming: the rules, and what Wardarr holds paused or limited now. */
export const playbackPause = sqliteTable('playback_pause', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  state: text('state', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * What an admin did to a running stream: a message, or ending it. One row per
 * action, written whether it worked or not, with the viewer and title as they
 * were at that moment. No player address is kept here. Kept for a year.
 */
export const streamActions = sqliteTable(
  'stream_actions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    /** The admin's user id, and name as it was then (the user may be removed later). */
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    instanceId: text('instance_id').notNull(),
    instanceName: text('instance_name').notNull(),
    /** `message` or `end`. */
    action: text('action').notNull(),
    viewer: text('viewer').notNull(),
    title: text('title').notNull(),
    /** The message, or the reason shown before the stream ended. */
    text: text('text'),
    /** `sent` or `failed`. */
    result: text('result').notNull(),
    /** What went wrong, as a short kind (`unauthorized`, `unreachable`, ...). */
    error: text('error'),
    /** An ending that failed after its reason was already shown on the player: the stream still runs. */
    partial: integer('partial', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('stream_actions_at').on(t.at)],
);

/** What Wardarr keeps of player addresses and places, and for how long. One row. */
export const privacySettings = sqliteTable('privacy_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * Keys for the read API. The secret is shown once, when the key is made; only its hash is stored.
 * `id` is the public part of the key (the text after `wdr_`), safe to show and to log.
 */
export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    secretHash: text('secret_hash').notNull(),
    /** Random per key; the hash is scrypt of the secret under it. */
    secretSalt: text('secret_salt').notNull(),
    /** The admin who made it: a key never sees more than this user may, and stops when the user does. */
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
    ratePerMinute: integer('rate_per_minute').notNull().default(60),
    createdAt: text('created_at').notNull().default(now),
    /** Written at most once a minute. Null: never used. */
    lastUsedAt: text('last_used_at'),
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
  },
  (t) => [index('api_keys_user').on(t.userId)],
);

// ------------------------------------------------- sharing and misuse signals

/**
 * A reason to look at a person: one pattern a detection rule found (a pair of places, a limit, a
 * network), not one play. The row is the record other features build on: standing reads the
 * `confirmed` ones, the violations log reads the status fields, rules read what was raised.
 *
 * `evidence` is copied into the row so it stays readable after the plays are deleted. It holds places,
 * network names and device names, never an address, whatever the address setting keeps: the signal
 * outlives the address. `viewerId` is a person of People; a merge moves it, forgetting deletes it.
 */
export const signals = sqliteTable(
  'signals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** A rule id of the registry (`RULE_IDS` in core). */
    rule: text('rule').notNull(),
    viewerId: integer('viewer_id').notNull(),
    /** What makes the pattern the same one next time: with the rule and the person it is unique. */
    key: text('key').notNull(),
    /** The window the pattern was seen in. */
    firstAt: text('first_at').notNull(),
    lastAt: text('last_at').notNull(),
    /** How often it was seen: at least this often. */
    count: integer('count').notNull().default(1),
    confidence: text('confidence', { enum: ['low', 'medium', 'high'] }).notNull(),
    /** How strong the kept example is; a stronger one replaces it. */
    score: real('score').notNull().default(0),
    evidence: text('evidence', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    status: text('status', { enum: ['new', 'acknowledged', 'confirmed', 'expected'] })
      .notNull()
      .default('new'),
    /** Who set the status and when; null while it is new. The name is kept as it was then. */
    statusAt: text('status_at'),
    statusById: text('status_by_id'),
    statusBy: text('status_by'),
    note: text('note'),
    /** Set when another signal's decision (what it taught) covered this one: reopening that one reopens this. */
    viaSignalId: integer('via_signal_id'),
    detectedAt: text('detected_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /**
     * A rule of the kind "state" (dormancy) sets this when it stopped being true, and a pass sets it on an
     * undecided signal the rules would no longer raise (new settings, a taught place); null while it holds.
     */
    resolvedAt: text('resolved_at'),
    /** When Wardarr took an "expected" back on its own, and why: the finding got stronger, or came back after a quiet month. */
    reopenedAt: text('reopened_at'),
    reopenedWhy: text('reopened_why', { enum: ['worse', 'returned', 'expired'] }),
  },
  (t) => [
    uniqueIndex('signals_pattern').on(t.rule, t.viewerId, t.key),
    index('signals_viewer').on(t.viewerId, t.lastAt),
    index('signals_status').on(t.status, t.lastAt),
  ],
);

/**
 * Settings of the detection rules, one row per rule id (`config` holds `enabled` and the rule's own
 * fields), `general` for settings that are not a rule's, and `state` for the last run and where the
 * next one resumes. A rule with no row uses its defaults.
 */
export const signalSettings = sqliteTable('signal_settings', {
  id: text('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * What an admin has said is expected for one person: a place, a network, a country, a device, a limit
 * of their own, or holiday mode until a date. Rules read these while detecting. Each remembers the
 * signal it was taught from, so the page can say why, and each can be taken back.
 */
export const signalExceptions = sqliteTable(
  'signal_exceptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    viewerId: integer('viewer_id').notNull(),
    kind: text('kind', { enum: ['place', 'network', 'country', 'device', 'limit', 'away'] }).notNull(),
    /** A place key, an ASN, a country code, a device row id, a number (limit) or the start of holiday mode (away). */
    value: text('value').notNull(),
    /** The rule a limit belongs to. */
    rule: text('rule'),
    /** When it stops applying (holiday mode); null means until taken back. */
    until: text('until'),
    /** When the teaching stops applying, for the kinds that have no end of their own; null means until taken back. */
    expiresAt: text('expires_at'),
    /** What a number stands for, kept so the list reads without a lookup: the network's or the device's name. */
    label: text('label'),
    signalId: integer('signal_id'),
    actorId: text('actor_id'),
    actorName: text('actor_name'),
    at: text('at').notNull(),
  },
  (t) => [index('signal_exceptions_viewer').on(t.viewerId)],
);

// ---------------------------------------------------------------------- standing

/**
 * The ledger of standing: one row per movement. A person's standing is a function of their rows and
 * the clock (`@wardarr/core`, `standing/`), never a stored number, so there is nothing to drift and
 * nothing to rescan: a read is the few rows that still count.
 *
 * A row holds the terms it was made under (`points`, `holdDays`, `fadeDays`), so changing the settings
 * later never rewrites what happened. Rows are only ever added, and taken back (`withdrawnAt`), never
 * edited or deleted before retention. `signalId` links the signal an admin confirmed; the row is
 * readable without it (`rule`), because the signal may be gone. `originId` is the person whose history
 * the row began in: a merge moves `viewerId` and leaves `originId`, so the lowest of the merged
 * histories can be taken and a merge can be undone.
 */
export const standingEvents = sqliteTable(
  'standing_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    viewerId: integer('viewer_id').notNull(),
    originId: integer('origin_id').notNull(),
    /** The person's name when the row was made, for saying which history a merged person's row came from. */
    originName: text('origin_name').notNull(),
    kind: text('kind', { enum: ['signal', 'manual'] }).notNull(),
    signalId: integer('signal_id'),
    /** The rule of the confirmed signal (`RULE_IDS` in core); null for a hand adjustment. */
    rule: text('rule'),
    /** Negative takes standing off. */
    points: integer('points').notNull(),
    holdDays: integer('hold_days').notNull(),
    fadeDays: integer('fade_days').notNull(),
    /** When the incident happened (the signal's last sighting), or the moment of a hand adjustment. */
    occurredAt: text('occurred_at').notNull(),
    /** When it entered the ledger: standing moved here. */
    at: text('at').notNull(),
    /** When it stops counting for anything: the one index a read of "what counts now" needs. */
    endsAt: text('ends_at').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    note: text('note'),
    withdrawnAt: text('withdrawn_at'),
    withdrawnBy: text('withdrawn_by'),
    /** Why: the status its signal moved to (`new`, `acknowledged`, `expected`), `gone` (the signal is gone), `again` (confirmed again: a newer line replaced it) or `manual`. */
    withdrawnWhy: text('withdrawn_why', {
      enum: ['new', 'acknowledged', 'expected', 'gone', 'again', 'manual'],
    }),
    withdrawnNote: text('withdrawn_note'),
  },
  (t) => [
    index('standing_events_viewer').on(t.viewerId, t.at),
    index('standing_events_ends').on(t.endsAt),
    index('standing_events_signal').on(t.signalId),
  ],
);

/** The settings of standing (`general`): weights per kind of signal, hold and fade days, how long history is kept. */
export const standingSettings = sqliteTable('standing_settings', {
  id: text('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});

// ------------------------------------------------------------ rules and automations

/**
 * A rule: when something happens (`trigger`), and it matches the `conditions`, do the `actions`. The
 * definition is what the page shows as one sentence. `mode` is `off`, `watch` (writes what it would
 * have done to the log, does nothing) or `act`. `hash` is the hash of the definition as saved;
 * `previewedHash` the one the last test over the history was run on, and a rule that can reach a
 * player is turned on only when they are the same. No row holds an address.
 */
export const automationRules = sqliteTable('automation_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  mode: text('mode', { enum: ['off', 'watch', 'act'] })
    .notNull()
    .default('watch'),
  trigger: text('trigger').notNull(),
  conditions: text('conditions', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  actions: text('actions', { mode: 'json' }).$type<Array<Record<string, unknown>>>().notNull(),
  cooldownMin: integer('cooldown_min').notNull().default(60),
  maxPerDay: integer('max_per_day').notNull().default(10),
  hash: text('hash').notNull(),
  previewedHash: text('previewed_hash'),
  /** When that test ran and how many days it looked back: a short or old test does not unlock acting. */
  previewedAt: text('previewed_at'),
  previewedDays: integer('previewed_days'),
  /** Who turned it on and when (the name as it was then). */
  actedBy: text('acted_by'),
  actedAt: text('acted_at'),
  createdBy: text('created_by'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * The log: one row per firing of a rule, with its cause and what each action did, and one row per run of
 * firings a limit held back (`count` says how many). `ruleName` is kept as it was. Kept `keepDays`
 * (90 by default) and at most 20,000 rows; a deleted rule takes its rows, a forgotten person theirs.
 */
export const automationRuns = sqliteTable(
  'automation_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    ruleId: integer('rule_id').notNull(),
    ruleName: text('rule_name').notNull(),
    trigger: text('trigger').notNull(),
    personId: integer('person_id'),
    personName: text('person_name'),
    /** `fired` (it acted), `watched` (it would have) or `held` (a limit or a decision kept it from acting). */
    outcome: text('outcome', { enum: ['fired', 'watched', 'held'] }).notNull(),
    held: text('held'),
    /** What it was about: the signal, or the stream. Names and titles, never an address. */
    cause: text('cause', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    /** What each action did. */
    results: text('results', { mode: 'json' }).$type<Array<Record<string, unknown>>>().notNull().default([]),
    /** An action that ends a stream ran: the hourly limit on endings counts these. */
    ended: integer('ended', { mode: 'boolean' }).notNull().default(false),
    count: integer('count').notNull().default(1),
  },
  (t) => [index('automation_runs_at').on(t.at), index('automation_runs_rule').on(t.ruleId, t.personId, t.at)],
);

/** The master switch and the limits over all rules. One row. */
export const automationSettings = sqliteTable('automation_settings', {
  id: integer('id').primaryKey(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: text('updated_at').notNull().default(now),
});
// ------------------------------------------------------------ violations log

/**
 * What happened to a signal, one row per thing, never rewritten: it was raised, an admin decided,
 * wrote a note, it ended. `signalId` and `viewerId` are plain numbers, not references: a signal is
 * pruned after a year and a person can be forgotten, and the record must not depend on a row that
 * is gone (forgetting a person deletes their events, a merge moves them).
 *
 * `brief` is what the sentence of the signal is made of (no session, no title, no address) and is on
 * every detection and decision. `snapshot` is a full copy of the evidence, only on the decision to
 * confirm: it is the record somebody acts on, and it stays readable when the plays and the signal
 * are gone.
 */
export const violationEvents = sqliteTable(
  'violation_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    /** `EVENT_KINDS` in core. */
    kind: text('kind').notNull(),
    viewerId: integer('viewer_id'),
    signalId: integer('signal_id'),
    rule: text('rule'),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    /** The decision of another signal that covered this one. */
    viaSignalId: integer('via_signal_id'),
    /** Who did it, as they were called then; null for what Wardarr itself saw. */
    actorId: text('actor_id'),
    actorName: text('actor_name'),
    note: text('note'),
    brief: text('brief', { mode: 'json' }).$type<Record<string, unknown>>(),
    /** What the event says besides that: what a decision taught and covered, a setting, an export. */
    detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>(),
    snapshot: text('snapshot', { mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (t) => [
    index('violation_events_viewer').on(t.viewerId, t.at),
    index('violation_events_signal').on(t.signalId),
    index('violation_events_at').on(t.at),
    index('violation_events_kind').on(t.kind, t.toStatus, t.at),
  ],
);

/**
 * Events older than the keep time, folded into counts per month, person, detection and kind of mark,
 * so the year chart still shows them. Nothing else about them is kept.
 */
export const violationRollup = sqliteTable(
  'violation_rollup',
  {
    month: text('month').notNull(),
    viewerId: integer('viewer_id').notNull(),
    rule: text('rule').notNull(),
    mark: text('mark').notNull(),
    n: integer('n').notNull(),
  },
  (t) => [primaryKey({ columns: [t.month, t.viewerId, t.rule, t.mark] })],
);
