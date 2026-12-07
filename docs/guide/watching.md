# Watching: Now

**Watching → Now** shows every stream that runs on your media servers right now (Jellyfin, Plex,
Emby), and lets an admin talk to a viewer or end a stream. Only admins see it. Home's Now playing
card is the short version and links here.

## What you see

At the top, one sentence about all streams: how many are converted for playback, why, and whether
anyone waits on a buffering stream. A bar shows the mix of delivery (direct play, direct stream,
audio converted, video converted) and what each server sends in total.

Each stream has a card:

- **Who and what**: the viewer, the title, the device and client, and whether the player is in your
  home network. The player's address is shown only if Wardarr keeps it (see
  [Session capture](session-capture.md)); it never appears for normal users.
- **The file and what the player gets**: container, video, audio, subtitles and bit rate, side by
  side, so a conversion is visible as a difference.
- **Why it is converted** and **what it costs the server**, when the media server says.
- **A strip of its last minutes**: the line is the bit rate, the lower bars show paused or buffering
  and how it was delivered. The sentence above it states what happened. Click it, or use the arrow
  keys, to read single minutes.

## When a server does not say

Wardarr says so instead of showing a zero. Plex does not give a bit rate for direct play; Jellyfin
and Emby cannot tell buffering from playing, so a stall only shows as a gap in the line; a server may
not say why it converts or whether a graphics card does it.

## Send a message, end a stream

Each card has **Send message** and **End stream**. Both open a dialog that shows what the viewer will
see, and nothing happens until you confirm.

| Server   | Send message | End stream                                    |
| -------- | ------------ | --------------------------------------------- |
| Jellyfin | yes          | yes; with a reason it is shown first          |
| Emby     | yes          | yes; with a reason it is shown first          |
| Plex     | no           | yes, needs Plex Pass; the reason is displayed |

A button that does not work for a server is disabled and says why. The text is plain, one line, up to
200 characters. At most 10 actions per admin per minute. If the viewer has already left, nothing is
sent.

**Recent actions** at the bottom lists each action with who did it, to whom and the result. Wardarr
keeps the log for a year (at most 5000 entries).

## Phone

At 360 px the cards stack and the buttons sit under the strip.
