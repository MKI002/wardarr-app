// Totals without names: where plays came from, what the upload carried, which streams were converted.
// Scope `usage:read`. Nothing here says who watched; the people behind the numbers are `people:read`.
import { z } from 'zod';
import { DELIVERY_RANGES, deliveryReport, mediaServers } from '../../delivery/service.js';
import { HttpError } from '../../http/validate.js';
import { CONVERTED_RANGES, convertedReport } from '../../streams/converted.js';
import { ORIGIN_RANGES } from '../../streams/origins.js';
import type { Api } from '../define.js';
import type { ApiDeps } from './index.js';

/** The ranges the pages offer: each is a bounded read, so the API offers no others. */
const range = (ranges: readonly number[]) =>
  z.coerce
    .number()
    .int()
    .refine((n) => ranges.includes(n), { message: `One of ${ranges.join(', ')}.` })
    .default(30)
    .meta({ description: `Days back from now: ${ranges.join(', ')}.`, enum: [...ranges] });
const tz = z.coerce
  .number()
  .int()
  .min(-840)
  .max(840)
  .default(0)
  .describe('Your offset from UTC in minutes, so a day (and the day buckets) is your day.');

const time = z.string().meta({ format: 'date-time' });
const hourAt = (hours: number | null) => (hours === null ? null : new Date(hours * 3_600_000).toISOString());
const nullableNumber = z.number().nullable();

export function usage(api: Api, deps: ApiDeps): void {
  api.get(
    {
      id: 'getOrigins',
      cost: 10,
      tag: 'Usage',
      path: '/origins',
      scope: 'usage:read',
      summary: 'Where plays came from',
      description:
        'Plays and minutes per place, as large as the location database could say it (a town, a region or only a ' +
        'country) or a class of network that is no place (`home`, `cgnat`, `hosting`, `outside`, `unrecorded`). ' +
        'Coordinates are rounded to about a kilometre. Never an address, never a person. A town is as exact as the ' +
        'location database and the privacy setting allow, so on a small install a town with one play points at ' +
        'one household: read the counts with that in mind.',
      query: z.object({ days: range(ORIGIN_RANGES) }),
      data: z.object({
        days: z.number().int(),
        since: time,
        plays: z.number().int().describe('Plays in the range.'),
        places: z.array(
          z.object({
            key: z.string(),
            level: z.enum(['city', 'region', 'country', 'home', 'cgnat', 'hosting', 'outside', 'unrecorded']),
            country: z.string().nullable().describe('ISO 3166 code.'),
            region: z.string().nullable(),
            city: z.string().nullable(),
            lat: nullableNumber,
            lon: nullableNumber,
            accuracyKm: nullableNumber,
            plays: z.number().int(),
            playedMinutes: z
              .number()
              .describe('Minutes of the plays that say how long they ran: see `noTimePlays`.'),
            noTimePlays: z
              .number()
              .int()
              .describe(
                'Imported plays here whose source did not say how long they ran: their minutes are unknown, not zero.',
              ),
          }),
        ),
        noTimePlays: z
          .number()
          .int()
          .describe('Imported plays in the range with no play time, over every place.'),
        morePlaces: z.number().int().describe('Places left out because the list holds the biggest 150.'),
        cityDays: z
          .number()
          .int()
          .describe('Towns and coordinates are kept this many days; the country stays.'),
      }),
    },
    ({ query }) => {
      const r = deps.origins(query.days);
      return {
        ...r,
        plays: r.total,
        places: r.places.map((p) => ({ ...p, playedMinutes: p.minutes })),
        noTimePlays: r.places.reduce((s, p) => s + p.noTimePlays, 0),
      };
    },
  );

  api.get(
    {
      id: 'getDelivery',
      cost: 10,
      tag: 'Usage',
      path: '/delivery',
      scope: 'usage:read',
      summary: 'What the streams cost your upload',
      description:
        'The load that left your network, against the upload speed set in Wardarr. Unknown stays null: a server that ' +
        'reports no bit rate is listed in `silentRate` and its load is not in the numbers. A stream at home does not ' +
        'count against the upload. Buckets are an hour wide for 7 days, six hours for 30 and a day beyond.',
      lookup: true,
      query: z.object({
        days: range(DELIVERY_RANGES),
        tz,
        server: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe('One media server by its id; all of them when left out. An unknown id answers 404.'),
      }),
      data: z.object({
        days: z.number().int(),
        since: time,
        bucketHours: z.number().int(),
        servers: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            kind: z.string(),
            reportsRate: z.boolean().describe('False: this server does not say how fast it sends.'),
            uplinkKbps: nullableNumber.describe("This server's own upload speed, when one was set."),
          }),
        ),
        silentRate: z.array(z.string()).describe('Names of servers that had streams and no bit rate.'),
        uplinkKbps: nullableNumber.describe(
          'The upload speed Wardarr measures against; null when none is set.',
        ),
        usualKbps: nullableNumber.describe('The usual rate of one stream, from the minutes that had a rate.'),
        streamMinutes: z.number(),
        load: z.object({
          peakKbps: nullableNumber.describe('The busiest minute that left your network.'),
          peakAt: time.nullable(),
          share: nullableNumber.describe('Of the upload, 0 to 1; null without an upload speed.'),
          moreStreams: z
            .number()
            .nullable()
            .describe('How many more usual streams would have fitted at the peak.'),
          nearFullHours: z.number(),
          nearFullTimes: z.number(),
          atMost: z.boolean().describe('The peak adds up several servers, so it is an upper bound.'),
        }),
        peakStreams: z.object({ streams: z.number(), at: time.nullable(), atMost: z.boolean() }),
        playsByNetwork: z
          .object({ home: z.number(), outside: z.number(), unknown: z.number() })
          .describe('Plays in the range by where the player was: your network, elsewhere, or not known.'),
        buckets: z.array(
          z.object({
            from: time,
            awayKbps: nullableNumber.describe('Average sent to players outside your network.'),
            homeKbps: nullableNumber,
            loadKbps: nullableNumber.describe('The busiest minute of the bucket, on your upload.'),
            peakStreams: z.number(),
          }),
        ),
      }),
    },
    ({ query }) => {
      const servers = mediaServers(deps.runtime);
      if (query.server && !servers.some((s) => s.id === query.server)) throw new HttpError(404, 'notFound');
      const r = deliveryReport(
        { db: deps.db, now: deps.now(), servers, held: [] },
        { days: query.days, tz: query.tz, server: query.server ?? null },
      );
      return {
        days: r.days,
        since: r.since,
        bucketHours: r.bucketHours,
        servers: r.servers.map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.adapter,
          reportsRate: s.reportsRate,
          uplinkKbps: s.uplinkKbps,
        })),
        silentRate: r.silentRate,
        uplinkKbps: r.uplink.kbps,
        usualKbps: r.usualKbps,
        streamMinutes: r.streamMinutes,
        load: {
          peakKbps: r.load.peakKbps,
          peakAt: hourAt(r.load.peakAt),
          share: r.load.share,
          moreStreams: r.load.more,
          nearFullHours: r.load.nearFullHours,
          nearFullTimes: r.load.nearFullTimes,
          atMost: r.load.atMost,
        },
        peakStreams: {
          streams: r.peakStreams.streams,
          at: hourAt(r.peakStreams.at),
          atMost: r.peakStreams.atMost,
        },
        playsByNetwork: r.places,
        buckets: r.buckets.map((b) => ({
          from: b.from,
          awayKbps: b.away,
          homeKbps: b.home,
          loadKbps: b.load,
          peakStreams: b.peakStreams,
        })),
      };
    },
  );

  api.get(
    {
      id: 'getConvertedStreams',
      cost: 10,
      tag: 'Usage',
      path: '/converted',
      scope: 'usage:read',
      summary: 'Streams the server converted, and why',
      description:
        'How streams reached players (`direct`, `repackaged`, `converted`) and the reasons the servers gave for ' +
        "converting. A reason is the server's own, not a finding of Wardarr. Plays whose delivery the server did " +
        'not say are counted as `unknown`, never as direct.',
      query: z.object({ days: range(CONVERTED_RANGES), tz }),
      data: z.object({
        days: z.number().int(),
        since: time,
        plays: z.object({
          total: z.number().int(),
          direct: z.number().int(),
          repackaged: z.number().int(),
          converted: z.number().int(),
          unknown: z.number().int(),
        }),
        deliveryMinutes: z
          .object({ direct: z.number(), repackaged: z.number(), converted: z.number() })
          .describe('Stream minutes by how the stream reached the player.'),
        trend: z.array(
          z.object({
            day: z.string().meta({ format: 'date' }).describe('A day in your time zone (see `tz`).'),
            direct: nullableNumber.describe('Stream minutes; null when nothing was recorded that day.'),
            repackaged: nullableNumber,
            converted: nullableNumber,
          }),
        ),
        causes: z.array(
          z.object({
            reason: z.string(),
            plays: z.number().int(),
            convertedMinutes: z.number(),
            titleCount: z.number().int(),
            share: nullableNumber.describe('Of the converted minutes, 0 to 1.'),
            estimatedMinutes: z
              .number()
              .describe('Of `convertedMinutes`, the part counted by whole play time.'),
          }),
        ),
        truncated: z
          .boolean()
          .describe('More converted plays existed than were read; the newest are counted.'),
      }),
    },
    ({ query }) => {
      const r = convertedReport(deps.db, { days: query.days, tz: query.tz, now: deps.now() });
      return {
        ...r,
        deliveryMinutes: r.minutes,
        causes: r.causes.map((c) => ({ ...c, convertedMinutes: c.minutes })),
      };
    },
  );
}
