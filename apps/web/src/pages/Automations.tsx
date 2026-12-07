// People › Automations: rules that tell you, message a player or end a stream when something happens.
// A rule reads as one sentence. A new rule only watches (it writes what it would have done to the log);
// turning it on is a decision, and for a rule that can reach a player it comes after a test on the last
// days. The page leads with what the rules did, then the rules, then the log. Admins only.
import { reachesPlayers } from '@wardarr/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Columns, type ColumnDatum } from '../components/charts';
import { PageHeader, SectionRule } from '../components/dash';
import { ConfirmDialog, Dialog, DialogFooter } from '../components/Dialog';
import { Drawer } from '../components/Drawer';
import { RuleForm, TEST_DAYS } from '../components/automations/RuleForm';
import { TestResult } from '../components/automations/TestResult';
import {
  dayName,
  EMPTY_DRAFT,
  sentenceOf,
  TEMPLATE_IDS,
  templateDraft,
  tzNow,
  type Channel,
  type Draft,
  type Names,
  type Overview,
  type Preview,
  type RuleView,
  type RunView,
} from '../components/automations/model';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  ListCard,
  listRow,
  NumberField,
  PlusIcon,
  Select,
  Skeleton,
  Toggle,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';

type Mode = 'off' | 'watch' | 'act';

export function AutomationsPage() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const tz = tzNow();
  const q = useQuery<Overview>({
    queryKey: ['automations', tz],
    queryFn: () => api<Overview>(`/api/automations?tz=${tz}`),
    staleTime: 15_000,
  });
  const failed = useLoadError(q);
  const channelsQ = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ channels: Array<Channel & { enabled: boolean }> }>('/api/notifications'),
    staleTime: 60_000,
  });
  const peopleQ = useQuery({
    queryKey: ['people', 'list', 30],
    queryFn: () => api<{ people: Array<{ id: number; name: string }> }>('/api/people?days=30'),
    staleTime: 60_000,
  });
  const channels = useMemo(
    () => (channelsQ.data?.channels ?? []).filter((c) => c.enabled).map((c) => ({ id: c.id, name: c.name })),
    [channelsQ.data],
  );
  const people = useMemo(
    () => (peopleQ.data?.people ?? []).map((p) => ({ id: p.id, name: p.name })),
    [peopleQ.data],
  );
  const names: Names = useMemo(
    () => ({
      people: new Map(people.map((p) => [p.id, p.name])),
      channels: new Map(channels.map((c) => [c.id, c.name])),
    }),
    [people, channels],
  );

  // The drawer: a rule being edited, or a new one (from a template or from nothing).
  const [editing, setEditing] = useState<{ rule: RuleView | null; start: Draft } | null>(null);
  const [adding, setAdding] = useState(false);
  const [turnOn, setTurnOn] = useState<RuleView | null>(null);
  const [removing, setRemoving] = useState<RuleView | null>(null);
  const [revert, setRevert] = useState(0);
  const [askMaster, setAskMaster] = useState(false);
  // The drawer's form tells whether it holds unsaved changes; closing it then asks first.
  const [dirty, setDirty] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const onDirty = useCallback((d: boolean) => setDirty(d), []);

  const refresh = () => void client.invalidateQueries({ queryKey: ['automations'] });
  const mode = useMutation({
    mutationFn: (v: { id: number; mode: Mode; confirm?: boolean; version?: string }) =>
      api<RuleView>(`/api/automations/${v.id}/mode`, {
        method: 'POST',
        body: { mode: v.mode, confirm: v.confirm, hash: v.version },
      }),
    onSuccess: (rule) => {
      refresh();
      toast({ text: t(`automations.toast.${rule.mode}`) });
    },
    onError: (e) => {
      setRevert((n) => n + 1);
      toast({ text: errorText(t, e).message, tone: 'critical' });
    },
  });
  const master = useMutation({
    mutationFn: (enabled: boolean) => api('/api/automations/settings', { method: 'PUT', body: { enabled } }),
    onSuccess: (_d, enabled) => {
      refresh();
      toast({ text: t(`automations.toast.master.${enabled ? 'on' : 'off'}`) });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/automations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      setRemoving(null);
      setEditing(null);
      toast({ text: t('automations.toast.deleted') });
    },
  });

  if (failed.error && !q.data)
    return (
      <InlineError
        {...loadError(t, 'automations.errors.load', failed.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!q.data)
    return (
      <div aria-busy>
        <span role="status" className="sr-only">
          {t('automations.loading')}
        </span>
        <Skeleton className="h-96 rounded-[var(--radius-card)]" />
      </div>
    );
  const data = q.data;
  const on = data.settings.enabled;
  const acted = data.days.reduce((n, d) => n + d.counts[0], 0);
  const actingRules = data.rules.filter((r) => r.mode === 'act');
  const acting = actingRules.length;
  // The rules that will act again, by name: three at most, then how many more.
  const actingNames = [
    ...actingRules.slice(0, 3).map((r) => r.name),
    ...(acting > 3 ? [t('automations.master.confirm.more', { count: acting - 3 })] : []),
  ].join(', ');
  const pick = (m: Mode, rule: RuleView): boolean => {
    // A rule that can reach a player is turned on in a dialog that shows what it would have done.
    if (m === 'act' && reachesPlayers(rule.definition)) {
      setTurnOn(rule);
      return false;
    }
    mode.mutate({ id: rule.id, mode: m });
    return true;
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        intro={t('automations.intro')}
        title={t('ui.tabs.automations')}
        actions={
          <Toggle
            wide
            label={t('automations.master.label')}
            checked={on}
            // Coming back on lets every rule in Act act again: that is asked first.
            onChange={(v) => (v && acting > 0 ? setAskMaster(true) : master.mutate(v))}
            disabled={master.isPending}
          />
        }
      />

      {!on && data.rules.length === 0 ? (
        <p className="max-w-3xl text-sm text-muted text-pretty" role="status">
          {t('automations.lead.off')} {t('automations.master.offNote')}
        </p>
      ) : null}

      {data.rules.length === 0 ? (
        <Card className="flex flex-col gap-4">
          <EmptyState title={t('automations.lead.none')} body={t('automations.lead.noneNote')} />
          <Templates onPick={(draft) => setEditing({ rule: null, start: draft })} />
        </Card>
      ) : (
        <>
          <Lead data={data} acted={acted} on={on} />
          <section className="flex flex-col gap-3">
            <SectionRule
              action={
                <Button onClick={() => setAdding(true)}>
                  <PlusIcon />
                  {t('automations.rules.add')}
                </Button>
              }
            >
              {t('automations.rules.title')}
            </SectionRule>
            <ListCard>
              <ul>
                {data.rules.map((rule) => (
                  <li key={rule.id} className={`${listRow} border-t border-border first:border-t-0`}>
                    <RuleRow
                      rule={rule}
                      days={data.days.map((d) => d.day)}
                      names={names}
                      lang={i18n.language}
                      on={on}
                      revert={revert}
                      onMode={(m) => pick(m, rule)}
                      onEdit={() => setEditing({ rule, start: EMPTY_DRAFT })}
                    />
                  </li>
                ))}
              </ul>
            </ListCard>
            <p className="max-w-3xl text-sm text-muted text-pretty">
              {t('automations.mode.watchHelp')} {t('automations.mode.actHelp')}
            </p>
          </section>
          <Log first={data.runs} rules={data.rules} />
          <Limits data={data} />
        </>
      )}

      <Drawer open={adding} onOpenChange={setAdding} title={t('automations.templates.title')}>
        <Templates
          onPick={(draft) => {
            setAdding(false);
            setEditing({ rule: null, start: draft });
          }}
        />
      </Drawer>
      <Drawer
        open={editing !== null}
        onOpenChange={(o) => {
          if (o) return;
          if (dirty) setDiscarding(true);
          else setEditing(null);
        }}
        title={t(editing?.rule ? 'automations.form.titleEdit' : 'automations.form.titleNew')}
        focusTitle={false}
      >
        {editing ? (
          <RuleForm
            key={editing.rule?.id ?? 'new'}
            rule={editing.rule}
            start={editing.start}
            people={people}
            channels={channels}
            onDone={() => setEditing(null)}
            onDelete={editing.rule ? () => setRemoving(editing.rule) : undefined}
            onDirty={onDirty}
          />
        ) : null}
      </Drawer>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={t('ui.common.discardTitle')}
        body={t('ui.common.discardBody')}
        cancelLabel={t('ui.common.keepEditing')}
        confirmLabel={t('ui.common.discard')}
        danger
        onConfirm={() => {
          setDiscarding(false);
          setEditing(null);
        }}
      />
      <ConfirmDialog
        open={askMaster}
        onOpenChange={setAskMaster}
        title={t('automations.master.confirm.title')}
        body={t('automations.master.confirm.body', { count: acting, names: actingNames })}
        confirmLabel={t('automations.master.confirm.yes')}
        busy={master.isPending}
        onConfirm={() => master.mutate(true, { onSettled: () => setAskMaster(false) })}
      />
      <TurnOn
        rule={turnOn}
        names={names}
        onClose={() => setTurnOn(null)}
        onConfirm={(rule, version) =>
          mode.mutate(
            { id: rule.id, mode: 'act', confirm: true, version },
            { onSuccess: () => setTurnOn(null), onError: () => setTurnOn(null) },
          )
        }
        busy={mode.isPending}
      />
      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('automations.delete.title', { name: removing?.name ?? '' })}
        description={t('automations.delete.body')}
      >
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" data-autofocus onClick={() => setRemoving(null)}>
            {t('ui.common.cancel')}
          </Button>
          <Button
            variant="danger"
            busy={remove.isPending}
            onClick={() => removing && remove.mutate(removing.id)}
          >
            {t('automations.delete.confirm')}
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}

// ------------------------------------------------------------------- lead

function Lead({ data, acted, on }: { data: Overview; acted: number; on: boolean }) {
  const { t, i18n } = useTranslation();
  const days = data.days.length;
  const label = (day: string) => dayName(i18n.language, day);
  const chart: ColumnDatum[] = data.days.map((d) => ({
    key: d.day,
    label: label(d.day),
    parts: [
      { tone: 'accent', value: d.counts[0], label: t('automations.chart.acted') },
      { tone: 'neutral', value: d.counts[1], label: t('automations.chart.watched') },
    ],
  }));
  const idle = data.days.every((d) => d.counts[0] + d.counts[1] === 0);
  return (
    <Card className="flex flex-col gap-3">
      {on ? (
        <p className="text-lg font-medium text-pretty sm:text-xl">
          {t('automations.lead.acted', { count: acted, days })}
        </p>
      ) : (
        <>
          <p className="text-lg font-medium text-pretty text-warning sm:text-xl" role="status">
            {t('automations.lead.off')}
          </p>
          <p className="text-sm text-muted text-pretty">{t('automations.master.offNote')}</p>
          <p className="text-sm text-muted text-pretty">
            {t('automations.lead.acted', { count: acted, days })}
          </p>
        </>
      )}
      <p className="text-sm text-muted">
        {t('automations.lead.state', {
          act: data.rules.filter((r) => r.mode === 'act').length,
          total: data.rules.length,
          watch: data.rules.filter((r) => r.mode === 'watch').length,
          off: data.rules.filter((r) => r.mode === 'off').length,
        })}
        {data.dropped > 0 ? ` ${t('automations.lead.dropped', { count: data.dropped })}` : ''}
      </p>
      <div className={on ? '' : 'opacity-50'}>
        <Columns
          data={chart}
          height={96}
          legend
          label={t('automations.chart.label', { days })}
          emptyLabel={idle ? t('automations.chart.empty') : undefined}
        />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ rules

/** What a rule that reaches a player can do, for the marker on its row and the turn-on dialog. */
function reachKind(rule: RuleView): 'message' | 'end' | 'both' {
  const kinds = rule.definition.actions.map((a) => a.kind);
  return kinds.includes('end') ? (kinds.includes('message') ? 'both' : 'end') : 'message';
}

function RuleRow({
  rule,
  days,
  names,
  lang,
  on,
  revert,
  onMode,
  onEdit,
}: {
  rule: RuleView;
  days: string[];
  names: Names;
  lang: string;
  /** The master switch: off, the row is dimmed, as nothing acts. */
  on: boolean;
  revert: number;
  onMode: (m: Mode) => boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const sum = rule.perDay.reduce((s, d) => [s[0] + d[0], s[1] + d[1], s[2] + d[2]], [0, 0, 0]);
  const strip: ColumnDatum[] = days.map((day, i) => ({
    key: day,
    label: dayName(lang, day),
    parts: [
      { tone: 'accent', value: rule.perDay[i]?.[0] ?? 0, label: t('automations.chart.acted') },
      { tone: 'neutral', value: rule.perDay[i]?.[1] ?? 0, label: t('automations.chart.watched') },
    ],
  }));
  return (
    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px_auto] md:items-center">
      <div className={`flex min-w-0 flex-col gap-1 ${on ? '' : 'opacity-60'}`}>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
          {rule.name}
          {rule.reaches && rule.mode === 'act' ? (
            <Badge tone="warning">{t(`automations.rules.reaches.${reachKind(rule)}`)}</Badge>
          ) : null}
        </p>
        <p className="text-sm text-muted text-pretty">{sentenceOf(t, lang, rule.definition, names)}</p>
        <p className="text-sm text-muted">
          {rule.lastAt
            ? t('automations.rules.last', { when: formatRelative(rule.lastAt, lang) })
            : t('automations.rules.never')}{' '}
          <span className="sr-only">
            {t('automations.rules.strip', {
              days: days.length,
              acted: sum[0],
              watched: sum[1],
              held: sum[2],
            })}
          </span>
        </p>
      </div>
      <div className={`min-w-0 ${on ? '' : 'opacity-60'}`}>
        <Columns
          data={strip}
          height={56}
          label={t('automations.rules.stripLabel', { name: rule.name, days: days.length })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        <Choice<Mode>
          label={t('automations.mode.label', { name: rule.name })}
          hideLabel
          value={rule.mode}
          revert={revert}
          onChange={onMode}
          options={[
            ['off', t('automations.mode.off')],
            ['watch', t('automations.mode.watch')],
            ['act', t('automations.mode.act')],
          ]}
        />
        <Button
          variant="ghost"
          onClick={onEdit}
          aria-label={t('automations.rules.editNamed', { name: rule.name })}
        >
          {t('automations.rules.edit')}
        </Button>
      </div>
    </div>
  );
}

function Templates({ onPick }: { onPick: (d: Draft) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <ul className="grid gap-2 sm:grid-cols-2">
        {TEMPLATE_IDS.map((id) => (
          <li key={id}>
            <button
              type="button"
              onClick={() => onPick(templateDraft(t, id))}
              className="flex h-full w-full flex-col gap-0.5 rounded-lg border border-border bg-surface-2 px-4 py-3 text-left hover:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
            >
              <span className="text-sm font-medium">{t(`automations.templates.${id}.name`)}</span>
              <span className="text-sm text-muted">{t(`automations.templates.${id}.hint`)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div>
        <Button variant="ghost" onClick={() => onPick({ ...EMPTY_DRAFT })}>
          {t('automations.templates.scratch')}
        </Button>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- turn on

/** Turning on a rule that can reach a player: what it says, what it would have done, and a plain yes. */
function TurnOn({
  rule,
  names,
  onClose,
  onConfirm,
  busy,
}: {
  rule: RuleView | null;
  names: Names;
  onClose: () => void;
  onConfirm: (rule: RuleView, version: string) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={rule !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('automations.act.title', { name: rule?.name ?? '' })}
      description={t('automations.act.lead', { days: TEST_DAYS })}
      wide
    >
      {rule ? (
        <TurnOnBody
          key={rule.id}
          rule={rule}
          names={names}
          onClose={onClose}
          onConfirm={onConfirm}
          busy={busy}
        />
      ) : null}
    </Dialog>
  );
}

function TurnOnBody({
  rule,
  names,
  onClose,
  onConfirm,
  busy,
}: {
  rule: RuleView;
  names: Names;
  onClose: () => void;
  onConfirm: (rule: RuleView, version: string) => void;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const what = reachKind(rule);
  const test = useMutation({
    mutationFn: () =>
      api<Preview>('/api/automations/preview', {
        method: 'POST',
        body: {
          definition: rule.definition,
          limits: rule.limits,
          days: TEST_DAYS,
          tz: tzNow(),
          ruleId: rule.id,
        },
      }),
  });
  const { mutate } = test;
  // Trying it is the first thing the dialog does: nothing is turned on before it was tried as saved.
  useEffect(() => mutate(), [mutate]);
  const result = test.data;
  // A test that covered less than the window (a young install, or one cut at its newest rows) is no test of it.
  const tooShort = !!result && result.coveredDays < TEST_DAYS;
  return (
    <>
      <div className="flex flex-col gap-3">
        <p className="rounded-xl bg-warning-bg p-3 text-sm text-pretty text-warning">
          {t('automations.act.reaches', { what: t(`automations.act.${what}`) })}
        </p>
        <p className="text-base font-medium text-pretty">
          {sentenceOf(t, i18n.language, rule.definition, names)}
        </p>
        <p className="text-sm text-muted text-pretty">
          {t('automations.act.limits', { minutes: rule.limits.cooldownMin, perDay: rule.limits.maxPerDay })}
        </p>
        {result ? (
          <>
            <TestResult r={result} trigger={rule.definition.trigger} />
            {tooShort ? (
              <p className="rounded-xl bg-warning-bg p-3 text-sm text-pretty text-warning" role="alert">
                {t('automations.act.tooShort', {
                  count: result.coveredDays,
                  min: TEST_DAYS,
                  what: t(`automations.act.${what}`),
                })}
              </p>
            ) : null}
          </>
        ) : test.isError ? (
          <InlineError message={t('automations.act.failed')} onRetry={() => mutate()} />
        ) : (
          <p className="text-sm text-muted" role="status">
            {t('automations.act.trying', { days: TEST_DAYS })}
          </p>
        )}
      </div>
      <DialogFooter className="sm:justify-end">
        <Button variant="ghost" data-autofocus onClick={onClose}>
          {t('ui.common.cancel')}
        </Button>
        <Button
          variant="primary"
          busy={busy}
          disabled={!result || tooShort}
          onClick={() => result && onConfirm(rule, result.hash)}
        >
          {t('automations.act.confirm')}
        </Button>
      </DialogFooter>
    </>
  );
}

// -------------------------------------------------------------------- log

/** The log shows this many rows at first: the page is for the rules, the log is what they did lately. */
const FIRST_ROWS = 6;
const TONES = { fired: 'ok', watched: 'info', held: 'neutral' } as const;

function Log({ first, rules }: { first: RunView[]; rules: RuleView[] }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [rule, setRule] = useState('');
  const [more, setMore] = useState<RunView[]>([]);
  const [done, setDone] = useState(false);
  const [shown, setShown] = useState(FIRST_ROWS);
  // One rule's own log: the same list, asked for by rule.
  const only = useQuery({
    queryKey: ['automations', 'runs', rule],
    queryFn: () => api<{ runs: RunView[] }>(`/api/automations/runs?rule=${rule}&limit=25`),
    enabled: rule !== '',
  });
  const all = useMemo(() => {
    const base = rule ? (only.data?.runs ?? []) : first;
    const ids = new Set(base.map((r) => r.id));
    return [...base, ...more.filter((r) => !ids.has(r.id))];
  }, [rule, only.data, first, more]);
  const load = useMutation({
    mutationFn: () =>
      api<{ runs: RunView[] }>(
        `/api/automations/runs?${rule ? `rule=${rule}&` : ''}before=${all[all.length - 1]!.id}&limit=25`,
      ),
    onSuccess: (r) => {
      setMore((m) => [...m, ...r.runs]);
      setShown((n) => n + 10);
      if (r.runs.length < 25) setDone(true);
    },
    onError: () => toast({ text: t('automations.errors.more'), tone: 'critical' }),
  });
  const choose = (v: string) => {
    setRule(v);
    setMore([]);
    setDone(false);
    setShown(FIRST_ROWS);
  };
  const waiting = rule !== '' && only.isPending;
  return (
    <section className="flex flex-col gap-3">
      <SectionRule>{t('automations.log.title')}</SectionRule>
      {rules.length > 1 ? (
        <div className="max-w-xs">
          <Select
            label={t('automations.log.filter')}
            value={rule}
            onChange={choose}
            options={[
              ['', t('automations.log.filterAll')],
              ...rules.map((r): [string, string] => [String(r.id), r.name]),
            ]}
          />
        </div>
      ) : null}
      {only.isError ? (
        <p className="max-w-3xl text-sm text-muted text-pretty">{t('automations.errors.more')}</p>
      ) : all.length === 0 ? (
        waiting ? null : (
          <p className="max-w-3xl text-sm text-muted text-pretty">
            {t(rule ? 'automations.log.filteredEmpty' : 'automations.log.empty')}
          </p>
        )
      ) : (
        <ListCard>
          <ul>
            {all.slice(0, shown).map((run) => (
              <li key={run.id} className={`${listRow} border-t border-border first:border-t-0`}>
                <RunLine run={run} />
              </li>
            ))}
          </ul>
        </ListCard>
      )}
      {all.length > shown || (all.length >= 25 && all.length < 100 && !done) ? (
        <div>
          <Button
            busy={load.isPending}
            onClick={() => (all.length > shown ? setShown((n) => n + 10) : load.mutate())}
          >
            {t('automations.log.more')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

const WORDS: Record<string, string> = { notify: 'notify', message: 'message', end: 'end' };

function RunLine({ run }: { run: RunView }) {
  const { t, i18n } = useTranslation();
  const c = run.cause;
  const cause =
    c.kind === 'stream'
      ? t('automations.log.cause.stream', {
          title: String(c.title ?? ''),
          server: String(c.server ?? ''),
          delivery: t(`automations.delivery.${String(c.delivery ?? 'unknown')}`),
        })
      : t('automations.log.cause.signal', {
          signal: t(`signals.rules.${String(c.rule)}.name`),
          confidence: t(`signals.confidence.${String(c.confidence)}`).toLowerCase(),
        });
  const who = run.person?.name ?? t('automations.log.someone', { account: String(c.user ?? '') });
  const detail =
    run.outcome === 'held'
      ? t('automations.log.heldBecause', { why: t(`automations.log.held.${run.held}`) })
      : run.outcome === 'watched'
        ? t('automations.log.would.lead', {
            list: run.results.length
              ? run.results
                  .map((r) => t(`automations.log.would.${WORDS[String(r.action)] ?? 'none'}`))
                  .join(', ')
              : t('automations.log.would.none'),
          })
        : run.results
            .map((r) =>
              t(`automations.log.result.${String(r.action)}.${String(r.result)}`, {
                server: String(r.server ?? t('automations.log.server')),
                sent: Number(r.sent ?? 0),
                channels: Number(r.channels ?? 0),
              }),
            )
            .join(' ') || t('automations.log.loggedOnly');
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Badge tone={TONES[run.outcome as keyof typeof TONES] ?? 'neutral'}>
          {t(`automations.log.outcome.${run.outcome}`)}
        </Badge>
        <span className="font-medium">{run.ruleName}</span>
        <span className="text-muted">
          {who} · {formatRelative(run.at, i18n.language)}
          {run.count > 1 ? ` · ${t('automations.log.times', { count: run.count })}` : ''}
        </span>
      </p>
      <p className="text-sm text-muted text-pretty">
        {cause} {detail}
      </p>
    </div>
  );
}

// ----------------------------------------------------------------- limits

function Limits({ data }: { data: Overview }) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const [draft, setDraft] = useState(data.settings);
  const dirty = (['perHour', 'endsPerHour', 'keepDays'] as const).some((k) => draft[k] !== data.settings[k]);
  const save = useMutation({
    mutationFn: () =>
      api('/api/automations/settings', {
        method: 'PUT',
        body: { perHour: draft.perHour, endsPerHour: draft.endsPerHour, keepDays: draft.keepDays },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['automations'] });
      toast({ text: t('automations.limits.saved') });
    },
    onError: () => toast({ text: t('automations.errors.settings'), tone: 'critical' }),
  });
  const set = (k: 'perHour' | 'endsPerHour' | 'keepDays', v: number) => setDraft((d) => ({ ...d, [k]: v }));
  return (
    <Disclosure title={t('automations.limits.title')}>
      <p className="max-w-3xl text-sm text-muted text-pretty">
        {t('automations.limits.used', {
          acts: data.used.perHour,
          perHour: data.settings.perHour,
          ends: data.used.endsPerHour,
          endsPerHour: data.settings.endsPerHour,
        })}
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <NumberField
          label={t('automations.limits.perHour')}
          value={draft.perHour}
          min={1}
          max={200}
          onChange={(v) => set('perHour', v)}
        />
        <NumberField
          label={t('automations.limits.endsPerHour')}
          value={draft.endsPerHour}
          min={1}
          max={60}
          onChange={(v) => set('endsPerHour', v)}
        />
        <NumberField
          label={t('automations.limits.keepDays')}
          value={draft.keepDays}
          min={7}
          max={365}
          unit={t('automations.limits.days')}
          onChange={(v) => set('keepDays', v)}
        />
      </div>
      <p className="max-w-3xl text-sm text-muted text-pretty">{t('automations.limits.note')}</p>
      <div>
        <Button variant="primary" busy={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>
          {t('automations.limits.save')}
        </Button>
      </div>
    </Disclosure>
  );
}
