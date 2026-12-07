// Titles shown in the demo.
//
// FILMS are real films in the public domain in the United States and in the
// European Union (see docs/demo.md), and so are the other films the media servers
// hold (catalog.mjs). Their overviews are written for this project and their
// posters are the original ones named in docs/demo.md (apps/web/src/demo/posters).
// SERIES are invented and have no poster on purpose: a made-up show must not look
// like it has a real one. Ratings and TMDB-style ids are invented.
//
// `seerr` holds the Seerr media status for HD and 4K:
// 1 unknown, 2 requested, 3 processing, 4 partial, 5 available.

/** An invented API key that the demo mocks accept. */
export const DEMO_KEY = '0000000000000000000000000000d3m0';

export const FILMS = [
  {
    key: 'sunrise',
    tmdbId: 91922,
    title: 'Sunrise: A Song of Two Humans',
    year: 1927,
    rating: 8.1,
    poster: 'demo-sunrise-a-song-of-two-humans',
    genres: ['Drama', 'Romance'],
    seerr: [5, 5],
    inLibrary: true,
    overview:
      'A farmer is tempted by a woman from the city to get rid of his wife, but a day in the city draws the couple back together. F. W. Murnau’s first American film, a silent love story told almost entirely in pictures.',
  },
  {
    key: 'moon',
    tmdbId: 91902,
    title: 'A Trip to the Moon',
    year: 1902,
    rating: 8.0,
    poster: 'demo-trip-to-the-moon',
    genres: ['Science Fiction', 'Fantasy'],
    seerr: [5, 3],
    inLibrary: true,
    overview:
      'A congress of astronomers fires itself to the Moon in a giant shell, meets its inhabitants and escapes back to Earth. Georges Méliès’ fourteen-minute fantasy, full of stage tricks.',
  },
  {
    key: 'train',
    tmdbId: 91903,
    title: 'The Great Train Robbery',
    year: 1903,
    rating: 6.9,
    poster: 'demo-great-train-robbery',
    genres: ['Western', 'Crime'],
    seerr: [3, 1],
    inLibrary: false,
    overview:
      'Bandits hold up a steam train, rob its passengers and flee on horseback, with a posse close behind. Edwin S. Porter’s twelve-minute western, an early landmark of film editing.',
  },
  {
    key: 'orphans',
    tmdbId: 91916,
    title: 'Orphans of the Storm',
    year: 1921,
    rating: 7.4,
    poster: 'demo-orphans-of-the-storm',
    genres: ['Drama', 'History'],
    seerr: [5, 3],
    inLibrary: true,
    overview:
      'Two sisters, one of them blind, are separated in Paris on the eve of the French Revolution and have to find each other again amid the terror. D. W. Griffith’s silent historical drama.',
  },
  {
    key: 'nanook',
    tmdbId: 91921,
    title: 'Nanook of the North',
    year: 1922,
    rating: 7.4,
    poster: 'demo-nanook-of-the-north',
    genres: ['Documentary'],
    seerr: [2, 1],
    inLibrary: false,
    overview:
      'A year with an Inuk hunter and his family on the coast of Hudson Bay: building an igloo, fishing through the ice, trading at the post. Robert J. Flaherty’s early feature-length documentary.',
  },
];

export const SERIES = [
  {
    key: 'lanternfall',
    tmdbId: 92001,
    title: 'Lanternfall',
    year: 2024,
    rating: 8.2,
    poster: 'demo-lanternfall',
    seerr: [4, 1],
    seasons: [
      { n: 1, episodes: 8, status: 5 },
      { n: 2, episodes: 8, status: 3 },
    ],
    overview:
      'When every lighthouse on a stormy coast goes dark on the same night, a young keeper sets out to learn who is switching them off.',
  },
  {
    key: 'salt',
    tmdbId: 92002,
    title: 'The Salt Archive',
    year: 2023,
    rating: 7.7,
    poster: 'demo-salt-archive',
    seerr: [5, 1],
    seasons: [
      { n: 1, episodes: 6, status: 5 },
      { n: 2, episodes: 6, status: 5 },
    ],
    overview:
      'Two archivists catalogue the records of a drowned town and find that some of the letters are dated next week.',
  },
  {
    key: 'kestrel',
    tmdbId: 92003,
    title: 'Kestrel Station',
    year: 2025,
    rating: 7.1,
    poster: 'demo-kestrel-station',
    seerr: [3, 1],
    seasons: [{ n: 1, episodes: 10, status: 3 }],
    overview:
      'The crew of a remote weather station keeps the forecasts coming while the storm outside starts answering back.',
  },
];
