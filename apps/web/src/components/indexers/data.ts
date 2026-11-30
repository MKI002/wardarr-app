// The data behind the Indexers place: the report Wardarr builds from its own
// history (numbers per indexer over a range) and Prowlarr's live status (the
// test button, the link into Prowlarr, which apps lose their search).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { SCORE_WEIGHTS, responseScore, yieldScore } from '@wardarr/core';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../Toast';
import type { Insight, InsightsRange, InsightsReport, TrackerMetrics, TrackerRow } from '../../lib/insights';

const TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

const reportUrl = (range: InsightsRange, refresh = false) =>
  `/api/indexer-insights?range=${range}&tz=${encodeURIComponent(TIME_ZONE)}${refresh ? '&refresh=1' : ''}`;

/** The range scores and priorities are based on; the watchdog uses the same 30 days. */
export const SCORE_RANGE: InsightsRange = '30d';

export function useInsights(range: InsightsRange) {
  return useQuery({
    queryKey: ['indexerInsights', range],
    queryFn: () => api<InsightsReport>(reportUrl(range)),
    // The server answers from stored data and reads new data in the background;
    // poll faster while it does, in case the update event is missed.
    refetchInterval: (query) => {
      const c = query.state.data?.collection;
      return c?.running || c?.sourcesPending ? 3_000 : 5 * 60_000;
    },
    placeholderData: (prev) => prev,
  });
}

export interface LiveIndexer {
  id: number;
  name: string;
  enabled: boolean;
  failing: boolean;
  apps: string[];
  /** Apps that have no working indexer left while this one fails. */
  stranded: string[];
  webUrl: string | null;
}

export interface LiveProwlarr {
  instanceId: string;
  instanceName: string;
  checkedAt: string | null;
  error: string | null;
  refreshing?: boolean;
  indexers: LiveIndexer[];
}

export function useLive() {
  return useQuery({
    queryKey: ['indexers'],
    queryFn: () => api<{ instances: LiveProwlarr[] }>('/api/indexers'),
    refetchInterval: (query) => (query.state.data?.instances.some((i) => i.refreshing) ? 3_000 : 60_000),
  });
}

/** "Check now": reads the report and Prowlarr's status again. */
export function useRefresh(range: InsightsRange) {
  const client = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  return useMutation({
    // An older "Checked" must not stand next to a new failure.
    onMutate: () => toast(null),
    mutationFn: async () => {
      const [report, live] = await Promise.all([
        api<InsightsReport>(reportUrl(range, true)),
        api<{ instances: LiveProwlarr[] }>('/api/indexers?refresh=1'),
      ]);
      return { report, live };
    },
    onSuccess: ({ report, live }) => {
      client.setQueryData(['indexerInsights', range], report);
      client.setQueryData(['indexers'], live);
      const down = report.trackers.filter((r) => r.present && r.failing).length;
      toast({ text: down ? t('insights.checkedDown', { count: down }) : t('insights.checkedOk') });
    },
  });
}

/** Prowlarr's live entry for an indexer of the report, if Prowlarr manages it. */
export function liveOf(
  row: TrackerRow,
  live: LiveProwlarr[] | undefined,
): { instanceId: string; indexer: LiveIndexer } | null {
  if (!row.prowlarr || !live) return null;
  const inst = live.find((p) => p.instanceId === row.prowlarr!.instanceId);
  const indexer = inst?.indexers.find((i) => i.id === row.prowlarr!.indexerId);
  return inst && indexer ? { instanceId: inst.instanceId, indexer } : null;
}

/** Off in Prowlarr, or switched off in every app that has it. */
export const isOff = (row: TrackerRow) =>
  !row.enabled || (row.apps.length > 0 && row.apps.every((a) => a.state === 'off'));

const RANK = { critical: 0, warning: 1, info: 2, ok: 3 };

/**
 * The open findings (critical or warning) per indexer, worst first. One model
 * behind the row's mark, the drawer's state and "Needs a look", so the three
 * never disagree.
 */
export function findingsByIndexer(report: InsightsReport): Map<string, Insight[]> {
  const out = new Map<string, Insight[]>();
  for (const i of report.insights) {
    if (!i.trackerKey || (i.tone !== 'critical' && i.tone !== 'warning')) continue;
    out.set(i.trackerKey, [...(out.get(i.trackerKey) ?? []), i]);
  }
  for (const list of out.values()) list.sort((a, b) => RANK[a.tone] - RANK[b.tone]);
  return out;
}

export type IndexerState = 'down' | 'off' | 'look' | 'ok';

/** Down beats off, off beats an open finding. */
export function stateOf(row: TrackerRow, findings: Insight[] | undefined): IndexerState {
  if (row.failing) return 'down';
  if (isOff(row)) return 'off';
  return findings?.length ? 'look' : 'ok';
}

export const STATE_TONE = { down: 'critical', off: 'neutral', look: 'warning', ok: 'ok' } as const;

/** Why an indexer has no score: it is off, Prowlarr lost it, or nothing was measured yet. */
export function noScoreReason(row: TrackerRow, findings: Insight[] | undefined): 'off' | 'orphan' | 'new' {
  if (isOff(row)) return 'off';
  if (findings?.some((i) => i.kind === 'orphan')) return 'orphan';
  return 'new';
}

/** "Radarr, Sonarr and Lidarr": names joined the way the language does it. */
export const joinNames = (names: string[], lang: string) =>
  new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(names);

/** Grabs as the apps' history counts them, or Prowlarr's count without it. */
export const grabsOf = (m: TrackerMetrics) => m.arrGrabs || m.grabs;

export type PartKey = 'success' | 'speed' | 'uptime' | 'yield' | 'imports' | 'clean';

/** All parts in the order the page lists them. */
export const PART_KEYS: PartKey[] = ['success', 'speed', 'uptime', 'yield', 'imports', 'clean'];

export interface ScorePart {
  key: PartKey;
  /** 0..1, how well the indexer does in this part. */
  part: number;
  /** Share of the score this part has for this indexer, 0..1. */
  share: number;
  /** Score points this part costs: share × (1 − part) × 100. */
  cost: number;
}

/**
 * The parts of an indexer's score, as the server computes it
 * (`indexerScore` in @wardarr/core): a part without data is left out and the
 * others count for more.
 */
/** Imported share for the score: an indexer searched a lot that never delivered counts as 0, not unknown. */
export const importsForScore = (m: TrackerMetrics) =>
  m.importRate ?? (m.queries - m.rssQueries >= 200 && m.grabs === 0 && m.arrGrabs === 0 ? 0 : null);

/** Searched and brought nothing: its reliability parts earn no points (see `broughtNothing`). */
export const isEmptyHanded = (m: TrackerMetrics) => m.grabRate === 0 && importsForScore(m) === 0;

export function scoreParts(m: TrackerMetrics): ScorePart[] {
  const gate = isEmptyHanded(m) ? 0 : 1;
  const raw: Array<[PartKey, number | null, number]> = [
    ['success', m.successRate === null ? null : m.successRate * gate, SCORE_WEIGHTS.successRate],
    [
      'speed',
      m.averageResponseMs === null ? null : responseScore(m.averageResponseMs) * gate,
      SCORE_WEIGHTS.response,
    ],
    ['uptime', m.uptime === null ? null : m.uptime * gate, SCORE_WEIGHTS.uptime],
    ['yield', m.grabRate === null ? null : yieldScore(m.grabRate), SCORE_WEIGHTS.yield],
    ['imports', importsForScore(m), SCORE_WEIGHTS.importRate],
    ['clean', m.cleanScore, SCORE_WEIGHTS.clean],
  ];
  const present = raw.filter((r): r is [PartKey, number, number] => r[1] !== null);
  if (m.score === null || present.length === 0) return [];
  const total = present.reduce((s, [, , w]) => s + w, 0);
  const parts = present.map(([key, value, weight]) => {
    const part = Math.max(0, Math.min(1, value));
    const share = weight / total;
    return { key, part, share, cost: share * (1 - part) * 100 };
  });
  // Round so the points lost add up to exactly 100 − score (largest remainder).
  const lost = Math.max(0, 100 - m.score);
  const floors = parts.map((p) => Math.floor(p.cost));
  let left = lost - floors.reduce((a, b) => a + b, 0);
  const order = parts.map((p, i) => [p.cost - floors[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i]! += 1;
    left -= 1;
  }
  return parts.map((p, i) => ({ ...p, cost: Math.max(0, floors[i]!) }));
}

/** Whole percentages for the shares that add up to exactly 100. */
export function sharePercents(parts: ScorePart[]): number[] {
  const raw = parts.map((p) => p.share * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - out[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left -= 1;
  }
  return out;
}

/** A score that rests on fewer parts than this is marked as based on little data. */
export const FEW_PARTS = 4;

/** A score on fewer parts than FEW_PARTS: it can still move a lot. */
export const isFew = (row: TrackerRow) =>
  row.metrics.score !== null && scoreParts(row.metrics).length < FEW_PARTS;

/**
 * The one ranking rule for scores, on every page: full scores first, best
 * first; then scores on little data; then rows without a score.
 */
export function byScore(a: TrackerRow, b: TrackerRow): number {
  const sa = a.metrics.score;
  const sb = b.metrics.score;
  if ((sa === null) !== (sb === null)) return sa === null ? 1 : -1;
  if (isFew(a) !== isFew(b)) return isFew(a) ? 1 : -1;
  return (sb ?? 0) - (sa ?? 0) || a.name.localeCompare(b.name);
}

/** The text colour for a score: green from 80, amber below 60, plain between. */
/** A score is plain text; only a weak one gets the warning colour. A good score is not a status. */
export function scoreClass(score: number | null): string {
  if (score === null) return 'text-muted';
  if (score < 60) return 'text-warning';
  return 'text-text';
}

/**
 * The indexer whose details are open, kept in the address (?indexer=): Back
 * closes the details, and a link or a reload opens them again.
 */
export function useOpenIndexer(): [string | null, (key: string | null) => void] {
  const search = useSearch({ strict: false }) as { indexer?: string };
  const navigate = useNavigate();
  // Opened here: closing goes back one step, so Back does not reopen it.
  const pushed = useRef(false);
  // Closed some other way (Back, a link): the next close must not go back again.
  const open = search.indexer ?? null;
  useEffect(() => {
    if (!open) pushed.current = false;
  }, [open]);
  const set = (key: string | null) => {
    if (key) {
      pushed.current = true;
      void navigate({ to: '.', search: (prev: Record<string, unknown>) => ({ ...prev, indexer: key }) });
    } else if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      void navigate({
        to: '.',
        search: (prev: Record<string, unknown>) => ({ ...prev, indexer: undefined }),
        replace: true,
      });
    }
  };
  return [open, set];
}
