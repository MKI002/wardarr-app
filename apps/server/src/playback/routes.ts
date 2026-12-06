// Pause while streaming. Admin only (the default access).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../http/validate.js';
import type { PlaybackPauseService } from './service.js';

const target = z.object({
  enabled: z.boolean(),
  streams: z.enum(['any', 'converted']),
  place: z.enum(['anywhere', 'outside', 'home']),
  minStreams: z.number().int().min(1).max(20),
  action: z.enum(['pause', 'limit']),
  limitBytes: z
    .number()
    .int()
    .min(100 * 1024)
    .max(10 * 1024 ** 3),
  nodes: z.array(z.string().min(1).max(200)).max(50),
});

const settingsBody = z.object({
  enabled: z.boolean(),
  ignoredServers: z.array(z.string().min(1).max(64)).max(100),
  countPaused: z.boolean(),
  resumeDelayMinutes: z.number().int().min(0).max(120),
  targets: z.record(z.string().min(1).max(64), target),
});

export function registerPlaybackRoutes(app: FastifyInstance, deps: { playback: PlaybackPauseService }): void {
  const { playback } = deps;

  app.get('/api/stream-pause', async () => playback.view());

  app.put('/api/stream-pause/settings', async (req) => {
    const config = await playback.saveConfig(parse(settingsBody, req.body));
    return { config };
  });

  /** Resumes everything Wardarr paused, and pauses nothing again until this playback has ended. */
  app.post('/api/stream-pause/resume', async () => {
    await playback.resumeNow();
    return { ok: true };
  });
}
