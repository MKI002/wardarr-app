# 0017: Locations from local files, and what is kept of player addresses

Status: accepted

## Only local databases, never a lookup service

Turning a player's address into a place could be one HTTP call to a lookup service. That call
would send every player's address to a third party, and Wardarr promises to call nobody but the
services you connected. So Wardarr reads MaxMind-format files (`.mmdb`) on its own disk:
GeoLite2 or GeoIP2 City/Country and ASN, or the DB-IP Lite files, which use the same format.
Wardarr does not download them either: their licences need the admin's own account, and a
download on a schedule would be a call home in disguise. The admin sets a path
(`WARDARR_GEOIP_CITY`, `WARDARR_GEOIP_ASN`) or uploads a file in **Settings → Privacy**.

Wardarr tells which slot an upload fills from the `database_type` in the file's own metadata,
so there is one upload button, not two. A path set in the environment wins over an upload and
cannot be replaced or removed from the interface. An upload streams to a temporary file with a
256 MB cap (the DB-IP city file is about 130 MB), is opened and probed with one lookup, and
only then replaces the old file.

## mmdb-lib, not a reader of our own

`mmdb-lib` (MIT, no dependencies of its own, 36 KB) reads straight from one Buffer and decodes
only the record a lookup reaches; nothing is turned into objects up front. The `maxmind`
package wraps the same reader with file watching and an LRU cache, both of which Wardarr
already does in a few lines, so it would add a second dependency for nothing. A reader of our
own is about 200 lines of binary parsing that would run over files uploaded by hand; a
maintained, widely used reader is the safer place for that.

Memory: the file sits in one Buffer outside the JavaScript heap, about 60 MB for GeoLite2
City, 130 MB for DB-IP City Lite and 8 MB for an ASN file. Node has no memory-mapped files;
reading records with positioned reads would save that memory at the cost of disk reads per
lookup, and is the way to go if a small NAS ever needs it. Answers are kept in a bounded LRU
(2,000 addresses), emptied when a database changes.

## Honest answers

- An address is classified before any database is asked (`classifyAddress` in
  `packages/core/src/geo`): private (RFC 1918, link-local, IPv6 unique local), loopback,
  carrier-grade NAT (the 100.64/10 block, also used by VPN meshes), reserved (documentation,
  multicast, benchmarking, everything outside 2000::/3), public, or not an address. Only public
  addresses get a place. The interface names the kind instead of drawing a pin in the wrong
  country.
- Every place carries the database's accuracy radius. A town is named only when the database
  has one and is sure of it within 250 km; otherwise the region or the country is shown, with
  a note that the database knows no more. Countries are stored as ISO codes and named in the
  reader's language by the browser.
- A network that rents out servers is called a hosting network, with the reason: either its
  number is on a short, curated list (`HOSTING_ASNS`: large clouds, hosting companies and two
  networks known for VPN exits), or its registered name contains words such as hosting,
  cloud, data center, server or VPN. The list is short on purpose: calling a home connection
  "hosting" is worse than missing a VPN.
- Addresses in the documentation ranges are looked up too. No real database holds them, and it
  lets the tests and the demo use invented databases without touching real addresses.
- A database older than 60 days is called out of date. Address blocks change hands every
  month, so an old file quietly gets worse.

## What is kept of an address

Wardarr looks up the place while the address is in memory, then stores only what the settings
allow (`protectAddress`, `geoFields` in `apps/server/src/geo/privacy.ts`):

- **Fingerprint** (default): `h:` and 22 characters of HMAC-SHA256 over the canonical address.
  The key is derived from the server's secret key (`HMAC(secret, "wardarr:player-address:v1")`),
  so it is not the key that encrypts credentials and never leaves the server. The same address
  in any spelling (`::ffff:203.0.113.7`, `203.0.113.7:51000`) gives the same fingerprint, so
  "same home address" still works for matching people and devices. A plain hash would not
  protect anything: there are only four billion IPv4 addresses to try.
- **Network only**: /24 for IPv4, /48 for IPv6, the usual size of one customer's network.
- **Full address**: for admins who hunt problems and accept what that means.
- **Not at all**: nothing of the address is stored. The place is still looked up while the
  address is in memory, so country and network are kept; plays just cannot be matched by address.

Retention has two clocks, shown as bars on the page: the address is cleared after N days
(default 90), the town and coordinates after M days (default 90), and the country and network
stay as long as the play history. A play thus gets vaguer with time instead of vanishing all
at once. Coordinates are rounded to 0.01° (about 1 km); the databases are never finer.

The settings are one row (`privacy_settings`), kept in memory because the recorder reads them on
every poll. The stream recorder (`StreamHistoryService`) has three hooks, set when the app is
built: `protectAddress` (`privacy.protect`), `locate` (`geoFields(geo.lookup(address))`) and
`privacyCutoffs`. A new play gets its place columns in `stream_history` (kind, country, region,
town, rounded coordinates, accuracy, ASN, network name, hosting) in the same insert as the
protected address, so the raw address never reaches the database. The daily prune clears the
address of plays started before `addressBefore`, and region, town, coordinates and accuracy before
`cityBefore`. A new form applies to plays from then on: a stored network cannot be turned into a
fingerprint.

## Admin only

Addresses, places and the databases are personal data: every route is admin-only, and the
test lookup is a POST so an address never ends up in a URL or an access log.
