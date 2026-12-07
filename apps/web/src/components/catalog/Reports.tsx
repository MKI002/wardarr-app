// The reports of the catalog. Each opens with the sentence a decision rests on and says
// how far it can be trusted; the evidence sits one step down (a list, a disclosure), and
// none of it can delete anything.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import { formatBytes, formatRelative } from '../../lib/format';
import { BarRow, Treemap, useCalm, type Segment } from '../charts';
import {
  Badge,
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  SectionTitle,
  Select,
  Skeleton,
  Tabs,
  tabId,
  useLoadError,
} from '../ui';
import {
  COMPOSITION_BY,
  jumpToList,
  STALE_PERIODS,
  useFormat,
  useList,
  useShowMore,
  type CompositionBy,
  type DuplicateGroup,
  type Filters,
  type Overview,
  type Period,
  type Runway,
  type ServerOverview,
  type StalePage,
  type UnfinishedTitle,
} from './model';

/** The sentence a report is about, big enough to be read first. */
const LEAD = 'text-lg leading-snug font-medium text-balance';

type T = ReturnType<typeof useTranslation>['t'];

/** A server whose latest count did not go through: its titles are as of an earlier one, so copies may be missing from a list. */
function PartialNote({ overview }: { overview: Overview }) {
  const { t } = useTranslation();
  const list = useList();
  const names = overview.servers.filter((s) => s.countState !== 'ok').map((s) => s.name);
  if (!names.length) return null;
  return <p className="text-sm text-muted">{t('catalog.partial', { list: list(names) })}</p>;
}

/** "Showing: Jellyfin", with a way to show every server again: what is below it is narrowed to one server. */
export function ServerChip({ name, onClear }: { name: string; onClear: () => void }) {
  const { t } = useTranslation();
  return (
    <div>
      <Button
        variant="secondary"
        aria-label={t('catalog.showingRemove')}
        onClick={onClear}
        className="min-h-8 gap-1.5 px-2.5 text-sm pointer-coarse:min-h-11"
      >
        {t('catalog.showing', { name })}
        <svg
          viewBox="0 0 24 24"
          className="size-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden
        >
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </Button>
    </div>
  );
}

/**
 * Where the space stands for a period, as segments of one bar: neutral steps for what is not a verdict, the
 * accent for the verdict itself (no colour says "good" or "bad"). Every title counts once, so the bar adds up
 * to the total the page opens with.
 */
export function useStaleSegments(overview: Overview, days: Period): Segment[] {
  const { t } = useTranslation();
  const b = overview.stale[String(days)];
  if (!b) return [];
  return [
    {
      key: 'recent',
      label: t('catalog.stale.seg.recent', { count: days }),
      value: b.recent.bytes,
      tone: 'neutral',
      shade: 0.25,
    },
    {
      key: 'tooNew',
      label: t('catalog.stale.seg.tooNew'),
      value: b.tooNew.bytes,
      tone: 'neutral',
      shade: 0.45,
    },
    {
      key: 'unknown',
      label: t('catalog.stale.seg.unknown'),
      value: b.unknown.bytes,
      tone: 'neutral',
      shade: 0.7,
    },
    {
      key: 'likely',
      label: t('catalog.stale.seg.likely'),
      value: b.likely.bytes,
      tone: 'accent',
      shade: 0.5,
    },
    { key: 'sure', label: t('catalog.stale.seg.sure'), value: b.sure.bytes, tone: 'accent' },
  ];
}

// ---------------------------------------------------------------- duplicates

const DUP_PAGE = 6;

export function DuplicatesCard({
  overview,
  server,
  onServer,
}: {
  overview: Overview;
  server: string | undefined;
  onServer: (id: string | undefined) => void;
}) {
  const { t, i18n } = useTranslation();
  const { num } = useFormat();
  const list = useList();
  const d = overview.duplicates;
  const pages = useInfiniteQuery({
    queryKey: ['catalog', 'duplicates', server ?? 'all'],
    queryFn: ({ pageParam }) =>
      api<{ total: number; groups: DuplicateGroup[] }>(
        `/api/catalog/duplicates?limit=${DUP_PAGE}&offset=${pageParam}${server ? `&server=${encodeURIComponent(server)}` : ''}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.groups.length, 0);
      return last.groups.length > 0 && loaded < last.total ? loaded : undefined;
    },
  });
  const failed = useLoadError(pages);
  const groups = pages.data?.pages.flatMap((p) => p.groups) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  const [listRef, loadMore] = useShowMore(groups.length, () => pages.fetchNextPage());
  const chosen = overview.servers.find((s) => s.instanceId === server);
  // The headline is what the extra copies free where they surely are files of their own: the same
  // id, in the same library of one server. The rest is named and kept out of it.
  const freed = d?.byId.bytes ?? 0;
  const toCheck = (d?.byName.bytes ?? 0) + (d?.versions.bytes ?? 0);
  const elsewhere = (d?.byId.elsewhere ?? 0) + (d?.byName.elsewhere ?? 0);
  const atLeast = (d?.byId.unsized ?? 0) > 0;
  const comparable = overview.titles - overview.servers.reduce((n, s) => n + s.unmatchable, 0);
  const shown = (g: DuplicateGroup) => (g.redundantBytes > 0 ? g.redundantBytes : g.elsewhereBytes);
  const max = Math.max(0, ...groups.map(shown));
  const notCounted = [
    elsewhere > 0 ? t('catalog.dup.nc.elsewhere', { size: formatBytes(elsewhere) }) : '',
    toCheck > 0 ? t('catalog.dup.nc.check', { size: formatBytes(toCheck) }) : '',
  ].filter(Boolean);
  /** What a copy is next to the one to keep: say where it is, not that it is "best" somewhere. */
  const roleOf = (g: DuplicateGroup, c: DuplicateGroup['copies'][number]) => {
    if (c.role !== 'elsewhere') return t(`catalog.dup.role.${c.role}`);
    const keep = g.copies.find((x) => x.keep);
    if (!keep || c.instanceId !== keep.instanceId) return t('catalog.dup.role.otherServer');
    return c.library === keep.library ? t('catalog.dup.role.episodes') : t('catalog.dup.role.otherLibrary');
  };
  const basisTag = (g: DuplicateGroup) => (g.basis === 'id' ? null : t(`catalog.dup.tag.${g.basis}`));
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle id="catalog-duplicates" tight>
        {t('catalog.dup.title')}
      </SectionTitle>
      {!d ? (
        <Skeleton className="h-14" />
      ) : d.byId.groups + d.byName.groups + d.versions.groups === 0 ? (
        <p className={LEAD}>
          {t('catalog.dup.none', {
            count: Math.max(0, comparable),
            formatted: num(Math.max(0, comparable)),
          })}
        </p>
      ) : (
        <>
          <p className={LEAD}>
            {freed > 0
              ? t(atLeast ? 'catalog.dup.headAtLeast' : 'catalog.dup.head', { size: formatBytes(freed) })
              : t('catalog.dup.headNone')}
          </p>
          {notCounted.length ? (
            <p className="text-sm text-muted">{t('catalog.dup.notCounted', { list: list(notCounted) })}</p>
          ) : null}
          <PartialNote overview={overview} />
        </>
      )}
      {chosen ? (
        <>
          <ServerChip name={chosen.name} onClear={() => onServer(undefined)} />
          <p className="text-sm text-muted">
            {pages.isPending || total > 0
              ? t('catalog.dup.server', { name: chosen.name })
              : t('catalog.dup.serverNone')}
          </p>
        </>
      ) : null}
      {failed.error ? (
        <InlineError
          {...loadError(t, 'catalog.err.dup', failed.error)}
          onRetry={() => void pages.refetch()}
          busy={failed.retrying}
        />
      ) : groups.length ? (
        <Disclosure title={t('catalog.dup.show', { count: total, formatted: num(total) })}>
          <ul ref={listRef} className="flex flex-col gap-3">
            {groups.map((g, i) => (
              <li key={g.key} tabIndex={-1} className="outline-none">
                <Disclosure
                  row
                  title={
                    <BarRow
                      stack
                      label={
                        <span>
                          {g.title}
                          {g.year ? <span className="text-muted"> ({g.year})</span> : null}
                          {basisTag(g) ? <span className="text-muted"> · {basisTag(g)}</span> : null}
                        </span>
                      }
                      value={shown(g)}
                      max={max}
                      delay={i * 0.05}
                      tone={g.basis === 'id' && g.redundantBytes > 0 ? 'accent' : 'neutral'}
                      display={`${g.redundantBytes > 0 ? (g.exact ? '' : t('catalog.atLeast') + ' ') + formatBytes(g.redundantBytes) : t('catalog.dup.ifSeparate', { size: formatBytes(g.elsewhereBytes) })} · ${t(g.servers > 1 ? 'catalog.dup.copies' : 'catalog.dup.copiesHere', { count: g.copyCount, servers: g.servers })}`}
                    />
                  }
                >
                  <ul className="flex flex-col divide-y divide-border rounded-lg bg-surface-2 text-sm">
                    {g.copies.map((c) => (
                      <li
                        key={c.id}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2"
                      >
                        <span className="min-w-0">
                          <span className="font-medium">{c.serverName}</span>
                          <span className="text-muted">
                            {' · '}
                            {[
                              c.library,
                              // A series says how much of it this copy holds: copies may differ.
                              c.kind === 'show'
                                ? `${t('catalog.browse.seasons', { count: c.seasons ?? 0 })}, ${t('catalog.browse.episodes', { count: c.episodes ?? 0 })}`
                                : null,
                              c.resolution,
                              c.videoCodec,
                              c.lastPlayedAt
                                ? t('catalog.dup.lastPlayed', {
                                    when: formatRelative(c.lastPlayedAt, i18n.language),
                                  })
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || t('catalog.unknown')}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="tabular-nums">
                            {c.sizeBytes === null
                              ? '–'
                              : `${c.sizePartial ? t('catalog.atLeast') + ' ' : ''}${formatBytes(c.sizeBytes)}`}
                          </span>
                          <Badge tone="neutral">{roleOf(g, c)}</Badge>
                        </span>
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
            <span>{t('catalog.shown', { shown: num(groups.length), total: num(total) })}</span>
            {pages.hasNextPage ? (
              <Button variant="ghost" busy={pages.isFetchingNextPage} onClick={loadMore}>
                {t('catalog.more')}
              </Button>
            ) : null}
          </div>
          {/* The caveats of matching, said once for the whole list and not under every group. */}
          <Disclosure title={t('catalog.dup.how')}>
            <ul className="flex max-w-prose flex-col gap-2 text-sm text-muted">
              <li>{t('catalog.dup.basis.id')}</li>
              <li>{t('catalog.dup.basis.name')}</li>
              <li>{t('catalog.dup.basis.versions')}</li>
              <li>{t('catalog.dup.elsewhereNote')}</li>
            </ul>
          </Disclosure>
        </Disclosure>
      ) : pages.isPending ? (
        <Skeleton className="h-8" />
      ) : null}
    </Card>
  );
}

// --------------------------------------------------------------------- stale

/** What a stale title's row says about its last play: here, on another server, or not at all. */
function lastPlayed(
  t: T,
  lang: string,
  title: { lastPlayedAt: string | null; playedElsewhere: { at: string; server: string } | null },
): string {
  if (title.lastPlayedAt)
    return t('catalog.stale.lastPlayed', { when: formatRelative(title.lastPlayedAt, lang) });
  if (title.playedElsewhere)
    return t('catalog.stale.playedOn', {
      server: title.playedElsewhere.server,
      when: formatRelative(title.playedElsewhere.at, lang),
    });
  // No play at all is what the lead of the list says once: a row says only what is its own.
  return '';
}

type View = 'stale' | 'quit';

/** The two lists of titles worth a look, as two views of one card: not played, and started but not finished. */
export function LookCard({
  overview,
  days,
  server,
  onDays,
  onShow,
  onServer,
}: {
  overview: Overview;
  days: Period;
  server: string | undefined;
  /** Another period, offered when a server cannot be judged for this one. */
  onDays: (d: Period) => void;
  /** Shows these titles in the list of everything, in the order of the report. */
  onShow: (patch: Partial<Filters>) => void;
  onServer: (id: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<View>('stale');
  const chosen = overview.servers.find((s) => s.instanceId === server);
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <SectionTitle tight>{t('catalog.look.title')}</SectionTitle>
      <Tabs
        variant="pills"
        label={t('catalog.look.label')}
        panel="catalog-look"
        value={view}
        onChange={setView}
        options={[
          ['stale', t('catalog.look.stale')],
          ['quit', t('catalog.look.quit')],
        ]}
      />
      {chosen ? <ServerChip name={chosen.name} onClear={() => onServer(undefined)} /> : null}
      <div role="tabpanel" id="catalog-look" aria-labelledby={tabId('catalog-look', view)}>
        {view === 'stale' ? (
          <StaleView
            overview={overview}
            days={days}
            server={server}
            onDays={onDays}
            onServer={onServer}
            onShow={onShow}
          />
        ) : (
          <UnfinishedView overview={overview} server={server} onShow={onShow} />
        )}
      </div>
    </Card>
  );
}

/**
 * What clearing the sure titles buys, per disk. A number of days is only said for a disk Wardarr knows
 * the titles are on and knows to be filling; everything else says plainly what is not known.
 */
function RunwayNote({ days, server, sure }: { days: Period; server: string | undefined; sure: number }) {
  const { t } = useTranslation();
  const { num } = useFormat();
  const runway = useQuery({
    queryKey: ['catalog', 'runway', days, server ?? 'all'],
    queryFn: () =>
      api<Runway>(`/api/catalog/runway?days=${days}${server ? `&server=${encodeURIComponent(server)}` : ''}`),
    enabled: sure > 0,
    placeholderData: (prev) => prev,
  });
  const r = runway.data;
  if (sure === 0 || !r || r.total.titles === 0) return null;
  const size = (b: { bytes: number; unsized: number }) =>
    `${b.unsized > 0 ? t('catalog.atLeast') + ' ' : ''}${formatBytes(b.bytes)}`;
  const lines = r.disks.slice(0, 3).map((d) => {
    const base = { disk: d.label, size: size(d), formatted: num(d.titles) };
    if (d.days !== null)
      return t(d.unsized > 0 ? 'catalog.stale.runway.daysFloor' : 'catalog.stale.runway.days', {
        ...base,
        count: d.days,
        rate: t('catalog.stale.runway.perDay', { size: formatBytes(d.bytesPerDay ?? 0) }),
      });
    if (d.status === 'full') return t('catalog.stale.runway.full', base);
    if (d.status === 'stable') return t('catalog.stale.runway.stable', base);
    return t('catalog.stale.runway.collecting', base);
  });
  if (r.disks.length > 3) lines.push(t('catalog.stale.runway.more', { count: r.disks.length - 3 }));
  if (r.unknown.titles > 0)
    lines.push(
      r.disks.length
        ? t('catalog.stale.runway.unknown', { size: size(r.unknown) })
        : t('catalog.stale.runway.none', { size: size(r.unknown) }),
    );
  return (
    <div className="flex flex-col gap-1">
      <ul className="flex flex-col gap-1 text-sm text-muted">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {r.disks.some((d) => d.days !== null) ? (
        <p className="text-sm text-muted">{t('catalog.stale.runway.check')}</p>
      ) : null}
      <div>
        <Link
          to="/storage"
          className="rounded-sm text-sm underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        >
          {t('catalog.stale.runway.storage')}
        </Link>
      </div>
    </div>
  );
}

function StaleView({
  overview,
  days,
  server,
  onDays,
  onServer,
  onShow,
}: {
  overview: Overview;
  days: Period;
  server: string | undefined;
  onDays: (d: Period) => void;
  onServer: (id: string | undefined) => void;
  onShow: (patch: Partial<Filters>) => void;
}) {
  const { t, i18n } = useTranslation();
  const { num } = useFormat();
  const list = useList();
  const calm = useCalm();
  const page = useQuery({
    queryKey: ['catalog', 'stale', days, server ?? 'all'],
    queryFn: () =>
      api<StalePage>(
        `/api/catalog/stale?days=${days}&limit=6${server ? `&server=${encodeURIComponent(server)}` : ''}`,
      ),
    placeholderData: (prev) => prev,
  });
  const failed = useLoadError(page);
  // The figures are those of the servers the list speaks for, as the list itself counts them.
  const sure = page.data?.sure ?? { titles: 0, bytes: 0, unsized: 0 };
  const likely = page.data?.likely ?? { titles: 0, bytes: 0, unsized: 0 };
  const notes = page.data?.notes ?? [];
  const inScope = overview.servers.filter((s) => !server || s.instanceId === server);
  const judged = inScope.filter((s) => !notes.some((n) => n.instanceId === s.instanceId));
  const max = page.data?.titles[0]?.sizeBytes ?? 0;
  const none = inScope.length > 0 && judged.length === 0;
  const size = (b: { bytes: number; unsized: number }) =>
    `${b.unsized > 0 ? t('catalog.atLeast') + ' ' : ''}${formatBytes(b.bytes)}`;
  // One server asked for: the page above speaks for all of them, so this list says what it is about.
  const scoped = inScope.length === 1 && !!server;
  const one = scoped ? inScope[0]! : null;
  const why = one ? notes.find((n) => n.instanceId === one.instanceId) : undefined;
  const shorter = STALE_PERIODS.filter(
    (p) => p < days && why?.reason === 'coverage' && (why.observedDays ?? 0) >= p,
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        {!page.data && !failed.error ? (
          <Skeleton className="h-14" />
        ) : none ? (
          one ? (
            <>
              <p className={LEAD}>
                {why?.reason === 'coverage'
                  ? t('catalog.stale.notYetServer', {
                      server: one.name,
                      count: why.observedDays ?? 0,
                      needed: days,
                    })
                  : t('catalog.stale.notYetServerWhy', { server: one.name })}
              </p>
              <div className="flex flex-wrap gap-2">
                {shorter.map((p) => (
                  <Button key={p} variant="secondary" onClick={() => onDays(p)}>
                    {t('catalog.stale.tryDays', { count: p })}
                  </Button>
                ))}
                <Button variant="ghost" onClick={() => onServer(undefined)}>
                  {t('catalog.stale.allServers')}
                </Button>
              </div>
            </>
          ) : (
            <p className={LEAD}>{t('catalog.stale.notYet', { count: days })}</p>
          )
        ) : sure.titles + likely.titles === 0 ? (
          <p className={LEAD}>
            {t('catalog.stale.nothing', { count: days, servers: list(judged.map((s) => s.name)) })}
          </p>
        ) : sure.titles > 0 ? (
          <>
            {/* For all servers the figure above already says this; for one server it is this list's own. */}
            {scoped ? (
              <p className={LEAD}>
                {t('catalog.stale.leadSure', {
                  count: sure.titles,
                  formatted: num(sure.titles),
                  size: size(sure),
                  days,
                })}
              </p>
            ) : null}
            {likely.titles > 0 ? (
              <p className={scoped ? 'text-sm text-muted' : LEAD}>
                {t('catalog.stale.plus', { formatted: num(likely.titles), size: size(likely) })}
              </p>
            ) : null}
          </>
        ) : (
          <>
            {scoped ? (
              <p className={LEAD}>
                {t('catalog.stale.leadNone', {
                  count: likely.titles,
                  formatted: num(likely.titles),
                  size: size(likely),
                  days,
                })}
              </p>
            ) : null}
            <p className="text-sm text-muted">{t('catalog.stale.whyLess')}</p>
          </>
        )}
      </div>
      {notes.length && !none ? (
        <p className="text-sm text-muted">
          {t('catalog.stale.leftOut', { days, list: list(notes.map((n) => n.name)) })}
        </p>
      ) : null}
      <RunwayNote days={days} server={server} sure={sure.titles} />
      <PartialNote overview={overview} />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'catalog.err.stale', failed.error)}
          onRetry={() => void page.refetch()}
          busy={failed.retrying}
        />
      ) : page.data && page.data.titles.length ? (
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-3">
            {page.data.titles.map((x, i) => (
              <li key={x.id}>
                <BarRow
                  stack
                  label={
                    <span>
                      {x.title}
                      {x.year ? <span className="text-muted"> ({x.year})</span> : null}
                      {x.idleSure ? null : (
                        <span className="text-muted"> · {t('catalog.stale.probably')}</span>
                      )}
                    </span>
                  }
                  value={x.sizeBytes ?? 0}
                  max={max}
                  delay={i * 0.05}
                  tone={x.idleSure ? 'accent' : 'neutral'}
                  display={
                    <>
                      {[
                        x.sizeBytes === null
                          ? t('catalog.sizeUnknown')
                          : `${x.sizePartial ? t('catalog.atLeast') + ' ' : ''}${formatBytes(x.sizeBytes)}`,
                        lastPlayed(t, i18n.language, x),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      {x.alsoOn.length ? (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="rounded-sm underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
                            onClick={() => jumpToList(calm, 'catalog-duplicates')}
                          >
                            {t('catalog.stale.alsoOn', { servers: list(x.alsoOn) })}
                            {x.alsoBytes > 0
                              ? ` (${t('catalog.stale.alsoBytes', { size: formatBytes(x.alsoBytes) })})`
                              : ''}
                          </button>
                        </>
                      ) : null}
                    </>
                  }
                />
              </li>
            ))}
          </ul>
          {page.data.total > page.data.titles.length ? (
            <div className="flex justify-end">
              {/* The list keeps the order of this report: biggest first. */}
              <Button variant="ghost" onClick={() => onShow({ played: 'stale', sort: 'size', dir: 'desc' })}>
                {t('catalog.showAll')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ----------------------------------------------------------------- unfinished

function UnfinishedView({
  overview,
  server,
  onShow,
}: {
  overview: Overview;
  server: string | undefined;
  onShow: (patch: Partial<Filters>) => void;
}) {
  const { t } = useTranslation();
  const { num } = useFormat();
  const page = useQuery({
    queryKey: ['catalog', 'unfinished', server ?? 'all'],
    queryFn: () =>
      api<{ total: number; several: number; plays: number; titles: UnfinishedTitle[] }>(
        `/api/catalog/unfinished?limit=6${server ? `&server=${encodeURIComponent(server)}` : ''}`,
      ),
    placeholderData: (prev) => prev,
  });
  const failed = useLoadError(page);
  const plays = overview.servers
    .filter((s) => !server || s.instanceId === server)
    .reduce((n, s) => n + s.plays, 0);
  const u = page.data;
  // One abandoned play is one person's taste, not a verdict: the headline is the titles two or more gave up on.
  const several = u?.several ?? 0;
  const single = (u?.total ?? 0) - several;
  return (
    <div className="flex flex-col gap-4">
      {!u ? (
        <Skeleton className="h-14" />
      ) : u.total > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className={LEAD}>
            {several > 0
              ? t('catalog.quit.head', { count: several, formatted: num(several) })
              : t('catalog.quit.headSingle', { count: single, formatted: num(single) })}
          </p>
          <p className="text-sm text-muted">
            {several > 0 && single > 0
              ? `${t('catalog.quit.rest', { count: single, formatted: num(single) })} `
              : ''}
            {t('catalog.quit.advice')}
          </p>
        </div>
      ) : plays === 0 ? (
        <p className={LEAD}>{t('catalog.quit.noPlays')}</p>
      ) : (
        <p className={LEAD}>{t('catalog.quit.none', { count: plays, formatted: num(plays) })}</p>
      )}
      {failed.error ? (
        <InlineError
          {...loadError(t, 'catalog.err.quit', failed.error)}
          onRetry={() => void page.refetch()}
          busy={failed.retrying}
        />
      ) : u && u.titles.length ? (
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col divide-y divide-border">
            {u.titles.map((x) => (
              <li
                key={x.id}
                className="flex flex-col gap-0.5 py-2 text-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
              >
                <span className="min-w-0 truncate">
                  {x.title}
                  {x.year ? <span className="text-muted"> ({x.year})</span> : null}
                </span>
                <span className="text-xs text-muted tabular-nums">
                  {/* A series is not given a position: it is only said that no episode was finished. */}
                  {x.kind === 'show'
                    ? t('catalog.quit.rowShow', { count: x.quitViewers })
                    : t('catalog.quit.row', { count: x.quitViewers, percent: x.quitAt ?? 0 })}
                </span>
              </li>
            ))}
          </ul>
          {u.total > u.titles.length ? (
            <div className="flex justify-end">
              {/* The list keeps the order of this report: most people first. */}
              <Button
                variant="ghost"
                onClick={() => onShow({ played: 'unfinished', sort: 'quit', dir: 'desc' })}
              >
                {t('catalog.showAll')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : page.isPending ? (
        <Skeleton className="h-24" />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------- space and certainty

/** What a server reports about its titles, in a sentence; a field it never gives is named. */
function fieldsText(t: T, s: ServerOverview): string {
  const f = s.fields;
  if (!f || s.titles === 0) return t('catalog.fields.empty');
  const parts: string[] = [];
  const miss: string[] = [];
  const entries: Array<[keyof NonNullable<ServerOverview['fields']>, string]> = [
    ['size', 'size'],
    ['resolution', 'picture'],
    ['year', 'year'],
    ['ids', 'ids'],
    ['added', 'added'],
  ];
  for (const [key, name] of entries) {
    const share = f[key] / s.titles;
    if (share >= 0.995) parts.push(t(`catalog.fields.${name}`));
    else
      miss.push(
        t('catalog.fields.partial', { field: t(`catalog.fields.${name}`), percent: Math.round(share * 100) }),
      );
  }
  const out = [parts.length ? t('catalog.fields.reports', { list: parts.join(', ') }) : ''];
  if (miss.length) out.push(t('catalog.fields.lacks', { list: miss.join(', ') }));
  if (s.unmatchable > 0) out.push(t('catalog.fields.unmatchable', { count: s.unmatchable }));
  return out.filter(Boolean).join(' ');
}

const CODEC_NAMES: Record<string, string> = {
  h264: 'H.264',
  hevc: 'HEVC',
  av1: 'AV1',
  vp9: 'VP9',
  mpeg2: 'MPEG-2',
  mpeg4: 'MPEG-4',
  vc1: 'VC-1',
};

/**
 * Where the room goes, cut the way one asks: by picture quality, codec, decade, type or genre. A part is a
 * choice (a tile or its legend entry) that narrows the list of everything; a server chosen on the first
 * page narrows this one too.
 */
export function SpaceCard({
  overview,
  filters,
  onServer,
  onPick,
}: {
  overview: Overview;
  filters: Filters;
  onServer: (id: string | undefined) => void;
  /** Lists the titles of a part, in the list of everything. */
  onPick: (patch: Partial<Filters>) => void;
}) {
  const { t } = useTranslation();
  const { num, pct } = useFormat();
  const [by, setBy] = useState<CompositionBy>('resolution');
  const comp = overview.composition[filters.server ?? 'all'] ?? overview.composition.all;
  const chosen = overview.servers.find((s) => s.instanceId === filters.server);
  const hasGenres = !!comp && comp.genre.some((g) => g.key !== 'unknown' && g.bytes > 0);
  const bys = COMPOSITION_BY.filter((b) => b !== 'genre' || hasGenres);
  const cut: CompositionBy = bys.includes(by) ? by : 'resolution';
  const slices = comp?.[cut] ?? [];
  // A decade or a genre that a server did not say is not a part of the picture: it is counted in a note.
  const left = cut === 'decade' || cut === 'genre' ? slices.find((s) => s.key === 'unknown') : undefined;
  const total = (comp?.kind ?? []).reduce((n, s) => n + s.bytes, 0);
  const unsized = (comp?.kind ?? []).reduce((n, s) => n + s.unsized, 0);
  const label = (key: string) =>
    key === 'unknown'
      ? t('catalog.picture.unknown')
      : cut === 'codec'
        ? (CODEC_NAMES[key] ?? key.toUpperCase())
        : cut === 'decade'
          ? t('catalog.space.decade', { year: key })
          : cut === 'kind'
            ? t(`catalog.kind.${key}Plural`)
            : key;
  const items = slices
    .filter((s) => s.bytes > 0 && s.key !== left?.key)
    .map((s) => ({ key: s.key, label: label(s.key), value: s.bytes, count: s.titles }));
  const top = [...items].sort((a, b) => b.value - a.value)[0];
  const short = (value: number) => `${formatBytes(value)} · ${pct(total > 0 ? value / total : 0)}`;
  const pressed =
    cut === 'resolution'
      ? filters.resolution
      : cut === 'codec'
        ? filters.codec
        : cut === 'kind'
          ? filters.kind
          : cut === 'genre'
            ? filters.genre
            : filters.yearFrom !== undefined && filters.yearTo === filters.yearFrom + 9
              ? String(filters.yearFrom)
              : undefined;
  const pick = (key: string) => {
    const off = key === pressed;
    if (cut === 'resolution') onPick({ resolution: off ? undefined : key });
    else if (cut === 'codec') onPick({ codec: off ? undefined : key });
    else if (cut === 'kind') onPick({ kind: off ? undefined : (key as 'movie' | 'show') });
    else if (cut === 'genre') onPick({ genre: off ? undefined : key });
    else
      onPick(
        off ? { yearFrom: undefined, yearTo: undefined } : { yearFrom: Number(key), yearTo: Number(key) + 9 },
      );
  };
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <SectionTitle tight>{t('catalog.space.title')}</SectionTitle>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Choice
          label={t('catalog.space.cut')}
          hideLabel
          value={cut}
          onChange={setBy}
          options={bys.map((b): [CompositionBy, string] => [b, t(`catalog.space.by.${b}`)])}
        />
        {overview.servers.length > 1 ? (
          <div className="min-w-40">
            <Select
              label={t('catalog.browse.server')}
              value={filters.server ?? ''}
              onChange={(v) => onServer(v || undefined)}
              options={[
                ['', t('catalog.browse.all')],
                ...overview.servers.map((s): [string, string] => [s.instanceId, s.name]),
              ]}
            />
          </div>
        ) : null}
      </div>
      {chosen ? <ServerChip name={chosen.name} onClear={() => onServer(undefined)} /> : null}
      {top ? (
        <>
          <p className={LEAD}>
            {t(`catalog.space.head.${cut}`, { name: top.label, share: pct(top.value / total) })}
          </p>
          <Treemap
            items={items}
            label={t(`catalog.space.label.${cut}`)}
            otherLabel={t('catalog.space.other')}
            pressed={pressed}
            height={220}
            short={short}
            legend={(count) => t('catalog.space.titles', { count, formatted: num(count) })}
            describe={(i) =>
              `${i.label}: ${t('catalog.space.tile', {
                size: formatBytes(i.value),
                share: pct(total > 0 ? i.value / total : 0),
                count: i.count,
              })}`
            }
            onSelect={pick}
          />
          <ul className="flex flex-col gap-1 text-xs text-muted">
            <li>{t('catalog.space.hint')}</li>
            {left && left.titles > 0 ? (
              <li>
                {t(cut === 'decade' ? 'catalog.space.noYear' : 'catalog.space.noGenre', {
                  count: left.titles,
                  formatted: num(left.titles),
                })}
              </li>
            ) : null}
            {unsized > 0 ? (
              <li>{t('catalog.space.unsized', { count: unsized, formatted: num(unsized) })}</li>
            ) : null}
          </ul>
        </>
      ) : (
        <EmptyState title={t('catalog.space.empty')} body={t('catalog.space.emptyBody')} />
      )}
    </Card>
  );
}

/** How far the figures can be trusted: what they rest on, and what every server tells Wardarr. */
export function SureCard({ overview }: { overview: Overview }) {
  const { t } = useTranslation();
  return (
    <Card className="flex min-w-0 flex-col !py-2">
      <div className="py-3">
        <Disclosure title={t('catalog.sure.title')}>
          <div className="flex max-w-prose flex-col gap-3 text-sm text-muted">
            <p>{t('catalog.sure.what')}</p>
            <p>{t('catalog.sure.rests', { bar: Math.round(overview.rules.sureMatchRate * 100) })}</p>
            <p>{t('catalog.sure.dup')}</p>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">{t('catalog.sure.fields')}</span>
            <ul className="flex flex-col gap-2 text-sm">
              {overview.servers.map((s) => (
                <li key={s.instanceId} className="flex flex-col gap-0.5">
                  <span className="font-medium">{s.name}</span>
                  <span className="text-muted">{fieldsText(t, s)}</span>
                </li>
              ))}
            </ul>
          </div>
        </Disclosure>
      </div>
    </Card>
  );
}
