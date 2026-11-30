import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { Button, InlineError, spring } from './ui';

/**
 * Remembers the last control the person used inside `scope`. After a save or
 * a discard the bar goes away; `settle()` puts the focus back on that control,
 * so it never falls to the page and the person is where they left off.
 */
export function useSettle(scope: RefObject<HTMLElement | null>) {
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = scope.current;
    if (!el) return;
    const onFocus = (e: FocusEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-save-bar]')) last.current = target;
    };
    el.addEventListener('focusin', onFocus);
    return () => el.removeEventListener('focusin', onFocus);
  }, [scope]);
  return () =>
    requestAnimationFrame(() => {
      let el = last.current?.isConnected ? last.current : scope.current;
      if (!el) return;
      // Inside a folded section nothing can take the focus: its summary does.
      const folded = el.closest('details');
      if (folded && !folded.open) el = folded.querySelector<HTMLElement>('summary') ?? el;
      if (el === scope.current && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: el === scope.current });
    });
}

/** Unfolds the section that holds the first field breaking a rule and puts the focus on it. */
export function showInvalid(scope: HTMLElement | null | undefined) {
  const field = scope?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!field) return;
  const folded = field.closest('details');
  if (folded && !folded.open) folded.open = true;
  requestAnimationFrame(() => {
    field.scrollIntoView({ block: 'center' });
    field.focus({ preventScroll: true });
  });
}

const noSubscribe = () => () => {};
const findDock = () => document.getElementById('page-bottom');

/**
 * The one way settings are saved: a bar that appears with the first change,
 * stays in view above the phone's bottom bar, and holds Discard, Save and a
 * failed save's error.
 */
export function SaveBar({
  open,
  label,
  labelOnPhone,
  saveLabel,
  onSave,
  onDiscard,
  busy,
  blocked,
  scope,
  error,
}: {
  open: boolean;
  label: string;
  /** A shorter word for a phone, where the bar keeps to one line. */
  labelOnPhone?: string;
  saveLabel?: string;
  onSave: () => void;
  /** Left out where there is nothing saved to go back to. */
  onDiscard?: () => void;
  busy?: boolean;
  /** Why saving is not possible yet, e.g. a field breaks a rule. */
  blocked?: string;
  /** Where the fields live: a held-back Save shows the first one that breaks a rule. */
  scope?: RefObject<HTMLElement | null>;
  error?: { message: string; next?: string; onRetry?: () => void };
}) {
  const { t } = useTranslation();
  const calm = useCalm();
  const bar = useRef<HTMLDivElement>(null);
  // The bar docks at the page's bottom (see Layout), never inside a card. The
  // dock is drawn with the page, so it is looked up again once that is on screen.
  const dock = useSyncExternalStore(noSubscribe, findDock, () => null);
  // The bar floats over the page: the field being typed in (one marked red
  // above all), and any field the focus moves to while it shows, scrolls up
  // so the bar never covers it.
  useLayoutEffect(() => {
    if (!open) return;
    const clear = (field: Element | null) => {
      const box = bar.current?.getBoundingClientRect();
      if (!(field instanceof HTMLElement) || !box || field.closest('[data-save-bar]')) return;
      if (scope?.current && !scope.current.contains(field)) return;
      const r = field.getBoundingClientRect();
      if (r.bottom > box.top - 12 && r.top < box.bottom) window.scrollBy({ top: r.bottom - box.top + 24 });
    };
    const id = requestAnimationFrame(() => clear(document.activeElement));
    const onFocus = (e: FocusEvent) => requestAnimationFrame(() => clear(e.target as Element));
    document.addEventListener('focusin', onFocus);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open, blocked, scope]);
  const content = (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          ref={bar}
          data-save-bar
          // A docked strip across the content column: opaque, a rule on top, no box on a box.
          className={`flex flex-col gap-2 border-t border-border bg-surface px-4 py-2.5 shadow-lg sm:py-3 lg:px-8 ${dock ? '' : 'sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 lg:bottom-0'}`}
          initial={calm ? false : { y: 12, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={
            calm
              ? { opacity: 0, transition: { duration: 0 } }
              : { y: 8, opacity: 0, transition: { duration: 0.1 } }
          }
          transition={spring}
          role="region"
          aria-label={label}
        >
          {/* One line, also on a phone: the words take what the buttons leave. */}
          <div className="flex items-center justify-between gap-3">
            <span
              className={`min-w-0 text-sm leading-snug ${blocked ? 'text-critical' : ''}`}
              role={blocked ? 'status' : undefined}
            >
              {blocked ?? (
                <>
                  <span className="whitespace-nowrap sm:hidden">
                    {labelOnPhone ?? t('ui.common.unsavedShort')}
                  </span>
                  <span className="hidden sm:inline">{label}</span>
                </>
              )}
            </span>
            <div className="flex shrink-0 gap-1 sm:gap-2">
              {onDiscard ? (
                <Button variant="ghost" onClick={onDiscard}>
                  {t('ui.common.discard')}
                </Button>
              ) : null}
              <Button
                variant="primary"
                onClick={() => (blocked ? showInvalid(scope?.current) : onSave())}
                busy={busy}
                aria-disabled={blocked ? true : undefined}
                className={blocked ? 'aria-disabled:cursor-not-allowed' : undefined}
              >
                {saveLabel ?? t('ui.common.save')}
              </Button>
            </div>
          </div>
          {error ? <InlineError message={error.message} next={error.next} onRetry={error.onRetry} /> : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
  return dock ? createPortal(content, dock) : content;
}
