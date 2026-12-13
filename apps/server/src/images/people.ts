// Profile pictures of people (admins only, like everything about people). The
// browser asks Wardarr for a person; Wardarr asks the media server of the
// person's most recently used account, with its own token, so the server's
// address and token never reach the browser. Only a person Wardarr knows is
// served, and only the picture of one of their own accounts.
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/index.js';
import { HttpError } from '../http/validate.js';
import type { InstanceRuntime } from '../instances/runtime.js';
import { ImageCache } from './tmdb.js';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 8000;
/** Accounts of one person asked at most, most recently used first. */
const MAX_ACCOUNTS = 3;
/** A person without a picture is asked again after this long, so a new picture shows up the same day. */
const MISS_MS = 30 * 60_000;
/** A picture is kept this long before it is read again. */
const HIT_MS = 6 * 3_600_000;

export function registerPeopleImageRoutes(
  app: FastifyInstance,
  deps: { db: Db; runtime: InstanceRuntime; cache?: ImageCache; now?: () => number },
): void {
  const cache = deps.cache ?? new ImageCache();
  const now = deps.now ?? Date.now;
  const misses = new Map<number, number>();
  const read = new Map<number, number>();

  app.get<{ Params: { id: string } }>('/api/images/people/:id', async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'notFound');
    const key = `person\u0000${id}`;
    const at = now();
    let hit = (read.get(id) ?? 0) > at - HIT_MS ? cache.get(key) : undefined;
    if (!hit) {
      if ((misses.get(id) ?? 0) > at - MISS_MS) throw new HttpError(404, 'notFound');
      const accounts = deps.db.all(sql`
        select a.instance_id as instanceId, a.account as account,
          (select max(h.started_at) from stream_history h where h.instance_id = a.instance_id and h.user = a.account) as lastAt
        from viewer_accounts a
        where a.viewer_id = ${id} and a.kind = 'media'
        order by lastAt desc nulls last, a.id
        limit ${MAX_ACCOUNTS}
      `) as Array<{ instanceId: string; account: string }>;
      for (const a of accounts) {
        const entry = deps.runtime.adapter(a.instanceId);
        if (!entry?.adapter.avatar) continue;
        try {
          const image = await Promise.race([
            entry.gate.run(() => entry.adapter.avatar!(a.account)),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS).unref(),
            ),
          ]);
          if (image.body.length > MAX_BYTES) continue;
          hit = { type: image.type, body: Buffer.from(image.body) };
          break;
        } catch {
          // No picture on this server (or it did not answer): try the next account.
        }
      }
      if (!hit) {
        misses.set(id, at);
        throw new HttpError(404, 'notFound');
      }
      misses.delete(id);
      read.set(id, at);
      cache.set(key, hit);
    }
    reply.header('content-type', hit.type);
    reply.header('cache-control', 'private, max-age=3600');
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(hit.body);
  });
}
