// Acting on a running stream, and why a stream is converted. Everything is
// invented; requests are recorded by the fixture client, nothing is sent anywhere.
import {
  cleanMessage,
  ControlStepError,
  convertReasonsOf,
  isSessionId,
  type AdapterInstance,
} from '@wardarr/core';
import { describe, expect, it } from 'vitest';
import { emby } from '../src/media/emby.js';
import { mapSession } from '../src/media/embyLike.js';
import { jellyfin } from '../src/media/jellyfin.js';
import { mapPlexSession, plex } from '../src/media/plex.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

const KEY = '00000000000000000000000000000001';

function make(
  def: { create: (ctx: never) => unknown },
  credentials: unknown,
  routes: FixtureRoute[] = [{ path: '*', status: 204 }],
) {
  const http = createFixtureHttp(routes);
  const adapter = def.create({
    instanceId: 'i1',
    instanceName: 'Test',
    baseUrl: 'http://svc.example.test',
    credentials,
    http,
    log: { debug() {}, warn() {} },
  } as never) as AdapterInstance;
  return { adapter, http };
}

describe('session ids and messages from outside', () => {
  it('accepts the ids servers use and nothing that changes a path', () => {
    for (const ok of ['h8t4yr3r1l1ow5x5dbfx3j7l', '3f9a1c0e5b7d4e8f9a0b1c2d3e4f5a6b', '12', 'a.b_c-d:e=f'])
      expect(isSessionId(ok), ok).toBe(true);
    const bad = [
      '',
      ' ',
      '../x',
      'a/b',
      'a?b=c',
      'a#b',
      'a b',
      '%2e%2e',
      'a\nb',
      'a\\b',
      '-x',
      'x'.repeat(129),
    ];
    for (const id of bad) expect(isSessionId(id), JSON.stringify(id)).toBe(false);
    expect(isSessionId(12)).toBe(false);
    expect(isSessionId(undefined)).toBe(false);
  });

  it('cleans a message to one line and refuses what could hide or reorder text', () => {
    expect(cleanMessage('  Dinner is\n ready  ')).toBe('Dinner is ready');
    expect(cleanMessage('Bis gleich – Abendessen ist fertig 🍝')).toBe(
      'Bis gleich – Abendessen ist fertig 🍝',
    );
    expect(cleanMessage('x'.repeat(200))).toHaveLength(200);
    for (const bad of [
      '',
      '   ',
      'x'.repeat(201),
      'x'.repeat(5000),
      'a\u0000b',
      'a‮b', // right-to-left override
      'a​b', // zero width space
      '\ud800', // lone surrogate
      7,
      null,
      {},
    ])
      expect(cleanMessage(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('Jellyfin and Emby: message and end', () => {
  it.each([
    ['Jellyfin', jellyfin, '', { authorization: `MediaBrowser Token="${KEY}"` }],
    ['Emby', emby, '/emby', { 'X-Emby-Token': KEY }],
  ] as const)('%s shows a message on the player', async (_name, def, prefix, auth) => {
    const { adapter, http } = make(def, { apiKey: KEY });
    await adapter.control!.message!('abc123', 'Dinner is ready');
    expect(http.calls).toHaveLength(1);
    expect(http.calls[0]).toMatchObject({
      method: 'POST',
      path: `${prefix}/Sessions/abc123/Message`,
      json: { Header: 'Wardarr', Text: 'Dinner is ready', TimeoutMs: 10_000 },
      headers: auth,
    });
  });

  it('stops the stream, and with a reason shows it first', async () => {
    const { adapter, http } = make(jellyfin, { apiKey: KEY });
    await adapter.control!.end!('abc123');
    expect(http.calls.map((c) => c.path)).toEqual(['/Sessions/abc123/Playing/Stop']);
    await adapter.control!.end!('abc123', 'Server restarts in five minutes');
    expect(http.calls.map((c) => c.path)).toEqual([
      '/Sessions/abc123/Playing/Stop',
      '/Sessions/abc123/Message',
      '/Sessions/abc123/Playing/Stop',
    ]);
  });

  it('stops nothing when the reason cannot be shown, or the message is refused', async () => {
    const { adapter, http } = make(jellyfin, { apiKey: KEY }, [{ path: '*', status: 403 }]);
    await expect(adapter.control!.end!('abc123', 'Server restarts')).rejects.toMatchObject({
      kind: 'unauthorized',
    });
    expect(http.calls.map((c) => c.path)).toEqual(['/Sessions/abc123/Message']);
    const other = make(jellyfin, { apiKey: KEY });
    await expect(other.adapter.control!.end!('abc123', 'x'.repeat(201))).rejects.toThrow('invalid message');
    expect(other.http.calls).toHaveLength(0);
  });

  it('says when the reason was shown but the stop failed, and not for a plain stop', async () => {
    const routes = [
      { method: 'POST', path: '/Sessions/abc123/Message', status: 204 },
      { method: 'POST', path: '/Sessions/abc123/Playing/Stop', status: 500 },
    ];
    const { adapter } = make(jellyfin, { apiKey: KEY }, routes);
    const partial = await adapter.control!.end!('abc123', 'Bedtime').catch((e) => e);
    expect(partial).toBeInstanceOf(ControlStepError);
    expect(partial).toMatchObject({ kind: 'badResponse', step: 'stop' });
    const plain = await adapter.control!.end!('abc123').catch((e) => e);
    expect(plain).not.toBeInstanceOf(ControlStepError);
    expect(plain).toMatchObject({ kind: 'badResponse' });
  });

  it('never follows a redirect for a command', async () => {
    for (const [def, creds] of [
      [jellyfin, { apiKey: KEY }],
      [plex, { token: 'tok' }],
    ] as const) {
      const { adapter, http } = make(def, creds);
      await (adapter.control!.message ?? adapter.control!.end)!('abc123', 'hi');
      expect(http.calls.every((c) => c.followRedirects === false)).toBe(true);
    }
    const moved = make(jellyfin, { apiKey: KEY }, [{ path: '*', status: 302 }]);
    await expect(moved.adapter.control!.end!('abc123')).rejects.toMatchObject({ kind: 'badResponse' });
  });

  it('never builds a request from an id that is not one', async () => {
    const { adapter, http } = make(jellyfin, { apiKey: KEY });
    for (const id of ['../Users', 'a/../b', 'a?x=1', '', 'a b', 'a'.repeat(200)]) {
      await expect(adapter.control!.message!(id, 'hi'), id).rejects.toThrow('not a session id');
      await expect(adapter.control!.end!(id), id).rejects.toThrow('not a session id');
    }
    expect(http.calls).toHaveLength(0);
  });

  it('refuses a message with hidden characters before it is sent', async () => {
    const { adapter, http } = make(emby, { apiKey: KEY });
    await expect(adapter.control!.message!('abc', 'hi‮dlrow')).rejects.toThrow('invalid message');
    expect(http.calls).toHaveLength(0);
  });
});

describe('Plex: end only, and it says so', () => {
  it('has no message command, so none is offered', () => {
    const { adapter } = make(plex, { token: 'tok' });
    expect(adapter.control!.message).toBeUndefined();
    expect(adapter.control!.end).toBeTypeOf('function');
  });

  it('ends a stream with the reason as a query value, with the token in the header', async () => {
    const { adapter, http } = make(plex, { token: 'tok' });
    await adapter.control!.end!('sess1', 'Maintenance & restart?');
    expect(http.calls).toHaveLength(1);
    expect(http.calls[0]).toMatchObject({
      path: '/status/sessions/terminate',
      query: { sessionId: 'sess1', reason: 'Maintenance & restart?' },
      headers: { 'X-Plex-Token': 'tok' },
    });
    expect(http.calls[0]!.method ?? 'GET').toBe('GET');
  });

  it('ends without a reason, and refuses ids and reasons that are not safe', async () => {
    const { adapter, http } = make(plex, { token: 'tok' });
    await adapter.control!.end!('sess1');
    expect(http.calls[0]!.query).toEqual({ sessionId: 'sess1', reason: undefined });
    for (const id of ['', 'a&b=c', '../x', 'a b'])
      await expect(adapter.control!.end!(id)).rejects.toThrow('session id');
    await expect(adapter.control!.end!('sess1', 'x'.repeat(201))).rejects.toThrow('invalid reason');
    await expect(adapter.control!.end!('sess1', '')).rejects.toThrow('invalid reason');
    expect(http.calls).toHaveLength(1);
  });

  it('reports a server that does not allow it (no Plex Pass) as a refusal', async () => {
    const { adapter } = make(plex, { token: 'tok' }, [{ path: '*', status: 403 }]);
    await expect(adapter.control!.end!('sess1')).rejects.toMatchObject({ kind: 'unauthorized' });
  });
});

describe('why a stream is converted', () => {
  it('maps what Jellyfin and Emby list to a few kinds, each once, in a fixed order', () => {
    expect(
      convertReasonsOf(['AudioCodecNotSupported', 'VideoCodecNotSupported', 'VideoCodecNotSupported']),
    ).toEqual(['videoCodec', 'audioCodec']);
    expect(convertReasonsOf('ContainerNotSupported, SubtitleCodecNotSupported')).toEqual([
      'container',
      'subtitle',
    ]);
    expect(
      convertReasonsOf([
        'VideoRangeTypeNotSupported',
        'ContainerBitrateExceedsLimit',
        'VideoProfileNotSupported',
        'AudioChannelsNotSupported',
        'VideoResolutionNotSupported',
        'DirectPlayError',
      ]),
    ).toEqual(['dynamicRange', 'videoFormat', 'audioFormat', 'resolution', 'bitrate', 'playbackError']);
  });

  it('keeps a reason it does not know as "other" and says nothing for nothing', () => {
    expect(convertReasonsOf(['SomethingNewInTenEleven'])).toEqual(['other']);
    for (const none of [undefined, null, [], '', ' , ', 5, {}, [1, null]])
      expect(convertReasonsOf(none)).toBeUndefined();
    // A hostile list stays bounded.
    expect(convertReasonsOf(Array.from({ length: 5000 }, (_, i) => `Weird${i}`))).toEqual(['other']);
  });

  const base = {
    Id: 's1',
    UserName: 'Example Viewer',
    NowPlayingItem: {
      Id: 'i1',
      Name: 'Example Film',
      Type: 'Movie',
      MediaStreams: [{ Type: 'Video', Codec: 'hevc' }],
    },
    PlayState: { PlayMethod: 'Transcode' },
  };

  it('reads the reasons and the hardware of a Jellyfin conversion', () => {
    const s = mapSession({
      ...base,
      TranscodingInfo: {
        IsVideoDirect: false,
        IsAudioDirect: true,
        Bitrate: 2_000_000,
        TranscodeReasons: ['VideoCodecNotSupported', 'SubtitleCodecNotSupported'],
        HardwareAccelerationType: 'vaapi',
      },
    })!;
    expect(s.reasons).toEqual(['videoCodec', 'subtitle']);
    expect(s.hardware).toBe(true);
    expect(s.speed).toBeUndefined();
  });

  it('knows whether the player takes remote commands, and says nothing when the server does not', () => {
    expect(mapSession({ ...base, SupportsRemoteControl: false })!.controllable).toBe(false);
    expect(mapSession({ ...base, SupportsRemoteControl: true })!.controllable).toBe(true);
    expect(mapSession({ ...base })!.controllable).toBeUndefined();
  });

  it('does not offer to stop a Plex stream it only knows by session key', () => {
    const item = { type: 'movie', title: 'Example Film' };
    expect(mapPlexSession({ ...item, sessionKey: '7' }).controllable).toBe(false);
    expect(mapPlexSession({ ...item, sessionKey: '7', Session: { id: 'abc' } }).controllable).toBeUndefined();
  });

  it('knows a software conversion from one that did not say', () => {
    const t = { IsVideoDirect: false, IsAudioDirect: true, TranscodeReasons: 'AudioCodecNotSupported' };
    expect(
      mapSession({ ...base, TranscodingInfo: { ...t, HardwareAccelerationType: 'none' } })!.hardware,
    ).toBe(false);
    expect(mapSession({ ...base, TranscodingInfo: { ...t, VideoEncoderIsHardware: true } })!.hardware).toBe(
      true,
    );
    const unsaid = mapSession({ ...base, TranscodingInfo: t })!;
    expect(unsaid.hardware).toBeUndefined();
    expect(unsaid.reasons).toEqual(['audioCodec']);
  });

  it('gives no reasons for a stream that is not converted, or a server that does not say', () => {
    const direct = mapSession({
      ...base,
      PlayState: { PlayMethod: 'DirectPlay' },
      TranscodingInfo: {
        IsVideoDirect: true,
        IsAudioDirect: true,
        TranscodeReasons: ['ContainerNotSupported'],
      },
    })!;
    expect(direct.reasons).toBeUndefined();
    const silent = mapSession({
      ...base,
      TranscodingInfo: { IsVideoDirect: false, IsAudioDirect: true },
    })!;
    expect(silent.transcoding).toBe(true);
    expect(silent.reasons).toBeUndefined();
  });

  const plexBase = { type: 'movie', title: 'Example Film', ratingKey: '5' };

  it('reads Plex decisions: a burned subtitle is a reason, the rest Plex does not tell', () => {
    const burned = mapPlexSession({
      ...plexBase,
      TranscodeSession: {
        videoDecision: 'transcode',
        audioDecision: 'copy',
        subtitleDecision: 'burn',
        speed: 1.5,
        transcodeHwRequested: true,
        transcodeHwEncoding: 'nvenc',
      },
    });
    expect(burned).toMatchObject({
      playMethod: 'videoTranscode',
      reasons: ['subtitle'],
      hardware: true,
      speed: 1.5,
    });
    const plain = mapPlexSession({
      ...plexBase,
      TranscodeSession: {
        videoDecision: 'transcode',
        audioDecision: 'copy',
        subtitleDecision: 'copy',
        speed: 0.4,
      },
    });
    expect(plain.reasons).toBeUndefined();
    expect(plain.hardware).toBeUndefined();
    expect(plain.speed).toBe(0.4);
  });

  it('says software when Plex asked for no hardware, and ignores a speed that is not a number', () => {
    const s = mapPlexSession({
      ...plexBase,
      TranscodeSession: { videoDecision: 'transcode', transcodeHwRequested: false, speed: Number.NaN },
    });
    expect(s.hardware).toBe(false);
    expect(s.speed).toBeUndefined();
    expect(mapPlexSession(plexBase)).toMatchObject({ playMethod: 'directPlay' });
    expect(mapPlexSession(plexBase).reasons).toBeUndefined();
  });
});
