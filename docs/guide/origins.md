# Watching: Origins

**Watching → Origins** shows where plays came from, by the places the location database on your own
server gave them, and which people were seen far apart at the same time. It is for administrators only.
It makes no request to a map service: the map is a file that ships with Wardarr.

Origins needs a media server connected. For towns and countries it also needs a location database; see
[Locations](locations.md). Without one the page says so, links to **Settings → Privacy**, and still
shows what needs no place: how much came from outside your home network.

## What the page shows

- **The share from outside.** Of the plays with a known address, how many did not come from your home
  network, and the pairs to look at.
- **The map.** One dot per town or region, bigger for more plays, with a dashed ring when the database is less sure than the dot is wide, as wide as the
  database says it may be off. A country where only the country is known is hatched, not pinned. A dashed
  line joins the two places of a pair to look at. **Fit to places** zooms to where the plays are;
  **Whole world** shows everything.
- **The list**, which is the same data as text: places ranked by plays, with people and how exact the
  place is, or people ranked by plays, with the places each was seen in. Below it, what is not a place:
  home network, hosting networks, shared addresses (carrier-grade NAT), outside without a place, and no
  address recorded.
- **To look at.** A person with a stream open in two places at least 500 km apart (less how unsure each
  place is) for at least 5 minutes at once; a stream counts as open for as long as it played, not as long as it was left paused. It is a reason to look, not a finding: families share accounts,
  phones use carrier gateways, VPNs move people, and clocks differ. Wardarr does not score, flag or act on it.
- **Latest plays** of the place you chose, with person, title, time, app and network. No address is shown.

## Choosing a place

Click a dot, a country, a list row or a pair, and the whole page narrows to it: the figures, the map, the
people, the pairs and the latest plays. Click it again, press Escape or choose **Show everything** to go
back. Choosing a person works the same way from the People list. The address of the page keeps the range
and the choice, so a link opens the same view.

## With the keyboard

The map is one tab stop. Inside it, the arrow keys move between places (in the order of the list), Home and
End jump to the first and last, Enter chooses, and Escape clears the choice from anywhere on the page. The place under focus is read
out. On a phone, marks are at least 44 px to touch. The only motion is the big number fading in for 0.2 seconds when it changes; with reduced motion set, it does not.

## What the places mean

- A place is where the database puts an address. Mobile networks, VPNs and shared connections can be far
  from the viewer.
- A town is drawn only when the database was sure (it gave an accuracy radius of 250 km or less). Otherwise
  the play is placed by country.
- After **Settings → Privacy → Keep the town for** (90 days by default), plays keep only their country, so the
  longer ranges show older plays as hatched countries.
- A hosting network (a VPN, a proxy or a rented server) says where the server is, not the viewer, so it is
  a class, not a place; "Outside, from a hosting network" is worth a look on its own and names the network.

## Limits

The page reads up to 5,000 groups of plays and shows up to 150 places. For pairs it looks at the 500 busiest
people with plays in two or more places, at most 50,000 of their plays (the oldest are left out), holds at
most 200 streams of one person as open at once, and stops a person's search after a fixed amount of work. When
any limit applied, anywhere, the page says "no pair found in the plays that were read" instead of "no pair",
or that more pairs may exist. The latest plays of a chosen place show the newest 12.

On 100,000 invented plays (more crowded than real use) the year view takes about half a second on a laptop,
90 days about 150 ms and 30 days or less 25 to 100 ms; the same view again within a minute is answered from
memory. How it works and why: [decision 0021](../decisions/0021-origin-map.md).
