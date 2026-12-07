// The three reports of the catalog and the picture of where the room goes. Each
// opens with what could be freed or fixed and how sure Wardarr is, then shows
// the evidence; none of them can delete anything.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import { formatBytes, formatRelative } from '../../lib/format';
import { BarRow, SegmentBar, Treemap, useCalm, type Segment } from '../charts';
import {
  Badge,
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  Skeleton,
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
  type StalePage,
  type UnfinishedTitle,
} from './model';

/** A report's name, the decision it leads to, and the numbers behind it. */
function Head({ title, id, children }: { title: string; id?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h2
        id={id}
        tabIndex={id ? -1 : undefined}
        className="scroll-mt-24 text-base font-semibold outline-none"
      >
        {title}
      </h2>
      {children}
    </div>
  );
}

/** The sentence a report is about, big enough to be read first. */
const LEAD = 'text-lg leading-snug font-medium text-balance';

function Notes({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((text) => (
        <li key={text} className="flex items-start gap-2 text-sm text-muted">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-info" aria-hidden />
          {text}
        </li>
      ))}
    </ul>
  );
}

/** "About 18 days more room on /data at today's pace", only where a disk is known to fill. */
export function useRunway(overview: Overview, bytes: number): string | null {
  const { t } = useTranslation();
  const r = overview.runway;
  if (!r || bytes <= 0) return null;
  const days = Math.round(bytes / r.bytesPerDay);
  return days >= 1 ? t('catalog.runway', { count: days, disk: r.label }) : null;
}

// ---------------------------------------------------------------- duplicates

const DUP_PAGE = 6;

export function DuplicatesCard({ overview }: { overview: Overview }) {
  const { t } = useTranslation();
  const { num } = useFormat();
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
  return (
    <Card className="flex min-w-0 flex-col gap-5">
      <Head title={t('catalog.dup.title')} id="catalog-duplicates">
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
            <p className="text-sm text-muted">
              {t('catalog.dup.rests')}
              {toCheck > 0 ? ` ${t('catalog.dup.plus', { size: formatBytes(toCheck) })}` : ''}
            </p>
          </>
        )}
      </Head>
      {overview.servers.some((s) => s.unmatchable > 0) ? (
        <Notes
          items={[
            t('catalog.dup.unmatchable', {
              count: overview.servers.reduce((n, s) => n + s.unmatchable, 0),
              formatted: num(overview.servers.reduce((n, s) => n + s.unmatchable, 0)),
            }),
          ]}
        />
      ) : null}
      {failed.error ? (
        <InlineError
          {...loadError(t, 'catalog.err.dup', failed.error)}
          onRetry={() => void pages.refetch()}
          busy={failed.retrying}
        />
      ) : pages.isPending ? (
        <Skeleton className="h-32" />
      ) : groups.length ? (
        <div className="flex flex-col gap-3">
          {elsewhere > 0 ? (
            <p className="text-sm text-muted">
              {t('catalog.dup.elsewhere', { size: formatBytes(elsewhere) })}
            </p>
          ) : null}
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
                  <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
                    {g.copies.map((c) => (
                      <li
                        key={c.id}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2"
                      >
                        <span className="min-w-0">
                          <span className="font-medium">{c.serverName}</span>
                          <span className="text-muted">
                            {' · '}
                            {[c.library, c.resolution, c.videoCodec].filter(Boolean).join(' · ') ||
                              t('catalog.unknown')}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="tabular-nums">
                            {c.sizeBytes === null ? '–' : formatBytes(c.sizeBytes)}
                          </span>
                          <Badge tone={c.role === 'elsewhere' ? 'info' : 'neutral'}>
                            {t(`catalog.dup.role.${c.role}`)}
                          </Badge>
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
        </div>
      ) : null}
    </Card>
  );
}

// --------------------------------------------------------------------- stale

/** What a stale title's row says about its last play: here, on another server, or not at all. */
function lastPlayed(
  t: ReturnType<typeof useTranslation>['t'],
  lang: string,
  title: { lastPlayedAt: string | null; playedElsewhere: { at: string; server: string } | null },
  observedDays: number | null,
): string {
  if (title.lastPlayedAt)
    return t('catalog.stale.lastPlayed', { when: formatRelative(title.lastPlayedAt, lang) });
  if (title.playedElsewhere)
    return t('catalog.stale.playedOn', {
      server: title.playedElsewhere.server,
      when: formatRelative(title.playedElsewhere.at, lang),
    });
  return observedDays === null
    ? t('catalog.stale.noPlay')
    : t('catalog.stale.noPlayIn', { count: observedDays });
}

export function StaleCard({
  overview,
  days,
  server,
  onDays,
  onShow,
}: {
  overview: Overview;
  days: Period;
  server: string | undefined;
  onDays: (d: Period) => void;
  onShow: (played: Played) => void;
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
  // The headline is the certain part; the likely part is named apart and never added to it.
  const sure = b?.sure.bytes ?? 0;
  const likely = b?.likely.bytes ?? 0;
  const sureUnsized = (b?.sure.unsized ?? 0) > 0;
  const notes = page.data?.notes ?? [];
  const judged = overview.servers.filter(
    (s) => (!server || s.instanceId === server) && !notes.some((n) => n.instanceId === s.instanceId),
  );
  const inScope = overview.servers.filter((s) => !server || s.instanceId === server);
  const observed = new Map(overview.servers.map((s) => [s.instanceId, s.observedDays]));
  const segments: Segment[] = b
    ? [
        {
          key: 'recent',
          label: t('catalog.stale.seg.recent', { count: days }),
          value: b.recent.bytes,
          tone: 'ok',
        },
        { key: 'tooNew', label: t('catalog.stale.seg.tooNew'), value: b.tooNew.bytes, tone: 'info' },
        { key: 'sure', label: t('catalog.stale.seg.sure'), value: b.sure.bytes, tone: 'accent' },
        {
          key: 'likely',
          label: t('catalog.stale.seg.likely'),
          value: b.likely.bytes,
          tone: 'accent',
          shade: 0.5,
        },
        { key: 'unknown', label: t('catalog.stale.seg.unknown'), value: b.unknown.bytes, tone: 'neutral' },
      ]
    : [];
  const pick = (key: string) => {
    onShow(key === 'recent' ? 'recent' : key === 'sure' || key === 'likely' ? 'stale' : 'never');
    jumpToList(calm);
  };
  const noteText = (n: StalePage['notes'][number]) =>
    n.reason === 'coverage'
      ? n.observedDays === null
        ? t('catalog.stale.note.coverageNone', { name: n.name, count: days })
        : t('catalog.stale.note.coverage', { name: n.name, observed: n.observedDays, count: days })
      : n.reason === 'noPlays'
        ? t('catalog.stale.note.noPlays', { name: n.name })
        : t('catalog.stale.note.unmatched', { name: n.name, rate: Math.round((n.matchRate ?? 0) * 100) });
  // What "certain" rests on, per server: how long Wardarr watched and how much of what was played it could match.
  const basis = judged
    .filter((s) => s.matchRate !== null && s.observedDays !== null)
    .map((s) =>
      t('catalog.stale.basisServer', {
        name: s.name,
        days: s.observedDays,
        rate: Math.round((s.matchRate ?? 0) * 100),
      }),
    );
  const max = page.data?.titles[0]?.sizeBytes ?? 0;
  const none = inScope.length > 0 && judged.length === 0;
  return (
    <Card className="flex min-w-0 flex-col gap-5">
      <Head title={t('catalog.stale.title')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="w-full min-w-0 text-sm text-muted sm:w-auto sm:flex-1">{t('catalog.stale.intro')}</p>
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
        {!b || (!page.data && !failed.error) ? (
          <Skeleton className="h-14" />
        ) : none ? (
          <p className={LEAD}>{t('catalog.stale.notYet', { count: days })}</p>
        ) : b.sure.titles + b.likely.titles === 0 ? (
          <p className={LEAD}>
            {t('catalog.stale.nothing', { count: days, servers: list(judged.map((s) => s.name)) })}
          </p>
        ) : (
          <>
            <p className={LEAD}>
              {b.sure.titles > 0
                ? t(sureUnsized ? 'catalog.stale.headAtLeast' : 'catalog.stale.head', {
                    size: formatBytes(sure),
                    count: days,
                    titles: num(b.sure.titles),
                  })
                : t('catalog.stale.headNone', { count: days })}
            </p>
            <p className="text-sm text-muted">
              {basis.length
                ? t('catalog.stale.rests', {
                    list: list(basis),
                    bar: Math.round(overview.rules.sureMatchRate * 100),
                  })
                : ''}
              {b.likely.titles > 0
                ? ` ${t('catalog.stale.plus', { size: formatBytes(likely), titles: num(b.likely.titles) })}`
                : ''}
            </p>
          </>
        )}
      </Head>
      <Notes items={notes.map(noteText)} />
      {segments.some((s) => s.value > 0) ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-muted">{t('catalog.stale.where', { count: days })}</span>
          <SegmentBar
            segments={segments}
            label={t('catalog.stale.whereLabel', { count: days })}
            tall
            format={(n) => formatBytes(n)}
            onSelect={pick}
          />
        </div>
      ) : null}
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
                      {`${x.sizeBytes === null ? t('catalog.sizeUnknown') : formatBytes(x.sizeBytes)} · ${lastPlayed(t, i18n.language, x, observed.get(x.instanceId) ?? null)}`}
                      {x.alsoOn.length ? (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="rounded-sm underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
                            onClick={() => jumpToList(calm, 'catalog-duplicates')}
                          >
                            {t('catalog.stale.alsoOn', { servers: list(x.alsoOn) })}
                          </button>
                        </>
                      ) : null}
                    </>
                  }
                />
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
            <span>
              {t('catalog.stale.biggest', { shown: page.data.titles.length, total: num(page.data.total) })}
            </span>
            <Button
              variant="ghost"
              onClick={() => {
                onShow('stale');
                jumpToList(calm);
              }}
            >
              {t('catalog.showAll', { count: page.data.total, formatted: num(page.data.total) })}
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

// ----------------------------------------------------------------- unfinished

export function UnfinishedCard({ overview, onShow }: { overview: Overview; onShow: (p: Played) => void }) {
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
    <Card className="flex min-w-0 flex-col gap-5">
      <Head title={t('catalog.quit.title')}>
        {!u ? (
          <Skeleton className="h-14" />
        ) : u.titles > 0 ? (
          <>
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
          </>
        ) : plays === 0 ? (
          <p className={LEAD}>{t('catalog.quit.noPlays')}</p>
        ) : (
          <p className={LEAD}>{t('catalog.quit.none', { count: plays, formatted: num(plays) })}</p>
        )}
      </Head>
      {failed.error ? (
        <InlineError
          {...loadError(t, 'catalog.err.quit', failed.error)}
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
                    </span>
                  }
                  value={x.quitAt ?? 0}
                  max={100}
                  delay={i * 0.05}
                  tone={x.quitViewers >= 2 ? 'accent' : 'neutral'}
                  display={t('catalog.quit.row', { count: x.quitViewers, percent: x.quitAt ?? 0 })}
                />
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
            <span>{t('catalog.quit.scale')}</span>
            {page.data.total > page.data.titles.length ? (
              <Button
                variant="ghost"
                onClick={() => {
                  onShow('unfinished');
                  jumpToList(calm);
                }}
              >
                {t('catalog.showAll', { count: page.data.total, formatted: num(page.data.total) })}
              </Button>
            ) : null}
          </div>
        </div>
      ) : page.isPending ? (
        <Skeleton className="h-24" />
      ) : null}
    </Card>
  );
}

// --------------------------------------------------------------------- space

export function SpaceCard({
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
    .map((r) => {
      const share = pct(total > 0 ? r.bytes / total : 0);
      return {
        key: r.key,
        label: name(r.key),
        value: r.bytes,
        // Inside the tile only the size and share; the legend and the tile's name say all of it.
        short: `${formatBytes(r.bytes)} · ${share}`,
        detail: t('catalog.space.tile', {
          size: formatBytes(r.bytes),
          share,
          count: r.titles,
          formatted: num(r.titles),
        }),
      };
    });
  const top = [...items].sort((a, b) => b.value - a.value)[0];
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <Head title={t('catalog.space.title')}>
        {top ? (
          <p className={LEAD}>
            {t('catalog.space.head', {
              name: top.label,
              share: pct(top.value / total),
              size: formatBytes(top.value),
            })}
          </p>
        ) : (
          <EmptyState title={t('catalog.space.empty')} body={t('catalog.space.emptyBody')} />
        )}
      </Head>
      {top ? (
        <>
          <Treemap
            items={items}
            label={t('catalog.space.label')}
            otherLabel={t('catalog.space.other')}
            pressed={resolution}
            height={220}
            onSelect={(key) => {
              onResolution(key);
              jumpToList(calm);
            }}
          />
          <p className="text-xs text-muted">
            {t('catalog.space.hint')}
            {unsized > 0 ? ` ${t('catalog.space.unsized', { count: unsized, formatted: num(unsized) })}` : ''}
          </p>
        </>
      ) : null}
    </Card>
  );
}
