# 0028: Violations and evidence log

Status: accepted

Numbering: migration 0028 (`0028_violations`); this record is 0028. It builds on 0026 (signals) and is
read by feature 15 (rules and automations).

## What 14 adds, and what it does not

Signals (0026) already keep, for each pattern, a status, who decided and when, one note and the
evidence (at most 8 sessions). That row is the **state**: it is updated in place, so it can answer
"what is open" and "what is confirmed", but not "what happened". Three questions it cannot answer:

- What did this look like when I confirmed it, and what did I do about it afterwards? (The row has
  moved on: a pass updates the evidence, a reopen clears who decided, a new decision overwrites the note.)
- Who decided what about this person, in what order, and who changed the rules in the meantime?
- Is it still on record when the plays are pruned, the signal is pruned or the person looks different?

So 14 adds exactly that, and no second copy of the state: a **log of events** and a **view of it**.
It does not add a second place to decide (a decision is still made on the signal, in the evidence
drawer), a second status, a second list of "confirmed" or a violation score. A "violation" here is a
word for what was found and what was decided, never a verdict Wardarr passes.

## Where it lives

A **Log** view in People → Signals, next to Open, Expected and Detections. It replaces the
Confirmed view, which was only one slice of it: `view=confirmed` still works and becomes Log with the
group "Confirmed". Considered and rejected:

- **A tab of People.** People already has three; the log is read about signals and for one person at
  a time, and the person is already the page's subject. A fourth tab for the same people and the same
  decisions splits one question over two pages.
- **A section of the signal drawer.** The drawer shows one signal. The log is across signals (a
  person, a week, a decision), and it must stay readable when the signal is gone.
- **A place of its own.** One log is not a place (0014).

The Log view is two sections: a chart of when things happened and the record under it. The settings for
how long it is kept are in Detections, with the other settings, and the rule for what is kept is
one Disclosure on the Log.

## The obvious implementation, and mine

The obvious implementation is a `violations` table: one row per confirmed signal with a copy of the
evidence, a "resolution" column, a free-text notes column and an `updated_at`; a page that lists
them, edited in place. It is easy, and it fails in five ways. It is a second state next to the
signal's, so the two disagree the first time one is changed (is "resolved" the signal's status or the
violation's?). Editing in place erases the history, which is the one thing a log is for: nobody can
say what the note said before it was changed, or who reopened it. A copy of the full evidence per row
makes it grow with every pass, and it is the thing that leaks when a table is exported. There is no
retention, so it grows for ever, or a delete job removes what somebody was relying on. And "export"
is a button that dumps the table, which is an unlogged way to take the most personal data in the
system out of it.

Mine is **an append-only log written inside the decision's transaction**:

- Every change is an event in `violation_events`: found, found again, stopped being true, acknowledged,
  confirmed, expected, reopened (each with the status it came from), a note, a thing taught or taken
  back, a change to a detection's settings or to the log's own, an export, and an `action` for rules to
  record what they did (15). Nothing updates or deletes a row except retention. A correction is another
  event, so a note cannot be edited: add another.
- It is written by the code that changes the signal (`SignalsService`, through one listener, in the
  same transaction as the status). If the log cannot be written the decision does not happen: **the log
  fails closed**, so a decision never exists without its record. A **detection** is the opposite: the
  pass must not stop because of the log, so a failed write is dropped for that signal (it exists
  without its "found" entry; the next time it is found again or decided, the log has it from there). Signals that exist when the migration
  runs get their events backfilled from their own rows.
- The state stays in `signals`; the log never answers "what is open". Each entry shows the signal's
  state now beside what it recorded ("since then: reopened"), read from the signal, not copied.
- Events are small: a **brief** (confidence, the numbers the sentence is made of, caveats, and the
  first and last place **as far as the country or a kind of place**: no town, no region, no network,
  neither its name nor its AS number; `briefFacts` drops geography's `network`, `asn` and a `subject` that
  is not a country) and no session titles. Only a **confirmation** keeps a full copy (`snapshot`: the sessions, with their
  towns and networks), because that is the record somebody acts on. A case therefore
  survives the pruning of its plays and of its signal, and it needs no query into `stream_history`.
- One chart serves both questions the log is asked: who (a lane per person) and, once a person is
  chosen, what (a lane per detection). The list is under the chart and a mark in the chart narrows it:
  the chart is the filter, so there is no second row of filters to learn.
- Export is a `POST` that is itself an event (who, how many rows, how it was narrowed). It stops at
  20,000 rows and says so, and it answers with the number of rows the file holds (`x-wardarr-rows`), so
  the page can say what it took out. The list says, before, how many entries the filters match. A file
  names things in words (the detection, what happened, the sentence of the detection), not codes.

## Model

Two tables, migration 0028.

- `violation_events`: `at`, `kind`, `viewer_id`, `signal_id` (no foreign key: the signal may be gone),
  `rule`, `from_status`, `to_status`, `via_signal_id` (a decision another one caused), `actor_id`,
  `actor_name` (the name at the time: renaming an account does not rewrite the past), `note`,
  `brief`, `detail` (what was taught or covered; the rows and filters of an export) and `snapshot`
  (confirmations only). Indexes: `(viewer_id, at)`, `signal_id`, `at`, `(kind, to_status, at)`. Ids are
  the cursor of the list (`before=<id>`), so a page is one range read.
- `violation_rollup`: `(month, viewer_id, rule, mark) → n`. What retention leaves of old events: counts
  per person, detection and mark, enough to draw a year and to say "this person had three of these in
  March". A month is either whole events or only counts, so the chart tells which (`older` note).

## Retention

- **Events** are kept `keepDays` (default 730; 90 to 3650, in Detections). A daily prune folds
  events older than that into `violation_rollup` and deletes them, whole months at a time, in batches
  of 1000 with a 4 s budget; what is left is done the next day.
- **A signal that was ever confirmed keeps its whole history** (found, asked, confirmed, reopened,
  notes) and the copy of its evidence, until `confirmedDays` (default: until the person is
  forgotten; 0 to 7300). Everything else is counts after `keepDays`.
- **Rollup** keeps 60 months, then goes.
- **People**: forgetting a person deletes their events and counts; merging moves them
  (`PeopleService.onChange`). A removed account never leaves a name behind in a note.
- `export` and `settings` events belong to nobody and follow `keepDays`.

## Cost

Measured in `apps/server/test/violations.test.ts` ("cost"), on this machine, over **200,000 events**
across three years and 12 people (the signals store holds at most a few thousand rows; this is the
log of a very busy install for a decade), with the assertions as the ceilings:

| Request                              | Measured                      | Ceiling      |
| ------------------------------------ | ----------------------------- | ------------ |
| first page of 50                     | 4 ms                          | 250 ms       |
| one person / confirmed only          | 19 ms / 3 ms                  | 250 ms       |
| words that match a little            | 2 ms                          | 500 ms       |
| words that match nothing (full scan) | 47 ms                         | 1.5 s        |
| timeline, 90 days / one year         | 84 ms / 181 ms                | 500 / 800 ms |
| export, 20,000 rows                  | 119 ms                        | n/a          |
| prune, 200,000 events                | 2.8 s (within its 4 s budget) | n/a          |

Every request is bounded: a page is at most 100 rows; the timeline reads at most one year with an
index on `at` and shows at most 8 lanes (the rest are one click away in the person menu); an export
at most 20,000 rows; free text is at most 60 characters and is matched with `LIKE` after its
wildcards are escaped, never with a pattern built from input (no backtracking). Nothing runs on a
timer except the daily prune.

## Privacy

- Admin only: all seven routes declare `access: 'admin'`, and the test walks every route.
- **No player address, ever.** The brief and the snapshot are built from the signal's evidence,
  which never held an address (0026), and the test searches an export for anything address-shaped.
- **What is kept how long.** Privacy's `cityDays` (90 by default) is how long a play keeps its town.
  The log keeps **no town in an entry**: a brief holds the country or a kind of place, so `keepDays`
  (730) does not outlast `cityDays` for anything but two disclosed things: the **sessions kept with a
  confirmation** (towns and networks, until `confirmedDays`, by default until the person is forgotten),
  and the **country** of a place an admin taught (the entry keeps the kind of thing taught, and a country
  for a place; the town, the network and the device stay in the exception itself, not in the log).
  `keepDays` can be longer than `cityDays` only for the first, and the page says so. A confirmed case
  is kept at least as long as `keepDays` (a shorter setting is raised to it, and the settings say so).
- What an export notes is who, when, how many, the format and which filters were set. **Not what was
  typed in the search**: a name typed there would outlive "forget this person".
- An export writes who, when and how many. The spreadsheet cells that start with `=`, `+`, `-` or
  `@` are prefixed so they stay text (formula injection).
- Notes are cleaned and capped (500 characters, 100 per signal) and cannot be edited.

## Placement of what is drawn

`CaseTimeline` (hand-built SVG in `charts.tsx`): one lane per person (or per detection), one cell per
week (30 and 90 days) or month (one year; the last month ends at the first of the next one, counted from
that month and not from "a month from now"), the edges on UTC midnights so the same answer comes back
all day and a mark picked on one answer is found again on the next (matched by containment). The
oldest week is cut at exactly 30 or 90 days, not counted whole. The strongest thing that happened in the cell is the mark
(found, acknowledged, expected, confirmed or reopened, each with its own shape, not only a colour),
sized by how many. The same facts are text: every cell's name says what it holds, the lead sentence
says the totals, and the list is the same data again. The totals are over everyone (or the chosen
person), not only the eight lanes that are drawn, and "found N signals" counts signals (distinct ids;
for months already folded into counts, each found or found-again entry is one signal: an overcount that only exists when `keepDays` is under 365). The legend names only the marks that are
drawn: one hidden by a stronger mark in its cell is in the cell's name. One tab stop, arrow keys, Home
and End; a cell is never narrower than 28 px, so on a phone the chart scrolls sideways inside its card, opens at its right end (now) and fades at the edge that has more. Times in `from` and `to` are read as instants (`...:00Z` is `...:00.000Z`).
When a mark is chosen the lanes are replaced (people become the person's detections) and focus moves to
the cell that replaces it in the same week, never to the page. No animation, which means reduced motion
needs nothing.

## Honest limits

- The log starts when this feature does. Signals that existed get a "found" and a decision backfilled
  from their own rows; what happened to them in between was not recorded and is not invented.
- A snapshot keeps a town as it was named at confirmation, and an entry that taught a place keeps that
  place. Both can outlive the plays and their `cityDays`; that is the point of them, and the page says
  the sessions were "kept when confirmed". Everything else in an entry stops at the country.
- Backfilled entries (signals that existed when the log began) are built by the migration to the same
  shape as live ones, and a test compares them for signals with no session, one, and several.
- The timeline draws the strongest event of a cell: two decisions in one week show one mark and the list
  has both.
- Counts older than `keepDays` have no entries to open. The page says so.
- "Who" is the account that was signed in. Two admins sharing a login are one actor.
- In the demo, the list reacts to what a visitor decides; the chart is a recording and does not.
- A cell is 28 px wide at the narrowest, which is less than the 44 px of a touch target; the height is
  44 px on touch, and the lane label and the person menu reach the same list.
- The chart does not follow the type and the search of the list: it says so under the chart when they are set.

## Interfaces for 15

- `ViolationsService.recordAction({ signal?, person?, action, by, ok, note? })`: the way a rule or an
  automation says what it did (a message sent, a stream ended). It is an event of kind `action`, so
  it appears in the list and the case, and in the export, with no new table.
- `SignalsService.onEvent(sink)`: the sink gets every `SignalEvent` the log writes, inside the same
  transaction. **A sink may only write through the `Writer` it is given**: it runs before the commit,
  and if it throws, the decision is not made. Anything with a side effect (a message, a stream ended)
  belongs on `onStatus` / `onRaised`, which run after the commit.
- `ViolationsService.list(filters, { before, limit })`, `case(id, signals)`, `timeline({ range, person })`.
- `@wardarr/core` exports `EVENT_KINDS`, `GROUPS`, `MARKS`, `briefOf`, `csvRow` and the log's settings.

## Numbering

The migration is `apps/server/drizzle/0028_violations.sql`, after 0025 signals, 0026 standing and 0027
automations; its snapshot `meta/0028_snapshot.json` is main's 0027 snapshot plus these two tables. The
backfill reads the `signals` rows as they stand when it runs, so it is safe on a database that was at 0025,
0026 or 0027 (the migration test upgrades from each with rows kept).
