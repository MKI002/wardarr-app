import type { InstanceStatus, Overview } from './api';
import type { Tone } from '../components/ui';

export const STATUS_TONE: Record<InstanceStatus, Tone> = {
  ok: 'ok',
  degraded: 'warning',
  down: 'critical',
  unknown: 'neutral',
  disabled: 'neutral',
};

/** Groups items by product, keeping the product order of first appearance. */
export function groupByProduct<T extends { adapter: string }>(
  items: T[],
): Array<{ adapter: string; items: T[] }> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const list = map.get(item.adapter) ?? [];
    list.push(item);
    map.set(item.adapter, list);
  }
  return [...map.entries()].map(([adapter, list]) => ({ adapter, items: list }));
}

/**
 * A service's tone: down or off as it reports, otherwise the tone of its open
 * issues, the same as the map and the Issues list. Its own health messages
 * are issues (or notes) there, so a note alone keeps it green.
 */
export function serviceTone(i: Overview['instances'][number]): Tone {
  const own = STATUS_TONE[i.status];
  if (own === 'critical' || own === 'neutral') return own;
  return i.problem ?? 'ok';
}
