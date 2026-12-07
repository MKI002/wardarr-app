<div align="center">

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.png" />
  <img src="docs/assets/banner-dark.png" alt="Wardarr: one calm place for your whole media stack. Self-hosted control center for the *arr apps, download clients, media servers, Seerr and Tdarr." width="100%" />
</picture>

<a href="https://mki002.github.io/wardarr-app/"><b>Try the live demo</b></a> ·
<a href="#install">Install</a> ·
<a href="#a-tour">Tour</a> ·
<a href="#configuration">Configuration</a> ·
<a href="#guides">Guides</a> ·
<a href="README.de.md">Deutsch</a>

[![CI](https://github.com/MKI002/wardarr-app/actions/workflows/ci.yml/badge.svg)](https://github.com/MKI002/wardarr-app/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/MKI002/wardarr-app?color=5b45e0&label=release)](https://github.com/MKI002/wardarr-app/releases)
[![Container image](https://img.shields.io/badge/image-ghcr.io-5b45e0)](https://github.com/MKI002/wardarr-app/pkgs/container/wardarr-app)
[![Live demo](https://img.shields.io/badge/demo-live-5b45e0)](https://mki002.github.io/wardarr-app/)
[![License: MIT](https://img.shields.io/badge/license-MIT-5b45e0.svg)](LICENSE)

</div>

Wardarr keeps watch over your \*arr apps, download clients, media servers, Seerr and Tdarr, so
you don't have to. It groups problems by their cause, frees stuck downloads with care, searches
for missing titles at a gentle pace and lets everyone at home ask for something to watch. It
also shows who is watching right now, where from, and whether your upload can carry it.

<p align="center">
  <img src="docs/assets/tour.gif" alt="A short tour through Wardarr: the overview, issues, the service map, browsing, statistics, the calendar, file scores, stuck downloads, indexer comparison and the command palette" width="100%" />
</p>

<p align="center"><sub>Every picture shows the invented demo setup. Titles, users and numbers are made up; the films are in the public domain.</sub></p>

## Why Wardarr

A media stack is a dozen apps that each know a little. When one indexer fails, three of them
complain in three different places. Wardarr reads them all, works out what actually went wrong
and tells you in one sentence, with the fix one click away. Everything else it does follows
the same idea: **show what matters at a glance, explain the rest when asked, and never act
behind your back.**

- **Calm by default.** Problems that fix themselves within a minute stay quiet. Stuck
  downloads start in preview, auto search has a budget, and every profile sync shows a
  preview first.
- **Made for your setup.** Two Sonarrs, a 4K Radarr, three media servers: every product can be
  connected as often as you like. Wardarr detects each service's version and API and keeps up
  when you update.
- **Yours.** One container, one SQLite file, no cloud account, no telemetry, no calls home.
- **Private by design.** The map and the location lookup run on your own server, from files on
  it; Wardarr never sends an address to a lookup service and never downloads a database. Player
  addresses are kept as a fingerprint by default (shortened, in full or not at all if you
  prefer), and only admins ever see addresses or places.

## What it does

- **Issues by cause**, with the fix one click away, and a map of how your stack connects.
- **Browse and request** through Seerr, with one calendar for every \*arr app.
- **Watching:** every live stream with safe stream control, a map of where plays came from, and
  a check whether your upload can carry your streams. New streams show within seconds, and at once
  when your media server calls Wardarr.
- **People:** viewers across servers, and the one device that makes a server convert.
- **Statistics and storage** with a forecast for every disk.
- **File scores, auto search at a calm pace, TRaSH Guides profile sync** and Tdarr.
- **Stuck downloads** handled with care, dangerous file types kept out, indexers compared.
- **Notifications and backups**, in English and German.

## A tour

Wardarr has eight places in its sidebar, one for each question you open it with.

### Home: is everything fine?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/issues.png" alt="Issues: one entry per cause, the trend of the last 14 days and the most affected services" /></td>
    <td width="50%"><img src="docs/screenshots/map.png" alt="Service map: every service, how they connect and the disks they share" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Issues by cause, not by message.</b> One failing indexer becomes one issue with the instances it affects, the fix and a link to the right settings page. Mute what you know about; resolved issues stay in the history.</td>
    <td valign="top"><b>A map of your stack</b>, drawn from what the services report about each other: which app sends to which download client, which disk they share, and where it breaks.</td>
  </tr>
</table>

The **Overview** answers the question on one screen: what needs you, what is streaming, and what is downloading right now.

### Discover: what can I ask for, and when does it arrive?

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/discover.png" alt="Browse: trending films and series, marked when they are in the library, on their way or requested" /></td>
    <td width="33%"><img src="docs/screenshots/requests.png" alt="Requests waiting for approval, approved, on their way and available" /></td>
    <td width="33%"><img src="docs/screenshots/calendar.png" alt="Calendar: releases of the next days from every Sonarr, Radarr, Lidarr and Readarr" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Browse and request.</b> Trending, popular and search. Requests go through Seerr as the right Seerr user, so its permissions, quotas and approvals stay in charge. Standard or 4K.</td>
    <td valign="top"><b>Requests</b> to approve, decline, adjust or retry, with every step from waiting to available.</td>
    <td valign="top"><b>Calendar: what comes next.</b> One calendar for every Sonarr, Radarr, Lidarr and Readarr, the same release from two instances shown once, and a private iCal link for your calendar app.</td>
  </tr>
</table>

### Watching: who is watching, and how does it reach them?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/now.png" alt="Now: the streams running on the media servers, how each reaches the player, with buttons to send a message or end a stream" /></td>
    <td width="50%"><img src="docs/screenshots/origins.png" alt="Origins: the share of plays from outside the home network, a map of the places plays came from and a pair to look at" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Now.</b> Every stream on Jellyfin, Plex and Emby, how it reaches the player and which ones someone waits on, first. Admins can send a message (Jellyfin, Emby) or end a stream (all three); nothing happens before you confirm, and every action is logged. <a href="docs/guide/watching.md">Guide</a></td>
    <td valign="top"><b>Origins.</b> Where plays came from, on a map that ships with Wardarr, so no map service sees anything. It needs a location database you provide; without one it still shows how much came from outside your home network. Two places far apart at once are a reason to look, not a verdict. <a href="docs/guide/origins.md">Guide</a></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/delivery.png" alt="Delivery: how many more streams would have fit in the upload at the busiest time, and the load on the upload over 30 days" /></td>
    <td width="50%"><img src="docs/screenshots/stream-pause.png" alt="Pause while streaming: what is held back while people watch, which streams count and the recent pauses" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Delivery: can my upload carry my streams?</b> You tell Wardarr your upload speed; it says how many more streams would have fit at the busiest time and when the upload was nearly full. Players at home never count against it. Another view shows the data each person moved. <a href="docs/guide/delivery.md">Guide</a></td>
    <td valign="top"><b>Pause while streaming</b>, also in Delivery. While someone watches, SABnzbd pauses or slows down and Tdarr nodes wait, each with its own rule (any stream or converted ones, at home or outside, how many). Wardarr only gives back what it paused itself.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/live-tv.png" alt="Live TV: the channels by time watched, when the TV is on, and how many different channels ran at once against the tuners" /></td>
    <td width="50%"><img src="docs/screenshots/music.png" alt="Music: time listened, the week as ridges by hour, how long a sitting lasts and what is new" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Live TV.</b> Which channels are watched and when, and whether your tuners keep up: viewers of one channel share a tuner, so what counts is how many different channels run at once. When the server does not say how many tuners it has, the page shows the demand and gives no verdict. <a href="docs/guide/live-tv-music.md">Guide</a></td>
    <td valign="top"><b>Music.</b> Counted in listening time and sittings, not plays per day: when the week is musical, how long a sitting lasts, how much was new to the listener, and the artists, albums and tracks that carry it. Statistics counts films and shows only and says how much it leaves out. <a href="docs/guide/live-tv-music.md">Guide</a></td>
  </tr>
</table>

### People: who watches, and on what?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/people.png" alt="People: one row per viewer with a dot for each media server, and a suggestion to join accounts that look like one person" /></td>
    <td width="50%"><img src="docs/screenshots/devices.png" alt="Devices: the devices that cause most of the conversion load, with the reason for each" /></td>
  </tr>
  <tr>
    <td valign="top"><b>People.</b> One row per viewer, one dot per media server. When accounts on two servers look like one person, Wardarr suggests a match and shows its evidence; nothing is merged before you choose, and every change can be undone. <a href="docs/guide/people.md">Guide</a></td>
    <td valign="top"><b>Devices.</b> Which device makes a server convert the most, mostly because of what, and what would stop it. The load is a stated guess at relative effort, not a processor measurement. <a href="docs/guide/devices.md">Guide</a></td>
  </tr>
</table>

Now, Origins, Live TV, Music, People and Devices are for admins and appear once a media server is connected.

### Library: what do I have, and is there room?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/library.png" alt="Statistics: hours watched, plays per day, when people watch and the most watched titles" /></td>
    <td width="50%"><img src="docs/screenshots/storage.png" alt="Storage: the tightest disk with its forecast, growth per day and the apps that use it" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Statistics.</b> Sizes and counts per media server, plays per day, when people watch and the most watched titles.</td>
    <td valign="top"><b>Storage with a forecast.</b> Every disk your apps use, counted once even when several apps share it, with the day it will be full at the current pace. A disk that fills up soon becomes an issue before downloads stop.</td>
  </tr>
</table>

### Quality: how good are my files, and what does Wardarr do?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/quality.png" alt="File scores: how many files reached their upgrade target and what holds the rest back" /></td>
    <td width="50%"><img src="docs/screenshots/hunting.png" alt="Auto search: calls left this hour, the searches planned next and the results" /></td>
  </tr>
  <tr>
    <td valign="top"><b>File scores.</b> How close every file comes to the best file your quality profiles allow, and which formats hold them back. The worst ones are one click from a search.</td>
    <td valign="top"><b>Auto search at a calm pace.</b> Missing titles and upgrades are searched a few at a time, within a budget of API calls, with a pause when indexers are down and a list of what comes next and why.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/trash.png" alt="Profile sync: instances in sync with the TRaSH Guides, templates and the guard" /></td>
    <td width="50%"><img src="docs/screenshots/tdarr.png" alt="Transcoding: space saved, nodes and their jobs, and the files that failed" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Profile sync with the TRaSH Guides.</b> Quality profiles, custom formats, sizes and naming for any number of Sonarrs and Radarrs. Every sync shows a field-by-field preview and takes a backup you can roll back; a guard reports drift or fixes it.</td>
    <td valign="top"><b>Transcoding.</b> What Tdarr saved, its nodes and their workers, and the files that failed. A node that goes offline or a job that stops moving becomes an issue.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/converted-streams.png" alt="Converted streams: the share of stream time the media servers converted, per day, with the cause" /></td>
    <td width="50%" valign="top"><br /><b>Converted streams.</b> Which formats and players make Plex, Jellyfin and Emby convert while people watch, how much time that costs and what would stop it. It is about streams, not about Tdarr converting files on disk. <a href="docs/guide/converted-streams.md">Guide</a></td>
  </tr>
</table>

**Every automatic step starts careful.** Previews come first, budgets cap the load on your indexers, and switching from preview to doing is always your click.

### Downloads: what is stuck, and what was kept out?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/cleaner.png" alt="Stuck downloads in preview mode with the downloads it watches and their strikes" /></td>
    <td width="50%"><img src="docs/screenshots/gatekeeper.png" alt="Blocked files: downloads with dangerous file types, the indexers they came from and what was blocked recently" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Stuck downloads, handled with care.</b> Wardarr starts in preview and shows what it would do. Stuck, failed and stalled downloads collect strikes before anything is removed, and clean imports wait for your review.</td>
    <td valign="top"><b>Blocked files.</b> File types that never belong in a release (<code>.exe</code>, <code>.scr</code>, <code>.lnk</code>) are kept out of your downloads, and every blocked download counts against the indexer that sent it.</td>
  </tr>
</table>

### Indexers: which ones are worth it?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/indexers.png" alt="Indexer status from Prowlarr with queries, grabs, failures and response times" /></td>
    <td width="50%"><img src="docs/screenshots/indexer-insights.png" alt="Compare: successful searches, where each app gets its indexers from and what is worth a look" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Status.</b> Queries, grabs, failures and response times per indexer from Prowlarr, and which apps are left without a working one.</td>
    <td valign="top"><b>Compare.</b> Whether each app takes its indexers from Prowlarr, has its own or both, which entries are missing or twice, and how every indexer does over the last day up to 90 days.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/indexer-priorities.png" alt="Priorities: the score of each indexer and the priority Wardarr would set at the next run" /></td>
    <td width="50%" valign="top"><br />Under <b>Settings</b> live the connections, users, <b>notifications</b> (e-mail, ntfy, Discord, Gotify, Telegram or any webhook) and <b>backups</b> with smart retention, a backup before every database update and one-click restore.</td>
  </tr>
  <tr>
    <td valign="top"><b>Priorities.</b> An optional daily run turns the scores into indexer priorities in Prowlarr and in the apps Prowlarr does not keep in sync. Preview only until you say otherwise.</td>
  </tr>
</table>

### Everywhere

<table>
  <tr>
    <td width="64%"><img src="docs/screenshots/palette.png" alt="Command palette opened with Ctrl K, searching for Radarr" /></td>
    <td width="18%"><img src="docs/screenshots/phone-dark.png" alt="Wardarr overview on a phone in the dark theme" /></td>
    <td width="18%"><img src="docs/screenshots/phone-light.png" alt="Wardarr overview on a phone in the light theme" /></td>
  </tr>
</table>

Press <kbd>Ctrl</kbd> <kbd>K</kbd> (or <kbd>⌘</kbd> <kbd>K</kbd>, or <kbd>/</kbd>) to jump to any
page, setting or service. Dark and light themes follow your system, the app installs on your
phone and works fully with a keyboard, in English and German.

## Supported services

| Kind             | Services                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Media management | <img src="apps/web/src/assets/logos/sonarr.svg" height="16" alt="" /> Sonarr · <img src="apps/web/src/assets/logos/radarr.svg" height="16" alt="" /> Radarr · <img src="apps/web/src/assets/logos/lidarr.svg" height="16" alt="" /> Lidarr · <img src="apps/web/src/assets/logos/whisparr.svg" height="16" alt="" /> Whisparr · <img src="apps/web/src/assets/logos/readarr.svg" height="16" alt="" /> Readarr (no longer developed upstream) · <img src="apps/web/src/assets/logos/bazarr.png" height="16" alt="" /> Bazarr |
| Indexers         | <img src="apps/web/src/assets/logos/prowlarr.svg" height="16" alt="" /> Prowlarr                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Download clients | <img src="apps/web/src/assets/logos/sabnzbd.svg" height="16" alt="" /> SABnzbd · <img src="apps/web/src/assets/logos/nzbget.svg" height="16" alt="" /> NZBGet · <img src="apps/web/src/assets/logos/qbittorrent.svg" height="16" alt="" /> qBittorrent · <img src="apps/web/src/assets/logos/transmission.svg" height="16" alt="" /> Transmission · <img src="apps/web/src/assets/logos/deluge.png" height="16" alt="" /> Deluge                                                                                             |
| Media servers    | <img src="apps/web/src/assets/logos/jellyfin.svg" height="16" alt="" /> Jellyfin · <img src="apps/web/src/assets/logos/plex.svg" height="16" alt="" /> Plex · <img src="apps/web/src/assets/logos/emby.png" height="16" alt="" /> Emby                                                                                                                                                                                                                                                                                       |
| Requests         | <img src="apps/web/src/assets/logos/seerr.svg" height="16" alt="" /> Seerr                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Transcoding      | Tdarr                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Missing one? Adapters are small and self-contained, see the [adapter guide](docs/guide/adapters.md).

## Install

Wardarr runs as one container. Images for `linux/amd64` and `linux/arm64` are published to the
GitHub Container Registry.

### Docker Compose

```yaml
services:
  wardarr:
    image: ghcr.io/mki002/wardarr-app:latest
    container_name: wardarr
    restart: unless-stopped
    ports:
      - '8484:8484'
    volumes:
      - ./wardarr:/data
    environment:
      TZ: Etc/UTC
```

```sh
docker compose up -d
```

A commented example with every option is in [deploy/docker-compose.yml](deploy/docker-compose.yml).

### docker run

```sh
docker run -d --name wardarr --restart unless-stopped \
  -p 8484:8484 -v "$PWD/wardarr:/data" \
  ghcr.io/mki002/wardarr-app:latest
```

### Unraid

Add the template from [deploy/unraid/wardarr.xml](deploy/unraid/wardarr.xml) under
**Docker → Template repositories**, or copy it to `/boot/config/plugins/dockerMan/templates-user/`.
The appdata folder becomes `/data`; the template runs Wardarr as `99:100`, the usual Unraid owner of appdata.
Create the folder with that owner before the first start, because Docker creates a missing one as `root`:

```sh
mkdir -p /mnt/user/appdata/wardarr && chown 99:100 /mnt/user/appdata/wardarr
```

Fields you leave blank in the template count as not set.

### First start

Open `http://<your-server>:8484`. The setup wizard creates the first admin and walks you through
adding your services. Only admins can add services; everyone else can discover, request and
look at the library.

The data folder must be writable by user `1000:1000`. It holds the SQLite database and the
generated encryption key, so include it in your backups.

## Configuration

Everything else is set in the web interface. These environment variables are optional:

| Variable                  | Default   | What it does                                                                                                                     |
| ------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `WARDARR_PORT`            | `8484`    | Port to listen on.                                                                                                               |
| `WARDARR_HOST`            | `0.0.0.0` | Address to listen on.                                                                                                            |
| `WARDARR_DATA_DIR`        | `/data`   | Database and generated key.                                                                                                      |
| `WARDARR_BACKUP_DIR`      | `backups` | Folder for Wardarr's own backups; `backups` inside the data folder when not set. Put it on another disk if you can.              |
| `WARDARR_SECRET_KEY`      | generated | 32-byte key (base64 or hex) that encrypts stored credentials. Generated on first start and kept in the data folder when not set. |
| `WARDARR_PUBLIC_URL`      | none      | Address you open Wardarr at, for notification and webhook links.                                                                 |
| `WARDARR_TRUST_PROXY`     | `false`   | Trust `X-Forwarded-*` headers. Turn on behind a reverse proxy.                                                                   |
| `WARDARR_COOKIE_SECURE`   | `auto`    | Secure flag on the session cookie; `auto` sets it for HTTPS requests.                                                            |
| `WARDARR_HTTP_TIMEOUT_MS` | `10000`   | Timeout for calls to your services.                                                                                              |
| `WARDARR_LOG_LEVEL`       | `info`    | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.                                                                  |
| `WARDARR_TRASH_DIR`       | none      | Local checkout of the TRaSH Guides, used instead of downloading them from GitHub.                                                |
| `WARDARR_GEOIP_CITY`      | none      | Location database (`.mmdb`, e.g. GeoLite2 City) instead of one uploaded in Settings. Wardarr never downloads one itself.         |
| `WARDARR_GEOIP_ASN`       | none      | Network database (`.mmdb`, e.g. GeoLite2 ASN) instead of one uploaded in Settings.                                               |

### Behind a reverse proxy

Serve Wardarr on its own (sub)domain, set `WARDARR_TRUST_PROXY=true` and, for notification
links, `WARDARR_PUBLIC_URL`. Wardarr does not need WebSockets; live updates use
server-sent events, so turn off response buffering for `/api/events` if your proxy buffers.

## Security and privacy

- Every page and API call needs a login, except the login, the setup wizard and `/healthz`.
- Passwords are hashed with Argon2id. API keys and tokens are encrypted with AES-256-GCM,
  never sent back to the browser and masked in logs.
- Only admins can add services. Wardarr refuses addresses that point at cloud metadata or
  link-local ranges and never forwards credentials on redirects. Your LAN is fine.
- The container runs as an unprivileged user.
- No telemetry, no analytics, no calls home. Posters are loaded through Wardarr, so the poster
  host never sees who is looking.
- Places come from a database file on your own server, and the map is a file that ships with
  Wardarr. No address, title or name goes to a lookup or map service; Wardarr never downloads a
  database itself.
- Only admins see player addresses, places and devices. By default Wardarr keeps an address
  only as a fingerprint made with your server's secret key; you can choose the network only, the
  full address or nothing, and how long (90 days by default), under Settings → Privacy. See
  [Locations and addresses](docs/guide/locations.md).

Found a vulnerability? Please read [SECURITY.md](SECURITY.md).

## Guides

- [Queue Cleaner](docs/guide/queue-cleaner.md): rules, defaults and why to switch off other
  queue cleaners before arming it.
- [Hunting](docs/guide/hunting.md): pace, limits and results.
- [Discover and requests](docs/guide/discover-and-requests.md): how requests reach Seerr and
  how users are linked.
- [TRaSH Guides](docs/guide/trash-guides.md): templates, previews, rollbacks and the guard.
- [Storage](docs/guide/storage.md): how disks are counted and how the forecast works.
- [Quality score](docs/guide/quality-score.md): how the perfect file of a profile is built and
  what the page counts.
- [Library and indexers](docs/guide/library.md): what is counted and how often.
- [Catalog](docs/guide/catalog.md): what the media servers hold, titles held twice, titles nobody
  plays and titles people give up on, with how sure Wardarr is.
- [Indexer insights](docs/guide/indexer-insights.md): sources, the score and what is stored.
- [Gatekeeper](docs/guide/gatekeeper.md): blocking dangerous file types and how blocked downloads
  count against an indexer.
- [Stack map](docs/guide/stack-map.md): how Wardarr draws your stack from what the services report.
- [Backups](docs/guide/backups.md): smart retention, restoring and moving to a new server.
- [Calendar](docs/guide/calendar.md): what the calendar shows and how the iCal link stays private.
- [Tdarr](docs/guide/tdarr.md): what Wardarr reads from Tdarr and when it raises an issue.
- [Watching: Now](docs/guide/watching.md): what a live stream shows, what a media server does not
  say, and how sending a message or ending a stream works.
- [Origins](docs/guide/origins.md): the map of where plays came from, what a place means and the
  limits of the page.
- [Live TV and Music](docs/guide/live-tv-music.md): channels, whether the tuners are enough, and
  music counted in listening time and sittings.
- [Delivery](docs/guide/delivery.md): how much of your upload streams use and when it was nearly
  full, what each person moved, and Pause while streaming: what Wardarr pauses while people watch,
  when, and how it gives back only what it paused itself.
- [People](docs/guide/people.md): viewers across servers, how matches are suggested, merging and
  undoing.
- [Devices](docs/guide/devices.md): how the conversion load of a device is counted.
- [Converted streams](docs/guide/converted-streams.md): which formats and players make a server
  convert, and what would stop it.
- [Instant updates](docs/guide/instant-updates.md): how fast Wardarr sees new streams, and the
  webhook that lets Plex, Emby and Jellyfin (with its plugin) tell it at once.
- [What Wardarr remembers about a play](docs/guide/session-capture.md): how a play was delivered,
  what is read from each media server and how long it is kept.
- [Locations and addresses](docs/guide/locations.md): local location databases, what Wardarr
  says about an address, and what it keeps of it for how long.
- [Download client checks](docs/guide/download-clients.md): what Wardarr checks in each
  download client and why some checks wait.
- [Notifications](docs/guide/notifications.md): channels, events and the webhook format.
- [Writing an adapter](docs/guide/adapters.md): add support for another service.
- [Live demo](docs/demo.md): how the demo is built and why its films are public domain.
- [Design decisions](docs/decisions/): why Wardarr works the way it does.

## Development

Requirements: Node.js 24, pnpm 10, gitleaks and exiftool.

```sh
pnpm install
pnpm dev
```

`pnpm lint`, `pnpm typecheck`, `pnpm test` and, after `pnpm build`, `pnpm test:e2e` run the
checks. A local setup with invented services lives in [testbed/](testbed/README.md). Read
[CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request; the
[privacy guard](docs/privacy-guard.md) explains the hooks that keep personal data out of the
repository, and [docs/DESIGN.md](docs/DESIGN.md) how Wardarr looks, moves and speaks.

The screenshots in this README come from the demo build, so they never show a real library:
`pnpm --filter @wardarr/web build:demo && node scripts/screenshots/capture.mjs`, and the tour
animation with `node scripts/screenshots/tour.mjs` (needs ffmpeg).

## License

[MIT](LICENSE). Copyright The Wardarr Authors.

Wardarr is not affiliated with Sonarr, Radarr, Prowlarr, Seerr, Tdarr, Jellyfin, Plex, Emby or any
other project it connects to. Their logos belong to those projects and are used under their own
licenses, listed in [NOTICE.md](NOTICE.md).
