# 0026: Sharing and misuse signals

Status: accepted

Numbering: migration 0025 (`0025_signals`); this record is 0026. Features 13 (standing), 14 (the
violations log) and 15 (rules and automations) build on the layer described here.

## The question, and where it lives

"Does anyone share their account, or use it in a way I did not agree to?" is asked about a
person, so the page is a tab of **People**: People → Signals, the third after People and Devices.
Admins only, like both of them: it says who looks like they share an account, which is about the
most personal thing Wardarr can say, and the evidence names places, networks and devices.

Considered and rejected:

- **A section of Origins.** Origins (0021) already shows "pairs to look at", but a map answers
  "where do plays come from", and only two of the six detections are about places. A person who
  streams on four devices at once is not on a map.
- **A section of Devices.** Same reason from the other side: one detection is about devices.
- **A place of its own.** One page is a tab, not a place (0014); Watching and People already hold
  everything it reads.
- **Features 14 and 15 inside this page.** The violations log (what happened, who acted) and rules
  (what to do about it) decide and act; this page only detects and shows. They read the same store
  and sit where 0014 puts them. Origins keeps its pairs; the page links nothing to it and repeats none
  of its chart.

## The obvious implementation, and mine

The obvious implementation is a list of checks that run when a page is opened, each a function over
the plays that returns "suspicious" with a score, a threshold in code and a red badge. It is easy,
and it fails in four ways: it recomputes everything on every visit (seconds on a NAS with a
year of plays), it has no memory (an admin who looked at a result and decided it was fine sees it
again tomorrow), its false alarms are paid for by the admin one by one, and a number or a colour
passes for a verdict.

Mine is a **store, a registry and a bounded pass**:

- A signal is a row (`signals`) written by a background pass, one per _pattern_ (a pair of places, a
  limit, a network), not per play, and updated in place when it is seen again. Opening the page is
  one indexed read, 15 ms for the whole list in the measured case below.
- Each detection is a pure function in `@wardarr/core` with its own settings, `defaults`, `fields`
  for the form and the keys of the facts it writes. Adding one touches one file and one registry line.
- What an admin decides is kept (`status`, who, when, a note) and can **teach** the rules: marking a
  signal "expected" can say "this place is theirs", "this network", "this device", "this many streams
  is normal for them", or "they are away until a day". The rules read that on the next pass, so the
  same thing is not raised again, and other open signals the teaching now explains are marked
  expected too, saying which signal covered them. Reopening takes the teaching back. A request cannot
  teach a place the evidence never showed: the server offers only what it saw (`offers`). Everything
  taught is listed per person with a Remove on each line, may be given an end (`expires_at`), and holiday
  mode can be set ahead of a trip without any signal. "Expected" is not forever: a pattern marked
  expected is opened again (with the reason, `reopened_why`: `worse`, `returned` or `expired`) when
  the finding gets stronger than it was when it was decided (the row keeps that confidence, so a dip and a
  rise back is not "worse"), comes back after 30 days without a sighting, or is seen after everything
  that was taught for it has ended (`expires_at`, the end of a holiday). An ended teaching is kept
  past the month for as long as a decision rests on it, so that question can still be asked.
- The false-alarm rate can be measured instead of guessed: every detection can be **tried on the last
  90 days** with the settings in the form before they are saved ("would have raised 3 signals for 2 of
  41 people", next to what the saved settings would have raised over the same days, and how many are open now), with examples as sentences, by week; and each detection
  shows how many of the signals decided so far were marked as expected. Both are measured on the
  history Wardarr kept, so a short record gives a rough answer, and the page says when it looked at
  fewer people than it could. The pass sets aside, and counts, what it did not raise
  (taught as expected, holiday mode, a home place, a new account, plays not kept long enough), so
  "nothing found" never hides that something was left out on purpose.
- **Confidence is a word** (low, medium, high), made from points that more sessions, more days and
  clearer places add and that are capped where the data is thin, and it is never a status colour.
  A weak signal says why it is weak (`caveats`): only a country is known, a VPN is possible, a
  stream that was paused is counted as long as it played, the distance is a lower bound. Only caveats
  a rule can actually establish exist.

## What it detects

| Detection          | Looks for                                                                           | Default |
| ------------------ | ----------------------------------------------------------------------------------- | ------- |
| Impossible travel  | Two plays in places too far apart for the time between them (500 km, 900 km/h)      | on      |
| Two places at once | Streams open at the same time 100 km or more apart (reuses the Origins pair finder) | on      |
| Many streams       | More than 3 streams open at once for 5 minutes (one device counted once)            | on      |
| Many new devices   | 4 or more devices the person never used, within 7 days                              | on      |
| Countries/networks | A denied country or network, a country outside an allowed list, hosting networks    | off     |
| Unused accounts    | No play for 120 days: tidying up, not misuse                                        | off     |

Two are off until an admin chooses a list or a number, because they have no sensible default.
A detection that needs a location database says it cannot judge yet instead of finding nothing
(`missing`). "Unknown" is never "outside": a play with no known place is not flagged by the country
lists, and a place only known as a country keeps the `countryOnly` caveat.

Distance is the least it could be (the places' accuracy radii are subtracted), so an uncertain place
makes the finding weaker, not stronger. A person's own household places (the top place plus as many
more as `extraPlaces`, each with at least 5 plays on 3 days) are never "far away". A new account
gets `warmupDays` (14) before device churn counts, because everyone starts with new devices.

## Data model

Three tables, migration 0025:

- `signals`: `rule`, `viewer_id`, `key` (unique together: the pattern), `first_at`, `last_at`,
  `count` (at least this often), `confidence`, `score`, `evidence` (JSON), `status` (`new`,
  `acknowledged`, `confirmed`, `expected`), `status_at`, `status_by_id`, `status_by`, `note`,
  `via_signal_id` (set when another signal's teaching covered this one), `detected_at`,
  `updated_at`, `resolved_at` (a state that stopped being true, or an undecided signal the rules
  would no longer raise: it is taken back, not deleted), `reopened_at` and `reopened_why`. Indexes on
  `(viewer_id, last_at)` and `(status, last_at)`.
- `signal_settings`: one row per rule id, plus `general` and the pass's `state`.
- `signal_exceptions`: what was taught, per person, with the signal that taught it, who, an optional
  end (`expires_at`, or `until` for holiday mode) and the name of what a number stands for (`label`).

**Evidence holds no raw address.** It holds the sessions (title, times, device, server), the place
as a key and its names, the network number and name, and the facts the sentence is made of. The
`address` column of a play is never read by this feature, in any address mode. It follows People:
a signal belongs to a viewer id (autoincrement, so a stale id never points at the wrong person); a
merge moves the signals (the same pattern on both keeps the weightier decision: confirmed, then
acknowledged, then expected, then undecided, and what the loser taught points at the one that stays),
forgetting a person deletes their signals and exceptions, and a regroup (an account split off, a merge
taken back) puts each decided signal with the owner of its first session and deletes the undecided
ones, which the next pass finds again under the right person.

## Cost

The pass runs every ten minutes, one at a time, and is bounded by design for a low-power NAS:

- who played since the last pass is one indexed range read of `stream_history`; an idle server costs
  that one read and nothing else (a routine pass judges only the people who played in the last day,
  a margin for plays that were still open);
- **what is read for each person does not depend on the kind of pass.** Every pass, routine or full,
  reads the whole look-back (30 days, or longer when a detection asks: new devices can count up to 60)
  of each person it judges, at most `MAX_PLAYS_PER_PERSON` (3000) plays per account, newest first,
  with `played_ms > 0` and at least a minute long. A detection that needs more than today's plays (the
  household places, the devices a person used before) therefore sees what a full sweep would see; only
  who is judged differs: everyone in the look-back after a settings or people change, otherwise who
  played since the last pass. The price is that a person who played is re-read over 30 days, not one
  day: about 35 ms per person measured below (a full pass over 60 people took 2.1 s), paid only by people
  who played;
- an undecided signal the rules would no longer raise (new settings, something taught, a place that
  became a household place) is taken back by the pass (`resolved_at`, `onEnded`), not deleted; one
  whose sessions are older than the look-back cannot be judged again and is left alone, and one whose
  finding only ages out (new devices in a week) is judged as it stood when it was last seen;
- it stops after 5 s or 500 people, says so (`partial`, shown on the page), and the next pass resumes
  after the last person it finished, whatever kind of pass it was (a settings change starts it over),
  so a large install is caught up in steps;
- the rules are pure functions over arrays: no query inside a rule.

Measured on this machine, in the test `signals.test.ts` ("cost"): a full pass over **60,000 plays
(60 people, 1,000 plays each over 30 days)** takes about 2.1 s including writes, and reading the list
35 ms. A settings test judges each person as of the end of every week of the range with that same code
(at most 500 people, 8 s), says when it stopped early, and so "none" means none among those looked at.

## Retention

Signals are kept `keepDays` (default 365, 30 to 1095) after they were last seen; the daily prune
deletes older ones, except **confirmed** ones, which are the record an admin acts on. Ended
"state" signals nobody decided about are deleted after 30 days; signals and exceptions of people
who are gone are deleted too. A taught exception that ended (`expires_at` or the end of a holiday)
stays in the person's list for a month, so nothing vanishes unseen, and is then deleted; one without an
end is never deleted except by an admin. **Towns follow the privacy setting**: evidence copies the town
and region of a play, so a signal last seen more than `cityDays` ago (90 by default) loses them, confirmed
ones included (it keeps the country, the times, the distance and what its sentence is made of), and its
key, which named the places, is replaced. The strip waits until a signal is older than the look-back
(30 days, up to 60 for new devices), whatever `cityDays` says, so a short setting cannot make a moment
that is still in view raised a second time under a country key. A place that was **taught** names a town
and is kept until an admin removes it or it ends: it is a decision, not evidence, and generalising it would
change what it means. Evidence also keeps the session titles for as long as the
signal is kept (`keepDays`, and for good when confirmed), independently of how long plays are kept.
A signal of an unused account that comes back
to the same state keeps what was decided: confirmed stays confirmed, any other decision is taken back with
its note kept and the reason shown. Detecting anything needs the plays
it is about: a rule that looks for absence says `cannotJudge` when plays are kept for fewer days
than its limit.

## Privacy

Admin only on every route; each declares `access: 'admin'` and the test checks every `/api/signals`
route. Nothing is acted on: no message, no stream ended, no standing changed. Those are 13 to 15, which
listen with `onRaised` and `onStatus`. Free text (the note) is cleaned and capped at 500 characters.

## Honest limits

- Hosting networks and AS numbers in a list need the network database; the detection says it cannot
  judge them when the database is missing, instead of finding nothing.
- A VPN and a hotel look like travel, and a mobile network can put a phone far from where it is. The
  caveats say so for hosting networks and for places only known as a country, and confidence stays
  below high for hosting networks; Wardarr does not know which networks are mobile.
- Two people in one household on one account are not told apart from one person: that is what the
  household tolerance is for, and the admin can teach the rest.
- Only 30 days are looked at by a pass (more for new devices), and a pass keeps the strongest example it
  found of a pattern. An account with no play on record at all is not called unused: the page counts
  such accounts as set aside, because it cannot tell "never played" from "played before the record began".
- The tolerance for households is a count of plays on days (5 on 3), a habit and not a proof; the page
  shows how many pairs it set aside for it.
- A town is kept for `cityDays` (90 by default); older plays are judged by their country, and a
  test says so.

## Interfaces for 13 to 15

See the guide, "For developers": `packages/core/src/signals` (registry), `apps/server/src/signals`
(`SignalsService`: `list`, `get`, `setStatus`, `run`, `preview`, `exceptions`, `addAway`, `removeException`, `onRaised`, `onStatus`, `onEnded`) and the
three tables above.
