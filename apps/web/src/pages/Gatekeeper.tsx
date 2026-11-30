// Blocked files (the gatekeeper): which file types never get through, where
// they are blocked, and what got caught. The first view answers "is anything
// slipping through, and from where?"; the Settings view says what is blocked where.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  EXTENSION_PRESETS,
  OTHER_KEY,
  UNKNOWN_KEY,
  parseExtensionList,
  uniqueExtensions,
  type ExtensionBlockStatus,
  type ExtensionPreset,
} from '@wardarr/core';
import { motion } from 'motion/react';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { ServiceLogo } from '../components/ServiceLogo';
import { SaveBar, useSettle } from '../components/SaveBar';
import { LeaveGuard } from '../components/settings/LeaveGuard';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Choice,
  Disclosure,
  Guardian,
  InlineError,
  RadioCards,
  Skeleton,
  StatusDot,
  Tabs,
  TextField,
  Toggle,
  spring,
  tabId,
  type Tone,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { percent } from '../lib/insights';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { parseRelease } from '../lib/release';

type Range = '7d' | '30d' | '90d';
const RANGES: Range[] = ['7d', '30d', '90d'];
const RANGE_DAYS: Record<Range, number> = { '7d': 7, '30d': 30, '90d': 90 };

type Sync = 'inSync' | 'drift' | 'partial' | 'off' | 'error' | 'blocked' | 'own';

interface Config {
  extensions: string[];
  targets: Record<string, boolean>;
  sabAction: 'abort' | 'pause';
  autoRepair: boolean;
}

interface Target {
  instanceId: string;
  name: string;
  adapter: string;
  level: 'downloader' | 'arr';
  recommended: boolean;
  enabled: boolean;
  status: ExtensionBlockStatus | null;
  error: string | null;
  sync: Sync;
  missing: string[];
  unreachable: string[];
  lastApplied: { at: string; error: string | null } | null;
}

interface Catch {
  downloadId: string;
  name: string;
  at: string;
  extensions: string[];
  /** Blocked files by name; empty when the client did not say. */
  files?: string[];
  outcome: 'aborted' | 'paused' | 'skipped' | 'failed' | 'held';
  reason: string;
  seenBy: Array<{ instanceId: string; name: string; adapter: string }>;
  indexer: { key: string | null; name: string } | null;
}

interface FlowIndexer {
  key: string;
  name: string;
  caught: number;
  grabs: number;
  rate: number | null;
}

interface Flow {
  indexers: FlowIndexer[];
  extensions: Array<{ ext: string; count: number }>;
  links: Array<{ from: string; to: string; count: number }>;
  total: number;
}

interface Impact {
  key: string;
  name: string;
  grabs: number;
  caught: number;
  rate: number | null;
  scoreWith: number | null;
  scoreWithout: number | null;
}

interface RedownloadCheck {
  instanceId: string;
  name: string;
  adapter: string;
  redownload: boolean | null;
  completedHandling: boolean | null;
  error: string | null;
}

interface GatekeeperData {
  configured: boolean;
  config: Config;
  targets: Target[];
  range: Range;
  totals: { caught: number; previous: number; grabs: number; indexers: number };
  daily: Array<{ day: string; count: number }>;
  flow: Flow;
  impact: Impact[];
  recent: Catch[];
  redownload: RedownloadCheck[];
  lastRun: string | null;
}

const TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

const SYNC_TONE: Record<Sync, Tone> = {
  inSync: 'ok',
  partial: 'neutral',
  drift: 'warning',
  off: 'neutral',
  error: 'critical',
  blocked: 'warning',
  own: 'neutral',
};

const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-ok',
  info: 'text-info',
  warning: 'text-warning',
  critical: 'text-critical',
  neutral: 'text-muted',
};

const sameConfig = (a: Config, b: Config) => JSON.stringify(a) === JSON.stringify(b);

type View = 'overview' | 'settings';

export function GatekeeperPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/gatekeeper' });
  const navigate = useNavigate({ from: '/gatekeeper' });
  // The range lives in the address, so Back and a reload keep it.
  const range: Range = search.range ?? '30d';
  const setRange = (r: Range) =>
    void navigate({ search: { ...search, range: r === '30d' ? undefined : r }, replace: true });
  const view: View = search.tab === 'settings' ? 'settings' : 'overview';
  // The range means nothing on the settings: it leaves the address there.
  const setView = (v: View) =>
    void navigate({
      search: v === 'settings' ? { tab: 'settings' } : { ...search, tab: undefined },
      replace: true,
    });
  const query = useQuery({
    queryKey: ['gatekeeper', range],
    queryFn: () => api<GatekeeperData>(`/api/gatekeeper?range=${range}&tz=${encodeURIComponent(TIME_ZONE)}`),
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
  // A new range shows the old numbers faded until the new ones arrive.
  const stale = query.isPlaceholderData || (query.isFetching && query.data?.range !== range);
  const failed = useLoadError(query);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('gatekeeper.title')} intro={t('gatekeeper.intro')} />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'gatekeeper.err.load', failed.error)}
          onRetry={() => void query.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {query.data ? (
        <GatekeeperBody
          data={query.data}
          stale={stale}
          view={view}
          onView={setView}
          range={
            // The range belongs to what was kept out: it sits in that card, not beside the views.
            <Choice
              label={t('gatekeeper.range')}
              hideLabel
              value={range}
              onChange={setRange}
              options={RANGES.map((r) => [r, t('gatekeeper.days', { count: RANGE_DAYS[r] })])}
            />
          }
        />
      ) : failed.error ? null : (
        // The shape of the page: the views, one summary card and the list.
        <div className="flex flex-col gap-6" aria-busy>
          <Skeleton className="h-9 w-56 rounded-full" />
          <Skeleton className="h-80 rounded-[var(--radius-card)]" />
          <Skeleton className="h-72 rounded-[var(--radius-card)]" />
        </div>
      )}
    </div>
  );
}

function GatekeeperBody({
  data,
  stale,
  view,
  onView,
  range,
}: {
  data: GatekeeperData;
  stale: boolean;
  view: View;
  onView: (v: View) => void;
  range: ReactNode;
}) {
  const { t } = useTranslation();
  const days = RANGE_DAYS[data.range];
  // Before it is switched on, the page explains itself and shows the settings to switch it on with.
  if (!data.configured)
    return (
      <>
        <SetupCard />
        <Settings data={data} />
      </>
    );
  return (
    <>
      <Tabs
        variant="pills"
        label={t('gatekeeper.views')}
        panel="gatekeeper-view"
        value={view}
        onChange={onView}
        options={[
          ['overview', t('gatekeeper.view.overview')],
          ['settings', t('gatekeeper.view.settings')],
        ]}
      />
      <div
        role="tabpanel"
        id="gatekeeper-view"
        aria-labelledby={tabId('gatekeeper-view', view)}
        className="flex flex-col gap-6"
      >
        {view === 'overview' ? (
          <>
            <div aria-busy={stale || undefined} className={`transition-opacity ${stale ? 'opacity-60' : ''}`}>
              <Summary data={data} days={days} range={range} onSettings={() => onView('settings')} />
            </div>
            {/* Every heading of the view sits in its card. */}
            <div aria-busy={stale || undefined} className={`transition-opacity ${stale ? 'opacity-60' : ''}`}>
              <RecentList recent={data.recent} />
            </div>
          </>
        ) : (
          <Settings data={data} />
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------- summary

/** How many downloads had blocked files, where they came from, and whether blocking works. */
function Summary({
  data,
  days,
  range,
  onSettings,
}: {
  data: GatekeeperData;
  days: number;
  range: ReactNode;
  onSettings: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const { caught, previous, indexers } = data.totals;
  const enabled = data.targets.filter((x) => x.enabled);
  const full = enabled.filter((x) => x.sync === 'inSync');
  const partly = enabled.filter((x) => x.sync === 'partial');
  const off = data.targets.filter((x) => !x.enabled && x.level !== 'arr');
  // An *arr app with blocking off still runs its own check: rows it caught say so.
  const offArr = data.targets.filter((x) => !x.enabled && x.level === 'arr');
  const active = full.length + partly.length;
  const troubled = enabled.filter((x) => x.sync !== 'inSync' && x.sync !== 'partial');
  // Only a problem gets a status colour; blocking that works, fully or partly, is plain text.
  const tone: Tone | null =
    active === 0
      ? 'warning'
      : troubled.length
        ? troubled.some((x) => x.sync === 'error')
          ? 'critical'
          : 'warning'
        : null;
  const names = (list: Target[]) =>
    new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(list.map((x) => x.name));
  // Each service by name: where it is blocked, where only partly, where not.
  const status = [
    !active ? t('gatekeeper.hero.unprotected') : null,
    full.length ? t('gatekeeper.hero.fullIn', { names: names(full) }) : null,
    partly.length ? t('gatekeeper.hero.partlyIn', { count: partly.length, names: names(partly) }) : null,
    ...troubled.map((x) => t('gatekeeper.hero.troubled', { name: x.name, state: syncLabel(t, x) })),
    off.length ? t('gatekeeper.hero.offIn', { names: names(off) }) : null,
    offArr.length ? t('gatekeeper.hero.offInArr', { count: offArr.length, names: names(offArr) }) : null,
  ]
    .filter(Boolean)
    .join(' ');
  const check = useMutation({
    mutationFn: () => api('/api/gatekeeper/collect', { method: 'POST' }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['gatekeeper'] });
      // Says what the check found, not only that it ran.
      const after = client.getQueryData<GatekeeperData>(['gatekeeper', data.range])?.totals.caught ?? caught;
      const found = Math.max(0, after - caught);
      toast({ text: found ? t('gatekeeper.checkedNew', { count: found }) : t('gatekeeper.checkedToast') });
    },
  });
  return (
    <Card className="flex flex-col gap-6">
      {/* The time frame heads the card it filters. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t('gatekeeper.hero.label')}</h2>
        {range}
      </div>
      <div className="grid items-start gap-8 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex flex-col gap-2">
          {/* The rolling digits are only a picture; the number is read once, as text. */}
          <span aria-hidden>
            <Odometer text={new Intl.NumberFormat(i18n.language).format(caught)} className={BIG_NUMBER} />
          </span>
          <span className="sr-only">{new Intl.NumberFormat(i18n.language).format(caught)}</span>
          <p className="text-sm text-pretty">
            {caught
              ? t('gatekeeper.hero.fromIndexers', { count: indexers, days })
              : t('gatekeeper.hero.none', { days })}
          </p>
          <p className="text-xs text-muted">{t('gatekeeper.hero.previous', { count: previous, days })}</p>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <h3 className="text-sm text-muted">{t('gatekeeper.map.title')}</h3>
          {data.flow.total ? (
            <>
              <SourceList flow={data.flow} />
              <p className="text-xs text-muted">
                {t('gatekeeper.map.scoreNote')}{' '}
                <Link
                  to="/indexers"
                  className="inline-flex items-center font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                >
                  {t('gatekeeper.map.scoreLink')}
                </Link>
              </p>
            </>
          ) : (
            <p className="text-sm text-muted">{t('gatekeeper.map.emptyBody')}</p>
          )}
        </div>
      </div>
      {/* Whether blocking works, when it last looked, and a way to look now. */}
      <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-2 text-sm">
          {tone ? (
            <span className="pt-1.5">
              <StatusDot tone={tone} label={status} />
            </span>
          ) : null}
          <span className="flex min-w-0 flex-col gap-0.5">
            <span aria-hidden={tone ? true : undefined} className="max-w-4xl text-pretty">
              {status}
            </span>
            {data.lastRun ? (
              <span className="text-xs text-muted">
                {t('gatekeeper.hero.lastRun', { when: formatRelative(data.lastRun, i18n.language) })}
              </span>
            ) : null}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-auto">
          {/* Something does not block: the way to the switches is right here. */}
          {tone ? (
            <Button variant="ghost" onClick={onSettings}>
              {t('gatekeeper.openSettings')}
            </Button>
          ) : null}
          <Button onClick={() => check.mutate()} busy={check.isPending}>
            {check.isPending ? t('gatekeeper.checking') : t('gatekeeper.check')}
          </Button>
        </div>
      </div>
      {check.isError ? (
        <InlineError {...loadError(t, 'gatekeeper.err.check', check.error)} onRetry={() => check.mutate()} />
      ) : null}
    </Card>
  );
}

function SetupCard() {
  const { t } = useTranslation();
  return (
    <Card className="flex flex-col gap-5 sm:flex-row sm:items-center">
      <motion.div
        className="shrink-0 self-center"
        initial={{ y: 6, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={spring}
      >
        <Guardian size={72} glance />
      </motion.div>
      <div className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{t('gatekeeper.setup.title')}</h2>
        <p className="max-w-prose text-sm text-muted">{t('gatekeeper.setup.body')}</p>
        <ol className="flex flex-col gap-2 text-sm">
          {(['step1', 'step2', 'step3'] as const).map((s, i) => (
            <li key={s} className="flex gap-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-semibold tabular-nums">
                {i + 1}
              </span>
              <span>{t(`gatekeeper.setup.${s}`)}</span>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------- sources

function useLabels() {
  const { t } = useTranslation();
  return {
    ix: (i: { key: string; name: string }) =>
      i.key === UNKNOWN_KEY
        ? t('gatekeeper.map.unknownIndexer')
        : i.key === OTHER_KEY
          ? t('gatekeeper.map.other')
          : i.name,
    ext: (e: string) =>
      e === UNKNOWN_KEY
        ? t('gatekeeper.map.unknownExt')
        : e === OTHER_KEY
          ? t('gatekeeper.map.other')
          : `.${e}`,
  };
}

/** Each indexer that sent blocked files: how many, its share of grabs, and the file types. */
function SourceList({ flow }: { flow: Flow }) {
  const { t } = useTranslation();
  const { i18n } = useTranslation();
  const calm = useCalm();
  const label = useLabels();
  const nf = new Intl.NumberFormat(i18n.language);
  return (
    <ul className="flex flex-col gap-4">
      {flow.indexers.map((ix, n) => (
        <li key={ix.key} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate font-medium">{label.ix(ix)}</span>
            {/* One wording and one rounding with the indexer pages: "11 of 40 downloads · 27.5%". */}
            <span className="shrink-0 text-xs text-muted tabular-nums">
              {ix.grabs > 0
                ? t('gatekeeper.map.ofDownloads', {
                    blocked: nf.format(ix.caught),
                    count: ix.grabs,
                    total: nf.format(ix.grabs),
                    share: percent(ix.caught / ix.grabs, i18n.language, 1),
                  })
                : `${t('gatekeeper.map.blocked', { count: ix.caught })} · ${t('gatekeeper.map.noGrabs')}`}
            </span>
          </div>
          {/* The bar is the share of its downloads, the same number as the label. */}
          <div className="h-1.5 w-full rounded-full bg-surface-2" aria-hidden>
            <motion.div
              className="h-full rounded-full bg-accent"
              style={{ width: `${ix.grabs > 0 ? Math.min(1, ix.caught / ix.grabs) * 100 : 0}%`, originX: 0 }}
              initial={calm ? false : { scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 0.5, delay: n * 0.05, ease: [0.2, 0.8, 0.2, 1] }}
            />
          </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
            {flow.links
              .filter((l) => l.from === ix.key)
              .map((l) => (
                <span key={l.to} title={l.to === UNKNOWN_KEY ? t('gatekeeper.map.unknownHelp') : undefined}>
                  <span className={l.to === UNKNOWN_KEY || l.to === OTHER_KEY ? '' : 'font-mono text-text'}>
                    {label.ext(l.to)}
                  </span>{' '}
                  <span className="tabular-nums">×{l.count}</span>
                </span>
              ))}
          </p>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- settings

function initialDraft(data: GatekeeperData): Config | null {
  if (data.configured) return null;
  // First visit: suggest switching on every download client (the recommended level).
  const targets = Object.fromEntries(
    data.targets.filter((x) => x.level === 'downloader').map((x) => [x.instanceId, true]),
  );
  return { ...data.config, targets };
}

function Settings({ data }: { data: GatekeeperData }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const scope = useRef<HTMLDivElement>(null);
  // Unsaved edits live here; leaving with them asks first, nothing is kept silently.
  const [draft, setDraft] = useState<Config | null>(() => initialDraft(data));
  const config = draft ?? data.config;
  const dirty = draft !== null && (!data.configured || !sameConfig(draft, data.config));
  // Before the first switch-on the suggestion is not an edit of the person's; only a change of it is.
  const suggested = initialDraft(data);
  const edited = data.configured
    ? dirty
    : draft !== null && suggested !== null && !sameConfig(draft, suggested);
  const set = (patch: Partial<Config>) => setDraft({ ...config, ...patch });
  // The bar goes away after a save or discard: the focus goes back to the last control used.
  const settle = useSettle(scope);

  const save = useMutation({
    mutationFn: async (body: Config) => {
      await api('/api/gatekeeper/settings', { method: 'PUT', body });
      // The bar stays busy until the page has the saved state, so old values never flash
      // and the toast can say what was really written.
      await client.refetchQueries({ queryKey: ['gatekeeper', data.range] });
      return client.getQueryData<GatekeeperData>(['gatekeeper', data.range]);
    },
    onMutate: () => toast(null),
    onSuccess: (fresh) => {
      setDraft(null);
      const unwritten = (fresh?.targets ?? []).filter(
        (x) => x.enabled && x.sync !== 'inSync' && x.sync !== 'partial',
      );
      const names = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
        unwritten.map((x) => x.name),
      );
      toast({
        text: unwritten.length
          ? t('gatekeeper.savedNotAll', { names })
          : t(data.configured ? 'gatekeeper.savedToast' : 'gatekeeper.enabledToast'),
      });
      settle();
    },
    onError: () => void client.invalidateQueries({ queryKey: ['gatekeeper'] }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['indexerInsights'] }),
  });
  const apply = useMutation({
    mutationFn: () => api('/api/gatekeeper/apply', { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['gatekeeper'] }),
  });
  const needsApply = data.configured && !dirty && data.targets.some((x) => x.enabled && x.sync === 'drift');

  return (
    <div ref={scope} className="flex flex-col gap-4">
      {/* The view's tab names it; only a list that went out of date needs a word here. */}
      {needsApply ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-warning">{t('gatekeeper.needsApply')}</p>
          <Button variant="ghost" onClick={() => apply.mutate()} busy={apply.isPending}>
            {t('gatekeeper.apply')}
          </Button>
        </div>
      ) : null}
      {/* One under the other: what is blocked, then where. */}
      <div className="flex flex-col gap-4">
        <ListEditor extensions={config.extensions} onChange={(extensions) => set({ extensions })} />
        <TargetsCard targets={data.targets} checks={data.redownload} config={config} onChange={set} />
      </div>
      {apply.isError ? (
        <InlineError {...loadError(t, 'gatekeeper.err.apply', apply.error)} onRetry={() => apply.mutate()} />
      ) : null}
      <SaveBar
        open={dirty}
        label={t('gatekeeper.unsaved')}
        saveLabel={data.configured ? t('gatekeeper.save') : t('gatekeeper.enable')}
        busy={save.isPending}
        onSave={() => save.mutate(config)}
        onDiscard={
          data.configured
            ? () => {
                setDraft(null);
                save.reset();
                settle();
              }
            : undefined
        }
        // Save is the retry: a failed save shows its reason, and no second button.
        error={save.isError ? loadError(t, 'gatekeeper.err.save', save.error) : undefined}
      />
      <LeaveGuard
        when={edited}
        scope={scope}
        stays={(next) =>
          next.pathname === '/gatekeeper' && (!data.configured || next.search.tab === 'settings')
        }
      />
    </div>
  );
}

function presetState(p: ExtensionPreset, list: Set<string>) {
  const have = p.extensions.filter((e) => list.has(e)).length;
  return { have, state: have === 0 ? 'none' : have === p.extensions.length ? 'all' : 'some' } as const;
}

function ListEditor({ extensions, onChange }: { extensions: string[]; onChange: (v: string[]) => void }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  // What an entry added, said in words: "a b" adds two, and the person should know.
  const [added, setAdded] = useState<string | null>(null);
  const list = new Set(extensions);
  const chips = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLDivElement>(null);
  // Removing a chip moves the focus to the next one, or to the field when none is left.
  const removeAt = (at: number) => {
    onChange(extensions.filter((_, i) => i !== at));
    requestAnimationFrame(() => {
      const left = chips.current?.querySelectorAll<HTMLElement>('button[data-remove]') ?? [];
      const next = left[Math.min(at, left.length - 1)];
      if (next) next.focus();
      else input.current?.querySelector('input')?.focus();
    });
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseExtensionList(text);
    if (!parsed.length) {
      setError(t('gatekeeper.list.invalid'));
      return;
    }
    // Already on the list: said, instead of nothing happening.
    const fresh = parsed.filter((e) => !extensions.includes(e));
    if (!fresh.length) {
      setError(t('gatekeeper.list.already', { count: parsed.length, list: shortList(t, parsed) }));
      return;
    }
    setError(undefined);
    setText('');
    setAdded(
      t('gatekeeper.list.added', {
        count: fresh.length,
        list: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(fresh.map((e) => `.${e}`)),
      }),
    );
    onChange(uniqueExtensions([...extensions, ...fresh]));
  };

  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{t('gatekeeper.list.title')}</h2>
        <p className="max-w-prose text-sm text-muted">{t('gatekeeper.list.help')}</p>
      </div>
      {/* One switch per group of file types; the full list sits below. */}
      <ul className="flex flex-col divide-y divide-border">
        {EXTENSION_PRESETS.map((p) => {
          const { have, state } = presetState(p, list);
          // Part of a group on the list: said first, since the switch can only show on or off.
          const help = [
            state === 'some'
              ? t('gatekeeper.list.presetState.some', { count: have, total: p.extensions.length })
              : null,
            t(`gatekeeper.presets.${p.id}.help`),
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <li key={p.id} className="py-3 first:pt-0 last:pb-0">
              <Toggle
                wide
                label={t(`gatekeeper.presets.${p.id}.name`)}
                help={help}
                checked={state === 'all'}
                mixed={state === 'some'}
                onChange={(on) =>
                  onChange(
                    on
                      ? uniqueExtensions([...extensions, ...p.extensions])
                      : extensions.filter((e) => !p.extensions.includes(e)),
                  )
                }
              />
            </li>
          );
        })}
      </ul>

      <Disclosure title={t('gatekeeper.list.all', { count: extensions.length })}>
        {extensions.length ? (
          <ul ref={chips} className="flex flex-wrap gap-1.5">
            {extensions.map((ext, at) => (
              <motion.li
                key={ext}
                layout={!calm}
                initial={calm ? false : { scale: 0.85 }}
                animate={{ scale: 1 }}
                transition={spring}
                className="flex items-center gap-0.5 rounded-full bg-surface-2 py-0.5 pr-0.5 pl-2.5 text-sm"
              >
                <span className="font-mono">.{ext}</span>
                <button
                  type="button"
                  data-remove
                  onClick={() => removeAt(at)}
                  aria-label={t('gatekeeper.list.remove', { ext: `.${ext}` })}
                  className="flex size-8 items-center justify-center rounded-full text-muted hover:bg-border hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:size-11"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.2}
                    aria-hidden
                  >
                    <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                  </svg>
                </button>
              </motion.li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t('gatekeeper.list.empty')}</p>
        )}
        <form onSubmit={add} className="flex min-w-0 items-start gap-2">
          <div ref={input} className="contents">
            <TextField
              className="min-w-0 flex-1"
              label={t('gatekeeper.list.addLabel')}
              placeholder={t('gatekeeper.list.addPlaceholder')}
              value={text}
              error={error}
              onChange={(e) => {
                setText(e.target.value);
                setError(undefined);
                setAdded(null);
              }}
            />
          </div>
          <Button type="submit" className="mt-6 shrink-0">
            {t('gatekeeper.list.add')}
          </Button>
        </form>
        <p role="status" className="text-xs text-muted empty:hidden">
          {added}
        </p>
      </Disclosure>
      {/* A footnote, below the list it is about. */}
      <p className="max-w-prose text-xs text-muted">{t('gatekeeper.list.handNote')}</p>
    </Card>
  );
}

/** A service's state in words; switched on but not written yet is not "Off". */
function syncLabel(t: (k: string) => string, x: Target): string {
  return x.enabled && x.sync === 'off'
    ? t('gatekeeper.targets.sync.notWritten')
    : t(`gatekeeper.targets.sync.${x.sync}`);
}

function shortList(t: (k: string, o?: Record<string, unknown>) => string, list: string[], max = 5) {
  const shown = list.slice(0, max).map((e) => `.${e}`);
  const more = list.length - shown.length;
  return more > 0 ? `${shown.join(', ')} ${t('gatekeeper.targets.more', { count: more })}` : shown.join(', ');
}

function TargetsCard({
  targets,
  checks,
  config,
  onChange,
}: {
  targets: Target[];
  checks: RedownloadCheck[];
  config: Config;
  onChange: (patch: Partial<Config>) => void;
}) {
  const { t, i18n } = useTranslation();
  const on = (x: Target) => config.targets[x.instanceId] ?? false;
  const sab = targets.find((x) => x.adapter === 'sabnzbd');
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{t('gatekeeper.targets.title')}</h2>
        <p className="max-w-prose text-sm text-muted">{t('gatekeeper.targets.help')}</p>
      </div>
      {targets.length === 0 ? (
        <p className="text-sm">{t('gatekeeper.targets.none')}</p>
      ) : (
        // Grouped by where the file is stopped; each group says once what that means.
        (['downloader', 'arr'] as const).map((level) => {
          const group = targets.filter((x) => x.level === level);
          if (!group.length) return null;
          // Apps that only know fixed groups of file types: said once for the group, not on each row.
          const partial = group.filter(
            (x) => x.unreachable.length && (on(x) || x.enabled) && x.sync !== 'blocked',
          );
          const missing = [...new Set(partial.flatMap((x) => x.unreachable))];
          return (
            <section
              key={level}
              aria-labelledby={`gk-level-${level}`}
              className="flex flex-col gap-3 border-t border-border pt-4 first-of-type:border-t-0 first-of-type:pt-0"
            >
              <div className="flex max-w-prose flex-col gap-0.5">
                <h3 id={`gk-level-${level}`} className="text-sm font-semibold">
                  {t(`gatekeeper.targets.group.${level}`)}
                </h3>
                <p className="text-xs text-pretty text-muted">{t(`gatekeeper.targets.groupHelp.${level}`)}</p>
                {partial.length ? (
                  <p className="text-xs text-pretty text-muted">
                    {t('gatekeeper.targets.detail.partialGroup', {
                      count: partial.length,
                      names: new Intl.ListFormat(i18n.language).format(partial.map((x) => x.name)),
                      list: shortList(t, missing),
                    })}
                  </p>
                ) : null}
              </div>
              <ul className="flex flex-col divide-y divide-border">
                {group.map((x) => (
                  <TargetRow
                    key={x.instanceId}
                    target={x}
                    check={checks.find((c) => c.instanceId === x.instanceId)}
                    checked={on(x)}
                    onChange={(v) => onChange({ targets: { ...config.targets, [x.instanceId]: v } })}
                  >
                    {/* What SABnzbd does with a blocked download belongs to SABnzbd. */}
                    {x === sab && on(x) ? (
                      <RadioCards
                        label={t('gatekeeper.options.sabAction')}
                        value={config.sabAction}
                        onChange={(sabAction) => onChange({ sabAction })}
                        options={[
                          {
                            id: 'abort',
                            title: t('gatekeeper.options.abort'),
                            body: t('gatekeeper.options.abortHelp'),
                          },
                          {
                            id: 'pause',
                            title: t('gatekeeper.options.pause'),
                            body: t('gatekeeper.options.pauseHelp'),
                          },
                        ]}
                      />
                    ) : null}
                  </TargetRow>
                ))}
              </ul>
            </section>
          );
        })
      )}
      <p className="max-w-prose border-t border-border pt-4 text-xs text-muted">
        {t('gatekeeper.targets.notSupported')}
      </p>
      <div className="border-t border-border pt-4">
        <Toggle
          wide
          label={t('gatekeeper.options.autoRepair')}
          help={t('gatekeeper.options.autoRepairHelp')}
          checked={config.autoRepair}
          onChange={(autoRepair) => onChange({ autoRepair })}
        />
      </div>
    </Card>
  );
}

/**
 * A blocked download is only replaced when the *arr app blocklists the failed
 * download and searches again (Failed Download Handling). Said only where it is off.
 */
function RedownloadNote({ check }: { check: RedownloadCheck }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const enable = useMutation({
    mutationFn: () =>
      api('/api/gatekeeper/redownload', { method: 'POST', body: { instanceId: check.instanceId } }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      // The note goes away once it is on: the focus moves to the service's own switch.
      const row = box.current?.closest('li') ?? box.current?.parentElement;
      await client.invalidateQueries({ queryKey: ['gatekeeper'] });
      toast({ text: t('gatekeeper.redownload.enabledToast', { name: check.name }) });
      requestAnimationFrame(() => {
        if (row?.isConnected && !row.contains(document.activeElement))
          row.querySelector<HTMLElement>('[role=switch], button, a[href]')?.focus();
      });
    },
    onError: () => void client.invalidateQueries({ queryKey: ['gatekeeper'] }),
  });
  const noCompleted = check.completedHandling === false;
  return (
    <div
      ref={box}
      className="flex flex-col gap-2 rounded-lg bg-warning-bg px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <span>
        {noCompleted
          ? t('gatekeeper.redownload.noCompleted', { name: check.name })
          : t('gatekeeper.redownload.off', { name: check.name })}
      </span>
      {!noCompleted ? (
        <Button
          className="shrink-0 self-start sm:self-auto"
          onClick={() => enable.mutate()}
          busy={enable.isPending}
        >
          {t('gatekeeper.redownload.enable')}
        </Button>
      ) : null}
      {enable.isError ? <InlineError {...loadError(t, 'gatekeeper.err.enable', enable.error)} /> : null}
    </div>
  );
}

function TargetRow({
  target: x,
  check,
  checked,
  onChange,
  children,
}: {
  target: Target;
  check?: RedownloadCheck;
  checked: boolean;
  onChange: (v: boolean) => void;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const s = x.status;
  // Only what is particular to this service; the group says what the level does.
  const details: string[] = [];
  if (x.sync === 'error') details.push(t('gatekeeper.targets.detail.error'));
  else if (x.sync === 'blocked' && s?.blocker) details.push(t(`gatekeeper.targets.detail.${s.blocker}`));
  if (x.enabled && x.sync === 'drift' && x.missing.length)
    details.push(t('gatekeeper.targets.detail.drift', { list: shortList(t, x.missing) }));
  if (s?.style === 'groups' && s.indexers && x.enabled)
    details.push(
      s.indexers.covered === 0
        ? t('gatekeeper.targets.detail.indexersNone', { total: s.indexers.total })
        : t('gatekeeper.targets.detail.indexers', s.indexers),
    );
  if (x.lastApplied?.error)
    details.push(
      t('gatekeeper.targets.detail.applyFailed', { when: formatRelative(x.lastApplied.at, i18n.language) }),
    );
  // Switched off: what that means here, in one short line.
  if (!checked && x.sync !== 'blocked') details.push(t(`gatekeeper.targets.detail.offHere.${x.level}`));
  // Only a state that is not what the switch says gets a word.
  // "Partly" is said for the group above; switched on but not written yet says so.
  const odd = x.enabled && x.sync !== 'inSync' && x.sync !== 'partial';
  const redownloadOff =
    checked && check && check.redownload !== null && (!check.redownload || check.completedHandling === false);
  return (
    // One rhythm for every row; the logo sits on the label's line.
    <li className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <span className="flex h-5 shrink-0 items-center">
        <ServiceLogo adapter={x.adapter} name={x.name} size={20} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Toggle
          wide
          label={x.name}
          help={details.join(' ') || undefined}
          checked={checked}
          disabled={x.sync === 'blocked' && !x.enabled}
          onChange={onChange}
        />
        {odd ? (
          <span className={`text-xs font-medium ${TONE_TEXT[SYNC_TONE[x.sync]]}`}>{syncLabel(t, x)}</span>
        ) : null}
        {redownloadOff ? <RedownloadNote check={check} /> : null}
        {children}
      </div>
    </li>
  );
}

// ------------------------------------------------------------ recent catches

const RECENT_ROWS = 10;

/** A release name as people say it: "Title · Year" or "Title · S01E03", as on every page. */
function releaseName(raw: string): string {
  const r = parseRelease(raw);
  return [r.title, r.episode ?? r.year].filter(Boolean).join(' · ') || raw;
}
const FILE_CHIPS = 2;

/** `Sample/clip.EXE` -> ['clip', '.EXE'], so the extension stays visible when the name is cut. */
function splitFile(path: string): [string, string] {
  const base = path.split(/[\\/]/).pop() || path;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
}

/** The blocked files by name, else their extensions, else a note that the client did not say. */
function BlockedFiles({ c }: { c: Catch }) {
  const { t } = useTranslation();
  const files = c.files ?? [];
  const chip = 'rounded-full bg-surface-2 px-2 py-0.5 text-xs';
  if (files.length) {
    const rest = files.length - FILE_CHIPS;
    return (
      <>
        {files.slice(0, FILE_CHIPS).map((f) => {
          const [stem, ext] = splitFile(f);
          return (
            <span key={f} title={f} className={`${chip} flex max-w-[16rem] font-mono`}>
              <span className="truncate">{stem}</span>
              <span className="shrink-0 text-text">{ext}</span>
            </span>
          );
        })}
        {rest > 0 ? (
          <span
            className={`${chip} text-muted`}
            title={t('gatekeeper.recent.files', { names: files.join(', ') })}
          >
            {t('gatekeeper.recent.moreFiles', { count: rest })}
          </span>
        ) : null}
      </>
    );
  }
  if (c.extensions.length)
    return (
      <>
        {c.extensions.map((e) => (
          <span key={e} className={`${chip} font-mono`}>
            .{e}
          </span>
        ))}
      </>
    );
  return (
    <span className={`${chip} text-muted`} title={t('gatekeeper.recent.unnamedHelp')}>
      {t('gatekeeper.recent.unnamed')}
    </span>
  );
}

/** Reasons the *arr apps find with their own check, whether Wardarr blocks there or not. */
const OWN_CHECK = new Set(['executable', 'dangerous']);

function RecentList({ recent }: { recent: Catch[] }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const [all, setAll] = useState(false);
  const shown = all ? recent : recent.slice(0, RECENT_ROWS);
  const more = recent.length > RECENT_ROWS;
  const heading = <h2 className="text-base font-semibold">{t('gatekeeper.recent.title')}</h2>;
  if (!recent.length)
    return (
      <Card className="flex flex-col gap-2">
        {heading}
        <p className="text-sm text-muted">{t('gatekeeper.recent.empty')}</p>
      </Card>
    );
  // What the two outcomes mean is said once, when both are in the list.
  const outcomes = new Set(recent.map((c) => c.outcome));
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        {heading}
        {outcomes.has('aborted') && outcomes.has('failed') ? (
          <p className="max-w-prose text-xs text-muted">{t('gatekeeper.recent.outcomeHint')}</p>
        ) : null}
      </div>
      <ul className="divide-y divide-border">
        {shown.map((c, n) => (
          <motion.li
            key={c.downloadId}
            className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-4"
            initial={calm ? false : { y: 6, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ ...spring, delay: Math.min(n, 10) * 0.03 }}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-sm font-medium" title={c.name}>
                {releaseName(c.name)}
              </span>
              <span className="text-xs text-muted">
                {[
                  formatRelative(c.at, i18n.language),
                  c.indexer
                    ? t('gatekeeper.recent.from', { name: c.indexer.name })
                    : t('gatekeeper.recent.unknownIndexer'),
                  t(`gatekeeper.recent.outcome.${c.outcome}`),
                  // Who caught it, in words; an *arr app's own check is named as such.
                  c.seenBy.length
                    ? t(
                        OWN_CHECK.has(c.reason)
                          ? 'gatekeeper.recent.caughtByOwn'
                          : 'gatekeeper.recent.caughtBy',
                        {
                          names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
                            c.seenBy.map((x) => x.name),
                          ),
                        },
                      )
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
              <BlockedFiles c={c} />
            </div>
          </motion.li>
        ))}
      </ul>
      {/* One button that stays: it shows all and then fewer again, so the focus never drops. */}
      {more ? (
        <div className="mt-3 border-t border-border pt-2">
          <Button variant="ghost" className="-ml-3.5" aria-expanded={all} onClick={() => setAll(!all)}>
            {all
              ? t('gatekeeper.recent.showFewer')
              : t('gatekeeper.recent.showAll', { count: recent.length })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
