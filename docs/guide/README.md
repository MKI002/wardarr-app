# Guides

How Wardarr works, page by page. Each guide says what a page counts, what it does not know and
what it keeps. New here? Start with [Install and configure](install.md).

- [Install and configure](install.md): Docker, Unraid, first start, settings, reverse proxy,
  security and supported services.
- [Queue Cleaner](queue-cleaner.md): rules, defaults and why to switch off other
  queue cleaners before arming it.
- [Hunting](hunting.md): pace, limits and results.
- [Discover and requests](discover-and-requests.md): how requests reach Seerr and
  how users are linked.
- [TRaSH Guides](trash-guides.md): templates, previews, rollbacks and the guard.
- [Storage](storage.md): how disks are counted and how the forecast works.
- [Quality score](quality-score.md): how the perfect file of a profile is built and
  what the page counts.
- [Library and indexers](library.md): what is counted and how often.
- [Catalog](catalog.md): what the media servers hold, titles held twice, titles nobody
  plays and titles people give up on, with how sure Wardarr is.
- [Indexer insights](indexer-insights.md): sources, the score and what is stored.
- [Gatekeeper](gatekeeper.md): blocking dangerous file types and how blocked downloads
  count against an indexer.
- [Stack map](stack-map.md): how Wardarr draws your stack from what the services report.
- [Backups](backups.md): smart retention, restoring and moving to a new server.
- [Calendar](calendar.md): what the calendar shows and how the iCal link stays private.
- [Tdarr](tdarr.md): what Wardarr reads from Tdarr and when it raises an issue.
- [Watching: Now](watching.md): what a live stream shows, what a media server does not
  say, and how sending a message or ending a stream works.
- [Origins](origins.md): the map of where plays came from, what a place means and the
  limits of the page.
- [Live TV and Music](live-tv-music.md): channels, whether the tuners are enough, and
  music counted in listening time and sittings.
- [Delivery](delivery.md): how much of your upload streams use and when it was nearly
  full, what each person moved, and Pause while streaming: what Wardarr pauses while people watch,
  when, and how it gives back only what it paused itself.
- [People](people.md): viewers across servers, how matches are suggested, merging and
  undoing.
- [Devices](devices.md): how the conversion load of a device is counted.
- [Converted streams](converted-streams.md): which formats and players make a server
  convert, and what would stop it.
- [Instant updates](instant-updates.md): how fast Wardarr sees new streams, and the
  webhook that lets Plex, Emby and Jellyfin (with its plugin) tell it at once.
- [What Wardarr remembers about a play](session-capture.md): how a play was delivered,
  what is read from each media server and how long it is kept.
- [Locations and addresses](locations.md): local location databases, what Wardarr
  says about an address, and what it keeps of it for how long.
- [Download client checks](download-clients.md): what Wardarr checks in each
  download client and why some checks wait.
- [Notifications](notifications.md): channels, events and the webhook format.
- [API](api.md): a read-only API with scoped keys for dashboards, scripts and home automation.
- [Writing an adapter](adapters.md): add support for another service.
- [Live demo](../demo.md): how the demo is built and why its films are public domain.
- [Design decisions](../decisions/): why Wardarr works the way it does.
