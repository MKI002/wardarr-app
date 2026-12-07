import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveDot, useCalm } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { IssueIcon } from '../components/IssueIcon';
import { StreamCover } from '../components/Poster';
import { useTabs } from '../components/Layout';
import {
  Button,
  Card,
  EmptyState,
  Guardian,
  InlineError,
  ProgressBar,
  Skeleton,
  spring,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api, type Overview } from '../lib/api';
import { formatDuration, formatSpeed } from '../lib/format';
import { tm } from '../lib/i18n';
import { parseRelease } from '../lib/release';
import { formatBytes } from '@wardarr/i18n';
import { loadError } from '../lib/errors';
import { useSession } from '../lib/session';

const SEVERITY_TONE: Record<string, Tone> = { critical: 'critical', warning: 'warning', info: 'info' };
const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

/** Worst first, then by cause: the order of the Issues list. */
export const byIssueOrder = (
  a: { severity: string; fingerprint: string },
  b: { severity: string; fingerprint: string },
) =>
  (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) ||
  a.fingerprint.localeCompare(b.fingerprint);

export function useOverview() {
  return useQuery({
    queryKey: ['overview'],
    queryFn: () => api<Overview>('/api/overview'),
    refetchInterval: 30_000,
  });
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <Skeleton className="h-9 w-80 max-w-full" />
      {/* The strip of three facts, as it will stand. */}
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[var(--radius-card)] sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 rounded-none" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
      <Skeleton className="h-64 rounded-[var(--radius-card)]" />
    </div>
  );
}

export function OverviewPage() {
  const { me } = useSession();
  const tabs = useTabs();
  // The overview is for admins. Everyone else starts in Discover when a
  // request manager is connected, then in the calendar, otherwise in Settings.
  if (me.role !== 'admin') {
    if (tabs.isPending) return null;
    const open = tabs.data?.tabs ?? [];
    return (
      <Navigate
        to={open.includes('discover') ? '/discover' : open.includes('calendar') ? '/calendar' : '/settings'}
      />
    );
  }
  return <AdminOverview />;
}

function AdminOverview() {
  const { t } = useTranslation();
  const overview = useOverview();
  const failed = useLoadError(overview);

  // A failed refresh keeps the last good numbers on screen; only a first load
  // that fails shows the error alone, and keeps it while Try again runs.
  if (!overview.data)
    return failed.error ? (
      <div className="flex flex-col gap-6">
        <PageHeader title={t('ui.overview.title')} intro={t('ui.overview.intro')} />
        <InlineError
          {...loadError(t, 'ui.overview.loadFailed', failed.error)}
          onRetry={() => void overview.refetch()}
          busy={failed.retrying}
        />
      </div>
    ) : (
      <OverviewSkeleton />
    );
  const { instances } = overview.data;

  if (instances.length === 0) {
    return (
      <Card>
        <EmptyState
          title={t('ui.overview.emptyTitle')}
          body={t('ui.overview.emptyBody')}
          action={
            <Link to="/settings" search={{ section: 'instances' }}>
              <Button variant="primary">{t('ui.overview.emptyAction')}</Button>
            </Link>
          }
        />
      </Card>
    );
  }

  return <Dashboard data={overview.data} />;
}

// ------------------------------------------------------------------ parts

type Data = Overview;

function Dashboard({ data }: { data: Data }) {
  const { t } = useTranslation();
  const { streams, downloads } = data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.overview.title')} intro={t('ui.overview.intro')} />

      {/* The answer in three facts, each a way to the page that has the details.
          Who watches and what downloads have cards of their own below. On a
          phone they stack as three equal rows. */}
      <Card as="div" className="!p-0">
        <ul
          aria-label={t('ui.overview.rightNow')}
          className={`grid grid-cols-1 divide-y divide-border sm:divide-y-0 sm:divide-x ${data.storage ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}
        >
          <IssuesFact data={data} />
          <ConnectionsFact data={data} />
          {data.storage ? <StorageFact storage={data.storage} /> : null}
        </ul>
      </Card>

      {/* What needs the person beside who is watching, both short and the same
          height, so their bottoms line up; the queue, the longest list, across
          the full width under them. */}
      <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
        <WorthALook data={data} />
        <StreamsCard
          streams={streams}
          held={data.streamPause?.holding ?? []}
          servers={data.instances.filter((i) => i.detection)}
        />
      </div>
      <DownloadsCard downloads={downloads} stats={data.stats} />
    </div>
  );
}

const FACT_LINK =
  'group flex h-full min-w-0 flex-col gap-1.5 px-4 py-3 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset sm:px-5 sm:py-4';

/**
 * One fact of the strip in the one big-number shape: the number (with its
 * unit), then what it counts under it, with a chevron: it is a link.
 */
function Fact({
  to,
  value,
  caption,
  className = '',
}: {
  to: '/issues' | '/map' | '/storage';
  value: string;
  caption: ReactNode;
  className?: string;
}) {
  return (
    <li className={`min-w-0 ${className}`}>
      {/* Issues and the Service map are tabs of Home: switching to one replaces, like the tab row. */}
      <Link to={to} replace={to !== '/storage'} className={FACT_LINK}>
        <Odometer text={value} className={BIG_NUMBER} />
        <span className="inline-flex flex-wrap items-center gap-x-1 text-sm text-muted">
          {caption}
          <span className="text-accent group-hover:translate-x-0.5 motion-safe:transition-transform">
            <Chevron />
          </span>
        </span>
      </Link>
    </li>
  );
}

/** The open issues, counted like the badge in the navigation: warnings and critical ones. */
function IssuesFact({ data }: { data: Data }) {
  const { t } = useTranslation();
  const { counts } = data.issues;
  const open = counts.critical + counts.warning;
  return (
    <Fact
      to="/issues"
      className="max-sm:rounded-t-[var(--radius-card)] sm:rounded-l-[var(--radius-card)] [&>a]:rounded-[inherit]"
      value={String(open)}
      caption={
        <>
          {t('ui.overview.issuesUnder', { count: open })}
          {open > 0 ? (
            <span>
              {' · '}
              {counts.critical > 0 ? (
                <span className="font-medium text-critical">
                  {t('ui.overview.issuesCritical', { count: counts.critical })}
                </span>
              ) : (
                t('ui.overview.issuesWarnings')
              )}
            </span>
          ) : null}
        </>
      }
    />
  );
}

/** How many connections answer; the Service map shows each one. */
function ConnectionsFact({ data }: { data: Data }) {
  const { t } = useTranslation();
  const { instancesOnline, instancesTotal } = data.stats;
  const down = instancesTotal - instancesOnline;
  return (
    <Fact
      to="/map"
      className={`[&>a]:rounded-[inherit] ${data.storage ? '' : 'max-sm:rounded-b-[var(--radius-card)] sm:rounded-r-[var(--radius-card)]'}`}
      value={String(instancesTotal)}
      caption={
        <>
          {t('ui.overview.connectionsUnder', { count: instancesTotal })}
          <span>
            {' · '}
            {down > 0 ? (
              <span className="font-medium text-critical">
                {t('ui.overview.connectionsDown', { count: down })}
              </span>
            ) : (
              t('ui.overview.connectionsAll', { count: instancesTotal })
            )}
          </span>
        </>
      }
    />
  );
}

/** Free space on the media disks, out of how much; the storage page has each disk. */
function StorageFact({ storage }: { storage: NonNullable<Data['storage']> }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  return (
    <Fact
      to="/storage"
      className="max-sm:rounded-b-[var(--radius-card)] sm:rounded-r-[var(--radius-card)] [&>a]:rounded-[inherit]"
      value={formatBytes(storage.freeBytes, lang)}
      caption={t('ui.storage.overviewOf', {
        total: formatBytes(storage.totalBytes, lang),
        count: storage.disks,
      })}
    />
  );
}

/** The few things that need the person most; the Issues page has all of them. */
const LOOK_ROWS = 4;

function WorthALook({ data }: { data: Data }) {
  const { t } = useTranslation();
  const { issues } = data;
  const rows = [...issues.needsAttention].sort(byIssueOrder);
  const shown = rows.slice(0, issues.wardarr > 0 ? LOOK_ROWS - 1 : LOOK_ROWS);
  const hidden = rows.length - shown.length + (issues.more ?? 0);
  const total = rows.length + (issues.wardarr > 0 ? 1 : 0);
  return (
    <motion.div
      className="h-full min-w-0"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={spring}
    >
      <Card as="div" className="flex h-full flex-col gap-2">
        <CardHead title={t('ui.overview.worthALook')} />
        {total === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
            <Guardian size={56} glance />
            <p className="font-medium">{t('ui.overview.allClearTitle')}</p>
            <p className="text-sm text-muted">{t('ui.overview.attentionNone')}</p>
          </div>
        ) : (
          <ul className="-mx-2 flex flex-col">
            <AnimatePresence initial={false}>
              {issues.wardarr > 0 ? (
                <LookRow key="wardarr" icon={<Guardian size={36} happy={false} />}>
                  <span className="font-medium">
                    {t('ui.overview.wardarrIssues', { count: issues.wardarr })}
                  </span>
                </LookRow>
              ) : null}
              {shown.map((i, idx) => (
                <LookRow
                  key={i.fingerprint}
                  index={idx + 1}
                  focus={i.fingerprint}
                  icon={
                    <IssueIcon
                      fingerprint={i.fingerprint}
                      tone={SEVERITY_TONE[i.severity] ?? 'neutral'}
                      label={t(`ui.issues.severity.${i.severity}`)}
                    />
                  }
                >
                  <span className="font-medium">{tm(t, i.title)}</span>
                  <span className="text-muted"> · {tm(t, i.affected)}</span>
                </LookRow>
              ))}
            </AnimatePresence>
          </ul>
        )}
        {total > 0 ? (
          <Link
            to="/issues"
            replace
            className="mt-auto inline-flex min-h-8 w-fit items-center gap-1 pt-1 text-sm font-medium text-accent hover:underline pointer-coarse:min-h-11"
          >
            {hidden > 0 ? t('ui.overview.attentionMore', { count: hidden }) : t('ui.overview.attentionAll')}
            <Chevron />
          </Link>
        ) : null}
      </Card>
    </motion.div>
  );
}

/** One issue: the whole row opens it on the Issues page, with a chevron at the end. */
function LookRow({
  icon,
  focus,
  index = 0,
  children,
}: {
  icon: ReactNode;
  focus?: string;
  index?: number;
  children: ReactNode;
}) {
  const calm = useCalm();
  return (
    <motion.li
      layout
      initial={calm ? false : { opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ ...spring, delay: 0.1 + index * 0.05 }}
    >
      <Link
        to="/issues"
        search={focus ? { focus } : {}}
        replace
        className="group flex min-h-12 items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset"
      >
        {icon}
        <span className="min-w-0 flex-1 text-sm leading-snug">{children}</span>
        <span className="shrink-0 text-muted group-hover:text-accent">
          <Chevron />
        </span>
      </Link>
    </motion.li>
  );
}

/**
 * A card's title with an optional link on the same row (it never wraps away
 * from the title), and facts about the content on a line under it.
 */
function CardHead({ title, facts, link }: { title: string; facts?: ReactNode; link?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex min-h-8 items-center gap-3">
        <h2 className="min-w-0 text-base font-semibold">{title}</h2>
        {link ? <div className="ml-auto shrink-0">{link}</div> : null}
      </div>
      {facts ? <p className="text-sm text-muted tabular-nums">{facts}</p> : null}
    </div>
  );
}

const CARD_LINK =
  'inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-sm font-medium whitespace-nowrap text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';

function Chevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function DownloadsCard({ downloads, stats }: { downloads: Data['downloads']; stats: Data['stats'] }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const active = downloads.filter((d) => d.state === 'downloading').length;
  const queued = downloads.filter((d) => d.state === 'queued').length;
  const other = downloads.length - active - queued;
  const facts =
    downloads.length === 0
      ? null
      : [
          t('ui.overview.queueActive', { count: active }),
          // The rows' own words: "queued" here, "Queued" on the row.
          queued > 0 ? t('ui.overview.queueQueued', { count: queued }) : null,
          other > 0 ? t('ui.overview.queueOther', { count: other }) : null,
          stats.downloadSpeed > 0 ? formatSpeed(stats.downloadSpeed, i18n.language) : null,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <Card className="flex flex-col gap-3">
      <CardHead
        title={t('ui.overview.activeDownloads')}
        facts={facts}
        link={
          <Link to="/cleaner" className={CARD_LINK}>
            {t('ui.overview.openDownloads')}
            <Chevron />
          </Link>
        }
      />
      {downloads.length === 0 ? (
        <EmptyLine text={t('ui.overview.noDownloads')} />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {downloads.slice(0, 5).map((d, i) => {
            return (
              <motion.li
                key={`${d.instanceId}:${d.id}`}
                initial={calm ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: i * 0.04 }}
              >
                {/* A stuck download leads to Stuck downloads, where it can be dealt with; one
                    that runs or waits has nothing to do there, so its row is not a link. */}
                {STUCK.has(d.state) ? (
                  <Link to="/cleaner" className={`${ROW} hover:bg-surface-2`}>
                    <DownloadLine d={d} />
                  </Link>
                ) : (
                  <div className={ROW}>
                    <DownloadLine d={d} />
                  </div>
                )}
              </motion.li>
            );
          })}
        </ul>
      )}
      {downloads.length > 5 ? (
        <p className="mt-3 text-xs text-muted">
          {t('ui.overview.moreDownloads', { count: downloads.length - 5 })}
        </p>
      ) : null}
    </Card>
  );
}

/** Download states that need someone: Stuck downloads deals with them. */
const STUCK = new Set(['stalled', 'failed']);

const ROW =
  '-mx-2 flex flex-col gap-1.5 rounded-lg px-2 py-3 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset';

/** One download: its title and speed, its progress, where it runs and how far it is. */
function DownloadLine({ d }: { d: Data['downloads'][number] }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const r = parseRelease(d.name);
  const speed = d.speedBytesPerSecond ?? 0;
  const pct = Math.round(Math.max(0, Math.min(1, d.progress)) * 100);
  return (
    <>
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 truncate font-medium" title={d.name}>
          {r.title}
          {r.episode || r.year ? (
            <span className="font-normal text-muted tabular-nums"> · {r.episode ?? r.year}</span>
          ) : null}
        </span>
        {/* Its speed, or in words why it does not move. */}
        <span
          className={`ml-auto shrink-0 text-sm tabular-nums ${speed > 0 ? 'font-semibold' : 'text-muted'}`}
        >
          {speed > 0
            ? formatSpeed(speed, i18n.language)
            : d.state === 'queued' || d.state === 'paused' || d.state === 'stalled'
              ? t(`ui.overview.dlState.${d.state}`)
              : '–'}
        </span>
      </span>
      {/* One flat accent bar, the same as every progress in the app; a download
                      that has not started keeps an empty track, so every row has the same rhythm. */}
      <span
        className="relative block h-2 w-full overflow-hidden rounded-full bg-surface-2"
        role="progressbar"
        aria-label={[r.title, r.episode ?? r.year, d.instanceName].filter(Boolean).join(', ')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <motion.span
          className="block h-full rounded-full bg-accent"
          initial={calm ? false : { width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: calm ? 0 : 0.8, ease: [0.2, 0.8, 0.2, 1] }}
        />
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        {/* Where it downloads and the two tags that tell releases apart, as one quiet line. */}
        <span className="min-w-0 truncate">{[d.instanceName, ...r.tags.slice(0, 2)].join(' · ')}</span>
        <span className="ml-auto tabular-nums">
          {pct > 0 ? t('ui.overview.done', { percent: pctText(pct, i18n.language) }) : null}
          {d.etaSeconds ? ` · ${t('ui.overview.eta', { time: formatDuration(d.etaSeconds) })}` : ''}
        </span>
      </span>
    </>
  );
}

function StreamsCard({
  streams,
  held,
  servers,
}: {
  streams: Data['streams'];
  held: Array<{ name: string; adapter: string }>;
  servers: Data['instances'];
}) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const converting = streams.filter((s) => s.transcoding).length;
  const playing = streams.some((s) => s.state !== 'paused');
  const facts =
    streams.length === 0
      ? null
      : [
          t('ui.overview.streamCount', { count: streams.length }),
          converting > 0 ? t('ui.overview.converting', { count: converting }) : null,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <Card className="flex h-full flex-col gap-3">
      <CardHead
        title={t('ui.overview.nowPlaying')}
        facts={
          facts ? (
            <span className="inline-flex items-center gap-2">
              {/* One live mark for the card: something plays right now. */}
              {playing ? <LiveDot tone="accent" label={t('ui.overview.playing')} /> : null}
              {facts}
            </span>
          ) : null
        }
        link={
          <span className="flex items-center gap-1">
            {/* The full live view; Home stays the summary. */}
            {streams.length ? (
              <Link to="/now" className={CARD_LINK}>
                {t('live.home.link')}
                <Chevron />
              </Link>
            ) : null}
            <Link to="/library" className={CARD_LINK}>
              {t('ui.overview.openPlays')}
              <Chevron />
            </Link>
          </span>
        }
      />
      {streams.length === 0 ? (
        <EmptyLine text={t('ui.overview.noStreams')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {streams.map((s, i) => {
            const pct = Math.round(Math.max(0, Math.min(1, s.progress)) * 100);
            const paused = s.state === 'paused';
            return (
              <motion.li
                key={`${s.instanceId}:${s.id}`}
                className="flex items-center gap-3"
                initial={calm ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: Math.min(i, 7) * 0.03 }}
              >
                {/* The cover says at a glance what plays; the words say the rest. */}
                <StreamCover url={s.artwork} mediaType={s.mediaType} className="w-11" />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-baseline gap-2">
                    {/* Two lines on a phone before anything is cut. */}
                    <span className="line-clamp-2 min-w-0 font-medium [overflow-wrap:anywhere] sm:truncate">
                      {s.title}
                      {/* A phone keeps the title and who watches; the episode is the first to go. */}
                      {s.subtitle ? (
                        <span className="font-normal text-muted max-sm:hidden"> · {s.subtitle}</span>
                      ) : null}
                    </span>
                    <span className="ml-auto shrink-0 text-xs text-muted tabular-nums">
                      {pctText(pct, i18n.language)}
                    </span>
                  </div>
                  <ProgressBar value={s.progress} tone={paused ? 'neutral' : 'accent'} label={s.title} />
                  {/* Who, where and how it plays: paused and converting are words, not icons. */}
                  <span className="truncate text-xs text-muted">
                    {[
                      paused ? t('ui.overview.paused') : null,
                      s.transcoding ? t('ui.overview.transcoding') : t('ui.overview.directPlay'),
                      s.user,
                      s.device,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
              </motion.li>
            );
          })}
        </ul>
      )}
      {/* What waits for these streams, once, with the way to its page. */}
      {held.length ? (
        <p className="mt-auto flex flex-wrap items-center gap-x-2 border-t border-border pt-3 text-xs text-muted">
          <span>
            {t('streamPause.homeLine', {
              names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
                held.map((h) => h.name),
              ),
            })}
          </span>
          <Link to="/delivery" search={{ view: 'pause' }} className={CARD_LINK}>
            {t('delivery.view.pause')}
            <Chevron />
          </Link>
        </p>
      ) : null}
      {/* How each media server's streams are found, in one quiet line; a webhook that went quiet links to its fix. */}
      {servers.length ? (
        <p
          className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted ${held.length ? '' : 'mt-auto border-t border-border pt-3'}`}
        >
          <span className="sr-only">{t('ui.instant.home.label')}</span>
          {servers.map((s) => {
            const d = s.detection!;
            if (d.instant === 'quiet')
              return (
                <Link
                  key={s.id}
                  to="/settings/instances/$id"
                  params={{ id: s.id }}
                  className="inline-flex items-center gap-1.5 font-medium text-warning hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                >
                  <span className="size-2 rounded-full bg-warning-mark" aria-hidden />
                  {t('ui.instant.home.quiet', { name: s.name })}
                </Link>
              );
            // A healthy state is plain text: colour only where something needs a look.
            return (
              <span key={s.id}>
                {d.instant === 'instant'
                  ? t('ui.instant.home.instant', { name: s.name })
                  : t('ui.instant.home.polled', { name: s.name, seconds: d.everySeconds })}
              </span>
            );
          })}
        </p>
      ) : null}
    </Card>
  );
}

/** "44 %" or "44%", the way the language writes it. */
const pctText = (pct: number, lang: string) =>
  new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 }).format(pct / 100);

function EmptyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 py-4 text-sm text-muted">
      <Guardian size={32} />
      {text}
    </div>
  );
}
