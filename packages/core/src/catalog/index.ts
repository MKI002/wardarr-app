// The catalog: what the media servers hold, matched across servers, and the
// pure judgements the three reports make (duplicates, stale, never finished).
// Everything here is plain data in, plain data out, so the odd cases are tested
// without a database.

export type CatalogKind = 'movie' | 'show';

/** One title as a media server holds it: a movie, or a series with all its episodes. */
export interface CatalogEntry {
  /** The server's own id of the title (Plex rating key, Jellyfin/Emby item id). */
  key: string;
  kind: CatalogKind;
  title: string;
  year?: number;
  imdb?: string;
  tmdb?: string;
  tvdb?: string;
  /** Name of the library it sits in. */
  library?: string;
  seasons?: number;
  episodes?: number;
  /** Movie versions, or episode files of a series. */
  files: number;
  /** Everything the title takes on disk; null when the server did not say. */
  sizeBytes: number | null;
  /** Of it, what lies outside the best version (a movie held in two qualities); null when not known. */
  extraBytes: number | null;
  /** True when some of its files had no size: `sizeBytes` is then what is known, a floor. */
  sizePartial?: boolean;
  resolution?: string;
  videoCodec?: string;
  /** When the server added it (ISO), if it says. */
  addedAt?: string;
  /** Genres the server lists for it, cleaned by `cleanGenres`; absent when it lists none. */
  genres?: string[];
}

/** How many genres of one title are kept: a list of twenty says nothing more than the first few. */
export const MAX_GENRES = 8;

/** A server's genre names as short plain labels: trimmed, no duplicates, no separator character, a few of them. */
export function cleanGenres(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Map<string, string>();
  for (const g of raw) {
    const name =
      typeof g === 'string'
        ? g
            .replace(/[|\p{Cc}]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 40)
        : '';
    // "Unknown" is what the catalog calls a title that has no genre, so a genre of that name would be mistaken for it.
    if (name && name.toLowerCase() !== 'unknown' && !seen.has(name.toLowerCase()))
      seen.set(name.toLowerCase(), name);
    if (seen.size >= MAX_GENRES) break;
  }
  return seen.size ? [...seen.values()] : undefined;
}

/** Genres as one searchable text, `|Drama|Horror|`: a genre is found whole and never as part of another. */
export const packGenres = (g: string[] | undefined): string | null => (g?.length ? `|${g.join('|')}|` : null);
export const unpackGenres = (s: string | null): string[] =>
  s ? s.split('|').filter((x) => x.length > 0) : [];

/** A play counts as finished from this share of the runtime (percent). */
export const FINISHED_PERCENT = 90;
/** Less than this much played is a glance, not a try. */
export const GLANCE_MS = 120_000;
/** Resolutions from best to worst; the keeper of a duplicate is the better one. */
export const RESOLUTION_RANK: Record<string, number> = { '4K': 4, '1080p': 3, '720p': 2, SD: 1 };
/** Reports offered for stale content, in days. */
export const STALE_DAYS = [90, 180, 365] as const;

// ------------------------------------------------------------------ matching

/**
 * A title reduced to what two servers agree on: no case, accents, punctuation,
 * a leading "the" or a trailing "(2004)". Empty when nothing is left, and an
 * empty name never matches anything.
 */
export function normalizeTitle(raw: string): string {
  let s = raw.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  s = s.replace(/&/g, ' and ').replace(/\(\s*(?:18|19|20)\d{2}\s*\)\s*$/, '');
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return s.replace(/^the (?=\S)/, '');
}

export const ID_FIELDS = ['tmdb', 'imdb', 'tvdb'] as const;
type IdField = (typeof ID_FIELDS)[number];

export interface Matchable {
  kind: CatalogKind;
  norm: string;
  year: number | null;
  tmdb: string | null;
  imdb: string | null;
  tvdb: string | null;
}

/** An id a server may report as "none": blank, 0, or noise. */
function cleanId(v: string | null | undefined): string | null {
  const s = v?.trim().toLowerCase();
  return s && s !== '0' && /^[a-z0-9-]{1,64}$/.test(s) ? s : null;
}

/**
 * The keys two titles share when they are the same one. Ids come first and are
 * scoped by kind (a movie and a series can carry the same number); the title
 * and year come last, and only together: a name alone never matches, so the
 * 1998 and the 2019 film of one name stay apart.
 */
export function matchKeys(m: Matchable): string[] {
  const keys: string[] = [];
  for (const f of ID_FIELDS) {
    const id = cleanId(m[f]);
    if (id) keys.push(`${m.kind}:${f}:${id}`);
  }
  if (m.norm && m.year && m.year > 1800) keys.push(`${m.kind}:t:${m.norm}:${m.year}`);
  return keys;
}

/** Whether the title can be matched at all: it has an id, or a name and a year. */
export const isMatchable = (m: Matchable): boolean => matchKeys(m).length > 0;

interface Cluster {
  kind: CatalogKind;
  ids: Partial<Record<IdField, string>>;
  title: string | null;
  count: number;
  /** The name-and-year key of a member that has no id: the group then rests on a name, not on an id. */
  loose?: string;
  /** Set when a later title showed that this group and another are one. */
  into?: Cluster;
}

const find = (c: Cluster): Cluster => (c.into ? find(c.into) : c);

/** Two titles with different ids of one sort are two titles, whatever else they share. */
function compatible(c: Cluster, ids: Partial<Record<IdField, string | null | undefined>>): boolean {
  return ID_FIELDS.every((f) => {
    const id = cleanId(ids[f]);
    return !id || !c.ids[f] || c.ids[f] === id;
  });
}

/**
 * Groups titles that are the same one across and within servers. Returns the
 * group key of every title that has at least one other title in its group.
 *
 * A title joins the groups it shares a key with, unless one of its ids
 * contradicts the group's (the same year and name but another TMDb id is a
 * different film). A title that has two ids can tie together two groups that
 * each knew only one of them. The input order decides ties, so callers pass a
 * stable order (by id).
 * ponytail: greedy, so a chain A-B-C where A and C contradict splits at C; exact clustering is not worth it for libraries.
 */
export function groupTitles<T extends Matchable>(items: Array<{ id: number } & T>): Map<number, string> {
  const byKey = new Map<string, Cluster[]>();
  const clusters = new Map<number, Cluster>();
  const register = (k: string, c: Cluster) => {
    const list = byKey.get(k) ?? [];
    if (!list.includes(c)) list.push(c);
    byKey.set(k, list);
  };
  for (const m of items) {
    const found: Cluster[] = [];
    for (const k of matchKeys(m))
      for (const c of byKey.get(k) ?? []) {
        const r = find(c);
        if (r.kind === m.kind && !found.includes(r) && compatible(r, m)) found.push(r);
      }
    const target = found[0] ?? { kind: m.kind, ids: {}, title: null, count: 0 };
    for (const other of found.slice(1)) {
      if (!compatible(target, other.ids)) continue;
      other.into = target;
      target.count += other.count;
      for (const f of ID_FIELDS) target.ids[f] ??= other.ids[f];
      target.title ??= other.title;
      target.loose ??= other.loose;
    }
    for (const f of ID_FIELDS) target.ids[f] ??= cleanId(m[f]) ?? undefined;
    if (!ID_FIELDS.some((f) => cleanId(m[f]))) target.loose ??= matchKeys(m)[0];
    target.count++;
    target.title ??= m.norm && m.year ? `${m.kind}:t:${m.norm}:${m.year}` : null;
    clusters.set(m.id, target);
    for (const k of matchKeys(m)) register(k, target);
    // Ids the group learned from this title lead to it as well.
    for (const f of ID_FIELDS) if (target.ids[f]) register(`${m.kind}:${f}:${target.ids[f]}`, target);
  }
  const out = new Map<number, string>();
  /** Which group holds each key: two groups that share their first id (and differ on the second) must not share a key. */
  const owner = new Map<string, Cluster>();
  const keyOf = new Map<Cluster, string>();
  for (const [id, first] of clusters) {
    const c = find(first);
    if (c.count < 2) continue;
    let key = keyOf.get(c);
    if (!key) {
      const f = ID_FIELDS.find((x) => c.ids[x]);
      key = c.loose ?? (f ? `${c.kind}:${f}:${c.ids[f]}` : (c.title ?? `${c.kind}:?${id}`));
      if (owner.has(key) && owner.get(key) !== c)
        key = `${key}+${ID_FIELDS.filter((x) => c.ids[x])
          .map((x) => `${x}:${c.ids[x]}`)
          .join('+')}`;
      owner.set(key, c);
      keyOf.set(c, key);
    }
    out.set(id, key);
  }
  return out;
}

export interface CopyFacts {
  id: number;
  kind: CatalogKind;
  resolution: string | null;
  sizeBytes: number | null;
  /** Bytes beyond the title's best version. */
  extraBytes: number | null;
  episodes: number | null;
  /** Some of its files had no size, so `sizeBytes` is a floor. */
  sizePartial?: boolean | number;
  /** When this copy was last played (ISO), if ever: the tie-break between copies that are otherwise alike. */
  lastPlayedAt?: string | null;
}

/** The copy to keep: for a series the most complete one, then the better picture, then the larger file, then the one that was played (the later play first). */
export function pickKeeper<T extends CopyFacts>(copies: T[]): T {
  const rank = (c: T) => RESOLUTION_RANK[c.resolution ?? ''] ?? 0;
  const best = (c: T) => (c.sizeBytes ?? 0) - (c.extraBytes ?? 0);
  return [...copies].sort(
    (a, b) =>
      (a.kind === 'show' ? (b.episodes ?? 0) - (a.episodes ?? 0) : 0) ||
      rank(b) - rank(a) ||
      best(b) - best(a) ||
      (b.lastPlayedAt ?? '').localeCompare(a.lastPlayedAt ?? '') ||
      a.id - b.id,
  )[0]!;
}

export type CopyRole = 'keep' | 'extra' | 'elsewhere';

export interface Savings {
  /**
   * What deleting the surplus copies in one place would free: a copy that has
   * a better one in its own place. Those are files of their own, whatever the
   * servers share.
   */
  freed: number;
  /** What the keeper's other versions take: a film held in two qualities. Often on purpose, so apart from `freed`. */
  versions: number;
  /**
   * What another place's best copy takes. It is only a saving if that place
   * keeps its own files: two servers that share a disk show one file twice.
   */
  elsewhere: number;
  /** False when a copy has no known size: both figures are then at least that much. */
  exact: boolean;
  /** What each copy is: the one to keep, a surplus copy, or another place's best copy. */
  roles: Map<number, CopyRole>;
}

/**
 * What a group of copies costs. A `place` is one library of one server. Only a
 * copy in the same place as a better one counts as "freed". The best copy of
 * another place is "elsewhere": two servers (or two libraries) may show the same
 * files, so it never joins the headline.
 */
export function groupSavings<T extends CopyFacts & { place: string }>(copies: T[], keeper: T): Savings {
  const perServer = new Map<string, T[]>();
  for (const c of copies) perServer.set(c.place, [...(perServer.get(c.place) ?? []), c]);
  const bestOf = new Map<string, number>();
  for (const [server, list] of perServer)
    bestOf.set(server, (server === keeper.place ? keeper : pickKeeper(list)).id);
  const out: Savings = { freed: 0, versions: 0, elsewhere: 0, exact: true, roles: new Map() };
  for (const c of copies) {
    const best = bestOf.get(c.place) === c.id;
    // A series whose episodes are not the keeper's cannot be told to be a copy of it: it may hold episodes the
    // keeper lacks, so deleting it is a thing to check, never a figure for the headline.
    const differs =
      c.kind === 'show' && keeper.episodes !== null && c.episodes !== null && c.episodes !== keeper.episodes;
    const role: CopyRole = c.id === keeper.id ? 'keep' : best || differs ? 'elsewhere' : 'extra';
    out.roles.set(c.id, role);
    if (c.sizeBytes === null) {
      out.exact = false;
      continue;
    }
    if (c.sizePartial) out.exact = false;
    if (role === 'keep') out.versions += c.extraBytes ?? 0;
    else if (role === 'extra') out.freed += c.sizeBytes;
    else out.elsewhere += c.sizeBytes;
  }
  return out;
}

// ----------------------------------------------------------------- stale

export interface ServerCoverage {
  /** Days Wardarr has been able to see plays on the server; null when it has not seen any. */
  observedDays: number | null;
  /** Plays Wardarr recorded on the server (movies and episodes). */
  plays: number;
  /** Share of those plays it could attach to a title in the library, 0 to 1; null without plays. */
  matchRate: number | null;
}

export type StaleVerdict = 'stale' | 'recent' | 'tooNew' | 'unknown';
export type StaleReason = 'coverage' | 'noPlays' | 'unmatched' | 'ambiguous';

/** Below this share of plays attached to a title, a "nobody watched it" is not worth saying. */
export const MIN_MATCH_RATE = 0.5;
/**
 * From this share on, the statement is made without reservation. One play in
 * twenty may be unmatched (often an oddly named title that is watched), no more.
 */
export const SURE_MATCH_RATE = 0.95;

/**
 * Whether a title has gone unplayed for `days` days, and how far to trust it.
 * Only a server Wardarr has watched for at least that long can say a title was
 * not played; anything else is "unknown", never a quiet zero.
 */
export function judgeStale(
  t: { lastPlayedAt: string | null; addedAt: string | null; ambiguous?: boolean },
  server: ServerCoverage,
  days: number,
  nowMs: number,
): { verdict: StaleVerdict; sure?: boolean; reason?: StaleReason } {
  const cutoff = new Date(nowMs - days * 86_400_000).toISOString();
  // A play inside the window is a fact, whatever else is unknown.
  if (t.lastPlayedAt && t.lastPlayedAt > cutoff) return { verdict: 'recent' };
  if (t.ambiguous) return { verdict: 'unknown', reason: 'ambiguous' };
  if (server.observedDays === null || server.observedDays < days)
    return { verdict: 'unknown', reason: 'coverage' };
  if (server.plays === 0) return { verdict: 'unknown', reason: 'noPlays' };
  if (server.matchRate === null || server.matchRate < MIN_MATCH_RATE)
    return { verdict: 'unknown', reason: 'unmatched' };
  if (t.addedAt && t.addedAt > cutoff) return { verdict: 'tooNew' };
  return { verdict: 'stale', sure: !!t.addedAt && server.matchRate >= SURE_MATCH_RATE };
}

/**
 * The moment a title has been idle since: its last play, its arrival or the
 * day Wardarr began watching, whichever is latest. Null when Wardarr cannot
 * say (it has not watched the server). A title is stale for N days when this
 * lies more than N days back, so one indexed column answers the question.
 */
export function idleSince(
  t: { lastPlayedAt: string | null; addedAt: string | null },
  observed: string | null,
): string | null {
  if (!observed) return null;
  return [t.lastPlayedAt, t.addedAt, observed]
    .filter((x): x is string => !!x)
    .sort()
    .at(-1)!;
}

/**
 * How far back Wardarr can vouch for a server's plays: since it first read the
 * server's libraries or its oldest play (not since it was added, which may have
 * been months before it was reachable), but not before the retention cut-off (older
 * plays are deleted, so their absence says nothing), unless older plays exist.
 */
export function observedSince(opts: {
  firstCountedAt: string | null;
  oldestPlay: string | null;
  keepDays: number;
  nowMs: number;
}): string | null {
  const first = [opts.firstCountedAt, opts.oldestPlay].filter((x): x is string => !!x).sort()[0] ?? null;
  if (!first) return null;
  if (opts.keepDays <= 0) return first;
  const cut = new Date(opts.nowMs - opts.keepDays * 86_400_000).toISOString();
  return opts.oldestPlay && opts.oldestPlay < cut ? first : first < cut ? cut : first;
}

export const daysSince = (iso: string | null, nowMs: number): number | null =>
  iso ? Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 86_400_000)) : null;

// -------------------------------------------------------------- unfinished

export type PlayOutcome = 'finished' | 'abandoned' | 'glance' | 'open' | 'unknown';

/**
 * What became of one play. Plays brought in from older history carry no
 * trustworthy position, a play that is still running has no end yet, and a
 * few seconds is a glance: none of them counts as a title left unfinished.
 */
export function classifyPlay(p: {
  progress: number;
  playedMs: number;
  ended: boolean;
  source: string;
}): PlayOutcome {
  if (p.source !== 'live') return 'unknown';
  if (!p.ended) return 'open';
  if (p.progress >= FINISHED_PERCENT) return 'finished';
  return p.playedMs >= GLANCE_MS ? 'abandoned' : 'glance';
}

// ------------------------------------------------------------------ runway

/** A folder as text that can be compared: forward slashes, no repeated or trailing slash. */
function folderText(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
}

/** Whether two folders are the same one or one lies inside the other, on whole path segments. */
function related(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * The one disk a library lives on, when Wardarr can say so: every folder of the library is the same
 * folder as, inside, or around a root folder that an *arr app reports for exactly one disk. Folders are
 * compared as text, so this only holds where the media server and the *arr app call the folder the same
 * thing; otherwise (other mounts, a folder on no known disk, folders on two disks) the answer is null,
 * never a guess.
 */
export function diskOfLibrary(
  folders: string[],
  disks: Array<{ key: string; roots: string[] }>,
): string | null {
  const mine = folders.map(folderText).filter((f) => f.length > 1);
  if (!mine.length) return null;
  const keys = new Set<string>();
  for (const f of mine) {
    const hit = disks.filter((d) => d.roots.map(folderText).some((r) => r.length > 1 && related(f, r)));
    if (hit.length !== 1) return null;
    keys.add(hit[0]!.key);
  }
  return keys.size === 1 ? [...keys][0]! : null;
}

/** The disk's growth is only believed from this many days of history: three daily points are a guess, not a rate. */
export const RUNWAY_MIN_BASIS_DAYS = 7;

/** What clearing `bytes` buys on a disk that fills at `bytesPerDay`, in whole days; null when the disk is not known to fill. */
export function daysBought(bytes: number, bytesPerDay: number | null): number | null {
  return bytesPerDay !== null && bytesPerDay > 0 && bytes > 0
    ? Math.max(1, Math.round(bytes / bytesPerDay))
    : null;
}
