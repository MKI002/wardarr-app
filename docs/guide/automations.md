# Automations

**People → Automations** holds rules of the form "when this happens, and it matches, do this". It is for
administrators only and appears with People once a media server is connected. A rule can tell you,
show a message on a player that is playing, or end a stream. It cannot lock or change a person's account
on a media server: there is no such action.

A new rule **only watches**. It writes to the log what it would have done, and does nothing. You turn it on
yourself, and for a rule that can reach a player you see what it would have done on the last 30 days first.

## The page

The page opens with one sentence ("Rules acted 12 times in the last 30 days.") and a chart of the days.
Each column is a day; Tab goes to the chart and the arrow keys, Home and End move along the days, and each
day says how many times rules acted, would have acted and were held back. Under it:

- **Rules**: each reads as a sentence, with a small chart of its own month, when it last fired and
  three choices, **Off**, **Watch only** and **Act**. A rule in Act that can reach a player says so on its
  row ("Can end streams", "Can message players").
- **Latest firings**: what fired, for whom, what caused it and what happened. Six lines first, **Show more**
  for the rest, and a choice of one rule's firings.
- **Limits over all rules, and what is kept**: the hourly limits and how long the log is kept.

The switch at the top, **Automations are on**, turns every rule off at once. Off means no rule looks at
anything and nothing is written to the log.

## Writing a rule

Choose **Add a rule** and start from a template or from nothing:

| Template              | What it does                                                               |
| --------------------- | -------------------------------------------------------------------------- |
| Far apart             | Tells you when a person is seen in two far-apart places                    |
| Over the limit        | Asks the player to close a stream when a person has more open than allowed |
| A third stream        | Asks the player to close one when a person starts a third stream           |
| End it once I confirm | Ends the stream, with a reason, after you confirm a signal                 |
| Converted at night    | Tells you when a stream is converted between chosen hours                  |

A rule has three parts, and the form shows the sentence they make above its fields.

**When** (what starts it):

- _A signal is raised_: a signal from [Signals](signals.md) is new or comes back. One last seen more than
  6 hours ago is history and never fires. One you marked as expected never fires.
- _I confirm a signal_: you confirmed one in Signals. A person decided, so this is the safest way to end a
  stream.
- _A stream starts_: Wardarr sees a stream it did not see on the last look.

**Only if** (all of these must hold; leave it empty for "any"):

- For a signal: which detections, and how sure Wardarr is (any, medium or more, high).
- For a stream: how it reaches the player (any, converted, direct), how many streams the person has open
  (the new one counts), how many the server has, and the hours of the day (across midnight, in your time
  zone as it is now; it does not follow the change to summer time).
- For both: only these people. Nobody chosen means everyone.

**Then** (up to three actions, each once):

- _Tell me_: sends your notification channels a message with the rule's name, the person and a link into
  Wardarr. Choose channels or leave it empty for all that are on.
- _Send the player a message_: one line of up to 200 characters, shown on the player, which keeps playing.
- _End the stream_: needs a **reason**, which the viewer reads before the stream stops. A message and an end
  cannot be in one rule, because ending shows the reason anyway.

For a signal the rule acts on the **newest of its streams that is still running**. If none is, nothing is
done and the log says so. A rule never ends a stream on a first signal of low confidence unless you tick
_Also on a first signal I am not sure about_.

## Trying a rule, and turning it on

**Try on the last 30 days** (7 to 90) replays the rule on the signals and plays Wardarr keeps, with its own
limits: how many times it would have acted, for whom, which were held back and why, and a chart by day. It
writes nothing and does not touch a stream. It cannot know what you decided later, or the hourly limits
over all rules, and it says so.

A rule that can reach a player (message or end) needs a test that really covered 30 days. A new install,
or a test that had to stop at its newest 20,000 plays, covers less: the dialog says how many days Wardarr
has, and the rule can be turned on once there are 30. A rule that only tells you needs no test. It is
turned on in a dialog that tries it again over 30 days,
shows the sentence and what it would have done, and asks you to confirm. The test is good for a day, and
the confirmation is for the very rule you were shown: if it was changed in another window meanwhile, it
is not turned on and you are asked to try it again. If you change what it says afterwards it goes back to
**Watch only** and has to be tried again, even if you change it back, because what was tried is not what it
does now. Renaming does not count. A rule that only tells you can be turned on at once.

The switch at the top does not forget what rules were set to: turning automations on again lets every rule
that is in **Act** act again, so Wardarr asks how many first. While they are off the rules and the chart
are dimmed and the page says "Nothing acts.".

## Limits

Every rule has two limits you set, and there are two over all rules:

| Limit                            | Default | What it does                                            |
| -------------------------------- | ------- | ------------------------------------------------------- |
| Quiet for the same person for    | 60 min  | After a firing for a person, the rule is quiet for them |
| At most this often a day         | 10      | The rule fires no more than this in 24 hours            |
| Actions per hour, over all rules | 30      | Past it, a firing is logged as held back                |
| Endings per hour, over all rules | 3       | The same for ending streams                             |

Firings that are held back are written once, with a count, per person, rule and hour, so a flood is one
line. They are never kept to be done later.

## The log

Each line says what fired (the rule, the person, how long ago), the cause (the signal and how sure Wardarr
was, or the title, server and delivery of the stream), and what happened: _Told 2 of 2 channels_, _Asked
Jellyfin to show the message_, _The stream had already ended_, _Not ended: a first signal Wardarr was not
sure about_. For a rule that only watches it says what it would have done. The log holds no address. It is
kept 90 days by default (7 to 365) and never more than 20,000 lines. Deleting a rule deletes its lines.
What a rule did to a stream also shows in the audit of [Now](watching.md) as "Automation: <rule>".

## When people change

Merging two people moves what their rules say to the one who remains. A rule about the person who
remains is now about more accounts than you tried it on, and a rule that was acting and can reach a player
goes back to **Watch only** and has to be tried again. Forgetting a person deletes their log lines and
removes them from the rules that named them. A rule left with nobody is turned off, so it never widens to
everyone; one that names others goes back to **Watch only** if it was acting and can reach a player. A rule
that only tells you keeps going.

## For developers

**Store** (migration 0027): `automation_rules` (name, `mode`, `trigger`, `conditions`, `actions`, limits,
`hash`, `previewed_hash`, `previewed_at`, `previewed_days`, who turned it on and when), `automation_runs` (the log: `outcome` `fired`,
`watched` or `held`, `cause`, `results`, `count`) and `automation_settings` (one row).

**Registry** (`@wardarr/core`, `automations/`): `AUTOMATION_TRIGGERS`, `AUTOMATION_ACTIONS` (a closed list),
`normalizeAutomation` (what a rule may say), `automationMatches(event, definition)`, `limitFor`,
`simulateAutomation(events, definition, limits)` (the test) and `automationHash`. An event is a signal
raised or confirmed, or a stream started.

**Adding a trigger** (features 13 and 14 will): add its id to `AUTOMATION_TRIGGERS`, the event it carries to
`AutomationEvent`, the conditions it reads to `normalizeConditions` and `automationMatches`, and its words
to `automations.json` in both languages (`sentence`, `form.trigger`). Call
`AutomationsService.handle(event)` where it happens (it queues the event; rules are judged one at a time). The log, the limits, the test and the sentence need
nothing else. Add tests next to `packages/core/test/automations.test.ts`.

**Hooks**: `StreamHistoryService.onStarted` (plays opened by a poll), `SignalsService.onRaised` and
`onStatus`. Actions: `NotificationService.automation`, and `LiveService.act` for message and end, with the
same checks and audit as the Now page.

**API** (all admin): `GET /api/automations`, `GET /api/automations/runs`, `POST /api/automations`,
`PUT /api/automations/:id`, `POST /api/automations/:id/mode` (`{ mode, confirm, hash }`: the hash of the
tried rule, 409 `ruleChanged` when it is not the saved one), `DELETE /api/automations/:id`,
`POST /api/automations/preview`, `PUT /api/automations/settings` (a partial body keeps what it does not
name).
