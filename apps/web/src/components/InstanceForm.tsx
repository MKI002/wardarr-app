// Product picker and the add/edit form for one instance.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useBlocker, useLocation } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, type AdapterInfo, type Instance } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { ConfirmDialog, DialogFooter } from './Dialog';
import { SaveBar, showInvalid, useSettle } from './SaveBar';
import { Button, Card, Checkbox, InlineError, StableLabel, TextField, Toggle, spring } from './ui';
import { ServiceLogo } from './ServiceLogo';

export const CATEGORY_ORDER: AdapterInfo['category'][] = [
  'arr',
  'indexer',
  'downloader',
  'mediaServer',
  'requests',
  'transcoder',
];

export function useAdapters() {
  return useQuery({
    queryKey: ['adapters'],
    queryFn: () => api<AdapterInfo[]>('/api/adapters'),
    staleTime: Infinity,
  });
}

export function useInstances(enabled = true) {
  return useQuery({ queryKey: ['instances'], queryFn: () => api<Instance[]>('/api/instances'), enabled });
}

/** "Sonarr", then "Sonarr 2", "Sonarr 3" and so on. */
export function suggestName(product: string, taken: string[]): string {
  const names = new Set(taken.map((n) => n.toLowerCase()));
  if (!names.has(product.toLowerCase())) return product;
  for (let i = 2; ; i++) if (!names.has(`${product} ${i}`.toLowerCase())) return `${product} ${i}`;
}

/**
 * The picker's order: the big groups first, then the ones with a single
 * product, which share a row. Reading order is the order on screen.
 */
const PICKER_ORDER: AdapterInfo['category'][] = [
  'arr',
  'downloader',
  'indexer',
  'mediaServer',
  'requests',
  'transcoder',
];
// A group takes as many of the four columns as it has products (two on a phone).
const GROUP_SPAN: Record<number, string> = {
  1: 'col-span-1',
  2: 'col-span-2',
  3: 'col-span-2 sm:col-span-3',
  4: 'col-span-2 sm:col-span-4',
};
const GROUP_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-2 sm:grid-cols-3',
  4: 'grid-cols-2 sm:grid-cols-4',
};

/** Arrow keys move between the tiles of a grid by where they stand; Tab leaves it. */
export function moveInGrid(e: KeyboardEvent<HTMLElement>) {
  const step: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const dir = step[e.key];
  if (!dir && e.key !== 'Home' && e.key !== 'End') return;
  const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-tile]')];
  const at = tiles.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  let next = at;
  if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = tiles.length - 1;
  else if (dir![1] === 0) next = Math.min(tiles.length - 1, Math.max(0, at + dir![0]));
  else {
    // Up or down: the nearest tile in the next row above or below.
    const from = tiles[at]!.getBoundingClientRect();
    let best = -1;
    let bestScore = Infinity;
    tiles.forEach((tile, i) => {
      const r = tile.getBoundingClientRect();
      const dy = (r.top - from.top) * dir![1];
      if (dy <= 4) return;
      const score = dy * 1000 + Math.abs(r.left + r.width / 2 - (from.left + from.width / 2));
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (best >= 0) next = best;
  }
  tiles.forEach((tile, i) => (tile.tabIndex = i === next ? 0 : -1));
  tiles[next]!.focus();
}

export function ProductPicker({
  onPick,
  instances,
  focusId,
}: {
  onPick: (a: AdapterInfo) => void;
  instances: Instance[];
  /** The product picked last: back on the list, its tile is the one that takes the focus. */
  focusId?: string | null;
}) {
  const { t } = useTranslation();
  const adapters = useAdapters();
  if (adapters.isError)
    return <InlineError message={t('ui.errors.loadFailed')} onRetry={() => void adapters.refetch()} />;
  const list = adapters.data ?? [];
  // One tile is the one Tab reaches (the last picked, else the first); arrows move between them.
  const ordered = PICKER_ORDER.flatMap((cat) => list.filter((a) => a.category === cat));
  const tabId = ordered.find((a) => a.id === focusId)?.id ?? ordered[0]?.id;
  return (
    <div
      className="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-4"
      onKeyDown={moveInGrid}
      role="group"
      aria-label={t('ui.instance.chooseProduct')}
    >
      {PICKER_ORDER.map((cat) => {
        const items = list.filter((a) => a.category === cat);
        if (items.length === 0) return null;
        const span = Math.min(items.length, 4);
        return (
          <section key={cat} className={GROUP_SPAN[span]} aria-labelledby={`pick-${cat}`}>
            <h3 id={`pick-${cat}`} className="mb-1.5 truncate text-sm font-medium text-muted">
              {t(`adapters.category.${cat}`)}
            </h3>
            <ul className={`grid gap-2 ${GROUP_COLS[span]}`}>
              {items.map((a) => {
                const count = instances.filter((i) => i.adapter === a.id).length;
                // Every tile says what the product does; how many are connected is a quiet count beside the name.
                const note = [
                  t(`adapters.job.${a.id}`, { defaultValue: '' }),
                  a.lifecycle === 'upstreamDiscontinued' ? t('adapters.lifecycle.short') : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                const tabbable = a.id === tabId;
                return (
                  <li key={a.id} className="flex min-w-0">
                    <motion.button
                      type="button"
                      data-tile
                      data-adapter={a.id}
                      data-autofocus={focusId && a.id === focusId ? true : undefined}
                      tabIndex={tabbable ? 0 : -1}
                      whileHover={{ y: -2 }}
                      whileTap={{ scale: 0.97 }}
                      transition={spring}
                      onClick={() => onPick(a)}
                      title={
                        a.lifecycle === 'upstreamDiscontinued'
                          ? t('adapters.lifecycle.upstreamDiscontinued')
                          : undefined
                      }
                      className="flex min-h-12 w-full min-w-0 flex-col items-stretch justify-center gap-0.5 rounded-xl border border-border bg-bg px-3 py-1.5 text-left hover:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                        <ServiceLogo adapter={a.id} name={a.name} />
                        <span className="min-w-0 truncate">{a.name}</span>
                        {count > 0 ? (
                          <span
                            className="ml-auto shrink-0 rounded-full bg-surface-2 px-1.5 text-xs font-normal text-muted tabular-nums"
                            title={t('ui.instance.instances', { count })}
                          >
                            <span aria-hidden>{count}</span>
                            <span className="sr-only">{t('ui.instance.instances', { count })}</span>
                          </span>
                        ) : null}
                      </span>
                      {note ? (
                        <span className="block min-w-0 truncate text-xs text-muted">{note}</span>
                      ) : null}
                    </motion.button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Where each product usually answers, for the address example. */
const DEFAULT_PORT: Record<string, number> = {
  sonarr: 8989,
  radarr: 7878,
  lidarr: 8686,
  whisparr: 6969,
  bazarr: 6767,
  readarr: 8787,
  prowlarr: 9696,
  sabnzbd: 8080,
  nzbget: 6789,
  qbittorrent: 8080,
  transmission: 9091,
  deluge: 8112,
  jellyfin: 8096,
  plex: 32400,
  emby: 8096,
  seerr: 5055,
  tdarr: 8265,
};
const exampleUrl = (adapter: AdapterInfo) =>
  `http://${adapter.id}${DEFAULT_PORT[adapter.id] ? `:${DEFAULT_PORT[adapter.id]}` : ''}`;

type FieldValue = string | boolean;

function initialValues(adapter: AdapterInfo, instance?: Instance): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const f of adapter.fields) {
    const v = instance?.fields[f.key];
    if (f.kind === 'boolean') out[f.key] = v === true;
    else if (f.kind === 'secret' || v === null || v === undefined || typeof v === 'object') out[f.key] = '';
    else out[f.key] = String(v);
  }
  return out;
}

interface TestResult {
  ok: boolean;
  version?: string | null;
  error?: string;
}

export interface Draft {
  name: string;
  baseUrl: string;
  values: Record<string, FieldValue>;
  insecure: boolean;
  enabled: boolean;
  pollInterval: string;
}

function draftOf(adapter: AdapterInfo, takenNames: string[], instance?: Instance): Draft {
  return {
    name: instance?.name ?? suggestName(adapter.name, takenNames),
    baseUrl: instance?.baseUrl ?? '',
    values: initialValues(adapter, instance),
    insecure: instance?.allowInsecureTls ?? false,
    enabled: instance?.enabled ?? true,
    pollInterval: String(instance?.options.pollIntervalSeconds ?? ''),
  };
}

const URL_SHAPE = /^https?:\/\/[^\s/?#]+/i;
const POLL = { min: 15, max: 3600 };

/**
 * The form for one connection.
 * - `dialog`: inside the add dialog; Back returns to the product list and the
 *   buttons stay at the bottom of the sheet.
 * - `inline`: inside the setup wizard, the same buttons in the flow.
 * - `page`: the connection's own page; changes go through the save bar and
 *   leaving with unsaved changes asks first.
 */
export function InstanceForm({
  adapter,
  instance,
  takenNames,
  onSaved,
  onCancel,
  variant = 'dialog',
  drafts,
  onTested,
}: {
  adapter: AdapterInfo;
  instance?: Instance;
  takenNames: string[];
  onSaved: (instance: Instance) => void;
  /** Back to where the form was opened from (the product list). */
  onCancel?: () => void;
  variant?: 'dialog' | 'inline' | 'page';
  /** Keeps what was typed per product, so Back to the list and the same product again loses nothing. */
  drafts?: Map<string, Draft>;
  /** A test answered with a version: the page's header shows the same one. */
  onTested?: (version: string) => void;
}) {
  const { t } = useTranslation();
  const page = variant === 'page';
  const [saved, setSaved] = useState(() => draftOf(adapter, takenNames, instance));
  const [draft, setDraft] = useState(() => drafts?.get(adapter.id) ?? saved);
  const { name, baseUrl, values, insecure, enabled, pollInterval } = draft;
  const set = (patch: Partial<Draft>) =>
    setDraft((d) => {
      const next = { ...d, ...patch };
      drafts?.set(adapter.id, next);
      return next;
    });
  // A new form is not red before the first Save or Test; an existing one is checked as you type.
  const [tried, setTried] = useState(page);
  const [jump, setJump] = useState(0);
  // What the server said about one field, until that field changes.
  const [serverError, setServerError] = useState<{ field: 'name' | 'baseUrl'; message: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const settle = useSettle(form);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const fields = useMemo(() => {
    const out: Record<string, unknown> = {};
    for (const f of adapter.fields) {
      const v = values[f.key];
      if (f.kind === 'boolean') out[f.key] = v === true;
      else if (f.kind === 'number') out[f.key] = v === '' ? undefined : Number(v);
      // An empty secret on edit keeps the stored one.
      else if (v !== '' || f.kind !== 'secret') out[f.key] = v === '' ? undefined : v;
    }
    return out;
  }, [adapter.fields, values]);

  const isStored = (key: string) => {
    const v = instance?.fields[key];
    return typeof v === 'object' && v !== null && v.isSet === true;
  };

  // Every rule a field breaks, in the order the fields stand.
  const errors: Record<string, string> = {};
  const taken = takenNames.some((n) => n.toLowerCase() === name.trim().toLowerCase());
  if (!name.trim()) errors.name = t('ui.instance.err.nameMissing');
  else if (taken) errors.name = t('ui.errors.nameTaken');
  if (!baseUrl.trim()) errors.baseUrl = t('ui.instance.err.urlMissing');
  else if (!URL_SHAPE.test(baseUrl.trim())) errors.baseUrl = t('ui.instance.urlError.invalidUrl');
  for (const f of adapter.fields) {
    if (f.kind === 'boolean' || !f.required) continue;
    if (values[f.key] === '' && !(f.kind === 'secret' && isStored(f.key)))
      errors[f.key] = t(`adapters.missing.${f.key}`, { defaultValue: t('ui.instance.err.fieldMissing') });
  }
  if (pollInterval !== '') {
    const n = Number(pollInterval);
    if (!Number.isInteger(n) || n < POLL.min || n > POLL.max)
      errors.pollInterval = t('ui.common.range', POLL);
  }
  if (serverError) errors[serverError.field] ??= serverError.message;
  const shown = tried ? errors : serverError ? { [serverError.field]: serverError.message } : {};
  const invalid = Object.keys(errors).length > 0;
  // A test needs the address and the credentials, not the name.
  const testBlocked = Object.keys(errors).some((k) => k !== 'name' && k !== 'pollInterval');

  // After a Save or Test that a field holds back, the focus goes to the first red field.
  useEffect(() => {
    if (jump) showInvalid(form.current);
  }, [jump]);
  const holdBack = () => {
    setTried(true);
    setJump((n) => n + 1);
  };

  const testKey = JSON.stringify([baseUrl, fields, insecure]);
  // A result is about the values it tested: a change hides it.
  const test = useMutation({
    mutationFn: (_key: string) => {
      return api<TestResult>('/api/instances/test', {
        method: 'POST',
        body: { adapter: adapter.id, baseUrl, fields, allowInsecureTls: insecure, instanceId: instance?.id },
      });
    },
    onSuccess: (res) => {
      if (res.ok && res.version) onTested?.(res.version);
    },
  });
  const runTest = () => {
    if (testBlocked) holdBack();
    else test.mutate(testKey);
  };

  const save = useMutation({
    mutationFn: () => {
      const options = pollInterval ? { pollIntervalSeconds: Number(pollInterval) } : {};
      return instance
        ? api<Instance>(`/api/instances/${instance.id}`, {
            method: 'PATCH',
            body: {
              name: name.trim(),
              baseUrl: baseUrl.trim(),
              fields,
              allowInsecureTls: insecure,
              enabled,
              options,
            },
          })
        : api<Instance>('/api/instances', {
            method: 'POST',
            body: {
              adapter: adapter.id,
              name: name.trim(),
              baseUrl: baseUrl.trim(),
              fields,
              allowInsecureTls: insecure,
              options,
            },
          });
    },
    onSuccess: (next) => {
      if (page) {
        // Saved secrets are not sent back: their fields empty, and the page is clean again.
        const clean = { ...draft, values: { ...values } };
        for (const f of adapter.fields) if (f.kind === 'secret') clean.values[f.key] = '';
        setSaved(clean);
        setDraft(clean);
        // A test result is about what was typed before: the saved state starts fresh.
        test.reset();
        settle();
      }
      drafts?.delete(adapter.id);
      onSaved(next);
    },
    onError: (err) => {
      // A rule only the server knows (a name taken meanwhile, an address it refuses) marks its field.
      if (err instanceof ApiError && err.code === 'nameTaken')
        setServerError({ field: 'name', message: errorText(t, err).message });
      else if (err instanceof ApiError && err.code === 'invalidUrl')
        setServerError({ field: 'baseUrl', message: errorText(t, err).message });
      else return;
      setJump((n) => n + 1);
    },
  });
  const runSave = () => {
    if (invalid) holdBack();
    else if (!page || dirty) save.mutate();
  };
  const fieldSaveError =
    save.error instanceof ApiError && (save.error.code === 'nameTaken' || save.error.code === 'invalidUrl');
  const saveError = save.error && !fieldSaveError ? loadError(t, 'ui.instance.err.save', save.error) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    runSave();
  };

  // Leaving the page with unsaved changes asks first.
  const here = useLocation({ select: (l) => l.pathname });
  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => page && dirty && next.pathname !== here,
    enableBeforeUnload: () => page && dirty,
    withResolver: true,
  });

  const isHttps = baseUrl.trim().toLowerCase().startsWith('https://');
  const result = test.data && test.variables === testKey ? test.data : null;
  const testError = test.isError && test.variables === testKey ? test.error : null;

  const testButton = (
    <Button onClick={runTest} busy={test.isPending}>
      <StableLabel
        shown={test.isPending ? t('ui.instance.testing') : t('ui.instance.test')}
        labels={[t('ui.instance.test'), t('ui.instance.testing')]}
      />
    </Button>
  );

  // Back on the left, then the test beside the button it prepares. On a phone
  // they stack, the primary on top, as in every dialog footer.
  const actions = (
    <>
      {onCancel ? (
        <Button variant="ghost" onClick={onCancel}>
          <span aria-hidden>←</span>
          {t('ui.common.back')}
        </Button>
      ) : null}
      <span className="hidden flex-1 sm:block" />
      {testButton}
      <Button type="submit" variant="primary" busy={save.isPending}>
        {instance ? t('ui.common.save') : t('ui.instance.add')}
      </Button>
    </>
  );

  const body = (
    <>
      {adapter.lifecycle === 'upstreamDiscontinued' ? (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">
          {t('ui.instance.discontinued')}
        </p>
      ) : null}
      <TextField
        label={t('ui.instance.name')}
        help={t('ui.instance.nameHelp')}
        error={shown.name}
        value={name}
        onChange={(e) => {
          set({ name: e.target.value });
          if (serverError?.field === 'name') setServerError(null);
        }}
        maxLength={64}
        autoComplete="off"
        required
      />
      <TextField
        label={t('ui.instance.baseUrl')}
        // An example helps a new connection; an existing one has its address already.
        help={
          instance && baseUrl.trim()
            ? t('ui.instance.baseUrlHelpSet', { product: adapter.name })
            : t('ui.instance.baseUrlHelp', { product: adapter.name, example: exampleUrl(adapter) })
        }
        error={shown.baseUrl}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={baseUrl}
        onChange={(e) => {
          set({ baseUrl: e.target.value });
          if (serverError?.field === 'baseUrl') setServerError(null);
        }}
        required
      />
      {adapter.fields.map((f) =>
        f.kind === 'boolean' ? (
          <Checkbox
            key={f.key}
            label={t(f.label)}
            checked={values[f.key] === true}
            onChange={(v) => set({ values: { ...values, [f.key]: v } })}
          />
        ) : (
          <TextField
            key={f.key}
            label={f.required ? t(f.label) : `${t(f.label)} (${t('ui.common.optional')})`}
            help={
              f.kind === 'secret' && isStored(f.key)
                ? t('ui.common.isSet')
                : f.help
                  ? t(f.help, { product: adapter.name })
                  : undefined
            }
            error={shown[f.key]}
            type={f.kind === 'secret' ? 'password' : f.kind === 'number' ? 'number' : 'text'}
            autoComplete={f.kind === 'secret' ? 'new-password' : 'off'}
            spellCheck={false}
            placeholder={f.placeholder}
            value={String(values[f.key] ?? '')}
            onChange={(e) => set({ values: { ...values, [f.key]: e.target.value } })}
            required={f.required && !(f.kind === 'secret' && isStored(f.key))}
          />
        ),
      )}
      {isHttps || insecure ? (
        <Toggle
          label={t('ui.instance.insecureTls')}
          help={t('ui.instance.insecureTlsHelp')}
          checked={insecure}
          onChange={(v) => set({ insecure: v })}
        />
      ) : null}

      {/* On its own page the test sits with the fields it checks; in a dialog it
          sits in the footer, beside the button it prepares. Its result is
          one line under the fields. */}
      {page ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{testButton}</div> : null}
      <div aria-live="polite" className="-mt-1 flex flex-col gap-2 empty:hidden">
        <AnimatePresence initial={false}>
          {result ? (
            <motion.p
              key={result.ok ? 'ok' : result.error}
              role="status"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${result.ok ? 'bg-ok-bg text-ok' : 'bg-critical-bg text-critical'}`}
            >
              <svg
                viewBox="0 0 24 24"
                className="mt-0.5 size-4 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                {result.ok ? <path d="m5 12 5 5 9-10" /> : <path d="M6 6l12 12M18 6 6 18" />}
              </svg>
              <span>
                {result.ok
                  ? result.version
                    ? t('ui.instance.testOk', { version: result.version })
                    : t('ui.instance.testOkNoVersion')
                  : t(`ui.instance.testFailed.${result.error ?? 'badResponse'}`, { product: adapter.name })}
              </span>
            </motion.p>
          ) : null}
        </AnimatePresence>
        {testError ? (
          <InlineError {...loadError(t, 'ui.instance.err.test', testError)} onRetry={runTest} />
        ) : null}
      </div>

      {instance ? (
        <div className="flex flex-col gap-4 border-t border-border pt-4">
          {/* The switch ends where the fields end. */}
          <Toggle
            wide
            label={t('ui.instance.enabled')}
            help={t('ui.instance.enabledHelp')}
            checked={enabled}
            onChange={(v) => set({ enabled: v })}
          />
          <TextField
            label={t('ui.instance.pollInterval')}
            help={t('ui.instance.pollIntervalHelp')}
            error={shown.pollInterval}
            type="number"
            inputMode="numeric"
            min={POLL.min}
            max={POLL.max}
            value={pollInterval}
            onChange={(e) => set({ pollInterval: e.target.value })}
            placeholder="60"
          />
        </div>
      ) : null}
    </>
  );

  return (
    <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4">
      {/* On its own page the fields sit in a card and the save bar under it,
          at the page's bottom, as on every settings page: never inside the card. */}
      {page ? <Card className="flex flex-col gap-4">{body}</Card> : body}
      {page ? (
        <>
          <button type="submit" className="sr-only" aria-hidden tabIndex={-1} />
          <SaveBar
            open={dirty}
            label={t('ui.instance.unsaved')}
            labelOnPhone={t('ui.common.unsavedShort')}
            blocked={invalid ? t('ui.instance.invalidFields') : undefined}
            busy={save.isPending}
            scope={form}
            onSave={runSave}
            onDiscard={() => {
              setDraft(saved);
              setServerError(null);
              save.reset();
              settle();
            }}
            error={saveError ? { ...saveError, onRetry: runSave } : undefined}
          />
          <ConfirmDialog
            open={blocker.status === 'blocked'}
            onOpenChange={(o) => !o && blocker.reset?.()}
            title={t('ui.instance.leaveTitle')}
            body={t('ui.instance.leaveBody', { name: saved.name })}
            confirmLabel={t('ui.instance.leaveConfirm')}
            danger
            onConfirm={() => blocker.proceed?.()}
          />
        </>
      ) : (
        <>
          {saveError ? <InlineError {...saveError} /> : null}
          {variant === 'dialog' ? (
            <DialogFooter>{actions}</DialogFooter>
          ) : (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              {actions}
            </div>
          )}
        </>
      )}
    </form>
  );
}
