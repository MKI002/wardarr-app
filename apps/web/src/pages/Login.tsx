import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { focusTitleOnArrival } from '../components/nav/HubTabs';
import { showInvalid } from '../components/SaveBar';
import { Button, Card, Guardian, InlineError, StableLabel, TextField, spring } from '../components/ui';
import { ApiError, api, setCsrfToken, type Me } from '../lib/api';
import { errorText } from '../lib/errors';

export function AuthShell({
  title,
  subtitle,
  children,
  wider,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  /**
   * Room for a grid of four tiles, such as the product picker. The setup uses
   * it on every step, so its card keeps one width, and sits higher, so the
   * picker fits a laptop screen.
   */
  wider?: boolean;
}) {
  return (
    // 16 px from the screen's edges on a phone; the card never gets wider than a
    // form needs. Its top stays put, so an error line grows it downward.
    <main
      className={`flex min-h-dvh items-start justify-center px-4 pb-8 ${wider ? 'pt-[5dvh] sm:pt-[5dvh]' : 'pt-[8dvh] sm:pt-[12dvh]'}`}
    >
      <motion.div
        className={`w-full ${wider ? 'max-w-3xl' : 'max-w-md'}`}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={spring}
      >
        <div className={`flex flex-col items-center text-center ${wider ? 'mb-4 gap-2' : 'mb-6 gap-3'}`}>
          <Guardian size={wider ? 48 : 64} />
          <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
          {subtitle ? <p className="text-sm text-balance text-muted">{subtitle}</p> : null}
        </div>
        <Card>{children}</Card>
      </motion.div>
    </main>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [tried, setTried] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const login = useMutation({
    mutationFn: () => api<Me>('/api/auth/login', { method: 'POST', body: { username, password } }),
    onSuccess: (me) => {
      setCsrfToken(me.csrfToken);
      // The page that opens takes the focus at its title.
      focusTitleOnArrival();
      client.setQueryData(['me'], me);
    },
    onError: (err) => {
      // A wrong password is typed again: the field empties and takes the focus.
      if (isWrong(err)) {
        setPassword('');
        requestAnimationFrame(() => showInvalid(form.current));
      }
    },
  });
  const wrong = isWrong(login.error);
  const errors = {
    username: !username.trim() ? t('ui.login.err.usernameMissing') : undefined,
    password: !password ? t('ui.login.err.passwordMissing') : undefined,
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    login.reset();
    if (errors.username || errors.password) requestAnimationFrame(() => showInvalid(form.current));
    else login.mutate();
  };
  // A wrong login is said once, at the password, which is the field to type again.
  const other = login.error && !wrong ? errorText(t, login.error) : null;
  return (
    // Which Wardarr this is, for someone with more than one: its address.
    <AuthShell
      title={t('ui.login.title')}
      subtitle={window.location.host ? t('ui.login.onHost', { host: window.location.host }) : undefined}
    >
      <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4">
        <TextField
          label={t('ui.login.username')}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={tried ? errors.username : undefined}
          required
          autoFocus
        />
        <TextField
          label={t('ui.login.password')}
          type="password"
          reveal={{ show: t('ui.login.showPassword'), hide: t('ui.login.hidePassword') }}
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (wrong) login.reset();
          }}
          error={wrong ? t('ui.errors.invalidCredentials') : tried ? errors.password : undefined}
          required
        />
        {other ? <InlineError message={other.message} next={other.next} /> : null}
        <Button type="submit" variant="primary" busy={login.isPending}>
          <StableLabel
            shown={login.isPending ? t('ui.login.submitting') : t('ui.login.submit')}
            labels={[t('ui.login.submit'), t('ui.login.submitting')]}
          />
        </Button>
      </form>
    </AuthShell>
  );
}

/** A local path to go on to after signing in; anything else goes home. */
function safeTarget(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  // The sign-in and setup addresses never lead back to themselves.
  return /^\/(login|setup)(?=$|[/?#])/i.test(value) ? '/' : value;
}

/**
 * `/login` and `/setup` once they have done their job: signed in (and set up),
 * they lead on to `?redirect=` or Home, replacing their own history entry.
 */
export function AuthDone() {
  const navigate = useNavigate();
  const { redirect } = useSearch({ strict: false }) as { redirect?: unknown };
  useLayoutEffect(() => {
    const url = new URL(safeTarget(redirect), 'http://wardarr.invalid');
    void navigate({
      to: url.pathname as '/',
      search: Object.fromEntries(url.searchParams) as never,
      hash: url.hash.slice(1) || undefined,
      replace: true,
    });
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function isWrong(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'invalidCredentials' && err.status === 401;
}
