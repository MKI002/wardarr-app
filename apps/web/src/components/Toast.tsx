// Short confirmations after an action ("Request approved", "Muted for 7 days"),
// with an optional Undo. One at a time, bottom centre, above the phone's
// bottom bar; read out politely by screen readers. Errors that need a decision
// stay on the page instead.
import { AnimatePresence, motion } from 'motion/react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { spring } from './ui';

export interface ToastInput {
  text: string;
  tone?: 'neutral' | 'critical';
  /** Shows an Undo button; the toast closes after it runs. */
  undo?: () => void;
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

/** `toast({ text, undo? })` from any page inside the app shell; `toast(null)` clears the one shown. */
export const useToast = () => useContext(ToastContext);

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
  // A button of the toast had the focus and goes with it: the focus lands where the toast says.
  const land = (input: Shown) =>
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      const target = input.focusAfter?.() ?? document.getElementById('main');
      if (!target) return;
      if (!target.matches('a[href], button, input, select, textarea, [tabindex]'))
        target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: target.id === 'main' });
    });
  const show = useCallback(
    (input: ToastInput | null) =>
      setShown(input ? { ...input, id: ++next.current, path: here.current } : null),
    [],
  );

  useEffect(() => {
    if (!shown) return;
    // Long enough to read and reach Undo; paused while hovered or focused.
    // A failure stays long enough to read it twice.
    timer.current = setTimeout(close, shown.tone === 'critical' ? 10000 : shown.undo ? 7000 : 4000);
    return () => clearTimeout(timer.current);
  }, [shown, close]);

  const hold = () => clearTimeout(timer.current);
  const resume = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, 2500);
  };

  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* While a save bar is open the toast rises above it instead of covering it. */}
      <div
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4 lg:bottom-6 [body:has([data-save-bar])_&]:bottom-[calc(11rem+env(safe-area-inset-bottom))] [body:has([data-save-bar])_&]:lg:bottom-28 ${inset}`}
      >
        <AnimatePresence>
          {shown ? (
            <motion.div
              key={shown.id}
              initial={calm ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={spring}
              onPointerEnter={hold}
              onPointerLeave={resume}
              onFocus={hold}
              onBlur={resume}
              className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-xl border px-4 py-2.5 text-sm shadow-lg ${shown.tone === 'critical' ? 'border-critical/40 bg-critical-bg text-critical' : 'border-border bg-surface text-text'}`}
            >
              <span className="min-w-0">{shown.text}</span>
              {shown.undo ? (
                <button
                  type="button"
                  onClick={() => {
                    shown.undo?.();
                    close();
                    land(shown);
                  }}
                  className="-my-1 min-h-9 shrink-0 rounded-lg px-2.5 font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                >
                  {t('ui.common.undo')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  close();
                  land(shown);
                }}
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
