# 0021: Catalog, duplicates and stale content

Status: accepted

## What it is for

Library → **Catalog** answers "what do I have, and what is worth keeping?". It is for admins only.
It lists what the media servers hold (movies, series with their season and episode counts) with
the sizes and picture quality Wardarr already knows, and it puts three reports in front of the
list. Each report starts with the decision (how much space, how sure Wardarr is), then shows the
evidence:

1. **Held twice**: titles that exist more than once, on one server or on several, and what
   deleting the extra copies would free.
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

The Library page counts the first version of each film (`Media[0]`); the catalog counts every
version of it, so its totals can be larger than the Library page's. That is on purpose: the
catalog is about what is on disk.

### A count may delete only when it is whole and believable

Each count of a server gets a number (a per-server counter, not a clock: a clock that jumps back
must not make a new title look older than the count that missed it). Every title carries the
number of the count that last saw it. When a count ends, what it did not see is deleted, in one
statement, but only if the count is **whole and believable**. It is not (the old titles stay, the
page says "as of <date>" for that server and why) when

- **a batch could not be stored** (a busy database, a throwing batch): the sink sets a flag, so
  the hole is never mistaken for titles that left the server;
- **the adapter ran out of pages** (`MAX_LIBRARY_PAGES`, 200 pages of 500 per library): the
  library reports `truncated`, the count is partial, nothing is deleted, and the page says so;
- **it found fewer than half the titles of the last accepted count**, unless that count held 20
  titles or fewer. A server that answers 200 with an empty or short list (a scan in progress, a
  permissions glitch) must not empty the catalog. The same finding on the very next count is
  believed: a server that really is that small now says so twice. An empty server is therefore
  taken over after two empty counts in a row.

A count that fails altogether keeps the old titles and marks the server as failed.

## Matching

Two titles are the same one when they share an external id (TMDb, IMDb, TVDb, scoped by kind: a
movie and a series can carry the same number), or when normalised title and year both match.
A name alone never matches: the 1998 and the 2019 film of one name stay apart. A title without
id and without year cannot be compared at all, and the page says how many there are per server.
If two titles disagree on an id of one kind, they are not merged however much else they share.
A title with two ids ties together two groups that each knew one of them.

A group is **certain** when every copy rests on an id, and **likely** when any copy joined by
name and year only. A film one server holds in several versions is its own class (`versions`):
that is deliberate, so it is shown apart as something to check, not as a duplicate.
**Different editions or languages (a director's cut, an extended cut, 3D, a German dub) share an
id**, so even a certain group needs a look before anything is deleted; the page and the guide say so.

### What "frees" means, and what it does not

The keeper of a group is the copy with the most episodes (series), then the better picture, then
the larger best version.

A _place_ is one library of one server. Only a copy in the same place as a better one is counted
as freed: those are files of their own. The best copy of **another place** (another server, or
another library of the same server) may be the same files seen twice (two servers pointing at one
folder, two libraries over one folder). It is shown as "also on <server>, may be the same files"
and its bytes are kept out of the headline, under a separate label ("if separate files"). The
summary keeps the split by id, by name and by versions, with the number of groups on more than
one server. When a copy has no known size the figure is "at least".

## Honesty about what Wardarr can see

A zero is only shown when Wardarr could have seen something. Per server:

- **Observed since**: the earlier of the day Wardarr first read the server's libraries and its
  oldest play, but not before the play-history retention cut-off, because older plays were
  deleted and their absence says nothing (unless older plays exist: imported history). It is not
  the day the server was added: a server that was added months ago and disabled or unreachable
  would otherwise count as watched all that time. A server that is later switched off for a
  while is not told apart from one that was quiet; the observed days are an upper bound.
- **Match rate**: the share of its plays that could be matched to one of its titles. Series are
  matched by series name, so two series of one name on a server make both unjudged.
- A server is judged for a period only when it has observed at least that many days, at least
  **50%** of its plays match, and it has plays at all. Below that it is left out of the report
  and the page says so. A title is "certain" only from **95%** matched plays and with a known date
  added (one play in twenty unmatched is the most we are willing to leave to chance, and series
  are matched by name only); otherwise it is "likely". The head of the report prints the actual
  rate and observed days per server, so the claim can be checked.
- A title added within the period is "too new to judge", not stale.
- If no server qualifies the headline says there is nothing to judge, not "nothing is stale".
- A title is judged as a **title**, not as a copy: when another copy in its group (on another
  server) was played later than this one, that play counts. The film played on Plex is not "not
  played" on its Jellyfin mirror. The row says where it was last played and which servers also
  hold it, and links to the group.

"Started, not finished" counts a play as given up when it was recorded live, ended, stopped before
90% and ran for at least two minutes (a shorter one is a glance). A title counts when somebody
gave up on it and nobody finished it (nor finished it another time). Viewers are counted once
each, so one person starting a title five times is one viewer. Plays imported from older history
have no trustworthy position and never count. Only the number of distinct viewers is kept and
shown, never who. The headline counts the titles given up on by **two or more** people; one
abandoned play is one person's taste, and is shown apart as such.

### Certain and likely are never added

The headline of every report is its certain part. The likely part is named next to it ("plus X to
check") and never added to it. The three reports overlap (a title can be a duplicate and idle at
the same time), so their figures are not added up either; the hero shows the larger of the
two certain figures it can name (the extra copies, or the titles unplayed for the chosen period)
as "at least", which is a lower bound of the union, and says the figures overlap. The page opens
on 365 days: children's and seasonal titles may be played once a year.

## Privacy

Admins only: every `/api/catalog` endpoint answers a viewer with 403 (a test walks them all),
and the tab is listed for admins only. A viewer never sees it. The tables hold titles, sizes and counts. Viewer names do not reach them:
the rollup reads `stream_history` and stores a number of distinct viewers, a last-played time,
and the position where plays stopped.

## Cost and scale: libraries of 50 000 items

- **Nothing on the request path scans a library or the play history.** The page reads one summary
  row (`catalog_summary`) plus pages of at most 100 rows from indexed columns.
- **Derived columns are rebuilt, not computed per request.** `idle_since` is the later of last
  play (of the title, on any server of its group), date added and the day Wardarr began watching,
  so "stale in N days" is one indexed comparison, `idle_since <= now - N`. The hourly rollup (and
  one after every count, and one when a server is removed, switched off or on) folds plays into
  the titles, finds the groups, picks keepers and writes the summary.
- **The rollup is bounded in memory and works in slices.** Titles are read 5 000 at a time and
  written 2 000 at a time, each slice its own transaction, with a turn for the event loop
  (`setImmediate`) between slices. The summary is written last, in one transaction, so the page
  never shows a half-finished rollup as numbers. The plays are read by three grouped statements;
  each is one synchronous call that runs over the plays of one kind and keeps the loop for as long
  as it takes: the index `stream_history_catalog` (media type, server, title, user) lets it read in
  grouping order, and a play history of hundreds of thousands of rows is a fraction of a second
  per statement, but it is not "yielding" inside a statement. A rollup that is requested while one
  runs sets a flag and runs once more afterwards, never two at once.
- **Pages are capped at 100** and offsets at a million. A failed count or a count that was never
  made leaves the catalog as it was.
- A guard in the tests builds 50 000 titles and 30 000 plays and fails if a query takes more than
  750 ms or the rollup more than 15 s. The timings are printed by the test.

## Tables, retention and rollup

| Table             | Holds                                                                                                                                           | Kept                                                                                                 | Rolled up from                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `catalog_titles`  | one row per title and server: ids, name, size, picture, added; derived columns for plays, viewers, last play, given-up plays, idle since, group | until the next whole count replaces it; rows of a removed server are deleted at once and again daily | the library count; the derived columns from `stream_history` |
| `catalog_groups`  | one row per group of titles held more than once                                                                                                 | rebuilt by every rollup                                                                              | `catalog_titles`                                             |
| `catalog_servers` | per server: observed since, plays, matched plays, unmatchable titles, count number, first count, last good count and how the latest ended       | rebuilt by every rollup (the count bookkeeping by the counts); removed with the server               | `stream_history`, the counts                                 |
| `catalog_summary` | one row of numbers for the page                                                                                                                 | rebuilt by every rollup                                                                              | the three above                                              |

So nothing here grows without bound: the titles are as many as the servers hold, the groups and
the summary are derived and replaced. The plays themselves keep the retention they already have
(Settings → history); the catalog adds no copy of them. The migration (`0019_catalog`) adds tables
and indexes, and one index on `stream_history`.

## Interface

One page, hand-built charts, no new dependency. A coverage strip shows each server's reach back
against the 90, 180 and 365 day marks (with the same facts in a sentence under every bar; a mark
reached is a filled dot, not a colour), a treemap shows where the space goes by picture quality
with a text legend under it (every part a button doing what its tile does), and the reports use
the existing ranked bars and segment bar. Every chart has a text alternative and a keyboard
equivalent, nothing depends on colour alone, motion respects reduced motion, and the layout holds
at 360 px. The list filters live in the address, so a link keeps them; a filter no control shows
gets a removable line of its own. Reports and list share one set of numbers: selecting a segment
or a tile filters the list below it.

## What it deliberately does not do

- It never deletes, moves or tags media, and it does not ask the *arr apps to.
- It does not sum the three reports: a title can be both duplicate and idle, so savings overlap.
- Music is not in the catalog; there is no poster view.
- It does not guess viewer identity or show who stopped watching.
