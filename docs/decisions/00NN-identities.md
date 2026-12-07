# 00NN: Identities across servers

Status: accepted

The migration is `0015_identities.sql`; the lead renumbers it on merge, and this file takes its
number then.

## One person, many accounts, and nothing merged by itself

A person who watches on two servers has two accounts, often with the same name, sometimes not.
Wardarr keeps a **viewer** (a person) and links accounts to it: media-server accounts and Seerr
users. Every account starts as its own viewer. A person joins two viewers, or links a Seerr user,
after looking at why Wardarr thinks they belong together. Wardarr never does this on its own,
not even for a very sure match, because a wrong merge hides what one person did behind another
person's name, and that is hard to notice afterwards.

## The evidence, and what is left out

Suggestions come from a pure function in `packages/core/src/people`. It compares accounts that
are on different servers and not yet one person, and adds up points per kind of evidence:

| Evidence     | Points | Meant as                                                        |
| ------------ | ------ | --------------------------------------------------------------- |
| Same email   | 60     | Strong. Only where a server exposes one; no adapter does today. |
| Seerr user   | 55     | The Seerr user lists both names (or one name and a linked one). |
| Same name    | 30     | Weak. A name alone is never more than "possible".               |
| Same player  | 25     | Same device id on both servers, by no one else.                 |
| Same address | 15     | Same public address on both servers, by no one else.            |

Tiers: strong from 85, likely from 55, possible from 25. The tier is the answer; the number only
orders the list. Every suggestion shows "Why these two" as a list, and also the evidence that was
seen and **given no weight**, with the reason: the same server (two names on one server are two
people on purpose), a player or an address used by more than two people (a household, a living
room TV), an address that is a home network, a name that is one letter, a generic name such as
"admin" or "user", or a Seerr name that fits accounts on several servers. A suggestion made only of
ignored evidence is not offered. This is the part a name-matching merge does not have: it can say
why it did not trust something, and a person can see that it did not.

Names are compared after Unicode normalisation, case folding and removal of accents and
separators, so "Zoë" and "zoe" meet, and "Jo" and "Jon" do not. Only the newest 20 000 plays are
read for devices and addresses (`FACT_PLAYS`); older plays still count for names and links. A
household that grows past that window loses clues, not accounts.

## A log that can be reversed

Every change (merge, take an account out, link a Seerr user, rename, "not the same person") is a
row in `viewer_changes` with what it needs to be undone. Undo is offered in the toast right after
and in "Last changes". It checks the world has not moved since (the account was merged again, the
person was renamed): then it says so and does nothing, rather than guessing. "Not the same person"
is remembered per account pair in `viewer_apart` and keeps that pair from being suggested again,
until it is undone.

A merge keeps the older person's name. History is never rewritten: plays stay with their
account, and a person's history is joined at read time (see below), so undoing a merge needs no
data move.

## Storage and speed

Minimal schema: `viewers`, `viewer_accounts` (unique on kind, server, account; index on viewer),
`viewer_apart`, `viewer_changes` and a one-row `viewer_state`. The migration only creates tables.
It does not touch `stream_history`, and nothing is backfilled in the migration.

Accounts are read from `stream_history` in steps: `viewer_state.synced_play_id` remembers the last
play seen, and each sync reads only newer plays, grouped by server and account. A person's plays
are then found with the account link and the existing `(user, started_at)` index on the history,
and totals use a `started_at >= cutoff` range. Nothing scans the whole history. Measured with
200 000 plays and 600 accounts: first request 201 ms (includes the first sync), repeated 12 ms,
one person 3 ms, suggestions 24 ms.

**Retention.** Viewers and links are a few bytes per account and are kept; they are not pruned
with the play history. Forgetting a person is not in this change.

## Where it lives

People is a place of its own in the sidebar, for admins, after Discover and before Library, as
[0014](0014-watching-and-people.md) planned. It exists only when a media server that reports
sessions is connected; without one there is no People. With a server but no plays it says what
will appear instead of an empty table. It is registered in `components/nav/model.tsx` (place,
path, phone ranking: last, so it is the first to move into Menu), in the server's tab list in
`overview/routes.ts` (`needs: 'sessions'`, `role: 'admin'`), in the command palette (with synonyms
in both languages) and in the tabs end-to-end spec. Every route is `access: 'admin'`; addresses
and device ids stay on the server and are never sent to the browser. A player is shown by name,
with how many others used it.

## What the page shows

The first screen answers "who watches where": one row per person, one dot per server, dot area
for plays, a line joining the servers of one person. The caption carries the finding ("1 of 8
watched on more than one server. 3 matches are waiting"). It is a hand-built chart (`DotGrid`),
reachable by keyboard (arrows move between people and servers), calm without motion. Each
suggestion has a small bar that shows its evidence as segments against the three tier marks
(`Confidence`). A person's page shows where and when they watched (a day-by-server lane chart),
their players and their latest plays. It shows only what is recorded today.

## What this does not do

No avatar upload (a monogram stands in), no sharing or misuse signals (phase 3 of the plan), no
forgetting a person, and no email evidence until an adapter exposes one. Taking an account out
needs a real server in the demo; merging, "not the same person", renaming, linking a Seerr user
and undo all work there, in memory.
