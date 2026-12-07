// People › Signals › Log. Admins only, every route: the log names people, what they watched and where,
// and who decided what about them. No route returns or accepts a player address, and a file taken out is
// written to the log itself.
import { csvRow, eventLabel, GROUPS, MAX_NOTE, RULE_IDS, RULE_LABEL, summarize } from '@wardarr/core';
import type { Snapshot } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, parse } from '../http/validate.js';
import type { SignalsService } from '../signals/service.js';
import type { EventView, Filters, ViolationsService } from './service.js';

const id = z.coerce.number().int().min(1);
// The one shape the page writes (UTC, `Z`): nothing is guessed from a free-form date.
const iso = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/)
  // A time that exists: 2026-13-45 has the shape, and would otherwise become some other day.
  .refine((v) => {
    const t = new Date(v);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 19) === v.slice(0, 19);
  })
  // Stored times are `...:00.000Z`: "10:00:00Z" sorts after "10:00:00.000Z" as text, so it is written the same way.
  .transform((v) => new Date(v).toISOString());
const filters = z.object({
  person: id.optional(),
  rule: z.enum(RULE_IDS).optional(),
  group: z.enum(GROUPS).optional(),
  q: z.string().max(60).optional(),
  from: iso.optional(),
  to: iso.optional(),
});

const COLUMNS = [
  'time',
  'person',
  'detection',
  'event',
  'summary',
  'by',
  'note',
  'from',
  'to',
  'confidence',
  'times',
  'first_seen',
  'last_seen',
  'sessions',
  'still',
  'signal_id',
];

type Row = EventView & { evidence: Snapshot | null };

/** The place of a session in words that need no translation: town, region, country code. */
const placeOf = (p: Snapshot['evidence']['plays'][number]): string =>
  [p.city, p.region, p.country].filter(Boolean).join(', ') || p.place;

const STATUS_WORD: Record<string, string> = {
  new: 'New',
  acknowledged: 'Acknowledged',
  confirmed: 'Confirmed',
  expected: 'Expected',
};

/** What an entry says, as a sentence a person reads in a spreadsheet: the detection's own, or what was changed. */
function summaryOf(e: Row): string {
  const d = e.detail ?? {};
  if (e.rule && e.brief && !['settings', 'export', 'action', 'exception'].includes(e.kind))
    return summarize(e.rule, e.brief);
  switch (e.kind) {
    case 'exception':
      return d.kind === 'away'
        ? d.op === 'add'
          ? `Holiday mode set until ${String(d.until ?? '')}`
          : 'Holiday mode ended'
        : `${d.op === 'add' ? 'Taught' : 'Took back'}: ${String(d.kind ?? '')}`;
    case 'settings':
      return d.log
        ? 'How long the log is kept was changed'
        : `Settings of ${e.rule ? RULE_LABEL[e.rule] : 'a detection'} were changed`;
    case 'export':
      return `${String(d.rows ?? 0)} entries exported as ${String(d.format ?? '').toUpperCase()}`;
    case 'action':
      return `${String(d.action ?? '')}: ${d.ok ? 'worked' : 'did not work'}`;
    default:
      return '';
  }
}

/** What an event is called in a file: its words, not its codes. */
const named = (e: Row) => ({
  event: eventLabel(e.kind, e.to) + (e.via ? ' (through another decision)' : ''),
  detection: e.rule ? RULE_LABEL[e.rule] : '',
  summary: summaryOf(e),
});

function csvOf(rows: Row[]): string {
  let out = csvRow(COLUMNS);
  for (const e of rows) {
    const s = e.evidence;
    const b = e.brief;
    const n = named(e);
    out += csvRow([
      e.at,
      e.person?.name,
      n.detection,
      n.event,
      n.summary,
      e.by,
      e.note,
      e.from ? STATUS_WORD[e.from] : '',
      e.to ? STATUS_WORD[e.to] : '',
      b?.confidence,
      b?.count,
      b?.firstAt,
      b?.lastAt,
      s
        ? s.evidence.plays
            .map((p) =>
              [
                p.title,
                `${p.start} to ${p.end}`,
                placeOf(p),
                p.network ? `${p.network} (AS${p.asn})` : '',
                p.device ?? '',
                p.server ?? '',
              ]
                .filter(Boolean)
                .join(' | '),
            )
            .join('\n')
        : '',
      e.now ? (e.now.resolved ? 'ended' : e.now.status) : e.signal ? 'gone' : '',
      e.signal,
    ]);
  }
  return out;
}

export function registerViolationRoutes(
  app: FastifyInstance,
  deps: { violations: ViolationsService; signals: SignalsService },
): void {
  const { violations, signals } = deps;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { user: { id: string; username: string; displayName: string | null } | null }) => ({
    id: req.user!.id,
    name: (req.user!.displayName ?? req.user!.username).slice(0, 80),
  });

  /** A page of the log, newest first. `before` is the id the previous page ended at. */
  app.get('/api/violations', admin, async (req) => {
    const q = parse(
      filters.extend({
        before: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      }),
      req.query,
    );
    const { before, limit, ...f } = q;
    return violations.list(f as Filters, { before, limit });
  });

  /** When detections were raised and decided: per person, or for one person per detection. */
  app.get('/api/violations/timeline', admin, async (req) => {
    const q = parse(
      z.object({
        range: z.coerce
          .number()
          .pipe(z.union([z.literal(30), z.literal(90), z.literal(365)]))
          .default(90),
        person: id.optional(),
      }),
      req.query,
    );
    return violations.timeline(q);
  });

  app.get('/api/violations/settings', admin, async () => ({ settings: violations.settings() }));

  app.put('/api/violations/settings', admin, async (req) => {
    const b = parse(z.record(z.string(), z.unknown()), req.body);
    return { settings: violations.saveSettings(b, actor(req)) };
  });

  /** A note on a signal: appended to its record, never edited. */
  app.post('/api/violations/notes', admin, async (req) => {
    const b = parse(
      z.object({
        signal: id,
        note: z
          .string()
          .min(1)
          .max(MAX_NOTE * 2),
      }),
      req.body,
    );
    return { event: violations.addNote(b.signal, b.note, actor(req), signals) };
  });

  /**
   * The log as a file. A POST because it writes a line to the log (who took what out); it answers with
   * the file itself. Stops at 20,000 rows and says so in the `x-wardarr-truncated` header.
   */
  app.post('/api/violations/export', admin, async (req, reply) => {
    const b = parse(filters.extend({ format: z.enum(['csv', 'json']).default('csv') }), req.body ?? {});
    const { format, ...f } = b;
    const out = await violations.export(f as Filters, format, actor(req));
    const day = out.at.slice(0, 10);
    reply.header('cache-control', 'no-store');
    reply.header('x-wardarr-truncated', out.truncated ? '1' : '0');
    // How many entries the file holds: what the page says it took out.
    reply.header('x-wardarr-rows', String(out.rows.length));
    reply.header('content-disposition', `attachment; filename="wardarr-log-${day}.${format}"`);
    if (format === 'json') {
      reply.header('content-type', 'application/json; charset=utf-8');
      return JSON.stringify(
        {
          exportedAt: out.at,
          filters: f,
          truncated: out.truncated,
          events: out.rows.map((e) => ({ ...e, ...named(e) })),
        },
        null,
        1,
      );
    }
    reply.header('content-type', 'text/csv; charset=utf-8');
    // A byte order mark, so a spreadsheet reads the names in UTF-8.
    return '﻿' + csvOf(out.rows);
  });

  /** One case: the event, the signal's whole history in order, and the evidence behind it. */
  app.get<{ Params: { id: string } }>('/api/violations/:id', admin, async (req) => {
    const c = violations.case(parse(id, req.params.id), signals);
    if (!c) throw new HttpError(404, 'notFound');
    return c;
  });
}
