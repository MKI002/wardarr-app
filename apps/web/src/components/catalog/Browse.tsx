// The list of everything the media servers hold: filtered and sorted on the
// server, a page at a time, so a library of tens of thousands stays light. As a
// list, or as posters (loaded one by one, through Wardarr, as the page scrolls).
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import { formatBytes, formatRelative } from '../../lib/format';
import { catalogPosterUrl } from '../../lib/media';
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
  TextField,
  useLoadError,
} from '../ui';
import { ServerChip } from './Reports';
import {
  useFormat,
  useShowMore,
  type Added,
  type Filters,
  type Layout,
  type Overview,
  type Period,
  type TitleRow,
} from './model';

/** A list shows a few rows at a time; posters are taller, a dozen fill a few rows of the grid. Never more than a page. */
const PAGE: Record<Layout, number> = { list: 8, poster: 12 };
const PLAYED: Array<NonNullable<Filters['played']> | ''> = [
  '',
  'never',
  'recent',
  'stale',
  'unfinished',
  'duplicate',
];
const SORTS: Array<NonNullable<Filters['sort']>> = ['title', 'size', 'added', 'played', 'year', 'quit'];
const ADDED: Added[] = ['30', '90', '365', 'older'];
const SIZES = [1, 5, 10, 25, 50, 100];
const GB = 1024 ** 3;

function query(filters: Filters, days: number, offset: number, limit: number): string {
  const p = new URLSearchParams({ limit: String(limit), offset: String(offset), days: String(days) });
  for (const [k, v] of Object.entries(filters)) {
    if (!v) continue;
    if (k === 'minGb') p.set('minBytes', String(Number(v) * GB));
    else p.set(k, String(v));
  }
  return p.toString();
}

/** A year typed by hand: it is passed on once it is four digits (or empty), after a pause in typing. */
function YearField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number | undefined;
  onCommit: (year: number | undefined) => void;
}) {
  const [text, setText] = useState(value ? String(value) : '');
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if ((value ? String(value) : '') !== text) setText(value ? String(value) : '');
  }
  useEffect(() => {
    const year = Number(text);
    const next = text === '' ? undefined : /^\d{4}$/.test(text) && year >= 1800 && year <= 2200 ? year : null;
    if (next === null || next === value) return;
    const id = setTimeout(() => onCommit(next), 350);
    return () => clearTimeout(id);
  }, [text, value, onCommit]);
  return (
    <TextField
      label={label}
      inputMode="numeric"
      autoComplete="off"
      maxLength={4}
      value={text}
      onChange={(e) => setText(e.target.value.replace(/\D/g, ''))}
    />
  );
}

export function BrowseCard({
  overview,
  filters,
  days,
  layout,
  onChange,
  onLayout,
}: {
  overview: Overview;
  filters: Filters;
  days: Period;
  layout: Layout;
  onChange: (patch: Partial<Filters>) => void;
  onLayout: (layout: Layout) => void;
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

  const limit = PAGE[layout];
  const pages = useInfiniteQuery({
    queryKey: ['catalog', 'titles', filters, days, limit],
    queryFn: ({ pageParam }) =>
      api<{ total: number; titles: TitleRow[] }>(
        `/api/catalog/titles?${query(filters, days, pageParam, limit)}`,
      ),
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
  // Only a search is set: the answer says what was searched for.
  const onlySearch =
    !!filters.q && !Object.entries(filters).some(([k, v]) => v && k !== 'sort' && k !== 'dir' && k !== 'q');
  const sort = filters.sort ?? 'title';
  const dir = filters.dir ?? 'asc';
  const all = t('catalog.browse.all');
  // A size from the address that is not one of the steps still shows, and can be changed.
  const sizes = filters.minGb && !SIZES.includes(filters.minGb) ? [filters.minGb, ...SIZES] : SIZES;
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
  if (filters.codec && filters.codec !== 'unknown' && !overview.facets.codecs.includes(filters.codec))
    hidden.push({ key: 'codec', name: t('catalog.browse.codec'), value: filters.codec });
  if (filters.genre && filters.genre !== 'unknown' && !overview.facets.genres.includes(filters.genre))
    hidden.push({ key: 'genre', name: t('catalog.browse.genre'), value: filters.genre });
  if (
    filters.library &&
    (overview.facets.libraries.length <= 1 || !overview.facets.libraries.includes(filters.library))
  )
    hidden.push({ key: 'library', name: t('catalog.browse.library'), value: filters.library });

  // The filters one chooses, apart from the search: they open the panel when they come from elsewhere (a link, a report).
  const chosenServer = overview.servers.find((s) => s.instanceId === filters.server);
  const chosen = [
    filters.server,
    filters.kind,
    filters.library,
    filters.resolution,
    filters.codec,
    filters.genre,
    filters.added,
    filters.yearFrom,
    filters.yearTo,
    filters.minGb,
    filters.played,
  ].filter(Boolean).length;
  // Every filter at once; the search text stays, it is not a filter.
  const clearFilters: Partial<Filters> = {
    server: undefined,
    kind: undefined,
    library: undefined,
    resolution: undefined,
    codec: undefined,
    genre: undefined,
    added: undefined,
    yearFrom: undefined,
    yearTo: undefined,
    minGb: undefined,
    played: undefined,
  };
  // Open on arrival when a link or a report set a filter; after that it stays as the person left it.
  const [openAtStart] = useState(chosen > 0);
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <SectionTitle id="catalog-list" tight>
        {t('catalog.browse.title')}
      </SectionTitle>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="w-full max-w-sm min-w-0 flex-1">
          <TextField
            label={t('catalog.browse.search')}
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoComplete="off"
          />
        </div>
        <Choice
          label={t('catalog.browse.layout')}
          value={layout}
          onChange={onLayout}
          options={[
            ['list', t('catalog.browse.asList')],
            ['poster', t('catalog.browse.asPosters')],
          ]}
        />
      </div>
      {chosenServer ? (
        <ServerChip name={chosenServer.name} onClear={() => onChange({ server: undefined })} />
      ) : null}
      <div className="relative">
        <Disclosure
          defaultOpen={openAtStart}
          title={
            chosen > 0 ? t('catalog.browse.filtersActive', { count: chosen }) : t('catalog.browse.filters')
          }
        >
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            {overview.servers.length > 1 ? (
              <Select
                label={t('catalog.browse.server')}
                value={filters.server ?? ''}
                onChange={(v) => onChange({ server: v || undefined })}
                options={[
                  ['', all],
                  ...overview.servers.map((s): [string, string] => [s.instanceId, s.name]),
                ]}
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
            <Select
              label={t('catalog.browse.codec')}
              value={filters.codec ?? ''}
              onChange={(v) => onChange({ codec: v || undefined })}
              options={[
                ['', all],
                ...overview.facets.codecs.map((c): [string, string] => [c, c.toUpperCase()]),
                ['unknown', t('catalog.picture.unknown')],
              ]}
            />
            {overview.facets.genres.length > 0 ? (
              <Select
                label={t('catalog.browse.genre')}
                value={filters.genre ?? ''}
                onChange={(v) => onChange({ genre: v || undefined })}
                options={[
                  ['', all],
                  ...overview.facets.genres.map((g): [string, string] => [g, g]),
                  ['unknown', t('catalog.picture.unknown')],
                ]}
              />
            ) : null}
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
            <Select
              label={t('catalog.browse.added')}
              value={filters.added ?? ''}
              onChange={(v) => onChange({ added: (v || undefined) as Added | undefined })}
              options={[['', all], ...ADDED.map((a): [string, string] => [a, t(`catalog.added.${a}`)])]}
            />
            <div className="grid grid-cols-2 gap-3">
              <YearField
                label={t('catalog.browse.yearFrom')}
                value={filters.yearFrom}
                onCommit={(yearFrom) => onChange({ yearFrom })}
              />
              <YearField
                label={t('catalog.browse.yearTo')}
                value={filters.yearTo}
                onCommit={(yearTo) => onChange({ yearTo })}
              />
            </div>
            <Select
              label={t('catalog.browse.minSize')}
              value={filters.minGb ? String(filters.minGb) : ''}
              onChange={(v) => onChange({ minGb: v ? Number(v) : undefined })}
              options={[
                ['', all],
                ...sizes.map((g): [string, string] => [
                  String(g),
                  t('catalog.browse.sizeAtLeast', { gb: g }),
                ]),
              ]}
            />
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  label={t('catalog.browse.sort')}
                  value={sort}
                  onChange={(v) => onChange({ sort: v as Filters['sort'] })}
                  options={SORTS.filter((s) => s !== 'quit' || sort === 'quit').map((s): [string, string] => [
                    s,
                    t(`catalog.sort.${s}`),
                  ])}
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
        {chosen > 0 ? (
          <div className="absolute top-0 right-0">
            <Button
              variant="ghost"
              onClick={() => onChange(clearFilters)}
              className="min-h-8 px-2 text-sm pointer-coarse:min-h-11"
            >
              {t('catalog.browse.clearAll')}
            </Button>
          </div>
        ) : null}
      </div>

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
          title={
            onlySearch
              ? t('catalog.browse.noName', { q: filters.q })
              : active
                ? t('catalog.browse.noMatch')
                : t('catalog.browse.noTitles')
          }
          body={
            onlySearch
              ? t('catalog.browse.noNameBody')
              : active
                ? t('catalog.browse.noMatchBody')
                : t('catalog.browse.noTitlesBody')
          }
          action={
            active ? (
              <Button onClick={() => onChange({ ...clearFilters, q: undefined })}>
                {t('catalog.browse.clear')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {layout === 'poster' ? (
            <ul
              ref={listRef}
              aria-label={t('catalog.browse.title')}
              className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6"
            >
              {rows.map((r) => (
                <PosterTile key={r.id} row={r} many={overview.servers.length > 1} />
              ))}
            </ul>
          ) : (
            <ul ref={listRef} className="-mx-5 divide-y divide-border border-y border-border">
              {rows.map((r) => (
                <li
                  key={r.id}
                  tabIndex={-1}
                  className="grid gap-x-4 gap-y-1 px-5 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset sm:grid-cols-[minmax(0,1fr)_auto]"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="truncate font-medium" title={r.title}>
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
                        r.genres.slice(0, 3).join(', '),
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
          )}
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

/**
 * One title as a poster. The image comes from Wardarr, which asks the title's own media server, so no poster
 * host learns who is looking; it loads as it scrolls into view. Without a poster (or when it fails), a tile with
 * the title takes its place. The tile is a plain item: nothing on it is a control.
 */
function PosterTile({ row: r, many }: { row: TitleRow; many: boolean }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const src = catalogPosterUrl(r.id, r.title);
  const missing = !src || failed;
  const meta = [
    r.sizeBytes === null
      ? t('catalog.sizeUnknown')
      : `${r.sizePartial ? t('catalog.atLeast') + ' ' : ''}${formatBytes(r.sizeBytes)}`,
    r.resolution,
    many ? r.serverName : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
    >
      <div className="relative aspect-[2/3] overflow-hidden rounded-lg bg-surface-2 ring-1 ring-border ring-inset">
        {missing ? (
          <div className="flex size-full flex-col items-center justify-center gap-1 p-3 text-center">
            <span className="line-clamp-4 text-sm font-medium text-balance">{r.title}</span>
            {r.year ? <span className="text-xs text-muted">{r.year}</span> : null}
          </div>
        ) : (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            className="size-full object-cover"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-col">
        {missing ? null : (
          <span className="truncate text-sm font-medium" title={r.title}>
            {r.title}
            {r.year ? <span className="font-normal text-muted"> ({r.year})</span> : null}
          </span>
        )}
        <span className="text-xs text-muted">{meta}</span>
        {r.groupKey ? <span className="text-xs text-muted">{t('catalog.browse.heldTwice')}</span> : null}
      </div>
    </li>
  );
}
