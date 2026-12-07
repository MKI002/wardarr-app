# 0023: Delivery

Status: accepted

## The question, and where it lives

"Could my upload carry more streams, and when was it nearly full?" It is a page of **Watching**
(after Now), admin only, with a media server connected (or a download client Wardarr can hold back:
without a media server the page is just Pause while streaming). Now says what runs right now; this page says
what the streams cost your line over time, and what each person moved. **Pause while streaming**,
which kept downloads from competing with streams, moves in as a section of it, as
[0014](0014-watching-and-people.md) foresaw: headroom and "hold downloads back while someone
watches" are one idea, and the times downloads were held back are drawn on the chart that shows the
headroom. `/stream-pause` redirects to `/delivery?view=pause` (and `?tab=settings` is kept), the
navigation and guide entry moved, and no part of the old page is duplicated.

## The obvious implementation, and why this one is better

**The obvious implementation** plots the total bit rate of all streams over time (from the hourly
average the roll-up already keeps) against an upload speed and calls the gap "headroom". It counts
every stream against the upload, because the hourly row has one number. It hides two things that
make the answer wrong for a household:

- A 4K stream to the television on the sofa never touches the upload. Counted, it makes the line look
  full when it is not, and makes "a typical stream" look like 20 Mbit/s.
- An hourly _average_ is not the load that decides whether a stream stutters. The busiest minute is.
  An average of 40 % can hide a minute at 100 %.

**This one** teaches the roll-up three more numbers per server and hour, measured while the minutes
still exist: the busiest minute's total rate, the busiest minute's rate of the plays that are not at
home (a play whose place is not known counts as away, so the load is never understated), and the rate
and minutes of plays at home. From them the page can say, for 365 days, what the _upload_ carried at
its busiest, how much of the data never left home, and how big a stream that does leave usually is.
"N more streams" divides the room under the busiest minute by the usual size of a stream that left
home, not by an average that a LAN player inflated.

**Honesty rules** make the numbers safe to trust:

- Unknown is never zero. Hours folded before the columns existed hold null, not 0: they are neither
  full nor free, and the page says that they only have an average. The time before Wardarr recorded
  anything at all is not quiet either: the charts leave it blank and the busiest-hours map starts at the first
  recorded hour, so an install of three days does not dilute the busiest hour of the week over a month.
  (An hour in which nothing played and an hour in which Wardarr was switched off both leave no row, so they are
  drawn as quiet; the page says so.) A server that reports no bit rate
  is named and left out of the bandwidth; its streams still count in "streams at once".
- Peaks of several servers are added, which is an upper bound (they were not necessarily at the same
  minute). The numbers are flagged `atMost` and the page says "up to".
- Data moved and the places read `stream_history`, which Wardarr prunes after `historyKeepDays` (a year by
  default, 0 keeps all). A 90 or 365 day range with a shorter setting is short, and the page says so under the
  number (`keptDays` in the report).
- With several upload lines, a spell's `peakKbps` holds the fullest line's share (the hours are compared with
  1, not with a speed); the page only uses `share` and the hours.
- Data moved is **measured** from the per-minute rates (scaled by the minutes that had a rate, paused
  minutes excluded) or a clearly **labelled estimate** (the file's own rate for a play passed through,
  else the server's mean rate from the roll-up). A play with neither is counted apart and adds nothing.
  The page says what share of every total is an estimate.
- Where a player was is a class (`home`, `outside`, `unknown`), never an address. It is read from the
  class stored with each play, which Wardarr keeps whatever the address privacy setting says
  ([0017](0017-geolocation-and-address-privacy.md)), so the split works in every privacy mode.

## Data

**Migration 0019** adds to `stream_hourly`: `peak_total_kbps`, `away_peak_kbps`, `home_kbps_sum`,
`home_kbps_n` (all nullable integers) and an index on `hour`, and creates `delivery_settings`. For
hours whose minutes are still kept (14 days by default, `sampleKeepDays`) the migration folds the new
columns from them in one pass; older hours stay null (never 0). The fold is one grouped read of the kept
samples joined to the plays, then one update per hour: 200 000 samples take well under a second. A first
version used four correlated subqueries per hour and took 162 s on 950 000 samples, which would have held up
the start of Wardarr; a test now times the real migration on 14 days of seeded minutes. The journal entry
is dated after the newest earlier migration, so Drizzle applies it (`when` 1796608760000: a later migration
must have a when above that, or Drizzle skips it). The index on `hour` exists because
the report reads `hour >= start` over all servers; the primary key starts with the server and cannot
serve that.

**`delivery_settings`** is one JSON row: the shared upload speed and, optionally, one per media
server. Normalised when read (a number is rounded to whole kbit/s, and anything that is not a number from
1 000 to 100 000 000 is "not set"), strict when written (unknown keys, fractions of a kbit/s and ids that
were never a connection are refused; the form turns 1.5 Mbit/s into 1 500 kbit/s before it sends). Admin
only. A speed stored for a server that is switched off or gone is kept when the form saves (the form does
not list that server, so it cannot send it back). It takes no part in the numbers while a media server is
connected; with none connected the page is Pause only and shows no number.
**One model for several servers.** A server with a speed of its own has a line of its own; the servers
without one share the shared line, counted once. For all servers the upload is the own speeds added up,
plus the shared speed once if any server lacks its own. For one server it is its own speed, else the
shared one. When a server has none and there is no shared speed, the page names that server.

**Retention and rollup.** The new columns live in the rows that already exist, so they follow the
rollup's retention (hourly rows are kept for good, per-minute samples for 14 days; see
[0015](0015-session-capture.md)) and no new job or prune is needed. `delivery_settings` is a
single row and is kept for good. Nothing new grows with plays: the table that grows is `stream_hourly`
(one row per server and hour, about 8 800 a year per server), by four small integers each. The only
other new cost is the index on `hour` (one more entry per row).

## Reading it

`GET /api/delivery?days=7|30|90|365&tz=<minutes>&server=<id>` buckets by one fixed offset: 7 days in
hours, 30 in six hours, 90 and 365 in days. Hours after the last one the roll-up folded are read
from the minutes, so the last day is current. `GET /api/delivery/moved` ranks people (the 12 biggest,
the rest in one line). Both are admin only, bounded by the four ranges, never return an address, and
the person is the person of Identities ([0020](0020-identities.md)), or the account while an account
is not joined.

Measured cost, on 100 000 plays and about 950 000 per-minute samples (26 000 hourly rows): the
report takes 144 to 252 ms, the moved report 146 to 375 ms. The first version of each took over a
second: the report scanned every kept sample after the last folded hour (now limited to the hours
after `max(hour)`), and the moved report ran three correlated subqueries per play (now one grouped
pass restricted to the plays of the range).

## The page

Bandwidth shows the answer (one number, one sentence), then **Load on your upload** (average as area,
busiest minute as line, the upload as a dashed line, a dot where it was nearly full, the times
downloads were held back under the chart), **Bandwidth over time** by place, **Streams at once** by
delivery method, and the **busiest hours of the week** as a heat map. The charts that exist as pictures
exist as sentences and as a table for screen readers; one tab stop, arrows and Home/End.
`StackedArea` gained a line, a limit, held-back bands and an axis that fits its labels; they are
documented in the design guide.

## What it does not do

- It does not measure the upload. You say what it is; a speed test is the better source.
- It does not know whether two media servers share one line: they share one speed unless you give a
  server its own (see above). When servers have separate lines, the answer, "more streams" and "nearly full"
  are those of the fullest line (each line's load against its own speed), not of the sum; the answer names
  which line that was. The chart still draws the sum of the lines against the sum of the speeds.
- It does not claim a network-level number: a stream's rate is what the media server says it sent.
- A play at home is only "at home" when the address class says so; a player behind a VPN that hands
  out private addresses is counted at home. The same goes for a **reverse proxy or VPN on your own
  network**: the media server then sees the proxy's private address for every player, all of them look
  like players at home and none counts against the upload. The page says this beside the home/outside
  finding, in the upload form and in the notes, and when every play of the range was at home it asks
  whether a proxy hides the real addresses.
- Hours folded before this feature (and any hour whose minutes are gone) have no home/away split. In the
  usual stream's rate their whole rate counts as leaving, so a household with a big player on the sofa can see
  the usual stream look larger for those hours, and "N more streams" err low. That is the safe side; the
  hours since the migration carry the split.
- The times downloads were held back come from Pause while streaming, which keeps the last 50 episodes of
  the last 90 days. On a longer range the page says from when the bar under the chart can be trusted.
- Days are cut at one fixed offset for the whole range (the viewer's current one), so across a daylight
  saving change a day can start an hour off in the 90 and 365 day views. The notes say so.
