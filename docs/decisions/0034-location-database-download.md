# 0034: The location database downloads itself

Status: accepted. Changes [0017](0017-geolocation-and-address-privacy.md) in two points: Wardarr
now downloads a database, and a place without an accuracy radius keeps its town.

## Why

0017 had the admin bring a database file. In practice nobody did: the location card asked people
to find, download and upload a file they had never heard of, and without it the Origins map,
the place columns and the travel signals stayed empty. Other self-hosted tools name the town of a
player out of the box. A location feature that needs homework is a feature that does not exist.

## What Wardarr does now

- Soon after start (`geo:download`, every 3 hours, 15 s after start) Wardarr fetches the free
  DB-IP Lite files, `dbip-city-lite-YYYY-MM.mmdb.gz` and `dbip-asn-lite-YYYY-MM.mmdb.gz`, from
  `download.db-ip.com`, unpacks them as they arrive (capped at 512 MB) to a temporary file and
  puts them in `geoip/dbip-city.mmdb` and `geoip/dbip-asn.mmdb` once they read as the right
  kind. The month of each file, the last check and the last error are kept in
  `geoip/download.json`, so a restart does not download again.
- The current month is asked for first; while it is not out yet (404), last month's file is
  taken, and the new month is asked for once a day. A failed download keeps the file in place
  and is tried again after 6 hours. Only one copy of a database is in memory, as with uploads.
- The order of the slots is: a path in the environment, then an upload, then the download. The
  download never touches a slot the admin filled.
- An admin can switch the download off in Settings → Privacy (`geoDownload` in the
  `privacy_settings` row, so it survives a restore); `WARDARR_GEOIP_DOWNLOAD=false` turns it off
  for good, before the first start.

## Why DB-IP Lite, and why a file and not a lookup service

| Option                              | Setup        | Licence for us                      | Player addresses leave the server |
| ----------------------------------- | ------------ | ----------------------------------- | --------------------------------- |
| DB-IP Lite, downloaded              | none         | CC BY 4.0, credit only              | no                                |
| MaxMind GeoLite2, downloaded        | account, key | EULA: no redistribution, key needed | no                                |
| Online lookup (ip-api and the like) | none         | often non-commercial, rate-limited  | yes, every one                    |
| DB-IP file baked into the image     | none         | CC BY 4.0                           | no                                |

A lookup service would send every player's address to a third party, which 0017 rightly ruled
out. Baking the file into the image would add about 130 MB to every update and still go stale
between releases. DB-IP Lite needs no account, is updated monthly, uses the MaxMind format the
reader already handles, and asks only for a credit: "IP geolocation by DB-IP", linked, wherever
its places are shown (Settings → Privacy and the Origins page, `DbipCredit`) and in NOTICE.md.

The download is not a call home: it fetches a public file and sends no data of the server or its
players. The privacy promise ("no address, title or name goes to a lookup or map service") is
unchanged.

## Places without an accuracy radius

The DB-IP files give a town and a point but no accuracy radius. 0017 named only the country in
that case, which made the free file nearly useless. Now a place without a radius keeps its town,
region and point, and is shown as approximate. Everything that measures distances already treats
a missing radius as `UNSURE_KM` (250 km), so the travel and "streams far apart" checks stay as
careful as before. A database that does state a radius wider than 250 km still gives only the
country.
