// People, their devices, and the data each person moved. Scope `people:read`: who someone is and what they
// watch is the most personal data Wardarr holds, so a key gets it only when the admin ticks it on purpose.
import { z } from 'zod';
import { mediaServers, movedReport, DELIVERY_RANGES } from '../../delivery/service.js';
import { HttpError } from '../../http/validate.js';
import {
  DEVICE_FILTERS,
  DEVICE_RANGES,
  deviceDetail,
  devicesReport,
  type DeviceRow,
} from '../../streams/devices.js';
import { pageOf, pageQuery, type Api } from '../define.js';
import type { ApiDeps } from './index.js';

const days = (ranges: readonly number[] | null, fallback: number) =>
  ranges
    ? z.coerce
        .number()
        .int()
        .refine((n) => ranges.includes(n), { message: `One of ${ranges.join(', ')}.` })
        .default(fallback)
        .meta({ description: `Days back from now: ${ranges.join(', ')}.`, enum: [...ranges] })
    : z.coerce
        .number()
        .int()
        .min(1)
        .max(365)
        .default(fallback)
        .describe(
          'Days back from now, any whole number from 1 to 365 (the other reports take fixed ranges).',
        );
const time = z.string().meta({ format: 'date-time' });
const tz = z.coerce.number().int().min(-840).max(840).default(0).describe('Your offset from UTC in minutes.');
const id = z.coerce.number().int().min(1);
const nullableNumber = z.number().nullable();

const account = z.object({
  kind: z.enum(['media', 'seerr']),
  serverId: z.string(),
  serverName: z.string().nullable(),
  account: z.string().describe('The account name on that server.'),
  lastPlayAt: time.nullable(),
});

const device = z.object({
  id: z.number().int(),
  name: z.string(),
  label: z.string().describe('The name with whatever tells it from a device of the same name.'),
  app: z.string().nullable(),
  platform: z.string().nullable(),
  appVersion: z.string().nullable(),
  serverId: z.string(),
  serverName: z.string().nullable(),
  people: z.array(z.object({ id: z.number().int().nullable(), name: z.string() })),
  plays: z.number().int(),
  playedMs: z.number(),
  firstSeenAt: time,
  lastPlayAt: time,
  isNew: z.boolean(),
  shared: z.boolean().describe('Played on by more than one person.'),
  delivery: z.object({
    direct: z.number().int(),
    repackaged: z.number().int(),
    converted: z.number().int(),
    unknown: z.number().int(),
  }),
  convertedShare: nullableNumber.describe(
    'Converted plays over plays whose delivery is known; null when none is.',
  ),
  judged: z.boolean().describe('False: too few plays with a known delivery to say anything about it.'),
  weeklyLoad: nullableNumber.describe(
    'Weighted conversion minutes per week; null (not 0) when it is not judged.',
  ),
  mainCause: z
    .object({
      reason: z.string(),
      convertedMinutes: z.number(),
      plays: z.number().int(),
      fix: z.object({
        kind: z
          .string()
          .describe(
            'The usual remedy: `copy`, `checkClient`, `textSubtitles`, `sdrCopy`, `hdrFormat`, `channels`, `sameCodec` or `none`. New remedies may appear.',
          ),
        strength: z
          .enum(['supported', 'unconfirmed', 'none'])
          .describe(
            '`supported`: this player played the format directly in the range. `unconfirmed`: the usual remedy, not shown by the data.',
          ),
        facts: z
          .record(z.string(), z.union([z.string(), z.number(), z.null()]))
          .describe(
            'The numbers and names the remedy rests on, for example codecs and rates. The keys depend on `kind`.',
          ),
      }),
    })
    .nullable()
    .describe('What converts most on this device, and the usual remedy.'),
  addressCount: z
    .number()
    .int()
    .nullable()
    .optional()
    .describe(
      'Only with `addresses:read`: distinct addresses seen on its plays, as far as the privacy setting kept them.',
    ),
});

const deviceOf = (d: DeviceRow, withAddresses: boolean) => ({
  id: d.id,
  name: d.name,
  label: d.label,
  app: d.app,
  platform: d.platform,
  appVersion: d.appVersion,
  serverId: d.server.id,
  serverName: d.server.name,
  people: d.people.list,
  plays: d.plays,
  playedMs: d.playedMs,
  firstSeenAt: d.firstSeenAt,
  lastPlayAt: d.lastPlayAt,
  isNew: d.isNew,
  shared: d.shared,
  delivery: d.delivery,
  convertedShare: d.convertedShare,
  judged: d.score.judged,
  weeklyLoad: d.score.perWeek,
  mainCause: d.main
    ? {
        reason: d.main.reason,
        convertedMinutes: d.main.minutes,
        plays: d.main.plays,
        fix: { kind: d.main.fix.kind, strength: d.main.fix.strength, facts: d.main.fix.facts },
      }
    : null,
  ...(withAddresses ? { addressCount: d.addresses?.count ?? null } : {}),
});

export function people(api: Api, deps: ApiDeps): void {
  api.list(
    {
      id: 'listPeople',
      cost: 10,
      tag: 'People',
      path: '/people',
      scope: 'people:read',
      summary: 'People, one per real person across servers',
      description:
        'Ordered by id, so a page boundary never moves while someone watches. Each person lists their accounts and ' +
        'their plays in the range. The whole list is worked out for every page, so a page costs as much as the ' +
        'whole list (10), not one request.',
      query: z.object({ days: days(null, 30), ...pageQuery }),
      data: z.object({
        id: z.number().int(),
        name: z.string(),
        accounts: z.array(account),
        plays: z.number().int(),
        playedMs: z.number().describe('The play time that is known: see `noTimePlays`.'),
        noTimePlays: z
          .number()
          .int()
          .describe(
            'Imported plays in the range with no play time. They add nothing to `playedMs`: unknown, not zero.',
          ),
        lastPlayAt: time.nullable(),
      }),
    },
    ({ query }) => {
      const all = deps.people
        .list(query.days)
        .people.map((p) => ({
          id: p.id,
          name: p.name,
          accounts: p.accounts.map((a) => ({
            kind: a.kind,
            serverId: a.instanceId,
            serverName: a.instanceName,
            account: a.account,
            lastPlayAt: a.lastPlayAt,
          })),
          plays: p.plays,
          playedMs: p.playedMs,
          noTimePlays: p.noTime,
          lastPlayAt: p.lastPlayAt,
        }))
        .sort((a, b) => a.id - b.id);
      return pageOf(all, query);
    },
  );

  api.get(
    {
      id: 'getPerson',
      cost: 5,
      tag: 'People',
      path: '/people/:id',
      scope: 'people:read',
      summary: 'One person: accounts, players and latest plays',
      params: z.object({ id }),
      query: z.object({ days: days(null, 90) }),
      data: z.object({
        id: z.number().int(),
        name: z.string(),
        days: z.number().int(),
        accounts: z.array(account),
        plays: z.number().int(),
        playedMs: z.number().describe('The play time that is known: see `noTimePlays`.'),
        noTimePlays: z
          .number()
          .int()
          .describe(
            'Imported plays in the range with no play time. They add nothing to `playedMs`: unknown, not zero.',
          ),
        perDay: z.array(
          z.object({
            day: z.string().meta({ format: 'date' }),
            serverId: z.string(),
            plays: z.number().int(),
          }),
        ),
        players: z.array(
          z.object({
            name: z.string(),
            client: z.string().nullable(),
            platform: z.string().nullable(),
            appVersion: z.string().nullable(),
            serverId: z.string(),
            plays: z.number().int(),
            lastPlayAt: time,
            sharedWith: z.number().int().describe('How many other accounts played on it in the range.'),
          }),
        ),
        recentPlays: z.array(
          z.object({
            id: z.number().int(),
            serverId: z.string(),
            title: z.string(),
            subtitle: z.string().nullable(),
            mediaType: z.string(),
            startedAt: time,
            playedMs: z
              .number()
              .nullable()
              .describe('Null for an imported play with no play time: unknown, not zero.'),
            client: z.string().nullable(),
          }),
        ),
      }),
    },
    ({ params, query }) => {
      const p = deps.people.person(params.id, query.days);
      return {
        id: p.person.id,
        name: p.person.name,
        days: p.days,
        accounts: p.accounts.map((a) => ({
          kind: a.kind,
          serverId: a.instanceId,
          serverName: a.instanceName,
          account: a.account,
          lastPlayAt: a.lastPlayAt,
        })),
        plays: p.plays,
        playedMs: p.playedMs,
        noTimePlays: p.noTime,
        perDay: p.perDay.map((d) => ({ day: d.day, serverId: d.instance, plays: d.plays })),
        players: p.devices.map((d) => ({
          name: d.name,
          client: d.client,
          platform: d.platform,
          appVersion: d.appVersion,
          serverId: d.instance,
          plays: d.plays,
          lastPlayAt: d.lastAt,
          sharedWith: d.sharedWith,
        })),
        recentPlays: p.recent.map((r) => ({
          id: r.id,
          serverId: r.instance,
          title: r.title,
          subtitle: r.subtitle,
          mediaType: r.mediaType,
          startedAt: r.startedAt,
          playedMs: r.noTime ? null : r.playedMs,
          client: r.client,
        })),
      };
    },
  );

  api.list(
    {
      id: 'listDevices',
      cost: 10,
      tag: 'People',
      path: '/devices',
      scope: 'people:read',
      summary: 'Players seen, and which ones make a server convert',
      description:
        'Most converting first. A device with too few plays of known delivery is `judged: false` and has no load ' +
        '(null, not 0). The list is worked out whole (at most 200 devices) for every page and cut into pages by ' +
        'position, so a device that changes rank between two requests can be repeated or missed: ask for the pages ' +
        'one after the other, or with `limit=100`, and compare ids when it matters.',
      query: z.object({
        days: days(DEVICE_RANGES, 30),
        tz,
        filter: z
          .enum(DEVICE_FILTERS)
          .default('all')
          .describe('`converted`, `new` or `shared` keeps only those.'),
        ...pageQuery,
      }),
      data: device,
    },
    ({ query, can }) => {
      const r = devicesReport(deps.db, deps.people.owners(), {
        days: query.days,
        tz: query.tz,
        filter: query.filter,
        now: deps.now(),
      });
      return pageOf(
        r.rows.map((d) => deviceOf(d, can('addresses:read'))),
        query,
      );
    },
  );

  api.get(
    {
      id: 'getDevice',
      cost: 5,
      tag: 'People',
      path: '/devices/:id',
      scope: 'people:read',
      summary: 'One device: what it plays and what converts',
      params: z.object({ id }),
      query: z.object({ days: days(DEVICE_RANGES, 30), tz }),
      data: z.object({
        device,
        causes: z.array(
          z.object({
            reason: z.string(),
            plays: z.number().int(),
            convertedMinutes: z.number(),
            share: nullableNumber.describe("Of the device's converted minutes, 0 to 1."),
          }),
        ),
        titles: z.array(z.object({ title: z.string(), plays: z.number().int(), playedMinutes: z.number() })),
      }),
    },
    ({ params, query, can }) => {
      const d = deviceDetail(deps.db, deps.people.owners(), {
        id: params.id,
        days: query.days,
        tz: query.tz,
        now: deps.now(),
      });
      if (!d) throw new HttpError(404, 'notFound');
      return {
        device: deviceOf(d.device, can('addresses:read')),
        causes: d.causes.map((c) => ({ ...c, convertedMinutes: c.minutes })),
        titles: d.titles.map((t) => ({ ...t, playedMinutes: t.minutes })),
      };
    },
  );

  api.get(
    {
      id: 'getDataMoved',
      cost: 10,
      tag: 'People',
      path: '/delivery/moved',
      scope: 'people:read',
      summary: 'Data each person moved',
      description:
        'Under `/delivery` because it is about the upload, but it needs `people:read`: it names people. ' +
        'Bytes per person: `measuredBytes` from the per-minute rates, `estimatedBytes` for older plays (labelled, ' +
        'never mixed in silently). A play with no rate to go by is counted in `unknownPlays` and adds nothing.',
      query: z.object({ days: days(DELIVERY_RANGES, 30), tz }),
      data: z.object({
        days: z.number().int(),
        since: time,
        people: z.array(
          z.object({
            id: z.number().int().nullable().describe('The person; null for an account no person holds.'),
            name: z.string(),
            plays: z.number().int(),
            playedMs: z.number(),
            noTimePlays: z
              .number()
              .int()
              .describe(
                'Imported plays with no play time: they add nothing to `playedMs`, and are not zero minutes.',
              ),
            bytes: z.number(),
            measuredBytes: z.number(),
            estimatedBytes: z.number(),
            unknownPlays: z.number().int(),
          }),
        ),
        others: z.object({ people: z.number().int(), bytes: z.number(), plays: z.number().int() }),
        total: z.object({
          plays: z.number().int(),
          playedMs: z.number(),
          noTimePlays: z.number().int().describe('Imported plays with no play time, over everyone.'),
          bytes: z.number(),
          measuredBytes: z.number(),
          estimatedBytes: z.number(),
          unknownPlays: z.number().int(),
        }),
        measuredFrom: time.nullable().describe('Plays before this have no per-minute record: estimates.'),
        keptDays: z.number().nullable().describe('How many days of plays Wardarr keeps; null for all.'),
      }),
    },
    ({ query }) => {
      const r = movedReport(
        { db: deps.db, now: deps.now(), servers: mediaServers(deps.runtime) },
        { days: query.days, tz: query.tz, server: null },
      );
      return { ...r, people: r.people.map((p) => ({ ...p, id: p.viewerId })) };
    },
  );
}
