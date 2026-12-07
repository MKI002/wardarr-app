# Watching and People: status

Where the work on sessions, people and their analytics stands, so it can be picked up at any
point. The move of Calendar and Tdarr is [decision 0013](../decisions/0013-calendar-and-tdarr-move.md); where Watching and People go is [0014](../decisions/0014-watching-and-people.md).

| #   | Work                                         | State  | Pull request | Scores (D / U / V) |
| --- | -------------------------------------------- | ------ | ------------ | ------------------ |
| 0   | Places: Calendar → Discover, Tdarr → Quality | merged | #83          | 8.5 / 8 / 7        |
| 1   | Deep session capture                         | merged | #84          | 8 / 8 / 8          |
| 2   | Faster, cheaper detection                    | merged | #85          | 7 / 7 / 7          |
| 3   | Offline geolocation                          | merged | #87          | 7.5 / 7 / 7        |
| 4   | Identities across servers                    | merged | #91          | 7 / 7.5 / 7        |
| 5   | Live sessions and stream control             | merged | #89          | 7 / 7 / 8          |
| 6   | Stream origin map                            | merged | #93          | 7 / 8 / 8          |
| 7   | Bandwidth and delivery                       | merged | #95          | 7.5 / 8 / 8        |
| 8   | Devices and client health                    | merged | #94          | 7.5 / 7 / 7        |
| 9   | Media server transcodes (Converted streams)  | merged | #90          | 7 / 7.5 / 7        |
| 10  | Live TV and music                            | merged | #98          | 7 / 8 / 7.5        |
| 11  | Catalog and content reports                  | merged | #92, #101    | 8 / 7.5 / 7.5      |
| 12  | Sharing and misuse signals                   | merged | #103         | 7.5 / 7.5 / 7      |
| 13  | Standing per person                          | merged | #105         | 8 / 7.5 / 7.5      |
| 14  | Violations and evidence log                  | merged | #108         | 7 / 7 / 8          |
| 15  | Rules and automations                        | merged | #107         | 7 / 7 / 7          |
| 16  | History import                               | merged | #110         | 7.5 / 6.5 / 6.5    |
| 17  | Read API                                     | merged | #99          | 7.5 / 7.5 / 7      |
| 18  | Tdarr library statistics                     | merged | #109         | 7.5 / 8.5 / 7.5    |

Scores: D design, U ease of use, V value, each from a reviewer who did not write the change. A
change merges once all three are 7 or above. Exception: History import (16) was merged by the owner's decision after a third round that left usability and value at 6.5.

## Decisions along the way

- Session capture (0015): per-minute samples are folded into hourly rows before they are deleted;
  the play row is written on change or once a minute. Instant updates (0016): a webhook is a
  doorbell, never a messenger.
- Numbers: decision records up to 0019 are taken (0017 geolocation, 0018 live sessions, 0019 converted streams), 0020 is Identities, 0021 the origin map, 0022 Devices (no migration) and 0023 Delivery (migration 0019), 0024 Live TV and music (migration 0022), 0025 Catalog (migration 0021; the follow-up in review on `catalog-fixes`: filters, posters, composition, days of room, migration 0024 genres), 0031 Read API (migration 0023); migrations: 0016 stream control, 0017 tone mapping not guessed, 0018 Identities.

- History import ([0030](../decisions/0030-history-import.md), guide [History import](../guide/history-import.md)): Watching → History, admin only. The source is staged on disk and read in two bounded passes (preview, then batches with a saved cursor); one rule for duplicates (same account and title within 5 minutes); an imported play is marked (`import_id`) and unknown fields stay null, never zero; the retention clean-up leaves imports alone; a roll-back takes out exactly what one import added. Files (CSV, JSON Lines, SQLite) are read with a column mapping, a date format and a time zone chosen on the page. Migration 0029.
- Places: decisions 0013 (the move) and 0014 (where Watching and People go).
- Live sessions and stream control: [decision 0018](../decisions/0018-live-sessions.md).
- The Tdarr page keeps its name, Transcoding; media-server conversions are "Converted streams".
- Live TV and music ([0024](../decisions/0024-live-tv-and-music.md), guide [Live TV and Music](../guide/live-tv-music.md)): two tabs of Watching, admin only. Music is listening time, sittings and a rhythm, not plays per day; live TV is channels and different channels at once against the tuners the server reports (unknown tuners get no verdict). Statistics counts films and shows only and says how much it leaves out. Migration 0022 adds `stream_history.channel` and `stream_live_hourly`.
- Bandwidth and delivery ([0023](../decisions/0023-delivery.md), guide [Delivery](../guide/delivery.md)): the rollup learns the busiest minute of what leaves home, so a LAN stream does not count against the upload; unknown is never zero; data moved is measured or labelled as an estimate; Pause while streaming is a section of Watching → Delivery. Migration 0019.
- Devices ([0022](../decisions/0022-devices.md), guide [Devices](../guide/devices.md)): a tab of People, admin only. The conversion load is a stated-guess weight of the converted minutes per week; a device with fewer than 5 plays of known delivery has no load, not zero; a device is judged on its own plays; new and shared are flags, not verdicts. No migration.
- Signals ([0026](../decisions/0026-signals.md), guide [Signals](../guide/signals.md)): People → Signals, admin only. A signal is one row per pattern written by a bounded background pass (5 s, 500 people, 3000 plays each; resumes), never computed on a visit; confidence is a word, never a status colour; "expected" teaches the rules what is normal for a person and can be taken back; every detection is tried on the last 90 days before it is saved; evidence holds no raw address; towns follow the privacy setting. Migration 0025.
- Standing ([0027](../decisions/0027-standing.md), guide [Standing](../guide/standing.md)): a number per person in People, on the person's page and in a signal's evidence; admin only, never a verdict, takes no action. It moves only when you confirm a signal or adjust by hand (acknowledged and expected never); it is never stored but worked out from a ledger of movements that each keep their own terms (weights per kind are editable), counts in full then fades by the clock, and a merged person takes the lowest of their histories. Migration 0026.
- Automations ([0029](../decisions/0029-automations.md), guide [Automations](../guide/automations.md)): People → Automations, admin only (it departs from 0014, which put Rules on Home). A closed list of actions (tell me, message the player, end a stream with a reason the viewer reads) that never touches a media-server account; a new rule only watches and writes what it would have done; a rule that can reach a player is tried on the last days and confirmed before it acts, and any edit puts it back to watching; the log is the limiter (cool-down per person, daily cap per rule, hourly caps, a master switch); a signal marked expected never fires. Migration 0027.
- Violations log ([0028](../decisions/0028-violations-log.md), guide [Violations and evidence log](../guide/violations-log.md)): People → Signals → Log (replaces the Confirmed view), admin only. An append-only log written in the decision's own transaction (fail closed), not a second state; a small brief per event and a full copy of the evidence only when confirmed, so a case survives the pruning of its plays; notes are added, never edited; every export is an entry; old events fold into monthly counts. Migration 0028.
- Identities ([0020](../decisions/0020-identities.md), guide [People](../guide/people.md)): People is a place of its own, admin only. One person has one account per server; strong needs two independent kinds of evidence; address evidence needs addresses kept in full; forgetting a person is for good.
- Read API ([0031](../decisions/0031-read-api.md), guide [API](../guide/api.md)): `/api/v1`, read only, behind keys made in Settings → API keys (admin only), with the whole API shown in Settings → API reference (no try-it, no key in the browser); the answer of each endpoint is an allowlist, the OpenAPI document is generated from it, the personal scopes (`sessions:read`, `people:read`, `addresses:read`) are ticked on purpose and a key never reaches further than its maker; a call costs 1, 5 or 10 of a key's per-minute limit and the reports also share a budget across keys; a right key is never held back by wrong keys from its address. Version 1 only grows, a deprecated route lives twelve months. Migration 0023.
- Tdarr library statistics ([0032](../decisions/0032-tdarr-library-stats.md), guide [Tdarr](../guide/tdarr.md)): Quality → Transcoding → Libraries, admin only. The per-library statistics Tdarr already sends with the numbers Wardarr read (status of transcodes and health checks, video codecs, containers, resolutions, audio codecs) are read from the same one request per library, cached five minutes; the page states findings (most of a library is H.264, 38% already HEVC, files waiting, failed health checks, a rough saving said to be rough); what Tdarr did not send is said as not reported, never drawn as zero. Not verified against a live Tdarr: the nested shape Tdarr 2.2x and 2.7x return (observed from public sample data) is read first, other layouts only as a fallback. No migration, no new table.
- Origin map ([0021](../decisions/0021-origin-map.md), guide [Origins](../guide/origins.md)): Watching → Origins, admin only. A self-hosted public-domain world outline; places are drawn as wide as the location database says (rings, hatched countries), networks that are no place are classes, and a person seen in two far-apart places at once is "to look at", never scored.
- Catalog ([0025](../decisions/0025-catalog.md), guide [Catalog](../guide/catalog.md)): Library → Catalog, admin only; what the media servers hold, duplicates, and titles nobody has played as far as Wardarr saw. Wardarr only suggests, it never deletes. Migrations 0021 and 0024 (genres). Follow-up merged (#101): filters (codec, genre, year, size, added), poster view, composition cuts, days of room per disk, and the review fixes.
