# API

Wardarr has a read API for other programs: a dashboard, a script, a home-automation hub. It answers
what the pages of **Watching**, **People** and **Quality → Converted streams** know, as JSON, behind
`/api/v1`. It can only read. Every key is made by an admin in **Settings → API keys**, holds only the
scopes that admin ticks, and can be revoked at once.

The whole API is described by an OpenAPI 3.1 document at `/api/v1/openapi.json`. It is generated from
the same definitions that check the input and shape the answers, so it cannot disagree with the
server. It is the same for everyone and holds no data of your install, so it needs no key. Its only
server is `/`: paths are relative to the address you reach Wardarr at, so a generated client takes its
base address from you. **Settings → API reference** shows the same document as a page: every
endpoint by scope, its parameters, fields, errors and cost, and a command to copy. It only shows;
nothing there sends a request or holds a key.

## From zero to a first call

1. In **Settings → API keys**, make a key that ticks one thing, **Usage totals**, and copy it when it
   is shown.
2. In a shell, put the key in a variable. `read -rs` asks for it without showing it or keeping it in
   the shell history; paste the key and press Enter:

   ```sh
   read -rs WARDARR_KEY; export WARDARR_KEY
   ```

   In PowerShell (use `curl.exe`, because `curl` there is another command):

   ```powershell
   $env:WARDARR_KEY = Read-Host -MaskInput "Wardarr key"
   curl.exe -H "Authorization: Bearer $env:WARDARR_KEY" http://localhost:8484/api/v1/key
   ```

   The dialog that shows a new key has the same two commands, with Copy.

3. The base address is the one you open Wardarr at, plus `/api/v1` (on a default install,
   `http://localhost:8484/api/v1`; the Settings page shows yours, ready to copy). Check the key:

   ```sh
   curl -H "Authorization: Bearer $WARDARR_KEY" http://localhost:8484/api/v1/key
   ```

   A working key answers with who it is. `lastUsedAt` is the use before this one, so it is `null` the
   first time:

   ```json
   {
     "data": {
       "id": "0123456789ab",
       "name": "Home dashboard",
       "scopes": ["usage:read"],
       "ratePerMinute": 60,
       "expiresAt": "2027-12-07T10:00:00.000Z",
       "lastUsedAt": null
     }
   }
   ```

   A 401 with `details.hint` means the key was not found or was sent in the wrong place; the hint says
   where a key goes, and never repeats what you sent.

## Make a key

**Settings → API keys → Make a key.**

1. Give it a name that says what will use it ("Home dashboard").
2. Tick what it may read (see _Scopes_). Nothing is ticked at the start; what names people sits under
   **Personal data**.
3. Under **Limit and expiry** (its line already says what is chosen) you can lower or raise the requests
   per minute (10 to 600, default 60) and let the key expire in 30 days, 90 days, a year (chosen at the
   start: a key that is lost does less harm if it runs out) or never. A key made without saying anything
   about expiry, through `POST /api/api-keys`, also expires in a year; `expiresInDays: null` is the
   explicit choice of never.
4. Copy the key. Wardarr shows it **once**. It stores only a hash of the secret part, so it cannot show
   it again; if you lose it, revoke it and make a new one. The list shows the name, the start of the
   key (to tell keys apart), what it reads (with a **Personal data** mark when it reads people), when it
   was last used, when it expires and which admin made it. The dialog then shows a command to check the
   key with.

A key looks like `wdr_0123456789ab_` followed by 43 characters. At most 50 keys exist at once.

**Revoke** stops a key at once. It stays in the list, marked revoked, so you can see that it existed;
**Remove from list** then deletes the record. A key also stops when the admin who made it is disabled
or deleted, and it never reaches further than that admin may: if the admin is made a normal user, the
key keeps working but reads nothing that needs an admin (which is everything in version 1).

## Use a key

Send it as a bearer token or in a header of its own. Never put it in the address: addresses end up in
logs.

```sh
curl -H "Authorization: Bearer $WARDARR_KEY" https://wardarr.example.test/api/v1/key
curl -H "X-API-Key: $WARDARR_KEY" https://wardarr.example.test/api/v1/sessions/live
```

`GET /api/v1/key` says what the key is called, which scopes it holds now, its limit and when it
expires. It needs no scope, so it is the way to check that a key works. A live stream, for a key with
`sessions:read` (a few of the fields; the rest is in the reference):

```json
{
  "data": {
    "servers": [
      {
        "id": "0b5f7c1e",
        "name": "Main server",
        "kind": "jellyfin",
        "status": "ok",
        "streams": 1,
        "totalKbps": 2800,
        "streamsWithRate": 1
      }
    ],
    "sessions": [
      {
        "id": "0b5f7c1e:s1",
        "serverId": "0b5f7c1e",
        "serverName": "Main server",
        "user": "Example Viewer",
        "title": "Example Film",
        "mediaType": "movie",
        "state": "playing",
        "progress": 0.4,
        "playMethod": "videoTranscode",
        "targetKbps": 2800,
        "client": "Example Player"
      }
    ]
  }
}
```

Answers are JSON. One object comes as `{ "data": ... }`, a list as `{ "data": [...], "next": "..." }`.
Times are ISO 8601 in UTC (`format: date-time` in the document); a day is `YYYY-MM-DD` (`date`). A field
that holds a quantity says its unit in its name: a duration is `...Ms` (milliseconds, such as `playedMs`)
or `...Minutes` (such as `playedMinutes`, `streamMinutes`), a rate is `...Kbps` (kbit/s), a size is
`...Bytes`; shares are 0 to 1. Everything the API lists has its own `id`, the same word everywhere (a
live stream's `id` is the server's id and its session id joined by a colon). A server's id is
`serverId`. A value Wardarr does not know is `null`, never `0`: a server that does not report its bit
rate has `null`, not a bit rate of nothing. Answers are never cached.

**Imported plays and play time.** Plays brought in with History import (`source: "import"`) often do not
say how long they were watched. For those, `playedMs` and `progress` of a play (`/plays`, and
`recentPlays` of `/people/:id`) are `null`: this is the one place where these fields are nullable, so a
client that read them as numbers has to accept `null`. A total made of play times (`playedMs` of a person
in `/people`, `/people/:id` and `/delivery/moved`, `playedMinutes` of `/origins`) is the time that is known,
and `noTimePlays` next to it says how many imported plays are not in it. Everything else is added fields
only. Imported plays are not deleted by the retention setting; they are removed from the History page.

### Paging

A list takes `limit` (1 to 100, default 25) and `cursor`. Pass the `next` of one page as the `cursor`
of the next; `next` is `null` on the last page. A cursor is opaque: do not build or change one.
`/plays` is read by the play's id, so it stays cheap on a history of a million rows and does not skip
or repeat a play while new ones arrive. `/people` is ordered by id, which does not move. `/devices` is
worked out whole (at most 200 devices, most converting first) for every page and cut by position, so a
device that changes rank between two of your requests can be repeated or missed: compare ids when it
matters. For `/people` and `/devices` the whole list is the cost of every page (see _Limits_), so ask
with `limit=100` rather than many small pages. A cursor that does not fit the list it is sent to, or
names no row, is a 400 `invalidCursor`.

### Errors and limits

Errors are `{ "error": "<code>", "details": ... }` with the usual status. The codes do not change.

| Status | `error`                                     | Meaning                                                                                                                                                                                             |
| ------ | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalidInput`, `invalidCursor`             | A value is not valid. `details` says, per field, what is wrong, in plain words (`Whole number from 1 to 100.`), and the allowed values where they are a list (`allowed`). Never the value you sent. |
| 401    | `unauthenticated`                           | No key, or not a key that exists. `details.hint` says where a key goes.                                                                                                                             |
| 401    | `keyRevoked`, `keyExpired`, `ownerDisabled` | The key is right, but it no longer works. Said only to a caller with the key.                                                                                                                       |
| 403    | `insufficientScope`                         | The key lacks the scope in `details.needs`.                                                                                                                                                         |
| 404    | `notFound`                                  | No such person, device or server (or no such path).                                                                                                                                                 |
| 405    | `methodNotAllowed`                          | Version 1 only reads.                                                                                                                                                                               |
| 429    | `tooManyRequests`                           | `details.cause` says whose limit: `keyLimit`, `busy` or `wrongKeys` (below).                                                                                                                        |

Every answer to a key carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds);
a 429 carries `Retry-After`. Three limits can say 429, and `details.cause` names the one:

- **`keyLimit`: the key's own minute.** The limit is per key and per minute (10 to 600, default 60), and
  a call does not always count as one. Reading plays or the live streams costs 1, one person or device
  5, and a report over a range of days (`/origins`, `/delivery`, `/converted`, `/people`, `/devices`,
  `/delivery/moved`) 10, because those are worked out from the whole history while the server does
  nothing else. A page of a paged report costs the same as the whole report. With the default of 60 a key
  can ask for six reports a minute; the lowest limit, 10, allows one. The cost of each call is
  `x-wardarr-cost` in the OpenAPI document and shown in the reference. A call that is refused (a missing
  scope) or mistyped (a wrong `days`) costs 1, never the cost of the report it asked for, so trying the
  wrong endpoint does not lock you out. A request that is turned away is not counted.
- **`busy`: all keys together.** Reports run on the server's one thread, so the calls that cost 5 or 10
  also draw on a budget of 120 units a minute shared by every key. A call takes its cost times a weight
  for its range: 1 for 7 or 30 days, 2 for 90, 4 for a year. That is twelve reports of a month, or three
  of a year, a minute. When it is used up, a report answers 429 `busy` with `Retry-After`, whichever key
  asked; reads that cost 1 are not held back. A call that is turned away gives back what the key check took,
  so a key told that the server is busy keeps its whole minute. What this costs the server at most: on a
  history of a million plays a year-long report takes about 1 to 5 seconds, so a full budget is about
  15 seconds of work in a minute (a quarter of the one thread); at a hundred thousand plays it is about
  2 seconds.
- **`wrongKeys`: an address that keeps sending keys that do not exist.** After twenty such keys in a
  minute from one address, its next wrong key is answered 429. A **right key is never held back by
  this**, so a proxy that makes every client share one address, or a client that retries a revoked key,
  cannot lock out the others. Only a key that does not exist counts; a revoked, expired or disabled key
  is answered with its reason and is not a guess. The address is the one Wardarr sees, so the throttle is
  only as good as the proxy in front of it: with `WARDARR_TRUST_PROXY` on, the address comes from
  `X-Forwarded-For`, and a proxy that passes on a header the client sent lets a client rotate it to
  dodge the throttle, or send someone else's address to throttle their wrong keys. Valid keys are not
  affected either way.

## Scopes

A scope says what a key may read. A scope that names people (account names, titles, who watched) or
shows where they play from is marked _personal_: the admin ticks it on purpose, and the key list shows
it. Only `usage:read` is counts without names.

| Scope            | Personal | What it adds                                                                                                                                  |
| ---------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions:read`  | yes      | Live streams and the play history, with the account name and the title of each play.                                                          |
| `usage:read`     | no       | Totals without names: where plays came from, what the upload carried, which streams were converted.                                           |
| `people:read`    | yes      | People across servers, their players, the devices and the data each person moved.                                                             |
| `addresses:read` | yes      | The player address on live streams and the number of addresses on a device, as the privacy setting keeps them. Needs `sessions:read` as well. |

There is no write scope in version 1, and a read scope never implies one: a later write scope would be
a separate name, and no existing key would gain it.

### Addresses

Even with `addresses:read`, a key sees **what the play keeps**, never more. Under
[Settings → Privacy](session-capture.md) an address is kept whole, as its network (`203.0.113.0/24`),
as a fingerprint (`h:...`) or not at all. The field `addressForm` says which (`full`, `network`,
`fingerprint`); with no address kept, `address` is `null`. A key without the scope has no `address`
field at all, not an empty one. Plays in the history carry no address. On a device (`/devices`), the
same scope adds `addressCount`, the distinct addresses seen on its plays. Locations in `/origins` are towns rounded to about a kilometre and
never an address, but a town is as exact as the location database and the privacy setting allow: on a small
install a town with one play points at one household, so read the counts with that in mind. The network a
play came from is a class (`home`, `hosting`, ...).

## Endpoints

All are `GET`, relative to `/api/v1`.

| Path              | Scope           | Answers                                                                                              |
| ----------------- | --------------- | ---------------------------------------------------------------------------------------------------- |
| `/key`            | any             | The key itself: name, scopes, limit.                                                                 |
| `/sessions/live`  | `sessions:read` | Every running stream on every connected media server, and a total per server.                        |
| `/plays`          | `sessions:read` | The play history, newest first. Paged.                                                               |
| `/origins`        | `usage:read`    | Plays and minutes per place or class of network. `days`: 7, 30, 90 or 365.                           |
| `/delivery`       | `usage:read`    | What the streams cost the upload: peak, share, how many more streams would fit, by bucket.           |
| `/converted`      | `usage:read`    | How streams reached players and the reasons the servers gave for converting.                         |
| `/people`         | `people:read`   | People, with their accounts and plays in the range. Paged.                                           |
| `/people/:id`     | `people:read`   | One person: accounts, players, plays per day, latest plays.                                          |
| `/devices`        | `people:read`   | Players seen, most converting first, with the usual remedy. Paged. `filter` narrows it.              |
| `/devices/:id`    | `people:read`   | One device: what converts on it and which titles.                                                    |
| `/delivery/moved` | `people:read`   | Data each person moved, measured or labelled as an estimate. Under `/delivery`, but it names people. |

The fields, their units and what `null` means are in the OpenAPI document. The ranges are the ones the
pages offer (7, 30, 90 or 365 days, listed as `enum` in the document; `/people` and `/people/:id` take any
number from 1 to 365), because each is a bounded read; any other `days` is a 400 that lists the allowed
values. `/delivery?server=` and the two lookups by id answer 404 for a server, person or device that
does not exist. `tz` is your offset from UTC in
minutes, so a day is your day.

What these endpoints say is exactly what the pages say: they call the same code, and the answers keep the
same honesty. A play whose delivery the server did not say is `unknown`, not direct. A peak that adds up
several servers is flagged `atMost`. Data moved separates `measuredBytes` from `estimatedBytes`.

## Versioning

The version is in the path. **Version 1 only grows.** Wardarr may add endpoints, scopes, fields and
query parameters to it, so a client must ignore fields it does not know. It will not remove or rename a
field, change a unit, change what a value means, or make an input stricter. Anything that would break a
client is version 2, at `/api/v2`, next to version 1.

A route that is going away is **deprecated** first: for at least twelve months it keeps answering, with
`Deprecation: true` and a `Sunset` date in the headers, and the OpenAPI document marks it `deprecated`.
Version 1 as a whole is kept for at least twelve months after version 2 first ships. Each is stated in
the release notes.

## Add an endpoint to the API

For a later feature (live TV and music, signals, standing, violations, rules). It is one scope, one
module and one line; nothing else in the API changes.

1. **A scope**, if the data is of a new kind. Add a row to `SCOPES` in `apps/server/src/api/scopes.ts`:
   its name (`signals:read`), whether it is personal, and one line for the document. Add its label and
   description to `locales/<lang>/apiKeys.json` under `scope`, in both languages. It appears in the
   key form by itself.
2. **A module** in `apps/server/src/api/v1/`, like `people.ts`. It exports a function `(api, deps)`
   and defines each endpoint with `api.get` (one object) or `api.list` (a page):

   ```ts
   api.list(
     {
       id: 'listSignals', // the operation id: part of the contract
       tag: 'Signals',
       path: '/signals',
       scope: 'signals:read',
       cost: 1, // 1 for an indexed read, 5 for one person or device, 10 for a report over a range
       summary: 'Signals, newest first',
       query: z.object(pageQuery),
       data: z.object({ id: z.number().int(), kind: z.string() /* ... */ }),
     },
     ({ query }) => pageOf(deps.signals.list().map(toSignal), query),
   );
   ```

   `data` is the answer's allowlist: the handler's result goes through it, so a field it does not name
   never leaves. Call the existing service; the API holds no logic of its own. Give a field only some
   keys may see its own scope and leave it out (do not send `null`) when the key lacks it:
   `can('addresses:read')` is in the handler's context. Describe units in `.describe(...)`.

   Add `lookup: true` when a query value names something that may not exist (a path parameter always
   can): the document then lists a 404.

3. **A line** in `MODULES` in `apps/server/src/api/v1/index.ts`, and the service the module reads in
   `ApiDeps` (and where `app.ts` builds it).
4. **The guide**: a row in the endpoint table above. A test fails if an endpoint or a scope is missing
   from this page, and another fails if a route does not need a key or accepts a key without its scope.

Never an address, device id or name that the pages keep admin-only goes into `data` without its own
scope; that is the rule the scopes exist for.
