# 0030: History import

Status: accepted

## The question, and where it lives

"Wardarr only knows what it watched itself. Can I bring in what happened before, without breaking what
it already knows?" The answer is a page of **Watching** called **History** (after Delivery), admin only,
with a media server connected. It sits there for the same reason Delivery does ([0014](0014-watching-and-people.md),
[0023](0023-delivery.md)): Watching is the place for "what was played, and how", and the first question
this page answers, "how far back does the record reach?", is one about plays. An import is one action on
that page, not a place of its own: the page opens with the answer (how many plays are on record, since
when, how many of them were imported) and a chart by month that tells the plays Wardarr watched from the
plays that were brought in; the imports are a list under it, and one import opens at `/history?import=<id>`
(a link that survives a reload and can be shared with another admin).

Two other homes were considered and left:

- **Settings.** An import is something a person does once, and Settings is for what stays configured.
  It would also hide the one number that matters afterwards, the month in which the record turns from
  imported to watched, behind a form.
- **A place of its own** (like People). It would be a sidebar entry that is used twice in the life of
  an install. Watching already has four pages; a fifth place would cost more attention than the page earns.

## The obvious implementation, and why this one is better

**The obvious implementation** is an upload form: read the whole file (or the whole answer of a media
server) into memory, insert a row per line into `stream_history`, report "done" or an error. It breaks in
five ways that matter for a household's data:

- A big history is a big memory spike, and the server stalls while it parses.
- A second run of the same file writes every play again. A half-finished run leaves a mess that cannot be
  told apart from live plays.
- Nothing says what an imported play knows. Charts then count a play without a bit rate as a play at
  0 kbit/s, a play without an address as "from home", a play without a play time as zero minutes: a
  confident zero where the truth is "unknown".
- Names are matched by guessing, so two accounts that differ in case become one person, or one name
  becomes two.
- There is no way back.

**This one** stages the source on disk and reads it twice, each time in one bounded pass:

1. **Preview** (writes nothing to the history): counters, a month histogram, the names with their play
   counts (at most 2 000), a capped list of the first rows left out and why. A media server's own record
   is first downloaded page by page into a file of Wardarr's own (`imports/import-<id>.jsonl`, one play per
   line); an upload is streamed to `imports/import-<id>.upload`. The name of the file is made from the import's
   number only; the name the uploader sent is text for the list and is never used as a path.
2. **Write**, in batches of 300 plays, each batch one transaction that also saves how many rows were consumed
   (`cursor`). A restart, a pause or a crash goes on from the cursor and skips the rows already handled without
   touching the database. The memory is a batch, never the file.

Everything else follows from that shape: idempotence, resume, rollback, a progress bar that is true.

## Format and conversion

Three kinds of source are read, chosen from the first bytes of the file: a SQLite database (the 16-byte header),
JSON Lines (`{` is the first character; `[` is refused with a message that says why, because a JSON array cannot be read
without holding it) or CSV (delimiter found from `,` `;` or tab, quotes, CRLF, a byte order mark). Required fields:
`started_at`, `user`, `title`. Optional: `type`, `show`, `season`, `episode`, `year`, `played_seconds`,
`duration_seconds`, `device`, `app`, `library`, `item_id`, `delivery`, `imdb`, `tmdb`, `tvdb`, `mbid`.

**Round 1 documented one format and told people to convert. That was the wrong end to put the work on.** The
person with an export has a header Wardarr has never seen; asking for a script first makes the feature unusable
for the people it is for. Round 2 reads the shapes that exports commonly have, **described by what a column
holds, not by whose export it is**, and never names or special-cases a product:

- **Column mapping.** Header names are matched the way a person reads them (case, spaces, hyphens, underscores
  and accents do not matter) in three passes: the person's own choice, then a name that is the field's own name,
  then a table of ordinary other words for it (`time`, `watched`, `account`, `duration` ...). A name serves one
  field and a field has one name; the first fit wins. `item_id` is taken only when the header is literally that:
  an id means something only on the server it came from. When a required field has no column, the import stops in
  **setup** (a status of its own, not a failure), shows the headers it found and a picker per field. The choice
  is stored with the import (`options.columns`) and remembered: the next import of the same server starts from it.
- **Dates and units.** Auto (ISO 8601, `YYYY-MM-DD hh:mm`, seconds or milliseconds since 1970, with fractions),
  day first, month first, seconds, milliseconds; a time zone for times written without one (an IANA name, checked
  with `Intl`; wall time is turned into UTC with two passes so a daylight-saving change does not shift it by an
  hour); a unit for play time and length (seconds, minutes, milliseconds). The preview shows the first rows as
  written next to how they were read, and the times it could not read, so a wrong choice is visible at once. A date
  such as `05/03/2024` is never guessed: auto refuses it and says to choose day first or month first.
- **Database files.** Read in a worker thread and described below. The page lists the real tables with their row
  counts and columns, the person picks one, and from there it is the same path: map columns, preview, import,
  roll back. The rows of the chosen table are copied to a staged file of JSON Lines, so the preview and the write
  read it exactly like any other source.

Dedicated readers for the databases or export formats of particular products are still **not** built: each
would be a format Wardarr does not control, tested against data it cannot ship. The guide gives generic
examples and a table of common export shapes by column role instead. The media server's own record (Plex, and
Jellyfin/Emby with their play reporting add-on) is read by the adapters through one optional method,
`playHistory(from, limit)`; it adds no capability.

Parsing is linear: positional scans and anchored expressions only, fields cut at 2 000 characters, a JSON
line at 64 KB (a longer one is skipped as `tooLong`), at most 64 columns. A quote that never closes swallows
the rest of the file into one cut field: the memory stays bounded and the preview then counts fewer plays than
the file has lines, which is what a person looking for the stray quote needs to see. A time without a zone is
UTC unless the person names a zone; a play longer than 48 hours keeps its start and loses its length (it is a
player left running, not a play). A value that cannot be read in an optional column is left empty and counted in
the preview, never guessed.

### Reading a database file safely

The file is untrusted: it is a file an admin chose, but it can come from anywhere. So:

- It is read in a **worker thread** with a memory limit (192 MB), stopped when it takes longer than the total
  time (60 s to list, 30 min to copy), when it is silent for too long, or when Wardarr shuts down. A hostile file
  can make that thread slow; it cannot slow the event loop or the rest of the server.
- It is opened **read-only with the file required to exist** (nothing is created), `trusted_schema` off and
  `query_only` on. No extension is loaded and nothing is attached.
- Only **real tables** are read: a view, a virtual table or an internal `sqlite_` table is not offered, because
  those can run code of their own. A table is read in pages of 500 rows by row number (`rowid > ?`), so a statement
  is short whatever the table's size; a table without row numbers (`WITHOUT ROWID`, or a column that hides the
  row number) is listed as unreadable rather than guessed at.
- The only SQL is fixed text with table and column names **from the file's own schema, quoted as identifiers**,
  and values as bound parameters. Nothing the admin typed reaches a query: the table is chosen by name from the
  list the file gave, and looked up in that list again before it is read. Tables are capped at 200 per file,
  columns at 64 per table, a cell at 400 characters, a copy at 5 million rows and 1 GB.
- A column that is not text or a number (a blob) is left out. The tests include a file with a name that tries to
  close the quote, a file that is not a database, a view and a virtual table, and 3 000 tables.

## Staged files: what can go wrong, and what is done about it

- The upload is written with `pipeline(body, size cap, createWriteStream(file, { flags: 'wx' }))`: an error of the
  write stream (disk full, a folder that is not writable, a file that is already there) ends the request with a
  status and a message, never an unhandled error that takes the process down. A file left by an earlier
  attempt under the same number is removed before writing, and one that cannot be removed fails the upload and
  removes its row. A full disk answers 507, any other write failure 500, with their own messages.
- The `active` reservation is made **in the same synchronous step as the check**, before the first await, so two
  uploads at once cannot both pass; the second answers `busy`.
- Staged files are not kept forever. A sweep at start and once a day removes the files of imports that no longer
  exist or are finished (`done`, `rolledBack`), and of imports that are only waiting (`ready`, `failed`, `setup`) with nothing
  added and untouched for 14 days (the import's row goes with them). The total of staged files is capped at 2 GB:
  a new upload that would pass it answers `stagingFull` and says to remove old imports.

## Dedupe: one rule

A play is a duplicate when the same account on the same server has a play of the same title and subtitle that
started within **5 minutes** of it (`DUPLICATE_WINDOW_MS`). The window exists because a media server's record
and Wardarr's own watching see the start of one play a few seconds apart, and a player that reconnects starts it
again. Within one import the rule is stricter: two rows of the same import must start at the same moment to be
the same play, so a person who really watched the same episode twice in ten minutes in the file keeps both.
One prepared statement over the index `stream_history_user (user, started_at)`, so the check is a range read
per row, not a scan. Running the same import twice adds nothing, which is also what makes a resumed import
safe.

## What an imported play is

- `source = 'import'` and `import_id` (the import that brought it). Nothing else about the table changes
  for live plays.
- `ended_at = started_at + played time`, so an imported play is never an "open" session. A play time that is
  not known is stored as 0 and understood as unknown **only because `import_id` is set**: that pair is the
  one rule ("unknown time = imported and played_ms = 0") every reader uses.
- `transcoding` is true only when the file says `converted`. `play_method` is set only for `directPlay` and
  `directStream` and left null otherwise (null is "the server did not say").
- `client` is the device name, else the app. **No device row is created**: a name alone is not a device
  (Devices needs an id to tell two phones with one name apart, [0022](0022-devices.md)).
- The item is linked (`stream_items`, `item_ref`) only when the file carries an item key; titles are not
  matched to the library by name.
- Address, bit rate, codecs, resolution, geo fields stay null. They are never invented, never defaulted.

## Who the names are

Each name in the source goes to an account of the chosen server: the one the person picked (also one picked in an earlier import of the same server, which is remembered and shown as such; a name that fits none of the accounts says so, and when none of the names fits at all the page says that instead of listing every one as new), else the account
with exactly that name, else the single account that differs only in case, else a **new account** of that name.
Never a guess between two candidates: with two case-insensitive matches the name becomes a new account and
the preview says so. Two names in the source that differ only in case are pointed out as a pair, and never joined for the person. The preview lists every name with its plays and where it goes, and an edit does not
change the counts behind the person's back: changed rows are applied together ("Update the preview"), which
reads the source again so the counts follow. A new account becomes a new person through the normal People
sync, so [People](0020-identities.md) can join it to another one with evidence. Accounts and people an
import introduced are recorded; a roll-back removes them again if they have no other play.

## Honesty rules, page by page

The rule everywhere is the one of 0023: unknown is never zero, and a chart says how many plays it could not use.

| Page                                       | What imported plays do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Library (hero)                             | "Converted" is a share of plays whose delivery is known (`deliveryKnown`), worded "of those that say" when some do not; a note says how many imported plays are out of it and how many have no play time and add nothing to the hours.                                                                                                                                                                                                                                                                                                                                                                       |
| Library (per person)                       | Counts are plays; the time is the sum of the play times that exist. Not annotated per person (see below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| People (a person)                          | The summary says how many imported plays carry no play time; the latest plays leave the duration out for them instead of printing "0 min".                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Delivery, data moved                       | An imported play never gets an estimated size: it is counted apart as "unknown", and the headline says how many plays are unknown whenever there is an estimate beside it.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Delivery, places                           | `placesOf` ignores imported plays when it decides that a server "reports no places", so a big import does not turn a working server silent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Origins                                    | Imported plays have no address: they are the plays "Wardarr has no address for". A place says how many of its plays have no play time instead of showing them as zero minutes.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Devices                                    | Imports have no device row, so Devices leaves them out of every per-device figure and leaves them out of the plays without a device as well, so Devices and Converted streams agree. Its "days covered" counts only the days Wardarr itself watched: an import that reaches back years does not raise the coverage of a week of load.                                                                                                                                                                                                                                                                        |
| Converted streams                          | Imported plays are not on this page at all (every count, the oldest play and the capability check ignore them): an import says nothing about transcoding, so it can neither raise nor dilute a rate.                                                                                                                                                                                                                                                                                                                                                                                                         |
| Live TV                                    | The "seen hours" that turn a day with no live stream into a zero are read from plays Wardarr watched only: an imported film does not make a day a zero where there should be a gap.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Read API (`/api/v1`)                       | `playedMs` and `progress` of a play are `null` for an imported play with no play time (the one nullable change; the guide states it). Aggregates add `noTimePlays` (people, one person, data moved, origins) so a consumer is told how many plays are not in a total.                                                                                                                                                                                                                                                                                                                                        |
| Library, People (per person)               | A person's row says how many imported plays are without time (Library) or carries `noTimePlays` (API); sorting by play time uses the known time.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Signals, Standing, Violations, Automations | None of them reads an imported play. The signals pass looks at plays Wardarr watched (`import_id is null`): imports have no address, device or concurrent-stream record, so they would raise "streams at once" out of nothing, and an import that reaches back would end the warm-up of a new account. Standing and the violations log follow signals, so they stay quiet too; an automation's test counts the days Wardarr looked from its own first play, not from the oldest import; People's suggestions look at the latest plays Wardarr watched, so a big import does not push them out of the window. |
| Music                                      | An imported play with no play time counts as a play (plays, discovery, an artist's plays) but adds no minutes, no session and no rhythm; the page says how many imported plays have no play time. It never shows them as zero minutes.                                                                                                                                                                                                                                                                                                                                                                       |
| Retention                                  | `history.prune()` leaves imported plays alone: a year-old import would otherwise be deleted by the next nightly prune. The retention setting says so, and History offers "Remove imported plays older than N days" (admin, confirmed, from every import) as the way to age them out.                                                                                                                                                                                                                                                                                                                         |

Known limit: the per-person minutes on Library (`Plays per person`) add up the play times that exist, so a
person whose imported plays carry no time looks like they watched less. The count next to it is right, and
the hero says how many plays have no time.

## Rollback, resume, one at a time

- One import runs at a time (`active`); the others wait as `ready`, `paused` or `done`. A second start answers
  `busy`.
- Statuses: `scanning`, `setup` (the person has to say which table or column), `ready`, `running`, `paused`,
  `rollingBack`, `done`, `failed`, `rolledBack`. At start, `running` becomes `paused`; `scanning` and
  `rollingBack` become `failed` with the code `interrupted`. A failed import that has added plays offers
  **Roll back** again: the roll-back goes on from what is left and leaves what is already gone alone. A shutdown
  while writing pauses the import; while reading or rolling back it marks the import `failed` (`interrupted`),
  so nothing is left `running` on its own. **Nothing starts by itself after a restart**: a person resumes.
- Rolling back deletes `stream_history` rows with the import's id in batches, then the accounts and the single
  account viewer the import introduced if no play is left. The request is confirmed in the page (danger, starts
  on Cancel) and the server logs who asked.
- Progress is published as `import.updated` (at most every 500 ms), which refreshes the page and the numbers
  that depend on it. The page of the import follows every event; the heavier pages (Library, stats, the coverage chart) are refreshed at most once in ten seconds while an import runs, and once when it is over. The page also polls every 3 s while
  something runs, so a dropped event stream does not freeze the bar.

## Security

Every endpoint declares `access: 'admin'` (the route table test fails otherwise). The upload is a raw
`application/octet-stream` body, parsed by a parser registered in its own scope (the JSON parser is untouched),
capped at 256 MB by the `content-length` header and again while writing, streamed to disk, never held whole,
never executed or interpreted before it is read as text. The path of the staged file is built from the import's
integer id. The adapter query for Jellyfin/Emby is fixed text; the only values in it are integers made inside
Wardarr. A user name from a file is text in the database and in the page (React escapes it); it is never
used in a path, and every query is parameterised.

## Data

**Migration 0029** (`when` 1796635366848, after `0028_violations`): creates `history_imports` (with the options and source information of an import as JSON), adds the nullable `stream_history.import_id`
(no default, so no table rewrite) and the **partial** index `stream_history_import (import_id, started_at)
where import_id is not null`, which keeps the coverage query and the roll-back to the imported rows and costs
nothing on a database that never imported. `db:generate` finds no pending change.

## Measured

A synthetic 30 000-play file on this machine (Windows, SQLite on a local disk), through the real routes:
preview 527 ms, the whole import including the preview 6.6 s, the longest stall of the event loop while it
ran 93 ms (the test fails above 500 ms). The cost is linear in rows: about 4 000 plays/s written, so 100 000
plays are about 25 s and a million about 4 minutes (extrapolated from the measurement, not measured); memory
stays at one batch of 300 plays, the month histogram and at most 2 000 names. The coverage query is two index-only
grouped reads.

## Assumptions that are not verified

Said here, in the guide and (for the server's own record) in the preview, so nobody has to find them out:

- **Jellyfin and Emby record.** The add-on's `DateCreated` is read as a UTC time and as the **start** of the play.
  Some versions may write local time, or the moment the play ended. If so, plays Wardarr watched itself can be
  listed as new, because they fall outside the 5-minute window. The preview prints this next to the chart, and
  the guide says how to check (compare the first and last time with a play you remember).
- **Plex history.** `viewedAt` is read as the start of the play. Plex may mean the moment it was marked as watched.
- **Paging.** Jellyfin and Emby are paged by row number (`rowid > N`), which moves forward whatever the add-on
  does with rows added while reading; Plex is paged by container start, which a changing history can shift by a
  row (a skipped or repeated row, which dedupe then handles for repeats).
- **A file's time zone** is whatever the person chooses; Wardarr cannot know it.
- The adapters' queries were written from the public descriptions of the endpoints and are tested against
  invented answers, not against a real server of each kind.

## What this does not do

- It does not special-case the files of other products: it reads their shapes (see Format and conversion).
- It does not match imported plays to library items by name: only by an item key a file gives.
- It does not give imported plays a place: there is no address to look up, and Wardarr will not make one up.
- It does not merge people. A new name is a new person until someone joins them in People.
- The Jellyfin and Emby query of the reporting add-on and the Plex history route were written from the
  public descriptions of those endpoints and are tested against invented answers in this repository. They have
  not been run against a real server of each kind; the file is the path that is tested end to end.
- Rows of one file are compared with each other by the same rule as with Wardarr's own plays, except that inside one import only an identical start counts: the preview keeps the starts it has met in a private temporary database on disk (bounded memory) and predicts the same number the write will skip, so the preview and the result agree. Two rows with the same start, user and title are one play. A file that gives only a date (no time) therefore merges same-day rewatches of one title into one play; the guide says so. A paused import does not say that it was paused by a restart; this was weighed and left out.
- A paused import that has added plays can be finished where it is ("Finish here"): what is in stays, the rest of the source is not imported, the import is `done` and can still be rolled back.
- Staged files are the upload, the server's record (`.jsonl`) and the rows read from a database (`.rows`), plus the write-ahead log and shared-memory files a database can leave next to the upload. The boot and daily sweep removes them all when no import owns them. The 2 GB staging limit is checked on upload and while rows are extracted: an extraction that would pass it stops with `stagingFull` and removes its file.
- A source in which no row could be used (most often the dates) is not "ready": a file waits in `setup` with the reason `noPlays` so the person can choose how the dates are written; a server's record fails with the same reason.

A recorded play time of exactly 0 cannot be told from an unknown one in `stream_history` (both are `played_ms = 0`); for an imported play both are treated as unknown, which is the honest reading of a source that gave no time.
