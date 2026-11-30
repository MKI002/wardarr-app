// The app shell: sidebar on wide screens, top and bottom bar on phones, the
// command palette everywhere, and the current page in between.
import { Outlet, useRouterState } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CommandPalette } from './nav/CommandPalette';
import { PlaceHeader, PlaceProvider, takeArrivalFocus } from './nav/HubTabs';
import { BottomBar, MobileHeader } from './nav/MobileNav';
import { Sidebar } from './nav/Sidebar';
import { useNavBadges, useNavTabs, usePaletteShortcut, useStored } from './nav/state';
import { useSession } from '../lib/session';
import { ToastProvider } from './Toast';
import { ViewTransition } from './ui';

export { useCapabilityTabs as useTabs } from './nav/state';

/**
 * Says "Loading…" to screen readers when part of the page has been busy
 * (`aria-busy`) for a second, so a slow page is not silent. Quick loads say
 * nothing.
 */
function LoadingAnnouncer() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const main = document.getElementById('main');
    if (!main) return;
    let timer: number | undefined;
    const check = () => {
      const now = !!main.querySelector('[aria-busy="true"]:not(button)');
      if (now && timer === undefined) timer = window.setTimeout(() => setBusy(true), 1000);
      if (!now) {
        window.clearTimeout(timer);
        timer = undefined;
        setBusy(false);
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(main, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-busy'],
    });
    check();
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {busy ? t('ui.common.loading') : ''}
    </p>
  );
}

export function Layout() {
  const { t } = useTranslation();
  const { me } = useSession();
  // The places never wait for the server, so the frame stays while a page loads or fails.
  const tabs = useNavTabs(me.role === 'admin' ? 'admin' : 'user');
  const badges = useNavBadges(tabs);
  // The router matches addresses regardless of case; the navigation does too.
  const pathname = useRouterState({ select: (s) => s.location.pathname }).toLowerCase();
  const [rail, setRail] = useStored('wardarr.nav.rail', false);
  const [palette, setPalette] = useState(false);
  const openPalette = useCallback(() => setPalette(true), []);
  const togglePalette = useCallback(() => setPalette((open) => !open), []);
  usePaletteShortcut(togglePalette);
  // Just signed in or set up: the page's title takes the focus, not the window's top.
  useEffect(takeArrivalFocus, []);
  // Back or Forward while search is open closes it, so it never hangs over another page.
  const [seen, setSeen] = useState(pathname);
  if (seen !== pathname) {
    setSeen(pathname);
    setPalette(false);
  }

  return (
    <ToastProvider inset={rail ? 'lg:pl-[4.5rem]' : 'lg:pl-60'}>
      <PlaceProvider tabs={tabs} pathname={pathname} badges={badges}>
        <div className="min-h-dvh pb-20 lg:pb-0">
          <a
            href="#main"
            // The page itself takes the focus, so the next Tab and a screen reader start there.
            onClick={(e) => {
              const main = document.getElementById('main');
              if (!main) return;
              e.preventDefault();
              main.focus();
              main.scrollIntoView({ block: 'start' });
            }}
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
          >
            {t('ui.nav.skip')}
          </a>
          <Sidebar
            tabs={tabs}
            pathname={pathname}
            rail={rail}
            onRail={setRail}
            onSearch={openPalette}
            badges={badges}
          />
          <MobileHeader onSearch={openPalette} />

          {/* A page that is too wide must not push the phone's bottom bar off screen. */}
          <div
            className={`overflow-x-clip transition-[padding] duration-150 ease-out ${rail ? 'lg:pl-[4.5rem]' : 'lg:pl-60'}`}
          >
            <main
              id="main"
              tabIndex={-1}
              className="mx-auto max-w-6xl px-4 py-6 outline-none lg:px-8 lg:py-8"
            >
              <PlaceHeader />
              <ViewTransition view={pathname.split('/')[1] ?? ''}>
                <Outlet />
              </ViewTransition>
              {/* Where a page's save bar docks: across the content column at the
                  window's bottom (above the phone's bottom bar), after the content
                  once the page is scrolled to its end. */}
              <div
                id="page-bottom"
                className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 lg:bottom-0 lg:-mx-8"
              />
            </main>
          </div>

          <LoadingAnnouncer />
          <BottomBar tabs={tabs} pathname={pathname} badges={badges} />
          <CommandPalette open={palette} onOpenChange={setPalette} tabs={tabs} pathname={pathname} />
        </div>
      </PlaceProvider>
    </ToastProvider>
  );
}
