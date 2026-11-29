// What happens after a bad download is removed: the next release is tried.
// Wardarr asks the indexers for the title's releases once (an interactive
// search), skips every release the app rejects (blocklisted ones included)
// and grabs the one the app prefers. When none is left, the title is marked
// as having no releases left to try. There is no limit on the number of tries;
// the strikes before each removal pace them.
import type { ReleaseCandidate, SearchTarget } from '../adapter/types.js';
import type { TitleAttempts } from './types.js';

export type NextReleaseOutcome =
  /** Grabbed the release the app prefers among those it would take. */
  | { kind: 'grab'; release: string; rejected: number }
  /** Left the choice to the app's own search (seasons, delay profiles, no lookup). */
  | { kind: 'search'; rejected: number }
  /** The indexers offer no release the app would take. */
  | { kind: 'none'; rejected: number };

export type ReleaseChoice =
  | { kind: 'grab'; release: ReleaseCandidate; rejected: number }
  | { kind: 'search'; rejected: number }
  | { kind: 'none'; rejected: number };

/** Picks the next release from an interactive search, in the app's own order. */
export function pickNextRelease(releases: readonly ReleaseCandidate[], target: SearchTarget): ReleaseChoice {
  const takeable = releases.filter((r) => r.approved && r.downloadAllowed);
  const rejected = releases.length - takeable.length;
  if (takeable.length > 0) {
    // A season search may grab several releases (packs and single episodes);
    // the app's own search picks them, and it skips blocklisted ones too.
    if (target.kind === 'season') return { kind: 'search', rejected };
    return { kind: 'grab', release: takeable[0]!, rejected };
  }
  // Held back only for now (delay profile, minimum age): the app's own search
  // keeps it as pending and grabs it later.
  if (releases.some((r) => r.temporarilyRejected)) return { kind: 'search', rejected };
  return { kind: 'none', rejected };
}

export interface NextReleaseOps {
  releases?: (target: SearchTarget) => Promise<ReleaseCandidate[]>;
  grab?: (release: ReleaseCandidate) => Promise<void>;
  search: (target: SearchTarget) => Promise<void>;
}

/** Looks up and grabs the next release. Falls back to the app's own search. */
export async function tryNextRelease(target: SearchTarget, ops: NextReleaseOps): Promise<NextReleaseOutcome> {
  const single = target.kind === 'season' || target.ids.length === 1;
  if (!ops.releases || !ops.grab || !single) {
    await ops.search(target);
    return { kind: 'search', rejected: 0 };
  }
  const choice = pickNextRelease(await ops.releases(target), target);
  if (choice.kind === 'grab') {
    await ops.grab(choice.release);
    return { kind: 'grab', release: choice.release.title, rejected: choice.rejected };
  }
  if (choice.kind === 'search') await ops.search(target);
  return choice;
}

export interface ReleaseResult {
  titleKey: string;
  outcome: NextReleaseOutcome;
}

/** Stores what the lookups found: titles without releases left, or tried again. */
export function applyReleaseResults(
  attempts: readonly TitleAttempts[],
  results: readonly ReleaseResult[],
  now: Date,
): TitleAttempts[] {
  const byKey = new Map(results.map((r) => [r.titleKey, r.outcome]));
  return attempts.map((a) => {
    const o = byKey.get(a.titleKey);
    if (!o) return a;
    return {
      ...a,
      noReleasesAt: o.kind === 'none' ? (a.noReleasesAt ?? now.toISOString()) : null,
      rejected: o.rejected,
    };
  });
}
