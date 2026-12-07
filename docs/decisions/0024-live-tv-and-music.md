# 0024: Live TV and music

Status: accepted

## The question, and where it lives

Two questions that a film-shaped page cannot answer:

- Music: _what does the household listen to, when, and for how long at a time?_
- Live TV: _which channels are watched, when, and are the tuners enough?_

They are two pages of **Watching** (after Delivery): **Live TV** and **Music**, admin only, with a media
server connected. Not a filter on Statistics, and not one page for both.

- **Not Library → Statistics.** Statistics is about content and capacity: what was watched out of what you
  have. A song is not a title you own the way a film is, a channel is not a file, and the useful answers
  (a rhythm, a session, a tuner) are about behaviour over time. Watching is where behaviour lives
  ([0014](0014-watching-and-people.md)).
- **Not one combined page.** The two share almost nothing but a week-shaped picture: music asks for sessions
  and artists, live TV asks for channels and tuners. Joined, each would carry the other's empty state,
  and the page would have no single answer to lead with. The Watching row already scrolls on a phone; two
  more short names fit.
- **Statistics stops counting them.** Before this change a track or a channel stay was a "play" in
  Statistics, the plays-per-day chart, Most watched, Plays per person and Last plays. Music is many short
  plays and live TV is one long stay, so a household that left the radio on had the busiest day of the year.
  Now Statistics counts films and shows only, says so ("Not counted here: 84 h 46 min of music and
  70 h 20 min of live TV", with a link for admins to the two pages), and the rollups of films
  ([0015](0015-session-capture.md)) are unchanged. Nothing was deleted: the plays are still in
  `stream_history`, only the questions changed.
  Delivery ([0023](0023-delivery.md)) still counts every stream, because a radio stream and a channel
  use the upload like any other; it is about the line, not the content.

## The obvious implementation, and why this one is better

**The obvious implementation** adds `track` and `live` to the list of things Statistics counts, or adds a type
filter to it, and shows plays per day and top titles. For music that is the wrong shape: a ten-track
playlist is ten plays and one evening, so "plays per day" measures how many songs are short, and "top title"
ranks the one-hit track over the album that carried the whole week. For live TV a "play" is a stay on a channel
that lasts as long as the television is on, and the question that matters (are the tuners enough?) is not
the number of streams at all, because viewers of one channel share one tuner (Plex does this itself; on Jellyfin and Emby it depends on the tuner host sharing a stream, so there the demand can be understated).

**This one** measures what the thing is:

- Music is **listening time** and **sittings** (a run of tracks by one account on one server, ended by a pause of
  more than 30 minutes). The page shows the week as ridges (weekday by hour), how long a sitting lasts
  (a dot histogram: 10 minutes on the way to work, two hours at a desk), how much of what was played was new to
  that account, and artists, albums and tracks ranked by time listened.
- Live TV is **channels** (by time watched) and **different channels at once** per day against the tuners the
  server reports. The page says on how many days every tuner was in use, and says nothing of the kind when the
  server does not say how many tuners it has.

Each chart leads with its finding as a sentence ("Mothlight Quartet fills 36 % of all listening",
"Live TV peaks on Tue from 19:00 to 20:00").

## Capture: what was stored, and what changed

Capture ([0015](0015-session-capture.md)) already wrote a play per session id, with `media_type` and the
item (title, artist as `grandparent_title`, album as `parent_title`) for tracks. What was wrong:

- Live TV did not exist as a kind. A Jellyfin or Emby channel stream arrived as `movie`/`episode`/`other`,
  and every programme change on a channel looked like a new title, so a night's viewing was a dozen "plays".
  Plex marked it with a `live` flag the mapper ignored.
- Nothing recorded how many channels ran at once, so the tuner question had no data past the 14 days that
  per-minute samples are kept.

What now happens:

- `media_type` gains the value **`live`** (alongside `movie`, `episode`, `track`, `other`). The play of a live
  stay is named by its **channel**: `title` is the channel and `channel` is a new column holding it, so a
  programme change inside one stay is not a new play (the programme is the subtitle and changes in place).
  Jellyfin and Emby read `TvChannel`/`LiveTvChannel` and, for a programme, `ChannelName`; Plex reads the
  `live` flag and the channel title or call sign from the first media.
- A stream whose channel the server did not name is a live play with `channel` null. It is counted as a
  channel of its own for concurrency (so it can only make the number higher, never hide demand) and the report
  says the number is "at most".
- Tuners are read **on demand**, not stored: the optional adapter method `liveTv()` returns
  `{ tuners: number | null, atLeast: boolean }`. Jellyfin and Emby sum `TunerHosts[].TunerCount`; Plex sums
  the tuners of its DVR devices. A host that reports no count or zero makes the sum a floor (`atLeast`); no
  counts at all is `null`. The read goes through the connection's instance gate (rate limit and backoff) and is
  remembered for 60 seconds; a failed read is not remembered.

## Honesty rules

- **Unknown stays unknown, never zero.** Tuners have three states: known (`count`, or "at least `count`"),
  unknown (the server does not say) and unreachable (asked, no answer). Only "known in full" gets a verdict
  and a limit line; the other two show the demand and say that no judgement is made. `daysAtLimit` is `null`
  unless the count is known in full, and a day with unnamed channels is never marked as full because it
  might be the same channel counted twice.
- **A gap is not a zero.** A day on which Wardarr recorded no stream at all is a gap in the tuner chart; a day
  with streams but no live play is 0. Time before the first recorded play is not quiet.
- **Discovery is judged only where it can be.** "New to that account" needs the track recorded and a
  listening history to compare with: plays without a recorded track, and plays in the first two weeks after
  Wardarr first saw music, are counted as "cannot be judged" and drawn hatched, not as new and not as
  familiar.
- **Names are pooled, never merged away.** "Artist", "ARTIST" and " Artist " are one artist; the spelling shown is the most frequent one.
  Plays with no artist are counted apart ("N plays have no name recorded") and left out of the ranking, not
  put under a made-up "Unknown artist".
- **No names of people or addresses.** The reports hold counts of accounts, never a user name, an address or a
  device. A range that reads fewer plays than it has says so (`truncated`, with the date it reaches back to).

## Data

**Migration 0022** adds the nullable column `stream_history.channel`, the index `stream_history_kind` on
(`media_type`, `started_at`) and the table `stream_live_hourly`. It touches no existing row, so no data is
lost; old plays of live TV (before the adapters named them) stay what they were. The journal entry is
dated after the Catalog migration, 0021 (`when` 1796634666848 against 1796609260000); a lower value would be skipped by Drizzle.

**`stream_live_hourly`** (server, hour; primary key on both): the most streams at once, the most different
channels at once and whether any stream was unnamed. One row per server and hour in which a live stream ran,
so about 8 760 a year per server at the very most, and in practice a few hundred. An index on `hour` serves the
report, which reads `hour >= start` over all servers.

**Retention and rollup.** The per-minute samples of live plays are folded into this table by the same hourly
rollup that folds `stream_hourly` (`liveFold`, guarded so an hour is folded once, and starting from the live
plays through `stream_history_kind` so it never scans the samples of films). The hourly rows are kept for good, like
`stream_hourly`'s (about 8 800 rows a year per server): the report marks a day with streams and no live play as 0
from `stream_hourly`, so if the live rows went with the plays at a shorter history setting, those days would
read as quiet when they are only forgotten. (A first version deleted them with the plays; a test now prunes
at 90 days and reads 365.) Per-minute samples keep their own 14 days ([0015](0015-session-capture.md)).

Music needs no new table: the per-play rows are the data, and the rhythm, sittings and rankings are computed
when asked from at most 50 000 plays of the range, newest first.

## Reading it

`GET /api/streams/music?days=7|30|90|365&tz=<minutes>` and
`GET /api/streams/live-tv?days=…&tz=…&server=<id>`. Both **admin only** (declared on the route), bounded
by the four ranges, and neither returns a user name, an address, a device or a title of anything but a track or a
channel. The server of the live report must be a connected one (404 otherwise); the page offers only those.
Both are listed as tabs in the overview model with `needs: sessions`, so they appear exactly when Now does.

Measured cost, on 100 000 plays of music over a year and 14 days of samples: the music report reads at
most 50 000 rows and takes about 125 ms in SQL (a first version ran its "heard before" test through the user
index, which scanned all of a person's earlier plays: 11.9 s; the query now names `stream_history_item` and
the test is a seek). The live report reads at most 20 000 plays and the hourly rows of the range, plus the
samples of the hours not folded yet, through the live index: it is bounded by the number of live plays, not by
the size of the history.

## The pages

**Music**: the answer (time listened, sittings, accounts, a typical sitting), **When the week is
musical** (`Ridgeline`: one ridge per weekday on one scale, so height is amount), **How long a sitting lasts**
(`DotHistogram`: one dot per sitting, or per several, and it says which), **New and familiar** (a
`SegmentBar`, hatched for what cannot be judged) and **What carries it** (`RankedBars` by artists, albums or
tracks, ranked by time, with the share of the biggest in a sentence).

**Live TV**: the answer, **Channels** (ranked by time, with what is left out said), **When the TV is on**
(the same ridges), and **Tuners** (`StackedArea`: different channels at once per day, streams at once as a
line, a dot where every tuner was in use and a dashed line for the tuners, only where the count is known in
full; a server switcher with more than one server).

`Ridgeline` and `DotHistogram` are new in `charts.tsx`, with one tab stop, arrow keys and a table for screen
readers like the other charts. The empty states are one sentence and the reason. Both pages have the same
range choice as Origins and keep it in the address (`?range=`, and `?by=` and `?server=`).

## What it does not do

- A track played again straight after itself in one sitting is one play, and the artist is the album artist
  where the server gives one, so "Various Artists" can lead the ranking.
- It does not know what a track is _called_ in a library that does not tag it: a play with no artist is counted
  in time but not ranked.
- It does not tell tuners from streams on a server that does not say which channel a stream is on; those
  streams make the demand "at most".
- It does not read recordings: a recorded programme is a film or show to a media server, and is counted with
  them.
- It does not add listening up across servers for one person; the Identities work
  ([0020](0020-identities.md)) joins accounts, and sittings here are per account and server.
- The rhythm and sittings use the viewer's browser clock for the hour of the day; a sitting that spans a
  clock change is cut at the offset in force when the page is opened.
