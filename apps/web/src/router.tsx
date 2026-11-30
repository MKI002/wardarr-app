import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, redirect } from '@tanstack/react-router';
import { Root } from './components/Root';
import { CalendarPage } from './pages/Calendar';
import { IssuesPage } from './pages/Issues';
import { OverviewPage } from './pages/Overview';
import { CleanerPage } from './pages/Cleaner';
import { HuntingPage } from './pages/Hunting';
import { SettingsPage } from './pages/Settings';
import { DiscoverPage } from './pages/Discover';
import { IndexersPage } from './pages/Indexers';
import { IndexerInsightsPage } from './pages/IndexerInsights';
import { IndexerPrioritiesPage } from './pages/IndexerPriorities';
import { LibraryPage } from './pages/Library';
import { RequestsPage } from './pages/Requests';
import { QualityPage } from './pages/Quality';
import { StoragePage } from './pages/Storage';
import { GatekeeperPage } from './pages/Gatekeeper';
import { TrashPage, type TrashTab } from './pages/Trash';
import { StackMapPage } from './pages/StackMap';
import { TdarrPage } from './pages/Tdarr';
import { NotFoundPage } from './pages/NotFound';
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
  validateSearch: (s: Record<string, unknown>): { instance?: string } => ({ instance: str(s.instance) }),
  component: HuntingPage,
});
const discoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/discover',
  validateSearch: (s: Record<string, unknown>): { list?: 'movies' | 'tv'; q?: string } => ({
    list: s.list === 'movies' || s.list === 'tv' ? s.list : undefined,
    q: str(s.q),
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
const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library',
  component: LibraryPage,
});
const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/calendar',
  component: CalendarPage,
});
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
  ): { range?: '24h' | '7d' | '30d' | '90d'; indexer?: string } => ({
    range: INSIGHT_RANGES.has(String(s.range)) ? (s.range as '24h' | '7d' | '30d' | '90d') : undefined,
    ...indexerSearch(s),
  }),
  component: IndexerInsightsPage,
});
const indexerPrioritiesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/indexer-priorities',
  validateSearch: indexerSearch,
  component: IndexerPrioritiesPage,
});
const TRASH_TABS = new Set(['instances', 'templates', 'history', 'test', 'settings']);
const trashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/trash',
  validateSearch: (s: Record<string, unknown>): { tab?: TrashTab; instance?: string; editing?: '1' } => ({
    tab: TRASH_TABS.has(String(s.tab)) ? (s.tab as TrashTab) : undefined,
    instance: str(s.instance),
    // The template editor has its own history step, so Back closes it.
    editing: s.editing === '1' || s.editing === 1 ? '1' : undefined,
  }),
  component: TrashPage,
});
const tdarrRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tdarr',
  validateSearch: (s: Record<string, unknown>): { instance?: string } => ({ instance: str(s.instance) }),
  component: TdarrPage,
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
  validateSearch: (s: Record<string, unknown>): { range?: '7d' | '90d' } => ({
    range: s.range === '7d' || s.range === '90d' ? s.range : undefined,
  }),
  component: GatekeeperPage,
});
const storageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/storage',
  validateSearch: (s: Record<string, unknown>): { disk?: string } => ({ disk: str(s.disk) }),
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
  ): { section?: 'instances' | 'users' | 'notifications' | 'backups' | 'appearance' } => ({
    section:
      s.section === 'users' ||
      s.section === 'appearance' ||
      s.section === 'instances' ||
      s.section === 'notifications' ||
      s.section === 'backups'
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
  libraryRoute,
  calendarRoute,
  indexersRoute,
  indexerInsightsRoute,
  trashRoute,
  tdarrRoute,
  mapRoute,
  storageRoute,
  gatekeeperRoute,
  qualityRoute,
  settingsRoute,
  settingsInstanceRoute,
]);

export const router = createRouter({
  routeTree,
  // Wardarr itself is served at `/`; the public demo lives under a sub-path.
  basepath: import.meta.env.BASE_URL,
  defaultNotFoundComponent: NotFoundPage,
  context: { queryClient: undefined as unknown as QueryClient },
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
