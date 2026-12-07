// Identities: which accounts on which servers are probably one person. This
// module only suggests. It never decides: a suggestion carries the evidence
// that led to it, a tier, and the evidence that was left out and why, and a
// person has to accept it. Pure functions, no database.
import { isLocalAddress, normalizeAddress } from '../playback/index.js';

/** An account a suggestion can be about: a login on a media server, or a Seerr user. */
export interface Candidate {
  /** `kind:instanceId:account`, unique and stable. */
  key: string;
  kind: 'media' | 'seerr';
  instanceId: string;
  /** The name as the server shows it (the Seerr user's display name for Seerr). */
  account: string;
  /** The person this account belongs to now; accounts of one person are never paired. */
  person: string;
  /** Known only where an adapter reports it. */
  email?: string | null;
  /** Seerr only: the names its user is known by on the media servers. */
  aliases?: string[];
}

export interface Facts {
  /** Players an account was seen on: the server's own id (`id:…`) counts, a name does not. */
  devices: Array<{ account: string; device: string }>;
  /** Addresses an account played from, as stored. */
  addresses: Array<{ account: string; address: string }>;
  /** Pairs a person said are not the same, as `pairKey(a, b)`. */
  apart: ReadonlySet<string>;
}

export type EvidenceKind = 'email' | 'seerr' | 'name' | 'device' | 'address';
export type Ignored =
  | 'sameServer'
  | 'sharedDevice'
  | 'sharedAddress'
  | 'addressKept'
  | 'tooShort'
  | 'generic'
  | 'ambiguous'
  | 'counted';

export interface Evidence {
  kind: EvidenceKind;
  /** Points this adds; 0 for a finding that was seen and left out (see `ignored`). */
  weight: number;
  a: string;
  b: string;
  /** What matched (the email, the Seerr name), when it says something the accounts do not. */
  detail?: string;
  ignored?: Ignored;
  /** Normalized names this rests on, so one name is not counted twice (a name, an email that is a name, a Seerr alias). */
  basis?: string[];
  /** An email that is only an account name: the same fact as the name, not a second one. */
  fromName?: boolean;
}

export type Tier = 'strong' | 'likely' | 'possible';

export interface Suggestion {
  key: string;
  tier: Tier;
  /** 0 to 100. The tier is the answer; the number only orders the list. */
  score: number;
  left: string;
  right: string;
  /** The account pairs the evidence is about; "not the same person" is stored for these. */
  pairs: Array<[string, string]>;
  evidence: Evidence[];
}

/** Points per kind of evidence. A name alone is never more than a possibility. */
export const WEIGHTS: Record<EvidenceKind, number> = {
  email: 60,
  seerr: 55,
  name: 30,
  device: 25,
  address: 15,
};
export const TIERS: Array<[Tier, number]> = [
  ['strong', 85],
  ['likely', 55],
  ['possible', 25],
];
/** A device or an address used by more people than this is a crowd, not a clue. */
const CROWD = 2;
/** Most accounts behind one value that are still compared; more is a crowd as well. */
const MAX_GROUP = 8;

const GENERIC = new Set([
  'admin',
  'administrator',
  'user',
  'guest',
  'test',
  'demo',
  'family',
  'kids',
  'kid',
  'owner',
  'home',
  'default',
  'root',
  'tv',
  'plex',
  'jellyfin',
  'emby',
  'media',
  'server',
  'livingroom',
  'bedroom',
]);

/** Letters and digits only, no case, no accents, no spaces or punctuation: "José_M." and "jose m" are one name. */
export function normalizeName(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLocaleLowerCase('und')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Why a normalized name says nothing about who someone is: one letter, or "admin". */
export function nameSaysNothing(normalized: string): Ignored | null {
  if ([...normalized].length < (WIDE.test(normalized) ? 2 : 3)) return 'tooShort';
  if (GENERIC.has(normalized) || /^\d{1,4}$/.test(normalized)) return 'generic';
  return null;
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = raw?.normalize('NFKC').trim().toLowerCase();
  if (!v || v.length > 254 || /\s/.test(v)) return null;
  // Checked by position, not by a pattern that backtracks on dots: linear time on any input.
  const at = v.indexOf('@');
  if (at < 1 || at !== v.lastIndexOf('@')) return null;
  const dot = v.lastIndexOf('.');
  return dot > at + 1 && dot < v.length - 1 ? v : null;
}

/** What an account is on: a media server or a Seerr, per connection. One person has one account per server. */
export const serverOf = (c: { kind: string; instanceId: string }) => `${c.kind}:${c.instanceId}`;

/** True when two sets of accounts have one on the same server: such people cannot be one person. */
export function sharedServer(
  a: Iterable<{ kind: string; instanceId: string }>,
  b: Iterable<{ kind: string; instanceId: string }>,
): boolean {
  const seen = new Set([...a].map(serverOf));
  for (const c of b) if (seen.has(serverOf(c))) return true;
  return false;
}

export const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * Addresses everyone at a place shares: a home network, or the carrier-grade block.
 * Only an address kept in full can be told apart; a fingerprint or a shortened one cannot.
 */
function sharedByNature(address: string): boolean {
  const ip = normalizeAddress(address);
  if (!ip) return false;
  if (isLocalAddress(ip)) return true;
  if (ip.includes(':')) return false;
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 100 && b >= 64 && b <= 127;
}

export function tierOf(score: number): Tier | null {
  return TIERS.find(([, min]) => score >= min)?.[0] ?? null;
}

interface Pair {
  evidence: Evidence[];
  a: Candidate;
  b: Candidate;
}

/** Evidence that rests on the same fact counts once: a name, an email that is a name, a Seerr alias of that name. */
type Family = 'name' | 'email' | 'seerr' | 'device' | 'address';

/**
 * Suggestions for accounts that may be one person, strongest first. Accounts
 * are grouped by what they share (a name, a device, an address, a Seerr user),
 * so the work follows what matches, not the square of the number of accounts.
 */
export function suggest(candidates: readonly Candidate[], facts: Facts): Suggestion[] {
  const byKey = new Map(candidates.map((c) => [c.key, c]));
  // Names are normalized once; every lookup below is a Map hit.
  const norm = new Map(candidates.map((c) => [c.key, normalizeName(c.account)]));
  const mediaByName = new Map<string, Candidate[]>();
  for (const c of candidates)
    if (c.kind === 'media') {
      const n = norm.get(c.key)!;
      (mediaByName.get(n) ?? mediaByName.set(n, []).get(n)!).push(c);
    }
  const pairs = new Map<string, Pair>();
  const add = (x: Candidate, y: Candidate, e: Omit<Evidence, 'a' | 'b'>) => {
    if (x.key === y.key || x.person === y.person) return;
    const [a, b] = x.key < y.key ? [x, y] : [y, x];
    const k = pairKey(a.key, b.key);
    if (facts.apart.has(k)) return;
    const pair = pairs.get(k) ?? { a, b, evidence: [] };
    pairs.set(k, pair);
    pair.evidence.push({ ...e, a: a.key, b: b.key });
  };
  const each = (group: readonly Candidate[], fn: (x: Candidate, y: Candidate) => void) => {
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) fn(group[i]!, group[j]!);
  };
  const bucket = (items: Array<[string, Candidate]>) => {
    const m = new Map<string, Map<string, Candidate>>();
    for (const [k, c] of items) (m.get(k) ?? m.set(k, new Map()).get(k)!).set(c.key, c);
    return [...m.entries()].map(([k, v]) => [k, [...v.values()]] as const);
  };
  const sameServer = (x: Candidate, y: Candidate) => serverOf(x) === serverOf(y);
  const media = (key: string) => {
    const c = byKey.get(key);
    return c && c.kind === 'media' ? c : null;
  };

  // Email: one an adapter reports, or an account name that is an address (then it is the name again).
  const emailOf = (c: Candidate) => {
    const reported = normalizeEmail(c.email);
    if (reported) return { email: reported, fromName: false };
    const named = c.kind === 'media' ? normalizeEmail(c.account) : null;
    return named ? { email: named, fromName: true } : null;
  };
  for (const [email, group] of bucket(
    candidates.flatMap((c): Array<[string, Candidate]> => {
      const e = emailOf(c);
      return e ? [[e.email, c]] : [];
    }),
  )) {
    if (group.length > MAX_GROUP) continue;
    each(group, (x, y) => {
      // Two account names that happen to be an address are the same fact as the name: no more than a name is worth.
      const fromName = emailOf(x)!.fromName && emailOf(y)!.fromName;
      add(x, y, {
        kind: 'email',
        weight: fromName ? WEIGHTS.name : WEIGHTS.email,
        detail: email,
        fromName,
        basis: [norm.get(x.key)!, norm.get(y.key)!],
      });
    });
  }

  // The same name on two servers. One-letter names and "admin" say nothing, and two
  // accounts on one server with the same name are two people the server told apart.
  for (const [name, group] of mediaByName) {
    if (group.length > MAX_GROUP) continue;
    const skip = nameSaysNothing(name);
    each(group, (x, y) => {
      const ignored = skip ?? (sameServer(x, y) ? ('sameServer' as const) : undefined);
      add(x, y, { kind: 'name', weight: ignored ? 0 : WEIGHTS.name, ignored, basis: [name] });
    });
  }

  // Seerr lists the names one of its users has on the media servers.
  for (const s of candidates) {
    if (s.kind !== 'seerr') continue;
    const named: Candidate[][] = [];
    const used: string[] = [];
    for (const alias of new Set((s.aliases ?? []).map(normalizeName))) {
      if (!alias || nameSaysNothing(alias)) continue;
      const group = mediaByName.get(alias);
      if (!group || group.length > MAX_GROUP) continue;
      // A name on several servers does not say which of them is the Seerr user's.
      const ambiguous = group.length > 1;
      for (const c of group)
        add(s, c, {
          kind: 'seerr',
          weight: ambiguous ? 0 : WEIGHTS.seerr,
          detail: alias,
          ignored: ambiguous ? 'ambiguous' : undefined,
          basis: [alias],
        });
      if (!ambiguous) {
        named.push(group);
        used.push(alias);
      }
    }
    // Two accounts under two names of the same Seerr user: Seerr is what links them.
    for (let i = 0; i < named.length; i++)
      for (let j = i + 1; j < named.length; j++)
        for (const x of named[i]!)
          for (const y of named[j]!)
            add(x, y, {
              kind: 'seerr',
              weight: WEIGHTS.seerr,
              detail: s.account,
              basis: [used[i]!, used[j]!],
            });
  }

  // A device or an address is a clue only when exactly these two people share it, on two servers.
  // `skip` leaves a value out altogether; `kept` lists it without weight, with its reason.
  const clue = (
    kind: 'device' | 'address',
    rows: Array<[string, string]>,
    skip: (value: string) => boolean,
    crowd: Ignored,
    kept?: (value: string) => boolean,
  ) => {
    for (const [value, group] of bucket(
      rows.flatMap(([account, value]): Array<[string, Candidate]> => {
        const c = media(account);
        return c && value && !skip(value) ? [[value, c]] : [];
      }),
    )) {
      if (group.length < 2 || group.length > MAX_GROUP) continue;
      const people = new Set(group.map((g) => g.person));
      const fuzzy = kept?.(value);
      each(group, (x, y) => {
        const ignored = fuzzy
          ? ('addressKept' as const)
          : people.size > CROWD
            ? crowd
            : sameServer(x, y)
              ? ('sameServer' as const)
              : undefined;
        add(x, y, { kind, weight: ignored ? 0 : WEIGHTS[kind], ignored });
      });
    }
  };
  clue(
    'device',
    facts.devices.map((d) => [d.account, d.device]),
    (v) => !v.startsWith('id:'),
    'sharedDevice',
  );
  clue(
    'address',
    facts.addresses.map((d) => [d.account, d.address]),
    sharedByNature,
    'sharedAddress',
    // A fingerprint or a shortened address cannot tell a home network from a person.
    (v) => !normalizeAddress(v),
  );

  // The servers each person has an account on: two people with one on the same server are not one person.
  const servers = new Map<string, Set<string>>();
  for (const c of candidates)
    (servers.get(c.person) ?? servers.set(c.person, new Set()).get(c.person)!).add(serverOf(c));
  const overlap = (l: string, r: string) => {
    const [x, y] = [servers.get(l)!, servers.get(r)!];
    for (const v of x) if (y.has(v)) return true;
    return false;
  };

  // Fold the account pairs into the two people they are about.
  const grouped = new Map<
    string,
    { left: string; right: string; pairs: Array<[string, string]>; evidence: Evidence[] }
  >();
  for (const { a, b, evidence } of pairs.values()) {
    if (!evidence.some((e) => e.weight > 0)) continue;
    const [left, right] = a.person < b.person ? [a.person, b.person] : [b.person, a.person];
    if (overlap(left, right)) continue;
    const key = `${left}~${right}`;
    const g = grouped.get(key) ?? { left, right, pairs: [], evidence: [] };
    grouped.set(key, g);
    g.pairs.push([a.key, b.key]);
    g.evidence.push(...evidence);
  }
  const out: Suggestion[] = [];
  for (const [key, g] of grouped) {
    const score = settle(g.evidence);
    const tier = tierOf(score);
    if (!tier) continue;
    g.evidence.sort((p, q) => q.weight - p.weight);
    out.push({
      key,
      tier,
      score,
      left: g.left,
      right: g.right,
      pairs: g.pairs,
      evidence: g.evidence.map(({ basis: _basis, fromName: _fromName, ...e }) => e),
    });
  }
  return out.sort((p, q) => q.score - p.score || (p.key < q.key ? -1 : 1));
}

/**
 * The score of one suggestion. Evidence that rests on the same fact counts once, at its highest:
 * a name, an email that is only an account name, and a Seerr alias of the same name. Whatever is
 * left out of the count stays in the list at no weight, with the reason. Two independent kinds
 * are what it takes to reach "strong": no single kind adds up to 85.
 */
function settle(evidence: Evidence[]): number {
  const family = (e: Evidence): Family => (e.kind === 'email' && e.fromName ? 'name' : e.kind);
  const live = evidence.filter((e) => e.weight > 0);
  const names = new Set(live.filter((e) => family(e) === 'name').flatMap((e) => e.basis ?? []));
  // A Seerr link built on a name that is also matched on its own is that name, once.
  const famOf = (e: Evidence): Family =>
    family(e) === 'seerr' && (e.basis ?? []).some((n) => names.has(n)) ? 'name' : family(e);
  const top = new Map<Family, Evidence>();
  for (const e of live) {
    const f = famOf(e);
    const cur = top.get(f);
    if (!cur || e.weight > cur.weight) top.set(f, e);
  }
  for (const e of live) {
    const rep = top.get(famOf(e))!;
    // Same kind from another account pair is a repeat the list already shows once; a
    // different kind on the same fact is counted through the stronger one.
    if (rep !== e && rep.kind !== e.kind) {
      e.weight = 0;
      e.ignored = 'counted';
    }
  }
  return Math.min(
    100,
    [...top.values()].reduce((sum, e) => sum + e.weight, 0),
  );
}
