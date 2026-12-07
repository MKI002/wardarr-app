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
  // Progress of an import: the page of the import itself follows every step.
  'import.updated': [['historyImport']],
};

/**
 * Heavier pages that an import changes. During a long import the server announces progress twice a second; these
 * are refreshed at most once in the time given (the first announcement at once, and one more when it is over).
 */
const THROTTLED: Record<string, { keys: string[][]; ms: number }> = {
  'import.updated': { keys: [['library'], ['stats'], ['historyCoverage']], ms: 10_000 },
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
  const slow = Object.entries(THROTTLED).map(([type, { keys, ms }]) => {
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      last = Date.now();
      timer = null;
      for (const queryKey of keys) void client.invalidateQueries({ queryKey });
    };
    const handler = () => {
      if (timer) return;
      const wait = last + ms - Date.now();
      if (wait <= 0) run();
      else timer = setTimeout(run, wait);
    };
    source.addEventListener(type, handler);
    return { type, handler, stop: () => timer && clearTimeout(timer) };
  });
  return () => {
    for (const [type, handler] of handlers) source.removeEventListener(type, handler);
    for (const { type, handler, stop } of slow) {
      source.removeEventListener(type, handler);
      stop();
    }
    source.close();
  };
}
