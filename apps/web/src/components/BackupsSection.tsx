// Settings → Backups: what is stored, the retention slider with the timeline
// it keeps, and the stored backups with download, restore and upload.
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';
import {
  planRetention,
  retentionPolicy,
  simulateRetention,
  type BackupKind,
  type KeepReason,
  type RetentionLevel,
  type RetentionPolicy,
} from '@wardarr/core';
import { motion } from 'motion/react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiBinary, ApiError } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBytes, formatRelative } from '../lib/format';
import { ActionMenu } from './ActionMenu';
import { toneColor, useCalm, useWidth } from './charts';
import { ConfirmDialog, Dialog, DialogFooter } from './Dialog';
import { LeaveGuard } from './settings/LeaveGuard';
import { SaveBar, showInvalid, useSettle } from './SaveBar';
import { useToast } from './Toast';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Guardian,
  InlineError,
  ListCard,
  listRow,
  Skeleton,
  TextField,
  spring,
  useLoadError,
} from './ui';

// ------------------------------------------------------------------- types

interface BackupInfo {
  id: string;
  kind: BackupKind;
  createdAt: string;
  size: number;
  appVersion: string;
  encrypted: boolean;
  compatibility: 'current' | 'older' | 'newer' | 'foreign';
  key: 'same' | 'included' | 'foreign';
  pinned: boolean;
  keep: KeepReason[];
}

interface LevelInfo extends RetentionPolicy {
  count: number;
  reachDays: number;
  estimatedBytes: number;
}

interface BackupOverview {
  level: RetentionLevel;
  levels: LevelInfo[];
  backups: BackupInfo[];
  lastRun: { at: string; ok: boolean; error?: string } | null;
  nextRunAt: string | null;
  storage: { usedBytes: number; freeBytes: number | null; sameDiskAsData: boolean };
}

const LEVELS: RetentionLevel[] = [0, 1, 2, 3, 4];
const PASSPHRASE_MIN = 10;
const COLLAPSED = 5;

function useBackups() {
  return useQuery({ queryKey: ['backups'], queryFn: () => api<BackupOverview>('/api/backups') });
}

function useLocaleDate() {
  const { i18n } = useTranslation();
  return (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

function useReach() {
  const { t } = useTranslation();
  return (days: number) => {
    if (days < 14) return t('backups.retention.reach.days', { count: Math.max(1, days) });
    if (days < 60) return t('backups.retention.reach.weeks', { count: Math.round(days / 7) });
    if (days < 540) return t('backups.retention.reach.months', { count: Math.round(days / 30.4) });
    return t('backups.retention.reach.years', { count: Math.round(days / 365) });
  };
}

/** A failure that trying again cannot fix (the demo has no server for it) offers no Try again. */

/** Fetches a file the way the API answers it, so a failure is an error, not a page. */
async function fetchFile(path: string): Promise<{ blob: Blob; filename: string | null }> {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? 'unknown');
  }
  const filename = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? null;
  return { blob: await res.blob(), filename };
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- timeline

const DAY = 86_400_000;
const PILL_W = 6;
const PILL_H = 22;
const ROW_Y = 16;
const AXIS_Y = ROW_Y + PILL_H / 2 + 22;
const H = AXIS_Y + 4;

/** Calendar marks under the timeline: weeks, months or quarters, by span. */
function calendarMarks(start: number, end: number, lang: string) {
  const days = (end - start) / DAY;
  const marks: Array<{ at: number; label: string }> = [];
  if (days <= 75) {
    const fmt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
    const d = new Date(end);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    for (; d.getTime() > start; d.setDate(d.getDate() - 7))
      marks.push({ at: d.getTime(), label: fmt.format(d) });
    return marks;
  }
  const every = days <= 430 ? 1 : 3;
  const month = new Intl.DateTimeFormat(lang, { month: 'short' });
  const monthYear = new Intl.DateTimeFormat(lang, { month: 'short', year: 'numeric' });
  const d = new Date(end);
  d.setHours(0, 0, 0, 0);
  d.setDate(1);
  for (; d.getTime() > start; d.setMonth(d.getMonth() - 1)) {
    if (d.getMonth() % every !== 0) continue;
    const label = every === 1 && d.getMonth() !== 0 ? month.format(d) : monthYear.format(d);
    marks.push({ at: d.getTime(), label });
  }
  return marks;
}

/** Rough label width at 11px, enough to keep labels from touching. */
const labelWidth = (s: string) => s.length * 6.2 + 12;

/** Keeps the labels that fit, from the right, without touching each other. */
function fitMarks(marks: Array<{ at: number; label: string }>, x: (at: number) => number, right: number) {
  const out: Array<{ at: number; label: string; x: number }> = [];
  for (const m of marks) {
    const mx = x(m.at);
    const half = labelWidth(m.label) / 2;
    if (mx + half > right || mx - half < 0) continue;
    right = mx - half;
    out.push({ ...m, x: mx });
  }
  return out;
}

interface PillGroup {
  x0: number;
  x1: number;
  count: number;
  newest: string;
  oldest: string;
}

/**
 * Backups closer than `gap` share one pill that stretches over them, so a busy
 * stretch reads as one solid run instead of a smudge. Input is newest first.
 */
function groupPills(points: Array<{ at: string; x: number }>, gap: number): PillGroup[] {
  const out: PillGroup[] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && last.x0 - p.x < gap) {
      last.x0 = p.x;
      last.count += 1;
      last.oldest = p.at;
    } else out.push({ x0: p.x, x1: p.x, count: 1, newest: p.at, oldest: p.at });
  }
  return out;
}

/**
 * What a level keeps in the long run, on a plain calendar: today on the right,
 * one line per backup. Recent backups stand close together, older ones thin out.
 */
function Timeline({ policy }: { policy: RetentionPolicy }) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const reach = useReach();
  const date = useLocaleDate();
  const [ref, width] = useWidth<HTMLDivElement>();
  const nowDate = useMemo(() => new Date(), []);
  const now = nowDate.getTime();
  const sim = useMemo(() => simulateRetention(policy, nowDate), [policy, nowDate]);
  const [hover, setHover] = useState<number | null>(null);

  const span = Math.max(sim.reachDays, 7) * DAY * 1.06;
  const start = now - span;
  const x = (at: number) => PILL_W / 2 + ((at - start) / span) * (width - PILL_W);
  const pills = groupPills(
    sim.points.map((p) => ({ at: p.createdAt, x: x(Date.parse(p.createdAt)) })),
    PILL_W + 3,
  );

  const todayLabel = t('backups.retention.today');
  const marks = fitMarks(calendarMarks(start, now, i18n.language), x, width - labelWidth(todayLabel));

  const nearest = (px: number) => {
    const i = pills.findIndex((p) => px >= p.x0 - PILL_W && px <= p.x1 + PILL_W);
    return i < 0 ? null : i;
  };
  const shown = hover === null ? undefined : pills[hover];
  const day = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-3">
      <div
        ref={ref}
        className="relative"
        role="img"
        aria-label={t('backups.retention.timelineLabel', {
          count: sim.points.length,
          reach: reach(sim.reachDays),
        })}
        onPointerMove={(e) => setHover(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left))}
        onPointerLeave={() => setHover(null)}
      >
        {width > 0 ? (
          <svg width={width} height={H} className="block overflow-visible">
            {marks.map((m) => (
              <g key={m.at}>
                <line x1={m.x} x2={m.x} y1={2} y2={AXIS_Y - 14} stroke="var(--border)" strokeWidth={1} />
                <text x={m.x} y={AXIS_Y} textAnchor="middle" className="fill-[var(--muted)] text-[11px]">
                  {m.label}
                </text>
              </g>
            ))}
            <line x1={0} x2={width} y1={ROW_Y} y2={ROW_Y} stroke="var(--border)" strokeWidth={1} />
            <text x={width} y={AXIS_Y} textAnchor="end" className="fill-[var(--muted)] text-[11px]">
              {todayLabel}
            </text>
            {pills.map((p, i) => (
              <motion.rect
                key={i}
                y={ROW_Y - PILL_H / 2}
                height={PILL_H}
                rx={PILL_W / 2}
                fill={toneColor('accent')}
                style={{ originY: 0.5 }}
                initial={calm ? false : { x: width - PILL_W, width: PILL_W, scaleY: 0 }}
                animate={{
                  x: p.x0 - PILL_W / 2,
                  width: p.x1 - p.x0 + PILL_W,
                  scaleY: hover === i ? 1.25 : 1,
                }}
                transition={
                  calm ? { duration: 0 } : { ...spring, delay: hover === null ? Math.min(0.4, i * 0.015) : 0 }
                }
              />
            ))}
            {pills.map((p, i) =>
              p.x1 - p.x0 + PILL_W >= 30 ? (
                <motion.text
                  key={`n${i}`}
                  y={ROW_Y + 4}
                  textAnchor="middle"
                  className="pointer-events-none fill-[var(--surface)] text-[11px] font-semibold tabular-nums"
                  initial={calm ? false : { x: (p.x0 + p.x1) / 2, opacity: 0 }}
                  animate={{ x: (p.x0 + p.x1) / 2, opacity: 1 }}
                  transition={calm ? { duration: 0 } : spring}
                >
                  {p.count}
                </motion.text>
              ) : null,
            )}
          </svg>
        ) : (
          <div style={{ height: H }} />
        )}
        {shown ? (
          <div
            role="tooltip"
            className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
            style={{ left: Math.min(Math.max((shown.x0 + shown.x1) / 2, 100), width - 100) }}
          >
            {shown.count === 1
              ? date(shown.newest)
              : t('backups.retention.groupTip', {
                  count: shown.count,
                  from: day.format(new Date(shown.oldest)),
                  to: day.format(new Date(shown.newest)),
                })}
          </div>
        ) : null}
      </div>
      {/* Only where a joined mark can show its number. */}
      <p className="text-xs text-muted">
        {pills.some((p) => p.x1 - p.x0 + PILL_W >= 30)
          ? t('backups.retention.timelineHint')
          : t('backups.retention.timelineHintPlain')}
      </p>
    </div>
  );
}

// --------------------------------------------------------------- retention

function retentionSentence(t: TFunction, p: RetentionPolicy) {
  if (p.intervalHours === null) return t('backups.retention.none', { count: 3 });
  return `${t('backups.retention.every', { count: p.intervalHours })} ${t('backups.retention.thinning')}`;
}

function RetentionCard({ data }: { data: BackupOverview }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reach = useReach();
  const sliderId = useId();
  const card = useRef<HTMLDivElement>(null);
  const settle = useSettle(card);
  const [stopsRef, stopsWidth] = useWidth<HTMLDivElement>();
  const narrow = stopsWidth > 0 && (stopsWidth - 24) / 4 < 96;
  const [level, setLevel] = useState<RetentionLevel>(data.level);
  // The saved level changed (a save, a refresh): the slider follows it, and
  // stays mounted, so the focus stays where it was.
  const [base, setBase] = useState(data.level);
  if (data.level !== base) {
    setBase(data.level);
    setLevel(data.level);
  }
  const dirty = level !== data.level;
  const info = data.levels.find((l) => l.level === level) ?? data.levels[2]!;
  const policy = retentionPolicy(level);

  const removing = useMemo(() => {
    if (!dirty) return new Set<string>();
    return new Set(planRetention(data.backups, policy, new Date()).remove);
  }, [dirty, data.backups, policy]);

  const toast = useToast();
  const save = useMutation({
    mutationFn: () => api<BackupOverview>('/api/backups/settings', { method: 'PUT', body: { level } }),
    onMutate: () => toast(null),
    onSuccess: (next) => {
      client.setQueryData(['backups'], next);
      settle();
      toast({ text: t('backups.toast.retention', { level: t(`backups.retention.level.${level}`) }) });
    },
  });

  // Leaving the tab or the page with an unsaved level asks first, as every form does.
  const here = useLocation({ select: (l) => l.pathname });

  return (
    <>
      {/* Two layers: the slider and the one sentence that says what it does. The
          picture of what it keeps over time waits behind a disclosure. */}
      <Card>
        <div ref={card} className="flex flex-col gap-4">
          <h2 className="font-semibold">{t('backups.retention.title')}</h2>

          <div className="flex flex-col gap-2">
            <label htmlFor={sliderId} className="sr-only">
              {t('backups.retention.slider')}
            </label>
            <div className="px-1 sm:px-6">
              <input
                id={sliderId}
                type="range"
                min={0}
                max={4}
                step={1}
                value={level}
                aria-valuetext={`${t(`backups.retention.level.${level}`)}: ${t(`backups.retention.levelHint.${level}`)}`}
                // A tap on a phone does not focus a slider by itself: it does here, so
                // the save bar that opens keeps clear of it.
                onPointerDown={(e) => e.currentTarget.focus({ preventScroll: true })}
                onChange={(e) => setLevel(Number(e.target.value) as RetentionLevel)}
                className="retention-slider block w-full scroll-mb-40"
                style={{ ['--stop' as string]: level / 4 }}
              />
              {/* Each label sits exactly under its stop: the thumb is 24px wide, so stop
                  i is at 12px + (width - 24px) * i / 4. On narrow screens only the
                  chosen level is named, so the names never run into each other. The
                  labels are a pointer shortcut; the slider is the one keyboard stop. */}
              <div ref={stopsRef} className="relative h-10 text-xs">
                {LEVELS.map((l) => (
                  <button
                    key={l}
                    type="button"
                    tabIndex={-1}
                    onClick={() => setLevel(l)}
                    className={`absolute top-0 flex min-h-10 w-max min-w-11 -translate-x-1/2 flex-col items-center gap-1.5 px-1 text-center leading-tight ${l === level ? 'font-semibold text-text' : 'text-muted hover:text-text'}`}
                    style={{ left: `calc(12px + (100% - 24px) * ${l / 4})` }}
                  >
                    <span className={`h-1.5 w-px ${l <= level ? 'bg-accent' : 'bg-border'}`} aria-hidden />
                    <span className={narrow && l !== level ? 'sr-only' : undefined}>
                      {t(`backups.retention.level.${l}`)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* What the level does, in one sentence: the rule, and what it keeps in the long run. */}
          <p className="max-w-prose text-sm text-muted">
            {retentionSentence(t, policy)}{' '}
            {level === 0
              ? null
              : t('backups.retention.forecast', {
                  count: info.count,
                  reach: reach(info.reachDays),
                  size: formatBytes(info.estimatedBytes),
                })}
          </p>

          {policy.intervalHours !== null ? (
            <details className="group">
              <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded text-sm font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11">
                {t('backups.retention.timelineTitle')}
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
              <div className="pt-3">
                <Timeline policy={policy} />
              </div>
            </details>
          ) : null}
        </div>
        {/* The shared leave question; Keep editing puts the focus back on the slider. */}
        <LeaveGuard
          when={dirty}
          scope={card}
          body={t('backups.retention.leaveBody')}
          stays={(next) => next.pathname === here && next.search.section === 'backups'}
        />
      </Card>
      {/* At the page's bottom like every save bar, never inside the card. */}
      <SaveBar
        open={dirty}
        label={
          removing.size
            ? t('backups.retention.willRemove', { count: removing.size })
            : t('backups.retention.unsaved')
        }
        labelOnPhone={
          removing.size ? t('backups.retention.willRemoveShort', { count: removing.size }) : undefined
        }
        scope={card}
        busy={save.isPending}
        onSave={() => save.mutate()}
        onDiscard={() => {
          setLevel(data.level);
          save.reset();
          settle();
        }}
        error={save.error ? loadError(t, 'backups.err.retention', save.error) : undefined}
      />
    </>
  );
}

// -------------------------------------------------------------------- hero

/** What is stored and when the next one comes; the two ways to add a backup; their failures. */
function Hero({
  data,
  onUpload,
  onCreate,
  uploading,
  creating,
  error,
}: {
  data: BackupOverview;
  onUpload: () => void;
  onCreate: () => void;
  uploading: boolean;
  creating: boolean;
  error: { message: string; next?: string; onRetry?: () => void } | null;
}) {
  const { t, i18n } = useTranslation();
  const latest = data.backups[0];
  const failed = data.lastRun && !data.lastRun.ok ? data.lastRun : null;
  // Counted from the list itself, so the count and the size always move together.
  const used = formatBytes(data.backups.reduce((sum, b) => sum + b.size, 0));
  const rel = (iso: string) => formatRelative(iso, i18n.language);

  const headline = failed
    ? t(failed.error === 'lowDisk' ? 'backups.hero.lowDisk' : 'backups.hero.failed', { when: rel(failed.at) })
    : latest
      ? t('backups.hero.summary', { count: data.backups.length, used })
      : t('backups.hero.none');
  const facts = [
    failed && latest ? t('backups.hero.summary', { count: data.backups.length, used }) : null,
    latest ? t('backups.hero.last', { when: rel(latest.createdAt) }) : null,
    data.nextRunAt ? t('backups.hero.next', { when: rel(data.nextRunAt) }) : t('backups.hero.noSchedule'),
    data.storage.freeBytes !== null
      ? t('backups.hero.free', { free: formatBytes(data.storage.freeBytes) })
      : null,
  ].filter(Boolean);

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className={`text-lg font-medium text-pretty sm:text-xl ${failed ? 'text-warning' : ''}`}>
            {headline}
          </p>
          <p className="max-w-prose text-sm text-pretty text-muted">{facts.join(' ')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" busy={uploading} onClick={onUpload}>
            {t('backups.hero.upload')}
          </Button>
          <Button variant="primary" busy={creating} onClick={onCreate}>
            {t('backups.hero.backupNow')}
          </Button>
        </div>
      </div>
      {data.storage.sameDiskAsData ? (
        // A neutral note with an amber mark: a hint, not an alarm.
        <p className="flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm">
          <svg
            viewBox="0 0 24 24"
            className="mt-0.5 size-4 shrink-0 text-warning"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M12 9v4M12 17h.01" />
            <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          </svg>
          <span>{t('backups.insight.sameDisk')}</span>
        </p>
      ) : null}
      {/* Both buttons fail in one place, one failure at a time. */}
      {error ? <InlineError {...error} /> : null}
    </Card>
  );
}

// -------------------------------------------------------------------- list

function BackupRow({
  backup,
  showSize,
  onRestore,
  onExport,
  onDownload,
  onDelete,
}: {
  backup: BackupInfo;
  /** Off when every backup has the same size: the summary says it once. */
  showSize: boolean;
  onRestore: () => void;
  onExport: () => void;
  onDownload: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const date = useLocaleDate();
  const toast = useToast();
  const trigger = () =>
    document.querySelector<HTMLElement>(
      `main [data-backup="${CSS.escape(backup.id)}"] [data-backup-actions]`,
    );
  const pin = useMutation({
    mutationFn: ({ pinned }: { pinned: boolean; quiet?: boolean }) =>
      api(`/api/backups/${encodeURIComponent(backup.id)}/pin`, { method: 'PUT', body: { pinned } }),
    onMutate: () => toast(null),
    onSuccess: (_, { pinned, quiet }) => {
      void client.invalidateQueries({ queryKey: ['backups'] });
      // An Undo puts it back and says nothing more.
      if (quiet) return;
      toast({
        text: t(pinned ? 'backups.toast.pinned' : 'backups.toast.unpinned', { date: date(backup.createdAt) }),
        undo: () => pin.mutate({ pinned: !pinned, quiet: true }),
        focusAfter: trigger,
      });
    },
  });
  const restorable = backup.compatibility === 'current' || backup.compatibility === 'older';
  // Only what sets this backup apart: most are automatic and of this version.
  // Every row has the same two lines: the date with its marks, then when and what else.
  const meta = [
    formatRelative(backup.createdAt, i18n.language),
    backup.compatibility === 'current' ? null : t('backups.list.version', { version: backup.appVersion }),
    backup.keep.length === 0 ? t('backups.list.goesSoon') : null,
  ].filter(Boolean);

  return (
    <li
      data-backup={backup.id}
      className={`grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 ${listRow}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{date(backup.createdAt)}</span>
          {backup.kind !== 'scheduled' ? (
            <Badge tone="neutral">{t(`backups.kind.${backup.kind}`)}</Badge>
          ) : null}
          {backup.pinned ? <Badge tone="neutral">{t('backups.badge.pinned')}</Badge> : null}
          {backup.encrypted ? <Badge tone="neutral">{t('backups.badge.encrypted')}</Badge> : null}
          {backup.compatibility === 'older' ? <Badge tone="info">{t('backups.badge.older')}</Badge> : null}
          {backup.compatibility === 'newer' ? (
            <Badge tone="critical">{t('backups.badge.newer')}</Badge>
          ) : null}
          {backup.compatibility === 'foreign' ? (
            <Badge tone="critical">{t('backups.badge.foreign')}</Badge>
          ) : null}
          {backup.key === 'foreign' ? <Badge tone="warning">{t('backups.badge.otherKey')}</Badge> : null}
        </div>
        <p className="mt-0.5 text-xs text-muted">{meta.join(' · ')}</p>
        {pin.error ? (
          <div className="mt-2">
            <InlineError
              {...loadError(t, 'backups.err.pin', pin.error)}
              onRetry={() => pin.mutate({ pinned: pin.variables?.pinned ?? !backup.pinned })}
            />
          </div>
        ) : null}
      </div>
      {showSize ? (
        <span className="text-xs text-muted tabular-nums">{formatBytes(backup.size)}</span>
      ) : (
        <span />
      )}
      <ActionMenu
        label={t('backups.list.actionsFor', { date: date(backup.createdAt) })}
        triggerProps={{ 'data-backup-actions': backup.id }}
        actions={[
          ...(restorable ? [{ label: t('backups.list.restore'), onSelect: onRestore }] : []),
          { label: t('backups.list.download'), onSelect: onDownload },
          ...(!backup.encrypted ? [{ label: t('backups.list.downloadProtected'), onSelect: onExport }] : []),
          {
            label: backup.pinned ? t('backups.list.unpin') : t('backups.list.pin'),
            onSelect: () => pin.mutate({ pinned: !backup.pinned }),
          },
          { label: t('backups.list.delete'), danger: true, onSelect: onDelete },
        ]}
      />
    </li>
  );
}

// ----------------------------------------------------------------- dialogs

function RestoreDialog({ backup, onClose }: { backup: BackupInfo | null; onClose: () => void }) {
  const { t } = useTranslation();
  const date = useLocaleDate();
  const [passphrase, setPassphrase] = useState('');
  const [acceptForeign, setAcceptForeign] = useState(false);
  const [restarting, setRestarting] = useState<{ cleared: number } | null>(null);
  const [tried, setTried] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const restore = useMutation({
    mutationFn: () =>
      api<{ credentialsCleared: number }>(`/api/backups/${encodeURIComponent(backup!.id)}/restore`, {
        method: 'POST',
        body: {
          ...(backup!.encrypted ? { passphrase } : {}),
          ...(acceptForeign ? { acceptKeyMismatch: true } : {}),
        },
      }),
    onSuccess: (res) => setRestarting({ cleared: res.credentialsCleared }),
  });

  // Wait for the server to go down and come back, then reload into the login.
  useEffect(() => {
    if (!restarting) return;
    let cancelled = false;
    const started = Date.now();
    let sawDown = false;
    const poll = async () => {
      while (!cancelled) {
        await new Promise((r) => setTimeout(r, 700));
        const up = await fetch('/healthz', { cache: 'no-store' })
          .then((r) => r.ok)
          .catch(() => false);
        if (!up) sawDown = true;
        if (up && (sawDown || Date.now() - started > 4000)) {
          window.location.assign('/');
          return;
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
    };
  }, [restarting]);

  if (restarting) {
    return (
      <Dialog open onOpenChange={() => undefined} title={t('backups.restore.restarting')}>
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <Guardian size={72} glance />
          <p className="text-sm text-muted">{t('backups.restore.restartingBody')}</p>
          {restarting.cleared > 0 ? (
            <p className="text-sm text-warning">
              {t('backups.restore.cleared', { count: restarting.cleared })}
            </p>
          ) : null}
        </div>
      </Dialog>
    );
  }

  const needsAccept = backup?.key === 'foreign';
  const errors = {
    passphrase:
      backup?.encrypted && passphrase.length === 0 ? t('backups.errors.passphraseRequired') : undefined,
    accept: needsAccept && !acceptForeign ? t('backups.restore.acceptNeeded') : undefined,
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    // A missing passphrase or tick is named at its field; the button never just stays grey.
    if (errors.passphrase || errors.accept) requestAnimationFrame(() => showInvalid(form.current));
    else restore.mutate();
  };
  return (
    <Dialog
      open={backup !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t('backups.restore.title')}
      description={backup ? t('backups.restore.body', { date: date(backup.createdAt) }) : undefined}
    >
      {backup ? (
        <form ref={form} className="flex flex-col gap-4" onSubmit={submit} noValidate>
          {backup.compatibility === 'older' ? (
            <p className="text-sm text-info">{t('backups.restore.older')}</p>
          ) : null}
          {backup.encrypted ? (
            <TextField
              label={t('backups.restore.passphrase')}
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              error={tried ? errors.passphrase : undefined}
            />
          ) : null}
          {needsAccept ? (
            <div className="flex flex-col gap-2 rounded-xl bg-warning-bg p-3 text-sm">
              <p className="text-warning">{t('backups.restore.foreignKey')}</p>
              <Checkbox
                label={t('backups.restore.acceptForeign')}
                checked={acceptForeign}
                onChange={setAcceptForeign}
                invalid={tried && !!errors.accept}
              />
              {tried && errors.accept ? <p className="text-xs text-critical">{errors.accept}</p> : null}
            </div>
          ) : null}
          {/* "Restore and restart" is the retry: the failure says why, with no second button. */}
          {restore.error ? <InlineError {...loadError(t, 'backups.err.restore', restore.error)} /> : null}
          <DialogFooter className="sm:justify-end">
            {/* It replaces everything and cannot be undone: it starts on Cancel, unless a passphrase is asked first. */}
            <Button variant="ghost" onClick={onClose} data-autofocus={backup.encrypted ? undefined : true}>
              {t('ui.common.cancel')}
            </Button>
            <Button type="submit" variant="primary" busy={restore.isPending}>
              {t('backups.restore.confirm')}
            </Button>
          </DialogFooter>
        </form>
      ) : null}
    </Dialog>
  );
}

function ExportDialog({ backup, onClose }: { backup: BackupInfo | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [tried, setTried] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const errors = {
    first:
      first.length < PASSPHRASE_MIN ? t('ui.errors.passwordTooShort', { count: PASSPHRASE_MIN }) : undefined,
    second: first !== second ? t('backups.export.mismatch') : undefined,
  };
  const run = useMutation({
    mutationFn: () =>
      apiBinary(`/api/backups/${encodeURIComponent(backup!.id)}/export`, {
        method: 'POST',
        body: { passphrase: first },
      }),
    onSuccess: (res) => {
      saveBlob(res.blob, res.filename ?? `${backup!.id}-protected.wbak`);
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (errors.first || errors.second) requestAnimationFrame(() => showInvalid(form.current));
    else run.mutate();
  };
  return (
    <Dialog
      open={backup !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t('backups.export.title')}
      description={t('backups.export.body')}
    >
      <form ref={form} className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <TextField
          label={t('backups.export.passphrase')}
          type="password"
          autoComplete="new-password"
          value={first}
          onChange={(e) => setFirst(e.target.value)}
          help={t('backups.export.help', { count: PASSPHRASE_MIN })}
          error={tried ? errors.first : undefined}
        />
        <TextField
          label={t('backups.export.repeat')}
          type="password"
          autoComplete="new-password"
          value={second}
          onChange={(e) => setSecond(e.target.value)}
          // A mismatch shows as soon as the second one is typed out.
          error={tried || (second.length > 0 && second.length >= first.length) ? errors.second : undefined}
        />
        {/* The primary button is the retry: no second one beside it. */}
        {run.error ? <InlineError {...loadError(t, 'backups.err.export', run.error)} /> : null}
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" onClick={onClose}>
            {t('ui.common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={run.isPending}>
            {t('backups.export.submit')}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

// -------------------------------------------------------------------- page

export function BackupsSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const backups = useBackups();
  const date = useLocaleDate();
  const fileInput = useRef<HTMLInputElement>(null);
  const [restoring, setRestoring] = useState<BackupInfo | null>(null);
  const [exporting, setExporting] = useState<BackupInfo | null>(null);
  const [deleting, setDeleting] = useState<BackupInfo | null>(null);
  const [showAll, setShowAll] = useState(false);
  const toast = useToast();
  // The row that takes a deleted row's place, for the focus.
  const nextRow = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const afterDelete = () =>
    (nextRow.current
      ? document.querySelector<HTMLElement>(
          `main [data-backup="${CSS.escape(nextRow.current)}"] [data-backup-actions]`,
        )
      : null) ?? heading.current;

  const create = useMutation({
    mutationFn: () => api<BackupInfo>('/api/backups', { method: 'POST', body: {} }),
    onMutate: () => {
      toast(null);
      upload.reset();
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['backups'] });
      toast({ text: t('backups.toast.created') });
    },
  });
  const upload = useMutation({
    mutationFn: (file: File) => apiBinary('/api/backups/upload', { method: 'POST', body: file }),
    onMutate: () => {
      toast(null);
      create.reset();
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['backups'] });
      toast({ text: t('backups.uploaded') });
    },
  });
  const download = useMutation({
    mutationFn: (b: BackupInfo) => fetchFile(`/api/backups/${encodeURIComponent(b.id)}/download`),
    onMutate: () => toast(null),
    onSuccess: (res, b) => saveBlob(res.blob, res.filename ?? `${b.id}.wbak`),
    // From a menu that has closed: the failure is a toast that names the backup.
    onError: (err, b) => {
      const why = loadError(t, 'backups.err.download', err);
      toast({
        tone: 'critical',
        text: `${t('backups.err.downloadOf', { date: date(b.createdAt) })} ${why.next ?? ''}`.trim(),
      });
    },
  });
  const remove = useMutation({
    mutationFn: (b: BackupInfo) => api(`/api/backups/${encodeURIComponent(b.id)}`, { method: 'DELETE' }),
    onSuccess: (_, b) => {
      const rows = backups.data?.backups ?? [];
      const at = rows.findIndex((r) => r.id === b.id);
      nextRow.current = (rows[at + 1] ?? rows[at - 1])?.id ?? null;
      // The row goes at once, so the closing dialog hands the focus to the next one.
      client.setQueryData<BackupOverview>(['backups'], (d) =>
        d
          ? {
              ...d,
              backups: d.backups.filter((r) => r.id !== b.id),
              storage: { ...d.storage, usedBytes: Math.max(0, d.storage.usedBytes - b.size) },
            }
          : d,
      );
      setDeleting(null);
      void client.invalidateQueries({ queryKey: ['backups'] });
      toast({ text: t('backups.toast.deleted', { date: date(b.createdAt) }), focusAfter: afterDelete });
    },
  });

  const failed = useLoadError(backups);
  if (failed.error)
    return (
      <InlineError
        {...loadError(t, 'backups.err.load', failed.error)}
        onRetry={() => void backups.refetch()}
        busy={failed.retrying}
      />
    );
  if (!backups.data) return <Skeleton className="h-64 rounded-[var(--radius-card)]" />;
  const data = backups.data;
  const actionError = create.error
    ? {
        ...loadError(t, 'backups.err.create', create.error),
        // Every failure offers Try again, the demo's refusal too: it answers the same way again.
        onRetry: () => create.mutate(),
      }
    : upload.error
      ? upload.error instanceof ApiError && upload.error.status === 413
        ? { message: t('backups.errors.tooLarge') }
        : loadError(t, 'backups.err.upload', upload.error)
      : null;
  const rows = showAll ? data.backups : data.backups.slice(0, COLLAPSED);
  // The same size on every row says nothing: it is said once, over the list.
  const sameSize = new Set(data.backups.map((b) => formatBytes(b.size))).size <= 1;

  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-prose text-sm text-muted">{t('backups.intro')}</p>
      <Hero
        data={data}
        onUpload={() => fileInput.current?.click()}
        onCreate={() => create.mutate()}
        uploading={upload.isPending}
        creating={create.isPending}
        error={actionError}
      />
      <input
        ref={fileInput}
        type="file"
        accept=".wbak,.db,.sqlite,application/octet-stream"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) upload.mutate(file);
          e.target.value = '';
        }}
      />

      <RetentionCard data={data} />

      <ListCard>
        <div className="px-4 pt-4 pb-3 sm:px-5">
          <h2 ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
            {t('backups.list.title')}
          </h2>
          {data.backups.length > 0 ? (
            <p className="mt-0.5 text-xs text-muted">
              {sameSize
                ? t('backups.list.captionSize', { size: formatBytes(data.backups[0]!.size) })
                : t('backups.list.caption')}
            </p>
          ) : null}
        </div>
        {data.backups.length === 0 ? (
          <div className="border-t border-border">
            <EmptyState title={t('backups.list.empty')} body={t('backups.list.emptyBody')} />
          </div>
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {rows.map((b) => (
              <BackupRow
                key={b.id}
                backup={b}
                showSize={!sameSize}
                onRestore={() => setRestoring(b)}
                onExport={() => setExporting(b)}
                onDownload={() => download.mutate(b)}
                onDelete={() => setDeleting(b)}
              />
            ))}
          </ul>
        )}
        {data.backups.length > COLLAPSED ? (
          // The app's one "show more": a quiet button at the start of the line.
          <div className="border-t border-border px-4 py-1.5 sm:px-5">
            <Button
              variant="ghost"
              className="-ml-3.5"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll
                ? t('backups.list.showLess')
                : t('backups.list.showAll', { count: data.backups.length })}
            </Button>
          </div>
        ) : null}
      </ListCard>

      <RestoreDialog key={`r-${restoring?.id}`} backup={restoring} onClose={() => setRestoring(null)} />
      <ExportDialog key={`e-${exporting?.id}`} backup={exporting} onClose={() => setExporting(null)} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            remove.reset();
          }
        }}
        title={t('backups.delete.title')}
        body={deleting ? t('backups.delete.body', { date: date(deleting.createdAt) }) : ''}
        confirmLabel={t('backups.delete.confirm')}
        onConfirm={() => deleting && remove.mutate(deleting)}
        busy={remove.isPending}
        error={remove.isError ? loadError(t, 'backups.err.delete', remove.error) : null}
        danger
        returnFocusTo={afterDelete}
      />
    </div>
  );
}
