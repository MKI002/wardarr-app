// Settings → Notifications: where Wardarr sends news about issues and
// requests. Secrets are write-only; a saved one shows as "Saved".
import { PageBar } from './dash';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { ActionMenu } from './ActionMenu';
import { ConfirmDialog, Dialog, DialogFooter } from './Dialog';
import { moveInGrid } from './InstanceForm';
import { showInvalid } from './SaveBar';
import { useToast } from './Toast';
import {
  Button,
  Card,
  Choice,
  EmptyState,
  InlineError,
  ListCard,
  listRow,
  MenuSelect,
  PlusIcon,
  Skeleton,
  StableLabel,
  StateLabel,
  TextField,
  Toggle,
  spring,
  useLoadError,
} from './ui';

type Kind = 'webhook' | 'discord' | 'ntfy' | 'gotify' | 'telegram' | 'email';
type Threshold = 'critical' | 'warning' | 'info' | 'off';

interface Events {
  issueOpened: Threshold;
  issueResolved: boolean;
  requestPending: boolean;
}

interface Channel {
  id: string;
  name: string;
  kind: Kind;
  enabled: boolean;
  language: 'en' | 'de';
  events: Events;
  config: Record<string, string>;
  secrets: Record<string, { isSet: boolean }>;
  lastSentAt: string | null;
  lastError: string | null;
}

interface Data {
  channels: Channel[];
  kinds: Array<{ kind: Kind; fields: string[]; secrets: string[] }>;
}

const KINDS: Kind[] = ['ntfy', 'discord', 'telegram', 'email', 'gotify', 'webhook'];
// Like the server: new channels only announce new issues until you choose more.
const DEFAULT_EVENTS: Events = { issueOpened: 'warning', issueResolved: false, requestPending: false };
const INITIAL_CONFIG: Partial<Record<Kind, Record<string, string>>> = {
  ntfy: { server: 'https://ntfy.sh', topic: '' },
  email: { port: '587', security: 'starttls' },
};
/** Fields that may stay empty. */
const OPTIONAL_FIELDS: Partial<Record<Kind, string[]>> = { ntfy: ['server'], email: ['username'] };
/** Secrets that are addresses: typed in the open and checked like one. */
const URL_SECRETS = new Set(['webhookUrl']);
/** The mail login comes last, its user name next to its password. */
const FIELD_ORDER: Partial<Record<Kind, string[]>> = {
  email: ['host', 'port', 'security', 'from', 'to', 'username', 'password'],
};
const SECURITY = ['starttls', 'tls', 'none'] as const;
const URL_SHAPE = /^https?:\/\/[^\s/?#]+/i;
const HTTPS_SHAPE = /^https:\/\/[^\s/?#]+/i;

/** A plain mark per kind, so the list of kinds reads like the list of products. */
function KindIcon({ kind }: { kind: Kind }) {
  const paths: Record<Kind, ReactNode> = {
    webhook: <path d="M8 7 3 12l5 5M16 7l5 5-5 5M14 4l-4 16" />,
    discord: <path d="M4 5h16v11H9l-5 4V5ZM9 10h.01M15 10h.01" />,
    ntfy: <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2ZM10 21h4" />,
    gotify: <path d="M7 3h10v18H7V3ZM11 18h2" />,
    telegram: <path d="m21 4-18 7 6 2 2 6 3-4 4 3 3-14ZM9 13l8-6" />,
    email: <path d="M3 6h18v12H3V6Zm0 0 9 7 9-7" />,
  };
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted" aria-hidden>
      <svg
        viewBox="0 0 24 24"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {paths[kind]}
      </svg>
    </span>
  );
}

/** What a half-filled form holds, kept while its dialog is open, so Back to the kinds loses nothing. */
interface FormDraft {
  name: string;
  enabled: boolean;
  language: 'en' | 'de';
  events: Events;
  config: Record<string, string>;
  secret: Record<string, string>;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What the add/edit dialog shows: the list of kinds, or the form for one channel. */
type DialogState = { step: 'pick' } | { step: 'form'; kind: Kind; channel: Channel | null };

export function NotificationsSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const data = useQuery({ queryKey: ['notifications'], queryFn: () => api<Data>('/api/notifications') });
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // The row that takes a deleted row's place, and the row just added, for the focus.
  const nextRow = useRef<string | null>(null);
  const addedRow = useRef<string | null>(null);
  const actionsOf = (id: string | null) =>
    id
      ? list.current?.querySelector<HTMLElement>(`[data-channel="${CSS.escape(id)}"] [data-channel-actions]`)
      : null;
  // The deleted row fades out for a moment: the next row's ⋯ takes the focus, never the page.
  const afterDelete = () => actionsOf(nextRow.current) ?? addButton.current;
  const remove = useMutation({
    mutationFn: (c: Channel) => api(`/api/notifications/${c.id}`, { method: 'DELETE' }),
    onSuccess: (_, c) => {
      const rows = data.data?.channels ?? [];
      const at = rows.findIndex((r) => r.id === c.id);
      nextRow.current = (rows[at + 1] ?? rows[at - 1])?.id ?? null;
      // The row goes at once, so the closing dialog hands the focus to the next one.
      client.setQueryData<Data>(['notifications'], (d) =>
        d ? { ...d, channels: d.channels.filter((r) => r.id !== c.id) } : d,
      );
      setDeleting(null);
      void client.invalidateQueries({ queryKey: ['notifications'] });
      toast({ text: t('ui.notifications.deleted', { name: c.name }), focusAfter: afterDelete });
    },
  });

  const failed = useLoadError(data);
  if (failed.error)
    return (
      <InlineError
        {...loadError(t, 'ui.notifications.err.load', failed.error)}
        onRetry={() => void data.refetch()}
        busy={failed.retrying}
      />
    );
  if (!data.data) return <Skeleton className="h-40 rounded-[var(--radius-card)]" />;

  return (
    <div className="flex flex-col gap-4">
      <PageBar
        intro={t('ui.notifications.intro')}
        actions={
          <Button
            ref={addButton}
            variant="primary"
            onClick={() => {
              addedRow.current = null;
              setDialog({ step: 'pick' });
            }}
          >
            <PlusIcon />
            {t('ui.notifications.add')}
          </Button>
        }
      />
      {data.data.channels.length === 0 ? (
        <Card>
          <EmptyState title={t('ui.notifications.empty')} body={t('ui.notifications.emptyBody')} />
        </Card>
      ) : (
        <ListCard>
          <ul ref={list} aria-label={t('ui.notifications.listLabel')} className="divide-y divide-border">
            <AnimatePresence initial={false}>
              {data.data.channels.map((c) => (
                <motion.li
                  key={c.id}
                  data-channel={c.id}
                  layout
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={spring}
                >
                  <ChannelRow
                    channel={c}
                    onEdit={() => {
                      addedRow.current = null;
                      setDialog({ step: 'form', kind: c.kind, channel: c });
                    }}
                    onDelete={() => setDeleting(c)}
                  />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </ListCard>
      )}

      <ChannelDialog
        state={dialog}
        onChange={setDialog}
        kinds={data.data.kinds}
        returnFocusTo={() => addButton.current}
        focusOnClose={() => actionsOf(addedRow.current)}
        onAdded={(id) => (addedRow.current = id)}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => {
          if (!o) {
            setDeleting(null);
            remove.reset();
          }
        }}
        title={deleting ? t('ui.notifications.deleteTitle', { name: deleting.name }) : ''}
        body={t('ui.notifications.deleteBody')}
        confirmLabel={t('ui.common.delete')}
        danger
        busy={remove.isPending}
        error={remove.isError ? loadError(t, 'ui.notifications.err.delete', remove.error) : null}
        onConfirm={() => deleting && remove.mutate(deleting)}
        returnFocusTo={afterDelete}
      />
    </div>
  );
}

function ChannelRow({
  channel: c,
  onEdit,
  onDelete,
}: {
  channel: Channel;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  // On its way out of the list: a dialog closing now does not hand the focus back here.
  const present = useIsPresent();
  const test = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; error: string | null }>(`/api/notifications/${c.id}/test`, { method: 'POST' }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const events = [
    c.events.issueOpened !== 'off' ? t(`ui.notifications.threshold.${c.events.issueOpened}`) : null,
    c.events.issueResolved ? t('ui.notifications.resolved') : null,
    c.events.requestPending ? t('ui.notifications.requests') : null,
  ].filter(Boolean);
  // One line says what it sends and what happened last: a test just now, a failure, or the last message.
  const status: { text: string; tone: 'ok' | 'critical' | 'muted' } = test.isPending
    ? { text: t('ui.notifications.testing'), tone: 'muted' }
    : test.data
      ? test.data.ok
        ? { text: t('ui.notifications.testOk'), tone: 'ok' }
        : {
            text: t('ui.notifications.testFailed', {
              reason: t(`ui.instance.testFailed.${test.data.error ?? 'badResponse'}`),
            }),
            tone: 'critical',
          }
      : c.lastError && c.lastError !== 'rateLimited'
        ? {
            text: `${t('ui.notifications.lastError', { reason: t(`ui.instance.testFailed.${c.lastError}`) })} ${t('ui.notifications.lastErrorNext')}`,
            tone: 'critical',
          }
        : {
            text: c.lastSentAt
              ? t('ui.notifications.lastSent', { when: formatRelative(c.lastSentAt, i18n.language) })
              : t('ui.notifications.neverSent'),
            tone: 'muted',
          };
  return (
    <div data-exiting={present ? undefined : true} className={`flex flex-col gap-2 ${listRow}`}>
      {/* On a phone the name and its line get the whole width; the test moves under them. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="min-w-0">
          <p className="flex min-w-0 items-center gap-2">
            {/* The name opens the channel's settings. */}
            <button
              type="button"
              onClick={onEdit}
              className={`truncate rounded text-left font-medium hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${c.enabled ? '' : 'text-muted'}`}
            >
              {c.name}
            </button>
            {!c.enabled ? <StateLabel tone="neutral">{t('ui.notifications.off')}</StateLabel> : null}
          </p>
          <p className="text-xs text-pretty text-muted">
            {t(`ui.notifications.kind.${c.kind}`)} ·{' '}
            {events.length ? events.join(' · ') : t('ui.notifications.nothing')}
          </p>
          {/* What was last sent, on its own line so it never reads as one more trigger; only a failure is red. */}
          <p
            role="status"
            className={`text-xs ${status.tone === 'critical' ? 'text-critical' : 'text-muted'}`}
          >
            {status.text}
          </p>
        </div>
        <Button
          busy={test.isPending}
          onClick={() => test.mutate()}
          className="col-start-1 row-start-2 justify-self-start sm:col-start-2 sm:row-start-1"
        >
          <StableLabel
            shown={test.isPending ? t('ui.notifications.testing') : t('ui.notifications.test')}
            labels={[t('ui.notifications.test'), t('ui.notifications.testing')]}
          />
        </Button>
        <span className="col-start-2 row-start-1 sm:col-start-3">
          <ActionMenu
            label={t('ui.notifications.actions', { name: c.name })}
            triggerProps={{ 'data-channel-actions': c.id }}
            actions={[
              { label: t('ui.notifications.editMenu'), onSelect: onEdit },
              { label: t('ui.common.deleteMenu'), danger: true, onSelect: onDelete },
            ]}
          />
        </span>
      </div>
      {test.isError ? (
        <InlineError
          {...loadError(t, 'ui.notifications.err.test', test.error)}
          onRetry={() => test.mutate()}
        />
      ) : null}
    </div>
  );
}

/** One dialog for adding (a kind, then its form, with Back) and editing a channel. */
function ChannelDialog({
  state,
  onChange,
  kinds,
  returnFocusTo,
  focusOnClose,
  onAdded,
}: {
  state: DialogState | null;
  onChange: (s: DialogState | null) => void;
  kinds: Data['kinds'];
  returnFocusTo: () => HTMLElement | null;
  focusOnClose: () => HTMLElement | null | undefined;
  onAdded: (id: string) => void;
}) {
  const { t } = useTranslation();
  // While it closes it keeps showing what it showed.
  const [last, setLast] = useState(state);
  if (state && state !== last) setLast(state);
  const view = state ?? last;
  // What was typed per form while the dialog is open: Back to the kinds and the same kind again loses nothing.
  const [drafts] = useState(() => new Map<string, FormDraft>());
  const [lastKind, setLastKind] = useState<Kind | null>(null);
  const close = () => {
    drafts.clear();
    setLastKind(null);
    onChange(null);
  };
  const title = !view
    ? ''
    : view.step === 'pick'
      ? t('ui.notifications.pickKind')
      : view.channel
        ? t('ui.notifications.editTitle', { name: view.channel.name })
        : t('ui.notifications.addTitle', { kind: t(`ui.notifications.kind.${view.kind}`) });
  const formKey = view?.step === 'form' ? `${view.kind}:${view.channel?.id ?? 'new'}` : '';
  // The tile Tab reaches: the kind picked last, else the first.
  const tabKind = lastKind ?? KINDS[0];
  return (
    <Dialog
      open={state !== null}
      onOpenChange={(o) => !o && close()}
      title={title}
      description={view?.step === 'form' ? t(`ui.notifications.kindHint.${view.kind}`) : undefined}
      returnFocusTo={returnFocusTo}
      focusOnClose={focusOnClose}
      step={view?.step === 'form' ? `form:${formKey}` : 'pick'}
      // Typed something, then Escape or a click outside: it asks first.
      confirmClose={() => drafts.size > 0}
    >
      {view?.step === 'pick' ? (
        // The same tiles and keys as the list of products: arrows move, Tab leaves.
        <ul className="grid gap-2 sm:grid-cols-2" onKeyDown={moveInGrid} aria-label={title}>
          {KINDS.map((k) => (
            <li key={k} className="flex">
              <button
                type="button"
                data-tile
                data-autofocus={k === lastKind ? true : undefined}
                tabIndex={k === tabKind ? 0 : -1}
                onClick={() => {
                  setLastKind(k);
                  onChange({ step: 'form', kind: k, channel: null });
                }}
                className="flex w-full items-start gap-3 rounded-xl border border-border bg-bg px-3 py-2.5 text-left hover:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
              >
                <KindIcon kind={k} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium">{t(`ui.notifications.kind.${k}`)}</span>
                  <span className="text-xs text-pretty text-muted">
                    {t(`ui.notifications.kindHint.${k}`)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : view?.step === 'form' ? (
        <ChannelForm
          key={formKey}
          channel={view.channel}
          kind={view.kind}
          fields={kinds.find((k) => k.kind === view.kind)}
          draft={drafts.get(formKey)}
          onDraft={(d) => drafts.set(formKey, d)}
          onBack={view.channel ? undefined : () => onChange({ step: 'pick' })}
          onCancel={close}
          onDone={(id) => {
            if (id) onAdded(id);
            close();
          }}
        />
      ) : null}
    </Dialog>
  );
}

function ChannelForm({
  channel,
  kind,
  fields,
  draft,
  onDraft,
  onBack,
  onCancel,
  onDone,
}: {
  channel: Channel | null;
  kind: Kind;
  fields?: { fields: string[]; secrets: string[] };
  draft?: FormDraft;
  onDraft: (d: FormDraft) => void;
  onBack?: () => void;
  onCancel: () => void;
  /** Saved; a new channel passes its id, so its row takes the focus. */
  onDone: (addedId?: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<FormDraft>(
    () =>
      draft ?? {
        name: channel?.name ?? t(`ui.notifications.kind.${kind}`),
        enabled: channel?.enabled ?? true,
        language: channel?.language ?? (i18n.language.startsWith('de') ? 'de' : 'en'),
        events: channel?.events ?? DEFAULT_EVENTS,
        config: channel?.config ?? INITIAL_CONFIG[kind] ?? {},
        secret: {},
      },
  );
  const { name, enabled, language, events, config, secret } = form;
  const set = (patch: Partial<FormDraft> | ((f: FormDraft) => Partial<FormDraft>)) =>
    setForm((f) => {
      const next = { ...f, ...(typeof patch === 'function' ? patch(f) : patch) };
      onDraft(next);
      return next;
    });
  const [tried, setTried] = useState(false);
  const [jump, setJump] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (jump) showInvalid(formRef.current);
  }, [jump]);
  const optionalSecret = kind === 'webhook' || kind === 'ntfy' || kind === 'email';
  const optional = (f: string) => !!OPTIONAL_FIELDS[kind]?.includes(f);
  // Every field names itself when it is missing, as in every other form.
  const missing = (f: string) =>
    t(`ui.notifications.err.missingField.${f}`, { defaultValue: t('ui.notifications.err.missing') });

  // Every rule a field breaks, in the order the fields stand.
  const errors: Record<string, string> = {};
  if (!name.trim()) errors.name = t('ui.instance.err.nameMissing');
  for (const f of fields?.fields ?? []) {
    if (f === 'security') continue;
    const v = (config[f] ?? '').trim();
    if (!v) {
      if (!optional(f)) errors[f] = missing(f);
    } else if ((f === 'url' || f === 'server') && !URL_SHAPE.test(v))
      errors[f] = t('ui.instance.urlError.invalidUrl');
    else if (f === 'port' && !(/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 65535))
      errors[f] = t('ui.common.range', { min: 1, max: 65535 });
    else if (f === 'from' && !EMAIL.test(v)) errors[f] = t('ui.notifications.err.email');
    else if (f === 'to' && v.split(',').some((x) => !EMAIL.test(x.trim())))
      errors[f] = t('ui.notifications.err.emails');
  }
  for (const f of fields?.secrets ?? []) {
    const v = (secret[f] ?? '').trim();
    if (!v) {
      if (!optionalSecret && !channel?.secrets[f]?.isSet) errors[f] = missing(f);
    } else if (URL_SECRETS.has(f) && !HTTPS_SHAPE.test(v)) errors[f] = t('ui.notifications.err.https');
  }
  const shown: Record<string, string> = tried ? errors : {};

  const body = () => ({
    name: name.trim(),
    kind,
    enabled,
    language,
    events,
    config: Object.fromEntries(Object.entries(config).filter(([, v]) => v !== '')),
    secret: Object.fromEntries(
      Object.entries(secret).map(([k, v]) => [k, URL_SECRETS.has(k) ? v.trim() : v]),
    ),
  });
  const save = useMutation({
    mutationFn: () =>
      channel
        ? api<Channel>(`/api/notifications/${channel.id}`, { method: 'PUT', body: body() })
        : api<Channel>('/api/notifications', { method: 'POST', body: body() }),
    onSuccess: (saved) => {
      // A new row is there at once, so the closing dialog hands it the focus.
      if (!channel && saved?.id)
        client.setQueryData<Data>(['notifications'], (d) =>
          d ? { ...d, channels: [...d.channels.filter((c) => c.id !== saved.id), saved] } : d,
        );
      void client.invalidateQueries({ queryKey: ['notifications'] });
      onDone(channel ? undefined : saved?.id);
      toast({
        text: t(channel ? 'ui.notifications.saved' : 'ui.notifications.added', { name: name.trim() }),
      });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(errors).length > 0) setJump((n) => n + 1);
    else save.mutate();
  };

  const secretField = (f: string) => {
    const isUrl = URL_SECRETS.has(f);
    return (
      <TextField
        key={f}
        // An address is read back while typing; a token stays hidden.
        type={isUrl ? 'url' : 'password'}
        inputMode={isUrl ? 'url' : undefined}
        spellCheck={false}
        label={`${t(`ui.notifications.field.${f}`)}${optionalSecret ? ` (${t('ui.common.optional')})` : ''}`}
        help={
          channel?.secrets[f]?.isSet
            ? t('ui.common.isSet')
            : t(`ui.notifications.fieldHelp.${f}`, { defaultValue: '' }) || undefined
        }
        error={shown[f]}
        value={secret[f] ?? ''}
        onChange={(e) => set((d) => ({ secret: { ...d.secret, [f]: e.target.value } }))}
        autoComplete={isUrl ? 'off' : 'new-password'}
      />
    );
  };
  const configField = (f: string) =>
    f === 'security' ? (
      <MenuSelect
        key={f}
        label={t('ui.notifications.field.security')}
        value={String(config[f] ?? 'starttls')}
        onChange={(v) =>
          set((d) => {
            // Follow the usual port when it was still the other default.
            const port = String(d.config.port ?? '');
            const next =
              v === 'tls' && port === '587' ? '465' : v === 'starttls' && port === '465' ? '587' : port;
            return { config: { ...d.config, [f]: v, port: next } };
          })
        }
        options={SECURITY.map((o) => ({ value: o, label: t(`ui.notifications.security.${o}`) }))}
      />
    ) : (
      <TextField
        key={f}
        label={`${t(`ui.notifications.field.${f}`)}${optional(f) && kind !== 'ntfy' ? ` (${t('ui.common.optional')})` : ''}`}
        help={t(`ui.notifications.fieldHelp.${f}`, { defaultValue: '' }) || undefined}
        error={shown[f]}
        value={config[f] ?? ''}
        onChange={(e) => set((d) => ({ config: { ...d.config, [f]: e.target.value } }))}
        type={f === 'from' ? 'email' : 'text'}
        inputMode={f === 'port' ? 'numeric' : undefined}
        autoComplete="off"
        spellCheck={false}
      />
    );
  const configKeys = fields?.fields ?? [];
  const secretKeys = fields?.secrets ?? [];
  const order = FIELD_ORDER[kind] ?? [...configKeys, ...secretKeys];

  return (
    <form ref={formRef} className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <TextField
        label={t('ui.notifications.name')}
        value={name}
        onChange={(e) => set({ name: e.target.value })}
        error={shown.name}
        autoComplete="off"
      />
      {/* The master switch sits with the name: it is about the whole channel. */}
      <Toggle
        wide
        label={t('ui.notifications.enabled')}
        help={t('ui.notifications.enabledHelp')}
        checked={enabled}
        onChange={(v) => set({ enabled: v })}
      />
      <div className="flex flex-col gap-4 border-t border-border pt-4">
        {order.map((f) =>
          secretKeys.includes(f) ? secretField(f) : configKeys.includes(f) ? configField(f) : null,
        )}
      </div>
      {/* What is sent: a heading a step above the field labels, no box inside the dialog's box. */}
      <div className="flex flex-col gap-3 border-t border-border pt-4">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-base font-semibold">{t('ui.notifications.when')}</h3>
          <p className="text-xs text-muted">{t('ui.notifications.quiet')}</p>
        </div>
        <MenuSelect
          label={t('ui.notifications.newIssues')}
          value={events.issueOpened}
          onChange={(v) => set((d) => ({ events: { ...d.events, issueOpened: v as Threshold } }))}
          options={(['critical', 'warning', 'info', 'off'] as const).map((v) => ({
            value: v,
            label: t(`ui.notifications.threshold.${v}`),
          }))}
        />
        <Toggle
          wide
          label={t('ui.notifications.resolved')}
          help={t('ui.notifications.resolvedHelp')}
          checked={events.issueResolved}
          onChange={(v) => set((d) => ({ events: { ...d.events, issueResolved: v } }))}
        />
        <Toggle
          wide
          label={t('ui.notifications.requests')}
          help={t('ui.notifications.requestsHelp')}
          checked={events.requestPending}
          onChange={(v) => set((d) => ({ events: { ...d.events, requestPending: v } }))}
        />
        <Choice
          label={t('ui.notifications.language')}
          value={language}
          onChange={(v) => set({ language: v })}
          options={[
            ['en', t('ui.languages.en')],
            ['de', t('ui.languages.de')],
          ]}
        />
      </div>
      {save.isError ? <InlineError {...loadError(t, 'ui.notifications.err.save', save.error)} /> : null}
      {/* As in the add-connection dialog: Back on the left, the action on the right. */}
      <DialogFooter>
        {onBack ? (
          <Button variant="ghost" onClick={onBack}>
            <span aria-hidden>←</span>
            {t('ui.common.back')}
          </Button>
        ) : (
          <Button variant="ghost" onClick={onCancel}>
            {t('ui.common.cancel')}
          </Button>
        )}
        <span className="hidden flex-1 sm:block" />
        <Button variant="primary" type="submit" busy={save.isPending}>
          {channel ? t('ui.common.save') : t('ui.notifications.add')}
        </Button>
      </DialogFooter>
    </form>
  );
}
