// How an endpoint of the read API is written. One call gives the route, its access rule, its input check,
// its answer and its entry in the OpenAPI document, so the document cannot say something the route does not do.
//
// The answer is whatever the endpoint's `data` schema describes and nothing else: the handler's result goes
// through the schema, which drops every field it does not name. A field that is added to a service one day does
// not reach a client until someone decides to name it here (and, if it is sensitive, to gate it on a scope).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../http/validate.js';
import type { KeyAuth } from './keys.js';
import type { ScopeId } from './scopes.js';

export const API_VERSION = 1;
export const API_BASE = `/api/v${API_VERSION}`;

/** A route that is going away: clients get `Deprecation` and `Sunset` headers on every answer, and the document marks it. */
export interface Deprecation {
  /** The first day (YYYY-MM-DD) the route may stop answering. At least 12 months after it was announced. */
  sunset: string;
}

export interface Endpoint {
  id: string;
  tag: string;
  path: string;
  scope: ScopeId | null;
  cost: number;
  summary: string;
  description?: string;
  query?: z.ZodObject;
  params?: z.ZodObject;
  data: z.ZodType;
  /** True when the endpoint can answer 404: it has a path parameter, or looks something up by a query value. */
  lookup: boolean;
  /** A list answers `{ data: [...], next }`; anything else `{ data }`. */
  list: boolean;
  deprecated?: Deprecation;
}

export interface Context<Q, P> {
  query: Q;
  params: P;
  key: KeyAuth;
  /** True when the key holds the scope: for a field only some keys may see. */
  can: (scope: ScopeId) => boolean;
}

interface Spec<Q extends z.ZodObject, P extends z.ZodObject, D extends z.ZodType> {
  /** The operation id: unique, camelCase, and part of the contract (generated clients name their methods by it). */
  id: string;
  tag: string;
  /** Relative to `/api/v1`; `:name` for a path parameter. */
  path: string;
  /** The scope the key needs; null for an endpoint every valid key may call. */
  scope: ScopeId | null;
  /**
   * How much of the key's per-minute limit one call uses: 1 for what is read by an index (a page of plays, the
   * live streams), 5 for one person or device, 10 for a report over a range of days. Reports run on the server's
   * one thread, so a key must not be able to ask for many of them at once.
   */
  cost?: 1 | 5 | 10;
  /** Set when a query value names something that may not exist (a path parameter always can). */
  lookup?: boolean;
  summary: string;
  description?: string;
  query?: Q;
  params?: P;
  data: D;
  deprecated?: Deprecation;
}

type Empty = z.ZodObject<Record<string, never>>;
const none = z.object({}) as Empty;

/** What a field accepts, in plain words, from its own schema: "Whole number from 1 to 100". */
function wordsFor(field: z.ZodType | undefined): { message?: string; allowed?: unknown[] } {
  if (!field) return {};
  const js = z.toJSONSchema(field, { io: 'input', unrepresentable: 'any' }) as {
    type?: string;
    enum?: unknown[];
    minimum?: number;
    maximum?: number;
    minLength?: number;
    maxLength?: number;
  };
  const low = js.minimum !== undefined && js.minimum > Number.MIN_SAFE_INTEGER ? js.minimum : undefined;
  const high = js.maximum !== undefined && js.maximum < Number.MAX_SAFE_INTEGER ? js.maximum : undefined;
  const kind = js.type === 'integer' ? 'Whole number' : 'Number';
  if (js.enum) return { allowed: js.enum, message: `One of ${js.enum.join(', ')}.` };
  if (js.type === 'integer' || js.type === 'number') {
    const range =
      low !== undefined && high !== undefined
        ? ` from ${low} to ${high}`
        : low !== undefined
          ? `, ${low} or more`
          : high !== undefined
            ? `, ${high} or less`
            : '';
    return { message: `${kind}${range}.` };
  }
  if (js.type === 'string' && js.maxLength !== undefined)
    return { message: `Text of ${js.minLength ?? 0} to ${js.maxLength} characters.` };
  return {};
}

/** Checks input. The answer says what is wrong and what is allowed, and never repeats what was sent. */
function check<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const shape = (schema as unknown as { shape?: Record<string, z.ZodType> }).shape;
  throw new HttpError(
    400,
    'invalidInput',
    result.error.issues.map((i) => {
      const field = typeof i.path[0] === 'string' ? shape?.[i.path[0]] : undefined;
      const words = wordsFor(field);
      // A rule the endpoint wrote itself (a custom message) is already in plain words; zod's own are not.
      const plain = i.code === 'custom' ? i.message : (words.message ?? i.message);
      return {
        path: i.path.join('.'),
        code: i.code,
        message: plain,
        ...(words.allowed ? { allowed: words.allowed } : {}),
      };
    }),
  );
}

export class Api {
  readonly endpoints: Endpoint[] = [];

  /** `charge` takes the rest of a call's cost once its input is valid (see `chargeKey`). */
  constructor(
    private readonly app: FastifyInstance,
    private readonly charge?: (req: FastifyRequest, reply: FastifyReply) => Promise<void>,
  ) {}

  /** An endpoint that answers one object: `{ data }`. */
  get<Q extends z.ZodObject = Empty, P extends z.ZodObject = Empty, D extends z.ZodType = z.ZodType>(
    spec: Spec<Q, P, D>,
    handler: (c: Context<z.output<Q>, z.output<P>>) => Promise<z.input<D>> | z.input<D>,
  ): void {
    this.add(spec, false, async (c) => ({ data: spec.data.parse(await handler(c)) }));
  }

  /** An endpoint that answers a page of rows: `{ data: [...], next }`. `next` is null on the last page. */
  list<Q extends z.ZodObject = Empty, P extends z.ZodObject = Empty, D extends z.ZodType = z.ZodType>(
    spec: Spec<Q, P, D>,
    handler: (
      c: Context<z.output<Q>, z.output<P>>,
    ) => Promise<{ items: z.input<D>[]; next: string | null }> | { items: z.input<D>[]; next: string | null },
  ): void {
    this.add(spec, true, async (c) => {
      const page = await handler(c);
      return { data: page.items.map((i) => spec.data.parse(i)), next: page.next };
    });
  }

  private add<Q extends z.ZodObject, P extends z.ZodObject, D extends z.ZodType>(
    spec: Spec<Q, P, D>,
    list: boolean,
    run: (c: Context<z.output<Q>, z.output<P>>) => Promise<unknown>,
  ): void {
    if (this.endpoints.some((e) => e.id === spec.id || e.path === spec.path))
      throw new Error(`API endpoint ${spec.id} ${spec.path} is defined twice`);
    const cost = spec.cost ?? 1;
    this.endpoints.push({ ...spec, cost, list, lookup: spec.lookup ?? !!spec.params });
    // The input is checked before the cost is taken: a mistyped call costs one request, not a whole report.
    const inputs = new WeakMap<FastifyRequest, { query: z.output<Q>; params: z.output<P> }>();
    const validate = async (req: FastifyRequest) => {
      inputs.set(req, {
        query: check(spec.query ?? none, req.query) as z.output<Q>,
        params: check(spec.params ?? none, req.params) as z.output<P>,
      });
    };
    this.app.get(
      `${API_BASE}${spec.path}`,
      {
        config: { access: 'key', scope: spec.scope ?? undefined, cost },
        preHandler: this.charge ? [validate, this.charge] : [validate],
      },
      async (req, reply) => {
        const key = req.apiKey!;
        const ctx: Context<z.output<Q>, z.output<P>> = {
          ...inputs.get(req)!,
          key,
          can: (scope) => key.scopes.has(scope),
        };
        if (spec.deprecated) {
          void reply.header('deprecation', 'true');
          void reply.header('sunset', new Date(`${spec.deprecated.sunset}T00:00:00Z`).toUTCString());
        }
        return run(ctx);
      },
    );
  }
}

// ------------------------------------------------------------------ paging

export const MAX_PAGE = 100;

/** The two inputs every list takes. */
export const pageQuery = {
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE)
    .default(25)
    .describe(`Rows per page, 1 to ${MAX_PAGE}.`),
  cursor: z
    .string()
    .min(1)
    .max(60)
    .optional()
    .describe('The `next` of the previous page. Opaque: do not build or change it.'),
};

/** A cursor says what it counts (`o` rows skipped, `i` the id of the last row) so one list's cursor never fits another's. */
export function encodeCursor(kind: 'o' | 'i', n: number): string {
  return Buffer.from(`${kind}${n}`).toString('base64url');
}

export function decodeCursor(kind: 'o' | 'i', cursor: string | undefined): number | null {
  if (cursor === undefined) return null;
  const text = Buffer.from(cursor, 'base64url').toString();
  const n = Number(text.slice(1));
  // An id cursor names the last row of a page, and ids start at 1: `i0` would start over at the newest page.
  const least = kind === 'i' ? 1 : 0;
  if (text.charAt(0) !== kind || !Number.isSafeInteger(n) || n < least || text.slice(1) !== String(n))
    throw new HttpError(400, 'invalidCursor');
  return n;
}

/** A page of a list the service returns whole, in a stable order. */
export function pageOf<T>(
  all: T[],
  q: { limit: number; cursor?: string },
): { items: T[]; next: string | null } {
  const from = decodeCursor('o', q.cursor) ?? 0;
  const items = all.slice(from, from + q.limit);
  return { items, next: from + q.limit < all.length ? encodeCursor('o', from + q.limit) : null };
}
