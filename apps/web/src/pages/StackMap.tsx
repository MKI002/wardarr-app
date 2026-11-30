// Stack map: a picture of the whole stack, drawn from what the services
// report about each other. Click a node to drill in; the list view shows the
// same connections as text.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWidth } from '../components/charts';
import { PageHeader } from '../components/dash';
import { computeLayout, nodesPerRow } from '../components/map/layout';
import { DiskIcon, NodeDetails } from '../components/map/NodeDetails';
import { StackMapCanvas, TONE_VAR, edgeText, nodeSubline } from '../components/map/StackMapCanvas';
import type { MapTone, StackMap } from '../components/map/types';
import { ServiceLogo } from '../components/ServiceLogo';
import { Button, Card, Choice, EmptyState, InlineError, Skeleton } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';

/** Below this width the map runs top to bottom. */
const VERTICAL_BELOW = 680;
/** Nodes are laid out so they fit at this scale; waypoints may shrink it a little more. */
const MIN_SCALE = 0.85;
const FLOOR_SCALE = 0.7;
const MAX_SCALE = 1.2;
/** The details panel's width from 768 px; the map moves out from under it. */
const PANEL = 480;

function Legend({ disks }: { disks: boolean }) {
  const { t } = useTranslation();
  const tones: MapTone[] = ['ok', 'warning', 'critical', 'off'];
  const line = (dash: string | undefined, label: string) => (
    <span className="inline-flex items-center gap-1.5">
      <svg width="26" height="8" aria-hidden>
        <path
          d="M2 4h22"
          stroke="var(--muted)"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray={dash}
        />
      </svg>
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
      {tones.map((tone) => (
        <span key={tone} className="inline-flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden>
            <circle
              cx="6"
              cy="6"
              r="4.5"
              fill="none"
              stroke={TONE_VAR[tone]}
              strokeWidth="2"
              strokeDasharray={tone === 'off' ? '2 2' : undefined}
            />
          </svg>
          {t(`ui.map.status.${tone}`)}
        </span>
      ))}
      {/* A line in amber carries indexers that are down. */}
      <span className="inline-flex items-center gap-1.5">
        <svg width="26" height="8" aria-hidden>
          <path d="M2 4h22" stroke={TONE_VAR.warning} strokeWidth="1.75" strokeLinecap="round" />
        </svg>
        {t('ui.map.legend.warning')}
      </span>
      {line(undefined, t('ui.map.legend.reported'))}
      {line('1 5', t('ui.map.legend.inferred'))}
      {line('5 5', t('ui.map.legend.off'))}
      <span className="inline-flex items-center gap-1.5">
        <svg width="26" height="8" aria-hidden>
          <path d="M2 4h22" stroke="var(--accent)" strokeWidth="1.75" strokeLinecap="round" />
          <circle cx="13" cy="4" r="2.6" fill="var(--accent)" />
        </svg>
        {t('ui.map.legend.active')}
      </span>
      {disks ? (
        <span className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" aria-hidden>
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--surface-2)" strokeWidth="2.5" />
            <path d="M7 1.5 A5.5 5.5 0 0 1 12.5 7" fill="none" stroke="var(--accent)" strokeWidth="2.5" />
          </svg>
          {t('ui.map.legend.fill')}
        </span>
      ) : null}
    </div>
  );
}

/** The key in full on wide screens; on a phone it folds away so the map starts high. */
function Key({ disks }: { disks: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="hidden sm:block">
        <Legend disks={disks} />
      </div>
      <details className="group w-full sm:hidden">
        <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 text-sm text-muted [&::-webkit-details-marker]:hidden">
          {t('ui.map.legend.key')}
          <svg
            viewBox="0 0 24 24"
            className="size-4 transition-transform group-open:rotate-180"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>
        <div className="pt-1 pb-2">
          <Legend disks={disks} />
        </div>
      </details>
    </>
  );
}

function StatusText({ tone }: { tone: MapTone }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <svg width="10" height="10" aria-hidden className="shrink-0">
        <circle cx="5" cy="5" r="4" fill={TONE_VAR[tone]} />
      </svg>
      {t(`ui.map.status.${tone}`)}
    </span>
  );
}

const peerClass =
  'inline-flex min-h-8 items-center gap-2 rounded-md text-left font-medium hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';

/**
 * The map as text: one row per service with its own state, what it reports,
 * and the services it is connected to. A connection only shows its state
 * when it is not fine, so the list says the same as the Overview.
 */
function ServiceList({ map, onSelect }: { map: StackMap; onSelect: (id: string) => void }) {
  const { t } = useTranslation();
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const name = (id: string) => byId.get(id)?.name || t('ui.map.storage.name');
  const edges = map.edges.filter((e) => !e.redundant);
  const nodes = [...map.nodes].sort((a, b) => a.layer - b.layer || name(a.id).localeCompare(name(b.id)));
  return (
    <Card className="p-0">
      <ul className="divide-y divide-border" aria-label={t('ui.map.listCaption')}>
        {nodes.map((n) => {
          const links = edges.filter((e) => e.from === n.id || e.to === n.id);
          const subline = nodeSubline(t, n);
          return (
            <li key={n.id} className="flex flex-col gap-1.5 px-4 py-3 text-sm sm:px-5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button type="button" data-node={n.id} className={peerClass} onClick={() => onSelect(n.id)}>
                  {n.adapter ? (
                    <ServiceLogo adapter={n.adapter} name={name(n.id)} size={20} />
                  ) : (
                    <DiskIcon size={20} />
                  )}
                  {name(n.id)}
                </button>
                <span className="ml-auto text-xs">
                  <StatusText tone={n.status} />
                </span>
              </div>
              {/* The state is said on the right; the line only adds what it does. */}
              {subline && subline !== t(`ui.map.status.${n.status}`) ? (
                <p className="text-xs text-muted">{subline}</p>
              ) : null}
              {links.length ? (
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                  {links.map((e) => {
                    const other = e.from === n.id ? e.to : e.from;
                    return (
                      <li key={e.id} className="inline-flex flex-wrap items-center gap-x-1.5">
                        <span aria-hidden>{e.from === n.id ? '→' : '←'}</span>
                        <button
                          type="button"
                          onClick={() => onSelect(other)}
                          className="min-h-8 rounded font-medium text-text hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                        >
                          {name(other)}
                        </button>
                        {/* Down indexers are said once per app, not again under Prowlarr. */}
                        <span>{edgeText(t, e, { failing: n.adapter !== 'prowlarr' })}</span>
                        {/* Down indexers are in the text; other states are said here. */}
                        {e.status !== 'ok' && !e.failing ? <StatusText tone={e.status} /> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-xs text-muted">{t('ui.map.noLinks')}</p>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function StackMapPage() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['topology'],
    queryFn: () => api<StackMap>('/api/topology'),
    refetchInterval: 60_000,
  });
  const toast = useToast();
  const reload = useMutation({
    mutationFn: () => api<StackMap>('/api/topology?refresh=1'),
    onSuccess: (fresh) => {
      client.setQueryData(['topology'], fresh);
      toast({ text: t('ui.map.reloaded') });
    },
    onError: (err) =>
      toast({ text: `${t('ui.map.reloadFailed')} ${errorText(t, err).message}`, tone: 'critical' }),
  });
  // The view and the open service live in the address: Back closes the
  // details, a reload keeps them.
  const search = useSearch({ from: '/map' });
  const navigate = useNavigate({ from: '/map' });
  // A phone starts with the list: the picture is too small to read there.
  const narrow = typeof matchMedia !== 'undefined' && matchMedia('(max-width: 639px)').matches;
  const fallback = narrow ? 'list' : 'map';
  const view = search.view ?? fallback;
  const setView = (v: 'map' | 'list') =>
    void navigate({ search: (prev) => ({ ...prev, view: v === fallback ? undefined : v }), replace: true });
  const selected = search.node ?? null;
  const pushed = useRef(false);
  // Closed some other way (Back): the next close must not go back again.
  // Closed with Back: the focus goes to the service it showed, not the page.
  const shownBefore = useRef<string | null>(null);
  useEffect(() => {
    if (!selected) pushed.current = false;
    const was = shownBefore.current;
    shownBefore.current = selected;
    if (selected || !was) return;
    const id = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      document.querySelector<HTMLElement>(`[data-node="${CSS.escape(was)}"]`)?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [selected]);
  const setSelected = (id: string | null) => {
    if (id && selected) {
      // A hop inside the panel replaces the step, so one Escape or Back closes it;
      // the focus goes to the new panel's title instead of the page.
      void navigate({ search: (prev) => ({ ...prev, node: id }), replace: true });
      requestAnimationFrame(() =>
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-drawer-title]')?.focus()),
      );
    } else if (id) {
      pushed.current = true;
      void navigate({ search: (prev) => ({ ...prev, node: id }) });
    } else if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      void navigate({ search: (prev) => ({ ...prev, node: undefined }), replace: true });
    }
  };
  const [ref, width] = useWidth<HTMLDivElement>();
  const map = query.data;
  // With the details open beside it, the map keeps its layout but gains room
  // on the right and scrolls, so the service you picked is never under the panel.
  const wide = typeof matchMedia !== 'undefined' && matchMedia('(min-width: 768px)').matches;
  const panelOpen = !!selected && wide && view === 'map';
  const scroller = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!panelOpen || !el) {
      setCovered(0);
      return;
    }
    const box = el.getBoundingClientRect();
    setCovered(Math.max(0, box.right - (window.innerWidth - PANEL)));
  }, [panelOpen, width]);
  // Once the room is there, the chosen service scrolls out from under the panel.
  useEffect(() => {
    const el = scroller.current;
    if (!panelOpen || !covered || !el || !selected) return;
    const id = requestAnimationFrame(() => {
      const box = el.getBoundingClientRect();
      const node = el.querySelector(`[data-node="${CSS.escape(selected)}"]`)?.getBoundingClientRect();
      if (!node) return;
      const room = box.right - covered - 32;
      if (node.right > room) el.scrollBy({ left: node.right - room, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(id);
  }, [panelOpen, covered, selected]);
  // Left to right while it fits at a readable size, otherwise top to bottom,
  // so the map never runs past its card.
  const { layout, orientation } = useMemo(() => {
    if (!map) return { layout: null, orientation: 'horizontal' as const };
    if (width && width >= VERTICAL_BELOW) {
      const wide = computeLayout(map.nodes, map.edges, 'horizontal', Infinity);
      if (width / wide.width >= MIN_SCALE) return { layout: wide, orientation: 'horizontal' as const };
    }
    return {
      layout: computeLayout(map.nodes, map.edges, 'vertical', nodesPerRow(width, MIN_SCALE)),
      orientation: 'vertical' as const,
    };
  }, [map, width]);
  const scale =
    layout && width
      ? Math.max(
          orientation === 'vertical' ? FLOOR_SCALE : MIN_SCALE,
          Math.min(MAX_SCALE, width / layout.width),
        )
      : 1;
  const node = selected ? map?.nodes.find((n) => n.id === selected) : undefined;
  const unread = (map?.unread ?? []).map((id) => map?.nodes.find((n) => n.id === id)?.name).filter(Boolean);
  const select = (id: string) => setSelected(selected === id ? null : id);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow={
          map && map.nodes.length
            ? [
                t('ui.map.eyebrowServices', { count: map.nodes.filter((n) => n.type === 'instance').length }),
                map.nodes.some((n) => n.type === 'storage')
                  ? t('ui.map.eyebrowDisks', { count: map.nodes.filter((n) => n.type === 'storage').length })
                  : null,
                t('ui.map.eyebrowLinks', { count: map.edges.filter((e) => !e.redundant).length }),
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        title={t('ui.map.title')}
        intro={t('ui.map.intro')}
        actions={
          <>
            {map?.readAt ? (
              <span className="text-xs text-muted">
                {t('ui.map.readAt', { when: formatRelative(map.readAt, i18n.language) })}
              </span>
            ) : null}
            {map ? (
              <Button busy={reload.isPending} onClick={() => reload.mutate()}>
                {t('ui.map.reload')}
              </Button>
            ) : null}
          </>
        }
      />

      {query.isError ? (
        <InlineError
          {...loadError(t, 'ui.map.loadFailed', query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      {/* The view switch, and the key to the picture next to it. */}
      {map && map.nodes.length ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <Choice
            hideLabel
            value={view}
            onChange={setView}
            label={t('ui.map.views')}
            options={[
              ['map', t('ui.map.viewMap')],
              ['list', t('ui.map.viewList')],
            ]}
          />
          {view === 'map' ? <Key disks={map.nodes.some((n) => n.type === 'storage')} /> : null}
        </div>
      ) : null}

      {unread.length ? (
        <p className="rounded-lg bg-warning-bg px-3 py-2 text-sm text-warning" role="status">
          {t('ui.map.unread', { list: unread.join(', ') })}
        </p>
      ) : null}

      <div>
        <div ref={ref} className="min-w-0">
          {!map ? (
            query.isPending ? (
              <Skeleton className="h-[36rem] rounded-[var(--radius-card)]" />
            ) : null
          ) : map.nodes.length === 0 ? (
            <Card>
              <EmptyState
                title={t('ui.map.empty')}
                body={t('ui.map.emptyBody')}
                action={
                  <Link to="/settings" search={{ section: 'instances' }}>
                    <Button variant="primary">{t('ui.map.addService')}</Button>
                  </Link>
                }
              />
            </Card>
          ) : view === 'list' ? (
            <ServiceList map={map} onSelect={setSelected} />
          ) : (
            <div className="flex flex-col gap-3">
              <Card className="map-surface overflow-hidden p-0">
                <div ref={scroller} className="overflow-x-auto">
                  <div
                    className="mx-auto py-2"
                    style={{
                      width: layout ? layout.width * scale : undefined,
                      // Room to scroll a service out from under the open panel.
                      paddingRight: covered || undefined,
                      boxSizing: 'content-box',
                    }}
                    aria-busy={reload.isPending}
                  >
                    {layout && width ? (
                      <StackMapCanvas layout={layout} scale={scale} selected={selected} onSelect={select} />
                    ) : null}
                  </div>
                </div>
              </Card>
              {map.nodes.length === 1 ? <p className="text-sm text-muted">{t('ui.map.lonely')}</p> : null}
            </div>
          )}
        </div>
        {map ? (
          <NodeDetails
            map={map}
            node={node}
            onSelect={setSelected}
            onClose={() => {
              const id = selected;
              setSelected(null);
              // Back on the service it came from, on the map or in the list.
              requestAnimationFrame(() => {
                if (id) document.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.focus();
              });
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
