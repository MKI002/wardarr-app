// Watching › Music: what people listen to, shaped for music. Music is many short plays that sit in sessions, so
// the page counts listening time and listening sessions: when the week is musical, how long a sitting lasts, how
// much is new, and which artists, albums and tracks carry it. Admins only.
// (Statistics counts films and shows only; it says how much music it leaves out and links here.)
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { DotHistogram, RankedBars, SegmentBar } from '../components/charts';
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

interface Top {
  name: string;
  artist: string | null;
  album: string | null;
  plays: number;
  playedMs: number;
  tracks: number;
  albums: number;
}

interface Report {
  days: number;
  recordedFrom: string | null;
  plays: number;
  playedMs: number;
  noTimePlays: number;
  listeners: number;
  sessions: number;
  truncated: boolean;
  coveredFrom: string | null;
  rhythm: number[][];
  lengths: { edges: number[]; counts: number[]; medianMinutes: number | null; medianTracks: number | null };
  discovery: { fresh: number; again: number; unjudged: number; judgedFrom: string | null };
  artists: Top[];
  albums: Top[];
  tracks: Top[];
  distinct: { artists: number; albums: number; tracks: number };
  unnamed: number;
}

const RANGES = [7, 30, 90, 365] as const;
const BYS = ['artists', 'albums', 'tracks'] as const;
type By = (typeof BYS)[number];
/** What the server reads at most; the note on a cut range quotes it. */
const MAX_PLAYS = 50_000;
/** How many artists, albums or tracks the ranking shows before "Show all". */
const FIRST = 5;
const tz = () => -new Date().getTimezoneOffset();

export function MusicPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/music' });
  const navigate = useNavigate({ from: '/music' });
  const days = search.range ?? 30;
  const by: By = search.by ?? 'artists';
  const setSearch = (next: { range?: number; by?: By }) =>
    void navigate({
      search: (s) => ({
        ...s,
        ...(next.range !== undefined
          ? { range: next.range === 30 ? undefined : (next.range as 7 | 90 | 365) }
          : {}),
        ...(next.by !== undefined ? { by: next.by === 'artists' ? undefined : next.by } : {}),
      }),
      replace: true,
    });
  const q = useQuery({
    queryKey: ['streamsMusic', days, tz()],
    queryFn: () => api<Report>(`/api/streams/music?days=${days}&tz=${tz()}`),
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
        title={t('ui.tabs.music')}
        intro={t('music.intro')}
        actions={
          <div className="flex items-center gap-3">
            {/* Text, not dimming: the numbers stay as readable as they were. */}
            <span role="status" className="text-sm text-muted">
              {loadingRange ? t('music.range.updating') : ''}
            </span>
            <Choice
              hideLabel
              label={t('music.range.label')}
              value={String(days)}
              onChange={(v) => setSearch({ range: Number(v) })}
              options={RANGES.map((d) => [String(d), t('music.range.days', { count: d })])}
            />
          </div>
        }
      />
      {rangeFailed ? (
        <InlineError
          message={t('music.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : failed.error && !data ? (
        <InlineError
          {...loadError(t, 'music.errors.load', failed.error)}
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
          <Body report={data} by={by} onBy={(b) => setSearch({ by: b })} />
        </div>
      )}
    </div>
  );
}

function Body({ report, by, onBy }: { report: Report; by: By; onBy: (by: By) => void }) {
  const { t } = useTranslation();
  if (report.plays === 0)
    return (
      <Card>
        <EmptyState title={t('music.empty.title')} body={t('music.empty.body')} />
      </Card>
    );
  return (
    <>
      <Hero report={report} />
      <Card className="flex min-w-0 flex-col gap-3">
        <SectionTitle>{t('music.rhythm.title')}</SectionTitle>
        <WeekRhythm minutes={report.rhythm} ns="music" />
      </Card>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Sittings report={report} />
        <Discovery report={report} />
      </div>
      <Top report={report} by={by} onBy={onBy} />
      <Notes report={report} />
    </>
  );
}

// -------------------------------------------------------------------- hero

/** Time listened as the answer, in how many sessions of how many accounts, and what a typical one is. */
function Hero({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const { medianMinutes, medianTracks } = report.lengths;
  return (
    <Card className="flex flex-col gap-1.5">
      <Odometer text={inMinutes(report.playedMs / 60_000)} className={BIG_NUMBER} />
      <span className="text-sm text-muted">{t('music.hero.of', { count: report.days })}</span>
      <p className="text-base font-medium text-balance">
        {t('music.hero.line', {
          sessions: t('music.hero.sessions', {
            count: report.sessions,
            formatted: n.format(report.sessions),
          }),
          accounts: t('music.hero.accounts', {
            count: report.listeners,
            formatted: n.format(report.listeners),
          }),
        })}
      </p>
      {report.noTimePlays > 0 ? (
        <p className="text-sm text-pretty text-muted">
          {t('music.hero.noTime', { count: report.noTimePlays, formatted: n.format(report.noTimePlays) })}
        </p>
      ) : null}
      {medianMinutes !== null && medianTracks !== null ? (
        <p className="text-sm text-pretty">
          {t('music.hero.typical', {
            length: inMinutes(medianMinutes),
            tracks: t('music.hero.tracks', { count: Math.round(medianTracks) }),
            plays: t('music.hero.plays', { count: report.plays, formatted: n.format(report.plays) }),
          })}
        </p>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------- sittings

/** How long a listening session lasts: a pile of dots per length class, with the most common one in words. */
function Sittings({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const { counts } = report.lengths;
  const total = counts.reduce((s, c) => s + c, 0);
  const label = (i: number) => t(`music.sittings.bin.${i}`);
  const common = counts.reduce((best, c, i) => (c > (counts[best] ?? 0) ? i : best), 0);
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('music.sittings.title')}</SectionTitle>
      {total === 0 ? (
        <p className="text-sm text-muted">{t('music.sittings.none')}</p>
      ) : (
        <>
          <p className="-mt-2 text-sm text-pretty">
            {t('music.sittings.common', {
              label: label(common),
              count: counts[common] ?? 0,
              total: n.format(total),
            })}
          </p>
          <DotHistogram
            label={t('music.sittings.chart')}
            bins={counts.map((c, i) => ({
              key: String(i),
              label: label(i),
              count: c,
              detail: t('music.sittings.detail', { label: label(i), count: c, formatted: n.format(c) }),
            }))}
            unitNote={(unit) => t('music.sittings.unit', { count: unit })}
            caption={t('music.sittings.hint')}
          />
        </>
      )}
    </Card>
  );
}

// --------------------------------------------------------------- discovery

/** Plays of a track the listener had not played before, against ones they had: said only where it can be. */
function Discovery({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const { fresh, again, unjudged, judgedFrom } = report.discovery;
  const judged = fresh + again;
  const date = judgedFrom
    ? new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' }).format(
        new Date(judgedFrom),
      )
    : '';
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('music.discovery.title')}</SectionTitle>
      <p className="-mt-2 text-sm text-pretty">
        {judged > 0
          ? t('music.discovery.finding', { percent: Math.round((fresh / judged) * 100) })
          : t('music.discovery.notYet', { date })}
      </p>
      <SegmentBar
        tall
        format={(v) => `${n.format(v)} (${Math.round((v / (fresh + again + unjudged)) * 100)} %)`}
        label={t('music.discovery.label')}
        segments={[
          { key: 'fresh', label: t('music.discovery.fresh'), value: fresh, tone: 'accent' },
          { key: 'again', label: t('music.discovery.again'), value: again, tone: 'neutral', shade: 0.45 },
          {
            key: 'unjudged',
            label: t('music.discovery.unjudged'),
            value: unjudged,
            tone: 'neutral',
            shade: 0.3,
            hatched: true,
          },
        ]}
      />
      {judged > 0 && unjudged > 0 ? (
        <p className="text-xs text-muted">{t('music.discovery.rest', { date })}</p>
      ) : null}
    </Card>
  );
}

// --------------------------------------------------------------------- top

/** The artists, albums or tracks that carry the listening, ranked by time. */
function Top({ report, by, onBy }: { report: Report; by: By; onBy: (by: By) => void }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const [all, setAll] = useState(false);
  const full = report[by];
  // Five are the answer; the rest is one click away.
  const list = all ? full : full.slice(0, FIRST);
  const plays = (c: number) => t('music.hero.plays', { count: c, formatted: n.format(c) });
  const tracks = (c: number) => t('music.hero.tracks', { count: c });
  const top = list[0];
  const share = top && report.playedMs > 0 ? Math.round((top.playedMs / report.playedMs) * 100) : 0;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>{t('music.top.title')}</SectionTitle>
        <Choice
          hideLabel
          label={t('music.top.by')}
          value={by}
          onChange={(v) => onBy(v)}
          options={BYS.map((b) => [b, t(`music.top.${b}`)])}
        />
      </div>
      {list.length === 0 ? (
        <p className="text-sm text-muted">{t('music.top.none')}</p>
      ) : (
        <>
          {top ? (
            <p className="-mt-1 text-sm text-pretty">
              {t(`music.top.lead.${by}`, { name: top.name, percent: share })}
            </p>
          ) : null}
          <RankedBars
            label={t(`music.top.label.${by}`)}
            bars={list.map((x, i) => ({
              key: `${i}:${x.name}`,
              label: x.name,
              value: x.playedMs,
              display: inMinutes(x.playedMs / 60_000),
              caption:
                by === 'artists'
                  ? t('music.top.captionArtist', {
                      tracks: tracks(x.tracks),
                      albums: t('music.top.albumsCount', { count: x.albums }),
                      plays: plays(x.plays),
                    })
                  : by === 'albums'
                    ? t('music.top.captionAlbum', {
                        artist: x.artist ?? '',
                        tracks: tracks(x.tracks),
                        plays: plays(x.plays),
                      })
                    : t('music.top.captionTrack', {
                        artist: x.artist ?? '',
                        album: x.album ?? t('music.top.noAlbum'),
                        plays: plays(x.plays),
                      }),
            }))}
          />
          {full.length > FIRST ? (
            <div className="-mt-1">
              <button
                type="button"
                onClick={() => setAll(!all)}
                aria-expanded={all}
                className="-mx-1 inline-flex min-h-8 items-center rounded px-1 text-sm font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
              >
                {all ? t('music.top.showFewer') : t('music.top.showAll', { count: full.length })}
              </button>
            </div>
          ) : null}
          <p className="text-xs text-muted">
            {t(`music.top.of.${by}`, {
              count: report.distinct[by],
              formatted: n.format(report.distinct[by]),
            })}
            {report.unnamed > 0
              ? ` ${t('music.top.unnamed', { count: report.unnamed, formatted: n.format(report.unnamed) })}`
              : ''}
          </p>
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------- notes

/** How the numbers are made, folded: what a session is, what can be missing, what is pooled. */
function Notes({ report }: { report: Report }) {
  const { t, i18n } = useTranslation();
  const day = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const n = new Intl.NumberFormat(i18n.language);
  return (
    <Disclosure title={t('music.notes.title')}>
      <ul className="flex max-w-3xl list-disc flex-col gap-1.5 pl-5 text-sm text-pretty">
        <li>{t('music.notes.session')}</li>
        <li>{t('music.notes.plays')}</li>
        <li>{t('music.notes.fresh')}</li>
        <li>{t('music.notes.pooled')}</li>
        <li>{t('music.notes.repeat')}</li>
        <li>{t('music.notes.hours')}</li>
        {report.recordedFrom ? (
          <li>{t('music.notes.since', { date: day.format(new Date(report.recordedFrom)) })}</li>
        ) : null}
        {report.truncated && report.coveredFrom ? (
          <li>
            {t('music.notes.truncated', {
              max: n.format(MAX_PLAYS),
              date: day.format(new Date(report.coveredFrom)),
            })}
          </li>
        ) : null}
      </ul>
    </Disclosure>
  );
}
