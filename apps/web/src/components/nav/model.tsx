// What the navigation shows: the pages grouped into sections, their paths and
// icons. The server decides which pages a user may see (/api/capabilities);
// this file only decides where they go.

export type HubId =
  'home' | 'discover' | 'watching' | 'people' | 'library' | 'quality' | 'downloads' | 'indexers';

/**
 * The places in the sidebar, in order. Each answers one question and holds
 * the pages (tab ids) that belong to it; a place with several pages shows
 * them as tabs at the top. Settings sits apart at the bottom.
 */
export const HUBS: Array<{ id: HubId; tabs: string[] }> = [
  { id: 'home', tabs: ['overview', 'issues', 'map'] },
  // What to add next, and when it arrives.
  { id: 'discover', tabs: ['discover', 'requests', 'calendar'] },
  // Who plays what, where from, how it reaches them, what channels and music make of the week, and how far the
  // record of plays reaches back (History holds the import).
  { id: 'watching', tabs: ['now', 'origins', 'delivery', 'liveTv', 'music', 'history'] },
  // Who watches, across servers, on which devices, and what looks shared or misused, and what to do about it: admins only, and only with a media server connected.
  { id: 'people', tabs: ['people', 'devices', 'signals', 'automations'] },
  { id: 'library', tabs: ['library', 'catalog', 'storage'] },
  // Better files: scores, searches for upgrades, profiles, conversions on disk, and conversions while playing.
  { id: 'quality', tabs: ['quality', 'hunting', 'trash', 'tdarr', 'convertedStreams'] },
  { id: 'downloads', tabs: ['cleaner', 'gatekeeper'] },
  { id: 'indexers', tabs: ['indexers', 'indexerInsights', 'indexerPriorities'] },
];

export const TAB_PATHS: Record<string, string> = {
  overview: '/',
  issues: '/issues',
  map: '/map',
  discover: '/discover',
  requests: '/requests',
  library: '/library',
  catalog: '/catalog',
  people: '/people',
  devices: '/devices',
  signals: '/signals',
  automations: '/automations',
  quality: '/quality',
  calendar: '/calendar',
  now: '/now',
  delivery: '/delivery',
  origins: '/origins',
  liveTv: '/live-tv',
  music: '/music',
  history: '/history',
  cleaner: '/cleaner',
  hunting: '/hunting',
  trash: '/trash',
  tdarr: '/tdarr',
  convertedStreams: '/converted-streams',
  gatekeeper: '/gatekeeper',
  indexers: '/indexers',
  indexerInsights: '/indexer-insights',
  indexerPriorities: '/indexer-priorities',
  storage: '/storage',
  settings: '/settings',
};

export const pathOf = (id: string) => TAB_PATHS[id] ?? `/${id}`;

/** Pages with addresses below their own (a connection's detail page). */
const NESTED = new Set(['settings']);

export function isActive(id: string, pathname: string): boolean {
  const path = pathOf(id);
  const here = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return here === path || (NESTED.has(id) && here.startsWith(`${path}/`));
}

export interface NavHub {
  /** The name of the place; a place with one page is named after that page. */
  id: string;
  /** The place this entry stands for, or the page's own id for a page without a place. */
  place: string;
  /** The pages of this place the viewer may see, in order. */
  tabs: string[];
}

/**
 * The places the viewer may see, each with its allowed pages. A tab this file
 * does not know yet becomes a place of its own at the end, so a new page is
 * never unreachable. Places without an allowed page are left out.
 */
export function hubsFor(allowed: string[]): NavHub[] {
  const known = new Set(HUBS.flatMap((h) => h.tabs));
  const extra = allowed.filter((id) => id !== 'settings' && !known.has(id));
  return [
    ...HUBS.map((h) => {
      const tabs = h.tabs.filter((id) => allowed.includes(id));
      // A place with one visible page is named after that page: Discover without Seerr is the Calendar.
      return { id: tabs.length === 1 ? tabs[0]! : (h.id as string), place: h.id as string, tabs };
    }),
    ...extra.map((id) => ({ id, place: id, tabs: [id] })),
  ].filter((h) => h.tabs.length > 0);
}

/** The place a page belongs to. */
export function hubOf(tab: string): HubId | undefined {
  return HUBS.find((h) => h.tabs.includes(tab))?.id;
}

/**
 * Whether two addresses are pages of one place. A link between them switches
 * tabs, and switches replace the history entry like the tab row does, so Back
 * leaves the place instead of stepping through its tabs.
 */
export function samePlace(from: string, to: string): boolean {
  const tabOf = (path: string) => {
    const clean = path.split(/[?#]/)[0]!.replace(/(.)\/+$/, '$1');
    return Object.keys(TAB_PATHS).find((id) => TAB_PATHS[id] === clean);
  };
  const a = tabOf(from);
  const b = tabOf(to);
  return !!a && !!b && !!hubOf(a) && hubOf(a) === hubOf(b);
}

/** The name of a place; an unknown one is named after its page. */
export const hubLabelKey = (id: string) =>
  HUBS.some((h) => h.id === id) ? `ui.hubs.${id}` : `ui.tabs.${id}`;

/** The live badge of a place: the first badge among its pages. */
export const hubBadge = <B,>(hub: NavHub, badges: Record<string, B | undefined>) =>
  hub.tabs.map((id) => badges[id]).find(Boolean);

/** Where a place opens: its first page the viewer may see. */
export const hubPath = (hub: NavHub) => pathOf(hub.tabs[0]!);

export const isHubActive = (hub: NavHub, pathname: string) => hub.tabs.some((id) => isActive(id, pathname));

/**
 * The places a phone shows in its bottom bar, first chosen first: the four
 * most used, in the sidebar's order. Downloads before Quality: a stuck
 * download is checked on the go, scores and profiles at a desk. Watching
 * comes before Library: "who is streaming and why does it stutter" is asked
 * on the go too, and decision 0014 puts it in the bar in place of Discover.
 */
const PHONE_PRIORITY: string[] = [
  'home',
  'watching',
  'library',
  'downloads',
  'discover',
  'quality',
  'people',
];

export function phoneHubs(hubs: NavHub[], settings: boolean): { primary: NavHub[]; rest: boolean } {
  if (hubs.length <= (settings ? 4 : 5)) return { primary: hubs, rest: settings };
  const ranked = [
    ...PHONE_PRIORITY.flatMap((id) => hubs.filter((h) => h.place === id)),
    ...hubs.filter((h) => !PHONE_PRIORITY.includes(h.place)),
  ];
  // The four most used, shown in the sidebar's order.
  const chosen = new Set(ranked.slice(0, 4));
  return { primary: hubs.filter((h) => chosen.has(h)), rest: true };
}

/** Two heads: People in the sidebar and the users in settings are the same picture. */
const PEOPLE_ICON =
  'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14a6 6 0 0 1 4 6';

const ICONS: Record<string, string> = {
  home: 'M3 12h7V3H3zm0 9h7v-7H3zm11 0h7v-9h-7zm0-18v7h7V3z',
  services:
    'M3 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M17 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M10 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7 6h10M6 7.7l5 8.6M18 7.7l-5 8.6',
  downloads: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14',
  overview: 'M3 12h7V3H3zm0 9h7v-7H3zm11 0h7v-9h-7zm0-18v7h7V3z',
  issues: 'M12 3 2 20h20zm0 6v5m0 3h.01',
  map: 'M3 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M17 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M10 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7 6h10M6 7.7l5 8.6M18 7.7l-5 8.6',
  discover: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm3.5 5.5-2 5-5 2 2-5z',
  // A screen with a play triangle: something is playing now.
  watching: 'M3 5h18v11H3zM8 20h8M12 16v4M10.5 8.5v4.5l4-2.25z',
  now: 'M3 5h18v11H3zM8 20h8M12 16v4M10.5 8.5v4.5l4-2.25z',
  // A clock with a return arrow: plays from before.
  history: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7.5V12l3 2',
  // A pin: where plays came from.
  origins:
    'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 1 1 13 0c0 5.4-6.5 11-6.5 11zM12 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  // A screen with an aerial: channels and tuners.
  liveTv: 'M3 9h18v11H3zM8 3.5 12 9l4-5.5M7 20v1.5M17 20v1.5',
  // A note: listening.
  music: 'M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  requests: 'M8 4h8l1 3H7zM5 7h14v13H5zM9 12h6M9 16h4',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-1 2 15.5-3.5 1z',
  // Shelves with a tag on one: what is on them, and what is worth keeping.
  catalog: 'M4 5h16v4H4zM4 11h16v4H4zM4 17h10v3H4zM17 18.5h3',
  quality: 'M7 4h10l4 5-9 11L3 9zM3 9h18M10 4 8.5 9 12 20l3.5-11L14 4',
  calendar: 'M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5M8 14.5h3v3H8z',
  cleaner: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  hunting: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-4-4M11 8v6M8 11h6',
  tdarr: 'M4 9a8 8 0 0 1 14.5-3.5M20 4v4h-4M20 15a8 8 0 0 1-14.5 3.5M4 20v-4h4M10 9.5v5l4-2.5z',
  gatekeeper: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12l4 4M14 12l-4 4',
  // A play triangle with an arrow leaving it: what is changed while it plays.
  convertedStreams: 'M4 6v12l8-6zM14 8h6M17 5l3 3-3 3M14 16h6',
  // A gauge: how much of the upload the streams use.
  delivery: 'M4 17a8 8 0 1 1 16 0M12 17l4-5M3 20.5h18',
  trash: 'M12 3 4 6v6c0 4.5 3.4 8.2 8 9 4.6-.8 8-4.5 8-9V6zM8.5 12l2.5 2.5 4.5-5',
  indexers:
    'M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  indexerInsights: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  storage:
    'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  backups: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4M12 8v4l3 2',
  // A key: what other programs may read.
  // A page with lines: what the API answers.
  apiReference: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5',
  apiKeys: 'M11.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM11.5 12H21M17 12v3M20 12v2.5',
  // A shield with a keyhole: what is kept of people.
  privacy:
    'M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3zM12 9a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 12v3',
  settings:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.5 4a8.5 8.5 0 0 0-.2-1.8l2-1.6-2-3.4-2.4 1a8 8 0 0 0-3-1.8L14.5 2h-5l-.4 2.4a8 8 0 0 0-3 1.8l-2.4-1-2 3.4 2 1.6a8.5 8.5 0 0 0 0 3.6l-2 1.6 2 3.4 2.4-1a8 8 0 0 0 3 1.8l.4 2.4h5l.4-2.4a8 8 0 0 0 3-1.8l2.4 1 2-3.4-2-1.6c.1-.6.2-1.2.2-1.8z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-4-4',
  menu: 'M4 7h16M4 12h16M4 17h16',
  rail: 'M4 4h16v16H4zM9 4v16',
  collapse: 'M4 4h16v16H4zM9 4v16M16 9.5 13.5 12l2.5 2.5',
  expand: 'M4 4h16v16H4zM9 4v16M13.5 9.5 16 12l-2.5 2.5',
  chevron: 'm9 6 6 6-6 6',
  service: 'M4 6h16v5H4zM4 13h16v5H4zM8 8.5h.01M8 15.5h.01',
  appearance:
    'M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.5-1.1-1.9-1.1-3 0-.9.7-1.4 1.6-1.4H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 12h.01M9.5 8h.01M14.5 8h.01',
  people: PEOPLE_ICON,
  // A phone beside a screen: the devices people play on.
  devices:
    'M3 5h13v9H3zM6 18h7M9.5 14v4M19 8h-1.5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1H19a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1z',
  // A shield with a mark: what an admin should look at.
  signals: 'M12 3 5 6v5.5c0 4.2 2.8 7.6 7 9.5 4.2-1.9 7-5.3 7-9.5V6zM12 8.5v4M12 15.5h.01',
  // A bolt into a shield's rule: something happens, so something is done.
  automations: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
  users: PEOPLE_ICON,
  notifications: 'M6 17V11a6 6 0 1 1 12 0v6l2 2H4zM10 21h4',
};

export function NavIcon({ id, className = 'size-5' }: { id: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      <path d={ICONS[id] ?? ICONS.overview} />
    </svg>
  );
}
