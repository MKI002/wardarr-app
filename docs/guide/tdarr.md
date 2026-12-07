# Tdarr

The **Tdarr** tab shows what your Tdarr servers do: the space they saved so
far, every node with its workers and the job each one runs, the queue, the
transcodes and health checks per day and the files that failed. Wardarr only
reads from Tdarr. It never starts, cancels or requeues a job; the links open
Tdarr for that.

Several Tdarr servers can be connected; the tab then has one view per server.

## Connecting

Add Tdarr under **Settings → Services** with the address of its web UI, for
example `http://tdarr:8265`. Wardarr supports Tdarr 2 and Tdarr 3.

Tdarr 3 switches authentication on for new installs, so it usually needs an API
key; an install upgraded from Tdarr 2 keeps its setting. Tdarr 2 needs a key
only when authentication is on. Create one under **Tools → API Keys** in Tdarr.

## What Wardarr reads

| Shown                        | Read from                                                   |
| ---------------------------- | ----------------------------------------------------------- |
| Version                      | `GET /api/v2/status`                                        |
| Nodes, workers, CPU, memory  | `GET /api/v2/get-nodes`, with every poll                    |
| Totals, queue, failures      | the statistics document (`/api/v2/cruddb`), with every poll |
| Space saved per library      | `POST /api/v2/stats/get-pies` (Tdarr 2.24.01 and later)     |
| What each library holds      | the same `get-pies` answer: its statistics per library      |
| Failed files                 | Tdarr's error tables (`/api/v2/client/status-tables`)       |
| Library folders, for the map | the library settings (`/api/v2/cruddb`)                     |

Libraries and failed files are read when you open the tab, at most every five
minutes (**Check again** reads them at once). Before 2.24.01, Tdarr keeps the
numbers per library in its statistics document, and Wardarr reads them from
there. Tdarr 3 is a rewrite of the server that keeps the same API. Versions
other than 2.x and 3.x run in compatibility mode, which the issue center
mentions once.

## Libraries

The **Libraries** card on the tab says what is in each library, one library at a
time (pick it above the text; the arrow keys move between them). It uses the
statistics Tdarr keeps per library, which come with the numbers Wardarr already
reads: no extra request, and the same reading every five minutes.

- **A finding first.** "Most of Films is H.264 (54%); 38% is already HEVC or
  AV1." With the bar of video codecs under it, and its numbers in the legend.
- **What waits and what failed**, from the library's statuses: "5 files are
  waiting to be transcoded. 2 more are on hold or pending. 1 transcode failed.
  1 file failed its health check." Tdarr's "Queued" is waiting; "Hold" and
  "Pending" are said apart; "Cancelled" is a choice and never counts as failed.
  Any status whose name says error or fail counts as failed, and one that says
  cancel as cancelled, whatever the exact wording. These are Tdarr's counts per
  library, not its error list: the failed files list further down and the number
  in the headline come from the error tables, so the numbers can differ.
  When Tdarr sent neither status list, the card says the counts are not reported
  rather than reading as "nothing waits".
- **A rough saving**, only when files are waiting and the library has at least
  10 finished conversions: "Past conversions here saved about 8.6 GB each; the 5
  waiting files could save around 43 GB at that rate. Files Tdarr finds need no
  conversion save nothing." It multiplies Tdarr's lifetime tally of space saved
  by its count of jobs, a tally that keeps files you have since deleted. Tdarr
  reports no file sizes per library, so Wardarr cannot know what a waiting file
  would save. Sizes are shown as Tdarr's gigabytes, read as 1024-based like
  every size in Wardarr.
- **Show details** opens the transcode and health check statuses, the
  containers, the resolutions and the audio codecs; it stays open when you pick
  another library, so two can be compared. More than six parts fold into
  "Other". Tdarr's "Error" reads "Failed" here.

Wardarr never draws what Tdarr did not send. A statistic that is missing is
named as "not reported by Tdarr", and an empty list (a video library has no
audio codecs) counts as missing, not as zero. A library with none says why: the
Tdarr version is older than 2.24.01, Tdarr sent nothing Wardarr can read (the
card then names the fields of the answer, names only), or the read failed
(**Check again** tries once more). A share of HEVC or AV1 is called "at least"
when Wardarr folded smaller codecs together and cannot see inside them.

Tdarr does not document these statistics. Wardarr reads the shape Tdarr 2.2x and
2.7x return, observed from public sample data: inside `pieStats`, a `status`
object (`transcode`, `healthcheck`), a `video` object (`codecs`, `containers`,
`resolutions`) and an `audio` object, each holding lists of `{ name, value }`.
The spelling of the health check key is not verified against a live server:
two public integrations write it lowercase (`healthcheck`) while some public
sample data writes camelCase (`healthCheck`), and Wardarr accepts both by
matching keys without regard to case. Lists with data under names
Wardarr does not know are named in the details ("Tdarr also sent lists Wardarr
does not show: ..."), so a different spelling shows up instead of passing as
"not reported". The shape has not been checked against a live server, and nobody has seen what Tdarr 3
sends: Tdarr 3 keeps the API, so the same reading is tried, with other layouts
(titled pies, a list of pies, found by title or by what the parts are called:
"h264", "Queued", "Not required") as a fallback. What Wardarr does not know is
skipped and counted: the details say "Tdarr sent 1 more statistic that Wardarr
does not show." If a library shows no statistics on a version that should have
them, open an issue with the field names the card shows, or with the answer of
`POST /api/v2/stats/get-pies` for that library (remove file names first).

Tdarr only keeps running totals. Wardarr stores them once per day, so the
history of jobs per day and the space saved trend fill up while Wardarr runs.

## Issues

| Issue             | When                                                                        |
| ----------------- | --------------------------------------------------------------------------- |
| Node offline      | a node Wardarr saw in the last 7 days is no longer connected (after 2 min)  |
| No node connected | the server has no node at all, so nothing gets done                         |
| Files failed      | Tdarr's error tables hold files; critical with 10 or more new ones in a day |
| Jobs seem stuck   | a job's progress has not moved for 30 minutes                               |

Wardarr knows a node by its name. Tdarr gives a node a new session id each
time it starts, so a restarted node with the same name counts as the same node
and is not reported as offline. Give each node its own name in Tdarr.

A node you removed on purpose is forgotten after 7 days, and its issue
resolves; mute it in the meantime if you like.
