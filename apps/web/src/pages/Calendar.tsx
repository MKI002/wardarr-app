// "What's coming": the calendars of every Sonarr, Radarr, Lidarr and Readarr
// in one place. One card answers what the week brings and what is next; the
// list (one card, a heading per day) or the month view has the details.
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { motion } from 'motion/react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarFeedCard } from '../components/CalendarFeed';
import { tint, useCalm } from '../components/charts';
import { PageHeader } from '../components/dash';
import { Poster } from '../components/Poster';
import { ServiceLogo } from '../components/ServiceLogo';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  InlineError,
  Skeleton,
  Tabs,
  ViewTransition,
  spring,
  useEdgeFade,
} from '../components/ui';
import { api } from '../lib/api';
import {
  KINDS,
  addDays,
  byDay,
  calendarUrl,
  dayKeyOf,
  dayStart,
  episodeCode,
  isMissing,
  itemDay,
  itemTime,
  startOfToday,
  type CalendarData,
  type CalendarItem,
  type CalendarKind,
} from '../lib/calendar';
import { loadError } from '../lib/errors';

type View = 'agenda' | 'month';
const DAY = 86_400_000;

function useCalendar(start: Date, end: Date) {
  return useQuery({
    queryKey: ['calendar', start.toISOString(), end.toISOString()],
    queryFn: () => api<CalendarData>(calendarUrl(start, end)),
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
}

/** The current time, refreshed every half minute for countdowns. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function CalendarPage() {
  const { t } = useTranslation();
  const now = useNow();
  const today = startOfToday(new Date(now));
  // The view and the filters live in the address, so a reload or a shared link keeps them.
  const search = useSearch({ from: '/calendar' });
  const navigate = useNavigate({ from: '/calendar' });
  type Search = typeof search;
  const update = (next: Partial<Search>) =>
    void navigate({ search: (s) => ({ ...s, ...next }), replace: true, resetScroll: false });
  const view: View = search.view === 'month' ? 'month' : 'agenda';
  const setView = (v: View) => update({ view: v === 'month' ? 'month' : undefined });
  const kinds = useMemo(
    () =>
      new Set<CalendarKind>(
        search.types === 'none' ? [] : search.types ? (search.types.split(',') as CalendarKind[]) : KINDS,
      ),
    [search.types],
  );
  const setKinds = (k: Set<CalendarKind>) =>
    update({
      types:
        k.size === KINDS.length || KINDS.every((x) => k.has(x))
          ? undefined
          : k.size === 0
            ? 'none'
            : KINDS.filter((x) => k.has(x)).join(','),
    });
  const hideDownloaded = search.hide === 'downloaded';
  const missingOnly = search.missing === '1';
  const earlier = search.earlier === '1';
  const setEarlier = (v: boolean) => update({ earlier: v ? '1' : undefined });
  const [weeks, setWeeks] = useState(4);
  // "Show 4 more weeks": the button stays busy until they are in, then the first new day takes the focus.
  const [moreFrom, setMoreFrom] = useState<string | null>(null);

  // The list always loads the last week too: the hero counts what is missing.
  const listStart = addDays(today, -7);
  const listEnd = addDays(today, weeks * 7 + 1);
  const list = useCalendar(listStart, listEnd);
  useEffect(() => {
    if (moreFrom === null || list.isFetching) return;
    const next = [...document.querySelectorAll<HTMLElement>('[data-calendar-day]')].find(
      (el) => (el.dataset.calendarDay ?? '') >= moreFrom,
    );
    (next ?? document.getElementById('calendar-list'))?.focus();
    requestAnimationFrame(() => setMoreFrom(null));
  }, [moreFrom, list.isFetching]);

  // No date above the title: the list's own "Today" heading carries it. The same header in every
  // state, so the title never changes while the page loads or fails.
  const header = <PageHeader title={t('calendar.title')} intro={t('calendar.intro')} />;

  if (list.isError && !list.data)
    return (
      <div className="flex flex-col gap-6">
        {header}
        <InlineError {...loadError(t, 'calendar.err.load', list.error)} onRetry={() => void list.refetch()} />
      </div>
    );
  if (!list.data)
    return (
      <div className="flex flex-col gap-6" aria-busy>
        {header}
        <Skeleton className="h-36 rounded-[var(--radius-card)]" />
        <Skeleton className="h-9 w-56 rounded-xl" />
        <Skeleton className="h-96 rounded-[var(--radius-card)]" />
      </div>
    );

  const { sources, items } = list.data;
  if (sources.length === 0)
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Card>
          <EmptyState title={t('calendar.empty.title')} body={t('calendar.empty.noSources')} />
        </Card>
        <CalendarFeedCard />
      </div>
    );

  const present = KINDS.filter((k) => items.some((i) => i.kind === k));
  const recentMissing = (i: CalendarItem) => isMissing(i, now) && itemTime(i) >= today.getTime() - 7 * DAY;
  const missing = items.filter(recentMissing).length;
  const visible = (i: CalendarItem) =>
    kinds.has(i.kind) && !(hideDownloaded && i.hasFile) && (!missingOnly || isMissing(i, now));
  const filterOn = !!(search.types || search.hide || search.missing);
  const resetFilters = () => update({ types: undefined, hide: undefined, missing: undefined });
  const failing = sources.filter((s) => s.error);
  // "Show them": the list with the last week, only what has no file yet.
  const showMissing = () => {
    update({ view: undefined, earlier: '1', missing: '1', hide: undefined });
    requestAnimationFrame(() => document.getElementById('calendar-list')?.focus());
  };

  return (
    <div className="flex flex-col gap-6">
      {header}
      {failing.map((s) => (
        <InlineError key={s.id} message={t('calendar.sourceError', { name: s.name })} />
      ))}

      <Summary items={items} today={today} missing={missing} onShowMissing={showMissing} />

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Tabs
            label={t('calendar.title')}
            value={view}
            onChange={setView}
            options={[
              ['agenda', t('calendar.views.agenda')],
              ['month', t('calendar.views.month')],
            ]}
          />
          <Filters
            present={present}
            kinds={kinds}
            onKinds={setKinds}
            hideDownloaded={hideDownloaded}
            onHideDownloaded={(v) => update({ hide: v ? 'downloaded' : undefined, missing: undefined })}
            missingOnly={missingOnly}
            onMissingOnly={(v) =>
              update({ missing: v ? '1' : undefined, hide: undefined, ...(v ? { earlier: '1' } : {}) })
            }
            // The last week is a range, not a filter, but it sits with them: only the list has it.
            earlier={view === 'agenda' ? earlier : undefined}
            onEarlier={setEarlier}
          />
        </div>
        <ViewTransition view={view}>
          {view === 'agenda' ? (
            <Agenda
              items={items.filter(visible)}
              now={now}
              today={today}
              earlier={earlier}
              onEarlier={() => setEarlier(true)}
              filterOn={filterOn}
              onReset={resetFilters}
              canLoadMore={weeks < 8 || (moreFrom !== null && list.isFetching)}
              onMore={() => {
                setMoreFrom(dayKeyOf(listEnd));
                setWeeks(8);
              }}
              loadingMore={list.isFetching}
              filtered={items.length > 0}
            />
          ) : (
            <MonthView today={today} now={now} visible={visible} filterOn={filterOn} onReset={resetFilters} />
          )}
        </ViewTransition>
      </section>

      <CalendarFeedCard />
    </div>
  );
}

// ----------------------------------------------------------------- summary

function useCountList() {
  const { t, i18n } = useTranslation();
  return (items: CalendarItem[]) => {
    const parts = KINDS.map((k) => [k, items.filter((i) => i.kind === k).length] as const)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => t(`calendar.count.${k}`, { count: n }));
    return new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(parts);
  };
}

/**
 * The answer in one card: what the coming week brings and the releases of
 * the last week that still have no file. What is next is the list's first row.
 */
function Summary({
  items,
  today,
  missing,
  onShowMissing,
}: {
  items: CalendarItem[];
  today: Date;
  missing: number;
  onShowMissing: () => void;
}) {
  const { t } = useTranslation();
  const countList = useCountList();
  const weekEnd = addDays(today, 7).getTime();
  const todayEnd = addDays(today, 1).getTime();
  const week = items.filter((i) => itemTime(i) >= today.getTime() && itemTime(i) < weekEnd);
  const todays = week.filter((i) => itemTime(i) < todayEnd).length;
  return (
    <Card className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-lg font-medium text-balance">
          {week.length === 0
            ? t('calendar.hero.quiet')
            : t('calendar.hero.headline', { count: week.length, list: countList(week) })}
        </p>
        {week.length > 0 ? (
          <p className="text-sm text-muted">
            {todays > 0 ? t('calendar.hero.today', { count: todays }) : t('calendar.hero.todayNone')}
          </p>
        ) : null}
        {missing > 0 ? (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="text-warning">{t('calendar.hero.missing', { count: missing })}</span>
            <button
              type="button"
              onClick={onShowMissing}
              className="inline-flex min-h-10 items-center rounded font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
            >
              {t('calendar.hero.showMissing', { count: missing })}
            </button>
          </p>
        ) : null}
      </div>
    </Card>
  );
}

// ----------------------------------------------------------------- filters

function Chip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 ${
        pressed ? 'border-accent bg-surface-2 text-text' : 'border-border text-muted hover:text-text'
      }`}
    >
      {children}
    </button>
  );
}

function Filters({
  present,
  kinds,
  onKinds,
  hideDownloaded,
  onHideDownloaded,
  missingOnly,
  onMissingOnly,
  earlier,
  onEarlier,
}: {
  present: CalendarKind[];
  kinds: Set<CalendarKind>;
  onKinds: (k: Set<CalendarKind>) => void;
  hideDownloaded: boolean;
  onHideDownloaded: (v: boolean) => void;
  missingOnly: boolean;
  onMissingOnly: (v: boolean) => void;
  /** Undefined where the view has no last week (the month grid shows it anyway). */
  earlier: boolean | undefined;
  onEarlier: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const toggle = (k: CalendarKind) => {
    const next = new Set(kinds);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    onKinds(next);
  };
  // On a phone the chips are one row that scrolls sideways; the edge with more fades.
  const [row, fade] = useEdgeFade<HTMLDivElement>(
    `${[...kinds].join()}${hideDownloaded}${missingOnly}${earlier}`,
    '[aria-pressed=true]',
  );
  return (
    <div
      ref={row}
      style={fade}
      className="-mx-4 flex max-w-[calc(100%+2rem)] items-center gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:max-w-full sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden"
      role="group"
      aria-label={t('calendar.filters.label')}
    >
      {earlier !== undefined ? (
        <Chip pressed={earlier} onClick={() => onEarlier(!earlier)}>
          {t('calendar.filters.earlier')}
        </Chip>
      ) : null}
      {present.length > 1
        ? present.map((k) => (
            <Chip key={k} pressed={kinds.has(k)} onClick={() => toggle(k)}>
              <KindIcon kind={k} className="size-4" />
              {t(`calendar.kinds.${k}`)}
            </Chip>
          ))
        : null}
      <Chip pressed={hideDownloaded} onClick={() => onHideDownloaded(!hideDownloaded)}>
        {t('calendar.filters.hideDownloaded')}
      </Chip>
      {/* Always there, so it can be switched off as easily as on. */}
      <Chip pressed={missingOnly} onClick={() => onMissingOnly(!missingOnly)}>
        {t('calendar.filters.missingOnly')}
      </Chip>
    </div>
  );
}

// ------------------------------------------------------------------ agenda

type T = ReturnType<typeof useTranslation>['t'];

function dayLabel(key: string, today: Date, lang: string, t: T): string {
  const diff = Math.round((dayStart(key).getTime() - today.getTime()) / DAY);
  if (diff === 0) return t('calendar.day.today');
  if (diff === 1) return t('calendar.day.tomorrow');
  if (diff === -1) return t('calendar.day.yesterday');
  return new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(
    dayStart(key),
  );
}

function Agenda({
  items,
  now,
  today,
  earlier,
  onEarlier,
  canLoadMore,
  onMore,
  loadingMore,
  filtered,
  filterOn,
  onReset,
}: {
  items: CalendarItem[];
  now: number;
  today: Date;
  earlier: boolean;
  onEarlier: () => void;
  filterOn: boolean;
  onReset: () => void;
  canLoadMore: boolean;
  onMore: () => void;
  loadingMore: boolean;
  filtered: boolean;
}) {
  const { t } = useTranslation();
  const shown = earlier ? items : items.filter((i) => itemDay(i) >= dayKeyOf(today));
  const days = [...byDay(shown).entries()];

  return (
    <div className="flex flex-col gap-3">
      {/* One card, a heading per day that stays in view while its day scrolls. */}
      <div id="calendar-list" tabIndex={-1} className="min-w-0 outline-none">
        <Card className="overflow-clip !p-0">
          {days.length === 0 ? (
            <EmptyState
              title={t('calendar.empty.title')}
              body={filtered && filterOn ? t('calendar.empty.filtered') : t('calendar.empty.body')}
              action={
                filterOn ? (
                  <Button onClick={onReset}>{t('calendar.empty.reset')}</Button>
                ) : !earlier ? (
                  <Button onClick={onEarlier}>{t('calendar.empty.showEarlier')}</Button>
                ) : undefined
              }
            />
          ) : (
            days.map(([key, list]) => (
              <section
                key={key}
                data-calendar-day={key}
                tabIndex={-1}
                className="outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
              >
                <DayList dayKey={key} items={list} today={today} now={now} flat />
              </section>
            ))
          )}
        </Card>
      </div>
      {canLoadMore && days.length > 0 ? (
        <div className="flex justify-center">
          <Button onClick={onMore} busy={loadingMore}>
            {t('calendar.agenda.later')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function DayList({
  dayKey,
  items,
  today,
  now,
  flat = false,
}: {
  dayKey: string;
  items: CalendarItem[];
  today: Date;
  now: number;
  /** Part of the one-card list: no card of its own, the heading sticks. */
  flat?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const isToday = dayKey === dayKeyOf(today);
  const past = dayKey < dayKeyOf(today);
  const body = (
    <>
      <h3
        className={`flex items-baseline gap-3 border-b border-border px-5 py-2.5 ${
          flat ? 'sticky top-14 z-[1] bg-surface lg:top-0' : ''
        }`}
      >
        <span className={`font-semibold ${isToday ? 'text-accent' : past ? 'text-muted' : ''}`}>
          {dayLabel(dayKey, today, i18n.language, t)}
        </span>
        {/* The date beside a relative name, and how many releases, right by the day they belong to. */}
        <span className="text-xs text-muted tabular-nums">
          {[
            isToday || Math.abs(dayStart(dayKey).getTime() - today.getTime()) < 2 * DAY
              ? new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'long' }).format(
                  dayStart(dayKey),
                )
              : null,
            t('calendar.day.count', { count: items.length }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </h3>
      <ul className="divide-y divide-border">
        {items.map((item, i) => (
          <motion.li
            key={item.key}
            initial={calm ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...spring, delay: Math.min(i, 8) * 0.04 }}
            className="flex gap-4 px-5 py-3"
          >
            <Thumb item={item} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="min-w-0 truncate font-medium">{item.title}</span>
                <span className="shrink-0 text-sm text-muted tabular-nums">
                  {item.allDay
                    ? t(`calendar.release.${item.release}`)
                    : new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }).format(
                        new Date(item.date),
                      )}
                </span>
              </div>
              <ItemDetail item={item} />
              {/* The apps always come first on this line, so they never move; tags follow them. */}
              <div className="flex flex-wrap items-center gap-2">
                <Sources item={item} />
                <ItemTags item={item} now={now} />
              </div>
            </div>
          </motion.li>
        ))}
      </ul>
    </>
  );
  return flat ? body : <Card className="min-w-0 !p-0">{body}</Card>;
}

function ItemDetail({ item }: { item: CalendarItem }) {
  const { t } = useTranslation();
  const code = episodeCode(item);
  const parts =
    item.kind === 'episode'
      ? [code, item.subtitle]
      : item.kind === 'movie'
        ? [item.year ? String(item.year) : null, item.network]
        : [item.subtitle, item.network];
  const runtime = item.runtimeMinutes ? t('calendar.entry.minutes', { count: item.runtimeMinutes }) : null;
  const text = [...parts, runtime].filter(Boolean).join(' · ');
  return text ? <span className="truncate text-sm text-muted">{text}</span> : null;
}

function ItemTags({ item, now }: { item: CalendarItem; now: number }) {
  const { t } = useTranslation();
  const tags: ReactNode[] = [];
  if (item.premiere)
    tags.push(
      <Pill key="p" strong>
        {t(`calendar.premiere.${item.premiere}`)}
      </Pill>,
    );
  if (item.finale)
    tags.push(
      <Pill key="f" strong>
        {t(`calendar.finale.${item.finale}`)}
      </Pill>,
    );
  if (item.hasFile)
    tags.push(
      <Badge key="d" tone="ok">
        <CheckIcon />
        {t('calendar.entry.downloaded')}
      </Badge>,
    );
  // In the download queue: the same word as the Downloads card on Home.
  else if (item.queue)
    tags.push(
      <Badge key="q" tone="neutral">
        {t(`calendar.entry.${item.queue}`)}
      </Badge>,
    );
  else if (isMissing(item, now))
    tags.push(
      <Badge key="m" tone="warning">
        {t('calendar.entry.missing')}
      </Badge>,
    );
  return tags.length ? <span className="flex flex-wrap items-center gap-1.5">{tags}</span> : null;
}

/** A label that is not a status: accent tinted, or plain. */
function Pill({ children, strong = false }: { children: ReactNode; strong?: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${strong ? 'text-accent' : 'bg-surface-2 text-muted'}`}
      style={strong ? { background: tint('accent', 14) } : undefined}
    >
      {children}
    </span>
  );
}

function Sources({ item }: { item: CalendarItem }) {
  const { t } = useTranslation();
  const names = item.instances.map((i) => i.name).join(', ');
  return (
    <span
      className="flex items-center gap-1.5 text-xs text-muted"
      title={t('calendar.entry.from', { instances: names })}
    >
      <span className="flex -space-x-1">
        {item.instances.map((i) => (
          <ServiceLogo key={i.id} adapter={i.adapter} name={i.name} size={16} />
        ))}
      </span>
      <span className="max-w-40 truncate">{names}</span>
    </span>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="m3.5 8.5 3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const KIND_ICON: Record<CalendarKind, string> = {
  episode: 'M3 6.5h18v11H3zM8.5 21h7M12 17.5V21',
  movie: 'M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4',
  album: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  book: 'M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5zM5 20.5A2.5 2.5 0 0 1 7.5 18H19v3H7.5',
};

function KindIcon({ kind, className = 'size-5' }: { kind: CalendarKind; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      <path d={KIND_ICON[kind]} />
    </svg>
  );
}

/** Poster when TMDB has one, otherwise a tile with the kind's icon. */
function Thumb({ item, size = 'sm' }: { item: CalendarItem; size?: 'sm' | 'lg' }) {
  const width = size === 'lg' ? 'w-20' : 'w-11';
  if (item.posterPath)
    return <Poster path={item.posterPath} title={item.title} size="w185" className={`${width} shrink-0`} />;
  return (
    <span
      className={`${width} grid aspect-[2/3] shrink-0 place-items-center rounded-xl text-accent`}
      style={{ background: tint('accent', 12) }}
      aria-hidden
    >
      <KindIcon kind={item.kind} className={size === 'lg' ? 'size-8' : 'size-5'} />
    </span>
  );
}

// ------------------------------------------------------------------- month

/** Missing in amber, everything else in the accent: the same meaning as the list's tags. */
const entryDot = (item: CalendarItem, now: number) =>
  isMissing(item, now) ? 'bg-warning-mark' : 'bg-accent';

function entryTitle(item: CalendarItem, t: T): string {
  return [
    item.title,
    episodeCode(item),
    item.subtitle,
    item.kind === 'movie' ? t(`calendar.release.${item.release}`) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function firstWeekday(lang: string): number {
  try {
    const info = (new Intl.Locale(lang) as Intl.Locale & { weekInfo?: { firstDay: number } }).weekInfo;
    if (info) return info.firstDay % 7;
  } catch {
    // Older browsers: weeks start on Monday.
  }
  return 1;
}

function MonthView({
  today,
  now,
  visible,
  filterOn,
  onReset,
}: {
  today: Date;
  now: number;
  visible: (i: CalendarItem) => boolean;
  filterOn: boolean;
  onReset: () => void;
}) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string>(dayKeyOf(today));
  // The day's list shows once a day is picked: on open, the list view already has today.
  const [picked, setPicked] = useState(false);
  const first = firstWeekday(i18n.language);
  // Six rolling weeks, not a calendar month: last week for context, then five weeks ahead,
  // so the grid never opens on weeks that are already over. ‹ › move by five weeks.
  const thisWeek = addDays(today, -((today.getDay() - first + 7) % 7));
  const gridStart = addDays(thisWeek, -7 + offset * 35);
  const gridEnd = addDays(gridStart, 42);
  const home = offset === 0 ? dayKeyOf(today) : dayKeyOf(gridStart);
  const data = useCalendar(gridStart, gridEnd);
  const days = useMemo(() => byDay((data.data?.items ?? []).filter(visible)), [data.data, visible]);
  const todayKey = dayKeyOf(today);
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: 'short' });
  const title = new Intl.DateTimeFormat(i18n.language, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatRange(gridStart, addDays(gridEnd, -1));
  // A phone has room for the months only.
  const shortTitle = new Intl.DateTimeFormat(i18n.language, { month: 'short' }).formatRange(
    gridStart,
    addDays(gridEnd, -1),
  );
  const selectedItems = days.get(selected) ?? [];
  // The one Tab stop: the picked day, or today (or the first day shown) when the picked day is not on screen.
  const inGrid = selected >= dayKeyOf(gridStart) && selected < dayKeyOf(gridEnd);
  const stop = inGrid ? selected : home;
  const dayList = useRef<HTMLDivElement>(null);
  const reveal = () =>
    // The day's list sits under the grid: bring it into view when any of it is below the fold.
    requestAnimationFrame(() => {
      const el = dayList.current;
      if (el && el.getBoundingClientRect().bottom > window.innerHeight)
        el.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    });
  const pick = (key: string) => {
    setSelected(key);
    setPicked(true);
    reveal();
  };
  // A grid: one tab stop, the arrow keys move by day and week, into the next month too.
  const grid = useRef<HTMLDivElement>(null);
  const stopKey = () => (selected >= dayKeyOf(gridStart) && selected < dayKeyOf(gridEnd) ? selected : home);
  const moved = useRef(false);
  const move = (by: number) => {
    const next = addDays(dayStart(stopKey()), by);
    const key = dayKeyOf(next);
    if (key < dayKeyOf(gridStart)) setOffset(offset - 1);
    else if (key >= dayKeyOf(gridEnd)) setOffset(offset + 1);
    moved.current = true;
    setSelected(dayKeyOf(next));
    setPicked(true);
  };
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${selected}"]`)?.focus();
  }, [selected, offset]);
  const onKey = (e: ReactKeyboardEvent) => {
    const weekdayIndex = (dayStart(stopKey()).getDay() - first + 7) % 7;
    const by =
      e.key === 'ArrowRight'
        ? 1
        : e.key === 'ArrowLeft'
          ? -1
          : e.key === 'ArrowDown'
            ? 7
            : e.key === 'ArrowUp'
              ? -7
              : e.key === 'Home'
                ? -weekdayIndex
                : e.key === 'End'
                  ? 6 - weekdayIndex
                  : // Page keys move by one screen of the grid, as the ‹ › buttons do.
                    e.key === 'PageDown'
                    ? 35
                    : e.key === 'PageUp'
                      ? -35
                      : null;
    if (by === null) {
      if (e.key === 'Enter' || e.key === ' ') reveal();
      return;
    }
    e.preventDefault();
    move(by);
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="max-sm:!p-3">
        <div className="mb-3 flex items-center gap-2">
          <h3 className="min-w-0 text-base font-semibold sm:text-lg">
            <span className="sm:hidden" aria-hidden>
              {shortTitle}
            </span>
            <span className="max-sm:sr-only">{title}</span>
          </h3>
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              aria-label={t('calendar.month.previous')}
              onClick={() => setOffset(offset - 1)}
            >
              ‹
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setOffset(0);
                setSelected(todayKey);
              }}
            >
              {t('calendar.month.today')}
            </Button>
            <Button
              variant="ghost"
              aria-label={t('calendar.month.next')}
              onClick={() => setOffset(offset + 1)}
            >
              ›
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-7 text-xs font-medium text-muted">
          {Array.from({ length: 7 }, (_, i) => (
            // Centred over the day number's circle, which starts 6px into each cell.
            <span key={i} className="ml-1.5 w-6 pb-1.5 text-center whitespace-nowrap">
              {weekday.format(addDays(gridStart, i))}
            </span>
          ))}
        </div>
        <div
          ref={grid}
          role="grid"
          aria-label={title}
          // Hairlines between the days: the gaps show the border colour behind the cells.
          className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-border bg-border"
          aria-busy={data.isFetching}
          onKeyDown={onKey}
        >
          {Array.from({ length: 6 }, (_, week) => (
            <div key={week} role="row" className="contents">
              {Array.from({ length: 7 }, (_, d) => {
                const i = week * 7 + d;
                const date = addDays(gridStart, i);
                const key = dayKeyOf(date);
                const list = days.get(key) ?? [];
                // Days that are over are muted; the rest read normally.
                const inMonth = key >= todayKey;
                const isSelected = key === selected;
                return (
                  <motion.button
                    key={`${gridStart.getTime()}-${key}`}
                    type="button"
                    data-day={key}
                    role="gridcell"
                    tabIndex={key === stop ? 0 : -1}
                    onClick={() => pick(key)}
                    aria-selected={isSelected}
                    aria-label={`${new Intl.DateTimeFormat(i18n.language, { weekday: 'long', day: 'numeric', month: 'long' }).format(date)}: ${list.length}`}
                    initial={calm ? false : { scale: 0.92 }}
                    animate={{ scale: 1 }}
                    transition={{ ...spring, delay: (Math.floor(i / 7) + (i % 7)) * 0.008 }}
                    className={`flex min-h-16 min-w-0 flex-col gap-1 p-1.5 text-left transition-colors outline-none focus-visible:relative focus-visible:z-[1] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:min-h-24 ${
                      // Picked: one underline. Today: the filled number. One mark each, never both.
                      isSelected && picked && key !== todayKey ? 'shadow-[inset_0_-2px_0_var(--accent)]' : ''
                    } ${inMonth ? 'bg-surface hover:bg-surface-2' : 'bg-bg text-muted hover:bg-surface-2'}`}
                  >
                    <span className="flex items-center gap-1">
                      <span
                        className={`inline-grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums ${
                          key === todayKey ? 'bg-accent text-accent-contrast' : ''
                        }`}
                      >
                        {date.getDate()}
                      </span>
                      {/* The weeks run across months: the first cell and each 1st name their month. */}
                      {i === 0 || date.getDate() === 1 ? (
                        <span className="text-xs font-medium text-muted">
                          {new Intl.DateTimeFormat(i18n.language, { month: 'short' }).format(date)}
                        </span>
                      ) : null}
                    </span>
                    {/* Phones: one mark per release. Wider screens: the first titles. */}
                    <span className="flex flex-wrap gap-0.5 sm:hidden">
                      {list.slice(0, 6).map((item) => (
                        <span key={item.key} className={`size-1.5 rounded-full ${entryDot(item, now)}`} />
                      ))}
                    </span>
                    <span className="hidden w-full flex-col gap-0.5 sm:flex">
                      {list.slice(0, 3).map((item) => (
                        // A dot for its state (amber when missing), the kind of release after the title.
                        <span
                          key={item.key}
                          title={entryTitle(item, t)}
                          className="flex min-w-0 items-center gap-1 text-xs leading-tight text-text"
                        >
                          <span
                            className={`size-1.5 shrink-0 rounded-full ${entryDot(item, now)}`}
                            aria-hidden
                          />
                          <span className="truncate">
                            {/* The code first: a long title is cut, the code stays. */}
                            {episodeCode(item) ? (
                              <span className="text-muted">{episodeCode(item)} </span>
                            ) : null}
                            {item.title}
                            {item.kind === 'movie' ? (
                              <span className="text-muted">
                                {' '}
                                · {t(`calendar.releaseShort.${item.release}`)}
                              </span>
                            ) : null}
                          </span>
                        </span>
                      ))}
                      {list.length > 3 ? (
                        <span className="px-1 text-xs text-muted">
                          {t('calendar.month.more', { count: list.length - 3 })}
                        </span>
                      ) : null}
                    </span>
                  </motion.button>
                );
              })}
            </div>
          ))}
        </div>
      </Card>
      {/* The picked day in the list's card style; it says so when the day is empty. */}
      <div ref={dayList} className="scroll-mt-20" aria-live="polite">
        {!picked ? null : selectedItems.length ? (
          <DayList dayKey={selected} items={selectedItems} today={today} now={now} />
        ) : (
          <Card>
            <EmptyState
              title={t('calendar.month.nothingOn', {
                day: dayLabel(selected, today, i18n.language, t),
              })}
              action={filterOn ? <Button onClick={onReset}>{t('calendar.empty.reset')}</Button> : undefined}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
