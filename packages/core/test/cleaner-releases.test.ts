// Trying the next release after a bad download. All titles are invented.
import { describe, expect, it, vi } from 'vitest';
import type { ReleaseCandidate, SearchTarget } from '../src/adapter/types.js';
import { applyReleaseResults, pickNextRelease, tryNextRelease } from '../src/cleaner/index.js';

const album: SearchTarget = { kind: 'albums', ids: [7] };
const season: SearchTarget = { kind: 'season', seriesId: 3, seasonNumber: 1, episodeIds: [1, 2] };

function rel(over: Partial<ReleaseCandidate> = {}): ReleaseCandidate {
  return {
    guid: 'g1',
    indexerId: 1,
    title: 'Example Artist - Example Album FLAC',
    indexer: 'Example Indexer',
    approved: true,
    temporarilyRejected: false,
    downloadAllowed: true,
    rejections: [],
    ...over,
  };
}
const blocked = (guid: string) =>
  rel({ guid, approved: false, rejections: ['Release is blocklisted'], title: `Blocked ${guid}` });

describe('picking the next release', () => {
  it('takes the first release the app would grab, in its own order', () => {
    const choice = pickNextRelease([blocked('a'), rel({ guid: 'b' }), rel({ guid: 'c' })], album);
    expect(choice).toMatchObject({ kind: 'grab', release: { guid: 'b' }, rejected: 1 });
  });

  it('finds nothing to try when every release is blocklisted or rejected', () => {
    expect(pickNextRelease([blocked('a'), blocked('b')], album)).toEqual({ kind: 'none', rejected: 2 });
    expect(pickNextRelease([], album)).toEqual({ kind: 'none', rejected: 0 });
  });

  it('leaves seasons and delayed releases to the app’s own search', () => {
    expect(pickNextRelease([rel()], season)).toEqual({ kind: 'search', rejected: 0 });
    const delayed = rel({ approved: false, temporarilyRejected: true, rejections: ['Delay profile'] });
    expect(pickNextRelease([blocked('a'), delayed], album)).toEqual({ kind: 'search', rejected: 2 });
  });

  it('skips releases the app does not allow to download', () => {
    expect(pickNextRelease([rel({ downloadAllowed: false })], album).kind).toBe('none');
  });
});

describe('trying the next release', () => {
  it('grabs the chosen release with one indexer search', async () => {
    const ops = {
      releases: vi.fn(async () => [blocked('a'), rel({ guid: 'b', title: 'Next' })]),
      grab: vi.fn(async () => {}),
      search: vi.fn(async () => {}),
    };
    expect(await tryNextRelease(album, ops)).toEqual({ kind: 'grab', release: 'Next', rejected: 1 });
    expect(ops.grab).toHaveBeenCalledWith(expect.objectContaining({ guid: 'b', indexerId: 1 }));
    expect(ops.search).not.toHaveBeenCalled();
  });

  it('grabs nothing and searches nothing when no release is left', async () => {
    const ops = { releases: vi.fn(async () => [blocked('a')]), grab: vi.fn(), search: vi.fn() };
    expect(await tryNextRelease(album, ops)).toEqual({ kind: 'none', rejected: 1 });
    expect(ops.grab).not.toHaveBeenCalled();
    expect(ops.search).not.toHaveBeenCalled();
  });

  it('falls back to the app’s search without a lookup or for several titles', async () => {
    const search = vi.fn(async () => {});
    expect(await tryNextRelease(album, { search })).toEqual({ kind: 'search', rejected: 0 });
    const releases = vi.fn();
    await tryNextRelease({ kind: 'movies', ids: [1, 2] }, { releases, grab: vi.fn(), search });
    expect(releases).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('a failed lookup throws, so the title is not marked as done', async () => {
    const ops = {
      releases: vi.fn(async () => Promise.reject(new Error('timeout'))),
      grab: vi.fn(),
      search: vi.fn(),
    };
    await expect(tryNextRelease(album, ops)).rejects.toThrow('timeout');
  });
});

describe('storing the lookup results', () => {
  const now = new Date('2026-03-01T12:00:00Z');
  const base = { titleKey: 'album:7', title: 'Example', attempts: 2, lastAttemptAt: null };

  it('marks a title without releases and keeps the first time', () => {
    const [a] = applyReleaseResults(
      [base],
      [{ titleKey: 'album:7', outcome: { kind: 'none', rejected: 4 } }],
      now,
    );
    expect(a).toMatchObject({ noReleasesAt: now.toISOString(), rejected: 4 });
    const later = new Date(now.getTime() + 3_600_000);
    const [b] = applyReleaseResults(
      [a!],
      [{ titleKey: 'album:7', outcome: { kind: 'none', rejected: 4 } }],
      later,
    );
    expect(b!.noReleasesAt).toBe(now.toISOString());
  });

  it('clears the mark when a release was grabbed', () => {
    const marked = { ...base, noReleasesAt: now.toISOString() };
    const [a] = applyReleaseResults(
      [marked],
      [{ titleKey: 'album:7', outcome: { kind: 'grab', release: 'x', rejected: 1 } }],
      now,
    );
    expect(a!.noReleasesAt).toBeNull();
  });
});
