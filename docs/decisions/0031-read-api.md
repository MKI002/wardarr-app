# 0031: Read API

Status: accepted

## The question, and where it lives

"Can my dashboard, my script or my home hub read what Wardarr knows, without being able to do more than
I meant?" It is not a page of a place. Nobody opens it to find out how their stack is doing: it is how
other programs ask. Its surface for people is two sections of **Settings**, admin only, after Privacy (it
is the same kind of decision: who may see what): **API keys** (make, list, revoke) and **API reference**
(every endpoint, read from the served document). Nothing is added to the sidebar, the
phone bar or the place tabs. The command palette finds them as "Settings › API keys" and "Settings › API reference" (words: api, key,
token, openapi, endpoints, schlüssel, schnittstelle). The how-to is [the API guide](../guide/api.md).

## The obvious implementation, and why this one is better

**The obvious implementation** lets a long-lived token stand in for a session: the guard accepts
`Authorization: Bearer` next to the cookie, and every existing `/api/...` route is then an API route,
with the shape the page happens to need. It is a day of work and it has five faults that show only
later:

- **The pages' answers become the contract.** They are shaped for one screen, with fields that exist
  because a chart wanted them. The next redesign of Origins or Devices breaks every script, so the pages
  can no longer change without a migration plan for people who were never asked.
- **A key is as strong as an admin.** The routes know three roles. A dashboard that needs "how many
  streams" is handed addresses, device ids, account names and the people the accounts belong to, and
  nothing in the key says it was never meant to read them.
- **No version, no documentation, no promise.** There is nothing to deprecate and nowhere to say what a
  field means, what `null` means, or that the number is a bound.
- **A key is a session with a long life.** Sessions are guarded by CSRF and same-origin checks; a key
  that rides the same guard either inherits those (so scripts break) or skips them for cookies too (so a
  browser tab with a stale cookie is a hole).
- **Nothing limits it.** The pages are opened by a person. A script that asks for the year view of a
  million plays every second takes the server's one thread for good.

**This one** is a layer of its own, built so that the pages and the API cannot drift into each other:

- **A contract per endpoint, written once.** One call, `api.get` or `api.list`, defines the route, its
  scope, its input check, the fields of its answer and its OpenAPI entry. The handler's result goes
  through the answer's schema, which drops every field it does not name: an allowlist, not a filter. A
  field added to a service tomorrow does not reach a client until someone names it, and a sensitive one
  cannot be added without choosing the scope that gates it. The OpenAPI document is generated from these
  same schemas, so it cannot say anything the server does not do. The services are called as they are:
  the API holds no logic of its own, and every honesty rule of a page (unknown is `null`, a bound is
  `atMost`, an estimate is its own field) arrives unchanged.
- **Scopes by kind of data, with the personal ones apart.** `sessions:read` (account names and
  titles, so **personal**), `usage:read` (the one scope with counts and no names), `people:read` and
  `addresses:read`. A key starts with nothing ticked; the personal scopes sit under their own line in
  the form, and a key that holds any of them carries a **Personal data** mark in the list. `addresses:read` adds the player address to live streams in the form
  **the play keeps it** (whole, its network, a fingerprint, or none): the API never reads an address from
  anywhere the page does not, so the privacy setting is respected without a second implementation of it.
  A key without the scope has no `address` field at all, not an empty one.
- **A key never reaches further than its maker.** It belongs to the admin who made it. Its scopes are cut
  to what that user's role reaches at every request (not at creation), so demoting the admin demotes the
  key; disabling the admin stops it; deleting the admin deletes it (a foreign key).
- **Keys do not use cookies.** `access: 'key'` is a fourth access level next to public, user and admin.
  A key route reads no cookie and sets none, so there is no CSRF to guard and no way to reach it with a
  signed-in browser. Because every route must declare an access level, a route that forgot to is an admin
  route as before, never an open one.
- **Cost, not only count.** A key's per-minute limit is spent by the call's cost: 1 for an indexed read, 5
  for one person or device, 10 for a report over a range. See _Cost_ below for why.

The tests state the rules as properties of the route table, so a later feature cannot break them by
adding a route: every `/api/v1` route needs a key (a signed-in admin's cookie is not one), every scoped
route refuses a key that holds every other scope, and the OpenAPI document and the guide list exactly the
routes that exist.

## Decisions

### Keys

- `wdr_<12 hex>_<43 characters>`: the first part names the row and is what the list and the logs show;
  the second is 256 random bits. The row holds **hash version 2: scrypt (N=1024, r=8, p=1, 32 bytes)
  with a random 16-byte salt per key**, kept in its own column. A fixed low cost on purpose: it runs on
  every request and measures about 2 ms here. It can be low because the input is 256 random bits, not a
  password a person chose: a leaked database cannot be brute-forced whatever the cost, and what the
  scrypt adds is only that the table is not a list of fast hashes. A server-key pepper (an HMAC of the
  secret) was tried as version 1 and dropped: it added nothing against 256 random bits, and scrypt over an
  HMAC-derived input is a second layer to explain for no gain. No release has ever held a key, so nothing
  is migrated: migration 0023 itself carries the salt column, and a later change of the hash is a new key
  format (the prefix would change), not a silent rehash. The comparison is
  constant time and a key that does not exist costs the same as a wrong secret.
- The secret is returned once, by the request that made the key, with `Cache-Control: no-store`. The
  list, the logs and the demo never hold it (the request logger already redacts `Authorization` and
  `X-API-Key`). The form that shows it asks before it closes if the key was not copied.
- **Last used** is written at most once a minute per key, from memory, so a busy key does not write on
  every request. It is the one thing the API records of its use: no request log, no addresses of callers.
- **Revoking** keeps the row, marked, so the record that a key existed stays; removing a revoked (or
  expired) key deletes it. Both are confirmed, both are logged with the key's prefix and the admin, and
  neither can fail open: a key that cannot be found is refused.
- Expiry (30, 90, 365 days or never), set at creation; a key made without saying expires in a year, and never has to be asked for (`expiresInDays: null`). At most 50 keys, which bounds the table, the list
  and the in-memory state.
- Only admins make keys. A normal user has no surface in version 1 that a key could read for them (what a
  normal user may call is the shared library statistics and their own capabilities). The role cut above means that when one
  does exist, a key of a normal user gets only scopes with `role: 'user'`.

### Read-only

Every scope ends in `:read`, version 1 has no write route, and `POST`, `PUT`, `PATCH` and `DELETE` under
`/api/v1` answer 405 (after the key is checked). "Read-only" is therefore not a flag a key could lose or
a form field: it is that no scope exists that writes. A future write scope is a new name that no existing
key holds, and a read scope never implies it.

### Limits

- Per key, a fixed window of one minute, in memory, default 60 (10 to 600). Headers `RateLimit-*` on every
  answer and `Retry-After` on a 429. A fixed window is not smooth (a client can send its limit at the end
  of one minute and again at the start of the next); a sliding window costs a list per key and buys
  nothing for a read API of this size.
- Wrong keys are counted per address, and the count only ever applies to a request that **fails** to
  authenticate with a key that does not exist: after twenty in a minute, the next wrong key is a 429
  (`cause: wrongKeys`). A right key is never held back by it. The first version checked the counter
  before looking at the key, and a review showed why that is wrong: behind a reverse proxy without
  trust-proxy every client has the proxy's address, so twenty wrong keys from anyone locked out every
  right key, and a revoked key retrying in a loop locked out its whole address. A revoked, expired or
  disabled key is not a guess (the caller has the secret) and is not counted. The cost is that an
  attacker behind a shared address can keep guessing at twenty a minute, which at 256 bits of secret is no
  gain. The address is whatever Wardarr sees: with `WARDARR_TRUST_PROXY` on, it comes from `X-Forwarded-For`,
  so the throttle is only as good as the proxy's handling of that header (a client that can rotate it
  dodges the throttle, one that can send another address aims it at a victim's wrong keys; right keys are
  unaffected either way). The maps are bounded and swept; when full the oldest half goes, which only loosens the limit.
- A request that is turned away is not counted, so asking again too soon does not lengthen the wait.
- Not persisted: a restart gives everyone a fresh minute.

### Cost

The API calls the services the pages call, and those were measured for pages a person opens. At 100 000
plays and at 1 000 000 (invented plays over a year, 40 accounts, 300 devices), one key, on a laptop-class machine, single request:

| Call                  | 100 000 plays | 1 000 000 plays |
| --------------------- | ------------- | --------------- |
| key check (scrypt)    | about 2 ms    | about 2 ms      |
| `/plays` (100 rows)   | 5 ms          | 3 ms            |
| `/people` (30 days)   | 78 ms         | 1.1 s           |
| `/origins` 30 / 365   | 34 / 178 ms   | 0.44 / 2.4 s    |
| `/delivery` 30 / 365  | 36 / 73 ms    | 0.28 / 0.86 s   |
| `/converted` 30 / 365 | 86 / 513 ms   | 0.94 / 4.6 s    |
| `/devices` (30 days)  | 71 ms         | 0.5 s           |
| `/delivery/moved`     | 58 ms         | 0.56 s          |

All of them run on the server's one thread. A page is opened by a person; a script is not, and a script
that asks for the year view every second would keep a large install busy for good. So the limit is a
budget, not a count: the reports cost 10, and the lowest limit a key may have (10) allows one a minute.
The first two lines and the live streams are indexed reads and cost 1. The key check is one primary-key
lookup and one scrypt (about 2 ms of the one thread, the same for an id that does not exist, so the time tells nothing; a flood of wrong keys costs that much each before the address limit answers 429, so a front proxy's own rate limit is the place to cap a flood). Two more rules keep a newcomer and the server both safe. The cost is taken in two
steps: one request when the key is checked (so a 403 for a missing scope costs 1), the rest once the
input is known to be valid (so a mistyped `days` costs 1, not a report). And because 50 keys at 600 a
minute and a cost of 10 could still keep the one thread busy for a minute at a time (1.07 s a
year-long report at 200 000 plays), the calls that cost 5 or 10 also draw on **a budget of 120 units a
minute shared by every key**. A call takes its cost times a weight for its range (1 for 7 and 30 days, 2
for 90, 4 for a year), because a count of calls is not a count of work: twelve reports of a month or three of
a year, then 429 `cause: busy` with `Retry-After` for whichever key asks next. Both budgets are looked at
before either is debited, and a turned-away call gives back the request the key check took, so a key told
the server is busy keeps its minute (a first version debited the key first and a key retrying against a
busy server lost its whole minute). The ceiling on a large install: a full budget is about 15 seconds of
thread time in a minute at a million plays (1 to 5 s a year-long report, measured above), about 2 seconds at
a hundred thousand. A memo of report answers was left out here too: the budget bounds the work without rules
for when a merge or a setting changes an answer, and Origins already has its own. `/plays` reads by id (`id < cursor order by id desc limit n+1`): flat at any size,
and a cursor never skips or repeats a play. The in-memory lists (`/people`, `/devices`) are paged after
the service has built them, so a page costs the whole list; that is why they are reports. A cache of
answers was left out on purpose: a key's own cost budget already caps the work, and a cache would need
rules for when a person's merge or a setting changes it.

### Retention

The table has no log and nothing grows with use. `api_keys` is bounded by the 50-key limit; a row lives
until an admin removes it. No rollup. Migration **0023** adds the table and an index on the owner (the
number is the series' assignment; the migration changes no existing table, so it runs on an existing
install without touching data).

### What each scope reaches

| Scope            | Reaches                                                                 | Never                                               |
| ---------------- | ----------------------------------------------------------------------- | --------------------------------------------------- |
| `sessions:read`  | live streams, plays: account names and titles (personal)                | server device ids, artwork links, control actions   |
| `usage:read`     | places (rounded to about 1 km), delivery, conversions, reasons          | names, addresses, the person behind a place         |
| `people:read`    | people, their accounts, devices, data moved                             | addresses (they need `addresses:read`)              |
| `addresses:read` | `address` and `addressForm` on live streams; `addressCount` on a device | an address the play does not keep (plays have none) |

Two things the pages show an admin are **left out of version 1** on purpose: stream control (it writes) and
the pairs of far-apart plays on the origin map (an inference about a person; the signals feature will give
it its own scope, with its own explanation, when it exists).

### Versioning and deprecation

**The version is in the path (`/api/v1`).** Alternatives, argued: a header or content negotiation is
invisible in a log, a bookmark and a curl line, and a default has to be chosen for a client that sends
none, which is a silent upgrade later. A date-pinned version (a version per key, moved by the server's
age) needs a pinning mechanism, a record of what each date meant and per-key compatibility code for ever;
it is what a large public service needs and this is not one. A path is what a person reading a script
can see and what a reverse proxy can route.

**Version 1 only grows.** Allowed inside it: new endpoints, scopes, fields, query parameters and values
of an open string (a reason, a platform). Not allowed: removing or renaming a field, changing a unit or
what a value means, making an input stricter, adding a required input, turning a 200 into an error.
Clients are told to ignore what they do not know; the document says so. The answers' units are in the
field names (`...Ms`, `...Kbps`) and in `.describe()`, so a unit cannot silently change without the
document changing.

**Deprecation.** A route that is going away keeps answering for at least twelve months from the release
that announces it, and says so: `Deprecation: true` and `Sunset: <date>` on every answer, `deprecated:
true` and the date in the document, and a line in the release notes. A deprecated route is declared with
`deprecated: { sunset }` in its definition, so the header and the document cannot disagree. A breaking
change is a new version, `/api/v2`, served next to version 1, which is kept for at least twelve months
after version 2 first ships. Twelve months because a script that runs on a home hub is looked at once a
year, not once a month. Nothing is deprecated yet; the mechanism is in the definition, and a test checks the headers and the
document's mark.

### The document and a reference page, but no try-it

`GET /api/v1/openapi.json` is OpenAPI 3.1, **public**: it is built from the code, is the same for every
install, and holds no data (a test checks it contains no name of a server). It has no key because the
person writing a client reads it before they have one, and because every route in it already needs one.
It is the single public API route, listed in the route-security test next to the others. The guide renders
the same endpoints by hand in a table; a test fails when they differ. **Settings → API reference**
renders that same document by hand (no new dependency): endpoints grouped by the scope they need, each
with its parameters, the fields of its answer, its errors, what it costs of a key's limit, and a curl
line with the real address of the install and `$WARDARR_KEY`. It reads the public document and shows;
there is **no try-it**, because a button that sends the request would put a key in the browser (and in
the demo). The commands are for a shell, where the key is read with `read -rs` and stays out of the
history. Any explorer that reads OpenAPI opens the same document for people who want to try calls.

### Errors

The body is `{ error, details }`, the same as the rest of Wardarr, with codes that do not change
(`insufficientScope`, `tooManyRequests`, `keyRevoked`, `keyExpired`, `ownerDisabled`, `invalidCursor`).
`invalidInput` says, per field, what is wrong and what is allowed
(`details: [{ path, code, message, allowed? }]`), never the value sent; the document types every `details`
shape and lists, per route, only the codes it can answer (a 403 only where a scope is named, a 404 only
where something is looked up) and the `RateLimit-*` and `Retry-After` headers. A 401 for a key that was
not found carries `details.hint`: where a key goes (the header names, or that an address is not read),
never what was sent. The reason a key is refused (revoked, expired, owner disabled) is told only after the whole secret
matched, so it tells nothing to someone guessing. A path under `/api/v1` that does not exist answers 401
without a key, so a stranger cannot learn what exists, and 404 with one.

### Names

Version 1 only grows, so a name chosen wrongly is a name for good. The rules, applied before the first
release: a quantity says its unit (`...Ms`, `...Minutes`, `...Kbps`, `...Bytes`); the identity of a
thing is `id` everywhere (a live stream's `id`, a moved-data row's `id`), a server is `serverId` and
`serverName`; a start of a range is `since`; a time is `format: date-time` and a day `format: date` in
the document. Where the services call the same thing by two names, the API picks one and maps it, which
is what the allowlist schema is for.

## What this leaves for the next features

A later feature (live TV and music, signals, standing, violations, rules) adds a row to `SCOPES`, a module
under `api/v1` and a line to `MODULES`; the guide has the steps (_Add an endpoint to the API_), and the
tests fail if a route does not need a key, a scope is not in the document or the guide, or an endpoint
exposes a field its schema does not name. Nothing outside those three places changes.

Not built, and why: **write endpoints** (version 1 is a read API; a write needs its own confirmation and
audit story, as stream control has); **keys for normal users** (no user-level data to read yet);
**per-key address allowlists** (a leaked key is revoked, and an allowlist is what breaks a roaming script
for one user in a hundred); **webhooks out** (Wardarr's rule is that it does not call out unprompted;
rules and automations, feature 15, is where an outgoing call belongs); **a request log** (it would be
the one table here that grows with use, and what it records is exactly the personal data the scopes keep
apart).
