# Watching: Live TV and Music

Two pages of **Watching** for what a film-shaped page cannot say. **Live TV** answers _which channels
are watched, when, and are my tuners enough?_ **Music** answers _what is listened to, when, and for how
long at a time?_ Only admins see them, and only with a media server (Jellyfin, Plex or Emby) connected.
Choose 7, 30, 90 or 365 days; the choice is kept in the address.

**Library → Statistics no longer counts music or live TV.** A song is a short play, a channel is a stay that
lasts as long as the television is on, and either would swamp the plays per day of films and shows. The
Statistics page says how much it leaves out ("Not counted here: 84 h 46 min of music and 70 h 20 min of
live TV") and links admins to these two pages. Nothing is deleted.

## Music

At the top is the time listened, then how many sittings by how many accounts, and what a typical sitting is
(its length and number of tracks).

- **When the week is musical.** One ridge per weekday, hours across, all on one scale: the height of a ridge is
  how much was listened to. Move over it or use the arrow keys to read an hour. The sentence above names the
  busiest hour of the week.
- **How long a sitting lasts.** A **sitting** is a run of music by one account on one server that ends when
  nothing plays for more than 30 minutes. Each dot is one sitting (or several, the line under the chart
  says how many). A pile at 10 to 30 minutes is a commute; a pile over two hours is a long afternoon.
- **New and familiar.** The share of plays of a track that account had not played before. It is judged only for
  plays with a recorded track, and only from two weeks after Wardarr first saw music: before that, "new" would
  just mean "Wardarr was not looking yet". What cannot be judged is shown hatched, not counted as either.
- **What carries it.** Artists, albums or tracks, ranked by **time listened**, not by plays, so a long piece
  counts for what it is and a skipped song counts for the seconds it played. Names that differ only in
  capitals or spaces are one name. Plays with no artist recorded are counted in the time, left out of the
  ranking, and said so under it.

A play counts for the time it was played, not the length of the track.

## Live TV

At the top is the time watched, on how many channels, by how many accounts.

- **Channels.** Ranked by time watched, with the biggest one's share in a sentence. A channel stay is one play
  however many programmes pass, and viewers of the same channel are counted as accounts, not as extra channels.
  Tune-ins with no channel name are said apart.
- **When the TV is on.** The same ridges as Music, for live TV.
- **Tuners.** A tuner serves one channel at a time, and everyone watching that channel shares it. So the
  question is not how many streams ran, but how many **different channels** ran at once. The chart shows that
  per day (the busiest moment of the day), the streams at once as a line, and, when the server says how many
  tuners it has, a dashed line for them and a dot on each day every tuner was in use. With several media
  servers you pick one: their tuners are separate. Plex shares a tuner between viewers of one channel itself. On
  Jellyfin and Emby it depends on the tuner host passing one stream to several viewers; where it does not, each
  viewer takes a tuner and the real demand is higher than the chart shows.

### What a server says about its tuners

Wardarr asks the media server when you open the page. There are four outcomes, and the page says which:

| The server says             | The page shows                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------- |
| a number                    | the number, the dashed line and "On N days every tuner was in use" (or "not once") |
| "at least" a number         | the demand and the floor; no limit line and no verdict (some host did not say)     |
| nothing (for example IPTV)  | the demand, and "does not say how many tuners it has, so Wardarr does not judge"   |
| nothing, could not be asked | the demand, and that the server could not be asked just now                        |

A stream with no channel name might be on a channel that is already counted, so a day with such streams shows
"at most" that many channels and is never marked as full. A day on which Wardarr recorded no stream at all is
a gap in the chart, not a zero.

## What is kept

The plays themselves follow your history retention (a year by default). The **busiest moment per hour** of
live TV is folded into a small table before the per-minute measurements are deleted (14 days), and, like the
hourly rows of every other stream, it is kept for good (about 8 800 small rows a year per server). So the tuner
chart reaches back past the plays, and a day is never shown as quiet only because its plays are gone.

## Limits

- Recordings are not live TV. A media server plays them like films, and they are counted with films.
- A library that does not tag music has no artists: the time counts, the ranking cannot. The artist is the album
  artist where the server has one, so a compilation filed under "Various Artists" can top the artist ranking.
- A track played again straight after itself in one sitting counts as one play.
- Sittings are per account and server; the same person on two servers has two. See
  [People](people.md).
- Hours of the day follow your browser's clock.
- A range with more plays than are read at once (50 000 of music, 20 000 of live TV) counts the newest and
  says from when.

## Cost

Music is computed from the plays when you open the page, from at most 50 000 rows: about 125 ms on a
database with 100 000 plays. Live TV reads at most 20 000 plays and the hourly rows. Neither page needs a
background job.

The reasoning behind it is [decision 0024](../decisions/0024-live-tv-and-music.md).
