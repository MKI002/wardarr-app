import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, redirect } from '@tanstack/react-router';
import { GROUPS, type Group } from '@wardarr/core';
import { Root } from './components/Root';
import { CalendarPage } from './pages/Calendar';
import { IssuesPage } from './pages/Issues';
import { NowPage } from './pages/Now';
import { LiveTvPage } from './pages/LiveTv';
import { MusicPage } from './pages/Music';

import { HistoryPage } from './pages/History';
import { OriginsPage } from './pages/Origins';
import { OverviewPage } from './pages/Overview';
import { CleanerPage } from './pages/Cleaner';
import { HuntingPage } from './pages/Hunting';
import { SettingsPage } from './pages/Settings';
import { DiscoverPage } from './pages/Discover';
import { IndexersPage } from './pages/Indexers';
import { IndexerInsightsPage } from './pages/IndexerInsights';
import { IndexerPrioritiesPage } from './pages/IndexerPriorities';
import { CatalogPage } from './pages/Catalog';
import { LibraryPage } from './pages/Library';
import { PeoplePage } from './pages/People';
import { DevicesPage } from './pages/Devices';
import { SignalsPage } from './pages/Signals';
import { AutomationsPage } from './pages/Automations';
import { RequestsPage } from './pages/Requests';
import { QualityPage } from './pages/Quality';
import { StoragePage } from './pages/Storage';
import { GatekeeperPage } from './pages/Gatekeeper';
import { DeliveryPage } from './pages/Delivery';
import { TrashPage, type TrashTab } from './pages/Trash';
import { StackMapPage } from './pages/StackMap';
import { ConvertedStreamsPage } from './pages/ConvertedStreams';
import { TdarrPage } from './pages/Tdarr';
import { NotFoundPage } from './pages/NotFound';
import { RouteError } from './components/RouteError';
import { AuthDone } from './pages/Login';

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({ component: Root });

const overviewRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: OverviewPage });
const issuesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/issues',
  validateSearch: (
    s: Record<string, unknown>,
  ): { view?: 'open' | 'notes' | 'muted' | 'resolved'; focus?: string; instance?: string } => ({
    view: s.view === 'notes' || s.view === 'muted' || s.view === 'resolved' ? s.view : undefined,
    focus: typeof s.focus === 'string' ? s.focus : undefined,
    // Only the issues of one connection (from its page in Settings).
    instance: typeof s.instance === 'string' && s.instance ? s.instance : undefined,
  }),
  component: IssuesPage,
});
type CleanerTab = 'preview' | 'history' | 'attempts' | 'orphans' | 'settings';
const CLEANER_TABS = new Set(['preview', 'history', 'attempts', 'orphans', 'settings']);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

const cleanerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/cleaner',
  validateSearch: (
    s: Record<string, unknown>,
  ): { instance?: string; tab?: CleanerTab; review?: string; client?: string } => ({
    instance: str(s.instance),
    tab: CLEANER_TABS.has(String(s.tab)) ? (s.tab as CleanerTab) : undefined,
    review: str(s.review),
    client: str(s.client),
  }),
  component: CleanerPage,
});
const huntingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunting',
  // `tab`: the page's settings view; the searches are the default view.
  validateSearch: (s: Record<string, unknown>): { instance?: string; tab?: 'settings' } => ({
    instance: str(s.instance),
    tab: s.tab === 'settings' ? 'settings' : undefined,
  }),
  component: HuntingPage,
});
const discoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/discover',
  // `title` (`movie:123`, `tv:456`) opens that title's dialog at once: rows on other pages link here.
  // `open` (`movie`, `tv`) with `q` does the same for a name, once the search finds it exactly.
  validateSearch: (
    s: Record<string, unknown>,
  ): { list?: 'movies' | 'tv'; q?: string; title?: string; open?: 'movie' | 'tv' } => ({
    list: s.list === 'movies' || s.list === 'tv' ? s.list : undefined,
    q: str(s.q),
    title: typeof s.title === 'string' && /^(movie|tv):\d{1,9}$/.test(s.title) ? s.title : undefined,
    open: s.open === 'movie' || s.open === 'tv' ? s.open : undefined,
  }),
  component: DiscoverPage,
});
const REQUEST_FILTERS = new Set([
  'all',
  'pending',
  'approved',
  'processing',
  'available',
  'failed',
  'declined',
]);
type RequestFilter = 'all' | 'pending' | 'approved' | 'processing' | 'available' | 'failed' | 'declined';
const requestsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/requests',
  validateSearch: (s: Record<string, unknown>): { view?: 'mine'; status?: RequestFilter } => ({
    view: s.view === 'mine' ? 'mine' : undefined,
    status: REQUEST_FILTERS.has(String(s.status)) ? (s.status as RequestFilter) : undefined,
  }),
  component: RequestsPage,
});
const nowRoute = createRoute({ getParentRoute: () => rootRoute, path: '/now', component: NowPage });
const originsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/origins',
  // `range`: days to look back, 30 by default. `place` and `person` narrow the whole page; `by` is how the list is grouped.
  validateSearch: (
    s: Record<string, unknown>,
  ): { range?: 7 | 90 | 365; place?: string; person?: number; by?: 'people' } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    place: typeof s.place === 'string' && s.place.length > 0 && s.place.length <= 700 ? s.place : undefined,
    person: Number.isInteger(Number(s.person)) && Number(s.person) > 0 ? Number(s.person) : undefined,
    by: s.by === 'people' ? 'people' : undefined,
  }),
  component: OriginsPage,
});
const liveTvRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/live-tv',
  // `range`: days to look back, 30 by default. `server` picks the media server whose tuners are drawn.
  validateSearch: (s: Record<string, unknown>): { range?: 7 | 90 | 365; server?: string } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    server:
      typeof s.server === 'string' && s.server.length > 0 && s.server.length <= 100 ? s.server : undefined,
  }),
  component: LiveTvPage,
});
const musicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/music',
  // `range`: days to look back, 30 by default. `by` is what the ranking lists.
  validateSearch: (s: Record<string, unknown>): { range?: 7 | 90 | 365; by?: 'albums' | 'tracks' } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    by: s.by === 'albums' || s.by === 'tracks' ? s.by : undefined,
  }),
  component: MusicPage,
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/history',
  // `import`: the import opened on the page.
  validateSearch: (s: Record<string, unknown>): { import?: number } => ({
    import: Number.isInteger(Number(s.import)) && Number(s.import) > 0 ? Number(s.import) : undefined,
  }),
  component: HistoryPage,
});
const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library',
  validateSearch: (s: Record<string, unknown>): { range?: 7 | 90 | 365 } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
  }),
  component: LibraryPage,
});
const CATALOG_PLAYED = new Set(['never', 'recent', 'stale', 'unfinished', 'duplicate']);
const CATALOG_SORTS = new Set(['title', 'size', 'added', 'played', 'year', 'quit']);
const CATALOG_ADDED = new Set(['30', '90', '365', 'older']);
/** A whole number in a range, or nothing: a hand-edited address cannot send a stray value to the list. */
const whole = (v: unknown, min: number, max: number): number | undefined => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
const catalogRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/catalog',
  // The stale period and the list's filters live in the address, so a link or a reload keeps them.
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    days?: 90 | 180 | 365;
    view?: 'space' | 'list';
    layout?: 'poster';
    q?: string;
    server?: string;
    kind?: 'movie' | 'show';
    library?: string;
    resolution?: string;
    codec?: string;
    genre?: string;
    added?: '30' | '90' | '365' | 'older';
    yearFrom?: number;
    yearTo?: number;
    minGb?: number;
    played?: 'never' | 'recent' | 'stale' | 'unfinished' | 'duplicate';
    sort?: 'title' | 'size' | 'added' | 'played' | 'year' | 'quit';
    dir?: 'asc' | 'desc';
  } => ({
    days: [90, 180, 365].includes(Number(s.days)) ? (Number(s.days) as 90 | 180 | 365) : undefined,
    view: s.view === 'space' || s.view === 'list' ? s.view : undefined,
    layout: s.layout === 'poster' ? 'poster' : undefined,
    q: str(s.q)?.slice(0, 200),
    server: str(s.server),
    kind: s.kind === 'movie' || s.kind === 'show' ? s.kind : undefined,
    library: str(s.library),
    resolution: str(s.resolution),
    codec: str(s.codec),
    genre: str(s.genre)?.slice(0, 60),
    added: CATALOG_ADDED.has(String(s.added)) ? (s.added as '30') : undefined,
    yearFrom: whole(s.yearFrom, 1800, 2200),
    yearTo: whole(s.yearTo, 1800, 2200),
    minGb: whole(s.minGb, 1, 100000),
    played: CATALOG_PLAYED.has(String(s.played)) ? (s.played as 'never') : undefined,
    sort: CATALOG_SORTS.has(String(s.sort)) && s.sort !== 'title' ? (s.sort as 'size') : undefined,
    dir: s.dir === 'desc' || s.dir === 'asc' ? s.dir : undefined,
  }),
  component: CatalogPage,
});
const peopleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/people',
  // `person` opens one person's page; `range` is how many days the plays reach back.
  validateSearch: (s: Record<string, unknown>): { range?: 7 | 90 | 365; person?: number } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    person: Number.isInteger(Number(s.person)) && Number(s.person) > 0 ? Number(s.person) : undefined,
  }),
  component: PeoplePage,
});
const devicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/devices',
  // `device` opens one device's page; `range` is how many days the plays reach back; `show` filters the list.
  validateSearch: (
    s: Record<string, unknown>,
  ): { range?: 7 | 90 | 365; device?: number; show?: 'converted' | 'new' | 'shared' } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    device: Number.isInteger(Number(s.device)) && Number(s.device) > 0 ? Number(s.device) : undefined,
    show: s.show === 'converted' || s.show === 'new' || s.show === 'shared' ? s.show : undefined,
  }),
  component: DevicesPage,
});
const positive = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
const stamp = (v: unknown) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) ? v : undefined;
const signalsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signals',
  // `view` is the list shown; `person` and `rule` narrow it; `signal` opens one signal's evidence. The log
  // adds what it is narrowed to (`group`, `q`, `range`, and `from` to `to` for one week or month) and `event`,
  // the entry that is open. `confirmed` was a view of its own and is now a way of looking at the log.
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    view?: 'expected' | 'log' | 'detections';
    person?: number;
    rule?: string;
    signal?: number;
    group?: Group;
    q?: string;
    range?: 30 | 365;
    from?: string;
    to?: string;
    event?: number;
  } => {
    const old = s.view === 'confirmed';
    return {
      view:
        old || s.view === 'log'
          ? 'log'
          : s.view === 'expected' || s.view === 'detections'
            ? s.view
            : undefined,
      person: positive(s.person),
      rule: typeof s.rule === 'string' && /^[A-Za-z]{1,40}$/.test(s.rule) ? s.rule : undefined,
      signal: positive(s.signal),
      group: old ? 'confirmed' : GROUPS.find((g) => g !== 'all' && g === s.group),
      q: typeof s.q === 'string' && s.q.trim() ? s.q.trim().slice(0, 60) : undefined,
      // 90 days is the default, and so is not kept in the address.
      range: Number(s.range) === 30 || Number(s.range) === 365 ? (Number(s.range) as 30 | 365) : undefined,
      from: stamp(s.from),
      to: stamp(s.to),
      event: positive(s.event),
    };
  },
  component: SignalsPage,
});
const automationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/automations',
  component: AutomationsPage,
});
const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/calendar',
  validateSearch: calendarSearch,
  component: CalendarPage,
});
const CALENDAR_KINDS = ['episode', 'movie', 'album', 'book'] as const;
/** The calendar's view and filters, so a reload or a link keeps them. Defaults stay out of the address. */
function calendarSearch(s: Record<string, unknown>): {
  view?: 'month';
  types?: string;
  hide?: 'downloaded';
  missing?: true;
  earlier?: true;
} {
  const types =
    typeof s.types === 'string'
      ? s.types
          .split(',')
          .filter((k) => (CALENDAR_KINDS as readonly string[]).includes(k))
          .join(',')
      : '';
  // Real booleans in the address (missing=true); older links with "1" still work.
  const flag = (v: unknown) =>
    v === true || v === 'true' || v === '1' || v === 1 ? (true as const) : undefined;
  return {
    view: s.view === 'month' ? 'month' : undefined,
    types: types || (s.types === 'none' ? 'none' : undefined),
    hide: s.hide === 'downloaded' ? 'downloaded' : undefined,
    missing: flag(s.missing),
    earlier: flag(s.earlier),
  };
}
const indexersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/indexers',
  validateSearch: indexerSearch,
  component: IndexersPage,
});
/** The indexer whose details are open, so Back closes them and a link can open them. */
function indexerSearch(s: Record<string, unknown>): { indexer?: string } {
  return typeof s.indexer === 'string' && s.indexer ? { indexer: s.indexer } : {};
}
const INSIGHT_RANGES = new Set(['24h', '7d', '30d', '90d']);
const indexerInsightsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/indexer-insights',
  validateSearch: (
    s: Record<string, unknown>,
  ): { range?: '24h' | '7d' | '30d' | '90d'; indexer?: string; sort?: string; order?: 'worst' } => ({
    range: INSIGHT_RANGES.has(String(s.range)) ? (s.range as '24h' | '7d' | '30d' | '90d') : undefined,
    ...indexerSearch(s),
    // The column the table is sorted by, and whether the weakest come first.
    sort: str(s.sort),
    order: s.order === 'worst' ? 'worst' : undefined,
  }),
  component: IndexerInsightsPage,
});
const indexerPrioritiesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/indexer-priorities',
  validateSearch: (s: Record<string, unknown>): { indexer?: string; tab?: 'history' | 'settings' } => ({
    ...indexerSearch(s),
    tab: s.tab === 'history' || s.tab === 'settings' ? s.tab : undefined,
  }),
  component: IndexerPrioritiesPage,
});
const TRASH_TABS = new Set(['instances', 'templates', 'history', 'test', 'settings']);
const trashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/trash',
  validateSearch: (s: Record<string, unknown>): { tab?: TrashTab; instance?: string; editing?: string } => ({
    tab: TRASH_TABS.has(String(s.tab)) ? (s.tab as TrashTab) : undefined,
    instance: str(s.instance),
    // The template editor has its own history step, so Back closes it. The address
    // names the template (`editing=<id>`, or `new`), so a reload opens it again;
    // older links with `editing=true` or `editing=1` open a new one.
    editing:
      s.editing === true || s.editing === 'true' || s.editing === '1' || s.editing === 1
        ? 'new'
        : str(s.editing),
  }),
  component: TrashPage,
});
const tdarrRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tdarr',
  validateSearch: (s: Record<string, unknown>): { instance?: string } => ({ instance: str(s.instance) }),
  component: TdarrPage,
});
const convertedStreamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/converted-streams',
  // `range`: days to look back; 30 is the default. `cause`: only one reason's players and formats.
  validateSearch: (s: Record<string, unknown>): { range?: 7 | 90 | 365; cause?: string } => ({
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    cause: str(s.cause),
  }),
  component: ConvertedStreamsPage,
});
const mapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/map',
  validateSearch: (s: Record<string, unknown>): { view?: 'list' | 'map'; node?: string } => ({
    view: s.view === 'list' || s.view === 'map' ? s.view : undefined,
    node: typeof s.node === 'string' && s.node ? s.node : undefined,
  }),
  component: StackMapPage,
});
const gatekeeperRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/gatekeeper',
  validateSearch: (s: Record<string, unknown>): { range?: '7d' | '90d'; tab?: 'settings' } => ({
    range: s.range === '7d' || s.range === '90d' ? s.range : undefined,
    // `tab`: the page's settings view; what was kept out is the default view.
    tab: s.tab === 'settings' ? 'settings' : undefined,
  }),
  component: GatekeeperPage,
});
const deliveryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/delivery',
  // `view`: bandwidth is the default; `range`: days to look back, 30 by default; `server`: one media server;
  // `tab`: the settings of Pause while streaming, a section of this page.
  validateSearch: (
    s: Record<string, unknown>,
  ): { view?: 'moved' | 'pause'; range?: 7 | 90 | 365; server?: string; tab?: 'settings' } => ({
    view: s.view === 'moved' || s.view === 'pause' ? s.view : undefined,
    range: [7, 90, 365].includes(Number(s.range)) ? (Number(s.range) as 7 | 90 | 365) : undefined,
    server: str(s.server),
    tab: s.tab === 'settings' ? 'settings' : undefined,
  }),
  component: DeliveryPage,
});
/** Pause while streaming was a page of Library: it is a section of Delivery now, and bookmarks still work. */
const streamPauseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/stream-pause',
  beforeLoad: ({ search }) => {
    const tab = (search as Record<string, unknown>).tab === 'settings' ? ('settings' as const) : undefined;
    throw redirect({ to: '/delivery', search: { view: 'pause', tab }, replace: true });
  },
});
const storageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/storage',
  validateSearch: (s: Record<string, unknown>): { disk?: string; range?: 30 | 365 } => ({
    disk: str(s.disk),
    range: Number(s.range) === 30 || Number(s.range) === 365 ? (Number(s.range) as 30 | 365) : undefined,
  }),
  component: StoragePage,
});
const qualityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/quality',
  validateSearch: (s: Record<string, unknown>): { instance?: string } => ({ instance: str(s.instance) }),
  component: QualityPage,
});
/** The read-only queue of stage 1 became the Queue Cleaner. */
const queueRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/queue',
  beforeLoad: ({ search }) => {
    const instance = str((search as Record<string, unknown>).instance);
    throw redirect({ to: '/cleaner', search: { instance } });
  },
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    section?:
      | 'instances'
      | 'users'
      | 'notifications'
      | 'backups'
      | 'privacy'
      | 'apiKeys'
      | 'apiReference'
      | 'appearance';
  } => ({
    section:
      s.section === 'users' ||
      s.section === 'appearance' ||
      s.section === 'instances' ||
      s.section === 'notifications' ||
      s.section === 'backups' ||
      s.section === 'privacy' ||
      s.section === 'apiKeys' ||
      s.section === 'apiReference'
        ? s.section
        : undefined,
  }),
  component: SettingsPage,
});

const settingsInstanceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/instances/$id',
  component: SettingsPage,
});

/**
 * Sign-in and setup are shown at any address while they are needed. Their own
 * addresses lead on once they are done: to `?redirect=` or Home.
 */
const authSearch = (s: Record<string, unknown>): { redirect?: string } => ({ redirect: str(s.redirect) });
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: authSearch,
  component: AuthDone,
});
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  validateSearch: authSearch,
  component: AuthDone,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  overviewRoute,
  issuesRoute,
  cleanerRoute,
  huntingRoute,
  queueRoute,
  indexerPrioritiesRoute,
  discoverRoute,
  requestsRoute,
  nowRoute,
  originsRoute,
  liveTvRoute,
  musicRoute,

  historyRoute,
  libraryRoute,
  catalogRoute,
  calendarRoute,
  indexersRoute,
  indexerInsightsRoute,
  trashRoute,
  tdarrRoute,
  convertedStreamsRoute,
  mapRoute,
  storageRoute,
  gatekeeperRoute,
  deliveryRoute,
  streamPauseRoute,
  peopleRoute,
  devicesRoute,
  signalsRoute,
  automationsRoute,
  qualityRoute,
  settingsRoute,
  settingsInstanceRoute,
]);

export const router = createRouter({
  routeTree,
  // Wardarr itself is served at `/`; the public demo lives under a sub-path.
  basepath: import.meta.env.BASE_URL,
  defaultNotFoundComponent: NotFoundPage,
  // A page that breaks while drawing shows a styled error with Try again and Home.
  defaultErrorComponent: RouteError,
  context: { queryClient: undefined as unknown as QueryClient },
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
