// Indexers › Status: are my indexers working, which ones fill my library,
// and what needs a look. Every indexer opens its details in a side panel.
import { Link } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveDot, useCalm } from '../components/charts';
import { PageHeader, SectionRule } from '../components/dash';
import {
  STATE_TONE,
  byScore,
  findingsByIndexer,
  grabsOf,
  isFew,
  isOff,
  joinNames,
  liveOf,
  noScoreReason,
  scoreClass,
  SCORE_RANGE,
  stateOf,
  useInsights,
  useLive,
  useRefresh,
  type LiveProwlarr,
  useOpenIndexer,
} from '../components/indexers/data';
import { IndexerDrawer } from '../components/indexers/IndexerDrawer';
import { NeedsALook } from '../components/indexers/NeedsALook';
import {
  Button,
  Card,
  EmptyState,
  InlineError,
  Skeleton,
  StableLabel,
  StatusDot,
  spring,
} from '../components/ui';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { number, percent, type Insight, type InsightsReport, type TrackerRow } from '../lib/insights';

/** The same range the priorities use, so a score is the same number on every page. */
const RANGE = SCORE_RANGE;

export function IndexersPage() {
  const { t } = useTranslation();
  const report = useInsights(RANGE);
  const live = useLive();
  const refresh = useRefresh(RANGE);
  const [open, setOpen] = useOpenIndexer();
  const data = report.data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.indexers')}
        intro={t('insights.overview.intro')}
        actions={
          <Button
            busy={refresh.isPending}
            disabled={report.isError && !data}
            onClick={() => refresh.mutate()}
          >
            <StableLabel
              shown={refresh.isPending ? t('insights.checking') : t('insights.refresh')}
              labels={[t('insights.checking'), t('insights.refresh')]}
            />
          </Button>
        }
      />
      {refresh.isPending ? (
        <span role="status" className="sr-only">
          {t('insights.checking')}
        </span>
      ) : null}
      {report.isError ? (
        <InlineError
          {...loadError(t, 'insights.errors.load', report.error)}
          onRetry={() => void report.refetch()}
        />
      ) : null}
      {refresh.isError ? (
        <InlineError
          {...loadError(t, 'insights.checkFailed', refresh.error)}
          onRetry={() => refresh.mutate()}
        />
      ) : null}
      {!data ? (
        report.isPending ? (
          <StatusSkeleton />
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
          <Answer report={data} live={live.data?.instances} onOpen={setOpen} />
          <section className="flex flex-col gap-3">
            <SectionRule>{t('insights.overview.needsALook')}</SectionRule>
            <NeedsALook report={data} onOpen={setOpen} />
          </section>
          <section className="flex flex-col gap-3">
            <SectionRule
              action={
                <span className="text-xs text-muted">
                  {t('insights.overview.listNote', { range: t(`insights.range.long.${RANGE}`) })}
                </span>
              }
            >
              {t('insights.overview.list')}
            </SectionRule>
            <IndexerList report={data} live={live.data?.instances} onOpen={setOpen} />
          </section>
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

// ------------------------------------------------------------- the answer

/** How many indexers the "where it comes from" list names before "Others". */
const TOP = 5;

/** The page's shape while the first numbers load, so nothing jumps when they arrive. */
function StatusSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <Card className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-2/3 rounded-md" />
          <Skeleton className="ml-5 h-4 w-1/3 rounded-md" />
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-4 w-32 rounded-md" />
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-14 rounded-lg" />
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2 border-t border-border pt-5">
          <Skeleton className="h-4 w-56 rounded-md" />
          <div className="grid gap-x-10 gap-y-3 lg:grid-cols-2">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-8 rounded-md" />
            ))}
          </div>
        </div>
      </Card>
      <Skeleton className="h-36 rounded-[var(--radius-card)]" />
      <Card className="flex flex-col gap-4">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-10 rounded-md" />
        ))}
      </Card>
    </div>
  );
}

function Answer({
  report,
  live,
  onOpen,
}: {
  report: InsightsReport;
  live: LiveProwlarr[] | undefined;
  onOpen: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const present = report.trackers.filter((r) => r.present);
  const active = present.filter((r) => !isOff(r));
  const off = present.length - active.length;
  const down = active.filter((r) => r.failing);
  const stranded = [...new Set(down.flatMap((r) => liveOf(r, live)?.indexer.stranded ?? []))];
  const { totals } = report;
  const imported = report.trackers.reduce((s, r) => s + r.metrics.imported, 0);
  const grabs = report.trackers.reduce((s, r) => s + grabsOf(r.metrics), 0);
  // Who fills the library: imported grabs per indexer, or grabs while nothing was imported yet.
  const byImports = imported > 0;
  const valueOf = (r: TrackerRow) => (byImports ? r.metrics.imported : grabsOf(r.metrics));
  const ranked = report.trackers
    .map((r) => ({ key: r.key, name: r.name, value: valueOf(r) }))
    .filter((x) => x.value > 0)
    .sort((a, b) => b.value - a.value);
  // "Others" only when it holds more than one indexer; one is named instead.
  const top = ranked.length === TOP + 1 ? TOP + 1 : TOP;
  const rest = ranked.slice(top).reduce((s, x) => s + x.value, 0);
  const sources = [
    ...ranked.slice(0, top),
    ...(rest > 0 ? [{ key: 'rest', name: t('insights.overview.others'), value: rest }] : []),
  ];
  const sum = ranked.reduce((s, x) => s + x.value, 0);
  // Active indexers that were searched and brought nothing: the "worth it" answer too.
  const nothing = active.filter((r) => r.metrics.queries > 0 && valueOf(r) === 0).map((r) => r.name);
  // Prowlarr counts searches only for its own indexers.
  const partial = active.some((r) => !r.prowlarr);
  const checked =
    live
      ?.map((p) => p.checkedAt)
      .filter((d): d is string => !!d)
      .sort()
      .at(-1) ?? null;
  const facts: Array<[string, string, string | null]> = [
    [
      t('insights.metric.searches'),
      number(totals.queries, lang),
      partial ? t('insights.overview.searchesPartial') : null,
    ],
    [t('insights.metric.answered'), percent(totals.successRate, lang, 1), null],
    [t('insights.metric.grabs'), number(grabs, lang), null],
    [t('insights.metric.imported'), number(imported, lang), null],
  ];
  const offNote = off > 0 ? ` ${t('insights.overview.alsoOff', { count: off })}` : '';
  return (
    <Card className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        {/* The dot sits on the first line, however the sentence wraps. */}
        <p className="flex items-start gap-2.5 text-xl font-semibold text-balance">
          <span className="mt-[9px] flex">
            <StatusDot
              tone={down.length ? 'critical' : 'ok'}
              label={down.length ? t('insights.table.failing') : t('ui.indexers.state.ok')}
            />
          </span>
          <span>
            {report.collection.since === null
              ? t('insights.overview.waiting')
              : down.length
                ? t('insights.overview.down', { count: down.length, total: active.length })
                : t('insights.overview.allUp', { count: active.length })}
            {report.collection.since === null ? null : (
              <span className="text-base font-normal text-muted">{offNote}</span>
            )}
          </span>
        </p>
        <p className={`pl-5 text-sm ${stranded.length ? 'text-critical' : 'text-muted'}`}>
          {stranded.length
            ? t('insights.overview.stranded', { apps: joinNames(stranded, lang), count: stranded.length })
            : down.length
              ? t('insights.overview.covered')
              : checked
                ? t('ui.indexers.checked', { when: formatRelative(checked, lang) })
                : null}
          {report.collection.running || report.collection.sourcesPending ? (
            <span className="ml-2 inline-flex items-center gap-1.5 text-muted">
              <LiveDot tone="accent" label={t('insights.collecting')} />
              {t('insights.collecting')}
            </span>
          ) : null}
        </p>
      </div>
      {/* The period and its numbers in one row, then who brought them. */}
      <div className="flex flex-col gap-3">
        <p className="text-sm font-medium">{t(`insights.range.in.${RANGE}`)}</p>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          {facts.map(([name, value, note]) => (
            <div key={name} className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted">{name}</dt>
              <dd className="text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
              {note ? <dd className="text-xs text-muted">{note}</dd> : null}
            </div>
          ))}
        </dl>
      </div>
      {sources.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-border pt-5">
          <p className="text-sm font-medium">
            {byImports
              ? t('insights.overview.sourcesImports', { count: sum, n: number(sum, lang) })
              : t('insights.overview.sourcesGrabs', { count: sum, n: number(sum, lang) })}
          </p>
          {/* One row per source: the name and its share over a full-width bar;
              a named source opens its details. */}
          <ol className="grid gap-x-10 lg:grid-cols-2">
            {sources.map((x) => {
              const body = (
                <>
                  <span className="flex items-baseline gap-3">
                    <span className={`min-w-0 flex-1 truncate ${x.key === 'rest' ? 'text-muted' : ''}`}>
                      {x.name}
                    </span>
                    <span className="font-medium tabular-nums">{percent(x.value / sum, lang)}</span>
                    <span className="sr-only">({number(x.value, lang)})</span>
                  </span>
                  <span className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                    <span
                      className={`block h-full rounded-full ${x.key === 'rest' ? 'bg-muted' : 'bg-accent'}`}
                      style={{ width: `${Math.max(1, (x.value / sum) * 100)}%` }}
                    />
                  </span>
                </>
              );
              return (
                <li key={x.key} className="text-sm">
                  {x.key === 'rest' ? (
                    <span className="flex flex-col gap-1 py-1.5">{body}</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpen(x.key)}
                      className="-mx-2 flex w-[calc(100%+1rem)] flex-col gap-1 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                    >
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
          {nothing.length ? (
            <p className="text-xs text-muted">
              {byImports
                ? t('insights.overview.nothingFrom', { list: nothing.join(', ') })
                : t('insights.overview.noGrabsFrom', { list: nothing.join(', ') })}
            </p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------- the list

function IndexerList({
  report,
  live,
  onOpen,
}: {
  report: InsightsReport;
  live: LiveProwlarr[] | undefined;
  onOpen: (key: string) => void;
}) {
  const { t } = useTranslation();
  const rows = [...report.trackers]
    .filter((r) => r.present)
    // The one ranking rule, the same as Compare; switched-off ones last. A
    // down indexer keeps its place and says so on its row and above.
    .sort((a, b) => Number(isOff(a)) - Number(isOff(b)) || byScore(a, b));
  const names = new Map(report.apps.map((a) => [a.instanceId, a.instanceName]));
  // The same findings mark the row, fill the drawer and make up "Needs a look".
  const findings = findingsByIndexer(report);
  const anyFew = rows.some(isFew);
  // Scores on little data and rows without one follow under a line that says so.
  const firstFew = rows.findIndex((r) => isFew(r) || r.metrics.score === null);
  return (
    <>
      <Card className="!p-0">
        <ul className="divide-y divide-border">
          {rows.map((r, i) => (
            <Fragment key={r.key}>
              {i > 0 && i === firstFew ? (
                <li className="bg-surface-2/60 px-5 py-1.5 text-xs text-muted">
                  {t('insights.compare.fewRanked')}
                </li>
              ) : null}
              <Row
                row={r}
                index={i}
                apps={names}
                live={live}
                findings={findings.get(r.key)}
                onOpen={() => onOpen(r.key)}
              />
            </Fragment>
          ))}
        </ul>
        {/* The footnote of the marker, inside the list it explains. */}
        {anyFew ? (
          <p className="border-t border-border px-5 py-2.5 text-xs text-muted">
            <span aria-hidden>* </span>
            {t('insights.compare.fewNote')}
          </p>
        ) : null}
      </Card>
    </>
  );
}

function Row({
  row,
  index,
  apps,
  live,
  findings,
  onOpen,
}: {
  row: TrackerRow;
  index: number;
  apps: Map<string, string>;
  live: LiveProwlarr[] | undefined;
  findings: Insight[] | undefined;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const lang = i18n.language;
  const m = row.metrics;
  const state = stateOf(row, findings);
  const offIn = row.apps
    .filter((a) => a.state === 'off')
    .map((a) => apps.get(a.instanceId))
    .filter((n): n is string => !!n);
  const usedBy = row.apps
    .filter((a) => a.state !== 'off' && a.state !== 'missing')
    .map((a) => apps.get(a.instanceId))
    .filter((n): n is string => !!n);
  const stranded = row.failing ? (liveOf(row, live)?.indexer.stranded ?? []) : [];
  const few = isFew(row);
  const word = {
    down: t('insights.table.failing'),
    off: t('ui.indexers.state.neutral'),
    look: t('insights.overview.needsALook'),
    ok: t('ui.indexers.state.ok'),
  }[state];
  return (
    <motion.li
      initial={calm ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: Math.min(0.24, index * 0.03) }}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={t('insights.overview.open', { name: row.name })}
        className="group flex w-full items-start gap-4 px-5 py-3.5 text-left hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset"
      >
        {/* On the first line, next to the name. */}
        <span className="mt-[7px] flex">
          {/* A dot only when something is wrong, the same as Compare and the matrix. */}
          {state === 'ok' || state === 'off' ? (
            <span className="size-2.5" aria-hidden />
          ) : (
            <StatusDot tone={STATE_TONE[state]} label={word} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className={`font-medium ${state === 'off' ? 'text-muted' : ''}`}>{row.name}</span>
            {/* The dot's meaning in a word on the row, so it reads without hover or a screen reader. */}
            {state === 'down' || state === 'look' ? (
              <span
                aria-hidden
                className={`text-xs font-medium whitespace-nowrap ${state === 'down' ? 'text-critical' : 'text-warning'}`}
              >
                {word}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block text-xs text-muted sm:truncate">
            {[
              t(`insights.table.protocol.${row.protocol}`),
              usedBy.length
                ? t('ui.indexers.usedBy', { list: usedBy.join(', ') })
                : !row.enabled && row.prowlarr
                  ? t('ui.indexers.offInProwlarr')
                  : offIn.length
                    ? t('ui.indexers.offIn', { list: offIn.join(', ') })
                    : t('ui.indexers.unused'),
              m.queries > 0
                ? t('insights.overview.searches', { count: m.queries, n: number(m.queries, lang) })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {stranded.length ? (
            <span className="mt-0.5 block text-xs text-critical">
              {t('ui.indexers.stranded', { list: joinNames(stranded, lang), count: stranded.length })}
            </span>
          ) : null}
        </span>
        {/* The score, and only when there is none, why. */}
        <span className="flex shrink-0 flex-col items-end">
          <span className="flex items-baseline">
            <span
              className={`text-base font-semibold tabular-nums ${state === 'off' ? 'text-muted' : scoreClass(m.score)}`}
            >
              {m.score ?? '–'}
            </span>
            <span aria-hidden className="w-2.5 text-left text-xs text-muted">
              {few ? '*' : ''}
            </span>
            {few ? <span className="sr-only"> ({t('insights.score.few')})</span> : null}
          </span>
          {/* Off says so in the line under the name; the dash needs no second word. */}
          {m.score === null && state !== 'off' ? (
            <span className="mr-2.5 text-[11px] whitespace-nowrap text-muted">
              {t(`insights.score.none.${noScoreReason(row, findings)}`)}
            </span>
          ) : null}
        </span>
        <svg
          viewBox="0 0 24 24"
          className="mt-0.5 size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
    </motion.li>
  );
}
