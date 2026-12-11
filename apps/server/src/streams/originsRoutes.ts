// Watching > Origins. Admins only: places and who was there are personal data.
// Neither answer holds an address; the places are the ones stored with the plays.
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { PrivacyService } from '../geo/privacy.js';
import type { GeoService } from '../geo/service.js';
import { HttpError, parse } from '../http/validate.js';
import type { PeopleService } from '../people/service.js';
import { MAX_PLAYS_HERE, ORIGIN_RANGES, originsReport, playsFrom, type OriginsReport } from './origins.js';

/**
 * The places report, as the page and the API both ask for it. The year view is half a second of work on a big
 * history, done in the server's only thread. An answer is kept for a minute and dropped at once when plays were
 * added, removed, played further or purged of their towns, or a setting changed. A merge of two people is the one
 * change it does not see: that shows within the minute.
 */
export function originsAnswerer(deps: {
  db: Db;
  people: PeopleService;
  geo: GeoService;
  privacy: PrivacyService;
  now?: () => Date;
}): (days: number) => OriginsReport {
  const memo = new Map<string, { at: number; key: string; answer: OriginsReport }>();
  return (days) => {
    // Every account has a person before plays are joined to people.
    deps.people.sync();
    const settings = deps.privacy.settings();
    const dbs = deps.geo.status().databases;
    const geo = {
      city: dbs.some((d) => d.kind === 'city' && d.type !== null),
      asn: dbs.some((d) => d.kind === 'asn' && d.type !== null),
      // The DB-IP Lite files ask for a credit wherever their places are shown (CC BY 4.0).
      dbip: dbs.some((d) => d.source === 'download' || /dbip/i.test(d.type ?? '')),
    };
    const seen = deps.db.get(
      sql`select count(*) as n, max(id) as last, max(last_seen_at) as seenAt, coalesce(sum(played_ms), 0) as played,
        count(lat) as points, count(country) as countries from stream_history`,
    );
    const key = `${JSON.stringify(seen)}|${settings.cityDays}|${geo.city}|${geo.asn}|${geo.dbip}`;
    const kept = memo.get(String(days));
    if (kept && kept.key === key && Date.now() - kept.at < 60_000) return kept.answer;
    const answer = originsReport(deps.db, {
      days,
      now: deps.now?.() ?? new Date(),
      cityDays: settings.cityDays,
      geo,
    });
    memo.set(String(days), { at: Date.now(), key, answer });
    return answer;
  };
}

export function registerOriginRoutes(
  app: FastifyInstance,
  deps: { db: Db; people: PeopleService; geo: GeoService; privacy: PrivacyService; now?: () => Date },
): void {
  const admin = { config: { access: 'admin' as const } };
  // Only the ranges the page offers: each one is a bounded read.
  const days = z.coerce
    .number()
    .int()
    .refine((n) => (ORIGIN_RANGES as readonly number[]).includes(n))
    .default(30);
  const now = () => deps.now?.() ?? new Date();
  const origins = originsAnswerer(deps);

  app.get('/api/streams/origins', admin, async (req) => origins(parse(z.object({ days }), req.query).days));

  app.get('/api/streams/origins/plays', admin, async (req) => {
    const q = parse(
      z.object({
        days,
        place: z.string().min(1).max(700),
        person: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(MAX_PLAYS_HERE).default(10),
      }),
      req.query,
    );
    deps.people.sync();
    const out = playsFrom(deps.db, {
      days: q.days,
      now: now(),
      place: q.place,
      person: q.person,
      limit: q.limit,
    });
    // A key Wardarr did not write: a bad request, not an empty place.
    if (!out) throw new HttpError(400, 'invalidPlace');
    return out;
  });
}
