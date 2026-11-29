// Phones and tablets: a slim top bar (logo, search, account), a bottom bar with
// the four most used places, and "Menu", a sheet with the other places and
// their pages.
import * as RadixDialog from '@radix-ui/react-dialog';
import { Link } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
    <span
      aria-hidden
      className={`absolute -top-1.5 left-[calc(50%+8px)] min-w-[18px] rounded-full px-1 text-center text-[11px] leading-[18px] font-semibold tabular-nums ring-2 ring-bg ${COUNT_TONE[badge.tone]}`}
    >
      {badge.count}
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
  const [menu, setMenu] = useState(false);
  // Back, Forward or a wider window (a tablet turned sideways) closes the sheet,
  // so it never stays open over another page or as an invisible layer.
  const [seen, setSeen] = useState(address);
  if (seen !== address) {
    setSeen(address);
    setMenu(false);
  }
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1024px)');
    const onChange = () => wide.matches && setMenu(false);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);
  const hubs = hubsFor(tabs);
  const { primary, rest } = phoneHubs(hubs, tabs.includes('settings'));
  // Menu is marked only when one of its places is open (not on an unknown address).
  const elsewhere =
    rest &&
    [...hubs.filter((h) => !primary.includes(h)), { id: 'settings', tabs: ['settings'] }].some((h) =>
      isHubActive(h, pathname),
    );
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
                data-active={elsewhere || undefined}
                className={`${ITEM} ${elsewhere ? 'text-text' : 'text-muted'}`}
              >
                <IconPill active={elsewhere}>
                  <NavIcon id="menu" className={`size-5 ${elsewhere ? 'text-accent' : ''}`} />
                  <Dot badge={restBadge} />
                </IconPill>
                {t('ui.nav.menu')}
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
          ...(tabs.includes('settings') ? [{ id: 'settings', tabs: ['settings'] }] : []),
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
  const jump = () => {
    jumped.current = true;
    close();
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
                    {t('ui.nav.morePlaces')}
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
                      const icon = (
                        <span className="relative">
                          <NavIcon
                            id={hub.id}
                            className={`size-5 ${active ? 'text-accent' : 'text-muted'}`}
                          />
                          <Dot badge={badge} />
                        </span>
                      );
                      // A place with one page is one link; a place with several
                      // is a heading over its pages, so no target appears twice.
                      if (hub.tabs.length < 2)
                        return (
                          <li key={hub.id}>
                            <Link
                              to={hubPath(hub)}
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
                          <h3 className="flex h-10 items-center gap-3 px-3 text-sm font-semibold">
                            {icon}
                            {t(hubLabelKey(hub.id))}
                          </h3>
                          <ul className="mb-1 flex flex-col">
                            {hub.tabs.map((id) => {
                              const here = isActive(id, pathname);
                              return (
                                <li key={id}>
                                  <Link
                                    to={pathOf(id)}
                                    activeOptions={{ exact: true }}
                                    onClick={jump}
                                    aria-current={here ? 'page' : undefined}
                                    className={`${SHEET_ROW} pl-11 ${here ? 'bg-surface-2 font-medium text-accent' : 'text-text'}`}
                                  >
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
