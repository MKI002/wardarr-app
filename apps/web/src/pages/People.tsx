// People: who watches, and on which servers. The first screen is one chart: a
// row per person, a dot per server, sized by plays. Under it, what Wardarr
// thinks may be the same person with the reasons, which you accept or refuse;
// nothing is merged by itself, and every change can be undone. A person has a
// page of their own with where and when they watched, and the players known
// from their plays. Admins only.
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Confidence,
  confidenceColor,
  DotGrid,
  Heatmap,
  Monogram,
  type DotGridRow,
} from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { Dialog, DialogFooter } from '../components/Dialog';
import { bandName, StandingSection, useStandingList } from '../components/standing/Standing';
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
  SectionTitle,
  Skeleton,
  TextField,
  useLoadError,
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
  /** Imported plays without a play time: the time is what is known. */
  noTime: number;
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
    noTime: boolean;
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
/** People listed at first, and how many each "show more" adds. */
const FIRST_ROWS = 10;
const MORE_ROWS = 25;
const FIRM_SHOWN = 2;
const WEAK_SHOWN = 5;
const CHANGES_SHOWN = 8;

/** A phone-width screen, for the few things that cannot just wrap. */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(max-width: 639px)');
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia('(max-width: 639px)').matches,
    () => false,
  );
}

/** The row to put the focus back on when the person page is left: the one opened, or the first. */
let cameFrom: number | 'first' | null = null;

/** Puts the focus on a suggestion's main button, or on the section, once the card that had it is gone. */
const focusSuggestion = (nextKey: string | undefined) => () =>
  (nextKey
    ? document.querySelector<HTMLElement>(`[data-suggestion="${CSS.escape(nextKey)}"] [data-primary]`)
    : null) ?? document.getElementById('same-person');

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
        intro={search.person ? undefined : t('people.intro')}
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
      {search.person ? (
        <PersonPage id={search.person} days={days} />
      ) : (
        <>
          <Terms />
          <Everyone days={days} />
        </>
      )}
    </div>
  );
}

/** What the words on this page mean, so a login, a viewer and a Seerr user are not mixed up. */
function Terms() {
  const { t } = useTranslation();
  return (
    <dl className="-mt-2 grid max-w-3xl gap-x-3 gap-y-0.5 text-sm text-muted sm:grid-cols-[max-content_1fr]">
      {(['viewer', 'seerr', 'login'] as const).map((k) => (
        <Fragment key={k}>
          <dt className="font-medium text-text">{t(`people.terms.${k}.name`)}</dt>
          <dd className="mb-1.5 sm:mb-0">{t(`people.terms.${k}.text`)}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

// ------------------------------------------------------------------ changes

/** Every change goes through here: a toast says what happened and offers Undo. */
function useChanges() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['people'] }),
      client.invalidateQueries({ queryKey: ['standing'] }),
    ]);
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
    mutationFn: (v: {
      method?: 'POST' | 'PUT';
      path: string;
      body: unknown;
      done: string;
      /** Where the focus goes when the message leaves. */
      focusAfter?: () => HTMLElement | null | undefined;
    }) => api<{ change: { id: number } | null }>(v.path, { method: v.method ?? 'POST', body: v.body }),
    onSuccess: (res, v) => {
      void refresh();
      // The focus goes to Undo: the message is gone in seconds, and a keyboard could not reach it otherwise.
      toast({
        text: v.done,
        undo: res.change ? () => undo.mutate(res.change!.id) : undefined,
        focusUndo: true,
        focusAfter: v.focusAfter,
      });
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
  const standing = useStandingList();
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
    <div className="flex flex-col gap-6" aria-busy={busy || undefined}>
      {failed.error ? (
        <InlineError
          {...loadError(t, 'people.err.load', failed.error)}
          onRetry={() => void people.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      <Hero
        data={data}
        pending={shown.filter((s) => s.tier !== 'possible').length}
        onOpen={open}
        standing={standing}
      />
      {data.servers.length < 2 && shown.length === 0 && !suggestions.isError ? (
        <p className="max-w-3xl text-sm text-muted">{t('people.needsTwo')}</p>
      ) : null}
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
      <Marks />
    </div>
  );
}

function Hero({
  data,
  pending,
  onOpen,
  standing,
}: {
  data: PeopleData;
  pending: number;
  onOpen: (id: number) => void;
  standing: ReturnType<typeof useStandingList>;
}) {
  const { t, i18n } = useTranslation();
  // Only people with something counting against them are listed: a healthy row carries no mark.
  const marked = new Map((standing.data?.people ?? []).map((s) => [s.id, s]));
  const markedCount = data.people.filter((p) => marked.has(p.id)).length;
  const [limit, setLimit] = useState(FIRST_ROWS);
  const [query, setQuery] = useState('');
  const watched = data.people.filter((p) => p.plays > 0);
  const several = watched.filter((p) => Object.values(p.perServer).filter((s) => s.plays > 0).length > 1);
  const linked = data.people.filter((p) => p.accounts.filter((a) => a.kind === 'media').length > 1);
  const serversUsed = data.servers.filter((s) => watched.some((p) => (p.perServer[s.id]?.plays ?? 0) > 0));
  const columns = data.servers.map((s) => ({ key: s.id, label: s.name ?? t('people.removedServer') }));
  // Back from a person: the row that was opened takes the focus again.
  useEffect(() => {
    if (cameFrom === null) return;
    const row = document.querySelector<HTMLElement>(
      cameFrom === 'first' ? '[data-dot-row]' : `[data-dot-row="${cameFrom}"]`,
    );
    cameFrom = null;
    row?.focus();
  }, []);
  const q = query.trim().toLocaleLowerCase();
  const matching = q
    ? data.people.filter(
        (p) =>
          p.name.toLocaleLowerCase().includes(q) ||
          p.accounts.some((a) => (a.label ?? a.account).toLocaleLowerCase().includes(q)),
      )
    : data.people;
  // Two people with one name need the server to tell them apart.
  const count = new Map<string, number>();
  for (const p of data.people)
    count.set(p.name.toLocaleLowerCase(), (count.get(p.name.toLocaleLowerCase()) ?? 0) + 1);
  const rows: DotGridRow[] = matching.slice(0, limit).map((p) => {
    const parts = data.servers
      .filter((s) => (p.perServer[s.id]?.plays ?? 0) > 0)
      .map((s) => t('people.row.part', { count: p.perServer[s.id]!.plays, server: s.name ?? '' }));
    const mark = marked.get(p.id);
    // A merged person shows their lowest history: said where the number is, so it is not read as an average.
    const merged = mark && mark.groups > 1 ? t('standing.people.merged', { count: mark.groups }) : '';
    const standingText = mark
      ? `${t('standing.people.row', { band: bandName(t, mark.band), standing: mark.standing })} ${merged}`.trim()
      : '';
    const named = p.accounts.map((a) =>
      a.kind === 'seerr'
        ? t('people.accountSeerr', { name: a.label ?? a.account })
        : (count.get(p.name.toLocaleLowerCase()) ?? 0) > 1
          ? t('people.account', { account: a.account, server: a.instanceName ?? t('people.removedServer') })
          : (a.label ?? a.account),
    );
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
          : named.length > 1 || (count.get(p.name.toLocaleLowerCase()) ?? 0) > 1 || named[0] !== p.name
            ? named.join(' · ')
            : undefined,
      badge: mark
        ? t('standing.people.badge', { band: bandName(t, mark.band), standing: mark.standing })
        : undefined,
      badgeTitle: mark ? merged || t('standing.title') : undefined,
      values: data.servers.map((s) => p.perServer[s.id]?.plays ?? 0),
      label: `${
        p.plays > 0
          ? t('people.row.label', {
              name: p.name,
              count: p.plays,
              parts: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(parts),
            })
          : t('people.row.none', { name: p.name, count: data.days })
      } ${standingText}`.trim(),
    };
  });
  return (
    <Card className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-2">
        {/* The number first, its caption under it. */}
        <div className="flex flex-col">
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
              : t('people.finding.several', { count: several.length })}{' '}
          {pending > 0 ? (
            <a
              href="#same-person"
              className="text-accent underline-offset-2 hover:underline"
              onClick={(e) => {
                // The link takes the focus with it: the section is where the reading goes on.
                e.preventDefault();
                const el = document.getElementById('same-person');
                el?.scrollIntoView({ block: 'start' });
                el?.focus({ preventScroll: true });
              }}
            >
              {t('people.finding.pending', { count: pending })}
            </a>
          ) : linked.length > 0 ? (
            <span className="text-muted">{t('people.finding.linked', { count: linked.length })}</span>
          ) : null}
          {markedCount > 0 ? (
            <span className="text-muted"> {t('standing.people.some', { count: markedCount })}</span>
          ) : null}
        </p>
        {standing.isError ? (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
            {t('standing.people.error')}
            <Button variant="ghost" onClick={() => void standing.refetch()}>
              {t('standing.people.retry')}
            </Button>
          </p>
        ) : null}
      </div>
      {data.people.length > FIRST_ROWS ? (
        <div className="max-w-xs">
          <TextField
            label={t('people.filter.label')}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(FIRST_ROWS);
            }}
          />
        </div>
      ) : null}
      {rows.length === 0 ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
          {t('people.filter.none', { q: query.trim() })}
          <Button variant="ghost" onClick={() => setQuery('')}>
            {t('people.filter.showAll')}
          </Button>
        </p>
      ) : (
        <DotGrid
          rows={rows}
          columns={columns}
          label={t('people.chart.label')}
          valueLabel={(r, c, v) =>
            v > 0
              ? t('people.chart.value', { name: rows[r]?.name, server: columns[c]?.label, count: v })
              : t('people.chart.zero', { name: rows[r]?.name, server: columns[c]?.label })
          }
          onPick={(r) => {
            cameFrom = Number(rows[r]!.key);
            onOpen(cameFrom);
          }}
          legend={t('people.chart.legend', { count: data.days })}
        />
      )}
      {matching.length > limit || limit > FIRST_ROWS ? (
        <div className="flex flex-wrap gap-2">
          {matching.length > limit ? (
            <Button variant="ghost" onClick={() => setLimit(limit + MORE_ROWS)}>
              {t('people.showMoreCount', { count: Math.min(MORE_ROWS, matching.length - limit) })}
            </Button>
          ) : null}
          {limit > FIRST_ROWS ? (
            <Button variant="ghost" onClick={() => setLimit(FIRST_ROWS)}>
              {t('people.showFewer')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------- suggestions

function Suggestions({ list, only }: { list: SuggestionView[]; only?: number }) {
  const { t } = useTranslation();
  const [more, setMore] = useState(false);
  const [moreWeak, setMoreWeak] = useState(false);
  const rest =
    only === undefined ? list : list.filter((s) => s.left.id === String(only) || s.right.id === String(only));
  const firm = rest.filter((s) => s.tier !== 'possible');
  const weak = rest.filter((s) => s.tier === 'possible');
  if (rest.length === 0) return null;
  const visible = more ? firm : firm.slice(0, FIRM_SHOWN);
  const weakShown = moreWeak ? weak : weak.slice(0, WEAK_SHOWN);
  // Where the focus goes after a card is acted on: the next card shown, else the section.
  const after = (key: string) => {
    const at = visible.findIndex((s) => s.key === key);
    return focusSuggestion(visible[at + 1]?.key ?? visible[at - 1]?.key);
  };
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div id="same-person" tabIndex={-1} className="scroll-mt-24 outline-none">
        <SectionTitle>{t(only === undefined ? 'people.same.title' : 'people.same.titleOne')}</SectionTitle>
        <p className="-mt-1 max-w-3xl text-sm text-muted">{t('people.same.intro')}</p>
      </div>
      {visible.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {visible.map((s) => (
            <li key={s.key}>
              <SuggestionCard s={s} focusAfter={after(s.key)} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('people.same.noneFirm')}</p>
      )}
      {firm.length > FIRM_SHOWN ? (
        <div>
          <Button variant="ghost" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? t('people.showFewer') : t('people.same.showMore', { count: firm.length - FIRM_SHOWN })}
          </Button>
        </div>
      ) : null}
      {weak.length > 0 ? (
        <Disclosure title={t('people.same.weak', { count: weak.length })}>
          <p className="max-w-3xl text-sm text-muted">{t('people.same.weakIntro')}</p>
          <ul className="flex flex-col gap-3">
            {weakShown.map((s) => (
              <li key={s.key}>
                <SuggestionCard s={s} focusAfter={focusSuggestion(weak.find((w) => w.key !== s.key)?.key)} />
              </li>
            ))}
          </ul>
          {weak.length > WEAK_SHOWN ? (
            <div>
              <Button variant="ghost" onClick={() => setMoreWeak(!moreWeak)} aria-expanded={moreWeak}>
                {moreWeak
                  ? t('people.showFewer')
                  : t('people.same.showMore', { count: weak.length - WEAK_SHOWN })}
              </Button>
            </div>
          ) : null}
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

function SuggestionCard({
  s,
  focusAfter,
}: {
  s: SuggestionView;
  focusAfter: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  const { act, busy } = useChanges();
  const seerr = s.left.kind === 'seerr' ? s.left : s.right.kind === 'seerr' ? s.right : null;
  const viewer = seerr ? (seerr === s.left ? s.right : s.left) : null;
  // The older person keeps their name when two become one.
  const [keep, other] = Number(s.left.id) < Number(s.right.id) ? [s.left, s.right] : [s.right, s.left];
  // One segment per kind of evidence that counts, as wide as its points; its row carries the same colour.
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
          focusAfter,
        })
      : act.mutate({
          path: '/api/people/merge',
          body: { into: Number(keep.id), from: Number(other.id) },
          done: t('people.toast.merged', { a: other.name, b: keep.name }),
          focusAfter,
        });
  const apart = () =>
    act.mutate({
      path: '/api/people/apart',
      body: { pairs: s.pairs },
      done: t('people.toast.apart', { a: s.left.name, b: s.right.name }),
      focusAfter,
    });
  const seen = new Set<string>();
  return (
    <article
      data-suggestion={s.key}
      className="flex flex-col gap-3 rounded-xl bg-surface-2 p-4"
      aria-label={t('people.same.aria', { a: s.left.name, b: s.right.name })}
    >
      <div className="flex flex-col gap-2">
        <div>
          <Badge tone="neutral">{t(`people.tier.${s.tier}`)}</Badge>
        </div>
        <Confidence
          label={t('people.confidence.label', {
            tier: t(`people.tier.${s.tier}`),
            parts: counted.map((p) => p.label).join(', '),
          })}
          parts={counted}
          steps={[
            [25, t('people.tierShort.possible')],
            [55, t('people.tierShort.likely')],
            [85, t('people.tierShort.strong')],
          ]}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <SubjectLine s={s.left} />
        <SubjectLine s={s.right} />
      </div>
      <div>
        <p className="text-sm font-medium">{t('people.why')}</p>
        <ul className="mt-1 flex flex-col gap-1.5">
          {s.evidence.map((e, i) => {
            // The first finding of a kind that counts is the colour in the bar.
            const again = e.weight > 0 && seen.has(e.kind);
            const at = e.weight > 0 && !again ? counted.findIndex((c) => c.key === e.kind) : -1;
            if (e.weight > 0) seen.add(e.kind);
            return (
              <li
                key={i}
                className={`flex flex-col gap-0.5 text-sm sm:flex-row sm:items-start sm:gap-2 ${e.weight > 0 ? '' : 'text-muted'}`}
              >
                <span
                  aria-hidden
                  className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums sm:mt-0.5 sm:w-14"
                >
                  {at >= 0 ? (
                    <>
                      <span className="size-2.5 rounded-sm" style={{ background: confidenceColor(at) }} />+
                      {e.weight}
                    </>
                  ) : (
                    <span className="sm:pl-4">–</span>
                  )}
                </span>
                <span>
                  {evidenceText(t, e)}
                  {again ? <span className="text-muted"> {t('people.evidence.once')}</span> : null}
                  {e.weight === 0 ? (
                    <span className="sr-only"> {t('people.evidence.notCounted')}</span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={s.tier === 'possible' ? 'secondary' : 'primary'}
          data-primary
          onClick={accept}
          disabled={busy}
        >
          {seerr && viewer
            ? t('people.same.linkSeerr', { name: viewer.name })
            : t('people.same.merge', { name: keep.name })}
        </Button>
        <Button variant="secondary" onClick={apart} disabled={busy}>
          {t('people.same.apart')}
        </Button>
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
  const [all, setAll] = useState(false);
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
        {(all ? list : list.slice(0, CHANGES_SHOWN)).map((c) => (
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
      {list.length > CHANGES_SHOWN && !all ? (
        <div>
          <Button variant="ghost" onClick={() => setAll(true)}>
            {t('people.changes.showMore')}
          </Button>
        </div>
      ) : null}
    </Disclosure>
  );
}

// -------------------------------------------------------------------- marks

interface MarkView {
  pair: [string, string];
  left: { name: string; account: string; server: string | null };
  right: { name: string; account: string; server: string | null };
}

/** The pairs said to be apart: each can be taken off the list, and is suggested again. */
function Marks() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['people', 'marks'],
    queryFn: () => api<{ marks: MarkView[] }>('/api/people/marks'),
  });
  const remove = useMutation({
    mutationFn: (m: MarkView) => api('/api/people/marks/remove', { method: 'POST', body: { pair: m.pair } }),
    onSuccess: (_r, m) => {
      void client.invalidateQueries({ queryKey: ['people'] });
      toast({
        text: t('people.marks.removed', { a: m.left.name, b: m.right.name }),
        focusAfter: () => document.getElementById('same-person'),
      });
    },
    onError: (e) => toast({ text: errorText(t, e).message, tone: 'critical' }),
  });
  const list = q.data?.marks ?? [];
  if (list.length === 0) return null;
  const shown = (x: MarkView['left']) =>
    t('people.account', { account: x.name, server: x.server ?? t('people.removedServer') });
  return (
    <Disclosure title={t('people.marks.title', { count: list.length })}>
      <p className="max-w-3xl text-sm text-muted">{t('people.marks.intro')}</p>
      <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
        {list.map((m) => (
          <li
            key={m.pair.join('|')}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5"
          >
            <span className="text-sm">{t('people.marks.pair', { a: shown(m.left), b: shown(m.right) })}</span>
            <Button
              variant="ghost"
              disabled={remove.isPending}
              aria-label={t('people.marks.removeLabel', { a: shown(m.left), b: shown(m.right) })}
              onClick={() => remove.mutate(m)}
            >
              {t('people.marks.remove')}
            </Button>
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
    <div className="flex flex-col gap-6" aria-busy={q.isPlaceholderData || undefined}>
      {back}
      <Header d={d} />
      <StandingSection id={d.person.id} name={d.person.name} />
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
  const client = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate({ from: '/people' });
  const [renaming, setRenaming] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [dontSuggest, setDontSuggest] = useState(true);
  const [name, setName] = useState(d.person.name);
  const title = useRef<HTMLHeadingElement>(null);
  const media = d.accounts.filter((a) => a.kind === 'media');
  // Opening a person puts the focus on their name, where the page starts.
  useEffect(() => title.current?.focus({ preventScroll: true }), [d.person.id]);
  const forget = useMutation({
    mutationFn: () => api(`/api/people/${d.person.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setForgetting(false);
      void client.invalidateQueries({ queryKey: ['people'] });
      void client.invalidateQueries({ queryKey: ['standing'] });
      // The person this page was about is gone: the list's first row takes the focus.
      cameFrom = 'first';
      toast({ text: t('people.toast.forgotten', { name: d.person.name }) });
      void navigate({ search: (s) => ({ ...s, person: undefined }) });
    },
    onError: (e) => {
      setForgetting(false);
      toast({ text: errorText(t, e).message, tone: 'critical' });
    },
  });
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <Monogram name={d.person.name} size="size-12" />
        <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
          <h2
            ref={title}
            tabIndex={-1}
            className="truncate text-xl font-semibold tracking-tight outline-none"
          >
            {d.person.name}
          </h2>
          <p className="text-sm text-muted tabular-nums">
            {t('people.person.summary', {
              plays: t('people.playsCount', { count: d.plays }),
              time: formatDuration(Math.round(d.playedMs / 1000)),
              days: d.days,
            })}
            {d.noTime > 0 ? ` · ${t('people.person.noTime', { count: d.noTime })}` : ''}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button
            variant="secondary"
            onClick={() => {
              setName(d.person.name);
              setRenaming(true);
            }}
          >
            {t('people.rename.button')}
          </Button>
          <Button variant="secondary" onClick={() => setForgetting(true)}>
            {t('people.forget.button')}
          </Button>
          {/* What happened to this person's signals: the log, narrowed to them. */}
          <Link
            to="/signals"
            search={{ view: 'log', person: d.person.id }}
            className="inline-flex min-h-9 items-center justify-center rounded-lg border border-border px-3.5 text-sm font-medium transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {t('people.person.history')}
          </Link>
        </div>
      </div>
      <div>
        <p className="text-sm font-medium">{t('people.person.accounts')}</p>
        <ul className="mt-2 flex flex-wrap gap-2">
          {d.accounts.map((a, at) => {
            const canTakeOut = a.kind === 'seerr' || media.length > 1;
            const shown = a.label ?? a.account;
            const server = a.instanceName ?? t('people.removedServer');
            return (
              <li
                key={a.id}
                data-account-chip={a.id}
                className="flex items-center gap-1 rounded-full border border-border py-0.5 pr-1 pl-3 text-sm"
              >
                <span>
                  {a.kind === 'seerr'
                    ? t('people.accountSeerr', { name: shown })
                    : t('people.account', { account: a.account, server })}
                </span>
                {canTakeOut ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={
                      a.kind === 'seerr'
                        ? t('people.person.takeOutSeerrLabel', { account: shown })
                        : t('people.person.takeOutLabel', { account: shown, server })
                    }
                    onClick={() =>
                      act.mutate({
                        path: '/api/people/unlink',
                        body: { account: a.id, dontSuggest },
                        done: t(
                          a.kind === 'seerr'
                            ? 'people.toast.takenOutSeerr'
                            : dontSuggest
                              ? 'people.toast.takenOut'
                              : 'people.toast.takenOutOpen',
                          { account: shown, name: d.person.name },
                        ),
                        // The next chip, or the one before when this was the last: this one is gone.
                        focusAfter: () => {
                          const near = d.accounts[at + 1] ?? d.accounts[at - 1];
                          return (
                            document.querySelector<HTMLElement>(`[data-account-chip="${near?.id}"] button`) ??
                            title.current
                          );
                        },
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
        <p className="mt-2 max-w-3xl text-xs text-muted">
          {t(
            media.length === 1 && d.accounts.length === 1
              ? 'people.person.oneAccount'
              : 'people.person.takeOutHelp',
          )}
        </p>
        {media.length > 1 || d.accounts.some((a) => a.kind === 'seerr') ? (
          <div className="mt-1">
            <Checkbox
              label={t('people.person.dontSuggest')}
              checked={dontSuggest}
              onChange={setDontSuggest}
            />
          </div>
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
              focusAfter: () => title.current,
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
      <Dialog
        open={forgetting}
        onOpenChange={setForgetting}
        title={t('people.forget.title', { name: d.person.name })}
        description={t('people.forget.body')}
      >
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" type="button" onClick={() => setForgetting(false)} data-autofocus>
            {t('ui.common.cancel')}
          </Button>
          <Button variant="danger" type="button" disabled={forget.isPending} onClick={() => forget.mutate()}>
            {t('people.forget.confirm')}
          </Button>
        </DialogFooter>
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
  const narrow = useNarrow();
  // A column is a day, a week or four weeks, so there are never more cells than fit the card:
  // 30 on a phone (8 px each, the 30-day view in days), about 100 on a wide screen. Columns count
  // back from today and only whole ones are drawn: a first column of two days would look falsely
  // low, so the oldest few days that do not fill one are left off the map (the ticks say where it starts).
  const cap = narrow ? 30 : 100;
  const bucket = d.days <= cap ? 1 : Math.ceil(d.days / 7) <= cap ? 7 : 28;
  const everyDay = useMemo(() => dayList(d.days), [d.days]);
  const columns = Math.floor(everyDay.length / bucket);
  const all = everyDay.slice(everyDay.length - columns * bucket);
  const colOf = (day: string) => {
    const i = all.indexOf(day);
    return i < 0 ? -1 : Math.floor(i / bucket);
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
  // The last day in a column, and the first.
  const toDate = (c: number) => all[(c + 1) * bucket - 1]!;
  const fromDate = (c: number) => all[c * bucket]!;
  // Past three months the year is part of the date: "Dec 8" could be last year's.
  const tick = new Intl.DateTimeFormat(
    language,
    d.days > 90
      ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
      : { day: 'numeric', month: 'short', timeZone: 'UTC' },
  );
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
        stacked={narrow}
        minCell={narrow ? 7 : 0}
        columns={columns}
        values={values}
        label={t('people.where.label')}
        summary={`${finding} ${t('people.finding.person.day', { day: weekday })}`}
        cellLabel={(r, c, v) =>
          bucket === 1
            ? t('people.where.cell', {
                server: lanes[r]?.name ?? '',
                date: fmt.format(new Date(`${toDate(c)}T12:00:00Z`)),
                count: v,
              })
            : t('people.where.cellRange', {
                server: lanes[r]?.name ?? '',
                from: fmt.format(new Date(`${fromDate(c)}T12:00:00Z`)),
                to: fmt.format(new Date(`${toDate(c)}T12:00:00Z`)),
                count: v,
              })
        }
        columnTicks={[
          [0, tick.format(new Date(`${all[0]}T12:00:00Z`))],
          [columns, tick.format(new Date(`${all.at(-1)}T12:00:00Z`))],
        ]}
        less={t('people.where.less')}
        more={t('people.where.more')}
        caption={t(
          bucket === 1
            ? 'people.where.caption'
            : bucket === 7
              ? 'people.where.captionWeek'
              : 'people.where.captionFour',
        )}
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
  // Two players with one name ("Phone") are told apart by their server.
  const twice = new Set(
    d.devices.map((v) => v.name).filter((n, i, all) => all.indexOf(n) !== all.lastIndexOf(n)),
  );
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
              <span className="min-w-0 text-sm font-medium break-words">
                {twice.has(v.name)
                  ? t('people.devices.on', {
                      name: v.name,
                      server: serverName(d.servers, v.instance, t('people.removedServer')),
                    })
                  : v.name}
              </span>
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
        <p className="-mt-1 max-w-3xl pb-3 text-sm text-muted">{t('people.recent.note')}</p>
      </div>
      <ul className="divide-y divide-border border-t border-border">
        {d.recent.map((p) => (
          <Detail key={p.id}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 text-sm font-medium break-words">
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
              {p.client ? ` · ${p.client}` : ''}
              {p.noTime ? '' : ` · ${formatDuration(Math.round(p.playedMs / 1000))}`}
            </span>
          </Detail>
        ))}
      </ul>
    </Card>
  );
}
