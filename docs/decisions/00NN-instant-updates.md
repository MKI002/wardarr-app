# 00NN: Instant updates and adaptive reads

Status: accepted

## Reads set their own pace

Wardarr used to ask every media server who is watching every 10 seconds, all day. That is too
slow for a short stream and wasteful at four in the morning. Now each media server is read at
its own pace, decided by `sessionCadence()` in `packages/core`:

| Situation                                       | Next read in |
| ----------------------------------------------- | ------------ |
| Something plays, or stopped less than 2 min ago | 5 s          |
| Nothing for up to 30 min                        | 15 s         |
| Nothing for longer                              | 30 s         |
| Nothing plays and instant updates arrive        | 60 s         |
| Reads fail: the delay above doubles per failure | up to 5 min  |

The two minutes after a stream ends stay fast because the next episode usually starts within
them. The function is pure and gets its spans from a monotonic clock, so a wall clock that jumps
(NTP, DST, a NAS waking from sleep) cannot stall or rush the reads. A negative span counts as
"just now"; the doubling stops after eight steps and every delay is capped, so no input makes
the wait grow without end. The scheduler asks the job for its next wait after every run.

Per connection Wardarr keeps a fixed handful of numbers and the delays of the last 20 new
streams. Nothing grows with the number of plays.

## The webhook is a doorbell, not a messenger

Plex and Emby can call an address when playback changes. Wardarr gives each media server its own
address with a random token in the path. A call only rings the bell: Wardarr then reads that
server's sessions through its normal, authenticated API. The body is never parsed, so a call
with a stolen token can at most cause an extra read; it cannot invent, hide or change a stream.

This also means Wardarr does not care what format a server sends. Plex sends multipart form data
with a JSON part and sometimes a poster, Emby sends JSON or form data, the optional Jellyfin plugin
sends whatever its template says. All of them work, and a server version that changes its payload
breaks nothing.

- The token is 32 random bytes. Only its SHA-256 is stored, it is compared in constant time, and
  the address is shown once. A new address ends the old one at once.
- A wrong token, a missing token and an unknown connection all answer 404, so none can be told
  apart. The token is checked before the body is read; bodies over 512 KiB are refused.
- 120 calls a minute per sender at most. Calls less than a second apart become one read, and
  after the read the regular pace takes over again.
- The route is `public` with a `webhook` flag: it uses neither the session cookie nor the CSRF
  token, because the media server has neither.

Jellyfin has no built-in way to call other servers. Wardarr does not ask anyone to install a
plugin: without one, the adaptive pace keeps Jellyfin at 5 seconds while someone watches. People
who already run the Webhook plugin can point it at the same address.

## Wardarr checks its own webhook

Polling never stops, even while instant updates work. It is the safety net, and it is how
Wardarr notices a webhook that broke: when the last two new streams were found by a read and no
call announced them, the connection shows "Instant updates stopped" and Home links to it. A
call that arrives sets it back to instant.

For every new stream Wardarr notes how long it took to show up. With a call before it, that is
the time from the call to the read that saw it. Without one, the stream started somewhere
between two reads, so the gap between them is the honest upper bound, and the page says "at
most". Streams that already played when Wardarr started are not counted, because their start is
unknown.

## What the person sees

The connection's page tells in one sentence how new streams are found right now (instant, or
"every N s now" with the reason), how fast the last ones really showed up, as dots on one axis
(announced ones in the accent colour, the rest muted), and how to set up the webhook in Plex,
Emby or Jellyfin. Home's _Now playing_ adds one quiet line per media server. Only admins see
either: the overview is admin-only already.
