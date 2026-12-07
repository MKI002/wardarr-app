// Where a player is, from local databases only. Wardarr reads MaxMind-format
// files (.mmdb: GeoLite2, GeoIP2 or the DB-IP lite files) that the admin
// provides, by path in the environment or by upload. It never asks a service
// on the internet and never downloads a database by itself.
//
// Every answer says how sure it is: an address that is private, carrier-grade
// NAT or reserved is named as such and never gets a place; a town, region
// or coordinates are only given when the database names its accuracy and it
// is good enough, otherwise only the country.
import { classifyAddress, hostingNetwork, type AddressKind, type AddressReason } from '@wardarr/core';
import { Reader, type AsnResponse, type CityResponse } from 'mmdb-lib';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { open as openFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from '../http/validate.js';

export type GeoDatabaseKind = 'city' | 'asn';

/** A database older than this is called out of date. */
export const STALE_DAYS = 60;
/** The largest file an upload may be; the DB-IP city file is about 130 MB. */
export const UPLOAD_LIMIT = 256 * 1024 * 1024;
/** Addresses remembered; a server sees few players, so this is plenty. */
const CACHE_SIZE = 2000;
/** Beyond this radius (or without one) town, region and coordinates are a guess, so only the country is given. */
export const CITY_TRUST_KM = 250;
const DAY = 86_400_000;

export interface GeoOptions {
  /** Folder for uploaded databases. */
  dir: string;
  /** Paths from the environment; they win over an upload. */
  cityPath?: string;
  asnPath?: string;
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
  source: 'env' | 'upload' | null;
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
}

/** Which slot a database fills, by the name it gives itself. */
function kindOf(type: string): GeoDatabaseKind | null {
  if (/\b(asn|isp)\b/i.test(type.replace(/[-_]/g, ' '))) return 'asn';
  if (/\b(city|country)\b/i.test(type.replace(/[-_]/g, ' '))) return 'city';
  return null;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 200) : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Reads an .mmdb file into memory, off the event loop; throws when it is not one. */
async function open(file: string): Promise<Loaded> {
  return parse(await readFile(file));
}

/** The database in a buffer; throws when it is not one. */
function parse(buf: Buffer): Loaded {
  const reader = new Reader<CityResponse & AsnResponse>(buf);
  const meta = reader.metadata;
  // One lookup walks the tree and reads a record, so a cut-off file fails here and not later.
  reader.get(meta.ipVersion === 6 ? '::' : '0.0.0.0');
  return { reader, type: String(meta.databaseType), builtAt: meta.buildEpoch, size: buf.length };
}

export class GeoService {
  private readonly loaded: Record<GeoDatabaseKind, Loaded | null> = { city: null, asn: null };
  private readonly errors: Record<GeoDatabaseKind, DatabaseStatus['error']> = { city: null, asn: null };
  private readonly cache = new Map<string, GeoResult>();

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

  /**
   * Opens both databases. Called once at start, before anything looks up an
   * address: a lookup then never reads a file, so it never blocks a poll.
   * Leftovers of an upload cut short are removed.
   */
  async load(): Promise<void> {
    if (existsSync(this.opts.dir))
      for (const f of readdirSync(this.opts.dir))
        if (f.startsWith('.upload-')) rmSync(path.join(this.opts.dir, f), { force: true });
    await Promise.all((['city', 'asn'] as const).map((kind) => this.loadSlot(kind)));
  }

  private async loadSlot(kind: GeoDatabaseKind): Promise<void> {
    const env = this.envPath(kind);
    const file = env ?? this.uploadPath(kind);
    let db: Loaded | null = null;
    this.errors[kind] = null;
    if (env || existsSync(file)) {
      try {
        db = await open(file);
        if (kindOf(db.type) !== kind) {
          db = null;
          this.errors[kind] = 'wrongKind';
        }
      } catch {
        this.errors[kind] = 'unreadable';
      }
    }
    this.loaded[kind] = db;
    this.cache.clear();
  }

  private db(kind: GeoDatabaseKind): Loaded | null {
    return this.loaded[kind] ?? null;
  }

  status(): { databases: DatabaseStatus[]; staleDays: number } {
    const databases = (['city', 'asn'] as const).map((kind): DatabaseStatus => {
      const db = this.db(kind);
      const ageDays = db
        ? Math.max(0, Math.floor((this.now().getTime() - db.builtAt.getTime()) / DAY))
        : null;
      return {
        kind,
        source: this.envPath(kind) ? 'env' : db ? 'upload' : null,
        type: db?.type ?? null,
        builtAt: db?.builtAt.toISOString() ?? null,
        ageDays,
        stale: ageDays !== null && ageDays > STALE_DAYS,
        sizeBytes: db?.size ?? null,
        error: this.errors[kind],
      };
    });
    return { databases, staleDays: STALE_DAYS };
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
    // Town, region and point only with a country, when the database says how close it is and that is close enough.
    const sure = countryCode !== null && accuracyKm !== null && accuracyKm <= CITY_TRUST_KM;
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
            if (size > UPLOAD_LIMIT) throw new HttpError(413, 'tooLarge');
            yield chunk;
          }
        },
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
        db = await open(tmp);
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

  /** Removes an uploaded database. One set in the environment stays. */
  remove(kind: GeoDatabaseKind): void {
    if (this.envPath(kind)) throw new HttpError(409, 'setByEnvironment', { kind });
    rmSync(this.uploadPath(kind), { force: true });
    this.loaded[kind] = null;
    this.errors[kind] = null;
    this.cache.clear();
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
