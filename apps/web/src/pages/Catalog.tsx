// Catalog: what the media servers hold and what is worth looking at. The page
// opens with one number and how far back Wardarr can see (so nothing is judged on
// too little history), then what could be freed, and the whole list. It only suggests.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowseCard } from '../components/catalog/Browse';
import {
  DEFAULT_PERIOD,
  STALE_PERIODS,
  useFormat,
  useList,
  type Filters,
  type Overview,
  type Period,
  type ServerOverview,
} from '../components/catalog/model';
import { DuplicatesCard, InsightCard, LookCard, useStaleSegments } from '../components/catalog/Reports';
import { CoverageStrip, SegmentBar, type CoverageRow } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader, SectionRule } from '../components/dash';
import { useToast } from '../components/Toast';
import { Button, Card, EmptyState, InlineError, Skeleton, StableLabel, useLoadError } from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBytes, formatRelative } from '../lib/format';

export function CatalogPage() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const search = useSearch({ from: '/catalog' });
  const navigate = useNavigate({ from: '/catalog' });
  const days = (search.days ?? DEFAULT_PERIOD) as Period;
  const filters: Filters = {
    q: search.q,
    server: search.server,
    kind: search.kind,
    library: search.library,
    resolution: search.resolution,
    played: search.played,
    sort: search.sort,
    dir: search.dir,
  };
  const set = useCallback(
    (patch: Partial<Filters> & { days?: Period }) =>
      void navigate({
        search: (s) => ({
          ...s,
          ...patch,
          days: patch.days === DEFAULT_PERIOD ? undefined : (patch.days ?? s.days),
        }),
        replace: true,
      }),
    [navigate],
  );

  const overview = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<Overview>('/api/catalog'),
    placeholderData: (prev) => prev,
    // While the first count runs, the titles arrive by themselves.
    refetchInterval: (q) => (q.state.data?.building ? 5_000 : false),
  });
  const failed = useLoadError(overview);
  const data = overview.data;

  // Reading the libraries again is what fills the catalog; the same count the statistics page runs. It runs on
  // the server: the button says "Checking…" until the numbers are in, then the toast says "Checked just now.".
  const asked = useRef(false);
  const count = useMutation({
    mutationFn: async () => {
      await Promise.all(
        (data?.servers ?? []).map((s) => api(`/api/library/${s.instanceId}/refresh`, { method: 'POST' })),
      );
    },
    onMutate: () => {
      toast(null);
      asked.current = true;
    },
    onError: () => {
      asked.current = false;
    },
    // Returned, so the mutation is over when the page has the new state (a count already running included).
    onSettled: () => client.invalidateQueries({ queryKey: ['catalog'] }),
  });
  const busy = !!data?.counting || count.isPending;
  const countFailed = count.isError || !!data?.servers.some((s) => s.countState === 'failed');
  useEffect(() => {
    if (busy || !asked.current) return;
    asked.current = false;
    if (!countFailed) toast({ text: t('ui.common.checkedToast') });
  }, [busy, countFailed, toast, t]);
  const checkNow = (
    <Button busy={busy} onClick={() => count.mutate()}>
      <StableLabel
        shown={busy ? t('catalog.checking') : t('catalog.count')}
        labels={[t('catalog.checking'), t('catalog.count')]}
      />
    </Button>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('catalog.title')}
        intro={t('catalog.intro')}
        eyebrow={
          data?.at ? t('ui.common.checkedWhen', { when: formatRelative(data.at, i18n.language) }) : undefined
        }
        actions={data && data.servers.length ? checkNow : undefined}
      />

      {failed.error && !data ? (
        <InlineError
          {...loadError(t, 'catalog.err.overview', failed.error)}
          onRetry={() => void overview.refetch()}
          busy={failed.retrying}
        />
      ) : !data ? (
        <div className="flex flex-col gap-6" aria-busy>
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        </div>
      ) : data.servers.length === 0 ? (
        <Card>
          <EmptyState title={t('catalog.noServers')} body={t('catalog.noServersBody')} />
        </Card>
      ) : data.titles === 0 ? (
        <Card>
          <EmptyState
            title={data.building ? t('catalog.building') : t('catalog.noTitles')}
            body={data.building ? t('catalog.buildingBody') : t('catalog.noTitlesBody')}
            action={checkNow}
          />
        </Card>
      ) : (
        <>
          {failed.error ? (
            <InlineError
              {...loadError(t, 'catalog.err.overview', failed.error)}
              onRetry={() => void overview.refetch()}
              busy={failed.retrying}
            />
          ) : null}
          <Hero data={data} days={days} server={filters.server} onServer={(server) => set({ server })} />
          <SectionRule>{t('catalog.freed.title')}</SectionRule>
          <DuplicatesCard overview={data} />
          <LookCard
            overview={data}
            days={days}
            server={filters.server}
            onDays={(d) => set({ days: d })}
            onShow={(played) => set({ played })}
            onServer={(server) => set({ server })}
          />
          <InsightCard
            overview={data}
            resolution={filters.resolution}
            onResolution={(resolution) =>
              set({ resolution: resolution === filters.resolution ? undefined : resolution })
            }
          />
          <BrowseCard overview={data} filters={filters} days={days} onChange={set} />
        </>
      )}
    </div>
  );
}

/**
 * The one figure the page opens with: what nobody played in the chosen period, as far as Wardarr saw,
 * and how far back Wardarr can see on each server. The figure is a statement about plays, not a promise
 * that deleting is safe, and a title held on several servers counts once.
 */
function Hero({
  data,
  days,
  server,
  onServer,
}: {
  data: Overview;
  days: Period;
  server: string | undefined;
  onServer: (id: string | undefined) => void;
}) {
  const { t, i18n } = useTranslation();
  const { num } = useFormat();
  const marks = [...STALE_PERIODS];
  const minRate = data.rules.minMatchRate;
  const rows: CoverageRow[] = data.servers.map((s) => ({
    key: s.instanceId,
    label: s.name,
    days: s.plays === 0 ? null : s.observedDays,
    text: coverageText(t, i18n.language, s, minRate),
    selected: server === s.instanceId,
    thin: !usable(s, minRate),
  }));
  const longest = marks.at(-1)!;
  const list = useList();
  // A finding, not the rule (the rule is under "How sure is this?"): which servers have the whole history.
  const full = data.servers.filter((s) => usable(s, minRate) && (s.observedDays ?? 0) >= longest);
  const finding =
    full.length === data.servers.length
      ? t('catalog.coverage.all')
      : !data.servers.some((s) => usable(s, minRate) && (s.observedDays ?? 0) >= marks[0]!)
        ? t('catalog.coverage.none', { count: marks[0] })
        : full.length > 0
          ? t('catalog.coverage.partial', {
              count: full.length,
              list: list(full.map((s) => s.name)),
              days: longest,
            })
          : t('catalog.coverage.notAll', { days: longest });
  const sure = data.stale[String(days)]?.sure;
  const likely = data.stale[String(days)]?.likely.titles ?? 0;
  const bytes = sure?.bytes ?? 0;
  const segments = useStaleSegments(data, days);
  const total = t('catalog.hero.total', {
    size: formatBytes(data.bytes),
    count: data.titles,
    formatted: num(data.titles),
  });
  // Only a server that was watched for the whole period can have a title nobody played.
  const judged = data.servers.some((s) => s.plays > 0 && (s.observedDays ?? 0) >= days);
  return (
    <Card className="grid gap-6 lg:grid-cols-[1fr_1.7fr] lg:items-start lg:gap-8">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Odometer text={formatBytes(bytes > 0 ? bytes : data.bytes)} className={BIG_NUMBER} />
          <span className="text-sm text-muted">
            {bytes > 0 ? t('catalog.hero.notPlayed', { formatted: num(sure?.titles ?? 0), days }) : total}
          </span>
        </div>
        {bytes > 0 ? <p className="text-sm text-muted">{total}</p> : null}
        {/* "Nothing found" is only said when something could be judged and nothing, not even less surely, was found. */}
        {bytes === 0 && judged && likely === 0 ? (
          <p className="text-sm text-muted">{t('catalog.hero.none', { days })}</p>
        ) : null}
        {bytes > 0 && (sure?.unsized ?? 0) > 0 ? (
          <p className="text-sm text-muted">{t('catalog.hero.floor')}</p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-sm text-muted">{finding}</p>
        <CoverageStrip
          rows={rows}
          marks={marks}
          max={marks.at(-1)! + 35}
          label={t('catalog.coverage.label')}
          markLabel={(d) => t('catalog.coverage.mark', { count: d })}
          onSelect={(id) => onServer(server === id ? undefined : id)}
        />
        {data.servers.length > 1 ? <p className="text-xs text-muted">{t('catalog.coverage.pick')}</p> : null}
      </div>
      {segments.some((s) => s.value > 0) ? (
        <div className="lg:col-span-2">
          <SegmentBar
            segments={segments}
            label={t('catalog.sure.whereLabel', { count: days })}
            legend
            format={(n) => formatBytes(n)}
          />
        </div>
      ) : null}
    </Card>
  );
}

type T = ReturnType<typeof useTranslation>['t'];

/** Whether a server has plays that find their titles: only then can it say a title was not played. */
function usable(s: ServerOverview, minRate: number): boolean {
  return s.plays > 0 && (s.matchRate === null || s.matchRate >= minRate);
}

/**
 * What a server's reach back is, in a few words, with the one reason it cannot be judged (if it
 * cannot) and how its latest check ended (a check that did not go through leaves the earlier titles).
 */
function coverageText(t: T, lang: string, s: ServerOverview, minRate: number): string {
  const base =
    s.plays === 0
      ? s.observedDays === null
        ? t('catalog.coverage.noPlaysYet')
        : t('catalog.coverage.noPlays', { count: Math.min(s.observedDays, 365) })
      : s.matchRate !== null && s.matchRate < minRate
        ? s.matchRate < 0.005
          ? t('catalog.coverage.unmatchedLow')
          : t('catalog.coverage.unmatched', { percent: Math.round(s.matchRate * 100) })
        : t('catalog.coverage.reach', { count: s.observedDays ?? 0 });
  if (s.countState === 'ok') return base;
  const when = s.countedAt ? formatRelative(s.countedAt, lang) : t('catalog.unknown');
  return `${base} · ${t(`catalog.state.${s.countState}`, { when })}`;
}
