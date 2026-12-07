# 0027: Standing per person

Status: accepted

Numbering: migration 0026 (`0026_standing`); this record is 0027. It builds on signals (0026) and is
read by the violations log (14) and by rules and automations (15).

## The question, and where it lives

"How much weight does what I have confirmed about this person carry today?" is asked about a
person, so the answer is a number beside the person in **People**, a section on the person's own
page, and a sentence in the evidence of a signal (what confirming it would cost). The weights are
edited with the other detections, in People → Signals → Detections. Admins only: it is a judgement
about a person, written by an administrator, and it carries their notes.

Standing is **never a verdict and never acts**. It is a plain number with a history. Ending a
stream, sending a message or changing access are the job of rules (15), which may read standing but
are not part of it. The bands (Clean, Good, Fair, Low) are names for stretches of the number; the
number and its history are the product.

## The obvious implementation, and mine

The obvious implementation is a `score` column on the person that is nudged: minus ten when a signal
is raised, plus one a day until it is back at a hundred. It is a few lines, and it fails in five ways:

- It cannot explain itself. A score of 63 is the sum of everything that ever happened to the column,
  and nobody can say which part is the signal from March and which is the clock.
- It moves on suspicion. A signal raised by a detection (a VPN, a holiday) takes points before anyone
  looked, and the admin pays for every false alarm by hand.
- It cannot be undone. Marking a signal as expected afterwards has no way to give back exactly what
  that signal took.
- Its recovery is a job. A daily "+1" needs to run, to catch up after downtime, and to agree with
  itself when settings change.
- A merge or a forget is a data migration of one number, and the merged number is a sum or a guess.

Mine is **a ledger and a function**:

- Standing is never stored. It is `standingAt(lines, now)`, a pure function in `@wardarr/core` of an
  append-only ledger of lines and a clock. The server, the chart in the browser and the demo share it,
  so the number on the page, the number the chart ends on and the number a rule will read cannot
  disagree.
- A line (`standing_events`) is one movement and holds **its own terms**: its points, how long it
  counts in full, how long it fades, when it happened, when it was decided, who decided, and (when it was
  taken back) who, when and why. Changing the settings later changes only what is confirmed from then on.
- Recovery is arithmetic on the clock, not a job. Nothing needs to run for standing to recover, and
  downtime changes nothing.
- A line is only written when an administrator accepts evidence: confirming a signal, or adjusting by
  hand. Every other status takes the line back (it is marked, not deleted).

## What moves standing

| Event                                            | Effect                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| A signal is **confirmed**                        | A line of minus the weight of its kind                                    |
| A signal is acknowledged, expected or new        | Nothing. If it was confirmed before, its line is taken back (why: status) |
| A confirmed signal recurs and is confirmed again | The old line is replaced by one at the new incident (why: again)          |
| An administrator adjusts by hand                 | A line of the points given (up to 50 either way) with a required note     |
| A signal disappears from the store               | The daily check takes its line back (why: gone)                           |

Argued:

- **Confirmed signals only.** A signal is Wardarr's suspicion; a confirmation is a person's decision.
  Moving standing on a suspicion would make the number a second, louder version of the signal list and
  would charge an admin for every false alarm. The cost of confirming is shown before it is paid.
- **Acknowledged weighs nothing.** "I have seen this" is not "this is true". Weighing it less than a
  confirmation still counts it, and then "acknowledged" and "confirmed" are one slider of the same
  thing. Keeping the two apart keeps each word honest.
- **Expected never moves it**, and marking something expected takes back what it cost. That is the
  point of the word.
- **By hand, with a note.** Not everything is a signal (a shared password, a conversation). A manual
  line counts like a confirmed one and wears off the same way, and it can be raised as well as lowered,
  so an administrator can correct a number without editing history. It can only be taken back by hand.

## Weights, openly and editable

Standing starts at 100 and every confirmed kind takes the points in this table. They are saved
settings (`standing_settings`), shown and edited in Detections with a sentence that states what the
numbers mean, and every line keeps the weight it was made under.

| Kind                   | Default points |
| ---------------------- | -------------- |
| Impossible travel      | 20             |
| Two places at once     | 15             |
| Many streams at once   | 10             |
| Many new devices       | 10             |
| Countries and networks | 15             |
| Unused accounts        | 0              |

Dormancy is 0 because an account nobody uses is a finding about the account, not about conduct. A kind at
0 is still recorded: the history shows that it was confirmed, and says it moved nothing. Hold, fade and
keep are the other three settings (30, 150 and 365 days). All are clamped on the way in.

## Recovery over time

A line counts **in full** for `holdDays` after the incident, then **fades linearly** to nothing over
`fadeDays`, then no longer counts. Two reasons for that shape: a person who did something once and has
not since should not carry it for ever, and a fade that starts at once makes a fresh incident look
smaller than it is on the day an administrator is looking at it. The incident time, not the decision
time, sets the age, so confirming an old signal late does not give it a long life.

Standing is `100 - ceil(load)`, clamped to 0 and 100, where load is the sum of what the lines count now.
The floor and the cap are explicit: a pile of lines cannot take it below 0 and a raise cannot take it
above 100. Many lines at once cap rather than overflow. A credit is a line like any other and fades
the same way, so it cannot be kept for ever either.

"Back to clean" is the first moment after which standing never falls below 100 again, assuming nothing
is added. With only debits that is the day the last one ends. With a credit mixed in it can differ from
the first time standing touches 100: a credit that runs out before the debit it covered lets standing
fall again. The date is looked up at the moments a line changes how it counts, which is exact for debits
and good to the day when credits are mixed in. Only people below 100 are listed as marked: someone whose
credit covers every debit has nothing to look at.

**Clean** means exactly 100: nothing an administrator accepted counts. It does not mean "good" and it
proves nothing: a person who has never been looked at is clean, and so is a person nobody could look
at. The page says so in one sentence rather than turning it into a badge.

## The history chart ("as known then")

The chart shows standing over time with every cause marked: a mark for a signal confirmed, one for an
adjustment, one for a line taken back, and the dashed line ahead to the day it is clean if nothing else
is confirmed. A line counts **from the time it was decided** (not from the incident) until it is taken
back. That is the replay that matches what an administrator saw on that day: a signal confirmed in
December about an incident in June does not rewrite the weeks in between. The age of the line still
comes from the incident, so an old incident confirmed late is already fading.

Keyboard: the chart is one tab stop, arrow keys move between marks, Home and End jump, and the readout is
live only for the keyboard. The same data is a table for a screen reader. Reduced motion draws nothing in
motion; marks carry a shape as well as a colour. The caption states the finding ("Standing fell from 100
to 75 on Nov 28 (adjusted by hand)."). The number and the day it is clean again are said once, in the
headline above it.

## Merged and forgotten people

- **Merged.** Each line remembers the person it was written about (`origin_id`, `origin_name`). Standing
  of a merged person is the **lowest** of the histories merged into them, never the sum. A sum would
  punish merging (the same behaviour counted twice), and an average would hide a problem. The person page
  names the histories ("Jonas 90, jonas 80"). A merge never hides a problem.
- **Merge undone.** Undoing a merge gives back the lines that came with the restored person: their own
  and those of everyone merged into them earlier and not undone, read from the log of changes. With a
  chain (A into B, then B into C) the second merge is undone first, which returns B together with A's
  line, and the first returns A. A line's `origin` says whose history it began in, and the log says which
  merges still stand, so no line is guessed. Lines of anyone else stay where they are.
- **Forgotten.** A person's lines are deleted with them. Forgetting is deleting; there is nothing to keep
  that would not be keeping the person.

## Cost, retention, privacy

- **Cost.** Reads use the `ends_at` index (`withdrawn_at is null and ends_at > now`), so the work follows
  the lines that still count, not the history. A test puts 60,000 expired lines in the table next to 300
  live ones and asserts both the query plan (the index) and that the list answers in under 250 ms. Writing
  is one line per decision, made right after the signal's status is saved (if it fails, the decision still
  stands and the daily pass writes the line). One person keeps at most 300
  lines (a new one is refused with a message). There is no scan of plays anywhere.
- **Upkeep.** A daily pass (`standing:upkeep`) fills the gap if a signal was confirmed while the code was
  not running, takes back the lines of signals that are gone, and prunes.
- **Retention.** A line is deleted `keepDays` (365 by default, 30 to 1825) after it stopped counting or
  was taken back, and lines of people that no longer exist are removed. A line that still counts is never
  pruned.
- **Privacy.** Admin-only: every route declares `config: { access: 'admin' }`. A line holds a rule, a
  number, a name and a note an administrator wrote; it holds no address, no account name beyond the
  person's own and no session. A test asserts that nothing the API returns contains an address.
- **Audit.** Each line names who made it and who took it back. The history is the audit.

## Interfaces for the next features

- `StandingService.standingOf(personId)` returns `{ standing, band, counting, cleanOn, groups }` for rules
  (15), and `StandingService.onChange(fn)` calls back after a line is added or taken back with
  `{ person, from, to, line, kind: 'added' | 'withdrawn' }` for the violations log (14). Decay does not
  call it: time only ever raises standing, so a rule that wants "back above 80" asks `standingOf`.
- `StandingService.adjust(person, points, note, actor)` and `withdraw(lineId, actor, note?)` are how
  another feature moves or restores standing by hand; signals are the only other writer.
- In `@wardarr/core`: `standingAt`, `summarizeStanding`, `standingSeries`, `previewConfirm`,
  `standingBand`, `DEFAULT_STANDING`, `normalizeStanding`. They are pure and have no I/O.
- Routes: `GET /api/standing`, `GET /api/standing/preview?signal=`, `GET`/`PUT /api/standing/settings`,
  `GET /api/standing/:person`, `POST /api/standing/:person/adjust`, `POST /api/standing/lines/:id/withdraw`.
  `PUT /api/standing/settings` changes only what the body names (a partial body does not reset the rest).
  Listeners of `onChange` are called after the transaction commits, so nobody hears of a rolled-back movement.

## Honest limits

- Standing is only as good as the administrator's decisions. A person never looked at is clean.
- A fade is a straight line. A hundred ways to forgive exist; the line is the one that can be explained in a
  sentence, and the sentence is on the page.
- Merged standing is the lowest of the histories; a person with one bad history and nine clean ones is
  shown as the bad one, on purpose, with the histories named.
- Settings apply forward only. To change what a past line counts, take it back and make it again.
- Fewer than 300 lines per person are kept in the history; the page says when it is not showing all.
