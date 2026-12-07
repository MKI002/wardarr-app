// What a key may be allowed to read. One row per scope: a later feature adds its row here and a route module
// under ./v1 that names it, and nothing else in the API changes.
//
// A scope ends in `:read`. There is no write scope in version 1, and a read scope never implies a write one;
// a future write scope would be a separate id, so "read-only" is a property of the scope list, not a flag a key
// can lose.
import type { Role } from '../auth/types.js';

export interface ScopeInfo {
  id: string;
  /** The lowest role whose own data the scope reaches: a key never goes beyond the user who made it. */
  role: Role;
  /** Names of people or addresses: the admin ticks these on purpose, and the key list says so. */
  sensitive: boolean;
  /** Another scope this one only adds to; asking for one without the other is refused. */
  needs?: string;
  /** One line for the OpenAPI document. The app's own words are in the locale files. */
  summary: string;
}

export const SCOPES = [
  {
    id: 'sessions:read',
    role: 'admin',
    sensitive: true,
    summary: 'Live streams and the play history, with the account name and the title of each play.',
  },
  {
    id: 'usage:read',
    role: 'admin',
    sensitive: false,
    summary: 'Totals without names: places plays came from, delivery and bandwidth, converted streams.',
  },
  {
    id: 'people:read',
    role: 'admin',
    sensitive: true,
    summary: 'People (one person across servers), their devices, and the data each person moved.',
  },
  {
    id: 'addresses:read',
    role: 'admin',
    sensitive: true,
    needs: 'sessions:read',
    summary:
      'Adds the player address to live streams and the number of addresses to devices, as the privacy setting keeps them (never more).',
  },
] as const satisfies readonly ScopeInfo[];

export type ScopeId = (typeof SCOPES)[number]['id'];

export const SCOPE_IDS: readonly string[] = SCOPES.map((s) => s.id);

export function scopeInfo(id: string): ScopeInfo | undefined {
  return (SCOPES as readonly ScopeInfo[]).find((s) => s.id === id);
}

/** What a key may do now: its scopes, cut down to what its owner's role may reach (the owner may have been demoted). */
export function effectiveScopes(scopes: readonly string[], role: Role): Set<string> {
  return new Set(scopes.filter((s) => scopeInfo(s) && (scopeInfo(s)!.role === 'user' || role === 'admin')));
}
