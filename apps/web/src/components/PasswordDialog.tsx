// Changing your own password, from the account menu: it belongs to the
// account, not to how Wardarr looks.
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { PASSWORD_MIN } from '../lib/account';
import { ApiError, api } from '../lib/api';
import { loadError } from '../lib/errors';
import { Dialog, DialogFooter } from './Dialog';
import { showInvalid } from './SaveBar';
import { useToast } from './Toast';
import { Button, InlineError, TextField } from './ui';

export function PasswordDialog({
  open,
  onOpenChange,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusTo?: () => HTMLElement | null;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const empty = { currentPassword: '', newPassword: '', repeat: '' };
  const [pw, setPw] = useState(empty);
  const [tried, setTried] = useState(false);
  const [jump, setJump] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (jump) showInvalid(form.current);
  }, [jump]);
  const change = useMutation({
    mutationFn: () =>
      api('/api/auth/me/password', {
        method: 'PUT',
        body: { currentPassword: pw.currentPassword, newPassword: pw.newPassword },
      }),
    onSuccess: () => {
      close(false);
      toast({ text: t('ui.settings.passwordChanged') });
    },
    onError: (err) => {
      if (wrongCurrent(err)) setJump((n) => n + 1);
    },
  });
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setPw(empty);
      setTried(false);
      change.reset();
    }
  };
  const wrong = wrongCurrent(change.error);
  const errors = {
    currentPassword: !pw.currentPassword
      ? t('ui.settings.err.currentMissing')
      : wrong
        ? t('ui.settings.err.currentWrong')
        : undefined,
    newPassword:
      pw.newPassword.length < PASSWORD_MIN
        ? t('ui.errors.passwordTooShort', { count: PASSWORD_MIN })
        : undefined,
    // All three are checked together, so an empty one is never the only plain field.
    repeat: !pw.repeat
      ? t('ui.settings.err.repeatMissing')
      : pw.repeat !== pw.newPassword
        ? t('ui.errors.passwordMismatch')
        : undefined,
  };
  const shown = tried ? errors : { currentPassword: wrong ? errors.currentPassword : undefined };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (errors.newPassword || errors.repeat || !pw.currentPassword) setJump((n) => n + 1);
    else change.mutate();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={t('ui.settings.password')}
      returnFocusTo={returnFocusTo}
      // Something typed, then Escape or a click outside: it asks first.
      confirmClose={() => !!(pw.currentPassword || pw.newPassword || pw.repeat)}
    >
      <form ref={form} noValidate onSubmit={submit} className="flex flex-col gap-4">
        <TextField
          label={t('ui.settings.currentPassword')}
          type="password"
          autoComplete="current-password"
          value={pw.currentPassword}
          onChange={(e) => {
            setPw({ ...pw, currentPassword: e.target.value });
            if (wrong) change.reset();
          }}
          error={shown.currentPassword}
          required
        />
        <TextField
          label={t('ui.settings.newPassword')}
          type="password"
          autoComplete="new-password"
          value={pw.newPassword}
          onChange={(e) => setPw({ ...pw, newPassword: e.target.value })}
          help={t('ui.setup.passwordHelp', { count: PASSWORD_MIN })}
          error={'newPassword' in shown ? shown.newPassword : undefined}
          required
        />
        <TextField
          label={t('ui.setup.passwordConfirm')}
          type="password"
          autoComplete="new-password"
          value={pw.repeat}
          onChange={(e) => setPw({ ...pw, repeat: e.target.value })}
          error={'repeat' in shown ? shown.repeat : undefined}
          required
        />
        {change.isError && !wrong ? (
          <InlineError {...loadError(t, 'ui.settings.err.password', change.error)} />
        ) : null}
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" onClick={() => close(false)}>
            {t('ui.common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={change.isPending}>
            {t('ui.settings.passwordSubmit')}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function wrongCurrent(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'invalidCredentials';
}
