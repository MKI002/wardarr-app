// Stuck downloads: every download with its rule, strikes and next step, a
// preview of the next run, the history, and the settings per connection.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import type { Msg } from '@wardarr/core';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionMenu } from '../components/ActionMenu';
import { Columns, type ChartTone } from '../components/charts';
import { InstanceChips, PageHeader } from '../components/dash';
import { useToast } from '../components/Toast';
import { ConfirmDialog, Dialog, DialogFooter } from '../components/Dialog';
import { SaveBar, showInvalid, useSettle } from '../components/SaveBar';
import { LeaveGuard } from '../components/settings/LeaveGuard';
import { inAppOrder } from '../components/appOrder';
import {
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  NumberField,
  RadioCards,
  Skeleton,
  StableLabel,
  StateLabel,
  Tabs,
  TextField,
  tabId,
  Toggle,
  ViewTransition,
  spring,
  type Tone,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { tm } from '../lib/i18n';
import { parseRelease } from '../lib/release';

export interface CleanerConfig {
  enabled: boolean;
  dryRun: boolean;
  maxStrikes: number;
  strikeIntervalMinutes: number;
  checkIntervalMinutes: number;
  tbaMaxWaitHours: number;
  waitForImportClick: boolean;
  importClickMaxHours: number;
  stalledAfterHours: number;
  failedEnabled: boolean;
  slowEnabled: boolean;
  slowMinBytesPerSecond: number;
  maxRemovalsPerRun: number;
  protectedTags: string[];
  whitelist: string[];
}

interface PlannedDownload {
  key: string;
  title: string;
  downloadId: string | null;
  matched: boolean;
  state: string;
  rule: string;
  strikes: number;
  maxStrikes: number;
  nextStrikeAt: string | null;
  waitUntil: string | null;
  action:
    | { type: 'none' | 'strike' | 'deferred' }
    | { type: 'remove'; blocklist: boolean; search: unknown; titleKey: string | null };
  reason: Msg;
  /** The *arr app's own status messages. */
  messages?: string[];
  /** `idOnly`: the release name does not match; only the search found the title. */
  importHint?: 'idOnly' | null;
}

const IMPORT_RULES = ['importReady', 'importReadyExpired', 'importBlocked'];
/** Rules that collect strikes; their reason is only the count, the badge names the rule. */
const STRIKE_RULES = ['failed', 'stalled', 'slow', 'importBlocked'];

interface CleanerInstance {
  instanceId: string;
  instanceName: string;
  adapter: string;
  adapterName: string;
  config: CleanerConfig;
  lastRunAt: string | null;
  nextRunAt: string | null;
  error: string | null;
  paused: { kind: string; message: string } | null;
  downloads: PlannedDownload[];
  /** Titles with no release left to try. */
  exhausted: Array<{
    titleKey: string;
    title: string;
    attempts: number;
    lastAttemptAt: string | null;
    noReleasesAt?: string | null;
    rejected?: number;
    target?: unknown;
  }>;
}

interface Orphan {
  id: string;
  name: string;
  state: string;
  clientId: string;
  clientName: string;
  sizeBytes: number | null;
}

interface HistoryEntry {
  id: number;
  at: string;
  title: string;
  kind: string;
  rule: string;
  reason: Msg;
  dryRun: boolean;
  ok: boolean;
}

interface PreviewFile {
  path: string;
  name: string;
  target: string | null;
  rejections: string[];
}

type Tab = 'downloads' | 'history' | 'settings';
const TABS: Tab[] = ['downloads', 'history', 'settings'];

const RULE_TONE: Record<string, Tone> = {
  failed: 'critical',
  stalled: 'warning',
  slow: 'warning',
  importBlocked: 'warning',
  importReadyExpired: 'warning',
  tbaExpired: 'warning',
  importReady: 'info',
  tbaWaiting: 'info',
  paused: 'critical',
  protected: 'neutral',
  ignored: 'neutral',
  healthy: 'ok',
};

function useCleaner() {
  return useQuery({
    queryKey: ['cleaner'],
    queryFn: () => api<{ instances: CleanerInstance[]; orphans: Orphan[] }>('/api/cleaner'),
    refetchInterval: 30_000,
  });
}

const enc = encodeURIComponent;

function useCleanerAction<T>(instanceId: string, path: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => api(`/api/cleaner/${enc(instanceId)}${path}`, { method: 'POST', body }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['cleaner'] });
      void qc.invalidateQueries({ queryKey: ['cleaner-history'] });
      void qc.invalidateQueries({ queryKey: ['cleaner-preview'] });
    },
  });
}

// ----------------------------------------------------------------- page

/** Older links (issues, bookmarks) name views that are now sections of the queue. */
const VIEW_OF: Record<string, Tab> = {
  downloads: 'downloads',
  preview: 'downloads',
  attempts: 'downloads',
  orphans: 'downloads',
  history: 'history',
  settings: 'settings',
};

export function CleanerPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/cleaner' });
  const navigate = useNavigate({ from: '/cleaner' });
  const router = useRouter();
  // A review opened here closes with Back, so it leaves no step behind; one
  // opened from a link closes by replacing its own entry.
  const reviewOpenedHere = useRef(false);
  const onReview = (review: string | undefined) => {
    if (review) {
      reviewOpenedHere.current = true;
      setSearch({ review });
    } else if (reviewOpenedHere.current) {
      reviewOpenedHere.current = false;
      router.history.back();
    } else setSearch({ review: undefined }, true);
  };
  const data = useCleaner();
  const failed = useLoadError(data);
  const instances = inAppOrder(data.data?.instances ?? [], (i) => i.adapter);
  const current = instances.find((i) => i.instanceId === search.instance) ?? instances[0];
  const tab: Tab = VIEW_OF[search.tab ?? 'downloads'] ?? 'downloads';
  const setSearch = (s: Partial<typeof search>, replace = false) =>
    void navigate({ search: { ...search, ...s }, replace });
  // A link to one of the old views lands on its section of the queue.
  const section = search.tab === 'attempts' || search.tab === 'orphans' ? search.tab : null;
  useEffect(() => {
    if (!section || !data.isSuccess) return;
    const id = requestAnimationFrame(() =>
      document.getElementById(`cleaner-${section}`)?.scrollIntoView({ block: 'start' }),
    );
    return () => cancelAnimationFrame(id);
  }, [section, data.isSuccess]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.cleaner.title')} intro={t('ui.cleaner.subtitle')} />
      {instances.length > 1 ? (
        <div className="flex flex-col gap-2">
          <InstanceChips
            label={t('ui.cleaner.instances')}
            items={instances.map((i) => {
              const n = needsYou(i);
              return {
                id: i.instanceId,
                name: i.instanceName,
                adapter: i.adapter,
                // The same word as the page: the count is of stuck downloads; imports to review are in its card.
                count: n.stuck,
                countLabel: t('ui.cleaner.stuckCount', { count: n.stuck }),
                // Work waiting, not an alarm: a grey count; the picked connection's card says what it is.
                countTone: 'neutral' as const,
                tone: instanceTone(i),
              };
            })}
            current={current?.instanceId}
            onPick={(id) => setSearch({ instance: id, review: undefined }, true)}
          />
        </div>
      ) : null}

      {failed.error ? (
        <InlineError
          {...loadError(t, 'ui.cleaner.err.load', failed.error)}
          onRetry={() => void data.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {data.isPending && !failed.error ? (
        // The shape of the page: the mode card, the views and the queue.
        <div className="flex flex-col gap-6" aria-busy>
          <Skeleton className="h-56 rounded-[var(--radius-card)]" />
          <Skeleton className="h-10 w-72 rounded-xl" />
          <Skeleton className="h-72 rounded-[var(--radius-card)]" />
        </div>
      ) : null}
      {data.isSuccess && !current ? (
        <Card>
          <EmptyState title={t('ui.cleaner.noInstances')} body={t('ui.cleaner.noInstancesBody')} />
        </Card>
      ) : null}

      {current ? (
        <>
          <ModeCard key={current.instanceId} inst={current} />
          <Tabs
            variant="pills"
            label={t('ui.cleaner.views')}
            panel="cleaner-view"
            value={tab}
            onChange={(v) => setSearch({ tab: v === 'downloads' ? undefined : v, client: undefined }, true)}
            options={TABS.map((id) => [
              id,
              t(`ui.cleaner.tabs.${id}`),
              id === 'downloads' ? current.downloads.length : undefined,
            ])}
          />
          <div role="tabpanel" id="cleaner-view" aria-labelledby={tabId('cleaner-view', tab)}>
            <ViewTransition view={`${current.instanceId}:${tab}`}>
              {tab === 'downloads' ? (
                <div className="flex flex-col gap-6">
                  <Downloads inst={current} review={search.review} onReview={onReview} />
                  {current.exhausted.length > 0 ? <Attempts inst={current} /> : null}
                  {(data.data?.orphans.length ?? 0) > 0 ? (
                    <Orphans orphans={data.data?.orphans ?? []} client={search.client} />
                  ) : null}
                </div>
              ) : null}
              {tab === 'history' ? <History inst={current} /> : null}
              {tab === 'settings' ? <Settings key={current.instanceId} inst={current} /> : null}
            </ViewTransition>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Whether a row is judged now: the cleaner is on and the row is not left alone. */
function isLive(inst: CleanerInstance, d: PlannedDownload): boolean {
  return inst.config.enabled && d.rule !== 'ignored' && d.rule !== 'protected';
}

/** What waits for the person in one instance: stuck downloads and imports to review. */
function needsYou(i: CleanerInstance) {
  const live = i.downloads.filter((d) => isLive(i, d));
  return {
    stuck: live.filter((d) => d.strikes > 0 || d.action.type === 'remove').length,
    removing: live.filter((d) => d.action.type === 'remove').length,
    review: live.filter((d) => d.rule === 'importReady' && d.downloadId).length,
  };
}

function instanceTone(i: CleanerInstance): ChartTone {
  if (i.paused || i.error) return 'critical';
  const n = needsYou(i);
  if (n.stuck + n.review > 0) return 'warning';
  return i.config.enabled ? 'ok' : 'neutral';
}

// ------------------------------------------------------------------ mode

type Mode = 'off' | 'dryRun' | 'armed';

/** Re-renders now and then, so "next check in …" stays true without a ticking clock. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** What the cleaner does in this instance, what it found, and when it looks next. */
function ModeCard({ inst }: { inst: CleanerInstance }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const toast = useToast();
  const now = useNow(30_000);
  const mode: Mode = !inst.config.enabled ? 'off' : inst.config.dryRun ? 'dryRun' : 'armed';
  const [arming, setArming] = useState(false);
  // An Undo is not offered again for the step it took back.
  const undoing = useRef(false);
  const modeBox = useRef<HTMLDivElement>(null);
  const base = `/api/cleaner/${enc(inst.instanceId)}`;
  const setMode = useMutation({
    mutationFn: async (next: Mode) => {
      if (next === 'off') {
        await api(`${base}/settings`, { method: 'PUT', body: { enabled: false } });
        return;
      }
      if (!inst.config.enabled) await api(`${base}/settings`, { method: 'PUT', body: { enabled: true } });
      if (next === 'armed' && inst.config.dryRun)
        await api(`${base}/arm`, { method: 'POST', body: { confirm: true } });
      if (next === 'dryRun' && !inst.config.dryRun) await api(`${base}/disarm`, { method: 'POST', body: {} });
    },
    // The mode before the change, for Undo.
    onMutate: () => {
      toast(null);
      return { before: mode };
    },
    // Every mode answers the same way, Off too, with Undo like the other one-click settings.
    onSuccess: (_r, next, ctx) =>
      toast({
        text: t('ui.cleaner.modeToast', { name: inst.instanceName, mode: t(`ui.cleaner.mode.${next}`) }),
        undo: undoing.current
          ? undefined
          : () => {
              undoing.current = true;
              setMode.mutate(ctx.before, { onSettled: () => (undoing.current = false) });
            },
        focusAfter: () => modeBox.current?.querySelector<HTMLInputElement>('input:checked'),
      }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['cleaner'] });
      void qc.invalidateQueries({ queryKey: ['cleaner-history'] });
    },
  });
  const run = useMutation({
    mutationFn: () => api(`${base}/run`, { method: 'POST', body: {} }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['cleaner'] });
      void qc.invalidateQueries({ queryKey: ['cleaner-history'] });
      // Says what the check found, not only that it ran.
      const now = qc
        .getQueryData<{ instances: CleanerInstance[] }>(['cleaner'])
        ?.instances.find((i) => i.instanceId === inst.instanceId);
      const n = now ? needsYou(now) : null;
      // Stuck downloads by that name, then the imports that wait for a review, as on the card.
      toast({
        text: [
          n?.stuck
            ? t('ui.cleaner.ranFound', { name: inst.instanceName, count: n.stuck })
            : t('ui.cleaner.ranClear', { name: inst.instanceName }),
          n?.review ? t('ui.cleaner.headline.review', { count: n.review }) : null,
        ]
          .filter(Boolean)
          .join(' '),
      });
    },
  });

  const { stuck, removing, review } = needsYou(inst);
  const headline =
    mode === 'off'
      ? t('ui.cleaner.headline.off')
      : !inst.lastRunAt
        ? t('ui.cleaner.headline.notYet')
        : stuck === 0 && review === 0
          ? t('ui.cleaner.headline.clear')
          : [
              stuck > 0 ? t('ui.cleaner.headline.stuck', { count: stuck }) : null,
              removing > 0
                ? t(mode === 'armed' ? 'ui.cleaner.headline.removes' : 'ui.cleaner.headline.wouldRemove', {
                    count: removing,
                  })
                : null,
              review > 0 ? t('ui.cleaner.headline.review', { count: review }) : null,
            ]
              .filter(Boolean)
              .join(' ');
  const meta =
    mode === 'off'
      ? t('ui.cleaner.offMeta')
      : !inst.lastRunAt
        ? null
        : [
            inst.lastRunAt ? t('ui.cleaner.lastCheck', { when: formatRelative(inst.lastRunAt, lang) }) : null,
            // The next check when it is known, otherwise how often it checks; not both.
            inst.nextRunAt && Date.parse(inst.nextRunAt) > now
              ? t('ui.cleaner.nextCheck', { when: formatRelative(inst.nextRunAt, lang) })
              : t('ui.cleaner.checksEvery', { count: inst.config.checkIntervalMinutes }),
          ]
            .filter(Boolean)
            .join(' · ')
            .replace(/^./, (c) => c.toLocaleUpperCase(lang));

  return (
    <Card className="flex flex-col gap-4">
      <ConfirmDialog
        open={arming}
        onOpenChange={(open) => !setMode.isPending && setArming(open)}
        title={t('ui.cleaner.armTitle', { name: inst.instanceName })}
        body={t('ui.cleaner.armBody')}
        confirmLabel={t('ui.cleaner.armConfirm')}
        danger
        busy={setMode.isPending}
        onConfirm={() => setMode.mutate('armed', { onSettled: () => setArming(false) })}
      />
      <div ref={modeBox} className="contents">
        <RadioCards
          manual
          label={t('ui.cleaner.modeLabel')}
          value={setMode.isPending && setMode.variables !== 'armed' ? setMode.variables : mode}
          options={(['off', 'dryRun', 'armed'] as const).map((id) => ({
            id,
            title: t(`ui.cleaner.mode.${id}`),
            body: t(`ui.cleaner.modeShort.${id}`),
            tone: id === 'armed' ? ('critical' as const) : undefined,
          }))}
          onChange={(next) => {
            // Removing asks first; the control moves once confirmed.
            if (next === 'armed') {
              setArming(true);
              return false;
            }
            setMode.mutate(next);
          }}
        />
      </div>
      {/* What it found, under a line: the setting above, the status below. */}
      <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium text-balance">{headline}</p>
          {meta ? <p className="text-xs text-muted">{meta}</p> : null}
        </div>
        {mode !== 'off' ? (
          <Button className="shrink-0 self-start" busy={run.isPending} onClick={() => run.mutate()}>
            <StableLabel
              shown={run.isPending ? t('ui.cleaner.running') : t('ui.cleaner.runNow')}
              labels={[t('ui.cleaner.running'), t('ui.cleaner.runNow')]}
            />
          </Button>
        ) : null}
      </div>
      {inst.paused ? (
        <p role="status" className="text-sm text-critical">
          <strong>{t('ui.cleaner.paused', { reason: t(`cleaner.infra.${inst.paused.kind}`) })}</strong>{' '}
          <span className="text-text">{t(`issues.cleanerPaused.fix.${inst.paused.kind}`)}</span>
        </p>
      ) : null}
      {/* One failure box for the card: the action tried last, else the last check's own error. */}
      {setMode.isError && (setMode.submittedAt ?? 0) >= (run.submittedAt ?? 0) ? (
        <InlineError
          {...loadError(t, 'ui.cleaner.err.mode', setMode.error)}
          onRetry={() => setMode.variables && setMode.mutate(setMode.variables)}
        />
      ) : run.isError && (run.submittedAt ?? 0) > (setMode.submittedAt ?? 0) ? (
        <InlineError {...loadError(t, 'ui.cleaner.err.run', run.error)} onRetry={() => run.mutate()} />
      ) : inst.error ? (
        <InlineError
          message={t('ui.cleaner.runFailed', {
            error: t(`ui.instance.testFailed.${inst.error}`, { defaultValue: inst.error }),
          })}
        />
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------- downloads

function DownloadRow({
  d,
  inst,
  onReview,
}: {
  d: PlannedDownload;
  inst: CleanerInstance;
  onReview: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const [blocklist, setBlocklist] = useState(true);
  const [searchAgain, setSearchAgain] = useState(true);
  const remove = useCleanerAction<{ key: string; blocklist: boolean; search: boolean; confirm: true }>(
    inst.instanceId,
    '/downloads/remove',
  );
  const ignore = useCleanerAction<{ key: string; ignored: boolean }>(inst.instanceId, '/downloads/ignore');
  const reviewable = d.downloadId && IMPORT_RULES.includes(d.rule);
  // Why the app holds the import back, in its own words or as a plain hint.
  const appMessage = IMPORT_RULES.includes(d.rule)
    ? d.importHint === 'idOnly'
      ? t('ui.cleaner.idOnlyShort', { app: inst.adapterName })
      : d.messages?.[0]
        ? t('ui.cleaner.appMessage', { app: inst.adapterName, message: d.messages[0] })
        : null
    : null;
  const live = isLive(inst, d);
  const when = live ? (d.waitUntil ?? d.nextStrikeAt) : null;
  const menuRef = useRef<HTMLDivElement>(null);

  const release = parseRelease(d.title);
  const tone = RULE_TONE[d.rule] ?? 'neutral';
  const healthy = d.rule === 'healthy';
  const toggleIgnore = () => {
    const ignored = d.rule !== 'ignored';
    ignore.mutate(
      { key: d.key, ignored },
      {
        onSuccess: () =>
          toast({
            text: t(ignored ? 'ui.cleaner.ignoredToast' : 'ui.cleaner.unignoredToast', {
              title: release.title,
            }),
            // Undo puts the row back and the focus on its menu.
            undo: ignored
              ? () => ignore.mutate({ key: d.key, ignored: false }, { onSuccess: () => focusRowMenu(d.key) })
              : undefined,
          }),
      },
    );
  };
  // One line says what is wrong and what happens next; a fine download only says what it is doing.
  // While the cleaner is off, a strike rule shows only its badge: nothing is counted.
  // A warning from the client is said in its own words, and that it brings no strike yet.
  const status = healthy
    ? [
        d.state === 'warning'
          ? d.messages?.[0]
            ? t('ui.cleaner.fineWarningSays', { message: d.messages[0].replace(/\.$/, '') })
            : t('ui.cleaner.fineWarning')
          : t(`ui.queue.state.${d.state}`, { defaultValue: '' }),
      ]
    : [
        STRIKE_RULES.includes(d.rule) && !live ? null : tm(t, d.reason),
        // At the last strike preview only removes nothing: the row says so.
        STRIKE_RULES.includes(d.rule) && live && d.strikes > 0 && d.action.type !== 'remove'
          ? t(inst.config.dryRun ? 'ui.cleaner.removedAtPreview' : 'ui.cleaner.removedAt', {
              max: d.maxStrikes,
            })
          : null,
        d.action.type === 'remove'
          ? null
          : when
            ? d.waitUntil
              ? t('ui.cleaner.waitsUntil', { when: formatRelative(d.waitUntil, i18n.language) })
              : t('ui.cleaner.nextStrike', { when: formatRelative(when, i18n.language) })
            : null,
      ];

  return (
    <motion.li
      layout
      transition={spring}
      data-row={d.key}
      // On a phone a row with a button puts it under the text, so the title keeps its width.
      className={`flex gap-3 py-3.5 ${reviewable ? 'flex-col sm:flex-row sm:items-center' : 'items-center'}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="sr-only">{d.title}</span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" aria-hidden>
          {/* "Title · Year" or "Title · S01E03", the one title format of the app. */}
          <span className="min-w-0 truncate font-medium" title={d.title}>
            {[release.title, release.episode ?? release.year].filter(Boolean).join(' · ')}
          </span>
          {release.tags.length ? (
            <span className="text-xs whitespace-nowrap text-muted">{release.tags.slice(0, 2).join(' ')}</span>
          ) : null}
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {/* The rule as a dot and a word, like every state in a list. */}
          {!healthy ? <StateLabel tone={tone}>{t(`cleaner.rule.${d.rule}`)}</StateLabel> : null}
          {d.action.type === 'remove' && live ? (
            <span className="font-medium text-text">
              {t(inst.config.dryRun ? 'ui.cleaner.wouldRemove' : 'ui.cleaner.nextRemoves')}
            </span>
          ) : null}
          <span>{status.filter(Boolean).join(' · ')}</span>
          {!d.matched ? <span className="text-warning">{t('ui.queue.unmatched')}</span> : null}
        </p>
        {appMessage ? (
          <span
            className={`line-clamp-2 text-xs ${d.importHint ? 'text-warning' : 'text-muted'}`}
            title={d.messages?.join('\n')}
          >
            {appMessage}
          </span>
        ) : null}
        {ignore.isError ? (
          <InlineError {...loadError(t, 'ui.cleaner.err.ignore', ignore.error)} onRetry={toggleIgnore} />
        ) : null}
      </div>
      <div
        ref={menuRef}
        className={`flex shrink-0 items-center gap-2 ${reviewable ? 'justify-end sm:justify-start' : ''}`}
      >
        {reviewable ? (
          <Button
            variant={d.rule === 'importReady' ? 'primary' : 'secondary'}
            onClick={() => onReview(d.key)}
          >
            {t('issues.action.reviewImport')}
          </Button>
        ) : null}
        <ActionMenu
          label={t('ui.cleaner.actionsFor', { title: release.title })}
          actions={[
            {
              label: d.rule === 'ignored' ? t('ui.cleaner.unignore') : t('ui.cleaner.ignore'),
              disabled: ignore.isPending,
              onSelect: toggleIgnore,
            },
            {
              label: t('ui.cleaner.removeNow'),
              danger: true,
              // Each time the safe choices again, not the last row's.
              onSelect: () => {
                setBlocklist(true);
                setSearchAgain(true);
                remove.reset();
                setRemoving(true);
              },
            },
          ]}
        />
      </div>
      <Dialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('ui.cleaner.removeTitle')}
        description={[release.title, release.episode ?? release.year].filter(Boolean).join(' · ')}
      >
        <div className="flex flex-col gap-4">
          <code className="text-xs break-all text-muted">{d.title}</code>
          <Toggle
            wide
            label={t('ui.cleaner.blocklist')}
            help={t('ui.cleaner.blocklistHelp')}
            checked={blocklist}
            onChange={setBlocklist}
          />
          <Toggle
            wide
            label={t('ui.cleaner.searchAgain')}
            help={t('ui.cleaner.searchAgainHelp')}
            checked={searchAgain && d.matched}
            disabled={!d.matched}
            onChange={setSearchAgain}
          />
          <p className="text-xs text-muted">{t('ui.cleaner.removeNote')}</p>
          {/* Remove is the retry: a failure keeps its reason here, with no second button. */}
          {remove.isError ? <InlineError {...loadError(t, 'ui.cleaner.err.remove', remove.error)} /> : null}
          <DialogFooter className="sm:justify-end">
            {/* A removal starts on Cancel, so Enter or Space never removes or flips a switch unseen. */}
            <Button variant="ghost" data-autofocus onClick={() => setRemoving(false)}>
              {t('ui.common.cancel')}
            </Button>
            <Button
              variant="danger"
              busy={remove.isPending}
              onClick={() =>
                remove.mutate(
                  { key: d.key, blocklist, search: searchAgain && d.matched, confirm: true },
                  {
                    onSuccess: () => {
                      // The row goes away: the focus moves to the next row's menu, not the page.
                      const next =
                        menuRef.current?.closest('li')?.nextElementSibling ??
                        menuRef.current?.closest('li')?.previousElementSibling;
                      setRemoving(false);
                      toast({ text: t('ui.cleaner.removedToast', { title: release.title }) });
                      const key = next?.getAttribute('data-row');
                      if (key) focusRowMenu(key);
                    },
                  },
                )
              }
            >
              {t('ui.cleaner.removeConfirm')}
            </Button>
          </DialogFooter>
        </div>
      </Dialog>
    </motion.li>
  );
}

/** Puts the focus on the "…" menu of a row once it is drawn. */
function focusRowMenu(key: string) {
  // After a dialog or toast has handed its focus back.
  let tries = 0;
  const step = () => {
    const el = document.querySelector<HTMLElement>(
      `li[data-row="${CSS.escape(key)}"] [aria-haspopup="menu"]`,
    );
    if (el) el.focus();
    else if (tries++ < 20) requestAnimationFrame(step);
  };
  setTimeout(step, 250);
}

function Downloads({
  inst,
  review,
  onReview,
}: {
  inst: CleanerInstance;
  review?: string;
  onReview: (key: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const order = (d: PlannedDownload) =>
    d.action.type === 'remove' ? 0 : d.strikes > 0 ? 1 : d.rule === 'healthy' ? 3 : 2;
  const list = [...inst.downloads].sort((a, b) => order(a) - order(b) || b.strikes - a.strikes);
  const reviewing = inst.downloads.find((d) => d.key === review);
  return (
    <Card>
      {list.length === 0 ? (
        // Before the first check the headline already says so; the list only says what comes.
        inst.lastRunAt ? (
          <EmptyState title={t('ui.cleaner.emptyTitle')} body={t('ui.cleaner.emptyBody')} />
        ) : (
          <EmptyState title={t('ui.cleaner.emptyNotYet')} />
        )
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {list.map((d) => (
            <DownloadRow key={d.key} d={d} inst={inst} onReview={onReview} />
          ))}
        </ul>
      )}
      {reviewing ? <ReviewImport inst={inst} d={reviewing} onClose={() => onReview(undefined)} /> : null}
    </Card>
  );
}

function ReviewImport({
  inst,
  d,
  onClose,
}: {
  inst: CleanerInstance;
  d: PlannedDownload;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const preview = useQuery({
    queryKey: ['cleaner-import-preview', inst.instanceId, d.key],
    queryFn: () =>
      api<{ files: PreviewFile[] }>(`/api/cleaner/${enc(inst.instanceId)}/downloads/import-preview`, {
        method: 'POST',
        body: { key: d.key },
      }),
  });
  const previewFailed = useLoadError(preview);
  const importable = (preview.data?.files ?? []).filter((f) => f.target && f.rejections.length === 0);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const selected = chosen ?? new Set(importable.map((f) => f.path));
  const run = useCleanerAction<{ key: string; paths: string[]; confirm: true }>(
    inst.instanceId,
    '/downloads/import',
  );
  const toggle = (path: string) => {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setChosen(next);
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('ui.cleaner.reviewTitle')}
      description={releaseName(d.title)}
      wide
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">{t('ui.cleaner.reviewIntro')}</p>
        {d.importHint === 'idOnly' ? (
          <div className="flex items-start gap-3 rounded-lg bg-warning-bg p-3 text-sm">
            <WarningMark />
            <span className="flex flex-col gap-1">
              <span className="font-semibold text-warning">{t('ui.cleaner.idOnlyTitle')}</span>
              <span>{t('ui.cleaner.idOnlyBody', { app: inst.adapterName })}</span>
            </span>
          </div>
        ) : null}
        {d.messages?.length ? (
          <div className="flex flex-col gap-1 rounded-lg bg-surface-2 px-3 py-2 text-xs">
            <span className="font-semibold text-muted">
              {t('ui.cleaner.appSays', { app: inst.adapterName })}
            </span>
            {d.messages.map((m) => (
              <span key={m} className="break-words">
                {m}
              </span>
            ))}
          </div>
        ) : null}
        {preview.isPending && !previewFailed.error ? <Skeleton className="h-24 rounded-lg" /> : null}
        {previewFailed.error ? (
          <InlineError
            {...loadError(t, 'ui.cleaner.err.preview', previewFailed.error)}
            onRetry={() => void preview.refetch()}
            busy={previewFailed.retrying}
          />
        ) : null}
        {run.isSuccess ? (
          <div role="status" className="rounded-lg bg-ok-bg px-3 py-2 text-sm text-ok">
            {t('ui.cleaner.importStarted')}
          </div>
        ) : null}
        <ul className="flex flex-col gap-2">
          {(preview.data?.files ?? []).map((f) => {
            const ok = !!f.target && f.rejections.length === 0;
            return (
              <li key={f.path} className="rounded-lg border border-border p-3">
                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={!ok}
                    checked={ok && selected.has(f.path)}
                    onChange={() => toggle(f.path)}
                  />
                  <span className="flex min-w-0 flex-col gap-1 text-sm">
                    <span className="truncate font-medium" title={f.name}>
                      {f.name}
                    </span>
                    <span className="text-muted">→ {f.target ?? t('ui.cleaner.noTarget')}</span>
                    {f.rejections.map((r) => (
                      <span key={r} className="text-xs text-critical">
                        {r}
                      </span>
                    ))}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {run.isError ? <InlineError {...loadError(t, 'ui.cleaner.err.import', run.error)} /> : null}
        <div className="flex justify-end gap-2">
          <Button ref={closeButton} variant="ghost" onClick={onClose}>
            {run.isSuccess ? t('ui.common.close') : t('ui.common.cancel')}
          </Button>
          {!run.isSuccess ? (
            <Button
              variant="primary"
              disabled={selected.size === 0 || importable.length === 0}
              busy={run.isPending}
              onClick={() =>
                run.mutate(
                  { key: d.key, paths: [...selected], confirm: true },
                  // The import button goes away: the focus moves to Close, not the dialog.
                  { onSuccess: () => requestAnimationFrame(() => closeButton.current?.focus()) },
                )
              }
            >
              {t('ui.cleaner.importConfirm', {
                count: [...selected].filter((p) => importable.some((f) => f.path === p)).length,
              })}
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

/** A small warning triangle; the text beside it carries the meaning. */
function WarningMark() {
  return (
    <svg viewBox="0 0 24 24" className="mt-0.5 h-5 w-5 shrink-0 text-warning" fill="none" aria-hidden>
      <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M12 10v4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="17" r="1.2" fill="currentColor" />
    </svg>
  );
}

// --------------------------------------------------------------- history

/** A release name as people say it: "Title · Year" or "Title · S01E03", as on every page. */
function releaseName(raw: string): string {
  const r = parseRelease(raw);
  return [r.title, r.episode ?? r.year].filter(Boolean).join(' · ');
}

/** How many decisions show before "Show all", as in the other lists. */
const HISTORY_ROWS = 10;

/** A decision's state: a problem or a removal gets a colour, routine steps stay grey. */
function decisionTone(e: HistoryEntry): Tone {
  if (!e.ok) return 'critical';
  if (e.kind === 'remove' || e.kind === 'removeBlocklist') return 'warning';
  return 'neutral';
}

function History({ inst }: { inst: CleanerInstance }) {
  const { t, i18n } = useTranslation();
  const instanceId = inst.instanceId;
  const [all, setAll] = useState(false);
  const history = useQuery({
    queryKey: ['cleaner-history', instanceId],
    queryFn: () =>
      api<{ entries: HistoryEntry[] }>(`/api/cleaner/history?instance=${enc(instanceId)}&limit=100`),
  });
  const historyFailed = useLoadError(history);
  const entries = history.data?.entries ?? [];
  const shown = all ? entries : entries.slice(0, HISTORY_ROWS);
  // Preview only is said once above the list, not on every row.
  const anyNoted = entries.some((e) => e.dryRun && e.kind !== 'disarmed' && e.kind !== 'armed');
  return (
    // One card for one history: the fortnight at a glance, then each decision.
    <Card className="flex flex-col gap-4">
      <Activity inst={inst} />
      <section aria-labelledby="cleaner-latest" className="flex flex-col gap-1 border-t border-border pt-4">
        <h2 id="cleaner-latest" className="text-base font-semibold">
          {t('ui.cleaner.latest')}
        </h2>
        <p className="text-xs text-muted">
          {t('ui.cleaner.latestNote')}
          {anyNoted ? ` ${t('ui.cleaner.latestPreview')}` : ''}
        </p>
        {history.isPending && !historyFailed.error ? <Skeleton className="mt-2 h-32 rounded-lg" /> : null}
        {historyFailed.error ? (
          <InlineError
            {...loadError(t, 'ui.cleaner.err.history', historyFailed.error)}
            onRetry={() => void history.refetch()}
            busy={historyFailed.retrying}
          />
        ) : null}
        {history.isSuccess && entries.length === 0 ? (
          <EmptyState title={t('ui.cleaner.historyEmpty')} body={t('ui.cleaner.historyEmptyBody')} />
        ) : null}
        <ul className="flex flex-col divide-y divide-border">
          {shown.map((e) => {
            // With preview only a removal was only noted: it says what it would have done.
            const noted = e.dryRun && e.kind !== 'disarmed' && e.kind !== 'armed';
            const kind =
              e.kind === 'strike'
                ? t(`cleaner.rule.${e.rule}`, { defaultValue: e.rule })
                : noted && t(`ui.cleaner.wouldKind.${e.kind}`, { defaultValue: '' })
                  ? t(`ui.cleaner.wouldKind.${e.kind}`)
                  : t(`cleaner.kind.${e.kind}`, { defaultValue: e.kind });
            const would = e.reason.key.replace('cleaner.reason.', 'cleaner.reasonWould.');
            const reason = noted && i18n.exists(would) ? tm(t, { ...e.reason, key: would }) : tm(t, e.reason);
            return (
              // The state in a column of its own, so every title starts at one edge.
              <li
                key={e.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[12.5rem_minmax(0,1fr)_auto] sm:items-baseline"
              >
                <span className="col-span-2 sm:col-span-1">
                  <StateLabel tone={decisionTone(e)} className="whitespace-normal">
                    {kind}
                  </StateLabel>
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-sm font-medium" title={e.title}>
                    {e.title === '-' ? '' : releaseName(e.title)}
                  </span>
                  <span className="text-xs text-muted">
                    {[
                      e.rule === '-' || e.rule === 'manual' || e.kind === 'strike'
                        ? null
                        : t(`cleaner.rule.${e.rule}`, { defaultValue: e.rule }),
                      reason,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    {!e.ok ? <span className="text-critical"> · {t('ui.cleaner.failed')}</span> : null}
                  </span>
                </span>
                <time
                  className="text-xs text-muted sm:text-right"
                  dateTime={e.at}
                  title={new Date(e.at).toLocaleString(i18n.language)}
                >
                  {formatRelative(e.at, i18n.language)}
                </time>
              </li>
            );
          })}
        </ul>
        {/* One button that stays: it shows all and then fewer again, so the focus never drops. */}
        {entries.length > HISTORY_ROWS ? (
          <div className="border-t border-border pt-2">
            <Button variant="ghost" className="-ml-3.5" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t('ui.hunting.showFewer') : t('ui.hunting.showAll', { count: entries.length })}
            </Button>
          </div>
        ) : null}
      </section>
    </Card>
  );
}

function Activity({ inst }: { inst: CleanerInstance }) {
  const { t, i18n } = useTranslation();
  const instanceId = inst.instanceId;
  const activity = useQuery({
    queryKey: ['cleaner-activity', instanceId],
    queryFn: () =>
      api<{
        days: Array<{
          day: string;
          strikes: number;
          removed: number;
          wouldRemove?: number;
          imported: number;
        }>;
      }>(`/api/cleaner/activity?instance=${enc(instanceId)}&days=14&tz=${-new Date().getTimezoneOffset()}`),
  });
  const activityFailed = useLoadError(activity);
  const dayLabel = (day: string) =>
    new Date(`${day}T12:00:00`).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
  const days = activity.data?.days ?? [];
  const total = (k: 'removed' | 'wouldRemove') => days.reduce((n, d) => n + (d[k] ?? 0), 0);
  // Strikes are only counted, not a problem: no status colour. A removal that
  // happened is red; one preview only noted is its own series, never "Removed".
  const series = (
    [
      { key: 'strikes', tone: 'neutral' },
      { key: 'wouldRemove', tone: 'warning', shown: inst.config.dryRun || total('wouldRemove') > 0 },
      { key: 'removed', tone: 'critical', shown: !inst.config.dryRun || total('removed') > 0 },
      { key: 'imported', tone: 'accent' },
    ] as const
  ).filter((x) => !('shown' in x) || x.shown);
  return (
    <section aria-labelledby="cleaner-activity" className="flex flex-col gap-3">
      <h2 id="cleaner-activity" className="text-base font-semibold">
        {t('ui.cleaner.activity')}
      </h2>
      {activity.isPending && !activityFailed.error ? <Skeleton className="h-40 rounded-lg" /> : null}
      {activityFailed.error ? (
        <InlineError
          {...loadError(t, 'ui.cleaner.err.activity', activityFailed.error)}
          onRetry={() => void activity.refetch()}
          busy={activityFailed.retrying}
        />
      ) : null}
      {activity.isSuccess ? (
        <Columns
          height={150}
          legend
          label={t('ui.cleaner.activityLabel')}
          emptyLabel={t('ui.cleaner.activityNone')}
          data={days.map((d) => ({
            key: d.day,
            label: dayLabel(d.day),
            parts: series.map((s) => ({
              tone: s.tone,
              value: d[s.key] ?? 0,
              label: t(`ui.cleaner.series.${s.key}`),
            })),
          }))}
        />
      ) : null}
    </section>
  );
}

// -------------------------------------------------------------- attempts

function Attempts({ inst }: { inst: CleanerInstance }) {
  const { t, i18n } = useTranslation();
  const retry = useCleanerAction<{ titleKey: string }>(inst.instanceId, '/attempts/retry');
  const reset = useCleanerAction<{ titleKey: string }>(inst.instanceId, '/attempts/reset');
  const [outcome, setOutcome] = useState<string | null>(null);
  const searchAgain = (titleKey: string, title: string) => {
    setOutcome(null);
    retry.mutate(
      { titleKey },
      {
        onSuccess: (res) =>
          setOutcome(t(`ui.cleaner.retryOutcome.${(res as { outcome: string }).outcome}`, { title })),
      },
    );
  };
  return (
    <section
      id="cleaner-attempts"
      aria-labelledby="cleaner-attempts-title"
      className="flex scroll-mt-6 flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id="cleaner-attempts-title" className="text-base font-semibold">
          {t('ui.cleaner.attemptsTitle', { count: inst.exhausted.length })}
        </h2>
        <p className="text-sm text-muted">{t('ui.cleaner.noReleasesIntro')}</p>
      </div>
      <Card className="flex flex-col gap-3">
        {retry.isError ? <InlineError {...loadError(t, 'ui.cleaner.err.retry', retry.error)} /> : null}
        {outcome && !retry.isPending ? (
          <p role="status" className="text-sm">
            {outcome}
          </p>
        ) : null}
        <ul className="flex flex-col divide-y divide-border">
          {inst.exhausted.map((a) => {
            const busy = retry.isPending && retry.variables?.titleKey === a.titleKey;
            return (
              <li key={a.titleKey} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                  <span className="truncate text-sm font-medium" title={a.title}>
                    {a.title}
                  </span>
                  <span className="text-xs text-muted">
                    {t('ui.cleaner.noReleasesRow', {
                      count: a.attempts,
                      rejected: a.rejected ?? 0,
                      when: formatRelative(a.noReleasesAt ?? a.lastAttemptAt ?? '', i18n.language),
                    })}
                  </span>
                </div>
                <div className="ms-auto flex items-center gap-2">
                  <Button busy={busy} disabled={!a.target} onClick={() => searchAgain(a.titleKey, a.title)}>
                    {t('ui.cleaner.searchAgain')}
                  </Button>
                  <ActionMenu
                    label={t('ui.common.moreActions')}
                    actions={[
                      {
                        label: t('ui.cleaner.resetAttempts'),
                        disabled: reset.isPending,
                        onSelect: () => reset.mutate({ titleKey: a.titleKey }),
                      },
                    ]}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    </section>
  );
}

// --------------------------------------------------------------- orphans

function Orphans({ orphans, client }: { orphans: Orphan[]; client?: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState<Orphan | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const del = useMutation({
    mutationFn: (o: Orphan) =>
      api('/api/cleaner/orphans/delete', {
        method: 'POST',
        body: { clientId: o.clientId, jobId: o.id, deleteFiles, confirm: true },
      }),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ['cleaner'] });
    },
  });
  const list = orphans.filter((o) => !client || o.clientId === client);
  return (
    <section
      id="cleaner-orphans"
      aria-labelledby="cleaner-orphans-title"
      className="flex scroll-mt-6 flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id="cleaner-orphans-title" className="text-base font-semibold">
          {t('ui.cleaner.orphansTitle', { count: list.length })}
        </h2>
        <p className="text-sm text-muted">{t('ui.cleaner.orphansIntro')}</p>
      </div>
      <Card className="flex flex-col gap-3">
        {list.length === 0 ? <EmptyState title={t('ui.cleaner.orphansEmpty')} /> : null}
        <ul className="flex flex-col divide-y divide-border">
          {list.map((o) => (
            <li key={`${o.clientId}:${o.id}`} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="min-w-0 flex-1 truncate text-sm font-medium" title={o.name}>
                {o.name}
              </span>
              <span className="text-xs text-muted">{o.clientName}</span>
              <Button
                variant="ghost"
                onClick={() => setDeleting(o)}
                aria-label={t('ui.cleaner.deleteOrphanFor', { name: o.name })}
              >
                {t('ui.cleaner.deleteOrphan')}
              </Button>
            </li>
          ))}
        </ul>
        <Dialog
          open={!!deleting}
          onOpenChange={(o) => !o && setDeleting(null)}
          title={t('ui.cleaner.deleteOrphanTitle')}
          description={deleting?.name}
        >
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted">
              {t('ui.cleaner.deleteOrphanBody', { client: deleting?.clientName })}
            </p>
            <Toggle
              wide
              label={t('ui.cleaner.deleteFiles')}
              checked={deleteFiles}
              onChange={setDeleteFiles}
            />
            {del.isError ? <InlineError {...loadError(t, 'ui.cleaner.err.delete', del.error)} /> : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleting(null)}>
                {t('ui.common.cancel')}
              </Button>
              <Button variant="danger" busy={del.isPending} onClick={() => deleting && del.mutate(deleting)}>
                {t('ui.cleaner.deleteOrphanConfirm')}
              </Button>
            </div>
          </div>
        </Dialog>
      </Card>
    </section>
  );
}

// -------------------------------------------------------------- settings

function listText(v: string[]): string {
  return v.join(', ');
}

interface Draft {
  form: CleanerConfig;
  tags: string;
  whitelist: string;
}

function Settings({ inst }: { inst: CleanerInstance }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  // Unsaved edits live here; leaving the view or the connection with them asks first.
  const [draft, setDraft] = useState<Draft>(() => ({
    form: inst.config,
    tags: listText(inst.config.protectedTags),
    whitelist: listText(inst.config.whitelist),
  }));
  const { form, tags, whitelist } = draft;
  const edit = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const set = <K extends keyof CleanerConfig>(k: K, v: CleanerConfig[K]) =>
    edit({ form: { ...form, [k]: v } });
  const setTags = (v: string) => edit({ tags: v });
  const setWhitelist = (v: string) => edit({ whitelist: v });
  const saved: Draft = {
    form: inst.config,
    tags: listText(inst.config.protectedTags),
    whitelist: listText(inst.config.whitelist),
  };
  // Changed back to what is saved counts as unchanged.
  const dirty =
    tags !== saved.tags ||
    whitelist !== saved.whitelist ||
    (Object.keys(form) as Array<keyof CleanerConfig>).some(
      (k) => k !== 'enabled' && k !== 'dryRun' && JSON.stringify(form[k]) !== JSON.stringify(inst.config[k]),
    );
  const scope = useRef<HTMLFormElement>(null);
  const settle = useSettle(scope);
  const discard = () => {
    setDraft(saved);
    save.reset();
    toast(null);
    settle();
  };
  // A field outside its range is marked red and holds the save back, in words, not a browser bubble.
  const bad = (v: number, max?: number) => !Number.isFinite(v) || v < 1 || (max !== undefined && v > max);
  const invalid = {
    maxStrikes: bad(form.maxStrikes, 50),
    strikeIntervalMinutes: bad(form.strikeIntervalMinutes),
    checkIntervalMinutes: bad(form.checkIntervalMinutes),
    tbaMaxWaitHours: inst.adapter === 'sonarr' && bad(form.tbaMaxWaitHours),
    importClickMaxHours: bad(form.importClickMaxHours),
    stalledAfterHours: bad(form.stalledAfterHours),
    slowMinBytesPerSecond: bad(form.slowMinBytesPerSecond),
    maxRemovalsPerRun: bad(form.maxRemovalsPerRun),
  };
  const anyInvalid = Object.values(invalid).some(Boolean);
  const days = (hours: number) =>
    hours >= 24 ? t('ui.cleaner.s.inDays', { count: Math.round((hours / 24) * 10) / 10 }) : undefined;
  const save = useMutation({
    mutationFn: async () => {
      // The mode (on, preview only, removing) is set above the views, not here.
      const { dryRun: _dryRun, enabled: _enabled, ...rest } = form;
      const split = (s: string) =>
        s
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
      const body = { ...rest, protectedTags: split(tags), whitelist: split(whitelist) };
      await api(`/api/cleaner/${enc(inst.instanceId)}/settings`, { method: 'PUT', body });
      return body;
    },
    onMutate: () => toast(null),
    onSuccess: (body) => {
      // The saved values count as saved right away, so the bar closes now and not at the next refetch.
      qc.setQueryData<{ instances: CleanerInstance[]; orphans: Orphan[] }>(['cleaner'], (old) =>
        old
          ? {
              ...old,
              instances: old.instances.map((i) =>
                i.instanceId === inst.instanceId ? { ...i, config: { ...i.config, ...body } } : i,
              ),
            }
          : old,
      );
      setDraft({
        form: { ...inst.config, ...body },
        tags: listText(body.protectedTags),
        whitelist: listText(body.whitelist),
      });
      toast({ text: t('ui.cleaner.savedToast', { name: inst.instanceName }) });
      void qc.invalidateQueries({ queryKey: ['cleaner'] });
      settle();
    },
  });
  const h = t('ui.units.hours');
  const m = t('ui.units.minutes');

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <form
          ref={scope}
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (anyInvalid) showInvalid(scope.current);
            else if (dirty) save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField
              label={t('ui.cleaner.s.maxStrikes')}
              help={t('ui.cleaner.s.maxStrikesHelp')}
              min={1}
              max={50}
              unit={t('ui.cleaner.s.strikes')}
              value={form.maxStrikes}
              invalid={invalid.maxStrikes}
              onChange={(v) => set('maxStrikes', v)}
            />
            <NumberField
              label={t('ui.cleaner.s.strikeInterval')}
              help={t('ui.cleaner.s.strikeIntervalHelp')}
              min={1}
              unit={m}
              value={form.strikeIntervalMinutes}
              invalid={invalid.strikeIntervalMinutes}
              onChange={(v) => set('strikeIntervalMinutes', v)}
            />
          </div>
          <Toggle
            wide
            label={t('ui.cleaner.s.waitForImportClick')}
            help={t('ui.cleaner.s.waitForImportClickHelp')}
            checked={form.waitForImportClick}
            onChange={(v) => set('waitForImportClick', v)}
          />
          <Toggle
            wide
            label={t('ui.cleaner.s.failed')}
            help={t('ui.cleaner.s.failedHelp')}
            checked={form.failedEnabled}
            onChange={(v) => set('failedEnabled', v)}
          />
          <Toggle
            wide
            label={t('ui.cleaner.s.slow')}
            help={t('ui.cleaner.s.slowHelp')}
            checked={form.slowEnabled}
            onChange={(v) => set('slowEnabled', v)}
          />

          <Disclosure title={t('ui.common.advanced')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField
                label={t('ui.cleaner.s.checkInterval')}
                min={1}
                unit={m}
                value={form.checkIntervalMinutes}
                invalid={invalid.checkIntervalMinutes}
                onChange={(v) => set('checkIntervalMinutes', v)}
              />
              {/* Only series have episode titles that come later. */}
              {inst.adapter === 'sonarr' ? (
                <NumberField
                  label={t('ui.cleaner.s.tbaMaxWait')}
                  help={days(form.tbaMaxWaitHours)}
                  min={1}
                  unit={h}
                  value={form.tbaMaxWaitHours}
                  invalid={invalid.tbaMaxWaitHours}
                  onChange={(v) => set('tbaMaxWaitHours', v)}
                />
              ) : null}
              <NumberField
                label={t('ui.cleaner.s.importClickMax')}
                help={days(form.importClickMaxHours)}
                min={1}
                unit={h}
                value={form.importClickMaxHours}
                invalid={invalid.importClickMaxHours}
                onChange={(v) => set('importClickMaxHours', v)}
              />
              <NumberField
                label={t('ui.cleaner.s.stalledAfter')}
                help={days(form.stalledAfterHours)}
                min={1}
                unit={h}
                value={form.stalledAfterHours}
                invalid={invalid.stalledAfterHours}
                onChange={(v) => set('stalledAfterHours', v)}
              />
              <NumberField
                label={t('ui.cleaner.s.slowMin')}
                min={1}
                unit="KB/s"
                value={Math.round(form.slowMinBytesPerSecond / 1024)}
                invalid={invalid.slowMinBytesPerSecond}
                onChange={(v) => set('slowMinBytesPerSecond', v * 1024)}
              />
              <NumberField
                label={t('ui.cleaner.s.maxRemovals')}
                help={t('ui.cleaner.s.maxRemovalsHelp')}
                min={1}
                value={form.maxRemovalsPerRun}
                invalid={invalid.maxRemovalsPerRun}
                onChange={(v) => set('maxRemovalsPerRun', v)}
              />
            </div>
            <TextField
              label={t('ui.cleaner.s.protectedTags')}
              help={t('ui.cleaner.s.protectedTagsHelp')}
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
            <TextField
              label={t('ui.cleaner.s.whitelist')}
              help={t('ui.cleaner.s.whitelistHelp')}
              value={whitelist}
              onChange={(e) => setWhitelist(e.target.value)}
            />
          </Disclosure>
          {/* Enter in a field saves, like the bar's Save. */}
          <button type="submit" className="sr-only" aria-hidden tabIndex={-1} />
        </form>
      </Card>
      <SaveBar
        open={dirty}
        label={t('ui.cleaner.unsaved')}
        blocked={anyInvalid ? t('ui.cleaner.s.invalid') : undefined}
        busy={save.isPending}
        scope={scope}
        onSave={() => save.mutate()}
        onDiscard={discard}
        // Save is the retry: a failed save shows its reason, and no second button.
        error={save.isError ? loadError(t, 'ui.cleaner.err.save', save.error) : undefined}
      />
      <LeaveGuard
        when={dirty}
        scope={scope}
        stays={(next) =>
          next.pathname === '/cleaner' &&
          next.search.tab === 'settings' &&
          (next.search.instance ?? inst.instanceId) === inst.instanceId
        }
      />
    </div>
  );
}
