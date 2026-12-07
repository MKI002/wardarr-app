# People

**People** shows who plays on your media servers, on which, and which accounts are probably one
person. It is for admins and appears once a media server (Jellyfin, Emby or Plex) is connected.
Until someone has played something it says so; nothing is invented.

## The words

- **Viewer**: whoever plays on your media servers. Their accounts on each server are joined here
  when they belong to one person. One viewer has one account per server: two accounts on the same
  server are two viewers, because that server already tells them apart.
- **Seerr user**: a request account. You can attach it to a viewer. One who never watched anything
  is not listed.
- **Login**: who signs in to Wardarr, under Settings → Users. Nothing here changes a login or
  anything on a server.

## The first page

One row per person, one dot per server. A bigger dot means more plays in the range you picked
(7, 30, 90 or 365 days); a line joins the servers of one person. Two people with the same name show
their server under the name. Use the arrow keys to move between people and servers, Home and End to
jump, Enter to open a person. With more than ten people there is a filter box and "show more".

Every account on a server is its own person at first. Wardarr does not guess who is who until you
decide.

## Suggestions: "These may be the same person"

Suggestions need two media servers, or a Seerr that knows the same person under both names. Wardarr
compares accounts on different servers and offers a match when it finds evidence:

- the same **email**, but only one a server reports (none of the supported servers does today, so
  this rarely fires). Two account names that happen to be an address count as the name.
- a **Seerr user** that lists both names
- the **same device** (one both servers saw), used recently by no one else; this needs the device
  to report the same id to both servers, which a phone usually does and a browser does not
- the **same public address**, used by no one else, when addresses are kept in full
- the **same name**, which alone is only ever "possible"

Each suggestion shows how sure it is as a bar with three marks: possible (25 points), likely (55)
and very likely (85). "Very likely" needs two different kinds of evidence. Every finding is listed
in **Why these two** with the points it adds, in the colour of its part of the bar. A second finding
of one kind is marked "counted once". Findings that were left out are listed too, with the reason,
for example "this address is a home network or was used by several people, so it proves nothing".
Likely matches come first, two at a time; weak ones (one clue: a name, a device or an address) are
under a fold.

"By no one else" means no one else in the most recent plays (the newest 20 000), not all history.
That window can lose a clue when a busy server pushes old plays out of it, and can create a false
one when someone else's plays have just left it.

### Addresses and privacy

Addresses count only when Wardarr keeps them in full (Settings → Privacy). If they are kept
shortened or as a fingerprint, they are shown in the list without weight: Wardarr could not tell a
home network from a person. Hosting and VPN ranges are not recognised.

## Merge, attach, not the same person

Choose **Merge**, **Attach Seerr user** or **Not the same person**. Nothing happens until you do.
Two accounts on one server cannot be merged. "Not the same person" is remembered for those two
accounts; a new account of either can still bring them back. **Kept apart** lists these pairs; each
has a button that lets the two be suggested again.

## Undo

After every change a message offers **Undo**; the keyboard focus moves to it (Escape closes the
message), and when it goes the focus moves on to the next suggestion. **Last changes** lists the
recent ones, each with Undo. If something moved since (you merged the person again, renamed them),
Wardarr says so and leaves things as they are.

## A person

Open a person to see their accounts, a chart of where and when they watched (one column per day,
week or four weeks, depending on the range and the screen; only whole columns are drawn, and the
dates under it say where it starts), their devices (a device others used too is marked, because it
may belong to the household) and their last 10 plays, whatever the range.

- **Take out** makes an account a person of its own again. The box "Do not suggest it with this
  person again" is ticked by default; untick it to allow the match to be suggested again. A new
  account of either can still bring them back. A person keeps one media account at least.
- **Rename** changes the name Wardarr shows; the old name is kept in the change log.
- **Forget** deletes the person, their accounts here, the "not the same person" marks and the log
  entries about them, including the merges that made them. It cannot be undone, and it **does not
  delete any plays**: they stay in the history and belong to an account by its name, so if one of
  the accounts plays again it appears as a new person with its whole old history, devices and
  latest plays. To delete plays, lower how long the history is kept (see the
  [Session capture](session-capture.md) guide; there is no settings page for it yet). Nothing
  changes on a server.

## Good to know

- Plays are never rewritten. A merge only changes who an account belongs to; the plays stay on
  their account and are joined when you look.
- Addresses and device ids stay on the server and are shown to no one.
- People you merge, attach or rename are kept; they do not expire with the play history. Accounts
  of a connection you delete are dropped, with the pairs kept apart that name them; their lines in
  Last changes stay but can no longer be undone.
