// API keys. A key looks like `wdr_<12 hex>_<43 characters>`: the first part names the row (and is what the list
// and the logs show), the second is a random secret that exists in clear text only in the answer that made it.
// The row holds a salted scrypt hash of the secret (fixed low cost, see `hash`). A secret is 256 random bits, so
// there is nothing to guess and the cost is only there so that a copy of the database is not a list of fast
// hashes; the check stays at about a millisecond on the request path.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { apiKeys, users } from '../db/schema.js';
import { HttpError } from '../http/validate.js';
import type { Role } from '../auth/types.js';
import { effectiveScopes, scopeInfo } from './scopes.js';

const PREFIX = 'wdr_';
const ID_LENGTH = 12;
const TOKEN_MAX = 128;
export const MAX_KEYS = 50;
export const RATE_MIN = 10;
export const RATE_MAX = 600;
export const RATE_DEFAULT = 60;
/** Wrong keys one address may try in a minute before its next wrong key is turned away. A right key is never held back by this. */
export const WRONG_KEYS_PER_MINUTE = 20;
/**
 * The most the reports and one-person lookups (cost 5 or 10) may take together, across all keys, in a minute.
 * A call takes its cost times a weight for its range (1 for 7 and 30 days, 2 for 90, 4 for a year), so this is
 * twelve reports of a month or three of a year. They run on the server's only thread, so many keys must not
 * add up to more than this.
 */
export const HEAVY_UNITS_PER_MINUTE = 120;
/** The last-used time is written at most this often per key: a busy key does not write on every request. */
const TOUCH_MS = 60_000;

/**
 * Hash version 2: scrypt, N=1024, r=8, p=1, 32 bytes, a random salt per key. A fixed low cost on purpose: it runs
 * on every request (about 1 ms), and the input is 256 random bits, so what it adds is only that a leaked database
 * is no list of fast hashes. There is no pepper from the server key: the input is already unguessable.
 */
function hash(secret: string, salt: string): Buffer {
  return scryptSync(secret, Buffer.from(salt, 'hex'), 32, { N: 1024, r: 8, p: 1 });
}
/** What a key that does not exist is compared with, so a wrong id costs as much as a wrong secret. */
const NOTHING_SALT = '00'.repeat(16);
const NOTHING = hash('no such key', NOTHING_SALT);

/** A key as the list shows it: never the secret and never its hash. */
export interface ApiKeyView {
  id: string;
  /** `wdr_` and the public part: what to look for in a list or a log line. */
  prefix: string;
  name: string;
  scopes: string[];
  ratePerMinute: number;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  /** The admin who made it. */
  owner: string;
}

export type KeyRefusal = 'unauthenticated' | 'keyRevoked' | 'keyExpired' | 'ownerDisabled';

export interface KeyAuth {
  id: string;
  name: string;
  userId: string;
  role: Role;
  /** Scopes that count: those on the key that its owner's role still reaches. */
  scopes: Set<string>;
  ratePerMinute: number;
  expiresAt: string | null;
  /** When the key was used before this request. */
  lastUsedAt: string | null;
}

export interface NewKey {
  name: string;
  scopes: string[];
  ratePerMinute?: number;
  /** Days from now; null for a key that does not expire. */
  expiresInDays?: number | null;
}

export class ApiKeyStore {
  /** Key id to the time its last-used stamp was written; an entry exists only for keys used since the server began. */
  private readonly touched = new Map<string, number>();
  /** In memory: a restart gives everyone a fresh minute. */
  readonly limits = {
    /** Requests used per key; a call costs what its endpoint says. */
    perKey: new WindowLimiter(),
    /** Cost of the heavy calls of all keys together. */
    heavy: new WindowLimiter(),
    /** Wrong keys per address. */
    wrong: new WindowLimiter(),
  };

  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(): ApiKeyView[] {
    return this.db
      .select({ k: apiKeys, owner: users.displayName, username: users.username })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .orderBy(desc(apiKeys.createdAt))
      .all()
      .map(({ k, owner, username }) => ({
        id: k.id,
        prefix: `${PREFIX}${k.id}`,
        name: k.name,
        scopes: k.scopes,
        ratePerMinute: k.ratePerMinute,
        createdAt: k.createdAt,
        lastUsedAt: k.lastUsedAt,
        expiresAt: k.expiresAt,
        revokedAt: k.revokedAt,
        owner: owner ?? username,
      }));
  }

  /** Makes a key. The secret is in the return value and nowhere else: it cannot be read again. */
  create(userId: string, input: NewKey): { secret: string; key: ApiKeyView } {
    const scopes = [...new Set(input.scopes)];
    const bad = scopes.find((s) => !scopeInfo(s));
    if (bad || scopes.length === 0) throw new HttpError(400, 'invalidScopes');
    for (const s of scopes) {
      const needs = scopeInfo(s)!.needs;
      if (needs && !scopes.includes(needs)) throw new HttpError(400, 'scopeNeedsOther', { scope: s, needs });
    }
    if (this.db.select({ id: apiKeys.id }).from(apiKeys).all().length >= MAX_KEYS)
      throw new HttpError(409, 'tooManyKeys');
    const id = randomBytes(ID_LENGTH / 2).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    const salt = randomBytes(16).toString('hex');
    const at = this.now();
    this.db
      .insert(apiKeys)
      .values({
        id,
        name: input.name.trim(),
        secretHash: hash(secret, salt).toString('hex'),
        secretSalt: salt,
        userId,
        scopes,
        ratePerMinute: input.ratePerMinute ?? RATE_DEFAULT,
        createdAt: at.toISOString(),
        expiresAt: input.expiresInDays
          ? new Date(at.getTime() + input.expiresInDays * 86_400_000).toISOString()
          : null,
      })
      .run();
    const key = this.list().find((k) => k.id === id)!;
    return { secret: `${PREFIX}${id}_${secret}`, key };
  }

  /** Stops a key at once. It stays in the list, so the record of who had it stays. Revoking twice keeps the first time. */
  revoke(id: string): boolean {
    this.db
      .update(apiKeys)
      .set({ revokedAt: this.now().toISOString() })
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
      .run();
    return this.db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.id, id)).all().length > 0;
  }

  remove(id: string): boolean {
    this.touched.delete(id);
    return this.db.delete(apiKeys).where(eq(apiKeys.id, id)).returning({ id: apiKeys.id }).all().length > 0;
  }

  /**
   * The key behind a token, or why not. The token is cut by position (no pattern is matched against what the
   * caller sent), the hash is compared in constant time, and the reason for a refusal is only told to a caller
   * who has the whole secret.
   */
  authenticate(token: string): KeyAuth | KeyRefusal {
    if (token.length > TOKEN_MAX || !token.startsWith(PREFIX)) return 'unauthenticated';
    const id = token.slice(PREFIX.length, PREFIX.length + ID_LENGTH);
    if (token.charAt(PREFIX.length + ID_LENGTH) !== '_') return 'unauthenticated';
    const secret = token.slice(PREFIX.length + ID_LENGTH + 1);
    const row = this.db
      .select({ k: apiKeys, role: users.role, disabled: users.disabled })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .where(eq(apiKeys.id, id))
      .get();
    const stored = row ? Buffer.from(row.k.secretHash, 'hex') : NOTHING;
    const same = timingSafeEqual(stored, hash(secret, row ? row.k.secretSalt : NOTHING_SALT));
    if (!row || !same) return 'unauthenticated';
    if (row.k.revokedAt) return 'keyRevoked';
    const at = this.now();
    if (row.k.expiresAt && Date.parse(row.k.expiresAt) <= at.getTime()) return 'keyExpired';
    if (row.disabled) return 'ownerDisabled';
    this.touch(id, at);
    return {
      id,
      name: row.k.name,
      userId: row.k.userId,
      role: row.role,
      scopes: effectiveScopes(row.k.scopes, row.role),
      ratePerMinute: row.k.ratePerMinute,
      expiresAt: row.k.expiresAt,
      lastUsedAt: row.k.lastUsedAt,
    };
  }

  private touch(id: string, at: Date) {
    const last = this.touched.get(id);
    if (last !== undefined && at.getTime() - last >= 0 && at.getTime() - last < TOUCH_MS) return;
    this.touched.set(id, at.getTime());
    this.db.update(apiKeys).set({ lastUsedAt: at.toISOString() }).where(eq(apiKeys.id, id)).run();
  }
}

/**
 * Requests per fixed window per name. The map holds one small entry per name seen in the window and is swept
 * when it grows, so a flood of made-up names cannot grow it without bound.
 */
export class WindowLimiter {
  private readonly hits = new Map<string, { start: number; n: number }>();

  constructor(
    private readonly windowMs = 60_000,
    private readonly cap = 5000,
  ) {}

  /** Counts a request of `cost` unless that would pass `max` (`ok` is false then), and `reset` is the seconds until the window turns over. */
  hit(
    name: string,
    max: number,
    at = Date.now(),
    cost = 1,
  ): { ok: boolean; remaining: number; reset: number } {
    let e = this.hits.get(name);
    if (!e || at - e.start >= this.windowMs || at < e.start) {
      e = { start: at, n: 0 };
      this.hits.set(name, e);
      if (this.hits.size > this.cap) this.sweep(at);
    }
    // A refused request is not counted: asking again too soon does not lengthen the wait.
    const ok = e.n + cost <= max;
    if (ok) e.n += cost;
    return {
      ok,
      remaining: Math.max(0, max - e.n),
      reset: Math.max(1, Math.ceil((e.start + this.windowMs - at) / 1000)),
    };
  }

  /** Whether a request of `cost` would be let through, without counting it. */
  can(name: string, max: number, at = Date.now(), cost = 1): boolean {
    const e = this.hits.get(name);
    return (e && at - e.start < this.windowMs && at >= e.start ? e.n : 0) + cost <= max;
  }

  /** Takes back what a request counted, when the same call is turned away a moment later. */
  refund(name: string, cost = 1, at = Date.now()): void {
    const e = this.hits.get(name);
    if (e && at - e.start < this.windowMs && at >= e.start) e.n = Math.max(0, e.n - cost);
  }

  private sweep(at: number) {
    for (const [k, e] of this.hits) if (at - e.start >= this.windowMs) this.hits.delete(k);
    // Still over after the sweep: every entry is current, so the oldest half goes (the limiter only gets looser).
    if (this.hits.size > this.cap) {
      let drop = this.hits.size - this.cap / 2;
      for (const k of this.hits.keys()) {
        if (drop-- <= 0) break;
        this.hits.delete(k);
      }
    }
  }
}
