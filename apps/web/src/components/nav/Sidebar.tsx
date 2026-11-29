// The desktop navigation: a left sidebar with Wardarr's places, one per
// question. It folds to an icon rail, remembered in this browser.
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useEffect, useId, useRef, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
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

/** Shown beside an icon in the rail, where the label is hidden. */
function RailTip({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none invisible absolute top-1/2 left-full z-50 ml-4 -translate-y-1/2 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium whitespace-nowrap text-text opacity-0 shadow-lg transition-opacity duration-100 group-hover:visible group-hover:opacity-100 group-hover:delay-200 group-focus-visible:visible group-focus-visible:opacity-100"
    >
      {children}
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
              className={`absolute -top-2 left-[calc(50%+7px)] min-w-[18px] rounded-full px-1 text-center text-[11px] leading-[18px] font-semibold tabular-nums ring-2 ring-bg ${COUNT_TONE[badge.tone]}`}
            >
              {badge.count}
            </span>
          ) : null}
        </span>
        <span className={rail ? 'sr-only' : 'relative truncate'}>{label}</span>
        {rail ? <RailTip>{badge ? `${label} · ${badgeText}` : label}</RailTip> : null}
      </Link>
      {/* The count is its own small link: it opens the list it counts. */}
      {!rail && badge ? (
        <PlainLink
          to={pathOf(badgeTab)}
          aria-label={badgeText}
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
  return <NavItem hub={{ id: 'settings', tabs: ['settings'] }} pathname={pathname} rail={rail} />;
}

export function AccountMenu({ rail = false, side = 'top' }: { rail?: boolean; side?: 'top' | 'bottom' }) {
  const { t } = useTranslation();
  const { me, logout } = useAccount();
  const name = me.displayName ?? me.username;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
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
          <div className="px-3 py-2 text-xs text-muted">{name}</div>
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
            onSelect={() => void logout()}
            className="flex cursor-pointer items-center rounded-lg px-3 py-2 text-sm pointer-coarse:min-h-11 outline-none data-[highlighted]:bg-surface-2"
          >
            {t('ui.nav.logout')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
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
      className={`group relative flex h-9 items-center gap-3 rounded-lg border border-border bg-surface/70 text-sm text-muted transition-colors hover:border-accent/40 hover:text-text ${rail ? 'w-9 justify-center' : 'w-full px-3'}`}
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
      className={`group/side fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-border bg-bg/80 backdrop-blur lg:flex ${rail ? 'w-[4.5rem]' : 'w-60'}`}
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
        {/* The rail keeps overflow visible so its tooltips are not clipped; only
            in a very short window does it scroll, so no item ever hides another. */}
        <ul
          className={`flex min-h-0 flex-1 flex-col gap-1 px-3 pb-3 ${rail ? '[@media(max-height:560px)]:overflow-y-auto' : 'overflow-y-auto'}`}
        >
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
