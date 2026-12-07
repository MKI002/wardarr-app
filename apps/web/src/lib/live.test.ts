// The moments a stream's minutes make worth marking, and the sentence's numbers.
import { describe, expect, it } from 'vitest';
import {
  byTrouble,
  codecName,
  factsOf,
  isConverted,
  isSlow,
  marksOf,
  reportedMethod,
  samplesOf,
  summarize,
  type LiveSession,
  type RawSample,
} from './live';

const T = 29_000_000;
const raw = (list: Array<[number, number | null, number, number | null]>): RawSample[] =>
  list.map(([m, k, s, method]) => [T + m, k, s, method]);

describe('marks of a play', () => {
  it('marks a stall and the switch to converting that followed', () => {
    const samples = samplesOf(
      raw([
        [0, 8000, 0, 0],
        [1, 8100, 0, 0],
        [2, 2000, 2, 0],
        [3, 1500, 2, 0],
        [4, 2800, 0, 3],
        [5, 2800, 0, 3],
      ]),
    );
    expect(marksOf(samples)).toEqual([
      { minute: T + 2, kind: 'buffering' },
      { minute: T + 4, kind: 'switch', from: 'directPlay', to: 'videoTranscode' },
    ]);
    const f = factsOf(samples);
    expect(f).toMatchObject({
      bufferingMinutes: 2,
      firstBuffering: T + 2,
      lastMethod: 'videoTranscode',
      hasRate: true,
    });
    expect(f.switches).toHaveLength(1);
  });

  it('marks each pause once, and a pause again after playing', () => {
    const marks = marksOf(
      samplesOf(
        raw([
          [0, 5000, 0, 1],
          [1, null, 1, 1],
          [2, null, 1, 1],
          [3, 5000, 0, 1],
          [4, null, 1, 1],
        ]),
      ),
    );
    expect(marks.map((m) => [m.kind, m.minute - T])).toEqual([
      ['paused', 1],
      ['paused', 4],
    ]);
  });

  it('does not invent a switch from minutes that did not say how they were delivered', () => {
    const marks = marksOf(
      samplesOf(
        raw([
          [0, 5000, 0, 0],
          [1, 5000, 0, null],
          [2, 5000, 0, null],
          [3, 5000, 0, 0],
        ]),
      ),
    );
    expect(marks).toEqual([]);
  });

  it('starts a new stall after a gap of missed minutes', () => {
    const marks = marksOf(
      samplesOf(
        raw([
          [0, 1000, 2, 0],
          [1, 1000, 2, 0],
          [5, 1000, 2, 0],
        ]),
      ),
    );
    expect(marks.filter((m) => m.kind === 'buffering').map((m) => m.minute - T)).toEqual([0, 5]);
  });

  it('copes with nothing, with a single minute and with unknown codes', () => {
    expect(marksOf([])).toEqual([]);
    expect(factsOf([])).toMatchObject({ minutes: 0, hasRate: false, typicalKbps: null, lastMethod: null });
    expect(samplesOf(raw([[0, null, 9, 42]]))[0]).toMatchObject({ state: 0, method: null });
  });

  it('takes the typical rate from the minutes that played and said one, never a zero', () => {
    const f = factsOf(
      samplesOf(
        raw([
          [0, 6000, 0, 0],
          [1, 0, 0, 0],
          [2, null, 0, 0],
          [3, 8000, 0, 0],
          [4, null, 1, 0],
          [5, 7000, 0, 0],
        ]),
      ),
    );
    expect(f.typicalKbps).toBe(7000);
    expect(factsOf(samplesOf(raw([[0, null, 0, 0]]))).hasRate).toBe(false);
  });
});

const session = (over: Partial<LiveSession>): LiveSession =>
  ({
    key: 'a:1',
    instanceId: 'a',
    instanceName: 'Media',
    adapter: 'jellyfin',
    id: '1',
    user: 'Example Viewer',
    title: 'Example Film',
    mediaType: 'movie',
    state: 'playing',
    progress: 0.1,
    durationMs: null,
    positionMs: null,
    transcoding: false,
    artwork: null,
    address: null,
    startedAt: null,
    timeline: [],
    reportsBuffering: false,
    ...over,
  }) as LiveSession;

describe('the sentence of the page', () => {
  it('counts converted, direct and unsaid streams, and the reasons (most common first, from servers that list them all)', () => {
    const sum = summarize([
      session({
        transcoding: true,
        playMethod: 'videoTranscode',
        reasons: ['subtitle', 'bitrate'],
        targetKbps: 2800,
      }),
      session({ transcoding: true, playMethod: 'videoTranscode', reasons: ['subtitle'], targetKbps: 3000 }),
      session({ playMethod: 'audioTranscode', targetKbps: 6000, state: 'paused' }),
      session({ playMethod: 'directPlay', targetKbps: 8000, state: 'buffering' }),
      session({ adapter: 'plex', transcoding: true, reasons: ['subtitle'] }),
      session({}),
    ]);
    expect(sum).toMatchObject({
      total: 6,
      converted: 4,
      direct: 1,
      unknown: 1,
      unexplained: 2,
      paused: 1,
      kbps: 13_800,
    });
    expect(sum.reasons).toEqual(['subtitle', 'bitrate']);
    expect(sum.waiting).toHaveLength(1);
  });

  it('does not call a stream unchanged when its server never said how it plays', () => {
    const sum = summarize([session({}), session({ playMethod: 'directStream' })]);
    expect(sum).toMatchObject({ direct: 1, unknown: 1, converted: 0 });
    expect(reportedMethod(session({}))).toBeNull();
    expect(reportedMethod(session({ transcoding: true }))).toBe('videoTranscode');
  });

  it('puts the stalled and the starving first, then conversions, keeping the servers order otherwise', () => {
    const order = byTrouble([
      session({ id: 'a' }),
      session({ id: 'b', transcoding: true, playMethod: 'videoTranscode' }),
      session({ id: 'c', state: 'buffering' }),
      session({ id: 'd', transcoding: true, playMethod: 'videoTranscode', speed: 0.6 }),
      session({ id: 'e' }),
    ]).map((s) => s.id);
    expect(order).toEqual(['c', 'd', 'b', 'a', 'e']);
    expect(isSlow(session({ speed: 0.5 }))).toBe(false); // not converted, so no conversion to be slow
    expect(isSlow(session({ transcoding: true, speed: 1.4 }))).toBe(false);
    expect(summarize([session({ transcoding: true, speed: 0.6 })]).slow).toHaveLength(1);
  });

  it('says nothing about a rate no stream reported', () => {
    expect(summarize([session({}), session({ state: 'paused', targetKbps: 5000 })]).kbps).toBeNull();
    expect(summarize([])).toMatchObject({ total: 0, converted: 0, kbps: null, reasons: [] });
  });

  it('calls a stream converted when the server says it or says how it plays', () => {
    expect(isConverted({ transcoding: true })).toBe(true);
    expect(isConverted({ transcoding: false, playMethod: 'videoTranscode' })).toBe(true);
    expect(isConverted({ transcoding: false, playMethod: 'directStream' })).toBe(false);
    expect(isConverted({ transcoding: false })).toBe(false);
  });

  it('writes codecs the way people do', () => {
    expect(codecName('hevc')).toBe('HEVC');
    expect(codecName('eac3')).toBe('E-AC-3');
    expect(codecName('someNewCodec')).toBe('SOMENEWCODEC');
    expect(codecName(undefined)).toBeUndefined();
  });
});
