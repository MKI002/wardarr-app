// Overview data and the capability map that drives which tabs are shown.
import { isMuted, needsAttention, sortGroups, type Capability } from '@wardarr/core';
import type { FastifyInstance } from 'fastify';
import type { InstanceRuntime } from '../instances/runtime.js';
import type { IssueService } from '../issues/service.js';
import type { PlaybackPauseService } from '../playback/service.js';
import type { StorageService } from '../storage/service.js';
import { streamArtworkUrl } from '../images/streams.js';

/** Tabs available in this build and the capability each one needs. */
const TABS: Array<{ id: string; needs: Capability | Capability[] | null; role: 'admin' | 'user' }> = [
  { id: 'overview', needs: null, role: 'admin' },
  { id: 'issues', needs: null, role: 'admin' },
  { id: 'discover', needs: 'discover', role: 'user' },
  { id: 'requests', needs: 'requests', role: 'user' },
  { id: 'calendar', needs: 'calendar', role: 'user' },
  // Watching: who plays what right now. Admin only until viewers are tied to logins.
  { id: 'now', needs: 'sessions', role: 'admin' },
  // How playback reaches people: bandwidth against the upload, what each person moved, and Pause while streaming.
  // Pause works with a download client alone, so the page is there for that too (it then opens on Pause).
  { id: 'delivery', needs: ['sessions', 'playbackPause'], role: 'admin' },
  // Where plays came from: needs a media server that reports sessions; without a location database it still tells home from outside.
  { id: 'origins', needs: 'sessions', role: 'admin' },
  // What is listened to and what channels are watched: they need a media server that reports sessions.
  { id: 'liveTv', needs: 'sessions', role: 'admin' },
  { id: 'music', needs: 'sessions', role: 'admin' },

  // Imported history and how far the record reaches; admin only, with a media server.
  { id: 'history', needs: 'sessions', role: 'admin' },
  { id: 'cleaner', needs: 'queueActions', role: 'admin' },
  { id: 'hunting', needs: 'search', role: 'admin' },
  { id: 'library', needs: 'library', role: 'user' },
  { id: 'catalog', needs: 'library', role: 'admin' },
  // Who watches, across servers: it exists once a media server is connected, and only for admins.
  { id: 'people', needs: 'sessions', role: 'admin' },
  // The devices behind those people, and which ones make a server convert.
  { id: 'devices', needs: 'sessions', role: 'admin' },
  // Accounts that look shared or misused, for an admin to look at: it reads the same plays as People and Origins.
  { id: 'signals', needs: 'sessions', role: 'admin' },
  // What to do about it, and about streams as they start: rules that tell, message or end a stream.
  { id: 'automations', needs: 'sessions', role: 'admin' },
  { id: 'quality', needs: 'qualityScore', role: 'admin' },
  // The indexer pages work with Prowlarr, and with *arr apps alone (their own
  // indexers and grabs).
  { id: 'indexers', needs: ['indexers', 'search'], role: 'admin' },
  { id: 'indexerInsights', needs: ['indexers', 'search'], role: 'admin' },
  { id: 'indexerPriorities', needs: ['indexers', 'search'], role: 'admin' },
  { id: 'trash', needs: 'trashSync', role: 'admin' },
  { id: 'tdarr', needs: 'transcoding', role: 'admin' },
  // Which formats and players make a media server convert streams; needs one that reports sessions.
  { id: 'convertedStreams', needs: 'sessions', role: 'admin' },
  { id: 'gatekeeper', needs: 'extensionBlock', role: 'admin' },
  { id: 'map', needs: null, role: 'admin' },
  { id: 'storage', needs: 'storage', role: 'admin' },
  { id: 'settings', needs: null, role: 'user' },
];

export function registerOverviewRoutes(
  app: FastifyInstance,
  deps: {
    runtime: InstanceRuntime;
    issues: IssueService;
    storage?: StorageService;
    playback?: PlaybackPauseService;
  },
): void {
  app.get('/api/capabilities', { config: { access: 'user' } }, async (req) => {
    const caps = new Set<Capability>();
    const categories = new Set<string>();
    for (const { row, def } of deps.runtime.snapshots()) {
      if (!row.enabled) continue;
      categories.add(def.category);
      for (const c of def.capabilities) caps.add(c);
    }
    const isAdmin = req.user!.role === 'admin';
    const tabs = TABS.filter(
      (t) =>
        (isAdmin || t.role === 'user') &&
        (t.needs === null || (Array.isArray(t.needs) ? t.needs.some((n) => caps.has(n)) : caps.has(t.needs))),
    ).map((t) => t.id);
    return { tabs, capabilities: isAdmin ? [...caps] : [], categories: isAdmin ? [...categories] : [] };
  });

  app.get('/api/overview', async () => {
    const now = new Date();
    const snapshots = deps.runtime.snapshots();
    const problems = deps.issues.instanceProblems();
    const instances = snapshots.map(({ row, def, snapshot }) => ({
      id: row.id,
      name: row.name,
      adapter: def.id,
      adapterName: def.name,
      category: def.category,
      lifecycle: def.lifecycle,
      status: snapshot.status,
      version: snapshot.connection?.version ?? null,
      checkedAt: snapshot.checkedAt,
      errorKind: snapshot.errorKind,
      // Its worst open problem in Wardarr's issue list, if any.
      problem: problems.get(row.id)?.tone ?? null,
      problemTitle: problems.get(row.id)?.title ?? null,
      // Media servers: how fast new streams are found, and whether instant updates arrive.
      detection: row.enabled ? deps.runtime.detection(row.id) : null,
    }));
    const streams = snapshots.flatMap(({ row, snapshot }) =>
      (snapshot.sessions ?? []).map(({ address: _address, deviceId: _deviceId, ...s }) => ({
        // Home never needs the player's address or id: those stay on the server.
        ...s,
        artwork: streamArtworkUrl(row.id, s.artwork),
        instanceId: row.id,
        instanceName: row.name,
      })),
    );
    const downloads = snapshots.flatMap(({ row, snapshot }) =>
      (snapshot.downloads ?? [])
        .filter(
          (d) =>
            d.state === 'downloading' ||
            d.state === 'queued' ||
            d.state === 'paused' ||
            d.state === 'stalled',
        )
        .map((d) => ({ ...d, instanceId: row.id, instanceName: row.name })),
    );
    const open = deps.issues.list({ status: 'open' }).filter((i) => !isMuted(i, now));
    const counts = { critical: 0, warning: 0, info: 0 };
    for (const i of open) counts[i.group.severity]++;
    const attention = sortGroups(needsAttention(open.map((i) => ({ ...i, severity: i.group.severity }))));
    return {
      instances,
      streams,
      downloads,
      storage: deps.storage?.summary() ?? null,
      // What Wardarr holds paused while people stream; null when that was never set up.
      streamPause: deps.playback?.summary() ?? null,
      issues: {
        counts,
        needsAttention: attention.slice(0, 6).map((i) => ({
          fingerprint: i.fingerprint,
          severity: i.group.severity,
          origin: i.group.origin,
          title: i.group.title,
          affected: i.group.affected,
        })),
        // Only what needs the person; Wardarr's own notes wait on the Issues page.
        wardarr: open.filter((i) => i.group.origin === 'wardarr' && i.group.severity !== 'info').length,
        more: Math.max(0, attention.length - 6),
      },
      stats: {
        instancesOnline: instances.filter((i) => i.status === 'ok' || i.status === 'degraded').length,
        instancesTotal: instances.filter((i) => i.status !== 'disabled').length,
        activeStreams: streams.length,
        transcodes: streams.filter((s) => s.transcoding).length,
        activeDownloads: downloads.filter((d) => d.state === 'downloading').length,
        downloadSpeed: downloads.reduce((sum, d) => sum + (d.speedBytesPerSecond ?? 0), 0),
      },
    };
  });

  /** Read-only queue view. Actions on queue items come with the Queue Cleaner. */
  app.get<{ Querystring: { instance?: string } }>('/api/queue', async (req) => {
    return deps.runtime
      .snapshots()
      .filter(({ row, def }) => row.enabled && def.capabilities.includes('queue'))
      .filter(({ row }) => !req.query.instance || row.id === req.query.instance)
      .map(({ row, def, snapshot }) => ({
        instanceId: row.id,
        instanceName: row.name,
        adapter: def.id,
        adapterName: def.name,
        checkedAt: snapshot.checkedAt,
        items: snapshot.queue ?? [],
      }));
  });
}
