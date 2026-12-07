# 0020: Identities across servers

Status: accepted

The migration is `0018_identities.sql` (create-only).

## One person, many accounts, and nothing merged by itself

A person who watches on two servers has two accounts, often with the same name, sometimes not.
Wardarr keeps a **viewer** (a person) and links accounts to it: media-server accounts and Seerr
users. Every account starts as its own viewer. A person joins two viewers, or attaches a Seerr
user, after looking at why Wardarr thinks they belong together. Wardarr never does this on its own,
not even for a very sure match, because a wrong merge hides what one person did behind another
person's name, and that is hard to notice afterwards.

Vocabulary, said on the page in three lines and in the guide: a **viewer** is whoever plays on
a media server, with their accounts on each server joined when they are one person; a **Seerr
user** is a request account that can be attached to a viewer (one that never watched is not
listed); a **login** is who signs in to Wardarr (Settings → Users), and Settings → Users says so
in one line. None of this touches a login or anything on a server. The verb for a Seerr user is
"attach" (German "anhängen"), because "link" and "zuordnen" already mean login to Seerr user in
Settings. German calls a Seerr user "Seerr-Benutzer", as the rest of the app does, and a media
account "Konto".

**One person has one account per server.** Two accounts of the same connection (media server or
Seerr) are two people, because the server told them apart. One predicate
(`sharedServer` in `packages/core/src/people`) is used by the engine, which drops a pair of
**people** when any of their accounts share a server (not only the two accounts that matched), and
by merge and "attach Seerr user", which refuse with 409 `sameServer` when called directly. Undo of
a take-out checks it again before it puts an account back.

## The evidence, and what is left out

Suggestions come from a pure function in `packages/core/src/people`. It compares accounts that
are on different servers and not yet one person, and adds up points per kind of evidence:

| Evidence     | Points | Meant as                                                                                                                |
| ------------ | ------ | ----------------------------------------------------------------------------------------------------------------------- |
| Same email   | 60     | Only an email a server reports; none does today. Two account names that happen to be an address are the name, worth 30. |
| Seerr user   | 55     | The Seerr user lists both names (or one name and an attached account).                                                  |
| Same name    | 30     | Weak. A name alone is never more than "possible".                                                                       |
| Same device  | 25     | Same device id on both servers, by no one else seen recently.                                                           |
| Same address | 15     | Same public address kept in full, on both servers, by no one else.                                                      |

Tiers: strong from 85, likely from 55, possible from 25. The tier is the answer; the number only
orders the list. **Strong needs two independent kinds of evidence.** Evidence that rests on the
same fact counts once, at its highest: a name, an email that is only an account name, and a Seerr
alias of that name. What is left out of the count stays in the list at no weight, with the reason
("rests on the same name as another finding"). No single kind adds up to 85.

Every suggestion shows "Why these two" as a list, with the points each finding adds in the colour
of its part in the bar, and also the evidence that was seen and **given no weight**, with the
reason: the same server, a device or an address used by more than two people (a household, a living
room TV), an address that is a home network, a name that is one letter or generic, a Seerr name that
fits accounts on several servers, an address that is kept only as a fingerprint or shortened.
A suggestion made only of ignored evidence is not offered.

**Addresses depend on the privacy setting.** Wardarr can keep addresses in full, shortened
(`a.b.c.0/24`) or as a keyed fingerprint (`h:…`), or not at all (decision 0017). Only an address
kept in full can be told from a home network, a carrier-grade range or a public one. A fingerprint
or a shortened address gets no weight and is listed with that reason, even when two accounts share
the same one: two households' identical home addresses would otherwise look like one
household. Address evidence therefore works only when addresses are kept in full. Hosting and VPN
ranges are not recognised.

Names are compared after Unicode normalisation, case folding and removal of accents and
separators, so "Zoë" and "zoe" meet. Only the newest 20 000 plays are read for devices and
addresses (`FACT_PLAYS`), so "by no one else" means "by no one else in recent plays": a clue can
be lost when a busy server pushes old plays out of the window, and a false one can appear
when someone else's plays have just left it. Older plays still count for names and links. The
suggestion text says "recently".

Cost: names are normalised once and looked up in maps, so the work follows what matches. With 5000
accounts and 300 Seerr users the engine takes well under 300 ms (it has a timing test).

## A log that can be reversed

Every change (merge, take out, attach a Seerr user, rename, "not the same person") is a row in
`viewer_changes` with what it needs to be undone and the ids of the people it is about. Undo is
offered in the message right after (the keyboard focus moves to it) and in "Last changes". It
checks the world has not moved since (an account merged again, the person renamed, an account on
the same server arrived): then it says so and does nothing, rather than guessing.

"Not the same person" is stored per account pair **and per change** (`viewer_apart`, primary key
`(a, b, change_id)`), so undoing one change does not delete a pair an earlier change recorded. A
pair is only accepted when both accounts exist and belong to two people. Taking an account out
also records "do not suggest it with the people it left again", on by default and said in the
message; a new account of either can still bring them back. The names in the log come from the
server, never from the client. Names a person types are cleaned (no control, bidi or zero-width
characters, one space between words).

A merge keeps the older person's name. History is never rewritten: plays stay with their account
and a person's history is joined at read time, so undoing a merge moves no data. A person always
keeps at least one media account: a Seerr user alone is not a person.

**Forgetting.** An admin can forget a person: the viewer, its accounts, its "apart" pairs and
the log entries naming it are deleted. The log entries include the merges that made the person:
the set of people it was made of is followed through merges that were not undone (B merged into
A, then A into C, forget C: both lines go), and only through merges, never through "not the same
person" lines. This is not undoable, and the dialog says so. It also says what it does **not** do:
plays are not deleted. They stay in the history and belong to an account by its name (that is how
they are joined at read time), so if one of the accounts plays again it comes back as a new
person with all its old plays, devices and latest plays. Plays themselves go only through how
long the history is kept (`PUT /api/streams/settings`, `historyKeepDays`, in the Session capture
guide; there is no settings page for it yet). Nothing on a server changes.

Accounts of a connection that was deleted are dropped at the next read, and so is anyone left
without a media account, and so are the pairs said apart that name those accounts. Log lines
about them stay as history; they can no longer be undone, and Undo says so.

Names enter in one way (`safe`): tabs, newlines and other whitespace become one space first, then
format characters (bidi, zero-width) and fillers that draw nothing (U+3164 and its kin) are
dropped, the result is cut at 80 characters by code point (no surrogate pair is split), and when
nothing readable is left the name is a fixed "Account" with a short number, never the raw string.
This holds for names from a server, from Seerr and from an admin.

**Kept apart.** The pairs said apart are listed on the page ("Kept apart"), each with a button
that lets the two be suggested again. Taking an account out asks whether to keep it from being
suggested with the person it left; the box is ticked by default and the message says what was done.

## Storage and speed

Minimal schema: `viewers`, `viewer_accounts` (unique on kind, server, account; index on viewer),
`viewer_apart`, `viewer_changes` and a one-row `viewer_state`. The migration only creates tables.
It does not touch `stream_history`, and nothing is backfilled in the migration.

Accounts are read from `stream_history` in steps: `viewer_state.synced_play_id` remembers the last
play seen, and each sync reads only newer plays with a user name, grouped by server and account.
A person's plays are then found with the account link and the existing `(user, started_at)` index
on the history, and totals use a `started_at >= cutoff` range. The first sync reads every play
once, grouped by account; after that only newer plays are read, and no read scans the history.
Measured with 200 000 plays and 600 accounts: first request about 200 ms (includes the first
sync), repeated 12 ms, one person 3 ms, suggestions 24 ms.

**Retention.** Viewers and links are a few bytes per account and are kept; they are not pruned with
the play history. Forgetting is an explicit act.

## Where it lives

People is a place of its own in the sidebar, for admins, after Discover and before Library, as
[0014](0014-watching-and-people.md) planned. It exists only when a media server that reports
sessions is connected; without one there is no People. With a server but no plays it says what
will appear instead of an empty table. It is registered in `components/nav/model.tsx` (place,
path, phone ranking: last, so it is the first to move into Menu), in the server's tab list in
`overview/routes.ts` (`needs: 'sessions'`, `role: 'admin'`), in the command palette (with synonyms
in both languages), in the tabs end-to-end spec and in the places table of `docs/DESIGN.md` (eight
places, after Watching). Every route is `access: 'admin'`; addresses and device ids stay on the server and are never
sent to the browser. A device is shown by name, with how many others used it.

## What the page shows

The first screen answers "who watches where": one row per person, one dot per server, dot area for
plays, a line joining the servers of one person; on a phone the numbers sit under the name. The
caption carries the finding. It is a hand-built chart (`DotGrid`), reachable by keyboard (arrows,
Home and End), calm without motion. Each suggestion has a bar that shows its evidence as segments
against the three tier marks (`Confidence`), with the tier shown as a word, the three tier marks named (possible, likely, very likely) and
the bar in the accent colour, no segment lighter than 45 %: confidence is not a status. A person's page shows where and when they watched
(one column per day, week or four weeks: up to 30 narrow cells on a phone, so the 30-day view is
in days, and about 100 on a wide screen; only whole columns are drawn, so the oldest days that do
not fill one are left off and the ticks say where the map starts, with the year past three
months), their devices and their latest 10 plays, whatever the range. It shows only what is recorded today. More than
10 people get a filter box and "show more"; two likely suggestions are shown before "show more". The page says "likely" for the matches
that wait for a decision and on each card, and "weak" for the ones with a single clue.

Focus: after Merge, Attach, "Not the same person" or Take out the focus goes to Undo in the message,
and when that leaves, to the next suggestion; opening a person focuses their name, and "All people"
focuses the row that was opened.

## What this does not do

No avatar upload (a monogram stands in), no sharing or misuse signals (phase 3), no email
evidence until an adapter exposes one, no recognising of hosting or VPN ranges. Taking an account out
needs a real server in the demo; merging, "not the same person", renaming, attaching a Seerr user,
forgetting and undo (except of forgetting) work there, in memory.
