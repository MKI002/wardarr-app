// What the demo's media servers hold, title by title: the Jellyfin main server
// and a small second one ("Jellyfin Annex") that Wardarr has only watched for a
// few weeks. The films are real ones in the public domain (docs/demo.md); the
// ids, sizes and dates are invented. Two libraries hold some of the same films,
// and the Annex repeats a few of the main server's titles, so the catalog has
// duplicates to find, on one server and across two.
import { FILMS } from './titles.mjs';

const DAY = 86_400_000;
const NOW = Date.now();
/** A creation date this many days ago, as Jellyfin writes it. */
const added = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString().replace('Z', '0000Z');

const media = (size, height, codec) => ({
  MediaSources: [{ Size: size, MediaStreams: [{ Type: 'Video', Height: height, Codec: codec }] }],
});

/**
 * The films the media servers hold, besides the three of titles.mjs: [name, year, tmdb id, genres]. Real films in the
 * public domain (docs/demo.md); the ids are invented. Their posters are the files of apps/web/src/demo/posters, found by
 * name. Eight films, at every fifth place (4, 9, 14, ...), and The Three-Sided Mirror have none, because no poster
 * of them is clearly in the public domain, so the catalog's poster view also shows its plain tile.
 */
export const LIBRARY = [
  ['Way Down East', 1920, 93001, ['Drama', 'Romance']],
  ['The Four Horsemen of the Apocalypse', 1921, 93002, ['Drama', 'War']],
  ['Monsieur Beaucaire', 1924, 93003, ['Romance', 'Comedy']],
  ['Quo Vadis', 1913, 93004, ['History', 'Drama']],
  ['Nosferatu', 1922, 93005, ['Horror', 'Fantasy']],
  ['The Covered Wagon', 1923, 93006, ['Western', 'Adventure']],
  ['Sumurun', 1920, 93007, ['Drama', 'Fantasy']],
  ['Moana', 1926, 93008, ['Documentary']],
  ['The Avenging Conscience', 1914, 93009, ['Horror', 'Mystery']],
  ['The Seashell and the Clergyman', 1928, 93010, ['Fantasy', 'Drama']],
  ['The Cohens and Kellys', 1926, 93011, ['Comedy']],
  ['Mauprat', 1926, 93012, ['Drama', 'Romance']],
  ['The Devil’s Needle', 1916, 93013, ['Drama', 'Crime']],
  ['The Three-Sided Mirror', 1927, 93014, ['Drama', 'Romance']],
  ['Waxworks', 1924, 93015, ['Horror', 'Fantasy']],
  ['The Eternal Sapho', 1916, 93016, ['Drama', 'Romance']],
  ['Daphne and the Pirate', 1916, 93017, ['Adventure', 'Romance']],
  ['Blackbirds', 1915, 93018, ['Crime', 'Drama']],
  ['Hulda from Holland', 1916, 93019, ['Comedy', 'Family']],
  ['The Student of Prague', 1913, 93020, ['Fantasy', 'Horror']],
  ['Les Vampires', 1915, 93021, ['Crime', 'Mystery']],
  ['Where Love Leads', 1916, 93022, ['Drama']],
  ['The Man from Brodney’s', 1923, 93023, ['Adventure', 'Comedy']],
  ['Ashes of Hope', 1917, 93024, ['Drama']],
  ['Man with a Movie Camera', 1929, 93025, ['Documentary']],
  ['The Hell Cat', 1918, 93026, ['Western', 'Drama']],
  ['A Social Celebrity', 1926, 93027, ['Comedy', 'Romance']],
  ['Avalanche', 1928, 93028, ['Western', 'Adventure']],
  ['Puppy Love', 1919, 93029, ['Comedy', 'Romance']],
  ['The End of St. Petersburg', 1927, 93030, ['Drama', 'History']],
  ['The Yankee Señor', 1926, 93031, ['Western', 'Comedy']],
  ['Troublemakers', 1917, 93032, ['Comedy', 'Crime']],
  ['Arizona', 1913, 93033, ['Western', 'Drama']],
  ['The Brat', 1919, 93034, ['Comedy', 'Drama']],
  ['Judex', 1916, 93035, ['Crime', 'Mystery']],
  ['The Lightning Raider', 1919, 93036, ['Adventure', 'Crime']],
  ['The Hen That Laid the Golden Eggs', 1905, 93037, ['Fantasy', 'Comedy']],
  ['The Beloved Rogue', 1927, 93038, ['Adventure', 'Drama']],
  ['The Making of Bobby Burnit', 1914, 93039, ['Comedy', 'Drama']],
  ['Broken Blossoms', 1919, 93040, ['Drama', 'Romance']],
  ['A Lady of Quality', 1913, 93041, ['Drama', 'Romance']],
  ['Broadway Jones', 1917, 93042, ['Comedy', 'Romance']],
  ['The Mysterious Miss Terry', 1917, 93043, ['Comedy', 'Romance']],
];

/** The three films only the Annex holds. */
const ANNEX_OWN = [
  ['Poor Little Peppina', 1916, 94001, ['Drama', 'Family']],
  ['The Dictator', 1915, 94002, ['Comedy', 'Adventure']],
  ['Betsy Ross', 1917, 94003, ['History', 'Drama']],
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

/** A film of LIBRARY as a list entry, with the genres it has. */
const libraryItem = (id, [name, year, tmdb, genres], ...rest) => ({
  ...filmItem(id, name, year, tmdb, ...rest),
  Genres: genres,
});

/** A film of titles.mjs as a list entry. */
const keyItem = (id, key, ...rest) => {
  const f = real(key);
  return { ...filmItem(id, f.title, f.year, f.tmdbId, ...rest), Genres: f.genres };
};

// ------------------------------------------------------------------- main

/** Resolution and size by position: a few big 4K files, a good many 1080p, and older titles in 720p and SD. */
function look(i) {
  if (i < 5) return [22e9 + i * 3e8, 2160, i % 2 ? 'hevc' : 'av1'];
  if (i < 22) return [6e9 + i * 1e8, 1080, i % 3 ? 'h264' : 'hevc'];
  if (i < 33) return [3.6e9 + i * 5e7, 720, 'h264'];
  return [1.9e9 + i * 3e7, 480, 'mpeg2video'];
}

const mainFilms = [
  keyItem('film-sunrise', 'sunrise', 900, 2.1e9, 1080, 'h264'),
  keyItem('film-moon', 'moon', 900, 9e8, 720, 'h264'),
  keyItem('film-orphans', 'orphans', 700, 5.5e9, 1080, 'h264'),
  ...LIBRARY.map((film, i) => {
    const [size, height, codec] = look(i);
    return libraryItem(`film-${film[2]}`, film, 40 + ((i * 53) % 1400), size, height, codec);
  }),
];

// Two films the server never dated: Wardarr cannot say how long they have been there, so it is less sure of them.
for (const tmdb of [93005, 93008]) delete mainFilms.find((f) => f.Id === `film-${tmdb}`).DateCreated;

// A film that sits twice in the same library (two files, one id): the one duplicate that is surely
// files of its own, so the report has a certain figure next to the ones that may be shared.
mainFilms.push(libraryItem(`film-dup-${LIBRARY[20][2]}`, LIBRARY[20], 60, 2.2e9, 720, 'h264'));

/** A second library with the 4K copies of four films that the first one holds in 1080p. */
const mainFilms4k = LIBRARY.slice(6, 10).map((film, i) =>
  libraryItem(`film4k-${film[2]}`, film, 30 + i * 11, 21e9 + i * 4e8, 2160, 'hevc'),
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
  keyItem('annex-sunrise', 'sunrise', 40, 3.4e9, 1080, 'hevc'),
  ...[12, 13, 14].map((n, i) =>
    libraryItem(`annex-${LIBRARY[n][2]}`, LIBRARY[n], 38 - i * 5, 2.8e9 + i * 2e8, 1080, 'hevc'),
  ),
  libraryItem(`annex-${LIBRARY[16][2]}`, LIBRARY[16], 31, 3.1e9, 1080, 'hevc', false),
  libraryItem('annex-94001', ANNEX_OWN[0], 22, 4.4e9, 1080, 'hevc'),
  libraryItem('annex-94002', ANNEX_OWN[1], 17, 3.8e9, 1080, 'hevc'),
  libraryItem('annex-94003', ANNEX_OWN[2], 9, 2.6e9, 1080, 'h264'),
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
