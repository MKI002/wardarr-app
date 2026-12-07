# 0019: Converted streams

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
   video format, audio format, subtitles burned in, HDR turned into SDR, "same codec, converted
   anyway", and "not reported". A cause is only named when the server's own facts show it. If the
   server did not say what it converted to, the answer is "not reported", not a guess. "HDR turned
   into SDR" needs the server to say it tone-mapped (Jellyfin names it among the reasons of a
   conversion); an HDR file converted with the same codec is "same codec, converted anyway", and an
   unknown codec out is "not reported".
2. **Clusters.** Plays with the same cause, player and source format are one cluster, ranked by the
   minutes the server spent converting them. "14 plays of 3 titles: HEVC HDR10 converted to H.264
   for one player" is one card. A **player** is an app on a platform (the app's name and the
   platform the device reports), not one device: devices are counted inside it, by their own row,
   so two devices called "Chrome" are two. A play that names neither app nor platform is not one
   player: no other play is compared with it, and its suggestion is never "supported". Cluster ids
   join their parts with NUL, which no name contains, so "a|b" and "c" never collide with "a" and
   "b|c".
3. **A suggestion per cluster** (`suggestFix`), backed by the same player's other plays where they
   exist. "Backed by this player's own plays" is said only when that player played exactly the
   format the suggestion names, without a conversion of the picture (or sound), in the range.
   A codec the server did not report is never compared with another (two unknowns are not the same
   codec). HDR is compared with HDR: plain HEVC plays say nothing about HEVC HDR10. A play whose
   sound alone was converted counts as proof that the player decodes the picture. Otherwise the
   answer is "the usual remedy, not shown by the data". When the same player plays the very codec
   directly at other times, the codec is not blamed: the page says what else differs in those plays.
   The proof is "this app has played X directly on N devices", never "this device": an app on a
   platform pools devices, and the card says how many. "Same HDR" means the same HDR format on the
   same codec: Dolby Vision is not answered by HDR10, nor HEVC by AV1.
4. **Evidence.** Each card opens to what the suggestion was judged on (the counts of this player's
   plays), its titles with plays and minutes, the devices, and the dates.

Above that, a trend of direct play, direct stream and converted time per day from the hourly
roll-up, and a ranked bar of causes with plays and titles counted under each. Choosing a cause
filters the cards below it (and the address, so a link keeps the filter), and a status line says
what is shown and how many suggestions are below.

## What the page does not claim

- **"Same codec, converted anyway" is not "a bit rate limit".** With the same codec on both sides,
  the server may have converted because of a bit rate cap, but also a 10-bit picture for an 8-bit
  player, a profile or level the player does not take (Hi10P in a browser), downscaling, an
  anamorphic or interlaced picture, or too many reference frames. The data cannot tell them apart,
  so this suggestion is never "supported". When the rates are known the card quotes the file's rate
  and the rate sent while converting (the average of the converted minutes, not the play's peak,
  which a play that started direct reaches at the file's rate); when nearly all of the file's rate
  was sent, a cap is called unlikely and the 10-bit and profile causes stay, never "nothing to
  suggest". The limits an admin can change are the player's own quality setting (the Video Quality
  setting of the Plex app, the maximum streaming bit rate of the Jellyfin app, the quality choice of
  the Emby app, "as far as we know"), Plex's remote stream bit rate, and Jellyfin's or Emby's remote
  bit rate limit per user; the server ones usually protect upload bandwidth, so the page never says
  "raise it".
- **"HDR turned into SDR" is not inferred.** Earlier adapters marked every HDR video conversion as
  tone-mapped, which no server said, and that advice (an SDR copy) gives up HDR for every player
  when the real cause is a bit rate cap, downscaling or a profile. The adapters now set
  `tonemapped` only from a server field (Jellyfin's `VideoRange…NotSupported` reason; Plex and
  Emby say nothing, so it stays unknown), and migration `0016_tonemap_not_guessed` forgets the old
  guesses already stored. A copy in another codec of an HDR picture says that it gives up HDR (and
  that 10-bit H.264 often fails in browsers); when the same player plays plain HEVC directly, the
  card says the HDR format is what differs instead of offering an H.264 copy.
- **Subtitles.** The page cannot see whether subtitles are picture-based (PGS, VobSub) or styled
  text (ASS, SSA), which servers also burn in. It suggests trying the single play's subtitle choice
  first and a plain-text file for lasting relief, as the usual remedy, never as shown. When some of
  the plays also had to change the picture's codec, the card says another subtitle track alone may
  not stop the conversion.
- **An SDR copy gives up HDR for every player**, and the card says so.
- **Sound with the same codec on both sides** (5.1 AAC to stereo AAC) is a channel change, not
  "a copy in AAC".

## Ordering the reasons

A play can show several reasons at once. They are ranked by what can be changed cheapest:

1. Burned-in subtitles (can be switched off per play).
2. The picture's codec changed.
3. HDR turned into SDR.
4. The same codec on both sides, by exclusion: nothing else shows.

The others are kept and shown as "Also". Not ordered by how often they happen: a rare cause with
an easy fix comes first on the card, the ranking of cards is by cost.

## What counts, and the honest bits

- **Converted time** is stream minutes during which the server changed the picture or the sound for
  the player. It is not a measure of CPU or GPU load: Wardarr does not see the server's hardware.
- **Cost is not load.** Changing only the sound is light work for the server, as is repackaging; the
  cause bar for audio says so and the hero line adds it when audio is the biggest cause, so a big
  audio bar is not read as a big cost. The hero percentage is the cause's share of the converted
  minutes the plays below account for.
- **Per-play cost.** While the per-minute record of a play is kept (14 days by default) the minutes
  are counted per minute, so a play that started direct and converted later only counts the minutes
  it was converted, and a play the server flagged as converted whose recorded minutes were all
  direct counts as zero, not as its whole time, has no card and takes no slot, and is counted in a
  note ("N plays flagged as converted had no converted minute and are left out"). If the plays
  account for no minutes at all, a cause's share is unknown (null), not 0 %, and the hero says
  nothing about a biggest cause. A play that began before the oldest kept minute
  (or has no sample that says how its minutes were delivered, which also holds for plays after it)
  counts its whole played time: at most that long. Those minutes are marked "up to" on the card and in the cause total, and the page says
  the figure at the top is exact. The top figure comes from the hourly roll-up and is not an
  estimate.
- **Direct stream** (only repackaged) is not "converted": it costs the server little. It appears in
  the trend (striped, so it differs from direct play by more than lightness) and in one line under
  the cards, with its containers. Plex calls "video copied, sound converted" Direct Stream too;
  here such a play counts as converted, because the server converts sound for it.
- **The hero share** is the share of the stream time whose delivery is known; plays of a server
  that does not say are not in it.
- **A server that reports no delivery method** is named ("does not report how streams are
  delivered") when its latest live play has none, and its live plays without a method are left out.
  They are never counted as direct. A server that reported a method now but had older plays from
  before Wardarr kept it is not named. If every server is silent, the page shows the explanation
  instead of zeros. A day with streams but no known delivery is a gap in the chart, not a day of
  zeros.
- **Time zone.** The page sends the viewer's offset from UTC in minutes: one fixed offset for the
  whole range, not a zone, and it is bound as a query parameter. Days, and the start of the range,
  follow that offset. Across a change of clocks, an evening hour can fall on the neighbouring day.
  Whole hours of the hourly roll-up are given to the day most of the hour lies in (which matters at
  half-hour offsets). The first hour of the range is included whole by the roll-up, while the
  samples after it start at the exact minute: at a half-hour offset up to 30 minutes before the
  range's first midnight can be in its first day. Nothing is counted twice.
- **No resolution cause.** Media servers report the size of the source but not the size they convert
  to, so a resolution change cannot be told from a bit rate cap. Both are "same codec, converted
  anyway".

## Reading cost

| Part                 | Read                                                                                                                                                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plays in the range   | `stream_history` by start time (indexed), one grouped query                                                                                                                                                                                                                        |
| Converted plays      | the same index, newest first, at most 20 000 (the answer says if cut)                                                                                                                                                                                                              |
| What each player did | one grouped query over the same range                                                                                                                                                                                                                                              |
| Minutes per day      | the hourly roll-up, filtered by hour. Its key is (server, hour), so a filter on the hour alone cannot seek: it reads the whole table, one row per server per hour kept (about 8 800 a year for one server, 26 000 for three), then adds the samples of hours it has not folded yet |
| Minutes of a play    | the play's own samples (primary key prefix)                                                                                                                                                                                                                                        |

The range is one of 7, 30, 90 or 365 days (anything else is refused). Measured with 100 000 plays a
year (a fifth converted, samples for the last two weeks) in memory: 7 days 24 ms, 30 days 31 ms,
90 days 67 ms, 365 days 248 ms (20 000 converted plays read). On a Pi with an SD card expect a few
times that; the answer is cached by the page for a minute. No new table and no new column; migration 0016 only forgets guessed tone-mapping flags.

## Places

- Quality's tabs, the palette, the server's tab list (`convertedStreams`, needs a media server that
  reports sessions, admin only), the router (`/converted-streams?range=&cause=`) and the tabs e2e
  spec. No new place and no change to the phone bar.

## Not done

- Per-title conversion cost per library, and a link from a title to its files in Quality. The
  titles are Plex, Jellyfin or Emby titles; matching them to files needs the catalog work.
- A fix that acts. This page reads and suggests; making a copy is Transcoding's job.
- A time zone by name (daylight saving handled exactly). One offset is what the other pages send.
