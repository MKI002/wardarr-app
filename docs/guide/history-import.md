# History import

Wardarr only knows the plays it watched itself. **Watching → History** shows how far its record
reaches and brings in older plays from three kinds of source:

- **The media server's own record.** Plex keeps one; Jellyfin and Emby keep one when their play
  reporting add-on is installed. Wardarr reads it page by page.
- **A CSV or JSON Lines file**, up to 256 MB. Its columns can have any names: Wardarr matches the usual
  ones and lets you pick the rest.
- **A SQLite database file**, up to 256 MB. Wardarr lists the tables, you pick the one that holds the
  plays and map its columns the same way.

Only admins see the page, and only with a media server connected. Nothing is written to your
history until you press **Import** in the preview.

## What you see

1. **The answer.** How many plays are on record, since when, and how many of them were imported. The
   chart counts plays per month, the ones Wardarr watched in colour and the imported ones hatched, so
   the month where the record turns from imported to watched is visible.
2. **How the file is read** (for a file): the columns Wardarr found, which one it took for each field,
   how dates are written, the time zone, the unit of play times, and the **first rows as written next to
   how they were read**. Change anything and press **Update the preview**: the counts below follow, and
   **Import** is off until you do, so nothing is imported with a setting you did not look at.
3. **The preview**: how many plays will be added, the period, how many are already in Wardarr, a chart by
   month (new against already there) with a sentence that says what it shows, every name in the source and
   the account it goes to, and what the plays do not say.
4. **The progress**, in plays, which you can pause and resume. A restart of Wardarr pauses a running import; it
   is never started again without you. A paused import that has added plays also offers **Finish here**: what
   is in stays, the rest of the source is not imported, and the import is done (it can still be rolled back).
5. **The result**, with a **Roll back** that takes out exactly what this import added.

## Bringing in a file from another source

You do not need to convert anything first. Upload the file, then check the page **How to read this file**:

1. **Columns.** Names are matched without regard to case, spaces, hyphens, underscores and accents, and the
   common other words are known (`time`, `date`, `watched`, `account`, `name`, `duration`, `client` and so
   on). A column Wardarr could not place is listed; pick which field it holds, or "Not in the file". If a
   needed field (`started_at`, `user`, `title`) has no column, the import waits for you at this step and shows
   the names it found. Your choice is remembered for the next import of the same server.
2. **Dates.** _Standard_ reads `2024-03-05 20:11`, ISO 8601 and counts of seconds or milliseconds since 1970.
   A date like `05/03/2024` is ambiguous, so it is not guessed: choose **Day first** (5 March) or **Month
   first** (3 May). The times that could not be read are quoted back to you.
3. **Time zone.** A time written without a zone is read in the zone you pick (UTC if you leave it). A time with
   a zone (`+01:00`, `Z`) keeps it. Check the first rows: if every time is one or two hours off, this is the
   setting to change.
4. **Unit.** Play time and length are read as seconds; choose minutes or milliseconds if the file uses them.
5. **Names.** Every name is mapped to an account (below). If none of them matches an account on the server you
   chose, the page says so; pick the accounts you meant.

### Common export shapes

Described by what the columns hold; the names are only examples of what such files often use.

| What the file looks like                                         | started_at                      | user                  | title                        | Other columns that matter                                             | Choose                                |
| ---------------------------------------------------------------- | ------------------------------- | --------------------- | ---------------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| One row per play, ISO times, one title column (`name`, `title`)  | `date`, `time`, `when`          | `user`, `account`     | `name`, `title`              | `duration` in seconds                                                 | Nothing: it is matched                |
| One row per play, a full title like `Show - S01E02 - Episode`    | `date`, `watched_at`            | `username`            | `full_title`                 | none: the title is not split, so a show is listed under its full text | Title column as is                    |
| Separate show, season and episode columns                        | `date`                          | `user`                | `title` (the episode's name) | `show`/`series`, `season`, `episode`                                  | Check the three columns are mapped    |
| Day-first or month-first dates with slashes                      | `05/03/2024 20:11`              | any                   | any                          | none                                                                  | **Day first** or **Month first**      |
| Times as numbers                                                 | `1709669460` or `1709669460000` | any                   | any                          | none                                                                  | Seconds or milliseconds since 1970    |
| Times in local time, no zone                                     | `2024-03-05 20:11`              | any                   | any                          | none                                                                  | **Time zone** of the file             |
| Play time in minutes or milliseconds                             | any                             | any                   | any                          | `played` or `watch_time` as `95` or `5700000`                         | **Unit**                              |
| A database with one table of plays, a row per play               | a time column                   | a user column         | a title column               | any                                                                   | Pick the table, then the columns      |
| A database with the plays in one table and the titles in another | not in the plays table          | a user id, not a name | in the other table           | needs a join Wardarr does not do                                      | Export the joined result to CSV first |

A file can have a column Wardarr has no field for: it is ignored. A field the file does not have is simply
empty (unknown), never filled in.

### Examples

A CSV with other names and day-first dates:

```csv
Watched at;Account;Name;Length;Client
05/03/2024 20:11;mira;Nosferatu;94;Living room TV
09/03/2024 21:00;jonas;The Long Watch;48;Phone
```

Choose **Day first** and the unit **minutes** (the length is 94 minutes, not seconds), and map nothing else: `Watched at`, `Account`, `Name`
and `Client` are matched, and `Length` is read as the length of the title.

JSON Lines with its own key names:

```json
{ "viewedAt": 1709669460, "viewer": "mira", "item": "Nosferatu", "kind": "movie" }
```

Pick `viewedAt` for the start time, `viewer` for the user and `item` for the title, and **Seconds since 1970**.

A database file: choose the table (for example `plays`, with its row count and its columns shown) and map the
columns as above. The file is opened read-only and is never changed.

## Who the names are

Every name in the source goes to an account on the server you chose:

1. the account you pick in the list (a pick from an earlier import of the same server is remembered and
   marked as such),
2. else the account with exactly that name,
3. else the one account that differs only in upper and lower case,
4. else a **new account** of that name (also when two accounts match in case only: Wardarr does not
   choose between them).

Two names in the file that differ only in capital letters are pointed out as a pair. A new account becomes
a new person in [People](people.md). Wardarr does not merge it with anyone; if it is someone you know, join
them there. Changing an account in the list is applied together with **Update the preview**, which reads the
source again so the counts follow.

## Duplicates

A play is skipped when the same account on the same server already has a play of the same title (and
episode) that started within 5 minutes of it. That is how a play that Wardarr watched and that the
server also recorded is counted once, and why running the same import twice adds nothing. Two rows of one
file only count as one play when they start at the same moment, and the preview counts those the same way
the import does. A file that gives only a date, without a time, therefore merges the plays of one title on
one day into one play.

**How to check it works for your source.** Open the preview of an import that overlaps the time Wardarr has been
watching. "Already in Wardarr" should be about as many plays as you know happened since then. If that number is
zero or close to it and you know plays overlap, the times in the file are probably in another zone, or mark the
end of a play: set the time zone, and compare the first rows against a play you remember.

## What an imported play does not know

A play brought in has who, what and when, plus what the source gives (how long it ran, the device, how it
was delivered). It has **no bit rate, no player address and no place**, and usually no codecs. These
are not zero, they are unknown, and every page treats them that way:

- Library says how many imported plays are left out of the converted share ("of those that say"), and how many
  have no play time and add nothing to the hours.
- Delivery never estimates the data an imported play moved, and says how many plays that leaves out.
- Origins counts imported plays as plays with no address, and says how many plays of a place have no play time.
- Devices leaves imported plays out of every per-device figure; they are counted as plays without a device.
- A person's page leaves the duration out of an imported play that does not have one.

### How long imported plays are kept

The setting for how long plays are kept (a year unless you changed it) does **not** remove imported plays: a
year-old import would otherwise disappear on the next nightly clean-up. The page says so wherever that setting is
shown. To age them out, use **Remove imported plays older than ... days** at the bottom of **History**. It
shows how many that would remove, asks you to confirm, and removes them from every import. Plays Wardarr
watched itself are never touched by it. Rolling an import back removes all of it at once.

## Reading the server's own record

The time the server records is taken as a UTC time and as the **start** of the play. That is an assumption:
some servers record the end of a play, or their local time. The preview says so under the chart. If plays that
Wardarr watched itself show up as new, or "already in Wardarr" is far below what you expect, that is the likely
reason, and the file route with a **Time zone** is the way around it.

## The import format

CSV (comma, semicolon or tab, quotes, Windows or Unix line ends, an optional byte order mark) or
**JSON Lines** (one JSON object per line). Wardarr decides from the first character of the file: `{`
means JSON Lines. A JSON array (`[`) is refused: write one object per line instead. The first CSV row
names the columns.

| Field                          | Needed | What it holds                                                                                                                 |
| ------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `started_at`                   | yes    | When the play started. ISO 8601 (`2024-03-02T20:15:00Z`, `2024-03-02 20:15`) or seconds or milliseconds since 1970.           |
| `user`                         | yes    | The account name on the media server.                                                                                         |
| `title`                        | yes    | The film, the episode or the track. For an episode, the episode's own name.                                                   |
| `type`                         | no     | `movie`, `episode` or `track`. Without it, a row with `show` and a season or episode number is an episode.                    |
| `show`                         | no     | The series, for an episode. Wardarr records the series as the title and `S01E02 · Episode name` as the subtitle.              |
| `season`, `episode`            | no     | Whole numbers.                                                                                                                |
| `year`                         | no     | The release year.                                                                                                             |
| `played_seconds`               | no     | How long it ran. Leave it empty when you do not know: the play then has no play time, which is not 0.                         |
| `duration_seconds`             | no     | The length of the title.                                                                                                      |
| `device`                       | no     | The device name, shown as the client.                                                                                         |
| `app`                          | no     | The player app, used as the client when there is no device.                                                                   |
| `library`                      | no     | The library the title is in.                                                                                                  |
| `item_id`                      | no     | The media server's id of the item. Only with it is the play linked to the item (taken only from a column named exactly that). |
| `delivery`                     | no     | `directPlay`, `directStream` or `converted`. Anything else is left unknown.                                                   |
| `imdb`, `tmdb`, `tvdb`, `mbid` | no     | Ids that match titles across servers.                                                                                         |

A small file:

```csv
started_at,user,title,type,show,season,episode,played_seconds,duration_seconds,device,delivery
2024-03-02T20:15:00Z,mira,Nosferatu,movie,,,,5640,5640,Living room TV,directPlay
2024-03-09 21:00,jonas,The Long Watch,episode,Lanternfall,1,3,,2880,Phone,
```

### Rules worth knowing

- **A value that cannot be read** in an optional column is left empty, not guessed, and the preview
  names the column and how many rows.
- **Rows that are left out**, with the reason: no readable time, a time in the future (more than a day
  ahead), a time before 1990, no user, no title, a line longer than 64 KB, or a line that is not a JSON
  object. The preview counts them and shows the first few line numbers, and warns when most rows were left
  out.
- **A play longer than 48 hours** keeps its start and loses its length: it was a player left running.
- Fields are cut at 2,000 characters and a row at 64 columns. A file may name at most 2,000 different
  users and 5 million plays.

### Database files

The file must be a SQLite database. Wardarr opens it **read-only**, in a separate thread that is stopped if it
takes too long, loads nothing from it and never runs anything it contains: only real tables are offered (not
views or virtual tables), and a table is read in small pages. A table without row numbers is listed as
unreadable. Tables are listed up to 200 per file and columns up to 64 per table; a value over 400 characters
is cut. A database that holds the plays over several tables needs to be joined and exported to CSV first.

## If your export does not fit

Some exports cannot be read as they are. Wardarr says which case it is; each has a way out that needs no
special tool.

**The plays are split over several tables.** A database often keeps _what was played_ in one table and _the
titles_ or _the users_ in others, joined by numbers. Wardarr reads one table. When the table you chose has no
column for a title, a user or a time, and another table of the file has one, the page says so. Join the
tables first and export the result as CSV. With the SQLite command line:

```sh
sqlite3 -header -csv export.db "select p.watched_at as started_at, u.name as user, t.title as title
  from plays p join users u on u.id = p.user_id join titles t on t.id = p.title_id" > plays.csv
```

The names after `as` are the ones Wardarr finds by itself; use your own table and column names.

**One JSON document with lists inside** (for example `{ "plays": [ ... ] }`). Wardarr reads one JSON object
per line, not a document. Take the list out and write one object per line. With `jq`:

```sh
jq -c '.plays[]' export.json > plays.jsonl
```

**A JSON array** (`[ { ... }, { ... } ]`). The same: one object per line.

```sh
jq -c '.[]' export.json > plays.jsonl
```

Without `jq`, any spreadsheet can open a JSON list as a table and save it as CSV.

**A file that is not text.** A compressed or binary file with the ending `.csv` is refused with "does not look
like a text file". Unpack it first, or export it again as text.

**No row could be used.** Most often the dates are written day first or month first, or in a unit Wardarr does
not take as standard. The page quotes the times it could not read; choose how they are written under **How to
read this file** and update the preview.

## Taking an import back

**Roll back** on an import takes out every play it added, and the accounts and people it introduced that
have no other play. Plays Wardarr watched itself stay. You confirm first, and the log records who asked. If
the roll-back is interrupted (Wardarr restarted, the disk failed), the import shows as failed with **Roll
back** again: it continues and leaves what is already gone alone. A rolled-back import can be removed from
the list. A rolled-back import of a server's own record has **Import again**; a file has to be uploaded again,
because Wardarr does not keep the file once the import is over.

## Limits

- One import runs at a time.
- Importing a media server's own record needs that server to keep one. Jellyfin and Emby need their
  play reporting add-on; without it Wardarr says so and the file is the way.
- Uploads wait in Wardarr's data folder until they are imported, removed or untouched for 14 days; all of them
  together are capped at 2 GB, and **Remove failed imports** on the list clears the ones that failed.
- Cost: about 4,000 plays per second are written, so 100,000 plays take about half a minute. Memory use
  does not grow with the file.

See [decision 0030](../decisions/0030-history-import.md) for why it works this way, and
[Watching](watching.md) for the rest of the place.
