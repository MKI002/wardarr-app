// Subscribes to server-sent events and refreshes the affected queries.
import type { QueryClient } from '@tanstack/react-query';

const INVALIDATES: Record<string, string[][]> = {
  'issues.updated': [['issues'], ['overview']],
  'overview.updated': [['overview'], ['queue'], ['indexers'], ['topology']],
  // Every few seconds while something plays: only the streams.
  'streams.updated': [['overview'], ['streamPause'], ['live']],
  'cleaner.updated': [['cleaner'], ['cleaner-history'], ['cleaner-preview']],
  'hunting.updated': [['hunting']],
  'library.updated': [['library'], ['stats'], ['catalog']],
  'catalog.updated': [['catalog']],
  'requests.updated': [['requests'], ['discover']],
  'instances.updated': [['instances'], ['overview'], ['capabilities'], ['trash'], ['topology']],
  'trash.updated': [['trash']],
  'indexers.updated': [['indexers'], ['indexerInsights']],
  'backups.updated': [['backups']],
  'storage.updated': [['storage'], ['overview']],
  'quality.updated': [['quality']],
  'gatekeeper.updated': [['gatekeeper'], ['indexerInsights']],
  'playback.updated': [['streamPause'], ['overview']],
};

export function connectEvents(client: QueryClient): () => void {
  const source = new EventSource('/api/events', { withCredentials: true });
  const handlers = Object.entries(INVALIDATES).map(([type, keys]) => {
    const handler = () => {
      for (const queryKey of keys) void client.invalidateQueries({ queryKey });
    };
    source.addEventListener(type, handler);
    return [type, handler] as const;
  });
  return () => {
    for (const [type, handler] of handlers) source.removeEventListener(type, handler);
    source.close();
  };
}
