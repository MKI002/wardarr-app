import { ApiReferenceSection } from '../components/ApiReferenceSection';
import { ApiKeysSection } from '../components/ApiKeysSection';
import { BackupsSection } from '../components/BackupsSection';
import { PrivacySection } from '../components/PrivacySection';
import { NotificationsSection } from '../components/NotificationsSection';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionMenu } from '../components/ActionMenu';
import { PageBar, PageHeader } from '../components/dash';
import { focusPageTitle, PageTabRow, placeTab } from '../components/nav/HubTabs';
import { ConfirmDialog, Dialog, DialogFooter } from '../components/Dialog';
import {
  CATEGORY_ORDER,
  InstanceForm,
  ProductPicker,
  useAdapters,
  useInstances,
  type Draft,
} from '../components/InstanceForm';
import { InstantUpdatesCard } from '../components/InstantUpdates';
import { PasswordDialog } from '../components/PasswordDialog';
import { showInvalid } from '../components/SaveBar';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  Choice,
  EmptyState,
  InlineError,
  ListCard,
  listRow,
  MenuSelect,
  PlusIcon,
  Skeleton,
  StatusDot,
  TextField,
  ViewTransition,
  spring,
  type Tone,
  useLoadError,
} from '../components/ui';
import { USERNAME, PASSWORD_MIN } from '../lib/account';
import {
  ApiError,
  api,
  type AdapterInfo,
  type Instance,
  type IssueView,
  type Overview,
  type Preferences,
} from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { AVAILABLE_LANGUAGES, tm } from '../lib/i18n';
import { serviceTone } from '../lib/instances';
import { useSession } from '../lib/session';
import { applyTheme } from '../lib/theme';
import { byRank, useIssues, viewOf } from './Issues';
import { useOverview } from './Overview';
import { ServiceLogo } from '../components/ServiceLogo';
import type { RequestOptions } from '../lib/media';

type Section =
  'instances' | 'users' | 'notifications' | 'backups' | 'privacy' | 'apiKeys' | 'apiReference' | 'appearance';
type Health = Overview['instances'][number];

// ---------------------------------------------------------------- instances

const refreshKeys = ['instances', 'overview', 'capabilities', 'issues', 'queue', 'topology'];

/** The connection whose page was open last: back on the list, its row takes the focus. */
let lastOpened: string | null = null;
/** The row a connection's page was opened from, and where in the history that was. */
let openedFrom: { id: string; index: number } | null = null;
/** A connection deleted from its page: the list says so and puts the focus where its row was. */
let afterDelete: { name: string; focusId: string | null } | null = null;

const historyIndex = (): number | undefined => {
  const state = window.history.state as { __TSR_index?: unknown } | null;
  return typeof state?.__TSR_index === 'number' ? state.__TSR_index : undefined;
};
const addButtonOnList = () => document.querySelector<HTMLElement>('main [data-add-connection]');
const rowLink = (id: string) =>
  document.querySelector<HTMLElement>(`main a[href$="/settings/instances/${CSS.escape(id)}"]`);

/** Focus for a view that replaced the control that had it, unless something else has it already. */
/** `useLoadError` over two queries that load one view: the first kept failure, busy while either refetches. */
function useLoadErrors(
  a: { error: unknown; isFetching: boolean },
  b: { error: unknown; isFetching: boolean },
) {
  const first = useLoadError(a);
  const second = useLoadError(b);
  const error = first.error ?? second.error;
  return { error, retrying: !!error && (a.isFetching || b.isFetching) };
}

function takeFocus(el: HTMLElement | null | undefined) {
  requestAnimationFrame(() => {
    const a = document.activeElement;
    if (!el || (a && a !== document.body)) return;
    el.focus({ preventScroll: true });
  });
}

/** The list's order: grouped by what the services do; inside a group by product, then name. */
function groupConnections(list: Instance[], adapters: AdapterInfo[]) {
  const adapterOf = (id: string) => adapters.find((a) => a.id === id);
  return CATEGORY_ORDER.map((cat) => ({
    cat,
    items: list
      .filter((i) => adapterOf(i.adapter)?.category === cat)
      .sort(
        (a, b) =>
          adapters.findIndex((x) => x.id === a.adapter) - adapters.findIndex((x) => x.id === b.adapter) ||
          a.name.localeCompare(b.name),
      ),
  })).filter((c) => c.items.length > 0);
}

interface Problem {
  tone: Tone;
  text: string;
  /** Every open issue's title, for the tooltip of a row that counts more than one. */
  all?: string[];
  /** Open issues that name the connection, the same ones Issues lists for it. */
  count: number;
  /** The first of them, for a link straight to it. */
  fingerprint?: string;
}

/** The open issues (Issues' "To do") that name each connection, worst first. */
function useIssuesByConnection() {
  const issues = useIssues();
  return useMemo(() => {
    if (!issues.data) return null;
    const out = new Map<string, IssueView[]>();
    for (const issue of issues.data.filter((i) => viewOf(i) === 'open').sort(byRank))
      for (const ref of issue.group.instances) {
        const list = out.get(ref.id) ?? [];
        if (!list.includes(issue)) list.push(issue);
        out.set(ref.id, list);
      }
    return out;
  }, [issues.data]);
}

/**
 * What is wrong with a connection, in words, and how loud: its open issues
 * (the worst named, the rest counted), that it does not answer, or that it is
 * off. Nothing for a healthy one.
 */
function useProblem() {
  const { t } = useTranslation();
  const byConnection = useIssuesByConnection();
  // On a connection's row an indexer's name alone reads like a fault of that
  // connection: the title says it is an indexer.
  // Failed downloads are what Stuck downloads lists as stuck: the same word here.
  const titleOf = (msg: IssueView['group']['title']) =>
    msg.key.startsWith('issues.indexerUnavailable.title')
      ? t(
          msg.key.endsWith('LongTerm') ? 'ui.instance.indexerDownLong' : 'ui.instance.indexerDown',
          msg.params ?? {},
        )
      : msg.key.startsWith('issues.downloadsFailed.title')
        ? t('ui.instance.stuckDownloads', { count: Number(msg.params?.count ?? 1) })
        : tm(t, msg);
  return (i: Instance, health: Health | undefined): Problem | null => {
    if (!i.enabled) return { tone: 'neutral', text: t('ui.status.disabled'), count: 0 };
    const open = byConnection?.get(i.id) ?? [];
    if (open.length > 0)
      return {
        tone: open.some((x) => x.group.severity === 'critical') ? 'critical' : 'warning',
        text: titleOf(open[0]!.group.title),
        all: open.map((x) => titleOf(x.group.title)),
        count: open.length,
        fingerprint: open[0]!.fingerprint,
      };
    if (!health || health.status === 'unknown')
      return { tone: 'neutral', text: t('ui.status.unknown'), count: 0 };
    const tone = serviceTone(health);
    if (tone === 'ok') return null;
    // The issue list is not there (yet): the overview's own word for it.
    if (health.problemTitle) return { tone, text: tm(t, health.problemTitle), count: 1 };
    if (health.status === 'down')
      return {
        tone,
        text: health.errorKind
          ? `${t('ui.status.down')}: ${t(`ui.instance.reason.${health.errorKind}`, { defaultValue: t('ui.instance.reason.badResponse') })}`
          : t('ui.status.down'),
        count: 0,
      };
    return { tone, text: t('ui.status.degraded'), count: 0 };
  };
}

function ProblemText({ problem }: { problem: Problem }) {
  const { t } = useTranslation();
  return (
    <span
      className={`flex min-w-0 items-start gap-2 text-sm ${problem.tone === 'neutral' ? 'text-muted' : ''}`}
    >
      <span className="mt-[5px] flex shrink-0">
        <StatusDot tone={problem.tone} label={t(`ui.overview.tone.${problem.tone}`)} />
      </span>
      {/* Two or more: the first is named, the tooltip names them all. */}
      <span
        className="min-w-0 text-pretty"
        title={problem.all && problem.all.length > 1 ? problem.all.join('\n') : undefined}
      >
        {problem.count > 1
          ? t('ui.instance.issueCount', { count: problem.count, title: problem.text })
          : problem.text}
      </span>
    </span>
  );
}

function Chevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4 shrink-0 text-muted transition-colors group-hover:text-text"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function InstancesSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const adapters = useAdapters();
  const instances = useInstances();
  const overview = useOverview();
  const problemOf = useProblem();
  const [adding, setAdding] = useState<AdapterInfo | 'pick' | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  // What was typed per product while the add dialog is open.
  const [drafts] = useState(() => new Map<string, Draft>());
  // The product whose form was open: Back to the list puts the focus on its tile.
  const [lastPicked, setLastPicked] = useState<string | null>(null);
  // The connection just added: its row takes the focus when the dialog closes.
  const added = useRef<string | null>(null);
  const ready = !!instances.data && !!adapters.data;
  // Back from a connection's page: its row has the focus again. Deleted
  // there: the row that took its place has it, and a toast says what happened.
  useEffect(() => {
    if (!ready) return;
    if (afterDelete) {
      const { name, focusId } = afterDelete;
      afterDelete = null;
      const target = () => (focusId ? rowLink(focusId) : null) ?? addButtonOnList();
      // After the shell knows the new page: a toast belongs to the page it is shown on.
      requestAnimationFrame(() => {
        target()?.focus({ preventScroll: true });
        toast({ text: t('ui.instance.deleted', { name }), focusAfter: target });
      });
    } else if (lastOpened) takeFocus(rowLink(lastOpened));
    lastOpened = null;
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const loadFailed = useLoadErrors(instances, adapters);
  if (loadFailed.error)
    return (
      <InlineError
        {...loadError(t, 'ui.instance.err.load', loadFailed.error)}
        onRetry={() => {
          void instances.refetch();
          void adapters.refetch();
        }}
        busy={loadFailed.retrying}
      />
    );
  if (!instances.data || !adapters.data) return <Skeleton className="h-48 rounded-[var(--radius-card)]" />;

  const list = instances.data;
  const adapterOf = (id: string) => adapters.data.find((a) => a.id === id);
  const healthOf = (id: string) => overview.data?.instances.find((i) => i.id === id);
  const takenNames = list.map((i) => i.name);
  const problems = new Map(list.map((i) => [i.id, problemOf(i, healthOf(i.id))]));
  const withIssues = [...problems.values()].filter((p) => p && p.tone !== 'neutral').length;
  const categories = groupConnections(list, adapters.data);
  const closeAdd = () => {
    setAdding(null);
    setLastPicked(null);
    drafts.clear();
  };
  const pick = (a: AdapterInfo) => {
    added.current = null;
    setLastPicked(a.id);
    setAdding(a);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageBar
        intro={
          <span className="text-text">
            {list.length === 0
              ? t('ui.instance.none')
              : withIssues > 0
                ? t('ui.instance.summaryIssues', { count: withIssues, total: list.length })
                : t('ui.instance.summary', { count: list.length })}
          </span>
        }
        actions={
          list.length > 0 ? (
            <Button
              ref={addButton}
              data-add-connection
              variant="primary"
              onClick={() => {
                added.current = null;
                setAdding('pick');
              }}
            >
              <PlusIcon />
              {t('ui.instance.add')}
            </Button>
          ) : null
        }
      />
      {categories.length === 0 ? (
        <Card>
          <ProductPicker instances={list} onPick={pick} />
        </Card>
      ) : (
        <ListCard>
          {categories.map(({ cat, items }, ci) => (
            <section
              key={cat}
              aria-labelledby={`cat-${cat}`}
              className={ci > 0 ? 'border-t border-border' : undefined}
            >
              <h2 id={`cat-${cat}`} className="px-4 pt-4 pb-1 text-base font-semibold sm:px-5">
                {t(`adapters.category.${cat}`)}
              </h2>
              <ul className="flex flex-col divide-y divide-border">
                <AnimatePresence initial={false}>
                  {items.map((i) => {
                    const adapter = adapterOf(i.adapter);
                    const problem = problems.get(i.id);
                    return (
                      <motion.li
                        key={i.id}
                        layout
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={spring}
                      >
                        <Link
                          to="/settings/instances/$id"
                          params={{ id: i.id }}
                          onClick={() => {
                            const index = historyIndex();
                            openedFrom = index === undefined ? null : { id: i.id, index };
                          }}
                          className={`group grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset sm:grid-cols-[auto_minmax(0,17rem)_minmax(0,1fr)_auto] ${listRow}`}
                        >
                          <ServiceLogo adapter={i.adapter} name={adapter?.name ?? i.adapter} size={24} />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{i.name}</span>
                            {/* What it is, where its name does not say it already, and where it answers. */}
                            <span className="block truncate text-xs text-muted">
                              {adapter && adapter.name.toLowerCase() !== i.name.toLowerCase()
                                ? `${adapter.name} · `
                                : ''}
                              {i.baseUrl}
                            </span>
                          </span>
                          {problem ? (
                            <span className="col-start-2 row-start-2 sm:col-start-3 sm:row-start-1">
                              <ProblemText problem={problem} />
                            </span>
                          ) : null}
                          <span className="col-start-3 row-span-2 row-start-1 sm:col-start-4 sm:row-span-1">
                            <Chevron />
                          </span>
                        </Link>
                      </motion.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </section>
          ))}
        </ListCard>
      )}

      <Dialog
        open={adding !== null}
        onOpenChange={(open) => !open && closeAdd()}
        title={
          adding && adding !== 'pick'
            ? t('ui.instance.addTitle', { product: adding.name })
            : t('ui.instance.chooseProduct')
        }
        wider={adding === 'pick'}
        returnFocusTo={() => addButton.current}
        focusOnClose={() => (added.current ? rowLink(added.current) : null)}
        step={adding === 'pick' ? 'pick' : (adding?.id ?? '')}
        // Typed something, then Escape or a click outside: it asks first.
        confirmClose={() => drafts.size > 0}
      >
        {adding === 'pick' ? <ProductPicker instances={list} focusId={lastPicked} onPick={pick} /> : null}
        {adding && adding !== 'pick' ? (
          <InstanceForm
            key={adding.id}
            adapter={adding}
            takenNames={takenNames}
            drafts={drafts}
            onSaved={(i) => {
              // The row is there at once, so the closing dialog hands it the focus.
              client.setQueryData<Instance[]>(['instances'], (rows) => [
                ...(rows ?? []).filter((r) => r.id !== i.id),
                i,
              ]);
              added.current = i.id;
              closeAdd();
              for (const key of refreshKeys) void client.invalidateQueries({ queryKey: [key] });
              toast({ text: t('ui.instance.added', { name: i.name }), focusAfter: () => rowLink(i.id) });
            }}
            onCancel={() => setAdding('pick')}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

/** One connection: what is wrong with it, its settings, and Delete. */
function InstanceDetail({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const adapters = useAdapters();
  const instances = useInstances();
  const overview = useOverview();
  const problemOf = useProblem();
  const [deleting, setDeleting] = useState(false);
  // The version a test just reported is the newest fact: the header shows it too.
  const [testedVersion, setTestedVersion] = useState<string | null>(null);
  // Deleted: the page shows nothing more (its form and leave guard go) and goes to the list.
  const [gone, setGone] = useState(false);
  const remove = useMutation({
    mutationFn: () => api(`/api/instances/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      const all = instances.data ?? [];
      const name = all.find((i) => i.id === id)?.name ?? '';
      // The row after it in the list takes its place, or the one before it.
      const order = groupConnections(all, adapters.data ?? []).flatMap((c) => c.items.map((i) => i.id));
      const at = order.indexOf(id);
      const focusId = order[at + 1] ?? order[at - 1] ?? null;
      client.setQueryData<Instance[]>(['instances'], (rows) => rows?.filter((i) => i.id !== id));
      for (const key of refreshKeys) void client.invalidateQueries({ queryKey: [key] });
      afterDelete = { name, focusId };
      lastOpened = null;
      setDeleting(false);
      setGone(true);
    },
  });
  useEffect(() => {
    if (!gone) return;
    // Opened from the list just before: back to that entry, so the history
    // holds no dead step. Opened from elsewhere: the list takes this entry's place.
    const index = historyIndex();
    if (openedFrom?.id === id && index !== undefined && index === openedFrom.index + 1) router.history.back();
    else void navigate({ to: '/settings', search: { section: 'instances' }, replace: true });
    openedFrom = null;
  }, [gone, id, navigate, router]);
  const heading = useRef<HTMLHeadingElement>(null);
  const found = !!instances.data?.some((i) => i.id === id);
  // Opened from its row, which is gone now: the page's heading takes the focus.
  useEffect(() => {
    lastOpened = id;
    if (found) takeFocus(heading.current);
  }, [id, found]);

  const loadFailed = useLoadErrors(instances, adapters);
  const back = (
    <Link
      to="/settings"
      search={{ section: 'instances' }}
      className="inline-flex min-h-9 items-center gap-1.5 self-start rounded-lg px-2 -ml-2 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      <span aria-hidden>←</span>
      {t('ui.instance.backToList')}
    </Link>
  );

  if (gone) return null;
  if (loadFailed.error)
    return (
      <div className="flex flex-col gap-4">
        {back}
        <InlineError
          {...loadError(t, 'ui.instance.err.load', loadFailed.error)}
          onRetry={() => {
            void instances.refetch();
            void adapters.refetch();
          }}
          busy={loadFailed.retrying}
        />
      </div>
    );
  if (!instances.data || !adapters.data) return <Skeleton className="h-96 rounded-[var(--radius-card)]" />;
  const instance = instances.data.find((i) => i.id === id);
  const adapter = instance ? adapters.data.find((a) => a.id === instance.adapter) : undefined;
  if (!instance || !adapter)
    // A deleted connection or an old bookmark is no failure: a calm note and the way back.
    return (
      <Card>
        <EmptyState
          title={t('ui.settings.instanceMissing')}
          body={t('ui.settings.instanceMissingNext')}
          action={
            <Link to="/settings" search={{ section: 'instances' }} className={buttonClass('secondary')}>
              <span aria-hidden>←</span>
              {t('ui.instance.backToList')}
            </Link>
          }
        />
      </Card>
    );

  const health = overview.data?.instances.find((i) => i.id === id);
  const problem = problemOf(instance, health);
  const facts = [
    (testedVersion ?? health?.version)
      ? t('ui.instance.version', { version: testedVersion ?? health?.version })
      : null,
    health?.checkedAt
      ? t('ui.instance.checked', { when: formatRelative(health.checkedAt, i18n.language) })
      : null,
  ].filter(Boolean);
  // A link in running text, with a finger-sized target on a touch screen.
  const linkClass =
    'inline-flex items-center rounded text-sm font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';
  const toIssues = () => focusPageTitle({ leaving: true });

  return (
    // A form reads best at a form's width, even on a wide screen.
    <div className="flex max-w-3xl flex-col gap-4">
      {back}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2
            ref={heading}
            tabIndex={-1}
            className="flex min-w-0 items-center gap-2.5 text-xl font-semibold tracking-tight outline-none"
          >
            <ServiceLogo adapter={adapter.id} name={adapter.name} size={28} />
            <span className="truncate">{instance.name}</span>
          </h2>
          {problem ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <ProblemText problem={problem} />
              {/* Straight to its issue, or to Issues showing only this connection's. */}
              {problem.count === 1 && problem.fingerprint ? (
                <Link
                  to="/issues"
                  search={{ focus: problem.fingerprint }}
                  className={linkClass}
                  onClick={toIssues}
                >
                  {t('ui.instance.openIssues', { count: 1 })}
                </Link>
              ) : problem.count > 0 ? (
                <Link
                  to="/issues"
                  search={{ instance: instance.id }}
                  className={linkClass}
                  onClick={toIssues}
                >
                  {t('ui.instance.openIssues', { count: problem.count })}
                </Link>
              ) : null}
            </p>
          ) : (
            <p className="text-sm">{t('ui.instance.healthy')}</p>
          )}
          {facts.length ? <p className="text-xs text-muted">{facts.join(' · ')}</p> : null}
        </div>
        <ActionMenu
          label={t('ui.common.moreActions')}
          actions={[
            { label: t('ui.instance.openService', { product: adapter.name }), href: instance.baseUrl },
            { label: t('ui.common.deleteMenu'), danger: true, onSelect: () => setDeleting(true) },
          ]}
        />
      </div>
      <InstanceForm
        key={instance.id}
        variant="page"
        adapter={adapter}
        instance={instance}
        takenNames={instances.data.filter((i) => i.id !== id).map((i) => i.name)}
        onTested={setTestedVersion}
        onSaved={(i) => {
          for (const key of refreshKeys) void client.invalidateQueries({ queryKey: [key] });
          toast({ text: t('ui.instance.saved', { name: i.name }) });
        }}
      />
      {/* Media servers: how fast new streams are seen, and the webhook that makes it instant. */}
      {adapter.category === 'mediaServer' && instance.enabled ? (
        <InstantUpdatesCard instance={instance} detection={health?.detection} loading={overview.isPending} />
      ) : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={(open) => {
          setDeleting(open);
          if (!open) remove.reset();
        }}
        title={t('ui.instance.deleteTitle', { name: instance.name })}
        body={t('ui.instance.deleteConfirm', { name: instance.name })}
        confirmLabel={t('ui.common.delete')}
        danger
        busy={remove.isPending}
        error={remove.isError ? loadError(t, 'ui.instance.err.delete', remove.error) : null}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}

// -------------------------------------------------------------------- users

interface UserRow {
  id: string;
  username: string;
  displayName: string | null;
  role: 'admin' | 'user';
  disabled: boolean;
  createdAt: string;
}

type UserPatch = Partial<Pick<UserRow, 'role' | 'disabled'>>;

/** Who requests as whom in the connected request manager (Seerr). */
interface RequestLinks {
  instanceId: string;
  error: string | null;
  users: Array<{ userId: string; link: RequestOptions['link'] }>;
  external: Array<{ id: number; name: string }>;
}

function AddUserDialog({
  open,
  onOpenChange,
  taken,
  returnFocusTo,
  onAdded,
  focusOnClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taken: string[];
  returnFocusTo: () => HTMLElement | null;
  onAdded: (user: UserRow) => void;
  focusOnClose: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  const empty = { username: '', password: '', role: 'user' as 'admin' | 'user' };
  const [form, setForm] = useState(empty);
  const [tried, setTried] = useState(false);
  const [jump, setJump] = useState(0);
  const scope = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (jump) showInvalid(scope.current);
  }, [jump]);
  const create = useMutation({
    mutationFn: () => api<UserRow>('/api/users', { method: 'POST', body: form }),
    onSuccess: (u) => {
      onAdded(u);
      close();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'usernameTaken') setJump((n) => n + 1);
    },
  });
  // Closed in any way, it starts empty the next time: a typed password is never kept.
  const close = () => {
    onOpenChange(false);
    setForm(empty);
    setTried(false);
    create.reset();
  };
  const nameTaken = taken.includes(form.username.trim().toLowerCase());
  const errors = {
    username: !form.username.trim()
      ? t('ui.settings.err.usernameMissing')
      : !USERNAME.test(form.username.trim())
        ? t('ui.errors.usernameInvalid')
        : nameTaken
          ? t('ui.errors.usernameTaken')
          : undefined,
    password:
      form.password.length < PASSWORD_MIN
        ? t('ui.errors.passwordTooShort', { count: PASSWORD_MIN })
        : undefined,
  };
  const serverTaken = create.error instanceof ApiError && create.error.code === 'usernameTaken';
  const shown = {
    username: tried ? errors.username : serverTaken ? t('ui.errors.usernameTaken') : undefined,
    password: tried ? errors.password : undefined,
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (errors.username || errors.password) setJump((n) => n + 1);
    else create.mutate();
  };
  const otherError =
    create.error && !serverTaken ? loadError(t, 'ui.settings.err.addUser', create.error) : null;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      title={t('ui.settings.addUser')}
      returnFocusTo={returnFocusTo}
      focusOnClose={focusOnClose}
      confirmClose={() => form.username !== '' || form.password !== '' || form.role !== 'user'}
    >
      <form ref={scope} onSubmit={submit} noValidate className="flex flex-col gap-4">
        <TextField
          label={t('ui.setup.username')}
          value={form.username}
          onChange={(e) => {
            setForm({ ...form, username: e.target.value });
            if (serverTaken) create.reset();
          }}
          help={t('ui.settings.usernameHelp')}
          error={shown.username}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
        />
        <TextField
          label={t('ui.setup.password')}
          type="password"
          autoComplete="new-password"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          help={t('ui.setup.passwordHelp', { count: PASSWORD_MIN })}
          error={shown.password}
          required
        />
        <div className="flex flex-col gap-1">
          <Choice
            label={t('ui.settings.role')}
            value={form.role}
            options={[
              ['user', t('ui.settings.roleUser')],
              ['admin', t('ui.settings.roleAdmin')],
            ]}
            onChange={(role) => setForm({ ...form, role })}
          />
          <p className="text-xs text-muted">
            {t(form.role === 'admin' ? 'ui.settings.roleAdminHelp' : 'ui.settings.roleUserHelp')}
          </p>
        </div>
        {otherError ? <InlineError {...otherError} /> : null}
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" onClick={close}>
            {t('ui.common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={create.isPending}>
            {t('ui.settings.addUser')}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/**
 * The Seerr user someone requests as, in their own row: the linked name once,
 * and a quiet "matched by name" when Wardarr found it by itself.
 */
function RequestsAs({
  user,
  name,
  links,
  busy,
  onChange,
}: {
  user: UserRow;
  name: string;
  links: RequestLinks;
  busy: boolean;
  onChange: (externalId: number | null) => void;
}) {
  const { t } = useTranslation();
  const link = links.users.find((u) => u.userId === user.id)?.link ?? {
    externalId: null,
    externalName: null,
    source: 'none' as const,
  };
  // Two Seerr users with one name: the menu tells them apart by their number.
  const counts = new Map<string, number>();
  for (const e of links.external)
    counts.set(e.name.toLowerCase(), (counts.get(e.name.toLowerCase()) ?? 0) + 1);
  const label = (e: { id: number; name: string }) =>
    (counts.get(e.name.toLowerCase()) ?? 0) > 1
      ? t('ui.requests.linkWithId', { name: e.name, id: e.id })
      : e.name;
  const linked = links.external.find((e) => e.id === link.externalId);
  // "Matched by name" only says something when the names differ; the same name needs no note.
  const sameName = (link.externalName ?? '').toLowerCase() === name.toLowerCase();
  const note =
    link.source === 'auto'
      ? sameName
        ? null
        : t('ui.requests.linkMatched')
      : link.source === 'none'
        ? t(user.role === 'admin' ? 'ui.requests.linkNoneAdmin' : 'ui.requests.linkNone')
        : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted sm:hidden" aria-hidden>
        {t('ui.settings.requestsAs')}
      </span>
      <MenuSelect
        label={t('ui.requests.linkFor', { name })}
        hideLabel
        value={link.source === 'manual' ? String(link.externalId) : ''}
        shown={linked ? label(linked) : (link.externalName ?? t('ui.requests.linkNoneShort'))}
        busy={busy}
        options={[
          {
            value: '',
            label:
              link.source === 'auto' && link.externalName
                ? t('ui.requests.linkAutoNamed', { name: link.externalName })
                : t('ui.requests.linkAuto'),
          },
          ...links.external.map((e) => ({ value: String(e.id), label: label(e) })),
        ]}
        onChange={(v) => onChange(v === '' ? null : Number(v))}
      />
      {note ? <span className="text-xs text-muted">{note}</span> : null}
    </div>
  );
}

function UsersSection() {
  const { t } = useTranslation();
  const { me } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<UserRow[]>('/api/users') });
  const usersFailed = useLoadError(users);
  const overview = useOverview();
  const hasRequests = !!overview.data?.instances.some((i) => i.category === 'requests');
  // Only with a request manager connected: whom each person requests as there.
  const links = useQuery({
    queryKey: ['request-links'],
    queryFn: () => api<RequestLinks>('/api/requests/links'),
    enabled: hasRequests,
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });
  const linkData = hasRequests && links.data ? links.data : null;
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<UserRow | null>(null);
  const [password, setPassword] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // The row that takes a deleted row's place, for the focus.
  const nextRow = useRef<string | null>(null);
  // The account just added: its row takes the focus when the dialog closes.
  const addedRow = useRef<string | null>(null);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['users'] });
    // The Seerr column lists the same people: it never lags behind.
    void client.invalidateQueries({ queryKey: ['request-links'] });
  };
  const nameOf = (u: UserRow) => u.displayName ?? u.username;
  const row = (id: string | null) =>
    id ? list.current?.querySelector<HTMLElement>(`[data-user="${CSS.escape(id)}"]`) : null;
  const rowControl = (id: string | null) =>
    row(id)?.querySelector<HTMLElement>('[data-role-select] button:not([disabled])') ??
    row(id)?.querySelector<HTMLElement>('button:not([disabled])');
  const linkControl = (id: string) => row(id)?.querySelector<HTMLElement>('[data-link-select] button');
  const afterDelete = () => rowControl(nextRow.current) ?? addButton.current;

  // Opened from Requests' "Seerr users" link: the first Seerr menu takes the focus.
  useEffect(() => {
    if (!linkData || window.location.hash !== '#seerr-users') return;
    const first = list.current?.querySelector<HTMLElement>('[data-link-select] button');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: 'center' });
  }, [linkData]);

  const patch = useMutation({
    mutationFn: ({ user, body }: { user: UserRow; body: UserPatch; undo?: UserPatch }) =>
      api(`/api/users/${user.id}`, { method: 'PATCH', body }),
    onMutate: ({ user, body }) => {
      toast(null);
      // The row shows the change at once; a failure puts it back.
      client.setQueryData<UserRow[]>(['users'], (rows) =>
        rows?.map((r) => (r.id === user.id ? { ...r, ...body } : r)),
      );
    },
    onSuccess: (_, { user, body, undo }) => {
      // Undo sends the opposite change, and says nothing more.
      if (!undo) return;
      const name = nameOf(user);
      const text =
        body.role !== undefined
          ? t(body.role === 'admin' ? 'ui.settings.madeAdmin' : 'ui.settings.madeUser', { name })
          : t(body.disabled ? 'ui.settings.userDisabled' : 'ui.settings.userEnabled', { name });
      toast({
        text,
        undo: () => patch.mutate({ user: { ...user, ...body }, body: undo }),
        focusAfter: () => rowControl(user.id),
      });
    },
    // A failure is said under the row it is about, with a way to try again.
    onSettled: refresh,
  });
  const link = useMutation({
    mutationFn: (v: { user: UserRow; externalId: number | null; undo?: number | null }) =>
      api(`/api/requests/links/${encodeURIComponent(v.user.id)}`, {
        method: 'PUT',
        body: { instance: linkData!.instanceId, externalId: v.externalId },
      }),
    onMutate: () => toast(null),
    onSuccess: async (_, v) => {
      await client.invalidateQueries({ queryKey: ['request-links'] });
      // An Undo puts the old link back and says nothing more.
      if (v.undo === undefined) return;
      const name = nameOf(v.user);
      const chosen = linkData?.external.find((e) => e.id === v.externalId)?.name;
      toast({
        text: chosen
          ? t('ui.requests.linkSaved', { name, seerr: chosen })
          : t('ui.requests.linkSavedAuto', { name }),
        undo: () => link.mutate({ user: v.user, externalId: v.undo ?? null }),
        focusAfter: () => linkControl(v.user.id),
      });
    },
  });
  const remove = useMutation({
    mutationFn: (u: UserRow) => api(`/api/users/${u.id}`, { method: 'DELETE' }),
    onSuccess: (_, u) => {
      const rows = users.data ?? [];
      const at = rows.findIndex((r) => r.id === u.id);
      const others = rows.filter((r) => r.id !== u.id && r.id !== me.id);
      nextRow.current =
        (rows[at + 1]?.id !== me.id ? rows[at + 1] : rows[at + 2])?.id ?? others.at(-1)?.id ?? null;
      // The row goes at once, so the closing dialog hands the focus to the next one.
      client.setQueryData<UserRow[]>(['users'], (list) => list?.filter((r) => r.id !== u.id));
      setDeleting(null);
      refresh();
      toast({ text: t('ui.settings.userDeleted', { name: nameOf(u) }), focusAfter: afterDelete });
    },
  });
  const cols = linkData
    ? 'sm:grid-cols-[auto_minmax(0,1fr)_9rem_minmax(0,14rem)_auto]'
    : 'sm:grid-cols-[auto_minmax(0,1fr)_9rem_auto]';

  return (
    <div className="flex flex-col gap-4">
      <PageBar
        intro={t('ui.settings.usersIntro')}
        actions={
          <Button
            ref={addButton}
            variant="primary"
            onClick={() => {
              addedRow.current = null;
              setAdding(true);
            }}
          >
            <PlusIcon />
            {t('ui.settings.addUser')}
          </Button>
        }
      />
      {usersFailed.error ? (
        <InlineError
          {...loadError(t, 'ui.settings.err.users', usersFailed.error)}
          onRetry={() => void users.refetch()}
          busy={usersFailed.retrying}
        />
      ) : !users.data ? (
        <Skeleton className="h-40 rounded-[var(--radius-card)]" />
      ) : (
        <ListCard>
          {/* The columns' names, once, over the list; on a phone each control carries its own. */}
          <div
            className={`hidden items-end gap-x-3 border-b border-border pt-3 pb-2 text-xs text-muted sm:grid ${cols} ${listRow.replace(/py-\S+/, '')}`}
            aria-hidden
          >
            <span className="size-8" />
            <span>{t('ui.settings.name')}</span>
            <span>{t('ui.settings.role')}</span>
            {linkData ? <span id="seerr-users">{t('ui.settings.requestsAs')}</span> : null}
            <span className="w-9 pointer-coarse:w-11" />
          </div>
          <ul ref={list} className="flex flex-col divide-y divide-border">
            {users.data.map((u) => {
              const self = u.id === me.id;
              const name = nameOf(u);
              const patchFailed = patch.isError && patch.variables?.user.id === u.id;
              const linkFailed = link.isError && link.variables?.user.id === u.id;
              return (
                <li
                  key={u.id}
                  data-user={u.id}
                  // Every control starts at the row's top, so a note under one never shifts the others.
                  className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 ${cols} ${listRow}`}
                >
                  <span
                    className={`mt-1 flex size-8 items-center justify-center rounded-full bg-surface-2 text-sm font-semibold uppercase pointer-coarse:mt-1.5 ${u.disabled ? 'text-muted' : ''}`}
                    aria-hidden
                  >
                    {name.slice(0, 1)}
                  </span>
                  <div className="flex min-h-10 min-w-0 flex-col justify-center pointer-coarse:min-h-11">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`truncate font-medium ${u.disabled ? 'text-muted' : ''}`}>{name}</span>
                      {self ? <span className="text-xs text-muted">({t('ui.settings.you')})</span> : null}
                      {u.disabled ? <Badge tone="neutral">{t('ui.settings.disabled')}</Badge> : null}
                    </div>
                    {u.displayName && u.displayName !== u.username ? (
                      <div className="truncate text-xs text-muted">{u.username}</div>
                    ) : null}
                  </div>
                  <div
                    data-role-select
                    className="col-span-2 col-start-2 row-start-2 flex min-w-0 flex-col gap-1 sm:col-span-1 sm:col-start-3 sm:row-start-1"
                  >
                    <span className="text-xs text-muted sm:hidden" aria-hidden>
                      {t('ui.settings.role')}
                    </span>
                    {/* Your own role is plain text with the reason beside it, visible to everyone. */}
                    {self ? (
                      <>
                        <span className="flex min-h-10 items-center text-sm">
                          {t(u.role === 'admin' ? 'ui.settings.roleAdmin' : 'ui.settings.roleUser')}
                        </span>
                        <span className="text-xs text-muted">{t('ui.settings.ownRole')}</span>
                      </>
                    ) : (
                      <MenuSelect
                        label={t('ui.settings.roleFor', { name })}
                        hideLabel
                        value={u.role}
                        busy={patch.isPending && patch.variables?.user.id === u.id}
                        options={[
                          { value: 'user', label: t('ui.settings.roleUser') },
                          { value: 'admin', label: t('ui.settings.roleAdmin') },
                        ]}
                        onChange={(v) =>
                          v !== u.role &&
                          patch.mutate({
                            user: u,
                            body: { role: v as UserRow['role'] },
                            undo: { role: u.role },
                          })
                        }
                      />
                    )}
                  </div>
                  {linkData ? (
                    <div
                      data-link-select
                      className="col-span-2 col-start-2 row-start-3 min-w-0 sm:col-span-1 sm:col-start-4 sm:row-start-1"
                    >
                      <RequestsAs
                        user={u}
                        name={name}
                        links={linkData}
                        busy={link.isPending && link.variables?.user.id === u.id}
                        onChange={(externalId) => {
                          const current = linkData.users.find((x) => x.userId === u.id)?.link;
                          link.mutate({
                            user: u,
                            externalId,
                            undo: current?.source === 'manual' ? current.externalId : null,
                          });
                        }}
                      />
                    </div>
                  ) : null}
                  <div
                    className={`col-start-3 row-start-1 mt-0.5 pointer-coarse:mt-0 ${linkData ? 'sm:col-start-5' : 'sm:col-start-4'}`}
                  >
                    <ActionMenu
                      label={t('ui.settings.userActions', { name })}
                      actions={
                        self
                          ? // Your own password is changed here too, as in the account menu.
                            [{ label: t('ui.settings.passwordLink'), onSelect: () => setPassword(true) }]
                          : [
                              {
                                label: u.disabled ? t('ui.settings.enable') : t('ui.settings.disable'),
                                onSelect: () =>
                                  patch.mutate({
                                    user: u,
                                    body: { disabled: !u.disabled },
                                    undo: { disabled: u.disabled },
                                  }),
                              },
                              {
                                label: t('ui.common.deleteMenu'),
                                danger: true,
                                onSelect: () => setDeleting(u),
                              },
                            ]
                      }
                    />
                  </div>
                  {patchFailed || linkFailed ? (
                    <div className="col-span-3 sm:col-span-full">
                      <InlineError
                        {...(patchFailed
                          ? loadError(t, 'ui.settings.err.changeUser', patch.error)
                          : loadError(t, 'ui.requests.err.link', link.error))}
                        onRetry={() =>
                          patchFailed
                            ? patch.variables && patch.mutate(patch.variables)
                            : link.variables && link.mutate(link.variables)
                        }
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {linkData?.error ? (
            <div className="border-t border-border px-4 py-3 sm:px-5">
              <InlineError
                message={t('ui.errors.serviceError', {
                  reason: t(`ui.instance.testFailed.${linkData.error}`),
                })}
                onRetry={() => void links.refetch()}
              />
            </div>
          ) : null}
          {links.isError &&
          hasRequests &&
          !(links.error instanceof ApiError && links.error.status === 404) ? (
            <div className="border-t border-border px-4 py-3 sm:px-5">
              <InlineError
                {...loadError(t, 'ui.requests.err.links', links.error)}
                onRetry={() => void links.refetch()}
              />
            </div>
          ) : null}
        </ListCard>
      )}
      {/* What the two roles may do, once, for the whole list. */}
      <p className="max-w-prose text-sm text-muted">
        {t('ui.settings.rolesExplained')}
        {linkData ? ` ${t('ui.requests.linksIntro')}` : ''}
      </p>
      <AddUserDialog
        open={adding}
        onOpenChange={setAdding}
        taken={(users.data ?? []).map((u) => u.username.toLowerCase())}
        returnFocusTo={() => addButton.current}
        focusOnClose={() => (addedRow.current ? rowControl(addedRow.current) : null)}
        onAdded={(u) => {
          // The row is there at once, so the closing dialog hands it the focus.
          client.setQueryData<UserRow[]>(['users'], (rows) => [
            ...(rows ?? []).filter((r) => r.id !== u.id),
            u,
          ]);
          addedRow.current = u.id;
          refresh();
          toast({
            text: t('ui.settings.userAdded', { name: u.displayName ?? u.username }),
            focusAfter: () => rowControl(u.id),
          });
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            remove.reset();
          }
        }}
        title={deleting ? t('ui.settings.deleteUserTitle', { name: nameOf(deleting) }) : ''}
        body={deleting ? t('ui.settings.deleteUserConfirm', { name: nameOf(deleting) }) : ''}
        confirmLabel={t('ui.common.delete')}
        danger
        busy={remove.isPending}
        error={remove.isError ? loadError(t, 'ui.settings.err.deleteUser', remove.error) : null}
        onConfirm={() => deleting && remove.mutate(deleting)}
        returnFocusTo={afterDelete}
      />
      <PasswordDialog
        open={password}
        onOpenChange={setPassword}
        returnFocusTo={() => rowControl(me.id) ?? null}
      />
    </div>
  );
}

// --------------------------------------------------------------- appearance

function AppearanceSection() {
  const { t, i18n } = useTranslation();
  const { me, refresh } = useSession();
  const toast = useToast();
  const prefs = me.preferences;
  const [revert, setRevert] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  // After Undo the focus goes back to the choice that changed, on its option now picked.
  const choiceOf = (key: keyof Preferences) =>
    card.current?.querySelector<HTMLElement>(`[data-pref="${key}"] input:checked`);
  const save = useMutation({
    mutationFn: ({
      patch,
    }: {
      patch: Preferences;
      key: keyof Preferences;
      before: Preferences;
      text: () => string;
      quiet?: boolean;
    }) => api('/api/auth/me/preferences', { method: 'PUT', body: patch }),
    onMutate: ({ patch }) => {
      toast(null);
      // The look changes at once; the server only remembers it.
      if (patch.theme) applyTheme(patch.theme);
      if (patch.language) void i18n.changeLanguage(patch.language);
    },
    onSuccess: async (_, { key, before, text, quiet }) => {
      await refresh();
      // Said in the language that is now set. An Undo says nothing more.
      if (!quiet)
        toast({ text: text(), undo: () => change(before, prefs, true), focusAfter: () => choiceOf(key) });
    },
    onError: (_, { before }) => {
      if (before.theme) applyTheme(before.theme);
      if (before.language) void i18n.changeLanguage(before.language);
      setRevert((n) => n + 1);
    },
  });
  const change = (patch: Preferences, current: Preferences, quiet = false) => {
    const key = Object.keys(patch)[0] as keyof Preferences;
    const before = {
      [key]: current[key] ?? (key === 'language' ? (i18n.language === 'de' ? 'de' : 'en') : 'system'),
    };
    const text = () => {
      const v = patch[key]!;
      if (key === 'theme')
        return i18n.t('ui.settings.themeSaved', {
          value: i18n.t(`ui.settings.theme${v[0]!.toUpperCase()}${v.slice(1)}`),
        });
      if (key === 'reducedMotion')
        return i18n.t('ui.settings.motionSaved', {
          value: i18n.t(`ui.settings.motion${v[0]!.toUpperCase()}${v.slice(1)}`),
        });
      return i18n.t('ui.settings.languageSaved', { value: i18n.t(`ui.languages.${v}`) });
    };
    save.mutate({ patch, key, before: before as Preferences, text, quiet });
  };
  const motionValue = prefs.reducedMotion ?? 'system';

  return (
    // The lead above the card, as in every other section.
    <div className="flex flex-col gap-4">
      <PageBar intro={t('ui.settings.appearanceIntro')} />
      <Card>
        <div ref={card} className="flex flex-col gap-5">
          {/* Arrow keys only move between the options; Space or Enter picks, so passing one saves nothing. */}
          <div data-pref="theme">
            <Choice
              label={t('ui.settings.theme')}
              value={prefs.theme ?? 'system'}
              revert={revert}
              manual
              options={[
                ['system', t('ui.settings.themeSystem')],
                ['dark', t('ui.settings.themeDark')],
                ['light', t('ui.settings.themeLight')],
              ]}
              onChange={(theme) => change({ theme }, prefs)}
            />
          </div>
          <div data-pref="reducedMotion" className="flex flex-col gap-1.5">
            <Choice
              label={t('ui.settings.motion')}
              value={motionValue}
              revert={revert}
              manual
              options={[
                ['system', t('ui.settings.motionSystem')],
                ['reduce', t('ui.settings.motionReduce')],
                ['full', t('ui.settings.motionFull')],
              ]}
              onChange={(reducedMotion) => change({ reducedMotion }, prefs)}
            />
            {/* The hint explains the option that is picked, by its name. */}
            <p className="text-xs text-muted">{t(`ui.settings.motionHint.${motionValue}`)}</p>
          </div>
          {AVAILABLE_LANGUAGES.length > 1 ? (
            <div data-pref="language">
              <Choice
                label={t('ui.settings.language')}
                value={prefs.language ?? (i18n.language === 'de' ? 'de' : 'en')}
                revert={revert}
                manual
                options={AVAILABLE_LANGUAGES.map((l) => [l as 'en' | 'de', t(`ui.languages.${l}`)])}
                onChange={(language) => change({ language }, prefs)}
              />
            </div>
          ) : null}
          {save.isError ? (
            <InlineError
              {...loadError(t, 'ui.settings.err.appearance', save.error)}
              onRetry={() => save.variables && save.mutate(save.variables)}
            />
          ) : null}
          {/* The password is the account's, not the look's: it lives in the account menu and on Users. */}
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------- page

export function SettingsPage() {
  const { t } = useTranslation();
  const { me } = useSession();
  const search = useSearch({ strict: false }) as { section?: Section };
  const params = useParams({ strict: false }) as { id?: string };
  const isAdmin = me.role === 'admin';
  const sections: Section[] = isAdmin
    ? ['instances', 'users', 'notifications', 'backups', 'privacy', 'apiKeys', 'apiReference', 'appearance']
    : ['appearance'];
  const active: Section =
    params.id && isAdmin
      ? 'instances'
      : search.section && sections.includes(search.section)
        ? search.section
        : (sections[0] ?? 'appearance');
  const labels: Record<Section, string> = {
    instances: t('ui.settings.instances'),
    users: t('ui.settings.users'),
    notifications: t('ui.settings.notifications'),
    backups: t('backups.title'),
    privacy: t('ui.settings.privacy'),
    apiKeys: t('ui.settings.apiKeys'),
    apiReference: t('ui.settings.apiReference'),
    appearance: t('ui.settings.appearance'),
  };
  const content: Record<Section, ReactNode> = {
    instances: params.id ? <InstanceDetail id={params.id} /> : <InstancesSection />,
    users: <UsersSection />,
    notifications: <NotificationsSection />,
    backups: <BackupsSection />,
    privacy: <PrivacySection />,
    apiKeys: <ApiKeysSection />,
    apiReference: <ApiReferenceSection />,
    appearance: <AppearanceSection />,
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.settings.title')}
        tabs={
          sections.length > 1 ? (
            <PageTabRow label={t('ui.settings.title')} active={active}>
              {sections.map((s) => (
                <li key={s}>
                  <Link
                    to="/settings"
                    search={{ section: s }}
                    // A section switch is not a step to go Back through; leaving a connection's page is.
                    replace={!params.id}
                    aria-current={active === s ? 'page' : undefined}
                    className={placeTab(active === s)}
                  >
                    {labels[s]}
                  </Link>
                </li>
              ))}
            </PageTabRow>
          ) : null
        }
      />
      <ViewTransition view={params.id ? `instance:${params.id}` : active}>{content[active]}</ViewTransition>
    </div>
  );
}
