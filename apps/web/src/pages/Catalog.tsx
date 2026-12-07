// Catalog: what the media servers hold and what is worth keeping. The page
// opens with how far Wardarr can see (so nothing is judged on too little
// history), then three reports that each lead with what could be freed or
// fixed and how sure Wardarr is, then the whole list. It only suggests.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowseCard } from '../components/catalog/Browse';
import {
  DEFAULT_PERIOD,
  STALE_PERIODS,
  useFormat,
  type Filters,
  type Overview,
  type Period,
  type ServerOverview,
} from '../components/catalog/model';
import {
  DuplicatesCard,
  SpaceCard,
  StaleCard,
  UnfinishedCard,
  useRunway,
} from '../components/catalog/Reports';
import { CoverageStrip, SegmentBar, type CoverageRow } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { useToast } from '../components/Toast';
import { Button, Card, Disclosure, EmptyState, InlineError, Skeleton, useLoadError } from '../components/ui';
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

  // Reading the libraries again is what fills the catalog; the same count the statistics page runs.
  const count = useMutation({
    mutationFn: async () => {
      await Promise.all(
        (data?.servers ?? []).map((s) => api(`/api/library/${s.instanceId}/refresh`, { method: 'POST' })),
      );
    },
    onSuccess: () => toast({ text: t('catalog.counting'), tone: 'info' }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['catalog'] }),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('catalog.title')}
        intro={t('catalog.intro')}
        eyebrow={
          data?.at ? t('catalog.checked', { when: formatRelative(data.at, i18n.language) }) : undefined
        }
        actions={
          data && data.servers.length ? (
            <Button busy={count.isPending} onClick={() => count.mutate()}>
              {t('catalog.count')}
            </Button>
          ) : undefined
        }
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
            action={
              <Button busy={count.isPending} onClick={() => count.mutate()}>
                {t('catalog.count')}
              </Button>
            }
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
          <DuplicatesCard overview={data} />
          <StaleCard
            overview={data}
            days={days}
            server={filters.server}
            onDays={(d) => set({ days: d })}
            onShow={(played) => set({ played })}
          />
          <UnfinishedCard overview={data} onShow={(played) => set({ played })} />
          <SpaceCard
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
 * What can be freed for sure, and how far back Wardarr can vouch for each server's plays.
 * The figure is the larger of the two certain parts (extra copies in one library; titles
 * certainly unplayed for the chosen period): never the two added, because a title can sit in both.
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
  const rows: CoverageRow[] = data.servers.map((s) => ({
    key: s.instanceId,
    label: s.name,
    days: s.plays === 0 ? null : s.observedDays,
    text: coverageText(t, s, data.rules.minMatchRate),
    selected: server === s.instanceId,
  }));
  const longest = marks.at(-1)!;
  const finding = data.servers.every((s) => s.plays > 0 && (s.observedDays ?? 0) >= longest)
    ? t('catalog.coverage.all')
    : data.servers.every((s) => s.plays === 0 || (s.observedDays ?? 0) < marks[0]!)
      ? t('catalog.coverage.none', { count: marks[0] })
      : t('catalog.coverage.partial');
  const kinds = (['movie', 'show'] as const).filter((k) => data.byKind[k]);
  const dup = data.duplicates?.byId.bytes ?? 0;
  const stale = data.stale[String(days)]?.sure.bytes ?? 0;
  const certain = Math.max(dup, stale);
  const runway = useRunway(data, certain);
  // A count that did not go through leaves the earlier titles in place: say so, with their date.
  const states = data.servers.filter((s) => s.countState !== 'ok');
  return (
    <Card className="grid gap-8 lg:grid-cols-[1fr_1.7fr] lg:items-start">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Odometer text={formatBytes(certain > 0 ? certain : data.bytes)} className={BIG_NUMBER} />
          <span className="text-sm text-muted">
            {certain > 0
              ? `${t(dup >= stale ? 'catalog.hero.certainDup' : 'catalog.hero.certainStale', { count: days })}${runway ? ` ${runway}` : ''}`
              : t('catalog.hero.certainNone')}
          </span>
        </div>
        <p className="text-sm text-muted">
          {t('catalog.hero.total', {
            size: formatBytes(data.bytes),
            count: data.titles,
            formatted: num(data.titles),
          })}
        </p>
        {kinds.length > 1 ? (
          <SegmentBar
            segments={kinds.map((k) => ({
              key: k,
              label: t(`catalog.kind.${k}Plural`),
              value: data.byKind[k]!.bytes,
              tone: 'accent' as const,
              shade: k === 'movie' ? 1 : 0.5,
            }))}
            label={t('catalog.hero.kinds')}
            legend
            format={(n) => formatBytes(n)}
          />
        ) : null}
        <p className="text-xs text-balance text-muted">{t('catalog.hero.overlap')}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <h2 className="text-base font-semibold">{t('catalog.coverage.title')}</h2>
        <p className="text-sm text-muted">{finding}</p>
        <CoverageStrip
          rows={rows}
          marks={marks}
          max={marks.at(-1)! + 35}
          label={t('catalog.coverage.label')}
          markLabel={(d) => t('catalog.coverage.mark', { count: d })}
          onSelect={(id) => onServer(server === id ? undefined : id)}
        />
        {server ? (
          <p className="text-xs text-muted">{t('catalog.coverage.picked')}</p>
        ) : (
          <p className="text-xs text-muted">{t('catalog.coverage.pick')}</p>
        )}
        {states.length ? (
          <ul className="flex flex-col gap-1.5">
            {states.map((s) => (
              <li key={s.instanceId} className="flex items-start gap-2 text-sm text-muted">
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-info" aria-hidden />
                {t(`catalog.state.${s.countState as 'partial' | 'short' | 'failed'}`, {
                  name: s.name,
                  when: s.countedAt ? formatRelative(s.countedAt, i18n.language) : t('catalog.unknown'),
                })}
              </li>
            ))}
          </ul>
        ) : null}
        <Disclosure title={t('catalog.fields.title')}>
          <ul className="flex flex-col gap-2 text-sm">
            {data.servers.map((s) => (
              <li key={s.instanceId} className="flex flex-col gap-0.5">
                <span className="font-medium">{s.name}</span>
                <span className="text-muted">{fieldsText(t, s)}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      </div>
    </Card>
  );
}

type T = ReturnType<typeof useTranslation>['t'];

/** What a server's reach back allows, and what is wrong when it is not enough. */
function coverageText(t: T, s: ServerOverview, minRate: number): string {
  if (s.plays === 0)
    return s.observedDays === null
      ? t('catalog.coverage.noPlaysYet')
      : t('catalog.coverage.noPlays', { count: s.observedDays });
  const days = s.observedDays ?? 0;
  const rate = s.matchRate;
  const lead = t('catalog.coverage.reach', { count: days });
  if (rate !== null && rate < minRate)
    return `${lead} ${t('catalog.coverage.unmatched', { percent: Math.round(rate * 100) })}`;
  const next = STALE_PERIODS.find((p) => p > days);
  if (next === undefined) return `${lead} ${t('catalog.coverage.full')}`;
  return `${lead} ${t('catalog.coverage.next', { period: next, count: next - days })}`;
}

/** What a server reports about its titles, in a sentence; a field it never gives is named. */
function fieldsText(t: T, s: ServerOverview): string {
  const f = s.fields;
  if (!f || s.titles === 0) return t('catalog.fields.empty');
  const parts: string[] = [];
  const miss: string[] = [];
  const entries: Array<[keyof NonNullable<ServerOverview['fields']>, string]> = [
    ['size', 'size'],
    ['resolution', 'picture'],
    ['year', 'year'],
    ['ids', 'ids'],
    ['added', 'added'],
  ];
  for (const [key, name] of entries) {
    const share = f[key] / s.titles;
    if (share >= 0.995) parts.push(t(`catalog.fields.${name}`));
    else
      miss.push(
        t('catalog.fields.partial', { field: t(`catalog.fields.${name}`), percent: Math.round(share * 100) }),
      );
  }
  const out = [parts.length ? t('catalog.fields.reports', { list: parts.join(', ') }) : ''];
  if (miss.length) out.push(t('catalog.fields.lacks', { list: miss.join(', ') }));
  if (s.unmatchable > 0) out.push(t('catalog.fields.unmatchable', { count: s.unmatchable }));
  return out.filter(Boolean).join(' ');
}
