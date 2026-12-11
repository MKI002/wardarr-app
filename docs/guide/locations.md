# Locations and player addresses

Media servers report the address of each player. Wardarr turns it into a country, a town, a
point on the map and a network, using a database file on your own server. There is nothing to
set up: Wardarr downloads the free database by itself. **Settings → Privacy** decides what
Wardarr keeps of addresses and places, and for how long. Only admins see this section, and
only admins ever see addresses or places.

## The location database

Soon after the first start, Wardarr downloads the free **DB-IP Lite** files from
`download.db-ip.com` into `geoip/` in the data folder:

- **IP to City Lite** (about 120 MB to download, 130 MB on disk): country, region, town and a
  point for each address.
- **IP to ASN Lite** (about 8 MB): who runs the network, and whether it is a hosting network
  (a VPN, a proxy or a rented server).

DB-IP publishes new files at the start of each month, and Wardarr fetches them by itself. While
a month's file is not out yet, last month's stays in use. When a download fails, the file in
place stays and Wardarr tries again a few hours later; **Settings → Privacy** shows what went
wrong and has a _Try again now_ button.

**Your addresses stay home.** The download asks for the month's file and nothing else: no
player address, no title and no name is sent anywhere. Every lookup happens on your server.

The files are free under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), so Wardarr
names DB-IP wherever it shows their places ("IP geolocation by DB-IP"). They are not part of a
backup; a restored server downloads them again.

### Turning the download off

Under **Settings → Privacy → Download settings and your own database**, switch off _Download
and update the database automatically_. The file in place keeps working (and can then be
removed); it is just no longer updated. To make sure Wardarr never downloads anything, set
`WARDARR_GEOIP_DOWNLOAD=false` in the container's settings.

### A database of your own

Any file in the MaxMind database format (`.mmdb`) can be used instead, for example when you
already keep one up to date:

| Database               | Where to get it                                 | Account          |
| ---------------------- | ----------------------------------------------- | ---------------- |
| GeoLite2 City, Country | MaxMind, GeoLite2 download page                 | free MaxMind one |
| GeoLite2 ASN           | MaxMind, GeoLite2 download page                 | free MaxMind one |
| GeoIP2 City, ISP       | MaxMind, paid; works the same as the free files | paid             |

- **Upload**: _Upload a database_ in the same place. Wardarr reads the file's own description
  and puts it in the right slot, up to 256 MB. An upload wins over the downloaded file; remove
  it and Wardarr goes back to the download.
- **Path**: set `WARDARR_GEOIP_CITY` and/or `WARDARR_GEOIP_ASN` to a file, for example one
  that a separate updater keeps fresh. A path wins over both, and the page says so.

A file of your own is not updated by Wardarr. The page shows how old it is; after 60 days it is
marked out of date.

Without any database nothing breaks: plays get no country, town or provider, and the page says
so.

## What Wardarr says about an address

Before any database is asked, Wardarr sorts the address:

| Kind              | Examples                                     | Has a place |
| ----------------- | -------------------------------------------- | ----------- |
| Home network      | 10.x, 172.16–31.x, 192.168.x, fe80::, fd00:: | no          |
| This device       | 127.x, ::1                                   | no          |
| Carrier-grade NAT | the 100.64/10 block, 100.64.x to 100.127.x   | no          |
| Reserved          | documentation, multicast and unused ranges   | no          |
| Public            | everything else                              | yes         |

A home-network address for a player who is away usually means that something stands between
the player and the media server, such as a reverse proxy or a VPN in front of it; the media
server then reports that address instead of the player's. Carrier-grade NAT is shared by many
customers of one provider and used by VPN meshes, so it says nothing about where someone is. IPv4 addresses written as IPv6 (`::ffff:…`) count as the
IPv4 address.

For a public address, Wardarr shows what the database knows:

- The town, region and point on the map. DB-IP's free files give no accuracy, so Wardarr calls
  such a place approximate; the maps draw it with a 250 km circle of doubt, and the checks for
  streams far apart allow for it. A database that does state its accuracy (the MaxMind files)
  is trusted up to 250 km: with a wider radius, Wardarr names only the country and says why.
- The country is where the database says the address is used. Where a block is merely
  registered is not taken as a place: that is often far from the people using it.
- A **hosting provider** is named as such, with the reason: its network number is on Wardarr's
  short list of large clouds and hosting companies, or its registered name says hosting,
  cloud, data center, server or VPN. A player there is most likely not at home.

_Try an address_ on the page shows exactly this for any address you type. Nothing is stored.

## What is kept, and for how long

The bars at the top of the section show it for the settings you pick, before you save.

**How the address is stored**

- **Fingerprint** (default): a code made with this server's secret key. The same address
  always gives the same code, so Wardarr can still tell that two plays came from the same
  place, but nobody can read the address from it, not even with a list of all addresses.
- **Network only**: the last part is dropped. `203.0.113.7` becomes `203.0.113.0/24`; an IPv6
  address keeps its first 48 bits.
- **Full address**: as the media server reports it.
- **Not at all**: nothing of the address is stored; plays can no longer be matched by address.

Wardarr looks up the place while the address is still in memory, so the place is right
whichever form you choose. A new form applies to plays from then on.

The fingerprint is keyed with the server's secret key (`secret.key` in the data folder, or
`WARDARR_SECRET_KEY`). Whoever holds that key and the database could try every IPv4 address and
so find the address behind a fingerprint; without the key that is not possible. A normal backup
download leaves the key out, so after restoring it on a new server (with a new key) new
fingerprints no longer match those of older plays. A backup downloaded with a passphrase carries
the key, and fingerprints keep matching.

**How long**

- **Keep the address for** (1–365 days, default 90): then the address is cleared from the play.
- **Keep the town for** (1–365 days, default 90): then the town and coordinates are cleared and
  only the country stays.
- The country and the network stay as long as the play itself (365 days by default, see
  [What Wardarr remembers about a play](session-capture.md)).

A shorter time also removes the address, or town and coordinates, from older plays at the next
daily clean-up, for good; the plays themselves stay. Before saving a shorter time, Wardarr says
how many stored plays it affects and asks you to confirm.
