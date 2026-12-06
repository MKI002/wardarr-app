// Drill-in for one node of the stack map: status, live figures, every
// connection with how Wardarr found it, and links to the matching tabs.
import type { TFunction } from 'i18next';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { formatBytes, formatRelative, formatSpeed } from '../../lib/format';
import { tm } from '../../lib/i18n';
import { Drawer } from '../Drawer';
import { ServiceLogo } from '../ServiceLogo';
import { ProgressBar } from '../ui';
import { hubLabelKey, hubOf } from '../nav/model';
import { TONE_VAR, edgeText } from './StackMapCanvas';
import type { MapEdge, MapNode, MapTone, StackMap, StorageMember } from './types';

/** Tabs that show more about a product. */
const TAB_FOR: Record<
  string,
  Array<'cleaner' | 'hunting' | 'indexers' | 'library' | 'requests' | 'tdarr'>
> = {
  sonarr: ['cleaner', 'hunting'],
  radarr: ['cleaner', 'hunting'],
  lidarr: ['cleaner', 'hunting'],
  readarr: ['cleaner', 'hunting'],
  whisparr: ['cleaner', 'hunting'],
  prowlarr: ['indexers'],
  plex: ['library'],
  jellyfin: ['library'],
  emby: ['library'],
  seerr: ['requests'],
  tdarr: ['tdarr'],
};

/** A figure in the app's one big-number shape, sized for a panel: the number, what it counts under it. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dd className="text-2xl leading-tight font-semibold tracking-tight tabular-nums">{value}</dd>
      <dt className="text-sm text-muted">{label}</dt>
    </div>
  );
}

/** The state as everywhere else on the map: a dot and a word. */
function StatusLine({ tone }: { tone: MapTone }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium">
      <svg width="10" height="10" aria-hidden className="shrink-0">
        <circle cx="5" cy="5" r="4" fill={TONE_VAR[tone]} />
      </svg>
      {t(`ui.map.status.${tone}`)}
    </span>
  );
}

/** A page of Wardarr named with its place when its own name is not enough ("Indexers › Status"). */
function tabName(t: TFunction, tab: string) {
  const hub = hubOf(tab);
  const page = t(`ui.tabs.${tab}`);
  const place = hub ? t(hubLabelKey(hub)) : null;
  return place && place !== page ? `${place} › ${page}` : page;
}

export function DiskIcon({ size }: { size: number }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted"
    >
      <svg
        viewBox="0 0 24 24"
        width={size * 0.62}
        height={size * 0.62}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      >
        <ellipse cx="12" cy="6" rx="7" ry="2.6" />
        <path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" />
      </svg>
    </span>
  );
}

function Peer({ node, onSelect }: { node: MapNode | undefined; onSelect: (id: string) => void }) {
  if (!node) return null;
  return (
    <button
      type="button"
      onClick={() => onSelect(node.id)}
      className="inline-flex min-h-8 min-w-0 items-center gap-2 rounded-md font-medium hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      {node.type === 'storage' ? (
        <DiskIcon size={20} />
      ) : (
        <ServiceLogo adapter={node.adapter ?? ''} name={node.name} size={20} />
      )}
      <span className="truncate">{node.name || node.adapterName}</span>
    </button>
  );
}

/** Folders of one service on a storage node, with the least certain match. */
function groupMembers(members: StorageMember[]) {
  const order: StorageMember['match'][] = ['self', 'space', 'path', 'kind'];
  const groups = new Map<
    string,
    { instanceId: string; use: StorageMember['use']; match: StorageMember['match']; members: StorageMember[] }
  >();
  for (const m of members) {
    const g = groups.get(m.instanceId);
    if (!g) groups.set(m.instanceId, { instanceId: m.instanceId, use: m.use, match: m.match, members: [m] });
    else {
      g.members.push(m);
      if (order.indexOf(m.match) > order.indexOf(g.match)) g.match = m.match;
    }
  }
  return [...groups.values()];
}

/**
 * A service or disk of the map in the side panel (a bottom sheet on a phone):
 * the map keeps its size and place while it is open.
 */
export function NodeDetails({
  map,
  node,
  onSelect,
  onClose,
}: {
  map: StackMap;
  node: MapNode | undefined;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Drawer
      modal={false}
      // Picking another service on the map or in the list keeps it open; a click elsewhere closes it.
      keepOpenOn="[data-node], [data-node-peer]"
      // Tab out of the panel goes back to the service on the map.
      onTabOut={() => {
        if (node) document.querySelector<HTMLElement>(`[data-node="${CSS.escape(node.id)}"]`)?.focus();
      }}
      open={!!node}
      onOpenChange={(open) => !open && onClose()}
      title={
        node ? (
          <span className="flex items-center gap-2.5">
            {node.type === 'storage' ? (
              <DiskIcon size={28} />
            ) : (
              <ServiceLogo adapter={node.adapter ?? ''} name={node.name} size={28} />
            )}
            <span className="truncate">{node.name || t('ui.map.storage.name')}</span>
          </span>
        ) : (
          ''
        )
      }
      description={
        node
          ? node.type === 'storage'
            ? t('ui.map.storage.title')
            : // The product, unless the name already says it, and the version.
              [
                node.adapterName && node.adapterName !== node.name ? node.adapterName : null,
                node.version ? `v${node.version.replace(/^v/i, '')}` : null,
              ]
                .filter(Boolean)
                .join(' · ')
          : null
      }
    >
      {node ? <NodeBody key={node.id} map={map} node={node} onSelect={onSelect} /> : <span />}
    </Drawer>
  );
}

interface MatchNote {
  match: string;
  names: string[];
  all: boolean;
}

/** Groups "how it was found" by the way, so each way is said once. */
function matchNotes(items: Array<{ match: string; name: string }>, total: number): MatchNote[] {
  const by = new Map<string, string[]>();
  for (const i of items) {
    if (i.match === 'self') continue;
    by.set(i.match, [...(by.get(i.match) ?? []), i.name]);
  }
  return [...by].map(([match, names]) => ({ match, names, all: names.length === total && total > 1 }));
}

function MatchNotes({ notes }: { notes: MatchNote[] }) {
  const { t } = useTranslation();
  if (!notes.length) return null;
  return (
    <ul className="mt-2 flex flex-col gap-0.5 text-xs text-muted">
      {notes.map((n) => (
        <li key={n.match}>
          {n.all
            ? t('ui.map.matchNote', { how: t(`ui.map.match.${n.match}`) })
            : t('ui.map.matchFor', { how: t(`ui.map.match.${n.match}`), names: n.names.join(', ') })}
        </li>
      ))}
    </ul>
  );
}

function NodeBody({ map, node, onSelect }: { map: StackMap; node: MapNode; onSelect: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const links = map.edges.filter((e) => (e.from === node.id || e.to === node.id) && !e.redundant);
  // How the connections were found, said once per way under the list, not per row.
  const peerName = (e: MapEdge) => byId.get(e.from === node.id ? e.to : e.from)?.name ?? '';
  // A way that found every connection says nothing a reader needs; only the exceptions are named.
  const linkNotes = matchNotes(
    links.filter((e) => e.kind !== 'storage').map((e) => ({ match: e.match, name: peerName(e) })),
    links.length,
  ).filter((n) => !n.all);
  const texts = links.map((e) => edgeText(t, e, { failing: node.adapter !== 'prowlarr' }));
  const sharedText = links.length > 1 && texts.every((x) => x === texts[0]) ? texts[0] : null;
  const l = node.live;
  const stats: Array<[string, string]> = [];
  if (l.queue !== undefined) stats.push([t('ui.map.stat.queue'), String(l.queue)]);
  if (l.downloading !== undefined) stats.push([t('ui.map.stat.downloading'), String(l.downloading)]);
  if (l.speed) stats.push([t('ui.map.stat.speed'), formatSpeed(l.speed)]);
  if (l.streams !== undefined) stats.push([t('ui.map.stat.streams'), String(l.streams)]);
  if (l.transcodes) stats.push([t('ui.map.stat.transcodes'), String(l.transcodes)]);
  if (l.nodes !== undefined) stats.push([t('ui.map.stat.nodes'), String(l.nodes)]);
  if (l.workers !== undefined) stats.push([t('ui.map.stat.workers'), String(l.workers)]);
  if (l.indexers !== undefined && node.adapter === 'prowlarr') {
    stats.push([t('ui.map.stat.indexers'), String(l.indexers)]);
    stats.push([t('ui.map.stat.failing'), String(l.failingIndexers ?? 0)]);
  }

  const s = node.storage;
  const groups = s ? groupMembers(s.members) : [];
  const storageNotes = matchNotes(
    groups.map((g) => ({ match: g.match, name: byId.get(g.instanceId)?.name ?? '' })),
    groups.length,
  );
  // Why a disk needs a look: a folder out of reach, or little space left.
  const blockedFolder = s?.members.some((m) => m.accessible === false);
  const share = s?.totalBytes && s.freeBytes !== null ? s.freeBytes / s.totalBytes : null;
  const diskWhy =
    node.type !== 'storage' || node.status === 'ok'
      ? null
      : blockedFolder
        ? t('ui.map.storage.why.blocked')
        : share !== null
          ? t(share < 0.03 ? 'ui.map.storage.why.veryLow' : 'ui.map.storage.why.low')
          : null;
  const used = s?.totalBytes && s.freeBytes !== null ? 1 - s.freeBytes / s.totalBytes : null;

  return (
    <div className="flex flex-col gap-4">
      {/* The state and when it was read; its issues are an action among the others below. */}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusLine tone={node.status} />
        {node.checkedAt ? (
          <span className="text-xs text-muted">
            {t('ui.common.checkedWhen', { when: formatRelative(node.checkedAt, i18n.language) })}
          </span>
        ) : null}
      </p>
      {/* Why it needs a look, in the words of its issue. */}
      {node.problemTitle && (node.status === 'warning' || node.status === 'critical') ? (
        <p className="-mt-2 text-sm text-pretty">{tm(t, node.problemTitle)}</p>
      ) : diskWhy ? (
        <p className="-mt-2 text-sm text-pretty">{diskWhy}</p>
      ) : null}

      {stats.length ? (
        // Plain figures, no tiles: up to three in a row.
        <dl className={`grid gap-x-6 gap-y-3 ${stats.length >= 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
          {stats.map(([label, value]) => (
            <Stat key={label} label={label} value={value} />
          ))}
        </dl>
      ) : null}

      {s ? (
        <div className="flex flex-col gap-2">
          {s.freeBytes !== null ? (
            <p className="text-sm">
              {s.totalBytes
                ? t('ui.map.storage.freeOf', {
                    free: formatBytes(s.freeBytes),
                    total: formatBytes(s.totalBytes),
                  })
                : t('ui.map.storage.free', { free: formatBytes(s.freeBytes) })}
            </p>
          ) : (
            <p className="text-sm text-muted">{t('ui.map.storage.noSpaceBody')}</p>
          )}
          {used !== null ? (
            <ProgressBar
              value={used}
              tone={node.status === 'ok' ? 'accent' : 'warning'}
              label={t('ui.map.storage.used')}
            />
          ) : null}
          <ul className="mt-1 flex flex-col gap-3 text-sm">
            {groups.map((g) => (
              <li key={g.instanceId} className="flex flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <Peer node={byId.get(g.instanceId)} onSelect={onSelect} />
                  <span className="text-xs text-muted">{t(`ui.map.storage.use.${g.use}`)}</span>
                </span>
                {g.members.map((m) => (
                  <code key={m.path} className="truncate pl-7 text-xs text-muted" title={m.path}>
                    {m.path}
                    {m.name ? ` (${m.name})` : ''}
                    {m.accessible === false ? (
                      <span className="ml-1 font-sans text-critical">{t('ui.map.storage.inaccessible')}</span>
                    ) : null}
                  </code>
                ))}
              </li>
            ))}
          </ul>
          <MatchNotes notes={storageNotes} />
        </div>
      ) : null}

      {links.length && node.type !== 'storage' ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-muted">
            {t('ui.map.connections')}
            {/* Every link of the same kind: said once here, not on each row. */}
            {sharedText ? ` · ${sharedText}` : null}
          </h3>
          <ul className="flex flex-col gap-2.5 text-sm">
            {links.map((e: MapEdge) => {
              const peer = byId.get(e.from === node.id ? e.to : e.from);
              return (
                <li key={e.id} className="flex flex-col gap-0.5">
                  <span className="flex items-center gap-2">
                    <span aria-hidden className="text-muted">
                      {e.from === node.id ? '→' : '←'}
                    </span>
                    <Peer node={peer} onSelect={onSelect} />
                  </span>
                  {(() => {
                    const own = sharedText ? '' : edgeText(t, e, { failing: node.adapter !== 'prowlarr' });
                    const named =
                      e.labels.length && e.labels.some((x) => x !== peer?.name && x !== node.name)
                        ? t('ui.map.edge.as', { name: e.labels.join(', ') })
                        : '';
                    const line = [own, named].filter(Boolean).join(' · ');
                    return line ? <span className="pl-5 text-xs text-muted">{line}</span> : null;
                  })()}
                </li>
              );
            })}
          </ul>
          <MatchNotes notes={linkNotes} />
        </div>
      ) : node.type === 'instance' ? (
        <p className="text-sm text-muted">{t('ui.map.noLinks')}</p>
      ) : null}

      {node.type === 'instance' ? (
        <div className="flex flex-wrap gap-2">
          {/* Its open problems are on the Issues page, one tap away. */}
          {node.problem ? (
            <Link
              to="/issues"
              search={node.problemIssue ? { focus: node.problemIssue } : {}}
              // A tab of Home, like the map: the switch replaces, like the tab row.
              replace
              className="inline-flex min-h-9 items-center rounded-lg bg-surface-2 px-3 text-sm font-medium hover:bg-border pointer-coarse:min-h-11"
            >
              {t('ui.map.openIssues')}
            </Link>
          ) : null}
          {(TAB_FOR[node.adapter ?? ''] ?? []).map((tab) => (
            <Link
              key={tab}
              to={`/${tab}`}
              search={
                tab === 'cleaner' || tab === 'hunting' || tab === 'tdarr' ? { instance: node.instanceId } : {}
              }
              className="inline-flex min-h-9 items-center rounded-lg bg-surface-2 px-3 text-sm font-medium hover:bg-border pointer-coarse:min-h-11"
            >
              {tabName(t, tab)}
            </Link>
          ))}
          {node.webUrl ? (
            <a
              href={node.webUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex min-h-9 items-center rounded-lg bg-surface-2 px-3 text-sm font-medium hover:bg-border pointer-coarse:min-h-11"
            >
              {t('ui.map.open', { name: node.adapterName ?? node.name })} ↗
            </a>
          ) : null}
        </div>
      ) : node.type === 'storage' ? (
        <div className="flex flex-wrap gap-2">
          {node.problem ? (
            <Link
              to="/issues"
              search={node.problemIssue ? { focus: node.problemIssue } : {}}
              replace
              className="inline-flex min-h-9 items-center rounded-lg bg-surface-2 px-3 text-sm font-medium hover:bg-border pointer-coarse:min-h-11"
            >
              {t('ui.map.openIssues')}
            </Link>
          ) : null}
          <Link
            to="/storage"
            className="inline-flex min-h-9 items-center rounded-lg bg-surface-2 px-3 text-sm font-medium hover:bg-border pointer-coarse:min-h-11"
          >
            {t('ui.tabs.storage')}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
