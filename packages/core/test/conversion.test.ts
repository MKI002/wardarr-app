import { describe, expect, it } from 'vitest';
import {
  classifyDelivery,
  codecKey,
  deliveryOf,
  middleValue,
  suggestFix,
  type ClientEvidence,
  type FixInput,
} from '../src/streams/conversion.js';

const none: ClientEvidence = {
  sourceDirect: 0,
  sourceConverted: 0,
  targetDirect: 0,
  hdrDirect: 0,
  sdrDirect: 0,
  subtitlesDirect: 0,
};

describe('codec names', () => {
  it('compares spellings of one codec as equal and keeps unknown ones', () => {
    expect(codecKey(' HEVC ')).toBe('hevc');
    expect(codecKey('H265')).toBe('hevc');
    expect(codecKey('x265')).toBe('hevc');
    expect(codecKey('AVC')).toBe('h264');
    expect(codecKey('E-AC-3')).toBe('eac3');
    expect(codecKey('av1')).toBe('av1');
  });
  it('treats anything that is not text as not said', () => {
    for (const v of [null, undefined, '', '   ', 5, {}, [], NaN]) expect(codecKey(v)).toBeNull();
  });
});

describe('how a play was delivered', () => {
  it('reads the method, ignoring case and spaces', () => {
    expect(deliveryOf({ playMethod: 'directPlay' })).toBe('direct');
    expect(deliveryOf({ playMethod: ' DirectStream ' })).toBe('repackaged');
    expect(deliveryOf({ playMethod: 'videoTranscode' })).toBe('converted');
    expect(deliveryOf({ playMethod: 'AUDIOTRANSCODE' })).toBe('converted');
  });
  it('never calls a missing or unknown method direct', () => {
    for (const playMethod of [null, undefined, '', 'bogus', 'transcode', 7 as never])
      expect(deliveryOf({ playMethod, transcoding: false })).toBe('unknown');
  });
  it('uses the converted flag only when there is no method, and the method wins over the flag', () => {
    expect(deliveryOf({ playMethod: null, transcoding: true })).toBe('converted');
    expect(deliveryOf({ playMethod: 'bogus', transcoding: true })).toBe('converted');
    expect(deliveryOf({ playMethod: 'directPlay', transcoding: true })).toBe('direct');
  });
});

describe('why a play was converted', () => {
  const video = { playMethod: 'videoTranscode' };
  it('names a codec change', () => {
    expect(classifyDelivery({ ...video, videoCodec: 'HEVC', videoCodecOut: 'h264' })).toEqual({
      delivery: 'converted',
      reasons: ['video'],
    });
  });
  it('does not call spellings of one codec a change', () => {
    expect(classifyDelivery({ ...video, videoCodec: 'hevc', videoCodecOut: 'H265' }).reasons).toEqual([
      'limit',
    ]);
  });
  it('puts burned-in subtitles first, then the codec, then HDR, and keeps all of them', () => {
    const r = classifyDelivery({
      ...video,
      videoCodec: 'hevc',
      videoCodecOut: 'h264',
      subtitles: 'burned',
      hdr: 'hdr10',
      tonemapped: true,
    });
    expect(r.reasons).toEqual(['subtitles', 'video', 'hdr']);
  });
  it('names tone-mapping alone when the codec stayed', () => {
    expect(
      classifyDelivery({ ...video, videoCodec: 'hevc', videoCodecOut: 'hevc', hdr: 'dv', tonemapped: true })
        .reasons,
    ).toEqual(['hdr']);
  });
  it('says a limit only when the codec is known on both sides and nothing else shows', () => {
    expect(classifyDelivery({ ...video, videoCodec: 'h264', videoCodecOut: 'h264' }).reasons).toEqual([
      'limit',
    ]);
  });
  it('says unclear, not a guess, when the server did not say what it converted to', () => {
    expect(classifyDelivery({ ...video, videoCodec: 'h264' }).reasons).toEqual(['unclear']);
    expect(classifyDelivery({ ...video }).reasons).toEqual(['unclear']);
    expect(classifyDelivery({ playMethod: null, transcoding: true, videoCodec: 'hevc' }).reasons).toEqual([
      'unclear',
    ]);
  });
  it('names audio for an audio-only conversion, whatever the picture says', () => {
    expect(
      classifyDelivery({
        playMethod: 'audioTranscode',
        audioCodec: 'truehd',
        audioCodecOut: 'aac',
        subtitles: 'burned',
      }),
    ).toEqual({ delivery: 'converted', reasons: ['audio'] });
  });
  it('names the container for a repackaged play, and unclear without one', () => {
    expect(classifyDelivery({ playMethod: 'directStream', container: 'mkv' }).reasons).toEqual(['container']);
    expect(classifyDelivery({ playMethod: 'directStream' }).reasons).toEqual(['unclear']);
    expect(classifyDelivery({ playMethod: 'directStream', container: '  ' }).reasons).toEqual(['unclear']);
  });
  it('gives no reason to a play that was not converted, whatever else it carries', () => {
    const odd = { videoCodec: 'hevc', videoCodecOut: 'h264', subtitles: 'burned', tonemapped: true };
    expect(classifyDelivery({ ...odd, playMethod: 'directPlay' })).toEqual({
      delivery: 'direct',
      reasons: [],
    });
    expect(classifyDelivery({ ...odd, playMethod: null })).toEqual({ delivery: 'unknown', reasons: [] });
    expect(classifyDelivery({})).toEqual({ delivery: 'unknown', reasons: [] });
  });
  it('survives values of the wrong type', () => {
    const r = classifyDelivery({
      playMethod: 'videoTranscode',
      videoCodec: 4 as never,
      videoCodecOut: {} as never,
      subtitles: ['burned'] as never,
      tonemapped: 'yes' as never,
    });
    expect(r.reasons).toEqual(['unclear']);
  });
});

const input = (over: Partial<FixInput>): FixInput => ({
  reason: 'video',
  sourceVideo: 'hevc',
  targetVideo: 'h264',
  sourceAudio: null,
  targetAudio: null,
  evidence: none,
  sourceKbps: null,
  peakKbps: null,
  ...over,
});

describe('what would stop it', () => {
  it('suggests a copy, supported only when the same player played the target codec directly', () => {
    expect(suggestFix(input({}))).toMatchObject({ kind: 'copy', strength: 'unconfirmed' });
    expect(suggestFix(input({ evidence: { ...none, targetDirect: 12 } }))).toMatchObject({
      kind: 'copy',
      strength: 'supported',
      facts: { codec: 'hevc', to: 'h264', n: 12 },
    });
  });
  it('does not blame the codec when the player plays it directly at other times', () => {
    expect(suggestFix(input({ evidence: { ...none, sourceDirect: 3, targetDirect: 40 } }))).toMatchObject({
      kind: 'checkClient',
      strength: 'unconfirmed',
    });
  });
  it('suggests text subtitles, never more than the usual remedy, since the subtitle format is not visible', () => {
    for (const subtitlesDirect of [0, 5])
      expect(
        suggestFix(input({ reason: 'subtitles', evidence: { ...none, subtitlesDirect } })),
      ).toMatchObject({
        kind: 'textSubtitles',
        strength: 'unconfirmed',
        facts: { n: subtitlesDirect },
      });
  });
  it('suggests an SDR copy for tone-mapping unless the player plays HDR directly', () => {
    expect(suggestFix(input({ reason: 'hdr', evidence: { ...none, sdrDirect: 4 } }))).toMatchObject({
      kind: 'sdrCopy',
      strength: 'supported',
    });
    expect(suggestFix(input({ reason: 'hdr', evidence: { ...none, hdrDirect: 2 } })).kind).toBe(
      'checkClient',
    );
  });
  it('never says a limit is shown by the data, and does not blame one when the file rate was sent', () => {
    expect(suggestFix(input({ reason: 'limit', sourceKbps: 20000, peakKbps: 4000 }))).toMatchObject({
      kind: 'sameCodec',
      strength: 'unconfirmed',
    });
    expect(suggestFix(input({ reason: 'limit', sourceKbps: 8000, peakKbps: 7600 }))).toMatchObject({
      kind: 'none',
      strength: 'none',
    });
    expect(suggestFix(input({ reason: 'limit' }))).toMatchObject({
      kind: 'sameCodec',
      strength: 'unconfirmed',
    });
  });
  it('compares no codec the server did not report: every such cluster is unconfirmed with nothing to suggest', () => {
    const lots = { ...none, sourceDirect: 9, targetDirect: 9, sdrDirect: 9 };
    for (const over of [
      { sourceVideo: null },
      { targetVideo: null },
      { sourceVideo: null, targetVideo: null },
    ])
      expect(suggestFix(input({ evidence: lots, ...over }))).toEqual({
        kind: 'none',
        strength: 'unconfirmed',
        facts: {},
      });
    for (const over of [{ sourceAudio: null }, { targetAudio: null }])
      expect(suggestFix(input({ reason: 'audio', evidence: lots, ...over })).strength).toBe('unconfirmed');
    // An HDR cluster with no codec cannot be supported by SDR plays of "no codec".
    expect(suggestFix(input({ reason: 'hdr', sourceVideo: null, evidence: lots }))).toMatchObject({
      kind: 'sdrCopy',
      strength: 'unconfirmed',
    });
  });
  it('names a channel change, not a copy, when the sound codec stays the same', () => {
    expect(
      suggestFix(
        input({
          reason: 'audio',
          sourceAudio: 'aac',
          targetAudio: 'aac',
          evidence: { ...none, targetDirect: 9 },
        }),
      ),
    ).toEqual({ kind: 'channels', strength: 'unconfirmed', facts: { codec: 'aac' } });
  });
  it('has nothing to suggest for an unclear reason', () => {
    expect(suggestFix(input({ reason: 'unclear' }))).toEqual({ kind: 'none', strength: 'none', facts: {} });
  });
});

describe('middleValue', () => {
  it('ignores nulls and handles even, odd and empty lists', () => {
    expect(middleValue([])).toBeNull();
    expect(middleValue([null, undefined])).toBeNull();
    expect(middleValue([5])).toBe(5);
    expect(middleValue([9, null, 1, 5])).toBe(5);
    expect(middleValue([1, 2, 3, 10])).toBe(3);
    expect(middleValue([NaN, 4, Infinity])).toBe(4);
  });
});
