// Checks the key of every `access: 'key'` route. In the guard, before anything is read: the key itself, then one
// request of its limit, then the scope the route names. After the input has been checked (`chargeKey`), the rest of
// the call's cost: a refused or mistyped call costs one request, never a whole report. A refusal is answered here,
// with the same body shape as the rest of the API: `{ error, details? }`.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { HEAVY_UNITS_PER_MINUTE, WRONG_KEYS_PER_MINUTE, type ApiKeyStore } from './keys.js';

const HEADERS = 'Send the key as "Authorization: Bearer <key>" or in the "X-API-Key" header.';

/** The key from `Authorization: Bearer <key>` or `X-API-Key: <key>`. Never from the address: it would end up in logs. */
export function tokenOf(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.slice(0, 7).toLowerCase() === 'bearer ') return auth.slice(7).trim();
  const header = req.headers['x-api-key'];
  return typeof header === 'string' ? header.trim() : null;
}

/** What to tell a caller whose key was not found: where it goes, never what they sent. */
function hintOf(req: FastifyRequest, token: string | null): string {
  if (token)
    return 'The key was not recognised. A key is wdr_, 12 characters, an underscore and 43 characters.';
  if (typeof req.headers.authorization === 'string')
    return 'The Authorization header must read "Bearer <key>". ' + HEADERS;
  const query = (req.query ?? {}) as Record<string, unknown>;
  if (['key', 'api_key', 'apikey', 'token', 'access_token'].some((n) => n in query))
    return `A key in the address is not read: addresses end up in logs. ${HEADERS}`;
  return HEADERS;
}

function refuse(reply: FastifyReply, status: 401 | 403 | 429, error: string, details?: unknown) {
  if (status === 401) void reply.header('www-authenticate', 'Bearer realm="wardarr"');
  return reply.code(status).send(details === undefined ? { error } : { error, details });
}

function tooMany(reply: FastifyReply, cause: 'keyLimit' | 'busy' | 'wrongKeys', retryAfter: number) {
  void reply.header('retry-after', String(retryAfter));
  return refuse(reply, 429, 'tooManyRequests', { cause, retryAfter });
}

export function keyAuth(keys: ApiKeyStore) {
  const { perKey, wrong } = keys.limits;

  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // An API answer is for one key: never kept by a shared cache.
    void reply.header('cache-control', 'no-store');
    void reply.header('x-wardarr-api', '1');
    const token = tokenOf(req);
    const found = token ? keys.authenticate(token) : 'unauthenticated';
    if (typeof found === 'string') {
      // Only a key that does not exist counts against the address: a right key (even a revoked one) is told so.
      // A valid key is never held back by what other callers behind the same address got wrong.
      if (found === 'unauthenticated') {
        const w = wrong.hit(req.ip, WRONG_KEYS_PER_MINUTE);
        if (!w.ok) return tooMany(reply, 'wrongKeys', w.reset);
        return refuse(reply, 401, found, { hint: hintOf(req, token) });
      }
      return refuse(reply, 401, found);
    }
    req.apiKey = found;

    const state = perKey.hit(found.id, found.ratePerMinute);
    void reply.header('ratelimit-limit', String(found.ratePerMinute));
    void reply.header('ratelimit-remaining', String(state.remaining));
    void reply.header('ratelimit-reset', String(state.reset));
    if (!state.ok) return tooMany(reply, 'keyLimit', state.reset);

    const need = req.routeOptions.config?.scope;
    if (need && !found.scopes.has(need)) return refuse(reply, 403, 'insufficientScope', { needs: need });
  };
}

/**
 * How much more of the shared budget a call takes the longer its range: a year of plays is more work than a week.
 * 7 and 30 days count once, 90 twice, a year four times.
 */
export function rangeWeight(days: unknown): number {
  const n = Number(days);
  return n >= 365 ? 4 : n >= 90 ? 2 : 1;
}

/**
 * Takes the rest of the call's cost once its input is known to be valid. The heavy calls (a report, one person)
 * also draw on a budget shared by all keys, because they all run on the server's one thread. Both budgets are
 * looked at before either is debited, and a call that is turned away gives back the request the key check took:
 * a key that is told the server is busy keeps its minute.
 */
export function chargeKey(keys: ApiKeyStore) {
  const { perKey, heavy } = keys.limits;
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const key = req.apiKey;
    const cost = req.routeOptions.config?.cost ?? 1;
    if (!key || cost <= 1) return;
    const at = Date.now();
    const units = cost * rangeWeight((req.query as { days?: unknown } | undefined)?.days);
    const turnedAway = (cause: 'keyLimit' | 'busy', reset: number) => {
      perKey.refund(key.id, 1, at);
      void reply.header(
        'ratelimit-remaining',
        String(perKey.hit(key.id, key.ratePerMinute, at, 0).remaining),
      );
      return tooMany(reply, cause, reset);
    };
    if (!perKey.can(key.id, key.ratePerMinute, at, cost - 1))
      return turnedAway('keyLimit', perKey.hit(key.id, key.ratePerMinute, at, 0).reset);
    if (!heavy.can('all', HEAVY_UNITS_PER_MINUTE, at, units))
      return turnedAway('busy', heavy.hit('all', HEAVY_UNITS_PER_MINUTE, at, 0).reset);
    const state = perKey.hit(key.id, key.ratePerMinute, at, cost - 1);
    heavy.hit('all', HEAVY_UNITS_PER_MINUTE, at, units);
    void reply.header('ratelimit-remaining', String(state.remaining));
    void reply.header('ratelimit-reset', String(state.reset));
  };
}
