# 0017: Live sessions and stream control

Status: accepted

This is the first page of the Watching place proposed in [0014](0014-watching-and-people.md).

## The place and the page

**Watching → Now** shows every stream that runs right now. Home's Now playing card stays the
summary and links to it ("Full view"). Watching holds only this page until the next pages of
the place exist, so it takes the page's name and icon, like Discover does without Seerr.
It is wired into the place list, the tab paths, the server's tab list (`now`, needs a media
server, admin only), the command palette and the phone bar (second, after Home).

Now is **admin only**. Normal users cannot be matched to a viewer on a media server until
identities across servers exist (work item 4); until then Home shows them no streams either and
Now follows. A view of one's own streams belongs with that work.

## What a session shows

Who, what, where (device and client; whether the player is in the home network), how it is
delivered (every `StreamSession` field: method, container, codecs, bit rate, subtitles,
tone mapping), the state (playing, paused, buffering), progress, and why it is converted where
the server says so.

- The **player address** is shown only to admins and only if Wardarr keeps it for that play (the
  `protectAddress` rule of the capture). The address read is the one stored on the play row, never
  the connection's own address. There is no geolocation.
- **Not reported is not zero.** A server that gives no bit rate, no reason or no hardware answer
  says so in words ("Jellyfin does not report the bit rate"). Only Plex tells buffering from
  playing, so for other servers the page says a stall shows only as a gap.
- **Reasons** are a closed list of eleven kinds (container, video codec, audio codec, subtitles,
  video details, HDR, resolution, audio details, bit rate limit, playback error, other). Jellyfin
  and Emby report `TranscodeReasons`, which are mapped onto it, unknown ones to "other". Plex
  reports the subtitle reason only (burned subtitles) and gets only that one. The text of the
  server is never shown.
- **Cost for the server** is stated from what is known: unchanged, repackaged, converted by the
  processor or a graphics card, speed against real time. If the server does not say, the page says
  that.

## The timeline strip

Each stream gets a hand-built SVG strip of its last minutes from the per-minute samples of
decision 0015: a bit rate line (gaps are gaps, never zero), a lane for paused and buffering, a lane
for how it was delivered, and markers where it changed. The caption is a finding ("Buffered in 2
minutes, first at 12:57. Delivery changed from direct play to video converted at 12:59."). The
strip works with the keyboard (arrows, Page keys, Home, End, Escape), has a text alternative with
the list of marks and, as it moves nothing, is safe with reduced motion.

## Stream control

Admin only, per stream:

- **Send message**: Jellyfin and Emby (`POST /Sessions/{id}/Message`). Plex has no such command.
- **End stream**: Jellyfin and Emby (`POST /Sessions/{id}/Playing/Stop`), Plex
  (`/status/sessions/terminate`, which needs Plex Pass). An optional reason is shown to the viewer
  first: on Jellyfin and Emby as a message, then the stop (if the message fails nothing is
  stopped); on Plex as the terminate reason.

An adapter that cannot do an action has it disabled with a one-line reason (capability
`sessionControl`, and the adapter's own `control` methods). Every action:

- goes through a confirm dialog that previews what the viewer will see, and the request must carry
  `confirm: true`;
- must target a session in the current snapshot (`409 sessionGone` otherwise, so a viewer who left
  between dialog and confirm is not hit by mistake);
- validates the ids (`isSessionId`: at most 128 of letters, digits and `._:=-`) and the text
  (`cleanMessage`: one line, at most 200 characters, no control, format, surrogate or private
  characters); the id is encoded when it becomes part of a path;
- is limited to 10 per admin per minute (and 30 per minute per client by the route's rate limit);
- is written to the audit table `stream_actions` (who, when, server, viewer, title, text, result,
  failure kind). Rows older than 365 days, and anything beyond 5000 rows, are pruned. The page
  lists the latest actions. A failure is logged too and answers `502 controlFailed` with the kind.

Secrets stay write-only: no answer carries a key, token or the connection's address.

## Updates

No new poll. The live view is read from the snapshot the overview already keeps; the web client
refreshes it on the existing `streams.updated` event, with a 30 s refetch as a safety net only.

## Not chosen

- A kill button without a message or a preview. A viewer then loses the stream with no
  explanation and the admin cannot see what they do.
- Reading the reasons from the player. They are not reliable and differ per client.
- A bit rate graph for the whole play. The strip shows the last six hours, which covers the
  stream running now; a finished play keeps its samples for the history.
