// Tdarr: what the transcode servers do right now, what they saved, how the
// last weeks went and which files failed. One view per Tdarr instance.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { BarRow, Columns, LiveDot, ProgressRing, tint, type ColumnDatum } from '../components/charts';
import { InstanceChips, Odometer, PageHeader, SectionRule } from '../components/dash';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  InlineError,
  Skeleton,
  StableLabel,
  StatusDot,
  ViewTransition,
  spring,
} from '../components/ui';
import { api, type InstanceStatus } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBytes, formatRelative } from '../lib/format';
import { STATUS_TONE } from '../lib/instances';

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
  libraries: Array<{
    id: string;
    name: string;
    folder: string | null;
    files: number | null;
    transcodes: number | null;
    healthChecks: number | null;
    savedBytes: number | null;
  }> | null;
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
      // Say what the check found, for the server on screen.
      const now = fresh.instances.find((i) => i.instanceId === current?.instanceId) ?? fresh.instances[0];
      if (!now) return;
      toast({
        text:
          now.status === 'down'
            ? t('ui.tdarr.checkedDown', { name: now.instanceName })
            : t('ui.tdarr.checkedToast', { count: jobs(now), nodes: working(now) }),
      });
    },
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={
          current
            ? [current.instanceName, current.version ? `v${current.version}` : null]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        title={t('ui.tdarr.title')}
        intro={t('ui.tdarr.intro')}
        actions={
          <>
            {current?.webUrl ? (
              <a
                href={current.webUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex min-h-9 items-center px-1 text-sm font-medium text-accent underline-offset-4 hover:underline pointer-coarse:min-h-11"
              >
                {t('ui.tdarr.open')} ↗
              </a>
            ) : null}
            {/* A failed load offers Try again below; a second "Check now" would do the same. */}
            {data.isError && !data.data ? null : (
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
      {data.isError ? (
        <InlineError {...loadError(t, 'ui.tdarr.err.load', data.error)} onRetry={() => void data.refetch()} />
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

      {data.isPending ? (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-52 rounded-[var(--radius-card)]" />
          <div className="grid gap-4 lg:grid-cols-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-40 rounded-[var(--radius-card)]" />
            ))}
          </div>
        </div>
      ) : data.isError && !current ? null : !current ? (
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
      <Hero view={view} totals={view.totals} />
      <NodesSection view={view} />
      <div className="flex flex-col gap-4">
        <HistoryCard history={view.history} />
        <LibrariesCard view={view} />
      </div>
      <FailuresSection view={view} />
    </div>
  );
}

// ------------------------------------------------------------------ hero

function Hero({ view, totals }: { view: TdarrView; totals: Totals }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const busy = jobs(view);
  const queued = totals.queued.transcode + totals.queued.healthCheck;
  const failed = totals.failed.transcode + totals.failed.healthCheck;
  const sentence =
    view.nodes.length === 0
      ? t('ui.tdarr.heroNoNodes')
      : busy > 0
        ? t('ui.tdarr.heroBusy', { count: busy, nodes: working(view), queued: n.format(queued) })
        : queued > 0
          ? t('ui.tdarr.heroWaiting', { count: queued })
          : t('ui.tdarr.heroIdle');
  const share = totals.files > 0 ? Math.min(1, totals.done.transcode / totals.files) : 0;
  const week = view.history.slice(-7).reduce((sum, d) => sum + d.savedBytes, 0);
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
      <Card as="div" className="flex flex-col gap-5 sm:p-7">
        <div className="flex flex-col gap-3">
          <span className="text-sm font-medium text-muted">{t('ui.tdarr.saved')}</span>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-6xl leading-none font-bold tracking-tight">
              <Odometer text={formatBytes(Math.max(0, totals.savedBytes))} />
            </span>
            {week > 0 ? (
              <span className="text-lg text-muted">
                {t('ui.tdarr.savedWeek', { size: formatBytes(week) })}
              </span>
            ) : null}
          </div>
          <p className="max-w-prose text-base font-medium text-balance">{sentence}</p>
        </div>
        <div className="flex max-w-xl flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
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
          <p className="text-xs text-muted">
            {t('ui.tdarr.totalsLine', {
              transcodes: n.format(totals.transcodes),
              checks: n.format(totals.healthChecks),
            })}
            {failed > 0 ? (
              <>
                {' · '}
                <a
                  href="#tdarr-failures"
                  className="inline-flex items-center font-medium text-critical underline-offset-4 hover:underline pointer-coarse:min-h-11"
                >
                  {t('ui.tdarr.failuresCount', { count: failed })}
                </a>
              </>
            ) : null}
          </p>
        </div>
      </Card>
    </motion.div>
  );
}

// ------------------------------------------------------------------ nodes

function NodesSection({ view }: { view: TdarrView }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-4">
      <SectionRule>{t('ui.tdarr.nodes')}</SectionRule>
      {view.nodes.length === 0 && view.offline.length === 0 ? (
        <Card>
          <EmptyState title={t('ui.tdarr.noNodes')} body={t('ui.tdarr.noNodesBody')} />
        </Card>
      ) : (
        <>
          {view.nodes.some((x) => !x.paused) ? (
            // Columns, not a grid: a short node card does not leave a hole beside a tall one.
            <div className="gap-4 lg:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid">
              {view.nodes
                .filter((x) => !x.paused)
                .map((node, i) => (
                  <NodeCard key={node.id} node={node} index={i} />
                ))}
            </div>
          ) : null}
          {view.offline.length > 0 || view.nodes.some((x) => x.paused) ? (
            <Card className="!p-0">
              <ul className="divide-y divide-border">
                {view.nodes
                  .filter((x) => x.paused)
                  .map((node) => (
                    <QuietNode key={node.id} name={node.name} state="paused" />
                  ))}
                {view.offline.map((node) => (
                  <QuietNode key={node.id} name={node.name} state="offline" lastSeenAt={node.lastSeenAt} />
                ))}
              </ul>
            </Card>
          ) : null}
        </>
      )}
    </section>
  );
}

function Meter({ label, value, display }: { label: string; value: number | null; display: string }) {
  if (value === null) return null;
  // Load is a quantity: neutral until it is high enough to matter.
  const tone = value >= 0.95 ? 'critical' : value >= 0.85 ? 'warning' : 'neutral';
  return <BarRow label={label} value={value} max={1} display={display} tone={tone} />;
}

function NodeCard({ node, index }: { node: Node; index: number }) {
  const { t } = useTranslation();
  const total = slots(node);
  const busy = node.workers.length;
  const mem =
    node.memoryUsedBytes !== null && node.memoryTotalBytes
      ? node.memoryUsedBytes / node.memoryTotalBytes
      : null;
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: index * 0.05 }}
      className="min-w-0"
    >
      <Card as="article" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-2.5">
            {busy ? (
              <LiveDot tone="ok" label={t('ui.tdarr.nodeState.busy')} />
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
          <div className="grid gap-3 sm:grid-cols-2">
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
        {node.workers.length ? (
          <ul className="flex flex-col divide-y divide-border">
            {node.workers.map((w) => (
              <WorkerRow key={w.id} worker={w} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t('ui.tdarr.idleBody')}</p>
        )}
      </Card>
    </motion.div>
  );
}

function WorkerRow({ worker: w }: { worker: Worker }) {
  const { t } = useTranslation();
  const pct = Math.round(w.progress * 100);
  const stuck = w.stuckMinutes !== null;
  const facts = [
    w.fps ? t('ui.tdarr.fps', { fps: Math.round(w.fps) }) : null,
    w.eta && !stuck ? t('ui.tdarr.eta', { eta: w.eta }) : null,
    w.originalBytes
      ? w.estimatedBytes
        ? `${formatBytes(w.originalBytes)} → ${formatBytes(w.estimatedBytes)}`
        : formatBytes(w.originalBytes)
      : null,
  ].filter(Boolean);
  return (
    <li className="flex items-center gap-3 py-2.5">
      <ProgressRing
        value={w.progress}
        tone={stuck ? 'warning' : 'accent'}
        label={t('ui.tdarr.progress', { file: w.file ? baseName(w.file) : '', pct })}
      >
        <span className="text-[10px] font-semibold whitespace-nowrap tabular-nums">
          {t('ui.common.percent', { value: pct })}
        </span>
      </ProgressRing>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={w.file ?? undefined}>
          {w.file ? baseName(w.file) : t('ui.tdarr.unknownFile')}
        </p>
        <p className="truncate text-xs text-muted">
          {[t(`ui.tdarr.kind.${w.kind}`), w.gpu ? 'GPU' : 'CPU', ...facts].join(' · ')}
        </p>
      </div>
      {stuck ? <Badge tone="warning">{t('ui.tdarr.stuck', { minutes: w.stuckMinutes })}</Badge> : null}
    </li>
  );
}

/** Paused and offline nodes do no work, so they get one line instead of a card. */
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
    <li className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-5 py-3">
      <StatusDot
        tone={state === 'offline' ? 'critical' : 'neutral'}
        label={t(`ui.tdarr.nodeState.${state}`)}
      />
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      <span className={`text-sm ${state === 'offline' ? 'text-critical' : 'text-muted'}`}>
        {state === 'offline'
          ? t('ui.tdarr.offlineSince', { when: formatRelative(lastSeenAt ?? null, i18n.language) })
          : t('ui.tdarr.pausedBody')}
      </span>
    </li>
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
      <h2 className="mb-1 text-base font-semibold">{t('ui.tdarr.history')}</h2>
      <p className="mb-3 text-xs text-muted">{t('ui.tdarr.historyHint')}</p>
      <Columns
        data={data}
        height={160}
        label={t('ui.tdarr.history')}
        emptyLabel={t('ui.tdarr.historyEmpty')}
      />
      <ul className="mt-3 flex gap-4 text-xs text-muted">
        <li className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent" aria-hidden />
          {t('ui.tdarr.finished')}
        </li>
        <li className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-critical" aria-hidden />
          {t('ui.tdarr.state.failed')}
        </li>
      </ul>
    </Card>
  );
}

function LibrariesCard({ view }: { view: TdarrView }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const libs = [...(view.libraries ?? [])].sort((a, b) => (b.savedBytes ?? 0) - (a.savedBytes ?? 0));
  const max = Math.max(1, ...libs.map((l) => l.savedBytes ?? 0));
  return (
    <Card>
      <h2 className="mb-3 text-base font-semibold">{t('ui.tdarr.libraries')}</h2>
      {view.libraries === null ? (
        view.detailError ? (
          <p className="text-sm text-muted">
            {t('ui.tdarr.detailFailed', { reason: t(`ui.instance.testFailed.${view.detailError}`) })}
          </p>
        ) : (
          <Skeleton className="h-32" />
        )
      ) : libs.length === 0 ? (
        <p className="text-sm text-muted">{t('ui.tdarr.noLibraries')}</p>
      ) : (
        <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
          {libs.map((l, i) => (
            <BarRow
              key={l.id}
              delay={i * 0.05}
              label={l.name}
              value={Math.max(0, l.savedBytes ?? 0)}
              max={max}
              display={[
                l.savedBytes !== null
                  ? t('ui.tdarr.savedShort', { size: formatBytes(Math.max(0, l.savedBytes)) })
                  : null,
                l.files !== null
                  ? t('ui.tdarr.files', { count: l.files, formatted: n.format(l.files) })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </div>
      )}
    </Card>
  );
}

// --------------------------------------------------------------- failures

function FailuresSection({ view }: { view: TdarrView }) {
  const { t, i18n } = useTranslation();
  const list = view.failures ?? [];
  const total = (view.totals?.failed.transcode ?? 0) + (view.totals?.failed.healthCheck ?? 0);
  return (
    <section id="tdarr-failures" className="flex scroll-mt-20 flex-col gap-4">
      <SectionRule
        action={
          view.webUrl && total > 0 ? (
            <a
              href={view.webUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex shrink-0 items-center text-sm text-accent hover:underline pointer-coarse:min-h-11"
            >
              {t('ui.tdarr.openErrors')}
            </a>
          ) : undefined
        }
      >
        {t('ui.tdarr.failures')}
      </SectionRule>
      <Card className="!p-0">
        {total === 0 ? (
          <EmptyState title={t('ui.tdarr.noFailuresTitle')} body={t('ui.tdarr.noFailuresBody')} />
        ) : view.failures === null ? (
          <p className="px-5 py-4 text-sm text-muted">
            {view.detailError
              ? t('ui.tdarr.detailFailed', { reason: t(`ui.instance.testFailed.${view.detailError}`) })
              : t('ui.tdarr.failuresCount', { count: total })}
          </p>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {list.map((f, i) => (
                <motion.li
                  key={`${f.kind}:${f.file}`}
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ ...spring, delay: 0.05 + Math.min(i, 10) * 0.03 }}
                  className="flex items-center gap-3 px-5 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={f.file}>
                      {baseName(f.file)}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {[
                        t(`ui.tdarr.outcome.${f.outcome}`),
                        folderOf(f.file),
                        f.sizeBytes ? formatBytes(f.sizeBytes) : null,
                        f.at ? formatRelative(f.at, i18n.language) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <Badge tone="neutral">{t(`ui.tdarr.failedKind.${f.kind}`)}</Badge>
                </motion.li>
              ))}
            </ul>
            {total > list.length ? (
              <p className="border-t border-border px-5 py-3 text-xs text-muted">
                {t('ui.tdarr.moreFailures', { count: total - list.length })}
              </p>
            ) : null}
          </>
        )}
      </Card>
    </section>
  );
}
