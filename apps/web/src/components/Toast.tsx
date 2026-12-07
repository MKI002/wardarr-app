// Short confirmations after an action ("Request approved", "Muted for 7 days"),
// with an optional Undo. One at a time, bottom right (centred on a phone,
// above its bottom bar), with a mark for done, started or failed; read out
// politely by screen readers. Errors that need a decision stay on the page
// instead. While a dialog is open a toast waits: it never
// lies over the dialog, and a click on it can never close the dialog.
import { AnimatePresence, motion } from 'motion/react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { ErrorMark, spring } from './ui';

/** The small mark that tells a done action from a started one and from a failure. */
function ToastMark({ tone }: { tone: ToastInput['tone'] }) {
  if (tone === 'critical') return <ErrorMark />;
  return (
    <svg
      viewBox="0 0 24 24"
      className={`size-4 shrink-0 ${tone === 'info' ? 'text-muted' : 'text-ok'}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {tone === 'info' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5.5M12 7.5h.01" />
        </>
      ) : (
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      )}
    </svg>
  );
}

export interface ToastInput {
  text: string;
  /**
   * `neutral` confirms something that is done (a check), `info` says that
   * work has started or gives a hint (an i), `critical` that it failed.
   */
  tone?: 'neutral' | 'info' | 'critical';
  /** Shows an Undo button; the toast closes after it runs. */
  undo?: () => void;
  /**
   * Moves the focus to Undo when the toast appears, so a keyboard can reach it before it goes
   * (it waits while it has the focus). Meant for actions the person just took with the keys.
   */
  focusUndo?: boolean;
  /**
   * Where the focus goes once the toast's Undo or Close took it with them: the
   * control the toast is about, or its section's heading. Left out, the page
   * itself takes it, never the window's top.
   */
  focusAfter?: () => HTMLElement | null | undefined;
}

interface Shown extends ToastInput {
  id: number;
  /** The page it was shown on; another page does not show it. */
  path: string;
}

const ToastContext = createContext<(t: ToastInput | null) => void>(() => {});
const HoldContext = createContext<(on: boolean) => void>(() => {});

/** `toast({ text, undo? })` from any page inside the app shell; `toast(null)` clears the one shown. */
export const useToast = () => useContext(ToastContext);

/** A dialog calls this with its `open`: while one is open, toasts wait until it closes. */
export function useHoldToasts(open: boolean) {
  const hold = useContext(HoldContext);
  useEffect(() => {
    if (!open) return;
    hold(true);
    return () => hold(false);
  }, [open, hold]);
}

/** Puts the focus on `target`, or on the page itself; a plain element can take it without a ring. */
function focusOn(target: HTMLElement | null | undefined) {
  const el = target?.isConnected ? target : document.getElementById('main');
  if (!el) return;
  if (!el.matches('a[href], button, input, select, textarea, [tabindex]')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: el.id === 'main' });
}

export function ToastProvider({
  children,
  inset = '',
}: {
  children: ReactNode;
  /** The sidebar's width on wide screens, so a toast is centred under the page, not the window. */
  inset?: string;
}) {
  const { t } = useTranslation();
  const calm = useCalm();
  const [raw, setShown] = useState<Shown | null>(null);
  // A toast is about the page it came from; another page clears it.
  const path = useRouterState({ select: (s) => s.location.pathname });
  const here = useRef(path);
  useEffect(() => {
    here.current = path;
  }, [path]);
  const shown = raw && raw.path === path ? raw : null;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const next = useRef(0);
  const close = useCallback(() => setShown(null), []);
  const box = useRef<HTMLDivElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  // Where the focus goes when the toast leaves with it, kept until the toast is gone.
  const landing = useRef<ToastInput['focusAfter']>(undefined);
  // A button of the toast has the focus and goes with it: the focus moves to
  // where the toast says before the toast leaves, so it never sits on a
  // removed node, and once more after it left in case the page re-rendered.
  const leave = (input: Shown, run?: () => void) => {
    const a = document.activeElement;
    // Every toast shares one box ref, and a toast that just left clears it: ask
    // the element itself whether it sits in a toast.
    const had = !a || a === document.body || !!box.current?.contains(a) || !!a.closest('[data-toast]');
    if (had) {
      landing.current = input.focusAfter ?? (() => null);
      focusOn(input.focusAfter?.());
    }
    run?.();
    close();
  };
  const landed = () => {
    const after = landing.current;
    landing.current = undefined;
    if (!after) return;
    const a = document.activeElement;
    if (a && a !== document.body) return;
    focusOn(after());
  };
  // Dialogs open right now; a toast waits while there is one.
  const [held, setHeld] = useState(0);
  const holdFor = useCallback((on: boolean) => setHeld((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const show = useCallback(
    (input: ToastInput | null) =>
      setShown(input ? { ...input, id: ++next.current, path: here.current } : null),
    [],
  );

  const focusIt = shown?.focusUndo && !held ? shown.id : null;
  useEffect(() => {
    if (focusIt !== null) undoButton.current?.focus({ preventScroll: true });
  }, [focusIt]);

  useEffect(() => {
    if (!shown || held) return;
    // Long enough to read and reach Undo; paused while hovered or focused.
    // A failure stays long enough to read it twice.
    timer.current = setTimeout(close, shown.tone === 'critical' ? 10000 : shown.undo ? 7000 : 4000);
    return () => clearTimeout(timer.current);
  }, [shown, held, close]);

  const hold = () => clearTimeout(timer.current);
  const resume = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, 2500);
  };

  return (
    <ToastContext.Provider value={show}>
      <HoldContext.Provider value={holdFor}>{children}</HoldContext.Provider>
      {/* While a save bar is open the toast rises above it instead of covering it. */}
      <div
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4 lg:bottom-6 lg:justify-end lg:px-8 [body:has([data-save-bar])_&]:bottom-[calc(11rem+env(safe-area-inset-bottom))] [body:has([data-save-bar])_&]:lg:bottom-28 ${inset}`}
      >
        <AnimatePresence onExitComplete={landed}>
          {shown && !held ? (
            <motion.div
              key={shown.id}
              ref={box}
              data-toast
              initial={calm ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={spring}
              onPointerEnter={hold}
              onPointerLeave={resume}
              onFocus={hold}
              onBlur={resume}
              onKeyDown={(e) => {
                if (e.key === 'Escape') leave(shown);
              }}
              className="pointer-events-auto flex max-w-md items-center gap-3 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm text-text shadow-lg"
            >
              <ToastMark tone={shown.tone} />
              <span className="min-w-0">{shown.text}</span>
              {shown.undo ? (
                <button
                  type="button"
                  ref={undoButton}
                  onClick={() => leave(shown, shown.undo)}
                  className="-my-1 min-h-9 shrink-0 rounded-lg px-2.5 font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                >
                  {t('ui.common.undo')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => leave(shown)}
                aria-label={t('ui.common.close')}
                className="-my-1 -mr-1 flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:size-11"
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
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
