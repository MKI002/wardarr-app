// Tdarr: what the transcode servers do right now, what they saved, how the
// last weeks went and which files failed. One view per Tdarr instance.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { Fragment, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BarRow,
  Columns,
  LiveDot,
  SegmentBar,
  tint,
  type ChartTone,
  type ColumnDatum,
  type Segment,
} from '../components/charts';
import { BIG_NUMBER, InstanceChips, Odometer, PageHeader } from '../components/dash';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  ProgressBar,
  Skeleton,
  StableLabel,
  StatusChip,
  StatusDot,
  Tabs,
  tabId,
  ViewTransition,
  spring,
  useLoadError,
} from '../components/ui';
import { api, type InstanceStatus } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBytes, formatDuration, formatRelative } from '../lib/format';
import { STATUS_TONE } from '../lib/instances';
import {
  foldSlices,
  libraryFacts,
  percentText,
  type LibraryView,
  sentFields,
  statusLabel,
  unknownLists,
  type Slice,
  type StatusSlice,
} from '../lib/tdarrLibrary';

interface Worker {
  id: string;
  kind: 'transcode' | 'healthCheck';
  gpu: boolean;
  file: string | null;
  progress: number;
  fps: number | null;
  eta: string | null;
  step: string | null;
  startedAt: string | null;
  originalBytes: number | null;
  estimatedBytes: number | null;
  stuckMinutes: number | null;
}

interface Node {
  id: string;
  name: string;
  paused: boolean;
  workers: Worker[];
  limits: { transcodeCpu: number; transcodeGpu: number; healthCheckCpu: number; healthCheckGpu: number };
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
}

interface Totals {
  files: number;
  transcodes: number;
  healthChecks: number;
  savedBytes: number;
  queued: { transcode: number; healthCheck: number };
  done: { transcode: number; healthCheck: number };
  failed: { transcode: number; healthCheck: number };
}

interface Day {
  day: string;
  transcodes: number;
  healthChecks: number;
  failed: number;
  savedBytes: number;
}

interface TdarrView {
  instanceId: string;
  instanceName: string;
  adapter: string;
  adapterName: string;
  status: InstanceStatus;
  version: string | null;
  compatibility: string | null;
  checkedAt: string | null;
  errorKind: string | null;
  webUrl: string | null;
  nodes: Node[];
  offline: Array<{ id: string; name: string; lastSeenAt: string }>;
  totals: Totals | null;
  history: Day[];
  libraries: LibraryView[] | null;
  failures: Array<{
    file: string;
    kind: 'transcode' | 'healthCheck';
    outcome: 'error' | 'cancelled';
    at: string | null;
    sizeBytes: number | null;
  }> | null;
  detailError: string | null;
}

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
const folderOf = (path: string) => {
  const parts = path.split(/[\\/]/);
  return parts.length > 1 ? parts.slice(-2, -1)[0]! : '';
};
const slots = (n: Node) =>
  n.limits.transcodeCpu + n.limits.transcodeGpu + n.limits.healthCheckCpu + n.limits.healthCheckGpu;
const jobs = (v: TdarrView) => v.nodes.reduce((sum, node) => sum + node.workers.length, 0);
/**
 * Tdarr's time left ("0:21:30") in the app's one shape for a duration
 * ("21 min"), like the download queue. Anything else stays as Tdarr wrote it.
 */
function etaText(eta: string): string {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(eta.trim());
  if (!m) return eta;
  return formatDuration(Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]));
}
/** Nodes that run at least one job right now; paused and idle ones do not count. */
const working = (v: TdarrView) => v.nodes.filter((n) => n.workers.length > 0).length;

export function TdarrPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const search = useSearch({ from: '/tdarr' });
  const navigate = useNavigate({ from: '/tdarr' });
  const data = useQuery({
    queryKey: ['tdarr'],
    queryFn: () => api<{ instances: TdarrView[] }>('/api/tdarr'),
    refetchInterval: 30_000,
  });
  const toast = useToast();
  const list = data.data?.instances ?? [];
  const current = list.find((i) => i.instanceId === search.instance) ?? list[0];
  const reload = useMutation({
    mutationFn: () => api<{ instances: TdarrView[] }>('/api/tdarr?refresh=1'),
    onMutate: () => toast(null),
    onSuccess: (fresh) => {
      client.setQueryData(['tdarr'], fresh);
      // The same sentence as every Check now; a server that does not answer says so instead.
      const now = fresh.instances.find((i) => i.instanceId === current?.instanceId) ?? fresh.instances[0];
      if (!now) return;
      toast({
        text:
          now.status === 'down'
            ? t('ui.tdarr.checkedDown', { name: now.instanceName })
            : t('ui.common.checkedToast'),
        tone: now.status === 'down' ? 'critical' : 'info',
      });
    },
  });
  // A retry that fails again keeps the box, busy while it runs.
  const failed = useLoadError(data);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tdarr.title')}
        intro={t('ui.tdarr.intro')}
        actions={
          <>
            {current?.webUrl ? (
              // The one link to Tdarr on the page; its version is said on hover.
              <a
                href={current.webUrl}
                target="_blank"
                rel="noreferrer noopener"
                title={current.version ? t('ui.tdarr.version', { version: current.version }) : undefined}
                className="inline-flex min-h-9 items-center px-1 text-sm font-medium text-accent underline-offset-4 hover:underline pointer-coarse:min-h-11"
              >
                {t('ui.tdarr.open')} ↗
              </a>
            ) : null}
            {/* A failed load offers Try again below; a second "Check now" would do the same. */}
            {failed.error && !data.data ? null : (
              <Button busy={reload.isPending} onClick={() => reload.mutate()}>
                <StableLabel
                  shown={reload.isPending ? t('ui.tdarr.checking') : t('ui.tdarr.reload')}
                  labels={[t('ui.tdarr.checking'), t('ui.tdarr.reload')]}
                />
              </Button>
            )}
          </>
        }
      />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'ui.tdarr.err.load', failed.error)}
          busy={failed.retrying}
          onRetry={() => void data.refetch()}
        />
      ) : null}
      {reload.isError ? (
        <InlineError {...loadError(t, 'ui.tdarr.err.reload', reload.error)} onRetry={() => reload.mutate()} />
      ) : null}

      {list.length > 1 ? (
        <InstanceChips
          label={t('ui.tdarr.instances')}
          current={current?.instanceId}
          onPick={(id) => void navigate({ search: { instance: id }, replace: true })}
          items={list.map((i) => ({
            id: i.instanceId,
            name: i.instanceName,
            adapter: i.adapter,
            tone: STATUS_TONE[i.status],
            count:
              (i.totals?.failed.transcode ?? 0) + (i.totals?.failed.healthCheck ?? 0) + i.offline.length ||
              undefined,
          }))}
        />
      ) : null}

      {failed.error && !data.data ? null : data.isPending ? (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-52 rounded-[var(--radius-card)]" />
          <div className="grid gap-4 lg:grid-cols-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-40 rounded-[var(--radius-card)]" />
            ))}
          </div>
        </div>
      ) : !current ? (
        <Card>
          <EmptyState
            title={t('ui.tdarr.none')}
            body={t('ui.tdarr.noneBody')}
            action={
              <Link to="/settings" search={{ section: 'instances' }}>
                <Button variant="primary">{t('ui.tdarr.add')}</Button>
              </Link>
            }
          />
        </Card>
      ) : (
        <ViewTransition view={current.instanceId}>
          <InstanceView view={current} />
        </ViewTransition>
      )}
    </div>
  );
}

function InstanceView({ view }: { view: TdarrView }) {
  const { t, i18n } = useTranslation();
  const failuresHeading = useRef<HTMLHeadingElement>(null);
  if (view.status === 'down' || view.status === 'disabled' || !view.totals) {
    return (
      <Card>
        <div className="flex items-center gap-3">
          <StatusDot tone={STATUS_TONE[view.status]} label={t(`ui.status.${view.status}`)} />
          <div>
            <p className="font-medium">
              {view.status === 'disabled'
                ? t('ui.tdarr.disabled', { name: view.instanceName })
                : t('ui.tdarr.unreachable', { name: view.instanceName })}
            </p>
            <p className="text-sm text-muted">
              {view.errorKind ? t(`ui.instance.testFailed.${view.errorKind}`) : null}{' '}
              {t('ui.tdarr.checked', { when: formatRelative(view.checkedAt, i18n.language) })}
            </p>
          </div>
        </div>
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <Hero
        view={view}
        totals={view.totals}
        onFailures={() => {
          // To the list and its heading, without a #hash step in the history.
          const h = failuresHeading.current;
          if (!h) return;
          const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          h.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
          h.focus({ preventScroll: true });
        }}
      />
      <NodesSection view={view} />
      <LibrariesSection view={view} />
      <HistoryCard history={view.history} />
      <FailuresSection view={view} heading={failuresHeading} />
    </div>
  );
}

// ------------------------------------------------------------------ hero

/** Files that failed and were cancelled, from the list when it holds them all. */
function failureSplit(view: TdarrView, total: number) {
  const list = view.failures;
  if (!list || list.length < total) return null;
  const cancelled = list.filter((f) => f.outcome === 'cancelled').length;
  return { failed: list.length - cancelled, cancelled };
}

function Hero({ view, totals, onFailures }: { view: TdarrView; totals: Totals; onFailures: () => void }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const busy = jobs(view);
  // Not processed yet: every file of the library the meter below does not count as done.
  const left = Math.max(0, totals.files - totals.done.transcode);
  const failed = totals.failed.transcode + totals.failed.healthCheck;
  const split = failureSplit(view, failed);
  const sentence =
    view.nodes.length === 0
      ? t('ui.tdarr.heroNoNodes')
      : busy > 0
        ? t('ui.tdarr.heroBusy', { count: busy, nodes: working(view), left: n.format(left) })
        : left > 0
          ? t('ui.tdarr.heroWaiting', { count: left, formatted: n.format(left) })
          : t('ui.tdarr.heroIdle');
  const share = totals.files > 0 ? Math.min(1, totals.done.transcode / totals.files) : 0;
  const week = view.history.slice(-7).reduce((sum, d) => sum + d.savedBytes, 0);
  const libs = [...(view.libraries ?? [])]
    .filter((l) => (l.savedBytes ?? 0) > 0)
    .sort((a, b) => (b.savedBytes ?? 0) - (a.savedBytes ?? 0));
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
      {/* Both halves start on one top line. */}
      <Card as="div" className="grid gap-x-10 gap-y-5 lg:grid-cols-2 lg:items-start">
        <div className="flex min-w-0 flex-col gap-3">
          {/* The big number, then what it is under it: the shape of every big number. */}
          <div className="flex flex-col gap-1">
            <Odometer text={formatBytes(Math.max(0, totals.savedBytes))} className={BIG_NUMBER} />
            <span className="text-sm text-muted">
              {week > 0
                ? t('ui.tdarr.savedUnderWeek', { size: formatBytes(week) })
                : t('ui.tdarr.savedUnder')}
            </span>
          </div>
          <p className="max-w-prose text-base font-medium text-balance">{sentence}</p>
          {libs.length > 0 ? (
            // Per library in one line; Tdarr rounds each, so the sum can differ from the total by a little.
            <p className="text-xs text-muted tabular-nums">
              {t('ui.tdarr.perLibrary', {
                list: libs.map((l) => `${l.name} ${formatBytes(l.savedBytes)}`).join(' · '),
              })}
            </p>
          ) : view.libraries === null && view.detailError ? (
            <p className="text-xs text-muted">
              {t('ui.tdarr.detailFailed', { reason: t(`ui.instance.testFailed.${view.detailError}`) })}
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
            <span className="font-medium">
              {t('ui.tdarr.processed', { percent: Math.round(share * 100) })}
            </span>
            <span className="text-muted tabular-nums">
              {t('ui.tdarr.processedOf', {
                done: n.format(totals.done.transcode),
                files: n.format(totals.files),
              })}
            </span>
          </div>
          <span
            role="meter"
            aria-label={t('ui.tdarr.processed', { percent: Math.round(share * 100) })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            className="block h-2 overflow-hidden rounded-full"
            style={{ background: tint('accent', 16) }}
          >
            <span className="block h-full rounded-full bg-accent" style={{ width: `${share * 100}%` }} />
          </span>
          {/* Jobs, not files: a file can be checked or transcoded more than once. */}
          <p className="text-xs text-muted">
            {t('ui.tdarr.jobsLine', {
              jobs: n.format(totals.transcodes + totals.healthChecks),
              transcodes: n.format(totals.transcodes),
              checks: n.format(totals.healthChecks),
            })}
          </p>
          {/* A link to the list, with a dot for the state: not a sentence in red. */}
          {failed > 0 ? (
            <p className="text-sm">
              <button
                type="button"
                onClick={onFailures}
                className="inline-flex min-h-9 items-center gap-2 rounded text-left font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
              >
                <span className="size-2 shrink-0 rounded-full bg-critical" aria-hidden />
                {split
                  ? split.cancelled > 0
                    ? t('ui.tdarr.failedSplit', {
                        failed: t('ui.tdarr.failedFiles', { count: split.failed }),
                        cancelled: t('ui.tdarr.cancelledFiles', { count: split.cancelled }),
                      })
                    : t('ui.tdarr.failedFiles', { count: split.failed })
                  : t('ui.tdarr.failuresCount', { count: failed })}
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </p>
          ) : null}
        </div>
      </Card>
    </motion.div>
  );
}

// ------------------------------------------------------------------ nodes

function NodesSection({ view }: { view: TdarrView }) {
  const { t } = useTranslation();
  const active = view.nodes.filter((x) => !x.paused);
  const paused = view.nodes.filter((x) => x.paused);
  // One card with its title inside, a block per node one under the other (so no node is taller
  // than its neighbour), and paused and offline nodes as rows at the end of the same list.
  return (
    <Card className="!p-0">
      <h2 className="px-5 pt-5 pb-3 text-base font-semibold">{t('ui.tdarr.nodes')}</h2>
      {view.nodes.length === 0 && view.offline.length === 0 ? (
        <EmptyState title={t('ui.tdarr.noNodes')} body={t('ui.tdarr.noNodesBody')} />
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {active.map((node, i) => (
            <NodeBlock key={node.id} node={node} index={i} />
          ))}
          {paused.map((node) => (
            <QuietNode key={node.id} name={node.name} state="paused" />
          ))}
          {view.offline.map((node) => (
            <QuietNode key={node.id} name={node.name} state="offline" lastSeenAt={node.lastSeenAt} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function Meter({ label, value, display }: { label: string; value: number | null; display: string }) {
  if (value === null) return null;
  // Load is a quantity, not a state: no rule says a busy node needs a look.
  return <BarRow label={label} value={value} max={1} display={display} tone="neutral" />;
}

function NodeBlock({ node, index }: { node: Node; index: number }) {
  const { t } = useTranslation();
  const total = slots(node);
  const busy = node.workers.length;
  const mem =
    node.memoryUsedBytes !== null && node.memoryTotalBytes
      ? node.memoryUsedBytes / node.memoryTotalBytes
      : null;
  return (
    <motion.li
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: index * 0.05 }}
      // Wide screens: the node and its load on the left, its jobs on the right.
      className="grid min-w-0 grid-cols-1 gap-x-10 gap-y-4 px-5 py-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-2.5">
            {busy ? (
              // Working is the normal state, not news: the accent, not green.
              <LiveDot tone="accent" label={t('ui.tdarr.nodeState.busy')} />
            ) : (
              <StatusDot tone="neutral" label={t('ui.tdarr.nodeState.idle')} />
            )}
            <h3 className="min-w-0 font-semibold break-words">{node.name}</h3>
          </div>
          <span className="shrink-0 text-sm text-muted tabular-nums">
            {t('ui.tdarr.slots', { busy, total })}
          </span>
        </div>
        {node.cpuPercent !== null || mem !== null ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
            <Meter
              label={t('ui.tdarr.cpu')}
              value={node.cpuPercent === null ? null : node.cpuPercent / 100}
              display={t('ui.common.percent', { value: Math.round(node.cpuPercent ?? 0) })}
            />
            <Meter
              label={t('ui.tdarr.memory')}
              value={mem}
              display={`${formatBytes(node.memoryUsedBytes)} / ${formatBytes(node.memoryTotalBytes)}`}
            />
          </div>
        ) : null}
      </div>
      {node.workers.length ? (
        <ul className="flex min-w-0 flex-col gap-3">
          {node.workers.map((w) => (
            <WorkerRow key={w.id} worker={w} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('ui.tdarr.idleBody')}</p>
      )}
    </motion.li>
  );
}

function WorkerRow({ worker: w }: { worker: Worker }) {
  const { t } = useTranslation();
  const pct = Math.round(w.progress * 100);
  const stuck = w.stuckMinutes !== null;
  const facts = [
    w.fps ? t('ui.tdarr.fps', { fps: Math.round(w.fps) }) : null,
    w.eta && !stuck ? t('ui.tdarr.eta', { eta: etaText(w.eta) }) : null,
    w.originalBytes
      ? w.estimatedBytes
        ? `${formatBytes(w.originalBytes)} → ${formatBytes(w.estimatedBytes)}`
        : formatBytes(w.originalBytes)
      : null,
  ].filter(Boolean);
  // A bar like every other progress in the app: the name and percent above it, the facts under it.
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <p
          className="line-clamp-2 min-w-0 text-sm font-medium [overflow-wrap:anywhere] sm:truncate"
          title={w.file ?? undefined}
        >
          {w.file ? baseName(w.file) : t('ui.tdarr.unknownFile')}
        </p>
        <span className="shrink-0 text-sm text-muted tabular-nums">
          {t('ui.common.percent', { value: pct })}
        </span>
      </div>
      <ProgressBar
        value={w.progress}
        tone={stuck ? 'warning' : 'accent'}
        label={t('ui.tdarr.progress', { file: w.file ? baseName(w.file) : '', pct })}
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 text-xs text-muted">
          {[t(`ui.tdarr.kind.${w.kind}`), w.gpu ? 'GPU' : 'CPU', ...facts].map((f, i) => (
            // Value and unit stay together: a line breaks only between facts, after the dot.
            <Fragment key={i}>
              {i > 0 ? ' · ' : ''}
              <span className="whitespace-nowrap">{f}</span>
            </Fragment>
          ))}
        </p>
        {stuck ? <Badge tone="warning">{t('ui.tdarr.stuck', { minutes: w.stuckMinutes })}</Badge> : null}
      </div>
    </li>
  );
}

/** Paused and offline nodes do no work: one row each, at the end of the node list, with a state chip. */
function QuietNode({
  name,
  state,
  lastSeenAt,
}: {
  name: string;
  state: 'paused' | 'offline';
  lastSeenAt?: string;
}) {
  const { t, i18n } = useTranslation();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
      <span className="min-w-0 font-semibold break-words">{name}</span>
      <StatusChip tone={state === 'offline' ? 'critical' : 'neutral'}>
        {t(`ui.tdarr.nodeState.${state}`)}
      </StatusChip>
      <span className="w-full text-sm text-muted sm:ml-auto sm:w-auto">
        {state === 'offline'
          ? t('ui.tdarr.lastSeen', { when: formatRelative(lastSeenAt ?? null, i18n.language) })
          : t('ui.tdarr.pausedBody')}
      </span>
    </li>
  );
}

// -------------------------------------------------------------- libraries

/** Opacity steps of the accent for the named parts of one mix, largest first. */
const MIX_SHADES = [1, 0.8, 0.68, 0.68];
/**
 * Every step keeps at least 3:1 against the card (measured in both themes), so the fourth shares the third's
 * lightness and is told apart by its stripes.
 */
const MIX_HATCHED = [false, false, false, true];
/** At most this many named parts; the rest folds into "Other". */
const MIX_NAMED = 4;

/** The parts of a mix as bar segments: the accent in steps, the folded rest in neutral and hatched. */
function mixSegments(list: Slice[], otherLabel: string): Segment[] {
  const all = foldSlices(list, 99);
  const named = all.filter((s) => !s.other);
  const rest = [...named.slice(MIX_NAMED), ...all.filter((s) => s.other)];
  const parts: Slice[] = [
    ...named.slice(0, MIX_NAMED),
    ...(rest.length ? [{ name: 'other', count: rest.reduce((n, x) => n + x.count, 0), other: true }] : []),
  ];
  return parts.map((s, i) => ({
    key: `${i}:${s.name}`,
    label: s.other ? otherLabel : s.name,
    value: s.count,
    tone: s.other ? 'neutral' : 'accent',
    shade: s.other ? 0.75 : (MIX_SHADES[i] ?? 0.68),
    hatched: s.other || MIX_HATCHED[i] === true,
  }));
}

/**
 * Status slices are quiet: the accent stays for progress, so done and waiting are neutral steps, and
 * only a failure takes the status colour. Cancelled is a choice, not a failure.
 */
const STATE_LOOK: Record<
  StatusSlice['state'],
  { tone: ChartTone; shade: number; hatched?: boolean | 'back' | 'wide' }
> = {
  done: { tone: 'neutral', shade: 1 },
  queued: { tone: 'neutral', shade: 0.82 },
  notRequired: { tone: 'neutral', shade: 0.65 },
  // Held and cancelled sit too near the card in lightness: a pattern says they are parts, not gaps, and
  // each has its own (backward, wide, forward) so none relies on its place in the legend.
  held: { tone: 'neutral', shade: 0.7, hatched: 'back' },
  // A failure is hatched too, so it is found without relying on its colour.
  failed: { tone: 'critical', shade: 1, hatched: true },
  cancelled: { tone: 'neutral', shade: 0.85, hatched: 'wide' },
  other: { tone: 'neutral', shade: 0.65, hatched: true },
};

function LibrariesSection({ view }: { view: TdarrView }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<string | null>(null);
  // A failed read of the libraries is said in the hero; there is nothing more to show here.
  if (!view.libraries) return null;
  const libs = view.libraries;
  const lib = libs.find((l) => l.id === picked) ?? libs[0];
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{t('ui.tdarr.lib.title')}</h2>
        {/* Two places count failures, from two sources: say which, so the numbers are not read as one. */}
        <p className="text-xs text-muted">{t('ui.tdarr.lib.source')}</p>
      </div>
      {!lib ? (
        <p className="text-sm text-muted">{t('ui.tdarr.noLibraries')}</p>
      ) : (
        <>
          {/* One library at a time keeps the page short; a single library needs no picker. */}
          {libs.length > 1 ? (
            <Tabs
              variant="pills"
              label={t('ui.tdarr.lib.pick')}
              panel="tdarr-library"
              value={lib.id}
              options={libs.map((l) => [l.id, l.name] as [string, string])}
              onChange={setPicked}
            />
          ) : null}
          <div
            role="tabpanel"
            id="tdarr-library"
            aria-labelledby={tabId('tdarr-library', lib.id)}
            className="flex min-w-0 flex-col gap-3"
          >
            <LibraryBlock lib={lib} />
            {/* Not inside the block, and mounted even for a library without statistics (hidden), so details
                opened once stay open for the next library. */}
            <div hidden={!lib.stats}>
              <Disclosure title={t('ui.tdarr.lib.showMore')}>
                {lib.stats ? <LibraryDetails lib={lib} stats={lib.stats} /> : null}
              </Disclosure>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

/** The finding, what waits and what failed, and the codec mix: what a library says at a glance. */
function LibraryBlock({ lib }: { lib: LibraryView }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const facts = libraryFacts(lib);
  const stats = lib.stats;
  const other = t('ui.tdarr.lib.other');
  const c = facts.codec;
  const sentences: string[] = [];
  if (c) {
    const vars = {
      name: lib.name,
      codec: c.top,
      percent: percentText(c.topShare),
      modern: percentText(c.modernShare),
    };
    // The share of HEVC or AV1 is a floor when a folded "other" part could hold more of them.
    // A mix led by HEVC or AV1 needs no second figure: the largest part is that share.
    const modern = c.topModern
      ? 'Plain'
      : c.modernShare > 0
        ? c.exact
          ? 'Share'
          : 'Floor'
        : c.exact
          ? 'None'
          : 'Plain';
    sentences.push(
      c.topShare > 0.5 && c.topModern
        ? t('ui.tdarr.lib.codecModern', vars)
        : t(`ui.tdarr.lib.${c.topShare > 0.5 ? 'codecMost' : 'codecMix'}${modern}`, vars),
    );
  }
  // What waits and what failed read as one line; the estimate is its own, quieter line.
  const queue = [
    facts.waiting
      ? t('ui.tdarr.lib.waiting', { count: facts.waiting, formatted: n.format(facts.waiting) })
      : null,
    facts.held ? t('ui.tdarr.lib.held', { formatted: n.format(facts.held) }) : null,
    facts.transcodeFailed
      ? t('ui.tdarr.lib.transcodesFailed', {
          count: facts.transcodeFailed,
          formatted: n.format(facts.transcodeFailed),
        })
      : null,
    facts.healthFailed
      ? t('ui.tdarr.lib.healthFailed', {
          count: facts.healthFailed,
          formatted: n.format(facts.healthFailed),
        })
      : null,
  ].filter(Boolean);
  const saving =
    facts.saving && facts.waiting
      ? t('ui.tdarr.lib.saving', {
          count: facts.waiting,
          formatted: n.format(facts.waiting),
          each: formatBytes(facts.saving.perJob),
          size: formatBytes(facts.saving.bytes),
        })
      : null;
  const codecs = stats?.videoCodecs ? mixSegments(stats.videoCodecs, other) : null;
  if (!stats)
    return (
      <p className="text-sm text-muted">
        {lib.statsUnavailable === 'unreported' && sentFields(lib).length > 0
          ? t('ui.tdarr.lib.unavailable.fields', { name: lib.name, fields: sentFields(lib).join(', ') })
          : t(`ui.tdarr.lib.unavailable.${lib.statsUnavailable ?? 'unreported'}`, { name: lib.name })}
      </p>
    );
  return (
    <>
      {sentences.length > 0 || queue.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm text-pretty">
          {sentences.map((x) => (
            <p key={x} className="font-medium">
              {x}
            </p>
          ))}
          {queue.length > 0 ? <p>{queue.join(' ')}</p> : null}
          {saving ? <p className="text-xs text-muted">{saving}</p> : null}
        </div>
      ) : null}
      {!stats.transcodeStatus || !stats.healthStatus ? (
        // Without them the card must not read as "nothing waits, nothing failed".
        <p className="text-xs text-muted">
          {t(
            stats.transcodeStatus
              ? 'ui.tdarr.lib.noHealthCounts'
              : stats.healthStatus
                ? 'ui.tdarr.lib.noTranscodeCounts'
                : 'ui.tdarr.lib.noCounts',
          )}
        </p>
      ) : null}
      {!codecs ? (
        <p className="text-xs text-muted">
          {t('ui.tdarr.lib.notReported', { what: t('ui.tdarr.lib.codecs') })}
        </p>
      ) : codecs.length > 1 ? (
        // One part would be a full bar that says nothing the sentence has not said.
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">{t('ui.tdarr.lib.codecs')}</span>
          <SegmentBar
            segments={codecs}
            legend
            label={t('ui.tdarr.lib.setOf', { set: t('ui.tdarr.lib.codecs'), name: lib.name })}
            format={(v) => n.format(v)}
            percent={(share) => t('ui.common.percent', { value: percentText(share) })}
          />
        </div>
      ) : null}
    </>
  );
}

/** The statuses and the other mixes, behind the library's "Show details". */
function LibraryDetails({ lib, stats }: { lib: LibraryView; stats: NonNullable<LibraryView['stats']> }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const other = t('ui.tdarr.lib.other');
  const statusSegments = (list: StatusSlice[]): Segment[] =>
    list.map((s, i) => ({
      key: `${i}:${s.name}`,
      label: statusLabel(s.name),
      value: s.count,
      ...STATE_LOOK[s.state],
    }));
  const more: Array<{ key: string; label: string; segments: Segment[] | null }> = [
    {
      key: 'transcodeStatus',
      label: t('ui.tdarr.lib.transcodeStatus'),
      segments: stats.transcodeStatus ? statusSegments(stats.transcodeStatus) : null,
    },
    {
      key: 'healthStatus',
      label: t('ui.tdarr.lib.healthStatus'),
      segments: stats.healthStatus ? statusSegments(stats.healthStatus) : null,
    },
    {
      key: 'videoContainers',
      label: t('ui.tdarr.lib.containers'),
      segments: stats.videoContainers ? mixSegments(stats.videoContainers, other) : null,
    },
    {
      key: 'videoResolutions',
      label: t('ui.tdarr.lib.resolutions'),
      segments: stats.videoResolutions ? mixSegments(stats.videoResolutions, other) : null,
    },
    {
      key: 'audioCodecs',
      label: t('ui.tdarr.lib.audio'),
      segments: stats.audioCodecs ? mixSegments(stats.audioCodecs, other) : null,
    },
  ];
  return (
    <>
      {more.map((m) =>
        !m.segments && (m.key === 'transcodeStatus' || m.key === 'healthStatus') ? null : !m.segments ? (
          <p key={m.key} className="text-xs text-muted">
            {t('ui.tdarr.lib.notReported', { what: m.label })}
          </p>
        ) : m.segments.length === 1 ? (
          // A single part is a full bar; a line says it faster.
          <p key={m.key} className="text-sm">
            {t('ui.tdarr.lib.allOf', {
              what: m.label,
              name: m.segments[0]!.label,
              count: n.format(m.segments[0]!.value),
            })}
          </p>
        ) : (
          <div key={m.key} className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">{m.label}</span>
            <SegmentBar
              segments={m.segments}
              label={t('ui.tdarr.lib.setOf', { set: m.label, name: lib.name })}
              format={(v) => n.format(v)}
              percent={(share) => t('ui.common.percent', { value: percentText(share) })}
              legend
            />
          </div>
        ),
      )}
      {unknownLists(stats).length > 0 ? (
        <p className="text-xs text-muted">
          {t('ui.tdarr.lib.unknownNames', { names: unknownLists(stats).join(', ') })}
        </p>
      ) : null}
      {stats.skipped > 0 ? (
        <p className="text-xs text-muted">{t('ui.tdarr.lib.skipped', { count: stats.skipped })}</p>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- history

function HistoryCard({ history }: { history: Day[] }) {
  const { t, i18n } = useTranslation();
  const day = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const data: ColumnDatum[] = history.map((d) => ({
    key: d.day,
    label: day.format(new Date(`${d.day}T00:00:00Z`)),
    parts: [
      { tone: 'accent', value: d.transcodes + d.healthChecks, label: t('ui.tdarr.finished') },
      { tone: 'critical', value: d.failed, label: t('ui.tdarr.state.failed') },
    ],
  }));
  return (
    <Card>
      <h2 className="text-base font-semibold">{t('ui.tdarr.history')}</h2>
      <p className="mt-1 mb-3 text-xs text-muted">{t('ui.tdarr.historyHint')}</p>
      <Columns
        data={data}
        height={160}
        label={t('ui.tdarr.history')}
        emptyLabel={t('ui.tdarr.historyEmpty')}
      />
      {/* Wraps, so a wider font puts the second entry under the first instead of out of the card. */}
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <li className="flex min-w-0 items-center gap-1.5">
          <span className="size-2.5 shrink-0 rounded-sm bg-accent" aria-hidden />
          {t('ui.tdarr.finished')}
        </li>
        <li className="flex min-w-0 items-center gap-1.5">
          <span className="size-2.5 shrink-0 rounded-sm bg-critical" aria-hidden />
          {t('ui.tdarr.state.failed')}
        </li>
      </ul>
    </Card>
  );
}

// --------------------------------------------------------------- failures

const FAILURES_SHOWN = 5;

function FailuresSection({
  view,
  heading,
}: {
  view: TdarrView;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const list = view.failures ?? [];
  const shown = all ? list : list.slice(0, FAILURES_SHOWN);
  const total = (view.totals?.failed.transcode ?? 0) + (view.totals?.failed.healthCheck ?? 0);
  return (
    <Card className="!p-0">
      <h2
        ref={heading}
        tabIndex={-1}
        className="scroll-mt-24 px-5 pt-5 pb-3 text-base font-semibold outline-none"
      >
        {t('ui.tdarr.failures')}
      </h2>
      {total === 0 ? (
        <EmptyState title={t('ui.tdarr.noFailuresTitle')} body={t('ui.tdarr.noFailuresBody')} />
      ) : view.failures === null ? (
        <p className="px-5 pb-4 text-sm text-muted">
          {view.detailError
            ? t('ui.tdarr.detailFailed', { reason: t(`ui.instance.testFailed.${view.detailError}`) })
            : t('ui.tdarr.failuresCount', { count: total })}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {shown.map((f, i) => (
              <motion.li
                key={`${f.kind}:${f.file}`}
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ ...spring, delay: 0.05 + Math.min(i, 10) * 0.03 }}
                className="flex items-start gap-3 px-5 py-3"
              >
                {/* The card's title says they failed: no red dot on every row. A cancelled job
                    says so in words. A failed file is a matter for Tdarr (Open Tdarr above), not
                    for Discover, so the name is plain text. */}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium break-words" title={f.file}>
                    {baseName(f.file)}
                  </p>
                  <p className="text-xs text-muted">
                    {[
                      f.outcome === 'cancelled'
                        ? t('ui.tdarr.cancelledKind', { kind: t(`ui.tdarr.kind.${f.kind}`) })
                        : t(`ui.tdarr.failedKind.${f.kind}`),
                      folderOf(f.file) ? t('ui.tdarr.inFolder', { folder: folderOf(f.file) }) : null,
                      f.sizeBytes ? formatBytes(f.sizeBytes) : null,
                      f.at ? formatRelative(f.at, i18n.language) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </motion.li>
            ))}
          </ul>
          {list.length > FAILURES_SHOWN || total > list.length ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-2">
              {list.length > FAILURES_SHOWN ? (
                // On the rows' text column, like every "Show all".
                <Button variant="ghost" className="-ml-3.5" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? t('ui.tdarr.showFewer') : t('ui.tdarr.showAll', { count: list.length })}
                </Button>
              ) : (
                <span />
              )}
              {total > list.length ? (
                <span className="px-2 text-xs text-muted">
                  {t('ui.tdarr.moreFailures', { count: total - list.length })}
                </span>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}
