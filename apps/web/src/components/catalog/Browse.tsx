// The list of everything the media servers hold: filtered and sorted on the
// server, a page at a time, so a library of tens of thousands stays light.
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import { formatBytes, formatRelative } from '../../lib/format';
import {
  Badge,
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  SectionTitle,
  Select,
  Skeleton,
  TextField,
  useLoadError,
} from '../ui';
import { ServerChip } from './Reports';
import { useFormat, useShowMore, type Filters, type Overview, type Period, type TitleRow } from './model';

const PAGE = 8;
const PLAYED: Array<NonNullable<Filters['played']> | ''> = [
  '',
  'never',
  'recent',
  'stale',
  'unfinished',
  'duplicate',
];
const SORTS: Array<NonNullable<Filters['sort']>> = ['title', 'size', 'added', 'played', 'year'];

function query(filters: Filters, days: number, offset: number): string {
  const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset), days: String(days) });
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, String(v));
  return p.toString();
}

export function BrowseCard({
  overview,
  filters,
  days,
  onChange,
}: {
  overview: Overview;
  filters: Filters;
  days: Period;
  onChange: (patch: Partial<Filters>) => void;
}) {
  const { t, i18n } = useTranslation();
  const { num } = useFormat();
  // The search waits for a pause in typing; a change from outside (clearing the filters) comes back in.
  const [text, setText] = useState(filters.q ?? '');
  const [seen, setSeen] = useState(filters.q);
  if (seen !== filters.q) {
    setSeen(filters.q);
    if ((filters.q ?? '') !== text.trim()) setText(filters.q ?? '');
  }
  useEffect(() => {
    if (text === (filters.q ?? '')) return;
    const id = setTimeout(() => onChange({ q: text.trim() || undefined }), 300);
    return () => clearTimeout(id);
  }, [text, filters.q, onChange]);

  const pages = useInfiniteQuery({
    queryKey: ['catalog', 'titles', filters, days],
    queryFn: ({ pageParam }) =>
      api<{ total: number; titles: TitleRow[] }>(`/api/catalog/titles?${query(filters, days, pageParam)}`),
    initialPageParam: 0,
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.titles.length, 0);
      return last.titles.length > 0 && loaded < last.total ? loaded : undefined;
    },
    placeholderData: (prev) => prev,
  });
  const failed = useLoadError(pages);
  const rows = pages.data?.pages.flatMap((p) => p.titles) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  const active = Object.entries(filters).some(([k, v]) => v && k !== 'sort' && k !== 'dir');
  const sort = filters.sort ?? 'title';
  const dir = filters.dir ?? 'asc';
  const all = t('catalog.browse.all');
  const [listRef, loadMore] = useShowMore(rows.length, () => pages.fetchNextPage());
  // A filter the address holds but no control shows (a picture quality the servers no longer have,
  // a library when there is only one) still narrows the list: it gets a line of its own to remove.
  const hidden: Array<{ key: keyof Filters; name: string; value: string }> = [];
  if (
    filters.resolution &&
    filters.resolution !== 'unknown' &&
    !overview.facets.resolutions.includes(filters.resolution)
  )
    hidden.push({ key: 'resolution', name: t('catalog.browse.picture'), value: filters.resolution });
  if (
    filters.library &&
    (overview.facets.libraries.length <= 1 || !overview.facets.libraries.includes(filters.library))
  )
    hidden.push({ key: 'library', name: t('catalog.browse.library'), value: filters.library });

  // The filters one chooses, apart from the search: they open the panel when they come from elsewhere (a link, a report).
  const chosenServer = overview.servers.find((s) => s.instanceId === filters.server);
  const chosen = [filters.server, filters.kind, filters.library, filters.resolution, filters.played].filter(
    Boolean,
  ).length;
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <SectionTitle id="catalog-list" tight>
        {t('catalog.browse.title')}
      </SectionTitle>
      <div className="max-w-sm">
        <TextField
          label={t('catalog.browse.search')}
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
        />
      </div>
      {chosenServer ? (
        <ServerChip name={chosenServer.name} onClear={() => onChange({ server: undefined })} />
      ) : null}
      <Disclosure
        key={String(chosen > 0)}
        defaultOpen={chosen > 0}
        title={
          chosen > 0 ? t('catalog.browse.filtersActive', { count: chosen }) : t('catalog.browse.filters')
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {overview.servers.length > 1 ? (
            <Select
              label={t('catalog.browse.server')}
              value={filters.server ?? ''}
              onChange={(v) => onChange({ server: v || undefined })}
              options={[['', all], ...overview.servers.map((s): [string, string] => [s.instanceId, s.name])]}
            />
          ) : null}
          <Select
            label={t('catalog.browse.kind')}
            value={filters.kind ?? ''}
            onChange={(v) => onChange({ kind: (v || undefined) as Filters['kind'] })}
            options={[
              ['', all],
              ['movie', t('catalog.kind.movie')],
              ['show', t('catalog.kind.show')],
            ]}
          />
          <Select
            label={t('catalog.browse.picture')}
            value={filters.resolution ?? ''}
            onChange={(v) => onChange({ resolution: v || undefined })}
            options={[
              ['', all],
              ...overview.facets.resolutions.map((r): [string, string] => [r, r]),
              ['unknown', t('catalog.picture.unknown')],
            ]}
          />
          {overview.facets.libraries.length > 1 ? (
            <Select
              label={t('catalog.browse.library')}
              value={filters.library ?? ''}
              onChange={(v) => onChange({ library: v || undefined })}
              options={[['', all], ...overview.facets.libraries.map((l): [string, string] => [l, l])]}
            />
          ) : null}
          <Select
            label={t('catalog.browse.played')}
            value={filters.played ?? ''}
            onChange={(v) => onChange({ played: (v || undefined) as Filters['played'] })}
            options={PLAYED.map((p): [string, string] => [
              p,
              p ? t(`catalog.played.${p}`, { count: days }) : all,
            ])}
          />
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Select
                label={t('catalog.browse.sort')}
                value={sort}
                onChange={(v) => onChange({ sort: v as Filters['sort'] })}
                options={SORTS.map((s): [string, string] => [s, t(`catalog.sort.${s}`)])}
              />
            </div>
            <Button
              variant="secondary"
              aria-label={t(dir === 'asc' ? 'catalog.browse.ascending' : 'catalog.browse.descending')}
              onClick={() => onChange({ dir: dir === 'asc' ? 'desc' : 'asc' })}
              className="min-h-10 w-10 px-0 pointer-coarse:min-h-11 pointer-coarse:w-11"
            >
              <svg
                viewBox="0 0 24 24"
                className="size-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden
              >
                <path d={dir === 'asc' ? 'M12 19V5M6 11l6-6 6 6' : 'M12 5v14M6 13l6 6 6-6'} />
              </svg>
            </Button>
          </div>
        </div>
      </Disclosure>

      {hidden.length ? (
        <ul className="flex flex-wrap gap-2" aria-label={t('catalog.browse.active')}>
          {hidden.map((h) => (
            <li key={h.key}>
              <Button
                variant="secondary"
                aria-label={t('catalog.browse.removeFilter', { name: h.name, value: h.value })}
                onClick={() => onChange({ [h.key]: undefined })}
                className="min-h-8 gap-1.5 px-2.5 text-sm pointer-coarse:min-h-11"
              >
                {t('catalog.browse.activeFilter', { name: h.name, value: h.value })}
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
            </li>
          ))}
        </ul>
      ) : null}

      {failed.error ? (
        <InlineError
          {...loadError(t, 'catalog.err.list', failed.error)}
          onRetry={() => void pages.refetch()}
          busy={failed.retrying}
        />
      ) : pages.isPending || pages.isPlaceholderData ? (
        // A new filter or sort: the old rows would be the wrong answer, so they give way to a placeholder.
        <div className="flex flex-col gap-2" aria-busy role="status" aria-label={t('catalog.browse.loading')}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14 rounded-lg" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          title={active ? t('catalog.browse.noMatch') : t('catalog.browse.noTitles')}
          body={active ? t('catalog.browse.noMatchBody') : t('catalog.browse.noTitlesBody')}
          action={
            active ? (
              <Button
                onClick={() =>
                  onChange({
                    q: undefined,
                    server: undefined,
                    kind: undefined,
                    library: undefined,
                    resolution: undefined,
                    played: undefined,
                  })
                }
              >
                {t('catalog.browse.clear')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          <ul ref={listRef} className="-mx-5 divide-y divide-border border-y border-border">
            {rows.map((r) => (
              <li
                key={r.id}
                tabIndex={-1}
                className="grid gap-x-4 gap-y-1 px-5 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset sm:grid-cols-[minmax(0,1fr)_auto]"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="truncate font-medium">
                    {r.title}
                    {r.year ? <span className="font-normal text-muted"> ({r.year})</span> : null}
                  </span>
                  <span className="text-xs text-muted">
                    {[
                      r.kind === 'show'
                        ? `${t('catalog.browse.seasons', { count: r.seasons ?? 0 })}, ${t('catalog.browse.episodes', { count: r.episodes ?? 0 })}`
                        : t('catalog.kind.movie'),
                      r.serverName,
                      r.library,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    {r.resolution ? <Badge tone="neutral">{r.resolution}</Badge> : null}
                    {r.videoCodec ? <Badge tone="neutral">{r.videoCodec}</Badge> : null}
                    {r.groupKey ? <Badge tone="neutral">{t('catalog.browse.heldTwice')}</Badge> : null}
                    {r.arrScore !== null ? (
                      <Badge tone="neutral">{t('catalog.browse.score', { percent: r.arrScore })}</Badge>
                    ) : null}
                  </span>
                  {r.ambiguous ? (
                    <span className="text-xs text-muted">{t('catalog.browse.ambiguous')}</span>
                  ) : null}
                </div>
                <div className="flex flex-col gap-1 sm:items-end sm:text-right">
                  <span className="tabular-nums">
                    {r.sizeBytes === null ? (
                      <span className="text-muted">{t('catalog.sizeUnknown')}</span>
                    ) : (
                      `${r.sizePartial ? t('catalog.atLeast') + ' ' : ''}${formatBytes(r.sizeBytes)}`
                    )}
                  </span>
                  {/* Only a play is worth a line: "no play seen" on every row says nothing. */}
                  {r.lastPlayedAt || r.playedElsewhere ? (
                    <span className="text-xs text-muted">
                      {r.lastPlayedAt
                        ? t('catalog.stale.lastPlayed', {
                            when: formatRelative(r.lastPlayedAt, i18n.language),
                          })
                        : t('catalog.stale.playedOn', {
                            server: r.playedElsewhere!.server,
                            when: formatRelative(r.playedElsewhere!.at, i18n.language),
                          })}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
            <span aria-live="polite">
              {t('catalog.shown', { shown: num(rows.length), total: num(total) })}
            </span>
            {pages.hasNextPage ? (
              <Button variant="ghost" busy={pages.isFetchingNextPage} onClick={loadMore}>
                {t('catalog.more')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  );
}
