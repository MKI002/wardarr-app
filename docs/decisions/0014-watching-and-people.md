# 0014: Watching and People

Status: proposed. Nothing here exists yet; each page is added with the work that fills it, and no
place is shown empty.

## Two questions that are not Library's

Library answers "what do I have, and what is worth keeping?". The coming work is about people and
how playback reaches them, which are two questions people open Wardarr with on different days:

- **Watching**: who is watching what right now, and how does it reach them?
- **People**: who are our viewers, and can we trust them?

Folding both into Library would make Library answer three questions. Folding Watching into People
would mix "the stream in the living room stutters" with "this account is shared".

## The places this leads to

| Place     | Question                                          | Pages                                                                  |
| --------- | ------------------------------------------------- | ---------------------------------------------------------------------- |
| Home      | Is everything fine, and what do I need to do?     | Overview, Issues, Rules, Service map                                   |
| Discover  | What can I ask for, and when does it arrive?      | Browse, Requests, Calendar                                             |
| Watching  | Who is watching what, and how does it reach them? | Now, Origins, Delivery, History                                        |
| People    | Who are our viewers, and can we trust them?       | People, Devices, Signals                                               |
| Library   | What do I have, and what is worth keeping?        | Catalog, Statistics, Listening, Storage                                |
| Quality   | How good are my files, and what does Wardarr do?  | File scores, Auto search, Profile sync, Transcoding, Converted streams |
| Downloads | What is stuck, and what was kept out?             | Stuck downloads, Blocked files                                         |
| Indexers  | Which indexers are worth it?                      | Status, Compare, Priorities                                            |

Settings gains Privacy (what is kept, for how long, addresses, the location database), API keys
and History import. Eight places fit the sidebar; on a phone the bottom bar keeps four and the
rest sit in Menu. Once Watching exists, Watching replaces Discover in the bar and Downloads stays
(Home, Watching, Library, Downloads).

## Names

Two pages must never sound alike, so:

- **Origins** (where streams come from) is not the **Service map** on Home.
- **Converted streams** is the report of which titles, formats and devices make Plex, Jellyfin and
  Emby convert while people watch. It uses the words of the design guide ("converted for
  playback"). **Transcoding** stays Tdarr's page, which converts files on disk.

## One home per thing

- **Plays:** Watching → History owns plays; each opens with its full detail. Library → Statistics
  keeps the shared view by title and shows no names. The ranking by person is in People.
- **Why a stream converts:** the reason for a stream right now is in Now. Which device keeps
  causing it is in People → Devices. Which formats cause it is in Quality → Converted streams.
  Each links to the others and none repeats the others' charts.
- **Something looks wrong:** Signals is the evidence (the two sessions, who acted, what
  happened). Rules decide what to do and what to be told. What a rule finds also shows up as an
  issue, so triage stays in one list. Rules sit on Home because they are first a status view
  of what fired.
- **Live TV** is a kind of session: channels and tuners in Now, what was watched in History.
  Music gets **Listening** in Library, because listening is short, many and playlist-shaped and
  needs its own charts.
- **History import** is an action of Watching → History (preview, progress and rollback), started
  there and also reachable from Settings → History import. One implementation, two doors.
- Logins (Settings → Users), viewers (People) and Seerr users stay three different things; People
  says so where they meet.

## Who sees what

People, Origins and Delivery are admin only. Now and History show a normal user their own plays
and nothing else. Library's statistics stay shared, without names.

## Budgets

Everything must stay comfortable on a small NAS (a Raspberry Pi 4 with an SQLite file on an SD
card or SSD):

| Part               | Idle                                                      | While someone watches                                              | Kept by default                             |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------- |
| Reading sessions   | every 60 s, backing off when a server errors, up to 5 min | every 10 s, or at once from a webhook                              | –                                           |
| Plays              | no writes                                                 | one write per play and poll, batched in one transaction per server | 365 days, changeable, 0 keeps all           |
| Per-minute samples | none                                                      | one row per play and minute (about 60 B)                           | 14 days, then rolled up by the hour         |
| Hourly rollup      | none                                                      | –                                                                  | 2 years, at most 24 rows a day per server   |
| Player addresses   | –                                                         | stored as the privacy setting says                                 | full for 30 days, then dropped or shortened |
| Location database  | optional, supplied by the admin, never fetched by Wardarr | cached lookups, bounded                                            | –                                           |

For 40 users and three servers that is about 1 000 plays and 45 000 sample rows a month (plays of about 45 minutes), small
beside the history table a million plays would make. Queries over history read the hourly rollup
or an indexed range (user, device, item and start time have indexes), never a full scan on the
request path. Without a location database Origins and the location signals say so and still show
everything that does not need a place. Imports run in the background in batches of a few thousand
rows, below the rate of live capture, and one writer at a time.
