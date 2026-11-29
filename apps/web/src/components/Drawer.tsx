// Details of one item without leaving the page: a panel from the right on
// wide screens, a sheet from the bottom on phones. Escape or the close button
// closes it, and focus returns to what opened it (Radix).
import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCalm } from './charts';
import { useReturnFocus } from './Dialog';

function useWide() {
  const query = '(min-width: 1024px)';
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
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** One quiet line under the title. */
  description?: ReactNode;
  /** Buttons beside the close button. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const calm = useCalm();
  const returnFocus = useReturnFocus(open);
  const away = wide ? { x: '100%' } : { y: '100%' };
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]"
                initial={calm ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: calm ? 0 : 0.12 } }}
                transition={{ duration: 0.15 }}
              />
            </RadixDialog.Overlay>
            <RadixDialog.Content asChild forceMount onCloseAutoFocus={returnFocus}>
              <motion.div
                className="fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-2xl border border-border bg-surface shadow-2xl lg:inset-y-0 lg:right-0 lg:left-auto lg:max-h-none lg:w-[30rem] lg:rounded-none lg:rounded-l-2xl"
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
                <div className="flex items-start justify-between gap-4 border-b border-border px-5 pt-4 pb-3">
                  <div className="min-w-0">
                    <RadixDialog.Title className="truncate text-lg font-semibold">{title}</RadixDialog.Title>
                    {description ? (
                      <RadixDialog.Description className="mt-0.5 text-sm text-muted">
                        {description}
                      </RadixDialog.Description>
                    ) : (
                      <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {actions}
                    <RadixDialog.Close
                      className="flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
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
