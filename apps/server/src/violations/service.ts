// The violations log: an append-only record of what happened to every signal (raised, decided, noted,
// ended) and of the changes that decide what is detected. Signals keep the state of a pattern; this keeps
// its history, so the second time something is raised, or a decision is taken back, nothing is lost.
//
// Everything here is bounded: a page of the list is at most 100 rows of an indexed range, the timeline
// is one grouped read of an indexed range (at most eight people), an export stops at MAX_EXPORT_ROWS, and
// the daily prune works in batches and yields. Nothing here reads a player address: events come from
// signals, whose evidence holds none.
import {
  briefOf,
  GROUP_KINDS,
  lastMonths,
  MARKS,
  MAX_EXPORT_ROWS,
  monthStart,
  normalizeLogSettings,
  ROLLUP_MONTHS,
  RULE_IDS,
  type Brief,
  type EventKind,
  type Group,
  type LogSettings,
  type Mark,
  type RuleId,
  type SignalStatus,
  type Snapshot,
} from '@wardarr/core';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { signalSettings, violationEvents, viewers } from '../db/schema.js';
import { HttpError } from '../http/validate.js';
import type { PeopleService } from '../people/service.js';
import {
  cleanNote,
  type Actor,
  type SignalEvent,
  type SignalsService,
  type Writer,
} from '../signals/service.js';

const DAY = 86_400_000;
const PAGE = 100;
/** Notes on one signal, so a record cannot grow without end. */
export const MAX_NOTES_PER_SIGNAL = 100;
const TOP_LANES = 8;
const PEOPLE_LIST = 60;
const MARK_CASE = sql`case when kind in ('raised', 'again') then 'raised' when to_status = 'new' then 'reopened' else to_status end`;

/** One line of the log as the page reads it. */
export interface EventView {
  id: number;
  at: string;
  kind: EventKind;
  person: { id: number; name: string } | null;
  signal: number | null;
  /** The signal as it stands now; null when it has been pruned (the event still says what it was). */
  now: { status: SignalStatus; resolved: boolean } | null;
  rule: RuleId | null;
  from: SignalStatus | null;
  to: SignalStatus | null;
  via: number | null;
  by: string | null;
  note: string | null;
  brief: Brief | null;
  detail: Record<string, unknown> | null;
  /** A full copy of the evidence was kept with this event (a confirmation). */
  frozen: boolean;
}

export interface Filters {
  person?: number;
  rule?: RuleId;
  group?: Group;
  /** Words in a note, a name or who decided. */
  q?: string;
  /** From (inclusive) and to (exclusive), ISO times. */
  from?: string;
  to?: string;
}

export interface Timeline {
  range: number;
  bucket: 'week' | 'month';
  /** Oldest first. */
  buckets: Array<{ from: string; to: string }>;
  /** People (most active first), or, for one person, the detections they have something in. */
  lanes: Array<{ key: string; name: string; person: number | null; rule: RuleId | null; total: number }>;
  /** People with something in range that are not drawn. */
  more: number;
  cells: Array<{ lane: string; bucket: number; counts: Partial<Record<Mark, number>> }>;
  /** Events by mark, for everyone in range (or the chosen person), whether or not their lane is drawn. */
  totals: Record<Mark, number>;
  /** Distinct signals found in range: a signal found again counts once. */
  signalsFound: number;
  /** Who has something in range, to pick from. */
  people: Array<{ id: number; name: string }>;
  /** The first event kept: anything before it is only in the monthly counts. */
  oldest: string | null;
}

interface Row {
  id: number;
  at: string;
  kind: string;
  viewerId: number | null;
  person: string | null;
  signalId: number | null;
  rule: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  via: number | null;
  actor: string | null;
  note: string | null;
  brief: string | null;
  detail: string | null;
  frozen: number;
  nowStatus: string | null;
  nowResolved: string | null;
}

const SELECT = sql`select e.id as id, e.at as at, e.kind as kind, e.viewer_id as viewerId, v.name as person,
  e.signal_id as signalId, e.rule as rule, e.from_status as fromStatus, e.to_status as toStatus,
  e.via_signal_id as via, e.actor_name as actor, e.note as note, e.brief as brief, e.detail as detail,
  e.snapshot is not null as frozen, s.status as nowStatus, s.resolved_at as nowResolved
  from violation_events e left join viewers v on v.id = e.viewer_id left join signals s on s.id = e.signal_id`;

const json = <T>(text: string | null): T | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/**
 * What an entry keeps of what an admin taught: the kind of thing and, for a place, only its country. The
 * town, the network and the device are in the exception itself (and in what the person is shown), and
 * die with it; a log entry is kept as long as the log is, and must say no more than the country.
 */
export function taughtKept<T extends { kind: string; value?: unknown }>(x: T): T {
  if (x.kind === 'network' || x.kind === 'device') {
    const { value: _dropped, ...rest } = x;
    return { ...rest, value: null } as unknown as T;
  }
  if (x.kind === 'place' && typeof x.value === 'string' && x.value.startsWith('at:'))
    return { ...x, value: `at:${x.value.slice(3).split('|')[0]}||` };
  return x;
}

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

function viewOf(r: Row): EventView {
  return {
    id: r.id,
    at: r.at,
    kind: r.kind as EventKind,
    person: r.viewerId === null ? null : { id: r.viewerId, name: r.person ?? '' },
    signal: r.signalId,
    now: r.nowStatus ? { status: r.nowStatus as SignalStatus, resolved: r.nowResolved !== null } : null,
    rule: r.rule as RuleId | null,
    from: r.fromStatus as SignalStatus | null,
    to: r.toStatus as SignalStatus | null,
    via: r.via,
    by: r.actor,
    note: r.note,
    brief: json<Brief>(r.brief),
    detail: json<Record<string, unknown>>(r.detail),
    frozen: r.frozen === 1,
  };
}

/** `%` and `_` in what a person typed are letters, not wildcards. */
const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export class ViolationsService {
  constructor(
    private readonly db: Db,
    signals: SignalsService,
    people: PeopleService,
    private readonly now: () => Date = () => new Date(),
  ) {
    signals.onEvent((w, e) => this.write(w, e));
    people.onChange((tx, change) => {
      if (change.kind === 'forget') {
        tx.run(sql`delete from violation_events where viewer_id = ${change.id}`);
        tx.run(sql`delete from violation_rollup where viewer_id = ${change.id}`);
      } else if (change.kind === 'merge') {
        tx.run(sql`update violation_events set viewer_id = ${change.into} where viewer_id = ${change.from}`);
        tx.run(sql`insert into violation_rollup (month, viewer_id, rule, mark, n)
          select month, ${change.into}, rule, mark, n from violation_rollup where viewer_id = ${change.from} and true
          on conflict (month, viewer_id, rule, mark) do update set n = n + excluded.n`);
        tx.run(sql`delete from violation_rollup where viewer_id = ${change.from}`);
      }
    });
  }

  // ------------------------------------------------------------------ settings

  settings(): LogSettings {
    return normalizeLogSettings(
      this.db.select().from(signalSettings).where(eq(signalSettings.id, 'log')).get()?.config,
    );
  }

  saveSettings(raw: unknown, actor: Actor): LogSettings {
    const next = normalizeLogSettings(raw);
    const at = this.now().toISOString();
    this.db.transaction((tx) => {
      tx.insert(signalSettings)
        .values({ id: 'log', config: { ...next }, updatedAt: at })
        .onConflictDoUpdate({ target: signalSettings.id, set: { config: { ...next }, updatedAt: at } })
        .run();
      this.insert(tx, {
        at,
        kind: 'settings',
        actor,
        detail: { log: true, ...next },
      });
    });
    return next;
  }

  // ------------------------------------------------------------------- writing

  private insert(
    w: Writer,
    e: {
      at: string;
      kind: EventKind;
      viewerId?: number | null;
      signalId?: number | null;
      rule?: string | null;
      from?: string | null;
      to?: string | null;
      via?: number | null;
      actor?: Actor | null;
      note?: string | null;
      brief?: Brief | null;
      detail?: Record<string, unknown> | null;
      snapshot?: Snapshot | null;
    },
  ): void {
    w.insert(violationEvents)
      .values({
        at: e.at,
        kind: e.kind,
        viewerId: e.viewerId ?? null,
        signalId: e.signalId ?? null,
        rule: e.rule ?? null,
        fromStatus: e.from ?? null,
        toStatus: e.to ?? null,
        viaSignalId: e.via ?? null,
        actorId: e.actor?.id ?? null,
        actorName: e.actor?.name ?? null,
        note: e.note ?? null,
        brief: (e.brief as unknown as Record<string, unknown>) ?? null,
        detail: e.detail ?? null,
        snapshot: (e.snapshot as unknown as Record<string, unknown>) ?? null,
      })
      .run();
  }

  /** What signals tells the log, written where it happened (inside the decision's transaction). */
  private write(w: Writer, e: SignalEvent): void {
    if (e.kind === 'settings') {
      this.insert(w, { at: e.at, kind: 'settings', rule: e.rule, actor: e.actor });
    } else if (e.kind === 'exception') {
      this.insert(w, {
        at: e.at,
        kind: 'exception',
        viewerId: e.person,
        actor: e.actor,
        detail: { op: e.op, ...taughtKept(e.what) },
      });
    } else if (e.kind === 'status') {
      const s = e.signal;
      this.insert(w, {
        at: e.at,
        kind: 'status',
        viewerId: s.person.id,
        signalId: s.id,
        rule: s.rule,
        from: e.from,
        to: s.status,
        via: e.via,
        actor: e.actor,
        note: e.note,
        brief: briefOf(s),
        detail:
          e.teach.length > 0 || e.covered.length > 0
            ? { taught: e.teach.map(taughtKept), covered: e.covered }
            : e.why
              ? { why: e.why }
              : null,
        // The record somebody acts on: the sessions as they were when it was confirmed, whatever happens to the signal.
        snapshot:
          s.status === 'confirmed'
            ? {
                rule: s.rule,
                key: s.key,
                person: s.person.name,
                firstAt: s.firstAt,
                lastAt: s.lastAt,
                count: s.count,
                confidence: s.confidence,
                evidence: s.evidence,
              }
            : null,
      });
    } else {
      const s = e.signal;
      this.insert(w, {
        at: e.at,
        kind: e.kind,
        viewerId: s.person.id,
        signalId: s.id,
        rule: s.rule,
        brief: briefOf(s),
      });
    }
  }

  /** A note on a signal: appended, never edited (a correction is another note). */
  addNote(signalId: number, text: string, actor: Actor, signals: SignalsService): EventView {
    const note = cleanNote(text);
    if (!note) throw new HttpError(400, 'invalidInput');
    const s = signals.get(signalId);
    if (!s) throw new HttpError(404, 'notFound');
    const have = this.db.get(
      sql`select count(*) as n from violation_events where signal_id = ${signalId} and kind = 'note'`,
    ) as { n: number };
    if (Number(have.n) >= MAX_NOTES_PER_SIGNAL) throw new HttpError(409, 'tooManyNotes');
    const at = this.now().toISOString();
    const id = this.db.transaction((tx) => {
      this.insert(tx, {
        at,
        kind: 'note',
        viewerId: s.person.id,
        signalId,
        rule: s.rule,
        actor,
        note,
        brief: briefOf(s),
      });
      return (tx.get(sql`select last_insert_rowid() as id`) as { id: number }).id;
    });
    return this.one(id)!;
  }

  /**
   * What an automation (or any other part of Wardarr) did as a result of a signal, written to the same
   * record: `action` is a short word the page can put in a sentence, `ok` whether it worked.
   */
  recordAction(a: {
    signal?: number | null;
    person?: number | null;
    action: string;
    by: string;
    ok: boolean;
    note?: string;
  }): void {
    const s = a.signal
      ? this.db.get(sql`select viewer_id as viewerId, rule from signals where id = ${a.signal}`)
      : null;
    const found = s as { viewerId: number; rule: string } | null;
    this.insert(this.db, {
      at: this.now().toISOString(),
      kind: 'action',
      viewerId: found?.viewerId ?? a.person ?? null,
      signalId: found ? a.signal : null,
      rule: found?.rule ?? null,
      actor: { id: null, name: a.by.slice(0, 80) },
      note: cleanNote(a.note),
      detail: { action: a.action.slice(0, 60), ok: a.ok },
    });
  }

  // ------------------------------------------------------------------- reading

  private where(f: Filters): ReturnType<typeof sql> {
    const c: Array<ReturnType<typeof sql>> = [sql`1 = 1`];
    if (f.person !== undefined) c.push(sql`e.viewer_id = ${f.person}`);
    if (f.rule !== undefined) c.push(sql`e.rule = ${f.rule}`);
    if (f.from) c.push(sql`e.at >= ${f.from}`);
    if (f.to) c.push(sql`e.at < ${f.to}`);
    const g = GROUP_KINDS[f.group ?? 'all'];
    if (g.kinds)
      c.push(
        sql`e.kind in (${sql.join(
          g.kinds.map((k) => sql`${k}`),
          sql`, `,
        )})`,
      );
    if (g.to) c.push(sql`e.to_status = ${g.to}`);
    const q = f.q?.trim().slice(0, 60);
    if (q) {
      const pat = likeOf(q);
      c.push(
        sql`(e.note like ${pat} escape '\\' or e.actor_name like ${pat} escape '\\' or v.name like ${pat} escape '\\')`,
      );
    }
    return sql.join(c, sql` and `);
  }

  /** A page of the log, newest first. `before` is the id the previous page ended at. */
  list(f: Filters, opts: { before?: number; limit?: number } = {}) {
    const limit = Math.min(PAGE, Math.max(1, opts.limit ?? 50));
    const rows = this.db.all(
      sql`${SELECT} where ${this.where(f)} ${opts.before ? sql`and e.id < ${opts.before}` : sql``}
        order by e.id desc limit ${limit + 1}`,
    ) as Row[];
    const more = rows.length > limit;
    if (more) rows.length = limit;
    const oldest = (this.db.get(sql`select min(at) as at from violation_events`) as { at: string | null }).at;
    const events = rows.map(viewOf);
    // How many an export of these filters would hold (never more than the most it writes, plus one), said
    // once, with the first page.
    const total = opts.before
      ? null
      : (
          this.db.get(
            sql`select count(*) as n from (select 1 from violation_events e left join viewers v on v.id = e.viewer_id
              where ${this.where(f)} limit ${MAX_EXPORT_ROWS + 1})`,
          ) as { n: number }
        ).n;
    return { events, more, next: more ? (events.at(-1)?.id ?? null) : null, oldest, total };
  }

  private one(id: number): EventView | null {
    const r = this.db.get(sql`${SELECT} where e.id = ${id}`) as Row | undefined;
    return r ? viewOf(r) : null;
  }

  /**
   * One case: the event, everything that happened to the same signal in order, and the evidence: the copy
   * frozen at the last confirmation if there is one, otherwise the signal's own while it exists.
   */
  case(id: number, signals: SignalsService) {
    const event = this.one(id);
    if (!event) return null;
    const history = event.signal
      ? (
          this.db.all(sql`${SELECT} where e.signal_id = ${event.signal} order by e.id asc limit 300`) as Row[]
        ).map(viewOf)
      : [event];
    const frozen = this.db.get(
      event.signal
        ? sql`select snapshot, at from violation_events where signal_id = ${event.signal} and snapshot is not null order by id desc limit 1`
        : sql`select snapshot, at from violation_events where id = ${id} and snapshot is not null`,
    ) as { snapshot: string; at: string } | undefined;
    const live = event.signal ? signals.get(event.signal) : null;
    const snapshot = json<Snapshot>(frozen?.snapshot ?? null);
    return {
      event,
      history,
      evidence: snapshot
        ? { source: 'frozen' as const, at: frozen!.at, snapshot }
        : live
          ? {
              source: 'live' as const,
              at: live.lastAt,
              snapshot: {
                rule: live.rule,
                key: live.key,
                person: live.person.name,
                firstAt: live.firstAt,
                lastAt: live.lastAt,
                count: live.count,
                confidence: live.confidence,
                evidence: live.evidence,
              } satisfies Snapshot,
            }
          : null,
      /** Whether the signal can still be decided about: it has not been pruned. */
      open: live !== null,
    };
  }

  // ------------------------------------------------------------------ timeline

  /**
   * When detections were raised and decided, per person (or, for one person, per detection): counts in
   * weekly buckets for 30 and 90 days, in months for a year (older months from the monthly counts).
   * One grouped read of an indexed range, and the cells are at most eight lanes of at most 13 buckets.
   */
  timeline(opts: { range: 30 | 90 | 365; person?: number }): Timeline {
    const nowMs = this.now().getTime();
    const nowIso = new Date(nowMs).toISOString();
    const month = opts.range === 365;
    // Edges sit on UTC midnights, so the same answer comes back all day and a mark picked on one answer is
    // found on the next (the page matches by containment, `bucketAt`).
    const tomorrow = Math.floor(nowMs / DAY) * DAY + DAY;
    let buckets: Timeline['buckets'];
    let fromIso: string;
    let bExpr: ReturnType<typeof sql>;
    let months: string[] = [];
    if (month) {
      months = lastMonths(nowIso, 12);
      fromIso = `${months[0]}-01T00:00:00.000Z`;
      // The month after the last one, counted from it (not from "a month from now", which skips one near a month end).
      const [ly, lm] = months.at(-1)!.split('-').map(Number) as [number, number];
      const next = new Date(Date.UTC(ly, lm, 1)).toISOString().slice(0, 7);
      buckets = months.map((m, i) => ({
        from: `${m}-01T00:00:00.000Z`,
        to: `${months[i + 1] ?? next}-01T00:00:00.000Z`,
      }));
      bExpr = sql`substr(at, 1, 7)`;
    } else {
      const step = 7 * DAY;
      const n = Math.ceil(opts.range / 7);
      // Exactly `range` days (today and the ones before): the oldest week is cut short, not counted whole.
      const start = tomorrow - opts.range * DAY;
      fromIso = new Date(start).toISOString();
      buckets = Array.from({ length: n }, (_, i) => ({
        from: new Date(Math.max(start, tomorrow - (n - i) * step)).toISOString(),
        to: new Date(tomorrow - (n - i - 1) * step).toISOString(),
      }));
      // 0 is the last seven days (to tomorrow's midnight); an event "from the future" counts there.
      bExpr = sql`max(0, cast((${tomorrow / 1000 - 1} - cast(strftime('%s', at) as integer)) / ${7 * 86400} as integer))`;
    }
    const index = (b: string | number): number => {
      if (month) return months.indexOf(String(b));
      const i = buckets.length - 1 - Number(b);
      return i >= 0 && i < buckets.length ? i : -1;
    };
    const src = (person?: number) => {
      const p = person === undefined ? sql`` : sql`and viewer_id = ${person}`;
      const events = sql`select viewer_id, rule, ${MARK_CASE} as mark, ${bExpr} as b, count(*) as n
        from violation_events
        where kind in ('raised', 'again', 'status') and viewer_id is not null and rule is not null and at >= ${fromIso} ${p}
        group by 1, 2, 3, 4`;
      if (!month) return events;
      return sql`${events} union all select viewer_id, rule, mark, month as b, n from violation_rollup
        where month >= ${months[0]!} ${p}`;
    };
    const names = new Map<number, string>();
    const nameOf = (id: number) => {
      if (!names.has(id))
        names.set(
          id,
          this.db.select({ n: viewers.name }).from(viewers).where(eq(viewers.id, id)).get()?.n ?? '',
        );
      return names.get(id)!;
    };

    // One grouped read serves the lanes, the totals and the people: what the sentence above the chart says is
    // about everyone (or the chosen person), not only the lanes that are drawn, so its counts come from
    // every row and the lanes only limit the cells.
    const all = this.db.all(src(opts.person)) as Array<{
      viewer_id: number;
      rule: string;
      mark: Mark;
      b: string | number;
      n: number;
    }>;
    const byPerson = new Map<number, number>();
    const totals = Object.fromEntries(MARKS.map((m) => [m, 0])) as Record<Mark, number>;
    for (const r of all) {
      byPerson.set(r.viewer_id, (byPerson.get(r.viewer_id) ?? 0) + Number(r.n));
      if (index(r.b) >= 0 && MARKS.includes(r.mark)) totals[r.mark] += Number(r.n);
    }
    // The people to pick from are everyone, whoever is chosen.
    const ranked = (m: Map<number, number>) =>
      [...m]
        .map(([id, total]) => ({ id, total }))
        .sort((x, y) => y.total - x.total || x.id - y.id)
        .slice(0, PEOPLE_LIST + 1);
    const everyone =
      opts.person === undefined
        ? ranked(byPerson)
        : (this.db.all(
            sql`select viewer_id as id, sum(n) as total from (${src()}) group by viewer_id order by total desc, viewer_id limit ${PEOPLE_LIST + 1}`,
          ) as Array<{ id: number; total: number }>);
    const peopleTotal = byPerson.size;
    const drawn = new Set(everyone.slice(0, TOP_LANES).map((p) => p.id));
    const laneTotals = new Map<string, number>();
    const cells = new Map<string, { lane: string; bucket: number; counts: Partial<Record<Mark, number>> }>();
    for (const r of all) {
      const bucket = index(r.b);
      if (bucket < 0 || !MARKS.includes(r.mark)) continue;
      if (opts.person === undefined && !drawn.has(r.viewer_id)) continue;
      const lane = opts.person === undefined ? String(r.viewer_id) : r.rule;
      const cell = cells.get(`${lane}:${bucket}`) ?? { lane, bucket, counts: {} };
      cell.counts[r.mark] = (cell.counts[r.mark] ?? 0) + Number(r.n);
      cells.set(`${lane}:${bucket}`, cell);
      laneTotals.set(lane, (laneTotals.get(lane) ?? 0) + Number(r.n));
    }
    // Signals found, not events: a signal found again is still one signal. Months folded into counts
    // have no signal to tell apart, so there an event is a signal.
    const p = opts.person === undefined ? sql`` : sql`and viewer_id = ${opts.person}`;
    const live = (
      this.db.get(
        sql`select count(distinct signal_id) as n from violation_events
          where kind in ('raised', 'again') and signal_id is not null and at >= ${fromIso} ${p}`,
      ) as { n: number }
    ).n;
    const folded = month
      ? Number(
          (
            this.db.get(
              sql`select coalesce(sum(n), 0) as n from violation_rollup where mark = 'raised' and month >= ${months[0]!} ${p}`,
            ) as { n: number }
          ).n,
        )
      : 0;
    const signalsFound = Number(live) + folded;
    let lanes: Timeline['lanes'];
    if (opts.person === undefined) {
      lanes = everyone.slice(0, TOP_LANES).map((p) => ({
        key: String(p.id),
        name: nameOf(p.id),
        person: p.id,
        rule: null,
        total: laneTotals.get(String(p.id)) ?? 0,
      }));
    } else {
      lanes = RULE_IDS.filter((r) => laneTotals.has(r)).map((r) => ({
        key: r,
        name: r,
        person: null,
        rule: r,
        total: laneTotals.get(r) ?? 0,
      }));
    }
    const oldest = (this.db.get(sql`select min(at) as at from violation_events`) as { at: string | null }).at;
    return {
      range: opts.range,
      bucket: month ? 'month' : 'week',
      buckets,
      lanes,
      more: opts.person === undefined ? Math.max(0, peopleTotal - TOP_LANES) : 0,
      cells: [...cells.values()],
      totals,
      signalsFound,
      people: everyone.slice(0, PEOPLE_LIST).map((p) => ({ id: p.id, name: nameOf(p.id) })),
      oldest,
    };
  }

  // -------------------------------------------------------------------- export

  /**
   * The log as a file: the rows the filters pick, newest first, at most MAX_EXPORT_ROWS. Confirmed
   * decisions carry their frozen sessions. No address is in it, because none is in the record. Taking a
   * file out is itself written to the log.
   */
  async export(f: Filters, format: 'csv' | 'json', actor: Actor) {
    const out: Array<EventView & { evidence: Snapshot | null }> = [];
    let before: number | undefined;
    let truncated = false;
    for (;;) {
      const rows = this.db.all(
        sql`${SELECT} where ${this.where(f)} ${before ? sql`and e.id < ${before}` : sql``}
          order by e.id desc limit ${500}`,
      ) as Row[];
      if (rows.length === 0) break;
      const ids = rows.filter((r) => r.frozen === 1).map((r) => r.id);
      const frozen = new Map<number, Snapshot | null>();
      if (ids.length)
        for (const r of this.db.all(
          sql`select id, snapshot from violation_events where id in (${sql.join(
            ids.map((i) => sql`${i}`),
            sql`, `,
          )})`,
        ) as Array<{ id: number; snapshot: string }>)
          frozen.set(r.id, json<Snapshot>(r.snapshot));
      for (const r of rows) {
        if (out.length >= MAX_EXPORT_ROWS) {
          truncated = true;
          break;
        }
        out.push({ ...viewOf(r), evidence: frozen.get(r.id) ?? null });
      }
      if (truncated) break;
      before = rows.at(-1)!.id;
      if (rows.length < 500) break;
      await yieldNow();
    }
    const at = this.now().toISOString();
    this.insert(this.db, {
      at,
      kind: 'export',
      actor,
      detail: { format, rows: out.length, truncated, ...filtersOf(f) },
    });
    return { rows: out, truncated, at };
  }

  // ----------------------------------------------------------------- retention

  /**
   * Folds events older than the keep time into monthly counts and deletes them, except the whole history
   * of a signal somebody confirmed (kept until `confirmedDays`, or until the person is forgotten). In
   * batches of a thousand, yielding between, for at most `budgetMs`; the next day continues.
   */
  async prune(budgetMs = 4000): Promise<{ rolled: number; deleted: number }> {
    const started = Date.now();
    const s = this.settings();
    const nowMs = this.now().getTime();
    // Whole months only, so a month is either all events or all counts.
    const cut = monthStart(new Date(nowMs - s.keepDays * DAY).toISOString());
    const confirmedCut = s.confirmedDays > 0 ? new Date(nowMs - s.confirmedDays * DAY).toISOString() : null;
    const protectedSignals = sql`e.signal_id is not null and e.signal_id in (select signal_id from violation_events
      where kind = 'status' and to_status = 'confirmed' and signal_id is not null
      ${confirmedCut ? sql`and at >= ${confirmedCut}` : sql``})`;
    let rolled = 0;
    let deleted = 0;
    for (;;) {
      if (Date.now() - started > budgetMs) break;
      const batch = this.db.all(
        sql`select e.id as id, (e.kind in ('raised', 'again', 'status') and e.viewer_id is not null and e.rule is not null) as counted
          from violation_events e where e.at < ${cut} and not (${protectedSignals}) order by e.id limit 1000`,
      ) as Array<{ id: number; counted: number }>;
      const ids = batch.map((r) => r.id);
      if (ids.length === 0) break;
      const list = sql.join(
        ids.map((i) => sql`${i}`),
        sql`, `,
      );
      this.db.transaction((tx) => {
        tx.run(sql`insert into violation_rollup (month, viewer_id, rule, mark, n)
          select substr(at, 1, 7), viewer_id, rule, ${MARK_CASE}, count(*) from violation_events
          where id in (${list}) and kind in ('raised', 'again', 'status') and viewer_id is not null and rule is not null
          group by 1, 2, 3, 4
          on conflict (month, viewer_id, rule, mark) do update set n = n + excluded.n`);
        // Events folded into counts, not the number of rows that took them.
        rolled += batch.filter((r) => r.counted === 1).length;
        deleted += tx.run(sql`delete from violation_events where id in (${list})`).changes;
      });
      await yieldNow();
    }
    this.db.run(
      sql`delete from violation_events where viewer_id is not null and viewer_id not in (select id from viewers)`,
    );
    this.db.run(sql`delete from violation_rollup where viewer_id not in (select id from viewers)`);
    const oldest = lastMonths(new Date(nowMs).toISOString(), ROLLUP_MONTHS)[0]!;
    this.db.run(sql`delete from violation_rollup where month < ${oldest}`);
    return { rolled, deleted };
  }
}

/**
 * What an export says it was asked for: which filters were set, not what was typed in them. The search
 * words are a name or a note, and a person who is forgotten must not stay behind in the words of an export.
 */
function filtersOf(f: Filters): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(f)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => (k === 'q' ? ['q', true] : [k, v])),
  );
}
