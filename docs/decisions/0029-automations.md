# 0029: Rules and automations

Status: accepted

Numbering: migration 0027 (`0027_automations`); this record is 0029. It builds on signals
([0026](0026-signals.md)) and on live sessions and stream control ([0018](0018-live-sessions.md)).
Features 13 (standing) and 14 (the violations log) add triggers to the registry described below; this
change does not depend on either.

## The question, and where it lives

"When this happens, tell me, ask the player to do something, or stop the stream" is a decision about
people and streams, so the page is a tab of **People**: People → Automations, the fourth after People,
Devices and Signals. Admins only, with a media server connected, like the three before it: a rule is
written about named people and can act on what they are watching.

This **departs from [0014](0014-watching-and-people.md)**, which put Rules on Home "because they are
first a status view of what fired". The reasons it no longer holds:

- **Home** answers "is everything fine, and what do I need to do?" for the whole stack. A rule that
  messages a player is not a status; it is a standing instruction, and putting it among the issue
  list invites reading "Rules" as "the things Wardarr found", which is what Signals is.
- **Settings** is where Wardarr is configured. A rule is configured, but it is also reviewed (what did
  it do last week?), and a page of settings has no room for a log, a test and a chart that are most of
  this page. The _limits_ and the master switch are the only settings in it, and they sit on the page,
  not in Settings, so nobody turns a rule on in one place and finds its limits in another.
- **Watching** is about now (who streams, how it reaches them). A rule is about people over time, and
  it is read next to the thing that tells you to write one: Signals is one tab to the left.
- **A place of its own** would be a fifth place for one page (0014: a page is a tab, not a place).

What "Rules ... show up as an issue, so triage stays in one list" meant in 0014 is not built: a firing is
a log row on this page, and the notification it sends is the alert. An issue is for something a
service reports; a rule that fired is not one. 0014 and `DESIGN.md` are updated to say People holds it.

## The obvious implementation, and mine

The obvious implementation is an "if X then Y" table: a trigger, an optional filter, an action, a
toggle, run on every event, with a free choice of actions (including "disable the user" or "ban"),
and a log line when it fires. It is quick to build and it has four ways to hurt someone: a typo in a
filter fires it at everyone; there is no way to know what it would do before it is on; a loop (an action
that causes the event that fires it) or a flood (one bad hour) repeats until someone notices; and an
action that cannot be undone (a locked account, an ended stream) happens on the first sight of a weak
finding.

Mine is **a closed list of actions, three modes, a test on the history, and a log that is also the
limiter**:

- Actions are `notify` (the existing channels), `message` (text on a live stream) and `end` (end a
  stream, with a reason the viewer reads). The list lives in `@wardarr/core` and is checked on every
  write: there is no action that touches an account of a media server, so no rule can lock a person
  out, change access or delete anything. "Disable the account" is not a setting to be careful with; it
  does not exist.
- A rule has a **mode**: `off`, `watch` ("Watch only") or `act` ("Act"). It starts in `watch`: it
  matches events and writes what it _would have done_ to the log, and does nothing else. A rule that can
  reach a player (it has `message` or `end`) can only be turned to `act` after it was **tried over at
  least 30 days** with exactly what it says now, **no more than a day ago**, and after an explicit
  confirmation in a dialog that shows the sentence and the test. The server stores the hash, the time and
  the days of the last test of the saved rule (the request names the rule, so a test of something else
  counts for nothing). The confirmation carries the hash the admin was shown, and the server answers 409
  `ruleChanged` when the saved rule is another one by then (another tab edited it). Any edit that changes
  what it says (not its name) clears the test and puts a rule that can reach a player back to `watch`; a
  rule edited to B and then back to A is not tried again by that, because the test was cleared on the way.
  A rule that only tells you may be turned on at once: the worst it can do is a message to a channel, and
  the channel has its own limit.
- The rule reads as **one sentence** ("When a stream starts and the person has 3 or more streams open,
  send the player “…”"), in the admin's language, built from what the rule says, never from a second
  copy. The form shows the sentence above the fields and updates it as they change.
- **The log is the limiter.** Every firing, held or watched is a row (`automation_runs`) with its cause
  and result, written _before_ the action runs; the cool-down, the daily cap and the hourly caps count
  rows. There is no separate counter that can disagree with the log, and a crash between "decide" and
  "act" leaves the record, not a silent action.

## Safety, one by one

| Risk                                | What prevents it                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A rule does something nobody asked  | A new rule is `watch`. Turning on what can reach a player needs a test of this very rule (hash, 30 days or more, at most a day old) and a confirmation of that hash. Editing it clears the test and goes back to `watch`.                                                                                                                                                                                                                             |
| Not knowing what it would do        | "Try on the last N days" (7 to 90) over the signals and plays Wardarr keeps, with the rule's own limits: how many would have fired, who, a day-by-day chart, and what was held. It writes nothing. Rate limited, bounded to 20,000 rows.                                                                                                                                                                                                              |
| A firing nobody can explain         | Each row has the cause (signal and confidence, or title, server and delivery), the person, the result of each action ("Told 2 of 2 channels", "The stream had already ended") and, for held ones, why. Rows are kept 90 days (7 to 365).                                                                                                                                                                                                              |
| A flood from one person             | Cool-down per rule and person (default 60 minutes) and a daily cap per rule (default 10). Held firings are folded into one row with a count per person, rule and hour, so a flood is one line, not a thousand.                                                                                                                                                                                                                                        |
| A flood across rules                | Hourly caps over all rules: 30 actions, and 3 for endings. Past them a firing is logged as held, never queued for later.                                                                                                                                                                                                                                                                                                                              |
| Everything at once                  | The master switch ("Automations are on"): off means no rule looks at anything and nothing is written.                                                                                                                                                                                                                                                                                                                                                 |
| Acting on a finding the admin knows | A signal marked **expected** never fires: the status is read when the rule acts, not when the signal was raised (it can have been marked in between). A rule that starts on "a signal is raised" also ignores a finding last seen more than 6 hours ago: history never fires.                                                                                                                                                                         |
| Ending a stream on a weak finding   | `end` needs a stated **reason**, shown to the viewer before the stream stops. It never ends a stream on a first, `low`-confidence signal unless the rule says "also when I am not sure" (`allowLow`); the safest trigger is "I confirm a signal", a human decision. Endings also have the stricter hourly cap.                                                                                                                                        |
| Ending the wrong stream             | `end` and `message` go through the same code as the Now page (`LiveService.act`): the stream must still be the one meant (same session, same title), the player must take commands, the audit row says "Automation: <rule>". For a signal the target is the newest of its streams that still runs; if none does the result says `noStream`.                                                                                                           |
| A loop                              | No action is an event. `notify` writes a notification, `message` and `end` call the media server; none writes a signal, a status or a play, so no rule can start another. The one way back is a player that starts again after an ending, and the cool-down and the daily cap bound exactly that.                                                                                                                                                     |
| Touching accounts                   | There is no such action (above). The route table has no route that names a media-server user, and a test says so.                                                                                                                                                                                                                                                                                                                                     |
| A person is merged or forgotten     | Rules keep person ids. A merge moves them; a rule about the person who stays is about more accounts than the admin confirmed it for, so it goes back to `watch` and untested. Forgetting a person deletes their log rows and removes them from the rules that named them: a rule left with nobody is **turned off**, so it never widens to "everyone"; one that names others goes back to `watch` (untested) if it was acting and can reach a player. |
| Secrets and addresses               | Rows hold titles, server names, delivery and a person. Never an address, a device id or a token. The notification text carries a link into Wardarr, not evidence.                                                                                                                                                                                                                                                                                     |

A rule is judged on an event **once**, in a queue of at most 200 (more are dropped and the page says how
many), one at a time. Between the actions of one firing the rule is read again: if it was edited, turned
off, or the master switch went off while an earlier action waited, the remaining actions are not done and
the log says `stopped`. An ending counts as an ending (the log's `ended`, and the hourly allowance) only
when the request to end it was really made: a refused one (no stream left, a player that takes no
commands, a stream that changed, another action still running on that stream, a media server that could not
be reached so nothing was sent) does not use the allowance. Delivery is judged when Wardarr first reads a stream: a stream that starts direct
and is converted a minute later is "direct" for the rules, and the page says so next to the field.

## Triggers are a registry

`AUTOMATION_TRIGGERS` in `@wardarr/core` lists what can start a rule: `signalRaised`,
`signalConfirmed` (an admin confirmed a signal) and `streamStarted`. Each trigger has the fields it
reads (`conditions`), a matcher in `automationMatches` and a sentence. Adding one means a line in the
list, a branch in the matcher and one event passed to `AutomationsService.handle(event)`; the log, the limits,
the test and the sentence already work on any event. **Feature 13 (standing)** will add "a person's
standing changed" and **feature 14 (the violations log)** "a violation was recorded", and an action
"record a violation" can join the closed list the same way. Nothing here reads either, and the tables do
not reference them; their records are expected to bring their own trigger.

## Data model

Three tables, migration 0027:

| Table                 | Rows                             | Written                                  | Kept                                                                                     |
| --------------------- | -------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------- |
| `automation_rules`    | at most 50, one per rule         | when an admin saves, turns on or off     | until deleted; deleting a rule deletes its log                                           |
| `automation_runs`     | one per firing; held ones folded | at most once per matching event and rule | `keepDays` (default 90, 7 to 365), at most 20,000 rows; the daily prune deletes the rest |
| `automation_settings` | one                              | when an admin saves the limits           | for good                                                                                 |

`automation_runs` is indexed by time and by `(rule, person, time)`, the two reads the limiter and the
page do. An idle install pays nothing: the only timer is the daily prune, and the stream hook is a listener on a
write the history already makes.

## Cost

- An event is matched against at most 50 rules in memory (pure functions), and each acting rule costs two
  indexed reads (last firing of the person, firings in the day) and the hourly count. No matcher reads
  the plays. A started stream is the one exception, once per stream, not per rule: building the event reads
  the streams that are open now (one indexed read of the plays that have not ended) to count what the person
  and the server have open.
- The page is one read: the rules, the last 25 rows and a 30-day count grouped by day and outcome.
- A test reads at most 20,000 signals or plays of the chosen days, newest first, groups them in memory and
  says `partial` with the date it reached when it had to stop. Over a year of plays on a small NAS it is a
  few indexed reads; it is rate limited to 20 a minute.
- The log is capped at 20,000 rows and pruned daily, so it cannot grow without a bound even if
  `keepDays` is raised.

## Privacy and access

Every route is admin only and declares `access: 'admin'`; a test calls each as a user and as nobody, and
checks the route table. The notification a rule sends names the person and the rule and links to
Wardarr; it carries no address and no evidence. A message to a player is text the admin wrote, capped at
200 characters on one line, so a rule cannot send anything the Now page could not.

## Honest limits

- Delivery is judged when a stream is first read, and a person's open streams are counted then. A client
  that reports its method late looks "unknown", which matches neither "converted" nor "direct".
- A test uses the signals and plays Wardarr keeps now; what was decided later (an admin marked a signal
  expected after it was raised) and the limits over all rules are not in it, and it says so.
- For a stream the test judges delivery by the play's final method, which is what Wardarr keeps; live
  judges it by the first read of the stream. A stream that starts direct and is converted a minute later
  is "converted" in the test and "direct" for the rule. For signals the test reads the newest rows first,
  so when it had to stop, `coveredFrom` is the date of the oldest row it really looked at.
- A test is good for a day, and only a test that really covered 30 days or more counts for turning a rule
  on: a week of history is not enough to know what a rule does to a player. What is stored is the span it
  covered, `min(days asked, days since coveredFrom)`: a test that had to stop at its newest 20,000 rows covers
  only back to the oldest of them, and an install younger than 30 days (judged by its first account, play or
  signal) covers its own age. Such a rule cannot be turned on yet, and the dialog says how many days there are;
  a rule that only tells you needs no test.
- The hours condition uses the time zone of the admin who wrote the rule, as a fixed offset: it does not
  follow the change to summer time.
- The signal triggers act on a signal Wardarr raised in the last 6 hours; a pass that is late does not
  fire on what is already history. A rule that waits for "I confirm" has no such limit, a person decided.
- Not built: exporting and importing rules as text, and an undo window ("turn it off within a minute and
  discard its last firings"). Rules are few, the log shows what happened, and turning a rule to
  "Watch only" is the undo.

## Numbers

Migration 0027 (`0027_automations`, journal entry 26) is chained from the standing snapshot (0026). The SQL
file is self-contained and does not depend on a number; if another migration lands first, rename the file
and the snapshot, set the journal tag, regenerate the snapshot with `pnpm --filter @wardarr/server
db:generate` so it holds every earlier table, and run `drizzle-kit check`.
