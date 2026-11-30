import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveDot, ProgressRing, useCalm } from '../components/charts';
import { InsightRow, Odometer, PageHeader } from '../components/dash';
import { CATEGORY_ORDER } from '../components/InstanceForm';
import { IssueIcon } from '../components/IssueIcon';
import { useTabs } from '../components/Layout';
import {
  Button,
  Card,
  EmptyState,
  Guardian,
  InlineError,
  Skeleton,
  StatusDot,
  spring,
  type Tone,
} from '../components/ui';
import { api, type Overview } from '../lib/api';
import { formatDuration, formatSpeed } from '../lib/format';
import { tm } from '../lib/i18n';
import { STATUS_TONE } from '../lib/instances';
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
      <Skeleton className="h-16 w-64" />
      <Skeleton className="h-28 rounded-[var(--radius-card)]" />
      <div className="grid gap-4 lg:grid-cols-5">
        <div className="flex flex-col gap-4 lg:col-span-3">
          <Skeleton className="h-80 rounded-[var(--radius-card)]" />
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        </div>
        <div className="flex flex-col gap-4 lg:col-span-2">
          <Skeleton className="h-80 rounded-[var(--radius-card)]" />
          <Skeleton className="h-40 rounded-[var(--radius-card)]" />
        </div>
      </div>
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
  const { t, i18n } = useTranslation();
  const { stats, streams, downloads } = data;
  const today = new Intl.DateTimeFormat(i18n.language, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date());

  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow={today} title={t('ui.overview.title')} intro={t('ui.overview.intro')} />

      {/* What runs right now, in three plain numbers that say what they count. */}
      <Card as="div" className="!p-0">
        {/* Two numbers side by side even on a phone, storage under them;
            three in a row from tablet width. */}
        <dl
          aria-label={t('ui.overview.rightNow')}
          className={`grid grid-cols-2 ${data.storage ? 'sm:grid-cols-3' : ''}`}
        >
          <Fact
            className="border-r border-border"
            label={t('ui.overview.streams')}
            value={<Odometer text={String(stats.activeStreams)} />}
            sub={
              stats.activeStreams === 0
                ? t('ui.overview.nobodyWatching')
                : stats.transcodes > 0
                  ? t('ui.overview.transcodes', { count: stats.transcodes })
                  : t('ui.overview.directPlay')
            }
          />
          <Fact
            className={data.storage ? 'sm:border-r sm:border-border' : ''}
            label={t('ui.overview.downloads')}
            value={<Odometer text={String(stats.activeDownloads)} />}
            sub={
              downloads.length === 0
                ? t('ui.overview.idle')
                : t('ui.overview.downloadsSub', {
                    speed: formatSpeed(stats.downloadSpeed, i18n.language),
                    count: downloads.length,
                  })
            }
          />
          {data.storage ? <StorageFact storage={data.storage} /> : null}
        </dl>
      </Card>

      {/* Two columns that keep their edges: what needs the person and what is
          moving on the left, the services and who is watching on the right.
          Each card is as tall as what it holds. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-5">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-3">
          <WorthALook data={data} />
          <DownloadsCard downloads={downloads} />
        </div>
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <ServicesCard data={data} />
          <StreamsCard streams={streams} />
        </div>
      </div>
    </div>
  );
}

/** One fact of the "right now" strip: label, number, one line. */
function Fact({
  label,
  value,
  sub,
  className = '',
}: {
  label: ReactNode;
  value: ReactNode;
  sub: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-1 px-4 py-3 sm:px-5 sm:py-4 ${className}`}>
      <dt className="text-sm font-medium text-muted">{label}</dt>
      <dd className="text-3xl font-semibold tracking-tight">{value}</dd>
      <dd className="text-xs text-muted">{sub}</dd>
    </div>
  );
}

/** Free space on the media disks, out of how much; the storage page has each disk. */
function StorageFact({ storage }: { storage: NonNullable<Data['storage']> }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  return (
    <Link
      to="/storage"
      className="col-span-2 block min-w-0 border-t border-border hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset max-sm:rounded-b-[var(--radius-card)] sm:col-span-1 sm:rounded-r-[var(--radius-card)] sm:border-t-0"
    >
      <Fact
        // A link: its label carries the same chevron as the page's other links.
        label={
          <span className="inline-flex items-center gap-1">
            {t('ui.storage.overviewLabel')}
            <span className="text-accent">
              <Chevron />
            </span>
          </span>
        }
        value={
          <Odometer text={t('ui.storage.overviewFree', { free: formatBytes(storage.freeBytes, lang) })} />
        }
        sub={t('ui.storage.overviewOf', {
          total: formatBytes(storage.totalBytes, lang),
          count: storage.disks,
        })}
      />
    </Link>
  );
}

/**
 * A service's dot: down or off as it reports, otherwise the tone of its open
 * issues, the same as the map and the Issues list. Its own health messages
 * are issues (or notes) there, so a note alone keeps it green.
 */
function serviceTone(i: Data['instances'][number]): Tone {
  const own = STATUS_TONE[i.status];
  if (own === 'critical' || own === 'neutral') return own;
  return i.problem ?? 'ok';
}

function ServicesCard({ data }: { data: Data }) {
  const { t } = useTranslation();
  const { instances } = data;
  const tones = new Map(instances.map((i) => [i.id, serviceTone(i)]));
  const count = (tone: Tone) => instances.filter((i) => tones.get(i.id) === tone).length;
  const down = instances.filter((i) => i.status === 'down').length;
  const warn = count('warning') + count('critical') - down;
  const tone: Tone = down > 0 ? 'critical' : warn > 0 ? 'warning' : 'ok';
  const sentence =
    down > 0
      ? t('ui.overview.healthDown', { count: down, total: instances.length })
      : warn > 0
        ? t('ui.overview.healthSome', { count: warn, total: instances.length })
        : t('ui.overview.healthAllGood', { count: instances.length });
  // Services that need a look come first, each with why (the title of its
  // issue, or that it is down or off). The fine ones follow as one line of
  // names, in the order of their kind.
  const order = (i: Data['instances'][number]) => CATEGORY_ORDER.indexOf(i.category as never);
  const flagged = instances
    .filter((i) => tones.get(i.id) !== 'ok')
    .sort(
      (a, b) =>
        RANK[tones.get(a.id)!] - RANK[tones.get(b.id)!] ||
        order(a) - order(b) ||
        a.name.localeCompare(b.name),
    );
  const fine = instances
    .filter((i) => tones.get(i.id) === 'ok')
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  return (
    <motion.section
      aria-labelledby="overview-services"
      className="min-w-0"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: 0.05 }}
    >
      <Card as="div" className="flex flex-col gap-4">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <h2 id="overview-services" className="text-base font-semibold">
            {t('ui.overview.services')}
          </h2>
          <Link
            to="/map"
            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {t('ui.overview.openMap')}
            <Chevron />
          </Link>
        </div>
        <p className="flex items-start gap-2.5 text-sm font-medium text-balance">
          <span className="mt-[5px] flex">
            <StatusDot tone={tone} label={t(`ui.overview.tone.${tone}`)} />
          </span>
          {sentence}
        </p>
        {/* The reasons are in "Needs a look"; here only which services, each opening on the map. */}
        {flagged.length ? (
          <ServiceChips
            items={flagged}
            tone={(i) => tones.get(i.id)!}
            note={(i) =>
              i.status === 'down' || tones.get(i.id) === 'neutral' ? t(`ui.status.${i.status}`) : null
            }
          />
        ) : null}
        {fine.length && flagged.length ? (
          <div className="flex flex-col gap-1 border-t border-border pt-3">
            <p className="text-xs text-muted">{t('ui.overview.allFine')}</p>
            <ServiceChips items={fine} tone={() => 'ok'} />
          </div>
        ) : fine.length ? (
          <ServiceChips items={fine} tone={() => 'ok'} />
        ) : null}
      </Card>
    </motion.section>
  );
}

const RANK: Record<Tone, number> = { critical: 0, warning: 1, neutral: 2, info: 3, ok: 4 };

/** Services as one line of names with their dot; each opens on the map. */
function ServiceChips({
  items,
  tone,
  note,
}: {
  items: Data['instances'];
  tone: (i: Data['instances'][number]) => Tone;
  note?: (i: Data['instances'][number]) => string | null;
}) {
  const { t } = useTranslation();
  return (
    <ul className="-ml-1.5 flex flex-wrap gap-x-1 gap-y-0.5">
      {items.map((i) => {
        const extra = note?.(i);
        return (
          <li key={i.id} className="min-w-0">
            <Link
              to="/map"
              search={{ node: i.id }}
              className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-lg px-1.5 text-sm hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
            >
              <StatusDot tone={tone(i)} label={t(`ui.overview.tone.${tone(i)}`)} />
              <span className="max-w-40 truncate">{i.name}</span>
              {extra ? <span className="text-xs text-muted">{extra}</span> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function WorthALook({ data }: { data: Data }) {
  const { t } = useTranslation();
  const { issues } = data;
  const total = issues.needsAttention.length + (issues.wardarr > 0 ? 1 : 0);
  return (
    <motion.div
      className="min-w-0"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={spring}
    >
      <Card as="div" className="flex flex-col gap-2">
        {/* The same header row as the Services card, so both titles sit on one line. */}
        <div className="flex min-h-8 items-center">
          <h2 className="text-base font-semibold">{t('ui.overview.worthALook')}</h2>
        </div>
        {total === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
            <Guardian size={56} glance />
            <p className="font-medium">{t('ui.overview.allClearTitle')}</p>
            <p className="text-sm text-muted">{t('ui.overview.attentionNone')}</p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            <AnimatePresence initial={false}>
              {issues.wardarr > 0 ? (
                <InsightRow key="wardarr" icon={<Guardian size={36} happy={false} />} action={<LookLink />}>
                  <span className="font-medium">
                    {t('ui.overview.wardarrIssues', { count: issues.wardarr })}
                  </span>
                </InsightRow>
              ) : null}
              {[...issues.needsAttention].sort(byIssueOrder).map((i, idx) => (
                <InsightRow
                  key={i.fingerprint}
                  index={idx + 1}
                  icon={
                    <IssueIcon
                      fingerprint={i.fingerprint}
                      tone={SEVERITY_TONE[i.severity] ?? 'neutral'}
                      label={t(`ui.issues.severity.${i.severity}`)}
                    />
                  }
                  action={<LookLink focus={i.fingerprint} title={tm(t, i.title)} />}
                >
                  <span className="font-medium">{tm(t, i.title)}</span>
                  <span className="text-muted"> · {tm(t, i.affected)}</span>
                </InsightRow>
              ))}
            </AnimatePresence>
          </ul>
        )}
        {total > 0 ? (
          <Link
            to="/issues"
            className="mt-auto inline-flex min-h-8 w-fit items-center pt-1 text-sm font-medium text-accent hover:underline pointer-coarse:min-h-11"
          >
            {issues.more
              ? t('ui.overview.attentionMore', { count: issues.more })
              : t('ui.overview.attentionAll')}
          </Link>
        ) : null}
      </Card>
    </motion.div>
  );
}

function LookLink({ focus, title }: { focus?: string; title?: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/issues"
      search={focus ? { focus } : {}}
      // Six "Look" links read the same to a screen reader; each names its issue.
      aria-label={title ? t('ui.overview.lookAt', { title }) : undefined}
      className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium hover:border-accent hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      {t('ui.overview.look')}
      <Chevron />
    </Link>
  );
}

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

function DownloadsCard({ downloads }: { downloads: Data['downloads'] }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const fastest = Math.max(1, ...downloads.map((d) => d.speedBytesPerSecond ?? 0));
  return (
    <Card className="flex flex-col gap-3">
      {/* The same header row as the other cards, with the way to the whole queue. */}
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t('ui.overview.activeDownloads')}</h2>
        <Link
          to="/queue"
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
        >
          {t('ui.overview.openQueue')}
          <Chevron />
        </Link>
      </div>
      {downloads.length === 0 ? (
        <EmptyLine text={t('ui.overview.noDownloads')} />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {downloads.slice(0, 5).map((d, i) => {
            const r = parseRelease(d.name);
            const speed = d.speedBytesPerSecond ?? 0;
            const pct = Math.round(Math.max(0, Math.min(1, d.progress)) * 100);
            const moving = speed > 0 && !calm;
            return (
              <motion.li
                key={`${d.instanceId}:${d.id}`}
                className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: i * 0.04 }}
              >
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 truncate font-medium" title={d.name}>
                    {r.title}
                  </span>
                  {r.episode ? <Chip>{r.episode}</Chip> : r.year ? <Chip>{r.year}</Chip> : null}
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
                <div className="relative h-2 w-full overflow-hidden rounded-full bg-surface-2">
                  <motion.div
                    className={`h-full rounded-full bg-info ${moving ? 'flow-stripes' : ''}`}
                    style={
                      moving
                        ? { ['--flow-speed' as string]: `${(2.2 - 1.6 * (speed / fastest)).toFixed(2)}s` }
                        : undefined
                    }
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
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span>{d.instanceName}</span>
                  {/* The two tags that tell releases apart (resolution, source); the rest is noise here. */}
                  {r.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="rounded bg-surface-2 px-1.5 py-px text-xs">
                      {tag}
                    </span>
                  ))}
                  <span className="ml-auto tabular-nums">
                    {/* A download that has not started has nothing done to say. */}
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
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex min-h-8 items-center">
        <h2 className="text-base font-semibold">{t('ui.overview.nowPlaying')}</h2>
      </div>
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
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: i * 0.05 }}
              >
                <ProgressRing
                  value={s.progress}
                  size={48}
                  tone={paused ? 'neutral' : 'accent'}
                  label={s.title}
                >
                  {pctText(pct, i18n.language)}
                </ProgressRing>
                {/* The title keeps the width; how it plays sits in the line under it. */}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    {/* Paused or playing: a mark of the same width, so the titles line up. */}
                    {paused ? (
                      <svg
                        viewBox="0 0 8 8"
                        className="size-2.5 shrink-0 text-muted"
                        role="img"
                        aria-label={t('ui.overview.paused')}
                      >
                        <path d="M1.5 1v6M6.5 1v6" stroke="currentColor" strokeWidth="2" />
                      </svg>
                    ) : (
                      <LiveDot label={t('ui.overview.playing')} />
                    )}
                    <span className="min-w-0 truncate font-medium">{s.title}</span>
                  </div>
                  <span className="truncate text-xs text-muted">
                    <span className={s.transcoding ? 'text-text' : ''}>
                      {s.transcoding ? t('ui.overview.transcoding') : t('ui.overview.directPlay')}
                    </span>
                    {[s.subtitle, s.user, s.device]
                      .filter(Boolean)
                      .map((x) => ` · ${x}`)
                      .join('')}
                  </span>
                </div>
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

function Chip({ children }: { children: ReactNode }) {
  return (
    // Plain text on the tint: readable in light and dark.
    <span className="shrink-0 rounded-md bg-accent/15 px-1.5 py-px text-xs font-semibold text-text tabular-nums">
      {children}
    </span>
  );
}

function EmptyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 py-4 text-sm text-muted">
      <Guardian size={32} />
      {text}
    </div>
  );
}
