// Watching > Origins. Admins only: places and who was there are personal data.
// Neither answer holds an address; the places are the ones stored with the plays.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { PrivacyService } from '../geo/privacy.js';
import type { GeoService } from '../geo/service.js';
import { HttpError, parse } from '../http/validate.js';
import type { PeopleService } from '../people/service.js';
import { MAX_PLAYS_HERE, ORIGIN_RANGES, originsReport, playsFrom } from './origins.js';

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

  app.get('/api/streams/origins', admin, async (req) => {
    const q = parse(z.object({ days }), req.query);
    // Every account has a person before plays are joined to people.
    deps.people.sync();
    const settings = deps.privacy.settings();
    const dbs = deps.geo.status().databases;
    return originsReport(deps.db, {
      days: q.days,
      now: now(),
      cityDays: settings.cityDays,
      geo: {
        city: dbs.some((d) => d.kind === 'city' && d.type !== null),
        asn: dbs.some((d) => d.kind === 'asn' && d.type !== null),
      },
    });
  });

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
