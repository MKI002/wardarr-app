// The desktop navigation: a left sidebar with Wardarr's places, one per
// question. It folds to an icon rail, remembered in this browser.
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useEffect, useId, useRef, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PasswordDialog } from '../PasswordDialog';
import { Guardian } from '../ui';
import { COUNT_TONE } from './tone';

export { COUNT_TONE };
import { useNavPath } from './HubTabs';
import { NavIcon, hubBadge, hubLabelKey, hubPath, hubsFor, isHubActive, pathOf, type NavHub } from './model';
import { isApple, type NavBadge } from './state';

/** The same count pill in the rail and on the phone. */

/**
 * The logo's way home. A plain link, so it is never announced as the current
 * page next to "Home" in the list.
 */
export function HomeLink({ className, children }: { className?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <a
      href={import.meta.env.BASE_URL}
      aria-label={t('ui.nav.home')}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        void navigate({ to: '/' });
      }}
    >
      {children}
    </a>
  );
}

/**
 * A link that never claims to be the current page. TanStack's Link marks
 * itself aria-current when its address is open, which is wrong for a
 * shortcut such as the issue count.
 */
function PlainLink({
  to,
  className,
  children,
  ...rest
}: { to: string; className?: string; children: ReactNode } & Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'href'
>) {
  const navigate = useNavigate();
  return (
    <a
      {...rest}
      href={`${import.meta.env.BASE_URL.replace(/\/$/, '')}${to}`}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        void navigate({ to });
      }}
    >
      {children}
    </a>
  );
}

/**
 * Shown beside an icon in the rail, where the label is hidden. It is drawn in
 * a layer of its own on the page, so a short window that scrolls the rail
 * never clips it.
 */
/** Hides the rail tip that is showing, so pointer and keyboard never show two at once. */
let hideShownTip: (() => void) | null = null;

function RailTip({ children }: { children: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const host = marker.current?.parentElement;
    if (!host) return;
    let timer = 0;
    const hide = () => setAt(null);
    const place = () => {
      if (hideShownTip !== hide) hideShownTip?.();
      hideShownTip = hide;
      const r = host.getBoundingClientRect();
      setAt({ x: r.right + 16, y: r.top + r.height / 2 });
    };
    const enter = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(place, 200);
    };
    const focus = () => {
      if (host.matches(':focus-visible')) place();
    };
    const leave = () => {
      window.clearTimeout(timer);
      if (hideShownTip === hide) hideShownTip = null;
      setAt(null);
    };
    host.addEventListener('pointerenter', enter);
    host.addEventListener('pointerleave', leave);
    host.addEventListener('focus', focus);
    host.addEventListener('blur', leave);
    host.addEventListener('click', leave);
    window.addEventListener('scroll', leave, true);
    return () => {
      window.clearTimeout(timer);
      host.removeEventListener('pointerenter', enter);
      host.removeEventListener('pointerleave', leave);
      host.removeEventListener('focus', focus);
      host.removeEventListener('blur', leave);
      host.removeEventListener('click', leave);
      window.removeEventListener('scroll', leave, true);
    };
  }, []);
  return (
    <span ref={marker} hidden>
      {at
        ? createPortal(
            <span
              aria-hidden
              style={{ left: at.x, top: at.y }}
              className="pointer-events-none fixed z-50 -translate-y-1/2 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium whitespace-nowrap text-text shadow-lg"
            >
              {children}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}

function NavItem({
  hub,
  pathname,
  rail,
  badge,
}: {
  hub: NavHub;
  pathname: string;
  rail: boolean;
  badge?: NavBadge;
}) {
  const { t } = useTranslation();
  const descId = useId();
  const active = isHubActive(hub, pathname);
  const label = t(hubLabelKey(hub.id));
  const badgeTab = hub.tabs.find((id) => id === 'issues') ?? hub.tabs[0]!;
  const badgeText = badge
    ? t(`ui.nav.badge.${badgeTab}`, { count: badge.count, defaultValue: String(badge.count) })
    : '';
  return (
    <li className="relative">
      <Link
        to={hubPath(hub)}
        activeOptions={{ exact: true }}
        aria-current={active ? 'page' : undefined}
        aria-describedby={badge ? descId : undefined}
        className={`group relative flex h-10 items-center gap-3 rounded-lg text-sm font-medium transition-colors [@media(max-height:680px)]:h-8 ${rail ? 'justify-center px-0' : 'px-3'} ${active ? 'text-text' : 'text-muted hover:bg-surface-2/40 hover:text-text'}`}
      >
        {active ? (
          <motion.span
            layoutId="nav-pill"
            className="absolute inset-0 rounded-lg bg-surface-2"
            transition={{ type: 'tween', duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
          />
        ) : null}
        <span className="relative">
          <NavIcon id={hub.id} className={`size-5 ${active ? 'text-accent' : ''}`} />
          {rail && badge ? (
            <span
              aria-hidden
              className={`absolute -top-2.5 left-[calc(50%+9px)] min-w-[18px] rounded-full px-1 text-center text-[11px] leading-[18px] font-semibold tabular-nums ring-2 ring-bg ${COUNT_TONE[badge.tone]}`}
            >
              {badge.count}
            </span>
          ) : null}
        </span>
        <span className={rail ? 'sr-only' : 'relative truncate'}>{label}</span>
        {rail ? <RailTip>{badge ? `${label} · ${badgeText}` : label}</RailTip> : null}
      </Link>
      {/* The count is a pointer shortcut to the list it counts. It is no second tab stop in the
          row: the row already says the count, and the list is one tab away. */}
      {!rail && badge ? (
        <PlainLink
          to={pathOf(badgeTab)}
          tabIndex={-1}
          aria-hidden
          title={badgeText}
          className="absolute top-1/2 right-2 flex h-7 min-w-7 -translate-y-1/2 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        >
          <span
            className={`min-w-6 rounded-full px-1.5 text-center text-xs leading-5 font-semibold tabular-nums transition-[filter] hover:brightness-125 ${COUNT_TONE[badge.tone]}`}
          >
            {badge.count}
          </span>
        </PlainLink>
      ) : null}
      {badge ? (
        <span id={descId} className="sr-only">
          {badgeText}
        </span>
      ) : null}
    </li>
  );
}

function SettingsItem({ pathname, rail }: { pathname: string; rail: boolean }) {
  return (
    <NavItem
      hub={{ id: 'settings', place: 'settings', tabs: ['settings'] }}
      pathname={pathname}
      rail={rail}
    />
  );
}

export function AccountMenu({ rail = false, side = 'top' }: { rail?: boolean; side?: 'top' | 'bottom' }) {
  const { t } = useTranslation();
  const { me, logout } = useAccount();
  const name = me.displayName ?? me.username;
  const [changing, setChanging] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          ref={trigger}
          className={`group relative flex items-center gap-3 rounded-lg text-left text-sm outline-none hover:bg-surface-2/60 focus-visible:ring-2 focus-visible:ring-accent ${rail ? 'size-10 justify-center' : side === 'top' ? 'h-11 w-full px-2' : 'size-11 justify-center'}`}
          aria-label={t('ui.nav.account')}
        >
          {rail ? <RailTip>{`${name} · ${t('ui.nav.account')}`}</RailTip> : null}
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-sm font-semibold uppercase">
            {name.slice(0, 1)}
          </span>
          {!rail && side === 'top' ? (
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{name}</span>
              <span className="block text-xs text-muted">
                {me.role === 'admin' ? t('ui.settings.roleAdmin') : t('ui.settings.roleUser')}
              </span>
            </span>
          ) : null}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side={side}
            align={side === 'top' ? 'start' : 'end'}
            sideOffset={6}
            className="menu-pop z-50 min-w-48 rounded-xl border border-border bg-surface p-1 shadow-lg"
          >
            {/* Beside the full sidebar the name is already on the button. */}
            {rail || side !== 'top' ? <div className="px-3 py-2 text-xs text-muted">{name}</div> : null}
            <DropdownMenu.Item asChild>
              <Link
                to="/settings"
                search={{ section: 'appearance' }}
                className="flex items-center rounded-lg px-3 py-2 text-sm outline-none pointer-coarse:min-h-11 data-[highlighted]:bg-surface-2"
              >
                {t('ui.settings.appearance')}
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => setChanging(true)}
              className="flex cursor-pointer items-center rounded-lg px-3 py-2 text-sm pointer-coarse:min-h-11 outline-none data-[highlighted]:bg-surface-2"
            >
              {t('ui.settings.passwordLink')}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-border" />
            <DropdownMenu.Item
              onSelect={() => void logout()}
              className="flex cursor-pointer items-center rounded-lg px-3 py-2 text-sm pointer-coarse:min-h-11 outline-none data-[highlighted]:bg-surface-2"
            >
              {t('ui.nav.logout')}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <PasswordDialog open={changing} onOpenChange={setChanging} returnFocusTo={() => trigger.current} />
    </>
  );
}

function useAccount() {
  const { me } = useSession();
  const client = useQueryClient();
  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    client.clear();
    window.location.assign(import.meta.env.BASE_URL);
  };
  return { me, logout };
}

export function SearchButton({ rail, onClick }: { rail: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  const keys = isApple() ? '⌘K' : t('ui.nav.ctrlK');
  return (
    <button
      type="button"
      onClick={onClick}
      aria-keyshortcuts="Meta+K Control+K"
      className={`group relative flex h-9 items-center gap-3 rounded-lg text-sm text-muted transition-colors hover:text-text ${rail ? 'w-10 justify-center hover:bg-surface-2/40' : 'w-full border border-border bg-surface/70 px-3 hover:border-accent/40'}`}
    >
      <NavIcon id="search" className="size-4" />
      <span className={rail ? 'sr-only' : ''}>{t('ui.nav.search')}</span>
      {!rail ? (
        <kbd className="ml-auto rounded-md border border-border px-1.5 font-sans text-[11px] leading-5 text-muted">
          {keys}
        </kbd>
      ) : (
        <RailTip>{`${t('ui.nav.search')} · ${keys}`}</RailTip>
      )}
    </button>
  );
}

export function Sidebar({
  tabs,
  pathname: address,
  rail,
  onRail,
  onSearch,
  badges,
}: {
  tabs: string[];
  pathname: string;
  rail: boolean;
  onRail: (rail: boolean) => void;
  onSearch: () => void;
  badges: Record<string, NavBadge | undefined>;
}) {
  const { t } = useTranslation();
  const pathname = useNavPath(address);
  const hubs = hubsFor(tabs);
  const toggle = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    toggle.current?.focus();
  }, [rail]);

  return (
    <aside
      className={`group/side fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-border bg-bg/80 backdrop-blur transition-[width] duration-150 ease-out lg:flex ${rail ? 'w-[4.5rem]' : 'w-60 overflow-x-clip'}`}
    >
      <div
        className={`flex h-16 shrink-0 items-center ${rail ? 'justify-center' : 'justify-between pr-3 pl-5'}`}
      >
        <HomeLink className="inline-flex items-center gap-2 font-semibold tracking-tight">
          <Guardian size={28} />
          {!rail ? <span className="text-lg">Wardarr</span> : null}
        </HomeLink>
      </div>

      <div className={`shrink-0 pb-3 ${rail ? 'flex justify-center' : 'px-3'}`}>
        <SearchButton rail={rail} onClick={onSearch} />
      </div>

      <nav aria-label={t('ui.nav.main')} className="flex min-h-0 flex-1 flex-col">
        {/* Scrolls only in a short window; the top padding keeps the first
            item's focus ring visible, the fade shows there is more below. */}
        <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pt-0.5 pb-3 [scrollbar-width:thin] [@media(max-height:680px)]:[mask-image:linear-gradient(to_bottom,black_calc(100%-24px),transparent)]">
          {hubs.map((hub) => (
            <NavItem key={hub.id} hub={hub} pathname={pathname} rail={rail} badge={hubBadge(hub, badges)} />
          ))}
        </ul>
        {tabs.includes('settings') ? (
          <ul className="shrink-0 border-t border-border px-3 pt-3">
            <SettingsItem pathname={pathname} rail={rail} />
          </ul>
        ) : null}
      </nav>

      {/* The account, then the fold control as the last row: it reads like a
          nav item, and its icon stays on the same spot in both states. */}
      <div className={`flex shrink-0 flex-col gap-1 px-3 pt-1 pb-3 ${rail ? 'items-center' : ''}`}>
        <AccountMenu rail={rail} />
        <button
          ref={toggle}
          type="button"
          onClick={() => {
            refocus.current = true;
            onRail(!rail);
          }}
          className={`group relative flex h-10 shrink-0 items-center gap-3 rounded-lg text-sm text-muted hover:bg-surface-2/40 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${rail ? 'w-10 justify-center' : 'px-3'}`}
          aria-label={rail ? t('ui.nav.expand') : undefined}
        >
          <NavIcon id={rail ? 'expand' : 'collapse'} className="size-5" />
          {rail ? <RailTip>{t('ui.nav.expand')}</RailTip> : <span>{t('ui.nav.collapse')}</span>}
        </button>
      </div>
    </aside>
  );
}
