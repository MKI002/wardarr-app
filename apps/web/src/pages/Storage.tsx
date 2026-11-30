// Storage: every disk the *arr apps use, counted once, with a forecast of
// when it runs full. The hero answers "will I run out of space soon?".
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker, useNavigate, useSearch } from '@tanstack/react-router';
import { formatBytes } from '@wardarr/i18n';
import { motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { tint, toneColor, useCalm, type ChartTone } from '../components/charts';
import { BIG_NUMBER, MiniBars, Odometer, PageHeader } from '../components/dash';
import { ServiceLogo } from '../components/ServiceLogo';
import { ForecastChart, RANGE_FILL } from '../components/storage/ForecastChart';
import {
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  NumberField,
  StableLabel,
  SectionTitle,
  Skeleton,
  StatusDot,
  spring,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { ConfirmDialog } from '../components/Dialog';
import { SaveBar, showInvalid, useSettle } from '../components/SaveBar';
import { useToast } from '../components/Toast';
import { formatRelative } from '../lib/format';

type Level = 'ok' | 'warning' | 'critical';

interface Forecast {
  status: 'collecting' | 'stable' | 'filling' | 'full';
  bytesPerDay: number | null;
  daysLeft: number | null;
  fullAt: string | null;
  earliestAt: string | null;
  latestAt: string | null;
  basisDays: number;
}

interface DiskView {
  key: string;
  label: string;
  media: boolean;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  lastSeenAt: string;
  members: Array<{
    instanceId: string;
    instanceName: string;
    adapter: string;
    path: string;
    rootFolders: string[];
  }>;
  forecast: Forecast;
  level: Level;
  reason: 'lowSpace' | 'forecast' | null;
}

interface Settings {
  warnDays: number;
  criticalDays: number;
  warnPercent: number;
  criticalPercent: number;
  lookbackDays: number;
}

interface StorageData {
  refreshedAt: string | null;
  refreshing: boolean;
  settings: Settings;
  apps: Array<{ instanceId: string; instanceName: string; adapter: string; error: string | null }>;
  disks: DiskView[];
  history: Record<string, Array<{ day: string; usedBytes: number; totalBytes: number }>>;
}

const RANGES = [30, 90, 365] as const;
const LEVEL_TONE: Record<Level, Tone> = { ok: 'ok', warning: 'warning', critical: 'critical' };
/** Meter fill: magnitude in accent while fine, the status colour once it is not. */
const METER_TONE: Record<Level, ChartTone> = { ok: 'accent', warning: 'warning', critical: 'critical' };

export function StoragePage() {
  const { t, i18n } = useTranslation();
  // The range lives in the address with the disk, so a reload or a link keeps both.
  const days = useSearch({ from: '/storage' }).range ?? 90;
  const navigate = useNavigate({ from: '/storage' });
  const setDays = (d: number) =>
    void navigate({
      search: (s) => ({ ...s, range: d === 90 ? undefined : (d as 30 | 365) }),
      replace: true,
      resetScroll: false,
    });
  const query = useQuery({
    queryKey: ['storage', days],
    queryFn: () => api<StorageData>(`/api/storage?days=${days}`),
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
  const client = useQueryClient();
  const toast = useToast();
  // "Check now" says "Checking…" until the server has read every disk again,
  // then "Checked just now.", the one sentence every Check now ends with.
  const asked = useRef(false);
  const refresh = useMutation({
    mutationFn: () => api('/api/storage/refresh', { method: 'POST' }),
    onMutate: () => {
      toast(null);
      asked.current = true;
    },
    onError: () => (asked.current = false),
    onSettled: () => client.invalidateQueries({ queryKey: ['storage'] }),
  });
  const checking = refresh.isPending || !!query.data?.refreshing;
  useEffect(() => {
    if (checking || !asked.current || query.isFetching) return;
    asked.current = false;
    toast({ text: t('ui.common.checkedToast') });
  }, [checking, query.isFetching, toast, t]);
  const failed = useLoadError(query);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.storage.title')}
        intro={t('ui.storage.intro')}
        // When it was last read, next to the button that reads it again.
        eyebrow={
          query.data?.refreshedAt
            ? t('ui.common.checkedWhen', { when: formatRelative(query.data.refreshedAt, i18n.language) })
            : undefined
        }
        actions={
          <>
            <Choice
              label={t('ui.storage.range')}
              hideLabel
              value={String(days)}
              onChange={(v) => setDays(Number(v))}
              options={RANGES.map((d) => [String(d), t('ui.storage.days', { count: d })])}
            />
            {failed.error && !query.data ? null : (
              <Button onClick={() => refresh.mutate()} busy={checking}>
                <StableLabel
                  shown={checking ? t('ui.storage.checking') : t('ui.storage.refresh')}
                  labels={[t('ui.storage.checking'), t('ui.storage.refresh')]}
                />
              </Button>
            )}
          </>
        }
      />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'ui.storage.err.load', failed.error)}
          onRetry={() => void query.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {refresh.isError ? (
        <InlineError
          {...loadError(t, 'ui.storage.err.refresh', refresh.error)}
          onRetry={() => refresh.mutate()}
        />
      ) : null}
      {query.data ? <StorageBody data={query.data} days={days} /> : failed.error ? null : <StorageSkeleton />}
    </div>
  );
}

function StorageSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <Skeleton className="h-[28rem] rounded-[var(--radius-card)]" />
      <Skeleton className="h-40 rounded-[var(--radius-card)]" />
    </div>
  );
}

function useFormat() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  return {
    bytes: (n: number) => formatBytes(n, lang),
    date: (ms: number) =>
      new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(ms)),
    longDate: (iso: string) =>
      new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso)),
    lang,
  };
}

function StorageBody({ data, days }: { data: StorageData; days: number }) {
  const { t } = useTranslation();
  const search = useSearch({ from: '/storage' });
  const navigate = useNavigate({ from: '/storage' });
  const { disks } = data;
  const heroRef = useRef<HTMLDivElement>(null);
  const selected = disks.find((d) => d.key === search.disk) ?? disks[0];
  const failing = data.apps.filter((a) => a.error);

  if (disks.length === 0) {
    return (
      <Card>
        <EmptyState
          title={t(data.refreshedAt ? 'ui.storage.emptyTitle' : 'ui.storage.readingTitle')}
          body={t(data.refreshedAt ? 'ui.storage.emptyBody' : 'ui.storage.readingBody')}
        />
      </Card>
    );
  }

  const select = (key: string) => {
    void navigate({
      search: (s) => ({ ...s, disk: key === disks[0]?.key ? undefined : key }),
      replace: true,
      resetScroll: false,
    });
    // The card that changed is above the list: bring it into view when it is off screen.
    const hero = heroRef.current;
    if (hero && hero.getBoundingClientRect().top < 0) {
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      hero.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    }
  };
  const media = disks.filter((d) => d.media);
  const other = disks.filter((d) => !d.media);

  return (
    <>
      {failing.length > 0 ? (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg bg-warning-bg px-3 py-2 text-sm text-warning"
        >
          <StatusDot tone="warning" label={t('ui.status.degraded')} />
          {t('ui.storage.appsFailed', {
            count: failing.length,
            apps: failing.map((a) => a.instanceName).join(', '),
          })}
        </p>
      ) : null}

      {/* The answer first, full width; the disks below it pick which one it shows. */}
      <div className="flex flex-col gap-6">
        <div ref={heroRef} className="scroll-mt-24">
          {selected ? (
            <Hero disk={selected} data={data} days={days} isWorst={selected.key === disks[0]?.key} />
          ) : null}
        </div>
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...spring, delay: 0.05 }}
        >
          {/* The free space of all disks together is on Home; here each disk counts. */}
          <Card as="div" className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
            <DiskList
              title={t('ui.storage.mediaDisks')}
              disks={media}
              selected={selected?.key}
              onSelect={select}
            />
            <DiskList
              title={t('ui.storage.otherDisks')}
              disks={other}
              selected={selected?.key}
              onSelect={select}
            />
          </Card>
        </motion.div>
      </div>

      {/* Not keyed by the saved values: a save must not remount the form (focus and the open section stay). */}
      <ThresholdSettings settings={data.settings} />
    </>
  );
}

/**
 * The one phrasing of when a filling disk is full, on the chart and in the
 * list alike: "Full in about 25 days (around Dec 25)".
 */
function useFullIn() {
  const { t } = useTranslation();
  const f = useFormat();
  return (disk: DiskView) => {
    const days = Math.max(0, Math.round(disk.forecast.daysLeft ?? 0));
    const at = disk.forecast.fullAt
      ? Date.parse(disk.forecast.fullAt)
      : Date.parse(disk.lastSeenAt) + days * 86_400_000;
    return t('ui.storage.fullIn', { count: days, date: f.date(at) });
  };
}

/** One plain sentence for the state of a disk. */
function useSentence() {
  const { t } = useTranslation();
  const f = useFormat();
  return (disk: DiskView) => {
    const fc = disk.forecast;
    const pct = Math.round((disk.freeBytes / disk.totalBytes) * 1000) / 10;
    if (fc.status === 'full') return t('ui.storage.sentenceFull', { disk: disk.label });
    if (fc.status === 'collecting')
      return t('ui.storage.sentenceCollecting', {
        disk: disk.label,
        count: Math.max(1, Math.ceil(3 - fc.basisDays)),
      });
    if (fc.status === 'stable')
      return disk.level === 'ok'
        ? t('ui.storage.sentenceStable', { disk: disk.label })
        : t('ui.storage.sentenceStableLow', { disk: disk.label, percent: pct });
    return fc.latestAt
      ? t('ui.storage.sentenceFilling', {
          disk: disk.label,
          from: f.date(Date.parse(fc.earliestAt!)),
          to: f.date(Date.parse(fc.latestAt)),
        })
      : t('ui.storage.sentenceFillingOpen', { disk: disk.label, from: f.date(Date.parse(fc.earliestAt!)) });
  };
}

function Hero({
  disk,
  data,
  days,
  isWorst,
}: {
  disk: DiskView;
  data: StorageData;
  days: number;
  isWorst: boolean;
}) {
  const { t } = useTranslation();
  const f = useFormat();
  const sentence = useSentence();
  const fullIn = useFullIn();
  const fc = disk.forecast;
  const filling = fc.status === 'filling' && fc.daysLeft !== null;
  const daysLeft = filling ? Math.max(0, Math.round(fc.daysLeft!)) : 0;
  const tone = LEVEL_TONE[disk.level];

  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
      <Card as="div" className="flex flex-col gap-5">
        {/* The one big-number shape: the number with its unit, what it means under it. */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <Odometer
            text={filling ? t('ui.storage.daysValue', { count: daysLeft }) : f.bytes(disk.freeBytes)}
            className={BIG_NUMBER}
          />
          <span className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
            {/* A disk that needs a look says so with its mark; a healthy one carries no colour. */}
            {disk.level !== 'ok' ? (
              <StatusDot tone={tone} label={t(`ui.storage.level.${disk.level}`)} />
            ) : null}
            {filling
              ? t(isWorst ? 'ui.storage.untilFullTightest' : 'ui.storage.untilFull', { disk: disk.label })
              : t('ui.storage.freeOn', { total: f.bytes(disk.totalBytes), disk: disk.label })}
          </span>
          {filling ? null : (
            <p className="mt-2 max-w-prose text-base font-medium text-balance">{sentence(disk)}</p>
          )}
        </div>
        <ForecastChart
          input={{
            history: data.history[disk.key] ?? [],
            usedBytes: disk.usedBytes,
            totalBytes: disk.totalBytes,
            forecast: fc,
          }}
          rangeDays={days}
          now={Date.parse(disk.lastSeenAt)}
          tone={disk.level === 'ok' ? 'accent' : tone}
          bytes={f.bytes}
          date={f.date}
          labels={{
            chart: `${t('ui.storage.chartLabel', { disk: disk.label })} ${sentence(disk)}`,
            today: t('ui.storage.today'),
            capacity: t('ui.storage.capacity'),
            full: filling ? fullIn(disk) : '',
            used: t('ui.storage.used'),
            free: t('ui.storage.free'),
            projected: t('ui.storage.projected'),
          }}
        />
        <Legend forecast={fc} />
        {/* How fast it grows and which apps write to it, under the chart that shows both. */}
        <DiskFacts disk={disk} history={data.history[disk.key] ?? []} settings={data.settings} />
      </Card>
    </motion.div>
  );
}

function Legend({ forecast }: { forecast: Forecast }) {
  const { t } = useTranslation();
  const items: Array<[string, ReactNode]> = [
    [t('ui.storage.legendUsed'), <span key="u" className="h-0.5 w-4 rounded bg-accent" />],
  ];
  if (forecast.status === 'filling' || forecast.status === 'stable')
    items.push([
      t('ui.storage.legendForecast'),
      <svg key="f" width="16" height="4" aria-hidden>
        <line
          x1="1"
          x2="15"
          y1="2"
          y2="2"
          stroke={tint('accent', 80)}
          strokeWidth="2"
          strokeDasharray="5 3"
          strokeLinecap="round"
        />
      </svg>,
    ]);
  const spread =
    forecast.status === 'filling' && forecast.earliestAt
      ? forecast.latestAt
        ? Date.parse(forecast.latestAt) - Date.parse(forecast.earliestAt)
        : Infinity
      : 0;
  // The range only gets a key when it is wide enough to see.
  if (spread >= 2 * 86_400_000)
    items.push([
      t('ui.storage.legendRange'),
      <span
        key="r"
        className="size-2.5 rounded-sm"
        style={{ background: RANGE_FILL, boxShadow: `inset 0 0 0 1px ${tint('accent', 40)}` }}
      />,
    ]);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {items.map(([label, key]) => (
        <li key={label} className="flex items-center gap-1.5">
          {key}
          {label}
        </li>
      ))}
    </ul>
  );
}

function DiskList({
  title,
  disks,
  selected,
  onSelect,
}: {
  title: string;
  disks: DiskView[];
  selected: string | undefined;
  onSelect: (key: string) => void;
}) {
  if (disks.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <SectionTitle>{title}</SectionTitle>
      <ul className="-mx-2 flex flex-col">
        {disks.map((d, i) => (
          <DiskRow
            key={d.key}
            disk={d}
            index={i}
            active={d.key === selected}
            onSelect={() => onSelect(d.key)}
          />
        ))}
      </ul>
    </div>
  );
}

function DiskRow({
  disk,
  index,
  active,
  onSelect,
}: {
  disk: DiskView;
  index: number;
  active: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const f = useFormat();
  const calm = useCalm();
  const share = disk.totalBytes > 0 ? disk.usedBytes / disk.totalBytes : 0;
  const apps = [...new Map(disk.members.map((m) => [m.instanceId, m])).values()];
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        title={apps.map((m) => m.instanceName).join(', ')}
        // The disk the card above shows: a tinted surface with an accent border all
        // round; every row has the border, so the bars line up whichever is picked.
        className={`flex w-full flex-col gap-1.5 rounded-xl border p-2 text-left transition-colors ${active ? 'border-accent bg-surface-2' : 'border-transparent hover:bg-surface-2'}`}
      >
        <span className="flex items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-medium">{disk.label}</span>
          <span className="shrink-0 truncate text-xs text-muted">
            {t('ui.storage.appsCount', { count: apps.length })}
          </span>
        </span>
        <span
          className="block h-2 w-full overflow-hidden rounded-full"
          style={{ background: tint(METER_TONE[disk.level], 18) }}
          role="meter"
          aria-label={t('ui.storage.meterLabel', { disk: disk.label })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
        >
          <motion.span
            className="block h-full rounded-full"
            style={{ width: `${share * 100}%`, background: toneColor(METER_TONE[disk.level]), originX: 0 }}
            initial={calm ? false : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: 0.5, delay: 0.1 + index * 0.05, ease: [0.2, 0.8, 0.2, 1] }}
          />
        </span>
        <span className="flex items-center justify-between gap-2 text-xs text-muted">
          <span className="tabular-nums">
            {t('ui.storage.freeOfShort', { free: f.bytes(disk.freeBytes), total: f.bytes(disk.totalBytes) })}
          </span>
          <ForecastChip disk={disk} />
        </span>
      </button>
    </li>
  );
}

function ForecastChip({ disk }: { disk: DiskView }) {
  const { t } = useTranslation();
  const fullIn = useFullIn();
  const fc = disk.forecast;
  const text =
    fc.status === 'filling' && fc.daysLeft !== null ? fullIn(disk) : t(`ui.storage.chip.${fc.status}`);
  return (
    <span className={`flex items-center gap-1.5 ${disk.level === 'ok' ? '' : 'font-medium text-text'}`}>
      {disk.level !== 'ok' ? (
        <StatusDot tone={LEVEL_TONE[disk.level]} label={t(`ui.storage.level.${disk.level}`)} />
      ) : null}
      {text}
    </span>
  );
}

function DiskFacts({
  disk,
  history,
  settings,
}: {
  disk: DiskView;
  history: StorageData['history'][string];
  settings: Settings;
}) {
  const { t } = useTranslation();
  const f = useFormat();
  const fc = disk.forecast;
  // Space added per day over the same window the rate is taken from; cleanups count as zero.
  const growth = history
    .slice(-(settings.lookbackDays + 1))
    .flatMap((p, i, all) => (i === 0 ? [] : [Math.max(0, p.usedBytes - all[i - 1]!.usedBytes)]));
  const rate = fc.bytesPerDay;
  return (
    <div className="grid gap-5 border-t border-border pt-4 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-sm text-muted">{t('ui.storage.growth')}</span>
        <span className="text-xl font-semibold tracking-tight">
          {rate === null ? '–' : t('ui.storage.perDay', { value: `${rate > 0 ? '+' : ''}${f.bytes(rate)}` })}
        </span>
        <span className="text-xs text-muted">
          {fc.status === 'collecting'
            ? t('ui.storage.growthCollecting')
            : t('ui.storage.growthBasis', {
                count:
                  fc.basisDays >= settings.lookbackDays - 1
                    ? settings.lookbackDays
                    : Math.round(fc.basisDays),
              })}
        </span>
        {growth.length > 1 ? (
          <div className="mt-1 flex flex-col gap-1">
            <MiniBars
              values={growth}
              limit={growth.length}
              label={t('ui.storage.growthBars', { disk: disk.label })}
            />
            <span className="text-xs text-muted" aria-hidden>
              {t('ui.storage.barsCaption', { count: growth.length })}
            </span>
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-sm text-muted">{t('ui.storage.usedBy')}</span>
        <ul className="flex flex-col gap-2">
          {byApp(disk.members).map((m) => (
            <li key={m.instanceId} className="flex items-start gap-2 text-sm">
              <ServiceLogo adapter={m.adapter} name={m.instanceName} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{m.instanceName}</span>
                <span className="truncate font-mono text-xs text-muted" title={m.paths}>
                  {m.paths}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** One line per app: its root folders on the disk, or the mounts it sees. */
function byApp(members: DiskView['members']) {
  const apps = new Map<
    string,
    { instanceId: string; instanceName: string; adapter: string; folders: string[]; mounts: string[] }
  >();
  for (const m of members) {
    const app = apps.get(m.instanceId) ?? { ...m, folders: [], mounts: [] };
    app.folders.push(...m.rootFolders);
    app.mounts.push(m.path);
    apps.set(m.instanceId, app);
  }
  return [...apps.values()].map((a) => ({
    ...a,
    paths: (a.folders.length ? a.folders : a.mounts).join(', '),
  }));
}

function ThresholdSettings({ settings }: { settings: Settings }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState(settings);
  // The values as they were when the person last left a field: a rule shows once they leave it,
  // not after the first digit, and a fix clears it at once.
  const [checked, setChecked] = useState(settings);
  const scope = useRef<HTMLFormElement>(null);
  const settle = useSettle(scope);
  const save = useMutation({
    mutationFn: (s: Settings) => api('/api/storage/settings', { method: 'PUT', body: s }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['storage'] });
      toast({ text: t('ui.storage.savedToast') });
      settle();
    },
  });
  const set = (k: keyof Settings) => (v: number) => setDraft((d) => ({ ...d, [k]: v }));
  const out = (v: number, min: number, max: number) => !Number.isFinite(v) || v < min || v > max;
  // Each field says its own reason: out of range, or looser than its warning level.
  const days = t('ui.storage.orderDays');
  const percent = t('ui.storage.orderPercent');
  const rules = (v: Settings) => {
    // A critical level looser than its warning level makes no sense. Only the
    // critical field says so: the warning level is what it is measured against.
    const daysOrder = v.criticalDays > v.warnDays;
    const percentOrder = v.criticalPercent > v.warnPercent;
    return {
      warnDays: out(v.warnDays, 1, 365),
      criticalDays: out(v.criticalDays, 0, 365) || (daysOrder && days),
      warnPercent: out(v.warnPercent, 0, 50),
      criticalPercent: out(v.criticalPercent, 0, 50) || (percentOrder && percent),
      lookbackDays: out(v.lookbackDays, 7, 180),
    };
  };
  const now = rules(draft);
  const before = rules(checked);
  // A field is marked once the person has left it with the value that breaks
  // the rule; the save bar only complains about what is marked.
  const invalid = Object.fromEntries(
    Object.entries(now).map(([k, v]) => [k, v && before[k as keyof typeof before] ? v : false]),
  ) as typeof now;
  const anyInvalid = Object.values(now).some(Boolean);
  const anyMarked = Object.values(invalid).some(Boolean);
  const changed = JSON.stringify(draft) !== JSON.stringify(settings);
  // Leaving with unsaved warning levels asks first; the range and disk switches stay on the page.
  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => changed && next.pathname !== '/storage',
    enableBeforeUnload: () => changed,
    withResolver: true,
  });
  return (
    // Its own card under the disks, so the open fields never sit loose on the page;
    // room at the bottom keeps the last field clear of the save bar.
    <Card as="div" className={`flex flex-col gap-2 ${changed ? 'mb-16' : ''}`}>
      <Disclosure title={t('ui.storage.settingsTitle')}>
        <form
          ref={scope}
          noValidate
          className="flex flex-col gap-4"
          onBlur={() => setChecked(draft)}
          onSubmit={(e) => {
            e.preventDefault();
            setChecked(draft);
            if (anyInvalid) requestAnimationFrame(() => showInvalid(scope.current));
            else if (changed) save.mutate(draft);
          }}
        >
          <p className="text-sm text-muted">{t('ui.storage.settingsIntro')}</p>
          {/* Two rows: the days and how far the forecast looks back, then the percents. */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <NumberField
              label={t('ui.storage.warnDays')}
              value={draft.warnDays}
              onChange={set('warnDays')}
              min={1}
              max={365}
              invalid={invalid.warnDays}
              unit={t('ui.storage.unitDays')}
            />
            <NumberField
              label={t('ui.storage.criticalDays')}
              value={draft.criticalDays}
              onChange={set('criticalDays')}
              min={0}
              max={365}
              invalid={invalid.criticalDays}
              unit={t('ui.storage.unitDays')}
            />
            <NumberField
              label={t('ui.storage.lookback')}
              help={t('ui.storage.lookbackHelp')}
              value={draft.lookbackDays}
              onChange={set('lookbackDays')}
              min={7}
              max={180}
              invalid={invalid.lookbackDays}
              unit={t('ui.storage.unitDays')}
            />
            <NumberField
              label={t('ui.storage.warnPercent')}
              value={draft.warnPercent}
              onChange={set('warnPercent')}
              min={0}
              max={50}
              invalid={invalid.warnPercent}
              unit="%"
            />
            <NumberField
              label={t('ui.storage.criticalPercent')}
              value={draft.criticalPercent}
              onChange={set('criticalPercent')}
              min={0}
              max={50}
              invalid={invalid.criticalPercent}
              unit="%"
            />
          </div>
          <button type="submit" className="sr-only" aria-hidden tabIndex={-1} />
        </form>
      </Disclosure>
      <SaveBar
        open={changed}
        label={t('ui.storage.unsaved')}
        blocked={anyMarked ? t('ui.storage.invalidFields') : undefined}
        busy={save.isPending}
        scope={scope}
        // A value that breaks a rule but is not marked yet: Save marks it and goes there.
        onSave={() => {
          if (!anyInvalid) return save.mutate(draft);
          setChecked(draft);
          requestAnimationFrame(() => showInvalid(scope.current));
        }}
        onDiscard={() => {
          setDraft(settings);
          setChecked(settings);
          save.reset();
          settle();
        }}
        error={
          save.isError
            ? { ...loadError(t, 'ui.storage.err.save', save.error), onRetry: () => save.mutate(draft) }
            : undefined
        }
      />
      <ConfirmDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(o) => !o && blocker.reset?.()}
        title={t('ui.storage.leaveTitle')}
        body={t('ui.storage.leaveBody')}
        confirmLabel={t('ui.storage.leaveConfirm')}
        danger
        onConfirm={() => blocker.proceed?.()}
      />
    </Card>
  );
}
