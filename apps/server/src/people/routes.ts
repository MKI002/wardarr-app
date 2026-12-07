// People. Admin only, every route: who a person is and which accounts they
// have is the most personal data Wardarr holds. Player addresses and device
// ids never leave the server.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../http/validate.js';
import type { PeopleService } from './service.js';

const days = z.coerce.number().int().min(1).max(365);
const id = z.coerce.number().int().min(1);

export function registerPeopleRoutes(app: FastifyInstance, deps: { people: PeopleService }): void {
  const { people } = deps;
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/people', admin, async (req) => {
    const q = parse(z.object({ days: days.default(30) }), req.query);
    return people.list(q.days);
  });

  // Apart from the list: reading the Seerr users and the recent plays can take a moment.
  app.get('/api/people/suggestions', admin, async () => people.suggestions());

  app.get('/api/people/marks', admin, async () => people.marks());

  app.post('/api/people/marks/remove', admin, async (req) => {
    const b = parse(
      z.object({ pair: z.tuple([z.string().min(1).max(400), z.string().min(1).max(400)]) }),
      req.body,
    );
    people.removeMark(b.pair[0], b.pair[1]);
    return { ok: true };
  });

  app.get('/api/people/changes', admin, async () => ({ changes: people.changes() }));

  app.get<{ Params: { id: string } }>('/api/people/:id', admin, async (req) => {
    const q = parse(z.object({ days: days.default(90) }), req.query);
    return people.person(parse(id, req.params.id), q.days);
  });

  app.post('/api/people/merge', admin, async (req) => {
    const b = parse(z.object({ into: id, from: id }), req.body);
    return { change: people.merge(b.into, b.from, req.user!.id) };
  });

  app.post('/api/people/unlink', admin, async (req) => {
    const b = parse(z.object({ account: id, dontSuggest: z.boolean().default(true) }), req.body);
    return { change: people.unlink(b.account, req.user!.id, b.dontSuggest) };
  });

  app.post('/api/people/link-seerr', admin, async (req) => {
    const b = parse(
      z.object({ viewer: id, instanceId: z.string().min(1).max(100), externalId: z.number().int() }),
      req.body,
    );
    return { change: await people.linkSeerr(b.viewer, b.instanceId, b.externalId, req.user!.id) };
  });

  app.post('/api/people/apart', admin, async (req) => {
    const b = parse(
      z.object({
        pairs: z
          .array(z.tuple([z.string().min(1).max(400), z.string().min(1).max(400)]))
          .min(1)
          .max(50),
      }),
      req.body,
    );
    return { change: await people.apart(b.pairs, req.user!.id) };
  });

  app.put<{ Params: { id: string } }>('/api/people/:id/name', admin, async (req) => {
    const b = parse(z.object({ name: z.string().max(200) }), req.body);
    return { change: people.rename(parse(id, req.params.id), b.name, req.user!.id) };
  });

  // Not undoable, and the client says so before it asks.
  app.delete<{ Params: { id: string } }>('/api/people/:id', admin, async (req) => {
    people.forget(parse(id, req.params.id));
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/people/changes/:id/undo', admin, async (req) => {
    people.undo(parse(id, req.params.id));
    return { ok: true };
  });
}
