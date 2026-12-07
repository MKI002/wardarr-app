# Watching: Now

**Watching → Now** shows every stream that runs on your media servers right now (Jellyfin, Plex,
Emby), and lets an admin talk to a viewer or end a stream. Only admins see it. Home's Now playing
card is the short version and links here.

## What you see

At the top, the answer to "is anyone having a bad time?": it names the viewers who wait on a stalled
stream (or whose conversion runs slower than the player plays) and takes you to their row. Below it,
how many streams are converted and why, what each server sends, and which server cannot tell a stall
from playing. Streams somebody waits on come first.

Each stream is one row. Title, viewer, device, state and how it is delivered are always visible;
**Details** (open at first for streams that stall or convert too slowly) holds the rest:

- **Who and what**: the viewer, the title, the device and client, and whether the player is in your
  home network. The healthy state has no colour: only paused, stalled and slow streams are marked. A conversion is shown in the neutral colour: it is how the stream is delivered, not a fault. The player's address is shown only if Wardarr keeps it (see
  [Session capture](session-capture.md)); it never appears for normal users.
- **The file and what the player gets**: container, video, audio, subtitles and bit rate, side by
  side, so a conversion is visible as a difference.
- **Why it is converted** and **what it costs the server**, when the media server says.
- **A strip of its last minutes**: the line is the bit rate, the lower bars show paused or buffering
  and how it was delivered. The sentence above it states what happened. Click it, or use the arrow
  keys, to read single minutes.

## When a server does not say

Wardarr says so instead of showing a zero. Plex may not give a bit rate for direct play, and names only one reason for a conversion (burned
subtitles); Jellyfin
and Emby cannot tell buffering from playing, so a stall only shows as a gap in the line; a server may
not say why it converts or whether a graphics card does it.

## Send a message, end a stream

Each row has **Send message** and **End stream**. Both open a dialog that shows what the viewer will
see, and nothing happens until you confirm.

| Server   | Send message | End stream                               |
| -------- | ------------ | ---------------------------------------- |
| Jellyfin | yes          | yes; a reason is shown as playback stops |
| Emby     | yes          | yes; a reason is shown as playback stops |
| Plex     | no           | yes (as far as we know needs Plex Pass)  |

A button that does not work is disabled and says why: the server cannot do it, or the player takes no commands from a server (some TV apps). A message is a request: Wardarr can tell that the server was asked, not that someone saw it. The text is plain, one line, up to
200 characters, without invisible joining characters (so family emoji do not go through). A message asks the player to show it; whether it does is up to the player. At most 10 actions per admin per minute. If the viewer has already left, nothing is
sent.

**Recent actions** at the bottom lists each action with who did it, to whom and the result. Wardarr
keeps the log for a year (at most 5000 entries).

## Phone

At 360 px the rows stack and the buttons sit under the title.

See also [Origins](origins.md): where plays came from over 7 to 365 days, and
[Live TV and Music](live-tv-music.md): channels, tuners and listening.

[History import](history-import.md): how far the record reaches and how to bring in older plays.
