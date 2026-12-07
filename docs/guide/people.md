# People

**People** shows who watches, on which media servers, and which accounts are probably one person.
It is for admins and appears once a media server (Jellyfin, Emby or Plex) is connected. Until
someone has played something it says so; nothing is invented.

## The first page

One row per person, one dot per server. A bigger dot means more plays in the range you picked
(7, 30, 90 or 365 days); a line joins the servers of one person. Use the arrow keys to move
between people and servers, Enter to open a person.

Every account on a server is its own person at first. Wardarr does not guess who is who until you
decide.

## Suggestions: "These may be the same person"

Wardarr compares accounts on different servers and offers a match when it finds evidence:

- the same **email**, where a server shows one
- a **Seerr user** that lists both names
- the **same player** (a device both servers saw), used by no one else
- the **same address**, used by no one else
- the **same name**, which alone is only ever "possible"

Each suggestion has a tier (very likely, likely, possible), a small bar of what it is made of, and
**Why these two**: the evidence in words. Findings that were ignored are listed too, with the
reason, for example "this address is a home network or was used by several people, so it proves
nothing". Weak matches are kept under a fold.

Choose **Merge**, **Link** (for a Seerr user) or **Not the same person**. Nothing happens until
you do.

## Undo

After every change a message offers **Undo**, and **Last changes** lists the recent ones, each
with Undo. If something moved since (you merged the person again, or renamed them), Wardarr says
so and leaves things as they are. "Not the same person" is remembered, so the pair is not
suggested again unless you undo it.

## A person

Open a person to see their accounts (each with **Take out**, which makes it a person of its own
again), a chart of where and when they watched, their players (a player others used too is marked,
because it may belong to the household) and their latest plays. **Rename** changes the name Wardarr
shows; the older name is kept in the change log.

## Good to know

- Plays are never rewritten. A merge only changes who an account belongs to; the plays stay on
  their account and are joined when you look.
- Addresses and device ids stay on the server and are shown to no one.
- People you merge, link or rename are kept; they do not expire with the play history.
- Only the newest 20 000 plays are used to find shared players and addresses.
