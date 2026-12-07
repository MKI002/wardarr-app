// The OpenAPI document of the read API, built from the endpoints that were registered: the same schemas that
// check the input and shape the answer. Served at `/api/v1/openapi.json`; nothing in it depends on the install.
import { z } from 'zod';
import { API_BASE, API_VERSION, MAX_PAGE, type Endpoint } from './define.js';
import { SCOPES } from './scopes.js';

type Json = Record<string, unknown>;

/** Zod writes the limits of a safe integer into every `.int()`; they say nothing a reader needs. */
function withoutIntegerLimits(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutIntegerLimits);
  if (node === null || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) {
    if (
      (k === 'minimum' && v === Number.MIN_SAFE_INTEGER) ||
      (k === 'maximum' && v === Number.MAX_SAFE_INTEGER)
    )
      continue;
    out[k] = withoutIntegerLimits(v);
  }
  return out;
}

/** A zod schema as JSON Schema, without the `$schema` key (OpenAPI 3.1 carries it once, at the top). */
function schemaOf(s: z.ZodType, io: 'input' | 'output'): Json {
  const out = withoutIntegerLimits(z.toJSONSchema(s, { io, unrepresentable: 'any' })) as Json;
  delete out.$schema;
  return out;
}

function parameters(e: Endpoint): Json[] {
  const out: Json[] = [];
  for (const [where, shape] of [
    ['path', e.params],
    ['query', e.query],
  ] as const) {
    if (!shape) continue;
    for (const [name, field] of Object.entries(shape.shape as Record<string, z.ZodType>)) {
      const schema = schemaOf(field, 'input');
      const description = typeof schema.description === 'string' ? schema.description : undefined;
      out.push({
        name,
        in: where,
        required: where === 'path' || !field.isOptional(),
        ...(description ? { description } : {}),
        schema,
      });
    }
  }
  return out;
}

const problem = (description: string, headers?: Json): Json => ({
  description,
  ...(headers ? { headers } : {}),
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const header = (name: string): Json => ({ $ref: `#/components/headers/${name}` });
const limitHeaders: Json = {
  'RateLimit-Limit': header('RateLimit-Limit'),
  'RateLimit-Remaining': header('RateLimit-Remaining'),
  'RateLimit-Reset': header('RateLimit-Reset'),
};

export function buildOpenApi(endpoints: readonly Endpoint[], appVersion: string): Json {
  const paths: Record<string, Json> = {};
  for (const e of endpoints) {
    const data = schemaOf(e.data, 'output');
    const ok: Json = e.list
      ? {
          type: 'object',
          required: ['data', 'next'],
          properties: {
            data: { type: 'array', items: data },
            next: {
              type: ['string', 'null'],
              description: 'Pass as `cursor` for the next page; null on the last page.',
            },
          },
        }
      : { type: 'object', required: ['data'], properties: { data } };
    paths[API_BASE + e.path.replace(/:([A-Za-z]+)/g, '{$1}')] = {
      get: {
        operationId: e.id,
        tags: [e.tag],
        summary: e.summary,
        ...(e.description ? { description: e.description } : {}),
        ...(e.deprecated ? { deprecated: true, 'x-wardarr-sunset': e.deprecated.sunset } : {}),
        security: [{ bearer: [] }, { apiKey: [] }],
        'x-wardarr-scope': e.scope,
        'x-wardarr-cost': e.cost,
        parameters: parameters(e),
        responses: {
          '200': {
            description: 'OK',
            headers: limitHeaders,
            content: { 'application/json': { schema: ok } },
          },
          ...(parameters(e).length > 0
            ? {
                '400': problem(
                  'The input is not valid. `details` lists, for each field, what is wrong and what is allowed.',
                  limitHeaders,
                ),
              }
            : {}),
          '401': problem(
            'No key, or a key that is wrong, revoked or expired. `details.hint` says where a key goes.',
          ),
          ...(e.scope
            ? { '403': problem(`The key does not hold the \`${e.scope}\` scope.`, limitHeaders) }
            : {}),
          ...(e.lookup ? { '404': problem('Nothing by that id.', limitHeaders) } : {}),
          '405': problem('Every endpoint only answers GET. `Allow` names it.'),
          '429': problem(
            'Too many requests. `details.cause` says whose limit: the key, the busy server or too many wrong keys. ' +
              '`Retry-After` says how many seconds to wait.',
            { 'Retry-After': header('Retry-After'), ...limitHeaders },
          ),
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Wardarr read API',
      version: `${API_VERSION}.0.0`,
      description:
        `Read-only access to what Wardarr knows about streams, people and devices. Version ${API_VERSION} only ever grows: ` +
        'fields, endpoints and scopes are added, nothing is removed or changed in meaning. A change that would break a ' +
        'client is a new version (`/api/v2`) next to this one for at least twelve months, and a route that is going away ' +
        `answers with \`Deprecation\` and \`Sunset\` headers first. Lists hold at most ${MAX_PAGE} rows per page. ` +
        `Wardarr ${appVersion}.`,
    },
    servers: [{ url: '/' }],
    tags: [...new Set(endpoints.map((e) => e.tag))].map((name) => ({ name })),
    security: [{ bearer: [] }, { apiKey: [] }],
    paths,
    components: {
      headers: {
        'RateLimit-Limit': {
          description: "The key's requests per minute.",
          schema: { type: 'integer' },
        },
        'RateLimit-Remaining': {
          description: 'What is left of them in this minute. A call can cost more than one.',
          schema: { type: 'integer' },
        },
        'RateLimit-Reset': {
          description: 'Seconds until the minute turns over.',
          schema: { type: 'integer' },
        },
        'Retry-After': { description: 'Seconds to wait before asking again.', schema: { type: 'integer' } },
      },
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'A key made in Settings, API keys.' },
        apiKey: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'The same key, as a header of its own.',
        },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'string',
              description:
                'A short code that does not change: `unauthenticated`, `keyRevoked`, `keyExpired`, `ownerDisabled`, ' +
                '`insufficientScope`, `invalidInput`, `invalidCursor`, `notFound`, `methodNotAllowed`, `tooManyRequests`. ' +
                'New codes may be added; a client treats one it does not know like any other error.',
            },
            details: {
              description: 'More about the error, when there is more. Its shape depends on `error`.',
              oneOf: [
                {
                  description: '`invalidInput`: one entry per field that is wrong.',
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['path', 'code', 'message'],
                    properties: {
                      path: { type: 'string', description: 'The query or path field.' },
                      code: { type: 'string' },
                      message: {
                        type: 'string',
                        description: 'What is wrong, for example `One of 7, 30, 90, 365.`.',
                      },
                      allowed: {
                        type: 'array',
                        description: 'The values that are allowed, when they are a list.',
                      },
                    },
                  },
                },
                {
                  description: '`insufficientScope`.',
                  type: 'object',
                  required: ['needs'],
                  properties: { needs: { type: 'string', description: 'The scope the key lacks.' } },
                },
                {
                  description: '`tooManyRequests`.',
                  type: 'object',
                  required: ['cause', 'retryAfter'],
                  properties: {
                    cause: {
                      type: 'string',
                      enum: ['keyLimit', 'busy', 'wrongKeys'],
                      description:
                        '`keyLimit`: this key used its minute. `busy`: all keys together asked for too many reports; ' +
                        'try again. `wrongKeys`: this address sent many keys that do not exist.',
                    },
                    retryAfter: { type: 'integer', description: 'Seconds, the same as `Retry-After`.' },
                  },
                },
                {
                  description: '`unauthenticated`.',
                  type: 'object',
                  required: ['hint'],
                  properties: {
                    hint: { type: 'string', description: 'Where a key goes. Never what was sent.' },
                  },
                },
              ],
            },
          },
        },
      },
    },
    'x-wardarr-scopes': Object.fromEntries(
      SCOPES.map((s) => [s.id, { summary: s.summary, sensitive: s.sensitive }]),
    ),
  };
}
