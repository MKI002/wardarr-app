// Settings → API keys: the keys other programs read Wardarr with. A key is shown once, when it is made;
// afterwards only its name, what it may read, and when it was last used are known.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { ActionMenu } from './ActionMenu';
import { CodeLine } from './CodeLine';
import { GUIDE_URL } from './ApiReferenceSection';
import { PageBar } from './dash';
import { ConfirmDialog, Dialog, DialogFooter } from './Dialog';
import { LeaveGuard } from './settings/LeaveGuard';
import { showInvalid } from './SaveBar';
import { useToast } from './Toast';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  ListCard,
  listRow,
  NumberField,
  PlusIcon,
  Skeleton,
  StableLabel,
  TextField,
  useLoadError,
} from './ui';

interface KeyRow {
  id: string;
  prefix: string;
  name: string;
  scopes: string[];
  ratePerMinute: number;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  owner: string;
}

interface KeysView {
  keys: KeyRow[];
  scopes: Array<{ id: string; sensitive: boolean; needs: string | null }>;
  limits: { max: number; rateMin: number; rateMax: number; rateDefault: number };
  base: string;
}

type Expiry = 'never' | '30' | '90' | '365';

const OPENAPI = '/api/v1/openapi.json';

const scopeName = (id: string) => id.split(':')[0]!;
const isExpired = (k: KeyRow) => !k.revokedAt && !!k.expiresAt && Date.parse(k.expiresAt) <= Date.now();

export function ApiKeysSection() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const view = useQuery({ queryKey: ['api-keys'], queryFn: () => api<KeysView>('/api/api-keys') });
  const failed = useLoadError(view);
  const [making, setMaking] = useState(false);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  const [removing, setRemoving] = useState<KeyRow | null>(null);
  const makeButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // The row that takes a removed row's place, for the focus.
  const nextRow = useRef<string | null>(null);
  const keys = view.data?.keys ?? [];
  const rowControl = (id: string | null) =>
    id ? list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(id)}"] button`) : null;
  const afterRemove = () => rowControl(nextRow.current) ?? makeButton.current;
  const refresh = () => void client.invalidateQueries({ queryKey: ['api-keys'] });
  const nextAfter = (id: string) => {
    const at = keys.findIndex((k) => k.id === id);
    nextRow.current = (keys[at + 1] ?? keys[at - 1])?.id ?? null;
  };

  const revoke = useMutation({
    mutationFn: (k: KeyRow) => api(`/api/api-keys/${k.id}/revoke`, { method: 'POST' }),
    onSuccess: (_, k) => {
      client.setQueryData<KeysView>(['api-keys'], (v) =>
        v
          ? {
              ...v,
              keys: v.keys.map((r) => (r.id === k.id ? { ...r, revokedAt: new Date().toISOString() } : r)),
            }
          : v,
      );
      setRevoking(null);
      refresh();
      toast({ text: t('apiKeys.toast.revoked', { name: k.name }), focusAfter: () => rowControl(k.id) });
    },
  });
  const remove = useMutation({
    mutationFn: (k: KeyRow) => api(`/api/api-keys/${k.id}`, { method: 'DELETE' }),
    onSuccess: (_, k) => {
      nextAfter(k.id);
      // The row goes at once, so the closing dialog hands the focus to the next one.
      client.setQueryData<KeysView>(['api-keys'], (v) =>
        v ? { ...v, keys: v.keys.filter((r) => r.id !== k.id) } : v,
      );
      setRemoving(null);
      refresh();
      toast({ text: t('apiKeys.toast.removed', { name: k.name }), focusAfter: afterRemove });
    },
  });

  const scopeLine = (k: KeyRow) => k.scopes.map((s) => t(`apiKeys.scope.${scopeName(s)}.label`)).join(' · ');

  return (
    <div className="flex flex-col gap-4">
      <PageBar
        intro={t('apiKeys.intro')}
        actions={
          <Button ref={makeButton} variant="primary" onClick={() => setMaking(true)}>
            <PlusIcon />
            {t('apiKeys.make')}
          </Button>
        }
      />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'apiKeys.err.load', failed.error)}
          onRetry={() => void view.refetch()}
          busy={failed.retrying}
        />
      ) : !view.data ? (
        <Skeleton className="h-32 rounded-[var(--radius-card)]" />
      ) : keys.length === 0 ? (
        <Card>
          <EmptyState title={t('apiKeys.empty.title')} body={t('apiKeys.empty.body')} />
        </Card>
      ) : (
        <ListCard>
          <ul ref={list} className="flex flex-col divide-y divide-border">
            {keys.map((k) => {
              const expired = isExpired(k);
              const dead = !!k.revokedAt || expired;
              const meta = [
                k.lastUsedAt
                  ? t('apiKeys.row.lastUsed', { when: formatRelative(k.lastUsedAt, i18n.language) })
                  : t('apiKeys.row.never'),
                k.expiresAt && !dead
                  ? t('apiKeys.row.expires', { when: formatRelative(k.expiresAt, i18n.language) })
                  : !k.expiresAt
                    ? t('apiKeys.row.noExpiry')
                    : null,
                t('apiKeys.row.limit', { count: k.ratePerMinute }),
                t('apiKeys.row.owner', { name: k.owner }),
              ].filter(Boolean);
              const personal = k.scopes.some((s) => view.data?.scopes.find((x) => x.id === s)?.sensitive);
              const failedHere =
                (revoke.isError && revoke.variables?.id === k.id) ||
                (remove.isError && remove.variables?.id === k.id);
              return (
                <li key={k.id} data-key={k.id} className={`flex flex-col gap-2 ${listRow}`}>
                  <div className="flex items-start gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className={`truncate font-medium ${dead ? 'text-muted' : ''}`}>{k.name}</span>
                        {k.revokedAt ? <Badge tone="neutral">{t('apiKeys.row.revoked')}</Badge> : null}
                        {expired ? <Badge tone="neutral">{t('apiKeys.row.expired')}</Badge> : null}
                        {personal ? <Badge tone="neutral">{t('apiKeys.row.personal')}</Badge> : null}
                      </div>
                      <p className="font-mono text-xs text-muted">{k.prefix}…</p>
                      <p className="text-sm">{scopeLine(k)}</p>
                      <p className="text-xs text-muted">{meta.join(' · ')}</p>
                    </div>
                    <ActionMenu
                      label={t('apiKeys.row.actions', { name: k.name })}
                      actions={
                        dead
                          ? [
                              {
                                label: t('apiKeys.remove.menu'),
                                danger: true,
                                onSelect: () => setRemoving(k),
                              },
                            ]
                          : [
                              {
                                label: t('apiKeys.revoke.menu'),
                                danger: true,
                                onSelect: () => setRevoking(k),
                              },
                            ]
                      }
                    />
                  </div>
                  {failedHere ? (
                    <InlineError
                      {...(revoke.isError && revoke.variables?.id === k.id
                        ? loadError(t, 'apiKeys.err.revoke', revoke.error)
                        : loadError(t, 'apiKeys.err.remove', remove.error))}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </ListCard>
      )}
      <div className="flex max-w-3xl flex-col gap-2">
        <p className="max-w-prose text-sm text-muted">{t('apiKeys.use.body')}</p>
        <CodeLine
          text={`${window.location.origin}${view.data?.base ?? '/api/v1'}`}
          label={t('apiKeys.ref.baseLabel')}
        />
        <p className="text-sm">
          <Link
            to="/settings"
            search={{ section: 'apiReference' }}
            className="rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {t('apiKeys.use.reference')}
          </Link>
          {' · '}
          <a
            href={OPENAPI}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {t('apiKeys.use.document')}
          </a>
          {' · '}
          <a
            href={GUIDE_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {t('apiKeys.use.guide')}
          </a>
        </p>
      </div>

      <MakeDialog
        open={making}
        onOpenChange={setMaking}
        view={view.data}
        returnFocusTo={() => makeButton.current}
        onMade={(k) => {
          refresh();
          toast({ text: t('apiKeys.toast.made', { name: k.name }), focusAfter: () => rowControl(k.id) });
        }}
      />
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(open) => {
          if (!open) {
            setRevoking(null);
            revoke.reset();
          }
        }}
        title={revoking ? t('apiKeys.revoke.title', { name: revoking.name }) : ''}
        body={t('apiKeys.revoke.body')}
        confirmLabel={t('apiKeys.revoke.confirm')}
        danger
        busy={revoke.isPending}
        error={revoke.isError ? loadError(t, 'apiKeys.err.revoke', revoke.error) : null}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(null);
            remove.reset();
          }
        }}
        title={removing ? t('apiKeys.remove.title', { name: removing.name }) : ''}
        body={t('apiKeys.remove.body')}
        confirmLabel={t('apiKeys.remove.confirm')}
        danger
        busy={remove.isPending}
        error={remove.isError ? loadError(t, 'apiKeys.err.remove', remove.error) : null}
        onConfirm={() => removing && remove.mutate(removing)}
        returnFocusTo={afterRemove}
      />
    </div>
  );
}

// ----------------------------------------------------------------- make a key

function MakeDialog({
  open,
  onOpenChange,
  view,
  returnFocusTo,
  onMade,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: KeysView | undefined;
  returnFocusTo: () => HTMLElement | null;
  onMade: (key: KeyRow) => void;
}) {
  const { t } = useTranslation();
  const limits = view?.limits ?? { max: 50, rateMin: 10, rateMax: 600, rateDefault: 60 };
  const empty = { name: '', scopes: [] as string[], rate: limits.rateDefault, expiry: '365' as Expiry };
  const [form, setForm] = useState(empty);
  const [tried, setTried] = useState(false);
  const [jump, setJump] = useState(0);
  const [secret, setSecret] = useState<{ value: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const [asking, setAsking] = useState(false);
  const scope = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (jump) showInvalid(scope.current);
  }, [jump]);

  const create = useMutation({
    mutationFn: () =>
      api<{ secret: string; key: KeyRow }>('/api/api-keys', {
        method: 'POST',
        body: {
          name: form.name.trim(),
          scopes: form.scopes,
          ratePerMinute: form.rate,
          expiresInDays: form.expiry === 'never' ? null : Number(form.expiry),
        },
      }),
    onSuccess: (made) => {
      setSecret({ value: made.secret, name: made.key.name });
      setCopied(false);
      setByHand(false);
      onMade(made.key);
    },
  });

  // Closed in any way, it starts empty the next time: a shown key is never kept.
  const close = () => {
    onOpenChange(false);
    setForm(empty);
    setTried(false);
    setSecret(null);
    setAsking(false);
    create.reset();
  };
  // The key is gone when this closes: closing before it was copied asks first.
  const requestClose = () => (secret && !copied ? setAsking(true) : close());

  const chosen = new Set(form.scopes);
  const needsLeft = (id: string) => {
    const needs = view?.scopes.find((s) => s.id === id)?.needs;
    return needs && !chosen.has(needs) ? needs : null;
  };
  const toggle = (id: string, on: boolean) =>
    setForm((f) => {
      const next = new Set(f.scopes);
      if (on) next.add(id);
      else {
        next.delete(id);
        // What only adds to this one goes with it.
        for (const s of view?.scopes ?? []) if (s.needs === id) next.delete(s.id);
      }
      return { ...f, scopes: [...next] };
    });
  const errors = {
    name: !form.name.trim() ? t('apiKeys.form.nameMissing') : undefined,
    scopes: form.scopes.length === 0 ? t('apiKeys.form.scopesMissing') : undefined,
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (errors.name || errors.scopes) setJump((n) => n + 1);
    else create.mutate();
  };

  const copy = async () => {
    if (!secret) return;
    let done = false;
    // The clipboard API exists only on https and localhost; the older copy steps in elsewhere.
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(secret.value);
        done = true;
      }
    } catch {
      done = false;
    }
    if (!done && field.current) {
      field.current.focus();
      field.current.select();
      try {
        done = document.execCommand('copy');
      } catch {
        done = false;
      }
      if (done) copyButton.current?.focus();
    }
    setByHand(!done);
    setCopied(done);
    if (!done) field.current?.select();
  };

  const group = (sensitive: boolean) => (view?.scopes ?? []).filter((s) => s.sensitive === sensitive);
  const renderScope = (s: { id: string; needs: string | null }) => {
    const blocked = needsLeft(s.id);
    const name = scopeName(s.id);
    return (
      <div key={s.id} className="flex flex-col">
        <Checkbox
          label={t(`apiKeys.scope.${name}.label`)}
          checked={chosen.has(s.id)}
          disabled={!!blocked}
          onChange={(on) => toggle(s.id, on)}
        />
        <p className="pl-6 text-xs text-muted">
          {t(`apiKeys.scope.${name}.body`)}
          {blocked
            ? ` ${t('apiKeys.scope.needs', { name: t(`apiKeys.scope.${scopeName(blocked)}.label`) })}`
            : ''}
        </p>
      </div>
    );
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => (o ? onOpenChange(true) : requestClose())}
        title={secret ? t('apiKeys.made.title') : t('apiKeys.form.title')}
        description={secret ? t('apiKeys.made.body') : undefined}
        step={secret ? 'made' : 'form'}
        returnFocusTo={returnFocusTo}
        confirmClose={() => !secret && (form.name !== '' || form.scopes.length > 0)}
      >
        {secret ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="api-key-secret" className="text-sm font-medium">
                {t('apiKeys.made.label', { name: secret.name })}
              </label>
              <input
                id="api-key-secret"
                ref={field}
                readOnly
                value={secret.value}
                data-autofocus
                onFocus={(e) => e.currentTarget.select()}
                className="min-h-10 w-full rounded-lg border border-border bg-bg px-3 font-mono text-xs pointer-coarse:min-h-11"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button ref={copyButton} variant="primary" onClick={() => void copy()}>
                <StableLabel
                  shown={copied ? t('apiKeys.made.copied') : t('apiKeys.made.copy')}
                  labels={[t('apiKeys.made.copied'), t('apiKeys.made.copy')]}
                />
              </Button>
              <span className="sr-only" aria-live="polite">
                {copied ? t('apiKeys.made.copiedLive') : ''}
              </span>
              {byHand ? <p className="text-xs font-medium">{t('apiKeys.made.copyByHand')}</p> : null}
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">{t('apiKeys.made.next')}</p>
              <p className="text-xs text-muted">{t('apiKeys.made.nextBody')}</p>
              <CodeLine
                text="read -rs WARDARR_KEY; export WARDARR_KEY"
                label={t('apiKeys.ref.keyLabel')}
                wrap
              />
              <p className="text-xs text-muted">{t('apiKeys.made.thenBody')}</p>
              <CodeLine
                text={`curl -H "Authorization: Bearer $WARDARR_KEY" ${window.location.origin}${view?.base ?? '/api/v1'}/key`}
                label={t('apiKeys.made.curlLabel')}
                wrap
              />
            </div>
            <DialogFooter className="sm:justify-end">
              <Button variant={copied ? 'primary' : 'secondary'} onClick={requestClose}>
                {t('apiKeys.made.done')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form ref={scope} onSubmit={submit} noValidate className="flex flex-col gap-4">
            <TextField
              label={t('apiKeys.form.name')}
              help={t('apiKeys.form.nameHelp')}
              value={form.name}
              maxLength={60}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              error={tried ? errors.name : undefined}
              autoComplete="off"
              required
            />
            <fieldset
              className="flex flex-col gap-3"
              aria-invalid={tried && !!errors.scopes ? true : undefined}
              aria-describedby={tried && errors.scopes ? 'api-scopes-error' : undefined}
              data-invalid={tried && errors.scopes ? true : undefined}
            >
              <legend className="mb-1 text-sm font-medium">{t('apiKeys.form.scopes')}</legend>
              <p className="text-xs text-muted">{t('apiKeys.form.plain')}</p>
              {group(false).map(renderScope)}
              <p className="mt-1 text-xs text-muted">
                <span className="font-medium text-text">{t('apiKeys.form.personal')}.</span>{' '}
                {t('apiKeys.form.personalHelp')}
              </p>
              {group(true).map(renderScope)}
              {tried && errors.scopes ? (
                <p id="api-scopes-error" className="text-sm text-critical">
                  {errors.scopes}
                </p>
              ) : null}
            </fieldset>
            <Disclosure
              title={`${t('apiKeys.form.advanced')}: ${t('apiKeys.form.summary', {
                count: form.rate,
                expiry: t(`apiKeys.form.expiry${form.expiry === 'never' ? 'Never' : form.expiry}`),
              })}`}
            >
              <NumberField
                label={t('apiKeys.form.rate')}
                help={t('apiKeys.form.rateHelp', { min: limits.rateMin, max: limits.rateMax })}
                value={form.rate}
                min={limits.rateMin}
                max={limits.rateMax}
                onChange={(rate) => setForm({ ...form, rate })}
              />
              <Choice
                label={t('apiKeys.form.expiry')}
                value={form.expiry}
                options={[
                  ['never', t('apiKeys.form.expiryNever')],
                  ['30', t('apiKeys.form.expiry30')],
                  ['90', t('apiKeys.form.expiry90')],
                  ['365', t('apiKeys.form.expiry365')],
                ]}
                onChange={(expiry) => setForm({ ...form, expiry })}
              />
              <p className="text-xs text-muted">{t('apiKeys.form.expiryHelp')}</p>
            </Disclosure>
            {create.isError ? <InlineError {...loadError(t, 'apiKeys.err.make', create.error)} /> : null}
            <DialogFooter className="sm:justify-end">
              <Button variant="ghost" onClick={close}>
                {t('ui.common.cancel')}
              </Button>
              <Button type="submit" variant="primary" busy={create.isPending}>
                {t('apiKeys.form.submit')}
              </Button>
            </DialogFooter>
          </form>
        )}
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={t('apiKeys.made.closeTitle')}
          body={t('apiKeys.made.leaveBody')}
          cancelLabel={t('apiKeys.made.keepOpen')}
          confirmLabel={t('apiKeys.made.close')}
          danger
          onConfirm={close}
        />
      </Dialog>
      {/* Leaving the page with the key on screen loses it too. */}
      <LeaveGuard when={!!secret && !copied} body={t('apiKeys.made.leaveBody')} />
    </>
  );
}
