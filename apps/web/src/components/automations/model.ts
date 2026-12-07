// What the Automations page knows about a rule: the shapes the server sends, the form's draft and how it
// becomes a definition, the templates, and the one-line sentence a rule reads as.
import {
  RULE_IDS,
  type AutomationAction,
  type AutomationDefinition,
  type AutomationLimits,
  type AutomationMode,
  type AutomationTrigger,
  type Confidence,
  type DeliveryChoice,
  type RuleId,
} from '@wardarr/core';
import type { TFunction } from 'i18next';
import { formatClock } from '../../lib/format';

export interface RuleView {
  id: number;
  name: string;
  mode: AutomationMode;
  definition: AutomationDefinition;
  limits: AutomationLimits;
  hash: string;
  tested: boolean;
  reaches: boolean;
  actedBy: string | null;
  actedAt: string | null;
  lastAt: string | null;
  perDay: Array<[number, number, number]>;
}

export interface RunView {
  id: number;
  at: string;
  ruleId: number;
  ruleName: string;
  trigger: string;
  person: { id: number; name: string } | null;
  outcome: 'fired' | 'watched' | 'held';
  held: string | null;
  cause: Record<string, unknown>;
  results: Array<Record<string, unknown>>;
  count: number;
}

export interface Settings {
  enabled: boolean;
  perHour: number;
  endsPerHour: number;
  keepDays: number;
}

export interface Overview {
  settings: Settings;
  rules: RuleView[];
  runs: RunView[];
  days: Array<{ day: string; counts: [number, number, number] }>;
  dropped: number;
  used: { perHour: number; endsPerHour: number };
  maxRules: number;
}

export interface Preview {
  hash: string;
  days: number;
  looked: number;
  matched: number;
  wouldFire: number;
  held: { cooldown: number; ruleLimit: number };
  expected: number;
  perDay: number[];
  samples: Array<{ at: string; person: { id: number; name: string } | null; cause: Record<string, unknown> }>;
  coveredFrom: string;
  /** Whole days the test really covered: a rule that reaches a player needs the full window. */
  coveredDays: number;
  partial: boolean;
}

export interface Channel {
  id: string;
  name: string;
}

/** The form's state: flat, so each control edits one field. */
export interface Draft {
  name: string;
  trigger: AutomationTrigger;
  people: number[];
  signals: RuleId[];
  minConfidence: Confidence;
  delivery: DeliveryChoice;
  minPerson: number;
  minServer: number;
  hoursOn: boolean;
  from: number;
  to: number;
  notify: boolean;
  channels: string[];
  message: boolean;
  text: string;
  end: boolean;
  reason: string;
  allowLow: boolean;
  cooldownMin: number;
  maxPerDay: number;
}

/** A day as the charts name it ("Nov 8"): the server's day keys are calendar days, so no time zone moves them. */
export const dayName = (lang: string, day: string): string =>
  new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${day}T12:00:00Z`),
  );

/** Minutes east of UTC now. A rule keeps it as written. */
export const tzNow = (): number => -new Date().getTimezoneOffset();

export const EMPTY_DRAFT: Draft = {
  name: '',
  trigger: 'signalRaised',
  people: [],
  signals: [],
  minConfidence: 'low',
  delivery: 'any',
  minPerson: 1,
  minServer: 1,
  hoursOn: false,
  from: 22,
  to: 6,
  notify: true,
  channels: [],
  message: false,
  text: '',
  end: false,
  reason: '',
  allowLow: false,
  cooldownMin: 60,
  maxPerDay: 10,
};

export function draftOf(rule: RuleView): Draft {
  const c = rule.definition.conditions;
  const notify = rule.definition.actions.find((a) => a.kind === 'notify');
  const message = rule.definition.actions.find((a) => a.kind === 'message');
  const end = rule.definition.actions.find((a) => a.kind === 'end');
  return {
    name: rule.name,
    trigger: rule.definition.trigger,
    people: c.people,
    signals: c.signals ?? [],
    minConfidence: c.minConfidence ?? 'low',
    delivery: c.delivery ?? 'any',
    minPerson: c.minPersonStreams ?? 1,
    minServer: c.minServerStreams ?? 1,
    hoursOn: !!c.hours,
    from: c.hours?.from ?? 22,
    to: c.hours?.to ?? 6,
    notify: !!notify,
    channels: notify?.kind === 'notify' ? notify.channels : [],
    message: !!message,
    text: message?.kind === 'message' ? message.text : '',
    end: !!end,
    reason: end?.kind === 'end' ? end.reason : '',
    allowLow: end?.kind === 'end' ? end.allowLow : false,
    cooldownMin: rule.limits.cooldownMin,
    maxPerDay: rule.limits.maxPerDay,
  };
}

/** What the server is sent; it makes it wholesome again and says what is wrong. */
export function definitionOf(d: Draft): AutomationDefinition {
  const signal = d.trigger !== 'streamStarted';
  const actions: AutomationAction[] = [];
  if (d.notify) actions.push({ kind: 'notify', channels: d.channels });
  if (d.message) actions.push({ kind: 'message', text: d.text });
  if (d.end) actions.push({ kind: 'end', reason: d.reason, allowLow: d.allowLow });
  return {
    trigger: d.trigger,
    conditions: signal
      ? { people: d.people, signals: d.signals, minConfidence: d.minConfidence }
      : {
          people: d.people,
          delivery: d.delivery,
          minPersonStreams: d.minPerson,
          minServerStreams: d.minServer,
          hours: d.hoursOn ? { from: d.from, to: d.to } : null,
          tz: tzNow(),
        },
    actions,
  };
}

export const limitsOf = (d: Draft): AutomationLimits => ({
  cooldownMin: d.cooldownMin,
  maxPerDay: d.maxPerDay,
});

/** The failure a draft has before it is sent, as the key of the form's error words. */
export function draftError(d: Draft): 'name' | 'text' | 'reason' | 'both' | null {
  if (!d.name.trim()) return 'name';
  if (d.message && d.end) return 'both';
  if (d.message && !d.text.trim()) return 'text';
  if (d.end && !d.reason.trim()) return 'reason';
  return null;
}

export const TEMPLATE_IDS = [
  'farApart',
  'overLimit',
  'thirdStream',
  'afterConfirm',
  'convertedNight',
] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

/** A template's draft, with its words in the language of the admin now. */
export function templateDraft(t: TFunction, id: TemplateId): Draft {
  const base = { ...EMPTY_DRAFT, name: t(`automations.templates.${id}.name`) };
  switch (id) {
    case 'farApart':
      return {
        ...base,
        signals: ['concurrentPlaces', 'impossibleTravel'],
        minConfidence: 'medium',
      };
    case 'overLimit':
      return {
        ...base,
        signals: ['concurrentStreams'],
        minConfidence: 'medium',
        notify: false,
        message: true,
        text: t('automations.templates.overLimit.message'),
      };
    case 'thirdStream':
      return {
        ...base,
        trigger: 'streamStarted',
        minPerson: 3,
        notify: false,
        message: true,
        text: t('automations.templates.thirdStream.message'),
      };
    case 'afterConfirm':
      return {
        ...base,
        trigger: 'signalConfirmed',
        notify: true,
        end: true,
        reason: t('automations.templates.afterConfirm.reason'),
      };
    case 'convertedNight':
      return { ...base, trigger: 'streamStarted', delivery: 'converted', hoursOn: true, from: 22, to: 6 };
  }
}

export interface Names {
  people: Map<number, string>;
  channels: Map<string, string>;
}

/** The rule as one sentence: "When a person is seen in two far-apart places, tell me." */
export function sentenceOf(t: TFunction, lang: string, def: AutomationDefinition, names: Names): string {
  const { what, conditions, then } = sentenceParts(t, lang, def, names);
  const sentence = t('automations.sentence.full', { what, conditions, then });
  // A quoted text that ends a sentence of its own does not need the sentence's full stop as well.
  return sentence.replace(/([.!?])([”“"])\.$/, '$1$2');
}

/** The three parts of the sentence: what starts it, what else must hold, and what it does. */
export function sentenceParts(
  t: TFunction,
  lang: string,
  def: AutomationDefinition,
  names: Names,
): { what: string; conditions: string; then: string } {
  const c = def.conditions;
  const kind = (id: RuleId) => t(`signals.rules.${id}.name`);
  const list = (c.signals ?? []).filter((id) => RULE_IDS.includes(id));
  let what: string;
  if (def.trigger === 'streamStarted') what = t('automations.sentence.streamStarted');
  else if (list.length === 0) what = t(`automations.sentence.${def.trigger}.any`);
  else if (list.length === 1 && def.trigger === 'signalRaised')
    what = t(`automations.sentence.signalRaised.${list[0]}`);
  else what = t(`automations.sentence.${def.trigger}.some`, { list: list.map(kind).join(', ') });

  const ifs: string[] = [];
  if (def.trigger !== 'streamStarted') {
    if (c.minConfidence === 'medium' || c.minConfidence === 'high')
      ifs.push(t(`automations.sentence.if.confidence_${c.minConfidence}`));
  } else {
    if (c.delivery === 'converted' || c.delivery === 'direct')
      ifs.push(t(`automations.sentence.if.${c.delivery}`));
    if ((c.minPersonStreams ?? 1) > 1)
      ifs.push(t('automations.sentence.if.person', { count: c.minPersonStreams }));
    if ((c.minServerStreams ?? 1) > 1)
      ifs.push(t('automations.sentence.if.server', { count: c.minServerStreams }));
    if (c.hours) {
      const at = (h: number) => formatClock(new Date(2001, 0, 1, h), lang);
      ifs.push(t('automations.sentence.if.hours', { from: at(c.hours.from), to: at(c.hours.to) }));
    }
  }
  if (c.people.length > 0) {
    const known = c.people.map((id) => names.people.get(id)).filter((n): n is string => !!n);
    ifs.push(
      known.length === c.people.length
        ? t('automations.sentence.if.people', { count: known.length, names: known.join(', ') })
        : t('automations.sentence.if.peopleCount', { count: c.people.length }),
    );
  }

  const dos = def.actions.map((a) => {
    if (a.kind === 'notify') {
      if (a.channels.length === 0) return t('automations.sentence.do.notify');
      const known = a.channels.map((id) => names.channels.get(id)).filter((n): n is string => !!n);
      return known.length === a.channels.length
        ? t('automations.sentence.do.notifyOn', { channels: known.join(', ') })
        : t('automations.sentence.do.notifyOnCount', { count: a.channels.length });
    }
    // A text not written yet says so, instead of an empty quote.
    const text = (a.kind === 'message' ? a.text : a.reason).trim() || t('automations.sentence.textMissing');
    return t(`automations.sentence.do.${a.kind}`, { text });
  });
  return {
    what,
    conditions: ifs.map((text) => t('automations.sentence.and', { text })).join(''),
    then: dos.length ? dos.join(t('automations.sentence.andJoin')) : t('automations.sentence.do.none'),
  };
}
