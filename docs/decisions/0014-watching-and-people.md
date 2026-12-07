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
| Home      | Is everything fine, and what do I need to do?     | Overview, Issues, Service map                                          |
| Discover  | What can I ask for, and when does it arrive?      | Browse, Requests, Calendar                                             |
| Watching  | Who is watching what, and how does it reach them? | Now, Origins, Delivery, History                                        |
| People    | Who are our viewers, and can we trust them?       | People, Devices, Signals, Automations                                  |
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

- **Pause while streaming** (a page of Library today) becomes a section of Watching → Delivery:
  bandwidth headroom and "hold downloads back while someone watches" are one idea. `/stream-pause`
  then leads there, and its guide follows. (Done in [0023](0023-delivery.md).)
- **Plays:** Watching → History owns plays; each opens with its full detail. Library → Statistics
  keeps the shared view by title and shows no names. The ranking by person is in People.
- **Why a stream converts:** the reason for a stream right now is in Now. How a client behaves
  over time (what it forces to convert, and the fix) is the page of one device, a sub-route of
  People → Devices ([0022](0022-devices.md)), which lists every device with what it plays and
  whether it is new or shared. Delivery keeps bandwidth and the mix of delivery methods and links
  to a device's page. Which formats cause it is in Quality → Converted streams. Each links to the
  others and none repeats the others' charts.
- **Something looks wrong:** Signals is the evidence and the violations log (the two sessions,
  status, who acted, what happened). Rules decide what to do and what to be told, and show what
  fired. Rules are about viewers and sessions, plus the issue stream; they appear with a media
  server, and the rest of the stack's automations stay where they are. Rules sit in People, as Automations, next to the
  signals that tell you to write one ([0029](0029-automations.md) changes this: Home answers whether
  everything is fine, and a standing instruction is not a status). A firing is a log row there, not an issue.
- **Live TV** is a kind of session: channels and tuners in Now, what was watched in History.
  Music gets **Listening** in Library, because listening is short, many and playlist-shaped and
  needs its own charts.
- **History import** is an action of Watching → History (preview, progress and rollback). It has
  one door; Settings only links to it.
- Logins (Settings → Users), viewers (People) and Seerr users stay three different things; People
  says so where they meet.

## Who sees what

People, Origins, Delivery, Signals, Automations and Converted streams are admin only, and so is every
action on a stream (message, end). Now and History show a normal user their own plays and nothing
else. Library's statistics stay shared, without names.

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

Which table answers what: the hourly rollup (one row per server and hour) answers server-wide
questions, such as bandwidth, peak streams and the mix of delivery methods, for as long as it is
kept. Questions about a person, a device or an item read the plays themselves, which are indexed by
user, device and item, so they reach back as far as plays are kept. Plays are written when
something changed and at most once a minute otherwise, with the database in WAL mode, which is what
a Pi on an SD card needs. Music has no per-minute samples: tracks are short and many (about 60 000
a month for 40 users), so Listening keeps plays per track and sums by album and day. Reading
sessions every 60 seconds can miss a very short play; the optional webhook of a server closes
that gap.

Retention and what depends on it: plays imported from older history are exempt from the retention
of live plays, and violations and standing are their own records that do not go when a play does.
Player addresses are kept in full for 30 days; the place they resolve to (country, region, city,
network) stays with the play.

For 40 users and three servers that is about 1 000 plays and 45 000 sample rows a month (plays of about 45 minutes), small
beside the history table a million plays would make. Queries over history read the hourly rollup
or an indexed range (user, device, item and start time have indexes), never a full scan on the
request path. Without a location database Origins and the location signals say so and still show
everything that does not need a place. Imports run in the background in batches of a few thousand
rows, below the rate of live capture, and one writer at a time.
