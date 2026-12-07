// The form of one rule, in a drawer: when, only if, then, limits, and a test over the last days. The rule reads
// as one sentence above the fields, so what is about to be saved is said before it is.
import { AUTOMATION_TRIGGERS, RULE_IDS, type AutomationTrigger, type RuleId } from '@wardarr/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { errorText } from '../../lib/errors';
import { showInvalid } from '../SaveBar';
import { Columns } from '../charts';
import { useToast } from '../Toast';
import { Button, Checkbox, Choice, InlineError, NumberField, Select, TextField, Toggle } from '../ui';
import {
  definitionOf,
  draftError,
  draftOf,
  limitsOf,
  sentenceOf,
  sentenceParts,
  tzNow,
  type Channel,
  type Draft,
  type Names,
  type Preview,
  type RuleView,
} from './model';
import { TestResult } from './TestResult';

export const TEST_DAYS = 30;

/** The short date of day `i` of `n` ending today. */
const dayLabel = (i: number, n: number, lang: string) =>
  new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(
    new Date(Date.now() - (n - 1 - i) * 86_400_000),
  );

export function RuleForm({
  rule,
  start,
  people,
  channels,
  onDone,
  onDelete,
  onDirty,
}: {
  /** The rule being edited; none for a new one. */
  rule: RuleView | null;
  /** The draft a new rule starts from (a template, or empty). */
  start: Draft;
  people: Array<{ id: number; name: string }>;
  channels: Channel[];
  onDone: () => void;
  onDelete?: () => void;
  /** Whether the draft differs from what it started as, so closing the drawer can ask first. */
  onDirty?: (dirty: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(rule ? draftOf(rule) : start);
  const [shown, setShown] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const [first] = useState(() => JSON.stringify(draft));
  const dirty = JSON.stringify(draft) !== first;
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const names: Names = useMemo(
    () => ({
      people: new Map(people.map((p) => [p.id, p.name])),
      channels: new Map(channels.map((c) => [c.id, c.name])),
    }),
    [people, channels],
  );
  const definition = definitionOf(draft);
  const parts = sentenceParts(t, i18n.language, definition, names);
  const problem = draftError(draft);
  const streams = draft.trigger === 'streamStarted';

  const test = useMutation({
    mutationFn: () =>
      api<Preview>('/api/automations/preview', {
        method: 'POST',
        body: { definition, limits: limitsOf(draft), days: TEST_DAYS, tz: tzNow(), ruleId: rule?.id },
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['automations'] }),
  });
  useEffect(() => {
    if (test.data) result.current?.scrollIntoView({ block: 'center' });
  }, [test.data]);
  const save = useMutation({
    mutationFn: () =>
      api<RuleView>(rule ? `/api/automations/${rule.id}` : '/api/automations', {
        method: rule ? 'PUT' : 'POST',
        body: { name: draft.name, definition, limits: limitsOf(draft) },
      }),
    onSuccess: (saved) => {
      void client.invalidateQueries({ queryKey: ['automations'] });
      // A rule that was on and can reach a player is back to watching until it is tried and confirmed again.
      const back = rule?.mode === 'act' && saved.mode !== 'act';
      toast({
        text: t(
          back
            ? 'automations.toast.savedBack'
            : rule
              ? 'automations.toast.saved'
              : 'automations.toast.created',
        ),
      });
      onDone();
    },
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    test.reset();
    save.reset();
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const toggleIn = <T,>(list: T[], item: T) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
  const error = save.error ? errorText(t, save.error) : null;
  // Why the test cannot run yet (the name is not needed to try a rule), said next to its button.
  const why =
    draft.message && !draft.text.trim()
      ? t('automations.form.needsText')
      : draft.end && !draft.reason.trim()
        ? t('automations.form.needsReason')
        : null;
  const missing = people.filter((p) => !draft.people.includes(p.id));

  return (
    <form
      ref={form}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        setShown(true);
        if (!problem) save.mutate();
        // The field that stops the save is shown and given the focus, wherever in the form it is.
        else setTimeout(() => showInvalid(form.current), 0);
      }}
      noValidate
    >
      <div className="flex flex-col gap-1" aria-live="polite">
        <p className="text-sm text-muted">{t('automations.sentence.title')}</p>
        <p className="text-base font-medium text-pretty">{sentenceOf(t, i18n.language, definition, names)}</p>
      </div>

      <TextField
        label={t('automations.form.name')}
        help={t('automations.form.nameHelp')}
        value={draft.name}
        maxLength={80}
        onChange={(e) => set('name', e.target.value)}
        error={shown && !draft.name.trim() ? t('automations.form.errors.name') : undefined}
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-semibold">{t('automations.form.when')}</legend>
        <Select
          label={t('automations.form.whenLabel')}
          value={draft.trigger}
          onChange={(v) => set('trigger', v as AutomationTrigger)}
          options={AUTOMATION_TRIGGERS.map((id) => [id, t(`automations.form.trigger.${id}`)])}
        />
        <p className="text-sm text-muted text-pretty">{t(`automations.form.triggerHelp.${draft.trigger}`)}</p>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-1 text-sm font-semibold">{t('automations.form.only')}</legend>
        {streams ? (
          <>
            <Choice
              label={t('automations.form.delivery')}
              value={draft.delivery}
              onChange={(v) => set('delivery', v)}
              options={[
                ['any', t('automations.form.deliveryOptions.any')],
                ['converted', t('automations.form.deliveryOptions.converted')],
                ['direct', t('automations.form.deliveryOptions.direct')],
              ]}
            />
            <div className="flex flex-wrap gap-x-6 gap-y-4">
              <NumberField
                label={t('automations.form.minPerson')}
                help={t('automations.form.minPersonHelp')}
                value={draft.minPerson}
                min={1}
                max={20}
                onChange={(v) => set('minPerson', v)}
              />
              <NumberField
                label={t('automations.form.minServer')}
                value={draft.minServer}
                min={1}
                max={100}
                onChange={(v) => set('minServer', v)}
              />
            </div>
            <Toggle
              label={t('automations.form.hoursToggle')}
              help={t('automations.form.hoursHelp')}
              checked={draft.hoursOn}
              onChange={(v) => set('hoursOn', v)}
            />
            {draft.hoursOn ? (
              <div className="flex flex-wrap gap-x-6 gap-y-4">
                <NumberField
                  label={t('automations.form.from')}
                  value={draft.from}
                  min={0}
                  max={23}
                  unit={t('automations.form.hourUnit')}
                  onChange={(v) => set('from', v)}
                />
                <NumberField
                  label={t('automations.form.to')}
                  value={draft.to}
                  min={0}
                  max={23}
                  unit={t('automations.form.hourUnit')}
                  onChange={(v) => set('to', v)}
                />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium" id="auto-signals">
                {t('automations.form.signals')}
              </span>
              <div role="group" aria-labelledby="auto-signals" className="flex flex-col gap-1.5">
                {RULE_IDS.map((id) => (
                  <Checkbox
                    key={id}
                    label={t(`signals.rules.${id}.name`)}
                    checked={draft.signals.includes(id)}
                    onChange={() => set('signals', toggleIn<RuleId>(draft.signals, id))}
                  />
                ))}
              </div>
              <span className="text-sm text-muted">{t('automations.form.signalsHelp')}</span>
            </div>
            <Choice
              label={t('automations.form.minConfidence')}
              value={draft.minConfidence}
              onChange={(v) => set('minConfidence', v)}
              options={[
                ['low', t('automations.form.confidence.low')],
                ['medium', t('automations.form.confidence.medium')],
                ['high', t('automations.form.confidence.high')],
              ]}
            />
          </>
        )}
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">{t('automations.form.people')}</span>
          {draft.people.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {draft.people.map((id) => {
                const name = names.people.get(id) ?? `#${id}`;
                return (
                  <li key={id}>
                    <Button
                      variant="secondary"
                      aria-label={t('automations.form.peopleRemove', { name })}
                      onClick={() =>
                        set(
                          'people',
                          draft.people.filter((p) => p !== id),
                        )
                      }
                    >
                      {name} <span aria-hidden>×</span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {missing.length > 0 && draft.people.length < 50 ? (
            <Select
              label={t('automations.form.peopleAdd')}
              value=""
              onChange={(v) => v && set('people', [...draft.people, Number(v)])}
              options={[['', '–'], ...missing.map((p): [string, string] => [String(p.id), p.name])]}
            />
          ) : null}
          <span className="text-sm text-muted">{t('automations.form.peopleHelp')}</span>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-1 text-sm font-semibold">{t('automations.form.then')}</legend>
        <Toggle
          wide
          label={t('automations.form.notify')}
          checked={draft.notify}
          onChange={(v) => set('notify', v)}
        />
        {draft.notify ? (
          <div className="flex flex-col gap-1.5 pl-1">
            {channels.length === 0 ? (
              <p className="text-sm text-muted">
                {t('automations.form.notifyNone')}{' '}
                <Link to="/settings" className="text-accent underline underline-offset-2">
                  {t('ui.tabs.settings')}
                </Link>
              </p>
            ) : (
              <>
                <span className="text-sm font-medium" id="auto-channels">
                  {t('automations.form.notifyWhere')}
                </span>
                <div role="group" aria-labelledby="auto-channels" className="flex flex-col gap-1.5">
                  {channels.map((c) => (
                    <Checkbox
                      key={c.id}
                      label={c.name}
                      checked={draft.channels.includes(c.id)}
                      onChange={() => set('channels', toggleIn(draft.channels, c.id))}
                    />
                  ))}
                </div>
                <span className="text-sm text-muted">{t('automations.form.notifyAll')}</span>
              </>
            )}
          </div>
        ) : null}
        <Toggle
          wide
          label={t('automations.form.message')}
          help={draft.end ? t('automations.form.bothActions') : undefined}
          disabled={draft.end}
          checked={draft.message}
          onChange={(v) => set('message', v)}
        />
        {draft.message ? (
          <TextField
            label={t('automations.form.messageText')}
            help={t('automations.form.messageHelp')}
            value={draft.text}
            maxLength={200}
            onChange={(e) => set('text', e.target.value)}
            error={
              shown && draft.message && !draft.text.trim() ? t('automations.form.errors.text') : undefined
            }
          />
        ) : null}
        <Toggle
          wide
          label={t('automations.form.end')}
          help={draft.message ? t('automations.form.bothActions') : undefined}
          disabled={draft.message}
          checked={draft.end}
          onChange={(v) => set('end', v)}
        />
        {draft.end ? (
          <div className="flex flex-col gap-3">
            <TextField
              label={t('automations.form.endReason')}
              help={t('automations.form.endHelp')}
              value={draft.reason}
              maxLength={200}
              onChange={(e) => set('reason', e.target.value)}
              error={
                shown && draft.end && !draft.reason.trim() ? t('automations.form.errors.reason') : undefined
              }
            />
            {draft.trigger === 'signalRaised' ? (
              <Toggle
                wide
                label={t('automations.form.allowLow')}
                help={t('automations.form.allowLowHelp')}
                checked={draft.allowLow}
                onChange={(v) => set('allowLow', v)}
              />
            ) : null}
          </div>
        ) : null}
        {!draft.notify && !draft.message && !draft.end ? (
          <p className="text-sm text-muted text-pretty">{t('automations.form.noActions')}</p>
        ) : null}
        {!streams && (draft.message || draft.end) ? (
          <p className="text-sm text-muted text-pretty">{t('automations.form.target')}</p>
        ) : null}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-semibold">{t('automations.form.limits')}</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-4">
          <NumberField
            label={t('automations.form.cooldown')}
            value={draft.cooldownMin}
            min={1}
            max={10080}
            unit={t('automations.form.minutes')}
            onChange={(v) => set('cooldownMin', v)}
          />
          <NumberField
            label={t('automations.form.perDay')}
            value={draft.maxPerDay}
            min={1}
            max={200}
            unit={t('automations.form.times')}
            onChange={(v) => set('maxPerDay', v)}
          />
        </div>
        <p className="text-sm text-muted text-pretty">{t('automations.form.limitsHelp')}</p>
      </fieldset>

      {/* The result is below the fields: it is brought into view when it arrives (it is also announced). */}
      <div ref={result} className="flex scroll-mb-40 flex-col gap-5">
        {test.data ? (
          <TestResult r={test.data} trigger={draft.trigger} />
        ) : test.isError ? (
          <InlineError
            {...errorText(t, test.error)}
            message={t('automations.errors.test')}
            onRetry={() => test.mutate()}
          />
        ) : null}
        {test.data ? (
          <Columns
            label={t('automations.test.chart', { days: TEST_DAYS })}
            height={72}
            emptyLabel={test.data.perDay.every((n) => n === 0) ? t('automations.test.chartEmpty') : undefined}
            data={test.data.perDay.map((n, i) => ({
              key: String(i),
              label: dayLabel(i, test.data.perDay.length, i18n.language),
              parts: [{ tone: 'accent', value: n, label: t('automations.chart.watched') }],
            }))}
          />
        ) : null}
      </div>

      {error ? <InlineError message={t('automations.errors.save')} next={error.message} /> : null}
      {rule && !rule.tested && rule.reaches ? (
        <p className="text-sm text-muted text-pretty">{t('automations.form.untested')}</p>
      ) : null}
      {/* The rule stays in view beside the buttons: what Save and Test act on is what it says. */}
      <div className="sticky -bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 -mx-5 -mb-[calc(1rem+env(safe-area-inset-bottom))] flex flex-col gap-2 border-t border-border bg-surface px-5 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        {/* What it does comes first: on a narrow screen the end of a long rule is what gets cut. */}
        <p className="line-clamp-2 text-sm font-medium text-pretty">
          {t('automations.form.then')}: {parts.then}
        </p>
        <p className="line-clamp-2 text-sm text-pretty text-muted">
          {t('automations.form.when')}: {parts.what}
          {parts.conditions}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            busy={test.isPending}
            disabled={why !== null}
            aria-describedby={why ? 'auto-test-why' : undefined}
            onClick={() => test.mutate()}
          >
            {test.isPending ? t('automations.form.testing') : t('automations.form.test', { days: TEST_DAYS })}
          </Button>
          <Button type="submit" variant="primary" busy={save.isPending}>
            {save.isPending ? t('automations.form.saving') : t('automations.form.save')}
          </Button>
          {rule && onDelete ? (
            <Button type="button" variant="ghost" onClick={onDelete}>
              {t('ui.common.delete')}
            </Button>
          ) : null}
        </div>
        {why ? (
          <p id="auto-test-why" className="text-sm text-muted">
            {why}
          </p>
        ) : null}
      </div>
    </form>
  );
}
