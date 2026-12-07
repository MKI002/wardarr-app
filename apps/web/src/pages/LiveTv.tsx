// Watching › Live TV: which channels are watched, when, and whether the tuners are enough. Viewers of one channel
// share one tuner, so the tuner question is about different channels at once. What a server says about its
// tuners can be "not said": the page then shows the demand and does not judge it. Admins only.
// (Statistics counts films and shows only; it says how much live TV it leaves out and links here.)
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { RankedBars, StackedArea, tint } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import {
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  SectionTitle,
  Skeleton,
  useLoadError,
} from '../components/ui';
import { WeekRhythm } from '../components/WeekRhythm';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { inMinutes } from './ConvertedStreams';

type Tuners =
  { state: 'known'; count: number; atLeast: boolean } | { state: 'unknown' } | { state: 'unreachable' };

interface Report {
  days: number;
  recordedFrom: string | null;
  liveFrom: string | null;
  plays: number;
  playedMs: number;
  viewers: number;
  truncated: boolean;
  coveredFrom: string | null;
  servers: Array<{ id: string; name: string; playedMs: number; tuners: Tuners }>;
  server: string | null;
  channels: Array<{ name: string; plays: number; playedMs: number; viewers: number }>;
  more: { channels: number; plays: number; playedMs: number };
  unnamedPlays: number;
  rhythm: number[][];
  perDay: Array<{ day: string; channels: number | null; streams: number | null; atMost: boolean }>;
  peak: { channels: number; streams: number; at: string; atMost: boolean } | null;
  daysAtLimit: number | null;
}

const RANGES = [7, 30, 90, 365] as const;
/** What the server reads at most; the note on a cut range quotes it. */
const MAX_PLAYS = 20_000;
const tz = () => -new Date().getTimezoneOffset();

export function LiveTvPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/live-tv' });
  const navigate = useNavigate({ from: '/live-tv' });
  const days = search.range ?? 30;
  const setSearch = (next: { range?: number; server?: string | null }) =>
    void navigate({
      search: (s) => ({
        ...s,
        ...(next.range !== undefined
          ? { range: next.range === 30 ? undefined : (next.range as 7 | 90 | 365) }
          : {}),
        ...(next.server !== undefined ? { server: next.server ?? undefined } : {}),
      }),
      replace: true,
    });
  const q = useQuery({
    queryKey: ['streamsLiveTv', days, search.server ?? '', tz()],
    queryFn: () =>
      api<Report>(
        `/api/streams/live-tv?days=${days}&tz=${tz()}${search.server ? `&server=${encodeURIComponent(search.server)}` : ''}`,
      ),
    // A new range keeps the old numbers on screen until the new ones are in.
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  const data = q.data;
  const loadingRange = q.isPlaceholderData;
  const rangeFailed = q.isError && !!data;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.liveTv')}
        intro={t('liveTv.intro')}
        actions={
          <div className="flex items-center gap-3">
            <span role="status" className="text-sm text-muted">
              {loadingRange ? t('liveTv.range.updating') : ''}
            </span>
            <Choice
              hideLabel
              label={t('liveTv.range.label')}
              value={String(days)}
              onChange={(v) => setSearch({ range: Number(v) })}
              options={RANGES.map((d) => [String(d), t('liveTv.range.days', { count: d })])}
            />
          </div>
        }
      />
      {rangeFailed ? (
        <InlineError
          message={t('liveTv.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : failed.error && !data ? (
        <InlineError
          {...loadError(t, 'liveTv.errors.load', failed.error)}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {!data ? (
        failed.error ? null : (
          <div className="flex flex-col gap-6" aria-busy>
            <Skeleton className="h-40" />
            <Skeleton className="h-72" />
          </div>
        )
      ) : (
        <div className="flex flex-col gap-6" aria-busy={loadingRange || undefined}>
          <Body report={data} onServer={(id) => setSearch({ server: id })} />
        </div>
      )}
    </div>
  );
}

function Body({ report, onServer }: { report: Report; onServer: (id: string) => void }) {
  const { t } = useTranslation();
  if (report.plays === 0)
    return (
      <Card>
        <EmptyState title={t('liveTv.empty.title')} body={t('liveTv.empty.body')} />
      </Card>
    );
  return (
    <>
      <Hero report={report} />
      {/* The tuner answer comes right after the numbers: it is what the page is asked for. */}
      <TunerDemand report={report} onServer={onServer} />
      <Channels report={report} />
      <Card className="flex min-w-0 flex-col gap-3">
        <SectionTitle>{t('liveTv.rhythm.title')}</SectionTitle>
        <WeekRhythm minutes={report.rhythm} ns="liveTv" />
      </Card>
      <Notes report={report} />
    </>
  );
}

// -------------------------------------------------------------------- hero

/** Time watched as the answer, on how many channels. */
function Hero({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const channels = report.channels.length + report.more.channels;
  return (
    <Card className="flex flex-col gap-1.5">
      <Odometer text={inMinutes(report.playedMs / 60_000)} className={BIG_NUMBER} />
      <span className="text-sm text-muted">{t('liveTv.hero.of', { count: report.days })}</span>
      <p className="text-base font-medium text-balance">
        {t('liveTv.hero.line', {
          tuneins: t('liveTv.hero.tuneins', { count: report.plays, formatted: n.format(report.plays) }),
          channels:
            channels > 0
              ? t('liveTv.hero.channels', { count: channels, formatted: n.format(channels) })
              : t('liveTv.hero.noChannels'),
          accounts: t('liveTv.hero.accounts', { count: report.viewers, formatted: n.format(report.viewers) }),
        })}
      </p>
    </Card>
  );
}

// ---------------------------------------------------------------- channels

/** The channels, ranked by time watched, with the biggest in words. */
function Channels({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const top = report.channels[0];
  const share = top && report.playedMs > 0 ? Math.round((top.playedMs / report.playedMs) * 100) : 0;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('liveTv.channels.title')}</SectionTitle>
      {!top ? (
        <p className="text-sm text-muted">{t('liveTv.channels.none')}</p>
      ) : (
        <>
          <p className="-mt-2 text-sm text-pretty">
            {t('liveTv.channels.lead', { name: top.name, percent: share })}
          </p>
          <RankedBars
            label={t('liveTv.channels.label')}
            bars={report.channels.map((c) => ({
              key: c.name,
              label: c.name,
              value: c.playedMs,
              display: inMinutes(c.playedMs / 60_000),
              caption: t('liveTv.channels.caption', {
                tuneins: t('liveTv.hero.tuneins', { count: c.plays, formatted: n.format(c.plays) }),
                accounts: t('liveTv.hero.accounts', { count: c.viewers, formatted: n.format(c.viewers) }),
              }),
            }))}
          />
          {report.more.channels > 0 || report.unnamedPlays > 0 ? (
            <p className="text-xs text-muted">
              {report.more.channels > 0
                ? t('liveTv.channels.more', {
                    count: report.more.channels,
                    time: inMinutes(report.more.playedMs / 60_000),
                  })
                : ''}
              {report.more.channels > 0 && report.unnamedPlays > 0 ? ' ' : ''}
              {report.unnamedPlays > 0
                ? t('liveTv.channels.unnamed', {
                    count: report.unnamedPlays,
                    formatted: n.format(report.unnamedPlays),
                  })
                : ''}
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ tuners

/** What the tuners were asked for: different channels at once, per day, against the tuners the server named. */
function TunerDemand({ report, onServer }: { report: Report; onServer: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const server = report.servers.find((s) => s.id === report.server);
  if (!server) return null;
  const tuners = server.tuners;
  // A floor ("at least 2") is not a limit: reaching it proves nothing, so it is not drawn as one.
  const limit = tuners.state === 'known' && !tuners.atLeast ? tuners.count : null;
  const dayFmt = new Intl.DateTimeFormat(i18n.language, { weekday: 'short', day: 'numeric', month: 'short' });
  const days = report.perDay.map((d) => ({
    key: d.day,
    label: dayFmt.format(new Date(`${d.day.slice(0, 10)}T12:00:00`)),
    values: [d.channels],
  }));
  const peak = report.peak;
  const recorded = report.perDay.some((d) => d.channels !== null);
  const sentence = (() => {
    if (!peak) return t('liveTv.tuners.noPeak', { server: server.name });
    const seen = t(peak.atMost ? 'liveTv.tuners.peakAtMost' : 'liveTv.tuners.peak', {
      count: peak.channels,
      streams: t('liveTv.tuners.streamsCount', { count: peak.streams }),
      server: server.name,
    });
    if (tuners.state === 'known' && !tuners.atLeast) {
      const used =
        report.daysAtLimit !== null && report.daysAtLimit > 0
          ? t('liveTv.tuners.atLimit', { count: report.daysAtLimit })
          : report.daysAtLimit === 0 && !peak.atMost
            ? t('liveTv.tuners.neverAtLimit')
            : '';
      return `${seen} ${t('liveTv.tuners.has', { count: tuners.count })}${used ? ` ${used}` : ''}`;
    }
    if (tuners.state === 'known') return `${seen} ${t('liveTv.tuners.atLeast', { count: tuners.count })}`;
    return `${seen} ${t(tuners.state === 'unknown' ? 'liveTv.tuners.unknown' : 'liveTv.tuners.unreachable', { server: server.name })}`;
  })();
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>{t('liveTv.tuners.title')}</SectionTitle>
        {report.servers.length > 1 ? (
          <Choice
            hideLabel
            label={t('liveTv.tuners.server')}
            value={server.id}
            onChange={(v) => onServer(v)}
            options={report.servers.map((s) => [s.id, s.name])}
          />
        ) : null}
      </div>
      <p className="-mt-1 text-sm text-pretty">{sentence}</p>
      {recorded ? (
        <StackedArea
          days={days}
          series={[{ key: 'channels', label: t('liveTv.tuners.series'), color: tint('accent', 55) }]}
          label={t('liveTv.tuners.chart', { server: server.name })}
          height={180}
          stepped
          format={(v) => t('liveTv.tuners.value', { count: v })}
          // Channels are whole: no half channel on the axis.
          axisFormat={(v) => (Number.isInteger(v) ? t('liveTv.tuners.value', { count: v }) : '')}
          noRecord={t('liveTv.tuners.noRecord')}
          caption={t('liveTv.tuners.hint')}
          gapNote={t('liveTv.tuners.gap')}
          startNote={(day) => t('liveTv.tuners.start', { day })}
          dayHeading={t('liveTv.tuners.day')}
          line={{
            label: t('liveTv.tuners.viewers'),
            values: report.perDay.map((d) => d.streams),
            format: (v) => t('liveTv.tuners.streamsCount', { count: v }),
            // Marked where the server's own number was reached and that is certain (no unnamed channel in it).
            marks:
              limit === null
                ? undefined
                : report.perDay.map((d) => d.channels !== null && !d.atMost && d.channels >= limit),
            markLabel: t('liveTv.tuners.full'),
          }}
          limit={
            limit === null
              ? undefined
              : {
                  value: limit,
                  label: t('liveTv.tuners.limit', { count: limit }),
                  offScale: t('liveTv.tuners.offScale', { count: limit }),
                }
          }
        />
      ) : (
        <p className="text-sm text-muted">{t('liveTv.tuners.nothing')}</p>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------- notes

/** How the numbers are made, folded: what a tuner is asked for, what is not seen, what is pooled. */
function Notes({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const day = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const n = new Intl.NumberFormat(i18n.language);
  return (
    <Disclosure title={t('liveTv.notes.title')}>
      <ul className="flex max-w-3xl list-disc flex-col gap-1.5 pl-5 text-sm text-pretty">
        <li>{t('liveTv.notes.shared')}</li>
        <li>{t('liveTv.notes.recordings')}</li>
        <li>{t('liveTv.notes.said')}</li>
        <li>{t('liveTv.notes.unnamed')}</li>
        <li>{t('liveTv.notes.pooled')}</li>
        {report.liveFrom ? (
          <li>{t('liveTv.notes.since', { date: day.format(new Date(report.liveFrom)) })}</li>
        ) : null}
        {report.truncated && report.coveredFrom ? (
          <li>
            {t('liveTv.notes.truncated', {
              max: n.format(MAX_PLAYS),
              date: day.format(new Date(report.coveredFrom)),
            })}
          </li>
        ) : null}
      </ul>
    </Disclosure>
  );
}
