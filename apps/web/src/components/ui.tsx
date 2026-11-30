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
  forwardRef,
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
    const observer = new ResizeObserver(update);
    observer.observe(el);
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

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-contrast hover:opacity-90',
  secondary: 'border border-border bg-surface text-text hover:bg-surface-2',
  ghost: 'text-muted hover:text-text hover:bg-surface-2',
  danger: 'bg-critical-bg text-critical hover:opacity-90',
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
      {/* The busy mark sits in the padding, so the button keeps its width. */}
      {busy ? (
        <span
          className="absolute top-1/2 left-1 size-1.5 -translate-y-1/2 animate-pulse rounded-full bg-current"
          aria-hidden
        />
      ) : null}
      {children}
    </button>
  );
});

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

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-base font-semibold">{children}</h2>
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
  tone?: 'accent' | 'ok' | 'warning';
  label: string;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const color = { accent: 'bg-accent', ok: 'bg-ok', warning: 'bg-warning' }[tone];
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

/** An error shown where it happened, with the next step. */
export function InlineError({
  message,
  next,
  onRetry,
}: {
  message: string;
  next?: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  // "Try again" worked and the error went away with the focus in it: the
  // focus moves to the first control where the error stood, never to the
  // top of the page.
  useLayoutEffect(() => {
    const parent = box.current?.parentElement;
    const had = focused;
    return () => {
      if (!had.current || !parent) return;
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (a && a !== document.body) return;
        // Nothing to focus where it stood (a list that loaded): the card itself takes it.
        const target = parent.querySelector<HTMLElement>(FOCUSABLE) ?? parent;
        if (target === parent && !parent.hasAttribute('tabindex')) parent.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <div
      ref={box}
      role="alert"
      onFocusCapture={() => (focused.current = true)}
      onBlurCapture={() => (focused.current = false)}
      className="flex flex-wrap items-center gap-3 rounded-lg bg-critical-bg px-3 py-2 text-sm text-critical"
    >
      <span>
        {message}
        {next ? <span className="text-text"> {next}</span> : null}
      </span>
      {onRetry ? (
        <Button onClick={onRetry} className="ml-auto">
          {t('ui.common.retry')}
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
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; help?: string; error?: string }) {
  const id = useId();
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={help || error ? `${id}-hint` : undefined}
        aria-invalid={error ? true : undefined}
        className="min-h-10 rounded-lg border border-border bg-bg px-3 text-sm outline-none placeholder:text-muted focus:border-accent pointer-coarse:min-h-11"
        {...rest}
      />
      {error || help ? (
        <p id={`${id}-hint`} className={`text-xs ${error ? 'text-critical' : 'text-muted'}`}>
          {error ?? help}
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
}: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  /** Return false when the pick waits for a confirmation: the control then stays put. */
  onChange: (v: T) => void | boolean;
  hideLabel?: boolean;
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
  if (seen !== value) {
    setSeen(value);
    const at = picks.indexOf(value);
    setPicks(at === -1 ? [] : picks.slice(at + 1));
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
        className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl bg-surface-2 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
}: {
  label: string;
  help?: string;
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
        <label htmlFor={id} className="cursor-pointer text-sm font-medium">
          {label}
        </label>
        {help ? <p className="text-xs text-muted">{help}</p> : null}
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
}: {
  label: string;
  help?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  unit?: string;
  /** Marks the field that breaks a rule, for the eye and for screen readers. */
  invalid?: boolean;
}) {
  const id = useId();
  const { t } = useTranslation();
  // A field that breaks its rule says the rule, under the field.
  const rule = invalid
    ? max !== undefined
      ? t('ui.common.range', { min: min ?? 0, max })
      : t('ui.common.atLeast', { min: min ?? 0 })
    : undefined;
  const hint = rule ?? help;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium whitespace-nowrap">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          aria-describedby={hint ? `${id}-hint` : undefined}
          aria-invalid={invalid || undefined}
          // A field that breaks a rule keeps its red edge while focused.
          className={`min-h-10 w-28 rounded-lg border bg-bg px-3 text-sm tabular-nums outline-none pointer-coarse:min-h-11 ${invalid ? 'border-critical focus:ring-1 focus:ring-critical' : 'border-border focus:border-accent'}`}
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

/** Folds less important settings away under "Advanced". A held-back save unfolds it (see SaveBar). */
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group rounded-lg border border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium">
        {title}
        <svg
          viewBox="0 0 24 24"
          className="size-4 text-muted transition-transform group-open:rotate-180"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="flex flex-col gap-4 border-t border-border px-4 py-4">{children}</div>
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
 * Views inside a page (Preview, History, Settings). Same pill track as
 * `Choice`, so only the place's pages use the underlined tab row. Arrow keys
 * move between the views.
 */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
  panel,
}: {
  value: T;
  options: Array<[T, string, number?]>;
  onChange: (v: T) => void;
  label: string;
  /** The id of the element that shows the chosen view; each tab names it, and it names the tab. */
  panel?: string;
}) {
  const layoutId = useId();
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
    <div className="max-w-full overflow-x-auto">
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKey}
        className="flex w-max gap-1 rounded-xl bg-surface-2 p-1"
      >
        {options.map(([id, text, count]) => {
          const active = value === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={panel ? tabId(panel, id) : undefined}
              aria-controls={panel && active ? panel : undefined}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(id)}
              className={`relative flex h-8 shrink-0 items-center rounded-lg px-3 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-2 focus-visible:outline-none pointer-coarse:h-11 ${active ? 'text-text' : 'text-muted hover:text-text'}`}
            >
              {active ? (
                <motion.span
                  layoutId={layoutId}
                  className="absolute inset-0 rounded-lg bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.25),0_0_0_1px_var(--border)] dark:bg-[color-mix(in_oklab,var(--surface-2),white_12%)]"
                  transition={spring}
                  aria-hidden
                />
              ) : null}
              <span className="relative">{text}</span>
              {count ? (
                <span className="relative ml-1.5 text-xs text-muted tabular-nums">{count}</span>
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
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-10 rounded-lg border border-border bg-bg px-3 text-sm font-normal outline-none focus:border-accent"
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

/**
 * A button label that swaps while something runs ("Check all" → "Checking…")
 * without the button changing width: every label takes the same cell and only
 * the current one shows.
 */
export function StableLabel({ shown, labels }: { shown: string; labels: string[] }) {
  return (
    <span className="grid justify-items-center text-center">
      {[...new Set([shown, ...labels])].map((l) => (
        <span
          key={l}
          aria-hidden={l !== shown}
          className={`col-start-1 row-start-1 ${l === shown ? '' : 'invisible'}`}
        >
          {l}
        </span>
      ))}
    </span>
  );
}
