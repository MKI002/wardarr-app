// Library quality scores: how far every file in Sonarr and Radarr is from the
// best file its quality profile allows. Read-only.
//
// Reading a whole library is slow (Sonarr answers one series at a time), so
// the page never waits for it: a request answers at once with the last
// report Wardarr stored, and an old report starts a read in the background.
// While it runs, `quality.updated` events carry the progress to the page.
import {
  AdapterError,
  analyzeQuality,
  compareFileRows,
  normalizeTitle,
  type QualityFileIndex,
  type QualityFileRow,
  type QualityReport,
  type QualityTier,
} from '@wardarr/core';
import type { EventBus } from '../events/bus.js';
import type { FeatureStore } from '../features/store.js';
import { HttpError } from '../http/validate.js';
import type { InstanceRuntime } from '../instances/runtime.js';

const FEATURE = 'qualityScore';
/** Every scored file, stored apart so the page's report stays small. */
const FILES = 'qualityFiles';
/** Files below their upgrade target are the ones a search can improve. */
const SEARCHABLE: QualityTier[] = ['upgrading', 'penalised'];
/** Most files one search sends. */
export const MAX_SEARCH = 500;
/** A report this old is read again when someone opens the page. */
const TTL_MS = 12 * 3600_000;
/** After a failed read, wait this long before trying again on its own. */
const RETRY_MS = 10 * 60_000;
/** Progress events at most this often. */
const PROGRESS_EVERY_MS = 1_500;

interface Stored {
  /** When the report was made (ISO). */
  at: string | null;
  report: QualityReport | null;
}

interface Details extends Stored {
  error: string | null;
  triedAt: number;
  progress: { done: number; total: number } | null;
}

const EMPTY: Stored = { at: null, report: null };

interface StoredFiles {
  index: QualityFileIndex | null;
}

/** One file as the file list shows it. */
export interface QualityFileView {
  instanceId: string;
  instanceName: string;
  adapter: string;
  adapterName: string;
  fileId: number;
  titleId: number;
  title: string;
  year: number | null;
  name: string | null;
  season: number | null;
  quality: string | null;
  sizeBytes: number;
  profile: string;
  score: number;
  perfect: number;
  target: number | null;
  percent: number;
  tier: QualityTier;
  missing: Array<{ name: string; category: string }>;
  penalties: string[];
  webUrl: string | null;
}

interface Scoped {
  instanceId: string;
  index: QualityFileIndex;
  row: QualityFileRow;
}

function kindOf(err: unknown): string {
  return err instanceof AdapterError ? err.kind : 'badResponse';
}

export class QualityService {
  private readonly details = new Map<string, Details>();
  private readonly indexes = new Map<string, QualityFileIndex | null>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly now: () => number;

  constructor(
    private readonly runtime: InstanceRuntime,
    private readonly opts: { features?: FeatureStore; bus?: EventBus; now?: () => number } = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    runtime.onReload(() => {
      for (const id of this.details.keys()) if (!this.inflight.has(id)) this.details.delete(id);
      this.indexes.clear();
    });
  }

  private eligible() {
    return this.runtime
      .snapshots()
      .filter(({ row, def }) => row.enabled && def.capabilities.includes('qualityScore'));
  }

  private known(instanceId: string): Details {
    const hit = this.details.get(instanceId);
    if (hit) return hit;
    const stored = this.opts.features?.state<Stored>(instanceId, FEATURE, EMPTY) ?? EMPTY;
    const out: Details = { ...EMPTY, ...stored, error: null, triedAt: 0, progress: null };
    this.details.set(instanceId, out);
    return out;
  }

  /** Reads the library of one instance; resolves when done, never rejects. */
  refresh(instanceId: string): Promise<void> {
    const running = this.inflight.get(instanceId);
    if (running) return running;
    const job = this.read(instanceId).finally(() => this.inflight.delete(instanceId));
    this.inflight.set(instanceId, job);
    return job;
  }

  /** Starts a read for one instance, or all, and returns at once. */
  start(instanceId?: string): void {
    const ids = this.eligible().map((e) => e.row.id);
    if (instanceId && !ids.includes(instanceId)) throw new HttpError(404, 'notFound');
    for (const id of instanceId ? [instanceId] : ids) void this.refresh(id);
    this.publish();
  }

  /** Resolves once every background read has finished. */
  async settled(): Promise<void> {
    await Promise.all([...this.inflight.values()]);
  }

  private publish(): void {
    this.opts.bus?.publish({ type: 'quality.updated', audience: 'admin' });
  }

  private async read(instanceId: string): Promise<void> {
    const entry = this.runtime.adapter(instanceId);
    const prev = this.known(instanceId);
    let lastEvent = 0;
    const progress = (done: number, total: number) => {
      prev.progress = { done, total };
      if (this.now() - lastEvent >= PROGRESS_EVERY_MS) {
        lastEvent = this.now();
        this.publish();
      }
    };
    let report: QualityReport | null = null;
    let index: QualityFileIndex | null = null;
    let error: string | null = null;
    try {
      if (!entry?.adapter.qualityScan) throw new AdapterError('unsupported', 'no quality scan');
      const scan = await entry.gate.run(() => entry.adapter.qualityScan!(progress), { trip: false });
      ({ report, index } = analyzeQuality(scan));
    } catch (err) {
      error = kindOf(err);
    }
    const next: Details = {
      at: report ? new Date(this.now()).toISOString() : prev.at,
      report: report ?? prev.report,
      error,
      triedAt: this.now(),
      progress: null,
    };
    this.details.set(instanceId, next);
    if (report) {
      this.indexes.set(instanceId, index);
      try {
        this.opts.features?.saveState(instanceId, FEATURE, { at: next.at, report } satisfies Stored);
        this.opts.features?.saveState(instanceId, FILES, { index } satisfies StoredFiles);
      } catch {
        // The instance was removed while reading.
      }
    }
    this.publish();
  }

  /** Every Sonarr and Radarr with its last report. Old reports start a background read. */
  list(force = false) {
    return this.eligible().map(({ row, def, snapshot }) => {
      this.kick(row.id, force);
      const d = this.known(row.id);
      return {
        instanceId: row.id,
        instanceName: row.name,
        adapter: def.id,
        adapterName: def.name,
        version: snapshot.connection?.version ?? null,
        status: snapshot.status,
        /** When the report shown was made. */
        at: d.at,
        refreshing: this.inflight.has(row.id),
        progress: d.progress,
        error: d.error,
        report: d.report,
        /** Every file is listed (false for a report made before file lists existed). */
        files: this.index(row.id) !== null,
      };
    });
  }

  /** Starts a read when the report is missing, old, failed or has no file list. */
  private kick(instanceId: string, force = false): void {
    const d = this.known(instanceId);
    const due = force || this.now() - d.triedAt >= (d.error ? RETRY_MS : TTL_MS);
    const stale = !d.at || this.now() - Date.parse(d.at) >= TTL_MS;
    if (due && (force || stale || d.error) && !this.inflight.has(instanceId)) void this.refresh(instanceId);
    else this.ensureFiles(instanceId);
  }

  /**
   * Background job (at start and then regularly): builds the report and the
   * file list of every Sonarr and Radarr without anyone opening the page.
   */
  background(): void {
    const before = this.inflight.size;
    for (const { row } of this.eligible()) this.kick(row.id);
    if (this.inflight.size > before) this.publish();
  }

  /**
   * Reports made before Wardarr kept the file list have none: read the
   * library once more so the list fills in, without waiting for the report
   * to grow old. After a failure it waits like any other retry.
   */
  private ensureFiles(instanceId: string): void {
    const d = this.known(instanceId);
    if (!d.report || this.index(instanceId) || this.inflight.has(instanceId)) return;
    if (d.triedAt && this.now() - d.triedAt < RETRY_MS) return;
    void this.refresh(instanceId);
  }

  private index(instanceId: string): QualityFileIndex | null {
    if (this.indexes.has(instanceId)) return this.indexes.get(instanceId) ?? null;
    const stored = this.opts.features?.state<StoredFiles>(instanceId, FILES, { index: null }) ?? {
      index: null,
    };
    this.indexes.set(instanceId, stored.index);
    return stored.index;
  }

  private readonly scoreMaps = new WeakMap<QualityFileIndex, Map<string, { sum: number; n: number }>>();

  /** Mean share of perfect (0 to 1) per title, found by its name and year. */
  private scores(index: QualityFileIndex) {
    let map = this.scoreMaps.get(index);
    if (map) return map;
    map = new Map();
    const titles = new Map(index.titles.map((t) => [t.id, t]));
    for (const f of index.files) {
      const t = titles.get(f.titleId);
      if (!t?.year) continue;
      const key = `${normalizeTitle(t.title)}:${t.year}`;
      const hit = map.get(key) ?? { sum: 0, n: 0 };
      hit.sum += f.percent;
      hit.n++;
      map.set(key, hit);
    }
    this.scoreMaps.set(index, map);
    return map;
  }

  /**
   * Where a title stands in Radarr or Sonarr (percent of the best file its profile
   * allows), matched by name and year; null where no app has it or has not scored it.
   * Reads what the page already keeps, so it asks no app.
   */
  scoreLookup(): (kind: 'movie' | 'show', norm: string, year: number | null) => number | null {
    const maps = this.eligible().flatMap(({ row, def }) => {
      const kind = def.id === 'radarr' ? 'movie' : def.id === 'sonarr' ? 'show' : null;
      const index = kind ? this.index(row.id) : null;
      return kind && index ? [{ kind, map: this.scores(index) }] : [];
    });
    return (kind, norm, year) => {
      if (!norm || !year) return null;
      for (const m of maps) {
        const hit = m.kind === kind ? m.map.get(`${norm}:${year}`) : undefined;
        if (hit) return Math.round((hit.sum / hit.n) * 100);
      }
      return null;
    };
  }

  /** Scored files of one instance or all, worst first. */
  private rows(
    instanceId: string | undefined,
    keep: (row: QualityFileRow, index: QualityFileIndex) => boolean,
  ) {
    const ids = this.eligible().map((e) => e.row.id);
    if (instanceId && !ids.includes(instanceId)) throw new HttpError(404, 'notFound');
    const out: Scoped[] = [];
    for (const id of instanceId ? [instanceId] : ids) {
      const index = this.index(id);
      if (!index) continue;
      for (const row of index.files) if (keep(row, index)) out.push({ instanceId: id, index, row });
    }
    // Each index is sorted already; only several instances need a merge.
    if (!instanceId && ids.length > 1) out.sort((a, b) => compareFileRows(a.row, b.row));
    return out;
  }

  /**
   * Instances whose file list is still being built for the first time, with
   * the progress of the read; starts the read where none runs.
   */
  private reading(instanceId: string | undefined) {
    return this.eligible()
      .filter(({ row }) => !instanceId || row.id === instanceId)
      .filter(({ row }) => {
        if (this.index(row.id)) return false;
        this.kick(row.id);
        return this.inflight.has(row.id) || !!this.known(row.id).report;
      })
      .map(({ row }) => ({ name: row.name, progress: this.known(row.id).progress }));
  }

  /** A page of files, worst first, optionally of one state. */
  files(q: { instance?: string; tier?: QualityTier; offset: number; limit: number }) {
    const rows = this.rows(q.instance, (row) => !q.tier || row.tier === q.tier);
    const reading = this.reading(q.instance);
    const names = new Map(this.eligible().map(({ row, def }) => [row.id, { row, def }]));
    const files = rows
      .slice(q.offset, q.offset + q.limit)
      .map(({ instanceId, index, row }): QualityFileView => {
        const l = lookup(index);
        const title = l.titles.get(row.titleId);
        const profile = title ? l.profiles.get(title.profileId) : undefined;
        const inst = names.get(instanceId)!;
        return {
          instanceId,
          instanceName: inst.row.name,
          adapter: inst.def.id,
          adapterName: inst.def.name,
          fileId: row.id,
          titleId: row.titleId,
          title: title?.title ?? `#${row.titleId}`,
          year: title?.year ?? null,
          name: row.name,
          season: row.season,
          quality: row.quality,
          sizeBytes: row.sizeBytes,
          profile: profile?.name ?? '',
          score: row.score,
          perfect: profile?.perfect ?? 0,
          target: profile?.target ?? null,
          percent: row.percent,
          tier: row.tier,
          missing: row.missing.map((id) => l.formats.get(id) ?? { name: `#${id}`, category: 'other' }),
          penalties: row.penalties.map((id) => l.formats.get(id)?.name ?? `#${id}`),
          webUrl: title?.webUrl ?? null,
        };
      });
    return { total: rows.length, files, reading };
  }

  /**
   * Asks Sonarr and Radarr to search a better release for the `count` worst
   * files below their upgrade target. Files at or above the target are left
   * out: the apps would not replace them anyway.
   */
  async search(q: { instance?: string; tier?: QualityTier; count: number }) {
    const rows = this.rows(q.instance, (row, index) => {
      if (!SEARCHABLE.includes(row.tier) || (q.tier && row.tier !== q.tier)) return false;
      const l = lookup(index);
      const title = l.titles.get(row.titleId);
      const profile = title && l.profiles.get(title.profileId);
      return !!profile && profile.target !== null;
    }).slice(0, q.count);
    const byInstance = new Map<string, Scoped[]>();
    for (const r of rows) byInstance.set(r.instanceId, [...(byInstance.get(r.instanceId) ?? []), r]);
    const names = new Map(this.eligible().map(({ row }) => [row.id, row.name]));
    const results = await Promise.all(
      [...byInstance].map(async ([instanceId, picked]) => {
        const entry = this.runtime.adapter(instanceId);
        const base = { instanceId, instanceName: names.get(instanceId) ?? instanceId, files: picked.length };
        try {
          if (!entry?.adapter.qualitySearch) throw new AdapterError('unsupported', 'no quality search');
          const items = await entry.gate.run(() =>
            entry.adapter.qualitySearch!(picked.map((p) => ({ titleId: p.row.titleId, fileId: p.row.id }))),
          );
          return { ...base, items, error: null };
        } catch (err) {
          return { ...base, items: 0, error: kindOf(err) };
        }
      }),
    );
    return { files: rows.length, instances: results, reading: this.reading(q.instance) };
  }
}

const lookups = new WeakMap<QualityFileIndex, ReturnType<typeof makeLookup>>();

function makeLookup(index: QualityFileIndex) {
  return {
    titles: new Map(index.titles.map((t) => [t.id, t])),
    profiles: new Map(index.profiles.map((p) => [p.id, p])),
    formats: new Map(index.formats.map((f) => [f.id, { name: f.name, category: f.category as string }])),
  };
}

/** Titles, profiles and formats of an index by id, built once per index. */
function lookup(index: QualityFileIndex) {
  let l = lookups.get(index);
  if (!l) lookups.set(index, (l = makeLookup(index)));
  return l;
}
