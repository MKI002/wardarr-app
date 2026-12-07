# Live demo

The demo at <https://mki002.github.io/wardarr-app/> is the real Wardarr web UI. Only the server
is missing: every answer the UI asks for was recorded from a real Wardarr server beforehand.
So the demo looks and behaves like a real install, in both themes.

## How it is built

1. `scripts/demo/services.mjs` runs invented services: two Sonarrs, two Radarrs, Lidarr,
   Prowlarr, qBittorrent, SABnzbd, Jellyfin, a second media server (Emby) and Seerr, so People has
   accounts on two servers to compare. They hold the demo's titles, queues,
   streams and requests.
2. `scripts/demo/capture.mjs` starts the built Wardarr server against these services, sets it
   up the way a person would (admin, users, instances, notifications), adds some play history
   and records every API answer the UI needs into `apps/web/src/demo/fixtures.json`. Two history
   imports are made through the API from invented files (one finished, one left at its preview),
   so History has both. Host
   names in the recording are replaced with ones a real install would use, and ids are made
   stable so a new recording changes little.
3. `pnpm --filter @wardarr/web build:demo` builds the web UI with `--mode demo`. In this mode
   `src/demo/install.ts` answers API calls from the recording before the app starts. Only the
   demo build contains this code; the normal build and the container image do not.

The recorded timestamps move forward to the moment the demo is opened, so "3 minutes ago"
stays 3 minutes ago. Changes in the demo (muting an issue, approving a request, switching the
theme) work in memory and are gone after a reload.

The [Demo workflow](../.github/workflows/demo.yml) records the data again and publishes the
demo to GitHub Pages on every push to `main`, so the demo always matches the current code.
GitHub Pages must be set to deploy from GitHub Actions (Settings → Pages → Source).

Try it locally:

```sh
pnpm build
node scripts/demo/capture.mjs        # optional: record the data again
pnpm --filter @wardarr/web dev:demo  # or build:demo for a static build
```

When the API gains a new page or endpoint, add the GET requests it makes to the list in
`capture.mjs` and, if the demo should show data there, give the mock services something to
return.

## Titles

Every film in the demo is real and in the public domain both in the United States and in the
European Union. In the US every film published before 1931 is in the public domain today. In the EU
a film is protected until 70 years after the death of the last of its principal director,
screenwriter, dialogue author and composer of music written for it. Films whose credits include
someone who died after 1955 (and films based on a work by one) are left out, and so are films whose
credits could not be checked. The author in the table is the one who died last among the credited
director, screenwriter, story or play author and composer; the credits come from the English
Wikipedia and Wikidata.

| Film                                | Year | Last relevant author died               | Public domain in the EU since | Poster |
| ----------------------------------- | ---- | --------------------------------------- | ----------------------------- | ------ |
| A Trip to the Moon                  | 1902 | Georges Méliès, 1938                    | 2009                          | yes    |
| The Great Train Robbery             | 1903 | Edwin S. Porter, 1941                   | 2012                          | yes    |
| Nanook of the North                 | 1922 | Robert J. Flaherty, 1951                | 2022                          | yes    |
| Sunrise: A Song of Two Humans       | 1927 | Carl Mayer (screenplay), 1944           | 2015                          | yes    |
| Orphans of the Storm                | 1921 | D. W. Griffith, 1948                    | 2019                          | yes    |
| Way Down East                       | 1920 | Louis Silvers (music), 1954             | 2025                          | yes    |
| The Four Horsemen of the Apocalypse | 1921 | Rex Ingram, 1950                        | 2021                          | yes    |
| Monsieur Beaucaire                  | 1924 | Sidney Olcott, 1949                     | 2020                          | yes    |
| Quo Vadis                           | 1913 | Enrico Guazzoni, 1949                   | 2020                          | yes    |
| Nosferatu                           | 1922 | Henrik Galeen (screenplay), 1949        | 2020                          | none   |
| The Covered Wagon                   | 1923 | James Cruze, 1942                       | 2013                          | yes    |
| Sumurun                             | 1920 | Hanns Kräly (screenplay), 1950          | 2021                          | yes    |
| Moana                               | 1926 | Robert J. Flaherty, 1951                | 2022                          | yes    |
| The Avenging Conscience             | 1914 | D. W. Griffith, 1948                    | 2019                          | yes    |
| The Seashell and the Clergyman      | 1928 | Antonin Artaud (scenario), 1948         | 2019                          | none   |
| The Cohens and Kellys               | 1926 | Alfred A. Cohn (screenplay), 1951       | 2022                          | yes    |
| Mauprat                             | 1926 | Jean Epstein, 1953                      | 2024                          | yes    |
| The Devil's Needle                  | 1916 | Chester Withey, 1939                    | 2010                          | yes    |
| The Three-Sided Mirror              | 1927 | Jean Epstein, 1953                      | 2024                          | none   |
| Waxworks                            | 1924 | Leo Birinski (co-director), 1951        | 2022                          | none   |
| The Eternal Sapho                   | 1916 | Bertram Bracken, 1952                   | 2023                          | yes    |
| Daphne and the Pirate               | 1916 | Christy Cabanne, 1950                   | 2021                          | yes    |
| Blackbirds                          | 1915 | J. P. McGowan, 1952                     | 2023                          | yes    |
| Hulda from Holland                  | 1916 | Edith Barnard Delano (screenplay), 1946 | 2017                          | yes    |
| The Student of Prague               | 1913 | Josef Weiss (music), 1945               | 2016                          | none   |
| Les Vampires                        | 1915 | Louis Feuillade, 1925                   | 1996                          | yes    |
| Where Love Leads                    | 1916 | Frank Griffin, 1953                     | 2024                          | yes    |
| The Man from Brodney's              | 1923 | C. Graham Baker (screenplay), 1950      | 2021                          | yes    |
| Ashes of Hope                       | 1917 | Thomas H. Ince (screenplay), 1924       | 1995                          | yes    |
| Man with a Movie Camera             | 1929 | Dziga Vertov, 1954                      | 2025                          | none   |
| The Hell Cat                        | 1918 | Reginald Barker, 1945                   | 2016                          | yes    |
| A Social Celebrity                  | 1926 | Malcolm St. Clair, 1952                 | 2023                          | yes    |
| Avalanche                           | 1928 | Herman J. Mankiewicz (screenplay), 1953 | 2024                          | yes    |
| Puppy Love                          | 1919 | Monte M. Katterjohn (story), 1949       | 2020                          | yes    |
| The End of St. Petersburg           | 1927 | Vsevolod Pudovkin, 1953                 | 2024                          | none   |
| The Yankee Señor                    | 1926 | Emmett J. Flynn, 1937                   | 2008                          | yes    |
| Troublemakers                       | 1917 | Kenean Buel, 1948                       | 2019                          | yes    |
| Arizona                             | 1913 | Augustus Thomas, 1934                   | 2005                          | yes    |
| The Brat                            | 1919 | Charles Bryant (writer), 1954           | 2025                          | yes    |
| Judex                               | 1916 | Arthur Bernède (screenplay), 1937       | 2008                          | none   |
| The Lightning Raider                | 1919 | Charles W. Goddard (writer), 1951       | 2022                          | yes    |
| The Hen That Laid the Golden Eggs   | 1905 | Gaston Velle, 1953                      | 2024                          | yes    |
| The Beloved Rogue                   | 1927 | Walter Anthony (intertitles), 1945      | 2016                          | yes    |
| The Making of Bobby Burnit          | 1914 | Oscar Apfel, 1938                       | 2009                          | yes    |
| Broken Blossoms                     | 1919 | Louis Silvers (music), 1954             | 2025                          | none   |
| A Lady of Quality                   | 1913 | J. Searle Dawley, 1949                  | 2020                          | yes    |
| Broadway Jones                      | 1917 | George M. Cohan (play), 1942            | 2013                          | yes    |
| The Mysterious Miss Terry           | 1917 | Gelett Burgess (story), 1951            | 2022                          | yes    |
| Poor Little Peppina                 | 1916 | Sidney Olcott, 1949                     | 2020                          | yes    |
| The Dictator                        | 1915 | Edwin S. Porter, 1941                   | 2012                          | yes    |
| Betsy Ross                          | 1917 | Travers Vale, 1927                      | 1998                          | yes    |

Films that were considered and left out: _Night of the Living Dead_ (1968) is in the public
domain in the US because it was published without a copyright notice, but that rule does not
apply in the EU. _Metropolis_ (1927) stays protected in the EU until 2047. The same holds for
every film of Buster Keaton, Charlie Chaplin and Harold Lloyd, for _The Cabinet of Dr. Caligari_
(score by Giuseppe Becce, died 1973), _Faust_ (1926; music by Werner R. Heymann, died 1961),
_The Last Laugh_ (Becce), _Battleship Potemkin_ (co-writer Nina Agadzhanova, died 1974),
_The Passion of Joan of Arc_ and _Häxan_ (directors died 1968 and 1959), _The Mark of Zorro_ (based on a
story by Johnston McCulley, died 1958), _The Phantom of the Opera_ and _Intolerance_ (several
credited writers or title writers who died after 1955, uncredited contributors in the case of
_Intolerance_), _The Birth of a Nation_ (left out for its content, not its status) and
_Berlin: Symphony of a Metropolis_ (co-writer Karl Freund, died 1969).

### Posters

The posters in `apps/web/src/demo/posters/` are the original posters of the films, taken from
Wikimedia Commons, and only where the Commons file page states a public-domain licence that applies
to the poster: a US poster of a film released before 1931 (`PD-US`, `PD-US-expired`, `PD-1923`),
or a poster by an artist who died before 1956 (`PD-Art`, `PD-old-*`). The posters of the US
studios have no known artist, so they are treated as anonymous works that are older than 70 years.
No still and no photograph of a person is used: where a poster is a photo montage (_The Three-Sided
Mirror_) or no poster is clearly public domain, the film has no poster. That is the case for the
nine films marked "none" in the first table, which also lets the catalog's poster view show its plain
tile. The series are invented and have no poster, so a made-up show does not look as if it had a real
one.

Each file is a lossy WebP of at most 400 × 600 pixels (about 20 to 44 KB) without metadata, named
`demo-<title>.webp` after the film (a leading "The" or "A" dropped). The demo finds a poster by the
title of the film. Sources, with the licence tag the Commons file page shows:

| Film                                | Commons file                                                    | Author                                               | Licence             | Page                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A Trip to the Moon                  | Voyage dans la Lune affiche.jpg                                 | Georges Méliès                                       | PD-old-70-1923      | [file page](https://commons.wikimedia.org/wiki/File:Voyage_dans_la_Lune_affiche.jpg)                                      |
| The Great Train Robbery             | Great Train Robbery Poster.jpeg                                 | unknown (Edison)                                     | PD-old-auto-expired | [file page](https://commons.wikimedia.org/wiki/File:Great_Train_Robbery_Poster.jpeg)                                      |
| Nanook of the North                 | Nanook of the north.jpg                                         | Pathé (unknown artist)                               | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Nanook_of_the_north.jpg)                                              |
| Sunrise: A Song of Two Humans       | Sunrise vintage.jpg                                             | H. C. Miner Litho Co. (for Fox)                      | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:Sunrise_vintage.jpg)                                                  |
| Orphans of the Storm                | Orphans of the Storm 1921 poster.jpg                            | D. W. Griffith Productions (unknown artist)          | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Orphans_of_the_Storm_1921_poster.jpg)                                 |
| Way Down East                       | Waydowneast1.jpg                                                | H. C. Miner Litho Co.                                | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:Waydowneast1.jpg)                                                     |
| The Four Horsemen of the Apocalypse | Four Horsemen of the Apocalypse Poster.jpg                      | unknown; distributed by Metro Pictures               | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Four_Horsemen_of_the_Apocalypse_Poster.jpg)                           |
| Monsieur Beaucaire                  | Monsieur Beaucaire (1924) poster.jpg                            | Famous Players-Lasky (unknown artist)                | PD-US-expired       | [file page](<https://commons.wikimedia.org/wiki/File:Monsieur_Beaucaire_(1924)_poster.jpg>)                               |
| Quo Vadis                           | Poster for Quo Vadis (1913 silent film).jpg                     | National Ptg. & Eng. Co. (restored by Adam Cuerden)  | PD-1923             | [file page](<https://commons.wikimedia.org/wiki/File:Poster_for_Quo_Vadis_(1913_silent_film).jpg>)                        |
| The Covered Wagon                   | The Covered Wagon poster.jpg                                    | Paramount Pictures (unknown artist)                  | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:The_Covered_Wagon_poster.jpg)                                         |
| Sumurun                             | Sumurun (1920). Filmplakat von Theo Matejko.jpg                 | Theo Matejko (died 1946)                             | PD-Art              | [file page](<https://commons.wikimedia.org/wiki/File:Sumurun_(1920)._Filmplakat_von_Theo_Matejko.jpg>)                    |
| Moana                               | Moana (1926) - 2.jpg                                            | Paramount Pictures (unknown artist)                  | PD-US-expired       | [file page](<https://commons.wikimedia.org/wiki/File:Moana_(1926)_-_2.jpg>)                                               |
| The Avenging Conscience             | The Avenging Conscience movie poster.jpg                        | Mutual Film Corporation (unknown artist)             | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:The_Avenging_Conscience_movie_poster.jpg)                             |
| The Cohens and Kellys               | Cohens and Kellys poster.jpg                                    | Universal Pictures (unknown artist)                  | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:Cohens_and_Kellys_poster.jpg)                                         |
| Mauprat                             | Affiche pour le film Mauprat (1926).jpg                         | Jean Epstein (died 1953)                             | PD-Art              | [file page](<https://commons.wikimedia.org/wiki/File:Affiche_pour_le_film_Mauprat_(1926).jpg>)                            |
| The Devil's Needle                  | Devil's Needle poster.jpg                                       | Triangle (unknown artist)                            | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Devil's_Needle_poster.jpg)                                            |
| The Eternal Sapho                   | Eternal sapho poster 01.jpg                                     | Fox Film Corporation staff                           | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:Eternal_sapho_poster_01.jpg)                                          |
| Daphne and the Pirate               | Daphne and the Pirate.jpg                                       | Triangle Fine Arts (unknown artist)                  | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Daphne_and_the_Pirate.jpg)                                            |
| Blackbirds                          | Blackbirds poster.jpg                                           | Paramount (unknown artist)                           | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Blackbirds_poster.jpg)                                                |
| Hulda from Holland                  | Hulda From Holland poster.jpg                                   | Paramount Pictures (unknown artist)                  | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Hulda_From_Holland_poster.jpg)                                        |
| Les Vampires                        | Les Vampires - Tamagno.jpg                                      | Francisco Tamagno (died 1933)                        | PD-Art              | [file page](https://commons.wikimedia.org/wiki/File:Les_Vampires_-_Tamagno.jpg)                                           |
| Where Love Leads                    | Where Love Leads poster.jpg                                     | Fox Film Corporation (unknown artist)                | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Where_Love_Leads_poster.jpg)                                          |
| The Man from Brodney's              | The Man from Brodney's (1923, poster 1).jpg                     | Vitagraph Studios (unknown artist)                   | PD-US-expired       | [file page](<https://commons.wikimedia.org/wiki/File:The_Man_from_Brodney's_(1923,_poster_1).jpg>)                        |
| Ashes of Hope                       | Ashes of Hope poster.jpg                                        | Triangle (unknown artist)                            | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Ashes_of_Hope_poster.jpg)                                             |
| The Hell Cat                        | Hell Cat poster.jpg                                             | Goldwyn Pictures (unknown artist)                    | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Hell_Cat_poster.jpg)                                                  |
| A Social Celebrity                  | A Social Celebrity poster.jpg                                   | Paramount Pictures (unknown artist)                  | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:A_Social_Celebrity_poster.jpg)                                        |
| Avalanche                           | Avalanche film poster (1928).jpg                                | Paramount Famous Lasky Corporation (unknown artist)  | PD-US-expired       | [file page](<https://commons.wikimedia.org/wiki/File:Avalanche_film_poster_(1928).jpg>)                                   |
| Puppy Love                          | Puppy Love poster.jpg                                           | Paramount Pictures (unknown artist)                  | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Puppy_Love_poster.jpg)                                                |
| The Yankee Señor                    | The Yankee Señor (1926) poster.jpg                              | Fox Film Corporation (unknown artist)                | PD-US-expired       | [file page](<https://commons.wikimedia.org/wiki/File:The_Yankee_Se%C3%B1or_(1926)_poster.jpg>)                            |
| Troublemakers                       | Troublemakers poster.jpg                                        | Fox Films (unknown artist)                           | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Troublemakers_poster.jpg)                                             |
| Arizona                             | Arizona poster.jpg                                              | All Star Pictures (unknown artist)                   | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Arizona_poster.jpg)                                                   |
| The Brat                            | Thebrat-lobbyposter-1919.jpg                                    | Metro Pictures (unknown artist)                      | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Thebrat-lobbyposter-1919.jpg)                                         |
| The Lightning Raider                | The Lightning Raider poster.jpg                                 | Pathé (unknown artist)                               | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:The_Lightning_Raider_poster.jpg)                                      |
| The Hen That Laid the Golden Eggs   | Poule aux oeufs d'or - Cândido de Faria - 1905 - EYE A06143.jpg | Cândido Aragonez de Faria (died 1911)                | PD-old-100-expired  | [file page](https://commons.wikimedia.org/wiki/File:Poule_aux_oeufs_d'or_-_C%C3%A2ndido_de_Faria_-_1905_-_EYE_A06143.jpg) |
| The Beloved Rogue                   | Poster of the movie The Beloved Rogue.jpg                       | United Artists (unknown artist)                      | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:Poster_of_the_movie_The_Beloved_Rogue.jpg)                            |
| The Making of Bobby Burnit          | Making of Bobby Burmit poster.jpg                               | Paramount (unknown artist)                           | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Making_of_Bobby_Burmit_poster.jpg)                                    |
| A Lady of Quality                   | Lady of Quality poster.jpg                                      | Paramount Pictures (unknown artist)                  | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Lady_of_Quality_poster.jpg)                                           |
| Broadway Jones                      | Broadway Jones 1917 poster.jpg                                  | Artcraft / Paramount Pictures (unknown artist)       | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Broadway_Jones_1917_poster.jpg)                                       |
| The Mysterious Miss Terry           | Mysterious Miss Terry poster.jpg                                | Paramount (unknown artist)                           | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Mysterious_Miss_Terry_poster.jpg)                                     |
| Poor Little Peppina                 | POOR LITTLE PEPPINA poster.jpg                                  | Famous Players / Paramount Pictures (unknown artist) | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:POOR_LITTLE_PEPPINA_poster.jpg)                                       |
| The Dictator                        | The Dictator 1915 lobbyposter.jpg                               | Paramount Pictures (unknown artist)                  | PD-US-expired       | [file page](https://commons.wikimedia.org/wiki/File:The_Dictator_1915_lobbyposter.jpg)                                    |
| Betsy Ross                          | Betsy Ross poster.jpg                                           | World Film Company (unknown artist)                  | PD-US               | [file page](https://commons.wikimedia.org/wiki/File:Betsy_Ross_poster.jpg)                                                |

The short descriptions of the films are written for this project.

Everything else is invented: the series (_Lanternfall_, _The Salt Archive_, _Kestrel
Station_ and the shows of the media servers), the users, the indexers, the albums, the host
names, the API keys and all numbers.

## The pictures in the README

The banner and the collages in the README (`docs/assets/`) are built from the demo. One command makes all of them again after the UI changed:

```sh
pnpm screenshots
```

It builds the demo, takes one screenshot of every page in both themes with
`scripts/screenshots/capture.mjs` (into `.screenshots/`, which is not committed) and lays them
out with `scripts/screenshots/compose.mjs`: `hero`, `calm`, `watching`, `people`, `library` and `downloads`
in a dark and a light version, plus the banner and the social preview. The README swaps dark and
light with `<picture>`. To change what a picture shows, edit its scene in `compose.mjs`; run
`node scripts/screenshots/compose.mjs` alone to lay the pictures out again without a new capture.
Both scripts need only Playwright (from `apps/e2e`), so they run on Windows without ffmpeg.
Check every picture for names, hosts or paths that look real, then strip metadata
(`compose.mjs` does it when `exiftool` is installed).
