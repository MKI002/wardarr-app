// Covers of what plays, read from the media server with its own credentials.
// All data is invented.
import type { ArtworkImage, StreamSession } from '@wardarr/core';
import { describe, expect, it } from 'vitest';
import { emby } from '../src/media/emby.js';
import { jellyfin } from '../src/media/jellyfin.js';
import { mapSession } from '../src/media/embyLike.js';
import { mapPlexSession, plex } from '../src/media/plex.js';
import { createFixtureHttp, type FixtureRoute } from './fixtureHttp.js';

const KEY = '00000000000000000000000000000001';
const JPEG = { 'content-type': 'image/jpeg' };

function make(def: { create: (ctx: never) => unknown }, credentials: unknown, routes: FixtureRoute[]) {
  const http = createFixtureHttp(routes);
  const adapter = def.create({
    instanceId: 'i1',
    instanceName: 'Test',
    baseUrl: 'http://svc.example.test',
    credentials,
    http,
    log: { debug() {}, warn() {} },
  } as never) as { artwork(ref: string): Promise<ArtworkImage>; sessions(): Promise<StreamSession[]> };
  return { adapter, http };
}

describe('Plex covers', () => {
  it('picks the show poster for an episode, the album for a track, the own thumb otherwise', () => {
    const base = { type: 'episode', title: 'Pilot', grandparentTitle: 'Example Show' };
    expect(
      mapPlexSession({
        ...base,
        thumb: '/library/metadata/30/thumb/1700000003',
        parentThumb: '/library/metadata/20/thumb/1700000002',
        grandparentThumb: '/library/metadata/10/thumb/1700000001',
      }).artwork,
    ).toBe('/library/metadata/10/thumb/1700000001');
    expect(
      mapPlexSession({
        type: 'track',
        title: 'Song',
        thumb: '/library/metadata/31/thumb/1',
        parentThumb: '/library/metadata/21/thumb/2',
      }).artwork,
    ).toBe('/library/metadata/21/thumb/2');
    expect(
      mapPlexSession({ type: 'movie', title: 'Film', thumb: '/library/metadata/5/thumb/9' }).artwork,
    ).toBe('/library/metadata/5/thumb/9');
  });

  it('ignores artwork from other hosts and odd paths', () => {
    for (const thumb of [
      'https://metadata-static.example.test/poster.jpg',
      '/library/metadata/5/../../../:/prefs',
      '/library/metadata/5/thumb/9?X-Plex-Token=x',
    ]) {
      expect(mapPlexSession({ type: 'movie', title: 'Film', thumb }).artwork).toBeUndefined();
    }
  });

  it('asks Plex for a small copy with the token in a header', async () => {
    const { adapter, http } = make(plex, { token: KEY }, [
      {
        path: '/photo/:/transcode',
        query: { url: '/library/metadata/5/thumb/9', height: '360' },
        headers: { 'X-Plex-Token': KEY },
        text: 'jpeg-bytes',
        responseHeaders: JPEG,
      },
    ]);
    const image = await adapter.artwork('/library/metadata/5/thumb/9');
    expect(image.type).toBe('image/jpeg');
    expect(Buffer.from(image.body).toString('latin1')).toBe('jpeg-bytes');
    expect(http.calls[0]!.path).toBe('/photo/:/transcode');
    await expect(adapter.artwork('/:/prefs')).rejects.toMatchObject({ kind: 'notFound' });
    // A catalog title's key that is not a number never reaches Plex.
    for (const ref of [
      '/library/metadata/abc/thumb',
      '/library/metadata/1/../../x/thumb',
      '/library/metadata//thumb',
    ])
      await expect(adapter.artwork(ref)).rejects.toMatchObject({ kind: 'notFound' });
    expect(http.calls).toHaveLength(1);
  });

  it('refuses answers that are not a raster image', async () => {
    const { adapter } = make(plex, { token: KEY }, [
      {
        path: '/photo/:/transcode',
        text: '<svg onload="alert(1)"/>',
        responseHeaders: { 'content-type': 'image/svg+xml' },
      },
    ]);
    await expect(adapter.artwork('/library/metadata/5/thumb/9')).rejects.toMatchObject({
      kind: 'badResponse',
    });
  });
});

describe('Jellyfin and Emby covers', () => {
  const session = (item: Record<string, unknown>) => ({ Id: 's1', NowPlayingItem: { Name: 'X', ...item } });

  it('picks the series poster for an episode, the album for a track, the own image otherwise', () => {
    expect(
      mapSession(
        session({
          Type: 'Episode',
          Id: 'ep1',
          ImageTags: { Primary: 'tagep' },
          SeriesId: 'show1',
          SeriesPrimaryImageTag: 'tagshow',
        }),
      )?.artwork,
    ).toBe('show1/tagshow');
    expect(
      mapSession(session({ Type: 'Audio', Id: 'a1', AlbumId: 'alb1', AlbumPrimaryImageTag: 'tagalb' }))
        ?.artwork,
    ).toBe('alb1/tagalb');
    expect(mapSession(session({ Type: 'Movie', Id: 'm1', ImageTags: { Primary: 'tagm' } }))?.artwork).toBe(
      'm1/tagm',
    );
    // An episode of a series without a poster falls back to its own image.
    expect(
      mapSession(session({ Type: 'Episode', Id: 'ep1', ImageTags: { Primary: 'tagep' }, SeriesId: 'show1' }))
        ?.artwork,
    ).toBe('ep1/tagep');
    expect(mapSession(session({ Type: 'Movie', Id: 'm1' }))?.artwork).toBeUndefined();
    expect(mapSession(session({ Type: 'Movie', Id: '../m1', ImageTags: { Primary: 't' } }))?.artwork).toBe(
      undefined,
    );
  });

  it('reads the primary image of the item with the API token', async () => {
    const { adapter } = make(jellyfin, { apiKey: KEY }, [
      {
        path: '/Items/show1/Images/Primary',
        query: { tag: 'tagshow', maxHeight: '360' },
        headers: { authorization: `MediaBrowser Token="${KEY}"` },
        text: 'png-bytes',
        responseHeaders: { 'content-type': 'image/png' },
      },
    ]);
    const image = await adapter.artwork('show1/tagshow');
    expect(image.type).toBe('image/png');
    for (const bad of ['show1', 'show1/tag/x', '../x/tag', 'show1/ta g']) {
      await expect(adapter.artwork(bad), bad).rejects.toMatchObject({ kind: 'notFound' });
    }
  });

  it('uses the Emby path prefix', async () => {
    const { adapter, http } = make(emby, { apiKey: KEY }, [
      { path: '*', text: 'jpeg-bytes', responseHeaders: JPEG },
    ]);
    await adapter.artwork('m1/tagm');
    expect(http.calls[0]!.path).toMatch(/\/Items\/m1\/Images\/Primary$/);
  });
});

describe('Profile pictures (Jellyfin and Emby)', () => {
  it('finds the account by the name plays record and reads its picture with the API token', async () => {
    const { adapter, http } = make(jellyfin, { apiKey: KEY }, [
      {
        path: '/Users',
        json: [
          { Id: 'u-1', Name: 'Example Viewer', PrimaryImageTag: 'tag1' },
          { Id: 'u-2', Name: 'No Picture' },
          { Id: '../x', Name: 'Odd Id', PrimaryImageTag: 'tag3' },
        ],
      },
      {
        // Any other path: the picture. Which one was asked for is checked below.
        path: '*',
        query: { tag: 'tag1', maxHeight: '128' },
        headers: { authorization: `MediaBrowser Token="${KEY}"` },
        text: 'jpeg-bytes',
        responseHeaders: JPEG,
      },
    ]);
    const a = adapter as unknown as { avatar(account: string): Promise<ArtworkImage> };
    const image = await a.avatar('Example Viewer');
    expect(image.type).toBe('image/jpeg');
    expect(http.calls[1]!.path).toMatch(/\bu-1\/Images\/Primary$/);
    for (const name of ['No Picture', 'Odd Id', 'Nobody']) {
      await expect(a.avatar(name), name).rejects.toMatchObject({ kind: 'notFound' });
    }
    // The list of accounts is read once, not for every picture.
    expect(http.calls.filter((c) => c.path === '/Users')).toHaveLength(1);
  });
});
