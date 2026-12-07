// What the media server adapters make of live TV and music: a channel is a channel (not a film or a show), a
// programme change is not a new play, and what a server does not say about its tuners stays unsaid.
// All data is invented.
import { describe, expect, it } from 'vitest';
import { emby } from '../src/media/emby.js';
import { mapSession } from '../src/media/embyLike.js';
import { jellyfin } from '../src/media/jellyfin.js';
import { tunersOf } from '../src/media/library.js';
import { mapPlexSession, plex } from '../src/media/plex.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

const session = (item: Record<string, unknown>) => ({
  Id: 's1',
  UserName: 'Example Viewer',
  NowPlayingItem: item,
  PlayState: { PositionTicks: 0 },
});

describe('Jellyfin and Emby: live TV and music', () => {
  it('names a live stream by its channel and keeps the programme as the subtitle', () => {
    const s = mapSession(
      session({ Id: 'c1', Name: 'Demo One', Type: 'TvChannel', CurrentProgram: { Name: 'Evening News' } }),
    )!;
    expect(s).toMatchObject({
      mediaType: 'live',
      title: 'Demo One',
      subtitle: 'Evening News',
      channel: 'Demo One',
    });
    // A programme names its channel from the item.
    const p = mapSession(session({ Id: 'p1', Name: 'Late Film', Type: 'Program', ChannelName: 'Demo Two' }))!;
    expect(p).toMatchObject({
      mediaType: 'live',
      title: 'Demo Two',
      subtitle: 'Late Film',
      channel: 'Demo Two',
    });
  });

  it('does not invent a channel the server did not name', () => {
    const s = mapSession(session({ Id: 'p2', Name: 'Mystery', Type: 'Program' }))!;
    expect(s.mediaType).toBe('live');
    expect(s.channel).toBeUndefined();
    expect(s.title).toBe('Mystery');
    expect(s.subtitle).toBeUndefined();
    expect(mapSession(session({ Id: 'c2', Name: '   ', Type: 'TvChannel' }))!.channel).toBeUndefined();
  });

  it('keeps music as music, with artist and album on the item', () => {
    const s = mapSession(
      session({ Id: 't1', Name: 'Song', Type: 'Audio', AlbumArtist: 'Example Band', Album: 'First Light' }),
    )!;
    expect(s).toMatchObject({ mediaType: 'track', title: 'Song' });
    expect(s.channel).toBeUndefined();
    expect(s.item).toMatchObject({ grandparentTitle: 'Example Band', parentTitle: 'First Light' });
  });

  it('leaves films, shows and other video alone', () => {
    expect(mapSession(session({ Id: 'm', Name: 'F', Type: 'Movie' }))!.mediaType).toBe('movie');
    expect(mapSession(session({ Id: 'v', Name: 'V', Type: 'Video' }))!.mediaType).toBe('other');
    expect(mapSession(session({ Id: 'r', Name: 'R', Type: 'Recording' }))!.mediaType).toBe('other');
  });
});

describe('Plex: live TV and music', () => {
  it('turns a live episode into a stay on its channel', () => {
    const s = mapPlexSession({
      type: 'episode',
      live: '1',
      title: 'The Pilot',
      grandparentTitle: 'Example Show',
      ratingKey: '9',
      Media: [{ channelTitle: 'Demo One', channelCallSign: 'DEM1' }],
    });
    expect(s).toMatchObject({
      mediaType: 'live',
      title: 'Demo One',
      subtitle: 'Example Show',
      channel: 'Demo One',
    });
    // A programme is not a library item: no row per programme.
    expect(s.item).toBeUndefined();
  });

  it('falls back to the call sign, and says nothing when there is no channel at all', () => {
    const sign = mapPlexSession({ type: 'movie', live: 1, title: 'X', Media: [{ channelCallSign: 'DEM2' }] });
    expect(sign.channel).toBe('DEM2');
    const bare = mapPlexSession({
      type: 'episode',
      live: true,
      title: 'Pilot',
      grandparentTitle: 'Example Show',
    });
    expect(bare.mediaType).toBe('live');
    expect(bare.channel).toBeUndefined();
    expect(bare.title).toBe('Example Show');
    expect(bare.subtitle).toBeUndefined();
  });

  it('keeps the rest as it was', () => {
    expect(mapPlexSession({ type: 'episode', title: 'Pilot', grandparentTitle: 'Show' }).mediaType).toBe(
      'episode',
    );
    expect(
      mapPlexSession({ type: 'episode', live: '0', title: 'Pilot', grandparentTitle: 'Show' }).mediaType,
    ).toBe('episode');
    expect(mapPlexSession({ type: 'track', title: 'Song' }).mediaType).toBe('track');
  });
});

describe('what a server says about its tuners', () => {
  it('adds the counts; a source that does not say makes the sum a floor, never a zero', () => {
    expect(tunersOf([2, 4])).toEqual({ tuners: 6, atLeast: false });
    expect(tunersOf([2, 0])).toEqual({ tuners: 2, atLeast: true });
    expect(tunersOf([2, undefined, '3'])).toEqual({ tuners: 5, atLeast: true });
    expect(tunersOf([0])).toEqual({ tuners: null, atLeast: false });
    expect(tunersOf([])).toEqual({ tuners: null, atLeast: false });
    expect(tunersOf([null, 'many', -1, 1e12])).toEqual({ tuners: null, atLeast: false });
  });

  const make = (def: { create: (ctx: never) => unknown }, credentials: unknown, routes: FixtureRoute[]) =>
    def.create({
      instanceId: 'i1',
      instanceName: 'Test',
      baseUrl: 'http://svc.example.test',
      credentials,
      http: createFixtureHttp(routes),
      log: { debug() {}, warn() {} },
    } as never) as { liveTv(): Promise<unknown> };
  const KEY = '00000000000000000000000000000001';

  it('reads the tuner hosts of Jellyfin and Emby, and refuses an answer that is not a list', async () => {
    const hosts = { TunerHosts: [{ TunerCount: 2 }, { TunerCount: 0 }, null] };
    const a = make(jellyfin, { apiKey: KEY }, [{ path: '/System/Configuration/livetv', json: hosts }]);
    await expect(a.liveTv()).resolves.toEqual({ tuners: 2, atLeast: true });
    const e = make(emby, { apiKey: KEY }, [{ path: '/emby/System/Configuration/livetv', json: hosts }]);
    await expect(e.liveTv()).resolves.toEqual({ tuners: 2, atLeast: true });
    const odd = make(jellyfin, { apiKey: KEY }, [
      { path: '/System/Configuration/livetv', json: { TunerHosts: 'x' } },
    ]);
    await expect(odd.liveTv()).rejects.toThrow();
    const none = make(jellyfin, { apiKey: KEY }, []);
    await expect(none.liveTv()).rejects.toThrow();
  });

  it('reads the tuners of the DVRs of Plex', async () => {
    const dvrs = {
      MediaContainer: {
        Dvr: [{ Device: [{ tuners: '4' }] }, { Device: [{ tuners: 2 }, {}] }, { Device: null }],
      },
    };
    const p = make(plex, { token: KEY }, [{ path: '/livetv/dvrs', json: dvrs }]);
    await expect(p.liveTv()).resolves.toEqual({ tuners: 6, atLeast: true });
    const empty = make(plex, { token: KEY }, [
      { path: '/livetv/dvrs', json: { MediaContainer: { Dvr: [] } } },
    ]);
    await expect(empty.liveTv()).resolves.toEqual({ tuners: null, atLeast: false });
    const none = make(plex, { token: KEY }, [{ path: '/livetv/dvrs', json: { MediaContainer: {} } }]);
    await expect(none.liveTv()).rejects.toThrow();
  });
});
