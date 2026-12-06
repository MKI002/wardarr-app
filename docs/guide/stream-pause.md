# Pause while streaming

When people watch on Jellyfin, Plex or Emby, downloads and transcoding compete with the stream for
disk, network and CPU. **Library → Pause while streaming** holds them back while someone watches
and gives everything back once playback has ended.

## What Wardarr can hold back

| Service | What Wardarr does                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------- |
| SABnzbd | pauses the whole queue with a timer (`mode=config&name=set_pause`), or sets a speed limit in KB/s    |
| Tdarr   | pauses its nodes (`/api/v2/update-node` with `nodePaused`), all of them or the ones you pick by name |

Other download clients follow; the adapter contract has room for them (`downloadThrottle`,
`pauseDownloads`, `resumeDownloads`, `setSpeedLimit`, `setNodePaused`, capability `playbackPause`).

## When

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

## Only what Wardarr paused itself

Wardarr remembers what it did and checks it on every round:

- A client or node that was already paused when the stream started is left alone, and stays paused
  afterwards. The same goes for a speed limit that was already as low as the rule's.
- If you resume SABnzbd or a Tdarr node by hand, change the speed limit, or pause SABnzbd without
  a timer while Wardarr holds it, it is yours again: Wardarr does not touch it until this playback
  has ended.
- A speed limit Wardarr set is replaced by the limit you had before, but only if it is still the
  one Wardarr set.
- **Resume now** on the page gives everything back at once, and Wardarr pauses nothing again until
  the current playback has ended.

SABnzbd is paused for 10 minutes at a time and Wardarr renews the timer while people watch. If
Wardarr stops, downloads resume by themselves within 10 minutes. A Tdarr node or a speed limit has
no timer; Wardarr keeps what it holds in its database and gives it back after a restart. Switching
the feature or a connection off gives back what Wardarr holds right away.

A job on a paused Tdarr node is never reported as stuck.

## The page

**Now** says what Wardarr holds back and why, which of the streams playing count for which rule,
and the pauses of the last weeks. Home shows one line under _Now playing_ while something is held
back.
