// Library: what was watched, and what the media servers hold. The answer
// first (hours watched in the range, plays per day), then when and what was
// watched, then each server's libraries as one table. Admins see names,
// servers and recent plays; everyone else sees the shared totals in a line.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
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
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBytes, formatDuration, formatRelative } from '../lib/format';
import { useSession } from '../lib/session';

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
  users?: Array<{ user: string; plays: number; playedMs: number }>;
  topTitles: Array<{ title: string; mediaType: string; plays: number }>;
  perDay: Array<{ day: string; plays: number }>;
  /** Plays per weekday (Monday first) and local hour. */
  perHour?: number[][];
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
      {!isAdmin && shared.isError ? (
        <InlineError
          {...loadError(t, 'ui.library.err.stats', shared.error)}
          onRetry={() => void shared.refetch()}
        />
      ) : null}
      {isAdmin && full.isError ? (
        <InlineError
          {...loadError(t, 'ui.library.err.servers', full.error)}
          onRetry={() => void full.refetch()}
        />
      ) : null}

      {/* While a new range loads, the old numbers stay but dim, and the region says it is busy. */}
      <div
        className={`flex flex-col gap-6 transition-opacity ${loadingRange ? 'opacity-60' : ''}`}
        aria-busy={loadingRange || undefined}
      >
        {streams ? (
          <Hero stats={streams} />
        ) : (isAdmin ? full.isError : shared.isError) ? null : (
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        )}
        {/* Without the server tables, the library is one line. */}
        {!isAdmin && shared.data ? <Totals data={shared.data} /> : null}

        {(isAdmin ? full.isError : shared.isError) && !streams ? null : (
          <div className="flex flex-col gap-6">
            <Card className="flex min-w-0 flex-col gap-3">
              <SectionTitle>{t('ui.library.whenWatched')}</SectionTitle>
              {streams ? <WhenWatched stats={streams} /> : <Skeleton className="h-40" />}
            </Card>
            <Card className="grid min-w-0 gap-5 md:grid-cols-2">
              {streams ? (
                <MostWatched stats={streams} users={isAdmin ? full.data?.streams.users : undefined} />
              ) : (
                <Skeleton className="h-40" />
              )}
            </Card>
          </div>
        )}

        {/* A failed load says so once, above: no empty sections under it. */}
        {isAdmin && !(full.isError && !full.data) ? (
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

/** Hours watched in the range as the answer, how many plays and how they played, plays per day beside it. */
function Hero({ stats }: { stats: StreamStats }) {
  const { t, i18n } = useTranslation();
  const [today] = useState(() => Date.now());
  const dateFmt = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' });
  const perDay = Array.from({ length: stats.days }, (_, i) => {
    const day = new Date(today - (stats.days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day, plays: stats.perDay.find((p) => p.day === day)?.plays ?? 0 };
  });
  const share = stats.plays > 0 ? Math.round((stats.transcodes / stats.plays) * 100) : 0;
  return (
    <Card className="grid gap-8 lg:grid-cols-[1fr_1.7fr] lg:items-center">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Odometer text={formatDuration(Math.round(stats.playedMs / 1000))} className={BIG_NUMBER} />
          <span className="text-sm text-muted">{t('ui.library.watchedIn', { count: stats.days })}</span>
        </div>
        <p className="text-base font-medium text-balance">
          {t('ui.library.heroPlays', { count: stats.plays })}{' '}
          {stats.plays > 0
            ? stats.transcodes > 0
              ? t('ui.library.transcodeShare', { percent: share })
              : t('ui.library.allDirect')
            : null}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-sm font-medium text-muted">{t('ui.library.playsPerDay')}</span>
        <Columns
          height={180}
          label={t('ui.library.playsPerDay')}
          emptyLabel={t('ui.library.noPlays')}
          data={perDay.map((d) => ({
            key: d.day,
            label: dateFmt.format(new Date(`${d.day}T12:00:00`)),
            parts: [{ tone: 'accent', value: d.plays, label: t('ui.library.plays') }],
          }))}
        />
      </div>
    </Card>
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
        ? t('ui.library.refreshed', { when: formatRelative(data.library.refreshedAt, i18n.language) })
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
  const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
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

function RankList({
  rows,
  format,
}: {
  rows: Array<{ key: string; label: string; value: number }>;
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
              label: x.title,
              value: x.plays,
            }))}
            format={plays}
          />
        )}
      </div>
      {users && users.length > 0 ? (
        <div className="flex flex-col gap-3 border-t border-border pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-8">
          <SectionTitle>{t('ui.library.perUser')}</SectionTitle>
          {/* A few people are a short table, not a second set of bars. */}
          <ul className="flex flex-col divide-y divide-border text-sm">
            {users.slice(0, 6).map((u) => (
              <li key={u.user} className="flex items-baseline justify-between gap-3 py-2 first:pt-0">
                <span className="min-w-0 truncate font-medium">{u.user}</span>
                <span className="shrink-0 text-muted tabular-nums">
                  {plays(u.plays)} · {formatDuration(Math.round(u.playedMs / 1000))}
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
  const refresh = useMutation({
    mutationFn: () =>
      api(`/api/library/${encodeURIComponent(server.instanceId)}/refresh`, { method: 'POST' }),
    onMutate: () => toast(null),
    // Counting runs on the server; the card says so and fills in when it is done.
    onSuccess: () => {
      toast({ text: t('ui.library.countingToast', { name: server.instanceName }), tone: 'info' });
      void client.invalidateQueries({ queryKey: ['library'] });
    },
  });
  const n = new Intl.NumberFormat(i18n.language);
  const busy = server.refreshing || refresh.isPending;
  return (
    <Card className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">
            {t('ui.library.librariesIn', { name: server.instanceName })}
          </h2>
          <p className="text-xs text-muted" aria-live="polite">
            {/* The product name only when the server was given its own name. */}
            {server.adapterName.toLowerCase() !== server.instanceName.toLowerCase()
              ? `${server.adapterName} · `
              : ''}
            {/* The line says it is counting until the new numbers are in. */}
            {busy
              ? t('ui.library.refreshing')
              : server.refreshedAt
                ? t('ui.library.refreshed', { when: formatRelative(server.refreshedAt, i18n.language) })
                : t('ui.library.notRefreshed')}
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
                className="grid gap-x-4 gap-y-0.5 py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto]"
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
                  <span className="text-xs text-muted tabular-nums sm:col-span-2">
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
  const plays = useQuery({
    queryKey: ['stream-history'],
    queryFn: () => api<{ plays: Play[] }>(`/api/streams/history?limit=${HISTORY}`),
  });
  const list = plays.data?.plays ?? [];
  const shown = all ? list : list.slice(0, RECENT);
  return (
    <Card className="!p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-5 pt-5 pb-3">
        <h2 className="text-base font-semibold">{t('ui.library.recent')}</h2>
        {/* The list is the latest plays, whatever the range above: it says so. */}
        <span className="text-xs text-muted">{t('ui.library.recentNote', { n: HISTORY })}</span>
      </div>
      {plays.isPending ? (
        <div className="px-5 pb-5" aria-busy>
          <Skeleton className="h-24" />
        </div>
      ) : plays.isError ? (
        <div className="px-5 pb-5">
          <InlineError
            {...loadError(t, 'ui.library.err.recent', plays.error)}
            onRetry={() => void plays.refetch()}
          />
        </div>
      ) : list.length === 0 ? (
        <EmptyState title={t('ui.library.noPlays')} body={t('ui.library.noPlaysBody')} />
      ) : (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {shown.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {p.title}
                    {p.subtitle ? <span className="font-normal text-muted"> · {p.subtitle}</span> : null}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {p.user}
                    {/* The player is the first thing a phone row drops. */}
                    {p.client ? <span className="hidden sm:inline"> · {p.client}</span> : null}
                    {p.transcoding ? ` · ${t('ui.library.transcoded')}` : ''}
                    {` · ${p.endedAt ? formatRelative(p.startedAt, i18n.language) : t('ui.library.live')}`}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-muted tabular-nums">
                  {t('ui.library.watchedShare', { percent: p.progress })}
                </span>
              </li>
            ))}
          </ul>
          {list.length > RECENT ? (
            <div className="border-t border-border px-3 py-2">
              {/* One control in both states, in the same place. */}
              <Button variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? t('ui.library.showFewer') : t('ui.library.showAll', { count: list.length })}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}
