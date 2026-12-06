import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useRouter, useRouterState } from '@tanstack/react-router';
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

/**
 * An open dialog as a step in the history, like the phone's menu sheet: the
 * system Back closes it instead of leaving the page. Closing it any other way
 * takes the step back out. A reload keeps the step but not the dialog.
 */
export function useHistoryStep(open: boolean, onClose: () => void, key: string | undefined) {
  const router = useRouter();
  const marked = useRouterState({
    select: (s) => !!key && (s.location.state as unknown as Record<string, unknown>)[key] === true,
  });
  const pushed = useRef(false);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!key) return;
    const { href, state } = router.history.location;
    const on = (state as unknown as Record<string, unknown>)[key] === true;
    if (open && !on) {
      router.history.push(href, { ...state, [key]: true });
      pushed.current = true;
    } else if (!open && on) {
      if (pushed.current) router.history.back();
      else router.history.replace(href, { ...state, [key]: undefined });
      pushed.current = false;
    }
    // Only a change of `open` adds or removes the step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);
  // Back took the step away while the dialog is open: it closes. Only once the step was seen in
  // the location: right after the push the router has not caught up yet.
  const seen = useRef(false);
  useEffect(() => {
    if (!key || !open) {
      seen.current = false;
      return;
    }
    if (marked) seen.current = true;
    else if (seen.current && pushed.current) {
      seen.current = false;
      pushed.current = false;
      close.current();
    }
  }, [marked, open, key]);
}

/**
 * Where a dialog starts (docs/DESIGN.md, "Focus in dialogs"): the control the
 * body marks with `data-autofocus`, else its first field, else its title. Never
 * the close button, and never Cancel unless the body marks it.
 */
const FIELDS =
  'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [role=radio]:not([aria-disabled=true]), [role=switch]:not([disabled]), [role=tab], [role=combobox], [data-field]';

/** A text field nobody has filled in yet. */
const isEmptyField = (el: HTMLElement) =>
  (el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement &&
      ['text', 'url', 'email', 'password', 'number', 'search', 'tel'].includes(el.type))) &&
  !el.readOnly &&
  el.value === '';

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
  historyKey,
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
  /**
   * Makes the open dialog a step in the history under this key, so the
   * system Back on a phone closes it (a dialog a page opens from its own list).
   */
  historyKey?: string;
}) {
  const { t } = useTranslation();
  const returnFocus = useReturnFocus(open, returnFocusTo, focusOnClose);
  useHistoryStep(open, () => onOpenChange(false), historyKey);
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
  const titleRef = useRef<HTMLHeadingElement>(null);
  // Start on the control the body marks (`data-autofocus`), else in the first
  // field; a dialog without fields is read first and starts on its title.
  const startFocus = (e?: Event, emptyFirst = false) => {
    const scope = body.current;
    const fields = [...(scope?.querySelectorAll<HTMLElement>(FIELDS) ?? [])].filter(
      (el) => el.getClientRects().length > 0,
    );
    let target =
      scope?.querySelector<HTMLElement>('[data-autofocus]:not([disabled])') ??
      // A new step starts where there is something to fill in.
      (emptyFirst ? fields.find(isEmptyField) : undefined) ??
      fields[0] ??
      null;
    // A choice starts on its picked option, not on the first one.
    if (target instanceof HTMLInputElement && target.type === 'radio' && !target.checked) {
      target =
        scope?.querySelector<HTMLInputElement>(
          `input[type=radio][name="${CSS.escape(target.name)}"]:checked`,
        ) ?? target;
    }
    // A tab row starts on its chosen view.
    if (target?.getAttribute('role') === 'tab')
      target = scope?.querySelector<HTMLElement>('[role=tab][aria-selected=true]') ?? target;
    e?.preventDefault();
    (target ?? titleRef.current)?.focus();
  };
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    // The new step starts like a new dialog, in its first empty field (or, back on a list,
    // on the item picked before), unless the person already moved on inside it. The
    // dialog box itself holds the focus only because the control that had it is gone.
    if (open)
      requestAnimationFrame(() => {
        const a = document.activeElement;
        const content = titleRef.current?.closest('[role=dialog]');
        if (a && a !== titleRef.current && a !== content && content?.contains(a)) return;
        startFocus(undefined, true);
      });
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
                    <RadixDialog.Title
                      ref={titleRef}
                      tabIndex={-1}
                      className="text-lg font-semibold outline-none"
                    >
                      {title}
                    </RadixDialog.Title>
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
  irreversible,
  error,
  returnFocusTo,
  focusOnClose,
  cancelLabel,
  startOnCancel,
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
  /** Deletes or removes something: a red confirm button, and the dialog starts on Cancel. */
  danger?: boolean;
  /**
   * Writes something that cannot be undone without being a deletion (a new
   * link that ends the old one): the confirm stays primary, the dialog starts on Cancel.
   */
  irreversible?: boolean;
  /** A failed confirm shows here, in the dialog, not behind it. */
  error?: { message: string; next?: string } | null;
  /** Takes the focus when what opened the dialog is gone, e.g. the row that was deleted. */
  returnFocusTo?: () => HTMLElement | null | undefined;
  /** Takes the focus over the opener when it names an element, e.g. what the confirm just showed. */
  focusOnClose?: () => HTMLElement | null | undefined;
  /**
   * Starts on Cancel like a destructive confirm, without the red button: for
   * a confirm that writes to an app or switches on automatic writes.
   */
  startOnCancel?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      returnFocusTo={returnFocusTo}
      focusOnClose={focusOnClose}
    >
      {/* The confirm button retries; it stays focusable while busy, so a failure keeps the focus on it. */}
      {error ? (
        <div className="mb-4">
          <InlineError message={error.message} next={error.next} />
        </div>
      ) : null}
      <DialogFooter className="sm:justify-end">
        {/* A plain confirmation starts on its action; a destructive or irreversible one
            on Cancel, so Enter never deletes or replaces something by accident. */}
        <Button
          variant="ghost"
          onClick={() => onOpenChange(false)}
          data-autofocus={danger || irreversible || startOnCancel ? true : undefined}
        >
          {cancelLabel ?? t('ui.common.cancel')}
        </Button>
        <Button
          variant={danger ? 'danger' : 'primary'}
          busy={busy}
          onClick={onConfirm}
          data-autofocus={danger || irreversible || startOnCancel ? undefined : true}
        >
          {confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
