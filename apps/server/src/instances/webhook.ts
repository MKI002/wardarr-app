// Instant updates: a media server calls Wardarr when playback changes, and
// Wardarr reads that server's sessions right away instead of at the next poll.
//
// The call is public, because Plex, Jellyfin and Emby cannot log in. It is
// protected by a random token in its path, which works like a password: only
// its hash is stored, it can be replaced or removed at any time. What a call
// says is never read, not even parsed: it only makes Wardarr ask the server
// itself, so even a call with a stolen token cannot invent a stream.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../http/validate.js';
import type { InstanceRuntime } from './runtime.js';
import type { InstanceStore } from './store.js';

/** Room for a small attached image; the body is never read, so it need not be larger. */
export const HOOK_BODY_LIMIT = 512 * 1024;
/**
 * A server sends a few calls per play (start, pause, stop and the like). One
 * bucket per sender and connection, so one busy server or a reverse proxy in
 * front of several cannot use up another connection's calls.
 */
const HOOK_RATE = {
  max: 120,
  timeWindow: '1 minute',
  keyGenerator: (req: FastifyRequest) => `${req.ip}|${(req.params as { id?: string }).id ?? ''}`,
};

export const hookPath = (id: string, token: string) => `/api/hooks/media/${encodeURIComponent(id)}/${token}`;

export function registerWebhookRoutes(
  app: FastifyInstance,
  deps: { store: InstanceStore; runtime: InstanceRuntime; publicUrl?: string },
): void {
  const { store, runtime } = deps;
  let base = deps.publicUrl;
  while (base?.endsWith('/')) base = base.slice(0, -1);

  const mediaServer = (id: string) => {
    const row = store.get(id);
    if (!row) throw new HttpError(404, 'notFound');
    if (store.definition(row).category !== 'mediaServer') throw new HttpError(400, 'notAMediaServer');
    return row;
  };

  // A new token, shown this once. The previous one stops working.
  app.post<{ Params: { id: string } }>('/api/instances/:id/webhook', async (req, reply) => {
    const row = mediaServer(req.params.id);
    const token = store.createWebhook(row.id);
    runtime.webhookChanged(row.id, true);
    const path = hookPath(row.id, token);
    reply.header('cache-control', 'no-store');
    return reply.code(201).send({
      webhook: store.toPublic(store.get(row.id)!).webhook,
      path,
      url: base ? `${base}${path}` : null,
    });
  });

  app.delete<{ Params: { id: string } }>('/api/instances/:id/webhook', async (req, reply) => {
    const row = mediaServer(req.params.id);
    store.removeWebhook(row.id);
    runtime.webhookChanged(row.id, false);
    return reply.code(204).send();
  });

  void app.register(async (scope) => {
    // Every format a server sends (multipart, JSON, form data, none) is taken
    // in and dropped unread, up to the size limit.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: HOOK_BODY_LIMIT }, (_req, _body, done) =>
      done(null, null),
    );
    scope.post<{ Params: { id: string; token: string } }>(
      '/api/hooks/media/:id/:token',
      {
        bodyLimit: HOOK_BODY_LIMIT,
        config: { access: 'public', webhook: true, rateLimit: HOOK_RATE },
        // The token is checked after the rate limit and before the body is
        // read. A wrong one and an unknown connection answer the same, so
        // neither can be probed.
        preParsing: async (req, reply, payload) => {
          const { id, token } = req.params;
          if (!token || token.length > 128 || !store.verifyWebhook(id, token))
            return reply.code(404).send({ error: 'notFound' });
          return payload;
        },
      },
      async (req, reply) => {
        runtime.hook(req.params.id);
        return reply.code(204).send();
      },
    );
  });
}
