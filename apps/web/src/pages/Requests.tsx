// Requests: everyone sees their own; admins see all of them, approve,
// decline, edit and retry. Which Seerr user each person requests as is set
// with the users in Settings.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionMenu } from '../components/ActionMenu';
import { PageHeader } from '../components/dash';
import { ConfirmDialog, Dialog } from '../components/Dialog';
import { Poster } from '../components/Poster';
import { useToast } from '../components/Toast';
import {
  Button,
  buttonClass,
  Card,
  EmptyState,
  InlineError,
  MenuSelect,
  Skeleton,
  StatusChip,
  Toggle,
  ROW_TARGET,
  spring,
  StableLabel,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { type MediaRequest, type RequestOptions } from '../lib/media';
import { useSession } from '../lib/session';

type Filter = 'all' | 'pending' | 'approved' | 'processing' | 'available' | 'failed' | 'declined';
/** The states a request is in, one at a time; together they add up to All. */
const FILTERS: Filter[] = ['all', 'pending', 'processing', 'available', 'failed', 'declined'];
type Shown = 'pending' | 'approved' | 'processing' | 'available' | 'failed' | 'declined';
/** The tones of Discover's chips for the same states (AVAILABILITY_TONE). */
const SHOWN_TONE: Record<Shown, Tone> = {
  pending: 'warning',
  approved: 'info',
  processing: 'info',
  available: 'neutral',
  failed: 'critical',
  declined: 'neutral',
};
const PAGE = 20;

interface RequestPage {
  instanceId: string;
  linked?: boolean;
  total: number;
  results: MediaRequest[];
}

/** The one state a row shows, in the same words as the filter above it. */
function shownState(r: MediaRequest): Shown {
  if (r.status === 'pending' || r.status === 'failed' || r.status === 'declined') return r.status;
  if (r.status === 'completed' || r.mediaStatus === 'available') return 'available';
  // Approved and not in the library yet: on its way, the same word as its filter.
  return 'processing';
}

export function RequestsPage() {
  const { t } = useTranslation();
  const { me } = useSession();
  const isAdmin = me.role === 'admin';
  const search = useSearch({ from: '/requests' });
  const navigate = useNavigate({ from: '/requests' });
  const mine = !isAdmin || search.view === 'mine';
  const filter: Filter = search.status ?? (isAdmin && !mine ? 'pending' : 'all');

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.requests.title')}
        intro={t(isAdmin ? 'ui.requests.introAdmin' : 'ui.requests.intro')}
        actions={
          isAdmin ? (
            <Link
              to="/settings"
              search={{ section: 'users' }}
              hash="seerr-users"
              title={t('ui.requests.linksHint')}
              className="inline-flex min-h-9 items-center gap-1 text-sm font-medium text-accent underline-offset-4 hover:underline pointer-coarse:min-h-11"
            >
              {t('ui.requests.linksLink')}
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
            </Link>
          ) : null
        }
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <StatusFilter
          mine={mine}
          value={filter}
          onChange={(v) => void navigate({ search: (s) => ({ ...s, status: v }), replace: true })}
        />
        {isAdmin ? (
          <div className="shrink-0">
            <Toggle
              label={t('ui.requests.onlyMine')}
              checked={mine}
              onChange={(v) =>
                void navigate({ search: (s) => ({ ...s, view: v ? 'mine' : undefined }), replace: true })
              }
            />
          </div>
        ) : null}
      </div>
      <RequestList
        mine={mine}
        filter={filter}
        // An admin who sees only their own requests can widen the list from an empty one.
        onEveryone={
          isAdmin && mine
            ? () => void navigate({ search: (s) => ({ ...s, view: undefined }), replace: true })
            : undefined
        }
      />
    </div>
  );
}

function useRequestCount(mine: boolean, status: Filter) {
  return useQuery({
    queryKey: ['request-count', mine ? 'mine' : 'all', status],
    queryFn: () => api<RequestPage>(`/api/requests${mine ? '/mine' : ''}?status=${status}&take=20&skip=0`),
    select: (p) => p.total,
    staleTime: 30_000,
  });
}

/** One row of exclusive states with their counts; picking one filters the list. */
function StatusFilter({
  mine,
  value,
  onChange,
}: {
  mine: boolean;
  value: Filter;
  onChange: (f: Filter) => void;
}) {
  const { t } = useTranslation();
  const pick = (dir: number | 'first' | 'last') => {
    const i = FILTERS.indexOf(value === 'approved' ? 'processing' : value);
    const next =
      dir === 'first'
        ? FILTERS[0]!
        : dir === 'last'
          ? FILTERS[FILTERS.length - 1]!
          : FILTERS[(i + dir + FILTERS.length) % FILTERS.length]!;
    onChange(next);
    requestAnimationFrame(() => document.getElementById(`request-filter-${next}`)?.focus());
  };
  // On a phone the states wrap onto a second line: nothing is cut at the edge.
  return (
    <div className="min-w-0">
      <div
        role="radiogroup"
        aria-label={t('ui.requests.filter')}
        className="inline-flex flex-wrap gap-1 rounded-xl bg-surface-2 p-1"
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') pick(1);
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') pick(-1);
          else if (e.key === 'Home') pick('first');
          else if (e.key === 'End') pick('last');
          else return;
          e.preventDefault();
        }}
      >
        {FILTERS.map((f) => (
          <FilterOption
            key={f}
            mine={mine}
            status={f}
            active={value === f || (f === 'processing' && value === 'approved')}
            onPick={onChange}
          />
        ))}
      </div>
    </div>
  );
}

function FilterOption({
  mine,
  status,
  active,
  onPick,
}: {
  mine: boolean;
  status: Filter;
  active: boolean;
  onPick: (f: Filter) => void;
}) {
  const { t } = useTranslation();
  const count = useRequestCount(mine, status);
  const ref = useRef<HTMLButtonElement>(null);
  // On a phone the row scrolls sideways: the picked state is always in view.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  return (
    <button
      ref={ref}
      id={`request-filter-${status}`}
      type="button"
      role="radio"
      aria-checked={active}
      tabIndex={active ? 0 : -1}
      onClick={() => onPick(status)}
      className={`relative flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-h-11 ${
        active ? 'font-medium text-text' : 'text-muted hover:text-text'
      }`}
    >
      {active ? (
        <motion.span
          layoutId="request-filter"
          className="absolute inset-0 rounded-lg bg-surface shadow-sm"
          transition={spring}
          aria-hidden
        />
      ) : null}
      <span className="relative">{t(`ui.requests.filters.${status}`)}</span>
      <span className="relative text-muted tabular-nums">{count.data ?? '–'}</span>
    </button>
  );
}

function RequestList({
  mine,
  filter,
  onEveryone,
}: {
  mine: boolean;
  filter: Filter;
  onEveryone?: () => void;
}) {
  const { t } = useTranslation();
  const pages = useInfiniteQuery({
    queryKey: ['requests', mine ? 'mine' : 'all', filter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<RequestPage>(`/api/requests${mine ? '/mine' : ''}?status=${filter}&take=${PAGE}&skip=${pageParam}`),
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.results.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const items = (pages.data?.pages ?? []).flatMap((p) => p.results);
  const first = pages.data?.pages[0];
  // A retry that fails again keeps the box, busy while it runs.
  const failed = useLoadError(pages);

  if (failed.error && !pages.data)
    return (
      <InlineError
        {...loadError(t, 'ui.requests.err.load', failed.error)}
        busy={failed.retrying}
        onRetry={() => void pages.refetch()}
      />
    );
  if (pages.isPending) {
    return (
      <Card className="!p-0" as="div">
        <div aria-busy>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="m-3 h-16" />
          ))}
        </div>
      </Card>
    );
  }
  if (mine && first?.linked === false) {
    return (
      <Card>
        <EmptyState title={t('ui.errors.notLinked')} body={t('ui.errors.notLinkedNext')} />
      </Card>
    );
  }
  if (items.length === 0) {
    // One title per filter, so the empty list says what it was filtered for.
    return (
      <Card>
        {/* And one sentence per filter that says what would show up under it. */}
        <EmptyState
          title={t(`ui.requests.emptyFor.${filter}`)}
          body={
            filter === 'all' && mine
              ? t('ui.requests.emptyMineBody')
              : t(`ui.requests.emptyBodyFor.${filter}`)
          }
          action={
            onEveryone ? (
              <Button onClick={onEveryone}>{t('ui.requests.showEveryone')}</Button>
            ) : filter === 'all' && mine ? (
              <Link to="/discover" replace className={buttonClass('secondary')}>
                {t('ui.requests.openDiscover')}
              </Link>
            ) : undefined
          }
        />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Card className="!p-0">
        <motion.ul layout className="divide-y divide-border">
          <AnimatePresence initial={false}>
            {items.map((r) => (
              <RequestRow
                key={r.id}
                request={r}
                instanceId={first!.instanceId}
                admin={!mine}
                showState={filter === 'all'}
              />
            ))}
          </AnimatePresence>
        </motion.ul>
      </Card>
      {pages.hasNextPage ? (
        <div className="flex justify-center">
          <Button busy={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
            {t('ui.discover.more')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RequestRow({
  request: r,
  instanceId,
  admin,
  showState,
}: {
  request: MediaRequest;
  instanceId: string;
  admin: boolean;
  showState: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [declining, setDeclining] = useState(false);
  const title = r.title ?? t('ui.requests.unknownTitle', { id: r.tmdbId });
  const act = useMutation({
    mutationFn: (action: 'approve' | 'decline' | 'retry') =>
      api(`/api/requests/${encodeURIComponent(instanceId)}/${r.id}/${action}`, { method: 'POST' }),
    onMutate: () => {
      toast(null);
      // The row may leave the list: remember its neighbour to take the focus.
      const li = document.querySelector(`[data-request-id="${r.id}"]`);
      const near = (li?.nextElementSibling ?? li?.previousElementSibling) as HTMLElement | null;
      return { near: near?.dataset.requestId ?? null };
    },
    onSuccess: async (_, action, ctx) => {
      setDeclining(false);
      // The list and every count change together, so they never disagree.
      await Promise.all([
        client.invalidateQueries({ queryKey: ['requests'] }),
        client.invalidateQueries({ queryKey: ['request-count'] }),
      ]);
      toast({
        text: t(`ui.requests.done.${action}`, {
          title,
          // Which app Seerr hands it to, known from the kind of title.
          app: r.mediaType === 'movie' ? 'Radarr' : 'Sonarr',
        }),
      });
      requestAnimationFrame(() => {
        const self = document.querySelector<HTMLElement>(`[data-request-id="${r.id}"] button`);
        const near = ctx?.near
          ? document.querySelector<HTMLElement>(`[data-request-id="${ctx.near}"] button`)
          : null;
        const filter = document.querySelector<HTMLElement>('[role=radiogroup] [aria-checked=true]');
        (self ?? near ?? filter)?.focus();
      });
    },
  });
  const state = shownState(r);
  const editable = r.status === 'pending' || r.status === 'approved' || r.status === 'failed';
  const menu = [
    ...(editable ? [{ label: t('ui.requests.edit'), onSelect: () => setEditing(true) }] : []),
    ...(r.status === 'pending'
      ? [{ label: t('ui.requests.decline'), danger: true, onSelect: () => setDeclining(true) }]
      : []),
  ];
  return (
    <motion.li
      layout
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, height: 0 }}
      transition={spring}
      data-request-id={r.id}
      className="flex flex-col gap-2 px-4 py-3 sm:px-5"
    >
      {/* On a wide screen the actions sit at the title row's right; on a phone they go on a
          line of their own under the title, so they never cover it or its state. */}
      <div className="relative flex flex-wrap items-center gap-x-3 gap-y-2 sm:flex-nowrap sm:gap-4">
        <Poster path={r.posterPath} title={title} size="w185" className="w-10 shrink-0 sm:w-11" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {/* The row stands for the title: it opens the title in Discover. */}
            <Link
              to="/discover"
              search={{ title: `${r.mediaType}:${r.tmdbId}` }}
              // Discover is the other tab of this place: the switch replaces, like the tab row.
              replace
              className={`rounded underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${ROW_TARGET}`}
            >
              {title}
            </Link>
            {r.is4k ? <span className="ml-1.5 text-sm font-normal text-muted">· 4K</span> : null}
          </p>
          <p className="truncate text-xs text-muted">
            {[
              t(r.mediaType === 'movie' ? 'ui.discover.movie' : 'ui.discover.series'),
              r.mediaType === 'tv' && r.seasons.length
                ? t('ui.requests.seasons', { count: r.seasons.length, list: r.seasons.join(', ') })
                : null,
              admin ? t('ui.requests.by', { name: r.requestedBy.name }) : null,
              formatRelative(r.createdAt, i18n.language),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {/* Under the title, so it lines up on every row; a filtered list already says the state. */}
          {showState ? (
            <span className="mt-1 inline-flex">
              <StatusChip tone={SHOWN_TONE[state]}>{t(`ui.requests.state.${state}`)}</StatusChip>
            </span>
          ) : null}
        </div>
        {/* The same slots on every row: the main action (if any), then "…" with the rest. */}
        <div
          className={`relative z-[1] shrink-0 items-center gap-2 pl-[3.25rem] sm:ml-auto sm:flex sm:w-auto sm:justify-end sm:pl-0 ${
            admin && (r.status === 'pending' || r.status === 'failed' || menu.length)
              ? 'flex w-full'
              : 'hidden'
          }`}
        >
          {admin && r.status === 'pending' ? (
            <Button
              variant="primary"
              busy={act.isPending && act.variables === 'approve'}
              onClick={() => act.mutate('approve')}
            >
              <StableLabel
                shown={
                  act.isPending && act.variables === 'approve'
                    ? t('ui.requests.approving')
                    : t('ui.requests.approve')
                }
                labels={[t('ui.requests.approve'), t('ui.requests.approving')]}
              />
            </Button>
          ) : null}
          {/* The row's one main action has the same weight on every row. */}
          {admin && r.status === 'failed' ? (
            <Button
              variant="primary"
              busy={act.isPending && act.variables === 'retry'}
              onClick={() => act.mutate('retry')}
            >
              <StableLabel
                shown={
                  act.isPending && act.variables === 'retry'
                    ? t('ui.common.retrying')
                    : t('ui.requests.retry')
                }
                labels={[t('ui.requests.retry'), t('ui.common.retrying')]}
              />
            </Button>
          ) : null}
          {admin ? (
            menu.length ? (
              <ActionMenu label={t('ui.requests.more', { title })} actions={menu} />
            ) : (
              // Nothing more to do: the slot stays, so the main actions line up on every row.
              <span className="size-9 shrink-0 pointer-coarse:size-11" aria-hidden />
            )
          ) : null}
        </div>
      </div>
      {act.isError && act.variables !== 'decline' ? (
        <InlineError
          {...loadError(t, `ui.requests.err.${act.variables ?? 'approve'}`, act.error)}
          onRetry={() => act.variables && act.mutate(act.variables)}
        />
      ) : null}
      {admin ? (
        <>
          <EditDialog request={r} instanceId={instanceId} open={editing} onOpenChange={setEditing} />
          <ConfirmDialog
            open={declining}
            onOpenChange={(o) => {
              setDeclining(o);
              if (!o) act.reset();
            }}
            title={t('ui.requests.declineTitle', { title })}
            body={t('ui.requests.declineBody', { name: r.requestedBy.name })}
            confirmLabel={t('ui.requests.decline')}
            danger
            busy={act.isPending && act.variables === 'decline'}
            error={
              act.isError && act.variables === 'decline'
                ? loadError(t, 'ui.requests.err.decline', act.error)
                : null
            }
            onConfirm={() => act.mutate('decline')}
          />
        </>
      ) : null}
    </motion.li>
  );
}

function EditDialog({
  request: r,
  instanceId,
  open,
  onOpenChange,
}: {
  request: MediaRequest;
  instanceId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [is4k, setIs4k] = useState(r.is4k);
  const [serverId, setServerId] = useState<number | null>(r.serverId);
  const [profileId, setProfileId] = useState<number | null>(r.profileId);
  const [rootFolder, setRootFolder] = useState<string | null>(r.rootFolder);
  // Save waits for a change: saving what is already there does nothing.
  const [changed, setChanged] = useState(false);
  const options = useQuery({
    queryKey: ['discover-options'],
    queryFn: () => api<RequestOptions>('/api/discover/options'),
    enabled: open,
    staleTime: 60_000,
  });
  const type = r.mediaType === 'movie' ? 'radarr' : 'sonarr';
  const servers = (options.data?.servers ?? []).filter((s) => s.type === type && s.is4k === is4k);
  const server = servers.find((s) => s.id === serverId) ?? servers.find((s) => s.isDefault) ?? servers[0];
  const save = useMutation({
    mutationFn: () =>
      api(`/api/requests/${encodeURIComponent(instanceId)}/${r.id}`, {
        method: 'PUT',
        body: {
          is4k,
          ...(server ? { serverId: server.id } : {}),
          ...(profileId !== null ? { profileId } : {}),
          ...(rootFolder ? { rootFolder } : {}),
          ...(r.mediaType === 'tv' ? { seasons: r.seasons } : {}),
        },
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['requests'] });
      onOpenChange(false);
      toast({ text: t('ui.requests.done.edit', { title: r.title ?? '' }) });
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('ui.requests.editTitle', { title: r.title ?? '' })}
    >
      <div className="flex flex-col gap-4">
        {options.isError ? (
          <InlineError
            {...loadError(t, 'ui.requests.err.options', options.error)}
            onRetry={() => void options.refetch()}
          />
        ) : null}
        <Toggle
          label={t('ui.discover.uhd')}
          help={t('ui.requests.uhdHelp')}
          checked={is4k}
          onChange={(v) => {
            setChanged(true);
            setIs4k(v);
            setServerId(null);
            setProfileId(null);
            setRootFolder(null);
          }}
        />
        {options.isPending ? <Skeleton className="h-10 w-full" /> : null}
        {servers.length > 1 ? (
          <MenuSelect
            label={t('ui.discover.server')}
            value={String(server?.id ?? '')}
            onChange={(v) => {
              setChanged(true);
              setServerId(Number(v));
              setProfileId(null);
              setRootFolder(null);
            }}
            options={servers.map((s) => ({ value: String(s.id), label: s.name }))}
          />
        ) : server ? (
          // One app to send it to: said, not offered as a choice.
          <p className="text-sm">
            <span className="font-medium">{t('ui.discover.server')}</span>{' '}
            <span className="text-muted">{server.name}</span>
          </p>
        ) : options.data ? (
          <InlineError message={t('ui.discover.noServer')} />
        ) : null}
        {server?.profiles ? (
          <MenuSelect
            label={t('ui.requests.profileIn', { app: server.name })}
            value={String(profileId ?? server.defaultProfileId ?? '')}
            onChange={(v) => {
              setChanged(true);
              setProfileId(Number(v));
            }}
            options={server.profiles.map((p) => ({ value: String(p.id), label: p.name }))}
          />
        ) : null}
        {server?.rootFolders && server.rootFolders.length > 1 ? (
          <MenuSelect
            label={t('ui.requests.folderIn', { app: server.name })}
            value={rootFolder ?? server.defaultRootFolder ?? ''}
            onChange={(v) => {
              setChanged(true);
              setRootFolder(v);
            }}
            options={server.rootFolders.map((f) => ({ value: f, label: f }))}
          />
        ) : null}
        {save.isError ? (
          <InlineError {...loadError(t, 'ui.requests.err.save', save.error)} onRetry={() => save.mutate()} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('ui.common.cancel')}
          </Button>
          <Button
            variant="primary"
            busy={save.isPending}
            disabled={!server || !changed}
            onClick={() => save.mutate()}
          >
            {t('ui.common.save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
