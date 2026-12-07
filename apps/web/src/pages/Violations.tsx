// People › Signals › Log: the record of what happened to every signal. A chart says when signals were
// found and decided, per person (or, for one person, per detection); the list under it is the record
// itself, with who decided what and why, and one click opens an entry with the evidence as it was kept.
// It is the page an admin reads before talking to someone, and the file they take with them. Admins only.
import {
  bucketAt,
  GROUPS,
  MARKS,
  MAX_EXPORT_ROWS,
  MAX_NOTE,
  RULE_IDS,
  type Group,
  type RuleId,
} from '@wardarr/core';
import type { TFunction } from 'i18next';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CaseGlyph, CaseTimeline, type CaseCell, type CaseLane, type CaseMark } from '../components/charts';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  MenuSelect,
  NumberField,
  SectionTitle,
  Skeleton,
  TextField,
  useLoadError,
} from '../components/ui';
import { api, apiBinary, saveBlob } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import {
  confidenceText,
  ruleName,
  Sessions,
  summaryOf,
  useWords,
  type Confidence,
  type EvidencePlay,
  type Sayable,
  type Words,
} from './signalWords';

// ------------------------------------------------------------------- shapes

type Status = 'new' | 'acknowledged' | 'confirmed' | 'expected';
type Range = 30 | 90 | 365;

/** What the page keeps in its address. */
export interface LogSearch {
  person?: number;
  rule?: string;
  group?: Group;
  q?: string;
  range?: Range;
  from?: string;
  to?: string;
  event?: number;
}

interface Brief {
  confidence: Confidence;
  count: number;
  firstAt: string;
  lastAt: string;
  facts: Record<string, number | string | boolean | null>;
  caveats: string[];
  ends: Array<Pick<EvidencePlay, 'place' | 'city' | 'region' | 'country'>>;
}

interface Entry {
  id: number;
  at: string;
  kind: 'raised' | 'again' | 'ended' | 'status' | 'note' | 'exception' | 'settings' | 'export' | 'action';
  person: { id: number; name: string } | null;
  signal: number | null;
  now: { status: Status; resolved: boolean } | null;
  rule: RuleId | null;
  from: Status | null;
  to: Status | null;
  via: number | null;
  by: string | null;
  note: string | null;
  brief: Brief | null;
  detail: Record<string, unknown> | null;
  frozen: boolean;
}

interface Page {
  events: Entry[];
  more: boolean;
  next: number | null;
  oldest: string | null;
  /** What an export of these filters holds (at most 20,001); only the first page says it. */
  total: number | null;
}

interface Timeline {
  range: Range;
  bucket: 'week' | 'month';
  buckets: Array<{ from: string; to: string }>;
  lanes: Array<{ key: string; name: string; person: number | null; rule: RuleId | null; total: number }>;
  more: number;
  cells: Array<{ lane: string; bucket: number; counts: Partial<Record<CaseMark, number>> }>;
  totals: Record<CaseMark, number>;
  signalsFound: number;
  people: Array<{ id: number; name: string }>;
  oldest: string | null;
}

interface Snapshot {
  rule: RuleId;
  key: string;
  person: string;
  firstAt: string;
  lastAt: string;
  count: number;
  confidence: Confidence;
  evidence: { plays: EvidencePlay[]; facts: Brief['facts']; caveats: string[] };
}

interface Case {
  event: Entry;
  history: Entry[];
  evidence: { source: 'frozen' | 'live'; at: string; snapshot: Snapshot } | null;
  open: boolean;
}

interface Settings {
  keepDays: number;
  confirmedDays: number;
}

const RANGES: Range[] = [30, 90, 365];
const FIRST_PAGE = 6;
const NEXT_PAGE = 20;

const sayable = (e: { rule: RuleId | null; brief: Brief | null }): Sayable | null =>
  e.rule && e.brief ? { rule: e.rule, evidence: { plays: e.brief.ends, facts: e.brief.facts } } : null;

/** The mark an entry is drawn as, if it is on the timeline. */
function markOf(e: Entry): CaseMark | null {
  if (e.kind === 'raised' || e.kind === 'again') return 'raised';
  if (e.kind === 'status' && e.to) return e.to === 'new' ? 'reopened' : e.to;
  return null;
}

/** A place key (`at:PT|Region|Town`) in words. */
function placeKey(w: Words, key: string): string {
  const [country, region, city] = key.replace(/^at:/, '').split('|');
  return w.place({ place: 'at', country: country || null, region: region || null, city: city || null });
}

function taughtText(t: TFunction, w: Words, taught: unknown, locale: string): string {
  if (!Array.isArray(taught)) return '';
  const parts = taught.map((x: { kind?: string; value?: unknown; until?: string }) => {
    const v = x.value;
    switch (x.kind) {
      case 'place':
        return t('signals.log.teach.place', { value: placeKey(w, String(v)) });
      case 'network':
        return t('signals.log.teach.network');
      case 'country':
        return t('signals.log.teach.country', { value: w.country(String(v)) });
      case 'device':
        return t('signals.log.teach.device');
      case 'limit':
        return t('signals.log.teach.limit', { value: String(v) });
      default:
        return t('signals.log.teach.away');
    }
  });
  return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(parts);
}

/** What an entry says happened, as a sentence. */
function eventText(t: TFunction, e: Entry, w: Words, locale: string): string {
  const name = e.by ?? t('signals.log.event.system');
  const d = e.detail ?? {};
  switch (e.kind) {
    case 'raised':
    case 'again':
    case 'ended':
      return t(`signals.log.event.${e.kind}`);
    case 'note':
      return t('signals.log.event.note', { name });
    case 'status': {
      const to = e.to ?? 'new';
      // Wardarr took an "expected" back itself, and says why.
      if (e.detail?.why && to === 'new') return t(`signals.log.event.reopenedBy.${String(e.detail.why)}`);
      // A decision that followed from another one (what it covered, or what taking it back reopened) says so.
      if (e.via && (to === 'expected' || to === 'new')) return t(`signals.log.event.via.${to}`, { name });
      return t(`signals.log.event.status.${to}`, { name });
    }
    case 'exception': {
      if (d.kind === 'away')
        return d.op === 'add'
          ? t('signals.log.event.away.add', {
              name,
              until: typeof d.until === 'string' ? w.stamp(d.until) : '',
            })
          : t('signals.log.event.away.remove', { name });
      return t('signals.log.event.exceptionRemove', {
        name,
        what: taughtText(t, w, [{ kind: d.kind, value: d.value }], locale),
      });
    }
    case 'settings':
      return d.log
        ? t('signals.log.event.settingsLog', { name })
        : t('signals.log.event.settings', { name, rule: e.rule ? ruleName(t, e.rule) : '' });
    case 'export':
      return t('signals.log.event.export', {
        name,
        rows: Number(d.rows ?? 0),
        format: String(d.format ?? '').toUpperCase(),
      });
    case 'action':
      return t('signals.log.event.action', { name, action: String(d.action ?? '') });
  }
}

/** The second line of an entry: what a decision taught and covered, whether an action worked. */
function detailText(t: TFunction, e: Entry, w: Words, locale: string): string {
  const d = e.detail ?? {};
  const parts: string[] = [];
  if (e.kind === 'status') {
    const taught = taughtText(t, w, d.taught, locale);
    if (taught) parts.push(t('signals.log.event.taught', { what: taught }));
    const covered = Array.isArray(d.covered) ? d.covered.length : 0;
    if (covered > 0) parts.push(t('signals.log.event.covered', { count: covered }));
  } else if (e.kind === 'export') {
    if (d.truncated) parts.push(t('signals.log.event.exportTruncated'));
  } else if (e.kind === 'action') {
    parts.push(t(d.ok ? 'signals.log.event.actionOk' : 'signals.log.event.actionFailed'));
  }
  return parts.join(' ');
}

// --------------------------------------------------------------------- page

export function ViolationsLog({
  search,
  patch,
}: {
  search: LogSearch;
  patch: (next: Partial<Record<keyof LogSearch, unknown>>, opts?: { push?: boolean }) => void;
}) {
  const range = search.range ?? 90;
  const group = search.group ?? 'all';
  return (
    <div className="flex flex-col gap-6">
      <Overview search={search} range={range} patch={patch} />
      <TheRecord search={search} group={group} patch={patch} />
      <CaseDrawer id={search.event} onClose={() => patch({ event: undefined }, { push: true })} />
    </div>
  );
}

// ---------------------------------------------------------------- overview

function Overview({
  search,
  range,
  patch,
}: {
  search: LogSearch;
  range: Range;
  patch: (next: Partial<Record<keyof LogSearch, unknown>>) => void;
}) {
  const { t, i18n } = useTranslation();
  const q = useQuery<Timeline>({
    queryKey: ['violations', 'timeline', range, search.person],
    queryFn: () =>
      api<Timeline>(
        `/api/violations/timeline?range=${range}${search.person ? `&person=${search.person}` : ''}`,
      ),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const failed = useLoadError(q);
  const tl = q.data;
  if (q.isError && !tl)
    return (
      <InlineError
        {...loadError(t, 'signals.log.errors.load', failed.error ?? q.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!tl)
    return (
      <div aria-busy>
        <span role="status" className="sr-only">
          {t('signals.log.loading')}
        </span>
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
    );
  const lang = i18n.language;
  const day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  const monthName = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' });
  const month = tl.bucket === 'month';
  const periodOf = (b: number) => {
    const from = new Date(tl.buckets[b]!.from);
    return month ? monthName.format(from) : t('signals.log.chart.week', { date: day.format(from) });
  };
  const byPerson = !search.person;
  const lanes: CaseLane[] = tl.lanes.map((l) => ({
    key: l.key,
    name: l.rule ? ruleName(t, l.rule) : l.name,
    sub: t('signals.log.chart.laneEntries', { count: l.total }),
  }));
  const nameOf = (key: string) => lanes.find((l) => l.key === key)?.name ?? '';
  const cells: CaseCell[] = tl.cells.map((c) => {
    const parts = MARKS.filter((m) => (c.counts[m] ?? 0) > 0).map(
      (m) => `${t(`signals.log.marks.${m}`)} ${c.counts[m]}`,
    );
    return {
      ...c,
      label: t('signals.log.chart.cell', {
        name: nameOf(c.lane),
        period: periodOf(c.bucket),
        parts: parts.join(', '),
      }),
    };
  });
  // The picked week or month is found by what it contains: the next answer's edges may have moved with the clock.
  const at = bucketAt(tl.buckets, search.from);
  const picked =
    at >= 0 ? { lane: byPerson ? String(search.person ?? '') || undefined : search.rule, bucket: at } : null;
  const total = MARKS.reduce((n, m) => n + (tl.totals[m] ?? 0), 0);
  const filtered = Boolean(search.group && search.group !== 'all') || Boolean(search.q);
  const decidedParts = (['confirmed', 'expected', 'acknowledged', 'reopened'] as const)
    .filter((m) => tl.totals[m] > 0)
    .map((m) => t(`signals.log.lead.${m}`, { count: tl.totals[m] }));
  const who = search.person
    ? (tl.people.find((p) => p.id === search.person)?.name ?? `#${search.person}`)
    : '';
  const lead =
    tl.oldest === null
      ? t('signals.log.lead.empty')
      : total === 0
        ? t('signals.log.lead.quiet')
        : [
            // Only decisions in range: "found 0 signals, admins confirmed 2" reads as a contradiction.
            t(
              `signals.log.lead.${tl.signalsFound === 0 ? 'none' : 'found'}${month ? 'Year' : ''}${search.person ? 'Person' : ''}`,
              {
                count: tl.signalsFound,
                days: range,
                name: who,
              },
            ),
            decidedParts.length
              ? t('signals.log.lead.decided', {
                  parts: new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(
                    decidedParts,
                  ),
                })
              : '',
          ]
            .filter(Boolean)
            .join(' ');
  const window = (b: number) => ({ from: tl.buckets[b]!.from, to: tl.buckets[b]!.to });
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <p className="max-w-3xl text-base font-semibold text-pretty">{lead}</p>
        <div className="flex flex-wrap items-end gap-3">
          <MenuSelect
            label={t('signals.log.person.label')}
            hideLabel
            value={String(search.person ?? 0)}
            options={[
              { value: '0', label: t('signals.log.person.everyone') },
              ...(search.person && !tl.people.some((p) => p.id === search.person)
                ? [{ value: String(search.person), label: who }]
                : []),
              ...tl.people.map((p) => ({ value: String(p.id), label: p.name })),
            ]}
            onChange={(v) =>
              patch({ person: Number(v) || undefined, rule: undefined, from: undefined, to: undefined })
            }
          />
          <MenuSelect
            label={t('signals.log.range.label')}
            hideLabel
            value={String(range)}
            options={RANGES.map((r) => ({ value: String(r), label: t(`signals.log.range.${r}`) }))}
            onChange={(v) =>
              patch({ range: Number(v) === 90 ? undefined : Number(v), from: undefined, to: undefined })
            }
          />
        </div>
      </div>
      {tl.lanes.length > 0 ? (
        <>
          <CaseTimeline
            lanes={lanes}
            count={tl.buckets.length}
            cells={cells}
            marks={
              Object.fromEntries(MARKS.map((m) => [m, t(`signals.log.marks.${m}`)])) as Record<
                CaseMark,
                string
              >
            }
            axis={[
              month
                ? monthName.format(new Date(tl.buckets[0]!.from))
                : day.format(new Date(tl.buckets[0]!.from)),
              t('signals.log.chart.now'),
            ]}
            label={t(byPerson ? 'signals.log.chart.byPerson' : 'signals.log.chart.byRule')}
            hint={t('signals.log.chart.hint')}
            help={t('signals.log.chart.help')}
            picked={picked}
            onPick={(lane, b) => {
              const same = picked?.bucket === b && (picked.lane === undefined || picked.lane === lane);
              if (same)
                patch({
                  from: undefined,
                  to: undefined,
                  ...(byPerson ? { person: undefined } : { rule: undefined }),
                });
              else
                patch(
                  byPerson
                    ? { person: Number(lane), rule: undefined, ...window(b) }
                    : { rule: lane, ...window(b) },
                );
            }}
            onLane={(lane) =>
              byPerson
                ? patch({ person: Number(lane), rule: undefined, from: undefined, to: undefined })
                : patch({ rule: search.rule === lane ? undefined : lane })
            }
          />
          {tl.more > 0 ? (
            <p className="text-xs text-muted">{t('signals.log.chart.more', { count: tl.more })}</p>
          ) : null}
          {filtered ? <p className="text-xs text-muted">{t('signals.log.chart.scope')}</p> : null}
        </>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------ record

function TheRecord({
  search,
  group,
  patch,
}: {
  search: LogSearch;
  group: Group;
  patch: (next: Partial<Record<keyof LogSearch, unknown>>, opts?: { push?: boolean }) => void;
}) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const toast = useToast();
  const [text, setText] = useState(search.q ?? '');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const filters = new URLSearchParams();
  if (search.person) filters.set('person', String(search.person));
  if (search.rule) filters.set('rule', search.rule);
  if (group !== 'all') filters.set('group', group);
  if (search.q) filters.set('q', search.q);
  if (search.from) filters.set('from', search.from);
  if (search.to) filters.set('to', search.to);
  const key = filters.toString();
  const q = useInfiniteQuery<Page, Error, { pages: Page[] }, unknown[], number | undefined>({
    queryKey: ['violations', 'list', key],
    initialPageParam: undefined,
    queryFn: ({ pageParam }) =>
      api<Page>(
        `/api/violations?${key}${key ? '&' : ''}limit=${pageParam ? NEXT_PAGE : FIRST_PAGE}${pageParam ? `&before=${pageParam}` : ''}`,
      ),
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const failed = useLoadError(q);
  const settings = useQuery<{ settings: Settings }>({
    queryKey: ['violations', 'settings'],
    queryFn: () => api('/api/violations/settings'),
    staleTime: 60_000,
  });
  const out = useMutation({
    mutationFn: async (format: 'csv' | 'json') => {
      const body: Record<string, unknown> = { format };
      for (const [k, v] of filters) body[k] = k === 'person' ? Number(v) : v;
      const res = await apiBinary('/api/violations/export', { method: 'POST', body });
      saveBlob(res.blob, res.filename ?? `wardarr-log.${format}`);
      // What the file holds, as the server wrote it: not what this page has loaded.
      const rows = Number(res.headers.get('x-wardarr-rows'));
      return {
        truncated: res.headers.get('x-wardarr-truncated') === '1',
        rows: Number.isFinite(rows) ? rows : 0,
      };
    },
    onSuccess: (r) =>
      toast({
        text: r.truncated
          ? t('signals.log.export.truncated', { count: r.rows })
          : t('signals.log.export.done', { count: r.rows }),
      }),
    onError: () => toast({ text: t('signals.log.errors.export'), tone: 'critical' }),
  });
  const pages = q.data?.pages ?? [];
  const entries = pages.flatMap((p) => p.events);
  const oldest = pages[0]?.oldest ?? null;
  // How many an export of what the list shows would hold (the first page says it).
  const total = pages[0]?.total;
  const narrowed = Boolean(search.person || search.rule || search.from || search.q || group !== 'all');
  const who = search.person
    ? (entries.find((e) => e.person?.id === search.person)?.person?.name ?? `#${search.person}`)
    : '';
  const day = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' });
  const showing = [
    group !== 'all' ? t(`signals.log.groups.${group}`) : '',
    who,
    search.rule ? ruleName(t, search.rule) : '',
    search.from && search.to
      ? t('signals.log.list.window', {
          from: day.format(new Date(search.from)),
          to: day.format(new Date(Date.parse(search.to) - 1)),
        })
      : '',
    search.q ? `“${search.q}”` : '',
  ].filter(Boolean);
  const clear = () => {
    setText('');
    patch({
      person: undefined,
      rule: undefined,
      from: undefined,
      to: undefined,
      q: undefined,
      group: undefined,
    });
  };
  const kept = settings.data?.settings;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>
        {t('signals.log.list.title')}
        {total !== null && total !== undefined && total <= MAX_EXPORT_ROWS ? (
          <span className="font-normal text-muted"> · {t('signals.log.list.count', { count: total })}</span>
        ) : null}
      </SectionTitle>
      <div className="flex flex-wrap items-end gap-3">
        <MenuSelect
          label={t('signals.log.list.group')}
          value={group}
          options={GROUPS.map((g) => ({ value: g, label: t(`signals.log.groups.${g}`) }))}
          onChange={(v) => patch({ group: v === 'all' ? undefined : v })}
        />
        {/* One detection across everybody: what this rule found, what was decided about it, how it was changed. */}
        <MenuSelect
          label={t('signals.log.list.rule')}
          value={search.rule ?? 'all'}
          options={[
            { value: 'all', label: t('signals.log.list.anyRule') },
            ...RULE_IDS.map((r) => ({ value: r, label: ruleName(t, r) })),
          ]}
          onChange={(v) => patch({ rule: v === 'all' ? undefined : v })}
        />
        <div className="min-w-48 flex-1 sm:max-w-sm">
          <TextField
            label={t('signals.log.list.search')}
            placeholder={t('signals.log.list.searchHint')}
            value={text}
            maxLength={60}
            type="search"
            onChange={(e) => {
              setText(e.target.value);
              clearTimeout(timer.current);
              const v = e.target.value.trim();
              timer.current = setTimeout(() => patch({ q: v || undefined }), 350);
            }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2">
        {/* Always there, so a screen reader hears it change when a mark in the chart is chosen. */}
        <p role="status" className={showing.length > 0 ? 'text-sm text-muted' : 'sr-only'}>
          {showing.length > 0
            ? t('signals.log.list.showing', { what: showing.join(', ') })
            : t('signals.log.list.showingAll')}
        </p>
        {showing.length > 0 ? (
          <Button variant="ghost" onClick={clear}>
            {t('signals.log.list.clear')}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex gap-1">
          {(['csv', 'json'] as const).map((format) => (
            <Button
              key={format}
              variant="ghost"
              disabled={total === 0}
              busy={out.isPending && out.variables === format}
              onClick={() => out.mutate(format)}
            >
              {t(`signals.log.export.${format}`)}
            </Button>
          ))}
        </span>
        {total !== null && total !== undefined ? (
          <p className="text-xs text-muted text-pretty">
            {total > 20000
              ? t('signals.log.export.scopeMore', { count: 20000 })
              : t('signals.log.export.scope', { count: total })}
          </p>
        ) : null}
      </div>
      {q.isError && !q.data ? (
        <InlineError
          {...loadError(t, 'signals.log.errors.load', failed.error ?? q.error)}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      ) : !q.data ? (
        <div aria-busy className="flex flex-col gap-2">
          <span role="status" className="sr-only">
            {t('signals.log.loading')}
          </span>
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      ) : entries.length === 0 ? (
        oldest === null && !narrowed && group === 'all' ? (
          <EmptyState title={t('signals.log.list.empty')} body={t('signals.log.list.emptyBody')} />
        ) : search.from && oldest && search.from < oldest ? (
          <EmptyState
            title={t('signals.log.list.rolledTitle')}
            body={t('signals.log.list.rolled', { date: day.format(new Date(oldest)) })}
          />
        ) : (
          <EmptyState title={t('signals.log.list.nothing')} body={t('signals.log.list.nothingBody')} />
        )
      ) : (
        <ul className="flex flex-col" aria-busy={q.isPlaceholderData || undefined}>
          {entries.map((e) => (
            <li key={e.id} className="border-t border-border first:border-t-0">
              <EntryRow
                e={e}
                w={w}
                hidePerson={Boolean(search.person)}
                onOpen={() => patch({ event: e.id }, { push: true })}
              />
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage ? (
        <div>
          <Button variant="ghost" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? t('signals.log.list.loadingMore') : t('signals.log.list.more')}
          </Button>
        </div>
      ) : null}
      {kept ? (
        <Disclosure title={t('signals.log.kept.title')}>
          <p className="max-w-3xl pt-2 text-sm text-muted text-pretty">
            {t('signals.log.kept.body', {
              days: kept.keepDays,
              confirmed:
                kept.confirmedDays === 0
                  ? t('signals.log.kept.confirmedForever')
                  : t('signals.log.kept.confirmedDays', { count: kept.confirmedDays }),
            })}
          </p>
        </Disclosure>
      ) : null}
    </Card>
  );
}

function EntryRow({
  e,
  w,
  onOpen,
  hidePerson,
}: {
  e: Entry;
  w: Words;
  onOpen: () => void;
  /** The list is already about one person: their name on every row would only repeat it. */
  hidePerson: boolean;
}) {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' }).format(
    new Date(e.at),
  );
  const mark = markOf(e);
  const said = sayable(e);
  const detail = detailText(t, e, w, i18n.language);
  const since =
    e.kind === 'status' && e.now && e.to && e.now.status !== e.to
      ? t('signals.log.list.since', { status: t(`signals.status.${e.now.status}`) })
      : e.kind === 'status' && e.frozen && !e.now
        ? t('signals.log.list.gone')
        : '';
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={[
        e.person?.name,
        e.rule ? ruleName(t, e.rule) : '',
        `${eventText(t, e, w, i18n.language)}.`,
        t('signals.log.list.open'),
      ]
        .filter(Boolean)
        .join(' ')}
      className="flex min-h-11 w-full gap-3 rounded-lg px-2 py-3 text-left outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
    >
      <span className="mt-0.5 grid h-5 w-4 shrink-0 place-items-center">
        {mark ? <CaseGlyph mark={mark} size={14} /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="flex flex-wrap items-baseline gap-x-2">
            {e.person && !hidePerson ? <span className="text-sm font-medium">{e.person.name}</span> : null}
            {e.rule ? <span className="text-sm text-muted">{ruleName(t, e.rule)}</span> : null}
          </span>
          <time dateTime={e.at} title={w.stamp(e.at)} className="text-xs text-muted tabular-nums">
            {formatRelative(e.at, i18n.language)} · {date}
          </time>
        </span>
        <span className="text-sm text-pretty">
          {eventText(t, e, w, i18n.language)}.{detail ? ` ${detail}` : ''}
        </span>
        {/* What was found is said once, on the row that found it; a decision or a note is about that row. */}
        {said && (e.kind === 'raised' || e.kind === 'again') ? (
          <span className="max-w-3xl text-sm text-muted text-pretty">{summaryOf(t, said, w)}</span>
        ) : null}
        {e.note ? (
          <span className="text-sm text-pretty">{t('signals.drawer.note', { note: e.note })}</span>
        ) : null}
        {since ? <span className="text-xs text-muted">{since}</span> : null}
      </span>
    </button>
  );
}

// -------------------------------------------------------------------- case

function CaseDrawer({ id, onClose }: { id?: number; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const q = useQuery<Case>({
    queryKey: ['violations', 'case', id],
    queryFn: () => api<Case>(`/api/violations/${id}`),
    enabled: id !== undefined,
    retry: false,
  });
  const c = q.data;
  // An entry with no signal (an export, a setting, holiday mode) is about what it says: that is its title.
  const sentence = c ? `${eventText(t, c.event, w, i18n.language)}.` : '';
  return (
    <Drawer
      open={id !== undefined}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={
        c ? (c.event.signal && c.event.rule ? ruleName(t, c.event.rule) : sentence) : t('signals.views.log')
      }
      description={c?.event.person?.name}
    >
      {c ? (
        <CaseBody key={c.event.id} c={c} />
      ) : q.isError ? (
        <p className="text-sm text-muted">{t('signals.log.case.gone')}</p>
      ) : (
        <Skeleton className="h-40" />
      )}
    </Drawer>
  );
}

function CaseBody({ c }: { c: Case }) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const toast = useToast();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [note, setNote] = useState('');
  const noteId = useId();
  const noteBox = useRef<HTMLTextAreaElement>(null);
  const openHelp = useId();
  const hasSignal = c.event.signal !== null;
  // "To confirm, expect or reopen it" is not for a signal that is expected already.
  const helpOpen = c.open && hasSignal && c.event.now?.status !== 'expected';
  const last = [...c.history].reverse().find((e) => e.brief) ?? c.event;
  const said = c.evidence
    ? ({ rule: c.evidence.snapshot.rule, evidence: c.evidence.snapshot.evidence } as Sayable)
    : sayable(last);
  const confidence = c.evidence?.snapshot.confidence ?? last.brief?.confidence;
  const caveats = c.evidence?.snapshot.evidence.caveats ?? last.brief?.caveats ?? [];
  const add = useMutation({
    mutationFn: () =>
      api('/api/violations/notes', { method: 'POST', body: { signal: c.event.signal, note } }),
    onSuccess: () => {
      setNote('');
      void client.invalidateQueries({ queryKey: ['violations'] });
      toast({ text: t('signals.log.case.noteAdded') });
      // The button that was pressed is disabled now: focus goes back to the field, ready for another.
      noteBox.current?.focus();
    },
    onError: () => toast({ text: t('signals.log.errors.note'), tone: 'critical' }),
  });
  const lines = () => {
    const out: string[] = [
      hasSignal
        ? t('signals.log.case.textTitle', {
            rule: c.event.rule ? ruleName(t, c.event.rule) : '',
            person: c.event.person?.name ?? '',
          })
        : `${eventText(t, c.event, w, i18n.language)}.`,
    ];
    if (hasSignal && said) out.push(summaryOf(t, said, w));
    if (hasSignal && confidence) out.push(confidenceText(t, confidence));
    out.push('');
    for (const e of c.history) {
      const extra = detailText(t, e, w, i18n.language);
      out.push(
        `${w.stamp(e.at)}: ${eventText(t, e, w, i18n.language)}.${extra ? ` ${extra}` : ''}${e.note ? ` ${t('signals.drawer.note', { note: e.note })}` : ''}`,
      );
    }
    if (c.evidence && c.evidence.snapshot.evidence.plays.length > 0) {
      out.push(
        '',
        c.evidence.source === 'frozen'
          ? t('signals.log.case.textEvidenceFrozen', { date: w.stamp(c.evidence.at) })
          : t('signals.log.case.textEvidenceLive'),
      );
      for (const p of c.evidence.snapshot.evidence.plays)
        out.push(
          t('signals.drawer.session', {
            title: p.title,
            where: [w.place(p), p.device ? t('signals.drawer.on', { device: p.device }) : null]
              .filter(Boolean)
              .join(' '),
            from: w.short(p.start),
            to: w.short(p.end),
          }),
        );
    }
    return out.join('\n');
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines());
      toast({ text: t('signals.log.case.copied') });
    } catch {
      toast({ text: t('signals.log.case.copyFailed'), tone: 'critical' });
    }
  };
  return (
    <div className="flex flex-col gap-5">
      {hasSignal ? (
        <section className="flex flex-col gap-2">
          <SectionTitle>{t('signals.log.case.saw')}</SectionTitle>
          {said ? <p className="text-sm text-pretty">{summaryOf(t, said, w)}</p> : null}
          {confidence ? (
            <p className="text-xs text-muted">
              {confidenceText(t, confidence)}. {t('signals.confidence.help')}
            </p>
          ) : null}
          {c.event.now ? (
            <p className="text-sm">
              {t('signals.log.case.textStatus', { status: t(`signals.status.${c.event.now.status}`) })}
            </p>
          ) : null}
          {!c.open && !c.evidence ? (
            <p className="text-sm text-muted">{t('signals.log.case.brief')}</p>
          ) : null}
          {caveats.length > 0 ? (
            <ul className="flex flex-col gap-1 pl-4 text-sm text-pretty" style={{ listStyle: 'disc' }}>
              {caveats.map((x) => (
                <li key={x}>{t(`signals.caveats.${x}`)}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <SectionTitle>{t('signals.log.case.history')}</SectionTitle>
        <ol className="flex flex-col gap-2">
          {c.history.map((e) => {
            const extra = detailText(t, e, w, i18n.language);
            return (
              <li key={e.id} className="text-sm text-pretty">
                <time dateTime={e.at} className="text-muted tabular-nums">
                  {w.stamp(e.at)}
                </time>
                {'. '}
                {eventText(t, e, w, i18n.language)}.{extra ? ` ${extra}` : ''}
                {e.note ? (
                  <span className="block text-muted">{t('signals.drawer.note', { note: e.note })}</span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>
      {hasSignal ? (
        <section className="flex flex-col gap-2">
          <SectionTitle>{t('signals.log.case.sessions')}</SectionTitle>
          {c.evidence ? (
            <>
              <p className="text-xs text-muted">
                {c.evidence.source === 'frozen'
                  ? t('signals.log.case.frozen', { date: w.stamp(c.evidence.at) })
                  : t('signals.log.case.live')}
              </p>
              <Sessions rule={c.evidence.snapshot.rule} plays={c.evidence.snapshot.evidence.plays} />
            </>
          ) : (
            <p className="text-sm text-muted">{t('signals.log.case.none')}</p>
          )}
        </section>
      ) : null}
      {hasSignal && !c.open ? <p className="text-sm text-muted">{t('signals.log.case.noNote')}</p> : null}
      {c.open && c.event.signal ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (note.trim()) add.mutate();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={noteId} className="text-sm font-medium">
              {t('signals.log.case.note')}
            </label>
            <textarea
              ref={noteBox}
              id={noteId}
              aria-describedby={`${noteId}-hint`}
              rows={3}
              value={note}
              maxLength={MAX_NOTE}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && note.trim()) add.mutate();
              }}
              className="w-full resize-y rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <p id={`${noteId}-hint`} className="flex flex-wrap justify-between gap-x-3 text-xs text-muted">
              <span>{t('signals.log.case.noteHelp')}</span>
              <span className="tabular-nums">
                {t('signals.log.case.noteLeft', { count: MAX_NOTE - note.length })}
              </span>
            </p>
          </div>
          <div>
            <Button type="submit" busy={add.isPending} disabled={!note.trim()}>
              {add.isPending ? t('signals.log.case.noteSaving') : t('signals.log.case.noteSubmit')}
            </Button>
          </div>
        </form>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {c.open && c.event.signal ? (
          <Button
            variant="primary"
            aria-describedby={helpOpen ? openHelp : undefined}
            onClick={() => void navigate({ to: '/signals', search: { signal: c.event.signal ?? undefined } })}
          >
            {t('signals.log.case.open')}
          </Button>
        ) : null}
        <Button onClick={() => void copy()}>{t('signals.log.case.copy')}</Button>
      </div>
      {helpOpen ? (
        <p id={openHelp} className="-mt-3 text-xs text-muted">
          {t('signals.log.case.openHelp')}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- settings

/** How long the log is kept. Lives in Signals › Detections, with the other settings. */
export function LogSettingsCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const q = useQuery<{ settings: Settings }>({
    queryKey: ['violations', 'settings'],
    queryFn: () => api('/api/violations/settings'),
    staleTime: 60_000,
  });
  const [draft, setDraft] = useState<Settings | null>(null);
  const saved = q.data?.settings;
  const value = draft ?? saved;
  const save = useMutation({
    mutationFn: () => api<{ settings: Settings }>('/api/violations/settings', { method: 'PUT', body: value }),
    onSuccess: (r) => {
      setDraft(null);
      client.setQueryData(['violations', 'settings'], r);
      void client.invalidateQueries({ queryKey: ['violations'] });
      toast({ text: t('signals.log.settings.saved') });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  if (!value || !saved) return null;
  const bad =
    value.keepDays < 90 || value.keepDays > 3650 || value.confirmedDays < 0 || value.confirmedDays > 7300;
  const dirty = value.keepDays !== saved.keepDays || value.confirmedDays !== saved.confirmedDays;
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <SectionTitle>{t('signals.log.settings.title')}</SectionTitle>
      <p className="max-w-3xl text-sm text-muted text-pretty">{t('signals.log.settings.intro')}</p>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <NumberField
          label={t('signals.log.settings.keep')}
          help={t('signals.log.settings.keepHelp')}
          value={value.keepDays}
          min={90}
          max={3650}
          unit={t('signals.units.days')}
          onChange={(v) => setDraft({ ...value, keepDays: v })}
        />
        <NumberField
          label={t('signals.log.settings.confirmed')}
          help={t('signals.log.settings.confirmedHelp')}
          value={value.confirmedDays}
          min={0}
          max={7300}
          unit={t('signals.units.days')}
          onChange={(v) => setDraft({ ...value, confirmedDays: v })}
        />
      </div>
      <div>
        <Button
          variant="primary"
          busy={save.isPending}
          disabled={!dirty || bad}
          onClick={() => save.mutate()}
        >
          {save.isPending ? t('signals.log.settings.saving') : t('signals.log.settings.save')}
        </Button>
      </div>
    </Card>
  );
}
