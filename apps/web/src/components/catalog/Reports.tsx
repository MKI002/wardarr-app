// The reports of the catalog. Each opens with the sentence a decision rests on and says
// how far it can be trusted; the evidence sits one step down (a list, a disclosure), and
// none of it can delete anything.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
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
  Skeleton,
  Tabs,
  tabId,
  useLoadError,
} from '../ui';
import {
  jumpToList,
  STALE_PERIODS,
  useFormat,
  useList,
  useShowMore,
  type DuplicateGroup,
  type Overview,
  type Period,
  type Played,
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

/** "Showing: Jellyfin", with a way to show every server again: the lists below it are narrowed to one server. */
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
 * accent for the verdict itself (no colour says "good" or "bad").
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

export function DuplicatesCard({ overview }: { overview: Overview }) {
  const { t, i18n } = useTranslation();
  const { num } = useFormat();
  const list = useList();
  const d = overview.duplicates;
  const pages = useInfiniteQuery({
    queryKey: ['catalog', 'duplicates'],
    queryFn: ({ pageParam }) =>
      api<{ total: number; groups: DuplicateGroup[] }>(
        `/api/catalog/duplicates?limit=${DUP_PAGE}&offset=${pageParam}`,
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
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle id="catalog-duplicates" tight>
        {t('catalog.dup.title')}
      </SectionTitle>
      {!d ? (
        <Skeleton className="h-14" />
      ) : total === 0 ? (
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
          {freed > 0 ? <p className="text-sm text-muted">{t('catalog.dup.overlap')}</p> : null}
          <PartialNote overview={overview} />
        </>
      )}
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
                          <Badge tone="neutral">{t(`catalog.dup.role.${c.role}`)}</Badge>
                        </span>
                      </li>
                    ))}
                    <li className="px-3 py-2 text-xs text-muted">
                      {t(`catalog.dup.basis.${g.basis}`)}
                      {g.copies.some((c) => c.role === 'elsewhere')
                        ? ` ${t('catalog.dup.elsewhereNote')}`
                        : ''}
                    </li>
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
  onDays: (d: Period) => void;
  onShow: (played: Played) => void;
  onServer: (id: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<View>('stale');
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
      <div role="tabpanel" id="catalog-look" aria-labelledby={tabId('catalog-look', view)}>
        {view === 'stale' ? (
          <StaleView
            overview={overview}
            days={days}
            server={server}
            onDays={onDays}
            onShow={onShow}
            onServer={onServer}
          />
        ) : (
          <UnfinishedView overview={overview} onShow={onShow} />
        )}
      </div>
    </Card>
  );
}

function StaleView({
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
  onDays: (d: Period) => void;
  onShow: (played: Played) => void;
  onServer: (id: string | undefined) => void;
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
  const b = overview.stale[String(days)];
  // The headline is the sure part; the less sure part is named apart and never added to it.
  const sure = b?.sure.titles ?? 0;
  const likely = b?.likely.titles ?? 0;
  const notes = page.data?.notes ?? [];
  const judged = overview.servers.filter(
    (s) => (!server || s.instanceId === server) && !notes.some((n) => n.instanceId === s.instanceId),
  );
  const inScope = overview.servers.filter((s) => !server || s.instanceId === server);
  // How long Wardarr watched the servers the list speaks for: said once here, not on every row.
  const watched = judged.length ? Math.min(...judged.map((s) => s.observedDays ?? days)) : days;
  const chosen = overview.servers.find((s) => s.instanceId === server);
  const max = page.data?.titles[0]?.sizeBytes ?? 0;
  const none = inScope.length > 0 && judged.length === 0;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5 sm:flex-1">
          {!b || (!page.data && !failed.error) ? (
            <Skeleton className="h-14" />
          ) : none ? (
            <p className={LEAD}>{t('catalog.stale.notYet', { count: days })}</p>
          ) : sure + likely === 0 ? (
            <p className={LEAD}>
              {t('catalog.stale.nothing', { count: days, servers: list(judged.map((s) => s.name)) })}
            </p>
          ) : (
            <>
              <p className={LEAD}>{t('catalog.stale.lead', { count: watched })}</p>
              {likely > 0 ? (
                <p className="text-sm text-muted">
                  {t('catalog.stale.plus', {
                    formatted: num(likely),
                    size: `${b.likely.unsized > 0 ? t('catalog.atLeast') + ' ' : ''}${formatBytes(b.likely.bytes)}`,
                  })}
                </p>
              ) : null}
              {(b.sure.also ?? 0) > 0 ? (
                <p className="text-sm text-muted">
                  {t('catalog.stale.also', { size: formatBytes(b.sure.also) })}
                </p>
              ) : null}
            </>
          )}
        </div>
        <Choice
          label={t('catalog.stale.period')}
          hideLabel
          value={String(days) as `${Period}`}
          onChange={(v) => onDays(Number(v) as Period)}
          options={STALE_PERIODS.map((d) => [
            String(d) as `${Period}`,
            t('catalog.stale.days', { count: d }),
          ])}
        />
      </div>
      {chosen ? <ServerChip name={chosen.name} onClear={() => onServer(undefined)} /> : null}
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
              <Button
                variant="ghost"
                onClick={() => {
                  onShow('stale');
                  jumpToList(calm);
                }}
              >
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

function UnfinishedView({ overview, onShow }: { overview: Overview; onShow: (p: Played) => void }) {
  const { t } = useTranslation();
  const { num } = useFormat();
  const calm = useCalm();
  const u = overview.unfinished;
  const plays = overview.servers.reduce((n, s) => n + s.plays, 0);
  const page = useQuery({
    queryKey: ['catalog', 'unfinished'],
    queryFn: () => api<{ total: number; titles: UnfinishedTitle[] }>('/api/catalog/unfinished?limit=6'),
    placeholderData: (prev) => prev,
  });
  const failed = useLoadError(page);
  // One abandoned play is one person's taste, not a verdict: the headline is the titles two or more gave up on.
  const several = u?.severalViewers ?? 0;
  const single = (u?.titles ?? 0) - several;
  return (
    <div className="flex flex-col gap-4">
      {!u ? (
        <Skeleton className="h-14" />
      ) : u.titles > 0 ? (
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
      ) : page.data && page.data.titles.length ? (
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col divide-y divide-border">
            {page.data.titles.map((x) => (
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
          {page.data.total > page.data.titles.length ? (
            <div className="flex justify-end">
              <Button
                variant="ghost"
                onClick={() => {
                  onShow('unfinished');
                  jumpToList(calm);
                }}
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

/**
 * Two things most visits do not need, kept one step down: where the room goes by picture quality,
 * and how far the figures above can be trusted (what they rest on, and what every server tells Wardarr).
 */
export function InsightCard({
  overview,
  resolution,
  onResolution,
}: {
  overview: Overview;
  /** The picture quality the list below is filtered by, if any. */
  resolution: string | undefined;
  onResolution: (r: string) => void;
}) {
  const { t } = useTranslation();
  const { num, pct } = useFormat();
  const calm = useCalm();
  const total = overview.byResolution.reduce((n, r) => n + r.bytes, 0);
  const unsized = overview.byResolution.reduce((n, r) => n + r.unsized, 0);
  const name = (key: string) => (key === 'unknown' ? t('catalog.picture.unknown') : key);
  const items = overview.byResolution
    .filter((r) => r.bytes > 0)
    .map((r) => ({ key: r.key, label: name(r.key), value: r.bytes, count: r.titles }));
  const top = [...items].sort((a, b) => b.value - a.value)[0];
  const short = (value: number) => `${formatBytes(value)} · ${pct(total > 0 ? value / total : 0)}`;
  return (
    <Card className="flex min-w-0 flex-col divide-y divide-border !py-2">
      <div className="py-3">
        <Disclosure title={t('catalog.space.title')}>
          {top ? (
            <>
              <p className="text-sm">
                {t('catalog.space.head', { name: top.label, share: pct(top.value / total) })}
              </p>
              <Treemap
                items={items}
                label={t('catalog.space.label')}
                otherLabel={t('catalog.space.other')}
                pressed={resolution}
                height={200}
                short={short}
                legend={(count) => t('catalog.space.titles', { count, formatted: num(count) })}
                describe={(i) =>
                  `${i.label}: ${t('catalog.space.tile', {
                    size: formatBytes(i.value),
                    share: pct(total > 0 ? i.value / total : 0),
                    count: i.count,
                  })}`
                }
                onSelect={(key) => {
                  onResolution(key);
                  jumpToList(calm);
                }}
              />
              <p className="text-xs text-muted">
                {t('catalog.space.hint')}
                {unsized > 0
                  ? ` ${t('catalog.space.unsized', { count: unsized, formatted: num(unsized) })}`
                  : ''}
              </p>
            </>
          ) : (
            <EmptyState title={t('catalog.space.empty')} body={t('catalog.space.emptyBody')} />
          )}
        </Disclosure>
      </div>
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
