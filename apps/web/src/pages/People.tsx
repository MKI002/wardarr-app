// People: who watches, and on which servers. The first screen is one chart: a
// row per person, a dot per server, sized by plays. Under it, what Wardarr
// thinks may be the same person with the reasons, which you accept or refuse;
// nothing is merged by itself, and every change can be undone. A person has a
// page of their own with where and when they watched, and the players known
// from their plays. Admins only.
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Confidence, DotGrid, Heatmap, Monogram, type DotGridRow } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { Dialog, DialogFooter } from '../components/Dialog';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  SectionTitle,
  Skeleton,
  TextField,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatDuration, formatRelative } from '../lib/format';

interface AccountView {
  id: number;
  kind: 'media' | 'seerr';
  instanceId: string;
  instanceName: string | null;
  account: string;
  label: string | null;
  lastPlayAt: string | null;
}
interface ServerRef {
  id: string;
  name: string | null;
}
interface Person {
  id: number;
  name: string;
  accounts: AccountView[];
  plays: number;
  playedMs: number;
  lastPlayAt: string | null;
  perServer: Record<string, { plays: number; playedMs: number }>;
}
interface PeopleData {
  days: number;
  hasPlays: boolean;
  servers: ServerRef[];
  people: Person[];
}
interface Subject {
  id: string;
  kind: 'viewer' | 'seerr';
  name: string;
  accounts: Array<AccountView & { key: string }>;
}
interface EvidenceView {
  kind: 'email' | 'seerr' | 'name' | 'device' | 'address';
  weight: number;
  ignored: string | null;
  detail?: string;
  a: { name: string; kind: string; instanceName: string | null } | null;
  b: { name: string; kind: string; instanceName: string | null } | null;
}
interface SuggestionView {
  key: string;
  tier: 'strong' | 'likely' | 'possible';
  score: number;
  pairs: Array<[string, string]>;
  left: Subject;
  right: Subject;
  evidence: EvidenceView[];
}
interface PersonData {
  days: number;
  person: { id: number; name: string };
  accounts: AccountView[];
  servers: ServerRef[];
  plays: number;
  playedMs: number;
  perDay: Array<{ day: string; instance: string; plays: number }>;
  devices: Array<{
    instance: string;
    name: string;
    client: string | null;
    platform: string | null;
    appVersion: string | null;
    plays: number;
    lastAt: string;
    sharedWith: number;
  }>;
  recent: Array<{
    id: number;
    instance: string;
    title: string;
    subtitle: string | null;
    startedAt: string;
    playedMs: number;
    user: string;
    client: string | null;
  }>;
}
interface ChangeView {
  id: number;
  at: string;
  kind: 'merge' | 'unlink' | 'linkSeerr' | 'rename' | 'apart';
  names: string[];
  undoneAt: string | null;
}

const RANGES = [7, 30, 90, 365] as const;
const DAY = 86_400_000;

const serverName = (servers: ServerRef[], id: string, fallback: string) =>
  servers.find((s) => s.id === id)?.name ?? fallback;

export function PeoplePage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/people' });
  const navigate = useNavigate({ from: '/people' });
  const days = search.range ?? 30;
  const setDays = (d: number) =>
    void navigate({
      search: (s) => ({ ...s, range: d === 30 ? undefined : (d as 7 | 90 | 365) }),
      replace: true,
    });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.people')}
        intro={t(search.person ? 'people.introPerson' : 'people.intro')}
        actions={
          <Choice
            label={t('people.range')}
            hideLabel
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={RANGES.map((d) => [String(d), t('people.days', { count: d })])}
          />
        }
      />
      {search.person ? <PersonPage id={search.person} days={days} /> : <Everyone days={days} />}
    </div>
  );
}

// ------------------------------------------------------------------ changes

/** Every change goes through here: a toast says what happened and offers Undo. */
function useChanges() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const refresh = () => client.invalidateQueries({ queryKey: ['people'] });
  const undo = useMutation({
    mutationFn: (id: number) => api(`/api/people/changes/${id}/undo`, { method: 'POST', body: {} }),
    onSuccess: () => {
      void refresh();
      toast({ text: t('people.toast.undone') });
    },
    onError: (e) => {
      void refresh();
      toast({ text: errorText(t, e).message, tone: 'critical' });
    },
  });
  const act = useMutation({
    mutationFn: (v: { method?: 'POST' | 'PUT'; path: string; body: unknown; done: string }) =>
      api<{ change: { id: number } | null }>(v.path, { method: v.method ?? 'POST', body: v.body }),
    onSuccess: (res, v) => {
      void refresh();
      toast({ text: v.done, undo: res.change ? () => undo.mutate(res.change!.id) : undefined });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  return { act, undo, busy: act.isPending || undo.isPending };
}

// ----------------------------------------------------------------- overview

function Everyone({ days }: { days: number }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate({ from: '/people' });
  const people = useQuery({
    queryKey: ['people', 'list', days],
    queryFn: () => api<PeopleData>(`/api/people?days=${days}`),
    placeholderData: (prev) => prev,
  });
  const suggestions = useQuery({
    queryKey: ['people', 'suggestions'],
    queryFn: () => api<{ suggestions: SuggestionView[] }>('/api/people/suggestions'),
    staleTime: 30_000,
  });
  const failed = useLoadError(people);
  const data = people.data;
  const busy = people.isPlaceholderData;
  const open = (id: number) => void navigate({ search: (s) => ({ ...s, person: id }) });

  if (failed.error && !data)
    return (
      <InlineError
        {...loadError(t, 'people.err.load', failed.error)}
        onRetry={() => void people.refetch()}
        busy={failed.retrying}
      />
    );
  if (!data) return <Skeleton className="h-96 rounded-[var(--radius-card)]" />;
  // A connection and no plays yet: say what will appear, not an empty chart.
  if (!data.hasPlays)
    return (
      <Card>
        <EmptyState
          title={t('people.waiting.title')}
          body={t('people.waiting.body', {
            servers: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
              data.servers.map((s) => s.name ?? '').filter(Boolean),
            ),
            count: data.servers.length,
          })}
        />
      </Card>
    );
  const shown = suggestions.data?.suggestions ?? [];
  return (
    <div
      className={`flex flex-col gap-6 transition-opacity ${busy ? 'opacity-60' : ''}`}
      aria-busy={busy || undefined}
    >
      {failed.error ? (
        <InlineError
          {...loadError(t, 'people.err.load', failed.error)}
          onRetry={() => void people.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      <Hero data={data} pending={shown.filter((s) => s.tier !== 'possible').length} onOpen={open} />
      {suggestions.isError ? (
        <InlineError
          message={t('people.err.suggestions')}
          next={t('ui.errors.genericLog')}
          onRetry={() => void suggestions.refetch()}
          busy={suggestions.isFetching}
        />
      ) : null}
      {shown.length > 0 ? <Suggestions list={shown} /> : null}
      <Changes />
    </div>
  );
}

function Hero({
  data,
  pending,
  onOpen,
}: {
  data: PeopleData;
  pending: number;
  onOpen: (id: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const watched = data.people.filter((p) => p.plays > 0);
  const several = watched.filter((p) => Object.values(p.perServer).filter((s) => s.plays > 0).length > 1);
  const linked = data.people.filter((p) => p.accounts.filter((a) => a.kind === 'media').length > 1);
  const serversUsed = data.servers.filter((s) => watched.some((p) => (p.perServer[s.id]?.plays ?? 0) > 0));
  const columns = data.servers.map((s) => ({ key: s.id, label: s.name ?? t('people.removedServer') }));
  const rows: DotGridRow[] = (all ? data.people : data.people.slice(0, 10)).map((p) => {
    const parts = data.servers
      .filter((s) => (p.perServer[s.id]?.plays ?? 0) > 0)
      .map((s) => t('people.row.part', { count: p.perServer[s.id]!.plays, server: s.name ?? '' }));
    const names = p.accounts.map((a) => a.label ?? a.account);
    return {
      key: String(p.id),
      name: p.name,
      meta:
        p.plays > 0
          ? `${t('people.playsCount', { count: p.plays })} · ${formatRelative(p.lastPlayAt, i18n.language)}`
          : undefined,
      sub:
        p.plays === 0 && p.lastPlayAt
          ? t('people.lastWatched', { when: formatRelative(p.lastPlayAt, i18n.language) })
          : names.length > 1 || names[0] !== p.name
            ? names.join(' · ')
            : undefined,
      values: data.servers.map((s) => p.perServer[s.id]?.plays ?? 0),
      label:
        p.plays > 0
          ? t('people.row.label', {
              name: p.name,
              count: p.plays,
              parts: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(parts),
            })
          : t('people.row.none', { name: p.name, count: data.days }),
    };
  });
  return (
    <Card className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Odometer text={String(watched.length)} className={BIG_NUMBER} />
          <span className="text-sm text-muted">
            {t('people.watchedIn', {
              count: watched.length,
              days: data.days,
              servers: t('people.serversCount', { count: serversUsed.length }),
            })}
          </span>
        </div>
        {/* The finding, in a sentence; the chart proves it. */}
        <p className="max-w-3xl text-base font-medium text-balance">
          {watched.length === 0
            ? t('people.finding.nobody', { count: data.days })
            : several.length === 0
              ? t('people.finding.oneEach', { count: watched.length })
              : t('people.finding.several', { several: several.length, total: watched.length })}{' '}
          {pending > 0 ? (
            <a href="#same-person" className="text-accent underline-offset-2 hover:underline">
              {t('people.finding.pending', { count: pending })}
            </a>
          ) : linked.length > 0 ? (
            <span className="text-muted">{t('people.finding.linked', { count: linked.length })}</span>
          ) : null}
        </p>
      </div>
      <DotGrid
        rows={rows}
        columns={columns}
        label={t('people.chart.label')}
        valueLabel={(r, c, v) =>
          v > 0
            ? t('people.chart.value', { name: rows[r]?.name, server: columns[c]?.label, count: v })
            : t('people.chart.zero', { name: rows[r]?.name, server: columns[c]?.label })
        }
        onPick={(r) => onOpen(Number(rows[r]!.key))}
        legend={t('people.chart.legend', { count: data.days })}
      />
      {data.people.length > 10 ? (
        <div>
          <Button variant="ghost" onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? t('people.showFewer') : t('people.showAll', { count: data.people.length })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------- suggestions

const TIER_TONE: Record<SuggestionView['tier'], Tone> = { strong: 'ok', likely: 'info', possible: 'neutral' };

function Suggestions({ list, only }: { list: SuggestionView[]; only?: number }) {
  const { t } = useTranslation();
  const [more, setMore] = useState(false);
  const rest =
    only === undefined ? list : list.filter((s) => s.left.id === String(only) || s.right.id === String(only));
  const firm = rest.filter((s) => s.tier !== 'possible');
  const weak = rest.filter((s) => s.tier === 'possible');
  if (rest.length === 0) return null;
  const visible = more ? firm : firm.slice(0, 4);
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div id="same-person" className="scroll-mt-24">
        <SectionTitle>{t(only === undefined ? 'people.same.title' : 'people.same.titleOne')}</SectionTitle>
        <p className="-mt-1 max-w-3xl text-sm text-muted">{t('people.same.intro')}</p>
      </div>
      {visible.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {visible.map((s) => (
            <li key={s.key}>
              <SuggestionCard s={s} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('people.same.noneFirm')}</p>
      )}
      {firm.length > 4 ? (
        <div>
          <Button variant="ghost" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? t('people.showFewer') : t('people.same.showMore', { count: firm.length - 4 })}
          </Button>
        </div>
      ) : null}
      {weak.length > 0 ? (
        <Disclosure title={t('people.same.weak', { count: weak.length })}>
          <ul className="flex flex-col gap-3">
            {weak.map((s) => (
              <li key={s.key}>
                <SuggestionCard s={s} />
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </Card>
  );
}

function SubjectLine({ s }: { s: Subject }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <Monogram name={s.name} />
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">{s.name}</span>
        <span className="text-xs text-muted">
          {s.accounts
            .map((a) =>
              a.kind === 'seerr'
                ? t('people.accountSeerr', { name: a.label ?? a.account })
                : t('people.account', {
                    account: a.account,
                    server: a.instanceName ?? t('people.removedServer'),
                  }),
            )
            .join(' · ')}
        </span>
      </div>
    </div>
  );
}

function SuggestionCard({ s }: { s: SuggestionView }) {
  const { t } = useTranslation();
  const { act, busy } = useChanges();
  const seerr = s.left.kind === 'seerr' ? s.left : s.right.kind === 'seerr' ? s.right : null;
  const viewer = seerr ? (seerr === s.left ? s.right : s.left) : null;
  // The older person keeps their name when two become one.
  const [keep, other] = Number(s.left.id) < Number(s.right.id) ? [s.left, s.right] : [s.right, s.left];
  // One segment per kind of evidence that counts, as wide as its points.
  const counted = [...new Map(s.evidence.filter((e) => e.weight > 0).map((e) => [e.kind, e])).values()].map(
    (e) => ({
      key: e.kind,
      weight: e.weight,
      label: t('people.confidence.part', { kind: t(`people.confidence.kind.${e.kind}`), points: e.weight }),
    }),
  );
  const accept = () =>
    seerr && viewer
      ? act.mutate({
          path: '/api/people/link-seerr',
          body: {
            viewer: Number(viewer.id),
            instanceId: seerr.accounts[0]!.instanceId,
            externalId: Number(seerr.accounts[0]!.account),
          },
          done: t('people.toast.linkedSeerr', { seerr: seerr.name, name: viewer.name }),
        })
      : act.mutate({
          path: '/api/people/merge',
          body: { into: Number(keep.id), from: Number(other.id) },
          done: t('people.toast.merged', { a: other.name, b: keep.name }),
        });
  const apart = () =>
    act.mutate({
      path: '/api/people/apart',
      body: { pairs: s.pairs, names: [s.left.name, s.right.name] },
      done: t('people.toast.apart', { a: s.left.name, b: s.right.name }),
    });
  return (
    <article
      className="flex flex-col gap-3 rounded-xl border border-border p-4"
      aria-label={t('people.same.aria', { a: s.left.name, b: s.right.name })}
    >
      <div className="flex flex-col gap-2">
        <div>
          <Badge tone={TIER_TONE[s.tier]}>{t(`people.tier.${s.tier}`)}</Badge>
        </div>
        <Confidence
          label={t('people.confidence.label', {
            tier: t(`people.tier.${s.tier}`),
            parts: counted.map((p) => p.label).join(', '),
          })}
          parts={counted}
          steps={[
            { at: 25, label: t('people.confidence.possible') },
            { at: 55, label: t('people.confidence.likely') },
            { at: 85, label: t('people.confidence.strong') },
          ]}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <SubjectLine s={s.left} />
        <SubjectLine s={s.right} />
      </div>
      <div>
        <h3 className="text-sm font-medium">{t('people.why')}</h3>
        <ul className="mt-1 flex flex-col gap-1">
          {s.evidence.map((e, i) => (
            <li key={i} className={`flex items-start gap-2 text-sm ${e.weight > 0 ? '' : 'text-muted'}`}>
              <span aria-hidden className={`mt-0.5 shrink-0 ${e.weight > 0 ? 'text-ok' : ''}`}>
                {e.weight > 0 ? '+' : '–'}
              </span>
              <span>
                {evidenceText(t, e)}
                {e.weight === 0 ? <span className="sr-only"> {t('people.evidence.notCounted')}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={accept} disabled={busy}>
          {seerr && viewer
            ? t('people.same.linkSeerr', { name: viewer.name })
            : t('people.same.merge', { name: keep.name })}
        </Button>
        <Button variant="secondary" onClick={apart} disabled={busy}>
          {t('people.same.apart')}
        </Button>
        <span className="text-xs text-muted">{t('people.same.undoable')}</span>
      </div>
    </article>
  );
}

function evidenceText(t: TFunction, e: EvidenceView): string {
  const a = e.a?.name ?? '';
  const b = e.b?.name ?? '';
  const sa = e.a?.instanceName ?? '';
  const sb = e.b?.instanceName ?? '';
  if (e.ignored) return t(`people.evidence.ignored.${e.ignored}`, { a, b, server: sa });
  if (e.kind === 'email') return t('people.evidence.email', { email: e.detail ?? '' });
  if (e.kind === 'name') return t('people.evidence.name', { a, b, sa, sb });
  if (e.kind === 'device') return t('people.evidence.device');
  if (e.kind === 'address') return t('people.evidence.address');
  // Seerr: the user is one of the two, or it is what links the two accounts.
  if (e.a?.kind === 'seerr' || e.b?.kind === 'seerr') {
    const [user, acc] = e.a?.kind === 'seerr' ? [e.a, e.b] : [e.b, e.a];
    return t('people.evidence.seerrAlias', {
      seerr: user?.name ?? '',
      name: acc?.name ?? e.detail ?? '',
      server: acc?.instanceName ?? '',
    });
  }
  return t('people.evidence.seerrBoth', { a, b, seerr: e.detail ?? '' });
}

// ------------------------------------------------------------------ changes

function Changes() {
  const { t, i18n } = useTranslation();
  const { undo, busy } = useChanges();
  const q = useQuery({
    queryKey: ['people', 'changes'],
    queryFn: () => api<{ changes: ChangeView[] }>('/api/people/changes'),
  });
  const list = q.data?.changes ?? [];
  if (list.length === 0) return null;
  return (
    <Disclosure title={t('people.changes.title', { count: list.length })}>
      <p className="max-w-3xl text-sm text-muted">{t('people.changes.intro')}</p>
      <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
        {list.slice(0, 15).map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5">
            <div className="flex min-w-0 flex-col">
              <span className={`text-sm ${c.undoneAt ? 'text-muted line-through' : ''}`}>
                {t(`people.changes.kind.${c.kind}`, { a: c.names[0] ?? '', b: c.names[1] ?? '' })}
              </span>
              <span className="text-xs text-muted">
                {formatRelative(c.at, i18n.language)}
                {c.undoneAt ? ` · ${t('people.changes.undone')}` : ''}
              </span>
            </div>
            {c.undoneAt ? null : (
              <Button variant="ghost" disabled={busy} onClick={() => undo.mutate(c.id)}>
                {t('ui.common.undo')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

// ------------------------------------------------------------------- person

function PersonPage({ id, days }: { id: number; days: number }) {
  const { t, i18n } = useTranslation();
  const q = useQuery({
    queryKey: ['people', 'person', id, days],
    queryFn: () => api<PersonData>(`/api/people/${id}?days=${days}`),
    placeholderData: (prev) => prev,
  });
  const suggestions = useQuery({
    queryKey: ['people', 'suggestions'],
    queryFn: () => api<{ suggestions: SuggestionView[] }>('/api/people/suggestions'),
    staleTime: 30_000,
  });
  const failed = useLoadError(q);
  const back = (
    <Link
      to="/people"
      search={{ range: days === 30 ? undefined : (days as 7 | 90 | 365) }}
      className="inline-flex min-h-11 w-fit items-center gap-1 rounded-md text-sm font-medium text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
    >
      <span aria-hidden>←</span> {t('people.back')}
    </Link>
  );
  if (q.isError && !q.data)
    return (
      <div className="flex flex-col gap-4">
        {back}
        <InlineError
          {...(q.error && (q.error as { status?: number }).status === 404
            ? { message: t('people.err.gone'), next: t('people.err.goneNext') }
            : loadError(t, 'people.err.person', failed.error ?? q.error))}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      </div>
    );
  const d = q.data;
  if (!d)
    return (
      <div className="flex flex-col gap-4">
        {back}
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
    );
  return (
    <div
      className={`flex flex-col gap-6 transition-opacity ${q.isPlaceholderData ? 'opacity-60' : ''}`}
      aria-busy={q.isPlaceholderData || undefined}
    >
      {back}
      <Header d={d} />
      <Where d={d} language={i18n.language} />
      {suggestions.data ? <Suggestions list={suggestions.data.suggestions} only={d.person.id} /> : null}
      <Devices d={d} />
      <Recent d={d} />
    </div>
  );
}

function Header({ d }: { d: PersonData }) {
  const { t } = useTranslation();
  const { act, busy } = useChanges();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(d.person.name);
  const media = d.accounts.filter((a) => a.kind === 'media');
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <Monogram name={d.person.name} size="size-12" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="truncate text-xl font-semibold tracking-tight">{d.person.name}</h2>
          <p className="text-sm text-muted tabular-nums">
            {t('people.person.summary', {
              plays: t('people.playsCount', { count: d.plays }),
              time: formatDuration(Math.round(d.playedMs / 1000)),
              days: d.days,
            })}
          </p>
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            setName(d.person.name);
            setRenaming(true);
          }}
        >
          {t('people.rename.button')}
        </Button>
      </div>
      <div>
        <h3 className="text-sm font-medium">{t('people.person.accounts')}</h3>
        <ul className="mt-2 flex flex-wrap gap-2">
          {d.accounts.map((a) => {
            const canTakeOut = a.kind === 'seerr' || media.length > 1;
            return (
              <li
                key={a.id}
                className="flex items-center gap-1 rounded-full border border-border py-0.5 pr-1 pl-3 text-sm"
              >
                <span>
                  {a.kind === 'seerr'
                    ? t('people.accountSeerr', { name: a.label ?? a.account })
                    : t('people.account', {
                        account: a.account,
                        server: a.instanceName ?? t('people.removedServer'),
                      })}
                </span>
                {canTakeOut ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={t('people.person.takeOutLabel', { account: a.label ?? a.account })}
                    onClick={() =>
                      act.mutate({
                        path: '/api/people/unlink',
                        body: { account: a.id },
                        done: t('people.toast.takenOut', {
                          account: a.label ?? a.account,
                          name: d.person.name,
                        }),
                      })
                    }
                  >
                    {t('people.person.takeOut')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {media.length === 1 ? (
          <p className="mt-2 text-xs text-muted">{t('people.person.oneAccount')}</p>
        ) : null}
      </div>
      <Dialog
        open={renaming}
        onOpenChange={setRenaming}
        title={t('people.rename.title')}
        description={t('people.rename.body')}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            act.mutate({
              method: 'PUT',
              path: `/api/people/${d.person.id}/name`,
              body: { name: name.trim() },
              done: t('people.toast.renamed', { name: name.trim() }),
            });
            setRenaming(false);
          }}
        >
          <TextField
            label={t('people.rename.label')}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            data-autofocus
          />
          <DialogFooter className="sm:justify-end">
            <Button variant="ghost" type="button" onClick={() => setRenaming(false)}>
              {t('ui.common.cancel')}
            </Button>
            <Button variant="primary" type="submit" disabled={!name.trim()}>
              {t('people.rename.save')}
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    </Card>
  );
}

/** Days in the range as UTC dates, oldest first; the server buckets plays by UTC day. */
function dayList(days: number): string[] {
  const end = Math.floor(Date.now() / DAY) * DAY;
  return Array.from({ length: days }, (_, i) =>
    new Date(end - (days - 1 - i) * DAY).toISOString().slice(0, 10),
  );
}

function Where({ d, language }: { d: PersonData; language: string }) {
  const { t } = useTranslation();
  // Past a month a column is a week, so the cells stay wide enough to read on a phone.
  const weekly = d.days > 31;
  const all = useMemo(() => dayList(d.days), [d.days]);
  const columns = weekly ? Math.ceil(all.length / 7) : all.length;
  // Weekly columns count back from today, so the last column is the newest week.
  const colOf = (day: string) => {
    const i = all.indexOf(day);
    return i < 0 ? -1 : weekly ? columns - 1 - Math.floor((all.length - 1 - i) / 7) : i;
  };
  const lanes = d.servers.filter(
    (s) =>
      d.accounts.some((a) => a.instanceId === s.id && a.kind === 'media') ||
      d.perDay.some((p) => p.instance === s.id),
  );
  if (d.plays === 0)
    return (
      <Card className="flex flex-col gap-2">
        <SectionTitle>{t('people.where.title')}</SectionTitle>
        <p className="text-sm text-muted">{t('people.finding.person.none', { count: d.days })}</p>
      </Card>
    );
  const values = lanes.map((s) => {
    const row = Array<number>(columns).fill(0);
    for (const p of d.perDay) {
      const c = p.instance === s.id ? colOf(p.day) : -1;
      if (c >= 0) row[c] = (row[c] ?? 0) + p.plays;
    }
    return row;
  });
  const per = lanes.map((s) => ({
    s,
    plays: d.perDay.filter((p) => p.instance === s.id).reduce((n, p) => n + p.plays, 0),
  }));
  per.sort((x, y) => y.plays - x.plays);
  const top = per[0]!;
  const used = per.filter((p) => p.plays > 0);
  const weekdayTotals = Array<number>(7).fill(0);
  for (const p of d.perDay) weekdayTotals[new Date(`${p.day}T12:00:00Z`).getUTCDay()]! += p.plays;
  const busiest = weekdayTotals.indexOf(Math.max(...weekdayTotals));
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, 7 + busiest)),
  );
  const fmt = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  // The first day shown in a column.
  const dateOfCol = (c: number) =>
    weekly ? all[Math.max(0, all.length - 1 - (columns - 1 - c) * 7 - 6)]! : all[c]!;
  const finding =
    used.length > 1
      ? t('people.finding.person.several', {
          server: top.s.name ?? '',
          percent: Math.round((top.plays / d.plays) * 100),
          others: new Intl.ListFormat(language, { type: 'conjunction' }).format(
            used.slice(1).map((u) => u.s.name ?? ''),
          ),
        })
      : t('people.finding.person.one', { count: d.plays, server: top.s.name ?? '' });
  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{t('people.where.title')}</SectionTitle>
      <Heatmap
        rows={lanes.map((s) => s.name ?? t('people.removedServer'))}
        labelWidth="6.5rem"
        columns={columns}
        values={values}
        label={t('people.where.label')}
        summary={`${finding} ${t('people.finding.person.day', { day: weekday })}`}
        cellLabel={(r, c, v) =>
          t(weekly ? 'people.where.cellWeek' : 'people.where.cell', {
            server: lanes[r]?.name ?? '',
            date: fmt.format(new Date(`${dateOfCol(c)}T12:00:00Z`)),
            count: v,
          })
        }
        columnTicks={[
          [0, fmt.format(new Date(`${all[0]}T12:00:00Z`))],
          [columns, fmt.format(new Date(`${all.at(-1)}T12:00:00Z`))],
        ]}
        less={t('people.where.less')}
        more={t('people.where.more')}
        caption={t(weekly ? 'people.where.captionWeek' : 'people.where.caption')}
      />
    </Card>
  );
}

function Detail({ children }: { children: ReactNode }) {
  return <li className="flex flex-col gap-0.5 px-4 py-3 sm:px-5">{children}</li>;
}

function Devices({ d }: { d: PersonData }) {
  const { t, i18n } = useTranslation();
  if (d.devices.length === 0) return null;
  return (
    <Card className="overflow-hidden !p-0">
      <div className="px-4 pt-4 sm:px-5">
        <SectionTitle>{t('people.devices.title')}</SectionTitle>
        <p className="-mt-1 max-w-3xl pb-3 text-sm text-muted">{t('people.devices.intro')}</p>
      </div>
      <ul className="divide-y divide-border border-t border-border">
        {d.devices.map((v, i) => (
          <Detail key={i}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 truncate text-sm font-medium">{v.name}</span>
              <span className="text-xs text-muted tabular-nums">
                {t('people.playsCount', { count: v.plays })} · {formatRelative(v.lastAt, i18n.language)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <span>
                {[v.client, v.platform, v.appVersion].filter(Boolean).join(' · ') ||
                  t('people.devices.unknownApp')}
                {' · '}
                {serverName(d.servers, v.instance, t('people.removedServer'))}
              </span>
              {v.sharedWith > 0 ? (
                <Badge tone="neutral">{t('people.devices.shared', { count: v.sharedWith })}</Badge>
              ) : null}
            </div>
          </Detail>
        ))}
      </ul>
    </Card>
  );
}

function Recent({ d }: { d: PersonData }) {
  const { t, i18n } = useTranslation();
  if (d.recent.length === 0) return null;
  return (
    <Card className="overflow-hidden !p-0">
      <div className="px-4 pt-4 sm:px-5">
        <SectionTitle>{t('people.recent.title')}</SectionTitle>
      </div>
      <ul className="divide-y divide-border border-t border-border">
        {d.recent.map((p) => (
          <Detail key={p.id}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 truncate text-sm font-medium">
                {p.title}
                {p.subtitle ? <span className="font-normal text-muted"> · {p.subtitle}</span> : null}
              </span>
              <span className="text-xs text-muted tabular-nums">
                {formatRelative(p.startedAt, i18n.language)}
              </span>
            </div>
            <span className="text-xs text-muted">
              {t('people.recent.where', {
                server: serverName(d.servers, p.instance, t('people.removedServer')),
                account: p.user,
              })}
              {p.client ? ` · ${p.client}` : ''} · {formatDuration(Math.round(p.playedMs / 1000))}
            </span>
          </Detail>
        ))}
      </ul>
    </Card>
  );
}
