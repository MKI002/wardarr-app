# Wardarr design guide

This guide is binding for every change to the web UI. A new page, panel or
widget follows it from the first commit; a change that breaks one of the rules
below needs a good reason in the pull request.

Wardarr is a night watch for the media stack: the guardian ("Schildwache")
keeps an eye on everything so the person doesn't have to. The UI is calm and
plain. It answers the question a person came with, says what to do next, and
keeps everything else one click away.

Version 2 of this guide came out of a full review in which three independent
reviewers scored every page, control and animation. Their most common
findings shape the rules below: the same fact shown three ways, status colours
on things that are not problems, small counts drawn as rings, pages six
screens long, and words nobody outside the project understands.

## Principles

1. **One question per page, answered on the first screen.** At 1440 × 900 the
   answer is visible without scrolling. It is a sentence first ("2 downloads
   are stuck."), a number or picture second.
2. **Every fact once.** A number, state or date appears once per page. The
   home page links to details instead of repeating them. If two places show
   the same count, they count the same way.
3. **Short pages.** A page (or a tab inside it) is at most two screen heights
   and about 300 visible words at 1440 × 900. More goes into a detail panel,
   a tab or a "Show all" list.
4. **Quiet by default, loud for problems.** Healthy things are drawn in
   neutral colours. Green, amber and red appear only where something needs
   attention or just recovered. A problem shows its severity once (an icon
   and a word), not as a stripe, a tile and a pill.
5. **Plain words.** Name things by what they do ("Auto search", not
   "Hunting"). A term that needs explaining gets a one-line explanation where
   it appears, and the same word in every place (see _Words_).
6. **Status apart from settings.** What happened and what is wrong come
   first. Rules and switches live in their own tab or panel, never between two
   charts.
7. **Draw only what a sentence can't say faster.** A chart must make a
   difference visible: its scale fits the real values, its labels never
   overlap, it has units and a time frame. "3 of 4" is text, not a ring.
8. **Nothing waits for an animation, nothing moves for no reason.** Motion
   shows a change or something live. It never decorates and never loops
   unless the thing it shows is running.

## Places and pages

Wardarr has eight places, one per question a person opens it with. A place
can hold several pages. Settings sits apart at the bottom of the sidebar. Where
the places are heading, and why, is in
[decision 0013](decisions/0013-calendar-and-tdarr-move.md) and
[0014](decisions/0014-watching-and-people.md) and [0018](decisions/0018-live-sessions.md).

| Place     | Question                                          | Pages                                                                         |
| --------- | ------------------------------------------------- | ----------------------------------------------------------------------------- |
| Home      | Is everything fine, and what do I need to do?     | Overview, Issues, Service map                                                 |
| Discover  | What can I ask for, and when does it arrive?      | Browse, Requests, Calendar                                                    |
| Watching  | Who is watching what, and how does it reach them? | Now, Origins, Delivery (holds Pause while streaming), Live TV, Music, History |
| People    | Who watches, and which accounts are one person?   | People, Devices, Signals, Automations (admins, with a media server)           |
| Library   | What do I have, and is there room?                | Statistics, Catalog, Storage                                                  |
| Quality   | How good are my files, and what does Wardarr do?  | File scores, Auto search, Profile sync, Transcoding, Converted streams        |
| Downloads | What is stuck, and what was kept out?             | Stuck downloads, Blocked files                                                |
| Indexers  | Which indexers are worth it?                      | Status, Compare, Priorities                                                   |

A place that shows only one page to the viewer (Discover without Seerr, Downloads
with only Blocked files) is named after that page and takes its icon, so
nobody has to guess what "Discover" hides. A place whose only page has the place's
own name keeps it. Phones rank the bottom bar by the place, not by that name.

**One name per page.** A page is called by its `ui.tabs.<id>` name in the
tab row, the palette, the browser title and in running text, in both
languages. Product names (Tdarr, TRaSH Guides, Prowlarr) appear only where
the text is about that product. The place's name (`ui.hubs.<id>`) is the
title on every page of the place.

The sidebar lists the places without section headings; it folds to an icon
rail, remembered per browser. The place list never waits for data: while
`/api/capabilities` loads or fails, the sidebar, the place tabs and the place
title show the last known list (or every place), so the frame and the titles
stay the same in every state. Phones get a bottom bar with the four most used
places (`PHONE_PRIORITY`), in the sidebar's order, and "Menu", a sheet that lists single-page places
as rows and the others as a heading without an icon over their pages (each
page with its icon, one left edge), so no target appears twice. The sheet is a
step in the history: Back closes it. The Menu tab says which place is open
when it stands for one. `Ctrl K`, `⌘K` or `/` opens the command palette (not on
top of another dialog; pressed again it closes): grouped under places,
Settings and Connections before anything is typed, and as "Place › Page"
results when searching, with the current page marked. A count badge sits on
the place and again on the tab of the page it counts: it counts warnings and
critical issues (the "To do" view of Issues; notes wait under "Notes"), is a
soft amber for warnings and solid red when something is critical, and in the
full sidebar is a pointer shortcut to the list it counts (no second tab stop:
the row already says the count). The background glows stand still.

Adding a page:

1. Add the tab to `TABS` in `apps/server/src/overview/routes.ts` (who may see
   it and which capability it needs).
2. Put its id into a place in `HUBS`, its path into `TAB_PATHS` and a 24 px
   stroke icon into `ICONS` in `apps/web/src/components/nav/model.tsx`. A tab
   without a place still shows up, as a place of its own at the end.
3. Add `ui.tabs.<id>` (its one name) in English and German, and a few search
   words for the palette in `SYNONYMS` (`nav/CommandPalette.tsx`), including
   any old name of the page.

Prefer a new tab in an existing place over a new place. A new place needs a
question none of the others answers.

## Page anatomy

From top to bottom:

1. **Header**: the shell (`PlaceHeader` in `nav/HubTabs.tsx`) draws the
   place's name as the title and its pages as an underlined tab row. It sits
   outside the page transition, so it never moves, fades or loses focus while
   the pages of a place change. The page's `PageHeader` adds its actions
   beside the title (range, refresh, one primary action; under the tabs on a
   phone) and at most one plain sentence under the tabs. A quiet line there
   is only for facts about the data (a date, "62 files checked"), never a
   slogan. Pages outside a place (Settings, an unknown address) draw their own
   title with the same look, and Settings its sections with the same tab row.
2. **The answer**: one block that answers the page's question in a sentence,
   with up to three supporting facts or one chart. It is the only emphasised
   block on the page.
3. **What to act on**: a list of the things that need the person, each with
   its one action. Empty when nothing does, and then it says so in one line.
4. **Everything else**, in sections with a sentence-case heading
   (`SectionRule`, 18 px), shortest and most used first. Card titles are one
   step below (`SectionTitle`, 16 px); muted text is only for captions.
5. **Details** open in a side panel (`Drawer`) or a "Show all" list, not by
   making the page longer.

Navigation and filtering never look alike: pages and the views inside a page
are underlined tabs (`Tabs`), filters and settings are a `Choice` pill track. The one
exception is a page's own sub-views under the place tabs (for example Overview / History / Settings on
Stuck downloads): they use `Tabs` with `variant="pills"` so they never look like a second place tab row.
These view pills are separate outlined pills, the chosen one with an accent outline and tint; a `Choice`
is one grey track whose chosen option is a raised fill. So a view and a value never look alike, and two
bars of the same look are never stacked: a range or filter sits in the card it filters, not beside the views.
A page with settings shows them in such a Settings view, saved through the `SaveBar` with the leave guard
(`LeaveGuard`: "Leave without saving?" with "Keep editing" and "Leave", the one wording everywhere). The
accent ring means keyboard focus only. A row of tabs, pills or chips that does
not fit a phone scrolls sideways, and the edge with more fades (`useEdgeFade`).
Views, filters and ranges live in the address (`replace: true`), so a reload
or a link keeps them.

Cards (`Card`) hold things that belong together or that you can act on. Do not
put every section in a card, do not nest cards, and do not stretch a card to
match its neighbour's height (`items-start` on grids). Two exceptions share their
height (`items-stretch`, `h-full`): a pair of cards that answer one question side by
side (Home's "Needs a look" and "Now playing"), and a grid of cards of one kind with
an action at the bottom of each (the connection cards of Profile sync), so the
actions line up. Use `bg-surface-2` blocks inside a card.

**Setting rows** follow one rule: the label and its description on the left,
the `Toggle` at the right edge of the row (`wide`), in a card or a dialog alike.
All switches of a page then form one column at the card edge, and a switch
never floats in the middle of a card.

- **One padding**: every card has 20 px inside (`Card`'s own `p-5`). A list
  card that runs its rows edge to edge is `!p-0` and gives each row 20 px
  (`px-5`); nothing uses 28 or 40 px. (`p-0` without `!` loses against
  `p-5`, which is how a 40 px inset happens.)
- **Headings**: one card, its title inside it (`text-base` semibold, as
  `SectionTitle`). Several cards of one kind (the nodes of Tdarr), one
  `SectionRule` above them. A heading never sits above a single card.

## Tokens

Colours live in `apps/web/src/app.css` as CSS variables, defined for both
themes. Never use a literal colour in a component.

| Token                                          | Use                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| `--bg`, `--surface`, `--surface-2`, `--border` | page, cards, tracks and quiet fills, hairlines                         |
| `--text`, `--muted`                            | primary and secondary text                                             |
| `--accent`                                     | selection, focus, links, the primary button, a single highlighted mark |
| `--ok`, `--warning`, `--critical`, `--info`    | status **text** (badges, labels), only for actual states               |
| `--warning-mark`                               | warning as a **mark** (dots, bars); brighter than the text colour      |
| `--critical-fill`, `--critical-contrast`       | a solid deep red (the confirming Delete button) and the text on it     |
| `--*-bg`                                       | tinted backgrounds for status badges and icons                         |
| `--glow-opacity`                               | strength of the ambient night glow behind the app                      |

- Magnitudes (counts, sizes, speeds, plays) are neutral or accent, never a
  status colour. A CPU at 88 % is a number, not a warning, until a rule says
  it is one.
- Healthy rows carry no colour and no "Fine" pill. Mark the exceptions.
- Text meets WCAG AA (4.5:1) in both themes; marks meet 3:1 against the card
  surface. Lighter steps of a colour come from `tint(tone, percent)` in
  `components/charts.tsx`. No CSS opacity on content.

## Type

- Page title: `text-2xl` / `sm:text-3xl`, semibold.
- The answer sentence: `text-lg` / `sm:text-xl`, medium. A big number beside
  it uses `BIG_NUMBER` from `dash.tsx` (`text-4xl` semibold, tabular), one
  per page, with its unit or caption under it in `text-sm text-muted`, 6 px
  apart. The facts of the Home strip use the same style; no page has a bigger
  or bolder number.
- **One shape for a number**: the number first, then its caption under it
  ("24 days" / "until it is full on Media"). Never a label above the number,
  never a caption beside it, never a bordered stat tile. Small stats (the
  map's drawer) are the same shape at `text-2xl`, in a `<dl>` grid.
- Section headings between groups: `text-lg` semibold (`SectionRule`).
  Card titles: `text-base` semibold (`SectionTitle`). Nothing else is a
  heading. Sentence case; no uppercase labels with letter spacing anywhere,
  except keyboard keys.
- Body `text-sm`, secondary `text-sm text-muted`, captions `text-xs`.
- Columns of numbers use `tabular-nums`. Numbers carry their unit and time
  frame ("12 grabs in 7 days").

## Building blocks

Use these before writing anything new. They share colours, motion, tooltips
and accessibility.

| Component                   | File              | For                                                                         |
| --------------------------- | ----------------- | --------------------------------------------------------------------------- |
| `PageHeader`, `SectionRule` | `dash.tsx`        | page and section structure                                                  |
| `PlaceProvider`             | `nav/HubTabs.tsx` | the place's title and tab row for `PageHeader` (set by the layout)          |
| `Card`, `Badge`, `Button`   | `ui.tsx`          | grouping, a short state word, actions                                       |
| `StatusChip`                | `ui.tsx`          | the state of a title (dot and word), the same on a poster and a row         |
| `StateLabel`                | `ui.tsx`          | the state of a row in a list: a small dot and a word, grey unless a problem |
| `Disclosure`                | `ui.tsx`          | the one way to fold something away: a quiet line with a caret               |
| `InlineError`, `ErrorMark`  | `ui.tsx`          | a failure: neutral box, red mark, what failed, what to try, Retry           |
| `RouteError`                | `RouteError.tsx`  | a page that broke: in the frame, with Try again and Home                    |
| `Choice`                    | `ui.tsx`          | a small set of exclusive options; the selection slides between them         |
| `Drawer`                    | `Drawer.tsx`      | details of one row or item, from the right (bottom sheet on phones)         |
| `Dialog`                    | `Dialog.tsx`      | a decision that needs confirming                                            |
| `ActionMenu`                | `ActionMenu.tsx`  | the rare actions of a row behind a "more" button                            |
| `InsightRow`                | `dash.tsx`        | "worth a look" rows: icon, sentence, one action                             |
| `IssueIcon`                 | `IssueIcon.tsx`   | what kind of problem an issue is, tinted by severity                        |
| `InstanceChips`             | `dash.tsx`        | picking one instance of a feature                                           |
| `Sparkline`                 | `charts.tsx`      | a trend over time with hover values                                         |
| `Columns`                   | `charts.tsx`      | counts per day or hour, with axis and tooltip                               |
| `SegmentBar`                | `charts.tsx`      | parts of a whole (≤ 6 parts)                                                |
| `BarRow`                    | `charts.tsx`      | a ranked list of items                                                      |
| `StackedArea`               | `charts.tsx`      | parts of a whole over time; optional line, limit and held-back bands        |
| `Funnel`                    | `charts.tsx`      | stages that narrow (searched → grabbed → imported)                          |
| `Heatmap`                   | `charts.tsx`      | when something happens (weekday × hour)                                     |
| `Ridgeline`                 | `charts.tsx`      | the rhythm of a week as one ridge per weekday, on one scale                 |
| `DotHistogram`              | `charts.tsx`      | how long things last: classes side by side, a dot per thing                 |
| `LiveDot`                   | `charts.tsx`      | something running right now                                                 |
| `Guardian`                  | `ui.tsx`          | the logo and empty states                                                   |

Rings, gauges, the radar and rows of key-figure tiles (`KpiCard`) are being
phased out: a ring for "4 of 5" says less than the words, and a row of tiles
repeats the answer above it. Do not add new ones.

### Choosing a picture

| The reader should...            | Use                                                            |
| ------------------------------- | -------------------------------------------------------------- |
| know one current value          | a sentence, maybe with one large number                        |
| see a value against a limit     | a meter bar with the limit labelled                            |
| see how a whole splits          | `SegmentBar`                                                   |
| compare items                   | `BarRow`, largest first, scaled to the range                   |
| compare items on many measures  | a table with in-cell bars, each column scaled to its own range |
| see change over time            | `Sparkline` (trend) or `Columns` (counts)                      |
| see a load against a limit      | `StackedArea` with `line` and `limit` (the dashed upload line) |
| see when something happens      | `Heatmap`, or `Ridgeline` for time of listening or viewing     |
| see how long things last        | `DotHistogram`                                                 |
| see how many get through stages | `Funnel`                                                       |

Never a pie chart, a donut for a count, two y-axes or a generated rainbow.
More than six parts fold into "Other".

### Chart rules

- The scale fits the data. When every value sits between 93 % and 100 %, the
  axis shows 90–100 %, or the chart is the wrong one.
- Labels never overlap and never sit on marks. `scripts/ui-review/capture.mjs`
  reports overlapping text on every page; a new overlap blocks the pull
  request.
- Bars start at the baseline (the left or the bottom), at most 24 px thick,
  4 px rounded at the data end.
- Lines 2 px, area fills about 10 % of the line colour.
- Gridlines are hairlines; label the axis ends and the maximum, not every
  tick. Axes carry units.
- Text in charts uses text tokens, never the series colour.
- Progress is the accent: downloads, plays, processed files. A load meter
  (CPU, memory) is neutral; amber and red only where a rule says the value
  needs a look.
- `StackedArea` with a `limit` draws it as a dashed line, named on the line itself and in the legend (the legend
  swatch is dashed too). A limit more than four times the data is not drawn (it would flatten the data); the
  legend says so. A `line` is the busiest moment of each period, with a dot where it came near the limit (said
  in the readout and the table too); `bands` mark runs of periods under the chart (when downloads were held
  back). A period with no record is a gap, never a zero, and the axis makes room for its longest label. The
  axis ends on 1, 2, 4, 6, 8 or 10 times a power of ten, so its middle tick is round.
- A `Heatmap` cell that was never observed is a dashed outline with no fill, named in the legend: it is not a
  quiet hour.
- A `Heatmap` cell is a low, wide block (16 px high), the map says its answer
  in a sentence above, and the cells have the same keyboard and hover
  readout as `Columns`.
- A `Ridgeline` draws every weekday on one scale, so a ridge's height is an amount; a day with nothing is a
  flat line, not a missing row. A `DotHistogram` says what one dot stands for when it is more than one thing,
  and an empty class keeps its column and its zero.
- Every chart has an accessible name and a hover/focus tooltip where values
  are not printed. One series needs no legend; two or more always get one.

## Words

- Sentence case everywhere, no trailing colons.
- Name features by what they do. The same thing has the same name in every
  place, in both languages:

| Say (en)                                           | Sagen (de)                                         | Not                                                    |
| -------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------ |
| Stuck downloads                                    | Hängende Downloads                                 | Queue Cleaner, Queue                                   |
| download cleanup (what it does)                    | Download-Bereinigung                               | Queue Cleaner                                          |
| Auto search                                        | Auto-Suche                                         | Hunting, Find upgrades                                 |
| Blocked files                                      | Gesperrte Dateien                                  | Gatekeeper, Torwache                                   |
| file blocking (what it does)                       | Dateisperre                                        | the gatekeeper                                         |
| Profile sync                                       | Profilabgleich                                     | TRaSH Guides, Profiles (clashes with quality profiles) |
| Transcoding                                        | Transkodierung                                     | Tdarr (as a title)                                     |
| Converted streams (the page)                       | Umgewandelte Streams                               | Transcode analytics, Transkodierungen                  |
| Pause while streaming                              | Pause beim Streamen                                | Throttling, Playback-aware throttling                  |
| converted for playback (Jellyfin, Plex, Emby)      | für die Wiedergabe umgewandelt                     | transcoded (that word is Tdarr's)                      |
| direct play, direct stream (what reaches a player) | direkt abgespielt, direkt gestreamt                | passthrough, remux                                     |
| video converted, audio converted                   | Video umgewandelt, Ton umgewandelt                 | video transcoded                                       |
| HDR format not supported by the player (the cause) | HDR-Format vom Player nicht unterstützt            | HDR turned into SDR, tone-mapped, umgerechnet          |
| player (an app on a platform, not one device)      | Player                                             | Gerät (that is the device itself), Client              |
| device (one piece of hardware a viewer plays on)   | Gerät                                              | Client, Endgerät                                       |
| conversion load (weighted minutes a week)          | Umwandlungslast (gewichtete Minuten pro Woche)     | CPU load, Serverlast, score                            |
| how a stream was delivered                         | Übertragungsart                                    | Auslieferung                                           |
| Delivery (the page: bandwidth, data moved)         | Übertragung                                        | Auslieferung, Bandbreite (as the page name)            |
| sitting (a run of music, ended by a 30 minute gap) | Hörsitzung                                         | Session (that is a stream), Playlist                   |
| tune-in (one stay on a live channel)               | Einschaltung                                       | Wiedergabe (a play is a film or track), Zapping        |
| channel (live TV)                                  | Sender                                             | Kanal                                                  |
| tuner (what serves one channel at a time)          | Tuner                                              | Empfänger, Karte                                       |
| time listened / time watched                       | Hörzeit / Schauzeit                                | Spieldauer, Laufzeit                                   |
| upload speed (what leaves your network)            | Uploadgeschwindigkeit                              | Upstream, Uplink                                       |
| at home / outside your network / place not known   | zu Hause / außerhalb deines Netzes / Ort unbekannt | lokal, extern, WAN                                     |
| nearly full (85 % of the upload or more)           | fast voll                                          | ausgelastet, saturiert                                 |
| data moved (what a person streamed)                | Datenmenge                                         | Traffic, Datenverbrauch                                |
| up to 2.8 Mbit/s (highest bit rate of a play)      | bis 2,8 Mbit/s                                     | peak, max                                              |
| Service map                                        | Dienstekarte                                       | Stack map, Map                                         |
| connection (a configured app)                      | Verbindung                                         | service, instance                                      |
| link (a line on the service map)                   | Verknüpfung                                        | connection                                             |
| See its issues                                     | Probleme ansehen                                   | Show issues, Open issues                               |
| Downloaded / Missing / Not out yet (calendar)      | Heruntergeladen / Fehlt / Noch nicht erschienen    | no file yet, Geladen                                   |
| Downloading / In queue                             | Wird geladen / In der Warteschlange                | Missing (for something in the queue)                   |
| Slots, jobs (Tdarr)                                | Plätze, Aufträge                                   | Slots, Jobs, Worker, Workern                           |
| Needs a look                                       | Zu prüfen                                          | einen Blick brauchen                                   |
| Issues                                             | Probleme                                           | Issue Center                                           |
| failed attempt                                     | Fehlversuch                                        | strike                                                 |
| Watch only                                         | Nur beobachten                                     | Dry run                                                |
| Act                                                | Eingreifen                                         | Arm                                                    |
| Downloads without a job                            | Downloads ohne Auftrag                             | Orphaned                                               |
| Instant updates (a server calls Wardarr)           | Sofort-Meldungen                                   | Push, live updates, notifications                      |
| webhook (the address a server calls)               | Webhook                                            | hook, callback URL                                     |
| call (one webhook call) / Checked every N s        | Meldung / Nachfragen alle N s                      | Polled, Abgefragt, Abfrage, Benachrichtigung           |

Product names (Sonarr, Prowlarr, TRaSH Guides, Tdarr) stay where they name
the product itself.

- One action, one word: re-reading a service is "Check now" / "Jetzt
  prüfen" everywhere (also "count again" and "reload"); a range picker is
  "Time range" / "Zeitraum". Its result is one sentence pattern: the line
  says "Checked {when}." (`ui.common.checkedWhen`) and the toast "Checked
  just now." (`ui.common.checkedToast`); the button reads "Checking…" while
  it runs.
- Times of day go through `formatClock` (`lib/format.ts`): Intl with the
  language's own clock (`9:00 PM` in English, `21:00` in German), never a
  hand-picked `2-digit` hour.
- A count says what it counts: "Last plays: the last 25, whatever the range",
  "2,009 jobs on 1,452 files". A cancelled job is "cancelled", not "failed".
- Numbers come with their unit and a time frame.
- Empty states show the guardian and say what will appear and how to get
  there; an empty filter result says what it was filtered for and offers to
  show everything. Errors say what failed and what to try.
- Every string goes through i18n, in English and German. German reads like
  German ("Auto-Suche", not "Hunting").

## Motion

Implemented with `motion/react`; CSS keyframes only for live loops.

- **Overlays** (dialogs, drawer, palette, menu sheet) open in 150–200 ms and
  close in 100–150 ms with a tween, all with the same dim and blur behind.
  Under reduced motion they appear and vanish at once.
- **Enter**: 150–250 ms, a fade and at most 8 px rise. Lists stagger by at
  most 30 ms per item and at most 8 items.
- **Change**: a value or state that changes moves to its new place
  (springs from `spring` in `ui.tsx`); a number (`Odometer`) shows its new
  value whole, with a short fade and rise, only when it changes while the
  page is open. Digits never roll or clip.
- **Live**: something running right now may pulse (`LiveDot`, one per card,
  in the accent: running is normal, not news). Progress is a plain bar
  (`ProgressBar`), never striped or animated in a loop. Nothing else loops.
- **Reduced motion**: use `useCalm()` and pass `initial={false}` when calm.
  CSS loops are off for `prefers-reduced-motion` and `data-motion="reduce"`.
  A calm UI shows the final state immediately.
- **No content may rest below full opacity.** Animate opacity only on the way
  in. The e2e tab test fails when an element inside `<main>` keeps an inline
  opacity below 1.
- View and tab switches use `ViewTransition` from `ui.tsx` (enter only,
  instant when calm). Only the page body moves; the place header stays put.
  Never wrap keyed views in `AnimatePresence mode="wait"`.
- Canvas animations pause off screen and in background tabs.

## Accessibility

- Keyboard: everything clickable is a button or link with a visible focus
  ring; chart marks with tooltips are focusable. Escape closes panels and
  dialogs, and focus returns to what opened them. After an action removes
  the focused item, focus moves to the item that takes its place, never to
  `<body>`.
- **Focus in dialogs** (enforced by `Dialog`, `Drawer` and `ConfirmDialog`):
  - A form starts on its first field (a radio starts on the checked one).
  - A plain info dialog or a drawer starts on its title (`tabIndex -1`, no
    ring), never on Close.
  - A confirm starts on Cancel when it is destructive (`danger`) or writes
    something that cannot be taken back (`irreversible`, e.g. "Make a new
    link?" ends the old link); otherwise on its primary button.
  - A form dialog never starts on Cancel. A dialog with steps (loading, a
    form, a done screen) starts again when the step changes (`step`); a
    control can claim the start with `data-autofocus`.
  - A dialog that is a place of its own on a phone (Discover's title
    dialog) is a step in the history (`historyKey`): Back closes it.
- A group of many targets (the service map's nodes, the calendar's month
  grid) is one Tab stop; the arrow keys move inside it (roving `tabIndex`),
  Home and End go to the first and last.
- Skip link: "Skip to content" moves the focus to `#main`.
- A load that fails keeps its `InlineError` while Try again runs (busy, with
  "Trying again…"); when it works the focus goes to the first heading of
  what came in, when it fails again it stays on Try again.
- Focus after navigation: a control that stays on screen (sidebar, tab row)
  keeps focus. A jump from an overlay that closes (palette, phone menu)
  puts focus on the page title (`focusPageTitle`), which shows no ring
  because it is not something to press.
- Colour is never the only signal: status comes with an icon or a word.
- Loading over a second says so: busy regions carry `aria-busy`, and the
  layout announces "Loading…" politely when one stays busy that long.
  A page load retries a server error once, then shows its error.
- Feedback: a toast is a neutral surface with a mark (a check for done, an
  info circle for something that runs on, the red mark for a failure), at the
  bottom right on a desktop and above the bottom bar on a phone. A failure
  that can be retried is an `InlineError` with "Try again", not a red toast.
- Contrast: text 4.5:1, marks 3:1, in both themes.
- Touch targets are at least 44 × 44 px on touch screens (`pointer-coarse:`).

## Before a pull request

1. Run `node scripts/ui-review/capture.mjs <dir>` on the demo build and look
   at every page you touched: both themes, both languages, a 390 px phone.
   The inventory must show no overlapping labels and no sideways scrolling.
2. Check reduced motion.
3. For a redesigned page: three independent reviewers (visual design,
   clarity and usefulness, interaction and function) score every element;
   the page ships when each element averages at least 9 of 10 and no
   reviewer gives less than 8.
