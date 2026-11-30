// Auto search: which titles Wardarr searches next and why, what earlier
// searches found, and the pace per connection. The pace and every other
// setting live in a view of their own, saved with the page's save bar.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { PACES as PRESETS, type Msg } from '@wardarr/core';
import { motion } from 'motion/react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toneColor, type ChartTone } from '../components/charts';
import { ActionMenu } from '../components/ActionMenu';
import { inAppOrder } from '../components/appOrder';
import { InstanceChips, PageHeader } from '../components/dash';
import { SaveBar, showInvalid, useSettle } from '../components/SaveBar';
import { LeaveGuard } from '../components/settings/LeaveGuard';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Choice,
  EmptyState,
  InlineError,
  NumberField,
  Skeleton,
  StableLabel,
  Tabs,
  Toggle,
  spring,
  tabId,
  useLoadError,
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

// Outcomes are plain text; only a failure, a problem, gets a colour.
const RESULT_TEXT: Record<string, string> = {
  pending: '',
  nothing: '',
  grabbed: 'text-text',
  imported: 'text-text',
  failed: 'text-critical',
};

const PACES: Array<Exclude<Pace, 'custom'>> = ['off', 'gentle', 'normal', 'fast'];
const enc = encodeURIComponent;
type View = 'searches' | 'settings';

const sameRate = (a: Rate, b: Rate) => a.count === b.count && a.everyMinutes === b.everyMinutes;

/**
 * The pace that holds: a preset only while both rates are still the preset's.
 * Rates set by hand are "Custom", even when the stored pace still names a preset.
 */
function paceOf(c: HuntingConfig): Pace {
  if (c.pace === 'custom') return 'custom';
  const preset = PRESETS[c.pace];
  return preset && sameRate(preset.missing, c.missing) && sameRate(preset.cutoff, c.cutoff)
    ? c.pace
    : 'custom';
}

/** What a mark on a connection chip means, or nothing for a connection that is fine. */
function markOf(
  t: (k: string, o?: Record<string, unknown>) => string,
  i: HuntInstance,
  lang: string,
): string | undefined {
  if (i.error)
    return t('ui.hunting.runFailed', {
      error: t(`ui.instance.testFailed.${i.error}`, { defaultValue: i.error }),
    });
  if (i.pause && i.pause.kind !== 'off') return tm(t, i.pause.reason);
  if (i.notice) return noticeText(t, i, lang, true);
  return undefined;
}

/** The outage in the words Indexers uses: the indexers by name, "unreachable". */
function noticeText(
  t: (k: string, o?: Record<string, unknown>) => string,
  i: HuntInstance,
  lang: string,
  short = false,
) {
  const failing = i.notice?.params?.name ? failingIndexers(String(i.notice.params.name)) : [];
  if (!failing.length) return short ? t('ui.hunting.chipWarning') : tm(t, i.notice!);
  const names = new Intl.ListFormat(lang).format(failing);
  return t(short ? 'ui.hunting.chipNamed' : 'ui.hunting.noticeNamed', { count: failing.length, names });
}

export function HuntingPage() {
  const { t, i18n } = useTranslation();
  const search = useSearch({ from: '/hunting' });
  const navigate = useNavigate({ from: '/hunting' });
  const data = useQuery({
    queryKey: ['hunting'],
    queryFn: () => api<{ instances: HuntInstance[] }>('/api/hunting'),
    refetchInterval: 30_000,
  });
  const instances = inAppOrder(data.data?.instances ?? [], (i) => i.adapter);
  const current = instances.find((i) => i.instanceId === search.instance) ?? instances[0];
  const view: View = search.tab === 'settings' ? 'settings' : 'searches';
  const failed = useLoadError(data);
  // The other instances with a mark say why in words, under the chips; the picked one says it in its card.
  const marked = instances
    .filter((i) => i.instanceId !== current?.instanceId)
    .map((i) => ({ i, mark: markOf(t, i, i18n.language) }))
    .filter((x): x is { i: HuntInstance; mark: string } => !!x.mark);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.hunting.title')} intro={t('ui.hunting.subtitle')} />
      {instances.length > 1 ? (
        <div className="flex flex-col gap-2">
          <InstanceChips
            label={t('ui.hunting.instances')}
            items={instances.map((i) => ({
              id: i.instanceId,
              name: i.instanceName,
              adapter: i.adapter,
              tone: huntTone(i),
              markLabel: markOf(t, i, i18n.language),
            }))}
            current={current?.instanceId}
            onPick={(id) => void navigate({ search: { ...search, instance: id }, replace: true })}
          />
          {marked.length ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {marked.map(({ i, mark }) => (
                <li key={i.instanceId} className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ background: toneColor(huntTone(i)) }}
                  />
                  {t('ui.hunting.markNote', { name: i.instanceName, mark })}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {failed.error ? (
        <InlineError
          {...loadError(t, 'ui.hunting.err.load', failed.error)}
          onRetry={() => void data.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {data.isPending && !failed.error ? (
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
      {current ? (
        <InstanceView
          key={current.instanceId}
          inst={current}
          view={view}
          onView={(v) =>
            void navigate({
              search: { ...search, tab: v === 'settings' ? 'settings' : undefined },
              replace: true,
            })
          }
        />
      ) : null}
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
            {i > 0 ? <span aria-hidden>·&nbsp;</span> : null}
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

/**
 * The failing indexers named in the app's own message ("… for more than 6
 * hours: Nightjar (Prowlarr)"), or nothing when it names none.
 */
function failingIndexers(message: string): string[] {
  const list = message.split(/:\s*/).slice(1).join(': ');
  return list
    .split(',')
    .map((x) => x.replace(/\s*\([^)]*\)\s*$/, '').trim())
    .filter(Boolean);
}

function InstanceView({ inst, view, onView }: { inst: HuntInstance; view: View; onView: (v: View) => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  // Unsaved settings of this connection, the pace among them: only the fields
  // changed. The leave guard asks before they go.
  const [draft, setDraft] = useState<Partial<HuntingConfig>>({});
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
  const off = inst.pause?.kind === 'off';
  const next = (['missing', 'cutoff'] as List[])
    .map((l) => inst.lists[l].nextRunAt)
    .filter((x): x is string => !!x && Date.parse(x) > now)
    .sort()[0];
  const used = Math.max(0, limit - left);
  // Switched off, only that is said. The requests of this hour show once half of them are used.
  const meta = off
    ? null
    : [
        !inst.pause && next ? t('ui.hunting.nextAt', { when: formatRelative(next, i18n.language) }) : null,
        used * 2 >= limit ? t('ui.hunting.calls', { used, limit, app: inst.instanceName }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
  const nf = new Intl.NumberFormat(i18n.language);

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
            {meta ? <p className="text-xs text-muted first-letter:uppercase">{meta}</p> : null}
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
        {/* Wardarr's own sentence, naming the indexers, and where to look. */}
        {inst.notice ? (
          <p role="status" className="text-sm">
            {noticeText(t, inst, i18n.language)}{' '}
            <Link
              to="/indexers"
              className="font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
            >
              {t('ui.hunting.noticeLink')}
            </Link>
          </p>
        ) : null}
        {/* One failure box: the search just tried, else the last run's own error. */}
        {run.isError ? (
          <InlineError {...loadError(t, 'ui.hunting.err.run', run.error)} onRetry={() => run.mutate()} />
        ) : inst.error ? (
          <InlineError
            message={t('ui.hunting.runFailed', {
              error: t(`ui.instance.testFailed.${inst.error}`, { defaultValue: inst.error }),
            })}
            onRetry={inst.pause ? undefined : () => run.mutate()}
          />
        ) : null}

        {/* What searching brought, in one row across the card. */}
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <h2 className="text-sm text-muted">{t('ui.hunting.funnelTitle')}</h2>
          {s.searches === 0 ? (
            <p className="text-sm text-muted">{t('ui.hunting.funnelNone')}</p>
          ) : (
            // Searches, as the list below counts them; the label above the number, as on Indexers.
            <dl className="grid grid-cols-3 gap-4">
              {(
                [
                  ['searched', s.searches],
                  ['found', s.found],
                  ['imported', s.imported],
                ] as const
              ).map(([key, value]) => (
                <div key={key} className="flex flex-col gap-0.5">
                  <dt className="text-xs text-muted">{t(`ui.hunting.funnel.${key}`)}</dt>
                  <dd className="text-2xl font-semibold tracking-tight tabular-nums">{nf.format(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </Card>

      <Tabs
        variant="pills"
        label={t('ui.hunting.views')}
        panel="hunting-view"
        value={view}
        onChange={onView}
        options={[
          ['searches', t('ui.hunting.view.searches')],
          ['settings', t('ui.hunting.view.settings')],
        ]}
      />
      <div
        role="tabpanel"
        id="hunting-view"
        aria-labelledby={tabId('hunting-view', view)}
        className="flex flex-col gap-6"
      >
        {view === 'searches' ? (
          <>
            <UpNext inst={inst} />
            <Results inst={inst} />
            <Exclusions inst={inst} />
          </>
        ) : (
          <Settings inst={inst} draft={draft} setDraft={setDraft} />
        )}
      </div>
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
  if (!Number.isFinite(r.count) || !Number.isFinite(r.everyMinutes) || r.everyMinutes <= 0) return '–';
  if (r.count <= 0) return t('ui.hunting.listOff');
  if (r.everyMinutes === 60) return t('ui.hunting.perHour', { count: r.count });
  if (r.everyMinutes % 60 === 0)
    return t('ui.hunting.everyHours', { count: r.count, hours: r.everyMinutes / 60 });
  return t('ui.hunting.everyMinutes', { count: r.count, minutes: r.everyMinutes });
}

/**
 * A title the same way in every list: the name, then the season, episode or
 * year after a dot. "Kestrel Station – S01" is "Kestrel Station · Season 1",
 * "Lanternfall – Lanternfall S02E03" is "Lanternfall · S02E03",
 * "The Lamplighters – Night Shift" is "The Lamplighters · Night Shift" and
 * "The Great Train Robbery (1903)" is "The Great Train Robbery · 1903".
 */
function shownTitle(t: (k: string, p?: Record<string, unknown>) => string, title: string): string {
  const [head = title, ...rest] = title.split(' – ');
  const tail = rest.join(' – ');
  const season = /^S(\d{1,3})$/i.exec(tail);
  if (season) return `${head} · ${t('ui.hunting.season', { season: Number(season[1]) })}`;
  const episode = /(S\d{1,3}E\d{1,4})$/i.exec(tail);
  if (episode && tail.startsWith(head)) return `${head} · ${episode[1]!.toUpperCase()}`;
  const year = /^(.*\S)\s+\((\d{4})\)$/.exec(title);
  if (year) return `${year[1]} · ${year[2]}`;
  if (!tail) return title;
  // "Artist – Album" and "Series – Series Special": the name once, then what it is.
  const own = tail.startsWith(head) ? tail.slice(head.length).trim() : tail;
  return own ? `${head} · ${own}` : head;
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
  // The row goes away: the focus moves to the next row, or the results' heading.
  const focusAfter = (key: string) => {
    const li = box.current?.querySelector(`li[data-key="${CSS.escape(key)}"]`);
    const sibling = (li?.nextElementSibling ?? li?.previousElementSibling)?.getAttribute('data-key');
    requestAnimationFrame(() => {
      const target = sibling
        ? box.current?.querySelector<HTMLElement>(`li[data-key="${CSS.escape(sibling)}"] button`)
        : (box.current?.querySelector<HTMLElement>('h2') ?? document.getElementById('hunt-results'));
      target?.focus();
    });
  };
  // Nothing waits: no card for it. The pace card says when the next search runs.
  if (items.length === 0 && !searchNow.isError && !exclude.isError) return null;
  return (
    <Card className="flex flex-col gap-2">
      <section ref={box} aria-labelledby="hunt-next" className="flex flex-col gap-2">
        <h2 id="hunt-next" tabIndex={-1} className="text-base font-semibold outline-none">
          {t('ui.hunting.upNext')}
        </h2>
        <ul className="flex flex-col divide-y divide-border">
          {items.map((c) => {
            const title = shownTitle(t, c.title);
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
                                focusAfter: () =>
                                  box.current?.querySelector<HTMLElement>('h2') ??
                                  document.getElementById('hunt-results'),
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
      </section>
      {/* One failure box for the list: the action tried last, until it works. */}
      {searchNow.isError && (searchNow.submittedAt ?? 0) >= (exclude.submittedAt ?? 0) ? (
        <InlineError
          {...loadError(t, 'ui.hunting.err.search', searchNow.error)}
          onRetry={() => searchNow.variables && searchNow.mutate(searchNow.variables)}
        />
      ) : null}
      {exclude.isError && (exclude.submittedAt ?? 0) > (searchNow.submittedAt ?? 0) ? (
        <InlineError
          {...loadError(t, 'ui.hunting.err.exclude', exclude.error)}
          onRetry={() => exclude.variables && exclude.mutate(exclude.variables)}
        />
      ) : null}
    </Card>
  );
}

/** How many of the latest searches show before "Show all". */
const RESULTS = 8;

function Results({ inst }: { inst: HuntInstance }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? inst.searches : inst.searches.slice(0, RESULTS);
  const empty = inst.pause?.kind === 'off' ? t('ui.hunting.upNextOff') : t('ui.hunting.resultsEmpty');
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="hunt-results" tabIndex={-1} className="text-base font-semibold outline-none">
          {t('ui.hunting.results')}
        </h2>
      </div>
      {inst.searches.length === 0 ? <p className="text-sm text-muted">{empty}</p> : null}
      <ul className="flex flex-col divide-y divide-border">
        {shown.map((s) => (
          <li key={s.id} className="flex flex-col gap-1 py-2.5">
            <span className="line-clamp-2 text-sm font-medium sm:line-clamp-1">{shownTitle(t, s.title)}</span>
            {/* Why it was searched, when, and what came of it, in that order on every row. */}
            <Meta
              parts={[
                s.manual ? tm(t, s.reason) : t(`hunting.list.${s.list}`),
                <time key="t" dateTime={s.at} title={new Date(s.at).toLocaleString(i18n.language)}>
                  {t('ui.hunting.searchedAt', { when: formatRelative(s.at, i18n.language) })}
                </time>,
                <span key="r" className={RESULT_TEXT[s.result] ?? ''}>
                  {t(`hunting.result.${s.result}`)}
                </span>,
              ]}
            />
          </li>
        ))}
      </ul>
      {/* One button that stays: it shows all and then fewer again, so the focus never drops. */}
      {inst.searches.length > RESULTS ? (
        <div className="border-t border-border pt-2">
          <Button variant="ghost" className="-ml-3.5" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t('ui.hunting.showFewer') : t('ui.hunting.showAll', { count: inst.searches.length })}
          </Button>
        </div>
      ) : null}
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
            <span className="min-w-0 flex-1 truncate text-sm">{shownTitle(t, e.title)}</span>
            <Button
              variant="ghost"
              className="-mr-3.5"
              busy={include.isPending && include.variables?.key === e.key}
              onClick={() =>
                include.mutate(
                  { key: e.key },
                  {
                    onSuccess: () => {
                      // The row goes away: the focus moves to the next one, or to the results.
                      const li = document.querySelector(`li[data-key="${CSS.escape(e.key)}"]`);
                      const next = (
                        li?.nextElementSibling ?? li?.previousElementSibling
                      )?.querySelector<HTMLElement>('button');
                      requestAnimationFrame(() =>
                        (next?.isConnected
                          ? next
                          : (document.getElementById('hunt-next') ?? document.getElementById('hunt-results'))
                        )?.focus({
                          preventScroll: true,
                        }),
                      );
                      toast({ text: t('ui.hunting.includedToast', { title: shownTitle(t, e.title) }) });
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
      {include.isError ? (
        <InlineError
          {...loadError(t, 'ui.hunting.err.include', include.error)}
          onRetry={() => include.variables && include.mutate(include.variables)}
        />
      ) : null}
    </Card>
  );
}

/** Picks several of a short list: each pick is a chip that is filled and ticked while on. */
function IdPicker({
  label,
  options,
  value,
  onChange,
  none,
}: {
  label: string;
  options: Array<{ id: number; name: string }>;
  value: number[];
  onChange: (v: number[]) => void;
  /** What holds while nothing is picked, said under the chips. */
  none: string;
}) {
  const { t } = useTranslation();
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
              className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 ${on ? 'border-accent bg-accent text-accent-contrast' : 'border-dashed border-border text-muted hover:border-solid hover:text-text'}`}
            >
              {/* Picked shows as a tick and a fill, not only as a border colour. */}
              {on ? (
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  aria-hidden
                >
                  <path d="m5 12 5 5 9-10" />
                </svg>
              ) : (
                <span aria-hidden>+</span>
              )}
              {o.name}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted">
        {value.length
          ? t('ui.hunting.s.picked', { count: value.filter((v) => options.some((o) => o.id === v)).length })
          : none}
      </p>
    </fieldset>
  );
}

/** Whether an Up next reason already names its list ("Missing and never searched"). */
const listImplied = (reason: Msg) => !/searchedBefore/.test(reason.key);

function Settings({
  inst,
  draft,
  setDraft,
}: {
  inst: HuntInstance;
  draft: Partial<HuntingConfig>;
  setDraft: (d: Partial<HuntingConfig>) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  // Without a draft the form follows what is saved.
  const form: HuntingConfig = { ...inst.config, ...draft };
  // The pace the form's rates make up: the named one, or any preset they match, else "Custom".
  const formPace: Pace =
    paceOf(form) !== 'custom'
      ? paceOf(form)
      : (PACES.find(
          (p) => sameRate(PRESETS[p].missing, form.missing) && sameRate(PRESETS[p].cutoff, form.cutoff),
        ) ?? 'custom');
  const set = <K extends keyof HuntingConfig>(k: K, v: HuntingConfig[K]) => setDraft({ ...draft, [k]: v });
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
  // The pace is the two rates under a name: the rates say whether it changed.
  const { pace: _p, ...edited } = form;
  const { pace: _q, ...saved } = inst.config;
  const dirty = JSON.stringify(edited) !== JSON.stringify(saved);
  // Picking a pace fills in its rates; changing a rate by hand makes it "Custom".
  const pickPace = (p: Pace) => {
    if (p === 'custom') return false;
    setDraft({ ...draft, pace: p, missing: PRESETS[p].missing, cutoff: PRESETS[p].cutoff });
  };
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
        // Rates that match a pace are saved as that pace; others as they are ("Custom").
        body: !ratesChanged
          ? { ...edited, missing: undefined, cutoff: undefined }
          : formPace !== 'custom'
            ? { ...edited, missing: undefined, cutoff: undefined, pace: formPace }
            : edited,
      }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['hunting'] });
      setDraft({});
      toast({ text: t('ui.hunting.savedToast', { name: inst.instanceName }) });
      settle();
    },
  });
  const discard = () => {
    setDraft({});
    save.reset();
    settle();
  };
  const list = (l: List) => (
    // A group per list. Each field's name carries the list too ("Missing titles: Titles per run"),
    // so the two lists' fields never sound the same.
    <fieldset
      key={l}
      className="flex flex-col gap-3"
      ref={(el) =>
        el?.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
          const label = input.labels?.[0]?.textContent;
          if (label) input.setAttribute('aria-label', `${t(`ui.hunting.s.group.${l}`)}: ${label}`);
        })
      }
    >
      <legend className="mb-2 text-sm font-semibold">{t(`ui.hunting.s.group.${l}`)}</legend>
      <div className="grid grid-cols-2 items-start gap-4">
        <NumberField
          label={t('ui.hunting.s.perRun')}
          min={0}
          max={50}
          unit={t('ui.hunting.s.titles')}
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
      </div>
      {/* The rate is said once, under the pace; here only how to switch the list off. */}
      <p className="text-xs text-muted">{t('ui.hunting.s.countHelp')}</p>
    </fieldset>
  );

  return (
    <>
      <Card>
        <form
          ref={scope}
          noValidate
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (anyInvalid) showInvalid(scope.current);
            else if (dirty) save.mutate();
          }}
        >
          {/* The pace first: a preset fills in the two rates below, which can still be set by hand. */}
          <div className="flex flex-col gap-1.5">
            <Choice
              label={t('ui.hunting.pace')}
              value={formPace}
              options={[...PACES, ...(formPace === 'custom' ? (['custom'] as Pace[]) : [])].map((p) => [
                p,
                t(`hunting.pace.${p}`),
              ])}
              onChange={pickPace}
            />
            <p className="text-xs text-muted" aria-live="polite">
              {/* The one place the settings say the rate: what the fields below make, as they are now. */}
              {formPace === 'off'
                ? t('ui.hunting.s.paceOff')
                : [
                    t('ui.hunting.paceSummary', {
                      missing: rateText(t, form.missing),
                      cutoff: rateText(t, form.cutoff),
                    }),
                    formPace === 'custom' ? t('ui.hunting.s.paceCustom') : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
            </p>
          </div>
          <div className="grid gap-6 border-t border-border pt-5 lg:grid-cols-2">
            {(['missing', 'cutoff'] as List[]).map(list)}
          </div>
          <fieldset className="flex flex-col gap-3 border-t border-border pt-5">
            <legend className="sr-only">{t('ui.hunting.s.group.limits')}</legend>
            <h3 aria-hidden className="text-sm font-semibold">
              {t('ui.hunting.s.group.limits')}
            </h3>
            <div className="grid items-start gap-x-8 gap-y-4 sm:grid-cols-2">
              <NumberField
                label={t('ui.hunting.s.apiCalls')}
                help={t('ui.hunting.s.apiCallsHelp')}
                min={5}
                unit={t('ui.hunting.s.perHour')}
                invalid={invalid.apiCallsPerHour}
                value={form.apiCallsPerHour}
                onChange={(v) => set('apiCallsPerHour', v)}
              />
              <NumberField
                label={t('ui.hunting.s.pauseQueue')}
                help={t('ui.hunting.s.pauseQueueHelp')}
                min={1}
                unit={t('ui.hunting.s.downloads')}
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
          </fieldset>
          <fieldset className="flex flex-col gap-4 border-t border-border pt-5">
            <legend className="sr-only">{t('ui.hunting.s.group.which')}</legend>
            <h3 aria-hidden className="text-sm font-semibold">
              {t('ui.hunting.s.group.which')}
            </h3>
            {/* One rule for every setting row: the words on the left, the switch at the right edge. */}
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
              none={t('ui.hunting.s.anyTag')}
              onChange={(v) => set('includeTags', v)}
            />
            <IdPicker
              label={t('ui.hunting.s.excludeTags')}
              options={tags}
              value={form.excludeTags}
              none={t('ui.hunting.s.noTagSkipped')}
              onChange={(v) => set('excludeTags', v)}
            />
            <IdPicker
              label={t('ui.hunting.s.profiles')}
              options={filters.data?.qualityProfiles ?? []}
              value={form.qualityProfileIds}
              none={t('ui.hunting.s.anyProfile')}
              onChange={(v) => set('qualityProfileIds', v)}
            />
            <div className="grid items-start gap-x-8 gap-y-4 sm:grid-cols-2">
              <NumberField
                label={t('ui.hunting.s.minYear')}
                placeholder={t('ui.hunting.s.anyYear')}
                min={1800}
                invalid={invalid.minYear}
                value={form.minYear ?? NaN}
                onChange={(v) => set('minYear', Number.isFinite(v) ? v : null)}
              />
              <NumberField
                label={t('ui.hunting.s.maxYear')}
                placeholder={t('ui.hunting.s.anyYear')}
                min={form.minYear ?? 1800}
                invalid={invalid.maxYear}
                value={form.maxYear ?? NaN}
                onChange={(v) => set('maxYear', Number.isFinite(v) ? v : null)}
              />
            </div>
          </fieldset>
          {/* Enter in a field saves, like the bar's Save. */}
          <button type="submit" className="sr-only" aria-hidden tabIndex={-1} />
        </form>
      </Card>
      <SaveBar
        open={dirty}
        label={t('ui.hunting.unsaved')}
        blocked={anyInvalid ? t('ui.hunting.s.invalid') : undefined}
        busy={save.isPending}
        scope={scope}
        onSave={() => save.mutate()}
        onDiscard={discard}
        // Save is the retry: a failed save shows its reason, and no second button.
        error={save.isError ? loadError(t, 'ui.hunting.err.save', save.error) : undefined}
      />
      {/* Leaving the settings (another view, instance or page) asks first; nothing is kept silently. */}
      <LeaveGuard
        when={dirty}
        scope={scope}
        stays={(next) =>
          next.pathname === '/hunting' &&
          next.search.tab === 'settings' &&
          (next.search.instance ?? inst.instanceId) === inst.instanceId
        }
      />
    </>
  );
}
