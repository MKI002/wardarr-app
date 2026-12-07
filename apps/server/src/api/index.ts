// The read API: its routes under /api/v1, the OpenAPI document, and the admin routes that manage keys.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APP_VERSION } from '../version.js';
import { HttpError, parse } from '../http/validate.js';
import { chargeKey } from './auth.js';
import { Api, API_BASE } from './define.js';
import { MAX_KEYS, RATE_DEFAULT, RATE_MAX, RATE_MIN, type ApiKeyStore } from './keys.js';
import { buildOpenApi } from './openapi.js';
import { SCOPES } from './scopes.js';
import { MODULES, type ApiDeps } from './v1/index.js';

export { ApiKeyStore, deriveApiKeyKey } from './keys.js';
export { keyAuth } from './auth.js';

const keyId = z
  .string()
  .length(12)
  .regex(/^[0-9a-f]+$/);

export function registerApi(app: FastifyInstance, deps: ApiDeps & { keys: ApiKeyStore }): Api {
  const api = new Api(app, chargeKey(deps.keys));
  for (const module of MODULES) module(api, deps);

  // The document says nothing about the install: it is the same for everyone, so it needs no key.
  let document: ReturnType<typeof buildOpenApi> | null = null;
  app.get(`${API_BASE}/openapi.json`, { config: { access: 'public' } }, async (_req, reply) => {
    document ??= buildOpenApi(api.endpoints, APP_VERSION);
    void reply.header('cache-control', 'public, max-age=300');
    return document;
  });

  // Anything else under /api/v1 needs a key too (a missing path must not tell a stranger what exists), then says so.
  app.get(`${API_BASE}/*`, { config: { access: 'key' } }, async () => {
    throw new HttpError(404, 'notFound');
  });
  app.route({
    method: ['POST', 'PUT', 'PATCH', 'DELETE'],
    url: `${API_BASE}/*`,
    config: { access: 'key' },
    handler: async (_req, reply) =>
      reply.code(405).header('allow', 'GET').send({ error: 'methodNotAllowed' }),
  });

  // ------------------------------------------------ keys, managed from Settings (an admin's session)
  const { keys } = deps;
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/api-keys', admin, async () => ({
    keys: keys.list(),
    scopes: SCOPES.map((s) => ({ id: s.id, sensitive: s.sensitive, needs: 'needs' in s ? s.needs : null })),
    limits: { max: MAX_KEYS, rateMin: RATE_MIN, rateMax: RATE_MAX, rateDefault: RATE_DEFAULT },
    base: API_BASE,
  }));

  // The one answer that holds a secret, so it is never cached or logged; the secret cannot be read again.
  app.post('/api/api-keys', admin, async (req, reply) => {
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(60),
        scopes: z.array(z.string().max(40)).min(1).max(SCOPES.length),
        ratePerMinute: z.number().int().min(RATE_MIN).max(RATE_MAX).default(RATE_DEFAULT),
        // Left out, a key expires in a year (what the form offers first); null is a key that does not expire.
        expiresInDays: z.number().int().min(1).max(730).nullable().default(365),
      }),
      req.body,
    );
    const made = keys.create(req.user!.id, body);
    req.log.info({ key: made.key.prefix, by: req.user!.username }, 'api key made');
    void reply.header('cache-control', 'no-store');
    return reply.code(201).send(made);
  });

  app.post<{ Params: { id: string } }>('/api/api-keys/:id/revoke', admin, async (req) => {
    const id = parse(keyId, req.params.id);
    if (!keys.revoke(id)) throw new HttpError(404, 'notFound');
    req.log.info({ key: `wdr_${id}`, by: req.user!.username }, 'api key revoked');
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/api-keys/:id', admin, async (req) => {
    const id = parse(keyId, req.params.id);
    if (!keys.remove(id)) throw new HttpError(404, 'notFound');
    req.log.info({ key: `wdr_${id}`, by: req.user!.username }, 'api key removed');
    return { ok: true };
  });

  return api;
}
