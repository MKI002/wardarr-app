# Instant updates

Wardarr learns who is watching by asking your media servers. A **webhook** is an address your
server calls when someone presses play: with one, Wardarr looks at once instead of waiting for
its next question. Wardarr keeps asking anyway, as a safety net.

## How often Wardarr asks

Without anything set up, Wardarr already adapts:

- every **5 seconds** while someone watches, and for two minutes after the last stream ended,
- every **15 seconds** when nobody watches,
- every **30 seconds** after half an hour without any stream,
- every **60 seconds** when nobody watches and webhook calls arrive. After six hours without any
  call Wardarr no longer counts on the webhook and goes back to the pace above: 15 seconds if the
  last stream ended less than half an hour ago, otherwise 30 seconds.
- slower and slower, up to every 5 minutes, while a server does not answer. It goes back to the
  normal pace as soon as it answers again.

Wardarr used to ask every 10 seconds, all day. Without a webhook, a stream that starts after a
quiet half hour can now take up to 30 seconds to show, so that first stream shows up later than
before. In exchange, after a quiet half hour your server is asked a third as often, and every
5 seconds instead of 10 while someone watches. A webhook removes the wait.

The full check of a connection (version, health) keeps its own interval, set on the
connection's page.

## What each server needs

| Server   | Webhook                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------ |
| Plex     | Built in. As far as we know it needs a Plex Pass on the server owner's account; check your plan. |
| Emby     | Built in. As far as we know it needs Emby Premiere; check your plan.                             |
| Jellyfin | Nothing built in. Needs the optional Webhook plugin; without it Wardarr asks at the pace above.  |

## Setting it up

Open **Settings → Connections**, choose your media server and press **Set up instant updates**.
Wardarr shows an address once. Copy it right away: it works like a password, and Wardarr keeps
only a fingerprint of it. Leaving the page loses it; **New address** makes a new one and the old
one stops working. **Turn off** refuses every call from then on; remove the entry in the media
server too.

The address also ends up in the media server's settings and, if you run one, in your reverse
proxy's access logs. Wardarr masks it in its own log.

The media server must reach Wardarr at that address. If it knows Wardarr under another address
(for example through a reverse proxy), replace everything before `/api/hooks/` and keep the rest.
Set `WARDARR_PUBLIC_URL` and Wardarr shows the right address itself. Behind a reverse proxy also
set `WARDARR_TRUST_PROXY=true`, so Wardarr counts calls per sender and not all of them as the
proxy's.

The menus below change between versions. Where a step says "check your version", the exact place
may differ on yours.

### Plex

1. In Plex Web, open your account settings and choose **Webhooks**.
2. Add a webhook, paste the address and save.
3. If no call arrives, check that webhooks are switched on in the server's network settings
   (where exactly depends on your Plex version), and that the address is reachable from where
   Plex calls it.

### Emby

1. In the Emby server settings, add a webhook. Recent versions have it under **Notifications**,
   older ones under **Webhooks**; check your version.
2. Paste the address as the URL, choose the playback events and all users, then save. If
   nothing arrives, set the events to all libraries.

### Jellyfin

Jellyfin has no built-in notification, and you do not have to install anything: Wardarr asks
at the pace above. For instant updates:

1. In the Jellyfin dashboard, install the **Webhook** plugin, restart Jellyfin when asked and
   open the plugin under **My Plugins**.
2. Add a **Generic** destination and paste the address as the webhook URL.
3. Switch on **Playback Start** and **Playback Stop** and save. Wardarr does not read the
   message, so whichever template you use works. If nothing arrives, leave the user and item
   filters empty or set them to all.

## What Wardarr does with a call

Nothing but ask the server right away. Wardarr does not read what the call contains, so a call
can never add, hide or change a stream; only the server's own answer counts. Calls less than a
second apart lead to one question, questions caused by calls are at least 3 seconds apart, and
more than 120 calls a minute from one sender to one connection are refused. If the first
question after a call finds nothing new (some servers call before the stream is listed), Wardarr
asks once more 5 seconds later.

## Is it working?

The connection's page says it in a word and a sentence:

- **Instant updates**: calls arrive. Wardarr still asks every minute or so as a safety net.
- **Checked every N s**: no webhook, or none has called since Wardarr started. The sentence
  says which; with a webhook set up, start something to test it.
- **Instant updates no longer arrive**: the last two times new streams started, no call came
  first. A call alone does not clear this, only a call that leads to a new stream. Check the
  address, whether the server can reach Wardarr, whether its webhook is still on and, for Plex
  and Emby, whether the subscription is active. This can be normal if the server does not
  announce some users' plays. Home shows the same as a link under _Now playing_.

Under it, every dot is one of the last new streams. A filled dot is Wardarr's reaction time after
a call: how long from the call until Wardarr saw the stream. The time the server took before it
called is not included. A ring is a stream found by asking: it started some time between two
questions, so the ring shows the most it could have taken. Streams that were already playing
when Wardarr started, or that started while a server was unreachable, are not counted.
