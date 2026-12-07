// Watching › Delivery. Admin only, every route: it shows what each person moved, and where their players are.
// It never returns an address, only whether a player was at home, outside, or not known.
import { MAX_UPLINK_SERVERS, UPLINK_MAX_KBPS, UPLINK_MIN_KBPS } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { HttpError, parse } from '../http/validate.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import type { PlaybackPauseService } from '../playback/service.js';
import {
  DELIVERY_RANGES,
  deliveryReport,
  movedReport,
  readDeliverySettings,
  saveDeliverySettings,
  type MediaServer,
} from './service.js';

const rate = z.number().int().min(UPLINK_MIN_KBPS).max(UPLINK_MAX_KBPS);

export function registerDeliveryRoutes(
  app: FastifyInstance,
  deps: { db: Db; runtime: InstanceRuntime; playback?: PlaybackPauseService; now?: () => Date },
): void {
  const admin = { config: { access: 'admin' as const } };
  const now = () => deps.now?.() ?? new Date();
  /** The connections that report sessions: the media servers. */
  const servers = (): MediaServer[] =>
    deps.runtime
      .snapshots()
      .filter(({ row, def }) => row.enabled && def.capabilities.includes('sessions'))
      .map(({ row, def }) => ({ id: row.id, name: row.name, adapter: def.id }));

  const query = z.object({
    // Only the ranges the page offers: each one is a bounded read.
    days: z.coerce
      .number()
      .int()
      .refine((n) => (DELIVERY_RANGES as readonly number[]).includes(n))
      .default(30),
    /** The viewer's offset from UTC in minutes, so a day is the viewer's day. */
    tz: z.coerce.number().int().min(-840).max(840).default(0),
    server: z.string().min(1).max(64).optional(),
  });
  const scoped = (req: { query: unknown }) => {
    const q = parse(query, req.query);
    // A server that is not connected has no say: the page only offers connected ones.
    if (q.server && !servers().some((s) => s.id === q.server)) throw new HttpError(404, 'notFound');
    return { days: q.days, tz: q.tz, server: q.server ?? null };
  };

  app.get('/api/delivery', admin, async (req) =>
    deliveryReport(
      { db: deps.db, now: now(), servers: servers(), held: deps.playback?.heldEpisodes() ?? [] },
      scoped(req),
    ),
  );

  app.get('/api/delivery/moved', admin, async (req) =>
    movedReport({ db: deps.db, now: now(), servers: servers() }, scoped(req)),
  );

  app.get('/api/delivery/settings', admin, async () => ({
    settings: readDeliverySettings(deps.db),
    servers: servers(),
  }));

  // Strict: a body with a key it does not know is refused, and so is a connection that does not exist.
  app.put('/api/delivery/settings', admin, async (req) => {
    const body = parse(
      z
        .object({
          uplinkKbps: rate.nullable(),
          servers: z
            .record(z.string().min(1).max(64), rate)
            .refine((r) => Object.keys(r).length <= MAX_UPLINK_SERVERS),
        })
        .strict(),
      req.body,
    );
    const known = new Set(servers().map((s) => s.id));
    // A speed stored for a server that is switched off or gone is kept as it is: the form does not list it, so
    // it cannot send it, and a save must not lose it (nor fail because of it).
    const stored = readDeliverySettings(deps.db).servers;
    const absent = Object.fromEntries(Object.entries(stored).filter(([id]) => !known.has(id)));
    if (Object.keys(body.servers).some((id) => !known.has(id) && !Object.hasOwn(absent, id)))
      throw new HttpError(400, 'unknownServer');
    return {
      settings: saveDeliverySettings(
        deps.db,
        { ...body, servers: { ...absent, ...body.servers } },
        now().toISOString(),
      ),
    };
  });
}
