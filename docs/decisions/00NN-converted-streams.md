# 00NN: Converted streams

Status: accepted

## The question, and where it lives

When Plex, Jellyfin or Emby convert a stream while someone watches, the server pays in processor
or graphics card time, and the viewer pays in quality and start-up delay. The question is which
titles, formats and players cause it, what it costs, and what would stop it.

It is a page of **Quality** (after Transcoding), not of Library, Watching or People:

- Quality is about files: how good they are and what is done about them. Almost every fix for a
  conversion is a file in another format, so the answer sits next to the place where files are
  judged and converted.
- Watching → Now shows why the stream running now converts. People → Devices is about whose devices
  these are. This page is the one that is about formats. Each links to the others and none repeats
  their charts ([0014](0014-watching-and-people.md)).
- **Transcoding** stays Tdarr's page, which converts files on disk. This page says
  "converted for playback" and never "transcoded" (see Words in the design guide); it links to
  Transcoding as the place where a copy is made.

Admin only, like every page about formats, devices and people. It names a player and a title, never
a person: the people who watched are not read at all.

## A diagnosis, not a list of plays

A table of the plays that were converted answers "what happened", and the admin is left to find
the pattern by eye. This page answers the question behind it:

1. **A cause for each play** (`classifyDelivery`, a pure function in `packages/core`). The causes are
   video format, audio format, subtitles burned in, HDR turned into SDR, a bit rate or size limit,
   and "not reported". A cause is only named when the server's own facts show it. If the server did
   not say what it converted to, the answer is "not reported", not a guess.
2. **Clusters.** Plays with the same cause, player and source format are one cluster, ranked by the
   minutes the server spent converting them. "14 plays of 3 titles: HEVC HDR10 converted to H.264
   for one player" is one card.
3. **A suggestion per cluster** (`suggestFix`), backed by the same player's other plays where they
   exist. "A copy in H.264 would play directly" says "backed by this player's own plays" only when
   that player did play H.264 directly in the range; otherwise it says "the usual remedy, not shown
   by the data". When the same player plays the very codec directly at other times, the codec is
   not blamed: the page says to look at the settings of those plays. When the file's own rate was
   sent in full, a limit is not blamed.
4. **Evidence.** Each card opens to its titles with plays and minutes, the devices, and the dates.

Above that, a trend of direct play, direct stream and converted time per day from the hourly
roll-up, and a ranked bar of causes where each bar's caption states the finding in a sentence.
Choosing a cause filters the cards below it (and the address, so a link keeps the filter).

## Ordering the reasons

A play can show several reasons at once. They are ranked by what can be changed cheapest:

1. Burned-in subtitles (can be switched off per play).
2. The picture's codec changed.
3. HDR turned into SDR.
4. A limit, by exclusion: the codec is known on both sides and nothing else shows.

The others are kept and shown as "Also". Not ordered by how often they happen: a rare cause with
an easy fix comes first on the card, the ranking of cards is by cost.

## What counts, and the honest bits

- **Cost** is converted minutes. While the per-minute record exists (14 days by default), the minutes
  are counted per minute, so a play that started direct and converted later only counts the minutes
  it was converted. Older plays count their whole played time. The page says how much of the cause
  total is estimated that way.
- **Direct stream** (only repackaged) is not "converted": it costs the server little. It appears in
  the trend and in one line under the cards, with its containers.
- **A server that reports no delivery method** is named ("does not report how streams are
  delivered") and its plays are left out. They are never counted as direct. If every server is like
  that, the page shows the explanation instead of zeros. A day with streams but no known delivery is
  a gap in the chart, not a day of zeros.
- **No resolution cause.** Media servers report the size of the source but not the size they convert
  to, so a resolution change cannot be told from a bit rate limit. Both are "bit rate or size limit".
- **Not a measurement of CPU or GPU load.** Wardarr does not see the server's hardware. It counts
  stream minutes converted.

## Reading cost

Nothing scans a table on the request path:

| Part                 | Read                                                                  |
| -------------------- | --------------------------------------------------------------------- |
| Plays in the range   | `stream_history` by start time (indexed), one grouped query           |
| Converted plays      | the same index, newest first, at most 20 000 (the answer says if cut) |
| What each player did | one grouped query over the same range                                 |
| Minutes per day      | the hourly roll-up, plus samples of hours it has not folded yet       |
| Minutes of a play    | the play's own samples (primary key prefix)                           |

The range is one of 7, 30, 90 or 365 days (anything else is refused), in the viewer's local days.
Measured with 100 000 plays a year (a fifth converted, samples for the last two weeks) in memory:
7 days 24 ms, 30 days 31 ms, 90 days 67 ms, 365 days 248 ms (20 000 converted plays read). On a Pi
with an SD card expect a few times that; the answer is cached by the page for a minute. No schema
change and no new table.

## Places

- Quality's tabs, the palette, the server's tab list (`convertedStreams`, needs a media server that
  reports sessions, admin only), the router (`/converted-streams?range=&cause=`) and the tabs e2e
  spec. No new place and no change to the phone bar.

## Not done

- Per-title conversion cost per library, and a link from a title to its files in Quality. The
  titles are Plex, Jellyfin or Emby titles; matching them to files needs the catalog work.
- A fix that acts. This page reads and suggests; making a copy is Transcoding's job.
