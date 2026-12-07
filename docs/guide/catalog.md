# Catalog

**Library → Catalog** shows what your media servers hold and helps you decide what is worth
looking at. It is for admins. Wardarr only suggests: it never deletes anything, and nothing on the
page can.

The page opens with one figure: how much space is taken by titles **nobody has played** in the
chosen period, **as far as Wardarr saw**. Next to it is **how far back Wardarr can see** for each
media server. That matters: "nobody played this in half a year" is only true if Wardarr was
watching for half a year. A title held on two servers counts once.

"Not played" is a statement about plays, not a promise that a title is safe to delete. Children's
and seasonal titles, and other apps that use the server (a second household, a kiosk), can matter.
The page says "check before deleting" in the head of the list.

A title can be in more than one report (an extra copy that nobody plays, say), so the figures
overlap. They are **not added up**.

## What could be freed

### Extra copies

Titles that exist more than once: on one server (a 1080p copy and a 4K copy in two libraries), or
on several. Wardarr matches them by TMDb, IMDb or TVDb id. When a copy has no id it falls back to
name **and** year together, never to the name alone, so two films of one name from different years
stay apart. Titles with neither an id nor a year cannot be compared; the page counts them (under
**How sure is this?**).

- **Same id, same library of one server**: the copies are files of their own. This is the figure in
  the head.
- **Not counted**: copies in other libraries or on other servers (they may be the same files seen
  twice), and anything matched by name and year only, or one film a server keeps in several
  versions on purpose. Both are named under the head, never added to it.

**Different editions or languages share an id** (a director's cut, an extended cut, 3D, a German
dub), so check before deleting even a copy in the same library.

For each group you see which copy Wardarr would keep (for a series the most complete one, then the
better picture, then the larger file), which are extra, and which are "best copy elsewhere". A size
shown as "At least" means a copy had no size from its server, or only some of its files had.

### Titles to look at

One card with two views.

**Not played.** Titles nobody played for 90, 180 or 365 days, biggest first. Choose the **time
range**; it starts on 365 days. The head says how many titles, and how many more look unplayed with
less certainty. A title held on several servers is listed once, on the copy Wardarr would keep, with
"also on" the other servers and what their copies take: that is only freed if they are separate
files.

A server is only judged when Wardarr has watched it for that long and can match its plays to
titles. Otherwise the list leaves it out and tells you why, for example "Wardarr has watched this
server for only 41 days; the 90 day period starts once it has watched that long". If no server
qualifies there is no list, and the page says that instead of showing a zero. A title held on
several servers is judged only if **every** one of them is judged.

A title is judged as a **title**: if another copy of it, on another server, was played later, that
play counts, and the row says where. A title that arrived within the period counts as too new, not
as unplayed. A title that shares its name with another title on the same server is not judged (the
play history only records names), and is not listed as unplayed either.

**Started, not finished.** Titles somebody began and gave up on, where nobody finished them. A
play counts as given up when it stopped before 90% after at least **two minutes** (a shorter one is
a glance and is ignored). Each person is counted once per title, however often they started it.
Wardarr shows how many people stopped, and for a film about where; for a series it says that no
episode was finished. It counts people, never names them. Plays imported from older history are
left out, because they carry no reliable position. The head counts the titles that **two or more**
people gave up on; a title one person gave up on is one viewer's taste, not a verdict.

## Two things one step down

**Where the space goes.** A treemap of the space by picture quality, with a legend that names every
part with its size and share. Select a tile or a legend entry to list those titles; select it again
to clear. Small parts fold into "Other". Titles without a size from their server are not in it, and
the page says how many.

**How sure is this?** What the figures rest on:

- A title is called not played with more confidence ("sure") only when its server was watched for
  the whole period, **at least 95%** of that server's plays matched a title (below **50%** the server
  is left out altogether), and the date it was added is known. The match rate covers the server's
  whole history, not one period or one title. Anything between is "less sure".
- Where each title stands for the period, as a bar.
- What each server tells Wardarr: which facts it reports (size, picture quality, year, ids, date
  added) and which are missing or partial. A server that reports no sizes gives lower numbers; one
  without ids gets fewer matches.
- That selecting a server in the history strip shows only it in the not played list and in the list
  of all titles. The figure at the top stays for all servers.

## The list of all titles

Everything the servers hold, filtered and sorted on the server and loaded 8 at a time, so a library
of tens of thousands stays quick. Search by title; under **Filters**, narrow by server, type,
picture quality, library and play status, and sort by title, size, date added, last played or year.
"No play recorded" means exactly that: no play in the history Wardarr has, which says little for a
server it has only just started watching. The filters are in the address, so a link keeps them (and
the panel opens when one is set).

The sizes here count **every version** of a film, so a server's total can be larger than on
Library → Statistics, which counts the first version only.

## How it stays fresh

The catalog is filled by the same check that fills Library → Statistics (every few hours, and with
**Check now**), so it costs a media server nothing extra. **Check now** reads the libraries again,
says "Checking…" until the numbers are in, then "Checked just now.". Plays are folded in every hour
and after every check. A first check of a very large library takes some minutes; the page says so
and fills in by itself. A server with no titles (empty, or only music) is checked like any other
and the page does not wait for it. Removing or switching off a server updates the figures at once.

A check only removes titles when it is whole and believable. If a batch could not be stored, if the
library had more pages than Wardarr reads, or if the server suddenly reports fewer than half of the
titles it had (a library scan in progress, say), Wardarr keeps the earlier list and the page says
"as of <date>" for that server. A server that really did shrink is believed when the next check
finds about the same number again. A library cut short at the page limit keeps the sizes of its
series from the last whole read.

Wardarr keeps only the titles currently on the servers, as numbers and names of titles: no viewer
names. The reasoning, limits and what is kept are in
[decision 0021](../decisions/0021-catalog.md).

## What it does not cover

- Music is not in the catalog.
- There is no poster view.
- A series is matched to its plays by name; two series of one name on a server cannot be told
  apart, so neither is judged.
- A server that was switched off for a while looks watched for that time: the observed days are
  counted from the first time Wardarr read its libraries.
- The "days more room" line is an estimate from how fast a disk filled lately.
