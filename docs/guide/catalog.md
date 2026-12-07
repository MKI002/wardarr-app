# Catalog

**Library → Catalog** shows what your media servers hold and helps you decide what is worth
looking at. It is for admins. Wardarr only suggests: it never deletes anything, and nothing on the
page can.

The page has three parts, as tabs under the title: **What to free**, **Where the space goes**
and **All titles**. It opens on the first, and the tab is in the address (`view`), so a link
keeps it.

What to free opens with one figure: how much space is taken by titles **nobody has played** in
the chosen period, **as far as Wardarr saw**. Next to it is **how far back Wardarr can see** for
each media server, and under both a bar of where the space stands. That matters: "nobody played
this in half a year" is only true if Wardarr was watching for half a year. A title held on two
servers counts once, and the bar adds up on that same basis: what sits in the copies on other
servers is named under it and is not in the bar. When none of the unplayed titles is certain, the
lead says so plainly and gives the number of titles (and their size) that look unplayed but with
less certainty, instead of a zero.

**A server picked in the strip applies to everything below it**: the not played and not finished
lists, the extra copies, the cut of where the space goes and the list of all titles. The figure at
the top, its period and the bar stay for all servers, and say so while a server is picked. A
removable chip ("Showing: Jellyfin") marks every part that follows the pick. Select the server
again, or the chip, to go back to all of them. If the picked server has too little history for the
period, the list says how much it has and offers a shorter period or all servers.

The **time range** (90, 180 or 365 days) sits with the figure it changes; it starts on 365 days and
is in the address (`days`).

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

The figure in the head is only what Wardarr is sure is files of their own: copies with the same id
in the **same library of one server**. Everything else is named under the head and never added to
it:

- copies in other libraries or on other servers (they may be the same files seen twice),
- a series whose copies do not hold the same episodes (a copy may have episodes the one to keep
  lacks; each copy shows its seasons and episodes),
- anything matched by name and year only, and one film a server keeps in several versions on
  purpose.

**Different editions or languages share an id** (a director's cut, an extended cut, 3D, a dubbed
version), so check before deleting even a copy in the same library. Two entries in one library may also
be **hardlinks** of one file: deleting one then frees nothing.

For each group you see which copy Wardarr would keep (for a series the most complete one, then the
better picture, then the larger file; when two copies are otherwise alike, the one somebody played,
the most recent first), which are extra, and which are the best copy in another library or on
another server ("elsewhere"), with the library, seasons and episodes, picture and last play of
each. The caveat that those may be the same files is said once per card, not on every copy. A size shown as "At least" means a
copy had no size from its server, or only some of its files had. If a server could only be read in
part at the last check, the card says its copies may be missing here.

### Titles to look at

One card with two views ("Not played" and "Not finished").

**Not played.** Titles nobody played for 90, 180 or 365 days, biggest first. Choose the **time
range**; it starts on 365 days, and it is in the address (`days`). The lead above the list names
the period you chose and says "no play" only of the titles Wardarr is sure of; the ones it is less
sure of are named apart, and the lead never contradicts the history strip. The line above the list
says how long Wardarr has watched, once;
a row says only what is its own (its size, a last play, "less sure"). How many titles it is, and how
many more look unplayed with less certainty, is in the figure at the top and in the line under the
head. A title held on several servers is listed once, on the copy Wardarr would keep, with "also on"
the other servers and what their copies take: that is only freed if they are separate files. Ask
for one server and every idle copy on it is listed, so a mirror whose twin is the copy to keep
elsewhere is not missing.

**How long clearing them lasts.** Under the lead is one line about the disk, given only where
Wardarr can really tell. It takes the titles it is _sure_ are unplayed, groups them by the
library they sit in, and finds the disk of each library: the library's folders (from the media
server) must be the same folder as, inside, or around a root folder one of your Radarr, Sonarr or
Lidarr apps reports for exactly one disk. Then it sets their size against how fast Storage sees
that disk fill: "frees about 100 GB on /data: about 3 days at the 31 GB a day it is filling". For a
disk that is not filling, or that Storage has not watched long enough, or that is full, it says
that instead and gives no days. Days need at least a week of history on the disk, and say "at
least" when some titles have no size. The folders are matched by name, so two hosts that use the
same path (a media server on one machine, an *arr app on another, both with `/media/movies`) look
like one disk: the line says to check that it is the disk you mean. For a library whose disk it cannot tell (the media server and the
*arr app call the folder differently, or it spans two disks) it says the size sits on an unknown
disk and links to Storage; it never shows a confident number it does not have.

A server is only judged when Wardarr has watched it for that long and can match its plays to
titles. Otherwise the list leaves it out; the history strip says why in one line under the server
(for example "37 days of plays seen"). If no server qualifies there is no list, and the page says
that instead of showing a zero. A title held on several servers is judged only if **every** one of
them is judged.

A title is judged as a **title**: if another copy of it, on another server, was played later, that
play counts, and the row says where. A title that arrived within the period counts as too new, not
as unplayed (for a title on several servers the newest arrival of any copy counts; a series' date
added is the series item's own, not its newest episode). A title that shares its name with another
title on the same server is not judged (the play history only records names), and is not listed as
unplayed either.

**Started, not finished.** Titles somebody began and gave up on, where nobody finished them. A
play counts as given up when it stopped before 90% after at least **two minutes** (a shorter one is
a glance and is ignored). Each person is counted once per title, however often they started it.
Wardarr shows how many people stopped, and for a film about where; for a series it says that no
episode was finished. A title given up on one server and finished on another counts as finished, and
a title held twice counts once. It counts people, never names them. Plays imported from older history are
left out, because they carry no reliable position. The head counts the titles that **two or more**
people gave up on; a title one person gave up on is one viewer's taste, not a verdict.

## Where the space goes, and how sure the figures are

**Where the space goes.** A treemap of the space, which you can cut five ways: by **picture
quality**, **codec**, **decade**, **type** (film or series) and **genre**. Each cut has a caption
that states what it shows ("1080p takes 58% of the space"), and a legend that names every part
with its number of titles (a tile carries its size and share). Select a tile or a legend entry to list those titles in
All titles; select it again to clear. Small parts fold into "Other". Titles without a size from
their server are not in it, and the page says how many; so for the cut by decade or genre, how
many have no year or no genre. In the cut by genre a title with several genres counts in each of
them (the caption says so), so those shares add up to more than the whole. The cut follows the server
you picked.

**How sure is this?** What the figures rest on:

- A title is called not played with more confidence ("sure") only when its server was watched for
  the whole period, **at least 95%** of that server's plays matched a title (below **50%** the server
  is left out altogether), and the date it was added is known. The match rate is measured over the
  last year's plays, not one period or one title, so titles that left the library long ago do not
  spoil it. Anything between is "less sure".
- What each server tells Wardarr: which facts it reports (size, picture quality, year, ids, date
  added) and which are missing or partial. A server that reports no sizes gives lower numbers; one
  without ids gets fewer matches.

## The list of all titles

Everything the servers hold, filtered and sorted on the server and loaded in pages of a bounded
size, so a library of tens of thousands stays quick. Search by title; under **Filters**, narrow by
server, type, library, picture quality, **codec**, **genre**, **year** (from and to), **smallest
size**, **added within** (the last 30, 90 or 365 days, or longer ago) and play status, and sort by
title, size, date added, last played, year or how many gave up on it. "No play recorded" means
exactly that: no play in the history Wardarr has, which says little for a server it has only just
started watching. The filters are in the address, so a link keeps them (and the panel opens when
one is set). A search that finds nothing says so by name (No title named "x") when it is the only
filter in use.

**List or posters.** The toggle next to the search switches between the list and a grid of
posters, with the same filters, sorting and paging. A poster is fetched by Wardarr from the media
server the title is on, with the server's own token, so no poster site learns what you browse and
the server's address and token never reach the browser. Images load lazily; a title whose server
has no poster, or cannot be reached, shows a tile with its name and year. The grid is reachable by
keyboard and holds at 360 px. The layout is in the address (`layout=poster`).

**Genres** come from the media server (Jellyfin and Emby `Genres`, Plex's `Genre` tags), read in
the same pass as the rest, up to eight per title. A server that lists none leaves a title without
a genre; the page counts those, and does not guess.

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
"as of <date>" for that server, under it on the history strip and as a note on the lists that may be
missing its copies. A server that really did shrink is believed when the next check finds about the
same number again; an empty answer is never believed for a catalog of more than 20 titles. A library
cut short at the page limit keeps the sizes of its series from the last whole read: the limit is a
property of that server and library, so the page keeps saying so.

Wardarr keeps only the titles currently on the servers, as numbers and names of titles: no viewer
names. The reasoning, limits and what is kept are in
[decision 0025](../decisions/0025-catalog.md).

## What it does not cover

- Music is not in the catalog.
- Days of room are given only where the disk of a library is known; see "How long clearing them
  lasts".
- A series is matched to its plays by name; two series of one name on a server cannot be told
  apart, so neither is judged.
- A server that was switched off for a while looks watched for that time: the observed days are
  counted from the first time Wardarr read its libraries.
