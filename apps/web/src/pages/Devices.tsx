// People › Devices: every device the media servers have seen, which of them
// make a server convert streams, why, and what would stop it. The page leads
// with the one device that causes most of it (or says that none does), shows
// it as a chart, and lists every device with what it plays. A device has a page
// of its own: what it plays, why it converts, what would stop it, its days and
// who uses it. Everything is judged from the device's own plays. Admins only.
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { loadFill, LoadBars, RankedBars, StackedArea, tint, type LoadKey } from '../components/charts';
import { PageHeader } from '../components/dash';
import { useTabs } from '../components/Layout';
import {
  Badge,
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  Skeleton,
  TextField,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBitrate, formatRelative } from '../lib/format';
import { codec, hdrName, inMinutes, isBrowser, nb } from './ConvertedStreams';

type Reason = 'video' | 'audio' | 'subtitles' | 'hdr' | 'limit' | 'container' | 'unclear';

interface Fix {
  kind:
    'copy' | 'checkClient' | 'textSubtitles' | 'sdrCopy' | 'hdrFormat' | 'channels' | 'sameCodec' | 'none';
  strength: 'supported' | 'unconfirmed' | 'none';
  facts: Record<string, string | number | null>;
}

interface Cluster {
  reason: Reason;
  also: Reason[];
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
  minutes: number;
  plays: number;
  share: number | null;
  estimatedMinutes: number;
  pointShare: number | null;
  reach: number | null;
  fix: Fix;
}

interface Score {
  judged: boolean;
  partial: boolean;
  knownPlays: number;
  convertedPlays: number;
  minutes: number;
  estimatedMinutes: number;
  points: number;
  estimatedPoints: number;
  perWeek: number | null;
  parts: Array<{ reason: Reason; plays: number; minutes: number; weight: number; points: number }>;
}

interface Row {
  id: number;
  name: string;
  /** What the page calls the device everywhere: its name, and who or what tells it from another of that name. */
  label: string;
  app: string | null;
  platform: string | null;
  appVersion: string | null;
  server: { id: string; name: string | null };
  people: { count: number; list: Array<{ id: number | null; name: string }> };
  addresses: { count: number; withAddress: number; kind: 'full' | 'network' } | null;
  plays: number;
  playedMs: number;
  firstSeenAt: string;
  lastPlayAt: string;
  isNew: boolean;
  shared: boolean;
  usual: {
    container: string | null;
    video: string | null;
    resolution: string | null;
    hdr: string | null;
    share: number | null;
  };
  delivery: { direct: number; repackaged: number; converted: number; unknown: number };
  convertedShare: number | null;
  score: Score;
  loadShare: number | null;
  main: Cluster | null;
}

interface Rules {
  minPlays: number;
  dominantShare: number;
  newDays: number;
  weights: Record<Reason, number>;
}

interface Report {
  days: number;
  rules: Rules;
  plays: { total: number; withoutDevice: number; known: number; converted: number };
  limits: { rows: number; plays: number };
  unjudged: { devices: number; share: number | null; partialDevices: number; partialShare: number | null };
  estimated: { share: number | null; exactFrom: string | null; exactDays: number | null };
  lead: {
    kind: 'none' | 'unjudged' | 'cut' | 'dominant' | 'spread';
    share: number | null;
    device: Row | null;
  };
  counts: { all: number; converted: number; new: number; shared: number; unjudged: number };
  newKnown: boolean;
  top: Row[];
  rows: Row[];
  truncated: boolean;
  cut: boolean;
}

interface Detail {
  days: number;
  rules: Rules;
  device: Row;
  exactDays: number | null;
  profile: Record<
    'container' | 'video' | 'audio' | 'resolution' | 'hdr',
    { values: Array<{ value: string; plays: number }>; unknown: number }
  >;
  trend: Array<{ day: string; direct: number | null; repackaged: number | null; converted: number | null }>;
  causes: Array<{ reason: Reason; plays: number; minutes: number; share: number | null }>;
  fixes: Cluster[];
  titles: Array<{ title: string; plays: number; minutes: number }>;
  people: Array<{ id: number | null; name: string; plays: number; lastAt: string }>;
  cut: boolean;
}

type Show = 'all' | 'converted' | 'new' | 'shared';

const RANGES = [7, 30, 90, 365] as const;
/** Devices listed at first, and how many each "Show more" adds. */
const FIRST_ROWS = 4;
const MORE_ROWS = 25;
/** Fixes shown at first on a device's page. */
const FIRST_FIXES = 1;
/** Titles listed on a device's page. */
const SHOWN_TITLES = 3;
/** The search box appears once there are more devices than this, whatever the filter. */
const SEARCH_FROM = 10;
/** A share of the load that rests on whole play times from which the page says so. */
const SAY_ESTIMATED = 0.25;
/** The "mostly" of a cause is only said above this share of a device's load. */
const MOSTLY = 0.5;
/** How long after a device's page was left the list still gives its row (or else its heading) the focus. */
const FRESH_MS = 10_000;
/** Plays whose delivery is known, below this share of all plays: "none converted" says nothing. */
const KNOWN_ENOUGH = 0.5;

const tz = () => -new Date().getTimezoneOffset();

/** The row to put the focus on when a device's page is left, and when it was left (a long-gone one is ignored). */
const trail: { id: number | null; left: number } = { id: null, left: 0 };

/** Each cause has its own pattern (the subtitles are the only solid one) in the accent: none is told apart by lightness alone. */
const KEYS: Array<Omit<LoadKey, 'label'> & { reason: Reason }> = [
  { key: 'subtitles', reason: 'subtitles', shade: 1, pattern: 'solid' },
  { key: 'video', reason: 'video', shade: 0.9, pattern: 'stripes' },
  { key: 'hdr', reason: 'hdr', shade: 0.9, pattern: 'dots' },
  { key: 'limit', reason: 'limit', shade: 0.8, pattern: 'cross' },
  { key: 'unclear', reason: 'unclear', shade: 0.8, pattern: 'check' },
  { key: 'audio', reason: 'audio', shade: 0.8, pattern: 'lines' },
];

const number = (lang: string, n: number) =>
  new Intl.NumberFormat(lang, { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n);
const weightOf = (lang: string, w: number) =>
  new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(w);
const percent = (x: number | null | undefined) => Math.round((x ?? 0) * 100);
/** Of a device's weighted load, the part that rests on whole play times, 0 to 1. */
const estimatedShare = (s: Score) => (s.points > 0 ? s.estimatedPoints / s.points : 0);

/** "HEVC converted to H.264": what the cause is, in a phrase that follows "mostly". */
function what(t: TFunction, c: Cluster): string {
  const hdr = hdrName(c.hdr);
  switch (c.reason) {
    case 'video':
      return t('devices.lead.what.video', {
        from: hdr ? `${codec(c.videoCodec)} ${hdr}` : codec(c.videoCodec),
        to: codec(c.videoCodecOut),
      });
    case 'audio':
      return c.audioCodec && c.audioCodecOut
        ? t('devices.lead.what.audio', { from: codec(c.audioCodec), to: codec(c.audioCodecOut) })
        : t('devices.lead.what.audioPlain');
    case 'hdr':
      return t('devices.lead.what.hdr', {
        from: [codec(c.videoCodec), hdr || 'HDR'].filter(Boolean).join(' '),
      });
    case 'limit':
      return t('devices.lead.what.limit', { from: codec(c.videoCodec) });
    case 'subtitles':
      return t('devices.lead.what.subtitles');
    default:
      return t('devices.lead.what.unclear');
  }
}

/** ", mostly X" when the leading cause is over half of the device's load, ", most often X" when it is only the biggest. */
function because(t: TFunction, d: Row): string {
  if (!d.main) return '';
  const key = (d.main.pointShare ?? 0) > MOSTLY ? 'devices.lead.because' : 'devices.lead.becauseMost';
  return t(key, { what: what(t, d.main) });
}

/** The line of a heading for a cause of one device. */
function heading(t: TFunction, c: Cluster): string {
  const hdr = hdrName(c.hdr);
  switch (c.reason) {
    case 'video':
      return t('devices.detail.fix.heading.video', {
        from: hdr ? `${codec(c.videoCodec)} ${hdr}` : codec(c.videoCodec),
        to: codec(c.videoCodecOut),
      });
    case 'audio':
      return c.audioCodec && c.audioCodecOut
        ? t('devices.detail.fix.heading.audio', { from: codec(c.audioCodec), to: codec(c.audioCodecOut) })
        : t('devices.detail.fix.heading.audioPlain');
    case 'hdr':
      return t('devices.detail.fix.heading.hdr', {
        from: [codec(c.videoCodec), hdr || 'HDR'].filter(Boolean).join(' '),
      });
    case 'limit':
      return t('devices.detail.fix.heading.limit', { from: codec(c.videoCodec) });
    case 'subtitles':
      return t('devices.detail.fix.heading.subtitles');
    default:
      return t('devices.detail.fix.heading.unclear');
  }
}

/** The device as a person would say it: its app on a platform, unless the app's name holds the platform. */
function playerOf(d: Pick<Row, 'app' | 'platform'>): string | null {
  if (!d.app && !d.platform) return null;
  if (!d.app) return d.platform;
  return d.platform && !d.app.toLowerCase().includes(d.platform.toLowerCase())
    ? `${d.app} (${d.platform})`
    : d.app;
}

/** What a device mostly plays, as one phrase: "HEVC · 4K · HDR10 · MKV". Empty when the server named nothing. */
function usualOf(d: Row): string {
  const u = d.usual;
  return [codec(u.video), u.resolution, hdrName(u.hdr), u.container?.toUpperCase()]
    .filter(Boolean)
    .join(' · ');
}

/** "95 % video format", "5 % audio": the causes of a device's load as text, the biggest first. */
function causeShares(t: TFunction, d: Row): string[] {
  const total = d.score.points;
  if (total <= 0) return [];
  return d.score.parts
    .filter((p) => p.points > 0)
    .map((p) =>
      t('devices.chart.cause', {
        percent: Math.round((p.points / total) * 100),
        cause: t(`converted.causes.reason.${p.reason}`),
      }),
    );
}

/** One line saying that a load rests on whole play times, once it does so for a quarter or more of it. */
function estimatedLine(t: TFunction, s: Score, exactDays: number | null): string | null {
  const share = estimatedShare(s);
  if (!s.judged || share < SAY_ESTIMATED) return null;
  return exactDays === null
    ? t('devices.lead.estimatedNone', { percent: percent(share) })
    : t('devices.lead.estimated', { percent: percent(share), count: exactDays });
}

function useNames(t: TFunction, lang: string) {
  const names = new Intl.ListFormat(lang, { type: 'conjunction' });
  return {
    people: (d: Row): string => {
      const shown = d.people.list.slice(0, 2).map((p) => p.name);
      const rest = d.people.count - shown.length;
      return rest > 0
        ? t('devices.list.andMore', { names: shown.join(', '), count: rest })
        : names.format(shown);
    },
  };
}

// --------------------------------------------------------------------- page

export function DevicesPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/devices' });
  const navigate = useNavigate({ from: '/devices' });
  const days = search.range ?? 30;
  const setDays = (d: number) =>
    void navigate({
      search: (s) => ({ ...s, range: d === 30 ? undefined : (d as 7 | 90 | 365) }),
      replace: true,
    });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.devices')}
        intro={search.device ? undefined : t('devices.intro')}
        actions={
          <Choice
            label={t('devices.range.label')}
            hideLabel
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={RANGES.map((d) => [String(d), t('devices.range.days', { count: d })])}
          />
        }
      />
      {search.device ? (
        <DevicePage id={search.device} days={days} show={search.show} />
      ) : (
        <DeviceList days={days} show={search.show ?? 'all'} />
      )}
    </div>
  );
}

// --------------------------------------------------------------------- list

function DeviceList({ days, show }: { days: number; show: Show }) {
  const { t } = useTranslation();
  const navigate = useNavigate({ from: '/devices' });
  const q = useQuery({
    queryKey: ['devices', 'list', days, tz(), show],
    queryFn: () => api<Report>(`/api/devices?days=${days}&tz=${tz()}&filter=${show}`),
    // A new range or filter keeps the old numbers on screen until the new ones are in.
    placeholderData: (prev) => prev,
    // Reading a year is the heaviest request of the page: once a minute is plenty.
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  const data = q.data;
  const loading = q.isPlaceholderData;
  const open = (id: number) => {
    trail.id = id;
    void navigate({ search: (s) => ({ ...s, device: id }) });
  };
  if (q.isError && !data)
    return (
      <InlineError
        {...loadError(t, 'devices.errors.load', failed.error ?? q.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!data)
    return (
      <div className="flex flex-col gap-6" aria-busy>
        <span role="status" className="sr-only">
          {t('devices.loading')}
        </span>
        <Skeleton className="h-80 rounded-[var(--radius-card)]" />
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
    );
  if (data.counts.all === 0 && show === 'all')
    return (
      <Card>
        <EmptyState title={t('devices.empty.title')} body={t('devices.empty.body')} />
      </Card>
    );
  return (
    <div className="flex flex-col gap-6" aria-busy={loading || undefined}>
      {q.isError ? (
        <InlineError
          message={t('devices.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : null}
      <Lead data={data} onOpen={open} loading={loading} />
      <AllDevices data={data} show={show} onOpen={open} loading={loading} />
    </div>
  );
}

// --------------------------------------------------------------------- lead

/** Delivery is known for under half of the plays: "nothing was converted" would be a guess, not a finding. */
const mostlyUnknown = (d: Report) => d.plays.total > 0 && d.plays.known < d.plays.total * KNOWN_ENOUGH;

/** Devices that cannot be judged hold as much as the biggest one that can, or a lot: the headline must not hide them. */
const unjudgedLoom = (d: Report) => {
  const u = d.unjudged.share;
  return u !== null && d.lead.share !== null && percent(u) >= 1 && (u >= d.lead.share || u >= 0.4);
};

/** The sentence the page opens with: who causes it, or that nobody does, or that nobody can be judged yet. */
function leadText(t: TFunction, d: Report, max: string): string {
  const l = d.lead;
  if (d.plays.total > 0 && d.plays.known === 0) return t('devices.lead.silent');
  if (l.kind === 'none')
    return mostlyUnknown(d)
      ? t('devices.lead.noneUnknown', { known: d.plays.known, total: d.plays.total })
      : t('devices.lead.none', { count: d.days });
  if (l.kind === 'cut') return t('devices.lead.cutAll', { max });
  if (l.kind === 'unjudged') return t('devices.lead.unjudged', { min: d.rules.minPlays });
  const dev = l.device!;
  if (unjudgedLoom(d))
    return t('devices.lead.fewMore', {
      count: d.unjudged.devices,
      percent: percent(d.unjudged.share),
      name: dev.label,
      share: percent(l.share),
    });
  return t(l.kind === 'dominant' ? 'devices.lead.dominant' : 'devices.lead.spread', {
    name: dev.label,
    percent: percent(l.share),
    because: because(t, dev),
  });
}

function Lead({ data, onOpen, loading }: { data: Report; onOpen: (id: number) => void; loading: boolean }) {
  const { t, i18n } = useTranslation();
  const keys: LoadKey[] = KEYS.map(({ reason, ...k }) => ({
    ...k,
    label: t(`converted.causes.reason.${reason}`),
  }));
  const top = data.top;
  const rows = top.map((d) => {
    const value = number(i18n.language, d.score.perWeek ?? 0);
    const share = percent(d.loadShare);
    const causes = causeShares(t, d);
    // Two causes fit under a name; the rest are said in the row's name for assistive technology, and on the device's page.
    // Three fit under a name when they are all there is; with more, two and "and N more" (never "and 1 more").
    const shown = causes.length <= 3 ? causes : causes.slice(0, 2);
    if (causes.length > 3) shown.push(t('devices.chart.more', { count: causes.length - 2 }));
    return {
      key: String(d.id),
      name: d.label,
      // The causes as text, heaviest first: the bar's patterns for the eye, these for everyone else.
      sub: shown.join(' · ') || undefined,
      parts: d.score.parts.map((p) => ({ key: p.reason, value: p.points })),
      display: nb(value),
      label: t('devices.chart.row', {
        name: d.label,
        converted: d.delivery.converted,
        known: d.score.knownPlays,
        share,
        value,
        causes: causes.slice(0, 3).join(', '),
      }),
      readout: t('devices.chart.readout', { name: d.label, share, value }),
    };
  });
  const list = new Intl.NumberFormat(i18n.language);
  const lead = data.lead.device;
  const est = lead ? estimatedLine(t, lead.score, data.estimated.exactDays) : null;
  // Devices that cannot be judged can still hold much of the load: "nobody stands out" is only half the picture.
  // When they hold as much as the lead, or a lot, the headline says it; otherwise one line does.
  const fewInHead = unjudgedLoom(data);
  const few =
    data.unjudged.share !== null &&
    percent(data.unjudged.share) >= 1 &&
    data.lead.kind !== 'unjudged' &&
    data.lead.kind !== 'cut' &&
    !fewInHead;
  const max = list.format(data.limits.plays);
  const partial = data.unjudged.partialDevices;
  const cutLine =
    data.cut && data.lead.kind !== 'cut'
      ? partial > 0
        ? data.unjudged.partialShare !== null && percent(data.unjudged.partialShare) >= 1
          ? t('devices.lead.cutHold', { count: partial, max, percent: percent(data.unjudged.partialShare) })
          : t('devices.lead.cut', { count: partial, max })
        : t('devices.lead.cutNone', { max })
      : null;
  // What the sample says about delivery: "none converted" is only said where the delivery is known for most plays.
  const counts =
    data.plays.known === 0
      ? t('devices.lead.countsNone', { devices: t('devices.devices', { count: data.counts.all }) })
      : mostlyUnknown(data)
        ? t('devices.lead.countsFew', {
            devices: t('devices.devices', { count: data.counts.all }),
            converted: list.format(data.counts.converted),
            known: data.plays.known,
            total: data.plays.total,
          })
        : t('devices.lead.counts', {
            devices: t('devices.devices', { count: data.counts.all }),
            converted: list.format(data.counts.converted),
          });
  // One block under the headline, so the chart starts after two lines of text, however many caveats there are.
  const notes = [
    est,
    few
      ? t('devices.lead.few', { count: data.unjudged.devices, percent: percent(data.unjudged.share) })
      : null,
    cutLine,
    counts,
    data.plays.withoutDevice > 0 ? t('devices.lead.outside', { count: data.plays.withoutDevice }) : null,
  ].filter(Boolean);
  return (
    <Card className={`flex min-w-0 flex-col gap-3 ${loading ? 'opacity-60' : ''}`}>
      <div className="flex max-w-3xl flex-col gap-1">
        <h2 className="text-base font-semibold text-pretty">{leadText(t, data, max)}</h2>
        <p className="text-sm text-muted text-pretty">
          {notes.join(' ')}
          {loading ? <span aria-hidden> {t('devices.range.updating')}</span> : null}
        </p>
      </div>
      {top.length > 0 ? (
        <LoadBars
          rows={rows}
          keys={keys}
          label={t('devices.chart.label')}
          hint={t('devices.chart.hint')}
          help={t('devices.chart.help')}
          onPick={(i) => onOpen(top[i]!.id)}
        />
      ) : null}
      <Disclosure title={t('devices.how.title')}>
        <HowCounted rules={data.rules} />
      </Disclosure>
    </Card>
  );
}

/** The formula, in words, with the weights from the server so the page cannot disagree with the code. */
function HowCounted({ rules, estimatedTime }: { rules: Rules; estimatedTime?: string | null }) {
  const { t, i18n } = useTranslation();
  const order: Reason[] = ['subtitles', 'video', 'hdr', 'limit', 'unclear', 'audio'];
  return (
    <div className="flex max-w-3xl flex-col gap-2 text-sm text-pretty">
      <p>{t('devices.how.sum')}</p>
      <ul className="flex flex-col gap-0.5 pl-4" style={{ listStyle: 'disc' }}>
        {order.map((r) => (
          <li key={r}>
            {t('devices.how.weight', {
              cause: t(`converted.causes.reason.${r}`),
              weight: weightOf(i18n.language, rules.weights[r]),
            })}
          </li>
        ))}
        <li>{t('devices.how.repackaged')}</li>
      </ul>
      <p className="text-muted">{t('devices.how.guess')}</p>
      <p className="text-muted">{t('devices.how.size')}</p>
      <p className="text-muted">{t('devices.how.min', { min: rules.minPlays })}</p>
      <p className="text-muted">{t('devices.how.minutes')}</p>
      {estimatedTime ? (
        <p className="text-muted">{t('devices.detail.why.estimated', { time: estimatedTime })}</p>
      ) : null}
      <p className="text-muted">{t('devices.how.share')}</p>
      <p className="text-muted">{t('devices.how.days')}</p>
      <p className="text-muted">{t('devices.how.shared')}</p>
      <p className="text-muted">{t('devices.how.newDevice', { days: rules.newDays })}</p>
    </div>
  );
}

// ------------------------------------------------------------- all devices

function AllDevices({
  data,
  show,
  onOpen,
  loading,
}: {
  data: Report;
  show: Show;
  onOpen: (id: number) => void;
  loading: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate({ from: '/devices' });
  const [query, setQuery] = useState('');
  // Coming back from a device's page, the list reaches the row that was opened.
  const [shown, setShown] = useState(() => {
    const at = data.rows.findIndex((d) => d.id === trail.id);
    return Math.max(FIRST_ROWS, at + 1);
  });
  // A new filter starts at the first rows again.
  const [seen, setSeen] = useState(show);
  if (seen !== show) {
    setSeen(show);
    setShown(FIRST_ROWS);
  }
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  /** The row to give the focus once the list has changed (a button that goes away must not drop it). */
  const focusRow = useRef<number | null>(null);
  const fold = (s: string) => s.toLocaleLowerCase(i18n.language);
  const needle = fold(query.trim());
  const rows = data.rows.filter(
    (d) =>
      needle === '' ||
      fold(
        [d.label, d.name, d.app, d.platform, d.server.name, ...d.people.list.map((p) => p.name)]
          .filter(Boolean)
          .join(' '),
      ).includes(needle),
  );
  const visible = rows.slice(0, shown);
  // The devices of the chart above already show their load and what is estimated there.
  const chartIds = new Set(data.top.map((d) => d.id));
  useEffect(() => {
    if (focusRow.current === null) return;
    const at = focusRow.current;
    focusRow.current = null;
    list.current?.querySelectorAll<HTMLElement>('a')[at]?.focus();
  }, [shown]);
  // Coming back from a device's page: the row that was opened takes the focus, or else the list's heading.
  useEffect(() => {
    const id = trail.id;
    const fresh = Date.now() - trail.left < FRESH_MS;
    trail.id = null;
    trail.left = 0;
    if (!fresh) return;
    // The opener if it is there; else the heading, so the focus never stays on the page that is gone.
    const row = id === null ? null : document.querySelector<HTMLElement>(`[data-device="${id}"]`);
    (row ?? title.current)?.focus();
  }, []);
  const choose = (v: Show) =>
    void navigate({ search: (s) => ({ ...s, show: v === 'all' ? undefined : v }), replace: true });
  const clear = () => {
    setQuery('');
    setShown(FIRST_ROWS);
    field.current?.querySelector('input')?.focus();
  };
  const options: Array<[Show, string]> = [
    ['all', t('devices.list.all')],
    ['converted', t('devices.list.converted')],
    ['new', t('devices.list.new')],
    ['shared', t('devices.list.shared')],
  ];
  const nothing =
    show === 'converted'
      ? mostlyUnknown(data)
        ? t('devices.list.emptyConvertedUnknown')
        : t('devices.list.emptyConverted')
      : show === 'new'
        ? data.newKnown
          ? t('devices.list.emptyNew', { days: data.rules.newDays })
          : t('devices.list.newUnknown', { days: data.rules.newDays * 2 })
        : show === 'shared'
          ? t('devices.list.emptyShared')
          : t('devices.list.none');
  const filtered = query !== '' || show !== 'all';
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 ref={title} tabIndex={-1} className="text-base font-semibold outline-none">
          {t('devices.list.title')}
        </h2>
        <Choice
          label={t('devices.list.filter')}
          hideLabel
          value={show}
          onChange={(v) => choose(v)}
          options={options}
        />
      </div>
      {/* Decided by how many devices there are, not by the filter: a field with a word in it never goes away. */}
      {data.counts.all > SEARCH_FROM || query !== '' ? (
        <div ref={field} className="flex max-w-sm items-end gap-2">
          <TextField
            label={t('devices.list.search')}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setShown(FIRST_ROWS);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query !== '') {
                e.preventDefault();
                clear();
              }
            }}
            autoComplete="off"
            className="min-w-0 flex-1"
          />
          {query !== '' ? (
            <Button variant="ghost" onClick={clear}>
              {t('devices.list.clear')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <p role="status" className={filtered || loading ? 'text-sm text-muted' : 'sr-only'}>
        {loading
          ? t('devices.range.updating')
          : filtered
            ? t('devices.list.status', { shown: rows.length, count: data.counts[show] })
            : ''}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{query ? t('devices.list.none') : nothing}</p>
      ) : (
        <ul ref={list} className="flex flex-col divide-y divide-border" aria-label={t('devices.list.label')}>
          {visible.map((d) => (
            <DeviceItem
              key={d.id}
              d={d}
              onOpen={onOpen}
              days={data.days}
              show={show}
              min={data.rules.minPlays}
              inChart={chartIds.has(d.id)}
            />
          ))}
        </ul>
      )}
      {data.truncated ? (
        <p className="text-xs text-muted">
          {t('devices.list.truncated', { max: data.limits.rows, count: data.counts[show] })}
        </p>
      ) : null}
      {rows.length > FIRST_ROWS ? (
        <div className="flex flex-wrap gap-2">
          {shown < rows.length ? (
            <Button
              variant="ghost"
              className="-ml-1.5"
              onClick={() => {
                focusRow.current = shown;
                setShown(shown + MORE_ROWS);
              }}
            >
              {t('devices.list.more', { count: Math.min(MORE_ROWS, rows.length - shown) })}
            </Button>
          ) : null}
          {shown > FIRST_ROWS ? (
            <Button
              variant="ghost"
              className="-ml-1.5"
              onClick={() => {
                // The button goes away with the rows: the first row takes the focus.
                focusRow.current = 0;
                setShown(FIRST_ROWS);
              }}
            >
              {t('devices.list.fewer')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

function DeviceItem({
  d,
  onOpen,
  days,
  show,
  min,
  inChart,
}: {
  d: Row;
  onOpen: (id: number) => void;
  days: number;
  show: Show;
  min: number;
  inChart: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { people } = useNames(t, i18n.language);
  const line = [people(d), playerOf(d), usualOf(d)].filter(Boolean).join(' · ');
  const state = d.score.partial
    ? t('devices.list.partial')
    : !d.score.judged
      ? d.score.knownPlays === 0
        ? t('devices.list.noDelivery')
        : t('devices.list.notJudged', { known: d.score.knownPlays, min })
      : d.delivery.converted === 0
        ? t('devices.list.cleanOf', { known: d.score.knownPlays })
        : t('devices.list.someOf', { converted: d.delivery.converted, known: d.score.knownPlays });
  return (
    <li>
      <Link
        to="/devices"
        search={{
          device: d.id,
          range: days === 30 ? undefined : (days as 7 | 90 | 365),
          show: show === 'all' ? undefined : show,
        }}
        data-device={d.id}
        aria-label={t('devices.list.open', { name: d.label })}
        // The label names the link; what the row says besides (people, flags, counts, load) is its description.
        aria-describedby={`device-${d.id}-badges device-${d.id}-line device-${d.id}-state`}
        onClick={(e) => {
          // A plain click keeps the focus bookkeeping; a modified one opens the address in a new tab as usual.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          onOpen(d.id);
        }}
        className="flex flex-col gap-1 rounded-lg px-2 py-2.5 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
      >
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate text-sm font-medium">{d.label}</span>
            <span id={`device-${d.id}-badges`} className="contents">
              {d.isNew ? <Badge tone="neutral">{t('devices.list.newBadge')}</Badge> : null}
              {d.shared ? (
                <Badge tone="neutral">{t('devices.list.peopleBadge', { count: d.people.count })}</Badge>
              ) : null}
            </span>
          </span>
          <span id={`device-${d.id}-line`} className="text-xs text-muted text-pretty">
            {line}
          </span>
        </span>
        <span className="flex shrink-0 flex-col text-xs text-muted sm:items-end sm:text-right">
          <span id={`device-${d.id}-state`}>
            <span className="font-medium text-text">{state}</span>
            {/* What it is sorted by, small: the number of the chart, so the order is no secret. */}
            {!inChart && d.score.perWeek !== null
              ? ` · ${t('devices.list.load', { value: number(i18n.language, d.score.perWeek) })}`
              : ''}
            {/* Said only where a quarter or more of the load is a guess, or every row would carry it. */}
            {!inChart && d.score.judged && estimatedShare(d.score) >= SAY_ESTIMATED
              ? ` · ${t('devices.list.estimated')}`
              : ''}
          </span>
          <span>{t('devices.list.lastPlay', { when: formatRelative(d.lastPlayAt, i18n.language) })}</span>
        </span>
      </Link>
    </li>
  );
}

// ------------------------------------------------------------------- device

function DevicePage({ id, days, show }: { id: number; days: number; show?: 'converted' | 'new' | 'shared' }) {
  const { t } = useTranslation();
  // Leaving the page for the list puts the focus back on the row it was opened from, but only just after.
  useEffect(
    () => () => {
      trail.left = Date.now();
    },
    [],
  );
  const q = useQuery({
    queryKey: ['devices', 'detail', id, days, tz()],
    queryFn: () => api<Detail>(`/api/devices/${id}?days=${days}&tz=${tz()}`),
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  const back = (
    <Link
      to="/devices"
      search={{ range: days === 30 ? undefined : (days as 7 | 90 | 365), show }}
      className="inline-flex min-h-11 w-fit items-center gap-1 rounded-md text-sm font-medium text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
    >
      <span aria-hidden>←</span> {t('devices.back')}
    </Link>
  );
  if (q.isError && !q.data)
    return (
      <div className="flex flex-col gap-4">
        {back}
        <InlineError
          {...((q.error as { status?: number } | null)?.status === 404
            ? { message: t('devices.errors.gone') }
            : loadError(t, 'devices.errors.detail', failed.error ?? q.error))}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      </div>
    );
  const d = q.data;
  if (!d)
    return (
      <div className="flex flex-col gap-4">
        {back}
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
    );
  return (
    <div className="flex min-w-0 flex-col gap-6" aria-busy={q.isPlaceholderData || undefined}>
      {back}
      <Summary d={d} />
      {d.causes.length > 0 ? <Why d={d} /> : null}
      <Fixes d={d} />
      <Days d={d} />
      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
        <Who d={d} />
        <Titles d={d} />
      </div>
    </div>
  );
}

function Summary({ d }: { d: Detail }) {
  const { t, i18n } = useTranslation();
  const dev = d.device;
  const title = useRef<HTMLHeadingElement>(null);
  // Opening a device puts the focus on its name, where the page starts.
  useEffect(() => title.current?.focus({ preventScroll: true }), [dev.id]);
  const player = playerOf(dev);
  const date = new Intl.DateTimeFormat(i18n.language, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(dev.firstSeenAt));
  const server = dev.server.name ?? '–';
  const s = dev.score;
  const lead =
    dev.plays === 0
      ? t('devices.detail.lead.idle')
      : s.knownPlays === 0
        ? t('devices.detail.lead.unknown')
        : s.partial
          ? t('devices.detail.lead.partial')
          : !s.judged
            ? t('devices.detail.lead.unjudged', { known: s.knownPlays, min: d.rules.minPlays })
            : dev.delivery.converted === 0
              ? t('devices.detail.lead.clean', { known: s.knownPlays })
              : t('devices.detail.lead.converted', {
                  converted: dev.delivery.converted,
                  known: s.knownPlays,
                });
  const est = estimatedLine(t, s, d.exactDays);
  const usual = usualOf(dev);
  const shown = (['container', 'video', 'audio', 'resolution', 'hdr'] as const).filter(
    (f) => d.profile[f].values.length > 0 || d.profile[f].unknown > 0,
  );
  const fmt = (f: (typeof shown)[number], v: string) =>
    f === 'video' || f === 'audio'
      ? codec(v)
      : f === 'hdr'
        ? hdrName(v)
        : f === 'container'
          ? v.toUpperCase()
          : v;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 ref={title} tabIndex={-1} className="min-w-0 text-xl font-semibold text-pretty outline-none">
          {dev.label}
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm text-muted text-pretty">
            {player
              ? t('devices.detail.intro', { player, server, date })
              : t('devices.detail.introServer', { server, date })}
          </p>
          {dev.isNew ? <Badge tone="neutral">{t('devices.list.newBadge')}</Badge> : null}
        </div>
      </div>
      <div className="flex max-w-3xl flex-col gap-1">
        <p className="text-base font-medium text-pretty">{lead}</p>
        {est ? <p className="text-sm text-muted text-pretty">{est}</p> : null}
        <p className="text-sm">
          {s.perWeek !== null
            ? t('devices.detail.load', { value: number(i18n.language, s.perWeek) })
            : t('devices.detail.noLoad')}
        </p>
      </div>
      {dev.plays > 0 ? (
        usual && dev.usual.share !== null ? (
          shown.length > 0 ? (
            <Disclosure title={t('devices.detail.plays.title', { what: usual })}>
              <div className="flex flex-col gap-2 text-sm">
                <p className="text-muted">
                  {t('devices.detail.plays.usual', { percent: percent(dev.usual.share) })}
                </p>
                <dl className="grid max-w-xl gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
                  {shown.map((f) => (
                    <div key={f} className="contents">
                      <dt className="font-medium">{t(`devices.detail.plays.${f}`)}</dt>
                      <dd className="mb-1 text-muted sm:mb-0">
                        {[
                          ...d.profile[f].values.map((x) => `${fmt(f, x.value)} ${x.plays}`),
                          ...(d.profile[f].unknown > 0
                            ? [t('devices.detail.plays.notReported', { count: d.profile[f].unknown })]
                            : []),
                        ].join(' · ')}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            </Disclosure>
          ) : null
        ) : (
          <p className="text-sm text-muted">{t('devices.detail.plays.unknown')}</p>
        )
      ) : null}
    </Card>
  );
}

function Why({ d }: { d: Detail }) {
  const { t, i18n } = useTranslation();
  const w = d.rules.weights;
  const parts = new Map(d.device.score.parts.map((p) => [p.reason, p]));
  const estimated = d.device.score.estimatedMinutes;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-semibold">{t('devices.detail.why.title')}</h2>
      <RankedBars
        label={t('devices.detail.why.label')}
        bars={d.causes
          .slice()
          // Heaviest first: what counts, not what is longest.
          .sort((a, b) => (parts.get(b.reason)?.points ?? 0) - (parts.get(a.reason)?.points ?? 0))
          .map((c) => ({
            key: c.reason,
            label: t(`converted.causes.reason.${c.reason}`),
            value: parts.get(c.reason)?.points ?? 0,
            // The same pattern as in the chart on the list, so a cause looks like itself on both pages.
            fill: (() => {
              const k = KEYS.find((x) => x.reason === c.reason);
              return k ? loadFill(k.shade, k.pattern) : undefined;
            })(),
            display: nb(
              t('devices.detail.why.display', {
                time: inMinutes(c.minutes),
                weight: weightOf(i18n.language, w[c.reason]),
              }),
            ),
            caption: t('devices.detail.why.caption', {
              plays: t('converted.plays', { count: c.plays }),
              percent: percent(c.share),
            }),
          }))}
      />
      <Disclosure title={t('devices.how.title')}>
        <HowCounted rules={d.rules} estimatedTime={estimated > 0 ? inMinutes(estimated) : null} />
      </Disclosure>
    </Card>
  );
}

/** The suggestion, judged on this device's own plays: a few sentences, each with the number it rests on. */
function fixLines(t: TFunction, c: Cluster, dev: Row): string[] {
  const { kind, strength, facts } = c.fix;
  const n = Number(facts.n ?? 0);
  const state = strength === 'supported' ? 'supported' : 'unconfirmed';
  const source = facts.source ? formatBitrate(Number(facts.source)) : '';
  const sent = facts.sent ? formatBitrate(Number(facts.sent)) : '';
  switch (kind) {
    case 'copy': {
      const to = codec(String(facts.to ?? ''));
      // What the copy gives up is said in the same paragraph as the copy, not a click away.
      const claim = t(`devices.detail.fix.${c.reason === 'audio' ? 'copyAudio' : 'copy'}.${state}`, {
        to,
        n,
      });
      return [
        facts.hdrLost ? `${claim} ${t('devices.detail.fix.hdrLost', { to })}` : claim,
        ...(c.reason === 'video' &&
        c.videoCodec?.toLowerCase() === 'hevc' &&
        isBrowser({ client: dev.app, platform: dev.platform })
          ? [t('devices.detail.fix.browserHevc')]
          : []),
      ];
    }
    case 'checkClient': {
      const k = c.reason === 'audio' ? 'audio' : c.reason === 'hdr' ? 'hdr' : 'video';
      return [t(`devices.detail.fix.checkClient.${k}`, { codec: codec(String(facts.codec ?? '')), n })];
    }
    case 'hdrFormat':
      return [
        t('devices.detail.fix.hdrFormat', {
          codec: codec(String(facts.codec ?? '')),
          hdr: hdrName(String(facts.hdr ?? '')),
          n,
        }),
      ];
    case 'channels':
      return [t('devices.detail.fix.channels', { codec: codec(String(facts.codec ?? '')) })];
    case 'textSubtitles':
      return [
        t('devices.detail.fix.textSubtitles'),
        ...(facts.alsoVideo ? [t('devices.detail.fix.alsoVideo')] : []),
      ];
    case 'sdrCopy':
      return [
        t(`devices.detail.fix.sdrCopy.${state}`, { codec: codec(c.videoCodec), n }),
        t('devices.detail.fix.sdrReason'),
      ];
    case 'sameCodec': {
      const variant = source && sent ? (facts.nearFile ? 'nearFile' : 'rates') : 'plain';
      return [
        t(`devices.detail.fix.sameCodec.${variant}`, { codec: codec(c.videoCodec), source, sent }),
        ...(facts.hdr ? [t('devices.detail.fix.sameCodec.hdr')] : []),
      ];
    }
    default:
      return [
        t(
          c.reason === 'video' || c.reason === 'audio'
            ? 'devices.detail.fix.unknownFormat'
            : 'devices.detail.fix.unclear',
        ),
      ];
  }
}

/** A glyph before the label, so the three levels of confidence differ by more than a word. */
const GLYPH = { supported: '✓', unconfirmed: '?', tooFew: '?', none: '–' } as const;

function Fixes({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const tabs = useTabs();
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) return;
    opened.current = false;
    list.current?.children[FIRST_FIXES]?.querySelector<HTMLElement>('h3')?.focus();
  }, [all]);
  const cards = all ? d.fixes : d.fixes.slice(0, FIRST_FIXES);
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-semibold">{t('devices.detail.fix.title')}</h2>
      {d.fixes.length === 0 ? (
        <p className="text-sm text-muted">{t('devices.detail.fix.none')}</p>
      ) : (
        <ul
          ref={list}
          className="flex flex-col divide-y divide-border"
          aria-label={t('devices.detail.fix.label')}
        >
          {cards.map((c) => (
            <FixItem
              key={`${c.reason}|${c.videoCodec}|${c.videoCodecOut}|${c.audioCodec}|${c.audioCodecOut}|${c.hdr}`}
              c={c}
              d={d}
              link={!!tabs.data?.tabs.includes('convertedStreams')}
            />
          ))}
        </ul>
      )}
      {d.fixes.length > FIRST_FIXES ? (
        <div>
          <Button
            variant="ghost"
            className="-ml-1.5"
            aria-expanded={all}
            onClick={() => {
              opened.current = !all;
              setAll(!all);
            }}
          >
            {all
              ? t('converted.fixes.fewer')
              : t('converted.fixes.more', { count: d.fixes.length - FIRST_FIXES })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function FixItem({ c, d, link }: { c: Cluster; d: Detail; link: boolean }) {
  const { t, i18n } = useTranslation();
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  // A device with too few plays has no proof: its fix is never "backed", and promises no share.
  const judged = d.device.score.judged;
  const given = c.fix.kind === 'none' ? 'none' : c.fix.strength;
  const strength = given === 'supported' && !judged ? 'tooFew' : given;
  const label = c.fix.kind === 'sameCodec' && strength === 'none' ? 'noSingle' : strength;
  // One sentence: what a proven fix would end, or else only how big the cause is. Never both.
  const reach = judged ? percent(c.reach) : 0;
  const share = c.share === null ? null : percent(c.share);
  const lines = fixLines(t, c, d.device);
  const stat =
    reach > 0 || share !== null ? (
      <p className="max-w-3xl text-sm font-medium text-pretty">
        {reach > 0
          ? t('devices.detail.fix.reach', { percent: reach })
          : t('devices.detail.fix.share', { percent: share })}
      </p>
    ) : null;
  // An SDR copy is a last resort: the share it would end comes after it says so, never above it.
  const last = c.fix.kind === 'sdrCopy';
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 tabIndex={-1} className="min-w-0 text-base font-semibold text-pretty outline-none">
          {heading(t, c)}
        </h3>
        <span className="text-xs text-muted tabular-nums">
          {t(c.estimatedMinutes > 0 ? 'devices.detail.fix.metaEstimated' : 'devices.detail.fix.meta', {
            plays: t('converted.plays', { count: c.plays }),
            time: inMinutes(c.minutes),
          })}
        </span>
      </div>
      {last ? null : stat}
      {/* The first sentence says what to do; the rest is the detail behind it, one click away. */}
      {lines[0] ? <p className="max-w-3xl text-sm text-pretty">{lines[0]}</p> : null}
      {last ? stat : null}
      {lines.length > 1 ? (
        <Disclosure title={t('devices.detail.fix.details')}>
          <div className="flex max-w-3xl flex-col gap-2 text-sm text-pretty">
            {lines.slice(1).map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
        </Disclosure>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="neutral">
          <span aria-hidden>{GLYPH[strength]}</span>
          {t(`devices.detail.fix.strength.${label}`)}
        </Badge>
        {c.also.length > 0 ? (
          <span className="text-xs text-muted">
            {t('devices.detail.fix.also', {
              list: list.format(c.also.map((r) => t(`converted.causes.reason.${r}`))),
            })}
          </span>
        ) : null}
        {link ? (
          <Link
            to="/converted-streams"
            search={{ cause: c.reason }}
            className="-mx-1 inline-flex min-h-8 items-center rounded px-1 text-xs font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {t('devices.detail.fix.more')}
          </Link>
        ) : null}
      </div>
    </li>
  );
}

function Days({ d }: { d: Detail }) {
  const { t, i18n } = useTranslation();
  const dayFmt = new Intl.DateTimeFormat(i18n.language, { weekday: 'short', day: 'numeric', month: 'short' });
  const date = (day: string) => new Date(`${day}T12:00:00`);
  if (!d.trend.some((x) => x.direct !== null)) return null;
  let peak: (typeof d.trend)[number] | null = null;
  let converted = 0;
  for (const x of d.trend) {
    if ((x.converted ?? 0) > (peak?.converted ?? 0)) peak = x;
    converted += x.converted ?? 0;
  }
  // Only the day it peaked: the share of the whole period is in the summary above, said once, and hedged there.
  const guess = estimatedShare(d.device.score) >= SAY_ESTIMATED;
  const text =
    peak && converted > 0
      ? t(guess ? 'devices.detail.time.leadEstimated' : 'devices.detail.time.lead', {
          day: dayFmt.format(date(peak.day)),
          time: inMinutes(peak.converted ?? 0),
        })
      : t('converted.trend.calm');
  const hours = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{t('devices.detail.time.title')}</h2>
        <p className="text-sm text-pretty">{text}</p>
      </div>
      <StackedArea
        days={d.trend.map((x) => ({
          key: x.day,
          label: dayFmt.format(date(x.day)),
          values: [x.converted, x.repackaged, x.direct],
        }))}
        series={[
          { key: 'converted', label: t('converted.hero.converted'), color: tint('accent', 100) },
          {
            key: 'repackaged',
            label: t('converted.hero.repackaged'),
            color: tint('neutral', 55),
            hatched: true,
          },
          { key: 'direct', label: t('converted.hero.direct'), color: tint('neutral', 30) },
        ]}
        label={t('devices.detail.time.label')}
        height={180}
        timeAxis
        format={(n) => inMinutes(n)}
        axisFormat={(n) => nb(n === 0 ? '0' : n >= 60 ? `${hours.format(n / 60)} h` : `${n} min`)}
        noRecord={t('converted.trend.noRecord')}
        caption={t('converted.trend.hint')}
        mark={peak && converted > 0 ? { key: peak.day, label: t('converted.trend.peakMark') } : undefined}
        gapNote={t('devices.detail.time.gap')}
        startNote={(day) => t('converted.trend.start', { day })}
        dayHeading={t('converted.trend.day')}
      />
    </Card>
  );
}

function Who({ d }: { d: Detail }) {
  const { t, i18n } = useTranslation();
  const dev = d.device;
  const a = dev.addresses;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-semibold">{t('devices.detail.people.title')}</h2>
      {d.people.length === 0 ? (
        <p className="text-sm text-muted">
          {dev.plays > 0 ? t('devices.detail.people.none') : t('devices.detail.lead.idle')}
        </p>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-border" aria-label={t('devices.detail.people.label')}>
            {d.people.map((p) => (
              <li
                key={`${p.id ?? 'a'}-${p.name}`}
                className="flex items-baseline justify-between gap-3 py-2 first:pt-0"
              >
                {p.id !== null ? (
                  <Link
                    to="/people"
                    search={{ person: p.id }}
                    aria-label={t('devices.detail.peopleLink', { name: p.name })}
                    className="inline-flex min-w-0 items-center truncate rounded text-sm font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                  >
                    {p.name}
                  </Link>
                ) : (
                  <span className="min-w-0 truncate text-sm font-medium">{p.name}</span>
                )}
                <span className="shrink-0 text-xs text-muted tabular-nums">
                  {t('devices.detail.people.line', {
                    plays: t('converted.plays', { count: p.plays }),
                    when: formatRelative(p.lastAt, i18n.language),
                  })}
                </span>
              </li>
            ))}
          </ul>
          {dev.people.count > d.people.length ? (
            <p className="text-xs text-muted">
              {t('devices.detail.people.more', { count: dev.people.count - d.people.length })}
            </p>
          ) : null}
          <p className="text-xs text-muted text-pretty">
            {a
              ? t(
                  a.kind === 'network'
                    ? 'devices.detail.people.addressesNet'
                    : 'devices.detail.people.addresses',
                  {
                    count: a.count,
                    withAddress: a.withAddress,
                    plays: dev.plays,
                  },
                )
              : t('devices.detail.people.noAddresses')}
          </p>
        </>
      )}
    </Card>
  );
}

function Titles({ d }: { d: Detail }) {
  const { t } = useTranslation();
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-semibold">{t('devices.detail.titles.title')}</h2>
      {d.titles.length === 0 ? (
        <p className="text-sm text-muted">{t('devices.detail.titles.none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" aria-label={t('devices.detail.titles.label')}>
          {d.titles.slice(0, SHOWN_TITLES).map((x) => (
            <li key={x.title} className="flex items-baseline justify-between gap-3 py-2 first:pt-0">
              <span className="min-w-0 truncate text-sm">{x.title}</span>
              <span className="shrink-0 text-xs text-muted tabular-nums">
                {t('converted.plays', { count: x.plays })} · {inMinutes(x.minutes)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
