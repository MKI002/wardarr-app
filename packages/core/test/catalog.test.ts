// The catalog's pure judgements: matching titles across servers, grouping,
// which copy to keep, when "nobody watched it" may be said, and what became
// of a play. Adversarial inputs first: the wrong answer here is a deleted film.
import { describe, expect, it } from 'vitest';
import {
  classifyPlay,
  cleanGenres,
  daysBought,
  diskOfLibrary,
  packGenres,
  unpackGenres,
  groupTitles,
  idleSince,
  isMatchable,
  judgeStale,
  matchKeys,
  normalizeTitle,
  observedSince,
  pickKeeper,
  groupSavings,
  type CopyFacts,
  type Matchable,
} from '../src/catalog/index.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 1);
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const m = (over: Partial<Matchable> & { title?: string }): Matchable => {
  const { title, ...rest } = over;
  return {
    kind: 'movie',
    norm: normalizeTitle(title ?? 'Example Film'),
    year: 2001,
    tmdb: null,
    imdb: null,
    tvdb: null,
    ...rest,
  };
};

describe('normalizeTitle', () => {
  it('ignores case, accents, punctuation, a leading "the" and a year suffix', () => {
    const same = ['The Example: Film (2001)', 'EXAMPLE FILM', 'Éxample-Film', 'the example film'];
    for (const s of same) expect(normalizeTitle(s)).toBe('example film');
  });
  it('writes an ampersand as "and", so two spellings of one name meet', () => {
    expect(normalizeTitle('Salt & Pepper')).toBe(normalizeTitle('Salt and Pepper'));
  });
  it('keeps other scripts, and leaves nothing for a name made of punctuation', () => {
    expect(normalizeTitle('千と千尋の神隠し')).toBe('千と千尋の神隠し');
    expect(normalizeTitle('...!?')).toBe('');
    expect(normalizeTitle('')).toBe('');
  });
  it('does not strip the year of a title that is a number', () => {
    expect(normalizeTitle('1917')).toBe('1917');
    expect(normalizeTitle('2012 (2009)')).toBe('2012');
  });
  it('leaves "the" alone when it is the whole title', () => {
    expect(normalizeTitle('The')).toBe('the');
  });
});

describe('matchKeys', () => {
  it('scopes ids by kind: a film and a series can share a number', () => {
    const film = matchKeys(m({ tmdb: '1396' }));
    const show = matchKeys(m({ kind: 'show', tmdb: '1396', year: null }));
    expect(film.filter((k) => show.includes(k))).toEqual([]);
  });
  it('never matches on a name alone', () => {
    expect(matchKeys(m({ year: null }))).toEqual([]);
    expect(isMatchable(m({ year: null }))).toBe(false);
    expect(isMatchable(m({ year: 0 }))).toBe(false);
    expect(isMatchable(m({ year: null, imdb: 'tt0000001' }))).toBe(true);
  });
  it('ignores ids that mean "none"', () => {
    expect(matchKeys(m({ tmdb: '0', imdb: '', tvdb: ' ', year: null }))).toEqual([]);
    expect(matchKeys(m({ tmdb: 'x y z', year: null }))).toEqual([]);
  });
  it('writes an id the same way whatever its case', () => {
    expect(matchKeys(m({ imdb: 'TT0000001', year: null }))).toEqual(
      matchKeys(m({ imdb: 'tt0000001', year: null })),
    );
  });
});

describe('groupTitles', () => {
  const item = (id: number, over: Partial<Matchable> & { title?: string } = {}) => ({ id, ...m(over) });

  it('puts the same film on two servers into one group, by id', () => {
    const g = groupTitles([
      item(1, { tmdb: '5' }),
      item(2, { tmdb: '5', title: 'Beispielfilm', year: 2002 }),
    ]);
    expect(g.get(1)).toBeDefined();
    expect(g.get(1)).toBe(g.get(2));
  });
  it('keys a group by name when one of its copies has no id: that part is only likely', () => {
    const g = groupTitles([item(1, { tmdb: '5' }), item(2, { tmdb: '5' }), item(3)]);
    expect(new Set([g.get(1), g.get(2), g.get(3)]).size).toBe(1);
    expect(g.get(3)).toContain(':t:');
    // Without the id-less copy the same two are certain.
    expect(groupTitles([item(1, { tmdb: '5' }), item(2, { tmdb: '5' })]).get(1)).toBe('movie:tmdb:5');
  });
  it('matches across id kinds through a title that has both', () => {
    // A has only IMDb, B has only TMDb, C has both: all three are one film.
    const g = groupTitles([
      item(1, { imdb: 'tt1', year: null, title: 'A' }),
      item(2, { tmdb: '9', year: null, title: 'B' }),
      item(3, { imdb: 'tt1', tmdb: '9', year: null, title: 'C' }),
    ]);
    expect(new Set([g.get(1), g.get(2), g.get(3)]).size).toBe(1);
    expect(g.size).toBe(3);
  });
  it('falls back to name and year when neither has an id', () => {
    const g = groupTitles([item(1), item(2, { title: 'the example film' })]);
    expect(g.get(1)).toBe(g.get(2));
    expect(g.get(1)).toContain(':t:');
  });
  it('keeps same name, different year apart', () => {
    expect(groupTitles([item(1, { year: 1998 }), item(2, { year: 2019 })]).size).toBe(0);
  });
  it('does not match a film with a series of the same name and year', () => {
    expect(groupTitles([item(1), item(2, { kind: 'show' })]).size).toBe(0);
  });
  it('keeps two films apart when their ids contradict, however alike the rest', () => {
    expect(groupTitles([item(1, { tmdb: '1' }), item(2, { tmdb: '2' })]).size).toBe(0);
    // One shared IMDb id but different TMDb ids: one of the two is wrong, so neither is merged away.
    expect(groupTitles([item(1, { tmdb: '1', imdb: 'tt1' }), item(2, { tmdb: '2', imdb: 'tt1' })]).size).toBe(
      0,
    );
  });
  it('keeps titles apart when the first id is shared and the second contradicts, in either order', () => {
    const a = { tmdb: '1', imdb: 'tt1' };
    const b = { tmdb: '1', imdb: 'tt2' };
    expect(groupTitles([item(1, a), item(2, b)]).size).toBe(0);
    expect(groupTitles([item(1, b), item(2, a)]).size).toBe(0);
    // A third title that knows only the shared id may join one of them, never both.
    const g = groupTitles([item(1, a), item(2, b), item(3, { tmdb: '1' })]);
    expect(g.get(1) === g.get(2) && g.has(1)).toBe(false);
    // Two groups that share their first id keep two keys, so nothing downstream folds them into one.
    const two = groupTitles([item(1, a), item(2, a), item(3, b), item(4, b)]);
    expect(two.get(1)).toBe(two.get(2));
    expect(two.get(3)).toBe(two.get(4));
    expect(two.get(1)).not.toBe(two.get(3));
    // The same through TVDb for a series.
    expect(
      groupTitles([
        item(1, { kind: 'show', tvdb: '9', tmdb: '4' }),
        item(2, { kind: 'show', tvdb: '9', tmdb: '5' }),
      ]).size,
    ).toBe(0);
  });
  it('does not let a missing year merge titles that merely share a name', () => {
    expect(groupTitles([item(1, { year: null }), item(2, { year: null })]).size).toBe(0);
  });
  it('is stable for the same input and lists only titles that have company', () => {
    const items = [item(1, { tmdb: '5' }), item(2, { title: 'Lonely', year: 1950 }), item(3, { tmdb: '5' })];
    const a = groupTitles(items);
    expect(a).toEqual(groupTitles(items));
    expect([...a.keys()]).toEqual([1, 3]);
  });
  it('handles a library of 50 000 titles without trouble', () => {
    const items = Array.from({ length: 50_000 }, (_, i) =>
      item(i + 1, { tmdb: String((i % 49_000) + 1), title: `T${i}` }),
    );
    const t0 = Date.now();
    const g = groupTitles(items);
    expect(g.size).toBe(2000);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('what to keep and what a copy costs', () => {
  const copy = (id: number, over: Partial<CopyFacts> = {}): CopyFacts => ({
    id,
    kind: 'movie',
    resolution: '1080p',
    sizeBytes: 10,
    extraBytes: 0,
    episodes: null,
    ...over,
  });
  it('keeps the better picture, then the larger file', () => {
    expect(pickKeeper([copy(1), copy(2, { resolution: '4K', sizeBytes: 40 })]).id).toBe(2);
    expect(pickKeeper([copy(1, { sizeBytes: 12 }), copy(2)]).id).toBe(1);
    expect(pickKeeper([copy(2), copy(1)]).id).toBe(1);
  });
  it('on a tie keeps the copy that was played, the most recent play first, then the lowest id', () => {
    expect(pickKeeper([copy(1), copy(2, { lastPlayedAt: ago(5) })]).id).toBe(2);
    expect(pickKeeper([copy(1, { lastPlayedAt: ago(50) }), copy(2, { lastPlayedAt: ago(5) })]).id).toBe(2);
    expect(pickKeeper([copy(2), copy(1)]).id).toBe(1);
    // A better picture still wins over a play.
    expect(pickKeeper([copy(1, { lastPlayedAt: ago(1) }), copy(2, { resolution: '4K' })]).id).toBe(2);
  });
  it('keeps the most complete series, not the biggest picture', () => {
    const a = copy(1, { kind: 'show', resolution: '4K', episodes: 6 });
    const b = copy(2, { kind: 'show', resolution: '720p', episodes: 24 });
    expect(pickKeeper([a, b]).id).toBe(2);
  });
  const at = (id: number, place: string, over: Partial<CopyFacts> = {}) => ({
    ...copy(id, over),
    place,
  });
  it('counts a surplus copy as freed and the keeper’s other versions apart, in one place', () => {
    const keep = at(1, 'a', { sizeBytes: 50, extraBytes: 10 });
    const s = groupSavings([keep, at(2, 'a', { sizeBytes: 20 })], keep);
    expect(s).toMatchObject({ freed: 20, versions: 10, elsewhere: 0, exact: true });
    expect(s.roles.get(1)).toBe('keep');
    expect(s.roles.get(2)).toBe('extra');
  });
  it('never counts the other place’s copy as freed: it may be the same files', () => {
    const keep = at(1, 'plex', { sizeBytes: 40, resolution: '4K' });
    const mirror = at(2, 'jelly', { sizeBytes: 40, resolution: '4K' });
    const s = groupSavings([keep, mirror], keep);
    expect(s).toMatchObject({ freed: 0, elsewhere: 40, exact: true });
    expect(s.roles.get(2)).toBe('elsewhere');
  });
  it('counts a surplus copy in a second place as freed, and that place’s best as elsewhere', () => {
    const keep = at(1, 'a', { sizeBytes: 40, resolution: '4K' });
    const best = at(2, 'b', { sizeBytes: 30, resolution: '1080p' });
    const extra = at(3, 'b', { sizeBytes: 10, resolution: '720p' });
    const s = groupSavings([keep, best, extra], keep);
    expect(s).toMatchObject({ freed: 10, elsewhere: 30 });
    expect([...s.roles.values()]).toEqual(['keep', 'elsewhere', 'extra']);
  });
  it('says "at least" when a size is unknown, and never counts it as zero', () => {
    const keep = at(1, 'a');
    expect(groupSavings([keep, at(2, 'a', { sizeBytes: null })], keep)).toMatchObject({
      freed: 0,
      exact: false,
    });
    const unknownKeeper = at(1, 'a', { sizeBytes: null });
    expect(groupSavings([unknownKeeper, at(2, 'a')], unknownKeeper).exact).toBe(false);
  });
  it('does not free a series copy whose episodes are not the keeper’s: it may hold episodes the keeper lacks', () => {
    const keep = at(1, 'a', { kind: 'show', episodes: 24, sizeBytes: 90 });
    const fewer = at(2, 'a', { kind: 'show', episodes: 12, sizeBytes: 40 });
    const same = at(3, 'a', { kind: 'show', episodes: 24, sizeBytes: 30 });
    const s = groupSavings([keep, fewer, same], keep);
    expect(s).toMatchObject({ freed: 30, elsewhere: 40 });
    expect(s.roles.get(2)).toBe('elsewhere');
    expect(s.roles.get(3)).toBe('extra');
  });
  it('says "at least" for a copy whose size is only partly known (some files without a size)', () => {
    const keep = at(1, 'a', { sizeBytes: 50 });
    const partial = at(2, 'a', { sizeBytes: 20, sizePartial: true });
    expect(groupSavings([keep, partial], keep)).toMatchObject({ freed: 20, exact: false });
    expect(groupSavings([keep, at(2, 'a', { sizeBytes: 20, sizePartial: false })], keep).exact).toBe(true);
  });
});

describe('judgeStale', () => {
  type Server = { observedDays: number | null; plays: number; matchRate: number | null };
  const server: Server = { observedDays: 400, plays: 80, matchRate: 0.95 };
  const title: { lastPlayedAt: string | null; addedAt: string | null; ambiguous?: boolean } = {
    lastPlayedAt: null,
    addedAt: ago(700),
  };
  const judge = (t = title, s: Server = server, days = 180) => judgeStale(t, s, days, NOW);

  it('calls a title stale when the server was watched long enough and nobody played it', () => {
    expect(judge()).toEqual({ verdict: 'stale', sure: true });
  });
  it('is unsure without an arrival date or with a server whose plays barely match', () => {
    expect(judge({ lastPlayedAt: null, addedAt: null }).sure).toBe(false);
    expect(judge(title, { ...server, matchRate: 0.6 }).sure).toBe(false);
  });
  it('refuses to judge a server watched for only 41 days, whatever the title looks like', () => {
    expect(judge(title, { ...server, observedDays: 41 })).toEqual({ verdict: 'unknown', reason: 'coverage' });
    expect(judge(title, { ...server, observedDays: 41 }, 90).reason).toBe('coverage');
    expect(judge(title, { ...server, observedDays: 90 }, 90).verdict).toBe('stale');
    expect(judge(title, { ...server, observedDays: null }).reason).toBe('coverage');
  });
  it('does not call everything unwatched on a server with no plays', () => {
    expect(judge(title, { observedDays: 400, plays: 0, matchRate: null }).reason).toBe('noPlays');
  });
  it('does not trust plays it could not attach to titles', () => {
    expect(judge(title, { ...server, matchRate: 0.2 }).reason).toBe('unmatched');
    expect(judge(title, { ...server, matchRate: null }).reason).toBe('unmatched');
  });
  it('lets a play inside the window win over everything else', () => {
    const played = { lastPlayedAt: ago(10), addedAt: ago(700) };
    expect(judge(played).verdict).toBe('recent');
    expect(judge(played, { observedDays: 3, plays: 0, matchRate: null }).verdict).toBe('recent');
    expect(judge({ ...played, ambiguous: true }).verdict).toBe('recent');
  });
  it('gives a new arrival time before it counts as unwatched', () => {
    expect(judge({ lastPlayedAt: null, addedAt: ago(30) }).verdict).toBe('tooNew');
  });
  it('does not say anything about titles whose plays cannot be told from another title', () => {
    expect(judge({ ...title, ambiguous: true })).toEqual({ verdict: 'unknown', reason: 'ambiguous' });
  });
  it('treats a play exactly N days ago as outside the window', () => {
    expect(judge({ lastPlayedAt: ago(180), addedAt: ago(700) }).verdict).toBe('stale');
    expect(judge({ lastPlayedAt: ago(179.99), addedAt: ago(700) }).verdict).toBe('recent');
  });
  it('survives a future date from a clock that was wrong', () => {
    expect(judge({ lastPlayedAt: new Date(NOW + 3 * DAY).toISOString(), addedAt: null }).verdict).toBe(
      'recent',
    );
  });
});

describe('idleSince agrees with judgeStale for every period', () => {
  // The catalog stores one "idle since" per title so a list can be read from an index.
  // It must say the same as the readable rule, at every boundary.
  const cases = [null, 0, 10, 89, 90, 91, 179, 180, 181, 364, 365, 366, 900];
  const servers = [
    { observedDays: 41, plays: 20, matchRate: 0.9 },
    { observedDays: 400, plays: 20, matchRate: 0.9 },
    { observedDays: 400, plays: 20, matchRate: 0.3 },
    { observedDays: 400, plays: 0, matchRate: null },
    { observedDays: null, plays: 0, matchRate: null },
  ];
  it('matches on a grid of plays, arrivals and servers', () => {
    for (const s of servers)
      for (const played of cases)
        for (const added of cases)
          for (const days of [90, 180, 365]) {
            const t = {
              lastPlayedAt: played === null ? null : ago(played),
              addedAt: added === null ? null : ago(added),
            };
            const since = s.observedDays === null ? null : ago(s.observedDays);
            const judged = since !== null && s.plays > 0 && s.matchRate !== null && s.matchRate >= 0.5;
            const idle = judged ? idleSince(t, since) : null;
            const cutoff = new Date(NOW - days * DAY).toISOString();
            const viaIdle = idle !== null && idle <= cutoff;
            expect(viaIdle, JSON.stringify({ s, t, days })).toBe(
              judgeStale(t, s, days, NOW).verdict === 'stale',
            );
          }
  });
});

describe('observedSince', () => {
  it('is the day the server was connected when it has no older play', () => {
    expect(observedSince({ firstCountedAt: ago(41), oldestPlay: ago(30), keepDays: 365, nowMs: NOW })).toBe(
      ago(41),
    );
  });
  it('cannot reach back past what retention deleted', () => {
    expect(observedSince({ firstCountedAt: ago(900), oldestPlay: ago(360), keepDays: 365, nowMs: NOW })).toBe(
      ago(365),
    );
  });
  it('reaches as far as an imported play does, even past the retention', () => {
    expect(observedSince({ firstCountedAt: ago(30), oldestPlay: ago(800), keepDays: 365, nowMs: NOW })).toBe(
      ago(800),
    );
  });
  it('keeps everything when retention is off, and knows nothing without a date', () => {
    expect(observedSince({ firstCountedAt: ago(900), oldestPlay: null, keepDays: 0, nowMs: NOW })).toBe(
      ago(900),
    );
    expect(observedSince({ firstCountedAt: null, oldestPlay: null, keepDays: 365, nowMs: NOW })).toBeNull();
  });
});

describe('classifyPlay', () => {
  const play = (over = {}) => ({ progress: 50, playedMs: 600_000, ended: true, source: 'live', ...over });
  it('tells finished, abandoned and a glance apart', () => {
    expect(classifyPlay(play({ progress: 95 }))).toBe('finished');
    expect(classifyPlay(play({ progress: 90 }))).toBe('finished');
    expect(classifyPlay(play({ progress: 89 }))).toBe('abandoned');
    expect(classifyPlay(play({ progress: 3, playedMs: 40_000 }))).toBe('glance');
  });
  it('does not call a play that is still running abandoned', () => {
    expect(classifyPlay(play({ ended: false }))).toBe('open');
  });
  it('does not trust the position of imported plays', () => {
    expect(classifyPlay(play({ source: 'import', progress: 0 }))).toBe('unknown');
  });
});

describe('genres', () => {
  it('keeps clean, distinct names, in the order given, and a bounded number of them', () => {
    expect(cleanGenres(['Drama', ' drama ', 'Sci|Fi', 'Comedy', '', 7, null])).toEqual([
      'Drama',
      'Sci Fi',
      'Comedy',
    ]);
    expect(cleanGenres(Array.from({ length: 30 }, (_, i) => `G${i}`))).toHaveLength(8);
    expect(cleanGenres(['x'.repeat(100)])![0]).toHaveLength(40);
    // A genre called Unknown would pass for a title with none.
    expect(cleanGenres(['Unknown', ' UNKNOWN ', 'Drama'])).toEqual(['Drama']);
    expect(cleanGenres(['unknown'])).toBeUndefined();
    expect(cleanGenres([])).toBeUndefined();
    expect(cleanGenres('Drama')).toBeUndefined();
  });
  it('packs to one searchable text and back, with none as null', () => {
    expect(packGenres(['Drama', 'War'])).toBe('|Drama|War|');
    expect(unpackGenres('|Drama|War|')).toEqual(['Drama', 'War']);
    expect(packGenres(undefined)).toBeNull();
    expect(unpackGenres(null)).toEqual([]);
  });
});

describe('which disk a library is on, and what clearing it buys', () => {
  const disks = [
    { key: 'data', roots: ['/data/media/movies', '/data/media/tv'] },
    { key: 'uhd', roots: ['/uhd/media/movies-4k/'] },
  ];
  it('names the disk only when the folders say so, whole segments only', () => {
    expect(diskOfLibrary(['/data/media/movies'], disks)).toBe('data');
    expect(diskOfLibrary(['/data/media/movies/Action'], disks)).toBe('data');
    expect(diskOfLibrary(['/uhd/media/movies-4k'], disks)).toBe('uhd');
    expect(diskOfLibrary(['/data/media/movies', '/data/media/tv'], disks)).toBe('data');
    expect(diskOfLibrary(['C:\\data\\media\\tv'], [{ key: 'w', roots: ['C:/data/media/tv'] }])).toBe('w');
  });
  it('says nothing when the folders are another mount, a look-alike, on two disks, or not given', () => {
    expect(diskOfLibrary(['/mnt/series'], disks)).toBeNull();
    expect(diskOfLibrary(['/data/media/movies-old'], disks)).toBeNull();
    expect(diskOfLibrary(['/data/media/movies', '/uhd/media/movies-4k'], disks)).toBeNull();
    expect(diskOfLibrary(['/'], [{ key: 'x', roots: ['/'] }])).toBeNull();
    expect(diskOfLibrary([], disks)).toBeNull();
    // Two disks with the same root: not unique, so not guessed.
    expect(diskOfLibrary(['/data/media/tv'], [...disks, { key: 'copy', roots: ['/data/media'] }])).toBeNull();
  });
  it('turns bytes into days only for a disk with a known growth', () => {
    expect(daysBought(100, 10)).toBe(10);
    expect(daysBought(1, 10)).toBe(1);
    expect(daysBought(100, null)).toBeNull();
    expect(daysBought(100, 0)).toBeNull();
    expect(daysBought(0, 10)).toBeNull();
  });
});
