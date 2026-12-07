// The place a page belongs to: its name, which every page header shows as the
// title, and for places with several pages (Quality: scores, searches,
// profiles) an underlined tab row under that title. Filters inside a page
// use pill tracks, so the two never look alike.
import { Link, useRouterState } from '@tanstack/react-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useEdgeFade } from '../ui';
import { hubLabelKey, hubsFor, isActive, isHubActive, pathOf, type NavHub } from './model';
import { COUNT_TONE } from './tone';
import type { NavBadge } from './state';

interface Place {
  /** The place's name, shown as the page title. */
  title: string;
  /** The tab row, or null for a place with one page. */
  tabs: ReactNode;
}

interface PlaceState {
  /** Null on a page outside every place (settings, an unknown address). */
  place: Place | null;
  /** True while the "page not found" page is shown. */
  lost: boolean;
  /** The "page not found" page calls this while it is mounted, so no place or nav item claims the address. */
  markLost: (lost: boolean) => void;
}

const PlaceContext = createContext<PlaceState | null>(null);

/** The current place. Null outside the app shell (sign-in, setup). */
export const usePlaceState = () => useContext(PlaceContext);

/**
 * Marks the current address as unknown while the calling page is mounted: no
 * place, no current nav item, "Page not found" as the browser title. Leaving
 * the page clears it, whatever address comes next.
 */
export function useLostPage() {
  const state = useContext(PlaceContext);
  const mark = state?.markLost;
  useLayoutEffect(() => {
    if (!mark) return;
    mark(true);
    return () => mark(false);
  }, [mark]);
}

/** The address the navigation marks as current: none on an unknown address. */
export function useNavPath(pathname: string) {
  return useContext(PlaceContext)?.lost ? '' : pathname;
}

export function PlaceProvider({
  tabs,
  pathname,
  badges,
  children,
}: {
  tabs: string[];
  pathname: string;
  /** Counts shown on a page's tab, next to the page they count. */
  badges: Record<string, NavBadge | undefined>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // A counter, so a "not found" page that mounts before the last one unmounts keeps the mark.
  const [lostCount, setLostCount] = useState(0);
  const markLost = useCallback((on: boolean) => setLostCount((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const isLost = lostCount > 0;
  // Settings names its section in the browser title too: "Backups · Settings".
  const section = useRouterState({ select: (s) => (s.location.search as { section?: unknown }).section });
  const settingsSection =
    typeof section === 'string' &&
    [
      'instances',
      'users',
      'notifications',
      'backups',
      'privacy',
      'apiKeys',
      'apiReference',
      'appearance',
    ].includes(section)
      ? section
      : null;
  const hub = isLost ? undefined : hubsFor(tabs).find((h) => isHubActive(h, pathname));
  const place = hub
    ? {
        title: t(hubLabelKey(hub.id)),
        tabs: hub.tabs.length > 1 ? <HubTabs hub={hub} pathname={pathname} badges={badges} /> : null,
      }
    : null;
  // The browser tab and history name the page too: "Storage · Library – Wardarr".
  const page = hub?.tabs.find((id) => isActive(id, pathname));
  const name = isLost
    ? t('ui.notFound.title')
    : !hub
      ? isActive('settings', pathname)
        ? settingsSection
          ? `${t(settingsSection === 'backups' ? 'backups.title' : `ui.settings.${settingsSection}`)} · ${t('ui.tabs.settings')}`
          : t('ui.tabs.settings')
        : null
      : hub.tabs.length > 1 && page
        ? `${t(`ui.tabs.${page}`)} · ${place!.title}`
        : place!.title;
  useEffect(() => {
    document.title = name ? `${name} – Wardarr` : 'Wardarr';
  }, [name]);
  return <PlaceContext.Provider value={{ place, lost: isLost, markLost }}>{children}</PlaceContext.Provider>;
}

/**
 * The place's name and its tab row. It sits outside the page transition, so
 * it stays still while the pages of a place change under it, and the tab
 * that was clicked keeps focus.
 */
export function PlaceHeader() {
  const state = useContext(PlaceContext);
  const place = state?.place;
  if (!place) return null;
  return (
    <header className="mb-4 flex flex-col gap-4">
      <div className="flex min-h-11 items-center">
        <h1
          tabIndex={-1}
          className="min-w-0 truncate text-2xl font-semibold tracking-tight outline-none sm:text-3xl"
        >
          {place.title}
        </h1>
      </div>
      {place.tabs}
    </header>
  );
}

/** One link in a page-navigation row: the place tabs, and the sections of Settings. */
export const placeTab = (active: boolean) =>
  `relative -mb-px flex h-10 items-center border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors pointer-coarse:h-11 focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset ${active ? 'border-accent text-text' : 'border-transparent text-muted hover:border-border hover:text-text'}`;

function HubTabs({
  hub,
  pathname,
  badges,
}: {
  hub: NavHub;
  pathname: string;
  badges: Record<string, NavBadge | undefined>;
}) {
  const { t } = useTranslation();
  return (
    <PageTabRow label={t('ui.nav.sections', { place: t(hubLabelKey(hub.id)) })} active={pathname}>
      {hub.tabs.map((id) => {
        const active = isActive(id, pathname);
        return (
          <li key={id}>
            {/* Switching pages of one place replaces the history step, like the Settings sections. */}
            <Link
              to={pathOf(id)}
              replace
              activeOptions={{ exact: true }}
              aria-current={active ? 'page' : undefined}
              className={placeTab(active)}
            >
              {t(`ui.tabs.${id}`)}
              {badges[id] ? (
                <span
                  className={`ml-1.5 min-w-5 rounded-full px-1.5 text-center text-xs leading-5 font-semibold tabular-nums ${COUNT_TONE[badges[id].tone]}`}
                >
                  <span aria-hidden>{badges[id].count}</span>
                  <span className="sr-only">
                    {t(`ui.nav.badge.${id}`, {
                      count: badges[id].count,
                      defaultValue: String(badges[id].count),
                    })}
                  </span>
                </span>
              ) : null}
            </Link>
          </li>
        );
      })}
    </PageTabRow>
  );
}

/**
 * An underlined row of page links. When it is wider than the screen it
 * scrolls sideways, fades at the edge that has more, and keeps the current
 * page in view.
 */
export function PageTabRow({
  label,
  active,
  children,
}: {
  label: string;
  active: string;
  children: ReactNode;
}) {
  const [ref, fade] = useEdgeFade<HTMLElement>(active, '[aria-current="page"]');
  return (
    <nav
      ref={ref}
      aria-label={label}
      className="-mx-1 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={fade}
    >
      <ul className="flex w-max min-w-full gap-1 border-b border-border">{children}</ul>
    </nav>
  );
}

/**
 * After a jump from an overlay (search, the phone menu), after signing in and
 * after a link to another page, focus goes to the new page's title, so the
 * next Tab starts at the top of that page. From a link the old page is still
 * on screen for a moment: `leaving` waits for a title that is not its one.
 */
export function focusPageTitle(options?: { leaving?: boolean }) {
  const before = options?.leaving ? document.querySelector<HTMLElement>('main h1') : null;
  let tries = 0;
  const attempt = () => {
    const title = document.querySelector<HTMLElement>('main h1');
    // A place keeps its title between its pages: after a while that one is it.
    if (title && (title !== before || tries >= 20)) title.focus({ preventScroll: true });
    else if (tries++ < 30) requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}

/** Set before the app shell appears (signed in, setup finished): it then focuses the page's title. */
let titleOnArrival = false;
export function focusTitleOnArrival() {
  titleOnArrival = true;
}
/** Called once by the app shell when it appears. */
export function takeArrivalFocus() {
  if (!titleOnArrival) return;
  titleOnArrival = false;
  focusPageTitle();
  // The first page can still change its title while the navigation loads (its own
  // title gives way to the place's): a title that leaves with the focus hands it on.
  const onOut = (e: FocusEvent) => {
    if (!(e.target instanceof HTMLHeadingElement) || e.relatedTarget) return;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (!now || now === document.body) focusPageTitle();
    });
  };
  document.addEventListener('focusout', onOut);
  window.setTimeout(() => document.removeEventListener('focusout', onOut), 2000);
}
