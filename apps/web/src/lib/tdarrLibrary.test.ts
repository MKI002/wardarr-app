import { describe, expect, it } from 'vitest';
import {
  foldSlices,
  libraryFacts,
  percentText,
  sentFields,
  statusLabel,
  unknownLists,
  type LibraryView,
} from './tdarrLibrary';

const lib = (over: Partial<LibraryView> = {}): LibraryView => ({
  id: 'l',
  name: 'Films',
  folder: null,
  files: 100,
  transcodes: 40,
  healthChecks: 100,
  savedBytes: 40 * 2 ** 30,
  statsUnavailable: null,
  statsFields: [],
  stats: {
    transcodeStatus: [
      { name: 'Queued', count: 5, state: 'queued' },
      { name: 'Hold', count: 2, state: 'held' },
      { name: 'Cancelled', count: 3, state: 'cancelled' },
      { name: 'Transcode error', count: 4, state: 'failed' },
      { name: 'Transcode success', count: 40, state: 'done' },
    ],
    healthStatus: [{ name: 'Error', count: 2, state: 'failed' }],
    videoCodecs: [
      { name: 'h264', count: 62 },
      { name: 'hevc', count: 38 },
    ],
    videoContainers: null,
    videoResolutions: null,
    audioCodecs: null,
    skipped: 0,
    unknown: [],
  },
  ...over,
});

describe('libraryFacts', () => {
  it('states the codec mix, the waiting files, failed checks and a rough saving', () => {
    const f = libraryFacts(lib());
    expect(f.codec).toMatchObject({ top: 'H.264', topModern: false, exact: true });
    expect(percentText(f.codec!.topShare)).toBe('62');
    expect(percentText(f.codec!.modernShare)).toBe('38');
    expect(f.waiting).toBe(5);
    // On hold is said apart, and cancelled counts as neither waiting nor failed.
    expect(f.held).toBe(2);
    expect(f.transcodeFailed).toBe(4);
    expect(f.healthFailed).toBe(2);
    // 1 GiB per conversion so far, 5 files waiting.
    expect(f.saving).toEqual({ bytes: 5 * 2 ** 30, perJob: 2 ** 30, jobs: 40 });
  });

  it('leaves unknown things unknown', () => {
    const none = libraryFacts(lib({ stats: null, statsUnavailable: 'version' }));
    expect(none).toEqual({
      codec: null,
      waiting: null,
      held: null,
      transcodeFailed: null,
      healthFailed: null,
      saving: null,
    });
    // No status pie: waiting is unknown, not zero, and so is any saving.
    const noStatus = libraryFacts(lib({ stats: { ...lib().stats!, transcodeStatus: null } }));
    expect(noStatus.waiting).toBeNull();
    expect(noStatus.saving).toBeNull();
  });

  it('makes no estimate from a handful of conversions or no saving', () => {
    expect(libraryFacts(lib({ transcodes: 3 })).saving).toBeNull();
    expect(libraryFacts(lib({ savedBytes: null })).saving).toBeNull();
    expect(libraryFacts(lib({ savedBytes: -5 })).saving).toBeNull();
  });

  it('calls the HEVC share a lower bound when an "other" part hides codecs', () => {
    const f = libraryFacts(
      lib({
        stats: {
          ...lib().stats!,
          videoCodecs: [
            { name: 'h264', count: 8 },
            { name: 'other', count: 2, other: true },
          ],
        },
      }),
    );
    expect(f.codec).toMatchObject({ exact: false, modernShare: 0 });
  });
});

describe('foldSlices', () => {
  it('names codecs, merges spellings and folds past six parts', () => {
    const out = foldSlices([
      { name: 'h264', count: 5 },
      { name: 'avc', count: 5 },
      ...Array.from({ length: 8 }, (_, i) => ({ name: `c${i}`, count: i + 1 })),
    ]);
    expect(out).toHaveLength(6);
    expect(out[0]).toEqual({ name: 'H.264', count: 10 });
    expect(out.at(-1)).toMatchObject({ other: true });
    expect(out.reduce((s, x) => s + x.count, 0)).toBe(10 + 36);
  });
});

describe('statusLabel', () => {
  it('words both status bars alike', () => {
    expect(statusLabel('Error')).toBe('Failed');
    expect(statusLabel('Transcode error')).toBe('Failed');
    expect(statusLabel('Transcode success')).toBe('Succeeded');
    expect(statusLabel('Success')).toBe('Succeeded');
    expect(statusLabel('Queued')).toBe('Waiting');
    expect(statusLabel('Hold')).toBe('On hold');
    expect(statusLabel('Not required')).toBe('Not required');
    expect(statusLabel('Cancelled')).toBe('Cancelled');
  });
});

describe('percentText', () => {
  it('says under one percent instead of 0', () => {
    expect(percentText(0.003)).toBe('<1');
    expect(percentText(0)).toBe('0');
    expect(percentText(0.5)).toBe('50');
  });
});

describe('older recorded answers', () => {
  it('lack the fields added later without breaking the page', () => {
    const old = lib();
    delete (old as Partial<LibraryView>).statsFields;
    delete (old.stats as Partial<NonNullable<LibraryView['stats']>>).unknown;
    expect(unknownLists(old.stats!)).toEqual([]);
    expect(sentFields(old)).toEqual([]);
    expect(libraryFacts(old).codec).not.toBeNull();
  });
});
