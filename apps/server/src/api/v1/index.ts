// The read API, version 1. To add an endpoint:
//   1. If it shows a new kind of data, add a row to SCOPES (../scopes.ts) and its words to the locale files.
//   2. Write it in a module here with `api.get` or `api.list`: name the scope, the query, and the answer's fields.
//   3. If the module is new, add it to MODULES below, and the service it reads to ApiDeps.
// The guide (docs/guide/api.md) lists the endpoints and a test keeps it in step with the OpenAPI document.
import type { Db } from '../../db/index.js';
import type { InstanceRuntime } from '../../instances/runtime.js';
import type { PeopleService } from '../../people/service.js';
import type { OriginsReport } from '../../streams/origins.js';
import type { StreamHistoryService } from '../../streams/history.js';
import type { LiveService } from '../../streams/live.js';
import type { Api } from '../define.js';
import { people } from './people.js';
import { sessions } from './sessions.js';
import { usage } from './usage.js';
import { z } from 'zod';

/** The services the endpoints read. They are the ones the pages use: the API holds no logic of its own. */
export interface ApiDeps {
  db: Db;
  runtime: InstanceRuntime;
  live: LiveService;
  history: StreamHistoryService;
  people: PeopleService;
  origins: (days: number) => OriginsReport;
  now: () => Date;
}

export type ApiModule = (api: Api, deps: ApiDeps) => void;

/** Answers for the key itself: what it is called and what it may read. Any valid key may ask. */
const me: ApiModule = (api) => {
  api.get(
    {
      id: 'getKey',
      tag: 'Key',
      path: '/key',
      scope: null,
      summary: 'The key making this request',
      description: 'Its name, the scopes it holds now and its rate limit. Use it to check a key works.',
      data: z.object({
        id: z.string(),
        name: z.string(),
        scopes: z.array(z.string()),
        ratePerMinute: z.number().int(),
        expiresAt: z
          .string()
          .meta({ format: 'date-time' })
          .nullable()
          .describe('Null for a key that does not expire.'),
        lastUsedAt: z
          .string()
          .meta({ format: 'date-time' })
          .nullable()
          .describe('When the key was used before this request; null the first time.'),
      }),
    },
    ({ key }) => ({
      id: key.id,
      name: key.name,
      scopes: [...key.scopes].sort(),
      ratePerMinute: key.ratePerMinute,
      expiresAt: key.expiresAt,
      lastUsedAt: key.lastUsedAt,
    }),
  );
};

export const MODULES: ApiModule[] = [me, sessions, usage, people];
