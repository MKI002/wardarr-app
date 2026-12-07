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
import { LoadBars, RankedBars, StackedArea, tint, type LoadKey } from '../components/charts';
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
  SectionTitle,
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
  fix: Fix;
}

interface Score {
  judged: boolean;
  knownPlays: number;
  convertedPlays: number;
  minutes: number;
  estimatedMinutes: number;
  points: number;
  perWeek: number | null;
  parts: Array<{ reason: Reason; plays: number; minutes: number; weight: number; points: number }>;
}

interface Row {
  id: number;
  name: string;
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
  lead: { kind: 'none' | 'unjudged' | 'dominant' | 'spread'; share: number | null; device: Row | null };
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
  rank: { position: number; of: number } | null;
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
const FIRST_ROWS = 10;
const MORE_ROWS = 25;
const MAX_ROWS = 200;
/** Fixes shown at first on a device's page. */
const FIRST_FIXES = 1;
/** The search box appears once the list is longer than the first rows. */
const SEARCH_FROM = FIRST_ROWS;

const tz = () => -new Date().getTimezoneOffset();

/** The device row to put the focus back on when its page is left. */
let cameFrom: number | null = null;

/** Lightness and stripes of each cause: all accent (conversion is not a fault), told apart by pattern. */
const KEYS: Array<{ reason: Reason; shade: number; hatched?: boolean }> = [
  { reason: 'subtitles', shade: 1 },
  { reason: 'video', shade: 0.72 },
  { reason: 'hdr', shade: 0.72, hatched: true },
  { reason: 'limit', shade: 0.5 },
  { reason: 'unclear', shade: 0.5, hatched: true },
  { reason: 'audio', shade: 0.4 },
];

const number = (lang: string, n: number) =>
  new Intl.NumberFormat(lang, { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n);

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
function playerOf(t: TFunction, d: Pick<Row, 'app' | 'platform'>): string | null {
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

function useNames(t: TFunction, lang: string) {
  const names = new Intl.ListFormat(lang, { type: 'conjunction' });
  return {
    people: (d: Row): string => {
      const shown = d.people.list.slice(0, 2).map((p) => p.name);
      const rest = d.people.count - shown.length;
      const joined = names.format(shown);
      return rest > 0 ? t('devices.list.andMore', { names: shown.join(', '), count: rest }) : joined;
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
    cameFrom = id;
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
      <Lead data={data} onOpen={open} />
      <AllDevices data={data} show={show} onOpen={open} loading={loading} />
    </div>
  );
}

// --------------------------------------------------------------------- lead

/** The sentence the page opens with: who causes it, or that nobody does, or that nobody can be judged yet. */
function leadText(t: TFunction, d: Report): string {
  const l = d.lead;
  if (d.plays.total > 0 && d.plays.known === 0) return t('devices.lead.silent');
  if (l.kind === 'none') return t('devices.lead.none', { count: d.days });
  if (l.kind === 'unjudged') return t('devices.lead.unjudged', { min: d.rules.minPlays });
  const dev = l.device!;
  return t(l.kind === 'dominant' ? 'devices.lead.dominant' : 'devices.lead.spread', {
    name: dev.name,
    percent: Math.round((l.share ?? 0) * 100),
    because: dev.main ? t('devices.lead.because', { what: what(t, dev.main) }) : '',
  });
}

function Lead({ data, onOpen }: { data: Report; onOpen: (id: number) => void }) {
  const { t, i18n } = useTranslation();
  const keys: LoadKey[] = KEYS.map((k) => ({
    key: k.reason,
    label: t(`converted.causes.reason.${k.reason}`),
    shade: k.shade,
    hatched: k.hatched,
  }));
  const top = data.top;
  const rows = top.map((d) => {
    const value = number(i18n.language, d.score.perWeek ?? 0);
    return {
      key: String(d.id),
      name: d.name,
      sub: [d.people.list[0]?.name, playerOf(t, d)].filter(Boolean).join(' · ') || undefined,
      // The parts, heaviest first, in the weighted minutes they add to the load.
      parts: d.score.parts.map((p) => ({ key: p.reason, value: p.points })),
      display: nb(t('devices.chart.display', { value })),
      label: t('devices.chart.row', {
        name: d.name,
        converted: d.delivery.converted,
        known: d.score.knownPlays,
        value,
        main: d.main ? t('devices.chart.main', { what: what(t, d.main) }) : '',
      }),
    };
  });
  const list = new Intl.NumberFormat(i18n.language);
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      {top.length > 0 ? <SectionTitle>{t('devices.chart.title')}</SectionTitle> : null}
      <div className="flex max-w-3xl flex-col gap-1">
        <p className="-mt-2 text-base font-medium text-pretty">{leadText(t, data)}</p>
        <p className="text-sm text-muted text-pretty">
          {t('devices.lead.counts', {
            devices: t('devices.devices', { count: data.counts.all }),
            judged: list.format(data.counts.all - data.counts.unjudged),
            converted: list.format(data.counts.converted),
          })}
          {data.counts.unjudged > 0
            ? ` ${t('devices.lead.unjudgedNote', { count: data.counts.unjudged, min: data.rules.minPlays })}`
            : ''}
          {data.plays.withoutDevice > 0
            ? ` ${t('devices.lead.outside', { count: data.plays.withoutDevice })}`
            : ''}
        </p>
      </div>
      {top.length > 0 ? (
        <LoadBars
          rows={rows}
          keys={keys}
          label={t('devices.chart.label')}
          hint={t('devices.chart.hint')}
          onPick={(i) => onOpen(top[i]!.id)}
        />
      ) : null}
      {data.cut ? (
        <p className="text-xs text-muted">{t('converted.causes.truncated', { max: list.format(20_000) })}</p>
      ) : null}
      <Disclosure title={t('devices.how.title')}>
        <HowCounted rules={data.rules} />
      </Disclosure>
    </Card>
  );
}

/** The formula, in words, with the weights from the server so the page cannot disagree with the code. */
function HowCounted({ rules }: { rules: Rules }) {
  const { t } = useTranslation();
  const order: Reason[] = ['subtitles', 'video', 'hdr', 'limit', 'unclear', 'audio'];
  return (
    <div className="flex max-w-3xl flex-col gap-2 text-sm text-pretty">
      <p>{t('devices.how.sum')}</p>
      <ul className="flex flex-col gap-0.5 pl-4" style={{ listStyle: 'disc' }}>
        {order.map((r) => (
          <li key={r}>
            {t('devices.how.weight', { cause: t(`converted.causes.reason.${r}`), weight: rules.weights[r] })}
          </li>
        ))}
        <li>{t('devices.how.repackaged')}</li>
      </ul>
      <p className="text-muted">{t('devices.how.guess')}</p>
      <p className="text-muted">{t('devices.how.min', { min: rules.minPlays })}</p>
      <p className="text-muted">{t('devices.how.minutes')}</p>
      <p className="text-muted">{t('devices.how.share')}</p>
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
  const [shown, setShown] = useState(FIRST_ROWS);
  const list = useRef<HTMLUListElement>(null);
  const grew = useRef(false);
  const fold = (s: string) => s.toLocaleLowerCase(i18n.language);
  const needle = fold(query.trim());
  const rows = data.rows.filter(
    (d) =>
      needle === '' ||
      fold(
        [d.name, d.app, d.platform, d.server.name, ...d.people.list.map((p) => p.name)]
          .filter(Boolean)
          .join(' '),
      ).includes(needle),
  );
  const visible = rows.slice(0, shown);
  // The first row of the ones that appeared takes the focus, so the keyboard continues where it was.
  useEffect(() => {
    if (!grew.current) return;
    grew.current = false;
    list.current?.querySelectorAll<HTMLElement>('a')[Math.max(0, shown - MORE_ROWS)]?.focus();
  }, [shown]);
  // Coming back from a device's page: the row that was opened takes the focus.
  useEffect(() => {
    if (cameFrom === null) return;
    const el = document.querySelector<HTMLElement>(`[data-device="${cameFrom}"]`);
    cameFrom = null;
    el?.focus({ preventScroll: false });
  }, []);
  const choose = (v: Show) =>
    void navigate({ search: (s) => ({ ...s, show: v === 'all' ? undefined : v }), replace: true });
  const options: Array<[Show, string]> = [
    ['all', t('devices.list.all')],
    ['converted', t('devices.list.converted')],
    ['new', t('devices.list.new')],
    ['shared', t('devices.list.shared')],
  ];
  const nothing =
    show === 'converted'
      ? t('devices.list.emptyConverted')
      : show === 'new'
        ? data.newKnown
          ? t('devices.list.emptyNew', { days: data.rules.newDays })
          : t('devices.list.newUnknown', { days: data.rules.newDays * 2 })
        : show === 'shared'
          ? t('devices.list.emptyShared')
          : t('devices.list.none');
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <SectionTitle>{t('devices.list.title')}</SectionTitle>
        <Choice
          label={t('devices.list.filter')}
          hideLabel
          value={show}
          onChange={(v) => choose(v)}
          options={options}
        />
      </div>
      {data.rows.length > SEARCH_FROM ? (
        <TextField
          label={t('devices.list.search')}
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(FIRST_ROWS);
          }}
          autoComplete="off"
          className="max-w-sm"
        />
      ) : null}
      <p role="status" className={query || loading || show !== 'all' ? 'text-sm text-muted' : 'sr-only'}>
        {loading
          ? t('devices.range.updating')
          : query || show !== 'all'
            ? t('devices.list.status', { shown: rows.length, count: data.counts.all })
            : ''}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{query ? t('devices.list.none') : nothing}</p>
      ) : (
        <ul ref={list} className="flex flex-col divide-y divide-border" aria-label={t('devices.list.label')}>
          {visible.map((d) => (
            <DeviceItem key={d.id} d={d} onOpen={onOpen} days={data.days} show={show} />
          ))}
        </ul>
      )}
      {data.truncated ? (
        <p className="text-xs text-muted">
          {t('devices.list.truncated', { max: MAX_ROWS, count: data.counts[show] })}
        </p>
      ) : null}
      {rows.length > FIRST_ROWS ? (
        <div className="flex flex-wrap gap-2">
          {shown < rows.length ? (
            <Button
              variant="ghost"
              onClick={() => {
                grew.current = true;
                setShown(shown + MORE_ROWS);
              }}
            >
              {t('devices.list.more', { count: Math.min(MORE_ROWS, rows.length - shown) })}
            </Button>
          ) : null}
          {shown > FIRST_ROWS ? (
            <Button variant="ghost" onClick={() => setShown(FIRST_ROWS)}>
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
}: {
  d: Row;
  onOpen: (id: number) => void;
  days: number;
  show: Show;
}) {
  const { t, i18n } = useTranslation();
  const { people } = useNames(t, i18n.language);
  const line = [people(d), playerOf(t, d), usualOf(d)].filter(Boolean).join(' · ');
  const state = !d.score.judged
    ? d.score.knownPlays === 0
      ? t('devices.list.noDelivery')
      : t('devices.list.notJudged')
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
        aria-label={t('devices.list.open', { name: d.name })}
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
            <span className="min-w-0 truncate text-sm font-medium">{d.name}</span>
            {d.isNew ? <Badge tone="neutral">{t('devices.list.newBadge')}</Badge> : null}
            {d.shared ? (
              <Badge tone="neutral">{t('devices.list.peopleBadge', { count: d.people.count })}</Badge>
            ) : null}
          </span>
          {line ? <span className="text-xs text-muted text-pretty">{line}</span> : null}
        </span>
        <span className="flex shrink-0 flex-col text-xs text-muted sm:items-end sm:text-right">
          <span className="font-medium text-text">{state}</span>
          {d.main && d.score.judged ? (
            <span className="text-pretty">{t('devices.list.main', { what: what(t, d.main) })}</span>
          ) : null}
          <span>{t('devices.list.lastPlay', { when: formatRelative(d.lastPlayAt, i18n.language) })}</span>
        </span>
      </Link>
    </li>
  );
}

// ------------------------------------------------------------------- device

function DevicePage({ id, days, show }: { id: number; days: number; show?: 'converted' | 'new' | 'shared' }) {
  const { t } = useTranslation();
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
      <div className="grid min-w-0 gap-6 lg:grid-cols-2">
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
  const player = playerOf(t, dev);
  const date = new Intl.DateTimeFormat(i18n.language, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(dev.firstSeenAt));
  const server = dev.server.name ?? '–';
  const s = dev.score;
  const lead =
    dev.plays === 0
      ? t('devices.detail.lead.idle', { name: dev.name })
      : s.knownPlays === 0
        ? t('devices.detail.lead.unknown')
        : !s.judged
          ? t('devices.detail.lead.unjudged', { known: s.knownPlays, min: d.rules.minPlays })
          : dev.delivery.converted === 0
            ? t('devices.detail.lead.clean', { name: dev.name, known: s.knownPlays })
            : t('devices.detail.lead.converted', {
                name: dev.name,
                converted: dev.delivery.converted,
                known: s.knownPlays,
                percent: Math.round((dev.convertedShare ?? 0) * 100),
                because: dev.main ? t('devices.lead.because', { what: what(t, dev.main) }) : '',
                position: d.rank?.position ?? '–',
                of: d.rank?.of ?? '–',
              });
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
          {dev.name}
        </h2>
        <p className="text-sm text-muted text-pretty">
          {player
            ? t('devices.detail.intro', { player, server, date })
            : t('devices.detail.introServer', { server, date })}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {dev.isNew ? <Badge tone="neutral">{t('devices.list.newBadge')}</Badge> : null}
        {dev.shared ? (
          <Badge tone="neutral">{t('devices.list.peopleBadge', { count: dev.people.count })}</Badge>
        ) : null}
      </div>
      <p className="max-w-3xl text-base font-medium text-pretty">{lead}</p>
      <p className="text-sm">
        {s.perWeek !== null
          ? t('devices.detail.load', { value: number(i18n.language, s.perWeek) })
          : t('devices.detail.noLoad')}
      </p>
      {dev.plays > 0 ? (
        <div className="flex flex-col gap-1 text-sm">
          <p className="text-muted text-pretty">
            {usual && dev.usual.share !== null
              ? t('devices.detail.plays.usual', { what: usual, percent: Math.round(dev.usual.share * 100) })
              : t('devices.detail.plays.unknown')}
          </p>
          {shown.length > 0 ? (
            <Disclosure title={t('devices.detail.plays.title')}>
              <dl className="grid max-w-xl gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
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
            </Disclosure>
          ) : null}
        </div>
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
      <SectionTitle>{t('devices.detail.why.title')}</SectionTitle>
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
            display: nb(t('devices.detail.why.display', { time: inMinutes(c.minutes), weight: w[c.reason] })),
            caption: [
              t('devices.detail.why.caption', {
                plays: t('converted.plays', { count: c.plays }),
                percent: Math.round((c.share ?? 0) * 100),
                points: number(i18n.language, parts.get(c.reason)?.points ?? 0),
              }),
              c.reason === 'audio' ? t('devices.detail.why.light') : '',
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
      />
      {estimated > 0 ? (
        <p className="text-xs text-muted">
          {t('devices.detail.why.estimated', { time: inMinutes(estimated) })}
        </p>
      ) : null}
      <Disclosure title={t('devices.how.title')}>
        <HowCounted rules={d.rules} />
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
      return [
        t(`devices.detail.fix.${c.reason === 'audio' ? 'copyAudio' : 'copy'}.${state}`, { to, n }),
        ...(facts.hdrLost ? [t('devices.detail.fix.hdrLost', { to })] : []),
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
        t('devices.detail.fix.sdrReason'),
        t(`devices.detail.fix.sdrCopy.${state}`, { codec: codec(c.videoCodec), n }),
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

/** A fix that, if it works, removes the cause altogether: only then is a share "reached". */
const REMOVES = new Set(['copy', 'textSubtitles', 'sdrCopy']);
/** A glyph before the label, so the three levels of confidence differ by more than a word. */
const GLYPH = { supported: '✓', unconfirmed: '?', none: '–' } as const;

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
      <SectionTitle>{t('devices.detail.fix.title')}</SectionTitle>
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
  const strength = c.fix.kind === 'none' ? 'none' : c.fix.strength;
  const label = c.fix.kind === 'sameCodec' && strength === 'none' ? 'noSingle' : strength;
  const percent = c.share === null ? null : Math.round(c.share * 100);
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
      {percent !== null ? (
        <p className="max-w-3xl text-sm font-medium text-pretty">
          {t('devices.detail.fix.share', { percent })}
          {REMOVES.has(c.fix.kind) ? ` ${t('devices.detail.fix.reach', { percent })}` : ''}
        </p>
      ) : null}
      {fixLines(t, c, d.device).map((p) => (
        <p key={p} className="max-w-3xl text-sm text-pretty">
          {p}
        </p>
      ))}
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
  for (const x of d.trend) if ((x.converted ?? 0) > (peak?.converted ?? 0)) peak = x;
  const peakTotal = peak ? (peak.direct ?? 0) + (peak.repackaged ?? 0) + (peak.converted ?? 0) : 0;
  const text = peak
    ? t('converted.trend.peak', {
        day: dayFmt.format(date(peak.day)),
        converted: inMinutes(peak.converted ?? 0),
        total: inMinutes(peakTotal),
        percent: Math.round(((peak.converted ?? 0) / peakTotal) * 100),
      })
    : t('converted.trend.calm');
  const hours = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('devices.detail.time.title')}</SectionTitle>
      <p className="-mt-2 text-sm text-pretty">{text}</p>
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
        mark={peak ? { key: peak.day, label: t('converted.trend.peakMark') } : undefined}
        gapNote={t('converted.trend.gap')}
        startNote={(day) => t('converted.trend.start', { day })}
        dayHeading={t('converted.trend.day')}
      />
      <p className="text-xs text-muted">{t('devices.detail.time.note')}</p>
    </Card>
  );
}

function Who({ d }: { d: Detail }) {
  const { t, i18n } = useTranslation();
  const dev = d.device;
  const a = dev.addresses;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('devices.detail.people.title')}</SectionTitle>
      {d.people.length === 0 ? (
        <p className="text-sm text-muted">{t('devices.detail.lead.idle', { name: dev.name })}</p>
      ) : (
        <>
          <p className="-mt-2 text-sm text-pretty">
            {t('devices.detail.people.lead', { count: dev.people.count })}
          </p>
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
                    className="min-w-0 truncate text-sm font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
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
      <SectionTitle>{t('devices.detail.titles.title')}</SectionTitle>
      {d.titles.length === 0 ? (
        <p className="text-sm text-muted">{t('devices.detail.titles.none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" aria-label={t('devices.detail.titles.label')}>
          {d.titles.map((x) => (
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
