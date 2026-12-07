# 0017: Catalog, duplicates and stale content

Status: accepted (the number is a placeholder: renumber if another record took 0017 first)

## What it is for

Library → **Catalog** answers "what do I have, and what is worth keeping?". It is for admins only.
It lists what the media servers hold (movies, series with their season and episode counts) with
the sizes and picture quality Wardarr already knows, and it puts three reports in front of the
list. Each report starts with the decision (how much space, how sure Wardarr is), then shows the
evidence:

1. **Held twice**: titles that exist more than once, on one server or on several, and what keeping
   one copy would free.
2. **Not played**: titles nobody played in 90, 180 or 365 days, biggest first, but only for
   servers whose play history is long enough to say so.
3. **Started, not finished**: titles that people began and gave up on, counted per title.

Wardarr only suggests. There is no delete button, no API that deletes, and no adapter call that
removes media. The reports are a reading list for a person.

Why a tab of Library and not a place of its own: it answers the question the Library place
already asks ("what do I have"), it needs the same connections, and it is looked at a few times
a month, not daily. It sits between Statistics (what happened) and Storage (is there room),
which is the order of the question: what is there, then is it worth its room. Whether the place
gets a different order with the work of [0014](0014-watching-and-people.md) is a question for
whoever merges the two.

## Where the titles come from

The Library page already reads every file item of every library to count sizes and picture
quality. The catalog fills from that same read through an optional sink (`libraries(onTitles)`),
so there is no second pass over a server and no extra load on it. Movies are emitted page by
page. For a series, the series are read first (ids, year, date added), then the episodes add up
into them (seasons, episodes, bytes, best resolution), and the series is emitted when the pass
ends. Plex gets `includeGuids`, Jellyfin and Emby ask for `ProviderIds`, `ProductionYear` and
`DateCreated` next to the media sources.

A count replaces what the server holds: titles the count did not see again are deleted, in one
statement, once the count has finished. A count that fails keeps the old titles.

## Matching

Two titles are the same one when they share an external id (TMDb, IMDb, TVDb, scoped by kind: a
movie and a series can carry the same number), or when normalised title and year both match.
A name alone never matches: the 1998 and the 2019 film of one name stay apart. A title without
id and without year cannot be compared at all, and the page says how many there are per server.
If two titles disagree on an id of one kind, they are not merged however much else they share.
A title with two ids ties together two groups that each knew one of them.

A group is **certain** when every copy rests on an id, and **likely** when any copy joined by
name and year only. The two figures are shown apart and never added up.

The keeper of a group is the copy with the most episodes (series), then the better picture, then
the larger best version. What the others cost is their size, minus what the keeper would also
lose (extra files outside the best version count for the copy that has them). When a copy has no
known size the figure is "at least".

## Honesty about what Wardarr can see

A zero is only shown when Wardarr could have seen something. Per server:

- **Observed since**: the earlier of the day the server was connected and its oldest play, but
  not before the play-history retention cut-off, because older plays were deleted and their
  absence says nothing (unless older plays exist: imported history).
- **Match rate**: the share of its plays that could be matched to one of its titles. Series are
  matched by series name, so two series of one name on a server make both unjudged.
- A server is judged for a period only when it has observed at least that many days, at least
  half its plays match, and it has plays at all. Below that it is left out of the report and the
  page says so ("Wardarr has watched this server for only 41 days; the 90 day report starts once
  it has watched that long"). With 80% matching or better, and a known date added, an idle title
  is "certain"; otherwise "likely".
- A title added within the period is "too new to judge", not stale.
- If no server qualifies the headline says there is nothing to judge, not "nothing is stale".

"Started, not finished" counts a play as given up when it was recorded live, ended, stopped before
90% and ran for at least two minutes. A title counts when somebody gave up on it and nobody
finished it (nor finished it another time). Plays imported from older history have no trustworthy
position and never count. Only the number of distinct viewers is kept and shown, never who.

## Privacy

Admins only: every `/api/catalog` endpoint answers a viewer with 403 (a test walks them all),
and the tab is listed for admins only. A viewer never sees it. The tables hold titles, sizes and counts. Viewer names do not reach them:
the rollup reads `stream_history` and stores a number of distinct viewers, a last-played time,
and the position where plays stopped.

## Cost and scale: libraries of 50 000 items

- **Nothing on the request path scans a library or the play history.** The page reads one summary
  row (`catalog_summary`) plus pages of at most 100 rows from indexed columns.
- **Derived columns are rebuilt, not computed per request.** `idle_since` is the later of last
  play, date added and the day Wardarr began watching, so "stale in N days" is one indexed
  comparison, `idle_since <= now - N`. The hourly rollup (and one after every count) folds plays
  into the titles, finds the groups, picks keepers and writes the summary.
- **The rollup is bounded in memory** and yields to the event loop between chunks
  (`setImmediate`), so requests and the poller stay responsive. A rollup that is requested while
  one runs sets a flag and runs once more afterwards, never two at once.
- **Pages are capped at 100** and offsets at a million. A failed count or a count that was never
  made leaves the catalog as it was.
- A guard in the tests builds 50 000 titles and 30 000 plays. On the development machine: fill
  436 ms, rollup 1.9 s, a second rollup with nothing new 0.6 s; the overview in 2 ms, a page of
  titles in 11 ms, a deep sorted page in 60 ms, stale and unfinished in about 35 ms, duplicates in
  5 ms. The test fails if a query takes more than 750 ms or the rollup more than 15 s.

## Tables, retention and rollup

| Table             | Holds                                                                                                                                           | Kept                                                                                                    | Rolled up from                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `catalog_titles`  | one row per title and server: ids, name, size, picture, added; derived columns for plays, viewers, last play, given-up plays, idle since, group | until the next complete count replaces it; rows of a removed server are deleted daily (`catalog:prune`) | the library count; the derived columns from `stream_history` |
| `catalog_groups`  | one row per group of titles held more than once                                                                                                 | rebuilt by every rollup                                                                                 | `catalog_titles`                                             |
| `catalog_servers` | per server: observed since, plays, matched plays, unmatchable titles                                                                            | rebuilt by every rollup; removed with the server                                                        | `stream_history`                                             |
| `catalog_summary` | one row of numbers for the page                                                                                                                 | rebuilt by every rollup                                                                                 | the three above                                              |

So nothing here grows without bound: the titles are as many as the servers hold, the groups and
the summary are derived and replaced. The plays themselves keep the retention they already have
(Settings → history); the catalog adds no copy of them. The migration (`0015_catalog`) only adds
tables and indexes.

## Interface

One page, hand-built charts, no new dependency. A coverage strip shows each server's reach back
against the 90, 180 and 365 day marks (with the same facts in a sentence under every bar), a
treemap shows where the space goes by picture quality, and the reports use the existing ranked
bars and segment bar. Every chart has a text alternative and a keyboard equivalent (tiles and
segments are buttons), nothing depends on colour alone, motion respects reduced motion, and the
layout holds at 360 px. The list filters live in the address, so a link keeps them. Reports and
list share one set of numbers: selecting a segment or a tile filters the list below it.

## What it deliberately does not do

- It never deletes, moves or tags media, and it does not ask the *arr apps to.
- It does not sum the three reports: a title can be both duplicate and idle, so savings overlap.
- Music is not in the catalog; there is no poster view.
- It does not guess viewer identity or show who stopped watching.
