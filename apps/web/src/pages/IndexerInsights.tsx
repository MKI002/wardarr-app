// Indexers › Compare: every indexer side by side over a chosen range.
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveDot } from '../components/charts';
import { PageHeader } from '../components/dash';
import { COMPARE_COLS, CompareTable, type Col } from '../components/indexers/CompareTable';
import { useInsights, useLive, useRefresh, useOpenIndexer } from '../components/indexers/data';
import { IndexerDrawer } from '../components/indexers/IndexerDrawer';
import { Button, Card, Choice, EmptyState, InlineError, Skeleton, useLoadError } from '../components/ui';
import { loadError } from '../lib/errors';
import { RANGES, type InsightsRange, type InsightsReport } from '../lib/insights';

export function IndexerInsightsPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/indexer-insights' });
  const navigate = useNavigate({ from: '/indexer-insights' });
  const range: InsightsRange = search.range ?? '30d';
  const report = useInsights(range);
  const live = useLive();
  const refresh = useRefresh(range);
  const [open, setOpen] = useOpenIndexer();
  // The last numbers that loaded stay on screen when a range fails, dimmed, so
  // a failed switch never empties the page.
  const [lastGood, setLastGood] = useState<{ range: InsightsRange; data: InsightsReport } | null>(null);
  if (report.data && !report.isPlaceholderData && lastGood?.data !== report.data)
    setLastGood({ range, data: report.data });
  const data = report.data ?? lastGood?.data;
  // While a new range loads (or after it failed), the old numbers are dimmed; they never pass for the new range.
  const stale = report.isPlaceholderData || (!report.data && !!data);
  const loadingRange = report.isPlaceholderData && report.isFetching;
  // A range that failed while older numbers stay on screen.
  const rangeFailed = report.isError && stale;
  const failed = useLoadError(report);
  // Try again worked: its link is gone, so the focus goes to the range it loaded.
  const wasFailed = useRef(false);
  useEffect(() => {
    const was = wasFailed.current;
    wasFailed.current = rangeFailed;
    if (!was || rangeFailed) return;
    const id = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      document.querySelector<HTMLElement>('[data-range-switch] input:checked')?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [rangeFailed]);
  const names = new Map([
    ...(data?.apps ?? []).map((a) => [a.instanceId, a.instanceName] as const),
    ...(data?.prowlarrs ?? []).map((p) => [p.instanceId, p.instanceName] as const),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.indexerInsights')}
        // The facts line says what the numbers are doing: a range loading, a
        // range that failed (the dimmed ones stay), or fresh numbers being
        // collected. It has one place, so the table below never moves.
        eyebrow={
          rangeFailed ? (
            <span role="alert" className="flex flex-wrap items-center gap-x-2 text-critical">
              {t('insights.errors.range', {
                range: t(`insights.range.long.${range}`),
                from: t(`insights.range.long.${lastGood?.range ?? '30d'}`),
              })}
              <button
                type="button"
                onClick={() => void report.refetch()}
                className="-mx-1 inline-flex min-h-8 items-center rounded px-1 font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
              >
                {t('ui.common.retry')}
              </button>
            </span>
          ) : loadingRange ? (
            <span className="flex items-center gap-2" role="status">
              <LiveDot tone="accent" label={t('insights.loadingRange')} />
              {t('insights.loadingRange')}
            </span>
          ) : data?.collection.running || data?.collection.sourcesPending || refresh.isPending ? (
            <span className="flex items-center gap-2" role="status">
              <LiveDot tone="accent" label={t('insights.collecting')} />
              {t('insights.collecting')}
            </span>
          ) : (
            // The line keeps its height when empty, so the table never moves.
            <span aria-hidden>&nbsp;</span>
          )
        }
        // The scope rule only matters when the range is not the one the other tabs use.
        intro={
          range === '30d'
            ? t('insights.compare.intro')
            : `${t('insights.compare.intro')} ${t('insights.compare.otherRange', { range: t(`insights.range.long.${range}`) })}`
        }
        actions={
          <div data-range-switch className="contents">
            <Choice
              hideLabel
              label={t('insights.range.label')}
              value={range}
              options={RANGES.map((r) => [r, t(`insights.range.${r}`)])}
              // A range is a view, not a step: Back leaves the page instead of walking the ranges.
              onChange={(r) =>
                void navigate({ search: { ...search, range: r === '30d' ? undefined : r }, replace: true })
              }
            />
          </div>
        }
      />
      {failed.error && !stale ? (
        <InlineError
          {...loadError(t, 'insights.errors.load', failed.error)}
          onRetry={() => void report.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {refresh.isError ? (
        <InlineError
          {...loadError(t, 'insights.checkFailed', refresh.error)}
          onRetry={() => refresh.mutate()}
        />
      ) : null}
      {data && data.collection.errors.length > 0 ? (
        <InlineError
          message={t('insights.errors.collect', {
            list: data.collection.errors
              .map(
                (e) =>
                  `${names.get(e.instanceId) ?? e.instanceId} (${t(`ui.instance.testFailed.${e.error}`)})`,
              )
              .join(', '),
          })}
        />
      ) : null}
      {!data ? (
        report.isPending && !failed.error ? (
          <CompareSkeleton />
        ) : null
      ) : data.trackers.length === 0 && !data.collection.sourcesPending ? (
        <Card>
          <EmptyState
            title={t('insights.empty.title')}
            body={t('insights.empty.body')}
            action={
              <Link to="/settings" search={{ section: 'instances' }}>
                <Button variant="primary">{t('ui.overview.emptyAction')}</Button>
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <div
            aria-busy={loadingRange || undefined}
            className={stale ? 'opacity-50 transition-opacity' : undefined}
          >
            {/* The order lives in the address too, so a reload or Back keeps it. */}
            <CompareTable
              report={data}
              onOpen={setOpen}
              sort={{
                col: search.sort && COMPARE_COLS.has(search.sort) ? (search.sort as Col) : 'score',
                best: search.order !== 'worst',
              }}
              onSort={(next) =>
                void navigate({
                  search: {
                    ...search,
                    sort: next.col === 'score' ? undefined : next.col,
                    order: next.best ? undefined : 'worst',
                  },
                  replace: true,
                })
              }
            />
          </div>
          <IndexerDrawer
            row={data.trackers.find((r) => r.key === open) ?? null}
            requested={open}
            report={data}
            live={live.data?.instances}
            liveError={live.isError}
            onClose={() => setOpen(null)}
          />
        </>
      )}
    </div>
  );
}

/** The table's shape while the first numbers load: header, then rows. */
function CompareSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy>
      <Card className="flex flex-col gap-0 !p-0">
        <div className="flex items-center gap-4 border-b border-border px-5 py-3">
          <Skeleton className="h-3 w-24 rounded" />
          <Skeleton className="ml-auto h-3 w-2/3 rounded" />
        </div>
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div key={i} className="flex items-center gap-4 border-b border-border px-5 py-3 last:border-b-0">
            <Skeleton className="h-4 w-32 rounded" />
            <Skeleton className="h-4 w-8 rounded" />
            <Skeleton className="ml-auto h-4 w-1/2 rounded" />
          </div>
        ))}
      </Card>
      <Skeleton className="h-3 w-3/4 rounded" />
    </div>
  );
}
