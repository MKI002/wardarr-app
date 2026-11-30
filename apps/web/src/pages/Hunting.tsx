// Hunting: which titles Wardarr searches next and why, what earlier
// searches found, and the pace per instance.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { Msg } from '@wardarr/core';
import { motion } from 'motion/react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { type ChartTone } from '../components/charts';
import { ActionMenu } from '../components/ActionMenu';
import { InstanceChips, PageHeader } from '../components/dash';
import { SaveBar, showInvalid, useSettle } from '../components/SaveBar';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  NumberField,
  Skeleton,
  StableLabel,
  Toggle,
  spring,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { tm } from '../lib/i18n';

type Pace = 'off' | 'gentle' | 'normal' | 'fast' | 'custom';
type List = 'missing' | 'cutoff';

interface Rate {
  count: number;
  everyMinutes: number;
}

interface HuntingConfig {
  pace: Pace;
  missing: Rate;
  cutoff: Rate;
  apiCallsPerHour: number;
  pauseQueueSize: number;
  researchAfterDays: number;
  monitoredOnly: boolean;
  preferSeasonPacks: boolean;
  includeTags: number[];
  excludeTags: number[];
  qualityProfileIds: number[];
  minYear: number | null;
  maxYear: number | null;
}

interface Candidate {
  key: string;
  title: string;
  list: List;
  reason: Msg;
  at: string | null;
}

interface HuntInstance {
  instanceId: string;
  instanceName: string;
  adapter: string;
  adapterName: string;
  config: HuntingConfig;
  pause: { kind: string; reason: Msg } | null;
  /** Hunting still runs, but something needs a look, such as failing indexers. */
  notice: Msg | null;
  error: string | null;
  budget: { left: number; limit: number };
  lists: Record<
    List,
    { rate: Rate; lastRunAt: string | null; nextRunAt: string | null; upcoming: Candidate[]; waiting: number }
  >;
  stats: { searches: number; finished: number; found: number; imported: number; rate: number | null };
  searches: Array<{
    id: number;
    key: string;
    title: string;
    list: List;
    reason: Msg;
    at: string;
    manual: boolean;
    result: string;
  }>;
  exclusions: Array<{ key: string; title: string }>;
}

// The default outcomes stay plain text; only a real result gets a colour.
const RESULT_TEXT: Record<string, string> = {
  pending: '',
  nothing: '',
  grabbed: 'text-info',
  imported: 'text-ok',
  failed: 'text-critical',
};

const PACES: Pace[] = ['off', 'gentle', 'normal', 'fast'];
const enc = encodeURIComponent;

export function HuntingPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/hunting' });
  const navigate = useNavigate({ from: '/hunting' });
  const data = useQuery({
    queryKey: ['hunting'],
    queryFn: () => api<{ instances: HuntInstance[] }>('/api/hunting'),
    refetchInterval: 30_000,
  });
  const instances = data.data?.instances ?? [];
  const current = instances.find((i) => i.instanceId === search.instance) ?? instances[0];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.hunting.title')} intro={t('ui.hunting.subtitle')} />
      {instances.length > 1 ? (
        <InstanceChips
          label={t('ui.hunting.instances')}
          items={instances.map((i) => ({
            id: i.instanceId,
            name: i.instanceName,
            adapter: i.adapter,
            tone: huntTone(i),
            markLabel: i.error
              ? t('ui.hunting.runFailed', {
                  error: t(`ui.instance.testFailed.${i.error}`, { defaultValue: i.error }),
                })
              : i.pause && i.pause.kind !== 'off'
                ? tm(t, i.pause.reason)
                : i.notice
                  ? t('ui.hunting.chipWarning')
                  : undefined,
          }))}
          current={current?.instanceId}
          onPick={(id) => void navigate({ search: { instance: id }, replace: true })}
        />
      ) : null}
      {data.isError ? (
        <InlineError
          {...loadError(t, 'ui.hunting.err.load', data.error)}
          onRetry={() => void data.refetch()}
        />
      ) : null}
      {data.isPending ? (
        <div className="flex flex-col gap-6" aria-busy>
          <Skeleton className="h-60 rounded-[var(--radius-card)]" />
          <Skeleton className="h-40 rounded-[var(--radius-card)]" />
        </div>
      ) : null}
      {data.isSuccess && !current ? (
        <Card>
          <EmptyState title={t('ui.hunting.noInstances')} body={t('ui.hunting.noInstancesBody')} />
        </Card>
      ) : null}
      {current ? <InstanceView key={current.instanceId} inst={current} /> : null}
    </div>
  );
}

/**
 * One line under a title, the same in every list: its parts with a dot
 * between them. The dot stays with the part after it, so a line never ends in one.
 */
function Meta({ parts }: { parts: ReactNode[] }) {
  const shown = parts.filter((p) => p !== null && p !== false && p !== '');
  return (
    <span className="flex flex-wrap gap-x-1.5 text-xs text-muted">
      {shown.map((p, i) => (
        <Fragment key={i}>
          <span className={i > 0 ? 'whitespace-nowrap' : undefined}>
            {i > 0 ? <span aria-hidden>· </span> : null}
            {p}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

function useHuntingAction<T>(instanceId: string, path: string, method: 'POST' | 'PUT' = 'POST') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => api(`/api/hunting/${enc(instanceId)}${path}`, { method, body }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['hunting'] }),
  });
}

function huntTone(i: HuntInstance): ChartTone {
  if (i.error) return 'critical';
  if (i.pause) return i.pause.kind === 'off' ? 'neutral' : 'warning';
  if (i.notice) return 'warning';
  return 'ok';
}

function InstanceView({ inst }: { inst: HuntInstance }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const pace = useHuntingAction<{ pace: Pace }>(inst.instanceId, '/settings', 'PUT');
  // Bumped when a pace failed to save: the control goes back to the saved one.
  const [paceRevert, setPaceRevert] = useState(0);
  const run = useMutation({
    mutationFn: () => api(`/api/hunting/${enc(inst.instanceId)}/run`, { method: 'POST', body: {} }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      const before = inst.searches.length;
      await qc.invalidateQueries({ queryKey: ['hunting'] });
      const after =
        qc
          .getQueryData<{ instances: HuntInstance[] }>(['hunting'])
          ?.instances.find((i) => i.instanceId === inst.instanceId)?.searches.length ?? before;
      // Says what the run did, not only that it ran.
      toast({
        text:
          after > before
            ? t('ui.hunting.ranToast', { count: after - before, name: inst.instanceName })
            : t('ui.hunting.ranNothing', { name: inst.instanceName }),
      });
    },
  });
  const now = useNow(30_000);
  const { left, limit } = inst.budget;
  const s = inst.stats;
  const next = (['missing', 'cutoff'] as List[])
    .map((l) => inst.lists[l].nextRunAt)
    .filter((x): x is string => !!x && Date.parse(x) > now)
    .sort()[0];
  const meta = [
    !inst.pause && next ? t('ui.hunting.nextAt', { when: formatRelative(next, i18n.language) }) : null,
    t('ui.hunting.calls', { used: Math.max(0, limit - left), limit, app: inst.instanceName }),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <Card className="flex flex-col gap-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-base font-medium text-balance">
              {inst.pause
                ? tm(t, inst.pause.reason)
                : t('ui.hunting.paceSummary', {
                    missing: rateText(t, inst.config.missing),
                    cutoff: rateText(t, inst.config.cutoff),
                  })}
            </p>
            <p className="text-xs text-muted first-letter:uppercase">{meta}</p>
          </div>
          <Button
            className="shrink-0 self-start"
            onClick={() => run.mutate()}
            busy={run.isPending}
            disabled={!!inst.pause}
          >
            <StableLabel
              shown={
                run.isPending ? t('ui.hunting.running') : t('ui.hunting.runNow', { name: inst.instanceName })
              }
              labels={[t('ui.hunting.running'), t('ui.hunting.runNow', { name: inst.instanceName })]}
            />
          </Button>
        </div>
        <Choice
          manual
          revert={paceRevert}
          label={t('ui.hunting.pace')}
          value={inst.config.pace === 'custom' ? 'custom' : inst.config.pace}
          options={[...PACES, ...(inst.config.pace === 'custom' ? (['custom'] as Pace[]) : [])].map((p) => [
            p,
            t(`hunting.pace.${p}`),
          ])}
          onChange={(p) => {
            if (p === 'custom') return false;
            toast(null);
            pace.mutate(
              { pace: p },
              {
                onSuccess: () => {
                  // A pace sets the rates: an unsaved Advanced draft of them gives way.
                  dropDraftRates(inst.instanceId);
                  toast({
                    text: t('ui.hunting.paceToast', {
                      name: inst.instanceName,
                      pace: t(`hunting.pace.${p}`),
                    }),
                  });
                },
                onError: () => setPaceRevert((n) => n + 1),
              },
            );
          }}
        />
        {pace.isError ? (
          <InlineError
            {...loadError(t, 'ui.hunting.err.pace', pace.error)}
            onRetry={() => pace.variables && pace.mutate(pace.variables)}
          />
        ) : null}
        {run.isError ? (
          <InlineError {...loadError(t, 'ui.hunting.err.run', run.error)} onRetry={() => run.mutate()} />
        ) : null}
        {/* Wardarr's sentence, then the app's own words on a quiet line of their own. */}
        {inst.notice ? (
          <div role="status" className="flex flex-col gap-0.5 border-l-2 border-warning-mark pl-3">
            <p className="text-sm text-warning">{tm(t, inst.notice)}</p>
            {inst.notice.params?.name ? (
              <p className="text-xs text-muted">
                {t('ui.hunting.noticeFrom', {
                  app: inst.instanceName,
                  message: String(inst.notice.params.name),
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {inst.error ? (
          <InlineError
            message={t('ui.hunting.runFailed', {
              error: t(`ui.instance.testFailed.${inst.error}`, { defaultValue: inst.error }),
            })}
          />
        ) : null}

        {/* What searching brought, as three plain numbers. */}
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <h2 className="text-sm text-muted">{t('ui.hunting.funnelTitle')}</h2>
          {s.finished === 0 ? (
            <p className="text-sm text-muted">{t('ui.hunting.funnelNone')}</p>
          ) : (
            <dl className="flex flex-wrap gap-x-10 gap-y-3">
              {(
                [
                  ['searched', s.finished],
                  ['found', s.found],
                  ['imported', s.imported],
                ] as const
              ).map(([key, value]) => (
                <div key={key} className="flex flex-col gap-0.5">
                  <dt className="order-2 text-xs text-muted">{t(`ui.hunting.funnel.${key}`)}</dt>
                  <dd className="order-1 text-2xl font-semibold tabular-nums">
                    {new Intl.NumberFormat(i18n.language).format(value)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </Card>

      <UpNext inst={inst} />
      <Results inst={inst} />
      <Exclusions inst={inst} />
      <Advanced inst={inst} />
    </>
  );
}

/** Re-renders now and then, so "next search in …" stays true without a ticking clock. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function rateText(t: (k: string, p?: Record<string, unknown>) => string, r: Rate): string {
  if (r.count <= 0) return t('ui.hunting.listOff');
  if (r.everyMinutes === 60) return t('ui.hunting.perHour', { count: r.count });
  if (r.everyMinutes % 60 === 0)
    return t('ui.hunting.everyHours', { count: r.count, hours: r.everyMinutes / 60 });
  return t('ui.hunting.everyMinutes', { count: r.count, minutes: r.everyMinutes });
}

/** "Lanternfall – Lanternfall S02E03" says the title once: "Lanternfall S02E03". */
function shownTitle(title: string): string {
  const [head, ...rest] = title.split(' – ');
  const tail = rest.join(' – ');
  return head && tail.startsWith(head) ? tail : title;
}

function UpNext({ inst }: { inst: HuntInstance }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const searchNow = useHuntingAction<{ key: string }>(inst.instanceId, '/search');
  const exclude = useHuntingAction<{ key: string; title: string }>(inst.instanceId, '/exclude');
  const include = useHuntingAction<{ key: string }>(inst.instanceId, '/include');
  const box = useRef<HTMLElement>(null);
  const items = [...inst.lists.missing.upcoming, ...inst.lists.cutoff.upcoming].sort((a, b) =>
    (a.at ?? '').localeCompare(b.at ?? ''),
  );
  // The row goes away: the focus moves to the next row, or the list's heading.
  const focusAfter = (key: string) => {
    const li = box.current?.querySelector(`li[data-key="${CSS.escape(key)}"]`);
    const sibling = (li?.nextElementSibling ?? li?.previousElementSibling)?.getAttribute('data-key');
    requestAnimationFrame(() => {
      const target = sibling
        ? box.current?.querySelector<HTMLElement>(`li[data-key="${CSS.escape(sibling)}"] button`)
        : box.current?.querySelector<HTMLElement>('h2');
      target?.focus();
    });
  };
  return (
    <Card className="flex flex-col gap-2">
      <section ref={box} aria-labelledby="hunt-next" className="flex flex-col gap-2">
        <h2 id="hunt-next" tabIndex={-1} className="text-base font-semibold outline-none">
          {t('ui.hunting.upNext')}
        </h2>
        {items.length === 0 ? (
          <p className="text-sm text-muted">
            {inst.pause?.kind === 'off'
              ? t('ui.hunting.upNextOff')
              : inst.pause
                ? t('ui.hunting.upNextPaused')
                : t('ui.hunting.upNextEmpty')}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {items.map((c) => {
              const title = shownTitle(c.title);
              return (
                <motion.li
                  layout
                  transition={spring}
                  key={c.key}
                  data-key={c.key}
                  className="flex items-start gap-3 py-2.5"
                >
                  {/* The title keeps the width; why and when sit under it, the actions in one menu. */}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="line-clamp-2 text-sm font-medium sm:line-clamp-1">{title}</span>
                    <Meta
                      parts={[
                        // The reason names the list itself, except "last searched ...".
                        listImplied(c.reason) ? null : t(`hunting.list.${c.list}`),
                        tm(t, c.reason),
                        c.at ? formatRelative(c.at, i18n.language) : t('ui.hunting.whenPaused'),
                      ]}
                    />
                  </div>
                  <ActionMenu
                    label={t('ui.hunting.actionsFor', { title })}
                    actions={[
                      {
                        label: t('ui.hunting.searchNow'),
                        disabled: searchNow.isPending,
                        onSelect: () =>
                          searchNow.mutate(
                            { key: c.key },
                            {
                              onSuccess: () => {
                                focusAfter(c.key);
                                toast({ text: t('ui.hunting.searchedToast', { title }) });
                              },
                            },
                          ),
                      },
                      {
                        label: t('ui.hunting.exclude'),
                        disabled: exclude.isPending,
                        onSelect: () =>
                          exclude.mutate(
                            { key: c.key, title: c.title },
                            {
                              onSuccess: () => {
                                focusAfter(c.key);
                                toast({
                                  text: t('ui.hunting.excludedToast', { title }),
                                  undo: () =>
                                    include.mutate(
                                      { key: c.key },
                                      {
                                        onSuccess: async () => {
                                          toast({ text: t('ui.hunting.includedToast', { title }) });
                                          await qc.invalidateQueries({ queryKey: ['hunting'] });
                                          // The title is back: the focus goes to its row's menu.
                                          requestAnimationFrame(() =>
                                            box.current
                                              ?.querySelector<HTMLElement>(
                                                `li[data-key="${CSS.escape(c.key)}"] button`,
                                              )
                                              ?.focus(),
                                          );
                                        },
                                      },
                                    ),
                                  focusAfter: () => box.current?.querySelector<HTMLElement>('h2'),
                                });
                              },
                            },
                          ),
                      },
                    ]}
                  />
                </motion.li>
              );
            })}
          </ul>
        )}
      </section>
      {searchNow.isError ? <InlineError {...loadError(t, 'ui.hunting.err.search', searchNow.error)} /> : null}
      {exclude.isError ? <InlineError {...loadError(t, 'ui.hunting.err.exclude', exclude.error)} /> : null}
    </Card>
  );
}

function Results({ inst }: { inst: HuntInstance }) {
  const { t, i18n } = useTranslation();
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('ui.hunting.results')}</h2>
      {inst.searches.length === 0 ? (
        <p className="text-sm text-muted">{t('ui.hunting.resultsEmpty')}</p>
      ) : null}
      <ul className="flex flex-col divide-y divide-border">
        {inst.searches.map((s) => (
          <li key={s.id} className="flex flex-col gap-1 py-2.5">
            <span className="line-clamp-2 text-sm font-medium sm:line-clamp-1">{shownTitle(s.title)}</span>
            {/* What came of it, which list it was from (or that you asked), and when: the line of Up next. */}
            <Meta
              parts={[
                <span key="r" className={RESULT_TEXT[s.result] ?? ''}>
                  {t(`hunting.result.${s.result}`)}
                </span>,
                s.manual ? tm(t, s.reason) : t(`hunting.list.${s.list}`),
                <time key="t" dateTime={s.at} title={new Date(s.at).toLocaleString(i18n.language)}>
                  {formatRelative(s.at, i18n.language)}
                </time>,
              ]}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Exclusions({ inst }: { inst: HuntInstance }) {
  const { t } = useTranslation();
  const toast = useToast();
  const include = useHuntingAction<{ key: string }>(inst.instanceId, '/include');
  if (inst.exclusions.length === 0) return null;
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('ui.hunting.excluded')}</h2>
      <ul className="flex flex-col divide-y divide-border">
        {inst.exclusions.map((e) => (
          <li key={e.key} data-key={e.key} className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-sm">{shownTitle(e.title)}</span>
            <Button
              variant="ghost"
              className="-mr-3.5"
              busy={include.isPending && include.variables?.key === e.key}
              onClick={() =>
                include.mutate(
                  { key: e.key },
                  {
                    onSuccess: () => {
                      // The row goes away: the focus moves to the next one, or to "Up next".
                      const li = document.querySelector(`li[data-key="${CSS.escape(e.key)}"]`);
                      const next = (
                        li?.nextElementSibling ?? li?.previousElementSibling
                      )?.querySelector<HTMLElement>('button');
                      requestAnimationFrame(() =>
                        (next?.isConnected ? next : document.getElementById('hunt-next'))?.focus({
                          preventScroll: true,
                        }),
                      );
                      toast({ text: t('ui.hunting.includedToast', { title: shownTitle(e.title) }) });
                    },
                  },
                )
              }
            >
              {t('ui.hunting.include')}
            </Button>
          </li>
        ))}
      </ul>
      {include.isError ? <InlineError {...loadError(t, 'ui.hunting.err.include', include.error)} /> : null}
    </Card>
  );
}

function IdPicker({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ id: number; name: string }>;
  value: number[];
  onChange: (v: number[]) => void;
}) {
  if (options.length === 0) return null;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = value.includes(o.id);
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((v) => v !== o.id) : [...value, o.id])}
              className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 ${on ? 'border-accent bg-surface-2 text-text' : 'border-border text-muted hover:text-text'}`}
            >
              {/* Chosen shows as a tick, not only as a border colour. */}
              {on ? (
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5 text-accent"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  aria-hidden
                >
                  <path d="m5 12 5 5 9-10" />
                </svg>
              ) : null}
              {o.name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Unsaved settings per instance, only the fields changed, kept when the person leaves the page and comes back. */
const drafts = new Map<string, Partial<HuntingConfig>>();

/** A picked pace sets the rates: the draft's rates give way, the rest of the draft stays. */
function dropDraftRates(instanceId: string) {
  const d = drafts.get(instanceId);
  if (!d) return;
  const { missing: _m, cutoff: _c, ...rest } = d;
  if (Object.keys(rest).length) drafts.set(instanceId, rest);
  else drafts.delete(instanceId);
}

/** Whether an Up next reason already names its list ("Missing and never searched"). */
const listImplied = (reason: Msg) => !/searchedBefore/.test(reason.key);

function Advanced({ inst }: { inst: HuntInstance }) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  // Without a draft the form follows what is saved, so a new pace never reads as an unsaved change.
  const [, redraw] = useState(0);
  const draft = drafts.get(inst.instanceId);
  const form: HuntingConfig = { ...inst.config, ...draft };
  const setForm = (next: Partial<HuntingConfig> | null) => {
    if (next) drafts.set(inst.instanceId, next);
    else drafts.delete(inst.instanceId);
    redraw((n) => n + 1);
  };
  const set = <K extends keyof HuntingConfig>(k: K, v: HuntingConfig[K]) => setForm({ ...draft, [k]: v });
  const scope = useRef<HTMLFormElement>(null);
  const settle = useSettle(scope);
  const filters = useQuery({
    queryKey: ['hunting-filters', inst.instanceId],
    queryFn: () =>
      api<{
        tags: Array<{ id: number; label: string }>;
        qualityProfiles: Array<{ id: number; name: string }>;
      }>(`/api/hunting/${enc(inst.instanceId)}/filters`),
    staleTime: 5 * 60_000,
  });
  const tags = (filters.data?.tags ?? []).map((x) => ({ id: x.id, name: x.label }));
  const m = t('ui.units.minutes');
  // The pace is set above; only what this form holds counts as changed.
  const { pace: _p, ...edited } = form;
  const { pace: _q, ...saved } = inst.config;
  const dirty = JSON.stringify(edited) !== JSON.stringify(saved);
  const ratesChanged =
    JSON.stringify([form.missing, form.cutoff]) !== JSON.stringify([inst.config.missing, inst.config.cutoff]);
  const bad = (v: number, min: number, max?: number) =>
    !Number.isFinite(v) || v < min || (max !== undefined && v > max);
  const invalid = {
    missingCount: bad(form.missing.count, 0, 50),
    missingEvery: bad(form.missing.everyMinutes, 5),
    cutoffCount: bad(form.cutoff.count, 0, 50),
    cutoffEvery: bad(form.cutoff.everyMinutes, 5),
    apiCallsPerHour: bad(form.apiCallsPerHour, 5),
    pauseQueueSize: bad(form.pauseQueueSize, 1),
    researchAfterDays: bad(form.researchAfterDays, 1),
    minYear: form.minYear !== null && bad(form.minYear, 1800),
    maxYear: form.maxYear !== null && bad(form.maxYear, form.minYear ?? 1800),
  };
  const anyInvalid = Object.values(invalid).some(Boolean);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/hunting/${enc(inst.instanceId)}/settings`, {
        method: 'PUT',
        body: ratesChanged ? edited : { ...edited, missing: undefined, cutoff: undefined },
      }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      drafts.delete(inst.instanceId);
      await qc.invalidateQueries({ queryKey: ['hunting'] });
      toast({ text: t('ui.hunting.savedToast', { name: inst.instanceName }) });
      settle();
    },
  });
  const discard = () => {
    setForm(null);
    save.reset();
    settle();
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Open while it holds unsaved changes, so the fields the bar talks about are in view. */}
      <Disclosure title={t('ui.common.advanced')} defaultOpen={dirty}>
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
          {/* One grid of two columns for every number, so the fields line up at every width. */}
          <div className="grid gap-4 sm:grid-cols-2">
            {(['missing', 'cutoff'] as List[]).map((l) => (
              <Fragment key={l}>
                <NumberField
                  label={t('ui.hunting.s.count', { list: t(`hunting.list.${l}`) })}
                  help={t('ui.hunting.s.countHelp')}
                  min={0}
                  max={50}
                  invalid={l === 'missing' ? invalid.missingCount : invalid.cutoffCount}
                  value={form[l].count}
                  onChange={(v) => set(l, { ...form[l], count: v })}
                />
                <NumberField
                  label={t('ui.hunting.s.every')}
                  min={5}
                  unit={m}
                  invalid={l === 'missing' ? invalid.missingEvery : invalid.cutoffEvery}
                  value={form[l].everyMinutes}
                  onChange={(v) => set(l, { ...form[l], everyMinutes: v })}
                />
              </Fragment>
            ))}
            <NumberField
              label={t('ui.hunting.s.apiCalls')}
              help={t('ui.hunting.s.apiCallsHelp')}
              min={5}
              invalid={invalid.apiCallsPerHour}
              value={form.apiCallsPerHour}
              onChange={(v) => set('apiCallsPerHour', v)}
            />
            <NumberField
              label={t('ui.hunting.s.pauseQueue')}
              help={t('ui.hunting.s.pauseQueueHelp')}
              min={1}
              invalid={invalid.pauseQueueSize}
              value={form.pauseQueueSize}
              onChange={(v) => set('pauseQueueSize', v)}
            />
            <NumberField
              label={t('ui.hunting.s.researchAfter')}
              unit={t('ui.units.days')}
              min={1}
              invalid={invalid.researchAfterDays}
              value={form.researchAfterDays}
              onChange={(v) => set('researchAfterDays', v)}
            />
          </div>
          <Toggle
            wide
            label={t('ui.hunting.s.monitoredOnly')}
            checked={form.monitoredOnly}
            onChange={(v) => set('monitoredOnly', v)}
          />
          <Toggle
            wide
            label={t('ui.hunting.s.seasonPacks')}
            help={t('ui.hunting.s.seasonPacksHelp')}
            checked={form.preferSeasonPacks}
            onChange={(v) => set('preferSeasonPacks', v)}
          />
          <IdPicker
            label={t('ui.hunting.s.includeTags')}
            options={tags}
            value={form.includeTags}
            onChange={(v) => set('includeTags', v)}
          />
          <IdPicker
            label={t('ui.hunting.s.excludeTags')}
            options={tags}
            value={form.excludeTags}
            onChange={(v) => set('excludeTags', v)}
          />
          <IdPicker
            label={t('ui.hunting.s.profiles')}
            options={filters.data?.qualityProfiles ?? []}
            value={form.qualityProfileIds}
            onChange={(v) => set('qualityProfileIds', v)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField
              help={t('ui.hunting.s.yearHelp')}
              label={t('ui.hunting.s.minYear')}
              min={1800}
              invalid={invalid.minYear}
              value={form.minYear ?? NaN}
              onChange={(v) => set('minYear', Number.isFinite(v) ? v : null)}
            />
            <NumberField
              help={t('ui.hunting.s.yearHelp')}
              label={t('ui.hunting.s.maxYear')}
              min={form.minYear ?? 1800}
              invalid={invalid.maxYear}
              value={form.maxYear ?? NaN}
              onChange={(v) => set('maxYear', Number.isFinite(v) ? v : null)}
            />
          </div>
          {/* Enter in a field saves, like the bar's Save. */}
          <button type="submit" className="sr-only" aria-hidden tabIndex={-1} />
        </form>
      </Disclosure>
      <SaveBar
        open={dirty}
        label={t('ui.hunting.unsaved')}
        blocked={anyInvalid ? t('ui.hunting.s.invalid') : undefined}
        busy={save.isPending}
        scope={scope}
        onSave={() => save.mutate()}
        onDiscard={discard}
        error={
          save.isError
            ? { ...loadError(t, 'ui.hunting.err.save', save.error), onRetry: () => save.mutate() }
            : undefined
        }
      />
    </div>
  );
}
