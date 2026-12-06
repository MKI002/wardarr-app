# What Wardarr remembers about a play

Every play in **Library → Recent plays** shows how it reached the player: _direct play_, _direct
stream_, _video converted_ or _audio converted_, and the highest bitrate it used. The same details
are kept for later pages (who watches from where, delivery, devices).

## What is read from your media server

| Detail                                   | Plex | Jellyfin | Emby |
| ---------------------------------------- | :--: | :------: | :--: |
| Delivery method, bitrates                |  ✓   |    ✓     |  ✓   |
| Container, codecs, channels              |  ✓   |    ✓     |  ✓   |
| Subtitles (burned in or not)             |  ✓   |    ✓     |  ✓   |
| Dynamic range, tone-mapping              |  ✓   |    ✓     |  ✓   |
| Player, platform, app version            |  ✓   |    ✓     |  ✓   |
| Library of the item                      |  ✓   |    ✓     |  ✓   |
| Item ids (IMDb, TMDb, TVDB, MusicBrainz) |  ✓   |    ✓     |  ✓   |

Where a server does not report something, Wardarr shows nothing instead of a zero ("this server does not
report bitrate"). Plex's file details come from a second request per item, made once and then
remembered.

## How long it is kept

| Part               | Default  | Setting                      |
| ------------------ | -------- | ---------------------------- |
| Plays              | 365 days | 30 to 3650 days, 0 keeps all |
| Per-minute samples | 14 days  | 1 to 90 days                 |
| Hourly roll-up     | for ever | one row per server and hour  |

Samples are folded into the hourly roll-up before they are deleted, so bandwidth and delivery charts
keep their history. The settings are changed with `PUT /api/streams/settings` (admins) for now; the
page for them arrives with the Privacy settings.
