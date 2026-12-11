// Privacy settings, location databases and a test lookup. Admin only (the
// default access): addresses and places are personal data.
import { PRIVACY_LIMITS } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { HttpError, parse } from '../http/validate.js';
import type { StreamHistoryService } from '../streams/history.js';
import type { PrivacyService } from './privacy.js';
import { UPLOAD_LIMIT, type GeoService } from './service.js';

const days = z.number().int().min(PRIVACY_LIMITS.days.min).max(PRIVACY_LIMITS.days.max);
const settingsBody = z
  .object({ addressMode: z.enum(['full', 'truncated', 'hashed', 'none']), addressDays: days, cityDays: days })
  .strict();
const OCTET = 'application/octet-stream';

export function registerGeoRoutes(
  app: FastifyInstance,
  deps: { geo: GeoService; privacy: PrivacyService; history: StreamHistoryService },
): void {
  const { geo, privacy, history } = deps;
  // historyDays 0: plays are kept for good.
  const view = () => ({
    settings: privacy.settings(),
    geo: geo.status(),
    historyDays: history.settings().historyKeepDays,
  });

  app.get('/api/privacy', async () => view());

  app.put('/api/privacy/settings', async (req) => {
    privacy.save(parse(settingsBody, req.body));
    return view();
  });

  /** What the given settings would remove for good at the next clean-up; changes nothing. */
  app.post('/api/privacy/impact', async (req) => privacy.impact(parse(settingsBody, req.body)));

  /** A POST, so the address never shows up in a URL or an access log. */
  app.post('/api/geo/lookup', async (req) => {
    const { address } = parse(z.object({ address: z.string().max(100) }).strict(), req.body);
    return geo.lookup(address);
  });

  app.delete<{ Params: { kind: string } }>('/api/geo/databases/:kind', async (req) => {
    await geo.remove(parse(z.enum(['city', 'asn']), req.params.kind));
    return view();
  });

  /** Turns the automatic download on or off; turned on, it starts at once in the background. */
  app.put('/api/geo/download', async (req) => {
    const { enabled } = parse(z.object({ enabled: z.boolean() }).strict(), req.body);
    privacy.setDownloadDatabases(enabled);
    if (enabled) void geo.refresh(true);
    return view();
  });

  /** Tries the download again now, in the background; the view says it is running. */
  app.post('/api/geo/download/run', async () => {
    void geo.refresh(true);
    return view();
  });

  // The upload streams to disk, so it gets a parser of its own that hands the
  // body over unread; other routes keep the shared one.
  void app.register(async (scope) => {
    if (scope.hasContentTypeParser(OCTET)) scope.removeContentTypeParser(OCTET);
    scope.addContentTypeParser(OCTET, (_req, payload, done) => done(null, payload));
    scope.post('/api/geo/databases', async (req, reply) => {
      if (Number(req.headers['content-length']) > UPLOAD_LIMIT) throw new HttpError(413, 'tooLarge');
      if (!(req.body instanceof Readable)) throw new HttpError(400, 'notADatabase');
      await geo.upload(req.body);
      return reply.code(201).send(view());
    });
  });
}
