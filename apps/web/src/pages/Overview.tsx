import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveDot, useCalm } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { IssueIcon } from '../components/IssueIcon';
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
      <Skeleton className="h-28 rounded-[var(--radius-card)]" />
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

  // A failed refresh keeps the last good numbers on screen; only a first load
  // that fails shows the error alone.
  if (!overview.data)
    return overview.isError ? (
      <div className="flex flex-col gap-6">
        <PageHeader title={t('ui.overview.title')} intro={t('ui.overview.intro')} />
        <InlineError
          {...loadError(t, 'ui.overview.loadFailed', overview.error)}
          onRetry={() => void overview.refetch()}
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
          Who watches and what downloads have cards of their own below. */}
      <Card as="div" className="!p-0">
        <dl
          aria-label={t('ui.overview.rightNow')}
          className={`grid grid-cols-2 ${data.storage ? 'sm:grid-cols-3' : ''}`}
        >
          <IssuesFact data={data} />
          <ConnectionsFact data={data} />
          {data.storage ? <StorageFact storage={data.storage} /> : null}
        </dl>
      </Card>

      {/* What needs the person beside who is watching, both short; the queue,
          the longest list, across the full width under them. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <WorthALook data={data} />
        <StreamsCard streams={streams} />
      </div>
      <DownloadsCard downloads={downloads} stats={data.stats} />
    </div>
  );
}

const FACT_LINK =
  'block min-w-0 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset';

/** One fact of the strip: label with a chevron (it is a link), the number, one line. */
function Fact({
  to,
  label,
  value,
  sub,
  className = '',
}: {
  to: '/issues' | '/map' | '/storage';
  label: ReactNode;
  value: ReactNode;
  sub: ReactNode;
  className?: string;
}) {
  return (
    <Link to={to} className={`${FACT_LINK} ${className}`}>
      <div className="flex min-w-0 flex-col gap-1 px-4 py-3 sm:px-5 sm:py-4">
        <dt className="inline-flex items-center gap-1 text-sm font-medium text-muted">
          {label}
          <span className="text-accent">
            <Chevron />
          </span>
        </dt>
        <dd className={BIG_NUMBER}>{value}</dd>
        <dd className="text-xs text-muted">{sub}</dd>
      </div>
    </Link>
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
      className="border-r border-border max-sm:rounded-tl-[var(--radius-card)] sm:rounded-l-[var(--radius-card)]"
      label={t('ui.overview.issuesLabel')}
      value={<Odometer text={String(open)} />}
      sub={
        open === 0
          ? t('ui.overview.issuesNone')
          : counts.critical > 0
            ? t('ui.overview.issuesCritical', { count: counts.critical })
            : t('ui.overview.issuesWarnings')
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
      className={`max-sm:rounded-tr-[var(--radius-card)] ${data.storage ? 'sm:border-r sm:border-border' : 'sm:rounded-r-[var(--radius-card)]'}`}
      label={t('ui.overview.connectionsLabel')}
      value={<Odometer text={String(instancesTotal)} />}
      sub={
        down > 0 ? (
          <span className="font-medium text-critical">
            {t('ui.overview.connectionsDown', { count: down })}
          </span>
        ) : (
          t('ui.overview.connectionsAll', { count: instancesTotal })
        )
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
      className="col-span-2 border-t border-border max-sm:rounded-b-[var(--radius-card)] sm:col-span-1 sm:rounded-r-[var(--radius-card)] sm:border-t-0"
      label={t('ui.storage.overviewLabel')}
      value={<Odometer text={t('ui.storage.overviewFree', { free: formatBytes(storage.freeBytes, lang) })} />}
      sub={t('ui.storage.overviewOf', {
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
      className="min-w-0"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={spring}
    >
      <Card as="div" className="flex flex-col gap-2">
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

/** A card's title row, with facts about its content and an optional link on the right. */
function CardHead({ title, facts, link }: { title: string; facts?: ReactNode; link?: ReactNode }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className="text-base font-semibold">{title}</h2>
      {facts ? <p className="text-sm text-muted tabular-nums">{facts}</p> : null}
      {link ? <div className="ml-auto shrink-0">{link}</div> : null}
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

/** Every moving download shows its stripes at one calm pace. */
const FLOW_SPEED = '1.6s';

function DownloadsCard({ downloads, stats }: { downloads: Data['downloads']; stats: Data['stats'] }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const active = downloads.filter((d) => d.state === 'downloading').length;
  const waiting = downloads.length - active;
  const facts =
    downloads.length === 0
      ? null
      : [
          t('ui.overview.queueActive', { count: active }),
          waiting > 0 ? t('ui.overview.queueWaiting', { count: waiting }) : null,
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
            {t('ui.overview.openQueue')}
            <Chevron />
          </Link>
        }
      />
      {downloads.length === 0 ? (
        <EmptyLine text={t('ui.overview.noDownloads')} />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {downloads.slice(0, 5).map((d, i) => {
            const r = parseRelease(d.name);
            const speed = d.speedBytesPerSecond ?? 0;
            const pct = Math.round(Math.max(0, Math.min(1, d.progress)) * 100);
            const moving = speed > 0 && !calm;
            const started = pct > 0 || d.state === 'downloading';
            return (
              <motion.li
                key={`${d.instanceId}:${d.id}`}
                className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0"
                initial={calm ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: i * 0.04 }}
              >
                <div className="flex items-baseline gap-2">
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
                </div>
                {/* A download that has not started has no bar: an empty track says nothing. */}
                {started ? (
                  <div className="relative h-2 w-full overflow-hidden rounded-full bg-surface-2">
                    <motion.div
                      className={`h-full rounded-full bg-accent ${moving ? 'flow-stripes' : ''}`}
                      style={moving ? { ['--flow-speed' as string]: FLOW_SPEED } : undefined}
                      initial={calm ? false : { width: 0 }}
                      animate={{ width: `${pct}%` }}
                      transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}
                      role="progressbar"
                      aria-label={[r.title, r.episode ?? r.year, d.instanceName].filter(Boolean).join(', ')}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                    />
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  {/* Where it downloads and the two tags that tell releases apart, as one quiet line. */}
                  <span className="min-w-0 truncate">
                    {[d.instanceName, ...r.tags.slice(0, 2)].join(' · ')}
                  </span>
                  <span className="ml-auto tabular-nums">
                    {pct > 0 ? t('ui.overview.done', { percent: pctText(pct, i18n.language) }) : null}
                    {d.etaSeconds ? ` · ${t('ui.overview.eta', { time: formatDuration(d.etaSeconds) })}` : ''}
                  </span>
                </div>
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

function StreamsCard({ streams }: { streams: Data['streams'] }) {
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
    <Card className="flex flex-col gap-3">
      <CardHead
        title={t('ui.overview.nowPlaying')}
        facts={
          facts ? (
            <span className="inline-flex items-center gap-2">
              {/* One live mark for the card: something plays right now. */}
              {playing ? <LiveDot label={t('ui.overview.playing')} /> : null}
              {facts}
            </span>
          ) : null
        }
        link={
          <Link to="/library" className={CARD_LINK}>
            {t('ui.overview.openPlays')}
            <Chevron />
          </Link>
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
                className="flex flex-col gap-1.5"
                initial={calm ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: i * 0.05 }}
              >
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 truncate font-medium">
                    {s.title}
                    {s.subtitle ? <span className="font-normal text-muted"> · {s.subtitle}</span> : null}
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
              </motion.li>
            );
          })}
        </ul>
      )}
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
