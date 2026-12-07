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
  whose delivery is known, a link to what to change first, and a bar of direct play, direct stream
  (striped) and converted. Direct play and direct stream are grey; only converted time has colour.
- **Per day**, the same three as stacked areas, converted time at the bottom, with a dot on the day it
  peaked. Point at the chart, or focus it and use the arrow keys to read a day. Home and End jump to
  the first and last day, Page Up and Page Down move by a week. A day without a record is a gap, not
  zero, and not necessarily a day nothing was watched. Screen readers also find the numbers as a table.
- **Why streams were converted**, largest cause first, with plays and titles. Choose a bar to show
  only its suggestions; a line in the header of the suggestions says what is shown and how many
  there are. Choose the bar again, or "Show all suggestions", to see all. "About these numbers" holds
  the notes: how estimates are counted, plays left out, and how much was only repackaged.
- **What would stop it**, one card per player and format, largest first (one at first, then "Show
  more"), with a short suggestion and a line saying how sure it is. **Details and evidence** holds
  the longer explanation, what the suggestion was judged on (counts of this player's plays), the
  titles, devices and dates.

The range is 7, 30, 90 or 365 days. It is part of the address, so a link keeps it.

## The causes

| Cause                        | Shown when                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| Subtitles burned in          | the server drew the subtitles into the picture                                                          |
| Video format                 | the picture's codec on the way out differs from the file's                                              |
| HDR format not supported     | the server's own reason is that the player does not support the HDR (Jellyfin names it); never inferred |
| Same codec, converted anyway | the codec is the same on both sides and nothing else shows                                              |
| Audio format                 | only the sound was converted                                                                            |
| Reason not reported          | the server converted and did not say to what                                                            |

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

"HDR format not supported" is the server's reason, not proof that it tone-mapped: Wardarr cannot see
whether it did or converted the HDR another way (Jellyfin's tone mapping is off by default; Dolby
Vision to HDR10 is a conversion too). Try the gentler options first: hardware tone mapping on the
server, if it has a graphics card for it, and the HDR output setting of the player and the TV. An SDR
copy is the last resort, because it removes HDR for every player.

A copy in another codec of an HDR picture gives up HDR, and the card says so. When the same devices
play plain HEVC directly, the card says the HDR format may be what differs (resolution, bit rate or bit
depth can too).

Sound is compared by codec, not by channels. Turning 5.1 sound into stereo in another codec (E-AC-3 5.1
to AAC stereo) is a channel matter as well, and the card says the channel counts were not compared.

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
  same codec. "The codec is not what stops it" counts only plays from the devices that were converted:
  another device of the same app playing it (a phone, say) does not count, and the card says that other
  devices of this app played it.
- **The usual remedy, not shown by the data**: no play of that player shows it. The text says what
  to check. Subtitles are always this: Wardarr cannot see whether they are picture or styled text
  (ASS, SSA) subtitles.
- **Nothing to suggest** or **No single remedy**: the server did not report enough, or the data speaks
  against the cause. A bit rate limit is not blamed when the player was sent about as much as the file
  has: then the card says there is no single remedy and explains the other possible causes.

When a converted device plays the codec directly at other times, the page does not blame the codec; it
points at what differs in the converted plays. An SDR copy loses HDR for every player, and the card
says so; it is only offered, as the last resort, where the server gave the HDR reason.

Wardarr does not make copies. Making one is what Transcoding does for files on disk.

## What is counted

Cost is the minutes the server converted. For the last days (the per-minute record, 14 days by
default, see [what Wardarr remembers about a play](session-capture.md)) it is counted per minute: a
play flagged as converted whose recorded minutes were all direct counts as zero. A play from before
the record, or without one, counts its whole played time, at most; the card and the cause note say
"up to" and from which day. A play flagged as converted without a converted minute is left out and
counted in a note. The figure at the top comes from the hourly roll-up and is exact.

The causes and cards rest on plays, which Wardarr keeps for a limited time. If the figures at the top
reach back further than the oldest play kept, a line says so. A server that does not report how streams
are delivered is named when its latest finished play has no method, and its plays are left out. They are
never counted as direct play. Media servers do not report the size they convert to, so a change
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
