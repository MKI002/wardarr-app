# Catalog

**Library → Catalog** shows what your media servers hold and helps you decide what is worth
keeping. It is for admins. Wardarr only suggests: it never deletes anything, and nothing on the
page can.

The page opens with the total size, how it splits into movies and series, and **how far back
Wardarr can see** for each media server. That last part matters: "nobody played this in half a
year" is only true if Wardarr was watching for half a year.

## The three reports

Each report starts with a sentence you can act on, says how sure it is, and shows the evidence
below.

### Held twice

Titles that exist more than once: on one server (a 1080p copy and a 4K copy in two libraries),
or on several. Wardarr matches them by TMDb, IMDb or TVDb id. When a copy has no id it falls back
to name **and** year together, never to the name alone, so two films of one name from different
years stay apart. Titles with neither an id nor a year cannot be compared; the page counts them.

- **Certain**: the copies share an id.
- **Likely**: at least one copy matched only by name and year. Check these yourself.

For each group you see which copy Wardarr would keep (for a series the most complete one, then
the better picture, then the larger file), what the others cost, and, where Wardarr knows how
fast a disk fills, how many days of room that buys. A size shown as "At least" means a copy
had no size from its server.

### Not played

Titles nobody has played for 90, 180 or 365 days, biggest first. Choose the period at the top.
The bar splits the space into played recently, added too recently to judge, not played (certain),
not played (likely) and cannot judge.

A server is only judged when Wardarr has watched it for that long and can match its plays to
titles. Otherwise the report leaves it out and tells you why, for example "Wardarr has watched
this server for only 41 days; the 90 day report starts once it has watched that long". If no
server qualifies there is no report, and the page says that instead of showing a zero.

A title that arrived within the period counts as too new, not as unplayed. Select a segment of
the bar to list those titles below.

### Started, not finished

Titles somebody began and gave up on (stopped before 90% after at least two minutes), where
nobody finished them. Wardarr shows how many people stopped and about where. It counts people,
never names them. Plays imported from older history are left out, because they carry no reliable
position.

## Where the space goes

A treemap of the space by picture quality. Select a tile to list those titles. Titles without a
size from their server are not in it, and the page says how many.

## The list

Everything the servers hold, filtered and sorted on the server and loaded 25 at a time, so a
library of tens of thousands stays quick. Filter by server, type, picture, library and play
status, search by title, sort by title, size, date added, last played or year. The filters are in
the address, so a link keeps them. Select a server in the coverage strip to focus the reports and
the list on it.

## What each server tells Wardarr

Under the coverage strip, a short note per server says which facts it reports (size, picture
quality, year, ids, date added) and which are missing or partial. A server that reports no sizes
gives lower numbers; one without ids gets fewer certain matches.

## How it stays fresh

The catalog is filled by the same count that fills Library → Statistics (every few hours, and
with **Count now**), so it costs a media server nothing extra. Plays are folded in every hour and
after every count. A first count of a very large library takes some minutes; the page says so and
fills in by itself.

Wardarr keeps only the titles currently on the servers, as numbers and names of titles: no
viewer names. The reasoning, limits and what is kept are in
[decision 0017](../decisions/0017-catalog.md).

## What it does not cover

- Music is not in the catalog.
- There is no poster view.
- A series is matched to its plays by name; two series of one name on a server cannot be told
  apart, so neither is judged.
