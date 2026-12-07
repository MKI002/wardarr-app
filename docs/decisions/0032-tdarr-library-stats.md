# 0032: Tdarr library statistics

Status: accepted

Numbering: no migration (the next free one is left to other work). This record is 0032; 0028 and 0030
are held by work in flight. It extends [0013](0013-calendar-and-tdarr-move.md): the Transcoding page
keeps its place under Quality and stays read-only.

## The question, and where it lives

"What is in my libraries, and what is left to convert?" is asked of a library, so the answer is a card
on the Tdarr tab, **Libraries**, that shows one library at a time. Tdarr already sends the answer: the
per-library statistics (its "pies") come back in the same `stats/get-pies` response Wardarr reads for
the space saved. They split a library's files by transcode status, health check status, video codec,
container, resolution and audio codec. Admin only, like the tab.

## What Wardarr reads

Nothing new on the wire. The libraries are read when the tab is opened, at most every five minutes, one
request per library, as before; the same answer now also gives the statistics. The number of libraries
read is bounded (40), the slices kept per statistic are bounded (11 named and one "other"), and so are
the statistics and slices looked at in one answer. Nothing is stored: no table, no migration. The daily
snapshot of totals stays as it was.

## The obvious implementation, and mine

The obvious implementation is to take the shape the Tdarr web UI draws, read `pies[3]` as the codecs and
`pies[4]` as the containers, show a pie chart per statistic and a total of "files that could be
converted". It is short, and it fails in five ways:

- **Tdarr does not document the shape, and it changed between versions** (the old statistics document
  held nested arrays, the new answer is built on demand). A position or a key that is right today is a
  wrong chart after an update, and a wrong chart looks as sure as a right one.
- **A missing statistic becomes a zero.** An empty library, an answer without pies and a failed read all
  read as "0 H.264", and "0 files wait" is a verdict nobody gave.
- **A pie says little.** The design guide forbids pies for counts, and a codec pie does not say what to do:
  the finding ("most is H.264, 38% is already HEVC") does.
- **A "could save" figure invented from nothing.** Tdarr reports counts per statistic and the space saved
  so far, not the size of the files that wait. A figure drawn from a guess about file sizes would be read
  as a fact.
- **Eight charts per library** make a page six screens long.

Mine:

- **The real shape first, tolerant reading as a fallback.** Inside `pieStats`, Tdarr 2.2x and 2.7x
  return nested objects: `status` (`transcode`, `healthcheck`), `video` (`codecs`, `containers`,
  `resolutions`) and `audio`, each holding lists of `{ name, value }` (shape observed from public sample
  data; not checked against a live server, and the spelling of the `healthcheck` key is unverified, so keys
  are matched without regard to case and a list under a name Wardarr does not know is named in the
  details; nothing is known about what Tdarr 3 sends). That is read
  first. Other layouts (titled pies, a list of pies) are a fallback for versions that may differ: a
  statistic is found by its title or, with none, by what its parts are called (`h264`, `mkv`, `1080p`,
  `Not required`), and has tests, but no Tdarr was seen to send them. An empty list is a statistic that
  is not there (a video library has no audio codecs), not an error. A list whose parts cannot be read,
  that holds only zeros, that appears twice or that Wardarr does not know is **skipped and counted**; the
  details say "Tdarr sent N more statistics that Wardarr does not show". If nothing can be read, the
  library has no statistics and says why: the version is older than 2.24.01, Tdarr sent nothing readable
  (the card names the fields of the answer, names only, so a report is actionable), or the read failed.
- **Statuses by their meaning.** Queued is waiting; Hold and Pending are said apart; Cancelled is a
  choice and never a failure; any status that says error or fail counts as failed. Both status bars use
  one wording (Succeeded, Not required, Waiting, On hold, Failed). The card counts Tdarr's per-library
  statistics, not its error list, and says so.
- **Unknown stays unknown, per statistic.** Each of the six statistics is a list or `null`. "Waiting" is
  known only when the status statistic came; the page says nothing about a number it does not have, and
  names an absent statistic as "not reported by Tdarr". A share of HEVC or AV1 is "at least" when smaller
  codecs were folded together.
- **A finding, then the evidence.** The first line is a sentence (the largest codec and the share that
  is already HEVC or AV1), the bar under it only shows it, and its numbers are in the legend. The status
  mixes, containers, resolutions and audio codecs are behind one button, so the page stays at about two
  screens. One library at a time, picked with tabs that the arrow keys move.
- **A saving that says it is rough.** The space saved per job so far (Tdarr's saved space of the
  library divided by its jobs) times the files that wait, only with at least 10 finished jobs and
  files waiting, in one calm sentence (Tdarr's sizes are read as 1024-based, like every size in Wardarr): "Past conversions here saved about 8.6 GB each; the 5 waiting
  files could save around 43 GB at that rate. Files Tdarr finds need no conversion save nothing." Tdarr's tally is
  lifetime and sticky (deleted files stay in it), which is why it is "around". Wardarr does not show a
  total of "possible savings" across libraries, because files differ and the sum would only be more
  confident than each part.
- **No new chart.** `SegmentBar` is the house chart for how a whole splits: accent steps for the parts,
  neutral for the folded rest, the status colour only for failures, the same animation rules, and the
  numbers in its legend.

## Connected elsewhere, or not

A library's codec and resolution mix next to the **Catalog** quality information was considered and
left out. The Catalog counts titles per media-server library and per quality a title holds, and Tdarr
counts files per Tdarr library folder. The two share no key; joining them by folder would be a guess
that is wrong whenever a media server library spans two folders or Tdarr watches a part of one, and
two numbers for "how much is HEVC" that disagree would be worse than one. The folders already join on
the stack map, which is where that belongs.

## What it costs, and what it does not do

- Parsing is bounded work on an answer the server already fetches; memory holds at most a dozen slices
  for six statistics per library, in the five-minute cache.
- No history of the mix. A trend of "share of HEVC over months" would need a daily row per library and
  a roll-up after a year; it is not asked for, so no table is added. If it is, it is a daily row per
  library with the share, kept 400 days like the totals.
- It never acts: nothing here starts, queues or cancels a job in Tdarr.
