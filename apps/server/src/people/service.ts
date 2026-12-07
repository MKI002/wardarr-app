// People: who watches, across servers. Accounts come from the plays Wardarr
// recorded (`stream_history.user` per connection); a person is one or more
// accounts. Linking never rewrites a play: plays are joined to people when
// asked, through the account index. Every change is logged with what undo
// needs, and nothing is merged without a person asking for it.
import {
  pairKey,
  sharedServer,
  suggest,
  type Candidate,
  type Evidence,
  type Suggestion,
} from '@wardarr/core';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { viewerAccounts, viewerApart, viewerChanges, viewerState, viewers } from '../db/schema.js';
import { HttpError } from '../http/validate.js';
import type { InstanceRuntime } from '../instances/runtime.js';

/** A Seerr user as the requests service knows it. */
export interface SeerrUser {
  instanceId: string;
  id: number;
  name: string;
  aliases: string[];
}

/** The most recent plays the suggestions look at for devices and addresses. */
// ponytail: a fixed look-back of plays, not a time window; a busier server sees fewer days. Upgrade: a rollup of account × device.
const FACT_PLAYS = 20_000;
const DAY = 86_400_000;

type Account = typeof viewerAccounts.$inferSelect;
type Change = typeof viewerChanges.$inferSelect;

export interface ServerRef {
  id: string;
  name: string | null;
  adapter: string | null;
}

export interface AccountView {
  id: number;
  kind: 'media' | 'seerr';
  instanceId: string;
  instanceName: string | null;
  account: string;
  label: string | null;
  lastPlayAt: string | null;
}

const accountKey = (a: { kind: string; instanceId: string; account: string }) =>
  `${a.kind}:${a.instanceId}:${a.account}`;

/**
 * A name a person can read and an admin typed or a server sent: no control, format
 * (bidi, zero-width) or separator characters, one space between words.
 */
export function cleanName(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\p{C}\u2028\u2029]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export class PeopleService {
  constructor(
    private readonly db: Db,
    private readonly runtime: InstanceRuntime,
    private readonly seerrUsers: () => Promise<SeerrUser[]> = async () => [],
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Media servers Wardarr is connected to, and every other connection plays came from. */
  servers(extra: string[] = []): ServerRef[] {
    const known = new Map<string, ServerRef>();
    for (const { row, def } of this.runtime.snapshots()) {
      if (def.capabilities.includes('sessions'))
        known.set(row.id, { id: row.id, name: row.name, adapter: def.id });
    }
    for (const id of extra) if (!known.has(id)) known.set(id, { id, name: null, adapter: null });
    return [...known.values()];
  }

  /**
   * Gives every account seen in plays a person of its own, once. Only plays
   * recorded since the last time are looked at, so this is cheap to call
   * before each read, and old accounts stay when their plays are deleted.
   */
  sync(): void {
    this.tidy();
    const state = this.db.select().from(viewerState).where(eq(viewerState.id, 1)).get();
    const done = state?.syncedPlayId ?? 0;
    const max = (this.db.get(sql`select coalesce(max(id), 0) as n from stream_history`) as { n: number }).n;
    if (max <= done) return;
    const fresh = this.db.all(
      sql`select instance_id as instanceId, user from stream_history where id > ${done} and trim(user) <> '' group by instance_id, user order by min(id)`,
    ) as Array<{ instanceId: string; user: string }>;
    this.db.transaction((tx) => {
      for (const { instanceId, user } of fresh) {
        const known = tx
          .select({ id: viewerAccounts.id })
          .from(viewerAccounts)
          .where(
            and(
              eq(viewerAccounts.kind, 'media'),
              eq(viewerAccounts.instanceId, instanceId),
              eq(viewerAccounts.account, user),
            ),
          )
          .get();
        if (known) continue;
        const at = this.now().toISOString();
        const v = tx
          .insert(viewers)
          .values({ name: cleanName(user) || user.trim(), createdAt: at })
          .returning({ id: viewers.id })
          .get();
        tx.insert(viewerAccounts)
          .values({ viewerId: v.id, kind: 'media', instanceId, account: user, createdAt: at })
          .run();
      }
      tx.insert(viewerState)
        .values({ id: 1, syncedPlayId: max })
        .onConflictDoUpdate({ target: viewerState.id, set: { syncedPlayId: max } })
        .run();
    });
  }

  /**
   * Accounts of connections that were deleted are dropped, and so is anyone left without a
   * media account. Plays stay in the history; only who they belonged to is forgotten.
   */
  private tidy(): void {
    this.db.run(sql`delete from viewer_accounts where instance_id not in (select id from instances)`);
    this.db.run(sql`delete from viewer_accounts where viewer_id not in
      (select viewer_id from viewer_accounts where kind = 'media')`);
    this.db.run(sql`delete from viewers where id not in (select viewer_id from viewer_accounts)`);
  }

  // ------------------------------------------------------------------ reads

  /** Everyone, with their plays per server in the last `days`. One indexed range of plays, never the whole table. */
  list(days: number) {
    this.sync();
    const cutoff = new Date(this.now().getTime() - days * DAY).toISOString();
    const people = this.db.select().from(viewers).all();
    const accounts = this.accountViews();
    const per = this.db.all(sql`
      select a.viewer_id as viewer, h.instance_id as instance, count(*) as plays,
        coalesce(sum(h.played_ms), 0) as playedMs
      from stream_history h
      join viewer_accounts a on a.kind = 'media' and a.instance_id = h.instance_id and a.account = h.user
      where h.started_at >= ${cutoff}
      group by a.viewer_id, h.instance_id
    `) as Array<{ viewer: number; instance: string; plays: number; playedMs: number }>;
    const hasPlays = !!this.db.get(sql`select 1 as x from stream_history limit 1`);
    const byViewer = new Map<number, AccountView[]>();
    for (const a of accounts)
      (byViewer.get(a.viewerId) ?? byViewer.set(a.viewerId, []).get(a.viewerId)!).push(a.view);
    const out = people.map((p) => {
      const mine = per.filter((r) => r.viewer === p.id);
      const accs = byViewer.get(p.id) ?? [];
      const last =
        accs
          .map((a) => a.lastPlayAt)
          .filter((x): x is string => !!x)
          .sort()
          .at(-1) ?? null;
      return {
        id: p.id,
        name: p.name,
        accounts: accs,
        plays: mine.reduce((s, r) => s + Number(r.plays), 0),
        playedMs: mine.reduce((s, r) => s + Number(r.playedMs), 0),
        lastPlayAt: last,
        perServer: Object.fromEntries(
          mine.map((r) => [r.instance, { plays: Number(r.plays), playedMs: Number(r.playedMs) }]),
        ),
      };
    });
    out.sort((a, b) => b.playedMs - a.playedMs || a.name.localeCompare(b.name));
    const instanceIds = [...new Set(accounts.map((a) => a.view.instanceId))];
    return { days, hasPlays, servers: this.servers(instanceIds), people: out };
  }

  /** One person: where and when they watched, the players known from their plays, and their latest plays. */
  person(id: number, days: number) {
    this.sync();
    const p = this.db.select().from(viewers).where(eq(viewers.id, id)).get();
    if (!p) throw new HttpError(404, 'notFound');
    const accs = this.accountViews().filter((a) => a.viewerId === id);
    const media = accs.filter((a) => a.view.kind === 'media');
    const cutoff = new Date(this.now().getTime() - days * DAY).toISOString();
    const empty = { days, person: { id: p.id, name: p.name }, accounts: accs.map((a) => a.view) };
    if (media.length === 0)
      return {
        ...empty,
        servers: this.servers(),
        perDay: [],
        devices: [],
        recent: [],
        plays: 0,
        playedMs: 0,
      };
    const mine = or(
      ...media.map((a) => sql`(h.user = ${a.view.account} and h.instance_id = ${a.view.instanceId})`),
    )!;
    const where = sql`h.started_at >= ${cutoff} and ${mine}`;
    const perDay = this.db.all(sql`
      select substr(h.started_at, 1, 10) as day, h.instance_id as instance, count(*) as plays
      from stream_history h where ${where} group by day, h.instance_id order by day
    `) as Array<{ day: string; instance: string; plays: number }>;
    const total = this.db.get(sql`
      select count(*) as plays, coalesce(sum(h.played_ms), 0) as playedMs from stream_history h where ${where}
    `) as { plays: number; playedMs: number };
    const devices = this.db.all(sql`
      select d.id as id, d.instance_id as instance, d.name as name, d.client as client, d.platform as platform,
        d.app_version as appVersion, count(*) as plays, max(h.started_at) as lastAt
      from stream_history h join stream_devices d on d.id = h.device_ref
      where ${where} group by d.id order by plays desc limit 12
    `) as Array<{
      id: number;
      instance: string;
      name: string;
      client: string | null;
      platform: string | null;
      appVersion: string | null;
      plays: number;
      lastAt: string;
    }>;
    // How many other accounts used each device: a shared one is a household's, not this person's alone.
    const others = devices.length
      ? (this.db.all(sql`
          select device_ref as ref, count(distinct user) as users from stream_history
          where device_ref in (${sql.join(
            devices.map((d) => sql`${d.id}`),
            sql`, `,
          )}) and started_at >= ${cutoff}
          group by device_ref
        `) as Array<{ ref: number; users: number }>)
      : [];
    const recent = this.db.all(sql`
      select h.id as id, h.instance_id as instance, h.title as title, h.subtitle as subtitle,
        h.media_type as mediaType, h.started_at as startedAt, h.played_ms as playedMs, h.user as user, h.client as client
      from stream_history h where ${mine} order by h.started_at desc limit 10
    `) as Array<{
      id: number;
      instance: string;
      title: string;
      subtitle: string | null;
      mediaType: string;
      startedAt: string;
      playedMs: number;
      user: string;
      client: string | null;
    }>;
    return {
      ...empty,
      servers: this.servers([...new Set(accs.map((a) => a.view.instanceId))]),
      plays: Number(total.plays),
      playedMs: Number(total.playedMs),
      perDay: perDay.map((r) => ({ day: r.day, instance: r.instance, plays: Number(r.plays) })),
      devices: devices.map(({ id: ref, ...d }) => ({
        ...d,
        plays: Number(d.plays),
        sharedWith: Math.max(0, Number(others.find((o) => o.ref === ref)?.users ?? 1) - 1),
      })),
      recent: recent.map((r) => ({ ...r, playedMs: Number(r.playedMs) })),
    };
  }

  /** Suggestions with the evidence behind each, from Wardarr's own data and the Seerr users it can read. */
  async suggestions() {
    this.sync();
    const accounts = this.accountViews();
    let seerr: SeerrUser[] = [];
    try {
      seerr = await this.seerrUsers();
    } catch {
      // Seerr is optional and may be down; the other evidence stands on its own.
    }
    const seerrById = new Map(seerr.map((u) => [`${u.instanceId}:${u.id}`, u]));
    const linked = new Set(accounts.filter((a) => a.view.kind === 'seerr').map((a) => accountKey(a.view)));
    const names = new Map(
      this.db
        .select()
        .from(viewers)
        .all()
        .map((v) => [String(v.id), v.name]),
    );
    const refs = new Map<string, AccountView & { person: string }>();
    const candidates: Candidate[] = [];
    for (const a of accounts) {
      const key = accountKey(a.view);
      refs.set(key, { ...a.view, person: String(a.viewerId) });
      candidates.push({
        key,
        kind: a.view.kind,
        instanceId: a.view.instanceId,
        account: a.view.label ?? a.view.account,
        person: String(a.viewerId),
        email: a.email,
        aliases:
          a.view.kind === 'seerr'
            ? seerrById.get(`${a.view.instanceId}:${a.view.account}`)?.aliases
            : undefined,
      });
    }
    for (const s of seerr) {
      const key = accountKey({ kind: 'seerr', instanceId: s.instanceId, account: String(s.id) });
      if (linked.has(key)) continue;
      const person = `seerr:${s.instanceId}:${s.id}`;
      refs.set(key, {
        id: 0,
        kind: 'seerr',
        instanceId: s.instanceId,
        instanceName: this.nameOf(s.instanceId),
        account: String(s.id),
        label: s.name,
        lastPlayAt: null,
        person,
      });
      names.set(person, s.name);
      candidates.push({
        key,
        kind: 'seerr',
        instanceId: s.instanceId,
        account: s.name,
        person,
        aliases: s.aliases,
      });
    }
    const recent = this.db.all(sql`
      select h.instance_id as instance, h.user as user, d.device_key as device, h.address as address
      from (select instance_id, user, device_ref, address from stream_history order by started_at desc limit ${FACT_PLAYS}) h
      left join stream_devices d on d.id = h.device_ref
      group by h.instance_id, h.user, d.device_key, h.address
    `) as Array<{ instance: string; user: string; device: string | null; address: string | null }>;
    const devices: Array<{ account: string; device: string }> = [];
    const addresses: Array<{ account: string; address: string }> = [];
    for (const r of recent) {
      const account = accountKey({ kind: 'media', instanceId: r.instance, account: r.user });
      if (!refs.has(account)) continue;
      if (r.device) devices.push({ account, device: r.device });
      if (r.address) addresses.push({ account, address: r.address });
    }
    const apart = new Set(
      this.db
        .select()
        .from(viewerApart)
        .all()
        .map((r) => pairKey(r.a, r.b)),
    );
    const found = suggest(candidates, { devices, addresses, apart });
    const subject = (person: string) => ({
      id: person,
      kind: person.startsWith('seerr:') ? ('seerr' as const) : ('viewer' as const),
      name: names.get(person) ?? person,
      accounts: [...refs.entries()]
        .filter(([, r]) => r.person === person)
        .map(([key, r]) => ({ key, ...stripPerson(r) })),
    });
    const evidenceAccounts = (e: Evidence) => [e.a, e.b].map((k) => ({ k, ref: refs.get(k) }));
    return {
      suggestions: found.map((s: Suggestion) => ({
        key: s.key,
        tier: s.tier,
        score: s.score,
        pairs: s.pairs,
        left: subject(s.left),
        right: subject(s.right),
        // What the page says about each finding. Addresses and device ids stay on the server.
        evidence: s.evidence.map((e) => ({
          kind: e.kind,
          weight: e.weight,
          ignored: e.ignored ?? null,
          detail: e.kind === 'device' || e.kind === 'address' ? undefined : e.detail,
          a: labelOf(evidenceAccounts(e)[0]!.ref),
          b: labelOf(evidenceAccounts(e)[1]!.ref),
        })),
      })),
    };
  }

  // ---------------------------------------------------------------- changes

  /** The latest changes, newest first, with whether each can still be undone. */
  changes(limit = 30) {
    return this.db
      .select()
      .from(viewerChanges)
      .orderBy(desc(viewerChanges.id))
      .limit(limit)
      .all()
      .map((c) => ({
        id: c.id,
        at: c.at,
        kind: c.kind,
        names: (c.data.names as string[] | undefined) ?? [],
        undoneAt: c.undoneAt,
      }));
  }

  /** Two people become one: `from` joins `into`, which keeps its name. */
  merge(into: number, from: number, actor: string | null) {
    if (into === from) throw new HttpError(400, 'invalidInput');
    return this.db.transaction((tx) => {
      const a = tx.select().from(viewers).where(eq(viewers.id, into)).get();
      const b = tx.select().from(viewers).where(eq(viewers.id, from)).get();
      if (!a || !b) throw new HttpError(404, 'notFound');
      const moved = tx.select().from(viewerAccounts).where(eq(viewerAccounts.viewerId, from)).all();
      const kept = tx.select().from(viewerAccounts).where(eq(viewerAccounts.viewerId, into)).all();
      // One person has one account per server: two accounts of a server are two people.
      if (sharedServer(kept, moved)) throw new HttpError(409, 'sameServer');
      tx.update(viewerAccounts).set({ viewerId: into }).where(eq(viewerAccounts.viewerId, from)).run();
      tx.delete(viewers).where(eq(viewers.id, from)).run();
      return this.log(tx, 'merge', actor, {
        names: [a.name, b.name],
        viewers: [into, from],
        into,
        from,
        fromName: b.name,
        fromCreatedAt: b.createdAt,
        accounts: moved.map((m) => m.id),
      });
    });
  }

  /** An account leaves its person: a media account becomes a person of its own, a Seerr user is simply unlinked. */
  unlink(accountId: number, actor: string | null, dontSuggest = true) {
    return this.db.transaction((tx) => {
      const a = tx.select().from(viewerAccounts).where(eq(viewerAccounts.id, accountId)).get();
      if (!a) throw new HttpError(404, 'notFound');
      const owner = tx.select().from(viewers).where(eq(viewers.id, a.viewerId)).get();
      const mine = tx.select().from(viewerAccounts).where(eq(viewerAccounts.viewerId, a.viewerId)).all();
      // A person keeps at least one media account: a Seerr user alone is not a person.
      if (a.kind === 'media' && mine.filter((m) => m.kind === 'media').length < 2)
        throw new HttpError(409, 'alone');
      const label = a.label ?? a.account;
      const others = mine.filter((m) => m.id !== a.id);
      const data = { names: [owner?.name ?? '', label], from: a.viewerId };
      const change =
        a.kind === 'seerr'
          ? this.log(tx, 'unlink', actor, { ...data, viewers: [a.viewerId], seerr: a })
          : null;
      if (a.kind === 'seerr') tx.delete(viewerAccounts).where(eq(viewerAccounts.id, a.id)).run();
      else {
        const name = cleanName(a.account) || a.account;
        const v = tx
          .insert(viewers)
          .values({ name, createdAt: this.now().toISOString() })
          .returning({ id: viewers.id })
          .get();
        tx.update(viewerAccounts).set({ viewerId: v.id }).where(eq(viewerAccounts.id, a.id)).run();
        const made = this.log(tx, 'unlink', actor, {
          ...data,
          viewers: [a.viewerId, v.id],
          account: a.id,
          to: v.id,
          toName: name,
        });
        return this.keepApart(tx, made, a, others, dontSuggest);
      }
      return this.keepApart(tx, change!, a, others, dontSuggest);
    });
  }

  /** "And do not suggest it again": the account and each account it just left, recorded with the change so undo takes them back. */
  private keepApart<T extends { id: number }>(
    tx: Pick<Db, 'insert'>,
    change: T,
    account: Account,
    others: Account[],
    on: boolean,
  ): T {
    if (!on) return change;
    const at = this.now().toISOString();
    for (const o of others) {
      const [x, y] = [accountKey(account), accountKey(o)].sort() as [string, string];
      tx.insert(viewerApart).values({ a: x, b: y, at, changeId: change.id }).onConflictDoNothing().run();
    }
    return change;
  }

  /** A Seerr user joins a person. A user is linked to at most one person. */
  async linkSeerr(viewerId: number, instanceId: string, externalId: number, actor: string | null) {
    const user = (await this.seerrUsers().catch(() => [])).find(
      (s) => s.instanceId === instanceId && s.id === externalId,
    );
    if (!user) throw new HttpError(404, 'notFound');
    return this.db.transaction((tx) => {
      const v = tx.select().from(viewers).where(eq(viewers.id, viewerId)).get();
      if (!v) throw new HttpError(404, 'notFound');
      const taken = tx
        .select()
        .from(viewerAccounts)
        .where(
          and(
            eq(viewerAccounts.kind, 'seerr'),
            eq(viewerAccounts.instanceId, instanceId),
            eq(viewerAccounts.account, String(externalId)),
          ),
        )
        .get();
      if (taken) throw new HttpError(409, 'taken');
      const mine = tx.select().from(viewerAccounts).where(eq(viewerAccounts.viewerId, viewerId)).all();
      // A person has one Seerr user per Seerr.
      if (sharedServer(mine, [{ kind: 'seerr', instanceId }])) throw new HttpError(409, 'sameServer');
      const row = tx
        .insert(viewerAccounts)
        .values({
          viewerId,
          kind: 'seerr',
          instanceId,
          account: String(externalId),
          label: user.name,
          createdAt: this.now().toISOString(),
        })
        .returning({ id: viewerAccounts.id })
        .get();
      return this.log(tx, 'linkSeerr', actor, {
        names: [v.name, user.name],
        viewers: [viewerId],
        account: row.id,
        to: viewerId,
      });
    });
  }

  rename(id: number, raw: string, actor: string | null) {
    const name = cleanName(raw).slice(0, 80).trim();
    if (!name) throw new HttpError(400, 'invalidInput');
    return this.db.transaction((tx) => {
      const v = tx.select().from(viewers).where(eq(viewers.id, id)).get();
      if (!v) throw new HttpError(404, 'notFound');
      if (v.name === name) return null;
      tx.update(viewers).set({ name }).where(eq(viewers.id, id)).run();
      return this.log(tx, 'rename', actor, {
        names: [v.name, name],
        viewers: [id],
        viewer: id,
        from: v.name,
        to: name,
      });
    });
  }

  /**
   * "Not the same person": these pairs of accounts are not suggested again. A pair has to be
   * two accounts that exist, of two people, and the names come from here, not from the client.
   */
  async apart(pairs: Array<[string, string]>, actor: string | null) {
    const known = new Map<string, { person: string; name: string }>();
    const names = new Map(
      this.db
        .select()
        .from(viewers)
        .all()
        .map((v) => [v.id, v.name]),
    );
    for (const a of this.accountViews())
      known.set(accountKey(a.view), { person: String(a.viewerId), name: names.get(a.viewerId) ?? '' });
    if (pairs.some((p) => p.some((k) => k.startsWith('seerr:') && !known.has(k)))) {
      for (const u of await this.seerrUsers().catch(() => [] as SeerrUser[])) {
        const key = accountKey({ kind: 'seerr', instanceId: u.instanceId, account: String(u.id) });
        if (!known.has(key)) known.set(key, { person: `seerr:${u.instanceId}:${u.id}`, name: u.name });
      }
    }
    for (const [x, y] of pairs) {
      const [l, r] = [known.get(x), known.get(y)];
      if (!l || !r || l.person === r.person) throw new HttpError(400, 'invalidInput');
    }
    const [first] = pairs;
    const shown = [known.get(first![0])!.name, known.get(first![1])!.name];
    const involved = [
      ...new Set(pairs.flatMap((p) => p.map((k) => Number(known.get(k)!.person)).filter(Number.isInteger))),
    ];
    return this.db.transaction((tx) => {
      const change = this.log(tx, 'apart', actor, { names: shown, viewers: involved });
      const at = this.now().toISOString();
      for (const [x, y] of pairs) {
        const [a, b] = x < y ? [x, y] : [y, x];
        tx.insert(viewerApart).values({ a, b, at, changeId: change.id }).onConflictDoNothing().run();
      }
      return change;
    });
  }

  /**
   * Forgets a person: the person, their accounts, the pairs said to be apart that name them and
   * the log entries about them. This cannot be undone. Plays stay in the history; if the
   * account plays again it comes back as a new person.
   */
  forget(id: number): void {
    this.db.transaction((tx) => {
      if (!tx.select().from(viewers).where(eq(viewers.id, id)).get()) throw new HttpError(404, 'notFound');
      const keys = tx
        .select()
        .from(viewerAccounts)
        .where(eq(viewerAccounts.viewerId, id))
        .all()
        .map(accountKey);
      if (keys.length)
        tx.delete(viewerApart)
          .where(or(inArray(viewerApart.a, keys), inArray(viewerApart.b, keys)))
          .run();
      tx.run(sql`delete from viewer_changes where exists
        (select 1 from json_each(viewer_changes.data, '$.viewers') where value = ${id})`);
      tx.delete(viewerAccounts).where(eq(viewerAccounts.viewerId, id)).run();
      tx.delete(viewers).where(eq(viewers.id, id)).run();
    });
  }

  /** Takes a change back, if what it left behind is still as it left it. */
  undo(changeId: number) {
    this.db.transaction((tx) => {
      const c = tx.select().from(viewerChanges).where(eq(viewerChanges.id, changeId)).get();
      if (!c) throw new HttpError(404, 'notFound');
      if (c.undoneAt) throw new HttpError(409, 'alreadyUndone');
      // The shape depends on the kind of change; each branch below reads only its own fields.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = c.data as Record<string, any>;
      const conflict = () => new HttpError(409, 'changedSince');
      const acc = (id: number) => tx.select().from(viewerAccounts).where(eq(viewerAccounts.id, id)).get();
      const viewer = (id: number) => tx.select().from(viewers).where(eq(viewers.id, id)).get();
      if (c.kind === 'merge') {
        const ids = d.accounts as number[];
        if (!viewer(d.into) || viewer(d.from)) throw conflict();
        if (ids.some((id) => acc(id)?.viewerId !== d.into)) throw conflict();
        tx.insert(viewers).values({ id: d.from, name: d.fromName, createdAt: d.fromCreatedAt }).run();
        if (ids.length)
          tx.update(viewerAccounts).set({ viewerId: d.from }).where(inArray(viewerAccounts.id, ids)).run();
      } else if (c.kind === 'unlink' && d.seerr) {
        const row = d.seerr as Account;
        const again = tx
          .select()
          .from(viewerAccounts)
          .where(
            and(
              eq(viewerAccounts.kind, 'seerr'),
              eq(viewerAccounts.instanceId, row.instanceId),
              eq(viewerAccounts.account, row.account),
            ),
          )
          .get();
        const home = tx.select().from(viewerAccounts).where(eq(viewerAccounts.viewerId, d.from)).all();
        if (again || !viewer(d.from) || sharedServer(home, [row])) throw conflict();
        tx.insert(viewerAccounts)
          .values({ ...row, id: undefined })
          .run();
      } else if (c.kind === 'unlink') {
        const here = acc(d.account);
        const alone =
          tx
            .select({ n: sql<number>`count(*)` })
            .from(viewerAccounts)
            .where(eq(viewerAccounts.viewerId, d.to))
            .get()!.n === 1;
        // Renamed since, or the old person has an account on that server now: not what undo left behind.
        const home = viewer(d.from)
          ? tx.select().from(viewerAccounts).where(eq(viewerAccounts.viewerId, d.from)).all()
          : [];
        if (
          !here ||
          here.viewerId !== d.to ||
          !alone ||
          !viewer(d.from) ||
          viewer(d.to)?.name !== d.toName ||
          sharedServer(home, [here])
        )
          throw conflict();
        tx.update(viewerAccounts).set({ viewerId: d.from }).where(eq(viewerAccounts.id, d.account)).run();
        tx.delete(viewers).where(eq(viewers.id, d.to)).run();
      } else if (c.kind === 'linkSeerr') {
        if (acc(d.account)?.viewerId !== d.to) throw conflict();
        tx.delete(viewerAccounts).where(eq(viewerAccounts.id, d.account)).run();
      } else if (c.kind === 'rename') {
        if (viewer(d.viewer)?.name !== d.to) throw conflict();
        tx.update(viewers).set({ name: d.from }).where(eq(viewers.id, d.viewer)).run();
      }
      // Pairs this change said are apart (a plain "not the same person", or a take-out that asked for it).
      tx.delete(viewerApart).where(eq(viewerApart.changeId, c.id)).run();
      tx.update(viewerChanges)
        .set({ undoneAt: this.now().toISOString() })
        .where(eq(viewerChanges.id, c.id))
        .run();
    });
  }

  // ---------------------------------------------------------------- helpers

  private log(
    tx: Pick<Db, 'insert'>,
    kind: Change['kind'],
    actor: string | null,
    data: Record<string, unknown>,
  ) {
    return tx
      .insert(viewerChanges)
      .values({ at: this.now().toISOString(), kind, actor, data })
      .returning({ id: viewerChanges.id, at: viewerChanges.at, kind: viewerChanges.kind })
      .get();
  }

  private nameOf(instanceId: string): string | null {
    return this.runtime.snapshots().find((s) => s.row.id === instanceId)?.row.name ?? null;
  }

  private accountViews(): Array<{ viewerId: number; email: string | null; view: AccountView }> {
    const names = new Map(this.runtime.snapshots().map((s) => [s.row.id, s.row.name]));
    // The newest play per account: an index seek on (user, started_at) each, so a few dozen accounts cost nothing.
    const rows = this.db.all(sql`
      select a.id as id, a.viewer_id as viewerId, a.kind as kind, a.instance_id as instanceId, a.account as account,
        a.label as label, a.email as email,
        case when a.kind = 'media'
          then (select max(h.started_at) from stream_history h where h.user = a.account and h.instance_id = a.instance_id)
        end as lastPlayAt
      from viewer_accounts a
    `) as Array<AccountView & { viewerId: number; email: string | null }>;
    return rows.map(({ viewerId, email, ...view }) => ({
      viewerId,
      email,
      view: { ...view, instanceName: names.get(view.instanceId) ?? null },
    }));
  }
}

const stripPerson = ({ person: _p, ...r }: AccountView & { person: string }) => r;

function labelOf(ref: (AccountView & { person: string }) | undefined) {
  return ref ? { name: ref.label ?? ref.account, kind: ref.kind, instanceName: ref.instanceName } : null;
}
