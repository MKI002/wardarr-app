// Watching › Music and Watching › Live TV. Admins only: they are built from what each account played, and the
// live TV page asks a media server about its tuners. Neither answer carries a name, an address or a device.
import type { LiveTvInfo } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { HttpError, parse } from '../http/validate.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import { LIVE_RANGES, liveTvReport } from './liveTv.js';
import { MUSIC_RANGES, musicReport } from './music.js';

/** A server's answer about its tuners is kept this long: the page may be reloaded, the server is not asked each time. */
const TUNER_TTL_MS = 60_000;

export function registerListeningRoutes(
  app: FastifyInstance,
  deps: { db: Db; runtime: InstanceRuntime; now?: () => Date },
): void {
  const admin = { config: { access: 'admin' as const } };
  const now = () => deps.now?.() ?? new Date();
  const ranges = (allowed: readonly number[]) =>
    z.object({
      // Only the ranges the pages offer: each one is a bounded read.
      days: z.coerce
        .number()
        .int()
        .refine((n) => allowed.includes(n))
        .default(30),
      /** The viewer's offset from UTC in minutes, so a day is the viewer's day. */
      tz: z.coerce.number().int().min(-840).max(840).default(0),
    });

  app.get('/api/streams/music', admin, async (req) => {
    const q = parse(ranges(MUSIC_RANGES), req.query);
    return musicReport(deps.db, { days: q.days, tz: q.tz, now: now() });
  });

  const asked = new Map<string, { at: number; info: Promise<LiveTvInfo> }>();
  const tuners = (id: string): Promise<LiveTvInfo> => {
    const entry = deps.runtime.adapter(id);
    // A server that cannot say has not said: that is "unknown", not a failure.
    if (!entry?.adapter.liveTv) return Promise.resolve({ tuners: null, atLeast: false });
    const hit = asked.get(id);
    if (hit && now().getTime() - hit.at < TUNER_TTL_MS) return hit.info;
    const info = entry.gate.run(() => entry.adapter.liveTv!());
    asked.set(id, { at: now().getTime(), info });
    // A failed read is not kept: the next load asks again.
    info.catch(() => {
      if (asked.get(id)?.info === info) asked.delete(id);
    });
    return info;
  };
  const servers = () =>
    deps.runtime
      .snapshots()
      .filter(({ row, def }) => row.enabled && def.capabilities.includes('sessions'))
      .map(({ row }) => ({ id: row.id, name: row.name }));

  app.get('/api/streams/live-tv', admin, async (req) => {
    const q = parse(ranges(LIVE_RANGES).extend({ server: z.string().min(1).max(64).optional() }), req.query);
    // A server that is not connected has no say: the page only offers connected ones.
    const known = servers();
    if (q.server && !known.some((s) => s.id === q.server)) throw new HttpError(404, 'notFound');
    return liveTvReport(
      { db: deps.db, now: now(), servers: known, tuners },
      { days: q.days, tz: q.tz, server: q.server ?? null },
    );
  });
}
