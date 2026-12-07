// What the media server adapters read from a session: where it plays, how it
// is delivered, what the file is. All data is invented; addresses are from
// the documentation ranges.
import type { StreamSession } from '@wardarr/core';
import { describe, expect, it } from 'vitest';
import { jellyfin } from '../src/media/jellyfin.js';
import { mapPlexSession, plex } from '../src/media/plex.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';
import { mapSession } from '../src/media/embyLike.js';
import { ItemCache, count, eachDistinct, externalId, hdrOf } from '../src/media/library.js';
import { normalizeAddress } from '@wardarr/core';

const plexFile = {
  container: 'mkv',
  bitrate: 9000,
  videoCodec: 'hevc',
  audioCodec: 'eac3',
  audioChannels: 6,
  Part: [
    {
      Stream: [
        { streamType: 1, colorTrc: 'smpte2084' },
        { streamType: 3, selected: true, key: '/x' },
      ],
    },
  ],
};

describe('Plex session details', () => {
  const base = {
    type: 'movie',
    title: 'Example Film',
    ratingKey: '501',
    year: 1922,
    librarySectionTitle: 'Films',
    Player: {
      title: 'Living room TV',
      product: 'Example Player',
      machineIdentifier: 'dev-1',
      platform: 'Android',
      version: '9.1',
      address: '203.0.113.9',
    },
  };

  it('reads the player, the library and the item', () => {
    const s = mapPlexSession(base);
    expect(s).toMatchObject({
      address: '203.0.113.9',
      deviceId: 'dev-1',
      platform: 'Android',
      appVersion: '9.1',
      library: 'Films',
      item: { key: '501', year: 1922 },
    });
  });

  it('calls a session without a transcode a direct play and takes its file facts from the session', () => {
    const s = mapPlexSession({ ...base, Media: [plexFile] });
    expect(s.playMethod).toBe('directPlay');
    expect(s).toMatchObject({
      container: 'mkv',
      videoCodec: 'hevc',
      audioCodec: 'eac3',
      audioChannels: 6,
      sourceKbps: 9000,
    });
    expect(s.subtitles).toBe('external');
    expect(s.hdr).toBe('hdr10');
    expect(s.tonemapped).toBe(false);
  });

  it('tells a video transcode from an audio transcode and a stream copy', () => {
    const t = (over: object) => mapPlexSession({ ...base, TranscodeSession: over }).playMethod;
    expect(t({ videoDecision: 'transcode', audioDecision: 'copy' })).toBe('videoTranscode');
    expect(t({ videoDecision: 'copy', audioDecision: 'transcode' })).toBe('audioTranscode');
    expect(t({ videoDecision: 'copy', audioDecision: 'copy' })).toBe('directStream');
  });

  it('reads the file from the item, not from what a transcode sends, and says what it converts to', () => {
    const s = mapPlexSession(
      {
        ...base,
        Media: [{ container: 'mp4', bitrate: 2000, videoCodec: 'h264', Part: [{ Stream: [] }] }],
        Session: { bandwidth: 2100 },
        TranscodeSession: { videoDecision: 'transcode', videoCodec: 'h264', sourceVideoCodec: 'hevc' },
      },
      { media: plexFile, guids: ['imdb://tt0000001', 'tmdb://42', 'tvdb://x y', 'mbid://bad/../path'] },
    );
    expect(s).toMatchObject({
      container: 'mkv',
      sourceKbps: 9000,
      targetKbps: 2100,
      videoCodec: 'hevc',
      videoCodecOut: 'h264',
      hdr: 'hdr10',
    });
    // Plex does not say whether HDR was tone-mapped: an HDR conversion is not guessed to be one.
    expect(s.tonemapped).toBeUndefined();
    // Ids that are not plain tokens are dropped rather than stored.
    expect(s.item).toMatchObject({ imdb: 'tt0000001', tmdb: '42' });
    expect(s.item?.tvdb).toBeUndefined();
    expect(s.item?.mbid).toBeUndefined();
  });

  it('shows burned-in subtitles', () => {
    const burned = { Part: [{ Stream: [{ streamType: 3, selected: true, decision: 'burn' }] }] };
    expect(
      mapPlexSession({ ...base, Media: [burned], TranscodeSession: { videoDecision: 'transcode' } })
        .subtitles,
    ).toBe('burned');
    expect(
      mapPlexSession({ ...base, Media: [{ Part: [{ Stream: [{ streamType: 3, selected: false }] }] }] })
        .subtitles,
    ).toBe('none');
  });

  it('keeps episodes and tracks apart by their parents', () => {
    const ep = mapPlexSession({
      type: 'episode',
      title: 'Pilot',
      ratingKey: '7',
      grandparentTitle: 'Example Show',
      parentTitle: 'Season 2',
      parentIndex: 2,
      index: 4,
    });
    expect(ep.item).toMatchObject({
      grandparentTitle: 'Example Show',
      parentTitle: 'Season 2',
      season: 2,
      episode: 4,
    });
    const track = mapPlexSession({
      type: 'track',
      title: 'Song',
      ratingKey: '8',
      grandparentTitle: 'Artist',
      parentTitle: 'Album',
    });
    expect(track.item).toMatchObject({ grandparentTitle: 'Artist', parentTitle: 'Album' });
    expect(track.item?.season).toBeUndefined();
  });

  it('keeps IPv6 addresses and drops anything that is not an address', () => {
    const at = (address?: string) => mapPlexSession({ ...base, Player: { ...base.Player, address } }).address;
    expect(at('2001:db8::7')).toBe('2001:db8::7');
    expect(at('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(at('fe80::1%eth0')).toBe('fe80::1');
    expect(at('not an address')).toBeUndefined();
    expect(at(undefined)).toBeUndefined();
  });

  it('says nothing for what the server did not report', () => {
    const s = mapPlexSession({ type: 'movie', title: 'Bare' });
    expect(s.address).toBeUndefined();
    expect(s.sourceKbps).toBeUndefined();
    expect(s.targetKbps).toBeUndefined();
    expect(s.item).toBeUndefined();
    expect(s.container).toBeUndefined();
  });
});

describe('Jellyfin and Emby session details', () => {
  const item = {
    Id: 'item-1',
    Name: 'Example Film',
    Type: 'Movie',
    ProductionYear: 1922,
    Container: 'mkv,webm',
    ProviderIds: { Imdb: 'tt0000001', Tmdb: '42', Tvdb: 'a b' },
    MediaStreams: [
      { Type: 'Video', Codec: 'hevc', BitRate: 8_000_000, VideoRangeType: 'DOVIWithHDR10' },
      { Type: 'Audio', Codec: 'eac3', Channels: 6, BitRate: 640_000 },
      { Type: 'Subtitle', Index: 3, IsExternal: true },
    ],
  };
  const base = {
    Id: 's1',
    UserName: 'Example Viewer',
    DeviceId: 'dev-1',
    DeviceName: 'Phone',
    Client: 'Example App',
    ApplicationVersion: '2.0',
    RemoteEndPoint: '[2001:db8::7]:51000',
    NowPlayingItem: item,
  };

  it('reads device, address, file and ids', () => {
    const s = mapSession(
      { ...base, PlayState: { PlayMethod: 'DirectPlay', SubtitleStreamIndex: 3 } },
      'Films',
    )!;
    expect(s).toMatchObject({
      deviceId: 'dev-1',
      appVersion: '2.0',
      address: '2001:db8::7',
      playMethod: 'directPlay',
      container: 'mkv',
      videoCodec: 'hevc',
      audioCodec: 'eac3',
      audioChannels: 6,
      sourceKbps: 8640,
      targetKbps: 8640,
      hdr: 'dv',
      subtitles: 'external',
      library: 'Films',
    });
    expect(s.item).toMatchObject({ key: 'item-1', year: 1922, imdb: 'tt0000001', tmdb: '42' });
    // An id that is not a plain token is dropped.
    expect(s.item?.tvdb).toBeUndefined();
  });

  it('reads a transcode: what it sends, what it converts to, and why subtitles burn', () => {
    const s = mapSession(
      {
        ...base,
        PlayMethod: 'Transcode',
        PlayState: { SubtitleStreamIndex: 3 },
        TranscodingInfo: {
          IsVideoDirect: false,
          IsAudioDirect: true,
          Bitrate: 3_500_000,
          VideoCodec: 'h264',
          TranscodeReasons: ['SubtitleCodecNotSupported'],
        },
      },
      undefined,
    )!;
    expect(s).toMatchObject({
      playMethod: 'videoTranscode',
      targetKbps: 3500,
      videoCodecOut: 'h264',
      subtitles: 'burned',
    });
    expect(s.audioCodecOut).toBeUndefined();
  });

  it('says HDR was turned into SDR only when the server names it, and never guesses it', () => {
    const hdrItem = { ...item, MediaStreams: [{ Type: 'Video', Codec: 'hevc', VideoRangeType: 'HDR10' }] };
    const t = (reasons: string[] | string | undefined) =>
      mapSession(
        {
          ...base,
          NowPlayingItem: hdrItem,
          PlayMethod: 'Transcode',
          TranscodingInfo: { IsVideoDirect: false, VideoCodec: 'h264', TranscodeReasons: reasons },
        },
        undefined,
      )!.tonemapped;
    expect(t(['VideoRangeTypeNotSupported', 'ContainerBitrateExceedsLimit'])).toBe(true);
    expect(t('VideoRangeNotSupported')).toBe(true);
    // Reasons without a range one: it was converted for something else.
    expect(t(['ContainerBitrateExceedsLimit'])).toBe(false);
    // No reasons at all: not known, so not claimed.
    expect(t(undefined)).toBeUndefined();
  });

  it('tells an audio-only transcode and a direct stream', () => {
    const t = (info: object) =>
      mapSession({ ...base, PlayMethod: 'Transcode', TranscodingInfo: info as never })!.playMethod;
    expect(t({ IsVideoDirect: true, IsAudioDirect: false, AudioCodec: 'aac' })).toBe('audioTranscode');
    expect(t({ IsVideoDirect: true, IsAudioDirect: true })).toBe('directStream');
  });

  it('has no subtitles when none is selected and no method when the server says none', () => {
    const s = mapSession({ ...base, PlayState: { SubtitleStreamIndex: -1 } })!;
    expect(s.subtitles).toBe('none');
    expect(s.playMethod).toBeUndefined();
  });

  it('copes with a session that tells almost nothing', () => {
    const s = mapSession({ Id: 'x', NowPlayingItem: { Id: 'i', Name: 'Bare', Type: 'Video' } })!;
    expect(s.sourceKbps).toBeUndefined();
    expect(s.hdr).toBeUndefined();
    expect(s.address).toBeUndefined();
    expect(mapSession({ Id: 'idle' })).toBeNull();
  });
});

describe('dynamic range', () => {
  it('names HDR10, HDR10+, Dolby Vision and HLG, and leaves SDR alone', () => {
    expect(hdrOf({ rangeType: 'HDR10' })).toBe('hdr10');
    expect(hdrOf({ rangeType: 'HDR10Plus' })).toBe('hdr10+');
    expect(hdrOf({ rangeType: 'DOVI' })).toBe('dv');
    expect(hdrOf({ dolbyVision: true })).toBe('dv');
    expect(hdrOf({ rangeType: 'HLG' })).toBe('hlg');
    expect(hdrOf({ transfer: 'arib-std-b67' })).toBe('hlg');
    expect(hdrOf({ transfer: 'smpte2084' })).toBe('hdr10');
    expect(hdrOf({ rangeType: 'SDR' })).toBeUndefined();
    expect(hdrOf({})).toBeUndefined();
  });
});

describe('reading the extra facts over HTTP', () => {
  const KEY = '00000000000000000000000000000001';
  const make = (def: { create: (ctx: never) => unknown }, credentials: unknown, routes: FixtureRoute[]) => {
    const http = createFixtureHttp(routes);
    const adapter = def.create({
      instanceId: 'i1',
      instanceName: 'Test',
      baseUrl: 'http://svc.example.test',
      credentials,
      http,
      log: { debug() {}, warn() {} },
    } as never) as { sessions(): Promise<StreamSession[]> };
    return { adapter, http };
  };

  it('asks Plex for the file of an item once, however many times sessions are read', async () => {
    const { adapter, http } = make(plex, { token: KEY }, [
      {
        path: '/status/sessions',
        json: {
          MediaContainer: {
            Metadata: [
              {
                type: 'movie',
                title: 'Example Film',
                ratingKey: '501',
                Session: { id: 'a' },
                TranscodeSession: { videoDecision: 'transcode' },
              },
            ],
          },
        },
      },
      {
        path: '/library/metadata/501',
        json: { MediaContainer: { Metadata: [{ Media: [plexFile], Guid: [{ id: 'imdb://tt0000001' }] }] } },
      },
    ]);
    await adapter.sessions();
    const [s] = await adapter.sessions();
    expect(s).toMatchObject({ container: 'mkv', videoCodec: 'hevc', item: { imdb: 'tt0000001' } });
    expect(http.calls.filter((c) => c.path === '/library/metadata/501')).toHaveLength(1);
  });

  it('still reports the session when the item cannot be read, and never asks for odd keys', async () => {
    const { adapter, http } = make(plex, { token: KEY }, [
      {
        path: '/status/sessions',
        json: {
          MediaContainer: {
            Metadata: [
              { type: 'movie', title: 'A', ratingKey: '501', Session: { id: 'a' } },
              { type: 'movie', title: 'B', ratingKey: '../../prefs', Session: { id: 'b' } },
            ],
          },
        },
      },
      { path: '/library/metadata/501', status: 500, text: 'boom' },
    ]);
    const list = await adapter.sessions();
    expect(list.map((s) => s.title)).toEqual(['A', 'B']);
    expect(http.calls.some((c) => c.path.includes('prefs'))).toBe(false);
  });

  it('asks Jellyfin which library an item sits in, once, and survives an error', async () => {
    const session = {
      Id: 's1',
      UserName: 'Example Viewer',
      NowPlayingItem: { Id: 'item-1', Name: 'Example Film', Type: 'Movie' },
    };
    const { adapter, http } = make(jellyfin, { apiKey: KEY }, [
      { path: '/Sessions', json: [session] },
      {
        path: '/Items/item-1/Ancestors',
        json: [
          { Type: 'Folder', Name: 'Misc' },
          { Type: 'CollectionFolder', Name: 'Films' },
        ],
      },
    ]);
    await adapter.sessions();
    const [s] = await adapter.sessions();
    expect(s!.library).toBe('Films');
    expect(http.calls.filter((c) => c.path.endsWith('/Ancestors'))).toHaveLength(1);

    const broken = make(jellyfin, { apiKey: KEY }, [{ path: '/Sessions', json: [session] }]);
    const [t] = await broken.adapter.sessions();
    expect(t).toMatchObject({ title: 'Example Film' });
    expect(t!.library).toBeUndefined();
  });
});

describe('subtitles, caches and odd input', () => {
  it('does not report subtitles for streams Plex leaves unmarked', () => {
    const base = { type: 'movie', title: 'T', ratingKey: '1' };
    const unmarked = { Part: [{ Stream: [{ streamType: 3, key: '/x' }, { streamType: 3 }] }] };
    expect(mapPlexSession({ ...base, Media: [unmarked] }).subtitles).toBe('none');
    // Without a session's own stream list nothing is said.
    expect(mapPlexSession({ ...base }, { media: unmarked as never }).subtitles).toBeUndefined();
  });

  it('forgets an item after its time, and a failed read sooner than a good one', () => {
    let now = 0;
    const cache = new ItemCache<string>(10, 3_600_000, () => now);
    cache.set('a', 'file');
    cache.set('b', '', 300_000);
    now = 299_999;
    expect(cache.get('b')).toBe('');
    now = 300_001;
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe('file');
    now = 3_600_001;
    expect(cache.get('a')).toBeUndefined();
  });

  it('reads each item once at a time and at most four at once', async () => {
    let open = 0;
    let most = 0;
    const seen: string[] = [];
    await eachDistinct(['1', '2', '1', undefined, '3', '4', '5', '6'], 4, async (k) => {
      open++;
      most = Math.max(most, open);
      seen.push(k);
      await new Promise((r) => setTimeout(r, 5));
      open--;
    });
    expect(seen.sort()).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(most).toBe(4);
  });

  it('keeps a session when its details are not what they should be', async () => {
    const { adapter } = (() => {
      const http = createFixtureHttp([
        {
          path: '/Sessions',
          json: [
            {
              Id: 's1',
              UserName: 'Example Viewer',
              NowPlayingItem: { Id: 'i1', Name: 'Odd', Type: 'Movie', MediaStreams: 'nope', ProviderIds: 7 },
            },
          ],
        },
      ]);
      const adapter = jellyfin.create({
        instanceId: 'i1',
        instanceName: 'T',
        baseUrl: 'http://svc.example.test',
        credentials: { apiKey: '00000000000000000000000000000001' },
        http,
        log: { debug() {}, warn() {} },
      } as never) as { sessions(): Promise<StreamSession[]> };
      return { adapter };
    })();
    expect((await adapter.sessions()).map((s) => s.title)).toEqual(['Odd']);
  });

  it('treats an impossible number as no number', () => {
    expect(count(4e18)).toBeUndefined();
    expect(count('9e99')).toBeUndefined();
    expect(count(5000)).toBe(5000);
    expect(externalId(Number.NaN)).toBeUndefined();
    expect(externalId(-4)).toBeUndefined();
    expect(externalId(42)).toBe('42');
  });

  it('only calls text an address when it can be one', () => {
    for (const bad of [
      ':',
      '::',
      ':::',
      '::::',
      '1:2:3:4:5:6:7:8:9',
      '12345::1',
      'g::1',
      '1::2::3',
      '1:2:3:4:5:6:7:8:',
      ':1:2:3:4:5:6:7:8',
      '',
    ]) {
      expect(normalizeAddress(bad), bad).toBeUndefined();
    }
    for (const ok of ['::1', '2001:db8::7', '1:2:3:4:5:6:7:8']) {
      expect(normalizeAddress(ok), ok).toBe(ok);
    }
  });
});
