# 0035: The origin map is an interactive globe with faces

Status: accepted. Replaces the drawing of the map in Watching > Origins; what the page counts and
how places are found ([0017](0017-geolocation-and-address-privacy.md),
[0034](0034-location-database-download.md)) stay as they were.

## Why

The first map was a still picture: an SVG of the world fitted to the places, with dots and dashed
rings. It could not be moved or zoomed, close places sat on top of each other, and it said nothing
about who watched where, which is the first thing a person asks when they see a dot far away.

## What the map does now

- It is drawn with MapLibre GL JS (BSD 3-Clause) as a globe that turns into a flat map as it zooms
  in. It can be dragged, zoomed with the wheel, a pinch, the keyboard or its buttons. On a touch
  screen two fingers move it, so one finger still scrolls the page.
- The map data ships with Wardarr: Natural Earth 1:50m countries, lakes, state lines and towns
  (public domain), built into `apps/web/src/assets/globe.json` by `scripts/maps/build-globe.mjs`
  and loaded as a separate file the first time the map shows. No tiles, no map service, no font
  server: labels use the browser's own fonts. Nothing about the map leaves Wardarr.
- Each place shows the face of the person with the most plays there, small faces of the next
  two, the number of plays, and a glow that grows with them. A place known only as a country
  has a dashed frame and its country is tinted. Places closer than 50 px on the screen become one
  group; a click on a group zooms until they come apart.
- Hovering a place (or its row in the list) lights both and shows a card with who watched there
  and how often. Choosing a place or a person flies the map there; "Show all places" flies back.
- Faces are the profile pictures of the person's media server accounts (Jellyfin and Emby,
  `avatar()` on the adapter), served by `GET /api/images/people/:id` (admins only). Wardarr asks
  the server of the person's most recently used account with its own token, keeps a picture for
  6 hours and remembers "no picture" for 30 minutes. A person without one shows their initials.
  Plex has no picture route on the server itself (its pictures live on plex.tv), so Plex people
  show initials.
- A browser without WebGL gets the earlier flat map, unchanged.

## What was weighed

- **Tiles from a map service** look richer when zoomed far in, but every pan would tell a third
  party which part of the world an admin is looking at, and the map would break offline.
- **Keeping the SVG and adding pan and zoom by hand** keeps the bundle small, but a projected
  world outline cannot become a globe, and grouping, labels that make room for the faces and
  fly-to would all be written again. MapLibre (about 300 kB gzipped, loaded only on this page)
  does that work.
