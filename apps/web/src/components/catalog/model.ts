// What the catalog page reads from the server, and the few helpers its parts share.
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

export interface Bucket {
  titles: number;
  bytes: number;
  /** Titles in it whose size the server did not report, so `bytes` is a floor. */
  unsized: number;
}

/** Where a title stands for a period; one title counts once, and `also` is what its other copies take. */
export type StaleBucket = Bucket & { also: number };

export type StaleKey = 'recent' | 'tooNew' | 'sure' | 'likely' | 'unknown';
export const STALE_PERIODS = [90, 180, 365] as const;
export type Period = (typeof STALE_PERIODS)[number];
/** Children's and seasonal titles may sit a year unplayed and still be wanted: the longest period is where the page starts. */
export const DEFAULT_PERIOD: Period = 365;

/** How the latest count of a server's titles ended; anything but ok means the titles are as of an earlier one. */
export type CountState = 'ok' | 'partial' | 'short' | 'failed';

export interface ServerOverview {
  instanceId: string;
  name: string;
  adapter: string;
  adapterName: string;
  titles: number;
  bytes: number;
  fields: { size: number; year: number; ids: number; added: number; resolution: number } | null;
  unmatchable: number;
  observedSince: string | null;
  observedDays: number | null;
  plays: number;
  matchRate: number | null;
  countState: CountState;
  countedAt: string | null;
}

/** A class of duplicate groups: `bytes` is what the extra copies in one library of one server free. */
export type DupBucket = Bucket & { groups: number; elsewhere: number; multi: number };

/** One part of a cut: a picture quality, a codec, a decade, a kind or a genre. */
export type Slice = { key: string } & Bucket;
export type CompositionBy = 'resolution' | 'codec' | 'decade' | 'kind' | 'genre';
export const COMPOSITION_BY: CompositionBy[] = ['resolution', 'codec', 'decade', 'kind', 'genre'];
export type Composition = Record<CompositionBy, Slice[]>;

export interface Overview {
  at: string | null;
  /** The numbers the verdicts rest on. */
  rules: { minMatchRate: number; sureMatchRate: number; glanceMinutes: number; finishedPercent: number };
  /** The first count of a server has not ended. */
  building: boolean;
  /** A count is running now. */
  counting: boolean;
  servers: ServerOverview[];
  titles: number;
  bytes: number;
  /** What the servers hold cut five ways, for all servers (`all`) and for each one. */
  composition: Record<string, Composition>;
  stale: Record<string, Record<StaleKey, StaleBucket>>;
  duplicates: { byId: DupBucket; byName: DupBucket; versions: DupBucket; sameServer: number } | null;
  unfinished: { titles: number; severalViewers: number; quitPlays: number } | null;
  facets: { libraries: string[]; resolutions: string[]; codecs: string[]; genres: string[] };
}

/**
 * Everything the servers hold, counted once: what the bar of a period adds up to. A title on two servers is
 * one title here; the bytes of its other copies are `also`, kept apart because they are freed only if they
 * are files of their own.
 */
export function onceOf(
  o: Overview,
  days: number,
): { titles: number; bytes: number; unsized: number; also: number } {
  const b = o.stale[String(days)];
  if (!b) return { titles: o.titles, bytes: o.bytes, unsized: 0, also: 0 };
  const parts = Object.values(b);
  const sum = (f: (x: StaleBucket) => number) => parts.reduce((n, x) => n + f(x), 0);
  return {
    titles: sum((x) => x.titles),
    bytes: sum((x) => x.bytes),
    unsized: sum((x) => x.unsized),
    also: sum((x) => x.also),
  };
}

export interface TitleRow {
  id: number;
  instanceId: string;
  serverName: string;
  kind: 'movie' | 'show';
  title: string;
  year: number | null;
  library: string | null;
  seasons: number | null;
  episodes: number | null;
  files: number;
  sizeBytes: number | null;
  extraBytes: number | null;
  /** Some files had no size: `sizeBytes` is a floor. */
  sizePartial: boolean;
  resolution: string | null;
  videoCodec: string | null;
  genres: string[];
  addedAt: string | null;
  lastPlayedAt: string | null;
  plays: number;
  viewers: number;
  groupKey: string | null;
  /** Two titles share this name on its server, so its plays cannot be told apart. */
  ambiguous: boolean;
  arrScore: number | null;
  /** Other servers that hold the same title. */
  alsoOn: string[];
  /** What the other copies take. */
  alsoBytes: number;
  /** A later play of the same title on another server. */
  playedElsewhere: { at: string; server: string } | null;
}

export type StaleTitle = TitleRow & { idleSure: boolean };
export type UnfinishedTitle = TitleRow & { quitViewers: number; quitPlays: number; quitAt: number | null };

export interface StalePage {
  days: number;
  notes: Array<{
    instanceId: string;
    name: string;
    reason: 'coverage' | 'noPlays' | 'unmatched';
    observedDays: number | null;
    plays: number;
    matchRate: number | null;
  }>;
  total: number;
  /** What the list is made of, for the servers it speaks for: the sure part and the less sure part, apart. */
  sure: Bucket;
  likely: Bucket;
  titles: StaleTitle[];
}

/** The titles Wardarr is sure were not played, by the disk their library is on, and the days that clearing them buys. */
export interface Runway {
  days: number;
  total: Bucket;
  disks: Array<
    Bucket & {
      key: string;
      label: string;
      status: 'collecting' | 'stable' | 'filling' | 'full';
      bytesPerDay: number | null;
      daysLeft: number | null;
      days: number | null;
    }
  >;
  unknown: Bucket;
}

export interface DuplicateGroup {
  key: string;
  kind: 'movie' | 'show';
  title: string;
  year: number | null;
  copies: Array<TitleRow & { keep: boolean; role: 'keep' | 'extra' | 'elsewhere' }>;
  copyCount: number;
  servers: number;
  /** What the extra copies in the keeper's library free. */
  redundantBytes: number;
  /** What the best copies of other libraries or servers take: a saving only if they are separate files. */
  elsewhereBytes: number;
  exact: boolean;
  basis: 'id' | 'name' | 'versions';
}

export type Played = 'never' | 'recent' | 'stale' | 'unfinished' | 'duplicate';
export type SortBy = 'title' | 'size' | 'added' | 'played' | 'year' | 'quit';
export type Added = '30' | '90' | '365' | 'older';
/** The three pages of the catalog: what could be freed, where the space goes, the list of everything. */
export type View = 'free' | 'space' | 'list';
export type Layout = 'list' | 'poster';

/** The list's filters; they live in the address, so a link or a reload keeps them. */
export interface Filters {
  q?: string;
  server?: string;
  kind?: 'movie' | 'show';
  library?: string;
  resolution?: string;
  codec?: string;
  genre?: string;
  added?: Added;
  yearFrom?: number;
  yearTo?: number;
  /** Smallest size in GB. */
  minGb?: number;
  played?: Played;
  sort?: SortBy;
  dir?: 'asc' | 'desc';
}

/** Numbers and shares the way the page language writes them. */
export function useFormat() {
  const { t, i18n } = useTranslation();
  return useMemo(() => {
    const nf = new Intl.NumberFormat(i18n.language);
    const pf = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 });
    return {
      num: (n: number) => nf.format(Math.round(n)),
      /** A share as a percentage; a part that is there but under one percent says so instead of "0%". */
      pct: (share: number) => (share > 0 && share < 0.01 ? t('catalog.space.under') : pf.format(share)),
    };
  }, [t, i18n.language]);
}

/** Names in a sentence: "Alpha, Beta and Gamma" (und, in German). */
export function useList() {
  const { i18n } = useTranslation();
  return useMemo(() => {
    const lf = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
    return (items: string[]) => lf.format(items);
  }, [i18n.language]);
}

/** Moves to a part of the page (the list by default), and puts the keyboard focus on its heading. */
export function jumpToList(calm: boolean, id = 'catalog-list'): void {
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  });
}

/**
 * "Show more" for a list: when the next page arrives, the keyboard focus moves to its first
 * row (the rows are the children of `list`), so the button that went away does not take it along.
 */
export function useShowMore(count: number, more: () => unknown) {
  const list = useRef<HTMLUListElement>(null);
  const from = useRef<number | null>(null);
  useEffect(() => {
    if (from.current === null || count <= from.current) return;
    (list.current?.children[from.current] as HTMLElement | undefined)?.focus();
    from.current = null;
  }, [count]);
  const loadMore = () => {
    from.current = count;
    void more();
  };
  return [list, loadMore] as const;
}
