# Converted streams

**Quality → Converted streams** shows which titles, formats and players make Plex, Jellyfin and
Emby convert streams while people watch, how much time that costs, and what would stop it. It is
for administrators only and names players and titles, not people.

It is not **Transcoding**, which is Tdarr converting files on disk.

A **player** on this page is an app on a platform (such as an app on Android TV), not one device.
The devices that played are listed in each card's details, and a suggestion says on how many devices
the app was seen doing what it quotes. A play that names neither app nor platform is never compared
with other plays.

## What the page shows

- **Converted time** in the range: the minutes people watched while the server changed the picture
  or the sound for their player. It is stream time, not a measure of server load: changing only the
  sound is light work for the server, and so is repackaging. Under it, the share of the stream time
  whose delivery is known, the biggest cause, a link to what to change first, and a bar of direct
  play, direct stream (striped) and converted.
- **Per day**, the same three as stacked areas. Point at the chart, or focus it and use the arrow
  keys to read a day. Home and End jump to the first and last day, Page Up and Page Down move by a
  week. A day without a record is a gap, not zero. Screen readers also find the numbers as a table.
- **Why streams were converted**, largest cause first, with plays and titles. Choose a bar to show
  only its suggestions; a line says what is shown and how many suggestions there are, with a link to
  them. Choose the bar again, or "Show all causes", to see all.
- **What would stop it**, one card per player and format, largest first (three at first, then "Show
  more"), with a short suggestion and a line saying how sure it is. **Details and evidence** holds
  the longer explanation, what the suggestion was judged on (counts of this player's plays), the
  titles, devices and dates.

The range is 7, 30, 90 or 365 days. It is part of the address, so a link keeps it.

## The causes

| Cause                        | Shown when                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------- |
| Subtitles burned in          | the server drew the subtitles into the picture                                    |
| Video format                 | the picture's codec on the way out differs from the file's                        |
| HDR turned into SDR          | the server itself said it turned HDR into SDR (Jellyfin names it); never inferred |
| Same codec, converted anyway | the codec is the same on both sides and nothing else shows                        |
| Audio format                 | only the sound was converted                                                      |
| Reason not reported          | the server converted and did not say to what                                      |

"Same codec, converted anyway" is often a bit rate limit, but it can also be a 10-bit picture for a
player that takes 8-bit only, a profile or level the player does not take (such as Hi10P in a
browser), downscaling, an anamorphic picture (stretched pixels) or an interlaced one (half-frames),
or too many reference frames. An HDR file converted with the same codec may include tone mapping;
Wardarr cannot see it. If a bit rate limit is the cause, then as far as we know it is the player's
own quality setting (Video Quality in the Plex app, the maximum streaming bit rate in the Jellyfin
app, the quality choice in the Emby app) or the server's: the remote stream bit rate in Plex, or the
remote bit rate limit of the user in Jellyfin or Emby. The server limits usually protect your upload
bandwidth, so change one only if you know there is room. When nearly all of the file's rate was
sent, a bit rate limit is unlikely and the card says so.

A copy in another codec of an HDR picture gives up HDR, and the card says so. When the same player
plays plain HEVC directly, the card says the HDR format is what differs.

A play with several reasons is counted under the first of subtitles, video format, HDR, same codec,
and the others are shown on the card as "Also". When burned-in subtitles come with a change of the
picture's codec, the card says another subtitle track alone may not stop the conversion.

Direct stream is only repackaged into another container. It costs the server little and is not
converted, so it is counted only in a line at the end. Plex also calls a play "Direct Stream" when
the picture is copied but the sound is converted; Wardarr counts that as converted, because the
server converts the sound.

## How sure a suggestion is

- **Backed by this app's own plays**: the same app on the same platform played exactly the format the
  suggestion names, without a conversion, in this time range, on the number of devices the card
  says. Unknown formats are never compared, and HDR is only matched with the same HDR format on the
  same codec.
- **The usual remedy, not shown by the data**: no play of that player shows it. The text says what
  to check. Subtitles are always this: Wardarr cannot see whether they are picture or styled text
  (ASS, SSA) subtitles.
- **Nothing to suggest**: the server did not report enough, or the data speaks against the cause (a
  bit rate limit is not blamed when the player was sent about as much as the file has).

When the same player plays the codec directly at other times, the page does not blame the codec; it
points at what differs in the converted plays. An SDR copy loses HDR for every player, and the card
says so; it is only offered where the server said it turned HDR into SDR.

Wardarr does not make copies. Making one is what Transcoding does for files on disk.

## What is counted

Cost is the minutes the server converted. For the last days (the per-minute record, 14 days by
default, see [what Wardarr remembers about a play](session-capture.md)) it is counted per minute: a
play flagged as converted whose recorded minutes were all direct counts as zero. A play from before
the record, or without one, counts its whole played time, at most; the card and the cause note say
"up to" and from which day. A play flagged as converted without a converted minute is left out and
counted in a note. The figure at the top comes from the hourly roll-up and is exact.

A server that does not report how streams are delivered is named, and its plays are left out. They
are never counted as direct play. Media servers do not report the size they convert to, so a change
of resolution shows up under "Same codec, converted anyway".

Days follow your browser's offset from UTC, one offset for the whole range. Across a change of
clocks an evening hour can land on the neighbouring day.

At most the newest 20,000 converted plays of a range are read; if there are more, the page says the
causes are a floor and not a total.

## Access

```
GET /api/streams/converted?days=30&tz=120     administrators only
```

`days` is 7, 30, 90 or 365; `tz` is the viewer's offset from UTC in minutes. Nothing is written.
