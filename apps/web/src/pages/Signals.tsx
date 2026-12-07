// People › Signals: accounts that look shared or misused, for an admin to look at. Wardarr only shows
// what it saw and why; it never acts. The page leads with who has something open (and says what it
// could not judge), lists the signals with the evidence one click away, and lets an admin mark one as
// expected, teaching Wardarr what is normal for that person. Detections holds each rule's settings,
// with a test over the last days before a setting is saved. Admins only.
import { parseEntry, type RuleId } from '@wardarr/core';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Lanes,
  LoadBars,
  Sparkline,
  type LaneBar,
  type LoadKey,
  type LoadPattern,
} from '../components/charts';
import { PageHeader } from '../components/dash';
import { Drawer } from '../components/Drawer';
import { SignalStandingNote, StandingSettingsCard } from '../components/standing/Standing';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  NumberField,
  SectionTitle,
  Select,
  Skeleton,
  TextField,
  Toggle,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';

// ------------------------------------------------------------------- shapes

type Confidence = 'low' | 'medium' | 'high';
type Status = 'new' | 'acknowledged' | 'confirmed' | 'expected';
type View = 'open' | 'expected' | 'confirmed' | 'detections';

interface EvidencePlay {
  id: number;
  start: string;
  end: string;
  title: string;
  server: string | null;
  device: string | null;
  deviceId: number | null;
  asn: number | null;
  place: string;
  level: string;
  country: string | null;
  region: string | null;
  city: string | null;
  network: string | null;
}

interface Offer {
  kind: 'place' | 'network' | 'country' | 'device' | 'limit' | 'away';
  value?: string | number;
  rule?: RuleId;
}

interface Signal {
  id: number;
  rule: RuleId;
  person: { id: number; name: string };
  key: string;
  firstAt: string;
  lastAt: string;
  count: number;
  confidence: Confidence;
  evidence: {
    plays: EvidencePlay[];
    facts: Record<string, number | string | boolean | null>;
    caveats: string[];
  };
  status: Status;
  statusAt: string | null;
  statusBy: string | null;
  note: string | null;
  via: number | null;
  reopened: { at: string; why: 'worse' | 'returned' | 'expired' } | null;
  resolvedAt: string | null;
  offers: Offer[];
}

interface Learned {
  id: number;
  person: { id: number; name: string };
  kind: Offer['kind'];
  value: string;
  rule: RuleId | null;
  until: string | null;
  expires: string | null;
  ended: boolean;
  label: string | null;
  place: { country: string; region: string | null; city: string | null } | null;
  signal: number | null;
  actor: string | null;
  at: string;
}

type Held = Partial<
  Record<'known' | 'away' | 'household' | 'warmup' | 'cannotJudge' | 'neverPlayed', number>
>;

interface ListData {
  signals: Signal[];
  more: boolean;
  counts: { open: number; expected: number; confirmed: number };
  people: Array<{ id: number; name: string; rules: Partial<Record<RuleId, number>> }>;
  rules: Array<{ id: RuleId; enabled: boolean; missing: string[] }>;
  /** Of the signals decided about, in the detections that are on: how many were marked as expected. */
  decided?: { total: number; expected: number };
  run: { lastRunAt: string | null; partial: boolean; people: number; held: Partial<Record<RuleId, Held>> };
  available: { places: boolean; networks: boolean };
  hasPlays: boolean;
}

interface FieldDef {
  key: string;
  min: number;
  max: number;
  unit: 'km' | 'kmh' | 'minutes' | 'days' | 'count';
}

interface RuleInfo {
  id: RuleId;
  kind: 'event' | 'state';
  enabled: boolean;
  settings: Record<string, unknown> & { enabled: boolean };
  defaults: Record<string, unknown> & { enabled: boolean };
  fields: FieldDef[];
  missing: string[];
  counts: { open: number; expected: number; confirmed: number };
  decided: { total: number; expected: number };
}

interface General {
  warmupDays: number;
  keepDays: number;
}

interface RulesData {
  general: General;
  rules: RuleInfo[];
}

interface Preview {
  rule: RuleId;
  days: number;
  people: number;
  flagged: number;
  signals: number;
  perWeek: number[] | null;
  openNow: number;
  saved: { signals: number; flagged: number };
  samples: Array<{
    person: { id: number; name: string };
    confidence: Confidence;
    at: string;
    count: number;
    evidence: Signal['evidence'];
  }>;
  cityDays: number;
  partial: boolean;
}

const PREVIEW_DAYS = 90;
const RULE_ORDER: RuleId[] = [
  'impossibleTravel',
  'concurrentPlaces',
  'concurrentStreams',
  'deviceChurn',
  'geography',
  'dormancy',
];
/** Each kind has its own pattern, so no two look alike in either theme, or in grey. */
const KEY_STYLE: Record<RuleId, { shade: number; pattern: LoadPattern }> = {
  impossibleTravel: { shade: 1, pattern: 'solid' },
  concurrentPlaces: { shade: 0.9, pattern: 'lines' },
  concurrentStreams: { shade: 0.85, pattern: 'stripes' },
  deviceChurn: { shade: 0.8, pattern: 'check' },
  geography: { shade: 0.75, pattern: 'dots' },
  dormancy: { shade: 0.7, pattern: 'cross' },
};
const CHART_PEOPLE = 8;
const CLASSES = ['home', 'cgnat', 'hosting', 'outside', 'unrecorded'];

const queryOf = (view: View, person?: number, rule?: string) =>
  `view=${view}${person ? `&person=${person}` : ''}${rule ? `&rule=${rule}` : ''}`;

// -------------------------------------------------------------------- words

/** Names of places and countries in the reader's language; the database's own names for towns are English. */
function useWords() {
  const { t, i18n } = useTranslation();
  return useMemo(() => {
    let regions: Intl.DisplayNames | null = null;
    try {
      regions = new Intl.DisplayNames([i18n.language], { type: 'region' });
    } catch {
      regions = null;
    }
    const country = (code: string | null): string => {
      if (!code) return t('signals.lane.unknown');
      try {
        return regions?.of(code) ?? code;
      } catch {
        return code;
      }
    };
    const place = (p: Pick<EvidencePlay, 'place' | 'city' | 'region' | 'country'>): string => {
      if (CLASSES.includes(p.place)) return t(`origins.classes.${p.place}.label`);
      const c = country(p.country);
      return p.city ? `${p.city}, ${c}` : p.region ? `${p.region}, ${c}` : c;
    };
    const stamp = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
    // A day the server stored as the end of a day in UTC is that day for everyone: not a day further east of UTC.
    const dayOnly = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' });
    const short = new Intl.DateTimeFormat(i18n.language, {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
    return {
      country,
      place,
      stamp: (iso: string) => stamp.format(new Date(iso)),
      day: (iso: string) => dayOnly.format(new Date(iso)),
      short: (iso: string) => short.format(new Date(iso)),
    };
  }, [t, i18n.language]);
}

type Words = ReturnType<typeof useWords>;

const ruleName = (t: TFunction, id: string) => t(`signals.rules.${id}.name`);
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** The sentence a signal is: made of its own facts, in words, with the numbers a person would check. */
function summaryOf(t: TFunction, s: Signal, w: Words): string {
  const f = s.evidence.facts;
  const plays = s.evidence.plays;
  const first = plays[0];
  const last = plays[plays.length - 1];
  const a = first ? w.place(first) : '';
  const b = last ? w.place(last) : '';
  switch (s.rule) {
    case 'impossibleTravel':
      return t('signals.summary.impossibleTravel', {
        a,
        b,
        minutes: num(f.gapMinutes),
        km: num(f.apartKm),
        speed: num(f.speedKmh),
        max: num(f.maxSpeedKmh),
      });
    case 'concurrentPlaces':
      return t('signals.summary.concurrentPlaces', {
        a,
        b,
        km: num(f.apartKm),
        minutes: num(f.overlapMinutes),
      });
    case 'concurrentStreams':
      return t('signals.summary.concurrentStreams', {
        peak: num(f.peak),
        minutes: num(f.minutes),
        limit: num(f.limit),
      });
    case 'deviceChurn':
      return t('signals.summary.deviceChurn', {
        count: num(f.newDevices),
        days: num(f.windowDays),
        limit: num(f.threshold),
      });
    case 'geography': {
      const reason = String(f.reason ?? 'deny');
      const subject =
        reason === 'allow'
          ? w.country(String(f.subject ?? ''))
          : reason === 'hosting' && typeof f.network === 'string' && f.network
            ? `${f.network}, ${String(f.subject ?? '')}`
            : String(f.subject ?? '');
      return t(`signals.summary.geography.${reason}`, { subject, plays: num(f.plays), days: num(f.days) });
    }
    case 'dormancy':
      return t('signals.summary.dormancy', { days: num(f.daysSince), limit: num(f.threshold) });
  }
}

const confidenceText = (t: TFunction, c: Confidence) =>
  t('signals.confidence.label', { level: t(`signals.confidence.${c}`) });

/** New devices are raised from the limit up, so what is allowed is one fewer; streams are raised above it. */
const shownLimit = (rule: RuleId | null | undefined, value: string | number | undefined): number =>
  Number(value) - (rule === 'deviceChurn' ? 1 : 0);

/** One thing an admin can teach, in words. */
function offerText(t: TFunction, o: Offer, s: Signal, w: Words): string {
  const person = s.person.name;
  const plays = s.evidence.plays;
  switch (o.kind) {
    case 'place': {
      const p = plays.find((x) => x.place === o.value);
      return t('signals.dialog.place', { place: p ? w.place(p) : String(o.value), person });
    }
    case 'network': {
      const p = plays.find((x) => x.asn === o.value);
      return t('signals.dialog.network', {
        network: p?.network ? `${p.network} (AS${o.value})` : `AS${o.value}`,
        person,
      });
    }
    case 'country':
      return t('signals.dialog.country', { country: w.country(String(o.value)), person });
    case 'device': {
      const p = plays.find((x) => x.deviceId === o.value);
      return t('signals.dialog.device', { device: p?.device ?? `#${o.value}`, person });
    }
    case 'limit':
      return t(`signals.dialog.limit.${o.rule}`, { value: shownLimit(o.rule, o.value), person });
    case 'away':
      return t('signals.dialog.away', { person });
  }
}

// --------------------------------------------------------------------- page

export function SignalsPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/signals' });
  const navigate = useNavigate({ from: '/signals' });
  const view: View = search.view ?? 'open';
  const client = useQueryClient();
  const [order, setOrder] = useState<number[]>([]);
  const set = (next: { view?: View | null; person?: number | null; signal?: number | null }) =>
    void navigate({
      search: (s) => ({
        ...s,
        ...(next.view !== undefined
          ? { view: next.view === 'open' || next.view === null ? undefined : next.view }
          : {}),
        ...(next.person !== undefined ? { person: next.person ?? undefined } : {}),
        ...(next.signal !== undefined ? { signal: next.signal ?? undefined } : {}),
      }),
      replace: next.signal === undefined,
    });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.tabs.signals')} intro={t('signals.intro')} />
      {/* A row of its own, so the four labels have the whole width on a phone. */}
      <div className="max-w-full min-w-0">
        <Choice
          label={t('signals.views.label')}
          hideLabel
          wrap
          value={view}
          onChange={(v) => set({ view: v, person: null, signal: null })}
          options={[
            ['open', t('signals.views.open')],
            ['expected', t('signals.views.expected')],
            ['confirmed', t('signals.views.confirmed')],
            ['detections', t('signals.views.detections')],
          ]}
        />
      </div>
      {view === 'detections' ? (
        <Detections />
      ) : (
        <Lists
          view={view}
          person={search.person}
          onPerson={(id) => set({ person: id })}
          onOpen={(id) => {
            // The list as it is now, so "next signal" keeps its place when a decision changes the list.
            setOrder(
              client
                .getQueryData<ListData>(['signals', 'list', view, search.person, undefined])
                ?.signals.map((x) => x.id) ?? [],
            );
            set({ signal: id });
          }}
        />
      )}
      <EvidenceDrawer
        id={search.signal}
        order={order}
        onClose={() => set({ signal: null })}
        onOpen={(id) => set({ signal: id })}
        onPerson={(id) => set({ person: id, signal: null })}
      />
    </div>
  );
}

// -------------------------------------------------------------------- lists

function Lists({
  view,
  person,
  onPerson,
  onOpen,
}: {
  view: Exclude<View, 'detections'>;
  person?: number;
  onPerson: (id: number | null) => void;
  onOpen: (id: number) => void;
}) {
  const { t } = useTranslation();
  const q = useQuery<ListData>({
    queryKey: ['signals', 'list', view, person, undefined],
    queryFn: () => api<ListData>(`/api/signals?${queryOf(view, person)}`),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const failed = useLoadError(q);
  const data = q.data;
  if (q.isError && !data)
    return (
      <InlineError
        {...loadError(t, 'signals.errors.load', failed.error ?? q.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!data)
    return (
      <div className="flex flex-col gap-6" aria-busy>
        <span role="status" className="sr-only">
          {t('signals.loading')}
        </span>
        <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        <Skeleton className="h-64 rounded-[var(--radius-card)]" />
      </div>
    );
  return (
    <div className="flex flex-col gap-6" aria-busy={q.isPlaceholderData || undefined}>
      {view === 'open' ? <Lead data={data} onPerson={(id) => onPerson(id)} /> : null}
      <SignalList data={data} view={view} person={person} onPerson={onPerson} onOpen={onOpen} />
      {person ? (
        <LearnedCard
          person={{
            id: person,
            name: data.signals[0]?.person.name ?? data.people.find((p) => p.id === person)?.name,
          }}
        />
      ) : view === 'expected' ? (
        <LearnedPicker onPerson={(id) => onPerson(id)} />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ learned

const usePeople = () =>
  useQuery<{ people: Array<{ id: number; name: string }> }>({
    queryKey: ['signals', 'people'],
    queryFn: () => api('/api/people?days=365'),
    staleTime: 300_000,
  });

/** One thing Wardarr was taught, in words. */
function learnedText(t: TFunction, e: Learned, w: Words): string {
  switch (e.kind) {
    case 'place':
      return t('signals.learned.kinds.place', {
        place: e.place ? w.place({ place: e.value, ...e.place }) : e.value,
      });
    case 'network':
      return t('signals.learned.kinds.network', {
        network: e.label ? `${e.label} (AS${e.value})` : `AS${e.value}`,
      });
    case 'country':
      return t('signals.learned.kinds.country', { country: w.country(e.value) });
    case 'device':
      return t('signals.learned.kinds.device', { device: e.label ?? `#${e.value}` });
    case 'limit':
      return t(`signals.learned.kinds.limit.${e.rule}`, { value: shownLimit(e.rule, e.value) });
    case 'away':
      return e.until
        ? Date.parse(e.value) - Date.parse(e.at) > 3_600_000
          ? t('signals.learned.kinds.away', { from: w.day(e.value), until: w.day(e.until) })
          : t('signals.learned.kinds.awayOpen', { until: w.day(e.until) })
        : t('signals.learned.kinds.awayOpen', { until: '…' });
  }
}

/**
 * Everything Wardarr was taught about one person (places, networks, countries, devices, limits, holidays),
 * each with a way to take it back. `only` narrows it to what one signal taught.
 */
function LearnedList({ person, only }: { person: { id: number; name: string }; only?: number }) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const toast = useToast();
  const client = useQueryClient();
  const q = useQuery<{ exceptions: Learned[] }>({
    queryKey: ['signals', 'exceptions', person.id],
    queryFn: () => api(`/api/signals/exceptions?person=${person.id}`),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/signals/exceptions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['signals'] });
      toast({ text: t('signals.learned.removed') });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  const list = (q.data?.exceptions ?? []).filter((e) => only === undefined || e.signal === only);
  if (!q.data) return <Skeleton className="h-12" />;
  if (list.length === 0)
    return only === undefined ? <p className="text-sm text-muted">{t('signals.learned.none')}</p> : null;
  return (
    <ul className="flex flex-col">
      {list.map((e) => {
        const what = learnedText(t, e, w);
        const end = e.expires ?? e.until;
        return (
          <li
            key={e.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border py-2 first:border-t-0"
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm text-pretty">{what}</span>
              <span className="text-xs text-muted">
                {[
                  e.actor
                    ? t('signals.learned.by', { name: e.actor, when: formatRelative(e.at, i18n.language) })
                    : null,
                  end
                    ? e.ended
                      ? t('signals.learned.ended', { when: w.day(end) })
                      : e.kind === 'away'
                        ? null
                        : t('signals.learned.expires', { when: w.day(end) })
                    : null,
                ]
                  .filter(Boolean)
                  .join('. ')}
              </span>
            </span>
            <Button
              variant="ghost"
              busy={remove.isPending && remove.variables === e.id}
              aria-label={t('signals.learned.removeFor', { what })}
              onClick={() => remove.mutate(e.id)}
            >
              {t('signals.learned.remove')}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** Holiday mode for a person, from a day to a day, without any signal to start from: set before the trip. */
function HolidayForm({ person }: { person: { id: number; name: string } }) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const [limits] = useState(() => ({
    min: new Date().toISOString().slice(0, 10),
    max: new Date(Date.now() + 399 * 86_400_000).toISOString().slice(0, 10),
  }));
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const bad =
    until === '' ||
    until < limits.min ||
    until > limits.max ||
    (from !== '' && (from < limits.min || from > limits.max || until < from));
  const add = useMutation({
    mutationFn: () =>
      api('/api/signals/exceptions', {
        method: 'POST',
        body: { person: person.id, until, ...(from ? { from } : {}) },
      }),
    onSuccess: () => {
      setFrom('');
      setUntil('');
      void client.invalidateQueries({ queryKey: ['signals'] });
      toast({ text: t('signals.learned.holiday.added') });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!bad) add.mutate();
      }}
    >
      <p className="text-sm text-muted text-pretty">{t('signals.learned.holiday.help')}</p>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <TextField
          label={t('signals.learned.holiday.from')}
          type="date"
          min={limits.min}
          max={limits.max}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <TextField
          label={t('signals.learned.holiday.until')}
          type="date"
          min={limits.min}
          max={limits.max}
          value={until}
          onChange={(e) => setUntil(e.target.value)}
          error={until !== '' && bad ? t('signals.learned.holiday.invalid') : undefined}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" busy={add.isPending} disabled={bad}>
          {t('signals.learned.holiday.add')}
        </Button>
        {until === '' ? (
          <span className="text-sm text-muted">{t('signals.learned.holiday.needed')}</span>
        ) : null}
      </div>
    </form>
  );
}

function LearnedCard({ person }: { person: { id: number; name?: string } }) {
  const { t } = useTranslation();
  const people = usePeople();
  const name = person.name ?? people.data?.people.find((p) => p.id === person.id)?.name ?? `#${person.id}`;
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle tight>{t('signals.learned.title', { name })}</SectionTitle>
      <p className="max-w-3xl text-sm text-muted text-pretty">{t('signals.learned.intro', { name })}</p>
      <LearnedList person={{ id: person.id, name }} />
      <Disclosure title={t('signals.learned.holiday.title')}>
        <HolidayForm person={{ id: person.id, name }} />
      </Disclosure>
    </Card>
  );
}

/** Choose a person to see, and set, what Wardarr has learned about them: for when no signal leads there. */
function LearnedPicker({ onPerson }: { onPerson: (id: number) => void }) {
  const { t } = useTranslation();
  const people = usePeople();
  const list = people.data?.people ?? [];
  if (list.length === 0) return null;
  return (
    <Card className="flex min-w-0 max-w-md flex-col gap-2">
      <Select
        label={t('signals.learned.pick')}
        value=""
        onChange={(v) => {
          if (v) onPerson(Number(v));
        }}
        options={[
          ['', t('signals.learned.pickNone')],
          ...list.map((p): [string, string] => [String(p.id), p.name]),
        ]}
      />
    </Card>
  );
}

function Lead({ data, onPerson }: { data: ListData; onPerson: (id: number) => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const usable = data.rules.filter((r) => r.enabled && r.missing.length === 0).length;
  const enabled = data.rules.filter((r) => r.enabled);
  const off = data.rules.filter((r) => !r.enabled);
  const missing = enabled.filter((r) => r.missing.length > 0);
  const { run } = data;
  const people = data.people;
  const open = data.counts.open;
  const look = useMutation({
    mutationFn: () => api('/api/signals/run', { method: 'POST', body: { full: true } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['signals'] }),
    onError: () => toast({ text: t('signals.errors.run'), tone: 'critical' }),
  });
  // What was set aside, summed over rules: "nothing found" must not hide that something was left out on purpose.
  const held: Held = {};
  for (const h of Object.values(run.held))
    for (const [k, v] of Object.entries(h ?? {}))
      held[k as keyof Held] = (held[k as keyof Held] ?? 0) + (v ?? 0);
  const heldParts = (Object.keys(held) as Array<keyof Held>)
    .filter((k) => (held[k] ?? 0) > 0)
    .map((k) => t(`signals.held.${k}`, { count: held[k] }));
  const headline =
    enabled.length === 0
      ? t('signals.lead.allOff')
      : !data.hasPlays
        ? t('signals.lead.noPlays')
        : run.lastRunAt === null && open === 0
          ? t('signals.lead.never')
          : open === 0
            ? usable > 0
              ? t('signals.lead.none')
              : t('signals.lead.allOff')
            : t('signals.lead.some', {
                count: open,
                people: t('signals.lead.people', { count: people.length }),
              });
  const decided = data.decided;
  const rate =
    decided && decided.total > 0
      ? [
          t('signals.rate.line', { expected: decided.expected, total: decided.total }),
          decided.total < 5 ? t('signals.rate.few') : null,
        ]
          .filter(Boolean)
          .join(' ')
      : null;
  const notes = [
    open === 0 && usable > 0 && data.hasPlays && run.lastRunAt !== null
      ? t('signals.lead.noneNote', { count: usable })
      : enabled.length === 0
        ? t('signals.lead.allOffNote')
        : null,
    run.lastRunAt ? t('signals.notes.lastRun', { when: formatRelative(run.lastRunAt, i18n.language) }) : null,
    run.partial ? t('signals.notes.partial') : null,
    missing.length > 0
      ? t('signals.notes.missing', { rules: missing.map((r) => ruleName(t, r.id)).join(', ') })
      : null,
    heldParts.length > 0 ? t('signals.notes.held', { parts: heldParts.join(', ') }) : null,
    off.length > 0 && enabled.length > 0
      ? t('signals.notes.off', { rules: off.map((r) => ruleName(t, r.id)).join(', ') })
      : null,
  ].filter(Boolean);
  const keys: LoadKey[] = RULE_ORDER.map((id) => ({
    key: id,
    label: ruleName(t, id),
    ...KEY_STYLE[id],
  }));
  const shown = people.slice(0, CHART_PEOPLE);
  const rows = shown.map((p) => {
    const parts = RULE_ORDER.map((id) => ({ key: id, value: p.rules[id] ?? 0 }));
    const count = parts.reduce((n, x) => n + x.value, 0);
    const kinds = parts
      .filter((x) => x.value > 0)
      .map((x) => `${ruleName(t, x.key)} ${x.value}`)
      .join(', ');
    return {
      key: String(p.id),
      name: p.name,
      sub: kinds,
      parts,
      display: String(count),
      label: t('signals.chart.row', { name: p.name, count, kinds }),
      readout: t('signals.chart.readout', { name: p.name, kinds }),
    };
  });
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex max-w-3xl flex-col gap-1">
        <p className="text-base font-semibold text-pretty">{headline}</p>
        {notes.length > 0 ? <p className="text-sm text-muted text-pretty">{notes.join(' ')}</p> : null}
        {rate ? <p className="text-xs text-muted text-pretty">{rate}</p> : null}
      </div>
      {rows.length > 0 ? (
        <>
          <LoadBars
            rows={rows}
            keys={keys}
            label={t('signals.chart.label')}
            hint={t('signals.chart.hint')}
            help={t('signals.chart.help')}
            onPick={(i) => onPerson(shown[i]!.id)}
          />
          {people.length > shown.length ? (
            <p className="text-xs text-muted">
              {t('signals.chart.more', { count: people.length - shown.length })}
            </p>
          ) : null}
        </>
      ) : null}
      <div>
        <Button busy={look.isPending} onClick={() => look.mutate()}>
          {look.isPending ? t('signals.notes.looking') : t('signals.notes.lookNow')}
        </Button>
      </div>
    </Card>
  );
}

function SignalList({
  data,
  view,
  person,
  onPerson,
  onOpen,
}: {
  data: ListData;
  view: Exclude<View, 'detections'>;
  person?: number;
  onPerson: (id: number | null) => void;
  onOpen: (id: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const who = person
    ? (data.signals[0]?.person.name ?? data.people.find((p) => p.id === person)?.name ?? '')
    : '';
  const title =
    view === 'open'
      ? t('signals.list.title')
      : view === 'expected'
        ? t('signals.list.titleExpected')
        : t('signals.list.titleConfirmed');
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle
        tight
        action={
          person ? (
            <Button variant="ghost" onClick={() => onPerson(null)}>
              {t('signals.list.clear')}
            </Button>
          ) : undefined
        }
      >
        {title}
      </SectionTitle>
      {person ? (
        <p className="text-sm text-muted">{t('signals.list.showing', { name: who || `#${person}` })}</p>
      ) : null}
      {data.signals.length > 1 ? <p className="text-xs text-muted">{t('signals.list.order')}</p> : null}
      {data.signals.length === 0 ? (
        view === 'confirmed' && !person ? (
          <EmptyState title={t('signals.list.nothing')} body={t('signals.list.emptyConfirmed')} />
        ) : (
          <p className="text-sm text-muted">
            {person
              ? t('signals.list.nothingFiltered', { name: who || `#${person}` })
              : t('signals.list.nothing')}
          </p>
        )
      ) : (
        <ul className="flex flex-col">
          {data.signals.map((s) => (
            <li key={s.id} className="border-t border-border first:border-t-0">
              <button
                type="button"
                onClick={() => onOpen(s.id)}
                aria-label={`${s.person.name}, ${ruleName(t, s.rule)}. ${t('signals.list.open')}`}
                className="flex min-h-11 w-full flex-col gap-1 rounded-lg px-2 py-3 text-left outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-medium">{s.person.name}</span>
                  <span className="text-sm text-muted">{ruleName(t, s.rule)}</span>
                </span>
                <span className="max-w-3xl text-sm text-pretty">{summaryOf(t, s, w)}</span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>{confidenceText(t, s.confidence)}</span>
                  {s.rule === 'dormancy' ? null : (
                    <span>{t('signals.list.seen', { when: formatRelative(s.lastAt, i18n.language) })}</span>
                  )}
                  {s.count > 1 ? <span>{t('signals.list.times', { count: s.count })}</span> : null}
                  {s.status === 'acknowledged' ? (
                    <Badge tone="neutral">{t('signals.status.acknowledged')}</Badge>
                  ) : null}
                  {s.reopened ? <Badge tone="neutral">{t('signals.list.reopened')}</Badge> : null}
                  {view !== 'open' && s.statusBy && s.statusAt ? (
                    <span>
                      {t('signals.list.by', {
                        status: t(`signals.status.${s.status}`),
                        name: s.statusBy,
                        when: formatRelative(s.statusAt, i18n.language),
                      })}
                    </span>
                  ) : null}
                </span>
                {view !== 'open' && s.note ? (
                  <span className="text-sm text-muted">{t('signals.drawer.note', { note: s.note })}</span>
                ) : null}
                {view === 'expected' && s.via ? (
                  <span className="text-xs text-muted">{t('signals.list.covered')}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {data.more ? (
        <p className="text-xs text-muted">{t('signals.list.more', { count: data.signals.length })}</p>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------- drawer

/** The id after `id` in a list, if there is one. */
const after = (ids: number[], id: number): number | undefined => {
  const at = ids.indexOf(id);
  return at === -1 ? undefined : ids[at + 1];
};

function EvidenceDrawer({
  id,
  order,
  onClose,
  onOpen,
  onPerson,
}: {
  id?: number;
  /** The ids of the list it was opened from, as they were then, so "next" keeps its place after a decision. */
  order: number[];
  onClose: () => void;
  onOpen: (id: number) => void;
  onPerson: (id: number) => void;
}) {
  const { t } = useTranslation();
  const q = useQuery<Signal>({
    queryKey: ['signals', 'one', id],
    queryFn: () => api<Signal>(`/api/signals/${id}`),
    enabled: id !== undefined,
    retry: false,
  });
  const s = q.data;
  return (
    <Drawer
      open={id !== undefined}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={s ? ruleName(t, s.rule) : t('ui.tabs.signals')}
      description={s ? s.person.name : undefined}
    >
      {s ? (
        // One key per signal: what was just decided (and its Undo) stays on screen while the signal changes under it.
        <Evidence
          key={s.id}
          s={s}
          next={id === undefined ? undefined : after(order, id)}
          onOpen={onOpen}
          onPerson={onPerson}
        />
      ) : q.isError ? (
        <p className="text-sm text-muted">{t('signals.drawer.empty')}</p>
      ) : (
        <Skeleton className="h-40" />
      )}
    </Drawer>
  );
}

/** What a signal taught, with a way to take it back. Nothing at all when it taught nothing. */
function Taught({ s }: { s: Signal }) {
  const { t } = useTranslation();
  const q = useQuery<{ exceptions: Learned[] }>({
    queryKey: ['signals', 'exceptions', s.person.id],
    queryFn: () => api(`/api/signals/exceptions?person=${s.person.id}`),
  });
  if (!q.data?.exceptions.some((e) => e.signal === s.id)) return null;
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle tight>{t('signals.drawer.taught')}</SectionTitle>
      <LearnedList person={s.person} only={s.id} />
    </section>
  );
}

function Evidence({
  s,
  next,
  onOpen,
  onPerson,
}: {
  s: Signal;
  next?: number;
  onOpen: (id: number) => void;
  onPerson: (id: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const client = useQueryClient();
  const toast = useToast();
  const [marking, setMarking] = useState(false);
  /** What was just decided here: said in the drawer, with its Undo, because a toast waits behind an open drawer. */
  const [done, setDone] = useState<Status | null>(null);
  const plays = s.evidence.plays;
  const byDevice = s.rule === 'concurrentStreams' || s.rule === 'deviceChurn';
  const laneOf = (p: EvidencePlay) => (byDevice ? (p.device ?? w.place(p)) : p.place);
  const laneLabel = (p: EvidencePlay) => (byDevice ? (p.device ?? w.place(p)) : w.place(p));
  const lanes = [...new Map(plays.map((p) => [laneOf(p), laneLabel(p)])).entries()].map(([key, label]) => ({
    key,
    label,
  }));
  const sessionText = (p: EvidencePlay) =>
    t('signals.drawer.session', {
      title: p.title,
      where: [w.place(p), p.device ? t('signals.drawer.on', { device: p.device }) : null]
        .filter(Boolean)
        .join(' '),
      from: w.short(p.start),
      to: w.short(p.end),
    });
  const bars: LaneBar[] = plays.map((p) => ({
    key: String(p.id),
    lane: laneOf(p),
    start: Date.parse(p.start),
    end: Date.parse(p.end),
    readout: sessionText(p),
  }));
  const decide = useMutation({
    mutationFn: (v: { status: Status; note?: string; teach?: unknown[]; expireDays?: number }) =>
      api(`/api/signals/${s.id}/status`, { method: 'POST', body: v }),
    onSuccess: (_r, v) => {
      void client.invalidateQueries({ queryKey: ['signals'] });
      setDone(v.status);
      setMarking(false);
      // Confirming (or taking a confirmation back) moves the person's standing.
      void client.invalidateQueries({ queryKey: ['standing'] });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <SectionTitle tight>{t('signals.drawer.saw')}</SectionTitle>
        <p className="text-sm text-pretty">{summaryOf(t, s, w)}</p>
        <p className="text-xs text-muted">
          {confidenceText(t, s.confidence)}. {t('signals.confidence.help')}
        </p>
        {s.resolvedAt ? (
          <p className="text-sm text-muted">
            {t('signals.drawer.resolved', { when: formatRelative(s.resolvedAt, i18n.language) })}
          </p>
        ) : null}
        {s.reopened ? (
          <p className="text-sm text-pretty">
            {t(
              s.reopened.why === 'worse'
                ? 'signals.drawer.reopenedWorse'
                : s.reopened.why === 'expired'
                  ? 'signals.drawer.reopenedExpired'
                  : 'signals.drawer.reopenedReturned',
              { when: formatRelative(s.reopened.at, i18n.language) },
            )}
          </p>
        ) : null}
      </section>
      <section className="flex flex-col gap-2">
        <SectionTitle tight>{t('signals.drawer.sessions')}</SectionTitle>
        {plays.length === 0 ? (
          <p className="text-sm text-muted">{t('signals.drawer.noSessions')}</p>
        ) : (
          <>
            <Lanes
              bars={bars}
              lanes={lanes}
              locale={i18n.language}
              caption={t('signals.drawer.lanesCaption')}
              label={`${t('signals.drawer.lanes', { by: byDevice ? t('signals.drawer.lanesDevice') : t('signals.drawer.lanesPlace') })}. ${t('signals.drawer.lanesHelp')}`}
            />
            <ul className="flex flex-col gap-1.5">
              {plays.map((p) => (
                <li key={p.id} className="text-sm text-pretty">
                  {sessionText(p)}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {s.evidence.caveats.length > 0 ? (
        <section className="flex flex-col gap-2">
          <SectionTitle tight>{t('signals.drawer.caveats')}</SectionTitle>
          <ul className="flex flex-col gap-1 pl-4 text-sm text-pretty" style={{ listStyle: 'disc' }}>
            {s.evidence.caveats.map((c) => (
              <li key={c}>{t(`signals.caveats.${c}`)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="flex flex-col gap-3">
        <SectionTitle tight>{t('signals.drawer.decision')}</SectionTitle>
        <p className="text-sm">
          {s.statusBy && s.statusAt
            ? t('signals.list.by', {
                status: t(`signals.status.${s.status}`),
                name: s.statusBy,
                when: formatRelative(s.statusAt, i18n.language),
              })
            : t(`signals.status.${s.status}`)}
        </p>
        {s.note ? <p className="text-sm text-muted">{t('signals.drawer.note', { note: s.note })}</p> : null}
        {s.via ? <p className="text-sm text-muted">{t('signals.list.covered')}</p> : null}
        <div role="status" className="flex flex-wrap items-center gap-x-3 text-sm">
          {done ? (
            <>
              <span className="text-pretty">{t(`signals.drawer.done.${done}`)}</span>
              {done !== 'new' ? (
                <Button
                  variant="ghost"
                  busy={decide.isPending}
                  onClick={() => decide.mutate({ status: 'new' })}
                >
                  {t('signals.drawer.undo')}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
        {/* What confirming would do to this person's standing, said before it is done. */}
        {marking ? null : <SignalStandingNote id={s.id} status={s.status} />}
        {marking ? (
          <MarkForm
            s={s}
            busy={decide.isPending}
            onCancel={() => setMarking(false)}
            onSubmit={(v) => decide.mutate({ status: 'expected', ...v })}
          />
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {s.status !== 'expected' ? (
                <Button onClick={() => setMarking(true)}>{t('signals.drawer.markExpected')}</Button>
              ) : null}
              {s.status === 'new' || s.status === 'expected' ? (
                <Button busy={decide.isPending} onClick={() => decide.mutate({ status: 'acknowledged' })}>
                  {t('signals.drawer.acknowledge')}
                </Button>
              ) : null}
              {s.status !== 'confirmed' ? (
                <Button busy={decide.isPending} onClick={() => decide.mutate({ status: 'confirmed' })}>
                  {t('signals.drawer.confirm')}
                </Button>
              ) : null}
              {s.status !== 'new' && !done ? (
                <Button
                  variant="ghost"
                  busy={decide.isPending}
                  onClick={() => decide.mutate({ status: 'new' })}
                >
                  {t('signals.drawer.reopen')}
                </Button>
              ) : null}
            </div>
            <ul className="flex flex-col gap-1 text-xs text-muted text-pretty">
              {s.status !== 'expected' ? <li>{t('signals.drawer.decisionHelp.expected')}</li> : null}
              {s.status === 'new' || s.status === 'expected' ? (
                <li>{t('signals.drawer.decisionHelp.acknowledge')}</li>
              ) : null}
              {s.status !== 'confirmed' ? <li>{t('signals.drawer.decisionHelp.confirm')}</li> : null}
              {s.status !== 'new' && !done ? <li>{t('signals.drawer.reopenHelp')}</li> : null}
            </ul>
          </>
        )}
      </section>
      <Taught s={s} />
      <div className="flex flex-wrap gap-2">
        {next !== undefined ? <Button onClick={() => onOpen(next)}>{t('signals.drawer.next')}</Button> : null}
        <Button variant="ghost" onClick={() => onPerson(s.person.id)}>
          {t('signals.learned.everything', { name: s.person.name })}
        </Button>
      </div>
    </div>
  );
}

/** The day field's limits, read once when the form opens: from tomorrow to a little over a year. */
const dayLimits = () => ({
  min: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
  max: new Date(Date.now() + 399 * 86_400_000).toISOString().slice(0, 10),
});

function MarkForm({
  s,
  busy,
  onCancel,
  onSubmit,
}: {
  s: Signal;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (v: { note?: string; teach: unknown[]; expireDays?: number }) => void;
}) {
  const { t } = useTranslation();
  const w = useWords();
  const offers = s.offers;
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [until, setUntil] = useState('');
  const [days] = useState(dayLimits);
  const [note, setNote] = useState('');
  const [expire, setExpire] = useState('');
  const form = useRef<HTMLFormElement>(null);
  // The button that opened the form is gone, so focus would fall to the page: it goes to the first field.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input')?.focus();
  }, []);
  const expireDays = expire === '' ? undefined : Number(expire);
  const expireBad =
    expireDays !== undefined && !(Number.isInteger(expireDays) && expireDays >= 1 && expireDays <= 730);
  const awayAt = offers.findIndex((o) => o.kind === 'away');
  const awayOn = awayAt >= 0 && picked.has(awayAt);
  const awayBad = awayOn && !(until >= days.min && until <= days.max);
  const teach = offers.flatMap<Record<string, unknown>>((o, i) => {
    if (!picked.has(i)) return [];
    return o.kind === 'away'
      ? [{ kind: 'away', until }]
      : o.kind === 'limit'
        ? [{ kind: 'limit', rule: o.rule, value: o.value }]
        : [{ kind: o.kind, value: o.value }];
  });
  // What else this would cover is asked of the server, which runs the rules with the teaching applied.
  const cover = useQuery<{ covered: number[] }>({
    queryKey: ['signals', 'cover', s.id, JSON.stringify(teach)],
    queryFn: () =>
      api(`/api/signals/${s.id}/status`, {
        method: 'POST',
        body: { status: 'expected', teach, dryRun: true },
      }),
    enabled: teach.length > 0 && !awayBad,
    staleTime: 0,
  });
  const toggle = (i: number, on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(i);
      else next.delete(i);
      return next;
    });
  return (
    <form
      ref={form}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!awayBad && !expireBad)
          onSubmit({
            note: note.trim() || undefined,
            teach,
            expireDays: teach.some((x) => x.kind !== 'away') ? expireDays : undefined,
          });
      }}
    >
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">
          {t('signals.dialog.teach', { person: s.person.name })}
        </legend>
        {offers.length === 0 ? <p className="text-sm text-muted">{t('signals.dialog.teachNone')}</p> : null}
        {offers.map((o, i) => (
          <div key={`${o.kind}:${o.value ?? ''}:${o.rule ?? ''}`} className="flex flex-col gap-1">
            <Checkbox
              label={offerText(t, o, s, w)}
              checked={picked.has(i)}
              onChange={(on) => toggle(i, on)}
            />
            {o.kind === 'away' && picked.has(i) ? (
              <div className="pl-7">
                <TextField
                  label={t('signals.dialog.awayDate')}
                  type="date"
                  min={days.min}
                  max={days.max}
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                  help={t('signals.dialog.awayHelp')}
                  error={awayBad && until !== '' ? t('signals.dialog.awayInvalid') : undefined}
                />
              </div>
            ) : null}
          </div>
        ))}
      </fieldset>
      <TextField
        label={t('signals.dialog.note')}
        help={t('signals.dialog.noteHelp')}
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
      />
      {teach.some((x) => x.kind !== 'away') ? (
        <TextField
          label={t('signals.dialog.expire')}
          help={t('signals.dialog.expireHelp')}
          type="number"
          inputMode="numeric"
          min={1}
          max={730}
          value={expire}
          onChange={(e) => setExpire(e.target.value)}
          error={expireBad ? t('signals.dialog.expireInvalid') : undefined}
        />
      ) : null}
      <p role="status" className="text-sm text-muted text-pretty">
        {teach.length === 0
          ? t('signals.dialog.nothingTicked')
          : cover.isFetching
            ? t('signals.dialog.coversLoading')
            : cover.data
              ? cover.data.covered.length > 0
                ? t('signals.dialog.covers', { count: cover.data.covered.length })
                : t('signals.dialog.coversNone')
              : ''}
      </p>
      {awayOn && until === '' ? (
        <p className="text-sm text-muted text-pretty">{t('signals.dialog.awayNeeded')}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={awayBad || expireBad}>
          {t('signals.dialog.submit')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('signals.dialog.cancel')}
        </Button>
      </div>
    </form>
  );
}

// -------------------------------------------------------------- detections

function Detections() {
  const { t } = useTranslation();
  const q = useQuery<RulesData>({
    queryKey: ['signals', 'rules'],
    queryFn: () => api<RulesData>('/api/signals/rules'),
    staleTime: 30_000,
  });
  const failed = useLoadError(q);
  if (q.isError && !q.data)
    return (
      <InlineError
        {...loadError(t, 'signals.errors.load', failed.error ?? q.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!q.data)
    return (
      <div aria-busy>
        <span role="status" className="sr-only">
          {t('signals.loading')}
        </span>
        <Skeleton className="h-96 rounded-[var(--radius-card)]" />
      </div>
    );
  return (
    <div className="flex flex-col gap-6">
      <p className="max-w-3xl text-sm text-muted text-pretty">
        {t('signals.detections.intro', { days: PREVIEW_DAYS })} {t('signals.detections.saveHint')}
      </p>
      {RULE_ORDER.filter((id) => id !== 'dormancy').map((id) => {
        const rule = q.data.rules.find((r) => r.id === id);
        return rule ? <RuleCard key={id} rule={rule} /> : null;
      })}
      {/* Tidying, not misuse: apart from the rest, under its own title. */}
      <div className="flex flex-col gap-3 pt-2">
        <SectionTitle tight>{t('signals.detections.tidying')}</SectionTitle>
        <p className="max-w-3xl text-sm text-muted text-pretty">{t('signals.detections.tidyingHelp')}</p>
        {q.data.rules
          .filter((r) => r.id === 'dormancy')
          .map((rule) => (
            <RuleCard key={rule.id} rule={rule} />
          ))}
      </div>
      <StandingSettingsCard />
      <GeneralCard general={q.data.general} />
    </div>
  );
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The entries of a list field as the person types them: separated by commas or spaces. */
const entriesOf = (text: string): string[] =>
  text
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

function RuleCard({ rule }: { rule: RuleInfo }) {
  const { t } = useTranslation();
  const w = useWords();
  const toast = useToast();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Record<string, unknown> & { enabled: boolean }>(rule.settings);
  const [lists, setLists] = useState({
    deny: ((rule.settings.deny as string[] | undefined) ?? []).join(', '),
    allow: ((rule.settings.allow as string[] | undefined) ?? []).join(', '),
  });
  const geo = rule.id === 'geography';
  const settings = geo ? { ...draft, deny: entriesOf(lists.deny), allow: entriesOf(lists.allow) } : draft;
  const dirty = !sameJson(settings, rule.settings);
  const badEntry = geo
    ? [...entriesOf(lists.deny), ...entriesOf(lists.allow)].find((e) => parseEntry(e) === null)
    : undefined;
  const bad = (f: FieldDef) => {
    const v = draft[f.key];
    return typeof v !== 'number' || !Number.isFinite(v) || v < f.min || v > f.max || !Number.isInteger(v);
  };
  const invalid = rule.fields.some(bad) || badEntry !== undefined;
  const save = useMutation({
    mutationFn: () => api(`/api/signals/rules/${rule.id}`, { method: 'PUT', body: { settings } }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['signals'] });
      toast({ text: t('signals.toast.saved') });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  const test = useMutation({
    mutationFn: () =>
      api<Preview>(`/api/signals/rules/${rule.id}/preview`, {
        method: 'POST',
        body: { settings, days: PREVIEW_DAYS },
      }),
    onError: () => toast({ text: t('signals.errors.preview'), tone: 'critical' }),
  });
  const set = (key: string, value: unknown) => {
    test.reset();
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const unit = (u: FieldDef['unit']) => (u === 'count' ? undefined : t(`signals.units.${u}`));
  const r = test.data;
  const missing = rule.missing.length > 0;
  const body = (
    <>
      <p className="max-w-3xl text-sm text-muted text-pretty">{t(`signals.rules.${rule.id}.what`)}</p>
      <p className="text-sm text-muted">{t('signals.detections.counts', rule.counts)}</p>
      {rule.decided.total > 0 ? (
        <p className="text-sm text-muted">
          {t('signals.detections.rate', { expected: rule.decided.expected, total: rule.decided.total })}
        </p>
      ) : null}
      {missing ? (
        <p className="max-w-3xl text-sm text-pretty">
          {rule.missing.map((n) => t(`signals.detections.needs.${n}`)).join(' ')}
        </p>
      ) : null}
      <div className="max-w-56">
        <Toggle
          label={t('signals.detections.enabled')}
          checked={draft.enabled}
          onChange={(v) => set('enabled', v)}
        />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        {rule.fields.map((f) => (
          <NumberField
            key={f.key}
            label={t(`signals.fields.${f.key}`)}
            help={t(`signals.fieldHelp.${f.key}`)}
            value={draft[f.key] as number}
            min={f.min}
            max={f.max}
            unit={unit(f.unit)}
            invalid={bad(f)}
            onChange={(v) => set(f.key, v)}
          />
        ))}
      </div>
      {geo ? (
        <div className="flex max-w-xl flex-col gap-4">
          <Toggle
            label={t('signals.detections.geography.flagHosting')}
            help={t('signals.detections.geography.flagHostingHelp')}
            checked={draft.flagHosting === true}
            onChange={(v) => set('flagHosting', v)}
          />
          <TextField
            label={t('signals.detections.geography.deny')}
            help={t('signals.detections.geography.denyHelp')}
            value={lists.deny}
            onChange={(e) => {
              test.reset();
              setLists((l) => ({ ...l, deny: e.target.value }));
            }}
          />
          <TextField
            label={t('signals.detections.geography.allow')}
            help={t('signals.detections.geography.allowHelp')}
            value={lists.allow}
            onChange={(e) => {
              test.reset();
              setLists((l) => ({ ...l, allow: e.target.value }));
            }}
            error={badEntry ? t('signals.detections.geography.invalid', { entry: badEntry }) : undefined}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button busy={test.isPending} disabled={invalid} onClick={() => test.mutate()}>
          {test.isPending
            ? t('signals.detections.testing')
            : t('signals.detections.test', { days: PREVIEW_DAYS })}
        </Button>
        <Button
          variant="primary"
          busy={save.isPending}
          disabled={invalid || !dirty}
          onClick={() => save.mutate()}
        >
          {save.isPending ? t('signals.detections.saving') : t('signals.detections.save')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            test.reset();
            setDraft(rule.defaults);
            setLists({
              deny: ((rule.defaults.deny as string[] | undefined) ?? []).join(', '),
              allow: ((rule.defaults.allow as string[] | undefined) ?? []).join(', '),
            });
          }}
        >
          {t('signals.detections.reset')}
        </Button>
        {dirty ? <span className="text-sm text-muted">{t('signals.detections.unsaved')}</span> : null}
      </div>
      {r ? <PreviewText r={r} w={w} /> : null}
    </>
  );
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      {/* A row: its name, whether it is on, how many it has found. It opens to its fields, its test and its save. */}
      <Disclosure
        row
        title={
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-sm font-semibold">{ruleName(t, rule.id)}</span>
            <span className="text-sm text-muted">
              {rule.enabled ? t('signals.detections.on') : t('signals.detections.off')}
              {rule.enabled ? `. ${t('signals.detections.toLook', { count: rule.counts.open })}` : ''}
              {dirty ? `. ${t('signals.detections.unsaved')}` : ''}
            </span>
          </span>
        }
      >
        {body}
      </Disclosure>
    </Card>
  );
}

function PreviewText({ r, w }: { r: Preview; w: Words }) {
  const { t } = useTranslation();
  const lines = [
    r.people === 0
      ? t('signals.detections.result.noPeople', { days: r.days })
      : r.signals === 0
        ? t('signals.detections.result.none', { days: r.days, people: r.people })
        : t('signals.detections.result.some', {
            days: r.days,
            count: r.signals,
            flagged: r.flagged,
            people: r.people,
          }),
    // Read against the saved settings over the same days, and against what is open now.
    t('signals.detections.result.saved', { saved: r.saved.signals, open: r.openNow }),
    r.partial ? t('signals.detections.result.partial') : null,
    r.cityDays < r.days ? t('signals.detections.result.towns', { count: r.cityDays }) : null,
  ].filter(Boolean);
  const weeks = r.perWeek && r.signals > 0 && r.perWeek.length > 1 ? r.perWeek : null;
  return (
    <div className="flex max-w-3xl flex-col gap-2" role="status">
      <p className="text-sm font-medium">{t('signals.detections.result.title')}</p>
      <p className="text-sm text-pretty">{lines.join(' ')}</p>
      {weeks ? (
        <div className="flex flex-col gap-1">
          <div className="max-w-xs">
            <Sparkline
              values={weeks}
              label={t('signals.detections.result.weeks', { weeks: weeks.join(', ') })}
            />
          </div>
          <p className="text-xs text-muted">
            {t('signals.detections.result.weeks', { weeks: weeks.join(', ') })}
          </p>
        </div>
      ) : null}
      {r.samples.length > 0 ? (
        <ul
          className="flex flex-col gap-0.5 pl-4 text-sm text-muted"
          style={{ listStyle: 'disc' }}
          aria-label={t('signals.detections.result.examples')}
        >
          {r.samples.map((s, i) => (
            <li key={`${s.person.id}:${i}`}>
              {t('signals.detections.result.example', {
                name: s.person.name,
                what: summaryOf(t, { rule: r.rule, person: s.person, evidence: s.evidence } as Signal, w),
                confidence: t(`signals.confidence.${s.confidence}`).toLowerCase(),
                when: w.stamp(s.at),
              })}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function GeneralCard({ general }: { general: General }) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const [draft, setDraft] = useState(general);
  const warmBad = !(Number.isInteger(draft.warmupDays) && draft.warmupDays >= 0 && draft.warmupDays <= 90);
  const keepBad = !(Number.isInteger(draft.keepDays) && draft.keepDays >= 30 && draft.keepDays <= 1095);
  const save = useMutation({
    mutationFn: () => api('/api/signals/general', { method: 'PUT', body: draft }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['signals'] });
      toast({ text: t('signals.toast.saved') });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  return (
    <Card>
      <Disclosure title={t('signals.detections.general.title')}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-x-6 gap-y-4">
            <NumberField
              label={t('signals.detections.general.warmup')}
              help={t('signals.detections.general.warmupHelp')}
              value={draft.warmupDays}
              min={0}
              max={90}
              unit={t('signals.units.days')}
              invalid={warmBad}
              onChange={(v) => setDraft((d) => ({ ...d, warmupDays: v }))}
            />
            <NumberField
              label={t('signals.detections.general.keep')}
              help={t('signals.detections.general.keepHelp')}
              value={draft.keepDays}
              min={30}
              max={1095}
              unit={t('signals.units.days')}
              invalid={keepBad}
              onChange={(v) => setDraft((d) => ({ ...d, keepDays: v }))}
            />
          </div>
          <div>
            <Button
              variant="primary"
              busy={save.isPending}
              disabled={warmBad || keepBad || sameJson(draft, general)}
              onClick={() => save.mutate()}
            >
              {t('signals.detections.general.save')}
            </Button>
          </div>
        </div>
      </Disclosure>
    </Card>
  );
}
