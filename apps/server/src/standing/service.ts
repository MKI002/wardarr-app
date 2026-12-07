// Standing per person: the ledger, and what it says now.
//
// A person's standing is not stored. It is a pure function (`@wardarr/core`, `standing/`) of their ledger
// lines and the clock, so nothing drifts, nothing is rescanned and nothing needs a job to make time
// pass: a read is the few lines that still count, found through the `ends_at` index. Lines are added
// when an admin confirms a signal (this service listens to `SignalsService.onStatus`) or adjusts by
// hand, and are taken back, never edited. Nothing here acts on anyone: no message, no stream ended, no
// access changed. Those are for the rules of feature 15, which may call `adjust` with their own actor.
import {
  isRuleId,
  normalizeStanding,
  previewConfirm,
  STANDING_MAX_ADJUST,
  STANDING_MAX_NOTE,
  standingAt,
  summarizeStanding,
  type RuleId,
  type StandingBand,
  type StandingLine,
  type StandingSettings,
} from '@wardarr/core';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { standingEvents, standingSettings, viewerChanges, viewers } from '../db/schema.js';
import { HttpError } from '../http/validate.js';
import type { PeopleChange, PeopleService } from '../people/service.js';
import type { SignalsService, SignalView } from '../signals/service.js';

const DAY = 86_400_000;
/** Most lines a person's history shows, and most a person may have: a bound on a read and on a write. */
export const MAX_LINES_PER_PERSON = 300;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Row = typeof standingEvents.$inferSelect;
/** Why a line was taken back: the status its signal moved to, the signal is gone, a newer line replaced it, or by hand. */
export type Why = NonNullable<Row['withdrawnWhy']>;

export interface Actor {
  id: string | null;
  name: string;
}

/** One line of the history, as the page and other features read it. */
export interface LineView {
  id: number;
  kind: 'signal' | 'manual';
  rule: RuleId | null;
  signal: number | null;
  points: number;
  holdDays: number;
  fadeDays: number;
  occurredAt: string;
  at: string;
  endsAt: string;
  actor: string;
  note: string | null;
  origin: { id: number; name: string };
  withdrawn: { at: string; by: string | null; why: Why; note: string | null } | null;
}

export interface StandingView {
  standing: number;
  band: StandingBand;
  /** Lines that count something now. */
  counting: number;
  /** When standing is back to 100 if nothing else is confirmed. */
  cleanOn: string | null;
  /** The histories behind a merged person (the lowest is the standing); empty for one history. */
  groups: Array<{ origin: number; name: string; standing: number }>;
}

/** What other features hear: a movement, with standing before and after. */
export interface StandingChange {
  person: { id: number; name: string };
  from: number;
  to: number;
  line: LineView;
  /** `added` (a confirmation or an adjustment) or `withdrawn`. */
  kind: 'added' | 'withdrawn';
}

export const cleanText = (raw: string | undefined | null, max = STANDING_MAX_NOTE): string | null => {
  const text = (raw ?? '')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return text || null;
};

const line = (r: Row): StandingLine => ({
  id: r.id,
  origin: r.originId,
  points: r.points,
  at: Date.parse(r.at),
  occurredAt: Date.parse(r.occurredAt),
  holdDays: r.holdDays,
  fadeDays: r.fadeDays,
  withdrawnAt: r.withdrawnAt ? Date.parse(r.withdrawnAt) : null,
});

const view = (r: Row): LineView => ({
  id: r.id,
  kind: r.kind,
  rule: r.rule && isRuleId(r.rule) ? r.rule : null,
  signal: r.signalId,
  points: r.points,
  holdDays: r.holdDays,
  fadeDays: r.fadeDays,
  occurredAt: r.occurredAt,
  at: r.at,
  endsAt: r.endsAt,
  actor: r.actorName,
  note: r.note,
  origin: { id: r.originId, name: r.originName },
  withdrawn: r.withdrawnAt
    ? { at: r.withdrawnAt, by: r.withdrawnBy, why: r.withdrawnWhy ?? 'manual', note: r.withdrawnNote }
    : null,
});

export class StandingService {
  private readonly changed: Array<(c: StandingChange) => void> = [];

  constructor(
    private readonly db: Db,
    private readonly people: PeopleService,
    private readonly signalsService: SignalsService,
    private readonly now: () => Date = () => new Date(),
  ) {
    people.onChange((tx, change) => this.peopleChanged(tx, change));
    // The signals service swallows what a listener throws, so a failed write never undoes the admin's
    // decision about the signal; the daily reconcile fills the gap.
    signalsService.onStatus((s) => this.onSignal(s));
  }

  // ------------------------------------------------------------ for other features

  /** Called after a line is added or taken back. Decay does not call it: time only ever raises standing. */
  onChange(listener: (c: StandingChange) => void): void {
    this.changed.push(listener);
  }

  /** The standing of one person now (100 for anyone with no lines). */
  standingOf(person: number): StandingView {
    return this.summary(person, this.activeLines(person));
  }

  // --------------------------------------------------------------- settings

  settings(): StandingSettings {
    const row = this.db.select().from(standingSettings).where(eq(standingSettings.id, 'general')).get();
    return normalizeStanding(row?.config);
  }

  /**
   * Saved settings apply to what is recorded from now on; lines already in the ledger keep their terms.
   * What the request leaves out stays as it is: a partial body changes only what it names.
   */
  saveSettings(raw: unknown): StandingSettings {
    const cur = this.settings();
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const w = (o.weights && typeof o.weights === 'object' ? o.weights : {}) as Record<string, unknown>;
    const next = normalizeStanding({ ...cur, ...o, weights: { ...cur.weights, ...w } });
    const config = { ...next } as Record<string, unknown>;
    const updatedAt = this.now().toISOString();
    this.db
      .insert(standingSettings)
      .values({ id: 'general', config, updatedAt })
      .onConflictDoUpdate({ target: standingSettings.id, set: { config, updatedAt } })
      .run();
    return next;
  }

  // ------------------------------------------------------------------ reads

  /**
   * Everyone with something that counts now, lowest first. One range read through `ends_at`: lines that
   * stopped counting are never touched, so the cost follows the lines still counting, not the history.
   */
  list(): Array<{
    id: number;
    standing: number;
    band: StandingBand;
    counting: number;
    cleanOn: string | null;
    groups: number;
  }> {
    const now = this.now();
    const rows = this.db
      .select()
      .from(standingEvents)
      .where(and(isNull(standingEvents.withdrawnAt), gt(standingEvents.endsAt, now.toISOString())))
      .all();
    const by = new Map<number, StandingLine[]>();
    for (const r of rows) (by.get(r.viewerId) ?? by.set(r.viewerId, []).get(r.viewerId)!).push(line(r));
    const out = [];
    for (const [id, lines] of by) {
      const s = summarizeStanding(lines, now.getTime());
      // Only who is below clean: a credit, or lines that cancel out, is not something to look at.
      if (s.standing >= 100) continue;
      out.push({
        id,
        standing: s.standing,
        band: s.band,
        counting: s.counting,
        cleanOn: s.cleanOn === null ? null : new Date(s.cleanOn).toISOString(),
        groups: s.groups.length,
      });
    }
    return out.sort((a, b) => a.standing - b.standing || a.id - b.id);
  }

  /** The history of one person: every line, newest first, and what they add up to now. */
  detail(person: number) {
    const p = this.db.select().from(viewers).where(eq(viewers.id, person)).get();
    if (!p) throw new HttpError(404, 'notFound');
    const rows = this.db
      .select()
      .from(standingEvents)
      .where(eq(standingEvents.viewerId, person))
      .orderBy(desc(standingEvents.at), desc(standingEvents.id))
      .limit(MAX_LINES_PER_PERSON + 1)
      .all();
    return {
      person: { id: p.id, name: p.name },
      settings: this.settings(),
      standing: this.summary(person, this.activeLines(person)),
      lines: rows.slice(0, MAX_LINES_PER_PERSON).map(view),
      more: rows.length > MAX_LINES_PER_PERSON,
      now: this.now().toISOString(),
    };
  }

  /** What confirming a signal would do, before it is done. Null when the signal is gone. */
  previewSignal(signalId: number) {
    const s = this.signalsService.get(signalId);
    if (!s) return null;
    const settings = this.settings();
    const now = this.now().getTime();
    const lines = this.activeLines(s.person.id);
    const have = this.db
      .select()
      .from(standingEvents)
      .where(and(eq(standingEvents.signalId, signalId), isNull(standingEvents.withdrawnAt)))
      .get();
    const p = previewConfirm(lines, settings, s.rule, s.person.id, Date.parse(s.lastAt), now);
    return {
      rule: s.rule,
      person: s.person,
      weight: settings.weights[s.rule],
      holdDays: settings.holdDays,
      fadeDays: settings.fadeDays,
      from: p.from,
      to: p.to,
      endsAt: new Date(p.endsAt).toISOString(),
      // Already counting (confirmed before): a preview of confirming again would only move its date.
      counted: have ? view(have) : null,
    };
  }

  private activeLines(person: number): StandingLine[] {
    return this.db
      .select()
      .from(standingEvents)
      .where(
        and(
          eq(standingEvents.viewerId, person),
          isNull(standingEvents.withdrawnAt),
          gt(standingEvents.endsAt, this.now().toISOString()),
        ),
      )
      .all()
      .map(line);
  }

  private summary(person: number, lines: StandingLine[]): StandingView {
    const s = summarizeStanding(lines, this.now().getTime());
    const names = new Map(
      this.db
        .select({ o: standingEvents.originId, n: standingEvents.originName })
        .from(standingEvents)
        .where(eq(standingEvents.viewerId, person))
        .all()
        .map((r) => [r.o, r.n] as const),
    );
    return {
      standing: s.standing,
      band: s.band,
      counting: s.counting,
      cleanOn: s.cleanOn === null ? null : new Date(s.cleanOn).toISOString(),
      groups: s.groups.map((g) => ({
        origin: g.origin,
        name: names.get(g.origin) ?? '',
        standing: g.standing,
      })),
    };
  }

  // ----------------------------------------------------------------- writes

  /**
   * Moves a person's standing by hand. The note is required: this is the one movement with no signal
   * behind it, so the reason is the evidence. Feature 15's rules call this with their own actor.
   */
  adjust(person: number, points: number, note: string, actor: Actor) {
    const text = cleanText(note);
    if (
      !text ||
      text.length < 3 ||
      !Number.isInteger(points) ||
      points === 0 ||
      Math.abs(points) > STANDING_MAX_ADJUST
    )
      throw new HttpError(400, 'invalidInput');
    const p = this.db.select().from(viewers).where(eq(viewers.id, person)).get();
    if (!p) throw new HttpError(404, 'notFound');
    this.checkRoom(person);
    const settings = this.settings();
    const now = this.now();
    const row = this.insert(
      {
        viewerId: person,
        originId: person,
        originName: p.name,
        kind: 'manual',
        signalId: null,
        rule: null,
        points,
        occurredAt: now.toISOString(),
        actor,
        note: text,
      },
      settings,
    );
    return { line: view(row), ...this.detail(person) };
  }

  /** Takes back a hand adjustment. A line a signal made is taken back by changing the signal's status. */
  withdraw(id: number, actor: Actor, note?: string) {
    const row = this.db.select().from(standingEvents).where(eq(standingEvents.id, id)).get();
    if (!row) throw new HttpError(404, 'notFound');
    if (row.kind !== 'manual') throw new HttpError(409, 'viaSignal');
    if (row.withdrawnAt) throw new HttpError(409, 'alreadyWithdrawn');
    this.take(row, 'manual', actor, cleanText(note));
    return this.detail(row.viewerId);
  }

  private checkRoom(person: number): void {
    const n = this.db
      .select({ n: sql<number>`count(*)` })
      .from(standingEvents)
      .where(eq(standingEvents.viewerId, person))
      .get()!.n;
    if (n >= MAX_LINES_PER_PERSON) throw new HttpError(409, 'tooManyLines');
  }

  private insert(
    v: {
      viewerId: number;
      originId: number;
      originName: string;
      kind: 'signal' | 'manual';
      signalId: number | null;
      rule: RuleId | null;
      points: number;
      occurredAt: string;
      actor: Actor;
      note: string | null;
      at?: string;
    },
    settings: StandingSettings,
  ): Row {
    const now = this.now();
    const at = v.at ?? now.toISOString();
    // An incident cannot be in the future: it counts from when it was decided at the latest.
    const occurred = Math.min(Date.parse(v.occurredAt), Date.parse(at));
    const before = this.activeLines(v.viewerId);
    const row = this.db
      .insert(standingEvents)
      .values({
        viewerId: v.viewerId,
        originId: v.originId,
        originName: v.originName,
        kind: v.kind,
        signalId: v.signalId,
        rule: v.rule,
        points: v.points,
        holdDays: settings.holdDays,
        fadeDays: settings.fadeDays,
        occurredAt: new Date(occurred).toISOString(),
        at,
        endsAt: new Date(occurred + (settings.holdDays + settings.fadeDays) * DAY).toISOString(),
        actorId: v.actor.id,
        actorName: v.actor.name.slice(0, 80),
        note: v.note,
      })
      .returning()
      .get();
    this.notify('added', row, before);
    return row;
  }

  /** `when` is the moment it stops counting: now, or for a replaced line the moment its replacement starts. */
  private take(row: Row, why: Why, actor: Actor | null, note: string | null, when?: string): void {
    const before = this.activeLines(row.viewerId);
    const at = when && when > row.at ? when : this.now().toISOString();
    const done = this.db
      .update(standingEvents)
      .set({
        withdrawnAt: at,
        withdrawnBy: actor?.name.slice(0, 80) ?? null,
        withdrawnWhy: why,
        withdrawnNote: note,
      })
      .where(and(eq(standingEvents.id, row.id), isNull(standingEvents.withdrawnAt)))
      .returning()
      .get();
    if (done) this.notify('withdrawn', done, before);
  }

  private notify(kind: 'added' | 'withdrawn', row: Row, before: StandingLine[]): void {
    if (this.changed.length === 0) return;
    const now = this.now().getTime();
    const p = this.db.select().from(viewers).where(eq(viewers.id, row.viewerId)).get();
    const c: StandingChange = {
      person: { id: row.viewerId, name: p?.name ?? row.originName },
      from: standingAt(before, now),
      to: standingAt(this.activeLines(row.viewerId), now),
      line: view(row),
      kind,
    };
    // Inside a transaction the listeners wait for the commit: nobody hears of a movement that is rolled back.
    if (this.pending) this.pending.push(c);
    else this.tell(c);
  }

  private pending: StandingChange[] | null = null;

  private tell(c: StandingChange): void {
    for (const l of this.changed) {
      try {
        l(c);
      } catch {
        // A listener that fails must not undo a movement that is already written.
      }
    }
  }

  // ---------------------------------------------------------------- signals

  /** A confirmed signal moves standing; any other status takes its line back. */
  private onSignal(s: SignalView): void {
    if (s.status === 'confirmed') this.record(s, { id: null, name: s.statusBy ?? '' }, s.statusAt);
    else this.release(s.id, s.status as Why, s.statusBy ? { id: null, name: s.statusBy } : null, s.note);
  }

  private record(s: SignalView, actor: Actor, at: string | null): void {
    const settings = this.settings();
    const now = this.now();
    const decided = at ?? now.toISOString();
    const occurred = Math.min(Date.parse(s.lastAt), Date.parse(decided));
    const have = this.db
      .select()
      .from(standingEvents)
      .where(and(eq(standingEvents.signalId, s.id), isNull(standingEvents.withdrawnAt)))
      .get();
    // Confirmed again with nothing new: the same line stands. Confirmed again after it was seen again:
    // one signal counts once, so the newer line replaces the older one.
    if (have && Date.parse(have.occurredAt) >= occurred) return;
    if (!have) this.checkRoom(s.person.id);
    const origin = have
      ? { id: have.originId, name: have.originName }
      : { id: s.person.id, name: s.person.name };
    this.pending = [];
    try {
      this.db.transaction(() => {
        // The old line stops counting where the new one starts, so the two never count together.
        if (have) this.take(have, 'again', actor, null, decided);
        this.insert(
          {
            viewerId: s.person.id,
            originId: origin.id,
            originName: origin.name,
            kind: 'signal',
            signalId: s.id,
            rule: s.rule,
            points: -settings.weights[s.rule],
            occurredAt: new Date(occurred).toISOString(),
            actor: { id: actor.id, name: actor.name || '?' },
            note: s.note,
            at: decided,
          },
          settings,
        );
      });
    } catch (e) {
      this.pending = null;
      throw e;
    }
    const told = this.pending;
    this.pending = null;
    for (const c of told) this.tell(c);
  }

  private release(signalId: number, why: Why, actor: Actor | null, note: string | null): void {
    const rows = this.db
      .select()
      .from(standingEvents)
      .where(and(eq(standingEvents.signalId, signalId), isNull(standingEvents.withdrawnAt)))
      .all();
    for (const r of rows) this.take(r, why, actor, note);
  }

  // -------------------------------------------------------------- upkeep

  /**
   * Makes the ledger agree with the signals: a confirmed signal with no line gets one (a gap after a failed
   * write, or a signal confirmed before standing existed, counted from the day it was decided), and a line
   * of a signal that is no longer confirmed, or is gone, is taken back. A line that would count for nothing
   * is not made: an old confirmation does not come back every day after retention removes it.
   */
  reconcile(): { added: number; withdrawn: number } {
    let added = 0;
    let withdrawn = 0;
    const settings = this.settings();
    const now = this.now().getTime();
    const missing = this.db.all(sql`
      select s.id as id from signals s
      where s.status = 'confirmed'
        and not exists (select 1 from standing_events e where e.signal_id = s.id and e.withdrawn_at is null)`) as Array<{
      id: number;
    }>;
    for (const m of missing) {
      const s = this.signalsService.get(m.id);
      if (!s?.statusAt) continue;
      const occurred = Math.min(Date.parse(s.lastAt), Date.parse(s.statusAt));
      if (occurred + (settings.holdDays + settings.fadeDays) * DAY <= now) continue;
      try {
        this.record(s, { id: null, name: s.statusBy ?? '?' }, s.statusAt);
        added++;
      } catch {
        // Too many lines for this person: leave it, the next pass tries again.
      }
    }
    const stale = this.db.all(sql`
      select e.id as id from standing_events e
      where e.kind = 'signal' and e.withdrawn_at is null and e.ends_at > ${new Date(now).toISOString()}
        and not exists (select 1 from signals s where s.id = e.signal_id and s.status = 'confirmed')`) as Array<{
      id: number;
    }>;
    for (const r of stale) {
      const row = this.db.select().from(standingEvents).where(eq(standingEvents.id, r.id)).get();
      if (row) {
        this.take(row, 'gone', null, null);
        withdrawn++;
      }
    }
    return { added, withdrawn };
  }

  /**
   * Retention: a line that stopped counting is kept `keepDays` after it stopped (or was taken back), so the
   * history can answer "what happened last year"; then it goes. Lines of people who are gone go too.
   * Daily. The table holds one row per decision, so it stays small whatever the history holds.
   */
  prune(): number {
    const cutoff = new Date(this.now().getTime() - this.settings().keepDays * DAY).toISOString();
    const a = this.db.run(sql`delete from standing_events where ends_at < ${cutoff}`);
    const b = this.db.run(
      sql`delete from standing_events where withdrawn_at is not null and withdrawn_at < ${cutoff}`,
    );
    const c = this.db.run(sql`delete from standing_events where viewer_id not in (select id from viewers)`);
    return a.changes + b.changes + c.changes;
  }

  // ----------------------------------------------------------------- people

  /**
   * A merge keeps each history apart (`origin`). Undoing a merge gives back the lines that came with `from`:
   * its own, and those of everyone merged into it earlier and not undone (read from the log of changes), so
   * a chain of merges comes apart the way it went together. Lines of anyone else stay where they are.
   */
  private peopleChanged(tx: Tx, change: PeopleChange): void {
    if (change.kind === 'forget') {
      tx.delete(standingEvents).where(eq(standingEvents.viewerId, change.id)).run();
    } else if (change.kind === 'merge') {
      tx.update(standingEvents)
        .set({ viewerId: change.into })
        .where(eq(standingEvents.viewerId, change.from))
        .run();
    } else if (change.unmerged) {
      const { into, from } = change.unmerged;
      const merges = tx
        .select({ data: viewerChanges.data })
        .from(viewerChanges)
        .where(and(eq(viewerChanges.kind, 'merge'), isNull(viewerChanges.undoneAt)))
        .all()
        .map((m) => m.data as { into: number; from: number });
      const mine = new Set([from]);
      for (let grew = true; grew;) {
        grew = false;
        for (const m of merges)
          if (mine.has(m.into) && !mine.has(m.from) && m.from !== into) {
            mine.add(m.from);
            grew = true;
          }
      }
      tx.update(standingEvents)
        .set({ viewerId: from })
        .where(and(eq(standingEvents.viewerId, into), inArray(standingEvents.originId, [...mine])))
        .run();
    }
  }
}
