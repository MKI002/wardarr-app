// People › Signals. Admins only, every route: who looks like they share an account is about the most
// personal thing Wardarr can say, and the evidence names places, networks and devices. No route here
// returns or accepts a player address.
import { PREVIEW_DAYS, RULE_IDS, SIGNAL_STATUSES } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, parse } from '../http/validate.js';
import type { SignalsService } from './service.js';

const id = z.coerce.number().int().min(1);
const rule = z.enum(RULE_IDS);
const teach = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('place'), value: z.string().min(1).max(700) }),
  z.object({ kind: z.literal('network'), value: z.number().int().min(1).max(4_294_967_295) }),
  z.object({ kind: z.literal('country'), value: z.string().length(2) }),
  z.object({ kind: z.literal('device'), value: z.number().int().min(1) }),
  z.object({ kind: z.literal('limit'), rule, value: z.number().int().min(1).max(100) }),
  z.object({ kind: z.literal('away'), until: z.string().max(10) }),
]);

export function registerSignalRoutes(app: FastifyInstance, deps: { signals: SignalsService }): void {
  const { signals } = deps;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { user: { id: string; username: string; displayName: string | null } | null }) => ({
    id: req.user!.id,
    name: (req.user!.displayName ?? req.user!.username).slice(0, 80),
  });

  /** The signals to look at (or the ones marked expected), with who has what open, and how the last pass went. */
  app.get('/api/signals', admin, async (req) => {
    const q = parse(
      z.object({
        view: z.enum(['open', 'expected', 'confirmed', 'all']).default('open'),
        person: id.optional(),
        rule: rule.optional(),
        // A page of the list, never everything: the table is small, the answer still is bounded.
        limit: z.coerce.number().int().min(1).max(200).default(100),
      }),
      req.query,
    );
    return signals.list(q);
  });

  /** Every detection with its settings, what it needs, what it found and what it set aside. */
  app.get('/api/signals/rules', admin, async () => ({
    general: signals.general(),
    rules: signals.ruleViews(),
    state: signals.state(),
  }));

  app.put<{ Params: { rule: string } }>('/api/signals/rules/:rule', admin, async (req) => {
    const r = parse(rule, req.params.rule);
    const b = parse(z.object({ settings: z.record(z.string(), z.unknown()) }), req.body);
    return signals.saveRule(r, b.settings, actor(req));
  });

  /** What these settings would have raised over the last days. Writes nothing. */
  app.post<{ Params: { rule: string } }>('/api/signals/rules/:rule/preview', admin, async (req) => {
    const r = parse(rule, req.params.rule);
    const b = parse(
      z.object({
        settings: z.record(z.string(), z.unknown()),
        days: z.number().int().min(7).max(PREVIEW_DAYS).default(PREVIEW_DAYS),
      }),
      req.body,
    );
    return signals.preview(r, b.settings, b.days);
  });

  app.put('/api/signals/general', admin, async (req) => {
    const b = parse(z.record(z.string(), z.unknown()), req.body);
    return { general: signals.saveGeneral(b) };
  });

  /** Looks now instead of at the next pass. One pass at a time; a call while one runs gets its result. */
  app.post('/api/signals/run', admin, async (req) => {
    const b = parse(z.object({ full: z.boolean().optional() }), req.body ?? {});
    return { state: await signals.run(b) };
  });

  /**
   * Sets what was decided about a signal. `expected` may teach the rules (see `Teach`); with `dryRun`
   * nothing is written and the answer says how many other signals the teaching would cover.
   */
  app.post<{ Params: { id: string } }>('/api/signals/:id/status', admin, async (req) => {
    const b = parse(
      z.object({
        status: z.enum(SIGNAL_STATUSES),
        note: z.string().max(1000).optional(),
        teach: z.array(teach).max(10).optional(),
        dryRun: z.boolean().optional(),
        /** What is taught stops applying after this many days (holiday mode has its own end). */
        expireDays: z.number().int().min(1).max(730).optional(),
      }),
      req.body,
    );
    return signals.setStatus(parse(id, req.params.id), b.status, actor(req), b);
  });

  app.get('/api/signals/exceptions', admin, async (req) => {
    const q = parse(z.object({ person: id.optional() }), req.query);
    return { exceptions: signals.exceptions(q.person) };
  });

  /** Holiday mode for a person from a day (default now) until the end of a day. Needs no signal, so it can be set ahead of a trip. */
  app.post('/api/signals/exceptions', admin, async (req) => {
    const b = parse(
      z.object({ person: id, until: z.string().max(10), from: z.string().max(10).optional() }),
      req.body,
    );
    return { exception: signals.addAway(b.person, b.until, actor(req), b.from) };
  });

  app.delete<{ Params: { id: string } }>('/api/signals/exceptions/:id', admin, async (req) => {
    signals.removeException(parse(id, req.params.id), actor(req));
    return { ok: true };
  });

  // A signal's own page needs no route of its own: the list carries the evidence. This one answers a
  // link to a signal that is gone with a plain 404 instead of an empty list.
  app.get<{ Params: { id: string } }>('/api/signals/:id', admin, async (req) => {
    const s = signals.get(parse(id, req.params.id));
    if (!s) throw new HttpError(404, 'notFound');
    return s;
  });
}
