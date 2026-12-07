// Watching › Delivery: how playback reaches people. Bandwidth against the upload, streams at once by delivery
// method, the busiest hours of the week, what each person moved, and Pause while streaming as a section.
// Admins only. A rate the server does not report is never a zero: it is named, and left out.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { NEARLY_FULL } from '@wardarr/core';
import type { TFunction } from 'i18next';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Heatmap, RankedBars, SegmentBar, StackedArea, tint } from '../components/charts';
import { BIG_NUMBER, InstanceChips, Odometer, PageHeader } from '../components/dash';
import { useCapabilityTabs } from '../components/nav/state';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  NumberField,
  SectionTitle,
  Skeleton,
  Tabs,
  tabId,
  useLoadError,
} from '../components/ui';
import { ApiError, api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBitrate, formatBytes, formatClock, formatDuration } from '../lib/format';
import { PauseSection } from './StreamPause';

type View = 'bandwidth' | 'moved' | 'pause';

interface Bucket {
  from: string;
  away: number | null;
  home: number | null;
  unplaced: number | null;
  load: number | null;
  loadAt: number | null;
  direct: number | null;
  repackaged: number | null;
  converted: number | null;
  peakStreams: number;
  atMost: boolean;
  /** With several upload lines: the fullest line's share of its own speed. */
  worst: number | null;
}

interface Server {
  id: string;
  name: string;
  adapter: string;
  reportsRate: boolean;
  streams: boolean;
  uplinkKbps: number | null;
}

interface Report {
  days: number;
  since: string;
  bucketHours: number;
  server: string | null;
  servers: Server[];
  silentRate: string[];
  uplink: { kbps: number | null; shared: number | null; missing: string[]; lines: number };
  exactFrom: string | null;
  buckets: Bucket[];
  usualKbps: number | null;
  streamMinutes: number;
  load: {
    peakKbps: number | null;
    peakAt: number | null;
    peakTotalKbps: number | null;
    knownFrom: string | null;
    /** The hours before this show averages only; null when none in the range do. */
    averageOnlyUntil: string | null;
    atMost: boolean;
    /** What the share and the room are measured against: the upload, or the fullest line of several. */
    limitKbps: number | null;
    line: string[] | null;
    share: number | null;
    more: number | null;
    nearFullHours: number;
    nearFullTimes: number;
    spells: Array<{ from: number; hours: number; share: number; fromAt: string; toAt: string }>;
  };
  peakStreams: { streams: number; at: number | null; atMost: boolean };
  week: Array<Array<number | null>>;
  busiest: { weekday: number; hour: number; streams: number; times: number } | null;
  places: { home: number; outside: number; unknown: number };
  placeSilent: string[];
  held: Array<{ from: string; to: string | null; names: string[] }>;
  heldFrom: string | null;
  sampleKeepDays: number;
}

interface Person {
  viewerId: number | null;
  name: string;
  plays: number;
  playedMs: number;
  bytes: number;
  measuredBytes: number;
  estimatedBytes: number;
  unknownPlays: number;
  /** Imported plays that do not say how long they were watched. */
  noTimePlays: number;
}

interface Moved {
  days: number;
  people: Person[];
  others: { people: number; bytes: number; plays: number };
  total: Omit<Person, 'viewerId' | 'name'>;
  where: Array<{
    place: 'home' | 'outside' | 'unknown';
    plays: number;
    playedMs: number;
    bytes: number;
    estimatedBytes: number;
    unknownPlays: number;
  }>;
  measuredFrom: string | null;
  places: { home: number; outside: number; unknown: number };
  placeSilent: string[];
  /** Days of plays Wardarr keeps; null when it keeps them all. */
  keptDays: number | null;
}

interface UplinkSettings {
  settings: { uplinkKbps: number | null; servers: Record<string, number> };
  servers: Array<{ id: string; name: string; adapter: string }>;
}

const RANGES = [7, 30, 90, 365] as const;
const tz = () => -new Date().getTimezoneOffset();
const HOUR_MS = 3_600_000;

type Go = (patch: { view?: View; range?: number; server?: string | null; tab?: 'settings' | null }) => void;

export function DeliveryPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/delivery' });
  const navigate = useNavigate({ from: '/delivery' });
  // Pause while streaming works with a download client alone: without a media server it is the whole page.
  const caps = useCapabilityTabs();
  // Until the capabilities are known the page does not guess: a guess would flash Bandwidth to someone who
  // has no media server.
  const noMediaServer =
    caps.isSuccess && !!caps.data.capabilities && !caps.data.capabilities.includes('sessions');
  const unknown = !caps.isSuccess && !caps.isError && search.view !== 'pause';
  const view: View = noMediaServer ? 'pause' : (search.view ?? 'bandwidth');
  // "Pause while streaming" does not fit beside two other pills on a phone.
  const phone = useMedia('(max-width: 430px)');
  const days = search.range ?? 30;
  const go: Go = (patch) =>
    void navigate({
      search: (s) => {
        const next = { ...s };
        if (patch.view !== undefined) {
          next.view = patch.view === 'bandwidth' ? undefined : patch.view;
          next.tab = undefined;
        }
        if (patch.range !== undefined)
          next.range = patch.range === 30 ? undefined : (patch.range as 7 | 90 | 365);
        if (patch.server !== undefined) next.server = patch.server ?? undefined;
        if (patch.tab !== undefined) next.tab = patch.tab ?? undefined;
        return next;
      },
      // Opening or closing the pause rules is a step Back can undo; range, server and view are not.
      replace: patch.tab === undefined,
    });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.delivery')}
        intro={t(
          view === 'pause'
            ? 'streamPause.intro'
            : view === 'moved'
              ? 'delivery.introMoved'
              : 'delivery.intro',
        )}
      />
      {noMediaServer ? null : (
        <Tabs
          variant="pills"
          label={t('delivery.views')}
          panel="delivery-view"
          names={{ pause: t('delivery.view.pause') }}
          value={view}
          onChange={(v) => go({ view: v })}
          options={[
            ['bandwidth', t('delivery.view.bandwidth')],
            ['moved', t('delivery.view.moved')],
            ['pause', t(phone ? 'delivery.view.pauseShort' : 'delivery.view.pause')],
          ]}
        />
      )}
      <div
        role="tabpanel"
        id="delivery-view"
        aria-labelledby={noMediaServer ? undefined : tabId('delivery-view', view)}
        aria-label={noMediaServer ? t('delivery.view.pause') : undefined}
        className="flex flex-col gap-6"
      >
        {unknown ? (
          <ViewSkeleton />
        ) : view === 'bandwidth' ? (
          <Bandwidth days={days} server={search.server} go={go} />
        ) : view === 'moved' ? (
          <MovedView days={days} server={search.server} go={go} />
        ) : (
          <PauseSection tab={search.tab} onTab={(tab) => go({ tab: tab ?? null })} />
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ shared

/** "Sat 14 Jun" in the viewer's language, for a chart's readout. */
const dayName = (d: Date, lang: string) =>
  new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short' }).format(d);

/** The hour (since 1970) in a sentence: "Saturday, June 14, 8:00 PM", written out so abbreviations do not pile up. */
const hourName = (hour: number, lang: string) =>
  `${new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(hour * HOUR_MS))}, ${formatClock(hour * HOUR_MS, lang)}`;

/** Whether a media query holds now, and keeps holding as the window changes. */
function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', notify);
      return () => m.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

const percent = (share: number, lang: string) =>
  new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 }).format(share);

const number = (n: number, lang: string, digits = 1) =>
  new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(n);

function RangeChoice({ days, go }: { days: number; go: Go }) {
  const { t } = useTranslation();
  // "365 days" does not fit beside three others on a phone: "365 d" does.
  const phone = useMedia('(max-width: 430px)');
  return (
    <Choice
      hideLabel
      label={t('delivery.range.label')}
      value={String(days)}
      onChange={(v) => go({ range: Number(v) })}
      options={RANGES.map((d) => [
        String(d),
        t(phone ? 'delivery.range.short' : 'delivery.range.days', { count: d }),
      ])}
    />
  );
}

/** A quiet link to another page about the same streams. */
function PageLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="-mx-1 inline-flex min-h-8 items-center rounded px-1 text-sm font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      {children}
    </Link>
  );
}

function ViewSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <Skeleton className="h-48 rounded-[var(--radius-card)]" />
      <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      <Skeleton className="h-72 rounded-[var(--radius-card)]" />
    </div>
  );
}

// --------------------------------------------------------------- bandwidth

function Bandwidth({ days, server, go }: { days: number; server: string | undefined; go: Go }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['delivery', days, server ?? null, tz()],
    queryFn: () =>
      api<Report>(
        `/api/delivery?days=${days}&tz=${tz()}${server ? `&server=${encodeURIComponent(server)}` : ''}`,
      ),
    // A new range keeps the old numbers on screen until the new ones are in.
    placeholderData: (prev) => prev,
    staleTime: 60_000,
    // The hour in progress is the one that moves.
    refetchInterval: 300_000,
  });
  const failed = useLoadError(q);
  // A server that is no longer connected: show all of them instead of an error.
  const gone = q.error instanceof ApiError && q.error.status === 404 && !!server;
  useEffect(() => {
    if (gone) go({ server: null });
  }, [gone, go]);
  const r = q.data;
  if (!r)
    return failed.error && !gone ? (
      <InlineError
        {...loadError(t, 'delivery.errors.load', failed.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    ) : (
      <ViewSkeleton />
    );
  return (
    <div className="flex flex-col gap-6" aria-busy={q.isPlaceholderData || undefined}>
      {q.isError && !gone ? (
        <InlineError
          message={t('delivery.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : null}
      <Answer r={r} days={days} go={go} updating={q.isPlaceholderData} />
      {r.streamMinutes > 0 ? (
        <>
          {r.usualKbps !== null ? (
            <>
              {/* The arrow-key hint is said once, under the first chart. */}
              <UploadCard r={r} hint />
              <BandwidthCard r={r} />
            </>
          ) : null}
          <AtOnceCard r={r} hint={r.usualKbps === null} />
          <WeekCard r={r} />
          <Caveats r={r} />
        </>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ answer

function Answer({ r, days, go, updating }: { r: Report; days: number; go: Go; updating: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const load = r.load;
  // With separate connections the answer is about the fullest one: its speed, not the sum.
  const uplink = load.limitKbps ?? r.uplink.kbps;
  const upTo = (v: string, atMost: boolean) => (atMost ? t('delivery.upTo', { value: v }) : v);
  const peak = load.peakKbps !== null ? upTo(formatBitrate(load.peakKbps, lang), load.atMost) : null;
  const when = load.peakAt !== null ? hourName(load.peakAt, lang) : '';
  const names = new Intl.ListFormat(lang, { type: 'conjunction' });
  const date = (iso: string) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso));

  let big: string | null = null;
  let caption: string | null = null;
  let sentence: string;
  let more: string | null = null;
  // What changes the answer without being the answer: a server that says no rate, hours kept only as averages.
  const extra: string[] = [];
  if (r.streamMinutes === 0) {
    sentence = t('delivery.answer.none', { count: days });
    more = t('delivery.answer.noneBody');
  } else if (r.usualKbps === null) {
    // A server that is switched off or gone is not listed, so there may be no name to give.
    sentence =
      r.silentRate.length === 0
        ? t('delivery.answer.silentNone')
        : t(r.silentRate.length > 1 ? 'delivery.answer.silentMany' : 'delivery.answer.silent', {
            names: new Intl.ListFormat(lang, { type: 'conjunction' }).format(r.silentRate),
          });
    more = t('delivery.answer.silentBody');
  } else if (load.peakKbps === null) {
    // Streams with a rate, but only hours folded before the busiest minute was kept.
    sentence = t('delivery.answer.noPeak');
    more = t('delivery.answer.noPeakBody', { usual: formatBitrate(r.usualKbps, lang) });
  } else if (load.peakKbps === 0) {
    // Everything stayed at home: no "busiest time" and no room to count, only what could hide the outside.
    sentence = t('delivery.answer.nothingLeft', { count: days });
    more = t('delivery.bw.allHome');
  } else if (uplink !== null && load.more !== null && load.share !== null) {
    const usual = formatBitrate(r.usualKbps, lang);
    const free = uplink - load.peakKbps;
    // A peak that adds up several servers is at most that high: the room is at least what is said.
    if (load.more > 0) {
      big = `${load.more}${load.atMost ? '+' : ''}`;
      caption = t(load.atMost ? 'delivery.answer.moreAtLeast' : 'delivery.answer.more', {
        count: load.more,
        usual,
      });
    } else if (free > 0) {
      // Not a cold "0 more streams": what was free, and that it is less than one more stream.
      big = formatBitrate(free, lang);
      caption = t(load.atMost ? 'delivery.answer.freeAtLeast' : 'delivery.answer.free', { usual });
    }
    sentence =
      free <= 0 && !load.atMost
        ? t('delivery.answer.full', { when, peak, uplink: formatBitrate(uplink, lang) })
        : t('delivery.answer.busiest', {
            when,
            peak,
            percent: upTo(percent(load.share, lang), load.atMost),
            uplink: formatBitrate(uplink, lang),
          });
  } else {
    big = peak;
    caption = t('delivery.answer.peak', { when });
    sentence =
      r.uplink.missing.length > 0
        ? t('delivery.answer.setUplinkFor', { names: names.format(r.uplink.missing) })
        : t('delivery.answer.setUplink');
  }
  if (r.usualKbps !== null && r.silentRate.length > 0)
    extra.push(
      t('delivery.answer.silentSome', { names: names.format(r.silentRate), count: r.silentRate.length }),
    );
  if (r.usualKbps !== null && load.averageOnlyUntil)
    extra.push(t('delivery.answer.before', { date: date(load.averageOnlyUntil) }));
  // Several connections: the answer is about the fullest, and says which.
  if (r.uplink.lines > 1 && load.line && load.line.length > 0 && load.peakKbps !== 0)
    extra.push(t('delivery.answer.line', { names: names.format(load.line), count: r.uplink.lines }));
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 max-w-3xl flex-col gap-1.5">
          {big !== null ? (
            <>
              <Odometer text={big} className={BIG_NUMBER} />
              <span className="text-sm text-muted">{caption}</span>
            </>
          ) : null}
          <p
            className={
              big !== null ? 'text-base font-medium text-balance' : 'text-lg font-medium text-balance'
            }
          >
            {sentence}
          </p>
          {more ? <p className="text-sm text-pretty text-muted">{more}</p> : null}
          {extra.map((line) => (
            <p key={line} className="text-sm text-pretty text-muted">
              {line}
            </p>
          ))}
        </div>
        <div className="flex max-w-full min-w-0 items-center gap-3 sm:shrink-0">
          <span role="status" className="text-sm text-muted empty:hidden">
            {updating ? t('delivery.range.updating') : ''}
          </span>
          <RangeChoice days={days} go={go} />
        </div>
      </div>
      {r.servers.length > 1 ? (
        <InstanceChips
          label={t('delivery.servers')}
          current={r.server ?? 'all'}
          onPick={(id) => go({ server: id === 'all' ? null : id })}
          items={[
            { id: 'all', name: t('delivery.allServers'), tone: 'neutral' },
            ...r.servers.map((s) => ({
              id: s.id,
              name: s.name,
              adapter: s.adapter,
              tone: 'neutral' as const,
            })),
          ]}
        />
      ) : null}
      <UplinkSetting r={r} />
    </Card>
  );
}

/** The upload speed, which the headroom is measured against. Open while it is not set. */
function UplinkSetting({ r }: { r: Report }) {
  const { t } = useTranslation();
  const set =
    r.uplink.kbps !== null || r.uplink.shared !== null || r.servers.some((s) => s.uplinkKbps !== null);
  // Open on arrival while nothing is set. Saving must not fold it away under the person's hands, so the
  // first answer stays: the state is read once.
  const [openAtFirst] = useState(!set);
  const title = set ? t('delivery.uplink.change') : t('delivery.uplink.set');
  return (
    <Disclosure title={title} defaultOpen={openAtFirst}>
      <UplinkForm servers={r.servers} />
    </Disclosure>
  );
}

/** kbit/s as Mbit/s, kept to what was typed: 1500 is 1.5, not 2. */
const mbit = (kbps: number | null | undefined) => (kbps ? kbps / 1000 : NaN);

function UplinkForm({ servers }: { servers: Server[] }) {
  const stored = useQuery({
    queryKey: ['deliverySettings'],
    queryFn: () => api<UplinkSettings>('/api/delivery/settings'),
  });
  const settings = stored.data?.settings;
  if (!settings) return <Skeleton className="mt-3 h-24 rounded-lg" />;
  return <UplinkFields servers={servers} settings={settings} />;
}

function UplinkFields({ servers, settings }: { servers: Server[]; settings: UplinkSettings['settings'] }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<{ all: number; servers: Record<string, number> } | null>(null);
  const value = draft ?? {
    // With one server there is one speed: the one that applies, which may be stored as the server's own.
    all: mbit(
      servers.length === 1 ? (settings.servers[servers[0]!.id] ?? settings.uplinkKbps) : settings.uplinkKbps,
    ),
    servers: Object.fromEntries(servers.map((s) => [s.id, mbit(settings.servers[s.id])])),
  };
  // A decimal is fine (1.5 Mbit/s): the server keeps whole kbit/s.
  const valid = (v: number) => Number.isNaN(v) || (v >= 1 && v <= 100_000);
  const ok = valid(value.all) && Object.values(value.servers).every(valid);
  const body = {
    uplinkKbps: Number.isNaN(value.all) ? null : Math.round(value.all * 1000),
    // With one server there is one line: a speed of its own would hide the one shown.
    servers: Object.fromEntries(
      (servers.length > 1 ? Object.entries(value.servers) : [])
        .filter(([, v]) => !Number.isNaN(v))
        .map(([id, v]) => [id, Math.round(v * 1000)]),
    ),
  };
  const form = useRef<HTMLFormElement>(null);
  // Focus stays in the form after Save or Discard (their buttons go away or turn off).
  const refocus = () => form.current?.querySelector('input')?.focus();
  const save = useMutation({
    mutationFn: (b: typeof body) => api('/api/delivery/settings', { method: 'PUT', body: b }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      setDraft(null);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['delivery'] }),
        client.invalidateQueries({ queryKey: ['deliverySettings'] }),
      ]);
      toast({ text: t('delivery.uplink.saved') });
      refocus();
    },
  });
  const dirty = draft !== null;
  const invalid = t('delivery.uplink.invalid');
  return (
    <form
      ref={form}
      className="mt-3 flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) save.mutate(body);
      }}
    >
      <p className="max-w-prose text-sm text-muted">{t('delivery.uplink.help')}</p>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
        <NumberField
          label={t(servers.length > 1 ? 'delivery.uplink.all' : 'delivery.uplink.one')}
          value={value.all}
          min={1}
          max={100_000}
          unit="Mbit/s"
          step="any"
          invalid={valid(value.all) ? false : invalid}
          onChange={(all) => setDraft({ ...value, all })}
        />
        {servers.length > 1
          ? servers.map((s) => (
              <NumberField
                key={s.id}
                label={t('delivery.uplink.server', { name: s.name })}
                value={value.servers[s.id] ?? NaN}
                min={1}
                max={100_000}
                unit="Mbit/s"
                step="any"
                placeholder={t('delivery.uplink.same')}
                invalid={valid(value.servers[s.id] ?? NaN) ? false : invalid}
                onChange={(v) => setDraft({ ...value, servers: { ...value.servers, [s.id]: v } })}
              />
            ))
          : null}
      </div>
      {servers.length > 1 ? (
        <p className="max-w-prose text-sm text-muted">{t('delivery.uplink.servers')}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" busy={save.isPending} disabled={!dirty || !ok}>
          {t('delivery.uplink.save')}
        </Button>
        {dirty ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setDraft(null);
              refocus();
            }}
          >
            {t('delivery.uplink.discard')}
          </Button>
        ) : null}
      </div>
      {save.isError ? (
        <InlineError
          {...loadError(t, 'delivery.uplink.error', save.error)}
          onRetry={() => save.mutate(body)}
        />
      ) : null}
    </form>
  );
}

// ------------------------------------------------------------------ charts

/** The name of a bucket for the readout, and a short one for the time axis. */
function bucketNames(b: Bucket, hours: number, lang: string): { label: string; tick: string } {
  const start = new Date(b.from);
  if (hours >= 24) {
    const day = dayName(start, lang);
    return {
      label: day,
      tick: new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(start),
    };
  }
  const end = new Date(start.getTime() + hours * HOUR_MS);
  return {
    // A dot between the day and the hours: in German the day already ends in an abbreviation point.
    label: `${dayName(start, lang)} · ${formatClock(start, lang)}–${formatClock(end, lang)}`,
    // Day and month on every tick: a week by the hour spans days, and a bare clock time does not say which.
    tick: `${new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(start)}, ${formatClock(start, lang)}`,
  };
}

function BandwidthCard({ r }: { r: Report }) {
  // The arrow-key hint is said under the first chart only (see Bandwidth).
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const days = r.buckets.map((b) => ({
    key: b.from,
    ...bucketNames(b, r.bucketHours, lang),
    values: [b.away, b.home, b.unplaced],
  }));
  // The share of what was sent that never touched the upload.
  let home = 0;
  let away = 0;
  for (const b of r.buckets) {
    home += b.home ?? 0;
    away += b.away ?? 0;
  }
  const stays = home + away > 0 ? home / (home + away) : null;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('delivery.bw.title')}</SectionTitle>
      <p className="-mt-2 text-sm text-pretty">
        {stays !== null && stays > 0
          ? t('delivery.bw.finding', { percent: percent(stays, lang) })
          : t('delivery.bw.findingNone')}
      </p>
      <StackedArea
        days={days}
        series={[
          { key: 'away', label: t('delivery.bw.away'), color: tint('accent', 100) },
          { key: 'home', label: t('delivery.bw.home'), color: tint('neutral', 30) },
          { key: 'unplaced', label: t('delivery.bw.unplaced'), color: tint('neutral', 55), hatched: true },
        ]}
        label={t('delivery.bw.label')}
        height={220}
        format={(n) => formatBitrate(n, lang)}
        axisFormat={(n) => bitrateAxis(n, lang)}
        noRecord={t('delivery.bw.noRecord')}
        gapNote={t('delivery.bw.gap')}
        startNote={(d) => t('delivery.bw.start', { day: d })}
        dayHeading={t('delivery.bw.time')}
      />
    </Card>
  );
}

/** What the upload carried: the streams that leave the network, against the upload speed. */
function UploadCard({ r, hint = false }: { r: Report; hint?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const uplink = r.uplink.kbps;
  const days = r.buckets.map((b) => ({
    key: b.from,
    ...bucketNames(b, r.bucketHours, lang),
    // What leaves the network: places that are not known count as leaving, as in the answer above.
    values: [b.away === null && b.unplaced === null ? null : (b.away ?? 0) + (b.unplaced ?? 0)],
  }));
  // How full a bucket was: its busiest minute against the upload, or with several connections the fullest one.
  const fill = (b: Bucket) =>
    r.uplink.lines > 1 ? b.worst : b.load !== null && uplink !== null ? b.load / uplink : null;
  const near = (b: Bucket) => {
    const f = fill(b);
    return f !== null && f >= NEARLY_FULL;
  };
  // Dots on the line where it was nearly full; held-back runs as bucket ranges.
  const marks = r.buckets.map(near);
  const width = r.bucketHours * HOUR_MS;
  const bands = r.held
    .map((h) => {
      const from = Date.parse(h.from);
      // A pause that is still on runs to the end of the range.
      const to = h.to ? Date.parse(h.to) : Number.POSITIVE_INFINITY;
      const first = r.buckets.findIndex((b) => Date.parse(b.from) + width > from);
      let lastIndex = -1;
      r.buckets.forEach((b, i) => {
        if (Date.parse(b.from) <= to) lastIndex = i;
      });
      return { from: first, to: lastIndex };
    })
    .filter((b) => b.from >= 0 && b.to >= b.from);
  const unit = r.bucketHours === 1 ? 'hour' : r.bucketHours === 24 ? 'day' : 'six';
  const last = r.load.spells[0];
  // The Answer above says when it was fullest; this says only how often it came near, and when last.
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('delivery.up.title')}</SectionTitle>
      <p className="-mt-2 text-sm text-pretty">
        {uplink === null
          ? t('delivery.up.noUplink')
          : last
            ? t('delivery.up.times', {
                count: r.load.nearFullTimes,
                span: t('delivery.up.hours', { count: r.load.nearFullHours }),
                when: hourName(last.from + last.hours - 1, lang),
              })
            : t('delivery.answer.never', { count: r.days })}
      </p>
      <StackedArea
        days={days}
        series={[{ key: 'load', label: t('delivery.up.average'), color: tint('accent', 100) }]}
        line={{
          label: t(`delivery.up.line.${unit}`),
          values: r.buckets.map((b) => b.load),
          marks: uplink === null ? undefined : marks,
          markLabel: t('delivery.up.nearly'),
          // In words and in the table: how full it was, as the dot on the line cannot say it.
          markDetail: (i) => {
            const b = r.buckets[i];
            const f = b ? fill(b) : null;
            return f === null
              ? t('delivery.up.nearly')
              : t(r.uplink.lines > 1 ? 'delivery.up.nearlyLine' : 'delivery.up.nearlyOf', {
                  percent: percent(f, lang),
                  limit: formatBitrate(uplink ?? 0, lang),
                });
          },
        }}
        limit={
          uplink === null
            ? undefined
            : {
                value: uplink,
                label: t('delivery.up.uplink', { value: formatBitrate(uplink, lang) }),
                offScale: t('delivery.up.offScale'),
              }
        }
        bands={bands}
        bandsLabel={t('delivery.up.held')}
        label={t('delivery.up.label')}
        height={240}
        format={(n) => formatBitrate(n, lang)}
        axisFormat={(n) => bitrateAxis(n, lang)}
        noRecord={t('delivery.bw.noRecord')}
        caption={hint ? t('delivery.bw.hint') : undefined}
        gapNote={t('delivery.bw.gap')}
        startNote={(d) => t('delivery.bw.start', { day: d })}
        dayHeading={t('delivery.bw.time')}
      />
    </Card>
  );
}

/** A bit rate on the axis: a bare zero, not "0 kbit/s". */
const bitrateAxis = (n: number, lang: string) => (n === 0 ? '0' : formatBitrate(n, lang));
function AtOnceCard({ r, hint = false }: { r: Report; hint?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const days = r.buckets.map((b) => ({
    key: b.from,
    ...bucketNames(b, r.bucketHours, lang),
    values: [b.converted, b.repackaged, b.direct],
  }));
  const count = (n: number) => number(n, lang, n < 10 ? 1 : 0);
  const peak = r.peakStreams;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('delivery.once.title')}</SectionTitle>
      <p className="-mt-2 text-sm text-pretty">
        {peak.at !== null
          ? t(peak.atMost ? 'delivery.once.findingAtMost' : 'delivery.once.finding', {
              count: peak.streams,
              when: hourName(peak.at, lang),
            })
          : t('delivery.once.none')}
      </p>
      <StackedArea
        days={days}
        series={[
          { key: 'converted', label: t('delivery.once.converted'), color: tint('accent', 100) },
          {
            key: 'repackaged',
            label: t('delivery.once.repackaged'),
            color: tint('neutral', 55),
            hatched: true,
          },
          { key: 'direct', label: t('delivery.once.direct'), color: tint('neutral', 30) },
        ]}
        line={{
          label: t('delivery.once.line'),
          // The most streams at once in each period: the finding above, where it can be seen. A period with no
          // record is a gap.
          values: r.buckets.map((b) =>
            b.peakStreams > 0 || b.converted !== null || b.repackaged !== null || b.direct !== null
              ? b.peakStreams
              : null,
          ),
        }}
        label={t('delivery.once.label')}
        height={200}
        format={(n) => t('delivery.once.streams', { count: Math.round(n * 10) / 10, formatted: count(n) })}
        axisFormat={(n) => count(n)}
        noRecord={t('delivery.once.noRecord')}
        caption={hint ? t('delivery.bw.hint') : undefined}
        gapNote={t('delivery.once.gap')}
        startNote={(d) => t('delivery.bw.start', { day: d })}
        dayHeading={t('delivery.bw.time')}
      />
      <div>
        <PageLink to="/converted-streams">{t('delivery.once.why')}</PageLink>
      </div>
    </Card>
  );
}

function WeekCard({ r }: { r: Report }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  // Labels like "12:00 AM" need room: a phone gets one every eight hours. It follows the window as it changes.
  const narrow = useMedia('(max-width: 640px)');
  const b = r.busiest;
  if (!b) return null;
  // 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Date(2024, 0, 1 + i).toLocaleDateString(lang, { weekday: 'short' }),
  );
  const longDays = Array.from({ length: 7 }, (_, i) =>
    new Date(2024, 0, 1 + i).toLocaleDateString(lang, { weekday: 'long' }),
  );
  const hour = (h: number) => formatClock(new Date(2024, 0, 1, h % 24), lang);
  const streams = (n: number) => t('delivery.week.streams', { count: n, formatted: number(n, lang) });
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('delivery.week.title')}</SectionTitle>
      <Heatmap
        summary={t(r.peakStreams.atMost ? 'delivery.week.summaryAtMost' : 'delivery.week.summary', {
          day: longDays[b.weekday],
          from: hour(b.hour),
          to: hour(b.hour + 1),
          streams: streams(b.streams),
          count: b.times,
        })}
        rows={weekdays}
        columns={24}
        values={r.week}
        unseenLegend={t('delivery.week.unseenLegend')}
        unseen={(row, col) =>
          t('delivery.week.unseen', { day: longDays[row], from: hour(col), to: hour(col + 1) })
        }
        label={t('delivery.week.label')}
        caption={t('delivery.week.hourOfDay')}
        cellLabel={(row, col, value) =>
          t('delivery.week.cell', {
            day: longDays[row],
            from: hour(col),
            to: hour(col + 1),
            streams: streams(value),
          })
        }
        // No label at the right edge: "12:00 AM" there would run into the one before it.
        columnTicks={(narrow ? [0, 8, 16] : [0, 6, 12, 18]).map((h): [number, string] => [h, hour(h)])}
        less={t('delivery.week.less')}
        more={t('delivery.week.more')}
      />
    </Card>
  );
}

/** Everything the numbers do not say by themselves, folded once. */
function Caveats({ r }: { r: Report }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const date = (iso: string) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso));
  const notes: string[] = [
    t('delivery.notes.rate'),
    t('delivery.notes.home'),
    t('delivery.notes.nearly'),
    t('delivery.notes.peak', { count: r.sampleKeepDays }),
  ];
  if (r.servers.length > 1) notes.push(t('delivery.notes.several'));
  if (r.uplink.lines > 1) notes.push(t('delivery.notes.lines'));
  // A server that says no rate, and hours that keep averages only, are said in the answer: not again here.
  if (r.heldFrom) notes.push(t('delivery.notes.heldFrom', { date: date(r.heldFrom) }));
  if (r.days >= 90) notes.push(t('delivery.notes.dst'));
  notes.push(t('delivery.notes.idle'));
  return (
    <Disclosure title={t('delivery.notes.title')}>
      <ul className="mt-2 flex max-w-prose list-disc flex-col gap-1.5 pl-5 text-sm text-pretty text-muted">
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </Disclosure>
  );
}

// ------------------------------------------------------------- data moved

function MovedView({ days, server, go }: { days: number; server: string | undefined; go: Go }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const q = useQuery({
    queryKey: ['deliveryMoved', days, server ?? null, tz()],
    queryFn: () =>
      api<Moved>(
        `/api/delivery/moved?days=${days}&tz=${tz()}${server ? `&server=${encodeURIComponent(server)}` : ''}`,
      ),
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  // The media servers, for the filter; the same list the upload form uses.
  const servers = useQuery({
    queryKey: ['deliverySettings'],
    queryFn: () => api<UplinkSettings>('/api/delivery/settings'),
    staleTime: 60_000,
  }).data?.servers;
  const gone = q.error instanceof ApiError && q.error.status === 404 && !!server;
  useEffect(() => {
    if (gone) go({ server: null });
  }, [gone, go]);
  const m = q.data;
  if (!m)
    return failed.error && !gone ? (
      <InlineError
        {...loadError(t, 'delivery.errors.moved', failed.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    ) : (
      <ViewSkeleton />
    );
  const total = m.total;
  const names = new Intl.ListFormat(lang, { type: 'conjunction' });
  const shareOf = (bytes: number) => (total.bytes > 0 ? percent(bytes / total.bytes, lang) : '');
  // When every byte is an estimate, one line says so: not "100% estimated" under every person.
  const allEstimated = total.bytes > 0 && total.estimatedBytes >= total.bytes;
  const known = m.where.filter((w) => w.place !== 'unknown');
  const placeLabel: Record<string, string> = {
    home: t('delivery.moved.home'),
    outside: t('delivery.moved.outside'),
    unknown: t('delivery.moved.unknown'),
  };
  return (
    <div className="flex flex-col gap-6" aria-busy={q.isPlaceholderData || undefined}>
      {q.isError && !gone ? (
        <InlineError
          message={t('delivery.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : null}
      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 max-w-3xl flex-col gap-1.5">
            {total.plays === 0 ? (
              <p className="text-lg font-medium text-balance">{t('delivery.moved.none', { count: days })}</p>
            ) : total.bytes > 0 ? (
              <>
                <Odometer text={formatBytes(total.bytes, lang)} className={BIG_NUMBER} />
                <span className="text-sm text-muted">
                  {t('delivery.moved.caption', { count: days, plays: total.plays })}
                </span>
                <p className="text-base font-medium text-balance">
                  {allEstimated
                    ? t('delivery.moved.estimateAll')
                    : total.estimatedBytes > 0
                      ? t('delivery.moved.estimate', { percent: shareOf(total.estimatedBytes) })
                      : total.unknownPlays > 0
                        ? t('delivery.moved.measuredSome', { count: total.unknownPlays })
                        : t('delivery.moved.measured')}
                  {/* An estimate is no reason to stay quiet about the plays that have no rate at all. */}
                  {total.unknownPlays > 0 && (allEstimated || total.estimatedBytes > 0)
                    ? ` ${t('delivery.moved.alsoUnknown', { count: total.unknownPlays })}`
                    : ''}
                </p>
                {total.noTimePlays > 0 ? (
                  <p className="text-sm text-pretty text-muted">
                    {t('delivery.moved.noTimePlays', { count: total.noTimePlays })}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-lg font-medium text-balance">{t('delivery.moved.noRate')}</p>
            )}
            {m.keptDays !== null && days > m.keptDays ? (
              <p className="text-sm text-pretty text-muted">
                {t('delivery.moved.shortHistory', { count: m.keptDays })}
              </p>
            ) : null}
          </div>
          <div className="flex max-w-full min-w-0 items-center gap-3 sm:shrink-0">
            <span role="status" className="text-sm text-muted empty:hidden">
              {q.isPlaceholderData ? t('delivery.range.updating') : ''}
            </span>
            <RangeChoice days={days} go={go} />
          </div>
        </div>
        {servers && servers.length > 1 ? (
          <InstanceChips
            label={t('delivery.servers')}
            current={server ?? 'all'}
            onPick={(id) => go({ server: id === 'all' ? null : id })}
            items={[
              { id: 'all', name: t('delivery.allServers'), tone: 'neutral' },
              ...servers.map((s) => ({
                id: s.id,
                name: s.name,
                adapter: s.adapter,
                tone: 'neutral' as const,
              })),
            ]}
          />
        ) : null}
        {total.plays > 0 ? (
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <p className="text-sm font-medium">
              {known.length === 0
                ? t('delivery.moved.noPlace')
                : t('delivery.moved.where', {
                    home: shareOf(m.where.find((w) => w.place === 'home')?.bytes ?? 0),
                    outside: shareOf(m.where.find((w) => w.place === 'outside')?.bytes ?? 0),
                  })}
            </p>
            {total.bytes > 0 ? (
              <SegmentBar
                label={t('delivery.moved.whereLabel')}
                tall
                // The sentence above says the split; the legend gives the sizes. Not a third time in the bar.
                numbers={false}
                percent={(share) => percent(share, lang)}
                format={(n) => formatBytes(n, lang)}
                segments={m.where.map((w) => ({
                  key: w.place,
                  label: placeLabel[w.place]!,
                  value: w.bytes,
                  tone: w.place === 'outside' ? 'accent' : 'neutral',
                  shade: w.place === 'outside' ? 1 : w.place === 'home' ? 0.3 : 0.55,
                  hatched: w.place === 'unknown',
                }))}
              />
            ) : null}
            {m.placeSilent.length > 0 ? (
              <p className="text-xs text-pretty text-muted">
                {t(m.placeSilent.length > 1 ? 'delivery.moved.silentMany' : 'delivery.moved.silent', {
                  names: names.format(m.placeSilent),
                })}
              </p>
            ) : null}
          </div>
        ) : null}
      </Card>
      {total.plays > 0 ? (
        <Card className="flex min-w-0 flex-col gap-3">
          <SectionTitle>{t('delivery.moved.peopleTitle')}</SectionTitle>
          {total.bytes > 0 ? (
            <RankedBars
              label={t('delivery.moved.peopleLabel')}
              bars={m.people.map((p, i) => ({
                key: `${p.viewerId ?? 'a'}-${i}`,
                label: p.name,
                value: p.bytes,
                display: p.bytes > 0 ? formatBytes(p.bytes, lang) : t('delivery.moved.noData'),
                caption: personCaption(t, p, lang, !allEstimated),
              }))}
            />
          ) : (
            <EmptyState title={t('delivery.moved.noRate')} body={t('delivery.moved.noRateBody')} />
          )}
          {m.others.people > 0 ? (
            <p className="text-sm text-muted">
              {t('delivery.moved.others', {
                count: m.others.people,
                size: formatBytes(m.others.bytes, lang),
                plays: m.others.plays,
              })}
            </p>
          ) : null}
          <Disclosure title={t('delivery.moved.how')}>
            <ul className="mt-2 flex max-w-prose list-disc flex-col gap-1.5 pl-5 text-sm text-pretty text-muted">
              <li>
                {m.measuredFrom
                  ? t('delivery.moved.howMeasured', {
                      date: new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(
                        new Date(m.measuredFrom),
                      ),
                    })
                  : t('delivery.moved.howNoMinutes')}
              </li>
              <li>{t('delivery.moved.howEstimated')}</li>
              <li>{t('delivery.moved.howPlace')}</li>
              <li>{t('delivery.moved.howPeople')}</li>
            </ul>
          </Disclosure>
        </Card>
      ) : (
        <Card>
          <EmptyState title={t('delivery.moved.emptyTitle')} body={t('delivery.moved.emptyBody')} />
        </Card>
      )}
    </div>
  );
}

function personCaption(t: TFunction, p: Person, lang: string, showEstimate: boolean): string {
  const parts = [t('delivery.moved.plays', { count: p.plays }), formatDuration(p.playedMs / 1000)];
  if (showEstimate && p.bytes > 0 && p.estimatedBytes > 0)
    parts.push(t('delivery.moved.estimated', { percent: percent(p.estimatedBytes / p.bytes, lang) }));
  if (p.unknownPlays > 0) parts.push(t('delivery.moved.unknownPlays', { count: p.unknownPlays }));
  if (p.noTimePlays > 0) parts.push(t('delivery.moved.noTimeShort', { count: p.noTimePlays }));
  return parts.join(' · ');
}
