// What the demo's media servers hold, title by title: the Jellyfin main server
// and a small second one ("Jellyfin Annex") that Wardarr has only watched for a
// few weeks. All names, ids and sizes are invented, except the three films in
// the public domain that the rest of the demo already shows. Two libraries hold
// some of the same films, and the Annex repeats a few of the main server's
// titles, so the catalog has duplicates to find, on one server and across two.
import { FILMS } from './titles.mjs';

const DAY = 86_400_000;
const NOW = Date.now();
/** A creation date this many days ago, as Jellyfin writes it. */
const added = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString().replace('Z', '0000Z');

const media = (size, height, codec) => ({
  MediaSources: [{ Size: size, MediaStreams: [{ Type: 'Video', Height: height, Codec: codec }] }],
});

/** [name, year, tmdb id] of invented films. Not real ones, whatever they sound like. */
export const INVENTED = [
  ['The Copper Orchard', 2023, 93001],
  ['Quiet Harbour', 2021, 93002],
  ['Hollow Meridian', 2019, 93003],
  ['Amber Crossing', 2024, 93004],
  ['Paper Lanterns', 2018, 93005],
  ['The Last Almanac', 2016, 93006],
  ['Velvet Static', 2022, 93007],
  ['Distant Carnival', 2015, 93008],
  ['Glass Winter', 2020, 93009],
  ['The Northern Ledger', 2017, 93010],
  ['Salt and Signal', 2014, 93011],
  ['A Map of Small Rooms', 2013, 93012],
  ['Tin Season', 2012, 93013],
  ['The Borrowed Tide', 2011, 93014],
  ['Marrow Light', 2010, 93015],
  ['Ferry to Nowhere Much', 2009, 93016],
  ['The Clockmaker’s Weather', 2008, 93017],
  ['Orchard Radio', 2007, 93018],
  ['Seventh Lamp', 2006, 93019],
  ['Lowland Echo', 2005, 93020],
  ['Cinder Parade', 2004, 93021],
  ['The Patient Harvest', 2003, 93022],
  ['Moth Street', 2002, 93023],
  ['Winter Ledger', 2001, 93024],
  ['Brass Horizon', 2000, 93025],
  ['The Quiet Cartel', 1999, 93026],
  ['Nine Bells', 1998, 93027],
  ['Driftwood Letters', 1997, 93028],
  ['The Slow Inheritance', 1996, 93029],
  ['Kite Season', 1995, 93030],
  ['Ash and Alder', 1994, 93031],
  ['The Long Intermission', 1993, 93032],
  ['Harvest of Mirrors', 1992, 93033],
  ['Tidewater Hymn', 1991, 93034],
  ['The Gentle Fuse', 1990, 93035],
  ['Cartographers at Dusk', 1989, 93036],
  ['A Field of Radios', 1988, 93037],
  ['Fogbound', 1987, 93038],
  ['The Lantern Tax', 1986, 93039],
  ['Rivers Below the City', 1985, 93040],
  ['Plain Weather', 1984, 93041],
  ['The Midnight Postman', 1983, 93042],
  ['Stone Orchard', 1982, 93043],
];

const imdb = (tmdb) => `tt${String(tmdb * 37).padStart(7, '0')}`;

/** Genres, as Jellyfin lists them: one to three per title, picked by a number so a recording is the same every time. */
const GENRES = [
  ['Drama'],
  ['Comedy'],
  ['Drama', 'Romance'],
  ['Thriller', 'Crime'],
  ['Science Fiction', 'Adventure'],
  ['Documentary'],
  ['Comedy', 'Drama'],
  ['Horror', 'Mystery'],
  ['Animation', 'Family'],
  ['Crime', 'Drama', 'Mystery'],
  ['Adventure', 'Fantasy'],
  ['History', 'Drama'],
];
const genresOf = (n) => GENRES[Math.abs(n) % GENRES.length];

/** One film as Jellyfin lists it. `ids` false leaves the ids out, the way an unmatched file has none. */
const filmItem = (id, name, year, tmdb, daysAgo, size, height, codec, ids = true) => ({
  Id: id,
  Name: name,
  ProductionYear: year,
  ...(ids ? { ProviderIds: { Tmdb: String(tmdb), Imdb: imdb(tmdb) } } : {}),
  Genres: genresOf(tmdb),
  DateCreated: added(daysAgo),
  ...media(size, height, codec),
});

const real = (key) => FILMS.find((f) => f.key === key);

// ------------------------------------------------------------------- main

/** Resolution and size by position: a few big 4K files, a good many 1080p, and older titles in 720p and SD. */
function look(i) {
  if (i < 5) return [22e9 + i * 3e8, 2160, i % 2 ? 'hevc' : 'av1'];
  if (i < 22) return [6e9 + i * 1e8, 1080, i % 3 ? 'h264' : 'hevc'];
  if (i < 33) return [3.6e9 + i * 5e7, 720, 'h264'];
  return [1.9e9 + i * 3e7, 480, 'mpeg2video'];
}

const mainFilms = [
  filmItem(
    'film-nosferatu',
    real('nosferatu').title,
    real('nosferatu').year,
    real('nosferatu').tmdbId,
    900,
    2.1e9,
    1080,
    'h264',
  ),
  filmItem('film-moon', real('moon').title, real('moon').year, real('moon').tmdbId, 900, 9e8, 720, 'h264'),
  filmItem(
    'film-intolerance',
    real('intolerance').title,
    real('intolerance').year,
    real('intolerance').tmdbId,
    700,
    5.5e9,
    1080,
    'h264',
  ),
  ...INVENTED.map(([name, year, tmdb], i) => {
    const [size, height, codec] = look(i);
    return filmItem(`film-${tmdb}`, name, year, tmdb, 40 + ((i * 53) % 1400), size, height, codec);
  }),
];

// Two films the server never dated: Wardarr cannot say how long they have been there, so it is less sure of them.
for (const tmdb of [93005, 93008]) delete mainFilms.find((f) => f.Id === `film-${tmdb}`).DateCreated;

// The three films that are real keep the genres they have.
mainFilms[0].Genres = ['Horror', 'Fantasy'];
mainFilms[1].Genres = ['Science Fiction', 'Fantasy'];
mainFilms[2].Genres = ['Drama', 'History'];

// A film that sits twice in the same library (two files, one id): the one duplicate that is surely
// files of its own, so the report has a certain figure next to the ones that may be shared.
{
  const [name, year, tmdb] = INVENTED[20];
  mainFilms.push(filmItem(`film-dup-${tmdb}`, name, year, tmdb, 60, 2.2e9, 720, 'h264'));
}

/** A second library with the 4K copies of four films that the first one holds in 1080p. */
const mainFilms4k = INVENTED.slice(6, 10).map(([name, year, tmdb], i) =>
  filmItem(`film4k-${tmdb}`, name, year, tmdb, 30 + i * 11, 21e9 + i * 4e8, 2160, 'hevc'),
);

/** Series: [key, name, year, tvdb id, episodes per season, bytes per episode, height, codec, days since added]. */
const SHOWS = [
  ['lanternfall', 'Lanternfall', 2024, 71001, [8, 4], 1.7e9, 1080, 'h264', 70],
  ['salt', 'The Salt Archive', 2023, 71002, [6, 6], 1.6e9, 1080, 'h264', 300],
  ['kestrel', 'Kestrel Station', 2025, 71003, [4], 5.2e9, 2160, 'hevc', 25],
  ['harbour', 'Harbour Lights', 2019, 71004, [10, 10, 8], 7e8, 720, 'h264', 1100],
  ['meridian', 'Meridian Row', 2016, 71005, [12, 12], 2.4e9, 1080, 'h264', 1300],
  ['cartographers', 'The Quiet Cartographers', 2021, 71006, [8, 8, 8], 1.9e9, 1080, 'hevc', 520],
  ['sparrow', 'Paper Sparrow', 2012, 71007, [6], 6e8, 720, 'h264', 1500],
];

const showItem = ([key, name, year, tvdb, , , , , daysAgo], n) => ({
  Id: `series-${key}`,
  Name: name,
  ProductionYear: year,
  Genres: genresOf(tvdb + n),
  ProviderIds: { Tvdb: String(tvdb) },
  DateCreated: added(daysAgo),
});

const episodes = (shows) =>
  shows.flatMap(([key, , , , seasons, size, height, codec, daysAgo]) =>
    seasons.flatMap((count, s) =>
      Array.from({ length: count }, () => ({
        SeriesId: `series-${key}`,
        ParentIndexNumber: s + 1,
        DateCreated: added(Math.max(1, daysAgo - s * 30)),
        ...media(size, height, codec),
      })),
    ),
  );

// ------------------------------------------------------------------ annex

/**
 * The Annex: three films the main server has (same ids), one that it has with
 * no ids at all (only name and year match), a public-domain film in another
 * file, and three of its own. Plus one series the main server also has.
 */
const annexFilms = [
  filmItem(
    'annex-nosferatu',
    real('nosferatu').title,
    real('nosferatu').year,
    real('nosferatu').tmdbId,
    40,
    3.4e9,
    1080,
    'hevc',
  ),
  ...[12, 13, 14].map((n, i) => {
    const [name, year, tmdb] = INVENTED[n];
    return filmItem(`annex-${tmdb}`, name, year, tmdb, 38 - i * 5, 2.8e9 + i * 2e8, 1080, 'hevc');
  }),
  (() => {
    const [name, year, tmdb] = INVENTED[16];
    return filmItem(`annex-${tmdb}`, name, year, tmdb, 31, 3.1e9, 1080, 'hevc', false);
  })(),
  filmItem('annex-94001', 'Quarter Past Midnight', 2022, 94001, 22, 4.4e9, 1080, 'hevc'),
  filmItem('annex-94002', 'The Kind Blizzard', 2020, 94002, 17, 3.8e9, 1080, 'hevc'),
  filmItem('annex-94003', 'Small Hours Tango', 2019, 94003, 9, 2.6e9, 1080, 'h264'),
];
const annexShows = [SHOWS[1], ['cottage', 'Cottage Hours', 2022, 71008, [6], 1.5e9, 1080, 'hevc', 35]];

/** Names the Annex was watched for in the plays the demo writes for it. */
export const ANNEX_PLAYED = {
  films: [annexFilms[1].Name, annexFilms[2].Name, annexFilms[5].Name, annexFilms[6].Name],
  shows: ['Cottage Hours'],
};

export const MEDIA_SERVERS = {
  main: {
    libraries: [
      // The same folders the Radarr and Sonarr of the demo name, so Wardarr can tell which disk each library is on.
      { Name: 'Films', CollectionType: 'movies', ItemId: 'lib-films', Locations: ['/data/media/movies'] },
      {
        Name: 'Films 4K',
        CollectionType: 'movies',
        ItemId: 'lib-films-4k',
        Locations: ['/uhd/media/movies-4k'],
      },
      // Jellyfin sees the series on a mount of its own that Sonarr does not name, so Wardarr cannot tell their disk.
      { Name: 'Series', CollectionType: 'tvshows', ItemId: 'lib-series', Locations: ['/mnt/series'] },
    ],
    items: {
      'lib-films:Movie': mainFilms,
      'lib-films-4k:Movie': mainFilms4k,
      'lib-series:Series': SHOWS.map(showItem),
      'lib-series:Episode': episodes(SHOWS),
    },
  },
  annex: {
    libraries: [
      { Name: 'Films', CollectionType: 'movies', ItemId: 'annex-films', Locations: ['/annex/movies'] },
      { Name: 'Series', CollectionType: 'tvshows', ItemId: 'annex-series', Locations: ['/annex/tv'] },
    ],
    items: {
      'annex-films:Movie': annexFilms,
      'annex-series:Series': annexShows.map(showItem),
      'annex-series:Episode': episodes(annexShows),
    },
  },
};
