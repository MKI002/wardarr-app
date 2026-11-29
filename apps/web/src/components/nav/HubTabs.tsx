// The place a page belongs to: its name, which every page header shows as the
// title, and for places with several pages (Library: statistics, storage,
// transcoding) an underlined tab row under that title. Filters inside a page
// use pill tracks, so the two never look alike.
import { Link } from '@tanstack/react-router';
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
import { hubLabelKey, hubsFor, isActive, isHubActive, pathOf, type NavHub } from './model';

interface Place {
  /** The place's name, shown as the page title. */
  title: string;
  /** The tab row, or null for a place with one page. */
  tabs: ReactNode;
}

interface PlaceState {
  /** Null on a page outside every place (settings, an unknown address). */
  place: Place | null;
  /** Where the page's own actions go: beside the place title. */
  slot: HTMLElement | null;
  setSlot: (el: HTMLElement | null) => void;
  /** An unknown address calls this, so no place claims it. */
  markLost: (pathname: string) => void;
}

const PlaceContext = createContext<PlaceState | null>(null);

/** The current place and the slot for page actions. Null outside the app shell (sign-in, setup). */
export const usePlaceState = () => useContext(PlaceContext);

/** Marks the current address as unknown: no place, no tab, "Page not found" as the browser title. */
export function useLostPage(pathname: string) {
  const state = useContext(PlaceContext);
  const mark = state?.markLost;
  useLayoutEffect(() => {
    mark?.(pathname);
  }, [mark, pathname]);
}

export function PlaceProvider({
  tabs,
  pathname,
  children,
}: {
  tabs: string[];
  pathname: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  const markLost = useCallback((path: string) => setLost(path), []);
  const isLost = lost === pathname;
  const hub = isLost ? undefined : hubsFor(tabs).find((h) => isHubActive(h, pathname));
  const place = hub
    ? {
        title: t(hubLabelKey(hub.id)),
        tabs: hub.tabs.length > 1 ? <HubTabs hub={hub} pathname={pathname} /> : null,
      }
    : null;
  // The browser tab and history name the page too: "Storage · Library – Wardarr".
  const page = hub?.tabs.find((id) => isActive(id, pathname));
  const name = isLost
    ? t('ui.notFound.title')
    : !hub
      ? isActive('settings', pathname)
        ? t('ui.tabs.settings')
        : null
      : hub.tabs.length > 1 && page
        ? `${t(`ui.tabs.${page}`)} · ${place!.title}`
        : place!.title;
  useEffect(() => {
    document.title = name ? `${name} – Wardarr` : 'Wardarr';
  }, [name]);
  return <PlaceContext.Provider value={{ place, slot, setSlot, markLost }}>{children}</PlaceContext.Provider>;
}

/**
 * The place's name and its tab row. It sits outside the page transition, so
 * it stays still while the pages of a place change under it, and the tab
 * that was clicked keeps focus.
 */
export function PlaceHeader() {
  const state = useContext(PlaceContext);
  const place = state?.place;
  const setSlot = state?.setSlot;
  if (!place) return null;
  return (
    <header className="mb-6 flex flex-col gap-4">
      <div className="flex min-h-11 items-center justify-between gap-6">
        <h1
          tabIndex={-1}
          className="min-w-0 truncate text-2xl font-semibold tracking-tight outline-none sm:text-3xl"
        >
          {place.title}
        </h1>
        <div ref={setSlot} className="hidden shrink-0 items-center gap-2 sm:flex" />
      </div>
      {place.tabs}
    </header>
  );
}

/** One link in a page-navigation row: the place tabs, and the sections of Settings. */
export const placeTab = (active: boolean) =>
  `relative -mb-px flex h-10 items-center border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors pointer-coarse:h-11 focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset ${active ? 'border-accent text-text' : 'border-transparent text-muted hover:border-border hover:text-text'}`;

function HubTabs({ hub, pathname }: { hub: NavHub; pathname: string }) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('ui.nav.sections', { place: t(hubLabelKey(hub.id)) })}
      className="-mx-1 overflow-x-auto px-1"
    >
      <ul className="flex w-max min-w-full gap-1 border-b border-border">
        {hub.tabs.map((id) => {
          const active = isActive(id, pathname);
          return (
            <li key={id}>
              <Link to={pathOf(id)} aria-current={active ? 'page' : undefined} className={placeTab(active)}>
                {t(`ui.tabs.${id}`)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * After a jump from an overlay (search, the phone menu), focus goes to the new
 * page's title, so the next Tab starts at the top of that page.
 */
export function focusPageTitle() {
  let tries = 0;
  const attempt = () => {
    const title = document.querySelector<HTMLElement>('main h1');
    if (title) title.focus({ preventScroll: true });
    else if (tries++ < 20) requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}
