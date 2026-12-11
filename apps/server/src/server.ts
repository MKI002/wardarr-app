// Starts Wardarr: data directory, backups, database, background jobs and the
// HTTP server. A restore restarts all of it in place, in the same process.
import type { FastifyBaseLogger } from 'fastify';
import path from 'node:path';
import { buildApp } from './app.js';
import { applyPendingRestore } from './backups/restore.js';
import { BackupService } from './backups/service.js';
import type { Config } from './config.js';
import { openDatabase } from './db/index.js';
import { Scheduler } from './jobs/scheduler.js';
import { deriveAddressKey } from './geo/privacy.js';
import { createSecretBox, loadOrCreateKey } from './security/crypto.js';

export interface RunningServer {
  /** Address the server listens on. */
  address(): string;
  log(): FastifyBaseLogger;
  /** Stops jobs, HTTP server and database. */
  stop(): Promise<void>;
  /** Stops and starts again; applies a staged restore in between. */
  restart(): Promise<void>;
}

interface Instance {
  stop(): Promise<void>;
  address(): string;
  log: FastifyBaseLogger;
}

async function boot(config: Config, webDir: string, requestRestart: () => void): Promise<Instance> {
  const dbFile = path.join(config.dataDir, 'wardarr.db');
  const restored = applyPendingRestore(config.dataDir, dbFile);
  const key = loadOrCreateKey(config.dataDir, config.secretKey);
  const backups = new BackupService({ dir: config.backupDir, dataDir: config.dataDir, secretKey: key });
  const { db, sqlite, close } = openDatabase(dbFile, {
    beforeMigrate: (live) => void backups.createBeforeMigration(live),
  });
  backups.attach(sqlite);
  const {
    app,
    runtime,
    sessions,
    history,
    storage,
    quality,
    catalog,
    signals,
    standing,
    automations,
    violations,
    geo,
  } = await buildApp({
    db,
    box: createSecretBox(key),
    trustProxy: config.trustProxy,
    cookieSecure: config.cookieSecure,
    logLevel: config.logLevel,
    webDir,
    httpTimeoutMs: config.httpTimeoutMs,
    publicUrl: config.publicUrl,
    trashDir: config.trashDir,
    backups,
    restart: requestRestart,
    geo: {
      dir: path.join(config.dataDir, 'geoip'),
      cityPath: config.geoipCity,
      asnPath: config.geoipAsn,
      download: { forcedOff: !config.geoipDownload },
    },
    addressKey: deriveAddressKey(key),
    importDir: path.join(config.dataDir, 'imports'),
  });
  if (restored !== null) app.log.info({ backup: restored }, 'restored backup');

  const scheduler = new Scheduler(app.log);
  runtime.start(scheduler);
  scheduler.schedule('sessions:purge', 3600_000, async () => sessions.purgeExpired(), 60_000);
  // Finished hours are folded once an hour; old plays and measurements go once a day.
  scheduler.schedule('streams:rollup', 3600_000, async () => history.rollup(), 150_000);
  scheduler.schedule('streams:prune', 24 * 3600_000, async () => history.prune(), 120_000);
  // The free location databases: fetched soon after the first start, then checked for a new month every few hours.
  scheduler.schedule('geo:download', 3 * 3600_000, () => geo.refresh(), 15_000);
  // Plays are folded into the catalog's titles once an hour; titles of removed servers go once a day.
  scheduler.schedule('catalog:rollup', 3600_000, () => catalog.rollup(), 200_000);
  scheduler.schedule('catalog:prune', 24 * 3600_000, async () => void catalog.prune(), 210_000);
  scheduler.schedule('storage:prune', 24 * 3600_000, async () => storage.prune(), 180_000);
  // Signals: one pass every ten minutes. An idle server costs one indexed read; a busy one is bounded (RUN_LIMITS).
  scheduler.schedule('signals:detect', 10 * 60_000, async () => void (await signals.run()), 240_000);
  // Standing: make the ledger agree with the signals (also picks up what was confirmed before it existed) and
  // drop lines past their retention. A few rows each, once a day.
  scheduler.schedule(
    'standing:upkeep',
    24 * 3600_000,
    async () => {
      standing.reconcile();
      standing.prune();
    },
    270_000,
  );
  // The log of what rules did is kept keepDays and capped; once a day is enough.
  scheduler.schedule('automations:prune', 24 * 3600_000, async () => automations.prune(), 270_000);
  // The log folds what is older than its keep time into monthly counts, in batches, once a day.
  scheduler.schedule('violations:prune', 24 * 3600_000, async () => void (await violations.prune()), 300_000);
  scheduler.schedule('backups:auto', BackupService.TICK_MS, () => backups.tick(), 90_000);
  // Quality scores and file lists are built at start (once the apps answer)
  // and kept fresh, so the page never waits for a first read.
  scheduler.schedule('quality:refresh', 30 * 60_000, async () => quality.background(), 30_000);

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    scheduler.stop();
    await app.close();
    close();
    throw err;
  }
  return {
    log: app.log,
    address: () => {
      const a = app.server.address();
      return typeof a === 'object' && a ? `http://127.0.0.1:${a.port}` : String(a);
    },
    stop: async () => {
      scheduler.stop();
      await app.close();
      close();
    },
  };
}

export async function startServer(
  config: Config,
  webDir: string,
  hooks: { onRestartFailed?: (err: unknown) => void } = {},
): Promise<RunningServer> {
  let current: Instance;
  let restarting: Promise<void> | null = null;

  const restart = (): Promise<void> => {
    restarting ??= (async () => {
      try {
        await current.stop();
        current = await boot(config, webDir, () => void restart());
      } catch (err) {
        current.log.error({ err }, 'restart failed');
        hooks.onRestartFailed?.(err);
        throw err;
      } finally {
        restarting = null;
      }
    })();
    return restarting;
  };

  current = await boot(config, webDir, () => void restart().catch(() => undefined));
  return {
    address: () => current.address(),
    log: () => current.log,
    stop: async () => {
      await restarting?.catch(() => undefined);
      await current.stop();
    },
    restart,
  };
}
