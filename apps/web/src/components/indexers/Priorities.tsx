// The priority watchdog: once a day it turns indexer scores into priorities
// in Prowlarr (lower numbers are searched first) and, where Prowlarr does not
// pass them on, in the apps. One card says what it does and runs it, one
// table shows what the next run changes, and one list says where each app's
// priorities are set.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../Dialog';
import { useToast } from '../Toast';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { errorText, loadError } from '../../lib/errors';
import { formatRelative } from '../../lib/format';
import {
  PRIORITY_MAX,
  PRIORITY_MIN,
  type PriorityItem,
  type WatchdogConfig,
  type WatchdogLogEntry,
  type InsightsReport,
  type WatchdogView,
} from '../../lib/insights';
import { SectionRule } from '../dash';
import { IssueIcon } from '../IssueIcon';
import { ServiceLogo } from '../ServiceLogo';
import {
  Badge,
  Button,
  Card,
  Choice,
  Disclosure,
  InlineError,
  NumberField,
  Skeleton,
  StableLabel,
  Toggle,
} from '../ui';
import { findingsByIndexer, isFew, isOff, scoreClass } from './data';
import { CellLegend, SourceMatrix } from './SourceMatrix';

const KEY = ['indexerInsights', 'priorities'] as const;
const URL = '/api/indexer-insights/priorities';

/** Entries the watchdog writes itself, as opposed to ones it only explains. */
const WRITTEN = new Set(['change', 'same', 'close']);

/** The rows a run writes: Prowlarr, and the apps only while "Also set them in apps" is on. */
export const planItems = (v: WatchdogView) =>
  v.items.filter((i) => WRITTEN.has(i.reason) && (i.target === 'prowlarr' || v.config.includeApps));

const moves = (i: PriorityItem) =>
  i.reason === 'change' && (i.current ?? i.planned ?? PRIORITY_MAX) !== (i.planned ?? i.current);

/** How many priorities the next run changes. */
export const planChanges = (v: WatchdogView) => planItems(v).filter((i) => i.reason === 'change').length;

type Mode = 'off' | 'preview' | 'apply';
type T = (k: string, o?: Record<string, unknown>) => string;

const list = (items: string[], lang: string) =>
  new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(items);

/** Where a run writes, one count per place: "4 in Prowlarr, 2 in Radarr and 2 in Sonarr 4K". */
function whereText(v: WatchdogView, t: T, lang: string) {
  const changes = planItems(v).filter((i) => i.reason === 'change');
  const places = new Map<string, number>();
  // Prowlarr first, then the apps by name.
  const sorted = [...changes].sort(
    (a, b) =>
      (a.target === b.target ? 0 : a.target === 'prowlarr' ? -1 : 1) ||
      a.instanceName.localeCompare(b.instanceName),
  );
  for (const i of sorted) {
    const name = i.instanceName || 'Prowlarr';
    places.set(name, (places.get(name) ?? 0) + 1);
  }
  // One place: its name alone, so the count is not said twice.
  if (places.size === 1) return t('insights.priorities.whereOnly', { name: [...places.keys()][0] });
  return list(
    [...places].map(([name, count]) => t('insights.priorities.whereIn', { count, name })),
    lang,
  );
}

export function usePriorities() {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const view = useQuery({ queryKey: KEY, queryFn: () => api<WatchdogView>(URL) });
  const [reverts, setReverts] = useState(0);
  const save = useMutation({
    mutationFn: (patch: Partial<WatchdogConfig>) => api<WatchdogView>(URL, { method: 'PUT', body: patch }),
    // An older "Saved" must not stand next to a new failure.
    onMutate: () => toast(null),
    onSuccess: (fresh, patch) => {
      client.setQueryData(KEY, fresh);
      // A switch or the mode control shows its new state itself; the range fields do not.
      if ('best' in patch) toast({ text: t('insights.priorities.saved') });
    },
    // The controls go back to what holds; the failure stays next to the control that failed.
    onError: () => setReverts((n) => n + 1),
  });
  const run = useMutation({
    mutationFn: () => api<{ view: WatchdogView }>(`${URL}/run`, { method: 'POST' }),
    onMutate: () => toast(null),
    onSuccess: (res) => {
      client.setQueryData(KEY, res.view);
      void client.invalidateQueries({ queryKey: ['indexerInsights'], exact: false });
      const r = res.view.lastRun;
      toast({
        text: r
          ? t(`insights.priorities.ran.${r.mode}`, { count: r.changed })
          : t('insights.priorities.ran.preview', { count: 0 }),
        tone: r && r.failed > 0 ? 'critical' : 'neutral',
      });
    },
  });
  return { view, save, run, reverts };
}

export function Priorities({
  state,
  report,
  onOpen,
}: {
  state: ReturnType<typeof usePriorities>;
  report: InsightsReport | undefined;
  onOpen: (key: string) => void;
}) {
  const { t } = useTranslation();
  const { view, save } = state;
  if (view.isPending) return <PrioritiesSkeleton />;
  if (view.isError)
    return (
      <InlineError
        {...loadError(t, 'insights.errors.priorities', view.error)}
        onRetry={() => void view.refetch()}
      />
    );
  const v = view.data;
  if (!v.available)
    return (
      <Card>
        <p className="text-sm text-muted">{t('insights.priorities.unavailable')}</p>
      </Card>
    );
  const saving = save.isPending;
  const onSave = (patch: Partial<WatchdogConfig>, done?: () => void) =>
    save.mutate(patch, { onSettled: () => done?.() });
  const failedOf = (key: keyof WatchdogConfig) =>
    save.isError && !!save.variables && key in save.variables ? errorText(t, save.error).message : null;
  return (
    <div className="flex flex-col gap-6">
      <ModeCard view={v} state={state} onSave={onSave} failed={failedOf('enabled') ?? failedOf('mode')} />
      <section className="flex flex-col gap-3">
        <SectionRule>
          {v.config.enabled ? t('insights.priorities.plan') : t('insights.priorities.planOff')}
        </SectionRule>
        <Plan view={v} report={report} onOpen={onOpen} />
      </section>
      <section className="flex flex-col gap-3">
        <SectionRule>{t('insights.priorities.apps.title')}</SectionRule>
        <InApps view={v} report={report} saving={saving} failed={failedOf('includeApps')} onSave={onSave} />
      </section>
      {/* The details, folded away in one group. */}
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border [&>details]:rounded-none [&>details]:border-0">
        {report && report.apps.some((a) => a.mode !== 'unknown') ? (
          <Disclosure title={t('insights.matrix.open')}>
            <div className="flex flex-col gap-4">
              <CellLegend
                orphans={report.insights.some((i) => i.kind === 'orphan')}
                down={report.trackers.some((r) => r.present && r.failing)}
              />
              <SourceMatrix report={report} onSelect={onOpen} />
            </div>
          </Disclosure>
        ) : null}
        <Disclosure title={t('insights.priorities.log.title')}>
          <ChangeLog log={v.log} />
        </Disclosure>
        <Disclosure title={t('insights.priorities.tuning.title')}>
          <Tuning config={v.config} saving={saving} failed={failedOf('best')} onSave={onSave} />
        </Disclosure>
      </div>
    </div>
  );
}

function PrioritiesSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <Card className="flex flex-col gap-4">
        <Skeleton className="h-10 w-80 max-w-full rounded-lg" />
        <Skeleton className="h-5 w-2/3 rounded-md" />
      </Card>
      <Card className="flex flex-col gap-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-8 rounded-md" />
        ))}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------- mode

function headline(v: WatchdogView, t: T, lang: string) {
  const changes = planChanges(v);
  if (!v.config.enabled)
    return changes === 0
      ? t('insights.priorities.state.offSettled')
      : t('insights.priorities.state.off', { count: changes });
  if (changes === 0) return t('insights.priorities.state.settled');
  const when = formatRelative(v.nextRunAt, lang);
  return v.config.mode === 'apply'
    ? t('insights.priorities.state.apply', { count: changes, when })
    : t('insights.priorities.state.preview', { count: changes, when });
}

function ModeCard({
  view: v,
  state,
  onSave,
  failed,
}: {
  view: WatchdogView;
  state: ReturnType<typeof usePriorities>;
  onSave: (p: Partial<WatchdogConfig>, done?: () => void) => void;
  /** Why the last change of the mode failed; it stays until the next try. */
  failed: string | null;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { run, reverts } = state;
  const saving = state.save.isPending;
  const mode: Mode = v.config.enabled ? v.config.mode : 'off';
  // Writing priorities changes Prowlarr and the apps, so it asks first.
  const [arming, setArming] = useState(false);
  const [confirmRun, setConfirmRun] = useState(false);
  // A save that did not hold redraws the control; the focus stays on it
  // instead of falling back to the top of the page.
  const box = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const id = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      box.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [reverts]);
  const changes = planChanges(v);
  const where = whereText(v, t, lang);
  // A run that worked after a failure took its Try again away: the focus
  // goes to the Run button instead of the page.
  const runButton = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLParagraphElement>(null);
  const runs = run.submittedAt;
  useEffect(() => {
    if (!runs) return;
    const id = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a !== document.getElementById('main')) return;
      // A run that wrote everything leaves nothing to run: the sentence that says so takes the focus.
      const button = runButton.current;
      (button && !button.disabled ? button : headRef.current)?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [runs, run.status]);
  const applies = mode === 'apply';
  // The last run of the mode that holds now; a preview says nothing in "Set priorities".
  const last = v.lastRun && (mode === 'off' || v.lastRun.mode === mode) ? v.lastRun : null;
  return (
    <Card className="flex flex-col gap-4">
      <ConfirmDialog
        open={arming}
        onOpenChange={(open) => !saving && setArming(open)}
        title={t('insights.priorities.armTitle')}
        body={t('insights.priorities.armBody', {
          count: changes,
          where: where || t('insights.priorities.whereOnly', { name: 'Prowlarr' }),
        })}
        confirmLabel={t('insights.priorities.armConfirm')}
        busy={saving}
        // The question stays open while it saves, so the wait shows.
        onConfirm={() => onSave({ enabled: true, mode: 'apply' }, () => setArming(false))}
      />
      <ConfirmDialog
        open={confirmRun}
        onOpenChange={setConfirmRun}
        title={t('insights.priorities.runTitle')}
        body={t('insights.priorities.runBody', {
          count: changes,
          where: where || t('insights.priorities.whereOnly', { name: 'Prowlarr' }),
        })}
        confirmLabel={t('insights.priorities.runApply')}
        busy={run.isPending}
        onConfirm={() => run.mutate(undefined, { onSettled: () => setConfirmRun(false) })}
      />
      <div ref={box} className="contents">
        <Choice
          key={reverts}
          manual
          label={t('insights.priorities.mode.label')}
          value={mode}
          options={[
            ['off', t('insights.priorities.mode.off')],
            ['preview', t('insights.priorities.mode.preview')],
            ['apply', t('insights.priorities.mode.apply')],
          ]}
          onChange={(next) => {
            // Setting priorities asks first; the control moves once confirmed.
            if (next === 'apply') {
              setArming(true);
              return false;
            }
            onSave(next === 'off' ? { enabled: false } : { enabled: true, mode: next });
          }}
        />
      </div>
      {/* What holds now, where it writes, and the button that runs it once. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p ref={headRef} tabIndex={-1} className="text-sm font-medium text-balance outline-none">
            {headline(v, t, lang)}
          </p>
          <p className="text-xs text-muted">
            {[
              changes > 0 && where
                ? t(applies ? 'insights.priorities.writesTo' : 'insights.priorities.wouldWrite', { where })
                : null,
              last
                ? `${t(`insights.priorities.lastRun.${last.mode}`, {
                    when: formatRelative(last.at, lang),
                    count: last.changed,
                  })}${last.failed > 0 ? ` ${t('insights.priorities.lastRun.failed', { count: last.failed })}` : ''}`
                : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        </div>
        <Button
          ref={runButton}
          className="shrink-0 self-start"
          busy={run.isPending}
          // Nothing to write: setting priorities now would do nothing.
          disabled={applies && changes === 0}
          onClick={() => (applies ? setConfirmRun(true) : run.mutate())}
        >
          <StableLabel
            shown={
              run.isPending
                ? t(applies ? 'insights.priorities.running' : 'insights.priorities.previewing')
                : t(applies ? 'insights.priorities.runApply' : 'insights.priorities.runPreview')
            }
            labels={
              applies
                ? [t('insights.priorities.running'), t('insights.priorities.runApply')]
                : [t('insights.priorities.previewing'), t('insights.priorities.runPreview')]
            }
          />
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-critical">
          {t('insights.priorities.saveFailed')} {failed}
        </p>
      ) : null}
      {/* A failed run stays on screen until the next one works. */}
      {run.isError ? (
        <InlineError
          {...loadError(t, 'insights.priorities.runFailed', run.error)}
          // Trying again writes priorities as well, so it asks the same question first.
          onRetry={() => (applies ? setConfirmRun(true) : run.mutate())}
        />
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------- plan

/** Why an indexer is not ranked: off, gone from Prowlarr, little data, or nothing measured yet. */
type Unranked = 'off' | 'orphan' | 'few' | 'new' | 'unknown';

function Plan({
  view: v,
  report,
  onOpen,
}: {
  view: WatchdogView;
  report: InsightsReport | undefined;
  onOpen: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [all, setAll] = useState(false);
  const rowsByKey = new Map((report?.trackers ?? []).map((r) => [r.key, r]));
  const findings = report ? findingsByIndexer(report) : new Map();
  // Scores built on few parts are marked, as on Status and Compare.
  const few = new Set((report?.trackers ?? []).filter(isFew).map((r) => r.key));
  const shown = planItems(v);
  const changing = shown.filter(moves);
  const staying = shown.length - changing.length;
  // Prowlarr first, then each app; inside each, in the order they are searched.
  const items = [...(all || changing.length === 0 ? shown : changing)].sort(
    (a, b) =>
      (a.target === b.target ? 0 : a.target === 'prowlarr' ? -1 : 1) ||
      a.instanceName.localeCompare(b.instanceName) ||
      (a.planned ?? a.current ?? PRIORITY_MAX) - (b.planned ?? b.current ?? PRIORITY_MAX) ||
      (b.score ?? -1) - (a.score ?? -1) ||
      a.indexerName.localeCompare(b.indexerName),
  );
  // Every indexer that is not ranked, once, with the real reason.
  const unranked = new Map<string, { name: string; why: Unranked }>();
  for (const i of v.items) {
    if (i.reason !== 'noScore' && !(i.target === 'prowlarr' && i.reason === 'disabled')) continue;
    if (unranked.has(i.key)) continue;
    const row = rowsByKey.get(i.key);
    const why: Unranked = !report
      ? 'unknown'
      : i.reason === 'disabled' || (row && isOff(row))
        ? 'off'
        : findings.get(i.key)?.some((f: { kind: string }) => f.kind === 'orphan')
          ? 'orphan'
          : row?.metrics.score !== null && row !== undefined
            ? 'few'
            : 'new';
    unranked.set(i.key, { name: row?.name ?? i.indexerName, why });
  }
  const byWhy = (['few', 'off', 'orphan', 'new', 'unknown'] as Unranked[])
    .map((why) => ({ why, names: [...unranked.values()].filter((u) => u.why === why).map((u) => u.name) }))
    .filter((g) => g.names.length);
  if (shown.length === 0)
    return (
      <Card>
        <p className="text-sm text-muted">{t('insights.priorities.noScores')}</p>
      </Card>
    );
  const appOf = new Map(v.apps.map((a) => [a.instanceId, a]));
  // One group per place a priority is written: Prowlarr, then each app, with why it is set there.
  const groups: Array<{ id: string; name: string; why: string | null; rows: PriorityItem[] }> = [];
  for (const item of items) {
    const id = `${item.target}:${item.instanceId}`;
    const g = groups.at(-1);
    if (g?.id === id) g.rows.push(item);
    else {
      const app = item.target === 'app' ? appOf.get(item.instanceId) : undefined;
      groups.push({
        id,
        name: item.instanceName,
        why: app
          ? t(`insights.priorities.why.${app.syncLevel === 'fullSync' ? 'own' : (app.syncLevel ?? 'none')}`)
          : null,
        rows: [item],
      });
    }
  }
  const several = groups.length > 1;
  const anyFew = items.some((i) => few.has(i.key));
  const fmt = (n: number | null) =>
    n === null ? '–' : new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format(n);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t('insights.priorities.planIntro')}</p>
      <Card className="!p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t('insights.priorities.plan')}>
            <thead className="text-xs text-muted">
              <tr className="border-b border-border">
                <th scope="col" className="py-2.5 pr-2 pl-5 text-left font-medium">
                  {t('insights.table.indexer')}
                </th>
                <th scope="col" className="px-2 py-2.5 text-right font-medium">
                  {t('insights.table.score')}
                </th>
                <th scope="col" className="py-2.5 pr-5 pl-2 text-right font-medium">
                  {t('insights.priorities.priority')}
                </th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.id} className="divide-y divide-border border-b border-border last:border-b-0">
                {several ? (
                  <tr className="bg-surface-2/40">
                    <th scope="colgroup" colSpan={3} className="py-2 pr-5 pl-5 text-left font-normal">
                      <span className="text-sm font-semibold">{g.name}</span>
                      {g.why ? <span className="ml-2 text-xs text-muted">{g.why}</span> : null}
                    </th>
                  </tr>
                ) : null}
                {g.rows.map((item) => (
                  <PlanRow
                    key={`${item.target}:${item.instanceId}:${item.indexerId}`}
                    item={item}
                    fmt={fmt}
                    where={several ? g.name : null}
                    few={few.has(item.key)}
                    off={!v.config.enabled}
                    onOpen={rowsByKey.has(item.key) ? () => onOpen(item.key) : undefined}
                  />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </Card>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        {changing.length > 0 && staying > 0 ? (
          <button
            type="button"
            onClick={() => setAll(!all)}
            aria-expanded={all}
            className="-ml-2 rounded-lg px-2 py-1.5 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {all
              ? t('insights.priorities.hideStaying')
              : t('insights.priorities.showStaying', { count: staying })}
          </button>
        ) : null}
        {anyFew ? <span>* {t('insights.compare.fewNote')}</span> : null}
      </div>
      {byWhy.length ? (
        <p className="text-xs text-muted">
          {t('insights.priorities.unranked', {
            list: byWhy
              .map((g) =>
                g.why === 'unknown'
                  ? list(g.names, lang)
                  : `${list(g.names, lang)} (${t(`insights.priorities.unrankedWhy.${g.why}`)})`,
              )
              .join('; '),
          })}
        </p>
      ) : null}
    </div>
  );
}

function PlanRow({
  item,
  fmt,
  where,
  few,
  off,
  onOpen,
}: {
  item: PriorityItem;
  fmt: (n: number | null) => string;
  /** The group's name, for the row's spoken label when there are several. */
  where: string | null;
  few: boolean;
  /** Nothing runs: the plan shows what a run would do, without the accent. */
  off: boolean;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const from = item.current ?? item.planned ?? PRIORITY_MAX;
  const to = item.planned ?? from;
  const moving = moves(item);
  const score = fmt(item.score);
  const label = moving
    ? t('insights.priorities.rowChange', { name: item.indexerName, from, to, score })
    : t('insights.priorities.rowKeep', { name: item.indexerName, value: to, score });
  return (
    <tr aria-label={where ? `${label} (${where})` : label}>
      <th scope="row" className={`py-2.5 pr-2 text-left font-normal ${where ? 'pl-9' : 'pl-5'}`}>
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="rounded text-left font-medium underline decoration-border underline-offset-4 hover:text-accent hover:decoration-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {item.indexerName}
          </button>
        ) : (
          <span className="font-medium">{item.indexerName}</span>
        )}
      </th>
      <td className="px-2 py-2.5 text-right whitespace-nowrap tabular-nums">
        <span className={`font-semibold ${scoreClass(item.score)}`}>{score}</span>
        <span aria-hidden className="inline-block w-2 text-left text-muted">
          {few ? '*' : ''}
        </span>
        {few ? <span className="sr-only"> ({t('insights.score.few')})</span> : null}
      </td>
      <td className="py-2.5 pr-5 pl-2 text-right whitespace-nowrap tabular-nums">
        {moving ? (
          <>
            <span className="text-muted">{item.current ?? '–'}</span>
            <span aria-hidden className="mx-1.5 text-muted">
              →
            </span>
            <span className={off ? 'font-medium text-text' : NEW_VALUE}>{to}</span>
          </>
        ) : (
          <>
            {/* Why a priority stays, inline so the row keeps its height. */}
            <span className="mr-1.5 text-xs text-muted">
              {item.reason === 'close'
                ? t('insights.priorities.reason.closeShort')
                : t('insights.priorities.stays')}
            </span>
            <span>{to}</span>
          </>
        )}
      </td>
    </tr>
  );
}

/** A new priority looks the same in the plan and in the history. */
const NEW_VALUE = 'font-semibold text-accent';

// ---------------------------------------------------------------- in apps

const linkClass =
  'inline-flex min-h-9 shrink-0 items-center rounded-lg px-2 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';

function InApps({
  view: v,
  report,
  saving,
  failed,
  onSave,
}: {
  view: WatchdogView;
  report: InsightsReport | undefined;
  saving: boolean;
  failed: string | null;
  onSave: (patch: Partial<WatchdogConfig>, done?: () => void) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  // Switched on while Wardarr sets priorities, the next run writes into the apps: it asks first.
  const [asking, setAsking] = useState(false);
  const writes = v.config.enabled && v.config.mode === 'apply';
  const urls = new Map((report?.apps ?? []).map((a) => [a.instanceId, a.url]));
  const sources = new Map((report?.apps ?? []).map((a) => [a.instanceId, a.counts]));
  const count = (id: string, own: boolean) =>
    v.items.filter((i) => i.target === 'app' && i.instanceId === id && (i.reason === 'prowlarrSyncs') !== own)
      .length;
  // One sentence per app: where its priorities come from, and so where Wardarr sets them.
  const rows = v.apps.map((a) => {
    const counts = sources.get(a.instanceId);
    const own = counts?.direct ?? count(a.instanceId, true);
    const synced = counts?.synced ?? count(a.instanceId, false);
    // No sync setting to read, but indexers from Prowlarr: Wardarr sets them in the app.
    const level = a.syncLevel ?? (synced > 0 ? (own > 0 ? 'unknownMixed' : 'unknown') : 'none');
    // An app without any indexer gets nothing written, so it is not named as a place.
    const inApp = own > 0 || (level !== 'fullSync' && synced > 0);
    const text =
      level === 'fullSync'
        ? own > 0
          ? t('insights.priorities.app.mixed', { synced, own, count: own, app: a.instanceName })
          : t('insights.priorities.app.synced')
        : t(`insights.priorities.app.${level}`, { app: a.instanceName, count: own, synced, own });
    return { app: a, text, inApp };
  });
  const inApps = rows.filter((r) => r.inApp).map((r) => r.app.instanceName);
  // Apps Prowlarr syncs to that Wardarr does not know, and indexers from a Prowlarr it does not know.
  const strangers = (report?.insights ?? []).filter(
    (i) => i.kind === 'unmatchedApp' || i.kind === 'unknownProwlarr',
  );
  if (v.apps.length === 0)
    return (
      <Card>
        <p className="text-sm text-muted">{t('insights.priorities.apps.none')}</p>
      </Card>
    );
  return (
    <Card className="flex flex-col !py-2">
      {/* One mark column, one text edge; the links end at the right edge, and
          on a phone they sit under the sentence. */}
      <ul className="flex flex-col divide-y divide-border">
        {rows.map(({ app, text, inApp }) => (
          <li
            key={app.instanceId}
            className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[1.75rem_minmax(0,1fr)_auto] sm:items-center"
          >
            {/* A tile like the info mark below, so the column holds one kind of mark. */}
            <span className="flex size-7 items-center justify-center rounded-lg bg-surface-2">
              <ServiceLogo adapter={app.adapter} name={app.instanceName} size={18} />
            </span>
            <span className="text-sm">
              <span className="font-medium">{app.instanceName}</span>
              <span className={`ml-2 text-xs font-medium ${inApp ? 'text-text' : 'text-muted'}`}>
                {inApp ? t('insights.priorities.apps.setInApp') : t('insights.priorities.apps.setInProwlarr')}
              </span>
              <span className="block text-muted">{text}</span>
            </span>
            {urls.get(app.instanceId) ? (
              <a
                href={urls.get(app.instanceId)!}
                target="_blank"
                rel="noreferrer noopener"
                className={`${linkClass} col-start-2 -ml-2 justify-self-start sm:col-start-3 sm:ml-0 sm:justify-self-end`}
              >
                {t('insights.priorities.apps.openIndexers', { app: app.instanceName })} ↗
              </a>
            ) : null}
          </li>
        ))}
        {strangers.map((i) => (
          <li
            key={`${i.kind}:${String(i.params.name)}`}
            className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-x-3 py-2.5 text-sm"
          >
            <IssueIcon fingerprint="info:x" tone="info" label={t('ui.issues.severity.info')} size="sm" />
            <span className="text-muted">
              {t(`insights.priorities.apps.${i.kind}`, { name: i.params.name, app: i.params.app })}
            </span>
          </li>
        ))}
      </ul>
      {inApps.length ? (
        // The switch starts at the sentences' edge, past the marks' column.
        <div className="flex flex-col gap-2 border-t border-border pt-3 pb-2 sm:pl-10">
          <ConfirmDialog
            open={asking}
            onOpenChange={(open) => !saving && setAsking(open)}
            title={t('insights.priorities.includeTitle')}
            body={t('insights.priorities.includeBody', { list: list(inApps, lang) })}
            confirmLabel={t('insights.priorities.includeConfirm')}
            busy={saving}
            onConfirm={() => onSave({ includeApps: true }, () => setAsking(false))}
          />
          <Toggle
            wide
            label={t('insights.priorities.includeApps')}
            help={t(
              v.config.includeApps
                ? 'insights.priorities.includeAppsOn'
                : 'insights.priorities.includeAppsOff',
              { list: list(inApps, lang) },
            )}
            checked={v.config.includeApps}
            // Not disabled while it saves, so the focus stays on the switch; a second flip waits.
            onChange={(includeApps) =>
              saving ? undefined : includeApps && writes ? setAsking(true) : onSave({ includeApps })
            }
          />
          {failed ? (
            <p role="alert" className="text-xs text-critical">
              {t('insights.priorities.saveFailed')} {failed}
            </p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------- history

function ChangeLog({ log }: { log: WatchdogLogEntry[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const runs = [...new Set(log.map((l) => l.at))].slice(0, 8).map((at) => ({
    at,
    entries: log.filter((l) => l.at === at),
  }));
  if (runs.length === 0) return <p className="text-sm text-muted">{t('insights.priorities.log.empty')}</p>;
  const when = (at: string) => (
    <span className="text-xs text-muted">
      <time dateTime={at}>
        {new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at))}
      </time>{' '}
      · {formatRelative(at, lang)}
    </span>
  );
  return (
    <ul className="flex flex-col divide-y divide-border">
      {runs.map((run) =>
        // A preview wrote nothing: one line. A run lists what it set.
        run.entries[0]!.preview ? (
          <li key={run.at} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 first:pt-0">
            <span className="text-sm">
              {t('insights.priorities.log.previewLine', { count: run.entries.length })}
            </span>
            {when(run.at)}
          </li>
        ) : (
          <li key={run.at} className="flex flex-col gap-1.5 py-2.5 first:pt-0">
            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="text-sm font-medium">
                {t('insights.priorities.log.runLine', { count: run.entries.length })}
              </span>
              {when(run.at)}
            </span>
            <ul className="flex flex-col gap-1">
              {run.entries.map((e) => (
                <li
                  key={`${e.target}:${e.instanceId}:${e.indexerId}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {e.indexerName}
                    <span className="ml-2 text-xs text-muted">
                      {e.target === 'prowlarr'
                        ? (e.instanceName ?? 'Prowlarr')
                        : t('insights.priorities.log.inApp', { app: e.instanceName ?? '?' })}
                    </span>
                  </span>
                  <span className="tabular-nums">
                    <span className="text-muted">{e.from ?? '–'} → </span>
                    <span className={NEW_VALUE}>{e.to}</span>
                  </span>
                  {e.error ? (
                    <Badge tone="critical">
                      {t('insights.priorities.log.failed', {
                        reason: t(`insights.priorities.log.error.${e.error}`, {
                          defaultValue: t('insights.priorities.log.error.badResponse'),
                        }),
                      })}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          </li>
        ),
      )}
    </ul>
  );
}

// ----------------------------------------------------------------- tuning

function Tuning({
  config,
  saving,
  failed,
  onSave,
}: {
  config: WatchdogConfig;
  saving: boolean;
  /** Why the last save of these fields failed; it stays until the next try. */
  failed: string | null;
  onSave: (patch: Partial<WatchdogConfig>) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState({ best: config.best, worst: config.worst, step: config.step });
  // New saved values (this save, or one from elsewhere) become the fields,
  // without redrawing the form, so the focus stays where it was.
  const saved = `${config.best}:${config.worst}:${config.step}`;
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    setDraft({ best: config.best, worst: config.worst, step: config.step });
  }
  // A failed save stays until the fields change or it is tried again.
  const [edited, setEdited] = useState(false);
  const change = (patch: Partial<typeof draft>) => {
    setEdited(true);
    setDraft({ ...draft, ...patch });
  };
  const inRange = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
  const order = draft.best < draft.worst;
  const bad = {
    best: !inRange(draft.best, PRIORITY_MIN, PRIORITY_MAX) || !order,
    worst: !inRange(draft.worst, PRIORITY_MIN, PRIORITY_MAX) || !order,
    step: !inRange(draft.step, 1, 10),
  };
  const valid = !bad.best && !bad.worst && !bad.step;
  const dirty = draft.best !== config.best || draft.worst !== config.worst || draft.step !== config.step;
  // One sentence per problem, naming the field.
  const range = (key: 'best' | 'worst' | 'step', lo: number, hi: number) =>
    t('insights.priorities.tuning.errors.range', {
      field: t(`insights.priorities.tuning.${key}`),
      min: lo,
      max: hi,
    });
  const problems = [
    !inRange(draft.best, PRIORITY_MIN, PRIORITY_MAX) ? range('best', PRIORITY_MIN, PRIORITY_MAX) : null,
    !inRange(draft.worst, PRIORITY_MIN, PRIORITY_MAX) ? range('worst', PRIORITY_MIN, PRIORITY_MAX) : null,
    !inRange(draft.step, 1, 10) ? range('step', 1, 10) : null,
    inRange(draft.best, PRIORITY_MIN, PRIORITY_MAX) &&
    inRange(draft.worst, PRIORITY_MIN, PRIORITY_MAX) &&
    !order
      ? t('insights.priorities.tuning.errors.order')
      : null,
  ].filter(Boolean);
  const submit = () => {
    if (!dirty || !valid || saving) return;
    setEdited(false);
    onSave(draft);
  };
  return (
    // Enter in a field saves, like any form.
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm text-muted">
        {t('insights.priorities.tuning.body', { best: config.best, worst: config.worst, step: config.step })}
      </p>
      <div className="grid max-w-xl grid-cols-3 gap-3">
        <NumberField
          label={t('insights.priorities.tuning.best')}
          value={draft.best}
          min={PRIORITY_MIN}
          max={PRIORITY_MAX}
          invalid={bad.best}
          onChange={(best) => change({ best })}
        />
        <NumberField
          label={t('insights.priorities.tuning.worst')}
          value={draft.worst}
          min={PRIORITY_MIN}
          max={PRIORITY_MAX}
          invalid={bad.worst}
          onChange={(worst) => change({ worst })}
        />
        <NumberField
          label={t('insights.priorities.tuning.step')}
          value={draft.step}
          min={1}
          max={10}
          invalid={bad.step}
          onChange={(step) => change({ step })}
        />
      </div>
      {problems.length ? (
        <ul role="alert" className="flex flex-col gap-0.5 text-xs text-critical">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {failed && !edited ? (
        <p role="alert" className="text-xs text-critical">
          {t('insights.priorities.saveFailed')} {failed}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" disabled={!dirty || !valid} busy={saving}>
          <StableLabel
            shown={saving ? t('ui.common.saving') : t('insights.priorities.tuning.save')}
            labels={[t('ui.common.saving'), t('insights.priorities.tuning.save')]}
          />
        </Button>
      </div>
    </form>
  );
}
