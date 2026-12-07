# Violations and evidence log

**People → Signals → Log** is the record of what happened to every signal: when it was found, who
decided what and why, what was written about it, and the evidence as it was when somebody confirmed
it. It is for administrators only. It records and shows; it never ends a stream, sends a message or
changes anyone's access.

The Signals view says what is true now (what is open, what is expected). The Log says what happened,
and it stays when the signal does not: a signal that was pruned, or whose plays are gone, is still
here, with the sessions as they were when it was confirmed.

## Reading it

The page opens with one sentence ("Wardarr found 12 signals in the last 90 days. Admins confirmed 2,
marked 3 as expected…"), then a chart, then the list.

- **The chart** (30 days and 90 days are exactly that many days, today included) has a row per person (or, once you choose a person, a row per detection) and a column
  per week (30 and 90 days) or month (one year). The mark in a cell is the strongest thing that
  happened that week: found (an open ring), acknowledged (a dot), expected (a square), confirmed (a
  diamond) or reopened (a cross). It is bigger when there were more. Choose a mark, or press Enter on
  it, to list what happened then; choose it again to go back. With the keyboard the chart is one tab
  stop: arrow keys move, Home and End jump.
  The sentence above counts everyone, not only the people drawn, and counts signals: a signal found
  twice is one. The chart does not follow the type or the search, only the list does; **Show
  everything** clears all of them and is the way back.
- **The list** lists the entries newest first: who it was about, which detection, what happened and
  who did it, the numbers behind it, the note, and where the signal stands now ("Since then:
  reopened"). Narrow it by person (from the chart or the list), by detection (the Detection menu shows one detection across everybody, including changes to its settings), by a group (Decisions, Confirmed,
  Expected, Found and ended, Notes, Changes and exports) or by words in a note, a name or who decided.
- **An entry** opens to what Wardarr saw, everything that happened to that signal in order, and the
  sessions: kept when it was confirmed, or as the signal shows them now. While the signal still exists
  you can add a note (Ctrl+Enter adds it) or open the signal to decide about it. An entry that is
  about no signal (an export, a setting, holiday mode) is one sentence and its history. **Copy as text**
  puts the case on the clipboard to paste into a message.

## Notes and decisions

A decision is made on the signal, as before: acknowledge, confirm, mark as expected, reopen. The log
writes it in the same moment, with who decided and the note. If it could not be written, the
decision is not made.

Notes are added to the log and cannot be edited or deleted. To correct one, add another. At most 100
per signal.

## Taking it out

**Export as CSV** or **Export as JSON** exports every entry the list's filters match, from all pages
(the line beside the buttons says how many), up to 20,000, and says when it stopped there. A file
names things in words: the person, the detection, what happened, the sentence of the detection and who
decided and why. For a confirmed signal it also holds its sessions (title, time, town, network,
device). It never holds a player address. The export
itself is an entry in the log: who took it out, when, how many entries.

## What is kept

Entries are kept 730 days by default and then only counted by month (per person, detection and kind),
so a year can still be drawn. A signal that was **ever confirmed** keeps its whole history and its
sessions until the person is forgotten, or for as many days as you set. Set both under **Detections →
Log**: keep entries 90 to 3650 days; keep confirmed signals 0 (until the person is forgotten) to
7300 days (a number below the days for entries is raised to it). Forgetting a person deletes their entries; merging two people moves them.

## Limits

- The log starts with this feature. What happened to older signals before it is not guessed.
- Two decisions in one week show one mark on the chart, the strongest. The list has both.
- Months older than the keep time are counts only, with nothing to open. In the one-year view those months count each found (or found again) entry as one signal, so a signal found twice in a folded month counts twice; this only differs from the sentence of the shorter views when entries are kept for less than a year.
- An entry names a country or a kind of place, never a town, a region or a network (not its name, not its
  number). The towns and networks are in one place only: the sessions kept with a confirmed signal, which
  can name a town the plays themselves no longer do. That is intended: it is the record you acted on.
  What you taught Wardarr in a decision is kept as a kind of thing, and for a place its country.
- An export is noted with who, when and how many, and which filters were set, not what was searched for.
- If the log cannot write a detection, the detection still happens; that signal has no "found" entry.

## For developers

**Store** (migration 0028): `violation_events` (append-only; `kind`, `viewer_id`, `signal_id`, `rule`,
`from_status`, `to_status`, `via_signal_id`, `actor_id`, `actor_name`, `note`, `brief`, `detail`,
`snapshot`) and `violation_rollup` (`month`, `viewer_id`, `rule`, `mark` → `n`).

**Pure** (`@wardarr/core`, `violations/`): `EVENT_KINDS`, `GROUPS` and what each selects, `MARKS`,
`briefOf(signal)`, `normalizeLogSettings`, `csvCell` and `csvRow` (a leading `= + - @` is prefixed so
a spreadsheet reads text).

**Server** (`apps/server/src/violations`): `ViolationsService`:

- `list(filters, { before, limit })`, `case(id, signals)`, `timeline({ range, person })`
- `addNote(signalId, text, actor, signals)`
- `export(filters, format, actor)`
- `prune(budgetMs)`, `settings()`, `saveSettings(raw, actor)`
- `recordAction({ signal?, person?, action, by, ok, note? })`: for rules and automations to say what they
  did; it is an event of kind `action`.

`SignalsService.onEvent(sink)` hands every event to the log inside the transaction that changed the
signal. A sink may only write through the `Writer` it is given (it runs before the commit, and if it
throws the decision is not made); anything with a side effect belongs on `onStatus`, after the commit. HTTP, all admin only: `GET /api/violations`, `GET /api/violations/:id`,
`GET /api/violations/timeline`, `GET` and `PUT /api/violations/settings`, `POST /api/violations/notes`
and `POST /api/violations/export`.

Decision record: [0028](../decisions/0028-violations-log.md).
