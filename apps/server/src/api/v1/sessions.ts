// Live sessions and the play history. Scope `sessions:read`; the player address of a live session needs
// `addresses:read` as well, and is the address in the form the privacy setting keeps it, never a fresh one.
import { z } from 'zod';
import { mediaServers } from '../../delivery/service.js';
import { decodeCursor, encodeCursor, MAX_PAGE, pageQuery, type Api } from '../define.js';
import type { ApiDeps } from './index.js';

const mediaType = z
  .string()
  .describe('`movie`, `episode`, `track`, or the kind the server names. New kinds may appear.');
const time = z.string().meta({ format: 'date-time' });
const method = z.enum(['directPlay', 'directStream', 'videoTranscode', 'audioTranscode']);
const kbps = z.number().nullable().describe('kbit/s; null when the server does not say.');

/** The form an address is kept in, read from the address itself: Wardarr never stores a form next to it. */
export function addressForm(address: string): 'fingerprint' | 'network' | 'full' {
  return address.startsWith('h:') ? 'fingerprint' : address.includes('/') ? 'network' : 'full';
}

const delivery = {
  playMethod: method
    .nullable()
    .describe('How the file reaches the player; null when the server does not say.'),
  transcoding: z.boolean().describe('True for any conversion, video or audio.'),
  resolution: z.string().nullable(),
  sourceKbps: kbps,
  container: z.string().nullable(),
  videoCodec: z.string().nullable(),
  audioCodec: z.string().nullable(),
  subtitles: z.string().nullable().describe('`none`, `embedded`, `external` or `burned`.'),
  hdr: z.string().nullable(),
  library: z.string().nullable(),
};

const session = z.object({
  id: z.string().describe("`<serverId>:<the server's session id>`, the same while the stream runs."),
  serverId: z.string(),
  serverName: z.string(),
  user: z.string().describe('The account name on that server. One person can have several: see /people.'),
  title: z.string(),
  subtitle: z.string().nullable(),
  mediaType,
  state: z.enum(['playing', 'paused', 'buffering']),
  progress: z.number().describe('0 to 1.'),
  durationMs: z.number().nullable(),
  positionMs: z.number().nullable(),
  startedAt: time.nullable().describe('When Wardarr first saw the stream.'),
  ...delivery,
  targetKbps: kbps.describe('What is sent to the player now, in kbit/s; null when the server does not say.'),
  client: z.string().nullable(),
  device: z.string().nullable(),
  platform: z.string().nullable(),
  appVersion: z.string().nullable(),
  audioChannels: z.number().nullable(),
  videoCodecOut: z.string().nullable(),
  audioCodecOut: z.string().nullable(),
  address: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Only with the `addresses:read` scope. The player address as the privacy setting keeps it: whole, its network (a /24 or /48), or a fingerprint that starts with `h:`. Null when none is kept.',
    ),
  addressForm: z
    .enum(['full', 'network', 'fingerprint'])
    .nullable()
    .optional()
    .describe('What `address` is.'),
});

const play = z.object({
  id: z.number().int(),
  serverId: z.string(),
  serverName: z.string().nullable().describe('Null when the server has since been removed.'),
  user: z.string().describe('The account name on that server.'),
  title: z.string(),
  subtitle: z.string().nullable(),
  mediaType,
  startedAt: time,
  endedAt: time.nullable().describe('Null while the play runs.'),
  playedMs: z
    .number()
    .nullable()
    .describe('Milliseconds watched. Null for an imported play whose source did not say: unknown, not zero.'),
  progress: z
    .number()
    .nullable()
    .describe('0 to 1. Null for an imported play whose source did not say how long it was watched.'),
  ...delivery,
  peakKbps: kbps,
  client: z.string().nullable(),
  source: z.string().describe('`live` for a play Wardarr saw; `import` for older history with less detail.'),
});

const server = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string().describe('The kind of server: `plex`, `jellyfin`, `emby`. New kinds may appear.'),
  status: z.string().describe('`ok`, `degraded`, `down`, `unknown` or `disabled`. New values may appear.'),
  streams: z.number().int(),
  totalKbps: kbps.describe('Total sent by the streams that say their rate; null when none does.'),
  streamsWithRate: z.number().int().describe('How many streams said their rate.'),
});

export function sessions(api: Api, deps: ApiDeps): void {
  api.get(
    {
      id: 'getLiveSessions',
      tag: 'Sessions',
      path: '/sessions/live',
      scope: 'sessions:read',
      summary: 'Streams running now',
      description:
        'Every stream on every connected media server, as of the last poll. Not paged: it is as long as the number of ' +
        'streams. Answers are never cached.',
      data: z.object({ servers: z.array(server), sessions: z.array(session) }),
    },
    ({ can }) => {
      const view = deps.live.view();
      return {
        servers: view.servers.map((s) => ({
          ...s,
          kind: s.adapter,
          totalKbps: s.kbps,
          streamsWithRate: s.kbpsFrom,
        })),
        sessions: view.sessions.map((s) => ({
          id: s.key,
          serverId: s.instanceId,
          serverName: s.instanceName,
          user: s.user,
          title: s.title,
          subtitle: s.subtitle ?? null,
          mediaType: s.mediaType,
          state: s.state,
          progress: s.progress,
          durationMs: s.durationMs,
          positionMs: s.positionMs,
          startedAt: s.startedAt,
          playMethod: s.playMethod ?? null,
          transcoding: s.transcoding,
          resolution: s.resolution ?? null,
          sourceKbps: s.sourceKbps ?? null,
          targetKbps: s.targetKbps ?? null,
          container: s.container ?? null,
          videoCodec: s.videoCodec ?? null,
          audioCodec: s.audioCodec ?? null,
          subtitles: s.subtitles ?? null,
          hdr: s.hdr ?? null,
          library: s.library ?? null,
          client: s.client ?? null,
          device: s.device ?? null,
          platform: s.platform ?? null,
          appVersion: s.appVersion ?? null,
          audioChannels: s.audioChannels ?? null,
          videoCodecOut: s.videoCodecOut ?? null,
          audioCodecOut: s.audioCodecOut ?? null,
          // The key must hold the scope for the field to exist at all, not merely to hold a value.
          ...(can('addresses:read')
            ? { address: s.address, addressForm: s.address ? addressForm(s.address) : null }
            : {}),
        })),
      };
    },
  );

  api.list(
    {
      id: 'listPlays',
      tag: 'Sessions',
      path: '/plays',
      scope: 'sessions:read',
      summary: 'Finished and running plays, newest first',
      description:
        `Walks the history from the newest play back. Each page is read by the play's id, so it stays cheap on a history ` +
        `of a million rows and does not skip or repeat plays while new ones arrive. At most ${MAX_PAGE} per page. ` +
        'Wardarr deletes plays it watched itself once they are older than the retention setting; imported plays are ' +
        'kept until they are removed from the History page.',
      query: z.object(pageQuery),
      data: play,
    },
    ({ query }) => {
      const before = decodeCursor('i', query.cursor) ?? undefined;
      // One more than asked: its presence says whether there is a next page, without a count over the table.
      const rows = deps.history.recent(query.limit + 1, before);
      const names = new Map(mediaServers(deps.runtime).map((s) => [s.id, s.name]));
      const items = rows.slice(0, query.limit).map((p) => ({
        id: p.id,
        serverId: p.instanceId,
        serverName: names.get(p.instanceId) ?? null,
        user: p.user,
        title: p.title,
        subtitle: p.subtitle,
        mediaType: p.mediaType,
        startedAt: p.startedAt,
        endedAt: p.endedAt,
        // An imported play with no play time carries 0 in the table: that is "unknown", never a confident zero.
        playedMs: p.source === 'import' && p.playedMs === 0 ? null : p.playedMs,
        progress: p.source === 'import' && p.playedMs === 0 ? null : p.progress / 100,
        playMethod: p.playMethod,
        transcoding: p.transcoding,
        resolution: p.resolution,
        sourceKbps: p.sourceKbps,
        peakKbps: p.peakKbps,
        container: p.container,
        videoCodec: p.videoCodec,
        audioCodec: p.audioCodec,
        subtitles: p.subtitles,
        hdr: p.hdr,
        library: p.library,
        client: p.client,
        source: p.source,
      }));
      return { items, next: rows.length > query.limit ? encodeCursor('i', items.at(-1)!.id) : null };
    },
  );
}
