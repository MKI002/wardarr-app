// Quality score: how close every file in Sonarr and Radarr comes to the best
// file its quality profile allows. The hero answers "how good is my library?";
// below it: how far files are from perfect, which kinds of custom formats
// cost the most points, every profile's perfect file, the titles furthest
// away and what the files contain. Clicking a state lists its files; the one
// action asks Sonarr and Radarr to search the lowest-rated files again.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LiveDot,
  ProgressRing,
  SegmentBar,
  tint,
  useCalm,
  type ChartTone,
  type Segment,
} from '../components/charts';
import { InstanceChips, PageHeader } from '../components/dash';
import { Dialog } from '../components/Dialog';
import { ServiceLogo } from '../components/ServiceLogo';
import {
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  NumberField,
  Skeleton,
  StableLabel,
  Tabs,
  ViewTransition,
  tabId,
  type Tone,
} from '../components/ui';
import { api } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { useToast } from '../components/Toast';
import { formatRelative } from '../lib/format';
import {
  MAX_SEARCH,
  type Building,
  SEARCHABLE,
  TIERS,
  mergeReports,
  type MergedReport,
  type QualityFile,
  type QualityFilePage,
  type QualityInstance,
  type QualitySearchResult,
  type Tier,
} from '../lib/quality';

// Still getting better is the normal state, so it is neutral; only a penalty is red.
const TIER_TONE: Record<Tier, Tone> = {
  perfect: 'ok',
  target: 'info',
  upgrading: 'neutral',
  penalised: 'critical',
};

function useNumber() {
  const { i18n } = useTranslation();
  return useMemo(() => {
    const nf = new Intl.NumberFormat(i18n.language);
    return (n: number) => nf.format(Math.round(n));
  }, [i18n.language]);
}

export function QualityPage() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const search = useSearch({ from: '/quality' });
  const navigate = useNavigate({ from: '/quality' });
  const num = useNumber();
  // The server answers at once with the last report and checks in the
  // background; events (or this faster poll while checking) bring progress.
  const query = useQuery({
    queryKey: ['quality'],
    queryFn: () => api<{ instances: QualityInstance[] }>('/api/quality'),
    refetchInterval: (q) => (q.state.data?.instances.some((i) => i.refreshing) ? 2_000 : 5 * 60_000),
  });
  const rescan = useMutation({
    mutationFn: (instance?: string) => api('/api/quality/refresh', { method: 'POST', body: { instance } }),
    onMutate: () => toast(null),
    // The check runs in the background; the toast says so and the page fills in when it is done.
    onSuccess: () => toast({ text: t('quality.rescanStarted') }),
    onSettled: () => client.invalidateQueries({ queryKey: ['quality'] }),
  });

  const instances = useMemo(() => query.data?.instances ?? [], [query.data]);
  const current = instances.find((i) => i.instanceId === search.instance);
  const shown = useMemo(() => (current ? [current] : instances), [current, instances]);
  const report = useMemo(() => mergeReports(shown), [shown]);
  const refreshing = rescan.isPending || shown.some((i) => i.refreshing);
  const files = report?.files ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={
          report
            ? t('quality.eyebrow', { count: files + report.unscored, files: num(files + report.unscored) })
            : t('quality.eyebrowEmpty')
        }
        title={t('quality.title')}
        intro={t('quality.intro')}
        actions={
          instances.length > 0 ? (
            <Button busy={refreshing} onClick={() => rescan.mutate(current?.instanceId)}>
              <StableLabel
                shown={refreshing ? t('quality.rescanning') : t('quality.rescan')}
                labels={[t('quality.rescanning'), t('quality.rescan')]}
              />
            </Button>
          ) : null
        }
      />
      {instances.length > 1 ? (
        <InstanceChips
          label={t('quality.instances')}
          current={current?.instanceId ?? 'all'}
          onPick={(id) =>
            void navigate({ search: { instance: id === 'all' ? undefined : id }, replace: true })
          }
          items={[
            { id: 'all', name: t('quality.all'), tone: 'accent' },
            ...instances.map((i) => ({
              id: i.instanceId,
              name: i.instanceName,
              adapter: i.adapter,
              tone: (i.error ? 'warning' : i.report ? 'ok' : 'neutral') as ChartTone,
            })),
          ]}
        />
      ) : null}
      {query.isError ? (
        <InlineError
          {...loadError(t, 'quality.err.load', query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {rescan.isError ? (
        <InlineError
          {...loadError(t, 'quality.err.rescan', rescan.error)}
          onRetry={() => rescan.mutate(current?.instanceId)}
        />
      ) : null}
      <StatusNotes instances={shown} lang={i18n.language} hasReport={!!report} />

      {query.isPending ? (
        // The shape of the page: the answer, then the list of what files lack.
        <div className="flex flex-col gap-6" aria-busy>
          <Skeleton className="h-48 rounded-[var(--radius-card)]" />
          <Skeleton className="h-72 rounded-[var(--radius-card)]" />
        </div>
      ) : query.isError ? null : instances.length === 0 ? (
        <Card>
          <EmptyState title={t('quality.noneTitle')} body={t('quality.noneBody')} />
        </Card>
      ) : !report ? (
        <FirstScan instances={shown} />
      ) : report.files === 0 ? (
        <Card>
          <EmptyState title={t('quality.emptyTitle')} body={t('quality.emptyBody')} />
        </Card>
      ) : (
        <ViewTransition view={current?.instanceId ?? 'all'}>
          <Report
            report={report}
            showOrigin={shown.length > 1}
            instance={current?.instanceId}
            reading={shown
              .filter((i) => i.report && i.files === false)
              .map((i) => ({ name: i.instanceName, progress: i.progress }))}
          />
        </ViewTransition>
      )}
    </div>
  );
}

/** Errors, versions without scores and checks running in the background. */
function StatusNotes({
  instances,
  lang,
  hasReport,
}: {
  instances: QualityInstance[];
  lang: string;
  hasReport: boolean;
}) {
  const { t } = useTranslation();
  type Note = { key: string; tone: 'warning' | 'info' | 'live'; text: string };
  const notes = instances.flatMap((i): Note[] => {
    if (i.error === 'unsupported')
      return [
        {
          key: i.instanceId,
          tone: 'info',
          text: t('quality.unsupported', { name: i.instanceName, version: i.version ?? '' }),
        },
      ];
    if (i.error)
      return [
        {
          key: i.instanceId,
          tone: 'warning',
          text: t('quality.failed', {
            name: i.instanceName,
            reason: t(`quality.error.${i.error}`, { defaultValue: i.error }),
          }),
        },
      ];
    if (i.refreshing && hasReport && i.report)
      return [
        {
          key: i.instanceId,
          tone: 'live',
          text: `${progressText(t, i)} · ${t('quality.scanningAgain', { when: formatRelative(i.at, lang) })}`,
        },
      ];
    return [];
  });
  if (notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2">
      {notes.map((n) => (
        <li
          key={n.key}
          role="status"
          className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${
            n.tone === 'warning'
              ? 'bg-warning-bg text-warning'
              : n.tone === 'info'
                ? 'bg-info-bg text-info'
                : 'bg-surface-2 text-text'
          }`}
        >
          {n.tone === 'live' ? <LiveDot tone="accent" label={t('quality.rescan')} /> : null}
          {n.text}
        </li>
      ))}
    </ul>
  );
}

function progressText(t: (k: string, o?: Record<string, unknown>) => string, i: QualityInstance): string {
  return i.progress && i.progress.total > 0
    ? t('quality.scanning', { name: i.instanceName, done: i.progress.done, total: i.progress.total })
    : t('quality.scanningStart', { name: i.instanceName });
}

/** No report yet: the guardian with the progress of the first check. */
function FirstScan({ instances }: { instances: QualityInstance[] }) {
  const { t } = useTranslation();
  const running = instances.filter((i) => i.refreshing);
  return (
    <Card>
      <EmptyState
        title={t('quality.firstTitle')}
        body={t('quality.firstBody')}
        action={
          running.length > 0 ? (
            <ul className="flex flex-col items-center gap-2 text-sm text-muted">
              {running.map((i) => (
                <li key={i.instanceId} className="flex items-center gap-2">
                  <ProgressRing
                    size={28}
                    value={i.progress && i.progress.total > 0 ? i.progress.done / i.progress.total : 0}
                    label={progressText(t, i)}
                  />
                  {progressText(t, i)}
                </li>
              ))}
            </ul>
          ) : undefined
        }
      />
    </Card>
  );
}

function Report({
  report,
  showOrigin,
  instance,
  reading,
}: {
  report: MergedReport;
  showOrigin: boolean;
  instance: string | undefined;
  /** Instances whose file list is still being built for the first time. */
  reading: Building[];
}) {
  const { t } = useTranslation();
  const [tier, setTier] = useState<Tier | null>(null);
  // One answer first, then what files lack, the titles furthest away and the profiles behind it.
  return (
    <div className="flex flex-col gap-6">
      <Answer report={report} instance={instance} reading={reading} onTier={setTier} />
      <Lacks report={report} />
      <section aria-labelledby="quality-titles" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="quality-titles" className="text-lg font-semibold tracking-tight">
            {t('quality.titles.title')}
          </h2>
          {/* The tick on the meters, explained once. */}
          <p className="flex items-center gap-2 text-sm text-muted">
            <span className="h-3.5 w-0.5 shrink-0 rounded-full bg-text" aria-hidden />
            {t('quality.titles.targetNote')}
          </p>
        </div>
        <Titles report={report} showOrigin={showOrigin} />
      </section>
      <section aria-labelledby="quality-profiles" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="quality-profiles" className="text-lg font-semibold tracking-tight">
            {t('quality.profiles.title')}
          </h2>
          <p className="text-sm text-muted">{t('quality.profiles.intro')}</p>
        </div>
        <Profiles report={report} showOrigin={showOrigin} />
      </section>
      <FilesDialog tier={tier} onTier={setTier} report={report} instance={instance} showOrigin={showOrigin} />
    </div>
  );
}

/** A title that opens in its app, with the app named for screen readers and on hover. */
function TitleLink({ title, url, label }: { title: string; url?: string | null; label: string }) {
  if (!url) return <span className="font-medium">{title}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={label}
      aria-label={`${title}, ${label}`}
      className="inline-flex items-baseline rounded font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 pointer-coarse:items-center"
    >
      {title}
      <span className="ml-1 text-xs text-muted" aria-hidden>
        ↗
      </span>
    </a>
  );
}

/** A custom format's name without its kind: "Source: Remux" is "Remux". */
const plain = (name: string) => name.replace(/^[^:]{1,20}:\s*/, '');

/**
 * The answer: how many files can still get better, with the one action that
 * helps (search the worst ones), and the files by state to open.
 */
function Answer({
  report,
  instance,
  reading,
  onTier,
}: {
  report: MergedReport;
  instance: string | undefined;
  reading: Building[];
  onTier: (tier: Tier) => void;
}) {
  const { t } = useTranslation();
  const num = useNumber();
  const toast = useToast();
  const percent = Math.round((report.percentSum / report.files) * 100);
  const below = SEARCHABLE.reduce((n, x) => n + report.tiers[x], 0);
  const max = Math.min(MAX_SEARCH, below);
  const suggested = Math.min(25, max);
  const [asking, setAsking] = useState(false);
  const [count, setCount] = useState(suggested);
  const valid = Number.isInteger(count) && count >= 1 && count <= max;
  const run = useMutation({
    mutationFn: (n: number) =>
      api<QualitySearchResult>('/api/quality/search', { method: 'POST', body: { instance, count: n } }),
    onMutate: () => toast(null),
    // A failed search keeps the dialog open with its error and a retry; what it started ends in a toast.
    onSuccess: (result) => {
      setAsking(false);
      if (result.files === 0 && result.reading?.length) return;
      const failed = result.instances.filter((i) => i.error);
      const started = result.instances.filter((i) => !i.error);
      const parts = [
        result.files === 0 ? t('quality.search.nothing') : null,
        started.length
          ? t('quality.search.started', {
              parts: started
                .map((i) => t('quality.search.part', { name: i.instanceName, count: i.items }))
                .join(', '),
            })
          : null,
        ...failed.map((i) =>
          t('quality.failed', {
            name: i.instanceName,
            reason: t(`quality.error.${i.error}`, { defaultValue: i.error ?? '' }),
          }),
        ),
      ].filter(Boolean);
      toast({ text: parts.join(' '), tone: started.length === 0 && failed.length ? 'critical' : 'neutral' });
    },
  });
  const waiting = reading.length > 0 ? reading : (run.data?.files === 0 && run.data.reading) || [];
  const segments: Segment[] = TIERS.map((tier) => ({
    key: tier,
    label: t(`quality.tier.${tier}`),
    value: report.tiers[tier],
    tone: TIER_TONE[tier],
    // The usual state stays quiet, so the eye goes to the edges.
    shade: tier === 'upgrading' ? 0.45 : 1,
  }));
  const parts = segments.filter((x) => x.value > 0);
  return (
    <Card className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-xl font-semibold text-balance">
            {below === 0
              ? t('quality.answer.none')
              : t('quality.answer.headline', { count: below, formatted: num(below) })}
          </p>
          <p className="max-w-prose text-sm text-muted">
            {t('quality.answer.average', { percent, files: num(report.files) })}{' '}
            {report.tiers.penalised > 0
              ? t('quality.answer.penalised', {
                  count: report.tiers.penalised,
                  formatted: num(report.tiers.penalised),
                })
              : null}
          </p>
        </div>
        {below > 0 ? (
          <Button
            variant="primary"
            className="shrink-0 self-start"
            busy={run.isPending}
            disabled={reading.length > 0}
            onClick={() => {
              setCount(suggested);
              run.reset();
              setAsking(true);
            }}
          >
            {t('quality.answer.search', { count: suggested, formatted: num(suggested) })}
          </Button>
        ) : null}
      </div>
      {/* The bar is the picture; its legend says the numbers, once, and opens each state's files. */}
      <div className="flex flex-col gap-1">
        <SegmentBar
          tall
          numbers={false}
          legend={false}
          segments={segments}
          label={t('quality.hero.tiers')}
          format={num}
        />
        <ul
          className="flex flex-wrap gap-x-5 text-sm"
          aria-label={`${t('quality.hero.tiers')}. ${t('quality.hero.tiersHint')}`}
        >
          {parts.map((x) => (
            <li key={x.key}>
              <button
                type="button"
                onClick={() => onTier(x.key as Tier)}
                className="group flex min-h-9 items-center gap-2 rounded text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
              >
                <span
                  className="size-2.5 shrink-0 rounded-sm"
                  style={{ background: tint(x.tone, (x.shade ?? 1) * 100) }}
                  aria-hidden
                />
                <span className="underline decoration-border underline-offset-4 group-hover:decoration-current">
                  {x.label}
                </span>
                <span className="font-semibold text-text tabular-nums">{num(x.value)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {waiting.length > 0 ? <BuildingFiles reading={waiting} compact /> : null}
      <Dialog
        open={asking}
        onOpenChange={(o) => !run.isPending && setAsking(o)}
        title={t('quality.search.confirmTitle', {
          count: valid ? count : suggested,
          formatted: num(valid ? count : suggested),
        })}
        description={t('quality.search.confirmBody', {
          count: valid ? count : suggested,
          formatted: num(valid ? count : suggested),
        })}
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) run.mutate(count);
          }}
        >
          <NumberField
            label={t('quality.search.count')}
            help={t('quality.search.countHelp', { max: num(max) })}
            min={1}
            max={max}
            invalid={!valid}
            value={count}
            onChange={setCount}
          />
          {run.isError ? (
            <InlineError
              {...loadError(t, 'quality.err.search', run.error)}
              onRetry={() => run.mutate(count)}
            />
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setAsking(false)}>
              {t('ui.common.cancel')}
            </Button>
            <Button type="submit" variant="primary" busy={run.isPending} disabled={!valid}>
              {t('quality.search.button', {
                count: valid ? count : suggested,
                formatted: num(valid ? count : suggested),
              })}
            </Button>
          </div>
        </form>
      </Dialog>
    </Card>
  );
}

/** What most files lack, penalties first: one list, the kind in words beside each. */
function Lacks({ report }: { report: MergedReport }) {
  const { t } = useTranslation();
  const num = useNumber();
  const [all, setAll] = useState(false);
  const rows = [
    ...report.formats.filter((f) => f.penalty).sort((a, b) => b.files - a.files),
    ...report.formats.filter((f) => !f.penalty).sort((a, b) => b.files - a.files),
  ];
  const shown = all ? rows : rows.slice(0, 6);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="quality-lacks" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="quality-lacks" className="text-lg font-semibold tracking-tight">
          {t('quality.lacks.title')}
        </h2>
        <p className="text-sm text-muted">{t('quality.lacks.intro')}</p>
      </div>
      <Card className="flex flex-col gap-1">
        <ul className="flex flex-col divide-y divide-border">
          {shown.map((f) => (
            <li key={`${f.penalty ? 'p' : 'm'}:${f.name}`} className="flex flex-col gap-1.5 py-2.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate font-medium">{plain(f.name)}</span>
                  <span className={`shrink-0 text-xs ${f.penalty ? 'text-critical' : 'text-muted'}`}>
                    {f.penalty ? t('quality.lacks.penalty') : t(`quality.category.${f.category}`)}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted tabular-nums">
                  {f.penalty
                    ? t('quality.lacks.hasPenalty', { count: f.files, formatted: num(f.files) })
                    : t('quality.lacks.missingIn', { count: f.files, formatted: num(f.files) })}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-surface-2" aria-hidden>
                <div
                  // A count, not an action: missing formats are neutral, only a penalty is red.
                  className={`h-full rounded-full ${f.penalty ? 'bg-critical' : 'bg-muted'}`}
                  style={{ width: `${Math.max(1, (f.files / report.files) * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
        {rows.length > 6 ? (
          <Button
            variant="ghost"
            className="-ml-3.5 self-start"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? t('quality.titles.less') : t('quality.lacks.more', { count: rows.length - 6 })}
          </Button>
        ) : null}
      </Card>
    </section>
  );
}

/** A file's score against perfect, with a tick at the upgrade target. */
function ScoreMeter({
  percent,
  target,
  perfect,
  label,
  delay = 0,
}: {
  percent: number;
  target: number | null;
  perfect: number;
  /** The rounded percent, for the meter's name. */
  label: number;
  delay?: number;
}) {
  const { t } = useTranslation();
  const calm = useCalm();
  const targetAt = target !== null && perfect > 0 && target < perfect ? Math.max(0, target / perfect) : null;
  // The tick is named in the meter's own label, so it needs no hover.
  const name =
    targetAt !== null
      ? t('quality.titles.meterTarget', { percent: label, target: Math.round(targetAt * 100) })
      : t('quality.titles.meter', { percent: label });
  return (
    <div className="relative h-2 w-full rounded-full bg-surface-2" role="img" aria-label={name}>
      <motion.div
        className="h-full rounded-full bg-accent"
        style={{ width: `${Math.max(0, Math.min(1, percent)) * 100}%`, originX: 0 }}
        initial={calm ? false : { scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ duration: 0.5, delay, ease: [0.2, 0.8, 0.2, 1] }}
      />
      {targetAt !== null ? (
        <span
          className="absolute -top-1 h-4 w-0.5 rounded-full bg-text"
          style={{ left: `calc(${targetAt * 100}% - 1px)` }}
          title={t('quality.titles.targetMark')}
          aria-hidden
        />
      ) : null}
    </div>
  );
}

const PAGE = 10;

/** How many missing formats a title names before "and N more". */
const LACKS = 3;

/**
 * Penalties and what is missing on one line, penalties first and red, so a
 * row has the same height with or without a penalty.
 */
function LacksLine({
  penalties,
  missing,
  files,
}: {
  penalties: Array<{ name: string; files?: number }>;
  missing: Array<{ name: string }>;
  /** Files of the title: a penalty in only some of them says in how many. */
  files?: number;
}) {
  const { t, i18n } = useTranslation();
  const list = new Intl.ListFormat(i18n.language);
  const penalty = penalties.length
    ? t('quality.titles.penalties', {
        list: list.format(
          penalties.map((p) =>
            files && files > 1 && p.files !== undefined && p.files < files
              ? t('quality.titles.penaltyPart', { name: plain(p.name), count: p.files, files })
              : plain(p.name),
          ),
        ),
      })
    : null;
  const lacks = missing.length
    ? t('quality.titles.lacks', {
        count: missing.length,
        list: [
          ...missing.slice(0, LACKS).map((m) => plain(m.name)),
          ...(missing.length > LACKS
            ? [t('quality.titles.lacksMore', { count: missing.length - LACKS })]
            : []),
        ].join(', '),
      })
    : null;
  return (
    <span className="line-clamp-2 min-h-[1lh] text-xs text-muted">
      {penalty ? <span className="text-critical">{penalty}</span> : null}
      {penalty && lacks ? <span aria-hidden> · </span> : null}
      {lacks}
    </span>
  );
}

/** A meter with its percent beside it, the same in the title list and the file list. */
function MeterRow({
  percent,
  target,
  perfect,
  caption,
}: {
  percent: number;
  target: number | null;
  perfect: number;
  caption?: string;
}) {
  const pct = Math.round(percent * 100);
  return (
    <div className="flex w-full shrink-0 flex-col gap-1 sm:w-56">
      {caption ? <span className="text-xs text-muted tabular-nums">{caption}</span> : null}
      <div className="flex items-center gap-3">
        <ScoreMeter percent={percent} target={target} perfect={perfect} label={pct} />
        <span className="w-11 shrink-0 text-right text-sm font-semibold tabular-nums">{pct} %</span>
      </div>
    </div>
  );
}

function Titles({ report, showOrigin }: { report: MergedReport; showOrigin: boolean }) {
  const { t } = useTranslation();
  const num = useNumber();
  const [count, setCount] = useState(PAGE);
  const titles = report.titles;
  if (titles.length === 0)
    return (
      <Card>
        <p className="text-sm text-muted">{t('quality.titles.none')}</p>
      </Card>
    );
  const shown = titles.slice(0, count);
  return (
    <Card as="div" className="flex flex-col gap-1">
      <ul className="divide-y divide-border">
        {shown.map((title) => (
          <li
            key={`${title.instanceId}:${title.id}`}
            className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-5"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <TitleLink
                  title={title.title}
                  url={title.webUrl}
                  label={t('quality.titles.open', { app: title.adapterName })}
                />
                {title.year ? <span className="text-sm text-muted">{title.year}</span> : null}
              </div>
              <span className="flex items-center gap-1.5 text-xs text-muted">
                {showOrigin ? (
                  <>
                    <ServiceLogo adapter={title.adapter} name={title.adapterName} size={14} />
                    {title.instanceName} ·
                  </>
                ) : null}{' '}
                {title.files === 1
                  ? t('quality.titles.subOne', { profile: title.profile })
                  : t('quality.titles.sub', { profile: title.profile, files: num(title.files) })}
              </span>
              <LacksLine penalties={title.penalties} missing={title.missing} files={title.files} />
            </div>
            <MeterRow percent={title.percent} target={title.target} perfect={title.perfect} />
          </li>
        ))}
      </ul>
      {titles.length > PAGE ? (
        <div className="flex justify-center border-t border-border pt-3">
          <Button variant="ghost" onClick={() => setCount(count >= titles.length ? PAGE : count + PAGE * 2)}>
            {count >= titles.length
              ? t('quality.titles.less')
              : t('quality.titles.more', { count: Math.min(PAGE * 2, titles.length - count) })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

/** Files per page of the file list. */
const FILE_PAGE = 50;

function filesPath(instance: string | undefined, tier: Tier, offset: number): string {
  const q = new URLSearchParams({ tier, offset: String(offset), limit: String(FILE_PAGE) });
  if (instance) q.set('instance', instance);
  return `/api/quality/files?${q.toString()}`;
}

/** The files of one state, worst first, in pages. Opens from the hero bar. */
function FilesDialog({
  tier,
  onTier,
  report,
  instance,
  showOrigin,
}: {
  tier: Tier | null;
  onTier: (tier: Tier | null) => void;
  report: MergedReport;
  instance: string | undefined;
  showOrigin: boolean;
}) {
  const { t } = useTranslation();
  const num = useNumber();
  const pages = useInfiniteQuery({
    queryKey: ['quality', 'files', instance ?? 'all', tier],
    queryFn: ({ pageParam }) => api<QualityFilePage>(filesPath(instance, tier!, pageParam)),
    initialPageParam: 0,
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.files.length, 0);
      return last.files.length > 0 && loaded < last.total ? loaded : undefined;
    },
    enabled: tier !== null,
    // Poll while a file list is read for the first time; it fills in by itself.
    refetchInterval: (q) => ((q.state.data?.pages[0]?.reading.length ?? 0) > 0 ? 3_000 : false),
  });
  const files = pages.data?.pages.flatMap((p) => p.files) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  const reading = pages.data?.pages[0]?.reading ?? [];
  const options = TIERS.filter((x) => report.tiers[x] > 0).map((x): [Tier, string, number] => [
    x,
    t(`quality.tier.${x}`),
    report.tiers[x],
  ]);
  return (
    <Dialog
      open={tier !== null}
      onOpenChange={(open) => (open ? undefined : onTier(null))}
      title={t('quality.files.title')}
      description={tier ? t(`quality.files.introBy.${tier}`) : undefined}
      wide
    >
      <div className="flex flex-col gap-4">
        {/* The states are views of one list, so they are tabs, not a setting. */}
        {tier ? (
          <Tabs
            label={t('quality.hero.tiers')}
            value={tier}
            options={options}
            onChange={onTier}
            panel="quality-files"
          />
        ) : null}
        <div
          id="quality-files"
          role="tabpanel"
          aria-labelledby={tier ? tabId('quality-files', tier) : undefined}
          className="flex flex-col gap-4"
        >
          {pages.isError ? (
            <InlineError {...errorText(t, pages.error)} onRetry={() => void pages.refetch()} />
          ) : pages.isPending ? (
            <div className="flex flex-col gap-2" aria-busy>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 rounded-lg" />
              ))}
            </div>
          ) : files.length === 0 ? (
            reading.length > 0 ? (
              <BuildingFiles reading={reading} />
            ) : (
              <p className="text-sm text-muted">{t('quality.files.none')}</p>
            )
          ) : (
            <>
              {reading.length > 0 ? <BuildingFiles reading={reading} compact /> : null}
              <ul className="-mx-5 divide-y divide-border border-y border-border">
                {files.map((f) => (
                  <FileRow key={`${f.instanceId}:${f.fileId}`} file={f} showOrigin={showOrigin} />
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
                <span>{t('quality.files.shown', { shown: num(files.length), total: num(total) })}</span>
                {pages.hasNextPage ? (
                  <Button
                    variant="ghost"
                    busy={pages.isFetchingNextPage}
                    onClick={() => void pages.fetchNextPage()}
                  >
                    {t('quality.titles.more', { count: Math.min(FILE_PAGE, total - files.length) })}
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * The file list is being built (first read after an update, or a new
 * instance): a ring with the progress and rows that shimmer where the files
 * will be, never an empty list.
 */
function BuildingFiles({ reading, compact = false }: { reading: Building[]; compact?: boolean }) {
  const { t } = useTranslation();
  const num = useNumber();
  const done = reading.reduce((n, r) => n + (r.progress?.done ?? 0), 0);
  const total = reading.reduce((n, r) => n + (r.progress?.total ?? 0), 0);
  const value = total > 0 ? done / total : 0;
  const names = reading.map((r) => r.name).join(', ');
  const progress =
    total > 0 ? t('quality.files.buildingProgress', { done: num(done), total: num(total) }) : null;
  if (compact)
    return (
      <div role="status" className="flex items-center gap-3 rounded-lg bg-surface-2 px-3 py-2 text-sm">
        <ProgressRing size={28} value={value} label={t('quality.files.buildingTitle')} />
        <span>
          {t('quality.files.buildingShort', { names })}
          {progress ? <span className="text-muted tabular-nums"> · {progress}</span> : null}
        </span>
      </div>
    );
  return (
    <div role="status" className="flex flex-col gap-4">
      <div className="flex items-center gap-4 rounded-lg bg-surface-2 p-4">
        <ProgressRing size={52} value={value} label={t('quality.files.buildingTitle')}>
          <span className="text-xs font-semibold tabular-nums">{Math.round(value * 100)} %</span>
        </ProgressRing>
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-2 font-medium">
            <LiveDot tone="accent" label={t('quality.files.buildingTitle')} />
            {t('quality.files.buildingTitle')}
          </span>
          <span className="text-sm text-muted">{t('quality.files.building', { names })}</span>
          {progress ? <span className="text-xs text-muted tabular-nums">{progress}</span> : null}
        </div>
      </div>
      <div className="flex flex-col gap-2" aria-hidden>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

function FileRow({ file, showOrigin }: { file: QualityFile; showOrigin: boolean }) {
  const { t } = useTranslation();
  const num = useNumber();
  return (
    <li className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:gap-4">
      {/* Three lines: the title (the file's name on hover), where it is from, and what it lacks. */}
      <div className="flex min-w-0 flex-1 flex-col gap-1" title={file.name ?? undefined}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <TitleLink
            title={file.title}
            url={file.webUrl}
            label={t('quality.titles.open', { app: file.adapterName })}
          />
          {file.season !== null ? (
            <span className="text-sm text-muted">{t('quality.files.season', { season: file.season })}</span>
          ) : file.year ? (
            <span className="text-sm text-muted">{file.year}</span>
          ) : null}
        </div>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {showOrigin ? (
            <>
              <ServiceLogo adapter={file.adapter} name={file.adapterName} size={14} />
              {file.instanceName} ·
            </>
          ) : null}{' '}
          {[file.profile, file.quality].filter(Boolean).join(' · ')}
        </span>
        <LacksLine penalties={file.penalties.map((name) => ({ name }))} missing={file.missing} />
      </div>
      <MeterRow
        percent={file.percent}
        target={file.target}
        perfect={file.perfect}
        caption={
          file.score < 0
            ? t('quality.titles.scoreNegative', { score: num(file.score) })
            : t('quality.titles.score', { score: num(file.score), perfect: num(file.perfect) })
        }
      />
    </li>
  );
}

/**
 * The profiles behind the scores, per app: files, how close they come, and
 * where the app stops upgrading. What a perfect file has opens on request;
 * profiles no file uses wait behind one line.
 */
function Profiles({ report, showOrigin }: { report: MergedReport; showOrigin: boolean }) {
  const { t } = useTranslation();
  const num = useNumber();
  const [recipe, setRecipe] = useState<MergedReport['profiles'][number] | null>(null);
  const used = report.profiles.filter((p) => p.files > 0).sort((a, b) => b.files - a.files);
  const unused = report.profiles.filter((p) => p.files === 0);
  const facts = (p: MergedReport['profiles'][number], withFiles: boolean) => (
    <span className="flex items-center gap-1.5 text-xs text-muted">
      {showOrigin ? (
        <>
          <ServiceLogo adapter={p.adapter} name={p.adapterName} size={14} />
          {p.instanceName} ·
        </>
      ) : null}{' '}
      {[
        withFiles ? t('quality.profiles.files', { count: p.files, formatted: num(p.files) }) : null,
        p.target === null
          ? t('quality.profiles.noTarget')
          : // A target at or above the best score means the app never stops upgrading.
            p.target >= p.perfect
            ? t('quality.profiles.stopsNever', { perfect: num(p.perfect) })
            : t('quality.profiles.stops', { target: num(p.target), perfect: num(p.perfect) }),
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
  // A used profile is one button: it opens what a perfect file of it has.
  const row = (p: MergedReport['profiles'][number]) => {
    const pct = Math.round((p.percentSum / p.files) * 100);
    return (
      <li key={`${p.instanceId}:${p.id}`}>
        <button
          type="button"
          onClick={() => setRecipe(p)}
          className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-4 rounded-lg px-2 py-3 text-left hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-medium">{p.name}</span>
            {facts(p, true)}
          </span>
          <span className="text-sm font-semibold tabular-nums">
            {t('quality.profiles.percent', { percent: pct })}
          </span>
          <svg
            viewBox="0 0 24 24"
            className="size-4 shrink-0 text-muted"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
      </li>
    );
  };
  const unusedRow = (p: MergedReport['profiles'][number]) => (
    <li key={`${p.instanceId}:${p.id}`} className="flex min-w-0 flex-col gap-0.5 py-2.5">
      <span className="truncate text-sm font-medium">{p.name}</span>
      {facts(p, false)}
    </li>
  );
  return (
    <Card className="flex flex-col gap-1">
      {used.length ? <ul className="flex flex-col divide-y divide-border">{used.map(row)}</ul> : null}
      {unused.length ? (
        <Disclosure title={t('quality.profiles.unused', { count: unused.length })}>
          <ul className="flex flex-col divide-y divide-border">{unused.map(unusedRow)}</ul>
        </Disclosure>
      ) : null}
      <Dialog
        open={recipe !== null}
        onOpenChange={(o) => !o && setRecipe(null)}
        title={t('quality.profiles.recipeTitle', { name: recipe?.name ?? '' })}
        description={
          recipe
            ? t('quality.profiles.recipeBody', { perfect: num(recipe.perfect), app: recipe.instanceName })
            : undefined
        }
      >
        <ul className="flex flex-col divide-y divide-border text-sm">
          {recipe?.recipe.map((r) => (
            <li key={r.name} className="flex items-center justify-between gap-3 py-2">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{plain(r.name)}</span>
                <span className="shrink-0 text-xs text-muted">{t(`quality.category.${r.category}`)}</span>
              </span>
              <span className="shrink-0 font-medium tabular-nums">+{num(r.score)}</span>
            </li>
          ))}
        </ul>
      </Dialog>
    </Card>
  );
}
