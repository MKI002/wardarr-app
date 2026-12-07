# Watching: Delivery

**Watching → Delivery** answers one question: _could my upload carry more streams, and when was it
nearly full?_ It also shows how much data each person moved, and holds **Pause while streaming**, the
way to keep downloads from competing with a stream. Only admins see it, and only with a media server
(Jellyfin, Plex or Emby) connected. Its three views are **Bandwidth**, **Data moved** and
**Pause while streaming**.

## Bandwidth

At the top is the answer, in a sentence and one number: how many more streams like yours would have
fit at the busiest time, when that was, and how much of the upload it used. Under it, whether the
upload was ever nearly full (85 % or more) and when it last was. Choose 7, 30, 90 or 365 days; with
several media servers you can look at one.

### Your upload speed

Wardarr cannot measure your upload, so you tell it: **Set your upload speed** under the answer. It is
a whole number of Mbit/s from 1 to 100 000, kept in the database. With one media server there is one
field. With several, one speed is shared by default, because the servers usually leave through the same
line; give a server its own speed when it does not, and the speeds of servers with their own add up
when you look at all of them. Without a speed the page still shows the busiest load, and says what is
missing to say more.

### What the upload carries

A player at home does not use your upload; a player outside does. Wardarr decides that from the
_class_ of the player's address, never from the address itself: private and loopback ranges are home,
public and carrier-grade ranges are outside, and a player whose place is not known counts as outside,
so the load is never understated. The class is kept for every play whatever your
[privacy setting](session-capture.md) says about addresses.

- **Load on your upload**: what the streams that leave your network used, as an average (the area)
  and as the busiest minute of each period (the line), against your upload speed (the dashed line). A
  dot on the line marks a period that was nearly full. The times when Pause while streaming held
  downloads back are marked under the chart.
- **Bandwidth over time**: everything the streams sent, by where the player was: outside your
  network, at home, or not known. The sentence above it says how much never touched your upload.
- **Streams at once**: how many streams played together, by how they were delivered: converted for
  playback, repackaged (direct stream), or direct. See [Converted streams](converted-streams.md) for
  why streams were converted.
- **Busiest hours of the week**: the average number of streams at once in each hour of the week, by
  your own clock. The sentence above it names the busiest hour; the cells can be read one by one.

Every chart is also available as text: the sentence above it, and, for the screen reader, a table of
the same numbers. One tab stop enters a chart; the arrow keys, Home and End move through it.

### What is known, and what is not

- A bit rate a server does not report is **unknown, never zero**. Plex may give none for direct play.
  The servers that give none are named, their streams are left out of the bandwidth, and the answer
  says so instead of "0".
- Per-minute measurements are kept for 14 days. Older hours come from the hourly summary, which keeps
  each hour's average and its busiest minute. Hours summarised before this page existed have only the
  average: they are marked as such and are neither full nor free.
- With several servers the busiest minutes are added together, so the real peak was at most that high.
  The page says "up to" when that is so.
- A gap in a chart means nothing was recorded then. A quiet hour is drawn as quiet.
- "Streams like yours" are the streams that left your network: the typical bit rate is taken from them,
  so a 4K player on your sofa does not make the answer pessimistic. When nothing left, any stream is the guide.

## Data moved

How much each person moved in the range, and where it went (home or outside). The number for a play is
**measured** when Wardarr has its per-minute rates: the rate times the minutes it played, with minutes
the server did not report scaled up and paused minutes left out. Otherwise it is an **estimate**: the
file's own bit rate for direct play, or the server's average rate for a converted stream. The page says
how much of the total is an estimate, and each person's line says how much of theirs is. A play with
neither a measurement nor a rate is counted apart ("plays without a rate") and adds nothing. People are
the [people Wardarr knows](people.md); accounts it has not joined are listed by account. The biggest 12
are listed and the rest are added up in one line.

## Pause while streaming

When people watch, downloads and transcoding compete with the stream for disk, network and CPU. This
section holds them back while someone watches and gives everything back once playback has ended. It was
a page of Library; `/stream-pause` and old links lead here.

### What Wardarr can hold back

| Service | What Wardarr does                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------- |
| SABnzbd | pauses the whole queue with a timer (`mode=config&name=set_pause`), or sets a speed limit in KB/s    |
| Tdarr   | pauses its nodes (`/api/v2/update-node` with `nodePaused`), all of them or the ones you pick by name |

Other download clients follow; the adapter contract has room for them (`downloadThrottle`,
`pauseDownloads`, `resumeDownloads`, `setSpeedLimit`, `setNodePaused`, capability `playbackPause`).

### When

Every connection has its own rule:

- **Streams that count**: any stream, or only streams the media server converts for playback.
- **Where**: anywhere, only players outside your home network, or only players at home. Plex
  reports where a player is. For Jellyfin and Emby Wardarr judges by the player's address: private
  ranges (10.x, 172.16–31.x, 192.168.x, loopback, link-local, IPv6 ULA) are home, everything else,
  including carrier-grade NAT used by VPN meshes, is outside. A stream whose place is unknown counts
  only for "Anywhere".
- **At least** a number of streams at once.

For all rules together you choose which media servers to watch, whether paused playback counts
(off by default, so a film left paused overnight does not hold downloads back) and the **resume
delay**: how long Wardarr waits after the last stream before it gives things back. A stream that
starts in that time, the next episode for example, keeps everything paused without a gap.

Wardarr checks as often as it asks the media servers who is playing: every 5 seconds while someone
watches, and right away when a server sends [instant updates](instant-updates.md).

### Only what Wardarr paused itself

Wardarr remembers what it did and checks it on every round:

- A client or node that was already paused when the stream started is left alone, and stays paused
  afterwards. The same goes for a speed limit that was already as low as the rule's.
- If you resume SABnzbd or a Tdarr node by hand, change the speed limit, or pause SABnzbd without
  a timer while Wardarr holds it, it is yours again: Wardarr does not touch it until this playback
  has ended.
- A speed limit Wardarr set is replaced by the limit you had before, but only if it is still the
  one Wardarr set.
- **Resume now** gives everything back at once, and Wardarr pauses nothing again until the current
  playback has ended.

SABnzbd is paused for 10 minutes at a time and Wardarr renews the timer while people watch. If
Wardarr stops, downloads resume by themselves within 10 minutes. A Tdarr node or a speed limit has
no timer; Wardarr keeps what it holds in its database and gives it back after a restart. Switching
the feature or a connection off gives back what Wardarr holds right away.

A job on a paused Tdarr node is never reported as stuck.

### The section

It says what Wardarr holds back and why, which of the streams playing count for which rule, and the
pauses of the last weeks. Settings is a view of the section (`?view=pause&tab=settings`), with the usual
leave guard. Home shows one line under _Now playing_ while something is held back, and links here.

## What it costs

On a database with 100 000 plays and about a million per-minute measurements, the Bandwidth view
answers in 150 to 250 ms and Data moved in 150 to 400 ms. Each range is a bounded read: the longest
(365 days) reads at most 8 760 hourly rows per server, and nothing here reads more than the range it
was asked for.
