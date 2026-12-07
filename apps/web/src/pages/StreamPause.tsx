// Pause while streaming, a section of Watching > Delivery: while people watch on a
// media server, Wardarr pauses download clients and transcode nodes (or limits a
// client's speed), and lets them go once playback has ended. The first view answers
// "is anything held back right now, and why?"; the settings say when and what.
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from '../components/charts';
import { SaveBar, useSettle } from '../components/SaveBar';
import { ServiceLogo } from '../components/ServiceLogo';
import { LeaveGuard } from '../components/settings/LeaveGuard';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Checkbox,
  Choice,
  EmptyState,
  Guardian,
  InlineError,
  NumberField,
  RadioCards,
  SectionTitle,
  Skeleton,
  StateLabel,
  Toggle,
  spring,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatClock, formatRelative, formatSpeed } from '../lib/format';

type StreamKind = 'any' | 'converted';
type StreamPlace = 'anywhere' | 'outside' | 'home';

interface Rule {
  enabled: boolean;
  streams: StreamKind;
  place: StreamPlace;
  minStreams: number;
  action: 'pause' | 'limit';
  limitBytes: number;
  nodes: string[];
}

interface Config {
  enabled: boolean;
  ignoredServers: string[];
  countPaused: boolean;
  resumeDelayMinutes: number;
  targets: Record<string, Rule>;
}

type Held =
  | { kind: 'pause'; until: string }
  | { kind: 'limit'; previous: number | null; set: number }
  | { kind: 'nodes'; nodes: string[]; skip: string[] };

type Status = 'off' | 'idle' | 'holding' | 'waiting' | 'yielded';
type YieldReason = 'resumedByHand' | 'changedOutside' | 'alreadyPaused' | 'alreadyLimited';

interface Target {
  instanceId: string;
  name: string;
  adapter: string;
  adapterName: string;
  kind: 'downloader' | 'transcoder';
  reachable: boolean;
  rule: Rule;
  nodes?: Array<{ name: string; paused: boolean }>;
  counting: number;
  status: Status;
  held: Held | null;
  since: string | null;
  resumesAt: string | null;
  yieldReason: YieldReason | null;
  error: { at: string; kind: string; while: 'pause' | 'resume' } | null;
}

interface Server {
  id: string;
  name: string;
  adapter: string;
  enabled: boolean;
  reachable: boolean;
  ignored: boolean;
  streams: number;
}

interface Stream {
  serverId: string;
  serverName: string;
  adapter: string;
  title: string;
  subtitle: string | null;
  user: string;
  state: 'playing' | 'paused' | 'buffering';
  transcoding: boolean;
  remote: boolean | null;
  countsFor: string[];
}

interface Episode {
  start: string;
  end: string | null;
  targets: Array<{ id: string; name: string; adapter: string }>;
  peak: number;
  endedBy: 'playback' | 'hand' | 'settings' | null;
}

interface StreamPauseData {
  configured: boolean;
  config: Config;
  servers: Server[];
  streams: Stream[];
  targets: Target[];
  episodes: Episode[];
  week: { count: number; minutes: number };
  pauseMinutes: number;
  /** When the server read this. */
  at: string;
}

const MB = 1024 * 1024;
const QUERY = ['streamPause'];
type View = 'overview' | 'settings';

const listOf = (lang: string, names: string[]) =>
  new Intl.ListFormat(lang, { type: 'conjunction' }).format(names);

/** "1 h 20 min", "12 min". */
function minutesText(t: TFunction, minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? t('streamPause.hoursMinutes', { h, m }) : t('streamPause.minutes', { count: m });
}

/**
 * What is held back while people watch, and the rules for it. The address's tab=settings opens the rules:
 * they are a view of the section, as they were a view of the page before.
 */
export function PauseSection({
  tab,
  onTab,
}: {
  tab: 'settings' | undefined;
  onTab: (tab: 'settings' | undefined) => void;
}) {
  const { t } = useTranslation();
  const view: View = tab === 'settings' ? 'settings' : 'overview';
  // Opening the rules moves the focus to Back, and closing them returns it to the button that opened them;
  // coming in by the address (no click) leaves the focus alone.
  const opener = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // The rules are a step in the browser's history, so Back from them is the overview: when they were opened by
  // a click here, closing them steps back instead of stacking a second overview.
  const stepped = useRef(false);
  const setView = (v: View) => {
    moved.current = true;
    if (v === 'overview' && stepped.current) {
      stepped.current = false;
      window.history.back();
      return;
    }
    stepped.current = v === 'settings';
    onTab(v === 'settings' ? 'settings' : undefined);
  };
  const query = useQuery({
    queryKey: QUERY,
    queryFn: () => api<StreamPauseData>('/api/stream-pause'),
    // Streams change by the second; the server also says when something changed.
    refetchInterval: 15_000,
  });
  const failed = useLoadError(query);
  const configured = query.data?.configured;
  useEffect(() => {
    if (!moved.current || !configured) return;
    (view === 'settings' ? back : opener).current?.focus();
  }, [view, configured]);

  return (
    <div className="flex flex-col gap-6">
      {failed.error ? (
        <InlineError
          {...loadError(t, 'streamPause.err.load', failed.error)}
          onRetry={() => void query.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {query.data && query.data.targets.length === 0 ? (
        // Nothing to hold back: no download client and no Tdarr is connected.
        <Card>
          <EmptyState title={t('streamPause.nothing.title')} body={t('streamPause.nothing.body')} />
        </Card>
      ) : query.data ? (
        query.data.configured ? (
          <>
            {view === 'overview' ? (
              <>
                <Answer data={query.data} onSettings={() => setView('settings')} opener={opener} />
                {query.data.streams.length ? <StreamList data={query.data} /> : null}
                <History data={query.data} />
              </>
            ) : (
              <>
                <div>
                  <Button ref={back} variant="ghost" className="-ml-3.5" onClick={() => setView('overview')}>
                    {t('streamPause.back')}
                  </Button>
                </div>
                <Settings data={query.data} />
              </>
            )}
          </>
        ) : (
          // Before it is switched on, the page explains itself and shows the settings to switch it on with.
          <>
            <SetupCard servers={query.data.servers.length} />
            <Settings data={query.data} />
          </>
        )
      ) : failed.error ? null : (
        <div className="flex flex-col gap-6" aria-busy>
          <Skeleton className="h-9 w-56 rounded-full" />
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
          <Skeleton className="h-48 rounded-[var(--radius-card)]" />
        </div>
      )}
    </div>
  );
}

function SetupCard({ servers }: { servers: number }) {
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
        <SectionTitle>{t('streamPause.setup.title')}</SectionTitle>
        <p className="max-w-prose text-sm text-muted">{t('streamPause.setup.body')}</p>
        {servers === 0 ? (
          <p className="max-w-prose text-sm text-warning">{t('streamPause.setup.noServer')}</p>
        ) : null}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ answer

/** What one connection is held at, in a few words: "Paused", "Limited to 5 MB/s", "2 of 3 nodes paused". */
function heldText(t: TFunction, x: Target, lang: string): string {
  const h = x.held;
  if (!h) return '';
  if (h.kind === 'limit') return t('streamPause.held.limit', { speed: formatSpeed(h.set, lang) });
  if (h.kind === 'nodes') {
    const total = x.nodes?.length ?? h.nodes.length;
    return h.nodes.length < total
      ? t('streamPause.held.someNodes', { count: h.nodes.length, total })
      : t('streamPause.held.allNodes', { count: h.nodes.length });
  }
  return t('streamPause.held.pause');
}

/** The answer: what is held back right now and why, with the one action. */
function Answer({
  data,
  onSettings,
  opener,
}: {
  data: StreamPauseData;
  onSettings: () => void;
  opener: React.Ref<HTMLButtonElement>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const client = useQueryClient();
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const on = data.targets.filter((x) => x.status !== 'off');
  const holding = on.filter((x) => x.status === 'holding');
  const waiting = on.filter((x) => x.status === 'waiting');
  const yielded = on.filter((x) => x.status === 'yielded');
  const counting = data.streams.filter((s) => s.countsFor.length).length;
  const names = (list: Target[]) =>
    listOf(
      lang,
      list.map((x) => x.name),
    );
  const resumesAt = waiting
    .map((x) => x.resumesAt)
    .filter((x): x is string => !!x)
    .sort()
    .at(-1);

  const resume = useMutation({
    mutationFn: () => api('/api/stream-pause/resume', { method: 'POST' }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: QUERY });
      toast({ text: t('streamPause.resumedToast') });
      // The button goes away: the focus moves to the answer, which now says what happened.
      requestAnimationFrame(() => box.current?.focus());
    },
  });

  let sentence: string;
  if (!data.config.enabled) sentence = t('streamPause.answer.off');
  else if (!on.length) sentence = t('streamPause.answer.nothingChosen');
  else if (holding.length)
    sentence = t('streamPause.answer.holding', { names: names(holding), count: Math.max(counting, 1) });
  else if (waiting.length)
    sentence = t('streamPause.answer.waiting', {
      names: names(waiting),
      when: resumesAt ? formatRelative(resumesAt, lang) : '',
    });
  else if (yielded.length && counting)
    sentence = t('streamPause.answer.yielded', { names: names(yielded), count: yielded.length });
  else if (data.streams.length)
    sentence = t('streamPause.answer.notCounting', { count: data.streams.length });
  else sentence = t('streamPause.answer.idle', { names: names(on) });

  const errors = on.filter((x) => x.error);
  return (
    <Card className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div ref={box} tabIndex={-1} className="flex max-w-3xl flex-col gap-1.5 outline-none">
          <p className="text-lg font-medium text-pretty sm:text-xl">{sentence}</p>
          <p className="text-sm text-muted">
            {data.week.count
              ? t('streamPause.week', { count: data.week.count, time: minutesText(t, data.week.minutes) })
              : t('streamPause.weekNone')}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {holding.length || waiting.length ? (
            <Button variant="primary" onClick={() => resume.mutate()} busy={resume.isPending}>
              {t('streamPause.resumeNow')}
            </Button>
          ) : null}
          {/* The rules and the off switch are always one click away, whatever is held right now. */}
          <Button
            variant={data.config.enabled || holding.length || waiting.length ? 'ghost' : 'primary'}
            ref={opener}
            onClick={onSettings}
          >
            {t('streamPause.rules')}
          </Button>
        </div>
      </div>
      {resume.isError ? (
        <InlineError
          {...loadError(t, 'streamPause.err.resume', resume.error)}
          onRetry={() => resume.mutate()}
        />
      ) : null}
      {on.length ? (
        <ul className="flex flex-col divide-y divide-border border-t border-border pt-1">
          {on.map((x) => (
            <TargetLine key={x.instanceId} x={x} />
          ))}
        </ul>
      ) : null}
      {errors.length === 0 && holding.length ? (
        <p className="text-xs text-muted">{t('streamPause.onlyOwn')}</p>
      ) : null}
    </Card>
  );
}

function TargetLine({ x }: { x: Target }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  let tone: Tone = 'neutral';
  let state: string;
  if (x.error) {
    tone = 'critical';
    state = t(
      x.error.while === 'resume' ? 'streamPause.state.resumeFailed' : 'streamPause.state.pauseFailed',
    );
  } else if (x.status === 'holding') {
    // Something held back is the point of the page, not a problem: a quiet word with its time.
    state = x.since
      ? `${heldText(t, x, lang)} · ${t('streamPause.state.since', { time: formatClock(x.since, lang) })}`
      : heldText(t, x, lang);
  } else if (x.status === 'waiting') {
    state = `${heldText(t, x, lang)} · ${t('streamPause.state.resumes', { when: x.resumesAt ? formatRelative(x.resumesAt, lang) : '' })}`;
  } else if (x.status === 'yielded' && x.yieldReason) {
    state = t(`streamPause.state.yielded.${x.yieldReason}`);
  } else {
    state =
      x.rule.minStreams > 1
        ? t('streamPause.state.needs', { count: x.counting, min: x.rule.minStreams })
        : t('streamPause.state.idle');
  }
  return (
    <li className="flex items-center gap-3 py-3 last:pb-0">
      <ServiceLogo adapter={x.adapter} name={x.name} size={20} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <span className="truncate text-sm font-medium">{x.name}</span>
        <StateLabel tone={tone} className="whitespace-normal">
          {state}
        </StateLabel>
      </div>
    </li>
  );
}

// ----------------------------------------------------------------- streams

/** What plays now, and which connection each stream counts for. */
function StreamList({ data }: { data: StreamPauseData }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const byId = new Map(data.targets.map((x) => [x.instanceId, x.name]));
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <SectionTitle>{t('streamPause.streams.title')}</SectionTitle>
        <p className="text-xs text-muted">{t('streamPause.streams.help')}</p>
      </div>
      <ul className="divide-y divide-border">
        {data.streams.map((s, n) => (
          <motion.li
            key={`${s.serverId}:${s.title}:${s.user}:${n}`}
            className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            initial={calm ? false : { y: 6, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ ...spring, delay: Math.min(n, 7) * 0.03 }}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium text-pretty">
                {s.title}
                {s.subtitle ? <span className="font-normal text-muted"> · {s.subtitle}</span> : null}
              </span>
              <span className="text-xs text-pretty text-muted">
                {[
                  s.user,
                  s.state === 'paused' ? t('streamPause.streams.paused') : null,
                  s.transcoding ? t('streamPause.streams.converted') : t('streamPause.streams.direct'),
                  s.remote === true
                    ? t('streamPause.streams.outside')
                    : s.remote === false
                      ? t('streamPause.streams.home')
                      : null,
                  s.serverName,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <span className="shrink-0 text-xs text-muted sm:text-right">
              {s.countsFor.length
                ? t('streamPause.streams.countsFor', {
                    names: listOf(
                      i18n.language,
                      s.countsFor.map((id) => byId.get(id) ?? id),
                    ),
                  })
                : t('streamPause.streams.countsForNone')}
            </span>
          </motion.li>
        ))}
      </ul>
    </Card>
  );
}

// ----------------------------------------------------------------- history

const HISTORY_ROWS = 8;

function History({ data }: { data: StreamPauseData }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [all, setAll] = useState(false);
  const list = data.episodes;
  const shown = all ? list : list.slice(0, HISTORY_ROWS);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
  return (
    <Card className="flex flex-col gap-3">
      <SectionTitle>{t('streamPause.history.title')}</SectionTitle>
      {list.length === 0 ? (
        <p className="text-sm text-muted">{t('streamPause.history.empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((ep) => {
            // An open pause runs until the time the page was read.
            const minutes = (Date.parse(ep.end ?? data.at) - Date.parse(ep.start)) / 60_000;
            return (
              <li
                key={ep.start}
                className="flex flex-col gap-0.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <span className="text-sm tabular-nums">
                  {ep.end
                    ? t('streamPause.history.span', {
                        day: day(ep.start),
                        from: formatClock(ep.start, lang),
                        to: formatClock(ep.end, lang),
                      })
                    : t('streamPause.history.since', {
                        day: day(ep.start),
                        from: formatClock(ep.start, lang),
                      })}
                  <span className="text-muted"> · {minutesText(t, Math.max(1, minutes))}</span>
                </span>
                <span className="text-xs text-muted sm:text-right">
                  {[
                    listOf(
                      lang,
                      ep.targets.map((x) => x.name),
                    ),
                    t('streamPause.history.peak', { count: ep.peak }),
                    ep.endedBy === 'hand' ? t('streamPause.history.byHand') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {list.length > HISTORY_ROWS ? (
        <div className="mt-3 border-t border-border pt-2">
          <Button variant="ghost" className="-ml-3.5" aria-expanded={all} onClick={() => setAll(!all)}>
            {all
              ? t('streamPause.history.showFewer')
              : t('streamPause.history.showAll', { count: list.length })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------- settings

const sameConfig = (a: Config, b: Config) => JSON.stringify(a) === JSON.stringify(b);

/** The settings with a rule for every connection, so the form never jumps. */
function fullConfig(data: StreamPauseData, enableAll: boolean): Config {
  const targets: Record<string, Rule> = {};
  for (const x of data.targets) {
    const stored = data.config.targets[x.instanceId];
    targets[x.instanceId] = stored ?? { ...x.rule, enabled: enableAll };
  }
  return { ...data.config, enabled: enableAll || data.config.enabled, targets };
}

function Settings({ data }: { data: StreamPauseData }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const scope = useRef<HTMLDivElement>(null);
  // Before the first switch-on: every connection is suggested.
  const saved = fullConfig(data, false);
  const suggested = data.configured ? null : fullConfig(data, true);
  const [draft, setDraft] = useState<Config | null>(suggested);
  const config = draft ?? saved;
  const dirty = draft !== null && (!data.configured || !sameConfig(draft, saved));
  const edited = data.configured
    ? dirty
    : draft !== null && suggested !== null && !sameConfig(draft, suggested);
  const set = (patch: Partial<Config>) => setDraft({ ...config, ...patch });
  const setRule = (id: string, patch: Partial<Rule>) =>
    set({ targets: { ...config.targets, [id]: { ...config.targets[id]!, ...patch } } });
  const settle = useSettle(scope);
  const invalid =
    !Number.isFinite(config.resumeDelayMinutes) ||
    config.resumeDelayMinutes < 0 ||
    config.resumeDelayMinutes > 120 ||
    Object.values(config.targets).some(
      (r) =>
        !Number.isFinite(r.minStreams) ||
        r.minStreams < 1 ||
        r.minStreams > 20 ||
        !Number.isFinite(r.limitBytes) ||
        r.limitBytes < MB,
    );

  const save = useMutation({
    mutationFn: async (body: Config) => {
      await api('/api/stream-pause/settings', { method: 'PUT', body });
      await client.refetchQueries({ queryKey: QUERY });
    },
    onMutate: () => toast(null),
    onSuccess: () => {
      setDraft(null);
      toast({ text: t(data.configured ? 'streamPause.savedToast' : 'streamPause.enabledToast') });
      settle();
    },
    onError: () => void client.invalidateQueries({ queryKey: QUERY }),
  });

  return (
    <div ref={scope} className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <SectionTitle>{t('streamPause.settings.when')}</SectionTitle>
        {data.configured ? (
          <Toggle
            wide
            label={t('streamPause.settings.enabled')}
            help={t('streamPause.settings.enabledHelp')}
            checked={config.enabled}
            onChange={(enabled) => set({ enabled })}
          />
        ) : null}
        <div className="flex flex-col gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-semibold">{t('streamPause.settings.servers')}</p>
            <p className="text-xs text-muted">{t('streamPause.settings.serversHelp')}</p>
          </div>
          {data.servers.length === 0 ? (
            <p className="text-sm text-muted">{t('streamPause.setup.noServer')}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {data.servers.map((s) => (
                <li key={s.id} className="flex gap-3">
                  <span className="flex h-5 shrink-0 items-center">
                    <ServiceLogo adapter={s.adapter} name={s.name} size={20} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <Toggle
                      wide
                      label={s.name}
                      help={!s.reachable ? t('streamPause.settings.serverDown') : undefined}
                      checked={!config.ignoredServers.includes(s.id)}
                      onChange={(v) =>
                        set({
                          ignoredServers: v
                            ? config.ignoredServers.filter((x) => x !== s.id)
                            : [...config.ignoredServers, s.id],
                        })
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-t border-border pt-4">
          <Toggle
            wide
            label={t('streamPause.settings.countPaused')}
            help={t('streamPause.settings.countPausedHelp')}
            checked={config.countPaused}
            onChange={(countPaused) => set({ countPaused })}
          />
        </div>
        <div className="border-t border-border pt-4">
          <NumberField
            label={t('streamPause.settings.delay')}
            help={t('streamPause.settings.delayHelp')}
            value={config.resumeDelayMinutes}
            min={0}
            max={120}
            unit={t('streamPause.settings.minutesUnit')}
            invalid={
              !Number.isFinite(config.resumeDelayMinutes) ||
              config.resumeDelayMinutes < 0 ||
              config.resumeDelayMinutes > 120
            }
            onChange={(resumeDelayMinutes) => set({ resumeDelayMinutes })}
          />
        </div>
      </Card>

      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <SectionTitle>{t('streamPause.settings.what')}</SectionTitle>
          <p className="max-w-prose text-sm text-muted">{t('streamPause.settings.whatHelp')}</p>
        </div>
        <ul className="flex flex-col divide-y divide-border">
          {data.targets.map((x) => (
            <TargetSettings
              key={x.instanceId}
              target={x}
              rule={config.targets[x.instanceId]!}
              pauseMinutes={data.pauseMinutes}
              onChange={(patch) => setRule(x.instanceId, patch)}
            />
          ))}
        </ul>
        <p className="border-t border-border pt-4 text-xs text-muted">
          {t('streamPause.settings.notSupported')}
        </p>
      </Card>

      <SaveBar
        open={dirty}
        label={t('streamPause.unsaved')}
        saveLabel={data.configured ? t('streamPause.save') : t('streamPause.enable')}
        busy={save.isPending}
        onSave={() => save.mutate(config)}
        blocked={invalid ? t('streamPause.invalid') : undefined}
        scope={scope}
        onDiscard={
          data.configured
            ? () => {
                setDraft(null);
                save.reset();
                settle();
              }
            : undefined
        }
        error={save.isError ? loadError(t, 'streamPause.err.save', save.error) : undefined}
      />
      <LeaveGuard
        when={edited}
        scope={scope}
        stays={(next) =>
          next.pathname === '/delivery' &&
          next.search.view === 'pause' &&
          (!data.configured || next.search.tab === 'settings')
        }
      />
    </div>
  );
}

function TargetSettings({
  target: x,
  rule,
  pauseMinutes,
  onChange,
}: {
  target: Target;
  rule: Rule;
  pauseMinutes: number;
  onChange: (patch: Partial<Rule>) => void;
}) {
  const { t } = useTranslation();
  const nodes = x.nodes ?? [];
  const allNodes = rule.nodes.length === 0;
  const chosen = (name: string) => allNodes || rule.nodes.includes(name);
  const toggleNode = (name: string, v: boolean) => {
    const current = allNodes ? nodes.map((n) => n.name) : rule.nodes;
    const next = v ? [...new Set([...current, name])] : current.filter((n) => n !== name);
    // Every node ticked is "every node", which also covers nodes added later.
    onChange({ nodes: next.length === nodes.length ? [] : next });
  };
  return (
    <li className="flex gap-3 py-4 first:pt-0 last:pb-0">
      <span className="flex h-5 shrink-0 items-center">
        <ServiceLogo adapter={x.adapter} name={x.name} size={20} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <Toggle
          wide
          label={x.name}
          help={t(`streamPause.settings.kindHelp.${x.kind}`)}
          checked={rule.enabled}
          onChange={(enabled) => onChange({ enabled })}
        />
        {rule.enabled ? (
          <div className="flex flex-col gap-4">
            {x.kind === 'downloader' ? (
              <>
                <RadioCards
                  label={t('streamPause.settings.action')}
                  value={rule.action}
                  onChange={(action) => onChange({ action })}
                  options={[
                    {
                      id: 'pause',
                      title: t('streamPause.settings.pause'),
                      body: t('streamPause.settings.pauseHelp', { minutes: pauseMinutes }),
                    },
                    {
                      id: 'limit',
                      title: t('streamPause.settings.limit'),
                      body: t('streamPause.settings.limitHelp'),
                    },
                  ]}
                />
                {rule.action === 'limit' ? (
                  <NumberField
                    label={t('streamPause.settings.limitTo')}
                    value={Math.round(rule.limitBytes / MB)}
                    min={1}
                    max={10000}
                    unit="MB/s"
                    invalid={!Number.isFinite(rule.limitBytes) || rule.limitBytes < MB}
                    onChange={(v) => onChange({ limitBytes: Number.isFinite(v) ? Math.round(v * MB) : NaN })}
                  />
                ) : null}
              </>
            ) : (
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 text-sm font-medium">{t('streamPause.settings.nodes')}</legend>
                {nodes.length ? (
                  <div className="flex flex-wrap gap-x-5">
                    {nodes.map((n) => (
                      <Checkbox
                        key={n.name}
                        label={n.name}
                        checked={chosen(n.name)}
                        onChange={(v) => toggleNode(n.name, v)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted">{t('streamPause.settings.noNodes')}</p>
                )}
                <p className="text-xs text-muted">{t('streamPause.settings.nodesHelp')}</p>
              </fieldset>
            )}
            <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
              <Choice
                label={t('streamPause.settings.streams')}
                value={rule.streams}
                onChange={(streams) => onChange({ streams })}
                options={[
                  ['any', t('streamPause.settings.streamsAny')],
                  ['converted', t('streamPause.settings.streamsConverted')],
                ]}
              />
              <Choice
                label={t('streamPause.settings.place')}
                value={rule.place}
                onChange={(place) => onChange({ place })}
                options={[
                  ['anywhere', t('streamPause.settings.placeAnywhere')],
                  ['outside', t('streamPause.settings.placeOutside')],
                  ['home', t('streamPause.settings.placeHome')],
                ]}
              />
              <NumberField
                label={t('streamPause.settings.minStreams')}
                value={rule.minStreams}
                min={1}
                max={20}
                unit={t('streamPause.settings.streamsUnit', { count: rule.minStreams })}
                invalid={!Number.isFinite(rule.minStreams) || rule.minStreams < 1 || rule.minStreams > 20}
                onChange={(minStreams) => onChange({ minStreams })}
              />
            </div>
            {rule.place !== 'anywhere' ? (
              <p className="max-w-prose text-xs text-muted">{t('streamPause.settings.placeHelp')}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}
