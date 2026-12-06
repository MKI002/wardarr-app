# Instant updates

Wardarr learns who is watching by asking your media servers. With **instant updates** a media
server tells Wardarr itself, the moment playback starts, pauses or stops. Both work together:
Wardarr keeps asking as a safety net.

## How often Wardarr asks

Without anything set up, Wardarr already adapts:

- every **5 seconds** while someone watches, and for two minutes after the last stream ended,
- every **15 seconds** when nobody watches,
- every **30 seconds** after half an hour without any stream,
- every **60 seconds** when nobody watches and instant updates arrive,
- slower and slower, up to every 5 minutes, while a server does not answer. It goes back to the
  normal pace as soon as it answers again.

The full check of a connection (version, health) keeps its own interval, set on the
connection's page.

## Setting it up

Open **Settings → Connections**, choose your media server and press **Set up instant updates**.
Wardarr shows an address once. Copy it right away: it works like a password, and Wardarr keeps
only a fingerprint of it. **New address** makes a new one and the old one stops working; **Turn
off** refuses every call from then on.

The media server must reach Wardarr at that address. If you opened Wardarr under another name
than the one your media server uses (for example through a reverse proxy), change the start of
the address. Set `WARDARR_PUBLIC_URL` and Wardarr uses it for the address it shows.

### Plex

1. In Plex, open **Settings** and choose **Webhooks** under your account. Webhooks need a Plex
   Pass.
2. Choose **Add Webhook**, paste the address and save.

### Emby

1. In the Emby dashboard, open **Notifications** and add a **Webhooks** notification. Webhooks
   need Emby Premiere.
2. Paste the address as the URL and pick the playback events: start, pause, unpause and stop.
3. Save.

### Jellyfin

Jellyfin itself cannot call other servers, and you do not need to install anything: Wardarr asks
every 5 seconds while someone watches. If you already use the Webhook plugin from Jellyfin's own
catalogue, add a **Generic** destination under Dashboard → Plugins → Webhook, paste the address
as the webhook URL, tick **Playback Start** and **Playback Stop** and save. The template can stay
empty.

## What Wardarr does with a call

Nothing but ask the server right away. Wardarr does not read what the call contains, so a call
can never add, hide or change a stream; only the server's own answer counts. Calls less than a
second apart lead to one question, and more than 120 calls a minute are refused.

## Is it working?

The connection's page says it in a word and a sentence:

- **Instant**: calls arrive. Wardarr still asks every minute or so as a safety net.
- **Polled · every N s now**: no webhook, or none has called since Wardarr started. The sentence
  says which.
- **Instant updates stopped**: the last two new streams were only found by asking, and no call
  announced them. Check the webhook in your media server: the address, whether the server can
  reach Wardarr, and on Plex and Emby whether the subscription is still active. Home shows the
  same as a link under _Now playing_.

Under it, every dot is one of the last new streams and where it sits is how long it took to show
up in Wardarr. Announced streams usually appear in about a second. A stream found by asking
started some time between two questions, so its dot shows the most it could have taken.
