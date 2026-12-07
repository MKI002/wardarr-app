// People › Devices. Admins only: a device's name can be a person's name, and
// who used it is personal. Addresses and the servers' device ids never leave
// the server; a device is named by its row id.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { HttpError, parse } from '../http/validate.js';
import type { PeopleService } from '../people/service.js';
import { DEVICE_FILTERS, DEVICE_RANGES, deviceDetail, devicesReport } from './devices.js';

export function registerDevicesRoutes(
  app: FastifyInstance,
  deps: { db: Db; people: PeopleService; now?: () => Date },
): void {
  const range = z.object({
    // Only the ranges the page offers: each one is a bounded read.
    days: z.coerce
      .number()
      .int()
      .refine((n) => (DEVICE_RANGES as readonly number[]).includes(n))
      .default(30),
    /** The viewer's offset from UTC in minutes, so a day is the viewer's day. */
    tz: z.coerce.number().int().min(-840).max(840).default(0),
  });
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/devices', admin, async (req) => {
    const q = parse(range.extend({ filter: z.enum(DEVICE_FILTERS).default('all') }), req.query);
    return devicesReport(deps.db, deps.people.owners(), { ...q, now: deps.now?.() ?? new Date() });
  });

  app.get<{ Params: { id: string } }>('/api/devices/:id', admin, async (req) => {
    const q = parse(range, req.query);
    const id = parse(z.coerce.number().int().min(1), req.params.id);
    const detail = deviceDetail(deps.db, deps.people.owners(), { id, ...q, now: deps.now?.() ?? new Date() });
    if (!detail) throw new HttpError(404, 'notFound');
    return detail;
  });
}
