# What Wardarr remembers about a play

Every play in **Library → Last plays** shows how it reached the player and the highest bit rate it
used (the rate sent to the player; for direct play, the file's own rate where the server says it). Phone
rows leave out the player and the bit rate. The same details are kept for later pages (who watches from where, delivery, devices).

## How a play reaches the player

- **Direct play**: the file reaches the player unchanged.
- **Direct stream**: the player gets the same video and audio, repackaged into another container.
  Cheap for the server.
- **Video converted** and **audio converted**: the server re-encodes the video or only the sound.
  That uses processor or graphics card. A play that starts direct and is converted later counts as
  converted, and keeps its highest bit rate.

## What is read from your media server

Plex, Jellyfin and Emby are read for these details, as far as each server reports them: delivery
method and bit rates, container, codecs and channels, subtitles (none, embedded, external, burned
in), dynamic range (HDR10, Dolby Vision, HLG; Jellyfin and Emby also HDR10+), whether it was
tone-mapped (worked out: an HDR file with the video converted), the player with its app version (and
platform, where the server gives one), the library, the ids of the item (IMDb, TMDb, TVDB,
MusicBrainz) and the player's address. Plex reports file details only on a second request, remembered
for an hour per item.

A server that does not report something leaves it empty, and an empty detail is never shown as zero:
a row simply has no bit rate. The address of a player is not shown in Wardarr. How it is stored (as
a fingerprint by default, shortened to its network, in full or not at all) and for how long (90 days
by default) is set in **Settings → Privacy**; see [Locations and addresses](locations.md). What it
keeps sits in Wardarr's database, so it is in its backups too.

## How long it is kept

| Part               | Default  | Setting                                     |
| ------------------ | -------- | ------------------------------------------- |
| Plays              | 365 days | 30 to 3650 days, 0 keeps all                |
| Per-minute samples | 14 days  | 1 to 90 days                                |
| Hourly roll-up     | forever  | one row per server and hour, nothing to set |

Samples are folded into the hourly roll-up before they are deleted, so bandwidth and delivery
charts keep their history.

There is no settings page for these two values yet: administrators read and change them through
the API. Settings → Privacy shows how long plays are kept, but does not change it. Both values are required, and a play retention below 30 days is raised to 30
rather than refused:

```
GET /api/streams/settings                  what is set, the defaults and what is stored now
PUT /api/streams/settings                  {"historyKeepDays": 365, "sampleKeepDays": 14}
```
