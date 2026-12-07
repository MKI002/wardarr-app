// Standing: what an admin accepted about a person, and how it wears off. Four pieces, all admin only:
// the section of a person's page (the number, the finding, a chart with the causes marked, the history
// line by line, the adjustment), what the People list shows, the settings (what each kind of signal
// weighs) and the line in a signal's drawer that says what confirming it would do before it is done.
// The numbers come from `@wardarr/core` (`standing/`), the same functions the server uses.
import {
  DEFAULT_STANDING,
  RULE_IDS,
  standingAt,
  standingLineState,
  standingSeries,
  STANDING_MAX_ADJUST,
  STANDING_MAX_NOTE,
  summarizeStanding,
  type RuleId,
  type StandingBand,
  type StandingLine,
} from '@wardarr/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MarkSwatch, StandingChart, type StandingMark } from '../charts';
import { BIG_NUMBER, Odometer } from '../dash';
import { Dialog, DialogFooter } from '../Dialog';
import { useToast } from '../Toast';
import {
  Button,
  Card,
  Choice,
  Disclosure,
  InlineError,
  NumberField,
  SectionTitle,
  Skeleton,
  TextField,
  useLoadError,
} from '../ui';
import { api } from '../../lib/api';
import { errorText, loadError } from '../../lib/errors';
import { formatRelative } from '../../lib/format';

const DAY = 86_400_000;
/** How far back the chart looks: about as long as a movement lasts with the default settings. */
const WINDOW_DAYS = 180;
const FIRST_LINES = 5;

// ------------------------------------------------------------------- shapes

type Why = 'new' | 'acknowledged' | 'expected' | 'gone' | 'again' | 'manual';

export interface StandingLineView {
  id: number;
  kind: 'signal' | 'manual';
  rule: RuleId | null;
  signal: number | null;
  points: number;
  holdDays: number;
  fadeDays: number;
  occurredAt: string;
  at: string;
  endsAt: string;
  actor: string;
  note: string | null;
  origin: { id: number; name: string };
  withdrawn: { at: string; by: string | null; why: Why; note: string | null } | null;
}

export interface StandingSettingsData {
  weights: Record<RuleId, number>;
  holdDays: number;
  fadeDays: number;
  keepDays: number;
}

interface PersonStanding {
  person: { id: number; name: string };
  settings: StandingSettingsData;
  lines: StandingLineView[];
  more: boolean;
  now: string;
}

export interface StandingListItem {
  id: number;
  standing: number;
  band: StandingBand;
  counting: number;
  cleanOn: string | null;
  groups: number;
}

interface PreviewData {
  rule: RuleId;
  person: { id: number; name: string };
  weight: number;
  holdDays: number;
  fadeDays: number;
  from: number;
  to: number;
  endsAt: string;
  counted: StandingLineView | null;
}

const toLine = (l: StandingLineView): StandingLine => ({
  id: l.id,
  origin: l.origin.id,
  points: l.points,
  at: Date.parse(l.at),
  occurredAt: Date.parse(l.occurredAt),
  holdDays: l.holdDays,
  fadeDays: l.fadeDays,
  withdrawnAt: l.withdrawn ? Date.parse(l.withdrawn.at) : null,
});

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

/** A day as people say it: no year while it is this year. */
function dateText(ms: number, language: string): string {
  const same = new Date(ms).getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'short',
    ...(same ? {} : { year: 'numeric' }),
  }).format(ms);
}

const ruleName = (t: TFunction, id: string | null) =>
  id ? t(`signals.rules.${id}.name`) : t('standing.history.manual');

export const bandName = (t: TFunction, band: StandingBand) => t(`standing.bands.${band}`);

/** What the standing list says about people: one fetch of everyone with something that counts. */
export function useStandingList() {
  return useQuery({
    queryKey: ['standing', 'list'],
    queryFn: () => api<{ people: StandingListItem[]; settings: StandingSettingsData }>('/api/standing'),
    staleTime: 30_000,
  });
}

// ------------------------------------------------------------------ section

export function StandingSection({ id, name }: { id: number; name: string }) {
  const { t, i18n } = useTranslation();
  const q = useQuery({
    queryKey: ['standing', 'person', id],
    queryFn: () => api<PersonStanding>(`/api/standing/${id}`),
    placeholderData: (prev) => prev,
  });
  const failed = useLoadError(q);
  if (q.isError && !q.data)
    return (
      <Card>
        <InlineError
          {...loadError(t, 'standing.errors.load', failed.error ?? q.error)}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      </Card>
    );
  if (!q.data)
    return (
      <div aria-busy>
        <span role="status" className="sr-only">
          {t('standing.loading')}
        </span>
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
    );
  return <Loaded d={q.data} name={name} language={i18n.language} busy={q.isPlaceholderData} />;
}

function Loaded({
  d,
  name,
  language,
  busy,
}: {
  d: PersonStanding;
  name: string;
  language: string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const [adjusting, setAdjusting] = useState(false);
  const [taking, setTaking] = useState<StandingLineView | null>(null);
  const [all, setAll] = useState(false);
  const focusLine = useRef<number | null>(null);
  const now = Date.parse(d.now);
  const lines = useMemo(() => d.lines.map(toLine), [d]);
  const summary = useMemo(() => summarizeStanding(lines, now), [lines, now]);
  const rule = (l: StandingLineView) => ruleName(t, l.rule);

  // After a movement is added or taken back, the focus goes to its line in the history.
  useEffect(() => {
    if (focusLine.current === null) return;
    document
      .querySelector<HTMLElement>(`[data-standing-line="${focusLine.current}"]`)
      ?.focus({ preventScroll: false });
    focusLine.current = null;
  }, [d]);

  // --- the chart: the same lines replayed, so what it draws is what the number is made of.
  const first = d.lines.length ? Math.min(...d.lines.map((l) => Date.parse(l.at))) : now;
  const from = Math.min(now - 30 * DAY, Math.max(now - WINDOW_DAYS * DAY, first - 14 * DAY));
  const points = useMemo(() => standingSeries(lines, from, now), [lines, from, now]);
  const ahead = useMemo(
    () => (summary.cleanOn !== null ? standingSeries(lines, now, summary.cleanOn) : []),
    [lines, summary.cleanOn, now],
  );
  const marks = useMemo(() => {
    const out: Array<StandingMark & { cause: string }> = [];
    for (const l of d.lines) {
      const cause = rule(l);
      const add = (ms: number, shape: StandingMark['shape'], what: string) => {
        if (ms < from || ms > now) return;
        const before = standingAt(lines, ms - 1);
        const after = standingAt(lines, ms);
        out.push({
          key: `${l.id}-${shape}`,
          t: ms,
          v: after,
          shape,
          what,
          cause,
          label: t('standing.chart.mark', { date: dateText(ms, language), what, from: before, to: after }),
        });
      };
      add(
        Date.parse(l.at),
        l.kind === 'manual' ? 'manual' : 'signal',
        l.kind === 'manual'
          ? t('standing.history.manual')
          : t('standing.history.signal', { rule: ruleName(t, l.rule) }),
      );
      if (l.withdrawn) add(Date.parse(l.withdrawn.at), 'back', `${t('standing.chart.legendBack')}: ${cause}`);
    }
    return out.sort((a, b) => a.t - b.t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, lines, from, now, language]);

  // --- the sentences: the answer first, the caveats folded away.
  const counting = summary.counting;
  const headline =
    d.lines.length === 0
      ? t('standing.section.clean', { name })
      : counting === 0
        ? t('standing.section.recovered', { name })
        : summary.cleanOn !== null
          ? t('standing.section.counting', {
              count: counting,
              name,
              standing: summary.standing,
              date: dateText(summary.cleanOn, language),
            })
          : t('standing.section.countingNoDate', { count: counting, name, standing: summary.standing });
  const names = new Map(d.lines.map((l) => [l.origin.id, l.origin.name]));
  const groups = summary.groups.map((g) =>
    t('standing.section.group', { name: names.get(g.origin) ?? '?', standing: g.standing }),
  );
  // The chart's finding: the latest movement it shows and where things are heading.
  const last = [...marks].reverse().find((m) => m.shape !== 'back') ?? marks.at(-1);
  const finding = (() => {
    if (!last)
      return t('standing.chart.flat', { standing: summary.standing, days: Math.round((now - from) / DAY) });
    const before = standingAt(lines, last.t - 1);
    // The number and the day it is clean again are in the headline above; the caption says what moved it.
    return t(last.v < before ? 'standing.chart.fell' : 'standing.chart.rose', {
      from: before,
      to: last.v,
      date: dateText(last.t, language),
      cause: last.cause,
    });
  })();

  const shown = all ? d.lines : d.lines.slice(0, FIRST_LINES);
  return (
    <Card className="flex min-w-0 flex-col gap-5" aria-busy={busy || undefined}>
      <SectionTitle>{t('standing.title')}</SectionTitle>
      <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
        <div className="flex flex-col">
          <Odometer text={String(summary.standing)} className={BIG_NUMBER} />
          <span className="text-sm text-muted">
            {t('standing.caption', { band: bandName(t, summary.band) })}
          </span>
        </div>
        <div className="flex max-w-3xl min-w-0 flex-1 basis-72 flex-col gap-2">
          <p className="text-base font-medium text-pretty">{headline}</p>
          {d.lines.length === 0 ? (
            <p className="text-sm text-muted text-pretty">{t('standing.section.cleanNote')}</p>
          ) : null}
          {groups.length > 1 ? (
            <p className="text-sm text-muted text-pretty">
              {t('standing.section.merged', { name, groups: groups.join(', ') })}
            </p>
          ) : null}
        </div>
      </div>
      {d.lines.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="max-w-3xl text-sm font-medium text-pretty">{finding}</p>
          <StandingChart
            points={points}
            ahead={ahead}
            marks={marks}
            now={now}
            locale={language}
            label={t('standing.chart.label', { name })}
            help={t('standing.chart.help')}
            hint={t('standing.chart.hint')}
            texts={{
              today: t('standing.chart.today'),
              legend: {
                signal: t('standing.chart.legendSignal'),
                manual: t('standing.chart.legendManual'),
                back: t('standing.chart.legendBack'),
                ahead: t('standing.chart.legendAhead'),
              },
              table: {
                when: t('standing.chart.tableWhen'),
                what: t('standing.chart.tableWhat'),
                after: t('standing.chart.tableAfter'),
              },
              tableNow: t('standing.chart.tableNow'),
            }}
          />
        </div>
      ) : null}
      {d.lines.length > 0 ? (
        <section className="flex flex-col gap-1" aria-label={t('standing.history.table')}>
          <p className="text-sm font-medium">{t('standing.history.title')}</p>
          <p className="max-w-3xl text-xs text-muted">{t('standing.history.intro')}</p>
          <ul className="mt-1 divide-y divide-border border-y border-border">
            {shown.map((l) => (
              <LineRow
                key={l.id}
                l={l}
                now={now}
                language={language}
                title={
                  l.kind === 'manual'
                    ? t('standing.history.manual')
                    : t('standing.history.signal', { rule: ruleName(t, l.rule) })
                }
                onTake={() => setTaking(l)}
              />
            ))}
          </ul>
          {d.lines.length > FIRST_LINES ? (
            <div>
              <Button variant="ghost" onClick={() => setAll(!all)}>
                {all
                  ? t('standing.history.showFewer')
                  : t('standing.history.showAll', { count: d.lines.length - FIRST_LINES })}
              </Button>
            </div>
          ) : null}
          {d.more ? (
            <p className="text-xs text-muted">{t('standing.history.more', { count: d.lines.length })}</p>
          ) : null}
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button variant="secondary" onClick={() => setAdjusting(true)}>
          {t('standing.section.adjust')}
        </Button>
        <WeightsLink />
      </div>
      <Disclosure title={t('standing.settings.how')}>
        <div className="flex max-w-3xl flex-col gap-2 text-sm text-muted text-pretty">
          <p>{t('standing.settings.rules')}</p>
          <p>{t('standing.settings.bands')}</p>
          <p>{t('standing.settings.merge')}</p>
          <p>{t('standing.settings.forget')}</p>
          <WeightsLink />
        </div>
      </Disclosure>
      <AdjustDialog
        open={adjusting}
        onOpenChange={setAdjusting}
        d={d}
        name={name}
        lines={lines}
        now={now}
        onDone={(line) => {
          focusLine.current = line;
          toast({
            text: t('standing.adjust.toast'),
            undo: () =>
              void api(`/api/standing/lines/${line}/withdraw`, { method: 'POST', body: {} })
                .then(() => client.invalidateQueries({ queryKey: ['standing'] }))
                .then(() => toast({ text: t('standing.adjust.undone') }))
                .catch((e) => toast({ text: errorText(t, e).message, tone: 'critical' })),
          });
        }}
      />
      <WithdrawDialog
        line={taking}
        onClose={() => setTaking(null)}
        lines={lines}
        now={now}
        onDone={(id) => {
          focusLine.current = id;
          toast({ text: t('standing.withdraw.toast') });
        }}
      />
    </Card>
  );
}

// ---------------------------------------------------------------- one line

function LineRow({
  l,
  now,
  language,
  title,
  onTake,
}: {
  l: StandingLineView;
  now: number;
  language: string;
  title: string;
  onTake: () => void;
}) {
  const { t } = useTranslation();
  const state = standingLineState(toLine(l), now);
  const end = dateText(Date.parse(l.endsAt), language);
  const fadeStart = dateText(Date.parse(l.occurredAt) + l.holdDays * DAY, language);
  const happened = formatRelative(l.occurredAt, language);
  const by = (
    l.kind === 'manual'
      ? t('standing.history.byManual', { name: l.actor, when: formatRelative(l.at, language) })
      : t('standing.history.by', { name: l.actor, when: formatRelative(l.at, language), happened })
  ).replace(/\s+/g, ' ');
  const status =
    state.state === 'withdrawn' && l.withdrawn
      ? l.withdrawn.by
        ? t('standing.history.withdrawn', {
            name: l.withdrawn.by,
            when: formatRelative(l.withdrawn.at, language),
            why: t(`standing.history.why.${l.withdrawn.why}`),
          })
        : t('standing.history.withdrawnNobody', {
            when: formatRelative(l.withdrawn.at, language),
            why: t(`standing.history.why.${l.withdrawn.why}`),
          })
      : l.points === 0
        ? t('standing.history.zero')
        : state.state === 'gone'
          ? t('standing.history.gone', { end })
          : state.state === 'fading'
            ? t('standing.history.fading', {
                now: Math.abs(Math.round(state.counts)),
                points: Math.abs(l.points),
                end,
              })
            : t('standing.history.full', { until: fadeStart, end });
  return (
    <li data-standing-line={l.id} tabIndex={-1} className="flex gap-3 py-3 outline-none">
      <span className="pt-0.5">
        <MarkSwatch shape={l.kind === 'manual' ? 'manual' : 'signal'} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span className="text-sm font-medium">{title}</span>
          <span
            className="text-sm tabular-nums"
            aria-label={t('standing.signal.points', { count: Math.abs(l.points) })}
          >
            {signed(l.points)}
          </span>
        </div>
        <span className="text-xs text-muted text-pretty">{by}</span>
        {l.note ? (
          <span className="text-xs text-muted text-pretty">
            {t('standing.history.note', { note: l.note })}
          </span>
        ) : null}
        <span className="text-xs text-muted text-pretty">{status}</span>
        {l.withdrawn?.note && l.withdrawn.note !== l.note ? (
          <span className="text-xs text-muted text-pretty">
            {t('standing.history.withdrawnNote', { note: l.withdrawn.note })}
          </span>
        ) : null}
        <div className="flex flex-wrap gap-x-2">
          {l.kind === 'signal' && l.signal ? (
            <Link
              to="/signals"
              search={{ signal: l.signal }}
              className="inline-flex min-h-8 items-center rounded-md text-xs font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
            >
              {t('standing.history.openSignal')}
            </Link>
          ) : null}
          {l.kind === 'manual' && !l.withdrawn ? (
            <Button variant="ghost" onClick={onTake}>
              {t('standing.history.takeBack')}
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

// ------------------------------------------------------------------ dialogs

function AdjustDialog({
  open,
  onOpenChange,
  d,
  name,
  lines,
  now,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  d: PersonStanding;
  name: string;
  lines: StandingLine[];
  now: number;
  onDone: (line: number) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [way, setWay] = useState<'lower' | 'raise'>('lower');
  const [points, setPoints] = useState(10);
  const [note, setNote] = useState('');
  const pointsBad = !Number.isInteger(points) || points < 1 || points > STANDING_MAX_ADJUST;
  const noteText = note.replace(/\s+/g, ' ').trim();
  const noteBad = noteText.length < 3;
  const delta = way === 'lower' ? -points : points;
  const from = standingAt(lines, now);
  const to = pointsBad
    ? from
    : standingAt(
        [
          ...lines,
          {
            id: -1,
            origin: d.person.id,
            points: delta,
            at: now,
            occurredAt: now,
            holdDays: d.settings.holdDays,
            fadeDays: d.settings.fadeDays,
            withdrawnAt: null,
          },
        ],
        now,
      );
  const save = useMutation({
    mutationFn: () =>
      api<{ line: { id: number } }>(`/api/standing/${d.person.id}/adjust`, {
        method: 'POST',
        body: { points: delta, note: noteText },
      }),
    onSuccess: async (r) => {
      await client.invalidateQueries({ queryKey: ['standing'] });
      onOpenChange(false);
      setNote('');
      onDone(r.line.id);
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('standing.adjust.title', { name })}
      description={t('standing.adjust.body')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pointsBad && !noteBad) save.mutate();
        }}
      >
        <Choice
          label={t('standing.adjust.direction')}
          value={way}
          onChange={setWay}
          options={[
            ['lower', t('standing.adjust.lower')],
            ['raise', t('standing.adjust.raise')],
          ]}
        />
        <NumberField
          label={t('standing.adjust.points')}
          value={points}
          min={1}
          max={STANDING_MAX_ADJUST}
          invalid={pointsBad}
          onChange={setPoints}
        />
        <TextField
          label={t('standing.adjust.note')}
          help={t('standing.adjust.noteHelp')}
          value={note}
          maxLength={STANDING_MAX_NOTE}
          onChange={(e) => setNote(e.target.value)}
          data-autofocus
        />
        <p className="min-h-5 text-sm text-muted" aria-live="polite">
          {pointsBad
            ? null
            : from === to
              ? t('standing.adjust.previewSame', { from })
              : t('standing.adjust.preview', { from, to })}
        </p>
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            {t('ui.common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={save.isPending} disabled={pointsBad || noteBad}>
            {t('standing.adjust.save')}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function WithdrawDialog({
  line,
  onClose,
  lines,
  now,
  onDone,
}: {
  line: StandingLineView | null;
  onClose: () => void;
  lines: StandingLine[];
  now: number;
  onDone: (id: number) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const from = standingAt(lines, now);
  const to = line
    ? standingAt(
        lines.map((l) => (l.id === line.id ? { ...l, withdrawnAt: now } : l)),
        now,
      )
    : from;
  const take = useMutation({
    mutationFn: (id: number) =>
      api(`/api/standing/lines/${id}/withdraw`, { method: 'POST', body: { note: note.trim() || undefined } }),
    onSuccess: async (_r, id) => {
      await client.invalidateQueries({ queryKey: ['standing'] });
      onClose();
      setNote('');
      onDone(id);
    },
    onError: (e) => {
      onClose();
      toast({ text: errorText(t, e).message, tone: 'critical' });
    },
  });
  return (
    <Dialog
      open={line !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('standing.withdraw.title')}
      description={t('standing.withdraw.body', { from, to })}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (line) take.mutate(line.id);
        }}
      >
        <TextField
          label={t('standing.withdraw.note')}
          value={note}
          maxLength={STANDING_MAX_NOTE}
          onChange={(e) => setNote(e.target.value)}
          data-autofocus
        />
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" type="button" onClick={onClose}>
            {t('ui.common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={take.isPending}>
            {t('standing.withdraw.confirm')}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

// -------------------------------------------------------- in a signal's drawer

/**
 * What confirming a signal would do to its person's standing, said before it is done; and once it is
 * confirmed, what it counts now. Quiet when the answer is not known: the buttons work without it.
 */
export function SignalStandingNote({ id, status }: { id: number; status: string }) {
  const { t, i18n } = useTranslation();
  const q = useQuery({
    queryKey: ['standing', 'preview', id, status],
    queryFn: () => api<PreviewData>(`/api/standing/preview?signal=${id}`),
    staleTime: 10_000,
  });
  const p = q.data;
  if (!p) return null;
  const points = (n: number) => t('standing.signal.points', { count: n });
  const open = (
    <Link
      to="/people"
      search={{ person: p.person.id }}
      className="inline-flex min-h-8 items-center self-start rounded-md text-sm font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      {t('standing.signal.open')}
    </Link>
  );
  if (status === 'confirmed' || p.counted) {
    if (!p.counted) return null;
    const n = Math.abs(p.counted.points);
    return (
      <div className="flex flex-col">
        <p className="text-sm text-muted text-pretty">
          {n === 0
            ? t('standing.signal.countedFree')
            : t('standing.signal.counted', {
                points: points(n),
                name: p.person.name,
                end: dateText(Date.parse(p.counted.endsAt), i18n.language),
              })}
        </p>
        {open}
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <p className="text-sm text-muted text-pretty">
        {p.weight === 0
          ? t('standing.signal.confirmFree')
          : t('standing.signal.confirmCost', {
              points: points(p.weight),
              name: p.person.name,
              from: p.from,
              to: p.to,
              hold: p.holdDays,
              fade: p.fadeDays,
            })}
      </p>
      {open}
    </div>
  );
}

/** From a person's page to where the weights are edited. */
function WeightsLink() {
  const { t } = useTranslation();
  return (
    <Link
      to="/signals"
      search={{ view: 'detections' }}
      className="inline-flex min-h-8 items-center self-start rounded-md text-sm font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      {t('standing.settings.edit')}
    </Link>
  );
}

// ------------------------------------------------------------------ settings

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** From these values on, saving asks first: a weight this high, or a fade this short, is rarely meant. */
const EXTREME_WEIGHT = 40;
const EXTREME_FADE = 7;

/** What each kind of signal weighs, and how long a movement lasts. Saved settings apply to what is confirmed from then on. */
export function StandingSettingsCard() {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['standing', 'settings'],
    queryFn: () => api<{ settings: StandingSettingsData }>('/api/standing/settings'),
    staleTime: 30_000,
  });
  const failed = useLoadError(q);
  if (q.isError && !q.data)
    return (
      <InlineError
        {...loadError(t, 'standing.errors.load', failed.error ?? q.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!q.data) return <Skeleton className="h-64 rounded-[var(--radius-card)]" />;
  return <SettingsForm settings={q.data.settings} />;
}

function SettingsForm({ settings }: { settings: StandingSettingsData }) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const [draft, setDraft] = useState(settings);
  const bad = (v: number, min: number, max: number) => !Number.isInteger(v) || v < min || v > max;
  const weightBad = RULE_IDS.some((id) => bad(draft.weights[id], 0, 50));
  const holdBad = bad(draft.holdDays, 0, 365);
  const fadeBad = bad(draft.fadeDays, 1, 730);
  const keepBad = bad(draft.keepDays, 30, 1825);
  const save = useMutation({
    mutationFn: () => api('/api/standing/settings', { method: 'PUT', body: draft }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['standing'] });
      toast({ text: t('standing.settings.saved') });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  const example = RULE_IDS.find((id) => draft.weights[id] > 0) ?? RULE_IDS[0];
  const sentenceOk = !holdBad && !fadeBad && !weightBad;
  const dirty = !sameJson(draft, settings);
  const [confirming, setConfirming] = useState(false);
  // Values that make one confirmation move standing a lot, or wear off at once: asked about before they are saved.
  const extreme =
    RULE_IDS.some((id) => draft.weights[id] >= EXTREME_WEIGHT) ||
    draft.holdDays === 0 ||
    draft.fadeDays < EXTREME_FADE;
  const defaults: StandingSettingsData = {
    weights: { ...DEFAULT_STANDING.weights },
    holdDays: DEFAULT_STANDING.holdDays,
    fadeDays: DEFAULT_STANDING.fadeDays,
    keepDays: DEFAULT_STANDING.keepDays,
  };
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <SectionTitle>{t('standing.settings.title')}</SectionTitle>
      <p className="max-w-3xl text-sm text-muted text-pretty">{t('standing.settings.intro')}</p>
      <div className="grid grid-cols-2 items-end gap-x-4 gap-y-4 sm:flex sm:flex-wrap sm:gap-x-6 [&_label]:whitespace-normal sm:[&_label]:whitespace-nowrap">
        {RULE_IDS.map((id) => (
          <NumberField
            key={id}
            label={t(`signals.rules.${id}.name`)}
            value={draft.weights[id]}
            min={0}
            max={50}
            unit={t('standing.settings.units.points')}
            invalid={bad(draft.weights[id], 0, 50)}
            onChange={(v) => setDraft((s) => ({ ...s, weights: { ...s.weights, [id]: v } }))}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <NumberField
          label={t('standing.settings.hold')}
          help={t('standing.settings.holdHelp')}
          value={draft.holdDays}
          min={0}
          max={365}
          unit={t('standing.settings.units.days')}
          invalid={holdBad}
          onChange={(v) => setDraft((s) => ({ ...s, holdDays: v }))}
        />
        <NumberField
          label={t('standing.settings.fade')}
          help={t('standing.settings.fadeHelp')}
          value={draft.fadeDays}
          min={1}
          max={730}
          unit={t('standing.settings.units.days')}
          invalid={fadeBad}
          onChange={(v) => setDraft((s) => ({ ...s, fadeDays: v }))}
        />
        <NumberField
          label={t('standing.settings.keep')}
          help={t('standing.settings.keepHelp')}
          value={draft.keepDays}
          min={30}
          max={1825}
          unit={t('standing.settings.units.days')}
          invalid={keepBad}
          onChange={(v) => setDraft((s) => ({ ...s, keepDays: v }))}
        />
      </div>
      {sentenceOk ? (
        <p className="max-w-3xl text-sm text-pretty" aria-live="polite">
          {draft.weights[example] === 0
            ? t('standing.settings.sentenceFree', { rule: t(`signals.rules.${example}.name`) })
            : t('standing.settings.sentence', {
                rule: t(`signals.rules.${example}.name`),
                points: draft.weights[example],
                hold: draft.holdDays,
                fade: draft.fadeDays,
                total: draft.holdDays + draft.fadeDays,
              })}
        </p>
      ) : null}
      <p className="max-w-3xl text-xs text-muted text-pretty">{t('standing.settings.applies')}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          variant="primary"
          busy={save.isPending}
          disabled={weightBad || holdBad || fadeBad || keepBad || !dirty}
          onClick={() => (extreme ? setConfirming(true) : save.mutate())}
        >
          {t('standing.settings.save')}
        </Button>
        <Button variant="ghost" disabled={sameJson(draft, defaults)} onClick={() => setDraft(defaults)}>
          {t('standing.settings.defaults')}
        </Button>
        {dirty ? <span className="text-sm text-muted">{t('standing.settings.unsaved')}</span> : null}
      </div>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('standing.settings.extremeTitle')}
        description={t('standing.settings.extremeBody')}
      >
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            {t('ui.common.cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setConfirming(false);
              save.mutate();
            }}
          >
            {t('standing.settings.extremeConfirm')}
          </Button>
        </DialogFooter>
      </Dialog>
    </Card>
  );
}
