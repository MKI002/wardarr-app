// The catalog and its three reports. Admins only: it describes what the servers
// hold and, in counts, how people use it. It never carries a name.
import { STALE_DAYS } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../http/validate.js';
import { MAX_PAGE, type CatalogService } from './service.js';

const page = {
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(25),
};
const days = z.coerce
  .number()
  .int()
  .refine((d) => (STALE_DAYS as readonly number[]).includes(d), 'one of the offered periods')
  .default(180);
const opt = z.string().trim().min(1).max(200).optional();

export function registerCatalogRoutes(app: FastifyInstance, deps: { catalog: CatalogService }): void {
  const { catalog } = deps;

  // Coverage per server and the three reports in numbers: one row of the summary, no scan.
  app.get('/api/catalog', async () => ({ ...catalog.overview(), facets: catalog.facets() }));

  app.get('/api/catalog/titles', async (req) => {
    const q = parse(
      z.object({
        ...page,
        server: opt,
        kind: z.enum(['movie', 'show']).optional(),
        library: opt,
        resolution: opt,
        codec: opt,
        genre: opt,
        added: z.enum(['30', '90', '365', 'older']).optional(),
        q: opt,
        yearFrom: z.coerce.number().int().min(1800).max(2200).optional(),
        yearTo: z.coerce.number().int().min(1800).max(2200).optional(),
        minBytes: z.coerce.number().int().min(0).optional(),
        played: z.enum(['never', 'recent', 'stale', 'unfinished', 'duplicate']).optional(),
        days,
        sort: z.enum(['title', 'size', 'added', 'played', 'year', 'quit']).default('title'),
        dir: z.enum(['asc', 'desc']).default('asc'),
      }),
      req.query,
    );
    return catalog.titles(q);
  });

  app.get('/api/catalog/duplicates', async (req) =>
    catalog.duplicates(parse(z.object({ ...page, server: opt }), req.query)),
  );

  app.get('/api/catalog/stale', async (req) =>
    catalog.stale(parse(z.object({ ...page, days, server: opt }), req.query)),
  );

  app.get('/api/catalog/unfinished', async (req) =>
    catalog.unfinished(parse(z.object({ ...page, server: opt }), req.query)),
  );

  // What clearing the sure unplayed titles buys on the disks they are on (admin only, like all of it).
  app.get('/api/catalog/runway', async (req) =>
    catalog.runway(parse(z.object({ days, server: opt }), req.query)),
  );
}
