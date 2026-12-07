// Library: what was watched, and what the media servers hold. The answer
// first (hours watched in the range, plays per day), then when and what was
// watched, then each server's libraries as one table. Admins see names,
// servers and recent plays; everyone else sees the shared totals in a line.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BarRow, Columns, Heatmap } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Choice,
  StableLabel,
  EmptyState,
  InlineError,
  SectionTitle,
  Skeleton,
  ROW_TARGET,
  useLoadError,
} from '../components/ui';
import { useOverview } from './Overview';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBitrate, formatBytes, formatClock, formatDuration, formatRelative } from '../lib/format';
import { useSession } from '../lib/session';
import { useTabs } from '../components/Layout';

type Kind = 'movie' | 'show' | 'music' | 'other';

interface LibraryStats {
  id: string;
  name: string;
  kind: Kind;
  items: number;
  files: number;
  sizeBytes: number | null;
  resolutions: Record<string, number>;
  videoCodecs: Record<string, number>;
}

interface ServerView {
  instanceId: string;
  instanceName: string;
  adapterName: string;
  refreshedAt: string | null;
  error: string | null;
  refreshing: boolean;
  libraries: LibraryStats[];
}

interface StreamStats {
  days: number;
  plays: number;
  playedMs: number;
  transcodes: number;
  /** Plays whose delivery is known; an imported play that does not say is not among them. */
  deliveryKnown: number;
  /** Imported plays, and those without a play time (they add nothing to the hours, which is not the same as zero). */
  imported: number;
  importedNoTime: number;
  users?: Array<{ user: string; plays: number; playedMs: number; noTime?: number }>;
  topTitles: Array<{ title: string; mediaType: string; plays: number }>;
  perDay: Array<{ day: string; plays: number }>;
  /** Plays per weekday (Monday first) and local hour. */
  perHour?: number[][];
  /** Music and live TV of the range: left out of everything here, they have their own pages. */
  apart?: { music: { plays: number; playedMs: number }; live: { plays: number; playedMs: number } };
}

interface SharedStats {
  library: {
    kinds: Partial<Record<Kind, { items: number; sizeBytes: number }>>;
    resolutions: Record<string, number>;
    sizeBytes: number;
    refreshedAt: string | null;
  };
  streams: StreamStats;
}

interface Play {
  id: number;
  user: string;
  title: string;
  subtitle: string | null;
  startedAt: string;
  endedAt: string | null;
  playedMs: number;
  progress: number;
  transcoding: boolean;
  resolution: string | null;
  client: string | null;
  /** How the heaviest part of the play was delivered; null when the server did not say. */
  playMethod: 'directPlay' | 'directStream' | 'videoTranscode' | 'audioTranscode' | null;
  peakKbps: number | null;
}

const RANGES = [7, 30, 90, 365] as const;
const RES_ORDER = ['4K', '1080p', '720p', 'SD'];

const tz = () => -new Date().getTimezoneOffset();

export function LibraryPage() {
  const { t } = useTranslation();
  const { me } = useSession();
  const isAdmin = me.role === 'admin';
  // The range lives in the address, so a reload or a shared link keeps it.
  const days = useSearch({ from: '/library' }).range ?? 30;
  const navigate = useNavigate({ from: '/library' });
  const setDays = (d: number) =>
    void navigate({
      search: (s) => ({ ...s, range: d === 30 ? undefined : (d as 7 | 90 | 365) }),
      replace: true,
    });
  const shared = useQuery({
    queryKey: ['stats', days],
    queryFn: () => api<SharedStats>(`/api/stats?days=${days}&tz=${tz()}`),
    placeholderData: (prev) => prev,
  });
  const full = useQuery({
    queryKey: ['library', days],
    queryFn: () =>
      api<{ servers: ServerView[]; streams: StreamStats }>(`/api/library?days=${days}&tz=${tz()}`),
    enabled: isAdmin,
    // A new range keeps the old numbers on screen until the new ones are in.
    placeholderData: (prev) => prev,
  });
  const streams = isAdmin ? full.data?.streams : shared.data?.streams;
  const loadingRange = isAdmin ? full.isPlaceholderData : shared.isPlaceholderData;
  // The page's one request; a failed first load keeps its error while Try again runs.
  const main = isAdmin ? full : shared;
  const failed = useLoadError(main);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.library.title')}
        intro={t(isAdmin ? 'ui.library.introAdmin' : 'ui.library.intro')}
        actions={
          <Choice
            label={t('ui.library.range')}
            hideLabel
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={RANGES.map((d) => [String(d), t('ui.library.days', { count: d })])}
          />
        }
      />

      {/* One banner for the one request that feeds the page: admins read everything from the library call. */}
      {failed.error ? (
        <InlineError
          {...loadError(t, isAdmin ? 'ui.library.err.servers' : 'ui.library.err.stats', failed.error)}
          onRetry={() => void main.refetch()}
          busy={failed.retrying}
        />
      ) : null}

      {/* While a new range loads, the old numbers stay but dim, and the region says it is busy. */}
      <div
        className={`flex flex-col gap-6 transition-opacity ${loadingRange ? 'opacity-60' : ''}`}
        aria-busy={loadingRange || undefined}
      >
        {streams ? (
          <Hero stats={streams} admin={isAdmin} />
        ) : failed.error ? null : (
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        )}
        {/* Without the server tables, the library is one line. */}
        {!isAdmin && shared.data ? <Totals data={shared.data} /> : null}

        {failed.error && !streams ? null : (
          <div className="flex flex-col gap-6">
            <Card className="flex min-w-0 flex-col gap-3">
              <SectionTitle>{t('ui.library.whenWatched')}</SectionTitle>
              {streams ? <WhenWatched stats={streams} /> : <Skeleton className="h-40" />}
            </Card>
            {/* Most watched first, who watched under it: one column, so neither half stands empty. */}
            <Card className="flex min-w-0 flex-col gap-5">
              {streams ? (
                <MostWatched stats={streams} users={isAdmin ? full.data?.streams.users : undefined} />
              ) : (
                <Skeleton className="h-40" />
              )}
            </Card>
          </div>
        )}

        {/* A failed load says so once, above: no empty sections under it. */}
        {isAdmin && !(failed.error && !full.data) ? (
          <>
            {/* Every block on this page carries its title inside its card. */}
            {full.isPending ? (
              <Skeleton className="h-48 rounded-[var(--radius-card)]" />
            ) : full.data?.servers.length === 0 ? (
              <Card>
                <EmptyState title={t('ui.library.noServers')} body={t('ui.library.noServersBody')} />
              </Card>
            ) : (
              full.data?.servers.map((s) => <ServerCard key={s.instanceId} server={s} />)
            )}
            <RecentPlays />
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Up to this many days the chart has a bar per day; longer ranges add up whole weeks. */
const DAILY_UP_TO = 31;

/** Hours watched in the range as the answer, how many plays and how they played, plays per day beside it. */
function Hero({ stats, admin }: { stats: StreamStats; admin: boolean }) {
  const { t, i18n } = useTranslation();
  const [today] = useState(() => Date.now());
  const dateFmt = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' });
  const perDay = Array.from({ length: stats.days }, (_, i) => {
    const day = new Date(today - (stats.days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day, plays: stats.perDay.find((p) => p.day === day)?.plays ?? 0 };
  });
  // A year of days is 365 hairlines: longer ranges count whole weeks, the newest week last.
  const weekly = stats.days > DAILY_UP_TO;
  const bars = weekly
    ? Array.from({ length: Math.ceil(perDay.length / 7) }, (_, w) => {
        const end = perDay.length - w * 7;
        const week = perDay.slice(Math.max(0, end - 7), end);
        return { day: week[0]!.day, plays: week.reduce((sum, d) => sum + d.plays, 0) };
      }).reverse()
    : perDay;
  // Of the plays that say how they were delivered: an import that cannot say is not counted as played directly.
  const share = stats.deliveryKnown > 0 ? Math.round((stats.transcodes / stats.deliveryKnown) * 100) : 0;
  // Some plays (imported ones) cannot say how they were delivered: then the share is of those that can.
  const partial = stats.deliveryKnown < stats.plays;
  const chartTitle = weekly ? t('ui.library.playsPerWeek') : t('ui.library.playsPerDay');
  return (
    // Both halves start on one line: the number and the chart's title.
    <Card className="grid gap-8 lg:grid-cols-[1fr_1.7fr] lg:items-start">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Odometer text={formatDuration(Math.round(stats.playedMs / 1000))} className={BIG_NUMBER} />
          <span className="text-sm text-muted">{t('ui.library.watchedIn', { count: stats.days })}</span>
        </div>
        <p className="text-base font-medium text-balance">
          {t('ui.library.heroPlays', { count: stats.plays })}{' '}
          {stats.deliveryKnown > 0
            ? stats.transcodes > 0
              ? t(partial ? 'ui.library.transcodeShareSome' : 'ui.library.transcodeShare', { percent: share })
              : t(partial ? 'ui.library.allDirectSome' : 'ui.library.allDirect')
            : null}
        </p>
        {stats.deliveryKnown < stats.plays || stats.importedNoTime > 0 ? (
          <p className="text-sm text-pretty text-muted">
            {[
              stats.deliveryKnown < stats.plays
                ? t('ui.library.deliveryPartial', { count: stats.plays - stats.deliveryKnown })
                : null,
              stats.importedNoTime > 0 ? t('ui.library.noPlayTime', { count: stats.importedNoTime }) : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        ) : null}
        <Apart stats={stats} admin={admin} />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-sm font-medium text-muted">{chartTitle}</span>
        <Columns
          height={180}
          label={chartTitle}
          emptyLabel={t('ui.library.noPlays')}
          data={bars.map((d) => ({
            key: d.day,
            label: weekly
              ? t('ui.library.weekOf', { date: dateFmt.format(new Date(`${d.day}T12:00:00`)) })
              : dateFmt.format(new Date(`${d.day}T12:00:00`)),
            parts: [{ tone: 'accent', value: d.plays, label: t('ui.library.plays') }],
          }))}
        />
      </div>
    </Card>
  );
}

/**
 * Music and live TV are not films or shows: the numbers above leave them out, and this says how much that is and
 * where it is counted (admins get the pages; everyone else just the sentence, which is a plain total).
 */
function Apart({ stats, admin }: { stats: StreamStats; admin: boolean }) {
  const { t, i18n } = useTranslation();
  const music = stats.apart?.music;
  const live = stats.apart?.live;
  const parts = [
    music && music.plays > 0
      ? t('ui.library.apartMusic', { time: formatDuration(Math.round(music.playedMs / 1000)) })
      : null,
    live && live.plays > 0
      ? t('ui.library.apartLive', { time: formatDuration(Math.round(live.playedMs / 1000)) })
      : null,
  ].filter((x): x is string => !!x);
  if (parts.length === 0) return null;
  const link =
    'inline-flex min-h-8 items-center rounded px-1 underline underline-offset-4 hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';
  return (
    <p className="text-sm text-muted">
      {t('ui.library.apart', {
        list: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(parts),
      })}
      {admin ? (
        <>
          {' '}
          {t('ui.library.apartOpen')}{' '}
          {music && music.plays > 0 ? (
            <Link to="/music" className={link}>
              {t('ui.tabs.music')}
            </Link>
          ) : null}
          {music && music.plays > 0 && live && live.plays > 0 ? ' · ' : null}
          {live && live.plays > 0 ? (
            <Link to="/live-tv" className={link}>
              {t('ui.tabs.liveTv')}
            </Link>
          ) : null}
        </>
      ) : null}
    </p>
  );
}

/** For people without the server tables: what the library holds, in one line. */
function Totals({ data }: { data: SharedStats }) {
  const { t, i18n } = useTranslation();
  const n = new Intl.NumberFormat(i18n.language);
  const k = data.library.kinds;
  const parts = [
    k.movie?.items
      ? t('ui.library.totalMovies', {
          count: k.movie.items,
          formatted: n.format(k.movie.items),
          size: formatBytes(k.movie.sizeBytes || null),
        })
      : null,
    k.show?.items
      ? t('ui.library.totalShows', {
          count: k.show.items,
          formatted: n.format(k.show.items),
          size: formatBytes(k.show.sizeBytes || null),
        })
      : null,
  ].filter((x): x is string => !!x);
  if (!parts.length) return null;
  return (
    <p className="text-sm text-muted">
      {t('ui.library.totals', {
        list: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(parts),
      })}{' '}
      {data.library.refreshedAt
        ? t('ui.common.checkedWhen', { when: formatRelative(data.library.refreshedAt, i18n.language) })
        : null}
    </p>
  );
}

function sortedResolutions(r: Record<string, number>): Array<[string, number]> {
  return Object.entries(r).sort(
    (a, b) => ((RES_ORDER.indexOf(a[0]) + 99) % 99) - ((RES_ORDER.indexOf(b[0]) + 99) % 99),
  );
}

/** Weekday × hour heatmap in the viewer's time zone. */
function WhenWatched({ stats }: { stats: StreamStats }) {
  const { t, i18n } = useTranslation();
  if (!stats.perHour || stats.plays === 0)
    return <EmptyState title={t('ui.library.noPlays')} body={t('ui.library.noPlaysBody')} />;
  // 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Date(2024, 0, 1 + i).toLocaleDateString(i18n.language, { weekday: 'short' }),
  );
  // The answer first, for everyone: the busiest hour of the week.
  let busiest: [number, number, number] = [0, 0, 0];
  stats.perHour.forEach((row, r) =>
    row.forEach((v, c) => {
      if (v > busiest[2]) busiest = [r, c, v];
    }),
  );
  // The language's own clock: "8:00 PM" in English, "20:00" in German.
  const hour = (h: number) => formatClock(new Date(2024, 0, 1, h % 24), i18n.language);
  return (
    <Heatmap
      summary={t('ui.library.busiest', {
        day: weekdays[busiest[0]],
        from: hour(busiest[1]),
        to: hour(busiest[1] + 1),
        plays: t('ui.library.playsCount', { count: busiest[2] }),
      })}
      rows={weekdays}
      columns={24}
      values={stats.perHour}
      label={t('ui.library.heatLabel')}
      caption={t('ui.library.hourOfDay')}
      cellLabel={(row, col, value) =>
        t('ui.library.heatCell', {
          day: weekdays[row],
          from: hour(col),
          to: hour(col + 1),
          plays: t('ui.library.playsCount', { count: value }),
        })
      }
      columnTicks={[
        [0, '0'],
        [6, '6'],
        [12, '12'],
        [18, '18'],
        [24, '24'],
      ]}
      less={t('ui.library.fewer')}
      more={t('ui.library.more')}
    />
  );
}

/**
 * A film or series that opens its title in Discover, where it can be requested
 * again. Jellyfin knows only its name, so Discover looks it up by that. On a
 * touch screen the link covers its row (`relative`), so it is easy to hit.
 */
function TitleLink({
  title,
  type,
  className = '',
}: {
  title: string;
  /** Music and other media are not in Discover: plain text. */
  type: 'movie' | 'tv' | null;
  className?: string;
}) {
  const { me } = useSession();
  const tabs = useTabs();
  if (!type || (!(tabs.data?.tabs ?? []).includes('discover') && me.role !== 'admin'))
    return <span className={className}>{title}</span>;
  return (
    <Link
      to="/discover"
      search={{ q: title, open: type }}
      className={`rounded underline-offset-4 hover:text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${ROW_TARGET} ${className}`}
    >
      {title}
    </Link>
  );
}

/** Discover's kind of a played title, from Jellyfin's media type. */
const discoverType = (mediaType: string): 'movie' | 'tv' | null =>
  mediaType === 'movie' ? 'movie' : mediaType === 'episode' ? 'tv' : null;

function RankList({
  rows,
  format,
}: {
  rows: Array<{ key: string; label: ReactNode; value: number }>;
  format: (n: number) => string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="flex flex-col gap-3">
      {rows.map((r, i) => (
        <BarRow
          key={r.key}
          label={r.label}
          value={r.value}
          max={max}
          display={format(r.value)}
          delay={0.05 * i}
        />
      ))}
    </div>
  );
}

/** Most watched titles and, for admins, who watched most: two short lists in one card. */
function MostWatched({ stats, users }: { stats: StreamStats; users?: StreamStats['users'] }) {
  const { t } = useTranslation();
  const plays = (n: number) => t('ui.library.playsCount', { count: n });
  return (
    <>
      <div className="flex flex-col gap-3">
        <SectionTitle>{t('ui.library.topTitles')}</SectionTitle>
        {stats.topTitles.length === 0 ? (
          <p className="text-sm text-muted">{t('ui.library.noPlays')}</p>
        ) : (
          <RankList
            rows={stats.topTitles.slice(0, 6).map((x) => ({
              key: `${x.mediaType}:${x.title}`,
              // The bar row is 32 px: on a touch screen the link reaches into the gaps to 44.
              label: (
                <TitleLink
                  title={x.title}
                  type={discoverType(x.mediaType)}
                  className="pointer-coarse:after:-inset-y-1.5"
                />
              ),
              value: x.plays,
            }))}
            format={plays}
          />
        )}
      </div>
      {users && users.length > 0 ? (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <SectionTitle>{t('ui.library.perUser')}</SectionTitle>
          {/* A few people are a short table, not a second set of bars. */}
          <ul className="flex flex-col divide-y divide-border text-sm">
            {users.slice(0, 6).map((u) => (
              <li key={u.user} className="flex items-baseline justify-between gap-3 py-2 first:pt-0">
                <span className="min-w-0 truncate font-medium">{u.user}</span>
                <span className="shrink-0 text-muted tabular-nums">
                  {plays(u.plays)} · {formatDuration(Math.round(u.playedMs / 1000))}
                  {u.noTime ? ` · ${t('ui.library.noTimeUser', { count: u.noTime })}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

/** One server: its libraries as one table, how many, how big, and in which resolutions. */
function ServerCard({ server }: { server: ServerView }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  // Counting runs on the server: the button says "Checking…" until it is done,
  // then the toast says "Checked just now.", as every Check now does.
  const asked = useRef(false);
  const refresh = useMutation({
    mutationFn: () =>
      api(`/api/library/${encodeURIComponent(server.instanceId)}/refresh`, { method: 'POST' }),
    onMutate: () => {
      toast(null);
      asked.current = true;
    },
    onError: () => (asked.current = false),
    onSettled: () => client.invalidateQueries({ queryKey: ['library'] }),
  });
  const n = new Intl.NumberFormat(i18n.language);
  const busy = server.refreshing || refresh.isPending;
  // A check that failed says so once, in its error box: no "Checked" line or toast beside it.
  const failed = refresh.isError || !!server.error;
  useEffect(() => {
    if (busy || !asked.current) return;
    asked.current = false;
    if (!failed) toast({ text: t('ui.common.checkedToast') });
  }, [busy, failed, toast, t]);
  return (
    <Card className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">
            {t('ui.library.librariesIn', { name: server.instanceName })}
          </h2>
          <p className="text-xs text-muted" aria-live="polite">
            {[
              // The product name only when the server was given its own name.
              server.adapterName.toLowerCase() !== server.instanceName.toLowerCase()
                ? server.adapterName
                : null,
              // The line says it is counting until the new numbers are in.
              busy
                ? t('ui.library.refreshing')
                : failed
                  ? null
                  : server.refreshedAt
                    ? t('ui.common.checkedWhen', { when: formatRelative(server.refreshedAt, i18n.language) })
                    : t('ui.library.notRefreshed'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <Button busy={busy} onClick={() => refresh.mutate()}>
          <StableLabel
            shown={busy ? t('ui.library.refreshing') : t('ui.library.refresh')}
            labels={[t('ui.library.refreshing'), t('ui.library.refresh')]}
          />
        </Button>
      </div>
      {refresh.isError ? (
        <div className="mb-4">
          <InlineError
            {...loadError(t, 'ui.library.err.refresh', refresh.error)}
            onRetry={() => refresh.mutate()}
          />
        </div>
      ) : null}
      {server.error ? (
        <div className="mb-4">
          <InlineError
            message={t('ui.library.refreshFailed', { reason: t(`ui.instance.testFailed.${server.error}`) })}
            next={server.libraries.length ? t('ui.library.refreshFailedNext') : undefined}
          />
        </div>
      ) : null}
      {server.libraries.length === 0 && !server.error ? (
        server.refreshing || !server.refreshedAt ? (
          <Skeleton className="h-24" />
        ) : (
          <EmptyState title={t('ui.library.noLibraries')} />
        )
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {server.libraries.map((lib) => {
            const res = sortedResolutions(lib.resolutions);
            return (
              <li
                key={lib.id}
                className="grid gap-x-4 gap-y-0.5 py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate font-medium">{lib.name}</span>
                  {/* The kind only when the name does not already say it. */}
                  {sameKind(lib.name, lib.kind) ? null : (
                    <span className="shrink-0 text-xs text-muted">{t(`ui.library.kind.${lib.kind}`)}</span>
                  )}
                </span>
                <span className="text-sm tabular-nums sm:text-right">
                  {t(`ui.library.count.${lib.kind}`, { count: lib.items, formatted: n.format(lib.items) })}
                  {lib.sizeBytes ? <span className="text-muted"> · {formatBytes(lib.sizeBytes)}</span> : null}
                </span>
                {res.length ? (
                  <span className="text-xs text-muted tabular-nums sm:col-start-1">
                    {/* Every line says what its resolutions count: series count episodes. */}
                    {`${t(lib.kind === 'show' ? 'ui.library.episodesBy' : 'ui.library.filesBy')} `}
                    {res.map(([key, v]) => `${key} ${n.format(v)}`).join(' · ')}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

const RECENT = 8;
const HISTORY = 25;

/** "Films" is a movie library already: the kind is not said a second time. */
const KIND_WORDS: Record<string, string[]> = {
  movie: ['movie', 'film'],
  show: ['series', 'serie', 'show', 'tv'],
  music: ['music', 'musik'],
  other: [],
};
const sameKind = (name: string, kind: string) =>
  (KIND_WORDS[kind] ?? []).some((w) => name.toLowerCase().includes(w));

/** The last plays, newest first, in one row style: one that is still running says so in words. */
function RecentPlays() {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const plays = useQuery({
    queryKey: ['stream-history'],
    queryFn: () => api<{ plays: Play[] }>(`/api/streams/history?limit=${HISTORY}`),
  });
  // A play that still runs is Home's "Now playing": the same device name and
  // the same state (paused or playing) come from that one source.
  const live = useOverview().data?.streams ?? [];
  const nowFor = (p: Play) =>
    p.endedAt
      ? null
      : (live.find((s) => s.user === p.user && s.title === p.title && (s.subtitle ?? null) === p.subtitle) ??
        null);
  const list = plays.data?.plays ?? [];
  const shown = all ? list : list.slice(0, RECENT);
  const failed = useLoadError(plays);
  return (
    <div ref={card} className="scroll-mt-24">
      <Card className="!p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-5 pt-5 pb-3">
          <h2 className="text-base font-semibold">{t('ui.library.recent')}</h2>
          {/* The list is the latest plays, whatever the range above: it says so. */}
          <span className="text-xs text-muted">{t('ui.library.recentNote', { n: HISTORY })}</span>
        </div>
        {failed.error ? (
          <div className="px-5 pb-5">
            <InlineError
              {...loadError(t, 'ui.library.err.recent', failed.error)}
              onRetry={() => void plays.refetch()}
              busy={failed.retrying}
            />
          </div>
        ) : plays.isPending ? (
          <div className="px-5 pb-5" aria-busy>
            <Skeleton className="h-24" />
          </div>
        ) : list.length === 0 ? (
          <EmptyState title={t('ui.library.noPlays')} body={t('ui.library.noPlaysBody')} />
        ) : (
          <>
            {/* Rules between the rows start at the text, as in every list card. */}
            <ul className="flex flex-col px-5">
              {shown.map((p) => {
                const now = nowFor(p);
                const state = p.endedAt
                  ? formatRelative(p.startedAt, i18n.language)
                  : now?.state === 'paused'
                    ? t('ui.overview.paused')
                    : t('ui.library.live');
                const device = now?.device ?? p.client;
                return (
                  <li
                    key={p.id}
                    className="relative flex items-center gap-3 border-t border-border py-3 text-sm first:border-t-0"
                  >
                    <div className="min-w-0 flex-1">
                      {/* Two lines on a phone: the title is the row's point. */}
                      <p className="line-clamp-2 font-medium sm:truncate">
                        <TitleLink title={p.title} type={p.subtitle ? 'tv' : 'movie'} />
                        {p.subtitle ? <span className="font-normal text-muted"> · {p.subtitle}</span> : null}
                      </p>
                      <p className="truncate text-xs text-muted">
                        {p.user}
                        {/* The player is the first thing a phone row drops. */}
                        {device ? <span className="hidden sm:inline"> · {device}</span> : null}
                        {/* Only what the server told: no method and no bitrate are never shown as zero. */}
                        {p.playMethod ? (
                          <span title={t(`ui.library.methodHint.${p.playMethod}`)}>
                            {` · ${t(`ui.library.method.${p.playMethod}`)}`}
                          </span>
                        ) : p.transcoding ? (
                          ` · ${t('ui.library.transcoded')}`
                        ) : null}
                        {/* The bit rate is the first thing after the player that a phone row drops. */}
                        {p.peakKbps ? (
                          <span className="hidden sm:inline">
                            {` · ${t('ui.library.peak', { rate: formatBitrate(p.peakKbps, i18n.language) })}`}
                          </span>
                        ) : null}
                        {` · ${state}`}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-muted tabular-nums">
                      {t('ui.library.watchedShare', { percent: p.progress })}
                    </span>
                  </li>
                );
              })}
            </ul>
            {list.length > RECENT ? (
              <div className="border-t border-border px-5 py-2">
                {/* One control in both states, in the same place, on the rows' text column. */}
                <Button
                  variant="ghost"
                  className="-ml-3.5"
                  aria-expanded={all}
                  onClick={() => {
                    setAll(!all);
                    // Folding a long list up: the list's top comes back into view.
                    if (all) {
                      const el = card.current;
                      if (el && el.getBoundingClientRect().top < 0) {
                        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                        requestAnimationFrame(() =>
                          el.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' }),
                        );
                      }
                    }
                  }}
                >
                  {all ? t('ui.library.showFewer') : t('ui.library.showAll', { count: list.length })}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}
