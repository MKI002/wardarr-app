// What Wardarr keeps of a player's address and place. The stream recorder
// looks the address up while it is in memory, then stores only what these
// settings allow: the address as it is, its network, or a keyed fingerprint,
// and the place as compact fields.
import {
  normalizeAddress,
  normalizePrivacy,
  privacyCutoffs,
  truncateAddress,
  type AddressKind,
  type PrivacySettings,
} from '@wardarr/core';
import { and, eq, isNotNull, lt, or, sql } from 'drizzle-orm';
import { createHmac } from 'node:crypto';
import type { Db } from '../db/index.js';
import { privacySettings, streamHistory } from '../db/schema.js';
import type { GeoResult } from './service.js';

/**
 * The key for address fingerprints, derived from the server's secret key
 * so it never leaves the server and is not the key that encrypts credentials.
 */
export function deriveAddressKey(secretKey: Buffer): Buffer {
  return createHmac('sha256', secretKey).update('wardarr:player-address:v1').digest();
}

/**
 * The form of an address that may be stored, or null when it is not an
 * address. A fingerprint is an HMAC with the server's key: the same address
 * gives the same text again, so plays can still be matched, but neither the
 * text nor a list of all addresses leads back to it without the key.
 */
export function protectAddress(
  ip: string | null | undefined,
  settings: Pick<PrivacySettings, 'addressMode'>,
  key: Buffer,
): string | null {
  const address = normalizeAddress(ip);
  if (!address || settings.addressMode === 'none') return null;
  if (settings.addressMode === 'full') return address;
  if (settings.addressMode === 'truncated') return truncateAddress(address) ?? null;
  return `h:${createHmac('sha256', key).update(address).digest('base64url').slice(0, 22)}`;
}

/** The place of a play, as the recorder stores it next to the play. */
export interface GeoFields {
  geoKind: AddressKind;
  country: string | null;
  region: string | null;
  city: string | null;
  /** Rounded to 0.01° (about 1 km): the database is never finer than that. */
  lat: number | null;
  lon: number | null;
  accuracyKm: number | null;
  asn: number | null;
  org: string | null;
  hosting: boolean;
}

const round = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

export function geoFields(r: GeoResult): GeoFields {
  return {
    geoKind: r.kind,
    country: r.countryCode,
    region: r.region,
    city: r.city,
    lat: round(r.lat),
    lon: round(r.lon),
    accuracyKm: r.accuracyKm,
    asn: r.asn,
    org: r.org,
    hosting: r.hosting,
  };
}

const ROW = 1;

export class PrivacyService {
  /** Read on every poll by the recorder, so kept in memory; `save` replaces it. */
  private cached: PrivacySettings | null = null;

  constructor(
    private readonly db: Db,
    private readonly addressKey: Buffer,
  ) {}

  private downloadCached: boolean | null = null;

  private raw(): Record<string, unknown> {
    return this.db.select().from(privacySettings).where(eq(privacySettings.id, ROW)).get()?.config ?? {};
  }

  private write(config: Record<string, unknown>): void {
    const updatedAt = new Date().toISOString();
    this.db
      .insert(privacySettings)
      .values({ id: ROW, config, updatedAt })
      .onConflictDoUpdate({ target: privacySettings.id, set: { config, updatedAt } })
      .run();
  }

  settings(): PrivacySettings {
    this.cached ??= normalizePrivacy(this.raw());
    return this.cached;
  }

  save(input: PrivacySettings): PrivacySettings {
    const config = normalizePrivacy(input);
    // Other keys in the row (the download setting) stay.
    this.write({ ...this.raw(), ...config });
    this.cached = config;
    return config;
  }

  /** Wardarr downloads the free location databases by itself and keeps them current; on unless turned off. */
  downloadDatabases(): boolean {
    this.downloadCached ??= this.raw().geoDownload !== false;
    return this.downloadCached;
  }

  setDownloadDatabases(on: boolean): void {
    this.write({ ...this.raw(), geoDownload: on });
    this.downloadCached = on;
  }

  /** The address as the current settings allow it to be stored. */
  protect(ip: string | null | undefined): string | null {
    return protectAddress(ip, this.settings(), this.addressKey);
  }

  /** Plays that started before these times lose their address, or keep only their country. */
  cutoffs(now = new Date()) {
    return privacyCutoffs(this.settings(), now);
  }

  /**
   * How many stored plays would lose their address, or their town and
   * coordinates, at the next clean-up under other settings: what a shorter
   * time removes for good.
   */
  impact(next: PrivacySettings, now = new Date()): { addresses: number; places: number } {
    const c = privacyCutoffs(normalizePrivacy(next), now);
    const count = (where: ReturnType<typeof and>) =>
      Number(
        this.db
          .select({ n: sql<number>`count(*)` })
          .from(streamHistory)
          .where(where)
          .get()?.n ?? 0,
      );
    return {
      addresses: count(and(lt(streamHistory.startedAt, c.addressBefore), isNotNull(streamHistory.address))),
      places: count(
        and(
          lt(streamHistory.startedAt, c.cityBefore),
          or(isNotNull(streamHistory.region), isNotNull(streamHistory.city), isNotNull(streamHistory.lat)),
        ),
      ),
    };
  }
}
