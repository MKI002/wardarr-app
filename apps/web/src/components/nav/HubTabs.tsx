// The place a page belongs to: its name, which every page header shows as the
// title, and for places with several pages (Library: statistics, storage,
// transcoding) an underlined tab row under that title. Filters inside a page
// use pill tracks, so the two never look alike.
import { Link } from '@tanstack/react-router';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { hubLabelKey, hubsFor, isActive, isHubActive, pathOf, type NavHub } from './model';

interface Place {
  /** The place's name, shown as the page title. */
  title: string;
  /** The tab row, or null for a place with one page. */
  tabs: ReactNode;
}

const PlaceContext = createContext<Place | null>(null);

/** The current place, for the page header. Null outside the app shell (sign-in, setup). */
export const usePlace = () => useContext(PlaceContext);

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
  const hub = hubsFor(tabs).find((h) => isHubActive(h, pathname));
  const place = hub
    ? {
        title: t(hubLabelKey(hub.id)),
        tabs: hub.tabs.length > 1 ? <HubTabs hub={hub} pathname={pathname} /> : null,
      }
    : null;
  // The browser tab and history name the page too: "Storage · Library – Wardarr".
  const page = hub?.tabs.find((id) => isActive(id, pathname));
  const name = !hub
    ? isActive('settings', pathname)
      ? t('ui.tabs.settings')
      : null
    : hub.tabs.length > 1 && page
      ? `${t(`ui.tabs.${page}`)} · ${place!.title}`
      : place!.title;
  useEffect(() => {
    document.title = name ? `${name} – Wardarr` : 'Wardarr';
  }, [name]);
  return <PlaceContext.Provider value={place}>{children}</PlaceContext.Provider>;
}

function HubTabs({ hub, pathname }: { hub: NavHub; pathname: string }) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('ui.nav.sections', { place: t(hubLabelKey(hub.id)) })}
      className="-mx-1 overflow-x-auto px-1"
    >
      <ul className="flex w-max min-w-full gap-5 border-b border-border">
        {hub.tabs.map((id) => {
          const active = isActive(id, pathname);
          return (
            <li key={id}>
              <Link
                to={pathOf(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative -mb-px flex h-10 items-center pointer-coarse:h-11 border-b-2 text-sm font-medium whitespace-nowrap transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${active ? 'border-accent text-text' : 'border-transparent text-muted hover:border-border hover:text-text'}`}
              >
                {t(`ui.tabs.${id}`)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
