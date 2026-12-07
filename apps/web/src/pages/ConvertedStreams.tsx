// Quality › Converted streams: which formats and players make a media server
// convert streams while people watch, what that costs, and what would stop it.
// The answer first (converted time, and what to change first), when it
// happened, why, then one card per player and format with the evidence behind
// its suggestion. Admins only.
// (Transcoding is the other page: Tdarr converting files on disk.)
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  kind:
    'copy' | 'checkClient' | 'textSubtitles' | 'sdrCopy' | 'hdrFormat' | 'channels' | 'sameCodec' | 'none';
  strength: 'supported' | 'unconfirmed' | 'none';
  facts: Record<string, string | number | null>;
}

interface Evidence {
  sourceDirect: number;
  sourceConverted: number;
  otherSourceDirect: number;
  targetDirect: number;
  hdrDirect: number;
  sdrDirect: number;
  subtitlesDirect: number;
  playerDevices: number;
}

interface Cluster {
  id: string;
  reason: Reason;
  also: Reason[];
  client: string | null;
  platform: string | null;
  videoCodec: string | null;
  videoCodecOut: string | null;
  audioCodec: string | null;
  audioCodecOut: string | null;
  hdr: string | null;
  minutes: number;
  plays: number;
  titleCount: number;
  titles: Array<{ title: string; plays: number; minutes: number }>;
  devices: string[];
  deviceCount: number;
  firstAt: string;
  lastAt: string;
  estimatedMinutes: number;
  evidence: Evidence;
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
    share: number | null;
    estimatedMinutes: number;
  }>;
  clusters: Cluster[];
  zeroMinutePlays: number;
  estimatedMinutes: number;
  exactFrom: string | null;
  playsFrom: string | null;
  repackaged: { plays: number; containers: Array<{ container: string | null; plays: number }> };
  truncated: boolean;
}

const RANGES = [7, 30, 90, 365] as const;
/** Cards shown before "Show more". */
const FIRST = 1;
/** What the server reads at most; the note on a cut range quotes it. */
const MAX_PLAYS = 20_000;
const FIXES_ID = 'converted-fixes';

const tz = () => -new Date().getTimezoneOffset();

/** Values stay on one line: "66 h 23 min" is never broken after the "h". */
export const nb = (s: string) => s.replace(/ /g, ' ');

/** Minutes as people read them: 0 is "0 min", not a rounded-up "1 s". */
export const inMinutes = (n: number) => nb(n < 60 ? `${Math.round(n)} min` : formatDuration(n * 60));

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
export const codec = (c: string | null | undefined) =>
  c ? (CODECS[c.toLowerCase()] ?? c.toUpperCase()) : '';
const HDR: Record<string, string> = { hdr10: 'HDR10', 'hdr10+': 'HDR10+', dv: 'Dolby Vision', hlg: 'HLG' };
export const hdrName = (h: string | null | undefined) => (h ? (HDR[h.toLowerCase()] ?? h.toUpperCase()) : '');

/** The player as people know it: its app, with the platform when the app's name does not hold it. */
function playerName(t: TFunction, c: { client: string | null; platform: string | null }): string {
  if (!c.client) return t('converted.unknownPlayer');
  return c.platform && !c.client.toLowerCase().includes(c.platform.toLowerCase())
    ? `${c.client} (${c.platform})`
    : c.client;
}

/** A play of the browser: the page may suggest another app for the same device. */
export const isBrowser = (c: { client: string | null; platform: string | null }) =>
  /\b(web|browser|chrome|firefox|safari|edge)\b/i.test(`${c.client ?? ''} ${c.platform ?? ''}`);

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
    // A new range keeps the old numbers on screen until the new ones are in.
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
          <div className="flex items-center gap-3">
            {/* Text, not dimming: the numbers stay as readable as they were. */}
            <span role="status" className="text-sm text-muted">
              {loadingRange ? t('converted.range.updating') : ''}
            </span>
            <Choice
              hideLabel
              label={t('converted.range.label')}
              value={String(days)}
              onChange={(v) => setSearch({ range: Number(v) })}
              options={RANGES.map((d) => [String(d), t('converted.range.days', { count: d })])}
            />
          </div>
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
        <div className="flex flex-col gap-6" aria-busy={loadingRange || undefined}>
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
    </>
  );
}

// -------------------------------------------------------------------- hero

// Healthy delivery carries no colour: direct play and direct stream are greys, only converted time is accent.
const SHADES = { direct: 30, repackaged: 55, converted: 100 } as const;

/** Converted time as the answer, what to change first, and how it sits among direct play and direct stream. */
function Hero({ report }: { report: Report }) {
  const { t } = useTranslation();
  const { direct, repackaged, converted } = report.minutes;
  const total = direct + repackaged + converted;
  const percent = total > 0 ? Math.round((converted / total) * 100) : 0;
  // What to change first: the biggest group that has something to suggest, a picture before sound (the heavy part).
  // Only when none has a suggestion does it fall back to the biggest one.
  const picture = (c: Cluster) => c.reason !== 'audio';
  const first =
    report.clusters.find((c) => c.fix.kind !== 'none' && picture(c)) ??
    report.clusters.find((c) => c.fix.kind !== 'none') ??
    report.clusters.find(picture) ??
    report.clusters[0];
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        {total > 0 ? (
          <>
            <Odometer text={inMinutes(converted)} className={BIG_NUMBER} />
            <span className="text-sm text-muted">{t('converted.hero.of', { count: report.days })}</span>
            <p className="text-base font-medium text-balance">
              {converted > 0
                ? t('converted.hero.share', { percent, total: inMinutes(total) })
                : // Plays flagged as converted without a converted minute on record are still listed below.
                  t(report.causes.length > 0 ? 'converted.hero.noneEstimated' : 'converted.hero.none')}
            </p>
            {first ? (
              <p className="flex flex-wrap items-baseline gap-x-3 text-sm">
                <span className="min-w-0 text-pretty">
                  {t('converted.hero.start', { what: heading(t, first) })}
                </span>
                <TextButton onClick={goToFixes}>{t('converted.hero.seeWhat')}</TextButton>
              </p>
            ) : null}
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
              tone: 'neutral',
              shade: SHADES.direct / 100,
            },
            {
              key: 'repackaged',
              label: t('converted.hero.repackaged'),
              value: repackaged,
              tone: 'neutral',
              shade: SHADES.repackaged / 100,
              hatched: true,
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
      {total > 0 ? (
        <Disclosure title={t('converted.hero.what')}>
          <div className="flex max-w-3xl flex-col gap-2 text-sm text-pretty">
            <p>{t('converted.hero.def1')}</p>
            <p>{t('converted.hero.def2')}</p>
            <p>{t('converted.hero.def3')}</p>
          </div>
        </Disclosure>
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
  // Converted time at the bottom of the stack, where its own size can be read from the axis.
  const days = report.trend.map((d) => ({
    key: d.day,
    label: dayFmt.format(date(d.day)),
    values: [d.converted, d.repackaged, d.direct],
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
          { key: 'converted', label: t('converted.hero.converted'), color: tint('accent', SHADES.converted) },
          {
            key: 'repackaged',
            label: t('converted.hero.repackaged'),
            color: tint('neutral', SHADES.repackaged),
            hatched: true,
          },
          { key: 'direct', label: t('converted.hero.direct'), color: tint('neutral', SHADES.direct) },
        ]}
        label={t('converted.trend.label')}
        height={200}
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
    </Card>
  );
}

// ------------------------------------------------------------------ causes

/** Scroll to the suggestions and put the focus on their heading. */
function goToFixes() {
  const h = document.getElementById(FIXES_ID)?.querySelector('h2');
  if (!h) return;
  h.tabIndex = -1;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  h.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  h.focus({ preventScroll: true });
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
  const { t, i18n } = useTranslation();
  const day = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' });
  const dayYear = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const total = report.causes.reduce((s, c) => s + c.minutes, 0);
  const estimated = total > 0 ? Math.round((report.estimatedMinutes / total) * 100) : 0;
  const exactFrom = report.exactFrom ? day.format(new Date(report.exactFrom)) : '';
  // The minutes reach back to the hourly roll-up; the causes only as far as the plays Wardarr still keeps.
  const firstRecorded = report.trend.find((d) => d.converted !== null)?.day ?? null;
  const shortRetention =
    report.playsFrom !== null && firstRecorded !== null && report.playsFrom > firstRecorded;
  // The finding the chart shows, in a sentence: the biggest cause and how much the first two make.
  const [c0, c1] = report.causes;
  const lead =
    c0 && c0.share !== null
      ? c1 && c1.share !== null
        ? t('converted.causes.lead', {
            cause: t(`converted.causes.reason.${c0.reason}`),
            percent: Math.round(c0.share * 100),
            time: inMinutes(c0.minutes),
            top: Math.round((c0.share + c1.share) * 100),
          })
        : t('converted.causes.leadOne', {
            cause: t(`converted.causes.reason.${c0.reason}`),
            time: inMinutes(c0.minutes),
          })
      : null;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('converted.causes.title')}</SectionTitle>
      {report.causes.length === 0 ? (
        <p className="text-sm text-muted">{t('converted.causes.none')}</p>
      ) : (
        <>
          {lead ? <p className="-mt-2 text-sm text-pretty">{lead}</p> : null}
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
                percent: Math.round((c.share ?? 0) * 100),
              }),
              // Sound alone is light work: the bar says so, so a big audio bar is not read as a big cost.
              caption: t(c.reason === 'audio' ? 'converted.causes.countsLight' : 'converted.causes.counts', {
                plays: t('converted.plays', { count: c.plays }),
                titles: t('converted.titles', { count: c.titleCount }),
              }),
            }))}
          />
          {cause ? (
            <div className="-mt-1">
              <TextButton onClick={goToFixes}>{t('converted.causes.seeThem')}</TextButton>
            </div>
          ) : null}
          {report.truncated ? (
            <p className="text-xs text-muted">
              {t('converted.causes.truncated', {
                max: new Intl.NumberFormat(i18n.language).format(MAX_PLAYS),
              })}
            </p>
          ) : null}
          {shortRetention ? (
            <p className="text-xs text-muted">
              {t('converted.causes.retention', {
                date: dayYear.format(new Date(`${report.playsFrom}T12:00:00`)),
              })}
            </p>
          ) : null}
          <Disclosure title={t('converted.causes.about')}>
            <div className="flex max-w-3xl flex-col gap-2 text-xs text-muted text-pretty">
              <p>{t('converted.causes.hint')}</p>
              {estimated > 0 ? (
                <p>
                  {t(report.exactFrom ? 'converted.causes.estimated' : 'converted.causes.estimatedNoRecord', {
                    percent: estimated,
                    date: exactFrom,
                  })}
                </p>
              ) : null}
              {report.zeroMinutePlays > 0 ? (
                <p>{t('converted.causes.zero', { count: report.zeroMinutePlays })}</p>
              ) : null}
              <Repackaged report={report} />
            </div>
          </Disclosure>
        </>
      )}
    </Card>
  );
}

function TextButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-mx-1 inline-flex min-h-8 items-center rounded px-1 text-sm font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      {children}
    </button>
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

/** The suggestion: a sentence or two on the card, and the longer explanation for its details. */
function fixText(t: TFunction, c: Cluster): { short: string[]; more: string[] } {
  const { kind, strength, facts } = c.fix;
  const n = Number(facts.n ?? 0);
  const devices = t('converted.deviceCount', { count: Number(facts.devices ?? 0) });
  const state = strength === 'supported' ? 'supported' : 'unconfirmed';
  const source = facts.source ? formatBitrate(Number(facts.source)) : '';
  const sent = facts.sent ? formatBitrate(Number(facts.sent)) : '';
  switch (kind) {
    case 'copy': {
      const to = codec(String(facts.to ?? ''));
      const short = [
        t(`converted.fixes.${c.reason === 'audio' ? 'copyAudio' : 'copy'}.${state}`, { to, devices, n }),
      ];
      // Other devices of this app played it directly: the app is not what cannot, so say where else to look.
      if (facts.other)
        short.push(
          t('converted.fixes.copy.other', {
            codec: codec(c.reason === 'audio' ? c.audioCodec : c.videoCodec),
          }),
        );
      if (facts.hdrLost) short.push(t('converted.fixes.hdrLost', { to }));
      const more =
        c.reason === 'audio'
          ? [t('converted.fixes.copyAudio.more')]
          : c.reason === 'video' && c.videoCodec?.toLowerCase() === 'hevc' && isBrowser(c)
            ? [t('converted.fixes.browserHevc')]
            : [];
      return { short, more };
    }
    case 'checkClient': {
      const k = c.reason === 'audio' ? 'audio' : c.reason === 'hdr' ? 'hdr' : 'video';
      return {
        short: [
          t(`converted.fixes.checkClient.${k}`, { codec: codec(String(facts.codec ?? '')), devices, n }),
        ],
        more: [t(`converted.fixes.checkClient.${k}More`)],
      };
    }
    case 'hdrFormat':
      return {
        short: [
          t('converted.fixes.hdrFormat.short', {
            codec: codec(String(facts.codec ?? '')),
            hdr: hdrName(String(facts.hdr ?? '')),
            devices,
            n,
          }),
        ],
        more: [t('converted.fixes.hdrFormat.more')],
      };
    case 'channels':
      return {
        short: [t('converted.fixes.channels.short', { codec: codec(String(facts.codec ?? '')) })],
        more: [t('converted.fixes.channels.more')],
      };
    case 'textSubtitles':
      return {
        short: [
          t('converted.fixes.textSubtitles.short'),
          ...(facts.alsoVideo ? [t('converted.fixes.textSubtitles.alsoVideo')] : []),
        ],
        more: [t('converted.fixes.textSubtitles.more')],
      };
    case 'sdrCopy':
      return {
        short: [
          t('converted.fixes.sdrCopy.reason'),
          t(`converted.fixes.sdrCopy.${state}`, { codec: codec(c.videoCodec), devices, n }),
        ],
        more: [],
      };
    case 'sameCodec': {
      const variant = source && sent ? (facts.nearFile ? 'nearFile' : 'rates') : 'plain';
      return {
        short: [
          t(`converted.fixes.sameCodec.${variant}`, { codec: codec(c.videoCodec), source, sent }),
          ...(facts.hdr ? [t('converted.fixes.sameCodec.hdr')] : []),
          // Where a limit would be set, in one line: the long version is under the details.
          ...(variant === 'nearFile' ? [] : [t('converted.fixes.sameCodec.settings')]),
        ],
        more: [t('converted.fixes.sameCodec.causes'), t('converted.fixes.sameCodec.where')],
      };
    }
    default:
      return {
        short: [
          t(`converted.fixes.none.${c.reason === 'video' || c.reason === 'audio' ? 'unknown' : 'unclear'}`),
        ],
        more: [],
      };
  }
}

/** What the suggestion was judged on, as counts of this player's plays. */
function basis(t: TFunction, c: Cluster): string {
  const e = c.evidence;
  const hdr = hdrName(c.hdr);
  switch (c.reason) {
    case 'video':
      return t('converted.fixes.basis.video', {
        from: hdr ? `${codec(c.videoCodec)} ${hdr}` : codec(c.videoCodec),
        to: codec(c.videoCodecOut),
        direct: e.sourceDirect,
        converted: e.sourceConverted,
        target: e.targetDirect,
      });
    case 'audio':
      return t('converted.fixes.basis.audio', {
        from: codec(c.audioCodec),
        to: codec(c.audioCodecOut),
        direct: e.sourceDirect,
        converted: e.sourceConverted,
        target: e.targetDirect,
      });
    case 'hdr':
      return t('converted.fixes.basis.hdr', {
        codec: codec(c.videoCodec),
        hdr: e.hdrDirect,
        sdr: e.sdrDirect,
      });
    case 'subtitles':
      return t('converted.fixes.basis.subtitles', { n: e.subtitlesDirect });
    case 'limit':
      return c.fix.facts.source && c.fix.facts.sent
        ? t('converted.fixes.basis.limit', {
            source: formatBitrate(Number(c.fix.facts.source)),
            sent: formatBitrate(Number(c.fix.facts.sent)),
          })
        : t('converted.fixes.basis.limitUnknown');
    default:
      return t('converted.fixes.basis.unclear');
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
  const list = useRef<HTMLUListElement>(null);
  const opened = useRef(false);
  const shown = report.clusters.filter((c) => !cause || c.reason === cause);
  const chosen = report.causes.find((c) => c.reason === cause);
  const cards = all ? shown : shown.slice(0, FIRST);
  // After "Show more" the focus moves to the first card that appeared, so the keyboard continues there.
  useEffect(() => {
    if (!opened.current) return;
    opened.current = false;
    list.current?.children[FIRST]?.querySelector<HTMLElement>('h3')?.focus();
  }, [all]);
  return (
    <div id={FIXES_ID} className="min-w-0">
      <Card className="flex min-w-0 flex-col gap-3">
        {/* The filter lives with what it filters. The row keeps its height, so choosing a cause moves nothing. */}
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <SectionTitle>{t('converted.fixes.title')}</SectionTitle>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3">
            {/* Always there, so a screen reader hears the filter when it is chosen. */}
            <p role="status" className={cause ? 'text-sm font-medium' : 'sr-only'}>
              {cause && chosen
                ? t(
                    shown.length < chosen.clusterCount
                      ? 'converted.causes.filteredPartial'
                      : 'converted.causes.filtered',
                    {
                      cause: t(`converted.causes.reason.${cause}`),
                      shown: shown.length,
                      suggestions: t('converted.suggestions', { count: chosen.clusterCount }),
                    },
                  )
                : ''}
            </p>
            {cause ? (
              <TextButton onClick={() => onCause(null)}>{t('converted.causes.showAll')}</TextButton>
            ) : null}
          </div>
        </div>
        {shown.length === 0 ? (
          <p className="text-sm text-muted">{t('converted.fixes.empty')}</p>
        ) : (
          <ul
            ref={list}
            className="flex flex-col divide-y divide-border"
            aria-label={t('converted.fixes.label')}
          >
            {cards.map((c) => (
              <FixItem key={c.id} cluster={c} />
            ))}
          </ul>
        )}
        {shown.length > FIRST ? (
          <div>
            <Button
              variant="ghost"
              onClick={() => {
                opened.current = !all;
                setAll(!all);
              }}
              aria-expanded={all}
            >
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
    </div>
  );
}

/** A glyph before the label, so the three levels of confidence differ by more than a word. */
const GLYPH = { supported: '✓', unconfirmed: '?', none: '–' } as const;

function FixItem({ cluster: c }: { cluster: Cluster }) {
  const { t, i18n } = useTranslation();
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const date = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const rest = c.titleCount - c.titles.length;
  const more = c.deviceCount - c.devices.length;
  const strength = c.fix.kind === 'none' ? 'none' : c.fix.strength;
  // A same-codec conversion with no remedy to name says that, not "nothing": the card still explains it.
  const strengthLabel = c.fix.kind === 'sameCodec' && strength === 'none' ? 'noSingle' : strength;
  const text = fixText(t, c);
  const unnamed = !c.client && !c.platform;
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 tabIndex={-1} className="min-w-0 text-base font-semibold text-pretty outline-none">
          {heading(t, c)}
        </h3>
        <span className="text-xs text-muted tabular-nums">
          {t(c.estimatedMinutes > 0 ? 'converted.fixes.metaEstimated' : 'converted.fixes.meta', {
            plays: t('converted.plays', { count: c.plays }),
            titles: t('converted.titles', { count: c.titleCount }),
            time: inMinutes(c.minutes),
          })}
        </span>
      </div>
      {text.short.map((p) => (
        <p key={p} className="max-w-3xl text-sm text-pretty">
          {p}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="neutral">
          <span aria-hidden>{GLYPH[strength]}</span>
          {t(`converted.fixes.strength.${strengthLabel}`)}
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
          {text.more.map((p) => (
            <p key={p} className="max-w-3xl text-pretty">
              {p}
            </p>
          ))}
          <p>{basis(t, c)}</p>
          {c.evidence.otherSourceDirect > 0 ? (
            <p>{t('converted.fixes.basis.other', { n: c.evidence.otherSourceDirect })}</p>
          ) : null}
          <p className="text-xs text-muted">
            {unnamed
              ? t('converted.fixes.basis.unnamed')
              : t('converted.fixes.basis.player', {
                  player: playerName(t, c),
                  devices: t('converted.fixes.basis.devicesSeen', { count: c.evidence.playerDevices }),
                })}
          </p>
          {c.estimatedMinutes > 0 ? (
            <p className="text-xs text-muted">
              {t('converted.fixes.estimated', { time: inMinutes(c.estimatedMinutes) })}
            </p>
          ) : null}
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
  return <p>{t('converted.repackaged.note', { count: r.plays, containers: list.format(containers) })}</p>;
}

// ---------------------------------------------------------------- skeleton

function ConvertedSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <span role="status" className="sr-only">
        {t('converted.loading')}
      </span>
      <Skeleton className="h-36 rounded-[var(--radius-card)]" />
      <Skeleton className="h-64 rounded-[var(--radius-card)]" />
      <Skeleton className="h-64 rounded-[var(--radius-card)]" />
    </div>
  );
}
