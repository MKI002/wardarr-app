// First-run wizard: admin account, then connections (several per product).
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { InstanceForm, ProductPicker, useAdapters, useInstances } from '../components/InstanceForm';
import { focusTitleOnArrival } from '../components/nav/HubTabs';
import { showInvalid } from '../components/SaveBar';
import { Button, InlineError, PlusIcon, TextField, ViewTransition, spring } from '../components/ui';
import { api, setCsrfToken, type AdapterInfo, type Instance, type Me } from '../lib/api';
import { PASSWORD_MIN, USERNAME } from '../lib/account';
import { errorText, loadError } from '../lib/errors';
import { AuthShell } from './Login';
import { ServiceLogo } from '../components/ServiceLogo';

type Step = 'account' | 'services' | 'done';

function Steps({ step }: { step: Step }) {
  const { t } = useTranslation();
  const steps: Array<[Step, string]> = [
    ['account', t('ui.setup.stepAccount')],
    ['services', t('ui.setup.stepServices')],
    ['done', t('ui.setup.stepDone')],
  ];
  const index = steps.findIndex(([s]) => s === step);
  // A new step (also one reached with the browser's Back) takes the focus to
  // its heading, so the next Tab starts in it, not at the top of the window.
  const where = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    where.current?.focus({ preventScroll: true });
  }, [step]);
  return (
    <div className="mb-5 flex flex-col gap-3">
      {/* Where you are, in words; the row below shows the whole way. */}
      {/* The step's name; where it is on the way is the row below, and said to screen readers here. */}
      <h2 ref={where} tabIndex={-1} className="text-base font-semibold outline-none">
        <span className="sr-only">
          {t('ui.setup.stepOf', { step: index + 1, total: steps.length, name: steps[index]![1] })}
        </span>
        <span aria-hidden>{steps[index]![1]}</span>
      </h2>
      <ol className="flex items-center gap-2 text-xs" aria-label={t('ui.setup.steps')}>
        {steps.map(([id, label], i) => (
          <li
            key={id}
            className={`flex items-center gap-2 ${i < steps.length - 1 ? 'flex-1' : ''}`}
            aria-current={id === step ? 'step' : undefined}
          >
            <span
              className={`flex size-6 shrink-0 items-center justify-center rounded-full font-semibold ${i < index ? 'bg-accent text-accent-contrast' : i === index ? 'bg-accent text-accent-contrast ring-4 ring-accent/25' : 'bg-surface-2 text-muted'}`}
            >
              {i < index ? (
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  aria-hidden
                >
                  <path d="m5 12 5 5 9-10" />
                </svg>
              ) : (
                <span aria-hidden>{i + 1}</span>
              )}
              <span className="sr-only">{label}</span>
            </span>
            {/* The way already gone is drawn in the accent, like the steps it joins. */}
            {i < steps.length - 1 ? (
              <span className={`h-px flex-1 ${i < index ? 'bg-accent' : 'bg-border'}`} aria-hidden />
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function AccountStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const create = useMutation({
    mutationFn: () => api<Me>('/api/setup/admin', { method: 'POST', body: { username, password } }),
    onSuccess: (me) => {
      setCsrfToken(me.csrfToken);
      client.setQueryData(['me'], me);
      onDone();
    },
  });
  const usernameError = touched && !USERNAME.test(username) ? t('ui.errors.usernameInvalid') : undefined;
  const passwordError =
    touched && password.length < PASSWORD_MIN
      ? t('ui.errors.passwordTooShort', { count: PASSWORD_MIN })
      : undefined;
  const confirmError = touched && confirm !== password ? t('ui.errors.passwordMismatch') : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!USERNAME.test(username) || password.length < PASSWORD_MIN || confirm !== password)
      requestAnimationFrame(() => showInvalid(form.current));
    else create.mutate();
  };
  const err = create.error ? errorText(t, create.error) : null;
  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <p className="text-sm text-muted">{t('ui.setup.accountIntro')}</p>
      <TextField
        label={t('ui.setup.username')}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        help={t('ui.settings.usernameHelp')}
        error={usernameError}
        autoFocus
      />
      <TextField
        label={t('ui.setup.password')}
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        // The rule is said once: as help, or as the error when it is broken.
        help={passwordError ? undefined : t('ui.setup.passwordHelp', { count: PASSWORD_MIN })}
        error={passwordError}
      />
      <TextField
        label={t('ui.setup.passwordConfirm')}
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={confirmError}
      />
      {err ? <InlineError message={err.message} next={err.next} /> : null}
      <Button type="submit" variant="primary" busy={create.isPending}>
        {t('ui.setup.createAccount')}
      </Button>
    </form>
  );
}

function ServicesStep({ added, onDone }: { added: Instance[]; onDone: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const adapters = useAdapters();
  const [picking, setPicking] = useState<AdapterInfo | null>(null);
  const [showPicker, setShowPicker] = useState(added.length === 0);
  // The product whose form was open: back on the list, its tile has the focus.
  const [lastPicked, setLastPicked] = useState<string | null>(null);
  // The list, a form or the Add button replaced the control that had the
  // focus: it moves to the first thing to use in what is shown now.
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = useRef<unknown>(null);
  useEffect(() => {
    const view = picking ?? showPicker;
    if (shown.current === null) {
      shown.current = view;
      return;
    }
    shown.current = view;
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      (
        box.current?.querySelector<HTMLElement>('[data-autofocus]') ??
        box.current?.querySelector<HTMLElement>('input, button')
      )?.focus();
    });
  }, [picking, showPicker]);
  const adapterName = (id: string) => adapters.data?.find((a) => a.id === id)?.name ?? id;
  const setAdded = (next: (list: Instance[]) => Instance[]) =>
    client.setQueryData<Instance[]>(['instances'], (list) => next(list ?? []));
  // An added connection can be taken back here; the next row, or the way to
  // add one, takes the focus.
  const remove = useMutation({
    mutationFn: (i: Instance) => api(`/api/instances/${encodeURIComponent(i.id)}`, { method: 'DELETE' }),
    onSuccess: (_, i) => {
      const at = added.findIndex((x) => x.id === i.id);
      const next = added[at + 1] ?? added[at - 1];
      setAdded((rows) => rows.filter((x) => x.id !== i.id));
      if (added.length === 1) setShowPicker(true);
      requestAnimationFrame(() => {
        const target = next
          ? list.current?.querySelector<HTMLElement>(`[data-remove="${CSS.escape(next.id)}"]`)
          : null;
        (target ?? box.current?.querySelector<HTMLElement>('[data-tile][tabindex="0"], button'))?.focus();
      });
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">{t('ui.setup.servicesIntro')}</p>
      {added.length > 0 ? (
        <ul ref={list} className="flex flex-col gap-1.5" aria-label={t('ui.setup.added')}>
          <AnimatePresence initial={false}>
            {added.map((i) => (
              <motion.li
                key={i.id}
                layout
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, height: 0 }}
                transition={spring}
                className="flex min-h-11 items-center gap-2 rounded-lg bg-surface-2 py-1 pr-1 pl-3 text-sm"
              >
                <ServiceLogo adapter={i.adapter} name={adapterName(i.adapter)} size={18} />
                <span className="min-w-0 truncate font-medium">{i.name}</span>
                {/* The product only where the name does not say it already. */}
                {i.name !== adapterName(i.adapter) ? (
                  <span className="truncate text-muted">{adapterName(i.adapter)}</span>
                ) : null}
                <span className="flex-1" />
                <button
                  type="button"
                  data-remove={i.id}
                  aria-label={t('ui.setup.remove', { name: i.name })}
                  title={t('ui.setup.remove', { name: i.name })}
                  aria-busy={(remove.isPending && remove.variables?.id === i.id) || undefined}
                  onClick={() => !remove.isPending && remove.mutate(i)}
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none aria-busy:opacity-60 pointer-coarse:size-11"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      ) : null}
      {remove.isError ? <InlineError {...loadError(t, 'ui.setup.err.remove', remove.error)} /> : null}
      <div ref={box}>
        <ViewTransition view={picking ? 'form' : showPicker ? 'picker' : 'more'}>
          {picking ? (
            <>
              <h3 className="mb-3 font-semibold">{t('ui.instance.addTitle', { product: picking.name })}</h3>
              <InstanceForm
                key={picking.id}
                variant="inline"
                adapter={picking}
                takenNames={added.map((i) => i.name)}
                onSaved={(i) => {
                  setAdded((rows) => [...rows.filter((x) => x.id !== i.id), i]);
                  setPicking(null);
                  setShowPicker(false);
                  setLastPicked(null);
                }}
                onCancel={() => setPicking(null)}
              />
            </>
          ) : showPicker ? (
            <ProductPicker
              instances={added}
              focusId={lastPicked}
              onPick={(a) => {
                setLastPicked(a.id);
                setPicking(a);
              }}
            />
          ) : (
            <Button onClick={() => setShowPicker(true)}>
              <PlusIcon />
              {t('ui.setup.addService')}
            </Button>
          )}
        </ViewTransition>
      </div>
      {!picking ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
          {added.length === 0 ? (
            <span className="text-xs text-muted">{t('ui.setup.noneYet')}</span>
          ) : (
            <span className="hidden sm:block" />
          )}
          <Button
            variant={added.length > 0 ? 'primary' : 'secondary'}
            onClick={onDone}
            className="w-full sm:w-auto"
          >
            {added.length > 0 ? t('ui.setup.finish') : t('ui.setup.skip')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

type UrlStep = 'services' | 'done';

export function SetupWizard({ onDone, signedIn }: { onDone: () => void; signedIn?: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const router = useRouter();
  // The step lives in the address, so the browser's Back moves between steps.
  const setup = useRouterState({
    select: (s) => String((s.location.search as Record<string, unknown>).setup ?? ''),
  });
  const urlStep: UrlStep | undefined = setup === 'done' || setup === 'services' ? setup : undefined;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Picked up again after a reload: the account exists already.
  const [hasAccount, setHasAccount] = useState(!!signedIn);
  const step: Step = !hasAccount ? 'account' : urlStep === 'done' ? 'done' : 'services';
  const go = (next: UrlStep, how: 'push' | 'replace') => router.history[how](`${pathname}?setup=${next}`);
  // What is connected so far comes from the server, so a reload or Back keeps it.
  const instances = useInstances(hasAccount);
  const added = instances.data ?? [];
  const finish = async () => {
    await client.invalidateQueries({ queryKey: ['setup'] });
    // The overview takes the focus at its title, as after signing in.
    focusTitleOnArrival();
    void router.navigate({ to: '/', replace: true });
    onDone();
  };
  return (
    // One width on every step, so the frame never jumps between them.
    <AuthShell title={t('ui.setup.title')} wider>
      <Steps step={step} />
      <ViewTransition view={step} from="side">
        {step === 'account' ? (
          <AccountStep
            onDone={() => {
              // The account cannot be made twice: this step is no place to go back to.
              setHasAccount(true);
              go('services', 'replace');
            }}
          />
        ) : null}
        {step === 'services' ? <ServicesStep added={added} onDone={() => go('done', 'push')} /> : null}
        {step === 'done' ? (
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            {/* A check once something is connected; nothing added is no success to mark. */}
            {added.length > 0 ? (
              <motion.span
                initial={{ scale: 0.6 }}
                animate={{ scale: 1 }}
                transition={{ type: 'spring', stiffness: 300, damping: 16 }}
                className="grid size-14 place-items-center rounded-full bg-ok-bg text-ok"
                aria-hidden
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                >
                  <path d="m5 12 5 5 9-10" />
                </svg>
              </motion.span>
            ) : (
              <span
                className="grid size-14 place-items-center rounded-full bg-surface-2 text-muted"
                aria-hidden
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0V7ZM12 17v4" />
                </svg>
              </span>
            )}
            {/* The step's name says it is ready; this says what happens now. */}
            <p className="max-w-sm text-sm text-balance text-muted">
              {added.length > 0
                ? t('ui.setup.doneBody', { count: added.length })
                : t('ui.setup.doneBodyEmpty')}
            </p>
            {/* The same order on every screen: back on the left (below on a phone), on to Home. */}
            <div className="flex w-full flex-col-reverse gap-2 sm:w-auto sm:flex-row sm:justify-center">
              {/* The account exists by now, so Back goes to the connections, not to the account. */}
              <Button variant="ghost" onClick={() => router.history.back()}>
                <span aria-hidden>←</span>
                {t('ui.setup.backToServices')}
              </Button>
              <Button variant="primary" onClick={() => void finish()}>
                {t('ui.setup.open')}
              </Button>
            </div>
          </div>
        ) : null}
      </ViewTransition>
    </AuthShell>
  );
}
