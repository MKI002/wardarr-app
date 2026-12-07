# 0021: The origin map

Status: accepted

The number is a placeholder: 0021 is the next free one when this was written, and whoever merges
second renumbers (STATUS.md lists what is taken).

## The question, and where it lives

Where do plays come from, and is there a person who seems to be in two places at once? It is a page
of **Watching** (after Now), admin only like every page about addresses and places
([0014](0014-watching-and-people.md), [0017](0017-geolocation-and-address-privacy.md)). Now shows what
runs right now; Origins is the same question over 7, 30, 90 or 365 days.

## The obvious implementation, and mine

The obvious implementation is a tile map (Leaflet or similar) with one pin per play, coloured by user,
and a list of "suspicious" sessions. It is wrong here for four reasons:

- Tiles come from a map service, which tells a third party where the admin looks. Wardarr promises to
  call nobody but the services you connected.
- A pin says "here", and the database only says "somewhere within N km", or only a country. A pin per
  play invents precision and, with a few hundred plays, hides the pattern behind a pile of dots.
- Home network, a VPN, carrier-grade NAT and "no place known" are not places. A pin map either drops
  them (and the page says nothing about most plays) or puts them in the middle of the ocean.
- A list of "suspicious sessions" accuses. The data shows two places and an overlap; it does not show
  what happened (a second household, a phone on mobile data, a VPN, a clock a few minutes off).

Mine draws one self-hosted world outline and, on it, **places** (not plays), each as wide as the
database says it is:

- A town or region is a dot at the database's point, sized by plays, with a **dashed ring** as wide as
  the accuracy radius. A place is never drawn more precisely than the database claims.
- A place known only by country is a **hatched country**, never a point: a country has no centre to
  point at.
- Home network, carrier-grade NAT, a hosting network, "outside, no place" and "no address recorded" are
  **classes**, listed beside the places, never drawn. "Outside, from a hosting network" is a finding on
  its own and names the network.
- A **pair to look at** is one person with a stream open in two places at least 500 km apart (the
  distance between the two rings, so a lower bound) for at least 5 minutes at once. It is drawn as a
  dashed arc and worded "to look at", with the plain reasons that are usually the answer. It is not
  scored, ranked by suspicion or named a violation: that is the abuse layer's job later (feature 12),
  which can read pairs from here.
- Everything filters everything: choosing a place, a person or a kind of network (from the map, the
  list or a pair) narrows the figures, the map, the people and the pairs, and the latest plays of the
  place come in below. The address keeps `range`, `place`, `person` and `by`, so a link is a view.

## What the data is

The place columns of `stream_history`: country, region, city, lat, lon, accuracy_km, asn, network,
hosting, geo_kind. A play is classified by `originOf` in `packages/core/src/geo/origins.ts`, in this
order: a private or loopback address is **home**; carrier-grade NAT is **cgnat**; a hosting flag is
**hosting**; a valid two-letter country makes a **place** (level city if there is a city, else region,
else country); a public address with nothing else is **outside**; anything else is **unrecorded**. A
place's key is `at:<country>|<region>|<city>` with each part percent-encoded; parsing is positional,
never a backtracking pattern, so a hostile name cannot slow it.

An address never leaves the server: the query selects no address column, and the answer contains
places, counts and minutes only. A test greps the whole answer for every address in the fixtures.

### Without a location database

The page says so once, with a link to Settings → Privacy, and still shows what needs no place: the
share of plays with a known address that came from outside the home network, and the classes. It draws
no map and no empty frame.

### Address modes

The brief assumed that the address modes "none" and "hashed" mean no place for new plays. They do not:
places are stored in every mode (0017 decides this: the address is the sensitive part, and a place is
what the admin asked the database for). So the page does not look at the mode.

## The map asset

- **Source:** Natural Earth, 1:50m Admin 0 Countries (naturalearthdata.com), public domain ("no
  permission needed"; attribution is welcome and is in the page's details).
- **Derived by** `scripts/maps/build-world.mjs` from the GeoJSON of that file: projected with the
  Natural Earth projection (Šavrič, Jenny, Patterson and Petrovič, 2011), simplified with
  Douglas-Peucker to 0.6 projected units, dropping rings under a minimum area, and written as relative
  integer SVG paths per ISO country: 236 countries, 21,490 points.
- **Size:** `apps/web/src/assets/world.json` is 93 KB raw and about 33 KB gzipped, loaded by a dynamic
  import the first time the page has a place to draw, so no other page pays for it.
- **Centres and reach** per country (`packages/core/src/geo/countries.generated.ts`) come from the same
  run: the middle of the country's biggest piece of land, and the distance from it to the farthest point
  of ALL the country's land (islands and overseas parts included: Madeira, Alaska, Bornholm, Naha,
  Auckland are inside their country's reach, and a test holds twenty such cities to it). A
  country-only place is a circle of that radius, and a pair that involves one is only as far apart as the
  centre distance less both radii, so it is a lower bound that never says "far" for places inside one
  country. The price is that a country with far-flung parts (France, the United States, Indonesia) is
  never far from anything near it; that is the safe side, and the same table carries the reach of the
  biggest piece alone, which is only used to zoom the map to a country.
- It is not a survey of borders: disputed lines follow the source and are not Wardarr's opinion, and the
  outline is rough at city scale (that is why places are rings, not pins).

## Cost, bounded and indexed

`GET /api/streams/origins?days=7|30|90|365` is admin only and aggregates on the server:

- One grouped query by (person, class, country, region, city) over `started_at >= since` (index
  `stream_history_started`), joined to the person's account by `(instance, account)`. At most 5,000
  groups are read (`truncated` says if more existed), at most 150 places and their cells are returned.
- One count and one top-5 of hosting networks over the same range.
- Pairs read only people seen in two or more placed places (at most 500 of them, the busiest first),
  at most 50,000 plays, newest first, only plays that were played for some time. A stream counts as open
  for as long as it was played (`played_ms`), not for as long as it stayed open, so a paused stream is
  not "open" for hours. The search itself is bounded: at most 200 streams of one person are held as open
  at once (the oldest fall out), and the work (comparisons and dropping finished streams) is capped at
  100,000 per person and 2,000,000 in all, after which the person's search stops. `pairsPartial` is set
  when any of this cut something, and also when groups, places or people were cut before the pair search
  began; the page then says "no pair found in the plays that were read", never "no pair".
  `pairsChecked` is the number of people whose plays were all compared: a person whose search a work
  budget cut off is not counted. At most 100,000 place pairs are kept while searching (`partial` when
  that is hit), so a person in thousands of places cannot grow the memory without end.
- The answer for a range is kept for 60 seconds in memory. It is dropped at once when plays are added,
  removed, played further or purged of their towns, or when the retention or database settings change:
  the key is the row count, the last id, the latest `last_seen_at`, the sum of `played_ms` and the counts
  of rows with coordinates and with a country, plus those settings. A merge of two people changes none of
  these and shows within the minute. On a NAS the year view is computed once a minute at most.
- `GET /api/streams/origins/plays?days=&place=&person=&limit=` returns the latest plays at one place,
  at most 25, with the person, title, time, app and network name, never an address. A malformed place
  key is a 400.

Measured on a laptop with 100,000 invented plays in the history (60 people, 40 places, plays crowded
into a few days per person so about 12 streams are open at once, which is far denser than real
use): 7 days 100 ms (the first call, which also warms the people index), 30 days 25 ms, 90 days 150 ms, 365
days about 500 ms, and a 17 KB answer; the same year view again within a minute: 5 ms. A year of 50,000
plays all open at once for one person, which took 11 s before the work was bounded, now stops in well
under a second (a test holds it to one) and reports `pairsPartial`. The year is synchronous work in the
server's thread, mostly reading the plays; that is why it is capped. The page asks once per range and keeps
the answer for a minute; choosing a place or a person does not ask again.

## Retention and roll-up

Places are written with the play in `stream_history` and are the only source: there is no roll-up
table of origins, so the page is exactly as old as the plays. Plays are kept as long as the admin keeps
history. Under Settings → Privacy, the town, region, coordinates and accuracy are cleared after
`cityDays` (90 days by default) while the country and network stay with the play. Origins says so: in
the 365 day view, plays older than that are placed by country (hatched), and the caveats say why. The
hourly roll-up of 0015 holds no places and is not read. No migration was needed: every column was there.

## Known limits

- Capping a stream at the time it was played can miss an overlap: a stream paused for an hour and then
  played on is counted from its start for as long as it was played in all, so the later part may not
  reach the other stream. That is a false negative only (a pair may be missed, never invented).

- Towns of the same name in one region and country share a place key (`at:<country>|<region>|<city>`)
  and are one place on the page; the database does not give a finer identity.
- A play is placed where its address was looked up when it was recorded; later database updates are not
  applied to old plays.

## Not done, on purpose

- No scoring, no violation, no rule, no notification: only evidence for a person to read.
- No pins per play and no tile or style service: the page makes no request to anything but Wardarr.
- No guess for an unplaced play (a hosting network says where the server is, not the viewer).
- The 500 km and 5 minutes are fixed in `PAIR_LIMITS`, shown on the page, and open for a later setting.
- Mobile-carrier addresses are often placed at the carrier's gateway, not the phone: the caveats say so.
