// Quality › Converted streams: which formats and players make a media server
// convert streams while people watch, what that costs, and what would stop it.
// The answer first (converted time), when it happened, why, then one card per
// player and format with the evidence behind its suggestion. Admins only.
// (Transcoding is the other page: Tdarr converting files on disk.)
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { RankedBars, SegmentBar, StackedArea, tint } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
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
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBitrate, formatDuration } from '../lib/format';

type Reason = 'video' | 'audio' | 'subtitles' | 'hdr' | 'limit' | 'container' | 'unclear';

interface Fix {
  kind: 'copy' | 'checkClient' | 'textSubtitles' | 'sdrCopy' | 'raiseLimit' | 'none';
  strength: 'supported' | 'unconfirmed' | 'none';
  facts: Record<string, string | number | null>;
}

interface Lead {
  id: string;
  client: string | null;
  platform: string | null;
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
  minutes: number;
  plays: number;
}

interface Cluster extends Lead {
  reason: Reason;
  also: Reason[];
  titleCount: number;
  titles: Array<{ title: string; plays: number; minutes: number }>;
  devices: string[];
  deviceCount: number;
  firstAt: string;
  lastAt: string;
  fix: Fix;
}

interface Report {
  days: number;
  plays: { total: number; direct: number; repackaged: number; converted: number; unknown: number };
  silent: Array<{ instanceId: string; name: string; plays: number }>;
  minutes: { direct: number; repackaged: number; converted: number };
  trend: Array<{ day: string; direct: number | null; repackaged: number | null; converted: number | null }>;
  causes: Array<{
    reason: Reason;
    minutes: number;
    plays: number;
    titleCount: number;
    clusterCount: number;
    share: number;
    lead: Lead;
  }>;
  clusters: Cluster[];
  estimatedMinutes: number;
  repackaged: { plays: number; containers: Array<{ container: string | null; plays: number }> };
  truncated: boolean;
}

const RANGES = [7, 30, 90, 365] as const;
/** Clusters shown before "Show more". */
const FIRST = 5;
/** What the server reads at most; the note on a cut range quotes it. */
const MAX_PLAYS = 20_000;

const tz = () => -new Date().getTimezoneOffset();

/** Minutes as people read them: 0 is "0 min", not a rounded-up "1 s". */
const inMinutes = (n: number) => (n < 60 ? `${Math.round(n)} min` : formatDuration(n * 60));

const CODECS: Record<string, string> = {
  hevc: 'HEVC',
  h264: 'H.264',
  av1: 'AV1',
  vp9: 'VP9',
  vp8: 'VP8',
  vc1: 'VC-1',
  mpeg2video: 'MPEG-2',
  mpeg4: 'MPEG-4',
  eac3: 'E-AC-3',
  ac3: 'AC-3',
  truehd: 'TrueHD',
  dts: 'DTS',
  aac: 'AAC',
  flac: 'FLAC',
  opus: 'Opus',
  mp3: 'MP3',
};
const codec = (c: string | null | undefined) => (c ? (CODECS[c.toLowerCase()] ?? c.toUpperCase()) : '');
const HDR: Record<string, string> = { hdr10: 'HDR10', 'hdr10+': 'HDR10+', dv: 'Dolby Vision', hlg: 'HLG' };
const hdrName = (h: string | null | undefined) => (h ? (HDR[h.toLowerCase()] ?? h.toUpperCase()) : '');

/** The player as people know it: its app, with the platform when the app's name does not hold it. */
function playerName(t: TFunction, c: { client: string | null; platform: string | null }): string {
  if (!c.client) return t('converted.unknownPlayer');
  return c.platform && !c.client.toLowerCase().includes(c.platform.toLowerCase())
    ? `${c.client} (${c.platform})`
    : c.client;
}

export function ConvertedStreamsPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/converted-streams' });
  const navigate = useNavigate({ from: '/converted-streams' });
  const days = search.range ?? 30;
  const setSearch = (next: { range?: number; cause?: string | null }) =>
    void navigate({
      search: (s) => ({
        ...s,
        ...(next.range !== undefined
          ? { range: next.range === 30 ? undefined : (next.range as 7 | 90 | 365) }
          : {}),
        ...(next.cause !== undefined ? { cause: next.cause ?? undefined } : {}),
      }),
      replace: true,
    });
  const q = useQuery({
    queryKey: ['streamsConverted', days, tz()],
    queryFn: () => api<Report>(`/api/streams/converted?days=${days}&tz=${tz()}`),
    // A new range keeps the old numbers on screen, dimmed, until the new ones are in.
    placeholderData: (prev) => prev,
    // Reading a year is the heaviest request of the page: once a minute is plenty.
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  const data = q.data;
  const loadingRange = q.isPlaceholderData;
  // A range that failed while the numbers of another stay on screen.
  const rangeFailed = q.isError && !!data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.convertedStreams')}
        intro={t('converted.intro')}
        actions={
          <Choice
            hideLabel
            label={t('converted.range.label')}
            value={String(days)}
            onChange={(v) => setSearch({ range: Number(v) })}
            options={RANGES.map((d) => [String(d), t('converted.range.days', { count: d })])}
          />
        }
      />
      {rangeFailed ? (
        <InlineError
          message={t('converted.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : failed.error && !data ? (
        <InlineError
          {...loadError(t, 'converted.errors.load', failed.error)}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {!data ? (
        failed.error ? null : (
          <ConvertedSkeleton />
        )
      ) : (
        <div
          className={`flex flex-col gap-6 transition-opacity ${loadingRange || rangeFailed ? 'opacity-60' : ''}`}
          aria-busy={loadingRange || undefined}
        >
          <Body
            report={data}
            cause={
              search.cause && data.causes.some((c) => c.reason === search.cause)
                ? (search.cause as Reason)
                : null
            }
            onCause={(cause) => setSearch({ cause })}
          />
        </div>
      )}
    </div>
  );
}

function Body({
  report,
  cause,
  onCause,
}: {
  report: Report;
  cause: Reason | null;
  onCause: (cause: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const names = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const silentPlays = report.silent.reduce((s, x) => s + x.plays, 0);
  if (report.plays.total === 0)
    return (
      <Card>
        <EmptyState title={t('converted.empty.title')} body={t('converted.empty.body')} />
      </Card>
    );
  // Every server that played something says nothing: no zeros, an explanation.
  if (report.silent.length > 0 && silentPlays >= report.plays.total)
    return (
      <Card>
        <EmptyState
          title={
            report.silent.length === 1
              ? t('converted.silent.oneTitle', { name: report.silent[0]!.name })
              : t('converted.silent.manyTitle', { names: names.format(report.silent.map((s) => s.name)) })
          }
          body={t('converted.silent.allBody')}
        />
      </Card>
    );
  return (
    <>
      {report.silent.length > 0 ? (
        <p className="text-sm text-muted" role="note">
          {t(report.silent.length > 1 ? 'converted.silent.someMany' : 'converted.silent.some', {
            count: silentPlays,
            names: names.format(report.silent.map((s) => s.name)),
          })}
        </p>
      ) : null}
      <Hero report={report} />
      <Trend report={report} />
      <Causes report={report} cause={cause} onCause={onCause} />
      {report.causes.length > 0 ? <Fixes report={report} cause={cause} onCause={onCause} /> : null}
      <Repackaged report={report} />
    </>
  );
}

// -------------------------------------------------------------------- hero

const SHADES = { direct: 40, repackaged: 68, converted: 100 } as const;

/** Converted time as the answer, and how it sits among direct play and direct stream. */
function Hero({ report }: { report: Report }) {
  const { t } = useTranslation();
  const { direct, repackaged, converted } = report.minutes;
  const total = direct + repackaged + converted;
  const percent = total > 0 ? Math.round((converted / total) * 100) : 0;
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        {total > 0 ? (
          <>
            <Odometer text={inMinutes(converted)} className={BIG_NUMBER} />
            <span className="text-sm text-muted">{t('converted.hero.of', { count: report.days })}</span>
            <p className="text-base font-medium text-balance">
              {converted === 0
                ? t('converted.hero.none')
                : t('converted.hero.share', { percent, total: inMinutes(total) })}
            </p>
          </>
        ) : (
          <p className="text-base font-medium text-balance">{t('converted.hero.noMinutes')}</p>
        )}
      </div>
      {total > 0 ? (
        <SegmentBar
          tall
          label={t('converted.hero.segments')}
          format={(n) => inMinutes(n)}
          segments={[
            {
              key: 'direct',
              label: t('converted.hero.direct'),
              value: direct,
              tone: 'accent',
              shade: SHADES.direct / 100,
            },
            {
              key: 'repackaged',
              label: t('converted.hero.repackaged'),
              value: repackaged,
              tone: 'accent',
              shade: SHADES.repackaged / 100,
            },
            {
              key: 'converted',
              label: t('converted.hero.converted'),
              value: converted,
              tone: 'accent',
              shade: 1,
            },
          ]}
        />
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------- trend

/** Converted, repackaged and direct time per day from the hourly roll-up, with the day it peaked in words. */
function Trend({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const dayFmt = new Intl.DateTimeFormat(i18n.language, { weekday: 'short', day: 'numeric', month: 'short' });
  const date = (day: string) => new Date(`${day}T12:00:00`);
  const days = report.trend.map((d) => ({
    key: d.day,
    label: dayFmt.format(date(d.day)),
    values: [d.direct, d.repackaged, d.converted],
  }));
  // The busiest day for conversions: the finding the chart proves.
  let peak: (typeof report.trend)[number] | null = null;
  for (const d of report.trend) if ((d.converted ?? 0) > (peak?.converted ?? 0)) peak = d;
  const peakTotal = peak ? (peak.direct ?? 0) + (peak.repackaged ?? 0) + (peak.converted ?? 0) : 0;
  const text = peak
    ? t('converted.trend.peak', {
        day: dayFmt.format(date(peak.day)),
        converted: inMinutes(peak.converted ?? 0),
        total: inMinutes(peakTotal),
        percent: Math.round(((peak.converted ?? 0) / peakTotal) * 100),
      })
    : t('converted.trend.calm');
  const known = report.trend.some((d) => d.converted !== null);
  if (!known) return null;
  const hours = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('converted.trend.title')}</SectionTitle>
      <p className="-mt-2 text-sm text-pretty">{text}</p>
      <StackedArea
        days={days}
        series={[
          { key: 'direct', label: t('converted.hero.direct'), color: tint('accent', SHADES.direct) },
          {
            key: 'repackaged',
            label: t('converted.hero.repackaged'),
            color: tint('accent', SHADES.repackaged),
          },
          { key: 'converted', label: t('converted.hero.converted'), color: tint('accent', SHADES.converted) },
        ]}
        label={t('converted.trend.label')}
        height={200}
        format={(n) => inMinutes(n)}
        axisFormat={(n) => (n === 0 ? '0' : n >= 60 ? `${hours.format(n / 60)} h` : `${n} min`)}
        noRecord={t('converted.trend.noRecord')}
        caption={t('converted.trend.hint')}
      />
    </Card>
  );
}

// ------------------------------------------------------------------ causes

/** The finding for one cause in a sentence, from its biggest cluster. */
function finding(t: TFunction, reason: Reason, plays: number, titles: number, lead: Lead): string {
  const from = codec(lead.videoCodec);
  const hdr = hdrName(lead.hdr);
  const format =
    reason === 'video'
      ? lead.videoCodecOut
        ? t(hdr ? 'converted.causes.format.convertHdr' : 'converted.causes.format.convert', {
            from,
            hdr,
            to: codec(lead.videoCodecOut),
          })
        : t('converted.causes.format.convertFrom', { from })
      : reason === 'audio'
        ? lead.audioCodecOut
          ? t('converted.causes.format.audio', {
              from: codec(lead.audioCodec),
              to: codec(lead.audioCodecOut),
            })
          : t('converted.causes.format.audioFrom', { from: codec(lead.audioCodec) })
        : reason === 'hdr'
          ? hdr || 'HDR'
          : '';
  return t(`converted.causes.finding.${reason}`, {
    plays: t('converted.plays', { count: plays }),
    titles: t('converted.titlesIn', { count: titles }),
    format,
    client: playerName(t, lead),
  });
}

function Causes({
  report,
  cause,
  onCause,
}: {
  report: Report;
  cause: Reason | null;
  onCause: (cause: string | null) => void;
}) {
  const { t } = useTranslation();
  const total = report.causes.reduce((s, c) => s + c.minutes, 0);
  const estimated = total > 0 ? Math.round((report.estimatedMinutes / total) * 100) : 0;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('converted.causes.title')}</SectionTitle>
      {report.causes.length === 0 ? (
        <p className="text-sm text-muted">{t('converted.causes.none')}</p>
      ) : (
        <>
          <p className="-mt-2 text-sm text-muted">{t('converted.causes.hint')}</p>
          <RankedBars
            label={t('converted.causes.label')}
            selected={cause}
            onSelect={onCause}
            bars={report.causes.map((c) => ({
              key: c.reason,
              label: t(`converted.causes.reason.${c.reason}`),
              value: c.minutes,
              display: t('converted.causes.share', {
                time: inMinutes(c.minutes),
                percent: Math.round(c.share * 100),
              }),
              caption: finding(t, c.reason, c.plays, c.titleCount, c.lead),
            }))}
          />
          {estimated > 0 ? (
            <p className="text-xs text-muted">{t('converted.causes.estimated', { percent: estimated })}</p>
          ) : null}
          {report.truncated ? (
            <p className="text-xs text-muted">{t('converted.causes.truncated', { count: MAX_PLAYS })}</p>
          ) : null}
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------- fixes

function heading(t: TFunction, c: Cluster): string {
  const client = playerName(t, c);
  const from = codec(c.videoCodec);
  const hdr = hdrName(c.hdr);
  switch (c.reason) {
    case 'video':
      return t('converted.fixes.heading.video', {
        client,
        from: hdr ? `${from} ${hdr}` : from,
        to: codec(c.videoCodecOut),
      });
    case 'audio':
      return t('converted.fixes.heading.audio', {
        client,
        from: codec(c.audioCodec),
        to: codec(c.audioCodecOut),
      });
    case 'hdr':
      return t('converted.fixes.heading.hdr', { client, from, hdr: hdr || 'HDR' });
    case 'limit':
      return t('converted.fixes.heading.limit', { client, from });
    default:
      return t(`converted.fixes.heading.${c.reason === 'subtitles' ? 'subtitles' : 'unclear'}`, { client });
  }
}

/** The suggestion as a sentence, quoting the numbers it rests on. */
function fixText(t: TFunction, c: Cluster): string {
  const { kind, strength, facts } = c.fix;
  const n = Number(facts.n ?? 0);
  switch (kind) {
    case 'copy':
      return t(
        `converted.fixes.${c.reason === 'audio' ? 'copyAudio' : 'copy'}.${strength === 'supported' ? 'supported' : 'unconfirmed'}`,
        {
          to: codec(String(facts.to ?? '')),
          n,
        },
      );
    case 'checkClient':
      return t(
        `converted.fixes.checkClient.${c.reason === 'audio' ? 'audio' : c.reason === 'hdr' ? 'hdr' : 'video'}`,
        {
          codec: codec(String(facts.codec ?? '')),
          n,
        },
      );
    case 'textSubtitles':
    case 'sdrCopy':
      return t(`converted.fixes.${kind}.${strength === 'supported' ? 'supported' : 'unconfirmed'}`, {
        codec: codec(c.videoCodec),
        n,
      });
    case 'raiseLimit':
      return t(`converted.fixes.raiseLimit.${strength === 'supported' ? 'supported' : 'unconfirmed'}`, {
        source: facts.source ? formatBitrate(Number(facts.source)) : '',
        sent: facts.sent ? formatBitrate(Number(facts.sent)) : '',
      });
    default:
      return t(`converted.fixes.none.${c.reason === 'limit' ? 'limit' : 'unclear'}`, {
        source: facts.source ? formatBitrate(Number(facts.source)) : '',
        sent: facts.sent ? formatBitrate(Number(facts.sent)) : '',
      });
  }
}

function Fixes({
  report,
  cause,
  onCause,
}: {
  report: Report;
  cause: Reason | null;
  onCause: (cause: string | null) => void;
}) {
  const { t } = useTranslation();
  const tabs = useTabs();
  const [all, setAll] = useState(false);
  const shown = report.clusters.filter((c) => !cause || c.reason === cause);
  const list = all ? shown : shown.slice(0, FIRST);
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('converted.fixes.title')}</SectionTitle>
      {cause ? (
        <p className="-mt-2 flex flex-wrap items-center gap-x-3 text-sm text-muted">
          {t('converted.fixes.only', { cause: t(`converted.causes.reason.${cause}`) })}
          <button
            type="button"
            onClick={() => onCause(null)}
            className="-mx-1 inline-flex min-h-8 items-center rounded px-1 font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {t('converted.fixes.showAll')}
          </button>
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-border" aria-label={t('converted.fixes.label')}>
        {list.map((c) => (
          <FixItem key={c.id} cluster={c} />
        ))}
      </ul>
      {shown.length > FIRST ? (
        <div>
          <Button variant="ghost" onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? t('converted.fixes.fewer') : t('converted.fixes.more', { count: shown.length - FIRST })}
          </Button>
        </div>
      ) : null}
      {tabs.data?.tabs.includes('tdarr') ? (
        <p className="text-xs text-muted">
          {t('converted.fixes.transcodingLead')}{' '}
          <Link to="/tdarr" className="text-accent underline-offset-4 hover:underline">
            {t('ui.tabs.tdarr')}
          </Link>
          .
        </p>
      ) : null}
    </Card>
  );
}

function FixItem({ cluster: c }: { cluster: Cluster }) {
  const { t, i18n } = useTranslation();
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const date = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const rest = c.titleCount - c.titles.length;
  const more = c.deviceCount - c.devices.length;
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 text-base font-semibold text-pretty">{heading(t, c)}</h3>
        <span className="text-xs text-muted tabular-nums">
          {t('converted.fixes.meta', {
            plays: t('converted.plays', { count: c.plays }),
            titles: t('converted.titles', { count: c.titleCount }),
            time: inMinutes(c.minutes),
          })}
        </span>
      </div>
      <p className="max-w-3xl text-sm text-pretty">{fixText(t, c)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={c.fix.strength === 'supported' ? 'ok' : 'neutral'}>
          {t(`converted.fixes.strength.${c.fix.strength}`)}
        </Badge>
        {c.also.length > 0 ? (
          <span className="text-xs text-muted">
            {t('converted.fixes.also', {
              list: list.format(c.also.map((r) => t(`converted.causes.reason.${r}`))),
            })}
          </span>
        ) : null}
      </div>
      <Disclosure title={t('converted.fixes.evidence')}>
        <div className="flex flex-col gap-2 text-sm">
          <ul className="flex flex-col gap-1" aria-label={t('converted.fixes.titles')}>
            {c.titles.map((x) => (
              <li key={x.title} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">{x.title}</span>
                <span className="shrink-0 text-xs text-muted tabular-nums">
                  {t('converted.plays', { count: x.plays })} · {inMinutes(x.minutes)}
                </span>
              </li>
            ))}
            {rest > 0 ? (
              <li className="text-xs text-muted">{t('converted.fixes.moreTitles', { count: rest })}</li>
            ) : null}
          </ul>
          <p className="text-xs text-muted">
            {more > 0
              ? t('converted.fixes.devicesMore', { list: list.format(c.devices), count: more })
              : t('converted.fixes.devices', { list: list.format(c.devices) })}
          </p>
          <p className="text-xs text-muted">
            {t('converted.fixes.period', {
              from: date.format(new Date(c.firstAt)),
              to: date.format(new Date(c.lastAt)),
            })}
          </p>
        </div>
      </Disclosure>
    </li>
  );
}

// -------------------------------------------------------------- repackaged

/** Direct streams cost little and are left out of the causes: one line says so. */
function Repackaged({ report }: { report: Report }): ReactNode {
  const { t, i18n } = useTranslation();
  const r = report.repackaged;
  if (r.plays === 0) return null;
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const containers = r.containers
    .slice(0, 3)
    .map((c) => (c.container ? c.container.toUpperCase() : t('converted.repackaged.unknownContainer')));
  return (
    <p className="text-sm text-muted">
      {t('converted.repackaged.note', { count: r.plays, containers: list.format(containers) })}
    </p>
  );
}

// ---------------------------------------------------------------- skeleton

function ConvertedSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <Skeleton className="h-36 rounded-[var(--radius-card)]" />
      <Skeleton className="h-64 rounded-[var(--radius-card)]" />
      <Skeleton className="h-64 rounded-[var(--radius-card)]" />
    </div>
  );
}
