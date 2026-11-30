// One order for the apps on every page that lists them: Sonarr, Radarr,
// Lidarr, Readarr, Whisparr, then the others. Instances of the same app keep
// the order they were added in.
const RANK = ['sonarr', 'radarr', 'lidarr', 'readarr', 'whisparr'];

const rank = (adapter: string | null | undefined) => {
  const at = RANK.indexOf((adapter ?? '').toLowerCase());
  return at === -1 ? RANK.length : at;
};

/** A copy of `items` in the app order; `adapter` reads each item's product. */
export function inAppOrder<T>(items: readonly T[], adapter: (item: T) => string | null | undefined): T[] {
  return items
    .map((item, i) => ({ item, i, r: rank(adapter(item)) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}
