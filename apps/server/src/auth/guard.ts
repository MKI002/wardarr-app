// Default-deny access control and CSRF protection for every route.
//
// Every route requires an admin session unless its config says otherwise.
// Public routes must be declared explicitly with `config: { access: 'public' }`.
// State-changing requests must come from the same origin and carry the
// session's CSRF token (or, before login, the Wardarr request header that a
// cross-site form cannot send).
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { SESSION_COOKIE, type SessionStore } from './sessions.js';
import type { Access } from './types.js';

export const CSRF_HEADER = 'x-csrf-token';
export const REQUEST_HEADER = 'x-wardarr-request';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface RegisteredRoute {
  method: string;
  url: string;
  access: Access;
  /** Token in the path instead of a session; see `config.webhook`. */
  webhook?: boolean;
  /** For `key` routes: the scope a key needs. */
  scope?: string;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function sameOrigin(req: FastifyRequest): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(origin);
    return o.host === req.host && o.protocol === `${req.protocol}:`;
  } catch {
    return false;
  }
}

function deny(reply: FastifyReply, status: 401 | 403, code: string) {
  return reply.code(status).send({ error: code });
}

export const authGuard = fp<{
  sessions: SessionStore;
  routes: RegisteredRoute[];
  /** Checks the key of a `key` route and answers the request itself when it is refused. */
  keyAuth?: (req: FastifyRequest, reply: FastifyReply) => void | Promise<void>;
}>(async (app: FastifyInstance, opts) => {
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.decorateRequest('apiKey', null);

  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const access: Access = route.config?.access ?? 'admin';
    for (const method of methods) {
      if (method === 'HEAD') continue;
      opts.routes.push({
        method,
        url: route.url,
        access,
        webhook: route.config?.webhook,
        scope: route.config?.scope,
      });
    }
  });

  app.addHook('onRequest', async (req, reply) => {
    const access: Access = req.routeOptions.config?.access ?? 'admin';
    // Called by another server with a secret token in its path: no session, so no CSRF.
    if (access === 'public' && req.routeOptions.config?.webhook) return;
    // The read API ignores cookies altogether: a key is the only way in, so there is no CSRF to guard against.
    if (access === 'key') {
      if (!opts.keyAuth) return deny(reply, 401, 'unauthenticated');
      return opts.keyAuth(req, reply);
    }
    const auth = opts.sessions.validate(req.cookies[SESSION_COOKIE]);
    if (auth) {
      req.user = auth.user;
      req.authSession = auth.session;
    }

    if (UNSAFE.has(req.method)) {
      if (!sameOrigin(req)) return deny(reply, 403, 'crossOrigin');
      if (auth) {
        const token = req.headers[CSRF_HEADER];
        if (typeof token !== 'string' || !safeEqual(token, auth.session.csrfToken)) {
          return deny(reply, 403, 'csrf');
        }
      } else if (req.headers[REQUEST_HEADER] !== '1') {
        return deny(reply, 403, 'csrf');
      }
    }

    if (access === 'public') return;
    if (!req.user) return deny(reply, 401, 'unauthenticated');
    if (access === 'admin' && req.user.role !== 'admin') return deny(reply, 403, 'forbidden');
  });
});
