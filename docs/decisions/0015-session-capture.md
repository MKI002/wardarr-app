# 0015: Deep session capture

Status: accepted

## What a play keeps

Every play now carries how it was delivered and what was played: direct play, direct stream, video
converted or audio converted; the file's container and codecs; what it was converted to; the highest
bitrate of the play; subtitles (none, embedded, external, burned in); dynamic range (HDR10, HDR10+,
Dolby Vision, HLG) and whether it was tone-mapped; the player, its platform and app version; the
library; and the item with its ids. Everything is optional. A server that does not say it leaves the
field empty, and no screen turns "unknown" into a zero.

## Items and devices are rows of their own

An item (a film, an episode, a track) and a player device are stored once per server and shared by
their plays. A renamed device or a later play that knows more ids changes that one row, not the
history. A device is known by the id the server reports, or, without one, by its name and app.

## Per-minute samples, rolled up, then dropped

While a play runs, Wardarr writes one sample per play and minute: bitrate, delivery method, state
(playing, paused, buffering) and position. A stall between two reads of the same minute is not lost:
the minute keeps its worst state and its highest bitrate. After the sample days (14 by default) a
sample is deleted, but only after its hour was rolled into one row per server and hour (minutes per
delivery method, buffering minutes, bitrate sum and peak, peak streams). The roll-up is idempotent
and catches up after downtime. Samples are only deleted at hour boundaries after their hour was
rolled, so pruning never loses an hour that was not folded; if folding fails, the samples stay. A
sample that arrives after its hour was folded (a clock corrected backwards) is not counted in that hour. The plays stay for 365 days (0 keeps all; at least 30 otherwise).

For 40 users and three servers that is about 45 000 sample rows a month (about 60 bytes each) and
at most 24 roll-up rows a day and server.

## Writes are kept low

A running play's row is written when its state, delivery or converting flag changes, and otherwise
once a minute. What the skipped reads said is written when the play ends. The row can therefore be
up to a minute behind while it runs. That suits an SD card and costs one minute of precision in the
play's end time at most.

## Alternative considered

The obvious way is one extra column per detail on the play row and a sample row per read. That is a
write every ten seconds per stream and a table that grows by thousands of rows an hour. This writes
one sample per play and minute, keeps the worst moment of the minute rather than the last one, and
turns finished hours into a few numbers before deleting the samples. Charts of bandwidth and
delivery then reach back for years in a few kilobytes. Watching → Delivery (decision 0014) is
the page that draws them; until it exists the hourly rows are written and not yet shown.

## Privacy

Addresses are stored through one function, `protectAddress`, so the address privacy setting (planned
with geolocation) decides what is kept. Until then the address is kept as the server reports it. Nothing
leaves the machine.
