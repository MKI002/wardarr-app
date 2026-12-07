# 0018: Live sessions and stream control

Status: accepted

This is the first page of the Watching place proposed in [0014](0014-watching-and-people.md).

## The place and the page

**Watching → Now** shows every stream that runs right now. Home's Now playing card stays the
summary and links to it ("See all streams"). Watching holds only this page until the next pages of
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
  (`/status/sessions/terminate`; as far as we know it needs Plex Pass, which could not be
  verified). An optional reason is shown to the viewer as playback stops: on Jellyfin and Emby as
  a message sent just before the stop (if the message fails nothing is stopped), on Plex as the
  terminate reason. If the message was shown but the stop failed, that is recorded and shown as
  "message shown, stream not stopped" (`partial`), not as a plain failure.

An adapter that cannot do an action has it disabled with a one-line reason (capability
`sessionControl`, and the adapter's own `control` methods). So is a player that says it takes no
remote commands (`SupportsRemoteControl: false`, read per session as `controllable`): the server
would accept the call and the player would show nothing, so "sent" would be false. The wording
says what is certain: the server was asked (the toast reads "Message sent to {server}"), not that
the viewer saw it. Plex gives no per-session flag, but a stream known only by its session key is
not controllable, because terminate wants the session id and the key would stop another stream.
Every action:

- goes through a confirm dialog that previews what the viewer will see, and the request must carry
  `confirm: true`;
- is bound to the stream the admin saw, not just to its session id: a player keeps its session id
  from one play to the next, and on Jellyfin and Emby another user can take a device over. The
  dialog freezes the session when it opens and sends the title (which may be empty), the
  subtitle (episode), the viewer and the play's start. The server compares them with its snapshot
  and again with what the media server says when the command is about to go out (inside the
  per-server limit, so a call that queued behind slow reads is checked against fresh data); it
  answers `409 sessionChanged` and makes no command call if any differs, and `409 sessionGone`
  if the stream is no longer reported. Titles and names longer than 300 characters are cut in the
  live view, so what the page shows is what is compared. A play Wardarr has not recorded yet has
  no start: then only title, subtitle and viewer guard the stream, which is weaker for a player
  that starts the same title again under the same session id;
- turns away a second identical action (server, session, action) while the first is running
  (`409 actionRunning`), and tries to read the sessions again before it answers, so what the page
  fetches next is usually what the server says now (a read that is already running is not waited
  for, and an open circuit skips it);
- validates the ids (`isSessionId`: at most 128 of letters, digits and `._:=-`) and the text
  (`cleanMessage`: one line, at most 200 characters, no control, format, surrogate or private
  characters); the id is encoded when it becomes part of a path; the web disables the buttons for
  an id that fails the check;
- never follows a redirect (`followRedirects: false` on the request): a moved endpoint must not
  turn a POST into some other request that "succeeds";
- is limited to 10 per admin per minute (and 30 per minute per client by the route's rate limit);
- is written to the audit table `stream_actions` (who, when, server, viewer, title, text, result,
  failure kind, partial). Every attempt that reached the server is written, failed or not; one
  that was refused before (changed, gone, unsupported, rate limited, invalid, or the circuit to the
  server is open) is not, as nothing was sent. The action has already happened when the row is written, so a log that cannot be
  written does not turn it into an error. Rows older than 365 days, and anything beyond 5000
  rows, are pruned. The page lists the latest ten, and on request the latest fifty. A failure
  answers `502 controlFailed` with the kind and `partial`.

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
