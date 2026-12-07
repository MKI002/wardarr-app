// People › Automations. Admins only, every route: a rule can tell, message and end streams of people.
// Nothing here takes or returns a player address.
import { AUTOMATION_MODES } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../http/validate.js';
import { PREVIEW_MAX_DAYS, type AutomationsService } from './service.js';

const id = z.coerce.number().int().min(1);
// The definition itself is made wholesome by `normalizeAutomation`; this only bounds what is parsed.
const definition = z.object({
  trigger: z.string().max(40),
  conditions: z.record(z.string(), z.unknown()).default({}),
  actions: z.array(z.record(z.string(), z.unknown())).max(10).default([]),
});
const rule = z.object({
  name: z.string().max(400),
  definition,
  limits: z.record(z.string(), z.unknown()).default({}),
});
const tz = z.coerce.number().int().min(-720).max(840).default(0);

export function registerAutomationRoutes(
  app: FastifyInstance,
  deps: { automations: AutomationsService },
): void {
  const { automations } = deps;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { user: { id: string; username: string; displayName: string | null } | null }) => ({
    id: req.user!.id,
    name: (req.user!.displayName ?? req.user!.username).slice(0, 80),
  });

  /** The rules, the latest firings and the last month, in one read. */
  app.get('/api/automations', admin, async (req, reply) => {
    void reply.header('cache-control', 'no-store');
    return automations.overview(parse(z.object({ tz }), req.query).tz);
  });

  /** The log, newest first, for one rule or all, a page at a time. */
  app.get('/api/automations/runs', admin, async (req) => {
    const q = parse(
      z.object({
        rule: id.optional(),
        before: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).default(25),
      }),
      req.query,
    );
    return { runs: automations.runs(q) };
  });

  app.put('/api/automations/settings', admin, async (req) => ({
    // The switch is a boolean or it is not said: 0, "false" or null never turn automations on by accident.
    settings: automations.saveSettings(parse(z.looseObject({ enabled: z.boolean().optional() }), req.body)),
  }));

  /** What a rule would have done over the last days. Writes nothing; a bit of work, so it is rate limited. */
  app.post(
    '/api/automations/preview',
    { config: { access: 'admin' as const, rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const b = parse(
        z.object({
          definition,
          limits: z.record(z.string(), z.unknown()).default({}),
          days: z.number().int().min(7).max(PREVIEW_MAX_DAYS).default(30),
          tz: z.number().int().min(-720).max(840).default(0),
          ruleId: z.number().int().min(1).optional(),
        }),
        req.body,
      );
      return automations.preview(b, b.days, b.tz, b.ruleId);
    },
  );

  app.post('/api/automations', admin, async (req, reply) =>
    reply.code(201).send(automations.create(parse(rule, req.body), actor(req))),
  );

  app.put<{ Params: { id: string } }>('/api/automations/:id', admin, async (req) =>
    automations.update(parse(id, req.params.id), parse(rule, req.body)),
  );

  /** Off, watching, or on. On for a rule that can reach a player needs `confirm` and a test of this very rule. */
  app.post<{ Params: { id: string } }>('/api/automations/:id/mode', admin, async (req) => {
    const b = parse(
      z.object({
        mode: z.enum(AUTOMATION_MODES),
        confirm: z.boolean().optional(),
        /** The version of the rule the admin saw tried and confirmed. */
        hash: z.string().max(100).optional(),
      }),
      req.body,
    );
    return automations.setMode(parse(id, req.params.id), b.mode, b, actor(req));
  });

  app.delete<{ Params: { id: string } }>('/api/automations/:id', admin, async (req) => {
    automations.remove(parse(id, req.params.id));
    return { ok: true };
  });
}
