// History import. Admin only, every route: a play record names who watched what and when. An upload is
// streamed to disk with a size cap; its name, type and contents are never used as a path or run.
import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import { DATE_FORMATS, IMPORT_COLUMNS, TIME_UNITS } from '@wardarr/core';
import { z } from 'zod';
import { HttpError, parse } from '../http/validate.js';
import { UPLOAD_LIMIT, type HistoryImportService } from './service.js';

const OCTET = 'application/octet-stream';
const id = z.coerce.number().int().min(1);

export function registerHistoryImportRoutes(
  app: FastifyInstance,
  deps: { imports: HistoryImportService },
): void {
  const { imports } = deps;
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/history-import', admin, async () => ({ ...imports.list(), sources: imports.sources() }));

  app.get('/api/history-import/coverage', admin, async () => imports.coverage());

  app.get<{ Params: { id: string } }>('/api/history-import/:id', admin, async (req) =>
    imports.detail(parse(id, req.params.id)),
  );

  app.post('/api/history-import/server', admin, async (req, reply) => {
    const b = parse(z.object({ server: z.string().min(1).max(100) }).strict(), req.body);
    return reply.code(201).send(imports.fromServer(b.server, req.user!.id));
  });

  app.put<{ Params: { id: string } }>('/api/history-import/:id/mapping', admin, async (req) => {
    const b = parse(
      z.object({ mapping: z.record(z.string().max(100), z.string().max(100)) }).strict(),
      req.body,
    );
    if (Object.keys(b.mapping).length > 2000) throw new HttpError(400, 'invalidInput');
    return imports.setMapping(parse(id, req.params.id), b.mapping);
  });

  // How the file is read: the table of a database, which column is which field, dates, play-time unit, time zone.
  app.put<{ Params: { id: string } }>('/api/history-import/:id/source', admin, async (req) => {
    const b = parse(
      z
        .object({
          table: z.string().min(1).max(100).optional(),
          columns: z.partialRecord(z.enum(IMPORT_COLUMNS), z.string().max(200)).optional(),
          dateFormat: z.enum(DATE_FORMATS).optional(),
          timeZone: z.string().max(64).optional(),
          unit: z.enum(TIME_UNITS).optional(),
          mapping: z.record(z.string().max(100), z.string().max(100)).optional(),
        })
        .strict(),
      req.body,
    );
    if (b.mapping && Object.keys(b.mapping).length > 2000) throw new HttpError(400, 'invalidInput');
    return imports.setSource(parse(id, req.params.id), b);
  });

  // Forgetting the imports that failed without writing anything, in one go.
  app.post('/api/history-import/discard-failed', admin, async () => ({ removed: imports.discardFailed() }));

  // Imported plays older than a number of days: how many there are, and taking them out (the client confirms first).
  const days = z.coerce.number().int().min(1).max(36500);
  app.get('/api/history-import/older', admin, async (req) => ({
    count: imports.importedOlderThan(parse(z.object({ days }), req.query).days),
  }));
  app.post('/api/history-import/prune', admin, async (req) => {
    const b = parse(z.object({ days }).strict(), req.body);
    req.log.info({ days: b.days, user: req.user!.id }, 'imported plays removal asked for');
    return { removed: await imports.removeImportedBefore(b.days) };
  });

  app.post<{ Params: { id: string } }>('/api/history-import/:id/start', admin, async (req) =>
    imports.start(parse(id, req.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/history-import/:id/pause', admin, async (req) =>
    imports.pause(parse(id, req.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/history-import/:id/finish', admin, async (req) =>
    imports.finish(parse(id, req.params.id)),
  );
  // Takes out what an import brought in: the client confirms first, and the server writes who asked to the log.
  app.post<{ Params: { id: string } }>('/api/history-import/:id/rollback', admin, async (req) => {
    req.log.info({ import: req.params.id, user: req.user!.id }, 'history import rollback asked for');
    return imports.rollback(parse(id, req.params.id));
  });
  app.delete<{ Params: { id: string } }>('/api/history-import/:id', admin, async (req) => {
    imports.discard(parse(id, req.params.id));
    return { ok: true };
  });

  // The upload streams to disk, so it gets a parser of its own that hands the body over unread.
  void app.register(async (scope) => {
    if (scope.hasContentTypeParser(OCTET)) scope.removeContentTypeParser(OCTET);
    scope.addContentTypeParser(OCTET, (_req, payload, done) => done(null, payload));
    scope.post('/api/history-import/file', admin, async (req, reply) => {
      const q = parse(
        z.object({ server: z.string().min(1).max(100), name: z.string().max(200).default('import') }),
        req.query,
      );
      if (Number(req.headers['content-length']) > UPLOAD_LIMIT) throw new HttpError(413, 'tooLarge');
      if (!(req.body instanceof Readable)) throw new HttpError(400, 'empty');
      return reply.code(201).send(await imports.fromFile(q.server, q.name, req.body, req.user!.id));
    });
  });
}
