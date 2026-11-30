// The one leave guard for unsaved settings: leaving the page, or a view of it
// that holds the fields, asks first. Cancel puts the focus back on the field
// that was changed last, not on the link that was clicked.
import { useBlocker } from '@tanstack/react-router';
import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogFooter } from '../Dialog';
import { Button } from '../ui';

export interface LeaveTarget {
  pathname: string;
  search: Record<string, unknown>;
}

export function LeaveGuard({
  when,
  stays,
  scope,
  body,
}: {
  /** Whether there is something unsaved. */
  when: boolean;
  /** Where the fields stay on screen, so going there needs no question. */
  stays?: (next: LeaveTarget) => boolean;
  /** Where the fields live: Cancel goes back to the one changed last. */
  scope?: RefObject<HTMLElement | null>;
  body?: string;
}) {
  const { t } = useTranslation();
  const last = useRef<HTMLElement | null>(null);
  const kept = useRef(false);
  useEffect(() => {
    const el = scope?.current;
    if (!el) return;
    const onFocus = (e: FocusEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-save-bar]')) last.current = target;
    };
    el.addEventListener('focusin', onFocus);
    return () => el.removeEventListener('focusin', onFocus);
  }, [scope]);
  const blocker = useBlocker({
    shouldBlockFn: ({ next }) =>
      when && !stays?.({ pathname: next.pathname, search: (next.search ?? {}) as Record<string, unknown> }),
    enableBeforeUnload: () => when,
    withResolver: true,
  });
  const open = blocker.status === 'blocked';
  const stay = () => {
    kept.current = true;
    blocker.reset?.();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? undefined : stay())}
      title={t('ui.settings.leaveTitle')}
      description={body ?? t('ui.settings.leaveBody')}
      focusOnClose={() => {
        const el = kept.current && last.current?.isConnected ? last.current : null;
        kept.current = false;
        return el;
      }}
    >
      <DialogFooter className="sm:justify-end">
        <Button variant="ghost" onClick={stay} data-autofocus>
          {t('ui.settings.leaveStay')}
        </Button>
        <Button variant="danger" onClick={() => blocker.proceed?.()}>
          {t('ui.settings.leaveConfirm')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
