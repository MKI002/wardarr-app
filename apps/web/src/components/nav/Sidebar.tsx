// The desktop navigation: a left sidebar with Wardarr's places, one per
// question. It folds to an icon rail, remembered in this browser.
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Guardian, spring, type Tone } from '../ui';
import { NavIcon, hubBadge, hubLabelKey, hubPath, hubsFor, isHubActive, type NavHub } from './model';
import { isApple, type NavBadge } from './state';

const BADGE_TONE: Record<Tone, string> = {
  critical: 'bg-critical-bg text-critical',
  warning: 'bg-warning-bg text-warning',
  info: 'bg-info-bg text-info',
  ok: 'bg-ok-bg text-ok',
  neutral: 'bg-bg text-text ring-1 ring-border',
};
const DOT_TONE: Record<Tone, string> = {
  critical: 'bg-critical',
  warning: 'bg-warning-mark',
  info: 'bg-info',
  ok: 'bg-ok',
  neutral: 'bg-muted',
};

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

/** Shown beside an icon in the rail, where the label is hidden. */
function RailTip({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none invisible absolute top-1/2 left-full z-50 ml-3 -translate-y-1/2 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium whitespace-nowrap text-text opacity-0 shadow-lg transition-opacity duration-100 group-hover:visible group-hover:opacity-100 group-hover:delay-200 group-focus-visible:visible group-focus-visible:opacity-100"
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
  return (
    <li className="relative">
      <Link
        to={hubPath(hub)}
        aria-current={active ? 'page' : undefined}
        aria-describedby={badge ? descId : undefined}
        className={`group relative flex h-10 items-center gap-3 rounded-lg text-sm font-medium transition-colors ${rail ? 'justify-center px-0' : 'px-3'} ${active ? 'text-text' : 'text-muted hover:bg-surface-2/60 hover:text-text'}`}
      >
        {active ? (
          <motion.span
            layoutId="nav-pill"
            className="absolute inset-0 rounded-lg bg-surface-2"
            transition={spring}
          />
        ) : null}
        <span className="relative">
          <NavIcon id={hub.id} className={`size-5 ${active ? 'text-accent' : ''}`} />
          {rail && badge ? (
            <span
              aria-hidden
              className={`absolute -top-1.5 -right-2 size-2 rounded-full ring-2 ring-bg ${DOT_TONE[badge.tone]}`}
            />
          ) : null}
        </span>
        <span className={rail ? 'sr-only' : 'relative truncate'}>{label}</span>
        {!rail && badge ? (
          <span
            aria-hidden
            className={`relative ml-auto min-w-6 rounded-full px-1.5 text-center text-xs leading-5 font-semibold tabular-nums ${BADGE_TONE[badge.tone]}`}
          >
            {badge.count}
          </span>
        ) : null}
        {rail ? (
          <RailTip>
            {badge
              ? `${label} · ${t(`ui.nav.badge.${badgeTab}`, { count: badge.count, defaultValue: String(badge.count) })}`
              : label}
          </RailTip>
        ) : null}
      </Link>
      {badge ? (
        <span id={descId} className="sr-only">
          {t(`ui.nav.badge.${badgeTab}`, { count: badge.count, defaultValue: String(badge.count) })}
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
          className="z-50 min-w-48 rounded-xl border border-border bg-surface p-1 shadow-lg"
        >
          <div className="px-3 py-2 text-xs text-muted">{name}</div>
          <DropdownMenu.Item asChild>
            <Link
              to="/settings"
              search={{ section: 'appearance' }}
              className="block rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2"
            >
              {t('ui.settings.appearance')}
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => void logout()}
            className="cursor-pointer rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2"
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
  pathname,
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
      className={`group/side fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-border bg-bg/80 backdrop-blur transition-[width] duration-200 ease-out lg:flex ${rail ? 'w-[4.5rem]' : 'w-60'}`}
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
        {/* The rail keeps overflow visible so its tooltips are not clipped. */}
        <ul className={`flex min-h-0 flex-1 flex-col gap-1 px-3 pb-3 ${rail ? '' : 'overflow-y-auto'}`}>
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

      {/* The fold button stays in this corner in both states and keeps focus when used. */}
      <div
        className={`flex shrink-0 gap-1 px-3 pt-1 pb-3 ${rail ? 'flex-col items-center' : 'items-center'}`}
      >
        <div className={rail ? '' : 'min-w-0 flex-1'}>
          <AccountMenu rail={rail} />
        </div>
        <button
          ref={toggle}
          type="button"
          onClick={() => {
            refocus.current = true;
            onRail(!rail);
          }}
          className="group relative flex size-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          aria-label={rail ? t('ui.nav.expand') : t('ui.nav.collapse')}
        >
          <NavIcon id={rail ? 'expand' : 'collapse'} className="size-[18px]" />
          <RailTip>{rail ? t('ui.nav.expand') : t('ui.nav.collapse')}</RailTip>
        </button>
      </div>
    </aside>
  );
}
