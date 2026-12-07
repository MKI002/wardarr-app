// Basic building blocks. Animations stay short (150-300 ms) and follow
// the user's reduced-motion setting through MotionConfig.
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useReducedMotionConfig,
  useTransform,
} from 'motion/react';
import {
  Children,
  createContext,
  forwardRef,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

export const spring = { type: 'spring', stiffness: 420, damping: 32, mass: 0.8 } as const;

/**
 * For a row that may be wider than the screen: fades the edge that has more
 * to scroll to, and keeps the current item (`selector`) in view when `key`
 * changes.
 */
export function useEdgeFade<T extends HTMLElement>(
  key: unknown,
  selector: string,
): [RefObject<T | null>, CSSProperties | undefined] {
  const ref = useRef<T>(null);
  const [edge, setEdge] = useState({ start: false, end: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setEdge({
        start: el.scrollLeft > 1,
        end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
      });
    const current = el.querySelector<HTMLElement>(selector);
    if (current && el.scrollWidth > el.clientWidth) {
      const box = current.getBoundingClientRect();
      const frame = el.getBoundingClientRect();
      if (box.left < frame.left + 24) el.scrollLeft -= frame.left + 24 - box.left;
      else if (box.right > frame.right - 24) el.scrollLeft += box.right - (frame.right - 24);
    }
    update();
    el.addEventListener('scroll', update, { passive: true });
    // The row's content can grow after the first paint (a font, a language),
    // while the row itself keeps its width: both are watched.
    const observer = new ResizeObserver(() => {
      const now = el.querySelector<HTMLElement>(selector);
      if (now && el.scrollWidth > el.clientWidth) {
        const box = now.getBoundingClientRect();
        const frame = el.getBoundingClientRect();
        if (box.right > frame.right - 24) el.scrollLeft += box.right - (frame.right - 24);
      }
      update();
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [key, selector]);
  const mask =
    edge.start || edge.end
      ? `linear-gradient(to right, ${edge.start ? 'transparent, black 32px' : 'black'}, ${edge.end ? 'black calc(100% - 32px), transparent' : 'black'})`
      : undefined;
  return [ref, mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined];
}

/**
 * Swaps one view for another, e.g. a page, a tab or a settings section: the new
 * view fades in and the old one leaves at once. There is deliberately no exit
 * animation: with AnimatePresence mode="wait", leaving a view and coming back
 * while its exit was still running left the view stuck at opacity 0. A fresh
 * element per `view` always plays its entry to the end, however fast you switch.
 */
export function ViewTransition({
  view,
  from = 'below',
  children,
}: {
  view: string;
  /** `side` slides in from the right, for steps that move forward. */
  from?: 'below' | 'side';
  children: ReactNode;
}) {
  const calm = useReducedMotionConfig() === true;
  return (
    <motion.div
      key={view}
      initial={calm ? false : from === 'side' ? { opacity: 0, x: 16 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
    >
      {children}
    </motion.div>
  );
}

/**
 * A row's title link that covers its whole row on a touch screen, so the
 * target is never just a line of text. The row is `relative`; any other
 * control in it sits above with `relative z-[1]`.
 */
export const ROW_TARGET = 'pointer-coarse:after:absolute pointer-coarse:after:inset-0';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-contrast hover:opacity-90',
  secondary: 'border border-border bg-surface text-text hover:bg-surface-2',
  ghost: 'text-muted hover:text-text hover:bg-surface-2',
  // A clear, deep red: solid, so it never reads as switched off, and never
  // brighter than the primary in the dark theme.
  danger: 'bg-critical-fill text-critical-contrast hover:opacity-90',
};

/** The look of a Button, for links that sit among buttons. */
export function buttonClass(variant: ButtonVariant = 'secondary'): string {
  return `inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors pointer-coarse:min-h-11 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${VARIANTS[variant]}`;
}

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; busy?: boolean }
>(function Button(
  { variant = 'secondary', busy, className = '', children, disabled, onClick, ...rest },
  ref,
) {
  // While busy the button stays focusable (aria-disabled, clicks ignored), so
  // the keyboard focus is still on it when the work is done.
  const labelled = Children.toArray(children).some((c) => isValidElement(c) && c.type === StableLabel);
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? (e) => e.preventDefault() : onClick}
      className={`relative inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors pointer-coarse:min-h-11 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-wait aria-disabled:opacity-60 ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {/* The busy mark sits right before the label, out of the flow, so the
          button keeps its width however wide it is. A StableLabel reserves the
          width of its longest label: it draws the mark itself, next to the
          label that shows, so the mark never floats apart from the words. */}
      {busy === undefined ? (
        children
      ) : (
        <span className="relative inline-flex items-center gap-2">
          {busy && !labelled ? <BusyDot /> : null}
          {labelled ? <BusyMark.Provider value={busy}>{children}</BusyMark.Provider> : children}
        </span>
      )}
    </button>
  );
});

/** Inside a busy Button: a StableLabel puts the busy mark next to its shown label. */
const BusyMark = createContext(false);

function BusyDot() {
  return (
    <span
      className="absolute top-1/2 right-full mr-1.5 size-1.5 -translate-y-1/2 animate-pulse rounded-full bg-current"
      aria-hidden
    />
  );
}

/** Moves a card's soft highlight to the pointer (see .card-glow). */
function glowAt(e: PointerEvent<HTMLElement>) {
  if (e.pointerType === 'touch') return;
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
}

export function Card({
  children,
  className = '',
  as: As = 'section',
}: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div' | 'article' | 'li';
}) {
  return (
    <As
      className={`card-glow rounded-[var(--radius-card)] border border-border bg-surface p-5 ${className}`}
      onPointerMove={glowAt}
    >
      {children}
    </As>
  );
}

/** The plus before an "Add …" label; every add button carries it. */
export function PlusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/**
 * The one list style in Settings: one card, rows from edge to edge with
 * full-width dividers (`listRow` gives a row its padding). A heading or a
 * note in the card uses the same side padding.
 */
export function ListCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <Card className={`overflow-hidden !p-0 ${className}`}>{children}</Card>;
}
export const listRow = 'px-4 py-3 sm:px-5';

export function SectionTitle({
  children,
  action,
  id,
  tight,
}: {
  children: ReactNode;
  action?: ReactNode;
  /** Makes the heading a place to jump to: it takes the keyboard focus when a link moves here. */
  id?: string;
  /** No space under it: the card around it spaces its parts itself. */
  tight?: boolean;
}) {
  return (
    <div className={`flex items-center justify-between gap-3 ${tight ? '' : 'mb-3'}`}>
      <h2
        id={id}
        tabIndex={id ? -1 : undefined}
        className={`text-base font-semibold ${id ? 'scroll-mt-24 outline-none' : ''}`}
      >
        {children}
      </h2>
      {action}
    </div>
  );
}

export type Tone = 'critical' | 'warning' | 'info' | 'ok' | 'neutral';

const TONES: Record<Tone, string> = {
  critical: 'bg-critical-bg text-critical',
  warning: 'bg-warning-bg text-warning',
  info: 'bg-info-bg text-info',
  ok: 'bg-ok-bg text-ok',
  neutral: 'bg-surface-2 text-muted',
};

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

/**
 * A state in a word with a dot in its colour: one look for every state of a
 * title or a request, on Discover's posters (`onImage`) as on Requests. A
 * neutral state has no dot: a grey dot would be a colour that says nothing.
 */
export function StatusChip({
  tone,
  children,
  onImage = false,
}: {
  tone: Tone;
  children: ReactNode;
  onImage?: boolean;
}) {
  const dot = {
    critical: 'bg-critical',
    warning: 'bg-warning-mark',
    info: 'bg-info',
    ok: 'bg-ok',
    neutral: 'bg-muted',
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${onImage ? 'bg-black/65 text-white backdrop-blur-sm' : 'bg-surface-2 text-text'}`}
    >
      {tone === 'neutral' ? null : <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />}
      {children}
    </span>
  );
}

export function StatusDot({ tone, label }: { tone: Tone; label: string }) {
  const color = {
    critical: 'bg-critical',
    warning: 'bg-warning-mark',
    info: 'bg-info',
    ok: 'bg-ok',
    neutral: 'bg-muted',
  }[tone];
  return (
    <span className="inline-flex items-center">
      <span className={`size-2.5 rounded-full ${color}`} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden />;
}

/** Counts up (or down) to a new value when it changes. */
export function CountUp({
  value,
  format = (n) => String(Math.round(n)),
}: {
  value: number;
  format?: (n: number) => string;
}) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(value);
  const text = useTransform(mv, (n) => format(n));
  useEffect(() => {
    if (reduce) {
      mv.set(value);
      return;
    }
    const controls = animate(mv, value, { duration: 0.3, ease: 'easeOut' });
    return () => controls.stop();
  }, [value, reduce, mv]);
  return (
    <>
      <motion.span aria-hidden>{text}</motion.span>
      <span className="sr-only">{format(value)}</span>
    </>
  );
}

export function ProgressBar({
  value,
  tone = 'accent',
  label,
}: {
  value: number;
  /** Accent for every progress; neutral for one that stands still (paused). */
  tone?: 'accent' | 'neutral' | 'ok' | 'warning';
  label: string;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const color = { accent: 'bg-accent', neutral: 'bg-muted', ok: 'bg-ok', warning: 'bg-warning' }[tone];
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <motion.div
        className={`h-full rounded-full ${color}`}
        initial={false}
        animate={{ width: `${pct}%` }}
        transition={{ duration: 0.6, ease: 'linear' }}
      />
    </div>
  );
}

/** The guardian's outline and eye on a 64 grid, shared by every shield in the app. */
export const SHIELD_PATH = 'M32 7l20 7.5V30c0 13-8.6 22.6-20 27-11.4-4.4-20-14-20-27V14.5Z';
export const EYE_PATH =
  'M17.5 31c3.7-6.4 8.6-9.8 14.5-9.8S42.8 24.6 46.5 31c-3.7 6.4-8.6 9.8-14.5 9.8S21.2 37.4 17.5 31Z';

/** A React id that is safe inside `url(#...)`. */
export function useSvgId(prefix: string): string {
  return `${prefix}-${useId().replace(/[^\w-]/g, '')}`;
}

/** Below this size the guardian drops the glint and opens its eye wider. */
const GUARDIAN_SMALL = 40;

/**
 * The Wardarr guardian ("Schildwache"): a shield with an open eye. The eye is
 * cut out of the shield, so the card or page behind it shows through. Up to
 * 40 px the eye is a little larger and the iris solid, so it still reads in
 * the sidebar and in a browser tab. With `glance` the eye looks left and
 * right once, for empty and loading states; reduced motion keeps it still.
 * `happy={false}` lowers the gaze.
 */
export function Guardian({
  size = 64,
  happy = true,
  glance = false,
  className = '',
}: {
  size?: number;
  happy?: boolean;
  glance?: boolean;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const mask = useSvgId('guardian');
  const animateIris = glance && !reduce;
  const small = size < GUARDIAN_SMALL;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden>
      <mask id={mask}>
        <path d={SHIELD_PATH} fill="#fff" />
        <path d={EYE_PATH} fill="#000" transform={small ? 'matrix(1.1 0 0 1.1 -3.2 -3.1)' : undefined} />
      </mask>
      <path d={SHIELD_PATH} mask={`url(#${mask})`} className="fill-accent" />
      <motion.g
        initial={false}
        animate={animateIris ? { x: [0, -4, 4, 0] } : { x: 0, y: happy ? 0 : 2.5 }}
        transition={animateIris ? { duration: 1.6, ease: 'easeInOut', delay: 0.3 } : spring}
      >
        <circle cx="32" cy="31" r={small ? 6.6 : 5.6} className="fill-accent" />
        {small ? null : <circle cx="33.9" cy="29.3" r="1.7" className="fill-text" />}
      </motion.g>
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
      <Guardian size={28} />
      <span className="text-lg">Wardarr</span>
    </span>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
      <motion.div initial={{ y: 6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={spring}>
        <Guardian size={56} glance />
      </motion.div>
      <p className="font-medium">{title}</p>
      {body ? <p className="max-w-sm text-sm text-muted">{body}</p> : null}
      {action}
    </div>
  );
}

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select, [tabindex]:not([tabindex="-1"])';

/** Drawn and not hidden away: a control in a folded section or a visually hidden radio is not. */
const shown = (el: HTMLElement) =>
  el.getClientRects().length > 0 && el.getBoundingClientRect().width > 1 && !el.closest('[aria-hidden=true]');

/** Whether `el` comes after `mark` in the page (or anywhere, without a mark). */
const after = (el: Element, mark: Element | null) =>
  !mark || !!(mark.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);

/**
 * A load that failed keeps its error on screen while "Try again" runs, so the
 * box (and the focus on its button) does not vanish for the second it takes;
 * `retrying` makes the button busy. A first load without data otherwise drops
 * its error the moment it starts again.
 */
export function useLoadError(q: { error: unknown; isFetching: boolean }): {
  error: unknown;
  retrying: boolean;
} {
  const [kept, setKept] = useState<unknown>(null);
  if (q.error && q.error !== kept) setKept(q.error);
  if (!q.error && !q.isFetching && kept) setKept(null);
  const error = q.error ?? (q.isFetching ? kept : null);
  return { error, retrying: !!error && q.isFetching };
}

/** The red mark of a failure: the colour sits on the icon, the words stay readable. */
export function ErrorMark({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`size-4 shrink-0 text-critical ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.5h.01" />
    </svg>
  );
}

/** An error shown where it happened, with the next step. */
export function InlineError({
  message,
  next,
  onRetry,
  busy,
}: {
  message: string;
  next?: string;
  onRetry?: () => void;
  /** "Try again" runs: the button says so and keeps the focus (see `useLoadError`). */
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  // Where the box stands, kept while it is on screen: once it is gone, the
  // focus goes to what came in its place.
  const place = useRef<{ parent: HTMLElement | null; before: Element | null }>({
    parent: null,
    before: null,
  });
  useLayoutEffect(() => {
    place.current = {
      parent: box.current?.parentElement ?? null,
      before: box.current?.previousElementSibling ?? null,
    };
  });
  // A page's load that failed shows its retry busy (see `useLoadError`).
  const loading = useRef(busy);
  useLayoutEffect(() => {
    loading.current = busy;
  });
  // "Try again" worked and the error went away with the focus in it: a page
  // that loaded at last hands the focus to its heading, as every page does;
  // any other box to the first heading of what took its place (or, without
  // one, the first control after it). Never the top of the page or a control
  // nobody can see.
  useLayoutEffect(() => {
    const had = focused;
    const wasLoading = loading;
    return () => {
      if (!had.current) return;
      const { parent, before } = place.current;
      const page = wasLoading.current;
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (a && a !== document.body) return;
        const title = page
          ? (document.querySelector<HTMLElement>('#main h1') ?? document.querySelector<HTMLElement>('h1'))
          : null;
        if (title) {
          if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
          title.focus({ preventScroll: true });
          return;
        }
        // The whole page was swapped (a first load): look in the page instead.
        const scope = parent?.isConnected ? parent : document.getElementById('main');
        if (!scope) return;
        const mark = before?.isConnected ? before : null;
        const pick = (selector: string) =>
          [...scope.querySelectorAll<HTMLElement>(selector)].find((el) => after(el, mark) && shown(el));
        const heading = pick('h2, h3');
        const target = heading ?? pick(FOCUSABLE) ?? scope;
        if (target === heading || target === scope) {
          if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
          target.classList.add('outline-none');
        }
        target.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <div
      ref={box}
      role="alert"
      aria-busy={busy || undefined}
      onFocusCapture={() => (focused.current = true)}
      onBlurCapture={() => (focused.current = false)}
      // A neutral box with a red mark: the words stay as readable as any other text.
      className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-text"
    >
      <span className="flex min-w-0 flex-1 items-start gap-2">
        <ErrorMark className="mt-0.5" />
        <span>
          <span className="font-medium">{message}</span>
          {next ? <span className="text-muted"> {next}</span> : null}
        </span>
      </span>
      {onRetry ? (
        <Button onClick={onRetry} busy={!!busy} className="ml-auto">
          <StableLabel
            shown={busy ? t('ui.common.retrying') : t('ui.common.retry')}
            labels={[t('ui.common.retrying'), t('ui.common.retry')]}
          />
        </Button>
      ) : null}
    </div>
  );
}

export function TextField({
  label,
  help,
  error,
  className = '',
  reveal,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  help?: string;
  error?: string;
  /** For a password: a Show/Hide button in the field, with these two labels. */
  reveal?: { show: string; hide: string };
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  // An error that already says what the help says ("Use at least 10
  // characters." under "At least 10 characters.") stands alone.
  const hint =
    help && error && error.toLowerCase().includes(help.toLowerCase().replace(/\.$/, '')) ? undefined : help;
  const input = (
    <input
      id={id}
      aria-describedby={
        [error ? `${id}-error` : '', hint ? `${id}-hint` : ''].filter(Boolean).join(' ') || undefined
      }
      aria-invalid={error ? true : undefined}
      // A field that breaks a rule keeps its red edge while focused, and
      // scrolls clear of a sticky header or save bar when it is jumped to.
      className={`min-h-10 w-full scroll-mt-24 scroll-mb-40 rounded-lg border bg-bg px-3 text-sm outline-none placeholder:text-muted pointer-coarse:min-h-11 ${reveal ? 'pr-20' : ''} ${error ? 'border-critical focus:ring-1 focus:ring-critical' : 'border-border focus:border-accent'}`}
      {...rest}
      type={reveal && shown ? 'text' : rest.type}
    />
  );
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {reveal ? (
        <div className="relative">
          {input}
          <button
            type="button"
            aria-pressed={shown}
            aria-controls={id}
            onClick={() => setShown(!shown)}
            className="absolute inset-y-1 right-1 rounded-md px-2.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {shown ? reveal.hide : reveal.show}
          </button>
        </div>
      ) : (
        input
      )}
      {/* The error says what to fix; the help stays under it, it is what helps fixing it. */}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-critical">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A row of radio choices that look like buttons. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  hideLabel,
  manual,
  revert,
  wrap,
}: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  /** Options that do not fit in a line go to the next one, instead of scrolling: for a few options that must all be seen. */
  wrap?: boolean;
  /** Return false when the pick waits for a confirmation: the control then stays put. */
  onChange: (v: T) => void | boolean;
  hideLabel?: boolean;
  /**
   * Bump it when saving a pick failed: the control goes back to `value`, the
   * saved one, instead of showing a choice that is not saved.
   */
  revert?: number;
  /**
   * Arrow keys only move the focus; Space or Enter picks. For choices that
   * save or change something on each pick, so passing an option does nothing.
   */
  manual?: boolean;
}) {
  const group = useId();
  // Show a pick at once, even while the page saves it. Picks wait in a queue
  // until the value catches up, so quick arrow presses never fall a step behind;
  // a value that was never picked here (Back, another tab) clears the queue.
  const [picks, setPicks] = useState<T[]>([]);
  const [seen, setSeen] = useState(value);
  const [reverted, setReverted] = useState(revert);
  if (seen !== value) {
    setSeen(value);
    const at = picks.indexOf(value);
    setPicks(at === -1 ? [] : picks.slice(at + 1));
  }
  if (reverted !== revert) {
    setReverted(revert);
    setPicks([]);
  }
  const shown = picks.length ? picks[picks.length - 1]! : value;
  const [track, fade] = useEdgeFade<HTMLDivElement>(shown, 'label:has(input:checked)');
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className={hideLabel ? 'sr-only' : 'mb-2 text-sm font-medium'}>{label}</legend>
      <div
        ref={track}
        style={fade}
        // Home and End jump to the first and last option, like the tab rows.
        onKeyDown={(e) => {
          const inputs = [...e.currentTarget.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
          const at = inputs.indexOf(document.activeElement as HTMLInputElement);
          if (manual && e.key === 'Enter' && at !== -1) {
            e.preventDefault();
            inputs[at]!.click();
            return;
          }
          const step =
            e.key === 'ArrowRight' || e.key === 'ArrowDown'
              ? 1
              : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
                ? -1
                : 0;
          const target =
            e.key === 'Home'
              ? inputs[0]
              : e.key === 'End'
                ? inputs[inputs.length - 1]
                : manual && step && at !== -1
                  ? inputs[(at + step + inputs.length) % inputs.length]
                  : undefined;
          if (!target) return;
          e.preventDefault();
          target.focus();
          if (!manual) target.click();
        }}
        className={`flex w-fit max-w-full gap-1 rounded-xl bg-surface-2 p-1 ${wrap ? 'flex-wrap' : 'overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'}`}
      >
        {options.map(([id, text]) => {
          const active = shown === id;
          return (
            <label
              key={id}
              className={`relative flex h-7 cursor-pointer items-center rounded-lg px-2.5 text-sm sm:px-3 font-medium whitespace-nowrap pointer-coarse:h-11 transition-colors has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-accent has-[input:focus-visible]:ring-offset-2 has-[input:focus-visible]:ring-offset-surface-2 ${active ? 'text-text' : 'text-muted hover:text-text'}`}
            >
              {active ? (
                <motion.span
                  layoutId={`choice-${group}`}
                  className="absolute inset-0 rounded-lg bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.25),0_0_0_1px_var(--border)] dark:bg-[color-mix(in_oklab,var(--surface-2),white_12%)]"
                  transition={spring}
                  aria-hidden
                />
              ) : null}
              {/* One name per group: arrow keys move between options, Tab enters and leaves. */}
              <input
                type="radio"
                name={group}
                value={id}
                className="sr-only"
                checked={active}
                onChange={() => {
                  if (onChange(id) !== false) setPicks([...picks, id]);
                }}
              />
              <span className="relative">{text}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * A choice whose options need a sentence each: cards with a title and what the
 * option does. A setting, so it looks unlike the tab rows. Keys as in Choice.
 */
export function RadioCards<T extends string>({
  label,
  value,
  options,
  onChange,
  manual,
}: {
  label: string;
  value: T;
  options: Array<{ id: T; title: string; body: string; tone?: Tone }>;
  /** Return false when the pick waits for a confirmation: the control then stays put. */
  onChange: (v: T) => void | boolean;
  manual?: boolean;
}) {
  const group = useId();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      <div
        className={`grid gap-2 ${options.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}
        onKeyDown={(e) => {
          const inputs = [...e.currentTarget.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
          const at = inputs.indexOf(document.activeElement as HTMLInputElement);
          if (manual && e.key === 'Enter' && at !== -1) {
            e.preventDefault();
            inputs[at]!.click();
            return;
          }
          const step =
            e.key === 'ArrowRight' || e.key === 'ArrowDown'
              ? 1
              : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
                ? -1
                : 0;
          const target =
            e.key === 'Home'
              ? inputs[0]
              : e.key === 'End'
                ? inputs[inputs.length - 1]
                : manual && step && at !== -1
                  ? inputs[(at + step + inputs.length) % inputs.length]
                  : undefined;
          if (!target) return;
          e.preventDefault();
          target.focus();
          if (!manual) target.click();
        }}
      >
        {options.map((o) => {
          const active = value === o.id;
          // A card with a tone (removing for real) wears it whole: edge, mark and title.
          const danger = active && o.tone === 'critical';
          return (
            <label
              key={o.id}
              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-accent has-[input:focus-visible]:ring-offset-2 has-[input:focus-visible]:ring-offset-surface ${
                danger
                  ? 'border-critical bg-critical-bg/50'
                  : active
                    ? 'border-accent bg-accent/5'
                    : 'border-border hover:bg-surface-2'
              }`}
            >
              <input
                type="radio"
                name={group}
                value={o.id}
                className="peer sr-only"
                checked={active}
                onChange={() => onChange(o.id)}
              />
              {/* The radio mark: a ring, filled when picked. */}
              <span
                aria-hidden
                className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border-2 ${danger ? 'border-critical' : active ? 'border-accent' : 'border-muted'}`}
              >
                {active ? (
                  <span className={`size-1.5 rounded-full ${danger ? 'bg-critical' : 'bg-accent'}`} />
                ) : null}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className={`text-sm font-medium ${o.tone && active ? TONE_TEXT_UI[o.tone] : ''}`}>
                  {o.title}
                </span>
                <span className="text-xs text-pretty text-muted">{o.body}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const TONE_TEXT_UI: Record<Tone, string> = {
  ok: 'text-ok',
  info: 'text-info',
  warning: 'text-warning',
  critical: 'text-critical',
  neutral: '',
};

export function Toggle({
  label,
  help,
  checked,
  onChange,
  disabled,
  wide = false,
  mixed = false,
  extra,
}: {
  label: string;
  help?: string;
  /** A short mark beside the label, such as "Recommended". */
  extra?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** Part of a group is on: the knob sits in the middle, and a press turns all of it on. */
  mixed?: boolean;
  /** In a list whose actions end at the right edge, the switch ends there too. */
  wide?: boolean;
}) {
  const id = useId();
  return (
    // The switch stays close to its words, even in a wide card.
    <div className={`flex items-start justify-between gap-4 ${wide ? '' : 'max-w-xl'}`}>
      <div className="flex flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="cursor-pointer text-sm font-medium">
            {label}
          </label>
          {extra}
        </span>
        {help ? <p className="text-xs text-pretty text-muted">{help}</p> : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors before:absolute before:-inset-2.5 before:content-[''] disabled:opacity-50 ${checked ? 'bg-accent' : mixed ? 'bg-[color-mix(in_oklab,var(--accent),var(--border)_55%)]' : 'bg-border'}`}
      >
        <motion.span
          className="inline-block size-5 rounded-full bg-surface shadow"
          initial={false}
          animate={{ x: checked ? 22 : mixed ? 12 : 2 }}
          transition={spring}
        />
      </button>
    </div>
  );
}

/** A number input with a unit. */
export function NumberField({
  label,
  help,
  value,
  onChange,
  min,
  max,
  unit,
  invalid = false,
  placeholder,
  step,
  selectOnFocus = false,
}: {
  label: string;
  help?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  unit?: string;
  /** Allowed steps; 'any' takes decimals (1.5). Whole numbers when left out. */
  step?: number | 'any';
  /** What an empty field means ("Any"), for a field that may stay empty. */
  placeholder?: string;
  /** Marks the field that breaks a rule; a text says which rule when it is not the range. */
  invalid?: boolean | string;
  /** Selects the number when the field gets focus, so a value that was filled in is replaced by typing. */
  selectOnFocus?: boolean;
}) {
  const id = useId();
  const { t } = useTranslation();
  // A field that breaks its rule says the rule, under the field.
  const rule =
    typeof invalid === 'string'
      ? invalid
      : invalid
        ? max !== undefined
          ? t('ui.common.range', { min: min ?? 0, max })
          : t('ui.common.atLeast', { min: min ?? 0 })
        : undefined;
  const hint = rule ?? help;
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium whitespace-normal sm:whitespace-nowrap">
        {label}
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <input
          id={id}
          type="number"
          inputMode={step === undefined ? 'numeric' : 'decimal'}
          step={step}
          min={min}
          max={max}
          value={Number.isFinite(value) ? value : ''}
          placeholder={placeholder}
          onFocus={selectOnFocus ? (e) => e.currentTarget.select() : undefined}
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          aria-describedby={hint ? `${id}-hint` : undefined}
          aria-invalid={invalid ? true : undefined}
          // A field that breaks a rule keeps its red edge while focused.
          className={`min-h-10 w-28 scroll-mt-24 scroll-mb-40 appearance-none rounded-lg border bg-bg px-3 text-sm tabular-nums outline-none pointer-coarse:min-h-11 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield] ${invalid ? 'border-critical focus:ring-1 focus:ring-critical' : 'border-border focus:border-accent'}`}
        />
        {unit ? <span className="text-sm text-muted">{unit}</span> : null}
      </div>
      {hint ? (
        <p id={`${id}-hint`} className={`text-xs ${rule ? 'text-critical' : 'text-muted'}`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Folds less important content away. A quiet line with a caret, the content under it. With
 * `row`, the title is a whole row (a chart row, say) and the caret sits at its end.
 * A held-back save unfolds it (see SaveBar).
 */
export function Disclosure({
  title,
  children,
  defaultOpen,
  row,
}: {
  title: ReactNode;
  children: ReactNode;
  /** Opens it on the first render, e.g. while it holds unsaved changes. */
  defaultOpen?: boolean;
  /** The title is a full-width row that holds more than a line of text. */
  row?: boolean;
}) {
  return (
    <details className="group/d" open={defaultOpen || undefined}>
      <summary
        className={`cursor-pointer list-none rounded-md focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden ${
          row
            ? 'flex min-h-8 w-full items-center gap-3 text-sm'
            : 'inline-flex min-h-8 items-center gap-1 text-sm font-medium text-muted hover:text-text'
        }`}
      >
        {row ? <span className="min-w-0 flex-1">{title}</span> : title}
        <svg
          viewBox="0 0 24 24"
          className={`size-4 shrink-0 transition-transform group-open/d:rotate-180 ${row ? 'text-muted' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className={row ? 'mt-2 flex flex-col gap-2' : 'mt-3 flex flex-col gap-4'}>{children}</div>
    </details>
  );
}

/** Strikes as a row of dots. */
export function StrikeMeter({
  strikes,
  max,
  label,
  size = 'sm',
}: {
  strikes: number;
  max: number;
  label: string;
  size?: 'sm' | 'lg';
}) {
  const lg = size === 'lg';
  return (
    <span className={`inline-flex items-center ${lg ? 'gap-1.5' : 'gap-1'}`} role="img" aria-label={label}>
      {Array.from({ length: Math.min(max, 12) }, (_, i) => (
        <motion.span
          key={i}
          className={`${lg ? 'h-3 w-3 rounded-[4px]' : 'size-2 rounded-full'} ${
            i < strikes ? (lg && strikes < max ? 'bg-warning-mark' : 'bg-critical') : 'bg-border'
          }`}
          initial={false}
          animate={{ scale: i === strikes - 1 ? [1, 1.4, 1] : 1 }}
          transition={{ duration: 0.25 }}
        />
      ))}
    </span>
  );
}

/**
 * Views inside a page (Instances, History, Settings). A small underlined row,
 * so a view switch never looks like a setting (`Choice` is the pill track for
 * settings and modes). Arrow keys move between the views; a row wider than
 * the screen fades at the edge that has more.
 */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
  panel,
  variant = 'line',
  names,
}: {
  value: T;
  options: Array<[T, string, number?]>;
  /** The full name of a tab whose text is shortened to fit, for assistive technology. */
  names?: Partial<Record<T, string>>;
  onChange: (v: T) => void;
  label: string;
  /** The id of the element that shows the chosen view; each tab names it, and it names the tab. */
  panel?: string;
  /**
   * `pills`: views inside a page that sits under a place's tab row. Separate
   * outlined pills with the accent on the chosen one: unlike the underlined
   * place tabs above and unlike a `Choice`, whose grey track picks a value.
   */
  variant?: 'line' | 'pills';
}) {
  const layoutId = useId();
  const pills = variant === 'pills';
  const [row, fade] = useEdgeFade<HTMLDivElement>(value, '[role=tab][aria-selected=true]');
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys) && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const at = options.findIndex(([id]) => id === value);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? options.length - 1
          : (at + keys[e.key]! + options.length) % options.length;
    onChange(options[next]![0]);
    // React clears currentTarget once the handler returns; keep the row itself.
    const list = e.currentTarget;
    requestAnimationFrame(() => list.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus());
  };
  return (
    <div
      ref={row}
      style={fade}
      className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKey}
        className={
          pills
            ? 'flex w-max max-w-none gap-1.5 py-0.5'
            : 'flex w-max min-w-full gap-1 border-b border-border'
        }
      >
        {options.map(([id, text, count]) => {
          const active = value === id;
          if (pills)
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-label={names?.[id]}
                id={panel ? tabId(panel, id) : undefined}
                aria-controls={panel && active ? panel : undefined}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => onChange(id)}
                className={`relative flex h-8 shrink-0 items-center rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg focus-visible:outline-none pointer-coarse:h-11 ${active ? 'border-transparent text-accent' : 'border-border text-muted hover:bg-surface-2 hover:text-text'}`}
              >
                {active ? (
                  <motion.span
                    layoutId={layoutId}
                    className="absolute -inset-px rounded-full border border-accent/60 bg-accent/10"
                    transition={spring}
                    aria-hidden
                  />
                ) : null}
                <span className="relative">{text}</span>
                {count ? (
                  <span
                    className={`relative ml-1.5 text-xs tabular-nums ${active ? 'text-accent' : 'text-muted'}`}
                  >
                    {count}
                  </span>
                ) : null}
              </button>
            );
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-label={names?.[id]}
              id={panel ? tabId(panel, id) : undefined}
              aria-controls={panel && active ? panel : undefined}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(id)}
              className={`relative -mb-px flex h-9 shrink-0 items-center px-2.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-inset pointer-coarse:h-11 ${active ? 'text-text' : 'text-muted hover:text-text'}`}
            >
              <span>{text}</span>
              {count ? <span className="ml-1.5 text-xs text-muted tabular-nums">{count}</span> : null}
              {active ? (
                <motion.span
                  layoutId={layoutId}
                  className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-accent"
                  transition={spring}
                  aria-hidden
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The id a tab of `Tabs` gets, for the panel's aria-labelledby. */
export const tabId = (panel: string, id: string) => `${panel}-tab-${id}`;

/** A native select with a label. */
export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<[string, string]>;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-10 w-full min-w-0 rounded-lg border border-border bg-bg px-3 text-sm font-normal outline-none focus:border-accent"
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface MenuOption {
  value: string;
  label: string;
  /** Options with the same group sit under its name. */
  group?: string;
}

/**
 * A select built from a menu: it opens on a click, Enter or an arrow key and
 * changes the value only when an option is chosen (click or Enter), so a
 * stray arrow key never commits anything. The look of the text fields.
 */
export const MenuSelect = forwardRef<
  HTMLButtonElement,
  {
    label: string;
    value: string;
    options: MenuOption[];
    onChange: (v: string) => void;
    /** Shown while no option has the value. */
    placeholder?: string;
    disabled?: boolean;
    className?: string;
    /** For a row that already says what the menu is for: the label is read out, not shown. */
    hideLabel?: boolean;
    /** Marks a pick being saved, without dropping the keyboard focus. */
    busy?: boolean;
    /** What the closed menu shows, when it says the value shorter than the option does. */
    shown?: string;
    /** Why it is disabled: on hover, and read out with the menu. */
    hint?: string;
    /** Opens with the focus on the chosen option, like a native select, not on the first one. */
    startOnChecked?: boolean;
  }
>(function MenuSelect(
  {
    label,
    value,
    options,
    onChange,
    placeholder,
    disabled,
    className = '',
    hideLabel,
    busy,
    shown,
    hint,
    startOnChecked,
  },
  ref,
) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);
  const groups: Array<[string | undefined, MenuOption[]]> = [];
  for (const o of options) {
    const last = groups[groups.length - 1];
    if (last && last[0] === o.group) last[1].push(o);
    else groups.push([o.group, [o]]);
  }
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`} title={hint}>
      <span id={`${id}-label`} className={hideLabel ? 'sr-only' : 'text-sm font-medium'}>
        {label}
      </span>
      {hint ? (
        <span id={`${id}-hint`} className="sr-only">
          {hint}
        </span>
      ) : null}
      <DropdownMenu.Root
        onOpenChange={(open) => {
          if (!open || !startOnChecked) return;
          // After the menu has put its own focus on the first option.
          requestAnimationFrame(() =>
            content.current
              ?.querySelector<HTMLElement>('[role="menuitemradio"][data-state="checked"]')
              ?.focus(),
          );
        }}
      >
        <DropdownMenu.Trigger
          ref={ref}
          id={`${id}-trigger`}
          disabled={disabled}
          aria-busy={busy || undefined}
          aria-labelledby={`${id}-label ${id}-trigger`}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="flex min-h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-border bg-bg px-3 text-left text-sm outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50 data-[state=open]:border-accent pointer-coarse:min-h-11"
        >
          <span className={`truncate ${current ? '' : 'text-muted'}`}>
            {shown ?? current?.label ?? placeholder ?? ''}
          </span>
          <svg
            viewBox="0 0 24 24"
            className="size-4 shrink-0 text-muted"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            ref={content}
            align="start"
            sideOffset={4}
            collisionPadding={16}
            className="menu-pop z-50 max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] min-w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-lg"
          >
            <DropdownMenu.RadioGroup value={value} onValueChange={onChange}>
              {groups.map(([group, list], i) => (
                <DropdownMenu.Group key={`${group ?? ''}:${i}`}>
                  {group ? (
                    <DropdownMenu.Label className="px-3 pt-2 pb-1 text-xs text-muted">
                      {group}
                    </DropdownMenu.Label>
                  ) : null}
                  {list.map((o) => (
                    <DropdownMenu.RadioItem
                      key={o.value}
                      value={o.value}
                      className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg py-2 pr-3 pl-2 text-sm outline-none data-[highlighted]:bg-surface-2 pointer-coarse:min-h-11"
                    >
                      <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
                        <DropdownMenu.ItemIndicator>
                          <svg
                            viewBox="0 0 24 24"
                            className="size-4 text-accent"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                          >
                            <path d="m5 12 5 5 9-10" />
                          </svg>
                        </DropdownMenu.ItemIndicator>
                      </span>
                      {o.label}
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.Group>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
});

/** A checkbox drawn in the app's look; the native box stays for keyboards and screen readers. */
export function Checkbox({
  label,
  checked,
  onChange,
  disabled,
  note,
  invalid,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** A quiet word after the label, such as "always on". */
  note?: string;
  /** Marks a box that must be ticked first; a held-back save jumps to it. */
  invalid?: boolean;
}) {
  return (
    <label
      className={`inline-flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11 ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden
        className={`grid size-4 shrink-0 place-items-center rounded border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface ${checked ? 'border-accent bg-accent' : invalid ? 'border-critical bg-bg' : 'border-muted bg-bg'} ${disabled ? 'opacity-60' : ''}`}
      >
        {checked ? (
          <svg
            viewBox="0 0 24 24"
            className="size-3 text-accent-contrast"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
          >
            <path d="m5 12 5 5 9-10" />
          </svg>
        ) : null}
      </span>
      <span>
        {label}
        {note ? <span className="text-muted"> ({note})</span> : null}
      </span>
    </label>
  );
}

/**
 * A button label that swaps while something runs ("Check all" → "Checking…")
 * without the button changing width: every label takes the same cell and only
 * the current one shows.
 */
export function StableLabel({ shown, labels }: { shown: string; labels: string[] }) {
  const busy = useContext(BusyMark);
  return (
    <span className="grid justify-items-center text-center">
      {[...new Set([shown, ...labels])].map((l) => (
        <span
          key={l}
          aria-hidden={l !== shown}
          className={`relative col-start-1 row-start-1 ${l === shown ? '' : 'invisible'}`}
        >
          {busy && l === shown ? <BusyDot /> : null}
          {l}
        </span>
      ))}
    </span>
  );
}

const STATE_DOT: Record<Tone, string> = {
  critical: 'bg-critical',
  warning: 'bg-warning-mark',
  info: 'bg-info',
  ok: 'bg-ok',
  neutral: 'bg-muted',
};

/**
 * A state in a list row: a small dot in its tone and a plain word, without a
 * filled chip. The colour sits in the dot only, so a routine state stays quiet
 * and a problem still shows at a glance.
 */
export function StateLabel({
  tone,
  children,
  className = '',
}: {
  tone: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${tone === 'neutral' ? 'text-muted' : 'text-text'} ${className}`}
    >
      <span className={`size-2 shrink-0 rounded-full ${STATE_DOT[tone]}`} aria-hidden />
      {children}
    </span>
  );
}
