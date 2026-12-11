# Install and configure

Everything the README leaves out: the install variants, the first start, every setting you can
put in the environment, running Wardarr behind a reverse proxy, what it protects and what it
supports. Setting up services, users and notifications happens in the web interface.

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

A commented example with every option is in [deploy/docker-compose.yml](../../deploy/docker-compose.yml).

### docker run

```sh
docker run -d --name wardarr --restart unless-stopped \
  -p 8484:8484 -v "$PWD/wardarr:/data" \
  ghcr.io/mki002/wardarr-app:latest
```

### Unraid

Add the template from [deploy/unraid/wardarr.xml](../../deploy/unraid/wardarr.xml) under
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
| `WARDARR_GEOIP_DOWNLOAD`  | `true`    | `false`: never download the free DB-IP Lite location database, whatever Settings → Privacy says.                                 |
| `WARDARR_GEOIP_CITY`      | none      | Location database (`.mmdb`, e.g. GeoLite2 City) instead of the downloaded one or an upload.                                      |
| `WARDARR_GEOIP_ASN`       | none      | Network database (`.mmdb`, e.g. GeoLite2 ASN) instead of the downloaded one or an upload.                                        |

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
  Wardarr. No address, title or name goes to a lookup or map service. Wardarr downloads the free
  DB-IP Lite database once a month from `download.db-ip.com`; that request asks for the file and
  sends nothing else (`WARDARR_GEOIP_DOWNLOAD=false` turns it off).
- Only admins see player addresses, places and devices. By default Wardarr keeps an address
  only as a fingerprint made with your server's secret key; you can choose the network only, the
  full address or nothing, and how long (90 days by default), under Settings → Privacy. See
  [Locations and addresses](locations.md).

Found a vulnerability? Please read [SECURITY.md](../../SECURITY.md).

## Supported services

| Kind             | Services                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Media management | <img src="../../apps/web/src/assets/logos/sonarr.svg" height="16" alt="" /> Sonarr · <img src="../../apps/web/src/assets/logos/radarr.svg" height="16" alt="" /> Radarr · <img src="../../apps/web/src/assets/logos/lidarr.svg" height="16" alt="" /> Lidarr · <img src="../../apps/web/src/assets/logos/whisparr.svg" height="16" alt="" /> Whisparr · <img src="../../apps/web/src/assets/logos/readarr.svg" height="16" alt="" /> Readarr (no longer developed upstream) · <img src="../../apps/web/src/assets/logos/bazarr.png" height="16" alt="" /> Bazarr |
| Indexers         | <img src="../../apps/web/src/assets/logos/prowlarr.svg" height="16" alt="" /> Prowlarr                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Download clients | <img src="../../apps/web/src/assets/logos/sabnzbd.svg" height="16" alt="" /> SABnzbd · <img src="../../apps/web/src/assets/logos/nzbget.svg" height="16" alt="" /> NZBGet · <img src="../../apps/web/src/assets/logos/qbittorrent.svg" height="16" alt="" /> qBittorrent · <img src="../../apps/web/src/assets/logos/transmission.svg" height="16" alt="" /> Transmission · <img src="../../apps/web/src/assets/logos/deluge.png" height="16" alt="" /> Deluge                                                                                                   |
| Media servers    | <img src="../../apps/web/src/assets/logos/jellyfin.svg" height="16" alt="" /> Jellyfin · <img src="../../apps/web/src/assets/logos/plex.svg" height="16" alt="" /> Plex · <img src="../../apps/web/src/assets/logos/emby.png" height="16" alt="" /> Emby                                                                                                                                                                                                                                                                                                         |
| Requests         | <img src="../../apps/web/src/assets/logos/seerr.svg" height="16" alt="" /> Seerr                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Transcoding      | Tdarr                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Missing one? Adapters are small and self-contained, see the [adapter guide](adapters.md).

## Development

Requirements: Node.js 24, pnpm 10, gitleaks and exiftool.

```sh
pnpm install
pnpm dev
```

`pnpm lint`, `pnpm typecheck`, `pnpm test` and, after `pnpm build`, `pnpm test:e2e` run the
checks. A local setup with invented services lives in [testbed/](../../testbed/README.md). Read
[CONTRIBUTING.md](../../CONTRIBUTING.md) before you open a pull request; the
[privacy guard](../privacy-guard.md) explains the hooks that keep personal data out of the
repository, and [docs/DESIGN.md](../DESIGN.md) how Wardarr looks, moves and speaks.

The pictures in the README come from the demo build, so they never show a real library; see
[Live demo](../demo.md) for how to make them again.
