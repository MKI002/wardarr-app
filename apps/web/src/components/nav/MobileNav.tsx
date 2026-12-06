// Phones and tablets: a slim top bar (logo, search, account), a bottom bar with
// the four most used places, and "Menu", a sheet with the other places and
// their pages.
import * as RadixDialog from '@radix-ui/react-dialog';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from '../charts';
import { useReturnFocus } from '../Dialog';
import { Logo } from '../ui';
import {
  NavIcon,
  hubBadge,
  hubLabelKey,
  hubPath,
  hubsFor,
  isActive,
  isHubActive,
  pathOf,
  phoneHubs,
  type NavHub,
} from './model';
import { focusPageTitle, useNavPath } from './HubTabs';
import { AccountMenu, COUNT_TONE, HomeLink } from './Sidebar';
import type { NavBadge } from './state';

const ITEM =
  'flex min-w-16 flex-col items-center gap-0.5 px-2 pt-1.5 pb-1.5 text-[11px] font-medium [-webkit-tap-highlight-color:transparent]';

/** The active place gets a soft pill behind its icon, like the sidebar's fill. */
function IconPill({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <span
      className={`relative flex h-7 w-12 items-center justify-center rounded-full ${active ? 'bg-surface-2' : ''}`}
    >
      {children}
    </span>
  );
}

function Dot({ badge }: { badge?: NavBadge }) {
  if (!badge) return null;
  return (
    <>
      <span
        aria-hidden
        className={`absolute -top-1.5 left-[calc(50%+4px)] min-w-[18px] rounded-full px-1 text-center text-[11px] leading-[18px] font-semibold tabular-nums ring-2 ring-bg ${COUNT_TONE[badge.tone]}`}
      >
        {badge.count}
      </span>
    </>
  );
}

/** The count in words for screen readers, read after the place's name. */
function DotText({ badge }: { badge?: NavBadge }) {
  const { t } = useTranslation();
  if (!badge) return null;
  return (
    <span className="sr-only">
      {', '}
      {t('ui.nav.badge.issues', { count: badge.count, defaultValue: String(badge.count) })}
    </span>
  );
}

export function MobileHeader({ onSearch }: { onSearch: () => void }) {
  const { t } = useTranslation();
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-bg/85 backdrop-blur lg:hidden">
      <div className="flex h-14 items-center gap-2 px-4">
        <HomeLink className="flex min-h-11 items-center rounded-lg">
          <Logo />
        </HomeLink>
        <button
          type="button"
          onClick={onSearch}
          className="ml-auto flex size-11 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-text"
          aria-label={t('ui.nav.search')}
        >
          <NavIcon id="search" />
        </button>
        <AccountMenu side="bottom" />
      </div>
    </header>
  );
}

export function BottomBar({
  tabs,
  pathname: address,
  badges,
}: {
  tabs: string[];
  pathname: string;
  badges: Record<string, NavBadge | undefined>;
}) {
  const { t } = useTranslation();
  const pathname = useNavPath(address);
  // The open sheet is a step in the history, so the system Back closes it
  // instead of leaving the page. A link in it replaces that step.
  const router = useRouter();
  const menu = useRouterState({
    select: (s) => (s.location.state as { menuSheet?: boolean }).menuSheet === true,
  });
  const setMenu = useCallback(
    (open: boolean) => {
      const { href, state } = router.history.location;
      const isOpen = (state as { menuSheet?: boolean }).menuSheet === true;
      if (open && !isOpen) router.history.push(href, { ...state, menuSheet: true });
      else if (!open && isOpen) router.history.back();
    },
    [router],
  );
  // A reload keeps the history step but not the sheet: it starts closed.
  useEffect(() => {
    const { href, state } = router.history.location;
    if ((state as { menuSheet?: boolean }).menuSheet)
      router.history.replace(href, { ...state, menuSheet: undefined });
  }, [router]);
  // A wider window (a tablet turned sideways) closes it, so it never stays as an invisible layer.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1024px)');
    const onChange = () => wide.matches && setMenu(false);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, [setMenu]);
  const hubs = hubsFor(tabs);
  const { primary, rest } = phoneHubs(hubs, tabs.includes('settings'));
  // Menu is marked only when one of its places is open (not on an unknown address).
  const behindMenu = rest
    ? [
        ...hubs.filter((h) => !primary.includes(h)),
        { id: 'settings', place: 'settings', tabs: ['settings'] },
      ].find((h) => isHubActive(h, pathname))
    : undefined;
  const elsewhere = !!behindMenu;
  const elsewhereName = behindMenu ? t(hubLabelKey(behindMenu.id)) : '';
  const restBadge = rest
    ? hubs
        .filter((h) => !primary.includes(h))
        .map((h) => hubBadge(h, badges))
        .find(Boolean)
    : undefined;

  return (
    <>
      <nav
        aria-label={t('ui.nav.main')}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
      >
        <ul className="mx-auto flex max-w-xl justify-around">
          {primary.map((hub) => {
            const active = isHubActive(hub, pathname);
            return (
              <li key={hub.id} className="relative">
                <Link
                  to={hubPath(hub)}
                  activeOptions={{ exact: true }}
                  className={`${ITEM} ${active ? 'text-text' : 'text-muted'}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <IconPill active={active}>
                    <NavIcon id={hub.id} className={`size-5 ${active ? 'text-accent' : ''}`} />
                    <Dot badge={hubBadge(hub, badges)} />
                  </IconPill>
                  {t(hubLabelKey(hub.id))}
                  <DotText badge={hubBadge(hub, badges)} />
                </Link>
              </li>
            );
          })}
          {rest ? (
            <li className="relative">
              <button
                type="button"
                onClick={() => setMenu(true)}
                aria-haspopup="dialog"
                aria-expanded={menu}
                aria-current={elsewhere ? 'page' : undefined}
                data-active={elsewhere || undefined}
                className={`${ITEM} ${elsewhere ? 'text-text' : 'text-muted'}`}
              >
                <IconPill active={elsewhere}>
                  <NavIcon id="menu" className={`size-5 ${elsewhere ? 'text-accent' : ''}`} />
                  <Dot badge={restBadge} />
                </IconPill>
                {t('ui.nav.menu')}
                {elsewhere ? (
                  <span className="sr-only">
                    {', '}
                    {t('ui.nav.menuOpenPlace', { place: elsewhereName })}
                  </span>
                ) : null}
                <DotText badge={restBadge} />
              </button>
            </li>
          ) : null}
        </ul>
      </nav>
      <MenuSheet
        open={menu}
        onOpenChange={setMenu}
        hubs={[
          ...hubs.filter((h) => !primary.includes(h)),
          ...(tabs.includes('settings') ? [{ id: 'settings', place: 'settings', tabs: ['settings'] }] : []),
        ]}
        pathname={pathname}
        badges={badges}
      />
    </>
  );
}

const SHEET_ROW =
  'flex h-11 items-center rounded-lg px-3 text-sm [-webkit-tap-highlight-color:transparent] hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset';

function MenuSheet({
  open,
  onOpenChange,
  hubs,
  pathname,
  badges,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The places that are not in the bottom bar. */
  hubs: NavHub[];
  pathname: string;
  badges: Record<string, NavBadge | undefined>;
}) {
  const { t } = useTranslation();
  // A link closes the sheet and hands focus to the new page's title, as the
  // search does; closing without a jump returns focus to Menu.
  const jumped = useRef(false);
  const close = () => onOpenChange(false);
  // The link replaces the sheet's history step itself; going Back first would race it.
  const jump = () => {
    jumped.current = true;
  };
  const returnFocus = useReturnFocus(open);
  const calm = useCalm();
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] lg:hidden"
                initial={calm ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: calm ? 0 : 0.12 } }}
                transition={{ duration: 0.15 }}
              />
            </RadixDialog.Overlay>
            <RadixDialog.Content
              asChild
              forceMount
              aria-describedby={undefined}
              onOpenAutoFocus={(e) => {
                // Start on the first place, not on Close: a first Enter should go somewhere.
                const first = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(
                  'nav a, ul a',
                );
                if (first) {
                  e.preventDefault();
                  first.focus();
                }
              }}
              onCloseAutoFocus={(e) => {
                if (jumped.current) {
                  jumped.current = false;
                  e.preventDefault();
                  focusPageTitle();
                } else returnFocus(e);
              }}
            >
              <motion.div
                className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border border-border bg-surface px-3 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-2xl lg:hidden"
                initial={calm ? false : { y: '100%' }}
                animate={{ y: 0 }}
                exit={
                  calm
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { y: '100%', transition: { type: 'tween', duration: 0.16, ease: 'easeIn' } }
                }
                transition={
                  calm ? { duration: 0 } : { type: 'tween', duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }
                }
                drag="y"
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.6 }}
                onDragEnd={(_, info) => {
                  if (info.offset.y > 80 || info.velocity.y > 500) close();
                }}
              >
                <div className="mx-auto mb-1 h-1 w-10 rounded-full bg-border" aria-hidden />
                <div className="mb-1 flex items-center justify-between pl-3">
                  <RadixDialog.Title className="text-base font-semibold">
                    {t('ui.nav.menu')}
                  </RadixDialog.Title>
                  <RadixDialog.Close
                    className="flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                    aria-label={t('ui.common.close')}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden
                    >
                      <path d="M6 6l12 12M18 6 6 18" />
                    </svg>
                  </RadixDialog.Close>
                </div>
                <nav aria-label={t('ui.nav.menu')}>
                  <ul className="flex flex-col gap-0.5">
                    {hubs.map((hub) => {
                      const active = isHubActive(hub, pathname);
                      const badge = hubBadge(hub, badges);
                      // A place with one page is one link; a place with several
                      // is a heading over its pages, so no target appears twice.
                      const icon = (
                        <NavIcon
                          id={hub.id}
                          className={`size-5 shrink-0 ${active ? 'text-accent' : 'text-muted'}`}
                        />
                      );
                      // Settings stands apart, as in the sidebar.
                      const apart = hub.id === 'settings' ? 'mt-1 border-t border-border pt-1' : '';
                      if (hub.tabs.length < 2)
                        return (
                          <li key={hub.id} className={apart}>
                            <Link
                              to={hubPath(hub)}
                              replace
                              activeOptions={{ exact: true }}
                              onClick={jump}
                              aria-current={active ? 'page' : undefined}
                              className={`${SHEET_ROW} gap-3 font-medium ${active ? 'bg-surface-2 text-accent' : 'text-text'}`}
                            >
                              {icon}
                              {t(hubLabelKey(hub.id))}
                            </Link>
                          </li>
                        );
                      return (
                        <li key={hub.id} className="flex flex-col">
                          {/* A label, not a row: no icon, quieter than the links under it,
                              which share one left edge with every other row. */}
                          <h3 className="mt-1 flex h-8 items-end px-3 pb-1 text-xs font-medium text-muted">
                            {t(hubLabelKey(hub.id))}
                            {badge ? <span className="sr-only">{badge.count}</span> : null}
                          </h3>
                          <ul className="mb-1 flex flex-col">
                            {hub.tabs.map((id) => {
                              const here = isActive(id, pathname);
                              return (
                                <li key={id}>
                                  <Link
                                    to={pathOf(id)}
                                    replace
                                    activeOptions={{ exact: true }}
                                    onClick={jump}
                                    aria-current={here ? 'page' : undefined}
                                    className={`${SHEET_ROW} gap-3 font-medium ${here ? 'bg-surface-2 text-accent' : 'text-text'}`}
                                  >
                                    <NavIcon
                                      id={id}
                                      className={`size-5 shrink-0 ${here ? 'text-accent' : 'text-muted'}`}
                                    />
                                    {t(`ui.tabs.${id}`)}
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                </nav>
              </motion.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}
