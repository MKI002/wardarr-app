// Layout pieces shared by the dashboards: page header, section rule, rolling
// numbers, key-figure cards and the "worth a look" rows.
import { motion } from 'motion/react';
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { BG_TONE, tint, toneColor, useCalm, type ChartTone } from './charts';
import { usePlaceState } from './nav/HubTabs';
import { ServiceLogo } from './ServiceLogo';
import { Card, spring, useEdgeFade } from './ui';

/**
 * The top of a page. Inside a place the shell already shows the place's name
 * and tabs; this adds one bar under them: the page's sentence on the left,
 * facts about the data and the page's actions on the right. Every page of a
 * place has the same bar, so nothing above the content moves between tabs.
 * Pages outside a place (Settings, an unknown address) draw the title, and
 * their own tab row, the same way.
 */
export function PageHeader({
  eyebrow,
  title,
  intro,
  actions,
  tabs,
}: {
  /** Facts about the data shown (date, "62 files checked"), never a slogan. */
  eyebrow?: ReactNode;
  /** Used where the page has no place (settings, an unknown address). */
  title: string;
  /** One plain sentence about the page. */
  intro?: ReactNode;
  actions?: ReactNode;
  /** A page-navigation row, for a page outside a place (Settings). */
  tabs?: ReactNode;
}) {
  const state = usePlaceState();
  const bar =
    intro || eyebrow || actions ? <PageBar intro={intro} facts={eyebrow} actions={actions} /> : null;
  if (state?.place) return bar;
  return (
    <header className="flex flex-col gap-4">
      <div className="flex min-h-11 items-center">
        <h1
          tabIndex={-1}
          className="min-w-0 truncate text-2xl font-semibold tracking-tight outline-none sm:text-3xl"
        >
          {title}
        </h1>
      </div>
      {tabs}
      {bar ? <div className="mt-2">{bar}</div> : null}
    </header>
  );
}

/**
 * A page's sentence and facts on the left, its controls on the right. On a
 * phone the controls go under the sentence and wrap, so none is cut off. The
 * sentence is centred on the controls' line and starts at the same height on
 * every page. Settings sections use it too.
 */
export function PageBar({
  intro,
  facts,
  actions,
}: {
  intro?: ReactNode;
  facts?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {intro ? (
          <p className="max-w-3xl text-sm text-pretty text-muted sm:flex sm:min-h-9 sm:items-center">
            {intro}
          </p>
        ) : null}
        {facts ? <p className="text-xs text-muted tabular-nums">{facts}</p> : null}
      </div>
      {actions ? (
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The one style of a big number: the page's answer as a figure (free space,
 * days left, hours watched) and the facts of the Home strip. Its unit or
 * caption sits beside or under it in `text-sm text-muted`.
 */
export const BIG_NUMBER = 'text-4xl leading-tight font-semibold tracking-tight tabular-nums';

/** A sentence-case heading between groups of content, with an optional action. */
export function SectionRule({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 pt-4">
      <h2 className="text-xl font-semibold tracking-tight">{children}</h2>
      {action}
    </div>
  );
}

/**
 * A number that rolls into place like a mechanical counter. Digits slide,
 * everything else (units, separators) stands still. The first time it shows,
 * every digit rolls up from 0.
 */
export function Odometer({ text, className = '' }: { text: string; className?: string }) {
  const calm = useCalm();
  const [shown, setShown] = useState(calm);
  useEffect(() => {
    if (calm) return;
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, [calm]);
  const chars = [...text];
  return (
    <span className={`inline-flex items-baseline ${className}`}>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="inline-flex">
        {chars.map((ch, i) => {
          // Keys count from the right, so 99 → 100 rolls the last digits.
          const key = chars.length - i;
          if (!/\d/.test(ch)) {
            return (
              <span key={`c${key}`} className="odo-ch">
                {ch}
              </span>
            );
          }
          const d = shown ? Number(ch) : 0;
          return (
            <span key={`d${key}`} className="odo-col">
              <span
                style={{ transform: `translateY(-${d}em)`, transitionDelay: `${(chars.length - i) * 40}ms` }}
              >
                {DIGITS.map((n) => (
                  <span key={n} className="h-[1em]">
                    {n}
                  </span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** A row of tiny columns for a recent trend; the latest one is highlighted. */
export function MiniBars({
  values,
  tone = 'accent',
  label,
  height = 44,
  limit = 14,
}: {
  values: number[];
  tone?: ChartTone;
  label: string;
  height?: number;
  /** How many of the last values show; a caption should name the same window. */
  limit?: number;
}) {
  const calm = useCalm();
  const max = Math.max(1, ...values);
  const shown = values.slice(-limit);
  return (
    // A baseline under the bars, so a day without growth reads as zero, not as a gap.
    <div
      className="flex items-end gap-[3px] border-b border-border"
      style={{ height }}
      role="img"
      aria-label={label}
    >
      {shown.map((v, i) => {
        const last = i === shown.length - 1;
        return (
          <motion.span
            key={i}
            className="max-w-1.5 min-w-0.5 flex-1 rounded-t-[3px]"
            style={{
              height: v > 0 ? `${Math.max(8, (v / max) * 100)}%` : 0,
              background: last ? toneColor(tone) : tint(tone, 38),
              originY: 1,
            }}
            initial={calm ? false : { scaleY: 0 }}
            animate={{ scaleY: 1 }}
            transition={{ ...spring, delay: 0.15 + i * 0.025 }}
          />
        );
      })}
    </div>
  );
}

/** A key figure: dot and label, a big value, a sentence and a small chart. */
export function KpiCard({
  label,
  tone = 'accent',
  value,
  sub,
  chart,
  delay = 0,
}: {
  label: string;
  tone?: ChartTone;
  value: ReactNode;
  sub?: ReactNode;
  chart?: ReactNode;
  delay?: number;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay }}
      className="h-full"
    >
      <Card as="div" className="flex h-full items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="flex items-center gap-2 text-sm font-medium text-muted">
            <span className={`size-2 rounded-full ${BG_TONE[tone]}`} aria-hidden />
            {label}
          </span>
          <span className="text-3xl font-semibold tracking-tight">{value}</span>
          {sub ? <span className="text-xs text-muted">{sub}</span> : null}
        </div>
        {chart ? <div className="shrink-0">{chart}</div> : null}
      </Card>
    </motion.div>
  );
}

/** One row of a "worth a look" list: icon, a sentence and an action. */
export function InsightRow({
  icon,
  children,
  action,
  index = 0,
  compact = false,
}: {
  icon: ReactNode;
  children: ReactNode;
  /** The row's one action; a function gets the id of the sentence, to describe the action by it. */
  action?: ReactNode | ((textId: string) => ReactNode);
  index?: number;
  /** A small icon action that stays beside the sentence on a phone too. */
  compact?: boolean;
}) {
  const textId = useId();
  const shownAction = typeof action === 'function' ? action(textId) : action;
  return (
    <motion.li
      layout
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ ...spring, delay: 0.1 + index * 0.05 }}
      className="relative flex items-start gap-3 py-2.5 sm:items-center"
    >
      {icon}
      {compact ? (
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div id={textId} className="min-w-0 flex-1 text-sm leading-snug max-sm:pt-2">
            {children}
          </div>
          {shownAction ? <div className="shrink-0">{shownAction}</div> : null}
        </div>
      ) : (
        // On a phone the action sits under the sentence, so the text keeps the width.
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3">
          <div id={textId} className="min-w-0 flex-1 text-sm leading-snug max-sm:self-stretch max-sm:pt-2">
            {children}
          </div>
          {shownAction ? <div className="-ml-2.5 shrink-0 sm:ml-0">{shownAction}</div> : null}
        </div>
      )}
    </motion.li>
  );
}

export interface InstanceChip {
  id: string;
  name: string;
  /** Product of the instance; left out for a chip that stands for all of them. */
  adapter?: string;
  /** A count worth a look (strikes, waiting titles); replaces the status dot. */
  count?: number;
  /** What the count means, read out and shown on hover ("2 need you"). */
  countLabel?: string;
  tone: ChartTone;
  /** What a warning or critical mark means, read out and shown on hover ("Some indexers are failing"). */
  markLabel?: string;
}

/** Picks one instance of a feature: chips with the service logo and a status dot or count. */
export function InstanceChips({
  label,
  items,
  current,
  onPick,
}: {
  label: string;
  items: InstanceChip[];
  current?: string;
  onPick: (id: string) => void;
}) {
  const group = useId();
  const selected = items.some((i) => i.id === current) ? current : items[0]?.id;
  const [row, fade] = useEdgeFade<HTMLDivElement>(selected, '[aria-checked=true]');
  // A radio group: one tab stop, the arrow keys move and pick.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const edge = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
    if (step === undefined && edge === null) return;
    e.preventDefault();
    const at = items.findIndex((i) => i.id === selected);
    const next = edge ?? (at + step! + items.length) % items.length;
    const id = items[next]!.id;
    onPick(id);
    const chip = e.currentTarget.querySelector<HTMLElement>(`[data-chip="${CSS.escape(id)}"]`);
    chip?.focus();
    chip?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  return (
    // On a phone the chips are one row that scrolls sideways, not three rows above the page.
    <div
      ref={row}
      style={fade}
      role="radiogroup"
      aria-label={label}
      className="-mx-4 -my-1 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
      onKeyDown={onKey}
    >
      {items.map((i) => {
        const active = i.id === current;
        return (
          <button
            key={i.id}
            type="button"
            role="radio"
            data-chip={i.id}
            aria-checked={active}
            tabIndex={i.id === selected ? 0 : -1}
            onClick={() => onPick(i.id)}
            className={`relative flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-h-11 ${
              active
                ? 'border-transparent text-text'
                : 'border-transparent bg-surface-2 text-muted hover:text-text'
            }`}
          >
            {active ? (
              <motion.span
                layoutId={`chips-${group}`}
                // Lighter than the track in dark mode too, so the picked chip stands up, not in.
                className="absolute inset-0 rounded-full bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.25),0_0_0_1px_var(--border)] dark:bg-[color-mix(in_oklab,var(--surface-2),white_12%)]"
                transition={spring}
                aria-hidden
              />
            ) : null}
            <span className="relative flex items-center gap-2">
              {i.adapter ? <ServiceLogo adapter={i.adapter} name={i.adapter} size={16} /> : null}
              <span className="font-medium">{i.name}</span>
              {i.count ? (
                <span
                  className="rounded-full bg-warning-bg px-1.5 text-xs font-semibold text-warning tabular-nums"
                  title={i.countLabel}
                >
                  <span aria-hidden={i.countLabel ? true : undefined}>{i.count}</span>
                  {i.countLabel ? <span className="sr-only">{i.countLabel}</span> : null}
                </span>
              ) : i.tone === 'critical' || i.tone === 'warning' ? (
                // Only a problem gets a mark; a service that is fine needs none.
                <span className="flex items-center" title={i.markLabel}>
                  <span
                    className="size-1.5 rounded-full"
                    style={{ background: toneColor(i.tone) }}
                    aria-hidden
                  />
                  {i.markLabel ? <span className="sr-only">{i.markLabel}</span> : null}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
