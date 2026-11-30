// Covers of what plays right now. The browser asks Wardarr, and Wardarr asks
// the media server with its own token, so neither the server's address nor
// its token reaches the browser. Only covers of current streams are served:
// the route cannot be used to page through a library.
import type { FastifyInstance } from 'fastify';
import type { InstanceRuntime } from '../instances/runtime.js';
import { HttpError } from '../http/validate.js';
import { ImageCache } from './tmdb.js';

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;

/** The URL the web UI loads a stream's cover from. */
export function streamArtworkUrl(instanceId: string, ref: string | undefined): string | null {
  return ref ? `/api/images/streams/${encodeURIComponent(instanceId)}?ref=${encodeURIComponent(ref)}` : null;
}

export function registerStreamArtworkRoutes(
  app: FastifyInstance,
  deps: { runtime: InstanceRuntime; cache?: ImageCache },
): void {
  const cache = deps.cache ?? new ImageCache();

  app.get<{ Params: { instanceId: string }; Querystring: { ref?: string } }>(
    '/api/images/streams/:instanceId',
    async (req, reply) => {
      const { instanceId } = req.params;
      const ref = typeof req.query.ref === 'string' ? req.query.ref : '';
      if (!ref || ref.length > 256) throw new HttpError(404, 'notFound');
      const key = `${instanceId}\u0000${ref}`;
      let hit = cache.get(key);
      if (!hit) {
        const current = deps.runtime
          .snapshots()
          .find(({ row }) => row.id === instanceId && row.enabled)
          ?.snapshot.sessions?.some((s) => s.artwork === ref);
        const entry = deps.runtime.adapter(instanceId);
        if (!current || !entry?.adapter.artwork) throw new HttpError(404, 'notFound');
        let image;
        try {
          image = await Promise.race([
            entry.adapter.artwork(ref),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS).unref(),
            ),
          ]);
        } catch {
          throw new HttpError(404, 'notFound');
        }
        if (image.body.length > MAX_BYTES) throw new HttpError(404, 'notFound');
        hit = { type: image.type, body: Buffer.from(image.body) };
        cache.set(key, hit);
      }
      reply.header('content-type', hit.type);
      // The reference changes with the image, so the browser may keep it.
      reply.header('cache-control', 'private, max-age=86400');
      reply.header('x-content-type-options', 'nosniff');
      return reply.send(hit.body);
    },
  );
}
