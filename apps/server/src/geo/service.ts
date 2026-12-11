// Where a player is, from database files on this server. Wardarr downloads the
// free DB-IP Lite city and ASN files by itself and replaces them every month,
// so places work without any setup; an admin can use other MaxMind-format
// files (.mmdb: GeoLite2, GeoIP2) by upload or by a path in the environment.
// A player's address never leaves the server: the download asks for the
// month's file and nothing else.
//
// Every answer says how sure it is: an address that is private, carrier-grade
// NAT or reserved is named as such and never gets a place; a town, region
// or coordinates are left out when the database says it is only sure of
// them within more than 250 km.
import { classifyAddress, hostingNetwork, type AddressKind, type AddressReason } from '@wardarr/core';
import { Reader, type AsnResponse, type CityResponse } from 'mmdb-lib';
import { randomUUID } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { open as openFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import { HttpError } from '../http/validate.js';

export type GeoDatabaseKind = 'city' | 'asn';

/** A database older than this is called out of date. */
export const STALE_DAYS = 60;
/** The largest file an upload may be; the DB-IP city file is about 130 MB. */
export const UPLOAD_LIMIT = 256 * 1024 * 1024;
/** Addresses remembered; a server sees few players, so this is plenty. */
const CACHE_SIZE = 2000;
/** Beyond a radius the database states, town, region and coordinates are a guess, so only the country is given. */
export const CITY_TRUST_KM = 250;
/** The largest a downloaded database may grow when unpacked; the DB-IP city file is about 130 MB. */
export const DOWNLOAD_LIMIT = 512 * 1024 * 1024;
/** A failed download is tried again after this long, a missing new month after a day. */
const RETRY_MS = 6 * 3_600_000;
const RECHECK_MS = 24 * 3_600_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const DAY = 86_400_000;

/** The free DB-IP Lite files (CC BY 4.0), one per month: `2026-12`. */
export const dbipUrl = (kind: GeoDatabaseKind, month: string) =>
  `https://download.db-ip.com/free/dbip-${kind === 'city' ? 'city' : 'asn'}-lite-${month}.mmdb.gz`;

export interface GeoDownloadOptions {
  /** WARDARR_GEOIP_DOWNLOAD=false: never download, whatever the setting says. */
  forcedOff?: boolean;
  /** Where a month's file is; the DB-IP download by default. */
  url?: (kind: GeoDatabaseKind, month: string) => string;
  fetch?: typeof fetch;
}

export interface GeoOptions {
  /** Folder for uploaded and downloaded databases. */
  dir: string;
  /** Paths from the environment; they win over an upload. */
  cityPath?: string;
  asnPath?: string;
  /** Downloads the DB-IP Lite files by itself. Left out (as in tests), nothing is ever downloaded. */
  download?: GeoDownloadOptions;
}

export type DownloadError = 'network' | 'notFound' | 'notADatabase' | 'tooLarge';

/** What the automatic download did last, kept in the folder so a restart does not ask again at once. */
interface DownloadState {
  /** The month of the file in place, `2026-12`. */
  month: string | null;
  checkedAt: string | null;
  error: DownloadError | null;
}

export interface DownloadStatus {
  /** Downloads happen: the setting is on and the environment does not forbid them. */
  enabled: boolean;
  /** The setting as saved. */
  setting: boolean;
  /** WARDARR_GEOIP_DOWNLOAD=false. */
  forcedOff: boolean;
  /** A download is running now. */
  running: boolean;
  checkedAt: string | null;
  /** Why the last try failed; the file in place, if any, is still used. */
  error: DownloadError | null;
}

export type Precision = 'city' | 'region' | 'country' | 'none';

export interface GeoResult {
  kind: AddressKind;
  reason: AddressReason;
  address: string | null;
  /** The finest detail the database is sure of. A country is where the block is used, never only where it is registered. */
  precision: Precision;
  /** ISO 3166-1 alpha-2; the interface names it in the reader's language. */
  countryCode: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  /** The database's own radius around the point; null when it gives none (DB-IP Lite files). */
  accuracyKm: number | null;
  asn: number | null;
  org: string | null;
  /** The address belongs to a network that rents out servers: a VPN, proxy or server. */
  hosting: boolean;
  hostingBy: 'list' | 'name' | null;
}

export interface DatabaseStatus {
  kind: GeoDatabaseKind;
  source: 'env' | 'upload' | 'download' | null;
  /** The database's own name for itself, such as GeoLite2-City. */
  type: string | null;
  builtAt: string | null;
  ageDays: number | null;
  stale: boolean;
  sizeBytes: number | null;
  /** The file named in the environment cannot be used. */
  error: 'unreadable' | 'wrongKind' | null;
}

interface Loaded {
  reader: Reader<CityResponse & AsnResponse>;
  type: string;
  builtAt: Date;
  size: number;
  source: 'env' | 'upload' | 'download';
}

const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const monthBefore = (d: Date) => monthOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)));

/** Which slot a database fills, by the name it gives itself. */
function kindOf(type: string): GeoDatabaseKind | null {
  if (/\b(asn|isp)\b/i.test(type.replace(/[-_]/g, ' '))) return 'asn';
  if (/\b(city|country)\b/i.test(type.replace(/[-_]/g, ' '))) return 'city';
  return null;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 200) : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Reads an .mmdb file into memory, off the event loop; throws when it is not one. */
async function open(file: string, source: Loaded['source']): Promise<Loaded> {
  return parse(await readFile(file), source);
}

/** The database in a buffer; throws when it is not one. */
function parse(buf: Buffer, source: Loaded['source']): Loaded {
  const reader = new Reader<CityResponse & AsnResponse>(buf);
  const meta = reader.metadata;
  // One lookup walks the tree and reads a record, so a cut-off file fails here and not later.
  reader.get(meta.ipVersion === 6 ? '::' : '0.0.0.0');
  return { reader, type: String(meta.databaseType), builtAt: meta.buildEpoch, size: buf.length, source };
}

/** Counts what passes and stops past a limit. */
function capped(limit: number, error: () => Error) {
  let size = 0;
  return async function* (source: AsyncIterable<Buffer>) {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > limit) throw error();
      yield chunk;
    }
  };
}

class DownloadFailed extends Error {
  constructor(readonly code: DownloadError) {
    super(code);
  }
}

export class GeoService {
  private readonly loaded: Record<GeoDatabaseKind, Loaded | null> = { city: null, asn: null };
  private readonly errors: Record<GeoDatabaseKind, DatabaseStatus['error']> = { city: null, asn: null };
  private readonly cache = new Map<string, GeoResult>();
  private state: Record<GeoDatabaseKind, DownloadState> = {
    city: { month: null, checkedAt: null, error: null },
    asn: { month: null, checkedAt: null, error: null },
  };
  private running: Promise<void> | null = null;
  /** The admin's setting (Settings → Privacy); on unless turned off. */
  downloadSetting: () => boolean = () => true;

  constructor(
    private readonly opts: GeoOptions,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private envPath(kind: GeoDatabaseKind): string | undefined {
    return kind === 'city' ? this.opts.cityPath : this.opts.asnPath;
  }

  private uploadPath(kind: GeoDatabaseKind): string {
    // A fixed name per kind: no part of the path comes from the request.
    return path.join(this.opts.dir, kind === 'city' ? 'city.mmdb' : 'asn.mmdb');
  }

  private downloadPath(kind: GeoDatabaseKind): string {
    return path.join(this.opts.dir, kind === 'city' ? 'dbip-city.mmdb' : 'dbip-asn.mmdb');
  }

  private get statePath(): string {
    return path.join(this.opts.dir, 'download.json');
  }

  /**
   * Opens both databases. Called once at start, before anything looks up an
   * address: a lookup then never reads a file, so it never blocks a poll.
   * Leftovers of an upload cut short are removed.
   */
  async load(): Promise<void> {
    if (existsSync(this.opts.dir))
      for (const f of readdirSync(this.opts.dir))
        if (f.startsWith('.upload-') || f.startsWith('.download-'))
          rmSync(path.join(this.opts.dir, f), { force: true });
    this.readState();
    await Promise.all((['city', 'asn'] as const).map((kind) => this.loadSlot(kind)));
  }

  /** The file a slot is read from: one set in the environment, else an upload, else a download. */
  private fileFor(kind: GeoDatabaseKind): { file: string; source: Loaded['source'] } | null {
    const env = this.envPath(kind);
    if (env) return { file: env, source: 'env' };
    if (existsSync(this.uploadPath(kind))) return { file: this.uploadPath(kind), source: 'upload' };
    if (existsSync(this.downloadPath(kind))) return { file: this.downloadPath(kind), source: 'download' };
    return null;
  }

  private async loadSlot(kind: GeoDatabaseKind): Promise<void> {
    const from = this.fileFor(kind);
    let db: Loaded | null = null;
    this.errors[kind] = null;
    if (from) {
      try {
        db = await open(from.file, from.source);
        if (kindOf(db.type) !== kind) {
          db = null;
          this.errors[kind] = 'wrongKind';
        }
      } catch {
        // A broken download is simply fetched again; only a file the admin gave is reported.
        if (from.source === 'download') rmSync(from.file, { force: true });
        else this.errors[kind] = 'unreadable';
      }
    }
    this.loaded[kind] = db;
    this.cache.clear();
  }

  private readState(): void {
    try {
      const raw = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<
        Record<GeoDatabaseKind, unknown>
      >;
      for (const kind of ['city', 'asn'] as const) {
        const s = (raw[kind] ?? {}) as Partial<DownloadState>;
        this.state[kind] = {
          month: typeof s.month === 'string' && /^\d{4}-\d{2}$/.test(s.month) ? s.month : null,
          checkedAt:
            typeof s.checkedAt === 'string' && !Number.isNaN(Date.parse(s.checkedAt)) ? s.checkedAt : null,
          error:
            (['network', 'notFound', 'notADatabase', 'tooLarge'] as const).find((e) => e === s.error) ?? null,
        };
      }
    } catch {
      // No state yet, or a broken one: the next check starts afresh.
    }
  }

  private writeState(): void {
    mkdirSync(this.opts.dir, { recursive: true });
    writeFileSync(this.statePath, JSON.stringify(this.state));
  }

  /** Downloads happen: the feature is set up, the environment allows it and the admin has not turned it off. */
  private downloads(): boolean {
    return !!this.opts.download && !this.opts.download.forcedOff && this.downloadSetting();
  }

  downloadStatus(): DownloadStatus {
    const kinds = (['city', 'asn'] as const).filter(
      (k) => !this.envPath(k) && !existsSync(this.uploadPath(k)),
    );
    const checked = kinds.map((k) => this.state[k].checkedAt).filter((c): c is string => !!c);
    return {
      enabled: this.downloads(),
      setting: this.downloadSetting(),
      forcedOff: !!this.opts.download?.forcedOff,
      running: this.running !== null,
      checkedAt: checked.sort().at(-1) ?? null,
      error: kinds.map((k) => this.state[k].error).find((e) => e !== null) ?? null,
    };
  }

  /**
   * Keeps the downloaded databases current: fetches a slot's file when it has
   * none, and the new month's file once it is out. A slot filled by an upload
   * or the environment is left alone. Runs one at a time; `force` skips the
   * waits after a failure or a check today.
   */
  refresh(force = false): Promise<void> {
    if (!this.downloads()) return Promise.resolve();
    this.running ??= (async () => {
      try {
        for (const kind of ['asn', 'city'] as const) await this.refreshSlot(kind, force);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Waits for a download that is running; for tests and a clean stop. */
  async settled(): Promise<void> {
    await this.running;
  }

  private async refreshSlot(kind: GeoDatabaseKind, force: boolean): Promise<void> {
    if (this.envPath(kind) || existsSync(this.uploadPath(kind))) return;
    const now = this.now();
    const st = this.state[kind];
    const have = this.loaded[kind]?.source === 'download' ? st.month : null;
    const thisMonth = monthOf(now);
    if (have === thisMonth) return;
    const since = st.checkedAt ? now.getTime() - Date.parse(st.checkedAt) : Infinity;
    // After a failure, and while the new month is not out yet, ask again only now and then.
    if (!force && since < (st.error || !have ? RETRY_MS : RECHECK_MS)) return;
    const months = have === monthBefore(now) ? [thisMonth] : [thisMonth, monthBefore(now)];
    let error: DownloadError | null = null;
    let month: string | null = have;
    for (const m of months) {
      try {
        await this.fetchInto(kind, m);
        month = m;
        error = null;
        break;
      } catch (e) {
        error = e instanceof DownloadFailed ? e.code : 'network';
        // Only a month that is not out yet moves on to the one before.
        if (error !== 'notFound') break;
      }
    }
    // The new month is simply not out yet while last month's file is in place.
    if (error === 'notFound' && have) error = null;
    this.state[kind] = { month, checkedAt: now.toISOString(), error };
    this.writeState();
  }

  /** Downloads a month's file, unpacks it to disk and puts it in place once it reads as the right kind. */
  private async fetchInto(kind: GeoDatabaseKind, month: string): Promise<void> {
    const dl = this.opts.download!;
    const url = (dl.url ?? dbipUrl)(kind, month);
    mkdirSync(this.opts.dir, { recursive: true });
    const tmp = path.join(this.opts.dir, `.download-${randomUUID()}`);
    try {
      let res: Response;
      try {
        res = await (dl.fetch ?? fetch)(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      } catch {
        throw new DownloadFailed('network');
      }
      if (res.status === 404) throw new DownloadFailed('notFound');
      if (!res.ok || !res.body) throw new DownloadFailed('network');
      try {
        await pipeline(
          Readable.fromWeb(res.body as WebReadableStream<Uint8Array>),
          createGunzip(),
          capped(DOWNLOAD_LIMIT, () => new DownloadFailed('tooLarge')),
          createWriteStream(tmp, { flush: true }),
        );
      } catch (e) {
        if (e instanceof DownloadFailed) throw e;
        // A cut connection and a file that is not gzip look alike from here.
        throw new DownloadFailed(
          /incorrect header|unexpected end|invalid/i.test(String(e)) ? 'notADatabase' : 'network',
        );
      }
      // Only one copy in memory: the old file goes first and comes back when the new one is no good.
      const old = this.loaded[kind];
      if (old?.source === 'download') this.loaded[kind] = null;
      let db: Loaded;
      try {
        db = await open(tmp, 'download');
        if (kindOf(db.type) !== kind) throw new Error('wrong kind');
      } catch {
        if (old?.source === 'download') this.loaded[kind] = old;
        throw new DownloadFailed('notADatabase');
      }
      // An upload made meanwhile wins.
      if (this.envPath(kind) || existsSync(this.uploadPath(kind))) return;
      renameSync(tmp, this.downloadPath(kind));
      this.loaded[kind] = db;
      this.errors[kind] = null;
      this.cache.clear();
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  private db(kind: GeoDatabaseKind): Loaded | null {
    return this.loaded[kind] ?? null;
  }

  status(): { databases: DatabaseStatus[]; staleDays: number; download: DownloadStatus } {
    const databases = (['city', 'asn'] as const).map((kind): DatabaseStatus => {
      const db = this.db(kind);
      const ageDays = db
        ? Math.max(0, Math.floor((this.now().getTime() - db.builtAt.getTime()) / DAY))
        : null;
      return {
        kind,
        source: this.envPath(kind) ? 'env' : (db?.source ?? null),
        type: db?.type ?? null,
        builtAt: db?.builtAt.toISOString() ?? null,
        ageDays,
        stale: ageDays !== null && ageDays > STALE_DAYS,
        sizeBytes: db?.size ?? null,
        error: this.errors[kind],
      };
    });
    return { databases, staleDays: STALE_DAYS, download: this.downloadStatus() };
  }

  /** What Wardarr can say about an address. Never throws. */
  lookup(raw: string | null | undefined): GeoResult {
    const c = classifyAddress(raw);
    const result: GeoResult = {
      kind: c.kind,
      reason: c.reason,
      address: c.address ?? null,
      precision: 'none',
      countryCode: null,
      region: null,
      city: null,
      lat: null,
      lon: null,
      accuracyKm: null,
      asn: null,
      org: null,
      hosting: false,
      hostingBy: null,
    };
    // Only public addresses have a place. Documentation ranges are looked up
    // too: no real database holds them, and invented test databases can.
    if (!c.address || (c.kind !== 'public' && c.reason !== 'documentation')) return result;
    const hit = this.cache.get(c.address);
    if (hit) {
      // Map order is the eviction order; a hit moves to the back.
      this.cache.delete(c.address);
      this.cache.set(c.address, hit);
      return hit;
    }
    Object.assign(result, this.place(c.address), this.network(c.address));
    if (this.cache.size >= CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(c.address, result);
    return result;
  }

  private place(ip: string): Partial<GeoResult> {
    let rec: CityResponse | null;
    try {
      rec = this.db('city')?.reader.get(ip) ?? null;
    } catch {
      return {};
    }
    if (!rec) return {};
    // Only the country the block is used in; where it is registered says nothing about the player.
    const iso = str(rec.country?.iso_code);
    const countryCode = iso && /^[A-Z]{2}$/.test(iso) ? iso : null;
    const accuracyKm = num(rec.location?.accuracy_radius);
    // Town, region and point only with a country, and not when the database itself says it is only sure
    // of them within more than CITY_TRUST_KM. Without a radius (the DB-IP files give none) they are
    // given as approximate; the maps then draw them with an unsure radius of their own.
    const sure = countryCode !== null && (accuracyKm === null || accuracyKm <= CITY_TRUST_KM);
    const city = sure ? str(rec.city?.names?.en) : null;
    const region = sure ? str(rec.subdivisions?.[0]?.names?.en) : null;
    const precision: Precision = city ? 'city' : region ? 'region' : countryCode ? 'country' : 'none';
    return {
      precision,
      countryCode,
      region,
      city,
      lat: sure ? num(rec.location?.latitude) : null,
      lon: sure ? num(rec.location?.longitude) : null,
      accuracyKm,
    };
  }

  private network(ip: string): Partial<GeoResult> {
    let rec: AsnResponse | null;
    try {
      rec = this.db('asn')?.reader.get(ip) ?? null;
    } catch {
      return {};
    }
    if (!rec) return {};
    const n = num(rec.autonomous_system_number);
    const asn = n !== null && Number.isInteger(n) && n > 0 ? n : null;
    const org = str(rec.autonomous_system_organization);
    const hosting = hostingNetwork(asn, org);
    return { asn, org, hosting: !!hosting, hostingBy: hosting?.by ?? null };
  }

  /**
   * Stores an uploaded database in its slot, which Wardarr tells from the
   * file itself. The file is written to disk as it arrives, never held whole
   * in memory, and checked before it replaces anything.
   */
  async upload(body: Readable): Promise<DatabaseStatus> {
    mkdirSync(this.opts.dir, { recursive: true });
    const tmp = path.join(this.opts.dir, `.upload-${randomUUID()}`);
    try {
      let size = 0;
      await pipeline(
        body,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            size += chunk.length;
            yield chunk;
          }
        },
        capped(UPLOAD_LIMIT, () => new HttpError(413, 'tooLarge')),
        // On disk before it replaces anything, so a power cut cannot leave half a file in its slot.
        createWriteStream(tmp, { flush: true }),
      );
      if (size === 0) throw new HttpError(400, 'notADatabase');
      // Which slot, from the file's own metadata at its end, before the file is read whole.
      const peeked = await metadataType(tmp);
      const guess = peeked === null ? null : kindOf(peeked);
      if (peeked !== null && !guess)
        throw new HttpError(400, 'unknownDatabase', { type: peeked.slice(0, 80) });
      if (guess && this.envPath(guess)) throw new HttpError(409, 'setByEnvironment', { kind: guess });
      // Only one copy of a database in memory: the old one goes before the new one is read,
      // and comes back from its file when the new one is no good.
      if (guess) this.loaded[guess] = null;
      this.cache.clear();
      const restore = async () => {
        if (guess) await this.loadSlot(guess);
      };
      let db: Loaded;
      try {
        db = await open(tmp, 'upload');
      } catch {
        await restore();
        throw new HttpError(400, 'notADatabase');
      }
      const kind = kindOf(db.type);
      if (!kind || (guess && kind !== guess)) {
        await restore();
        throw new HttpError(400, 'unknownDatabase', { type: db.type.slice(0, 80) });
      }
      if (this.envPath(kind)) throw new HttpError(409, 'setByEnvironment', { kind });
      renameSync(tmp, this.uploadPath(kind));
      this.loaded[kind] = db;
      this.errors[kind] = null;
      this.cache.clear();
      return this.status().databases.find((d) => d.kind === kind)!;
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  /**
   * Removes an uploaded database; the downloaded one, if any, takes its place
   * again. A downloaded one can be removed while downloads are off. One set in
   * the environment stays.
   */
  async remove(kind: GeoDatabaseKind): Promise<void> {
    if (this.envPath(kind)) throw new HttpError(409, 'setByEnvironment', { kind });
    if (existsSync(this.uploadPath(kind))) rmSync(this.uploadPath(kind), { force: true });
    else if (this.downloads()) throw new HttpError(409, 'downloadsOn', { kind });
    else {
      rmSync(this.downloadPath(kind), { force: true });
      this.state[kind] = { month: null, checkedAt: null, error: null };
      this.writeState();
    }
    this.loaded[kind] = null;
    await this.loadSlot(kind);
  }
}

const MARKER = Buffer.from('\xAB\xCD\xEFMaxMind.com', 'latin1');
const TYPE_KEY = Buffer.from('database_type');

/**
 * The `database_type` from the metadata at the end of an .mmdb file, read
 * without loading the file: null when it cannot be found this way (then the
 * whole file is read and checked).
 */
async function metadataType(file: string): Promise<string | null> {
  const fh = await openFile(file, 'r');
  try {
    const { size } = await fh.stat();
    // The format keeps its metadata in the last 128 KiB.
    const length = Math.min(size, 128 * 1024);
    const tail = Buffer.alloc(length);
    await fh.read(tail, 0, length, size - length);
    const meta = tail.lastIndexOf(MARKER);
    if (meta < 0) return null;
    const at = tail.indexOf(TYPE_KEY, meta + MARKER.length);
    if (at < 0) return null;
    // The value: a UTF-8 string (type 2) with a length below 29 bytes or one extra length byte.
    let i = at + TYPE_KEY.length;
    const ctrl = tail[i++];
    if (ctrl === undefined || ctrl >> 5 !== 2) return null;
    let len = ctrl & 0x1f;
    if (len === 29) len = 29 + (tail[i++] ?? 0);
    else if (len > 29) return null;
    return tail.toString('utf8', i, Math.min(i + len, tail.length));
  } finally {
    await fh.close();
  }
}
