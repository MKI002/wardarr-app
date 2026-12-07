# Locations and player addresses

Media servers report the address of each player. Wardarr can turn it into a country, a town
and a network, using a database file on your own server. **Settings → Privacy** decides what
Wardarr keeps of addresses and places, and for how long. Only admins see this section, and
only admins ever see addresses or places.

## No calls to the internet

Wardarr never sends an address to a lookup service and never downloads a database by itself.
You give it a file in the MaxMind database format (`.mmdb`):

| Database               | Where to get it                                 | Account          |
| ---------------------- | ----------------------------------------------- | ---------------- |
| GeoLite2 City, Country | MaxMind, GeoLite2 download page                 | free MaxMind one |
| GeoLite2 ASN           | MaxMind, GeoLite2 download page                 | free MaxMind one |
| DB-IP City Lite (mmdb) | DB-IP, "IP to City Lite", MMDB format           | none             |
| DB-IP ASN Lite (mmdb)  | DB-IP, "IP to ASN Lite", MMDB format            | none             |
| GeoIP2 City, ISP       | MaxMind, paid; works the same as the free files | paid             |

Two kinds of file are useful, and either works alone:

- **Towns and countries** (City or Country): where a player is.
- **Networks and providers** (ASN or ISP): who runs the network, and whether it is a hosting
  network (a VPN, a proxy or a rented server).

### Upload or path

- **Upload**: _Upload a database_ in Settings → Privacy. Wardarr reads the file's own
  description and puts it in the right slot. The file is kept in `geoip/` in the data folder
  and is part of no backup. Up to 256 MB.
- **Path**: set `WARDARR_GEOIP_CITY` and/or `WARDARR_GEOIP_ASN` to a file, for example one
  that a separate updater keeps fresh. A path wins over an upload, and the page says so.

### Keep it fresh

Address blocks change hands all the time. The page shows when each file was built and how
old it is; after 60 days it is marked out of date. Replace it about once a month, with a new
upload or by replacing the file behind the path and restarting Wardarr.

Without a file nothing breaks: plays get no country, town or provider, and the page says so.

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

For a public address, Wardarr shows only what the database is sure of:

- A town, region or point is named only when the database gives an accuracy radius of 250 km
  or less ("within about 20 km"). With a wider radius, or none at all (the DB-IP Lite files give
  none), Wardarr names only the country and says why.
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
