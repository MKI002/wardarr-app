# 0021: Devices and client health

Status: accepted

Numbering: 0019 is Converted streams and 0020 is Identities; this is the next free number. It
needs no migration: it reads the tables that already hold plays, devices and per-minute samples.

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

> Guest room TV causes 57 % of the conversion load, mostly HEVC HDR10 converted to H.264.

The sentence has three forms, and never invents a culprit:

- **dominant**: one device carries at least 40 % of the conversion load of the range;
- **spread**: no device does; the sentence says so and names the biggest;
- **none** (nobody converted) or **unjudged** (too few plays with a known delivery to judge any
  device) or **silent** (the servers never said how streams were delivered).

The chart is `LoadBars` in `charts.tsx`: one row per device, the eight heaviest, a bar as long as
its load and split into the causes (colour is the accent in different lightness, and every cause
also has a stripe pattern, so colour is never the only channel). Below it the list of every device;
nothing else. Two sections is the limit, so the reader is never asked to compare tables.

## The score, and why it is not a verdict

The "conversion load" of a device is the sum, over the plays the server converted, of
`minutes × weight(leading reason)`, divided by the weeks of the range. The weights are a stated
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
- **Minutes are exact where Wardarr still has them.** Per-minute samples are kept 14 days. For older
  plays the whole play counts at most; the page then says "up to X" and gives the minutes it
  estimated. It never presents an estimate as a measurement.
- **Evidence is per device, not pooled.** 0019 pools the plays of an app on a platform; this page
  judges one device. "This device has played H.264 directly 12 times" counts that device's plays
  alone. Another device of the same app proves nothing about this one.
- **A share is honest.** "Would stop up to X %" is the cause's part of this device's converted
  time, counted from its own plays in the range, and said only for fixes that remove the cause
  (a copy in another format, other subtitles, an SDR copy). Pointing at a setting to check
  ("check client") does not claim a share it would reach.
- **No device is judged by comparing it with the rest.** The page ranks by load, but the sentence
  that a device "causes 57 %" is a statement about the load, not a grade.

## New and shared are flags, not verdicts

- **New**: first seen by Wardarr in the last 7 days, and only said once Wardarr has recorded for 14
  days (twice the window). On a fresh install every device is "new", which says nothing, so the
  flag is withheld and the filter explains why.
- **Shared**: played by at least two people. A family television is normal; the page says so in its
  explanation and draws no conclusion. It does not count addresses, score people or log a
  violation: standing, signals and rules are later work (phase 3) and read what this page shows;
  nothing here writes anything for them.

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
  heaviest devices for the chart, and the list, capped at 200 rows with a count of the rest. The
  filter is applied on the server; **the search box filters in the browser only**, because request
  URLs are written to the server log and a device is often named after a person.
- `GET /api/devices/:id?days=&tz=`: one device. The id is the row id; 404 when it does not exist.

Neither returns a player address or the media server's own device id. Addresses are only counted
("from 3 addresses; 12 of 14 plays kept one", or "network ranges" when the privacy setting
shortened them) and the page degrades honestly when none are kept. Device names appear in these two
responses and nowhere else: not in the live stream (SSE), not in the non-admin payloads, not in
logs (no query carries a name).

Measured at **100 000 plays and 20 000 devices** (a test creates them): about 420 ms for a year,
less for shorter ranges. Every device is ranked from cheap per-device totals in one pass over the
indexed `started_at` range; the expensive parts (the formats and the evidence for a fix) are read
only for the devices that are shown (8 for the chart, 200 for the list). A year is therefore
bounded by the plays in the range, not by plays times devices. The browser caches the answer for a
minute.

## Retention

The page adds no record. It reads plays (kept 365 days by default, changeable, 0 keeps all),
per-minute samples (14 days, then folded into hourly rows) and the device rows that already exist.
A device is listed when it played in the range, so the longest useful range is the retention the
admin chose; minutes older than the samples are estimated and said to be.
Addresses follow the privacy setting (full for 30 days, then dropped or shortened) and the page
only counts them.

## What is mine, and what was obvious

Obvious from the brief: a list of devices with what they play, the share of conversions each
causes, a fix per cause, flags for new and shared devices, and an admin-only API.

Mine: the rule that a score exists only for a device with enough plays of known delivery, and is
`null`, not zero, otherwise; the weights and the stated-guess framing instead of a "CPU" number; the
finding sentence with its three honest forms (including "no single device stands out"); judging
evidence per device rather than per app on a platform; the exact-versus-estimated minutes that the
page says aloud; the "would stop up to X %" that is given only to fixes that remove the cause; withholding
"new" on a young install; client-side search so names stay out of logs; and the `LoadBars` chart
(one tab stop, arrow keys, Home and End, a caption line for the row under the pointer, reduced
motion supported, patterns as well as colours).

## What this does not do

No abuse verdicts, no scoring of people, no violations, no rules, no history of a device across
renames, no measurement of the server's real CPU use. Those belong to later work and would read what
this page already shows.
