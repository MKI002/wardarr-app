# Signals

**People → Signals** lists accounts that look shared or misused, for you to look at. It is for
administrators only and appears with People once a media server is connected. Wardarr only shows
what it saw and why. It never ends a stream, sends a message or changes anyone's access.

The page opens with one sentence ("5 signals to look at, for 3 people."), then a chart of who has
what (one bar per person, split by kind; choose a person to see only theirs), then the list. Each
entry is a sentence made of its own numbers, how sure Wardarr is as a word, and when it was last seen.
The sentence is the whole finding: open the entry for the sessions behind it, drawn one lane per place
(or device) and listed as text, and for anything worth doubting.

## How sure it is

Confidence is **low**, **medium** or **high**. More sessions, more days, clearer places and a longer
record raise it; thin data caps it. It is never a verdict, and it never uses a status colour. A
signal that can be a VPN, or rests on a place only known as a country, says so under "Worth knowing".

## The detections

| Detection              | Raised when                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Impossible travel      | Two plays are in places so far apart that getting from one to the other would be too fast                                         |
| Two places at once     | Streams are open at the same time in places far apart                                                                             |
| Many streams           | More streams are open at once than you allow (a stream that was paused counts as long as it played)                               |
| Many new devices       | A person starts on many devices they never used (a new account gets two weeks first)                                              |
| Countries and networks | Plays from a country or network you denied, outside the countries you allow, or from a hosting network (off until you turn it on) |
| Unused accounts        | No play for a long time: for tidying up, not misuse (off until you turn it on)                                                    |

Distances are the least they could be. A person's own places (their main place and as many more as
you allow, each used on several days) are never "far away". A play with no known place is never
"outside". A detection that needs a location database says it cannot judge yet.

## Deciding

The drawer says what each decision does before you click.

- **Acknowledge**: you have seen it. It stays in the list and in the count.
- **Confirm**: you checked, and it is real. Kept for good (it is never pruned).
- **Mark as expected**: this is fine. It moves to the Expected list, and you can **teach** Wardarr
  what is normal for that person: a place, a network, a country, a device, their own limit, or that
  they are away until a day. It will not raise the same thing again, and says how many other open
  signals of theirs that also explains before you save. Everything taught comes only from what the
  evidence showed. Ticking nothing only marks this one signal. A teaching can end after a number of days.
  "Expected" is not forever: if the finding gets stronger than it was when you decided, comes back
  after a month, or goes on after what you taught for it ended (a day count, a holiday), it is opened
  again and says why. A place you taught names a town and is kept until you remove it or it ends.
- **Reopen**: takes it back, including what it taught and what it covered.

After each decision the drawer stays on that signal and shows what was done, with an **Undo**;
**Next signal** goes on to the one after it in the list. Removing a line of what Wardarr learned cannot
be undone from the toast: it says that what it kept quiet can be raised again on the next look. Pick a person under Expected to see **what Wardarr has learned about them**, one line per
teaching with a Remove on each. There you can also set **holiday mode ahead of a trip**, without
waiting for a signal.

Every decision is written to the [Log](violations-log.md) with who made it and when.

## Detections

The Detections view holds every detection's settings. You can **try on the last 90 days** before
saving: it says how many signals the settings would have raised and for how many people, by week,
with examples, and says when it could not look at everyone in the time allowed. Each detection is a row (its name, on or off, how many it has found) that opens to its settings. The
test reads the tried settings against the **saved settings over the same days**, and says how many are open
right now. The Open page says, in a line of its own, how many of the signals you decided so far you marked
as expected, and when that is too few to mean anything. A detection that needs the network database
(hosting networks, an AS number in a list) says so when it is not there. Saving makes Wardarr look again: an undecided signal the new settings
would not raise is taken back (it is not deleted), and new findings appear on the next pass. Decided ones stay.

## What is kept

Signals are kept 365 days after they were last seen (30 to 1095, under Detections → General);
confirmed ones are kept. They hold no player address, only the sessions, the place, the network and
the numbers the sentence is made of. Towns follow Settings → Privacy: after the days you keep towns (and
never sooner than the look-back, so the same moment is not raised twice), a signal keeps its country
but loses its towns, confirmed ones too. Merging two people moves their signals to the one who remains;
forgetting a person deletes theirs.

## For developers

This is the layer that standing, the violations log and rules read.

**Store** (migration 0025): `signals` (one row per pattern: `rule`, `viewer_id`, `key`, times,
`count`, `confidence`, `score`, `evidence`, `status`, who and when, `note`, `via_signal_id`,
`resolved_at`, `reopened_at`, `reopened_why`), `signal_settings` (one row per rule, `general`, `state`)
and `signal_exceptions` (what was taught, with `expires_at` and `label`).

**Registry** (`@wardarr/core`, `signals/`): `RULES` maps a rule id to a `RuleDef`: `kind` (`event` or
`state`), `needs`, `defaults`, `fields` (the numbers the form shows), `facts`, `normalize(raw)`
and `detect(PersonInput, settings) → { findings, held }`. `normalizeRule`, `defaultsOf` and `detectRule`
wrap it. A finding carries `rule`, a stable `key`, `firstAt`, `lastAt`, `count`, `confidence`,
`score` and `evidence` (`plays`, `facts`, `caveats`).

**Adding a rule**: add its id to `RULE_IDS` in `types.ts`, write a `RuleDef` in `rules.ts` (a
pure function over `PersonInput`: no I/O, no clock but `input.now`), register it in `RULES` in
`index.ts`, add its words to `signals.json` in both languages (`rules.<id>`, `summary.<id>`,
`fields.*`) and a case to `summaryOf` in `Signals.tsx`. Settings forms, the test button, storage,
teaching and the list need nothing else. Add tests next to `packages/core/test/signals.test.ts`.

**Querying** (`SignalsService`): `list({ view, person, rule, limit })`, `get(id)`, `setStatus(id,
status, actor, { note, teach, dryRun })`, `run({ full })`, `preview(rule, settings, days)`,
`exceptions(person)`, `addAway(person, until, actor, from?)`, `removeException(id)`, and the listeners
`onRaised(fn)` (new, true again, or reopened from expected), `onStatus(fn)` and `onEnded(fn)` (an undecided
signal the rules no longer raise was taken back).
HTTP: `GET /api/signals`, `GET /api/signals/:id`, `POST /api/signals/:id/status`,
`GET /api/signals/rules`, `PUT /api/signals/rules/:rule`, `POST /api/signals/rules/:rule/preview`, `PUT /api/signals/general`,
`POST /api/signals/run`, and `GET`/`POST`/`DELETE /api/signals/exceptions`. All are admin only.
