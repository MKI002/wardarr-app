# Converted streams

**Quality → Converted streams** shows which titles, formats and players make Plex, Jellyfin and
Emby convert streams while people watch, how much time that costs, and what would stop it. It is
for administrators only and names players and titles, not people.

It is not **Transcoding**, which is Tdarr converting files on disk.

## What the page shows

- **Converted time** in the range, and its share of all stream time whose delivery is known, split
  into direct play, direct stream and converted.
- **Per day**, the same three as stacked areas. Point at the chart, or focus it and use the arrow
  keys (Home and End jump to the first and last day), to read a day. A day without a record is a
  gap, not zero.
- **Why streams were converted**, largest cause first. Each bar says its finding in a sentence.
  Choose a bar to see only its players below; choose it again to see all.
- **What would stop it**, one card per player and format, largest first, with a suggestion and a
  line saying how sure it is. **Evidence** lists the titles, devices and dates behind it.

The range is 7, 30, 90 or 365 days. It is part of the address, so a link keeps it.

## The causes

| Cause                  | Shown when                                                 |
| ---------------------- | ---------------------------------------------------------- |
| Subtitles burned in    | the server drew the subtitles into the picture             |
| Video format           | the picture's codec on the way out differs from the file's |
| HDR turned into SDR    | the server tone-mapped an HDR file                         |
| Bit rate or size limit | the codec is the same on both sides and nothing else shows |
| Audio format           | only the sound was converted                               |
| Reason not reported    | the server converted and did not say to what               |

A play with several reasons is counted under the first of subtitles, video format, HDR, limit,
and the others are shown on the card as "Also". Direct streams (only repackaged into another
container) are not converted. They cost the server little, so they are only counted in a line at
the end.

## How sure a suggestion is

- **Backed by this player's own plays**: the same player played the format the suggestion names
  directly in this time range. "A copy in H.264 would play directly" says so only then.
- **The usual remedy, not shown by the data**: no play of that player shows it. The text says what
  to check.
- **Nothing to suggest**: the server did not report enough, or the data speaks against the cause
  (a limit is not blamed when the player was sent about as much as the file has).

When the same player plays the codec directly at other times, the page does not blame the codec; it
points at the settings of the converted plays, such as a quality limit.

Wardarr does not make copies. Making one is what Transcoding does for files on disk.

## What is counted

Cost is the minutes the server converted. For the last days (the per-minute record, 14 days by
default, see [what Wardarr remembers about a play](session-capture.md)) it is counted per minute.
Older plays count their whole played time, and the page says how much of the total that is. Minutes
per day come from the hourly roll-up, which is kept as long as you keep it.

A server that does not report how streams are delivered is named, and its plays are left out. They
are never counted as direct play. Media servers do not report the size they convert to, so a
change of resolution shows up under "bit rate or size limit".

At most the newest 20 000 converted plays of a range are read; if there are more, the page says
the causes are a floor and not a total.

## Access

```
GET /api/streams/converted?days=30&tz=120     administrators only
```

`days` is 7, 30, 90 or 365; `tz` is the viewer's offset from UTC in minutes, so a day is the
viewer's day. Nothing is written.
