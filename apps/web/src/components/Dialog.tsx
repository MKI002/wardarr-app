import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { Button, InlineError } from './ui';

/**
 * Focus goes back to whatever opened a dialog, drawer or sheet when it
 * closes. Radix does this for its own triggers; our dialogs open from state,
 * so remember the element that had focus when `open` turned true.
 */
export function useReturnFocus(open: boolean) {
  const opener = useRef<HTMLElement | SVGElement | null>(null);
  useEffect(() => {
    // A map node is an SVG element; it takes the focus back as well.
    let a = document.activeElement;
    // Opened from a menu item: the item goes with the menu, its trigger stays.
    const menu = a?.closest('[role=menu]');
    const trigger = menu?.getAttribute('aria-labelledby');
    if (trigger) a = document.getElementById(trigger) ?? a;
    if (open && (a instanceof HTMLElement || a instanceof SVGElement) && a !== document.body)
      opener.current = a;
  }, [open]);
  return (e: Event) => {
    const el = opener.current;
    e.preventDefault();
    if (el && el.isConnected) el.focus({ preventScroll: true });
    else {
      // Opened from a link, or its opener is gone: the page itself takes the
      // focus, so the next Tab starts there instead of at the window's top,
      // unless the page already put it somewhere on purpose.
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (a && a !== document.body) return;
        const main = document.getElementById('main');
        if (main) {
          if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
          main.focus({ preventScroll: true });
        }
      });
    }
    opener.current = null;
  };
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useTranslation();
  const returnFocus = useReturnFocus(open);
  const calm = useCalm();
  const body = useRef<HTMLDivElement>(null);
  // Start in the first field, or on the first button of the body, never on the close button.
  const startFocus = (e: Event) => {
    // A choice starts on its picked option, not on the first one.
    let target =
      body.current?.querySelector<HTMLElement>(
        'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled])',
      ) ?? body.current?.querySelector<HTMLElement>('button:not([disabled]), a[href]');
    if (target instanceof HTMLInputElement && target.type === 'radio' && !target.checked) {
      target =
        body.current?.querySelector<HTMLInputElement>(
          `input[type=radio][name="${CSS.escape(target.name)}"]:checked`,
        ) ?? target;
    }
    // A tab row starts on its chosen view.
    if (target?.getAttribute('role') === 'tab')
      target = body.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]') ?? target;
    if (target) {
      e.preventDefault();
      target.focus();
    }
  };
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]"
                initial={calm ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: calm ? 0 : 0.1 } }}
                transition={{ duration: 0.12 }}
              />
            </RadixDialog.Overlay>
            <RadixDialog.Content
              asChild
              forceMount
              onOpenAutoFocus={startFocus}
              onCloseAutoFocus={returnFocus}
            >
              <motion.div
                className={`fixed inset-x-0 bottom-0 z-50 mx-auto max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl border border-border bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-xl sm:top-1/2 sm:pb-5 sm:bottom-auto sm:-translate-y-1/2 sm:rounded-2xl ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'}`}
                initial={calm ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={
                  calm
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, y: 8, transition: { duration: 0.1, ease: 'easeIn' } }
                }
                transition={{ type: 'tween', duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
              >
                <div className="mb-4 flex items-start justify-between gap-4">
                  <div>
                    <RadixDialog.Title className="text-lg font-semibold">{title}</RadixDialog.Title>
                    {description ? (
                      <RadixDialog.Description className="mt-1 text-sm text-muted">
                        {description}
                      </RadixDialog.Description>
                    ) : (
                      <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
                    )}
                  </div>
                  <RadixDialog.Close
                    className="-mt-1 -mr-1 flex size-10 shrink-0 pointer-coarse:size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                    aria-label={t('ui.common.close')}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden
                    >
                      <path d="M6 6l12 12M18 6 6 18" />
                    </svg>
                  </RadixDialog.Close>
                </div>
                <div ref={body}>{children}</div>
              </motion.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}

/** Confirmation for actions that change something. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
  busy,
  danger,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  danger?: boolean;
  /** A failed confirm shows here, in the dialog, not behind it. */
  error?: { message: string; next?: string } | null;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={body}>
      {/* The confirm button retries; it stays focusable while busy, so a failure keeps the focus on it. */}
      {error ? (
        <div className="mb-4">
          <InlineError message={error.message} next={error.next} />
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          {t('ui.common.cancel')}
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
