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
| Nothing plays and webhook calls arrive          | 60 s         |
| Reads fail: the delay above doubles per failure | up to 5 min  |

The two minutes after a stream ends stay fast because the next episode usually starts within
them. The function is pure and gets its spans from a monotonic clock, so a wall clock that jumps
(NTP, DST, a NAS waking from sleep) cannot stall or rush the reads. A negative span counts as
"just now"; the doubling stops after eight steps and every delay is capped, so no input makes
the wait grow without end. The scheduler asks the job for its next wait after every run.

The 60 s pace trusts the webhook only while it proves itself: after six hours without any call
it falls back to the pace above (15 s if the last stream ended less than 30 min ago, else 30 s),
so a webhook that died quietly cannot leave new streams waiting a minute.

This is a trade. Without a webhook, the first stream after a quiet half hour can take up to 30 s
to show, where the old fixed pace found it within 10 s. In return, after a quiet half hour the
server is asked a third as often, and twice as often while someone watches. A webhook removes the wait.

Per connection Wardarr keeps a fixed handful of numbers and the delays of the last 20 new
streams. Nothing grows with the number of plays. Editing a connection keeps them, unless its
address changes: then it is another server and Wardarr starts over.

## The webhook is a doorbell, not a messenger

Plex and Emby can call an address when playback changes. Wardarr gives each media server its own
address with a random token in the path. A call only rings the bell: Wardarr then reads that
server's sessions through its normal, authenticated API. The body is never parsed, so a call
with a stolen token can at most cause an extra read; it cannot invent, hide or change a stream.

This also means Wardarr does not care what format a server sends: multipart, JSON, form data or
nothing at all. A server version that changes its payload breaks nothing.

- The token is 32 random bytes. Only its SHA-256 is stored, it is compared in constant time, and
  the address is shown once. A new address ends the old one at once.
- A wrong token, a missing token and an unknown connection all answer 404, so none can be told
  apart. The token is checked before the body is read, so an oversized body answers 404 with a
  wrong token and 413 only with a valid one (limit 512 KiB).
- 120 calls a minute per sender and connection at most, counted before the token is checked,
  so wrong tokens are throttled too. Token hashes are kept in memory (one per connection), so a
  flood of wrong tokens costs no database query.
- Calls less than a second apart become one read, and reads caused by calls are at least 3 s
  apart. A server may call before the stream is in its session list, so when that read finds
  nothing new Wardarr looks once more 5 s later; that second look still counts for the call.
  When a read finds the first stream, the regular job switches to the live pace at once instead
  of finishing a long idle wait.
- The token is masked in Wardarr's log. It still sits in the media server's settings and in a
  reverse proxy's access log, which is why it can be replaced at any time.
- The route is `public` with a `webhook` flag: it uses neither the session cookie nor the CSRF
  token, because the media server has neither.

Plex and Emby have webhooks built in; as far as we know they need a Plex Pass and Emby Premiere,
and the UI says "check your plan". Jellyfin has no built-in notification: instant updates there
need its optional Webhook plugin. Without it, Jellyfin gets the adaptive pace above. The UI says this before anyone
presses a button, and for Jellyfin the setup is the secondary action, not the main one.

## Wardarr checks its own webhook

Polling never stops, even while instant updates work. It is the safety net, and it is how
Wardarr notices a webhook that broke: when the last two reads that found new streams had no call
before them, the connection shows "Instant updates no longer arrive" and Home links to it. It
counts reads, not streams, so three streams found at once are one missed call. Only a read a
call caused (or its second look) counts as announced: a stop or pause call says nothing about a
stream an ordinary read finds. A call alone does not clear the warning either, only a call whose
read finds a new stream, so a webhook set to report stops only cannot look healthy. This can be
normal when a server does not announce some users' plays; the
page says so.

For every new stream Wardarr notes how long it took to show up. With a call before it, that is
Wardarr's reaction time: from the call to the read that saw it. The server's own delay before it
calls is not included, and the page says so. Without a call, the stream started somewhere
between two reads, so the gap between them is the honest upper bound, drawn as a ring and
labelled "at most".

Only a read right after a good one can tell what is new. Streams already playing when Wardarr
started, after a failed read or after an outage are not counted: their start is unknown. A
server that was down for two days therefore raises no alarm and shows no two-day "delay" when it
comes back.

## What the person sees

The connection's page tells in one sentence how new streams are found right now (instant, or
"every N s now" with the reason), how fast the last ones really showed up, as dots on one axis
(filled for a measured reaction time, a ring for an upper bound; also as a list), what each server
needs and how to set up the webhook in Plex, Emby or Jellyfin. Menu paths that differ between
versions say "check your version" instead of pretending to know. Home's _Now playing_ adds one quiet line per media server. Only admins see
either: the overview is admin-only already.
