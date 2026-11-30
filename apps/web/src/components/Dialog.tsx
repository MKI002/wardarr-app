import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { useHoldToasts } from './Toast';
import { Button, InlineError } from './ui';

/** How many dialogs this one sits on: a confirmation opened from a dialog is a second layer. */
const Depth = createContext(0);

/**
 * Focus goes back to whatever opened a dialog, drawer or sheet when it
 * closes. Radix does this for its own triggers; our dialogs open from state,
 * so remember the element that had focus when `open` turned true.
 */
export function useReturnFocus(
  open: boolean,
  fallback?: () => HTMLElement | null | undefined,
  /** Wins over the opener when it names an element: e.g. the row a dialog just added. */
  prefer?: () => HTMLElement | null | undefined,
) {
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
    // Opened from inside another dialog that has closed since, or from a row
    // that is on its way out of a list (still on screen while it fades): the
    // caller names what takes the focus instead.
    const kept = opener.current;
    const gone = !kept?.isConnected || !!kept.closest('[data-exiting]');
    const preferred = prefer?.();
    const el = preferred?.isConnected ? preferred : gone ? (fallback?.() ?? null) : kept;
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
  wider,
  returnFocusTo,
  step,
  confirmClose,
  focusOnClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
  /** Room for a grid of four tiles, such as the product picker. */
  wider?: boolean;
  /** Takes the focus on close when the element that opened the dialog is gone. */
  returnFocusTo?: () => HTMLElement | null | undefined;
  /**
   * The step a dialog with several steps shows (a list, then a form). When it
   * changes, the focus starts again in the new step, as on opening.
   */
  step?: string;
  /**
   * For a form: whether something was typed. Closing it then by Escape, a
   * click outside or the close button first asks whether to discard that.
   * Its own Cancel button closes it without asking.
   */
  confirmClose?: () => boolean;
  /** Takes the focus on close even though the opener is still there, e.g. the row just added. */
  focusOnClose?: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  const returnFocus = useReturnFocus(open, returnFocusTo, focusOnClose);
  const [asking, setAsking] = useState(false);
  if (!open && asking) setAsking(false);
  const requestChange = (next: boolean) => {
    if (!next && confirmClose?.()) setAsking(true);
    else onOpenChange(next);
  };
  const calm = useCalm();
  const body = useRef<HTMLDivElement>(null);
  const depth = useContext(Depth);
  useHoldToasts(open);
  // Start on the control the body marks (`data-autofocus`), else in the first
  // field, or on the first button of the body, never on the close button.
  const startFocus = (e?: Event) => {
    // A choice starts on its picked option, not on the first one.
    let target =
      body.current?.querySelector<HTMLElement>('[data-autofocus]:not([disabled])') ??
      body.current?.querySelector<HTMLElement>(
        'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled])',
      ) ??
      body.current?.querySelector<HTMLElement>('button:not([disabled]), a[href]');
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
      e?.preventDefault();
      target.focus();
    }
  };
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    if (open) requestAnimationFrame(() => startFocus());
    // Only a change of step moves the focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  return (
    <RadixDialog.Root open={open} onOpenChange={requestChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay asChild forceMount>
              <motion.div
                // A dialog opened from a dialog gets its own dim, above the first one.
                className={`fixed inset-0 bg-black/55 backdrop-blur-[2px] ${depth ? 'z-[60]' : 'z-40'}`}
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
              // A click on a toast is never a click outside: it does not close the dialog.
              onInteractOutside={(e) => {
                if ((e.target as Element | null)?.closest?.('[data-toast]')) e.preventDefault();
              }}
            >
              <motion.div
                // On a phone it is a sheet from the bottom that never grows past the
                // screen: the title stays put, the body scrolls, and a DialogFooter
                // stays in view at the bottom of it. On a wide screen its top
                // stays put too, so an error line or a result grows it downward.
                className={`fixed inset-x-0 bottom-0 mx-auto flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-surface pt-5 shadow-xl sm:top-[9dvh] sm:bottom-auto sm:max-h-[82dvh] sm:rounded-2xl ${depth ? 'z-[70]' : 'z-50'} ${wider ? 'sm:max-w-3xl' : wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'}`}
                initial={calm ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={
                  calm
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, y: 8, transition: { duration: 0.1, ease: 'easeIn' } }
                }
                transition={{ type: 'tween', duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
              >
                <div className="mb-4 flex shrink-0 items-start justify-between gap-4 px-5">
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
                <div
                  ref={body}
                  className="min-h-0 flex-initial overflow-y-auto overscroll-contain px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5"
                >
                  <Depth.Provider value={depth + 1}>
                    {children}
                    {confirmClose ? (
                      <ConfirmDialog
                        open={asking}
                        onOpenChange={setAsking}
                        title={t('ui.common.discardTitle')}
                        body={t('ui.common.discardBody')}
                        cancelLabel={t('ui.common.keepEditing')}
                        confirmLabel={t('ui.common.discard')}
                        danger
                        onConfirm={() => {
                          setAsking(false);
                          onOpenChange(false);
                        }}
                      />
                    ) : null}
                  </Depth.Provider>
                </div>
              </motion.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}

/**
 * The buttons at the end of every dialog: forms and confirmations alike, with
 * the same rule above them. In a long form on a phone they stay at the bottom
 * of the sheet while the fields scroll under them. It reaches into the body's
 * bottom padding, which a sticky offset counts from, and its own padding keeps
 * the buttons' focus rings clear of the edges. On a phone the buttons stack
 * at full width with the primary on top: children come in reading order, the
 * primary last.
 */
export function DialogFooter({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`sticky -bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-10 -mx-5 -mb-[calc(1.25rem+env(safe-area-inset-bottom))] flex flex-col-reverse gap-2 border-t border-border bg-surface px-5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:-bottom-5 sm:-mb-5 sm:flex-row sm:flex-wrap sm:items-center sm:pb-5 ${className}`}
    >
      {children}
    </div>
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
  returnFocusTo,
  cancelLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  confirmLabel: string;
  /** "Cancel" unless the choice reads better as e.g. "Keep editing". */
  cancelLabel?: string;
  onConfirm: () => void;
  busy?: boolean;
  danger?: boolean;
  /** A failed confirm shows here, in the dialog, not behind it. */
  error?: { message: string; next?: string } | null;
  /** Takes the focus when what opened the dialog is gone, e.g. the row that was deleted. */
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      returnFocusTo={returnFocusTo}
    >
      {/* The confirm button retries; it stays focusable while busy, so a failure keeps the focus on it. */}
      {error ? (
        <div className="mb-4">
          <InlineError message={error.message} next={error.next} />
        </div>
      ) : null}
      <DialogFooter className="sm:justify-end">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          {cancelLabel ?? t('ui.common.cancel')}
        </Button>
        {/* A plain confirmation starts on its action; a destructive one on Cancel, so Enter never deletes by accident. */}
        <Button
          variant={danger ? 'danger' : 'primary'}
          busy={busy}
          onClick={onConfirm}
          data-autofocus={danger ? undefined : true}
        >
          {confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
