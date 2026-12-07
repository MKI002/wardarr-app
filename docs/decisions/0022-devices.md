# 0022: Devices and client health

Status: accepted

Numbering: 0019 is Converted streams, 0020 is Identities and 0021 is the origin map; this is the
next free number. It needs no migration: it reads the tables that already hold plays, devices and per-minute samples.

## The question, and where it lives

A media server converts a stream because of one player: a television that cannot decode HEVC, a
phone on a quality limit, a laptop that draws subtitles into the picture. The admin's question is
"which of my devices is the one", answered in a glance, and then "what would stop it".

It is a page of **People**, the second tab after People itself: People → Devices. People owns the
question "whose devices are these"; Converted streams (0019) owns "which formats cause it". This
page joins them from the device's side: one list of every device that played, what each plays, how
often and why it forces a conversion, and what would stop it. It is a tab of the place that already
exists, never a place of its own, and admin only: a device is often named after a person.

## One bad client in fifteen seconds

The page opens with a finding sentence, then the chart that backs it, then the list:

> Guest room TV causes about 57 % of the conversion load, mostly HEVC HDR10 converted to H.264.

"Mostly" is said only when the leading cause is more than half of that device's weighted load; when it
is merely the biggest the sentence says "most often". The same rule holds in the list and the chart.
When a quarter or more of the leading device's load rests on estimated minutes, one more line says
so (see "Minutes are exact where Wardarr still has them").

The sentence has three forms, and never invents a culprit:

- **dominant**: one device carries at least 40 % of the conversion load of the range;
- **spread**: no device does; the sentence says so and names the biggest;
- **none** (nobody converted; worded as "not ruled out" when the delivery is known for fewer than
  half of the plays) or **unjudged** (too few plays with a known delivery to judge any device) or
  **cut** (every device that holds load lost older plays to the read limit, so "too few plays"
  would be false) or **silent** (the servers never said how streams were delivered).

The lead only considers devices that can be judged, so "no single device stands out" could be false
when a new device with four converted plays holds most of the load. The report therefore carries
`unjudged` (how many devices have too few plays and what share of the load they hold, and how many
are `partial`), and the page adds one line under the finding: "2 devices have too few plays to be
judged and hold about 38 % of the load", and for the cut devices how much they hold and that they
could be the culprit. When the unjudged devices hold as much as the lead, or 40 % or more, the
headline says so instead of "no single device stands out".

The chart is `LoadBars` in `charts.tsx`: one row per device, the eight
heaviest, a bar as long as
its load and split into the causes. Colour is the accent, and every cause has its own pattern: subtitles are
the only solid one, then stripes (video), dots (HDR), a cross-hatch (same codec), back stripes (not
reported) and horizontal lines (audio). Patterns are gradients wide enough to read in a 16 px bar,
each part is at least 14 px wide, and no ink is paler than 70 % accent (3:1 against the card in both
themes, computed in oklab), so no cause is told apart by lightness alone. The legend uses the same
fills, and so do the bars of "Why it converts" on a device's page. The shares are also text: each row's sub-line and accessible name carry its biggest
causes ("57 % subtitles, 30 % same codec"), because on touch a tap opens the device and the legend
and the pointer readout are not reachable. Below it the list of every device;
nothing else. Two sections is the limit, so the reader is never asked to compare tables.

## The score, and why it is not a verdict

The "conversion load" of a device is the sum, over the plays the server converted, of
`minutes × weight(leading reason)`, divided by the weeks the plays cover: the range, or the days since the install's first play in it
when Wardarr recorded for less than the range (never fewer than 7 days; the one divisor is the same
for every device). A 30-day view of an install that has 10 days of plays is not divided by 4 weeks.
A device first seen recently in a long range is therefore understated against the install's age:
its load is its minutes over the install's days, not over its own. The weights are a stated
guess at relative effort for the server:

| Leading reason                              | Weight |
| ------------------------------------------- | ------ |
| Subtitles burned in                         | 1.5    |
| Video format, HDR, same codec, not reported | 1      |
| Audio format                                | 0.25   |
| Container (repackaging only, direct stream) | 0      |

The formula, the weights and the thresholds are printed on the page (a disclosure under the chart,
filled from the server's constants so page and code cannot disagree) and in `packages/core/src/streams/devices.ts`,
which holds the only copy. Wardarr cannot see the processor or graphics card of a server, so the
score is named a load in weighted minutes, never "CPU" and never a percentage of capacity. It ranks
devices against each other; it does not say how loaded a server is.

The honesty rules of 0019 carry over unchanged:

- **The leading reason is the server's reason.** Subtitles first, then the picture, the HDR format,
  the sound, the container; "same codec converted anyway" has no single remedy and is never given one.
- **Unknown is never zero.** A device needs `MIN_PLAYS` = 5 plays with a known delivery before it is
  judged. Below that it has no load (`null`), which the list says in words ("Not enough plays to
  judge", "Delivery not reported") and the chart leaves out. A play whose delivery the server did
  not report is counted as unknown, not as direct.
- **Minutes are exact where Wardarr still has them.** Per-minute samples are kept 14 days by default;
  the admin can set 1 to 90. For older plays the whole play counts at most. The report carries the
  share of the load that rests on such plays (`estimated.share`, and `exactDays`, how far the record
  reaches); the headline is hedged ("about"), the list says "minutes estimated" on a device whose load is
  25 % or more estimated (not on every row), and when the leading device's load is that much
  estimated the page says "N % of this load rests on whole play times, because no minute record
  covers those plays (it reaches back D days)". A play is estimated when it is older than the
  record, but also when it lies inside it and the server sent no usable per-minute samples, which is
  why the wording does not claim the record is simply too short; D is at least 1. It never presents an
  estimate as a measurement.
- **What is not counted.** Picture size and bit rate are not in the weights, and tone mapping can cost
  a server far more than a plain conversion. The page says so under "How the conversion load is
  counted".
- **Evidence is per device, not pooled.** 0019 pools the plays of an app on a platform; this page
  judges one device. "This device has played H.264 directly 12 times" counts that device's plays
  alone. Another device of the same app proves nothing about this one.
- **A share is honest.** "Would end up to X %" (`reach`) counts only the minutes of plays that had
  no other conversion (`soleMinutes`: the cluster's `also` reasons, such as burned subtitles or a
  tone-mapped picture, would keep those plays converted even after the fix). It is printed only for a
  fix that removes the cause (a copy in another format, an SDR copy) **and** is `supported` by the
  device's own plays; never for an `unconfirmed` fix (text subtitles are always unconfirmed), and
  nothing is printed when no minutes would be freed. Where it is not printed, the page says how big
  the cause is ("This cause is X % of the converted time"), which is a size, not a promise.
  Pointing at a setting to check ("check client") claims no share. A `supported` copy is hedged in
  words ("as far as the codec goes"): the evidence is a codec played directly, not a resolution or
  bit rate.
- **No device is judged by comparing it with the rest.** The page ranks by load, but the sentence
  that a device "causes 57 %" is a statement about the load, not a grade.

## New and shared are flags, not verdicts

- **New**: first seen by Wardarr in the last 7 days, and only said once Wardarr has recorded for 14
  days (twice the window). "Recording since" is the oldest device row Wardarr still holds, so a device
  whose older history was pruned can look new; the page says so. On a fresh install every device is
  "new", which says nothing, so the flag is withheld and the filter explains why.
- **Shared**: played by at least two people (an account not linked to a person counts as one each;
  blank user names are ignored). A family television is normal; the page says so in its
  explanation and draws no conclusion. It does not count addresses, score people or log a
  violation: standing, signals and rules are later work (phase 3) and read what this page shows;
  nothing here writes anything for them. (The page itself is read-only, with one exception:
  asking who owns an account, `people.owners()`, first brings the viewer list up to date, so a GET can
  insert a viewer that did not exist yet.)

## The device's page

A sub-route of Devices (`/devices?device=ID`): what the device plays (container, codecs, resolution
and HDR, with the unreported count), why it converts (causes by weighted load), what would stop it
(the suggestion of `suggestFix` for each cause, up to three, with a glyph and a word for how strong
the evidence is: backed by this device's own plays, the usual remedy not shown by the data, nothing
to suggest), its days (stacked areas of direct, repackaged and converted time), who uses it
(people, with a link into People) and the titles it converts most. It ends in at most two
table-ish sections side by side. Its focus lands on the device's name, and leaving it puts the
focus back on the row.

**This amends [0014](0014-watching-and-people.md).** That record put the detail of a client's
behaviour "in Delivery, reached from People → Devices". The detail view is owned here: it is a
sub-route of Devices. Delivery (bandwidth and the mix of delivery methods of a server) keeps its
own question and links here for a device; it does not repeat the device's page.

## Reuse, not a second implementation

- `classifyDelivery` and `suggestFix` (`packages/core/src/streams/conversion.ts`) judge each play and
  suggest a remedy. The web page and the server both call them; this page adds no cause of its own.
- `apps/server/src/streams/converted.ts` exports the helpers this page needs (reading a play's
  minutes, the per-device evidence). They were extracted, not copied, and the converted-streams
  tests still pass unchanged.
- `devices.ts` in core holds the score, the lead, new and shared as pure functions with adversarial
  tests: NaN, negative, infinite and unknown values, ties, tiny totals, an exact 40 % lead.

## API and cost

Two admin-only endpoints, both bounded:

- `GET /api/devices?days=7|30|90|365&tz=MIN&filter=all|converted|new|shared`: the lead, the eight
  heaviest devices for the chart, and the list, capped at 200 rows with a count of the rest (All and
  Converted keep the 200 with the most load; New sorts by first seen and Shared by people, so the
  200 are not the heaviest there). The page says when the list is cut and that the search covers
  only the listed rows. At most 20 000 converted plays are read (`cut`); a device that lost a tenth or more of its converted
  plays to that (it has read less than 90 % of them) is not judged (`partial`) rather than shown with
  a confident zero, and the page says so next to the numbers and that such devices could be the
  culprit. A few plays beyond the cut change nothing and do not unjudge a device. The answer also
  carries `limits` (rows, plays) so the page never repeats these numbers. The
  filter is applied on the server; **the search box filters in the browser only**, because request
  URLs are written to the server log and a device is often named after a person. A row carries at
  most 10 people (`MAX_PEOPLE_ROW`), so the search finds no person beyond the tenth of a device.
- `GET /api/devices/:id?days=&tz=`: one device. The id is the row id; 404 when it does not exist.
  It runs the same analysis as the list (the other devices' rows are built lazily and not returned),
  so it costs the same read, not more. A device is the media server's own device id where it sends one (the recorder's `deviceKeyOf`), and
  only without one the name and app: then two devices with the same name and app merge into one row.
  Where names repeat the answer carries one `label` per device (the name, who plays on it most or its
  app, and its number when even that is alike), which the page uses in the list, the chart and the
  finding.

Neither returns a player address or the media server's own device id. Addresses are only counted
("from 3 addresses; 12 of 14 plays kept one", or "network ranges" when the privacy setting
shortened them) and the page degrades honestly when none are kept. Device names appear in these two
responses and nowhere a non-admin can read: not in the live stream (SSE), not in the non-admin
payloads, not in logs (no query carries a name).

Measured at **100 000 plays and 20 000 devices** (a test creates them): about 420 ms for a year,
less for shorter ranges. Every device is ranked from cheap per-device totals in one pass over the
indexed `started_at` range; the expensive parts (the formats and the evidence for a fix) are read
only for the devices that are shown (8 for the chart, 200 for the list). A year is therefore
bounded by the plays in the range, not by plays times devices. The browser caches the answer for a
minute.

## Retention

The page adds no table and keeps no record of its own (apart from the viewer sync noted above). It reads plays (kept 365 days by default, changeable, 0 keeps all),
per-minute samples (14 days by default, a setting of 1 to 90, then folded into hourly rows) and the device rows that already exist.
A device is listed when it played in the range, so the longest useful range is the retention the
admin chose; minutes older than the samples are estimated and said to be. Plays with no device are
counted in the shares and in `plays.known` (a deviceless converted play proves the server did
report delivery), and a converted play with no minutes (zero) is kept as a converted play with
zero load, so the filter, the row text and the daily chart agree.
Addresses follow the privacy setting (full for 30 days, then dropped or shortened) and the page
only counts them.

## What is mine, and what was obvious

Obvious from the brief: a list of devices with what they play, the share of conversions each
causes, a fix per cause, flags for new and shared devices, and an admin-only API.

Mine: the rule that a score exists only for a device with enough plays of known delivery, and is
`null`, not zero, otherwise; the weights and the stated-guess framing instead of a "CPU" number; the
finding sentence with its three honest forms (including "no single device stands out"); judging
evidence per device rather than per app on a platform; the exact-versus-estimated minutes that the
page says aloud; the "would end up to X %" counted from sole minutes and given only to supported fixes that remove the cause; withholding
"new" on a young install; client-side search so names stay out of logs; and the `LoadBars` chart
(one tab stop, arrow keys, Home and End, a readout line tied to focus first and to the pointer
while it is over a bar, reduced motion supported, one pattern per cause as well as colours). The
round 1 rank ("number 2 of 17") was removed: it repeated the lead and ranked devices that are not
comparable.

## What this does not do

No abuse verdicts, no scoring of people, no violations, no rules, no history of a device across
renames, no measurement of the server's real CPU use. Those belong to later work and would read what
this page already shows.
