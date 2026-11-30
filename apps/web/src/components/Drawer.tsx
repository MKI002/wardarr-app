// Details of one item without leaving the page: a panel from the right on
// wide screens, a sheet from the bottom on phones. Escape or the close button
// closes it, and focus returns to what opened it (Radix).
import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { useReturnFocus } from './Dialog';

function useWide() {
  const query = '(min-width: 768px)';
  const [wide, setWide] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const on = () => setWide(media.matches);
    media.addEventListener('change', on);
    return () => media.removeEventListener('change', on);
  }, []);
  return wide;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  actions,
  modal = true,
  keepOpenOn,
  onTabOut,
  focusTitle = true,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** One quiet line under the title. */
  description?: ReactNode;
  /** Buttons beside the close button. */
  actions?: ReactNode;
  /**
   * False keeps the page usable beside the panel on wide screens (no dimming),
   * for example to pick another node on a map. A click outside still closes
   * it, except on what `keepOpenOn` matches (the things that change it).
   */
  modal?: boolean;
  /** Beside the page: a selector for outside elements that do not close the panel. */
  keepOpenOn?: string;
  /**
   * Beside the page (not modal), Tab past the panel's last control (or
   * Shift+Tab before its first) leaves it here instead of looping inside.
   */
  onTabOut?: () => void;
  /**
   * A panel is read first: it starts on its title, never on Close. False
   * leaves the start to Radix (the first control), for a panel that is a form.
   */
  focusTitle?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const calm = useCalm();
  const returnFocus = useReturnFocus(open);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const away = wide ? { x: '100%' } : { y: '100%' };
  // A phone always gets the dimmed sheet: there is no page beside it.
  const blocking = modal || !wide;
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange} modal={blocking}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            {blocking ? (
              <RadixDialog.Overlay asChild forceMount>
                <motion.div
                  className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]"
                  initial={calm ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, transition: { duration: calm ? 0 : 0.12 } }}
                  transition={{ duration: 0.15 }}
                />
              </RadixDialog.Overlay>
            ) : null}
            <RadixDialog.Content
              asChild
              forceMount
              onCloseAutoFocus={returnFocus}
              onOpenAutoFocus={
                focusTitle
                  ? (e) => {
                      e.preventDefault();
                      titleRef.current?.focus();
                    }
                  : undefined
              }
              // A click on a toast never closes it either.
              onInteractOutside={(e) => {
                const target = e.target as Element | null;
                if (target?.closest?.('[data-toast]')) e.preventDefault();
                else if (!blocking && keepOpenOn && target?.closest?.(keepOpenOn)) e.preventDefault();
              }}
            >
              <motion.div
                onKeyDownCapture={
                  blocking || !onTabOut
                    ? undefined
                    : (e) => {
                        if (e.key !== 'Tab') return;
                        const all = [
                          ...e.currentTarget.querySelectorAll<HTMLElement>(
                            'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
                          ),
                        ].filter((el) => el.offsetParent !== null);
                        const edge = e.shiftKey ? all[0] : all.at(-1);
                        if (document.activeElement !== edge) return;
                        // Stops the panel's own loop as well.
                        e.preventDefault();
                        e.stopPropagation();
                        onTabOut();
                      }
                }
                className="fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-2xl border border-border bg-surface shadow-2xl md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[30rem] md:rounded-none md:rounded-l-2xl"
                initial={calm ? false : away}
                animate={{ x: 0, y: 0 }}
                exit={
                  calm
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { ...away, transition: { type: 'tween', duration: 0.14, ease: 'easeIn' } }
                }
                transition={
                  calm ? { duration: 0 } : { type: 'tween', duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }
                }
              >
                {/* On a phone the actions move to their own row under the title,
                    so the description keeps the width and does not wrap. */}
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border px-5 pt-4 pb-3">
                  <div className="min-w-0 flex-1">
                    <RadixDialog.Title
                      ref={titleRef}
                      data-drawer-title
                      tabIndex={-1}
                      className="truncate text-lg font-semibold outline-none"
                    >
                      {title}
                    </RadixDialog.Title>
                    {description ? (
                      <RadixDialog.Description className="mt-0.5 text-sm text-muted">
                        {description}
                      </RadixDialog.Description>
                    ) : (
                      <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
                    )}
                  </div>
                  {actions ? (
                    <div className="order-3 flex w-full items-center gap-1 sm:order-2 sm:w-auto sm:shrink-0">
                      {actions}
                    </div>
                  ) : null}
                  <div className="order-2 flex shrink-0 items-center sm:order-3">
                    <RadixDialog.Close
                      className="flex size-9 items-center justify-center rounded-lg text-muted pointer-coarse:size-11 hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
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
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                  {children}
                </div>
              </motion.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}
