# Catalog

**Library → Catalog** shows what your media servers hold and helps you decide what is worth
keeping. It is for admins. Wardarr only suggests: it never deletes anything, and nothing on the
page can.

The page opens with the one figure Wardarr is sure about (how much could be freed), what it rests
on, how much the servers hold in all, and **how far back Wardarr can see** for each media server.
That last part matters: "nobody played this in half a year" is only true if Wardarr was watching
for half a year.

A title can be in more than one report (a duplicate that nobody plays, say), so the figures of the
reports overlap. They are **not added up**; the figure at the top is the larger of the two certain
ones, which is a floor, not a sum.

## The three reports

Each report starts with a sentence you can act on and one line of what it rests on, and shows the
evidence below. **Certain** and **likely** are never added: the headline is the certain part, and
the likely part is named next to it ("plus X to check").

### Held twice

Titles that exist more than once: on one server (a 1080p copy and a 4K copy in two libraries),
or on several. Wardarr matches them by TMDb, IMDb or TVDb id. When a copy has no id it falls back
to name **and** year together, never to the name alone, so two films of one name from different
years stay apart. Titles with neither an id nor a year cannot be compared; the page counts them.

- **Certain**: the copies share an id.
- **To check**: at least one copy matched only by name and year, or one film a server keeps in
  several versions on purpose.

**Different editions or languages share an id** (a director's cut, an extended cut, 3D, a German
dub), so check before deleting even a certain duplicate.

**What counts as freed.** Only copies in the _same library of the same server_ as a better one.
A copy on another server, or in another library, may be the same files seen twice (two servers
that read one folder), so it is listed as "best copy elsewhere", its bytes are shown apart ("if
separate files") and they are not in the headline. For each group you see which copy Wardarr
would keep (for a series the most complete one, then the better picture, then the larger file),
which are surplus, and which are "elsewhere". A size shown as "At least" means a copy had no size
from its server.

### Not played

Titles nobody has played for 90, 180 or 365 days, biggest first. Choose the **time range** at the
top; it starts on 365 days, because children's and seasonal titles may be played only once a year.
The bar splits the space into played recently, added too recently to judge, not played (certain),
not played (to check) and cannot judge.

A server is only judged when Wardarr has watched it for that long and can match its plays to
titles. Otherwise the report leaves it out and tells you why, for example "Wardarr has watched
this server for only 41 days; the 90 day report starts once it has watched that long". If no
server qualifies there is no report, and the page says that instead of showing a zero.

**How sure is "certain"?** The line under the headline prints, per server, how many days Wardarr
watched and what share of its plays it could match to a title. Certain needs **at least 95%** of
the plays matched (below **50%** the server is left out altogether) and a known date added;
anything between is "to check". Series are matched to plays by name only, so two series of one
name on a server are not judged.

A title is judged as a **title**: if another copy of it, on another server, was played later, that
play counts, and the row says where ("played on Plex 3 months ago", "also on Plex", a link to the
group). A title that arrived within the period counts as too new, not as unplayed. Select a
segment of the bar to list those titles below.

### Started, not finished

Titles somebody began and gave up on, where nobody finished them. A play counts as given up when
it stopped before 90% after at least **two minutes** (a shorter one is a glance and is ignored).
Each person is counted once per title, however often they started it. Wardarr shows how many
people stopped and about where, and it counts people, never names them. Plays imported from older
history are left out, because they carry no reliable position.

The headline counts the titles that **two or more** people gave up on. A title one person gave up
on is shown apart: that is one viewer's taste, not a verdict.

## Where the space goes

A treemap of the space by picture quality, with a legend under it that names every part with its
size and share. Select a tile or a legend entry to list those titles; select it again to clear.
Small parts fold into "Other". Titles without a size from their server are not in it, and the page
says how many.

## The list

Everything the servers hold, filtered and sorted on the server and loaded 15 at a time, so a
library of tens of thousands stays quick. Filter by server, type, picture, library and play
status, search by title, sort by title, size, date added, last played or year. "No play recorded"
means exactly that: no play in the history Wardarr has, which says little for a server it has
only just started watching. The filters are in the address, so a link keeps them. Select a server
in the coverage strip to focus the reports and the list on it.

The sizes here count **every version** of a film, so a server's total can be larger than on
Library → Statistics, which counts the first version only.

## What each server tells Wardarr

Under the coverage strip, a short note per server says which facts it reports (size, picture
quality, year, ids, date added) and which are missing or partial. A server that reports no sizes
gives lower numbers; one without ids gets fewer certain matches.

## How it stays fresh

The catalog is filled by the same check that fills Library → Statistics (every few hours, and
with **Check now**), so it costs a media server nothing extra. Plays are folded in every hour and
after every check. A first check of a very large library takes some minutes; the page says so and
fills in by itself. Removing or switching off a server updates the figures at once.

A check only removes titles when it is whole and believable. If a batch could not be stored, if
the library had more pages than Wardarr reads, or if the server suddenly reports fewer than half
of the titles it had (a library scan in progress, say), Wardarr keeps the earlier list and the page
says "as of <date>" for that server. A server that really did shrink is believed when the next
check says the same.

Wardarr keeps only the titles currently on the servers, as numbers and names of titles: no
viewer names. The reasoning, limits and what is kept are in
[decision 0021](../decisions/0021-catalog.md).

## What it does not cover

- Music is not in the catalog.
- There is no poster view.
- A series is matched to its plays by name; two series of one name on a server cannot be told
  apart, so neither is judged.
- A server that was switched off for a while looks watched for that time: the observed days are
  counted from the first time Wardarr read its libraries.
