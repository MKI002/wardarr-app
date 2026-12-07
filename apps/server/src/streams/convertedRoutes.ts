// Quality › Converted streams. Admins only: it is about formats and players.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { parse } from '../http/validate.js';
import { CONVERTED_RANGES, convertedReport } from './converted.js';

export function registerConvertedRoutes(app: FastifyInstance, deps: { db: Db; now?: () => Date }): void {
  const query = z.object({
    // Only the ranges the page offers: each one is a bounded read.
    days: z.coerce
      .number()
      .int()
      .refine((n) => (CONVERTED_RANGES as readonly number[]).includes(n))
      .default(30),
    /** The viewer's offset from UTC in minutes, so a day is the viewer's day. */
    tz: z.coerce.number().int().min(-840).max(840).default(0),
  });
  app.get('/api/streams/converted', { config: { access: 'admin' } }, async (req) => {
    const q = parse(query, req.query);
    return convertedReport(deps.db, { days: q.days, tz: q.tz, now: deps.now?.() ?? new Date() });
  });
}
