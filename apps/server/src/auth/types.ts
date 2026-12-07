import 'fastify';
import type { KeyAuth } from '../api/keys.js';

export type Role = 'admin' | 'user';
/**
 * Who may call a route. Routes without `access` default to `admin`. `key` is the read API: an API key in a header,
 * never a session cookie (see api/auth.ts).
 */
export type Access = 'public' | 'user' | 'admin' | 'key';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string | null;
  role: Role;
  preferences: Record<string, unknown>;
}

export interface AuthSession {
  id: string;
  csrfToken: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
    /** A public route authenticated by a token in its path; cookies and CSRF do not apply. */
    webhook?: boolean;
    /** For `access: 'key'`: the scope the key needs; none means any valid key. */
    scope?: string;
    /** For `access: 'key'`: how many requests of a key's limit one call uses (default 1). */
    cost?: number;
  }
  interface FastifyRequest {
    user: AuthUser | null;
    authSession: AuthSession | null;
    /** The API key of a `key` route, once it is checked. */
    apiKey: KeyAuth | null;
  }
}
