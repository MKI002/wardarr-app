// People › Standing. Admins only, every route: a person's standing is derived from what an admin
// decided about them, and the history names who decided and why. Nothing here accepts or returns a
// player address; nothing acts on anyone.
import { STANDING_MAX_ADJUST, STANDING_MAX_NOTE } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, parse } from '../http/validate.js';
import type { StandingService } from './service.js';

const id = z.coerce.number().int().min(1);

export function registerStandingRoutes(app: FastifyInstance, deps: { standing: StandingService }): void {
  const { standing } = deps;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { user: { id: string; username: string; displayName: string | null } | null }) => ({
    id: req.user!.id,
    name: (req.user!.displayName ?? req.user!.username).slice(0, 80),
  });

  /** Everyone with something that counts now, lowest first. People who are clean are not listed. */
  app.get('/api/standing', admin, async () => ({ people: standing.list(), settings: standing.settings() }));

  /** What confirming a signal would do to its person's standing, before the admin does it. */
  app.get('/api/standing/preview', admin, async (req) => {
    const q = parse(z.object({ signal: id }), req.query);
    const p = standing.previewSignal(q.signal);
    if (!p) throw new HttpError(404, 'notFound');
    return p;
  });

  app.get('/api/standing/settings', admin, async () => ({ settings: standing.settings() }));

  /** Applies to what is recorded from now on; lines already in the ledger keep the terms they were made under. */
  app.put('/api/standing/settings', admin, async (req) => {
    const b = parse(z.record(z.string(), z.unknown()), req.body);
    return { settings: standing.saveSettings(b) };
  });

  /** One person: their history, line by line, and what it adds up to now. */
  app.get<{ Params: { person: string } }>('/api/standing/:person', admin, async (req) =>
    standing.detail(parse(id, req.params.person)),
  );

  /** A movement by hand. The note is required: it is the only evidence there is. */
  app.post<{ Params: { person: string } }>('/api/standing/:person/adjust', admin, async (req) => {
    const b = parse(
      z.object({
        points: z.number().int().min(-STANDING_MAX_ADJUST).max(STANDING_MAX_ADJUST),
        note: z
          .string()
          .min(3)
          .max(STANDING_MAX_NOTE * 2),
      }),
      req.body,
    );
    return standing.adjust(parse(id, req.params.person), b.points, b.note, actor(req));
  });

  /** Takes back a hand adjustment. The line stays in the history, marked as taken back. */
  app.post<{ Params: { id: string } }>('/api/standing/lines/:id/withdraw', admin, async (req) => {
    const b = parse(
      z.object({
        note: z
          .string()
          .max(STANDING_MAX_NOTE * 2)
          .optional(),
      }),
      req.body ?? {},
    );
    return standing.withdraw(parse(id, req.params.id), actor(req), b.note);
  });
}
