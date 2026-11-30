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

Wardarr has seven places, one per question a person opens it with. A place
can hold several pages. Settings sits apart at the bottom of the sidebar.

| Place     | Question                                         | Pages                                  |
| --------- | ------------------------------------------------ | -------------------------------------- |
| Home      | Is everything fine, and what do I need to do?    | Overview, Issues, Service map          |
| Discover  | What can I ask for?                              | Browse, Requests                       |
| Library   | What do I have, and is there room?               | Statistics, Storage, Transcoding       |
| Calendar  | What comes next?                                 | Calendar                               |
| Quality   | How good are my files, and what does Wardarr do? | File scores, Auto search, Profile sync |
| Downloads | What is stuck, and what was kept out?            | Stuck downloads, Blocked files         |
| Indexers  | Which indexers are worth it?                     | Status, Compare, Priorities            |

**One name per page.** A page is called by its `ui.tabs.<id>` name in the
tab row, the palette, the browser title and in running text, in both
languages. Product names (Tdarr, TRaSH Guides, Prowlarr) appear only where
the text is about that product. The place's name (`ui.hubs.<id>`) is the
title on every page of the place.

The sidebar lists the places without section headings; it folds to an icon
rail, remembered per browser. Phones get a bottom bar with the four most used
places, in the sidebar's order, and "Menu", a sheet that lists single-page
places as rows and the others as a quiet label over their pages, so no
target appears twice. `Ctrl K`, `⌘K` or `/` opens the command palette (not on
top of another dialog; pressed again it closes): grouped under places,
Settings and Connections before anything is typed, and as "Place › Page"
results when searching, with the current page marked. A count badge sits on
the place and again on the tab of the page it counts: it counts warnings and
critical issues (the "To do" view of Issues; notes wait under "Notes"), is a
soft amber for warnings and solid red when something is critical, and in the
full sidebar is its own link to the list it counts. The background glows
stand still.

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
question none of the seven answers.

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
are underlined tabs (`Tabs`), filters and settings are a `Choice` pill track. A selected pill is a raised fill; the
accent ring means keyboard focus only.

Cards (`Card`) hold things that belong together or that you can act on. Do not
put every section in a card, do not nest cards, and do not stretch a card to
match its neighbour's height (`items-start` on grids). Use `bg-surface-2`
blocks inside a card.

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
  it may use `text-4xl`; one per page.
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

| Component                   | File              | For                                                                 |
| --------------------------- | ----------------- | ------------------------------------------------------------------- |
| `PageHeader`, `SectionRule` | `dash.tsx`        | page and section structure                                          |
| `PlaceProvider`             | `nav/HubTabs.tsx` | the place's title and tab row for `PageHeader` (set by the layout)  |
| `Card`, `Badge`, `Button`   | `ui.tsx`          | grouping, a short state word, actions                               |
| `Choice`                    | `ui.tsx`          | a small set of exclusive options; the selection slides between them |
| `Drawer`                    | `Drawer.tsx`      | details of one row or item, from the right (bottom sheet on phones) |
| `Dialog`                    | `Dialog.tsx`      | a decision that needs confirming                                    |
| `ActionMenu`                | `ActionMenu.tsx`  | the rare actions of a row behind a "more" button                    |
| `InsightRow`                | `dash.tsx`        | "worth a look" rows: icon, sentence, one action                     |
| `IssueIcon`                 | `IssueIcon.tsx`   | what kind of problem an issue is, tinted by severity                |
| `InstanceChips`             | `dash.tsx`        | picking one instance of a feature                                   |
| `Sparkline`                 | `charts.tsx`      | a trend over time with hover values                                 |
| `Columns`                   | `charts.tsx`      | counts per day or hour, with axis and tooltip                       |
| `SegmentBar`                | `charts.tsx`      | parts of a whole (≤ 6 parts)                                        |
| `BarRow`                    | `charts.tsx`      | a ranked list of items                                              |
| `Funnel`                    | `charts.tsx`      | stages that narrow (searched → grabbed → imported)                  |
| `Heatmap`                   | `charts.tsx`      | when something happens (weekday × hour)                             |
| `LiveDot`                   | `charts.tsx`      | something running right now                                         |
| `Guardian`                  | `ui.tsx`          | the logo and empty states                                           |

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
| see when something happens      | `Heatmap`                                                      |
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
- Every chart has an accessible name and a hover/focus tooltip where values
  are not printed. One series needs no legend; two or more always get one.

## Words

- Sentence case everywhere, no trailing colons.
- Name features by what they do. The same thing has the same name in every
  place, in both languages:

| Say (en)                        | Sagen (de)             | Not                                                    |
| ------------------------------- | ---------------------- | ------------------------------------------------------ |
| Stuck downloads                 | Hängende Downloads     | Queue Cleaner, Queue                                   |
| download cleanup (what it does) | Download-Bereinigung   | Queue Cleaner                                          |
| Auto search                     | Auto-Suche             | Hunting, Find upgrades                                 |
| Blocked files                   | Gesperrte Dateien      | Gatekeeper, Torwache                                   |
| file blocking (what it does)    | Dateisperre            | the gatekeeper                                         |
| Profile sync                    | Profilabgleich         | TRaSH Guides, Profiles (clashes with quality profiles) |
| Transcoding                     | Transkodierung         | Tdarr (as a title)                                     |
| Service map                     | Dienstekarte           | Stack map, Map                                         |
| Connections (settings)          | Verbindungen           | Services, Instances                                    |
| Issues                          | Probleme               | Issue Center                                           |
| failed attempt                  | Fehlversuch            | strike                                                 |
| Watch only                      | Nur beobachten         | Dry run                                                |
| Act                             | Eingreifen             | Arm                                                    |
| Downloads without a job         | Downloads ohne Auftrag | Orphaned                                               |

Product names (Sonarr, Prowlarr, TRaSH Guides, Tdarr) stay where they name
the product itself.

- One action, one word: re-reading a service is "Check now" / "Jetzt
  prüfen" everywhere; a range picker is "Time range" / "Zeitraum".
- Numbers come with their unit and a time frame.
- Empty states show the guardian and say what will appear and how to get
  there. Errors say what failed and what to try.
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
  (springs from `spring` in `ui.tsx`); a number may roll (`Odometer`) only
  when it changes while the page is open.
- **Live**: something running right now may pulse (`LiveDot`) or carry
  moving stripes (downloads). Nothing else loops.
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
  dialogs, and focus returns to what opened them. A dialog starts in its
  first field. After an action removes the focused item, focus moves to the
  item that takes its place.
- Focus after navigation: a control that stays on screen (sidebar, tab row)
  keeps focus. A jump from an overlay that closes (palette, phone menu)
  puts focus on the page title (`focusPageTitle`), which shows no ring
  because it is not something to press.
- Colour is never the only signal: status comes with an icon or a word.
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
