// Small charts and widgets for the dashboards. Everything is plain SVG or
// HTML styled with the theme tokens, so both themes work without extra
// colours. Status colours only ever mean status; magnitudes use the accent.
//
// Motion follows the same rules as the rest of the UI: short springy
// entrances (150-600 ms), nothing is hidden while it animates, and the
// reduced-motion setting (system or Wardarr's own) turns all of it off.
import { motion, useReducedMotionConfig } from 'motion/react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useEdgeFade, type Tone } from './ui';

export type ChartTone = Tone | 'accent';

/** The CSS colour of a tone, for SVG fills and strokes. */
export function toneColor(tone: ChartTone): string {
  if (tone === 'neutral') return 'var(--muted)';
  if (tone === 'warning') return 'var(--warning-mark)';
  return `var(--${tone})`;
}

export const BG_TONE: Record<ChartTone, string> = {
  critical: 'bg-critical',
  warning: 'bg-warning-mark',
  info: 'bg-info',
  ok: 'bg-ok',
  neutral: 'bg-muted',
  accent: 'bg-accent',
};

/** A lighter step of a tone, mixed with the card surface (solid, no transparency). */
export function tint(tone: ChartTone, percent: number): string {
  return `color-mix(in oklab, ${toneColor(tone)} ${Math.round(percent)}%, var(--surface))`;
}

/** True when animations should be skipped. */
export function useCalm(): boolean {
  return useReducedMotionConfig() === true;
}

/**
 * Width of an element, updated when it resizes. The chart inside is placed
 * absolutely, so it never props the element open and it can shrink again.
 */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// ------------------------------------------------------------------ tooltip

interface TipState {
  x: number;
  y: number;
  content: ReactNode;
}

/** A tooltip that floats above a point inside a `relative` container. */
function Tip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null;
  // Keep the bubble inside the chart horizontally.
  const left = Math.max(60, Math.min(width - 60, tip.x));
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
      // Kept inside the chart's top edge, so it never covers the card's border.
      style={{ left, top: Math.max(tip.y - 8, 36) }}
    >
      {tip.content}
    </div>
  );
}

// --------------------------------------------------------------------- ring

export interface RingSegment {
  key: string;
  value: number;
  tone: ChartTone;
  label: string;
  /** A step of the tone instead of its full colour, e.g. `tint('accent', 60)`. */
  color?: string;
}

function polar(cx: number, cy: number, r: number, angle: number): [number, number] {
  return [cx + r * Math.sin(angle), cy - r * Math.cos(angle)];
}

function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/**
 * A ring split into segments, drawn clockwise from the top with a small gap
 * between segments. Each segment draws itself in once, one after another.
 */
export function Ring({
  segments,
  size = 148,
  thickness = 12,
  label,
  children,
}: {
  segments: RingSegment[];
  size?: number;
  thickness?: number;
  label: string;
  children?: ReactNode;
}) {
  const calm = useCalm();
  const r = (size - thickness) / 2;
  const c = size / 2;
  const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0);
  const visible = segments.filter((s) => s.value > 0);
  const gap = visible.length > 1 ? 3 / r : 0;
  const starts = visible.map((_, i) =>
    visible.slice(0, i).reduce((sum, x) => sum + (x.value / total) * Math.PI * 2, 0),
  );
  const arcs = visible.map((s, i) => {
    const sweep = (s.value / total) * Math.PI * 2;
    const a0 = (starts[i] ?? 0) + gap / 2;
    const a1 = (starts[i] ?? 0) + sweep - gap / 2;
    // A full single segment needs two arcs; a tiny inset keeps it one path.
    const d = visible.length === 1 ? arcPath(c, c, r, 0, Math.PI * 2 - 0.0001) : arcPath(c, c, r, a0, a1);
    return { ...s, d, i };
  });
  return (
    <div className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
        <circle cx={c} cy={c} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={thickness} />
        {arcs.map((a) => (
          <motion.path
            key={a.key}
            d={a.d}
            fill="none"
            stroke={a.color ?? toneColor(a.tone)}
            strokeWidth={thickness}
            initial={calm ? false : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.5, delay: 0.08 + a.i * 0.06, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <title>{a.label}</title>
          </motion.path>
        ))}
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  );
}

// -------------------------------------------------------------------- gauge

/** A half-circle meter for one value against a limit. */
export function Gauge({
  value,
  max,
  tone = 'accent',
  label,
  size = 168,
  children,
}: {
  value: number;
  max: number;
  tone?: ChartTone;
  label: string;
  size?: number;
  children?: ReactNode;
}) {
  const calm = useCalm();
  const thickness = 12;
  const r = (size - thickness) / 2;
  const c = size / 2;
  const h = c + thickness / 2;
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const d = arcPath(c, c, r, -Math.PI / 2, Math.PI / 2);
  return (
    <div className="relative inline-block shrink-0" style={{ width: size, height: h }}>
      <svg
        width={size}
        height={h}
        viewBox={`0 0 ${size} ${h}`}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
      >
        <path d={d} fill="none" stroke="var(--surface-2)" strokeWidth={thickness} strokeLinecap="round" />
        {share > 0 ? (
          <motion.path
            d={d}
            fill="none"
            stroke={toneColor(tone)}
            strokeWidth={thickness}
            strokeLinecap="round"
            initial={calm ? false : { pathLength: 0 }}
            animate={{ pathLength: share }}
            transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
          />
        ) : null}
      </svg>
      <div className="absolute inset-x-0 bottom-0 flex flex-col items-center text-center">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------- sparkline

/**
 * A small area chart for a recent trend. The last point is marked; hovering
 * shows each point's value.
 */
export function Sparkline({
  values,
  height = 40,
  label,
  format = (n) => String(n),
  pointLabel,
}: {
  values: number[];
  height?: number;
  label: string;
  format?: (n: number) => string;
  pointLabel?: (index: number) => string;
}) {
  const calm = useCalm();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = 5;
  const n = values.length;
  const max = Math.max(1, ...values);
  const x = (i: number) => (n <= 1 ? width - pad : pad + (i / (n - 1)) * (width - pad * 2));
  const y = (v: number) => pad + (1 - v / max) * (height - pad * 2);
  const line = values.map((v, i) => `${i ? 'L' : 'M'} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const area = n > 1 ? `${line} L ${x(n - 1).toFixed(1)} ${height} L ${x(0).toFixed(1)} ${height} Z` : '';
  const last = values[n - 1];
  const hi = hover ?? n - 1;
  return (
    <div
      ref={ref}
      className="relative w-full"
      style={{ height }}
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        if (n < 2 || width === 0) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const i = Math.round(((e.clientX - rect.left - pad) / (width - pad * 2)) * (n - 1));
        setHover(Math.max(0, Math.min(n - 1, i)));
      }}
    >
      {width > 0 && n > 0 ? (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={label}
          className="absolute top-0 left-0 overflow-visible"
        >
          {area ? <path d={area} fill="var(--accent)" fillOpacity={0.1} /> : null}
          {n > 1 ? (
            <motion.path
              d={line}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={calm ? false : { pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
            />
          ) : null}
          {hover !== null ? (
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={height} stroke="var(--border)" strokeWidth={1} />
          ) : null}
          {last !== undefined ? (
            <circle
              cx={x(hi)}
              cy={y(values[hi] ?? 0)}
              r={4}
              fill="var(--accent)"
              stroke="var(--surface)"
              strokeWidth={2}
            />
          ) : null}
        </svg>
      ) : null}
      {hover !== null && values[hover] !== undefined ? (
        <Tip
          width={width}
          tip={{
            x: x(hover),
            y: y(values[hover]),
            content: (
              <>
                <span className="font-semibold tabular-nums">{format(values[hover])}</span>
                {pointLabel ? <span className="ml-1.5 text-muted">{pointLabel(hover)}</span> : null}
              </>
            ),
          }}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ columns

export interface ColumnDatum {
  key: string;
  /** Short label under the axis; only first, middle and last are shown. */
  label: string;
  /** Stacked from the bottom in this order. */
  /** `hatched`: diagonal stripes, a part that differs from the others by more than its colour. */
  parts: Array<{ tone: ChartTone; value: number; label: string; hatched?: boolean }>;
}

/**
 * Columns over time, optionally stacked. Columns grow from the baseline one
 * after another; hovering or focusing a column shows its values.
 */
export function Columns({
  data,
  height = 120,
  label,
  emptyLabel,
  legend = false,
  format = String,
}: {
  data: ColumnDatum[];
  height?: number;
  label: string;
  emptyLabel?: string;
  /** Lists each series with its total below the chart (for two or more series). */
  legend?: boolean;
  /** How a count is written (grouped digits in the language of the page). */
  format?: (n: number) => string;
}) {
  const chart = (
    <ColumnsChart data={data} height={height} label={label} emptyLabel={emptyLabel} format={format} />
  );
  if (!legend) return chart;
  const series = (data[0]?.parts ?? []).map((p, j) => ({
    ...p,
    total: data.reduce((sum, d) => sum + (d.parts[j]?.value ?? 0), 0),
  }));
  return (
    <div className="flex flex-col gap-2">
      {chart}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {series.map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span
              className={`size-2.5 rounded-sm ${s.hatched ? '' : BG_TONE[s.tone]}`}
              style={s.hatched ? { background: stripedFill(toneColor(s.tone), true) } : undefined}
              aria-hidden
            />
            {s.label}
            <span className="text-text tabular-nums">{format(s.total)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ColumnsChart({
  data,
  height,
  label,
  emptyLabel,
  format,
}: {
  data: ColumnDatum[];
  height: number;
  label: string;
  emptyLabel?: string;
  format: (n: number) => string;
}) {
  const calm = useCalm();
  const stripes = useId();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  // One tab stop for the whole chart; the arrow keys move between the columns.
  const [stop, setStop] = useState(0);
  const cols = useRef<Array<SVGGElement | null>>([]);
  const totals = data.map((d) => d.parts.reduce((s, p) => s + p.value, 0));
  const max = Math.max(1, ...totals);
  const n = data.length;
  const axis = 18;
  const top = 6;
  const onKey = (e: ReactKeyboardEvent) => {
    const to =
      e.key === 'ArrowRight'
        ? stop + 1
        : e.key === 'ArrowLeft'
          ? stop - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(n - 1, to));
    setStop(next);
    cols.current[next]?.focus();
  };
  const plot = height - axis - top;
  const band = n ? width / n : 0;
  const bar = Math.max(2, Math.min(24, band - 3));
  const empty = totals.every((t) => t === 0);
  const ticks = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : data.map((_, i) => i);
  return (
    <div ref={ref} className="relative w-full" style={{ height }} onPointerLeave={() => setHover(null)}>
      {width > 0 ? (
        <svg
          width={width}
          height={height}
          role="group"
          aria-label={label}
          className="absolute top-0 left-0"
          onKeyDown={onKey}
        >
          <defs>
            <pattern
              id={stripes}
              width={6}
              height={6}
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1={0} y1={0} x2={0} y2={6} strokeWidth={2.5} style={{ stroke: 'var(--surface)' }} />
            </pattern>
          </defs>
          <line
            x1={0}
            x2={width}
            y1={top + plot + 0.5}
            y2={top + plot + 0.5}
            stroke="var(--border)"
            strokeWidth={1}
          />
          {data.map((d, i) => {
            const cx = band * i + band / 2;
            let y = top + plot;
            const parts = d.parts.filter((p) => p.value > 0);
            return (
              <g
                key={d.key}
                ref={(el) => {
                  cols.current[i] = el;
                }}
                tabIndex={i === stop ? 0 : -1}
                role="img"
                aria-label={`${d.label}: ${parts.map((p) => `${p.label} ${format(p.value)}`).join(', ') || 0}`}
                onPointerEnter={() => setHover(i)}
                onFocus={() => {
                  setHover(i);
                  setStop(i);
                }}
                onBlur={() => setHover(null)}
                className="outline-none"
              >
                <rect x={band * i} y={top} width={band} height={plot} fill="transparent" />
                {hover === i ? (
                  <rect
                    x={cx - bar / 2 - 3}
                    y={top}
                    width={bar + 6}
                    height={plot}
                    rx={6}
                    fill="var(--surface-2)"
                  />
                ) : null}
                <motion.g
                  style={{ originY: 1, transformBox: 'fill-box' }}
                  initial={calm ? false : { scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 26, delay: 0.1 + i * 0.015 }}
                >
                  {parts.map((p, j) => {
                    const gap = j > 0 ? 2 : 0;
                    // A small part (one failed job) still shows: at least 3px above its gap.
                    const h = Math.max(3 + gap, (p.value / max) * plot);
                    y -= h;
                    const isTop = j === parts.length - 1;
                    const d = roundedTop(
                      cx - bar / 2,
                      y,
                      bar,
                      h - gap,
                      isTop ? Math.min(4, bar / 2, h / 2) : 0,
                    );
                    return (
                      <g key={j}>
                        <path d={d} fill={toneColor(p.tone)} />
                        {p.hatched ? <path d={d} fill={`url(#${stripes})`} /> : null}
                      </g>
                    );
                  })}
                </motion.g>
              </g>
            );
          })}
          {ticks.map((i) => {
            const d = data[i];
            if (!d) return null;
            const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
            const tx = i === 0 ? 0 : i === n - 1 ? width : band * i + band / 2;
            return (
              <text key={d.key} x={tx} y={height - 4} fontSize={12} textAnchor={anchor} fill="var(--muted)">
                {d.label}
              </text>
            );
          })}
        </svg>
      ) : null}
      {empty && emptyLabel ? (
        <p className="absolute inset-x-0 top-1/3 text-center text-sm text-muted">{emptyLabel}</p>
      ) : null}
      {hover !== null && data[hover] ? (
        <Tip
          width={width}
          tip={{
            x: band * hover + band / 2,
            y: top + plot - ((totals[hover] ?? 0) / max) * plot,
            content: (
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">{data[hover].label}</span>
                {data[hover].parts.map((p) => (
                  <span key={p.label} className="flex items-center gap-1.5">
                    <span className={`size-2 rounded-full ${BG_TONE[p.tone]}`} aria-hidden />
                    <span className="text-muted">{p.label}</span>
                    <span className="ml-auto pl-2 tabular-nums">{format(p.value)}</span>
                  </span>
                ))}
              </span>
            ),
          }}
        />
      ) : null}
    </div>
  );
}

/** A rectangle with rounded top corners only, square at the baseline. */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0) return '';
  const rr = Math.min(r, h);
  return `M ${x} ${y + h} V ${y + rr} Q ${x} ${y} ${x + rr} ${y} H ${x + w - rr} Q ${x + w} ${y} ${x + w} ${y + rr} V ${y + h} Z`;
}

// ------------------------------------------------------------ segment bar

export interface Segment {
  key: string;
  label: string;
  value: number;
  tone: ChartTone;
  /** Opacity for steps of one hue (sequential), 0-1. */
  shade?: number;
  /**
   * Stripes over the colour: a part that differs from its neighbour by more than lightness. `true` is
   * the usual forward stripe; `'back'` and `'wide'` are other looks, so parts of one bar that are all
   * hatched can be told apart by pattern, not only by their place in the legend.
   */
  hatched?: boolean | 'back' | 'wide';
}

/** A part's fill: its colour, or its colour striped. */
export function stripedFill(color: string, hatched?: boolean | 'back' | 'wide'): string {
  if (!hatched) return color;
  const angle = hatched === 'back' ? -45 : 45;
  const step = hatched === 'wide' ? 6 : 3;
  return `repeating-linear-gradient(${angle}deg, ${color} 0 ${step}px, color-mix(in srgb, var(--surface) 70%, ${color}) ${step}px ${step * 2}px)`;
}

/**
 * One whole split into parts. `tall` prints each part's share on it where it
 * fits and shows a legend below; the thin bar leaves the numbers to the text
 * around it.
 */
export function SegmentBar({
  segments,
  label,
  tall = false,
  legend = tall,
  format = (n) => String(n),
  onSelect,
  numbers = true,
  percent = (share) => `${Math.round(share * 100)} %`,
}: {
  segments: Segment[];
  label: string;
  tall?: boolean;
  legend?: boolean;
  /** Prints each wide part's share in it; off where a legend beside the bar already says the numbers. */
  numbers?: boolean;
  format?: (n: number) => string;
  /** A share (0 to 1) as text, in the reader's language. */
  percent?: (share: number) => string;
  /** Makes every part (and its legend entry) a button, for example to list its items. */
  onSelect?: (key: string) => void;
}) {
  const calm = useCalm();
  const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0);
  const parts = segments.filter((s) => s.value > 0);
  const summary = parts.map((s) => `${s.label} ${format(s.value)}`).join(', ');
  const Part = onSelect ? motion.button : motion.div;
  return (
    <div className="flex flex-col gap-2">
      <div
        className={`flex w-full gap-0.5 ${onSelect ? '' : 'overflow-hidden'} ${tall ? 'h-7 rounded-md' : 'h-2 rounded-full'} bg-surface-2`}
        role={onSelect ? 'group' : 'img'}
        aria-label={`${label}: ${summary}`}
      >
        {total > 0
          ? parts.map((s, i) => {
              const share = s.value / total;
              const text = `${s.label}: ${format(s.value)} (${percent(share)})`;
              return (
                <Part
                  key={s.key}
                  title={text}
                  {...(onSelect
                    ? { type: 'button' as const, 'aria-label': text, onClick: () => onSelect(s.key) }
                    : {})}
                  className={`flex h-full min-w-1 items-center overflow-hidden ${tall ? 'rounded-[4px] px-2' : ''} ${onSelect ? 'cursor-pointer transition-[filter] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none' : ''}`}
                  style={{
                    flexGrow: share,
                    flexBasis: 0,
                    background: stripedFill(tint(s.tone, (s.shade ?? 1) * 100), s.hatched),
                  }}
                  initial={calm ? false : { scaleX: 0, originX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: 0.45, delay: 0.05 + i * 0.05, ease: [0.2, 0.8, 0.2, 1] }}
                >
                  {tall && numbers && share >= 0.1 && !s.hatched ? (
                    <span
                      className={`text-xs font-semibold tabular-nums ${(s.shade ?? 1) < 0.55 ? 'text-text' : 'text-accent-contrast'}`}
                    >
                      {percent(share)}
                    </span>
                  ) : null}
                </Part>
              );
            })
          : null}
      </div>
      {legend ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {parts.map((s) => {
            const body = (
              <>
                <span
                  className="size-2.5 shrink-0 rounded-sm"
                  style={{ background: stripedFill(tint(s.tone, (s.shade ?? 1) * 100), s.hatched) }}
                  aria-hidden
                />
                {/* A long name wraps under its swatch instead of pushing the item out of the card. */}
                <span className="min-w-0 break-words">{s.label}</span>
                <span className="shrink-0 text-text tabular-nums">{format(s.value)}</span>
              </>
            );
            return (
              <li key={s.key} className="flex max-w-full min-w-0 items-center gap-1.5">
                {onSelect ? (
                  <button
                    type="button"
                    onClick={() => onSelect(s.key)}
                    className="-mx-1 flex min-w-0 items-center gap-1.5 rounded px-1 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                  >
                    {body}
                  </button>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ heatmap

/** Opacity steps for the sequential accent scale, light to dark. */
const STEPS = [0.22, 0.38, 0.55, 0.76, 1];

/**
 * A grid of counts (rows × columns), darker for more. Each cell names its
 * value on hover and focus.
 */
export function Heatmap({
  rows,
  columns,
  values,
  label,
  cellLabel,
  unseen,
  unseenLegend,
  columnTicks,
  less,
  more,
  caption,
  summary,
  labelWidth = '2.25rem',
  stacked = false,
  minCell = 0,
}: {
  rows: string[];
  columns: number;
  /** A cell that is null was never observed: it is not a zero, and `unseen` says so. */
  values: Array<Array<number | null>>;
  label: string;
  cellLabel: (row: number, col: number, value: number) => string;
  unseen?: (row: number, col: number) => string;
  /** The legend's name for a cell that was never observed (drawn as a dashed outline with no fill). */
  unseenLegend?: string;
  /** Tick positions in columns; `columns` itself marks the right edge. */
  columnTicks: Array<[number, string]>;
  less: string;
  more: string;
  /** What the column axis counts, e.g. "Hour of day", said under the ticks. */
  caption?: string;
  /** One sentence with the answer ("Busiest: Sun 20:00"), read before the cells. */
  summary?: string;
  /** Width of the row names, for rows named by more than a weekday (a server). */
  labelWidth?: string;
  /** The row name above its cells instead of beside them, for a narrow screen. */
  stacked?: boolean;
  /** Narrowest a cell may get, in px; a wider map than the card scrolls sideways. */
  minCell?: number;
}) {
  const calm = useCalm();
  const lead = stacked ? '' : `${labelWidth} `;
  const max = Math.max(0, ...values.flat().map((v) => v ?? 0));
  const step = (v: number) =>
    v <= 0 || max === 0 ? -1 : Math.min(STEPS.length - 1, Math.floor((v / max) * STEPS.length - 1e-9));
  // One tab stop for the whole map, as in Columns; the arrow keys move between the cells, and the
  // value of the cell under the pointer or focus is said in the line below.
  const [stop, setStop] = useState<[number, number]>([0, 0]);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const cells = useRef<Array<HTMLSpanElement | null>>([]);
  const onKey = (e: ReactKeyboardEvent) => {
    const [r, c] = stop;
    const to: [number, number] | null =
      e.key === 'ArrowRight'
        ? [r, c + 1]
        : e.key === 'ArrowLeft'
          ? [r, c - 1]
          : e.key === 'ArrowDown'
            ? [r + 1, c]
            : e.key === 'ArrowUp'
              ? [r - 1, c]
              : e.key === 'Home'
                ? [r, 0]
                : e.key === 'End'
                  ? [r, columns - 1]
                  : null;
    if (!to) return;
    e.preventDefault();
    const next: [number, number] = [
      Math.max(0, Math.min(rows.length - 1, to[0])),
      Math.max(0, Math.min(columns - 1, to[1])),
    ];
    setStop(next);
    cells.current[next[0] * columns + next[1]]?.focus();
  };
  const labelOf = (r: number, c: number) => {
    const v = values[r]?.[c] ?? null;
    return v === null && unseen ? unseen(r, c) : cellLabel(r, c, v ?? 0);
  };
  const shown = hover ? labelOf(hover[0], hover[1]) : null;
  return (
    <div className="flex flex-col gap-2">
      {summary ? <p className="text-sm">{summary}</p> : null}
      <div className={minCell ? 'overflow-x-auto' : undefined}>
        <div
          role="group"
          aria-label={label}
          onKeyDown={onKey}
          onPointerLeave={() => setHover(null)}
          className={`grid items-center ${stacked ? 'gap-x-0.5 gap-y-1' : 'gap-[3px]'}`}
          style={{ gridTemplateColumns: `${lead}repeat(${columns}, minmax(${minCell}px, 1fr))` }}
        >
          {rows.map((name, r) => (
            <div key={name} className="contents">
              <span
                className={`truncate pr-1 text-xs text-muted ${stacked ? `col-span-full ${r > 0 ? 'mt-1' : ''}` : ''}`}
                aria-hidden
                title={name}
              >
                {name}
              </span>
              {Array.from({ length: columns }, (_, c) => {
                const seen = values[r]?.[c] !== null && values[r]?.[c] !== undefined;
                const s = seen ? step(values[r]![c]!) : -1;
                const on = hover?.[0] === r && hover[1] === c;
                return (
                  <motion.span
                    key={c}
                    ref={(el) => {
                      cells.current[r * columns + c] = el;
                    }}
                    role="img"
                    aria-label={labelOf(r, c)}
                    tabIndex={stop[0] === r && stop[1] === c ? 0 : -1}
                    onPointerEnter={() => setHover([r, c])}
                    onFocus={() => {
                      setHover([r, c]);
                      setStop([r, c]);
                    }}
                    onBlur={() => setHover(null)}
                    // A low, wide cell: the map stays a secondary block on a wide card.
                    className={`h-3.5 rounded-[3px] outline-none sm:h-4 ${seen ? (s < 0 ? 'bg-surface-2' : '') : 'border border-dashed border-muted'} ${
                      on ? 'ring-2 ring-text ring-offset-1 ring-offset-surface' : ''
                    } focus-visible:ring-2 focus-visible:ring-accent`}
                    style={s < 0 ? undefined : { background: tint('accent', (STEPS[s] ?? 1) * 100) }}
                    initial={calm ? false : { scale: 0.4 }}
                    animate={{ scale: 1 }}
                    transition={{ type: 'spring', stiffness: 380, damping: 24, delay: (r + c) * 0.006 }}
                  />
                );
              })}
            </div>
          ))}
          {stacked ? null : <span />}
          <div
            className={`relative col-span-full h-5 ${stacked ? 'col-start-1' : 'col-start-2'}`}
            aria-hidden
          >
            {columnTicks.map(([c, text]) => (
              <span
                key={c}
                className={`absolute text-xs whitespace-nowrap text-muted tabular-nums ${c >= columns ? '-translate-x-full' : ''}`}
                style={{ left: `${(c / columns) * 100}%` }}
              >
                {text}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1 text-xs text-muted">
        {/* The hovered or focused cell's value; the caption when there is none. */}
        <span
          className="mr-auto min-h-4 text-text tabular-nums"
          style={{ paddingLeft: stacked ? 0 : labelWidth }}
          aria-hidden
        >
          {shown ?? <span className="text-muted">{caption}</span>}
        </span>
        {unseenLegend && values.some((row) => row.some((v) => v === null)) ? (
          <span className="flex items-center gap-1.5" aria-hidden>
            <span className="size-2.5 rounded-[3px] border border-dashed border-muted" />
            {unseenLegend}
          </span>
        ) : null}
        <span className="flex items-center gap-1.5" aria-hidden>
          {less}
          {STEPS.map((o) => (
            <span
              key={o}
              className="size-2.5 rounded-[3px]"
              style={{ background: tint('accent', o * 100) }}
            />
          ))}
          {more}
        </span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- small pieces

/** A dot that pulses softly while something is live. */
export function LiveDot({ tone = 'ok', label }: { tone?: ChartTone; label: string }) {
  return (
    <span className="relative inline-flex size-2.5 shrink-0" role="img" aria-label={label}>
      <span className={`live-pulse absolute inset-0 rounded-full ${BG_TONE[tone]}`} aria-hidden />
      <span className={`relative size-2.5 rounded-full ${BG_TONE[tone]}`} aria-hidden />
    </span>
  );
}

/** A small ring for a share, e.g. the progress of a download. */
export function ProgressRing({
  value,
  size = 36,
  stroke = 4,
  tone = 'accent',
  label,
  children,
}: {
  value: number;
  size?: number;
  stroke?: number;
  tone?: ChartTone;
  label: string;
  children?: ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const share = Math.max(0, Math.min(1, value));
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        className="-rotate-90"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--surface-2)"
          strokeWidth={stroke}
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={toneColor(tone)}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={false}
          animate={{ strokeDashoffset: c * (1 - share) }}
          transition={{ duration: 0.6, ease: 'easeOut' }}
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-[11px] font-semibold tabular-nums">
        {children}
      </span>
    </span>
  );
}

/** A horizontal bar for one value against the largest in a list. */
export function BarRow({
  label,
  value,
  max,
  display,
  tone = 'accent',
  delay = 0,
  stack = false,
}: {
  label: ReactNode;
  value: number;
  max: number;
  display: ReactNode;
  tone?: ChartTone;
  delay?: number;
  /** A long label and a long value: one above the other on a phone, side by side from `sm`. */
  stack?: boolean;
}) {
  const calm = useCalm();
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    // Relative: a link in the label may cover the whole row (see ROW_TARGET).
    <div className="relative flex flex-col gap-1">
      <div
        className={`flex justify-between gap-x-3 text-sm ${stack ? 'flex-col gap-y-0.5 sm:flex-row sm:items-baseline' : 'items-baseline'}`}
      >
        <span className="min-w-0 truncate">{label}</span>
        <span className="text-xs text-muted tabular-nums">{display}</span>
      </div>
      <div className="h-2 w-full rounded-full bg-surface-2">
        <motion.div
          className={`h-full rounded-full ${BG_TONE[tone]}`}
          style={{ width: `${share * 100}%`, originX: 0 }}
          initial={calm ? false : { scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: 0.5, delay, ease: [0.2, 0.8, 0.2, 1] }}
        />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ funnel

export interface FunnelStage {
  key: string;
  label: string;
  value: number;
  tone: ChartTone;
}

/**
 * Stages that narrow like a funnel (downloads → strikes → removals). Every
 * bar is centred and sized against the first stage.
 */
export function Funnel({ stages, label }: { stages: FunnelStage[]; label: string }) {
  const calm = useCalm();
  const top = stages[0]?.value ?? 0;
  return (
    <ol className="flex flex-col gap-2.5" aria-label={label}>
      {stages.map((s, i) => {
        const share = top > 0 ? Math.min(1, s.value / top) : 0;
        return (
          <li key={s.key} className="grid grid-cols-[minmax(0,9rem)_1fr_2.5rem] items-center gap-3 text-sm">
            <span className="truncate text-muted">{s.label}</span>
            <span className="flex h-7 justify-center rounded-lg bg-surface-2">
              <motion.span
                className="h-full rounded-lg"
                style={{
                  width: s.value > 0 ? `${Math.max(8, share * 100)}%` : 0,
                  background: toneColor(s.tone),
                }}
                initial={calm ? false : { scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ type: 'spring', stiffness: 260, damping: 26, delay: 0.1 + i * 0.12 }}
              />
            </span>
            <span className="text-right text-lg font-semibold tabular-nums">{s.value}</span>
          </li>
        );
      })}
    </ol>
  );
}

// --------------------------------------------------------------- dot strip

export interface StripDot {
  value: number;
  tone: ChartTone;
  /** Ring only: a bound, not a measurement. Tells apart without colour. */
  hollow?: boolean;
  /** What the dot is, read out on focus, hover or tap. */
  label: string;
}

/**
 * Single measurements on one axis, one dot each: where they bunch up is the
 * answer (new streams showing after 1 s or after 20 s). A square-root scale
 * keeps small values apart without hiding large ones; the caller says so in
 * `note`. One tab stop, the arrow keys move between the dots from left to
 * right, and a line under the axis reads out the dot that is pointed at,
 * focused or tapped. On touch screens each dot is a 44 px target.
 */
export function DotStrip({
  dots: given,
  max,
  ticks,
  label,
  note,
}: {
  dots: StripDot[];
  max: number;
  ticks: Array<{ value: number; label: string }>;
  label: string;
  note?: string;
}) {
  const calm = useCalm();
  const [active, setActive] = useState<number | null>(null);
  const [stopAt, setStop] = useState(0);
  const marks = useRef<Array<HTMLSpanElement | null>>([]);
  const at = (v: number) => `${Math.sqrt(Math.max(0, Math.min(v, max)) / max) * 100}%`;
  // In axis order, so the arrow keys move the way the dots lie.
  const dots = [...given].sort((a, b) => a.value - b.value);
  const n = dots.length;
  // Fewer dots than before: the tab stop stays on one that exists.
  const stop = Math.max(0, Math.min(stopAt, n - 1));
  const onKey = (e: ReactKeyboardEvent) => {
    const to =
      e.key === 'ArrowRight'
        ? stop + 1
        : e.key === 'ArrowLeft'
          ? stop - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(n - 1, to));
    setStop(next);
    marks.current[next]?.focus();
  };
  return (
    <div className="flex flex-col gap-1">
      <div
        role="group"
        aria-label={label}
        className="relative mx-2 h-7"
        onKeyDown={onKey}
        // A tap's readout stays until the next tap: touch "leaves" right after it.
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setActive(null);
        }}
      >
        <span className="absolute inset-x-0 top-1/2 h-px bg-border" aria-hidden />
        {dots.map((d, i) => (
          <motion.span
            key={i}
            ref={(el) => {
              marks.current[i] = el;
            }}
            role="img"
            aria-label={d.label}
            tabIndex={i === stop ? 0 : -1}
            onPointerEnter={() => setActive(i)}
            onPointerDown={() => setActive(i)}
            onFocus={() => {
              setActive(i);
              setStop(i);
            }}
            onBlur={() => setActive(null)}
            // The target is transparent and larger on touch screens; the dot inside is what shows.
            className={`group absolute top-1/2 grid size-3.5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full outline-none pointer-coarse:size-11 ${
              active === i ? 'z-10' : ''
            }`}
            style={{ left: at(d.value) }}
            initial={calm ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.25, delay: Math.min(i, 19) * 0.03 }}
          >
            {/* The surface ring keeps overlapping dots apart; hollow ones are a ring of their tone. */}
            <span
              className={`size-3.5 rounded-full ring-2 ring-surface group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent ${
                d.hollow ? 'border-2 bg-surface' : BG_TONE[d.tone]
              } ${active === i ? 'scale-125' : ''}`}
              style={d.hollow ? { borderColor: toneColor(d.tone) } : undefined}
            />
          </motion.span>
        ))}
      </div>
      <div className="relative mx-2 h-4 text-xs text-muted tabular-nums" aria-hidden>
        {ticks.map((tk, i) => (
          <span
            key={tk.value}
            className={`absolute whitespace-nowrap ${i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`}
            style={{ left: at(tk.value) }}
          >
            {tk.label}
          </span>
        ))}
      </div>
      {/* The readout: screen readers already hear the focused dot's label. */}
      <p className="min-h-5 text-xs" aria-hidden>
        {active !== null && dots[active] ? (
          dots[active].label
        ) : note ? (
          <span className="text-muted">{note}</span>
        ) : null}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- coverage

/** A small tick that marks the chosen one (a state is never shown by the accent ring, which is for keyboard focus). */
function Check() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

export interface CoverageRow {
  key: string;
  label: string;
  /** How far back the data reaches; null when there is none yet. */
  days: number | null;
  /** What this reach allows, in a sentence. */
  text: string;
  selected?: boolean;
  /** Too little to judge anything (no plays, or almost none match): the bar is drawn dashed, not filled. */
  thin?: boolean;
}

/**
 * How far back each source reaches, as a bar per source against the periods a
 * report needs (the ticks). A filled dot on a tick says the bar got there, a hollow one
 * that it did not (no colour: a healthy state carries none). A source that is too thin to
 * judge has a dashed bar. The sentence under every bar says the same in words, so nothing
 * depends on the picture; with `onSelect` a row is a button that picks that source (an open
 * circle says it can be picked, a tick that it is).
 */
export function CoverageStrip({
  rows,
  marks,
  max,
  label,
  markLabel,
  onSelect,
}: {
  rows: CoverageRow[];
  marks: number[];
  max: number;
  label: string;
  /** The text of a tick, for example "180 d". */
  markLabel: (days: number) => string;
  onSelect?: (key: string) => void;
}) {
  const at = (d: number) => `${Math.min(100, (d / max) * 100)}%`;
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-3">
      {/* The ticks sit above the bars, on the same scale as the track. */}
      <div className="grid gap-x-4 sm:grid-cols-[minmax(0,9rem)_1fr]" aria-hidden>
        <span className="hidden sm:block" />
        <div className="relative h-4 text-xs text-muted tabular-nums">
          {marks.map((d, i) => (
            <span
              key={d}
              className={`absolute whitespace-nowrap ${i === marks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`}
              style={{ left: at(d) }}
            >
              {markLabel(d)}
            </span>
          ))}
        </div>
      </div>
      {rows.map((r) => {
        const Row = onSelect ? 'button' : 'div';
        return (
          <Row
            key={r.key}
            {...(onSelect
              ? {
                  type: 'button' as const,
                  'aria-pressed': !!r.selected,
                  onClick: () => onSelect(r.key),
                }
              : {})}
            className={`-mx-2 grid gap-x-4 gap-y-1.5 rounded-lg px-2 py-1.5 text-left sm:grid-cols-[minmax(0,9rem)_1fr] ${
              onSelect
                ? 'cursor-pointer hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11'
                : ''
            } ${r.selected ? 'bg-surface-2' : ''}`}
          >
            <span
              className={`flex min-w-0 items-center gap-1.5 text-sm ${r.selected ? 'font-semibold' : 'font-medium'}`}
            >
              {r.selected ? (
                <Check />
              ) : onSelect ? (
                <span className="size-3.5 shrink-0 rounded-full border border-muted" aria-hidden />
              ) : null}
              <span className="truncate">{r.label}</span>
            </span>
            <span className="flex min-w-0 flex-col gap-1.5">
              <svg className="block h-3 w-full overflow-visible" aria-hidden>
                <rect width="100%" height="12" rx="6" style={{ fill: 'var(--surface-2)' }} />
                {r.days === null || r.thin ? (
                  <rect
                    x="0.75"
                    y="0.75"
                    width={r.days === null ? '100%' : at(r.days)}
                    height="10.5"
                    rx="5"
                    fill="none"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                    style={{ stroke: r.days === null ? 'var(--border)' : 'var(--muted)' }}
                  />
                ) : (
                  <rect width={at(r.days)} height="12" rx="6" style={{ fill: 'var(--accent)' }} />
                )}
                {marks.map((d) => {
                  const reached = r.days !== null && !r.thin && r.days >= d;
                  return (
                    <circle
                      key={d}
                      cx={at(d)}
                      cy="6"
                      r="4.25"
                      strokeWidth="2"
                      style={
                        reached
                          ? { fill: 'var(--text)', stroke: 'var(--surface)' }
                          : { fill: 'var(--surface)', stroke: 'var(--muted)' }
                      }
                    />
                  );
                })}
              </svg>
              <span className="text-xs text-muted">{r.text}</span>
            </span>
          </Row>
        );
      })}
    </div>
  );
}

// ----------------------------------------------------------------- treemap

export interface TreemapItem {
  key: string;
  label: string;
  value: number;
  /** How many titles it holds. */
  count: number;
}

/**
 * Tiles differ by more than a shade: each has its own step of the accent and its own hatch, so two
 * neighbours are told apart without colour. A tile's name sits on a chip of the card's own surface, so
 * the text is the page's text colour on the page's surface (the same contrast as any text) whatever
 * the tile under it looks like.
 */
const TILE_STEPS = [62, 40, 52, 34, 46, 30];
const HATCHES = ['none', 'stripes', 'dots', 'grid'] as const;
/** Parts under this share of the whole are not drawn (a sliver cannot hold a name or a finger); the legend lists them. */
const MIN_SHARE = 0.03;
/** A tile this wide holds its second line as well as its name. */
const WIDE_TILE = 120;
/** The width of a character of the chip's text, near enough to cut a name that does not fit. */
const CHAR_W = 7.4;

interface Tile {
  item: TreemapItem;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Splits a rectangle between items (largest first) into two halves of about equal weight, again and again. */
function tiles(items: TreemapItem[], x: number, y: number, w: number, h: number): Tile[] {
  if (items.length === 0) return [];
  if (items.length === 1) return [{ item: items[0]!, x, y, w, h }];
  const total = items.reduce((s, i) => s + i.value, 0);
  let cut = 1;
  let acc = items[0]!.value;
  while (cut < items.length - 1 && acc + items[cut]!.value <= total / 2) acc += items[cut++]!.value;
  const share = acc / total;
  const [a, b] = [items.slice(0, cut), items.slice(cut)];
  return w >= h
    ? [...tiles(a, x, y, w * share, h), ...tiles(b, x + w * share, y, w * (1 - share), h)]
    : [...tiles(a, x, y, w, h * share), ...tiles(b, x, y + h * share, w, h * (1 - share))];
}

/** Most tiles drawn; the rest are folded into one "other" tile that is not a choice. */
const MAX_TILES = 6;

/**
 * Area for share, drawn as SVG: one tile per part, the biggest first, at most six (the rest fold into
 * "other"; parts too small to draw are only in the legend). Under it a legend names every part with its
 * number of titles, each a button doing what its tile does: tiles too small for a label (or a finger)
 * lose nothing. `pressed` is the part the list is filtered by. Parts without a value are left out.
 */
export function Treemap({
  items,
  label,
  otherLabel,
  pressed,
  height = 220,
  short,
  legend,
  describe,
  onSelect,
}: {
  items: TreemapItem[];
  label: string;
  /** The name of the folded tile; without it nothing is folded. */
  otherLabel?: string;
  /** The key of the part that is chosen now. */
  pressed?: string;
  height?: number;
  /** A tile's second line: the size and share of a part. */
  short: (value: number) => string;
  /** The legend's line after the name: how many titles. */
  legend: (count: number) => string;
  /** The whole description of a part, for readers that cannot see the tile. */
  describe: (item: TreemapItem) => string;
  onSelect?: (key: string) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const uid = useId().replace(/:/g, '');
  const all = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value);
  const parts =
    otherLabel && all.length > MAX_TILES
      ? [
          ...all.slice(0, MAX_TILES - 1),
          {
            key: '\u0000other',
            label: otherLabel,
            value: all.slice(MAX_TILES - 1).reduce((n, i) => n + i.value, 0),
            count: all.slice(MAX_TILES - 1).reduce((n, i) => n + i.count, 0),
          },
        ]
      : all;
  const sum = parts.reduce((n, i) => n + i.value, 0);
  const drawn = parts.filter((i) => i.value / sum >= MIN_SHARE);
  const laid = width > 0 ? tiles(drawn, 0, 0, width, height) : [];
  const stepOf = (key: string) => drawn.findIndex((i) => i.key === key);
  const choice = (key: string) => !!onSelect && key !== '\u0000other';
  const hatch = (i: number) => HATCHES[i % HATCHES.length]!;
  return (
    <div className="flex flex-col gap-3">
      <div ref={ref} className="w-full" style={{ height }}>
        <svg
          width={width}
          height={height}
          role="group"
          aria-label={label}
          className="block overflow-hidden rounded-md"
        >
          <defs>
            <pattern
              id={`${uid}-stripes`}
              width="8"
              height="8"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="3" height="8" fill="var(--surface)" opacity="0.35" />
            </pattern>
            <pattern id={`${uid}-dots`} width="8" height="8" patternUnits="userSpaceOnUse">
              <circle cx="4" cy="4" r="1.6" fill="var(--surface)" opacity="0.45" />
            </pattern>
            <pattern id={`${uid}-grid`} width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M10 0H0V10" fill="none" stroke="var(--surface)" strokeWidth="1.5" opacity="0.4" />
            </pattern>
          </defs>
          {laid.map(({ item, x, y, w, h }) => {
            const i = stepOf(item.key);
            const on = pressed === item.key;
            const text = describe(item);
            const name = `${on ? '✓ ' : ''}${item.label}`;
            const second = short(item.value);
            const wide = w >= WIDE_TILE && h >= 56;
            const fits = w >= 56 && h >= 34;
            const room = Math.floor((w - 24) / CHAR_W);
            const shown = name.length > room ? `${name.slice(0, Math.max(1, room - 1))}…` : name;
            const lines = wide ? 2 : 1;
            const chipW = Math.min(
              w - 12,
              Math.max(shown.length, wide ? Math.min(second.length, room) : 0) * CHAR_W + 14,
            );
            const chipH = lines === 2 ? 40 : 24;
            const body = (
              <>
                <title>{text}</title>
                <rect
                  x={x + 1}
                  y={y + 1}
                  width={Math.max(0, w - 2)}
                  height={Math.max(0, h - 2)}
                  rx="4"
                  style={{ fill: tint('accent', TILE_STEPS[i % TILE_STEPS.length]!) }}
                />
                {hatch(i) !== 'none' ? (
                  <rect
                    x={x + 1}
                    y={y + 1}
                    width={Math.max(0, w - 2)}
                    height={Math.max(0, h - 2)}
                    rx="4"
                    fill={`url(#${uid}-${hatch(i)})`}
                  />
                ) : null}
                {fits ? (
                  <>
                    <rect
                      x={x + 6}
                      y={y + h - 6 - chipH}
                      width={Math.max(0, chipW)}
                      height={chipH}
                      rx="4"
                      style={{ fill: 'var(--surface)' }}
                      opacity="0.94"
                    />
                    <text
                      x={x + 13}
                      y={y + h - 6 - chipH + (lines === 2 ? 16 : 16)}
                      fontSize="13"
                      fontWeight={on ? 700 : 600}
                      style={{ fill: 'var(--text)' }}
                    >
                      {shown}
                    </text>
                    {lines === 2 ? (
                      <text
                        x={x + 13}
                        y={y + h - 6 - chipH + 32}
                        fontSize="12"
                        style={{ fill: 'var(--text)' }}
                        className="tabular-nums"
                      >
                        {second.length > room ? `${second.slice(0, Math.max(1, room - 1))}…` : second}
                      </text>
                    ) : null}
                  </>
                ) : null}
              </>
            );
            return choice(item.key) ? (
              <g
                key={item.key}
                role="button"
                aria-label={text}
                aria-pressed={on}
                // The legend below is the way in for the keyboard and for a finger.
                tabIndex={-1}
                className="cursor-pointer outline-none hover:opacity-90"
                onClick={() => onSelect?.(item.key)}
              >
                {body}
              </g>
            ) : (
              <g key={item.key} role="img" aria-label={text}>
                {body}
              </g>
            );
          })}
        </svg>
      </div>
      <ul className="flex flex-col gap-0.5 text-sm">
        {parts.map((item) => {
          const i = stepOf(item.key);
          const small = i < 0;
          const body = (
            <>
              <svg width="14" height="14" className="shrink-0" aria-hidden>
                <rect
                  width="14"
                  height="14"
                  rx="3"
                  style={{
                    fill: small ? 'var(--surface)' : tint('accent', TILE_STEPS[i % TILE_STEPS.length]!),
                    stroke: 'var(--muted)',
                  }}
                  strokeWidth="1"
                  strokeDasharray={small ? '2 2' : undefined}
                />
                {!small && hatch(i) !== 'none' ? (
                  <rect width="14" height="14" rx="3" fill={`url(#${uid}-${hatch(i)})`} />
                ) : null}
              </svg>
              <span className="min-w-0 flex-1">
                <span className={pressed === item.key ? 'font-semibold' : 'font-medium'}>{item.label}</span>
                <span className="text-muted">
                  {' · '}
                  {legend(item.count)}
                  {/* A part too small to draw carries its figures here. */}
                  {small ? ` · ${short(item.value)}` : ''}
                </span>
              </span>
              {pressed === item.key ? <Check /> : null}
            </>
          );
          return (
            <li key={item.key}>
              {choice(item.key) ? (
                <button
                  type="button"
                  aria-pressed={pressed === item.key}
                  onClick={() => onSelect?.(item.key)}
                  className={`-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 ${pressed === item.key ? 'bg-surface-2' : ''}`}
                >
                  {body}
                </button>
              ) : (
                <div className="-mx-2 flex items-center gap-2 px-2 py-1 pointer-coarse:min-h-11">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// --------------------------------------------------------- session timeline

export interface TimelineSample {
  /** Whole minutes since 1970. */
  minute: number;
  /** Bit rate sent in that minute; null when paused or the server did not say. */
  kbps: number | null;
  /** 0 playing, 1 paused, 2 buffering. */
  state: 0 | 1 | 2;
  /** 0 direct play, 1 direct stream, 2 audio converted, 3 video converted; null when not said. */
  method: number | null;
}

export interface TimelineMark {
  minute: number;
  kind: 'switch' | 'buffering' | 'paused';
  /** Read out with the marker, and listed for screen readers. */
  label: string;
}

/**
 * How a stream was delivered, drawn in one neutral colour with four shapes, so no two ways
 * depend on hue or lightness: direct play is a solid bar, direct stream stripes, audio converted
 * dots and video converted a grid. A conversion is not a fault, so none of them is a status colour.
 */
const METHOD_SHAPES = ['solid', 'stripes', 'dots', 'grid'] as const;
type Shape = (typeof METHOD_SHAPES)[number];

/** The legend's small swatch of a lane shape, drawn with the same pattern as the lane. */
function Swatch({ shape, fill, hollow }: { shape?: Shape; fill: string; hollow?: boolean }) {
  const ink = `${fill} 0 2px, transparent 2px 4px`;
  const background =
    hollow || shape === undefined
      ? hollow
        ? 'transparent'
        : fill
      : shape === 'solid'
        ? fill
        : shape === 'stripes'
          ? `repeating-linear-gradient(135deg, ${ink})`
          : shape === 'dots'
            ? `radial-gradient(circle at 2px 2px, ${fill} 1.1px, transparent 1.3px) 0 0 / 4px 4px`
            : `repeating-linear-gradient(0deg, ${ink}), repeating-linear-gradient(90deg, ${ink})`;
  return (
    <span
      aria-hidden
      className="inline-block h-2.5 w-5 shrink-0 rounded-[2px]"
      style={{
        background,
        boxShadow: hollow || (shape && shape !== 'solid') ? `inset 0 0 0 1px ${fill}` : undefined,
      }}
    />
  );
}

/**
 * The minutes of one play: the bit rate sent as a line, a lane of paused and
 * buffering minutes under it, and a lane of how the stream was delivered, with
 * a marker where that changed. A gap means Wardarr did not read that minute
 * (never a zero), and a missing bit rate leaves the line broken.
 *
 * One tab stop; the arrow keys step through the minutes (Page Up and Down take
 * ten, Home and End the ends, Escape lets go), and the line under the strip
 * reads out the minute pointed at, focused or tapped. The strip names its
 * lanes in a legend, and every minute and marker is also a line of text for
 * screen readers, so nothing is only in the picture.
 */
export function SessionTimeline({
  samples,
  endMinute,
  label,
  describe,
  marks,
  describedBy,
  startText,
  endText,
  noRateText,
  format,
  methodLabels,
  pausedLabel,
  bufferingLabel,
}: {
  samples: TimelineSample[];
  /** The current minute, so a play that just started is not stretched over the width. */
  endMinute: number;
  /** The finding about this play; it names the chart for assistive technology. */
  label: string;
  /** What one minute says, for the readout and screen readers. */
  describe: (s: TimelineSample) => string;
  marks: TimelineMark[];
  /** The id of the text that says how to use the strip (shown once on the page). */
  describedBy?: string;
  startText: string;
  endText: string;
  /** Said inside the strip when no minute has a bit rate. */
  noRateText: string;
  format: (kbps: number) => string;
  /** The four ways of delivery, in the order of `TimelineSample.method`. */
  methodLabels: string[];
  pausedLabel: string;
  bufferingLabel: string;
}) {
  const calm = useCalm();
  const hatch = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const n = samples.length;
  const H = 96;
  const PAD = 6;
  const TOP = 18;
  const LINE_BOTTOM = 56;
  const STATE_Y = 63;
  const METHOD_Y = 74;
  const LANE = 8;
  const first = samples[0]?.minute ?? endMinute;
  // At least ten minutes wide: a stream that just started starts at the left and fills in.
  const span = Math.max(endMinute - first + 1, 10);
  const inner = Math.max(1, width - PAD * 2);
  const step = inner / span;
  const x = (minute: number) => PAD + (minute - first + 0.5) * step;
  const peak = Math.max(0, ...samples.map((s) => s.kbps ?? 0));
  const y = (kbps: number) => TOP + (1 - kbps / peak) * (LINE_BOTTOM - TOP);

  // Runs of the line: consecutive minutes that said a rate.
  const runs: TimelineSample[][] = [];
  for (const s of samples) {
    const run = runs.at(-1);
    const prev = run?.at(-1);
    if (s.kbps === null || s.kbps <= 0 || s.state === 1) continue;
    if (run && prev && s.minute - prev.minute === 1) run.push(s);
    else runs.push([s]);
  }
  const line = (run: TimelineSample[]) =>
    run.map((s, i) => `${i ? 'L' : 'M'} ${x(s.minute).toFixed(1)} ${y(s.kbps!).toFixed(1)}`).join(' ');
  const area = (run: TimelineSample[]) =>
    run.length > 1
      ? `${line(run)} L ${x(run.at(-1)!.minute).toFixed(1)} ${LINE_BOTTOM} L ${x(run[0]!.minute).toFixed(1)} ${LINE_BOTTOM} Z`
      : '';

  // Lanes in runs, so a long play is a few rectangles and not hundreds.
  const lane = (pick: (s: TimelineSample) => string | null) => {
    const out: Array<{ from: number; to: number; key: string }> = [];
    for (const s of samples) {
      const key = pick(s);
      const last = out.at(-1);
      if (!key) continue;
      if (last && last.key === key && s.minute - last.to <= 1) last.to = s.minute;
      else out.push({ from: s.minute, to: s.minute, key });
    }
    return out;
  };
  const stateLane = lane((s) => (s.state === 2 ? 'buffering' : s.state === 1 ? 'paused' : null));
  const methodLane = lane((s) => (s.method === null || !METHOD_SHAPES[s.method] ? null : String(s.method)));
  const methodFill = (code: number) => {
    const shape = METHOD_SHAPES[code]!;
    return shape === 'solid' ? 'var(--muted)' : `url(#${hatch}-${shape})`;
  };
  const usedMethods = [...new Set(methodLane.map((r) => Number(r.key)))].sort();

  const cursor = active !== null ? samples[active] : undefined;
  const pick = (clientX: number, left: number) => {
    if (n === 0 || width === 0) return;
    const minute = first + (clientX - left - PAD) / step - 0.5;
    let best = 0;
    for (let i = 1; i < n; i++)
      if (Math.abs(samples[i]!.minute - minute) < Math.abs(samples[best]!.minute - minute)) best = i;
    setActive(best);
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (n === 0) return;
    const at = active ?? n - 1;
    const to =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'PageUp'
            ? at + 10
            : e.key === 'PageDown'
              ? at - 10
              : e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? n - 1
                  : null;
    if (e.key === 'Escape') {
      setActive(null);
      return;
    }
    if (to === null) return;
    e.preventDefault();
    setActive(Math.max(0, Math.min(n - 1, to)));
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={ref}
        role="group"
        aria-label={label}
        aria-describedby={describedBy}
        tabIndex={n > 0 ? 0 : -1}
        className="relative w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{ height: H }}
        onKeyDown={onKey}
        onFocus={() => setActive((a) => a ?? (n ? n - 1 : null))}
        onBlur={() => setActive(null)}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect().left)}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect().left)}
        // A tap's readout stays until the next tap: touch "leaves" right after it.
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setActive(null);
        }}
      >
        {width > 0 ? (
          <svg width={width} height={H} aria-hidden className="absolute top-0 left-0 overflow-visible">
            <defs>
              <pattern
                id={`${hatch}-stripes`}
                width={4}
                height={4}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width={2} height={4} fill="var(--muted)" />
              </pattern>
              <pattern id={`${hatch}-dots`} width={4} height={4} patternUnits="userSpaceOnUse">
                <circle cx={2} cy={2} r={1.2} fill="var(--muted)" />
              </pattern>
              <pattern id={`${hatch}-grid`} width={4} height={4} patternUnits="userSpaceOnUse">
                <rect width={2} height={4} fill="var(--muted)" />
                <rect width={4} height={2} fill="var(--muted)" />
              </pattern>
            </defs>
            {/* The top of the scale and the floor, so the line has something to be measured against. */}
            <line x1={PAD} x2={width - PAD} y1={LINE_BOTTOM} y2={LINE_BOTTOM} stroke="var(--border)" />
            {peak > 0 ? (
              <>
                <line
                  x1={PAD}
                  x2={width - PAD}
                  y1={TOP}
                  y2={TOP}
                  stroke="var(--border)"
                  strokeDasharray="2 4"
                />
                <text x={PAD} y={TOP - 6} fontSize={12} fill="var(--muted)">
                  {format(peak)}
                </text>
              </>
            ) : (
              <text x={width / 2} y={36} fontSize={12} textAnchor="middle" fill="var(--muted)">
                {noRateText}
              </text>
            )}
            {runs.map((run, i) => (
              <g key={i}>
                {area(run) ? <path d={area(run)} fill={tint('accent', 11)} /> : null}
                {run.length > 1 ? (
                  <motion.path
                    d={line(run)}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    initial={calm ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.4 }}
                  />
                ) : (
                  <circle cx={x(run[0]!.minute)} cy={y(run[0]!.kbps!)} r={2.5} fill="var(--accent)" />
                )}
              </g>
            ))}
            {/* Buffering on the line itself: where the viewer waited. */}
            {samples
              .filter((s) => s.state === 2)
              .map((s) => (
                <line
                  key={`b${s.minute}`}
                  x1={x(s.minute)}
                  x2={x(s.minute)}
                  y1={TOP}
                  y2={LINE_BOTTOM}
                  stroke={tint('critical', 35)}
                  strokeWidth={Math.max(1.5, step)}
                />
              ))}
            {stateLane.map((r, i) => {
              const paused = r.key === 'paused';
              const inset = paused ? 0.75 : 0;
              return (
                <rect
                  key={`s${i}`}
                  x={x(r.from) - step / 2 + inset}
                  y={STATE_Y + inset}
                  width={Math.max(2, (r.to - r.from + 1) * step) - inset * 2}
                  height={LANE - inset * 2}
                  rx={1.5}
                  fill={paused ? 'none' : 'var(--critical)'}
                  stroke={paused ? 'var(--muted)' : undefined}
                  strokeWidth={paused ? 1.5 : undefined}
                />
              );
            })}
            {methodLane.map((r, i) => (
              <rect
                key={`m${i}`}
                x={x(r.from) - step / 2}
                y={METHOD_Y}
                width={Math.max(2, (r.to - r.from + 1) * step)}
                height={LANE}
                rx={1.5}
                fill={methodFill(Number(r.key))}
              />
            ))}
            {/* The lane's words under it, at the start of each run that has the room (the first always). */}
            {methodLane.map((r, i) =>
              i === 0 || (r.to - r.from + 1) * step >= 90 ? (
                <text
                  key={`l${i}`}
                  x={Math.max(PAD, x(r.from) - step / 2)}
                  y={METHOD_Y + LANE + 11}
                  fontSize={11}
                  fill="var(--muted)"
                >
                  {methodLabels[Number(r.key)]}
                </text>
              ) : null,
            )}
            {/* A change of delivery: a tick through the strip and a diamond in its lane. */}
            {marks
              .filter((m) => m.kind === 'switch')
              .map((m) => (
                <g key={`w${m.minute}`}>
                  <line
                    x1={x(m.minute) - step / 2}
                    x2={x(m.minute) - step / 2}
                    y1={TOP}
                    y2={METHOD_Y + LANE}
                    stroke="var(--muted)"
                    strokeDasharray="2 2"
                  />
                  <path
                    d={`M ${x(m.minute) - step / 2} ${METHOD_Y} l 4.5 5 l -4.5 5 l -4.5 -5 Z`}
                    fill="var(--surface)"
                    stroke="var(--text)"
                    strokeWidth={1.5}
                  />
                </g>
              ))}
            {cursor ? (
              <>
                <line
                  x1={x(cursor.minute)}
                  x2={x(cursor.minute)}
                  y1={TOP - 4}
                  y2={METHOD_Y + LANE + 2}
                  stroke="var(--text)"
                  strokeWidth={1}
                />
                {cursor.kbps !== null && cursor.state !== 1 && peak > 0 ? (
                  <circle
                    cx={x(cursor.minute)}
                    cy={y(cursor.kbps)}
                    r={4}
                    fill="var(--accent)"
                    stroke="var(--surface)"
                    strokeWidth={2}
                  />
                ) : null}
              </>
            ) : null}
          </svg>
        ) : null}
      </div>
      <div className="flex justify-between text-xs text-muted tabular-nums" aria-hidden>
        <span>{startText}</span>
        <span>{endText}</span>
      </div>
      {/* Which bar is which: only what this play has. */}
      {usedMethods.length || stateLane.length ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted" aria-hidden>
          {usedMethods.map((code) => (
            <li key={code} className="inline-flex items-center gap-1.5">
              <Swatch shape={METHOD_SHAPES[code]} fill="var(--muted)" />
              {methodLabels[code]}
            </li>
          ))}
          {stateLane.some((r) => r.key === 'paused') ? (
            <li className="inline-flex items-center gap-1.5">
              <Swatch fill="var(--muted)" hollow />
              {pausedLabel}
            </li>
          ) : null}
          {stateLane.some((r) => r.key === 'buffering') ? (
            <li className="inline-flex items-center gap-1.5">
              <Swatch shape="solid" fill="var(--critical)" />
              {bufferingLabel}
            </li>
          ) : null}
        </ul>
      ) : null}
      {/* The readout: screen readers hear it while the strip has the focus. */}
      <p className="min-h-5 text-xs" aria-live={cursor ? 'polite' : 'off'}>
        {cursor ? describe(cursor) : null}
      </p>
      {/* The same data as text, for screen readers: the markers, then every minute. */}
      {marks.length ? (
        <ul className="sr-only">
          {marks.map((m, i) => (
            <li key={i}>{m.label}</li>
          ))}
        </ul>
      ) : null}
      <ol className="sr-only">
        {samples.map((s) => (
          <li key={s.minute}>{describe(s)}</li>
        ))}
      </ol>
    </div>
  );
}

// ----------------------------------------------------------------- dot grid

/**
 * Diameter in px of the dot for `v` plays when the busiest dot has `max`: the area follows the
 * count (diameter goes with its square root), never below 8 so one play stays visible; no play is a ring.
 */
export function dotSize(v: number, max: number): number {
  return v <= 0 ? 6 : Math.max(8, Math.round(26 * Math.sqrt(v / Math.max(1, max))));
}

export interface DotGridRow {
  key: string;
  /** The row's name and a quieter line under it (the accounts it stands for). */
  name: string;
  sub?: string;
  /** A short line at the end of the row on wide screens ("40 plays, today"). */
  meta?: string;
  /** A short mark before the numbers ("Fair · 72"): only for a row that has something to say, never for a healthy one. */
  badge?: string;
  /** What the badge means, for a pointer that rests on it. */
  badgeTitle?: string;
  /** One count per column; 0 is drawn as an empty ring, not as nothing. */
  values: number[];
  /** What a screen reader hears for the whole row. */
  label: string;
}

/**
 * Who does something, and where: one row per person, one column per server,
 * a dot sized by how much. A thin line joins the dots of a person who is on
 * several servers, so "the same person in two places" is a shape before it is
 * a number. Each row is a button (opens the person); the arrow keys move
 * between rows and, with left and right, between the dots of a row, and the
 * line under the grid says what the dot under the pointer or focus counts.
 */
export function DotGrid({
  rows,
  columns,
  label,
  valueLabel,
  onPick,
  legend,
}: {
  rows: DotGridRow[];
  columns: Array<{ key: string; label: string }>;
  label: string;
  valueLabel: (row: number, col: number, value: number) => string;
  onPick: (row: number) => void;
  /** What a dot's size means, said under the grid. */
  legend: string;
}) {
  const calm = useCalm();
  const n = columns.length;
  const max = Math.max(1, ...rows.flatMap((r) => r.values));
  // Area follows the count (the diameter goes with its square root), down to a smallest dot that
  // stays visible: one play is a dot, not a speck, so the smallest counts are drawn a little large.
  const size = (v: number) => dotSize(v, max);
  const [stopAt, setStop] = useState(0);
  const [active, setActive] = useState<[number, number | null] | null>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const stop = Math.max(0, Math.min(stopAt, rows.length - 1));
  const focusRow = (r: number, c: number | null) => {
    const next = Math.max(0, Math.min(rows.length - 1, r));
    setStop(next);
    setActive([next, c]);
    buttons.current[next]?.focus();
  };
  const onKey = (e: ReactKeyboardEvent, r: number) => {
    const c = active && active[0] === r ? active[1] : null;
    if (e.key === 'ArrowDown') focusRow(r + 1, c);
    else if (e.key === 'ArrowUp') focusRow(r - 1, c);
    else if (e.key === 'Home') focusRow(0, c);
    else if (e.key === 'End') focusRow(rows.length - 1, c);
    else if (e.key === 'ArrowRight') setActive([r, Math.min(n - 1, (c ?? -1) + 1)]);
    else if (e.key === 'ArrowLeft') setActive([r, c === null || c <= 0 ? null : c - 1]);
    else return;
    e.preventDefault();
  };
  const shown = active
    ? active[1] === null
      ? rows[active[0]]?.label
      : valueLabel(active[0], active[1], rows[active[0]]?.values[active[1]] ?? 0)
    : null;
  // The dots keep to a few rem per column, so two servers do not spread over the whole card.
  const template = {
    gridTemplateColumns: `minmax(6.5rem, 12rem) minmax(0, ${Math.max(n, 2) * 7}rem) auto`,
    justifyContent: 'start',
  };
  const inner = { gridTemplateColumns: `repeat(${n}, minmax(2.75rem, 1fr))` };
  return (
    <div className="flex flex-col gap-1">
      <div className="overflow-x-auto" onPointerLeave={() => setActive(null)}>
        <div role="group" aria-label={label} className="flex min-w-full flex-col">
          <div className="grid gap-x-3 pb-1 text-xs text-muted" style={template} aria-hidden>
            <span />
            <div className="grid" style={inner}>
              {columns.map((c) => (
                <span key={c.key} className="truncate px-0.5 text-center" title={c.label}>
                  {c.label}
                </span>
              ))}
            </div>
            <span />
          </div>
          {rows.map((row, r) => {
            const filled = row.values.flatMap((v, i) => (v > 0 ? [i] : []));
            const first = filled[0] ?? 0;
            const last = filled.at(-1) ?? 0;
            return (
              <button
                key={row.key}
                ref={(el) => {
                  buttons.current[r] = el;
                }}
                type="button"
                data-dot-row={row.key}
                aria-label={row.label}
                tabIndex={r === stop ? 0 : -1}
                onClick={() => onPick(r)}
                onKeyDown={(e) => onKey(e, r)}
                onFocus={() => {
                  setStop(r);
                  setActive((a) => (a && a[0] === r ? a : [r, null]));
                }}
                onBlur={(e) => {
                  if (!(e.relatedTarget as HTMLElement | null)?.closest('[data-dot-row]')) setActive(null);
                }}
                onPointerEnter={() => setActive((a) => (a && a[0] === r ? a : [r, null]))}
                className={`group grid min-h-11 w-full items-center gap-x-3 rounded-lg px-1 py-1 text-left outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent ${
                  active?.[0] === r ? 'bg-surface-2' : ''
                }`}
                style={template}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Monogram name={row.name} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">{row.name}</span>
                    {row.sub ? <span className="truncate text-xs text-muted">{row.sub}</span> : null}
                    {/* The numbers sit at the end of the row on a wide screen and under the name on a phone. */}
                    {row.meta || row.badge ? (
                      <span className="text-xs text-muted tabular-nums sm:hidden">
                        {[row.badge, row.meta].filter(Boolean).join(' · ')}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="relative grid h-8 items-center" style={inner} aria-hidden>
                  {filled.length > 1 ? (
                    <span
                      className="absolute top-1/2 h-px"
                      style={{
                        left: `${((first + 0.5) / n) * 100}%`,
                        width: `${((last - first) / n) * 100}%`,
                        background: tint('accent', 45),
                      }}
                    />
                  ) : null}
                  {row.values.map((v, c) => (
                    <span
                      key={c}
                      className="relative grid h-8 place-items-center"
                      onPointerEnter={() => setActive([r, c])}
                    >
                      <motion.span
                        className={`block rounded-full ${v > 0 ? '' : 'border border-border'} ${
                          active?.[0] === r && active[1] === c
                            ? 'ring-2 ring-text ring-offset-1 ring-offset-surface'
                            : ''
                        }`}
                        style={{
                          width: size(v),
                          height: size(v),
                          background: v > 0 ? toneColor('accent') : 'transparent',
                        }}
                        initial={calm ? false : { scale: 0.3, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{
                          type: 'spring',
                          stiffness: 360,
                          damping: 24,
                          delay: Math.min(r, 12) * 0.03 + c * 0.04,
                        }}
                      />
                    </span>
                  ))}
                </span>
                <span
                  className="hidden items-center gap-2 pl-2 text-xs whitespace-nowrap text-muted tabular-nums sm:flex"
                  aria-hidden
                >
                  {row.badge ? (
                    <span
                      className="rounded-full border border-border px-2 py-0.5 text-text"
                      title={row.badgeTitle}
                    >
                      {row.badge}
                    </span>
                  ) : null}
                  {row.meta}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <p className="flex min-h-5 flex-wrap items-center justify-between gap-x-4 text-xs text-muted">
        <span className="text-text tabular-nums" aria-hidden>
          {shown ?? ''}
        </span>
        <span aria-hidden>{legend}</span>
      </p>
    </div>
  );
}

/** Initials in a quiet circle: the stand-in for a picture, since Wardarr keeps none of a person. */
export function Monogram({ name, size = 'size-8' }: { name: string; size?: string }) {
  const initials = [
    ...name
      .trim()
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => [...w][0] ?? ''),
  ]
    .join('')
    .toLocaleUpperCase();
  return (
    <span
      className={`grid ${size} shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-muted`}
      aria-hidden
    >
      {initials || '?'}
    </span>
  );
}

// ---------------------------------------------------------------- load bars

/** How a cause is drawn: each has its own pattern, so no two look alike in either theme, or in grey. */
export type LoadPattern = 'solid' | 'lines' | 'stripes' | 'check' | 'dots' | 'cross';

/** The palest ink of any pattern: 3:1 against the card in both themes (checked at 0.7: 3.2 light, 3.6 dark). */
export const LOAD_MIN_SHADE = 0.7;

export interface LoadKey {
  key: string;
  label: string;
  /** Lightness of the accent, 0-1. */
  shade: number;
  pattern: LoadPattern;
}

export interface LoadRow {
  key: string;
  name: string;
  /** A quieter line under the name. */
  sub?: string;
  /** The bar's parts, by key of `keys`; their sum is the bar's length. */
  parts: Array<{ key: string; value: number }>;
  /** The total as printed at the end of the bar. */
  display: string;
  /** What a screen reader hears for the row. */
  label: string;
  /** What the line under the chart says while the row is under the pointer or has the focus. */
  readout: string;
}

/**
 * A part's fill. Ink and ground are both the accent (conversion is not a fault, so no alarm colour), the ground
 * lighter; the pattern is what tells causes apart, never the lightness alone, and no ink is paler than
 * LOAD_MIN_SHADE. Lines are 3 px thick on a 16 px bar so they stay readable.
 */
export function loadFill(shade: number, pattern: LoadPattern): string {
  const ink = tint('accent', Math.max(LOAD_MIN_SHADE, shade) * 100);
  const ground = tint('accent', 24);
  switch (pattern) {
    case 'lines':
      return `repeating-linear-gradient(0deg, ${ink} 0 3px, ${ground} 3px 6px)`;
    case 'stripes':
      return `repeating-linear-gradient(45deg, ${ink} 0 3px, ${ground} 3px 7px)`;
    case 'check':
      return `conic-gradient(${ink} 25%, ${ground} 0 50%, ${ink} 0 75%, ${ground} 0) 0 0 / 8px 8px`;
    case 'dots':
      return `radial-gradient(circle at 50% 50%, ${ink} 2px, transparent 2.6px) 0 0 / 7px 7px, ${ground}`;
    case 'cross':
      return `repeating-linear-gradient(45deg, ${ink} 0 2px, transparent 2px 7px), repeating-linear-gradient(-45deg, ${ink} 0 2px, transparent 2px 7px), ${ground}`;
    default:
      return ink;
  }
}

/**
 * Who weighs most, and why: one row per item, a bar as long as its total (the longest fills the
 * width), split into parts by cause with a colour and a pattern each. A row is a button (opens the
 * item). One tab stop: the arrow keys move between rows, Home and End jump, and the line under the
 * chart says what the row under the pointer, or else the row with the focus, holds. The bars draw
 * in unless motion is reduced.
 */
export function LoadBars({
  rows,
  keys,
  label,
  onPick,
  hint,
  help,
}: {
  rows: LoadRow[];
  keys: LoadKey[];
  label: string;
  onPick: (row: number) => void;
  /** What the line under the chart says while no row is under the pointer or has the focus. */
  hint: string;
  /** The keys, for a screen reader only: sighted users see the hint and the pointer needs none. */
  help: string;
}) {
  const calm = useCalm();
  const helpId = useId();
  const max = Math.max(1, ...rows.map((r) => r.parts.reduce((s, p) => s + Math.max(0, p.value), 0)));
  const [stopAt, setStop] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const stop = Math.max(0, Math.min(stopAt, rows.length - 1));
  // The pointer wins while it is over a row; when it leaves, the row with the focus is shown again.
  const active = hover ?? focus;
  const focusRow = (r: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, r));
    setStop(next);
    buttons.current[next]?.focus();
  };
  const onKey = (e: ReactKeyboardEvent, r: number) => {
    if (e.key === 'ArrowDown') focusRow(r + 1);
    else if (e.key === 'ArrowUp') focusRow(r - 1);
    else if (e.key === 'Home') focusRow(0);
    else if (e.key === 'End') focusRow(rows.length - 1);
    else return;
    e.preventDefault();
  };
  const byKey = new Map(keys.map((k) => [k.key, k]));
  const used = new Set(rows.flatMap((r) => r.parts.filter((p) => p.value > 0).map((p) => p.key)));
  return (
    <div className="flex flex-col gap-2">
      <p id={helpId} className="sr-only">
        {help}
      </p>
      <ul
        className="flex flex-col"
        aria-label={label}
        aria-describedby={helpId}
        onPointerLeave={() => setHover(null)}
      >
        {rows.map((row, r) => {
          const total = row.parts.reduce((s, p) => s + Math.max(0, p.value), 0);
          return (
            <li key={row.key}>
              <button
                ref={(el) => {
                  buttons.current[r] = el;
                }}
                type="button"
                data-load-row={row.key}
                aria-label={row.label}
                tabIndex={r === stop ? 0 : -1}
                onClick={() => onPick(r)}
                onKeyDown={(e) => onKey(e, r)}
                onFocus={() => {
                  setStop(r);
                  setFocus(r);
                }}
                onBlur={(e) => {
                  if (!(e.relatedTarget as HTMLElement | null)?.closest('[data-load-row]')) setFocus(null);
                }}
                onPointerEnter={() => setHover(r)}
                className={`grid min-h-11 w-full grid-cols-1 items-center gap-x-4 gap-y-1 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent sm:grid-cols-[minmax(8rem,14rem)_minmax(0,1fr)] ${
                  active === r ? 'bg-surface-2' : ''
                }`}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">{row.name}</span>
                  {row.sub ? <span className="text-xs text-pretty text-muted">{row.sub}</span> : null}
                </span>
                <span className="flex min-w-0 items-center gap-3" aria-hidden>
                  <span className="flex h-4 min-w-0 flex-1 items-center">
                    <span
                      className="flex h-4 max-w-full gap-0.5"
                      style={{
                        width: `${Math.max(3, (total / max) * 100)}%`,
                        // Each part keeps room for its pattern to be read (14 px), whatever its share.
                        minWidth: `${row.parts.filter((p) => p.value > 0).length * 14 + 2}px`,
                      }}
                    >
                      {row.parts
                        .filter((p) => p.value > 0)
                        .map((p, i) => {
                          const k = byKey.get(p.key);
                          return (
                            <motion.span
                              key={p.key}
                              className="block h-full min-w-3.5 first:rounded-l-full last:rounded-r-full"
                              style={{
                                flexGrow: p.value,
                                flexBasis: 0,
                                originX: 0,
                                background: loadFill(k?.shade ?? 1, k?.pattern ?? 'solid'),
                              }}
                              initial={calm ? false : { scaleX: 0 }}
                              animate={{ scaleX: 1 }}
                              transition={{
                                duration: 0.45,
                                delay: 0.05 + r * 0.05 + i * 0.03,
                                ease: [0.2, 0.8, 0.2, 1],
                              }}
                            />
                          );
                        })}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted tabular-nums">{row.display}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-1">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
          {keys
            .filter((k) => used.has(k.key))
            .map((k) => (
              <li key={k.key} className="flex items-center gap-1.5">
                <span className="h-4 w-6 rounded-sm" style={{ background: loadFill(k.shade, k.pattern) }} />
                {k.label}
              </li>
            ))}
        </ul>
        <p className="min-h-5 text-xs text-muted tabular-nums" aria-hidden>
          {active !== null ? <span className="text-text">{rows[active]?.readout}</span> : hint}
        </p>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- confidence

/** The colour of the i-th segment of a confidence bar, so a list row can carry the same swatch. */
export const confidenceColor = (i: number) => tint('accent', Math.max(45, 100 - i * 20));

/**
 * How sure a suggestion is, as the evidence it is made of: one segment per
 * finding, as wide as the points it adds, on a track with the start of each
 * tier marked by its points. A bar that stops short of a mark has not reached
 * that tier. The rows that list the evidence carry the same colour.
 */
export function Confidence({
  parts,
  steps,
  label,
}: {
  parts: Array<{ key: string; label: string; weight: number }>;
  /** Where each tier starts, in points out of 100, and what it is called. */
  steps: Array<[number, string]>;
  /** What a screen reader hears; the findings themselves are listed as text beside it. */
  label: string;
}) {
  const calm = useCalm();
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((sum, q) => sum + q.weight, 0));
  return (
    <div role="img" aria-label={label} className="flex flex-col gap-1">
      <div className="relative flex h-2.5 overflow-hidden rounded-full bg-surface">
        {parts.map((p, i) => (
          <motion.span
            key={p.key}
            title={p.label}
            className="h-full border-r-2 border-surface-2"
            style={{
              width: `${Math.min(p.weight, 100 - starts[i]!)}%`,
              background: confidenceColor(i),
              transformOrigin: 'left',
            }}
            initial={calm ? false : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ type: 'spring', stiffness: 260, damping: 28, delay: i * 0.08 }}
          />
        ))}
      </div>
      <div className="relative h-9 text-xs text-muted" aria-hidden>
        {steps.map(([at]) => (
          <span key={at} className="absolute top-0 h-1.5 w-px bg-border" style={{ left: `${at}%` }} />
        ))}
        {steps.map(([at, name], i) =>
          i === steps.length - 1 ? (
            <span key={at} className="absolute top-2 right-0 max-w-[5.5rem] text-right leading-tight">
              {name}
            </span>
          ) : (
            <span
              key={at}
              className="absolute top-2 max-w-[5.5rem] -translate-x-1/2 text-center leading-tight"
              style={{ left: `${at}%` }}
            >
              {name}
            </span>
          ),
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ stacked area

export interface AreaSeries {
  key: string;
  label: string;
  /** A CSS colour, e.g. `tint('accent', 40)`. */
  color: string;
  /** Draw diagonal stripes over the layer, so two neighbours differ by more than their lightness. */
  hatched?: boolean;
}

export interface AreaDay {
  key: string;
  /** Said in the readout and to screen readers, e.g. "Sat 13 Jun". */
  label: string;
  /** A shorter name for the time axis, when the label is long ("Sat 20:00"). */
  tick?: string;
  /** One value per series, bottom first; null when nothing was recorded that day (not a zero). */
  values: Array<number | null>;
}

/** A line over the areas, such as the busiest moment of each day. */
export interface AreaLine {
  label: string;
  /** One value per day; null where it is not known (a gap, not a zero). */
  values: Array<number | null>;
  /** Days to mark with a dot, and what the dot says in the legend. */
  marks?: boolean[];
  markLabel?: string;
  /** What a marked day says in the readout and the table, e.g. "Nearly full: 89 % of 18 Mbit/s"; else `markLabel`. */
  markDetail?: (i: number) => string;
  /** A value of this line in the readout and the table, when it is not counted in the units of the areas. */
  format?: (n: number) => string;
}

/**
 * Parts of a whole over time as stacked areas. A day without a record is a
 * gap, not a zero (and says so under the chart, so a gap is not read as an outage). One tab stop: the arrow keys move a marker from day to day
 * (Home and End jump), the pointer and a tap move it too, and the line under
 * the chart reads out that day. The areas draw in from the left unless
 * motion is reduced.
 */
export function StackedArea({
  days,
  series,
  label,
  height = 200,
  format = (n) => String(n),
  axisFormat = format,
  noRecord,
  caption,
  startNote,
  dayHeading,
  timeAxis = false,
  mark,
  gapNote,
  line,
  limit,
  bands,
  bandsLabel,
  stepped = false,
}: {
  days: AreaDay[];
  series: AreaSeries[];
  label: string;
  height?: number;
  /** A value in full, for the readout. */
  format?: (n: number) => string;
  /** A value short enough for the axis; defaults to `format`. */
  axisFormat?: (n: number) => string;
  /** Said in the readout for a day without a record. */
  noRecord: string;
  /** What the readout line says while no day is selected. */
  caption?: string;
  /** Said when the keyboard enters the chart, before the day itself, e.g. "Starting at Mon 15 Jun." */
  startNote?: (dayLabel: string) => string;
  /** Header of the first column of the table for screen readers. */
  dayHeading?: string;
  /** The values are minutes: the axis ends on whole minutes or hours (8 h, 4 h) instead of 8.3 h. */
  timeAxis?: boolean;
  /** A dot on the top of the first (bottom) series on one day, and its name in the legend: the day a caption names. */
  mark?: { key: string; label: string };
  /** Shown under the chart, in plain text, when some day has no record. */
  gapNote?: string;
  /** A line over the areas; it counts for the scale and is read out with them. */
  line?: AreaLine;
  /**
   * A level the data is held against (the upload speed): a dashed line. A level far above everything is not
   * drawn, so it cannot flatten the data; the legend says so with `offScale`.
   */
  limit?: { value: number; label: string; offScale: string };
  /** Runs of days (first and last index) marked under the chart, such as when downloads were held back. */
  bands?: Array<{ from: number; to: number }>;
  bandsLabel?: string;
  /** Each day is a level held across its own width instead of a point joined to the next: for whole counts. */
  stepped?: boolean;
}) {
  const calm = useCalm();
  const [ref, width] = useWidth<HTMLDivElement>();
  const clip = useId();
  const stripes = useId();
  const [at, setAt] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const n = days.length;
  const right = 6;
  const top = 10;
  const axis = bands?.length ? 30 : 22;
  const plot = height - top - axis;
  const totals = days.map((d) =>
    d.values.every((v) => v === null) ? null : d.values.reduce<number>((s, v) => s + (v ?? 0), 0),
  );
  const lineMax = Math.max(0, ...(line?.values ?? []).map((v) => v ?? 0));
  const top1 = Math.max(1e-9, ...totals.map((t) => t ?? 0), lineMax);
  // A level more than four times the data would flatten it: it is named in the legend instead.
  const limitShown = !!limit && limit.value <= top1 * 4;
  const scaleTo = limitShown ? Math.max(top1, limit.value) : top1;
  const max = timeAxis ? niceTimeMax(scaleTo) : niceMax(scaleTo);
  // The scale is built so the middle tick is round too: 0.5 of 1, 1 of 2, 2 of 4, 3 of 6.
  const ticks = [0, 0.5, 1].map((f) => Math.round(max * f * 100) / 100);
  // Room for the longest axis label (12px text), at least what a short number needs.
  const left = Math.max(50, Math.ceil(Math.max(...ticks.map((v) => axisFormat(v).length)) * 6.6) + 12);
  const innerW = Math.max(0, width - left - right);
  // Page Up and Page Down: a week, or a month for a long range.
  const page = n > 120 ? 30 : 7;
  const step = n > 1 ? innerW / (n - 1) : 0;
  const x = (i: number) => left + (n > 1 ? i * step : innerW / 2);
  const y = (v: number) => top + plot - (v / max) * plot;
  // Runs of days that have a record: each is drawn on its own, so a gap stays a gap.
  const runs: Array<[number, number]> = [];
  totals.forEach((t, i) => {
    if (t === null) return;
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  });
  const cum = (i: number, upTo: number) =>
    days[i]!.values.slice(0, upTo).reduce<number>((s, v) => s + (v ?? 0), 0);
  // A day as a level: from half a step before it to half a step after, never past the plot.
  const span = (i: number): [number, number] => [
    Math.max(left, x(i) - step / 2),
    Math.min(left + innerW, x(i) + step / 2),
  ];
  const steps = (idx: number[], at: (i: number) => number) =>
    idx.map((i, j) => `${j ? 'L' : 'M'} ${span(i)[0]} ${at(i)} H ${span(i)[1]}`).join(' ');
  const layer = (k: number) =>
    runs
      .map(([a, b]) => {
        if (stepped) {
          const idx = Array.from({ length: b - a + 1 }, (_, j) => a + j);
          const down = [...idx].reverse().map((i) => `L ${span(i)[1]} ${y(cum(i, k))} H ${span(i)[0]}`);
          return `${steps(idx, (i) => y(cum(i, k + 1)))} ${down.join(' ')} Z`;
        }
        // One day alone is a short block, since a line needs two points.
        if (a === b) {
          const half = Math.max(2, Math.min(step, 24) * 0.4);
          return `M ${x(a) - half} ${y(cum(a, k + 1))} H ${x(a) + half} V ${y(cum(a, k))} H ${x(a) - half} Z`;
        }
        const idx = Array.from({ length: b - a + 1 }, (_, j) => a + j);
        const up = idx.map((i, j) => `${j ? 'L' : 'M'} ${x(i)} ${y(cum(i, k + 1))}`);
        const down = [...idx].reverse().map((i) => `L ${x(i)} ${y(cum(i, k))}`);
        return `${up.join(' ')} ${down.join(' ')} Z`;
      })
      .join(' ');
  const onKey = (e: ReactKeyboardEvent) => {
    const from = at ?? n - 1;
    const to =
      e.key === 'ArrowRight'
        ? from + 1
        : e.key === 'ArrowLeft'
          ? from - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : e.key === 'PageUp'
                ? from - page
                : e.key === 'PageDown'
                  ? from + page
                  : null;
    if (to === null) return;
    e.preventDefault();
    setEntered(true);
    setKeyboard(true);
    setAt(Math.max(0, Math.min(n - 1, to)));
  };
  const fromPointer = (e: { clientX: number; currentTarget: Element }) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = n > 1 && step > 0 ? Math.round((e.clientX - box.left - left) / step) : 0;
    setKeyboard(false);
    setAt(Math.max(0, Math.min(n - 1, i)));
  };
  const markAt = mark ? days.findIndex((d) => d.key === mark.key) : -1;
  const hasGap = totals.some((t) => t === null);
  const day = at === null ? null : (days[at] ?? null);
  const held = (i: number) => !!bands?.some((b) => i >= b.from && i <= b.to);
  const lineAt = (i: number) => line?.values[i] ?? null;
  const said = day
    ? day.values.every((v) => v === null) && lineAt(at!) === null
      ? `${day.label}: ${noRecord}`
      : `${day.label}: ${[
          ...(day.values.every((v) => v === null)
            ? [noRecord]
            : series.map((s, j) => `${s.label} ${format(day.values[j] ?? 0)}`)),
          ...(line && lineAt(at!) !== null ? [`${line.label} ${(line.format ?? format)(lineAt(at!)!)}`] : []),
          ...(line?.marks?.[at!] && lineAt(at!) !== null
            ? [line.markDetail?.(at!) ?? line.markLabel ?? '']
            : []),
          ...(bandsLabel && held(at!) ? [bandsLabel] : []),
        ].join(', ')}`
    : null;
  // The first reading after the keyboard arrives also says where it starts.
  const [entered, setEntered] = useState(false);
  const readout = said && startNote && keyboard && !entered && day ? `${startNote(day.label)} ${said}` : said;
  // Edge of a layer: a thin line along its top, so a faint layer still has a visible limit.
  const edge = (k: number) =>
    runs
      .map(([a, b]) => {
        if (stepped)
          return steps(
            Array.from({ length: b - a + 1 }, (_, j) => a + j),
            (i) => y(cum(i, k + 1)),
          );
        if (a === b) {
          const half = Math.max(2, Math.min(step, 24) * 0.4);
          return `M ${x(a) - half} ${y(cum(a, k + 1))} H ${x(a) + half}`;
        }
        return Array.from({ length: b - a + 1 }, (_, j) => a + j)
          .map((i, j) => `${j ? 'L' : 'M'} ${x(i)} ${y(cum(i, k + 1))}`)
          .join(' ');
      })
      .join(' ');
  // The line, drawn in runs like the areas: an unknown value is a gap.
  const lineRuns: Array<[number, number]> = [];
  line?.values.forEach((v, i) => {
    if (v === null) return;
    const last = lineRuns[lineRuns.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else lineRuns.push([i, i]);
  });
  const linePath = lineRuns
    .filter(([a, b]) => stepped || a !== b)
    .map(([a, b]) => {
      const idx = Array.from({ length: b - a + 1 }, (_, j) => a + j);
      return stepped
        ? steps(idx, (i) => y(line!.values[i]!))
        : idx.map((i, j) => `${j ? 'L' : 'M'} ${x(i)} ${y(line!.values[i]!)}`).join(' ');
    })
    .join(' ');
  // Three labels fit a wide chart; under about 400 px they would run into each other, so the ends only.
  const xTicks =
    n > 2 ? (width < 400 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1]) : days.map((_, i) => i);
  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={ref}
        role="group"
        tabIndex={0}
        aria-label={label}
        aria-roledescription="chart"
        onKeyDown={onKey}
        onFocus={(e) => {
          if (at !== null || n === 0) return;
          setAt(n - 1);
          // Keyboard focus is announced, with the day it starts on; a click is not.
          if (e.currentTarget.matches(':focus-visible')) setKeyboard(true);
        }}
        onBlur={() => {
          setAt(null);
          setKeyboard(false);
          setEntered(false);
        }}
        className="relative w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{ height }}
      >
        {width > 0 ? (
          <svg
            width={width}
            height={height}
            className="absolute top-0 left-0 touch-pan-y"
            onPointerMove={fromPointer}
            onPointerDown={fromPointer}
            onPointerLeave={(e) => {
              if (e.pointerType !== 'touch' && !keyboard) setAt(null);
            }}
          >
            <defs>
              <pattern
                id={stripes}
                width={6}
                height={6}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line x1={0} y1={0} x2={0} y2={6} strokeWidth={2.5} style={{ stroke: 'var(--surface)' }} />
              </pattern>
              <clipPath id={clip}>
                <motion.rect
                  x={0}
                  y={0}
                  height={height}
                  initial={calm ? false : { width: 0 }}
                  animate={{ width }}
                  transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}
                />
              </clipPath>
            </defs>
            {ticks.map((v, ti) => (
              <g key={ti}>
                <line
                  x1={left}
                  x2={width - right}
                  y1={y(v) + 0.5}
                  y2={y(v) + 0.5}
                  stroke="var(--border)"
                  strokeWidth={1}
                />
                <text x={left - 6} y={y(v) + 4} fontSize={12} textAnchor="end" fill="var(--muted)">
                  {axisFormat(v)}
                </text>
              </g>
            ))}
            <g clipPath={`url(#${clip})`}>
              {series.map((s, k) => (
                <g key={s.key}>
                  <path
                    d={layer(k)}
                    fill={s.color}
                    stroke="var(--surface)"
                    strokeWidth={1}
                    strokeLinejoin="round"
                  />
                  {s.hatched ? <path d={layer(k)} fill={`url(#${stripes})`} /> : null}
                  <path
                    d={edge(k)}
                    fill="none"
                    strokeWidth={1.25}
                    strokeLinejoin="round"
                    style={{ stroke: `color-mix(in oklab, ${s.color} 55%, var(--text))` }}
                  />
                </g>
              ))}
            </g>
            {bands?.map(({ from, to }, k) => {
              const half = step ? step / 2 : 4;
              const x0 = Math.max(left, x(from) - half);
              const x1 = Math.min(width - right, x(to) + half);
              return (
                <g key={k} aria-hidden>
                  <rect
                    x={x0}
                    y={top + plot + 4}
                    width={Math.max(3, x1 - x0)}
                    height={6}
                    rx={2}
                    fill="var(--muted)"
                  />
                  <rect
                    x={x0}
                    y={top + plot + 4}
                    width={Math.max(3, x1 - x0)}
                    height={6}
                    rx={2}
                    fill={`url(#${stripes})`}
                  />
                </g>
              );
            })}
            {limit && limitShown ? (
              <g aria-hidden>
                <line
                  x1={left}
                  x2={width - right}
                  y1={y(limit.value)}
                  y2={y(limit.value)}
                  stroke="var(--text)"
                  strokeWidth={1.5}
                  strokeDasharray="6 4"
                />
                {/* Said on the line itself: the gridline beside it reads 20, the line is 18. */}
                <text
                  x={width - right - 4}
                  y={y(limit.value) < top + 16 ? y(limit.value) + 15 : y(limit.value) - 5}
                  fontSize={12}
                  textAnchor="end"
                  fill="var(--text)"
                  stroke="var(--surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {limit.label}
                </text>
              </g>
            ) : null}
            {line ? (
              <g aria-hidden>
                <path d={linePath} fill="none" stroke="var(--text)" strokeWidth={2} strokeLinejoin="round" />
                {lineRuns
                  .filter(([a, b]) => !stepped && a === b)
                  .map(([a]) => (
                    <circle key={a} cx={x(a)} cy={y(line.values[a]!)} r={2.5} fill="var(--text)" />
                  ))}
                {line.marks?.map((on, i) =>
                  on && line.values[i] !== null ? (
                    <circle
                      key={i}
                      cx={x(i)}
                      cy={y(line.values[i]!)}
                      r={4.5}
                      fill="var(--accent)"
                      stroke="var(--surface)"
                      strokeWidth={2}
                    />
                  ) : null,
                )}
              </g>
            ) : null}
            {markAt >= 0 && totals[markAt] !== null ? (
              <circle
                cx={x(markAt)}
                cy={y(cum(markAt, 1))}
                r={4.5}
                fill="var(--accent)"
                stroke="var(--surface)"
                strokeWidth={2}
                aria-hidden
              />
            ) : null}
            {xTicks.map((i) => (
              <text
                key={i}
                x={x(i)}
                y={height - 5}
                fontSize={12}
                textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
                fill="var(--muted)"
              >
                {days[i]?.tick ?? days[i]?.label}
              </text>
            ))}
            {at !== null ? (
              <g aria-hidden>
                <line
                  x1={x(at)}
                  x2={x(at)}
                  y1={top}
                  y2={top + plot}
                  stroke="var(--text)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
                {totals[at] !== null ? (
                  <circle
                    cx={x(at)}
                    cy={y(totals[at]!)}
                    r={3.5}
                    fill="var(--surface)"
                    stroke="var(--text)"
                    strokeWidth={2}
                  />
                ) : null}
              </g>
            ) : null}
          </svg>
        ) : null}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {/* Top of the stack first, as the areas lie. */}
        {[...series].reverse().map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span
              className="size-3 rounded-sm"
              style={{
                background: stripedFill(s.color, s.hatched),
              }}
              aria-hidden
            />
            {s.label}
          </li>
        ))}
        {line ? (
          <li className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 rounded-full bg-text" aria-hidden />
            {line.label}
          </li>
        ) : null}
        {line?.marks?.some(Boolean) && line.markLabel ? (
          <li className="flex items-center gap-1.5">
            <span className="size-3 rounded-full border-2 border-surface bg-accent" aria-hidden />
            {line.markLabel}
          </li>
        ) : null}
        {limit ? (
          <li className="flex items-center gap-1.5">
            <svg width={16} height={8} className="shrink-0 text-text" aria-hidden>
              <line
                x1={0}
                x2={16}
                y1={4}
                y2={4}
                stroke="currentColor"
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
            </svg>
            {limitShown ? limit.label : `${limit.label} · ${limit.offScale}`}
          </li>
        ) : null}
        {bands?.length && bandsLabel ? (
          <li className="flex items-center gap-1.5">
            <span
              className="h-1.5 w-3 rounded-sm"
              style={{ background: stripedFill(toneColor('neutral'), true) }}
              aria-hidden
            />
            {bandsLabel}
          </li>
        ) : null}
        {mark && markAt >= 0 ? (
          <li className="flex items-center gap-1.5">
            <span className="size-3 rounded-full border-2 border-surface bg-accent" aria-hidden />
            {mark.label}
          </li>
        ) : null}
      </ul>
      {hasGap && gapNote ? <p className="text-xs text-muted">{gapNote}</p> : null}
      {/* The numbers as a table for screen readers: the chart is a picture of it. */}
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">{dayHeading ?? ''}</th>
            {series.map((s) => (
              <th key={s.key} scope="col">
                {s.label}
              </th>
            ))}
            {line ? <th scope="col">{line.label}</th> : null}
            {line?.marks && line.markLabel ? <th scope="col">{line.markLabel}</th> : null}
            {bands?.length && bandsLabel ? <th scope="col">{bandsLabel}</th> : null}
          </tr>
        </thead>
        <tbody>
          {days.map((d, i) => (
            <tr key={d.key}>
              <th scope="row">{d.label}</th>
              {series.map((s, j) => (
                <td key={s.key}>{d.values[j] === null ? noRecord : format(d.values[j] ?? 0)}</td>
              ))}
              {line ? <td>{lineAt(i) === null ? noRecord : (line.format ?? format)(lineAt(i)!)}</td> : null}
              {line?.marks && line.markLabel ? (
                <td>{line.marks[i] ? (line.markDetail?.(i) ?? line.markLabel) : ''}</td>
              ) : null}
              {bands?.length && bandsLabel ? <td>{held(i) ? bandsLabel : ''}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
      {/* Heard only from the keyboard: a pointer passing over would chatter. */}
      <p className="min-h-5 text-xs tabular-nums" aria-live={keyboard ? 'polite' : 'off'}>
        {readout ?? <span className="text-muted">{caption}</span>}
      </p>
    </div>
  );
}

/**
 * A round upper end for a time axis in minutes: whole minutes under three hours, else whole hours with an
 * even half, so the middle tick is round too (8 h and 4 h, 30 min and 15 min).
 */
function niceTimeMax(minutes: number): number {
  for (const m of [10, 20, 30, 40, 60, 90, 120, 180]) if (minutes <= m) return m;
  const hours = minutes / 60;
  for (const h of [4, 6, 8, 10, 12, 16, 20, 30, 40, 60, 80, 100]) if (hours <= h) return h * 60;
  return niceMax(hours) * 60;
}

/** A round upper end for an axis whose middle tick is round too: 1, 2, 4, 6, 8 or 10 times a power of ten. */
function niceMax(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 6 ? 6 : f <= 8 ? 8 : 10) * p;
}

// ------------------------------------------------------------ ranked bars

export interface RankedBar {
  key: string;
  label: string;
  value: number;
  /** The value as printed, e.g. "3 h 20 min". */
  display: string;
  /** What this bar found, in a sentence. Chart and sentence say the same thing. */
  caption: string;
  /** A CSS background for the bar (a pattern), where the bar stands for something drawn elsewhere in that look. */
  fill?: string;
  /** A small picture before the label (a person's face). */
  lead?: ReactNode;
}

/**
 * A ranked list of bars, each with the finding it stands for in words under
 * it. With `onSelect` every bar is a toggle button (`aria-pressed`), so the
 * list can filter what lies below it; the keyboard reaches each in turn.
 */
export function RankedBars({
  bars,
  label,
  selected,
  onSelect,
  max: scale,
  lit,
  onLight,
}: {
  bars: RankedBar[];
  label: string;
  selected?: string | null;
  onSelect?: (key: string | null) => void;
  /** A bar lit from elsewhere (its mark under the pointer on a map). */
  lit?: string | null;
  /** The pointer is on a bar, or left it: so a map can light its mark. */
  onLight?: (key: string | null) => void;
  /** The value a full bar stands for, so two lists of one thing share a scale. */
  max?: number;
}) {
  const calm = useCalm();
  const max = Math.max(1, scale ?? 0, ...bars.map((b) => b.value));
  return (
    <ul className="flex flex-col gap-1" aria-label={label}>
      {bars.map((b, i) => {
        const on = selected === b.key;
        const body = (
          <>
            <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="flex min-w-0 items-baseline gap-1.5 font-medium text-pretty">
                {onSelect && on ? (
                  <svg viewBox="0 0 12 12" className="size-3 shrink-0 self-center text-text" aria-hidden>
                    <path d="M2 6.5 5 9.5 10 3" fill="none" stroke="currentColor" strokeWidth={2} />
                  </svg>
                ) : null}
                {b.lead ? <span className="self-center">{b.lead}</span> : null}
                {b.label}
              </span>
              <span className="text-xs text-muted tabular-nums">{b.display}</span>
            </span>
            <span className={`block w-full rounded-full bg-surface-2 ${b.fill ? 'h-3' : 'h-2'}`} aria-hidden>
              <motion.span
                className={`block h-full rounded-full ${b.fill ? '' : 'bg-accent'}`}
                style={{
                  width: `${Math.max(2, (b.value / max) * 100)}%`,
                  originX: 0,
                  ...(b.fill ? { background: b.fill, minWidth: 14 } : {}),
                }}
                initial={calm ? false : { scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ duration: 0.5, delay: 0.05 + i * 0.06, ease: [0.2, 0.8, 0.2, 1] }}
              />
            </span>
            <span className="text-xs text-pretty text-muted">{b.caption}</span>
          </>
        );
        return (
          <li key={b.key}>
            {onSelect ? (
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(on ? null : b.key)}
                onPointerEnter={onLight ? () => onLight(b.key) : undefined}
                onPointerLeave={onLight ? () => onLight(null) : undefined}
                onFocus={onLight ? () => onLight(b.key) : undefined}
                onBlur={onLight ? () => onLight(null) : undefined}
                className={`flex w-full flex-col gap-1 rounded-lg border-l-4 px-2 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none pointer-coarse:min-h-11 ${on ? 'border-text bg-surface-2' : lit === b.key ? 'border-accent bg-surface-2' : 'border-transparent'}`}
              >
                {body}
              </button>
            ) : (
              <div className="flex flex-col gap-1 px-2 py-2">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// --------------------------------------------------------------- ridgeline

/**
 * A week as stacked ridges: one smooth ridge per weekday, hours across, all on one scale, so the height of a
 * ridge is how much happened, and where the ridges peak is the rhythm of the week. A day without anything is a
 * flat line, never a missing row. One tab stop; the arrow keys move a marker (Home and End jump along a row),
 * the pointer and a tap move it too, and the line under the chart reads out the hour it is on. The same numbers
 * are in a table for screen readers.
 */
export function Ridgeline({
  rows,
  values,
  label,
  cellLabel,
  format,
  columnNames,
  columnTicks,
  caption,
  summary,
  heading,
}: {
  /** The row names, top to bottom (Monday first). */
  rows: string[];
  /** One list of hourly values per row. */
  values: number[][];
  label: string;
  /** What one hour says in the readout, e.g. "Sat, 16:00 to 17:00: 2 h 10 min". */
  cellLabel: (row: number, col: number, value: number) => string;
  /** A value in short form, for the table. */
  format: (value: number) => string;
  /** The column names, for the table. */
  columnNames: string[];
  /** Tick positions in columns; `columns` itself marks the right edge. */
  columnTicks: Array<[number, string]>;
  /** What the readout says while nothing is selected. */
  caption?: string;
  /** One sentence with the answer, read before the chart. */
  summary?: string;
  /** Header of the first column of the table. */
  heading: string;
}) {
  const calm = useCalm();
  const [ref, width] = useWidth<HTMLDivElement>();
  const clip = useId();
  const columns = columnNames.length;
  const [at, setAt] = useState<[number, number] | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [stop, setStop] = useState<[number, number]>([0, 0]);
  const narrow = width > 0 && width < 520;
  const rowH = narrow ? 44 : 28;
  const reach = rowH * 1.7;
  const left = narrow ? 34 : 40;
  const right = 4;
  const axis = 20;
  const height = Math.round(reach + (rows.length - 1) * rowH + axis + 4);
  const innerW = Math.max(0, width - left - right);
  const step = innerW / columns;
  const max = Math.max(1e-9, ...values.flat());
  const base = (r: number) => reach + r * rowH;
  const x = (c: number) => left + (c + 0.5) * step;
  const y = (r: number, v: number) => base(r) - (v / max) * reach;
  /** Where the smoothed ridge really is above column c: its end points are exact, between them it is weighted by the neighbours. */
  const onCrest = (r: number, c: number) => {
    const row = values[r] ?? [];
    const v = row[c] ?? 0;
    const smooth =
      c <= 0 || c >= row.length - 1 ? v : 0.125 * (row[c - 1] ?? 0) + 0.75 * v + 0.125 * (row[c + 1] ?? 0);
    return y(r, smooth);
  };
  const crest = (r: number) => {
    const pts = (values[r] ?? []).map((v, c) => [x(c), y(r, v)] as const);
    if (pts.length === 0) return '';
    // Smooth through the midpoints of the segments, so the line never overshoots a value.
    let d = `M ${left} ${pts[0]![1]} L ${pts[0]![0]} ${pts[0]![1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i]!;
      const [x1, y1] = pts[i + 1]!;
      d += ` Q ${x0} ${y0} ${(x0 + x1) / 2} ${(y0 + y1) / 2}`;
    }
    const last = pts[pts.length - 1]!;
    return `${d} L ${last[0]} ${last[1]} L ${left + innerW} ${last[1]}`;
  };
  const peak = ((): [number, number] | null => {
    let best: [number, number] | null = null;
    values.forEach((row, r) =>
      row.forEach((v, c) => {
        if (v > 0 && (!best || v > (values[best[0]]?.[best[1]] ?? 0))) best = [r, c];
      }),
    );
    return best;
  })();
  const move = (e: ReactKeyboardEvent) => {
    const [r, c] = stop;
    const to: [number, number] | null =
      e.key === 'ArrowRight'
        ? [r, c + 1]
        : e.key === 'ArrowLeft'
          ? [r, c - 1]
          : e.key === 'ArrowDown'
            ? [r + 1, c]
            : e.key === 'ArrowUp'
              ? [r - 1, c]
              : e.key === 'Home'
                ? [r, 0]
                : e.key === 'End'
                  ? [r, columns - 1]
                  : null;
    if (!to) return;
    e.preventDefault();
    const next: [number, number] = [
      Math.max(0, Math.min(rows.length - 1, to[0])),
      Math.max(0, Math.min(columns - 1, to[1])),
    ];
    setKeyboard(true);
    setStop(next);
    setAt(next);
  };
  const point = (e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const box = e.currentTarget.getBoundingClientRect();
    const c = Math.max(0, Math.min(columns - 1, Math.floor((e.clientX - box.left - left) / step)));
    const r = Math.max(
      0,
      Math.min(rows.length - 1, Math.floor((e.clientY - box.top - reach + rowH * 0.6) / rowH)),
    );
    setAt([r, c]);
    setStop([r, c]);
  };
  const shown = at ? cellLabel(at[0], at[1], values[at[0]]?.[at[1]] ?? 0) : null;
  return (
    <div className="flex flex-col gap-2">
      {summary ? <p className="text-sm text-pretty">{summary}</p> : null}
      <div ref={ref} className="relative w-full" style={{ height }}>
        {width > 0 ? (
          <svg
            width={width}
            height={height}
            role="group"
            aria-label={label}
            aria-describedby={`${clip}-table`}
            tabIndex={0}
            onKeyDown={move}
            onFocus={() => setAt((a) => a ?? stop)}
            onBlur={() => {
              setAt(null);
              setKeyboard(false);
            }}
            onPointerMove={(e) => {
              if (e.pointerType !== 'touch') point(e);
            }}
            onPointerDown={(e) => {
              setKeyboard(false);
              point(e);
            }}
            onPointerLeave={(e) => {
              if (e.pointerType !== 'touch') setAt(null);
            }}
            className="block rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <defs>
              <clipPath id={clip}>
                <motion.rect
                  x={left}
                  y={0}
                  height={height}
                  initial={calm ? false : { width: 0 }}
                  animate={{ width: innerW + right }}
                  transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
                />
              </clipPath>
            </defs>
            {rows.map((name, r) => (
              <text
                key={name}
                x={0}
                y={base(r) - 2}
                fontSize={12}
                fill="var(--muted)"
                aria-hidden
                className="select-none"
              >
                {name}
              </text>
            ))}
            <g clipPath={`url(#${clip})`}>
              {rows.map((name, r) => {
                const d = crest(r);
                return (
                  <g key={name}>
                    <path
                      d={`${d} L ${left + innerW} ${base(r)} L ${left} ${base(r)} Z`}
                      fill={tint('accent', 28)}
                    />
                    <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
                  </g>
                );
              })}
            </g>
            {peak ? (
              <circle
                cx={x(peak[1])}
                cy={onCrest(peak[0], peak[1])}
                r={3.5}
                fill="var(--accent)"
                stroke="var(--surface)"
                strokeWidth={1.5}
                aria-hidden
              />
            ) : null}
            {at ? (
              <g aria-hidden>
                <line
                  x1={x(at[1])}
                  x2={x(at[1])}
                  y1={y(at[0], max)}
                  y2={base(at[0])}
                  stroke="var(--text)"
                  strokeWidth={1}
                />
                <circle
                  cx={x(at[1])}
                  cy={onCrest(at[0], at[1])}
                  r={4.5}
                  fill="var(--surface)"
                  stroke="var(--text)"
                  strokeWidth={2}
                />
              </g>
            ) : null}
            {columnTicks.map(([c, text]) => (
              <text
                key={c}
                x={left + c * step}
                y={height - 5}
                fontSize={12}
                fill="var(--muted)"
                textAnchor={c >= columns ? 'end' : c === 0 ? 'start' : 'middle'}
                aria-hidden
                className="select-none"
              >
                {text}
              </text>
            ))}
          </svg>
        ) : null}
      </div>
      <p className="min-h-4 text-xs tabular-nums" aria-live={keyboard ? 'polite' : 'off'}>
        {shown ?? <span className="text-muted">{caption}</span>}
      </p>
      <table id={`${clip}-table`} className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            {columnNames.map((n) => (
              <th key={n} scope="col">
                {n}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((name, r) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {(values[r] ?? []).map((v, c) => (
                <td key={c}>{format(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ----------------------------------------------------------- dot histogram

export interface DotBin {
  key: string;
  /** The class, e.g. "10 to 30 min". */
  label: string;
  count: number;
  /** What the class says in the readout and to screen readers, e.g. "10 to 30 min: 41 sessions". */
  detail: string;
}

/** The most dots a column stacks; one dot then stands for as many things as it takes to fit. */
const DOT_ROWS = 10;

/**
 * Classes side by side, each a stack of dots: where the pile is high is where things happen. One dot is one
 * thing, or a few when there are many (`unitNote` says how many, so the picture is never read as a count of dots).
 * A class with nothing in it is an empty column with its zero, not a gap. One tab stop; the arrow keys, the
 * pointer and a tap select a class, and the line under the chart reads it out.
 */
export function DotHistogram({
  bins,
  label,
  unitNote,
  caption,
}: {
  bins: DotBin[];
  label: string;
  /** Said under the chart when a dot stands for more than one thing. */
  unitNote: (unit: number) => string;
  /** What the readout says while no class is selected. */
  caption?: string;
}) {
  const calm = useCalm();
  const [at, setAt] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [stopAt, setStop] = useState(0);
  const cols = useRef<Array<HTMLDivElement | null>>([]);
  const max = Math.max(1, ...bins.map((b) => b.count));
  const unit = Math.max(1, Math.ceil(max / DOT_ROWS));
  // Rounded, but a class with anything in it keeps at least one dot.
  const dots = (count: number) => (count === 0 ? 0 : Math.max(1, Math.round(count / unit)));
  const n = bins.length;
  const stop = Math.max(0, Math.min(stopAt, n - 1));
  const onKey = (e: ReactKeyboardEvent) => {
    const to =
      e.key === 'ArrowRight'
        ? stop + 1
        : e.key === 'ArrowLeft'
          ? stop - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(n - 1, to));
    setKeyboard(true);
    setStop(next);
    cols.current[next]?.focus();
  };
  return (
    <div className="flex flex-col gap-2">
      <div
        role="group"
        aria-label={label}
        onKeyDown={onKey}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setAt(null);
        }}
        className="flex items-end gap-1 border-b border-border"
        style={{ height: DOT_ROWS * 14 + 8 }}
      >
        {bins.map((b, i) => (
          <div
            key={b.key}
            ref={(el) => {
              cols.current[i] = el;
            }}
            role="img"
            aria-label={b.detail}
            tabIndex={i === stop ? 0 : -1}
            onPointerEnter={() => setAt(i)}
            onPointerDown={() => {
              setKeyboard(false);
              setAt(i);
            }}
            onFocus={() => {
              setAt(i);
              setStop(i);
            }}
            onBlur={() => {
              setAt(null);
              setKeyboard(false);
            }}
            className={`flex h-full min-w-0 flex-1 flex-col-reverse items-center gap-1 rounded-md pb-1 outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-w-11 ${at === i ? 'bg-surface-2' : ''}`}
          >
            {Array.from({ length: dots(b.count) }, (_, k) => (
              <motion.span
                key={k}
                className="size-2.5 shrink-0 rounded-full bg-accent"
                initial={calm ? false : { scale: 0 }}
                animate={{ scale: 1 }}
                transition={{
                  type: 'spring',
                  stiffness: 380,
                  damping: 24,
                  delay: Math.min(0.4, i * 0.04 + k * 0.015),
                }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="flex gap-1 text-xs text-muted tabular-nums" aria-hidden>
        {bins.map((b) => (
          <span
            key={b.key}
            className="flex min-w-0 flex-1 flex-col items-center text-center pointer-coarse:min-w-11"
          >
            <span className="text-text">{b.count}</span>
            <span className="text-pretty">{b.label}</span>
          </span>
        ))}
      </div>
      <p className="min-h-4 text-xs" aria-live={keyboard ? 'polite' : 'off'}>
        {at !== null && bins[at] ? bins[at].detail : <span className="text-muted">{caption}</span>}
      </p>
      {unit > 1 ? <p className="text-xs text-muted">{unitNote(unit)}</p> : null}
    </div>
  );
}

// -------------------------------------------------------------------- lanes

export interface LaneBar {
  key: string;
  /** The lane it sits in: a place or a device. */
  lane: string;
  /** Milliseconds since 1970. */
  start: number;
  end: number;
  /** What the bar says when it is pointed at or reached with the arrow keys: the session in words. */
  readout?: string;
}

/**
 * When a few sessions ran, one lane per place or device, so two bars over the same stretch of time in
 * different lanes read as "at once". Each lane is named in text and the caller lists the sessions as
 * text too, so nothing here depends on colour or on seeing the bars. The chart is one tab stop: the
 * arrow keys (and Home and End) move between the bars, and the line under it reads the one reached,
 * or the caption when none is.
 */
export function Lanes({
  bars,
  lanes,
  label,
  locale,
  caption,
}: {
  bars: LaneBar[];
  lanes: Array<{ key: string; label: string }>;
  label: string;
  locale: string;
  /** What the chart shows, in a sentence; read when no bar is chosen. */
  caption?: string;
}) {
  const calm = useCalm();
  const [at, setAt] = useState<number | null>(null);
  if (bars.length === 0) return null;
  const move = (key: string) => {
    const last = bars.length - 1;
    const step =
      key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0;
    if (key === 'Home') return 0;
    if (key === 'End') return last;
    if (step === 0) return undefined;
    return at === null ? (step > 0 ? 0 : last) : Math.max(0, Math.min(last, at + step));
  };
  const from = Math.min(...bars.map((b) => b.start));
  const to = Math.max(...bars.map((b) => b.end), from + 60_000);
  const span = to - from;
  const stamp = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  return (
    <div className="flex flex-col gap-1">
      <ul
        role="group"
        aria-label={label}
        tabIndex={0}
        className="flex flex-col gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
        onBlur={() => setAt(null)}
        onPointerLeave={() => setAt(null)}
        onKeyDown={(e) => {
          const next = move(e.key);
          if (next === undefined) return;
          e.preventDefault();
          setAt(next);
        }}
      >
        {lanes.map((lane) => (
          <li
            key={lane.key}
            className="grid grid-cols-1 items-center gap-x-3 gap-y-0.5 sm:grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)]"
          >
            <span className="truncate text-xs text-muted">{lane.label}</span>
            <span className="relative block h-5 rounded-full bg-surface-2">
              {bars
                .filter((b) => b.lane === lane.key)
                .map((b, i) => (
                  <motion.span
                    key={b.key}
                    onPointerEnter={() => setAt(bars.indexOf(b))}
                    className={`absolute inset-y-0.5 rounded-full ${bars[at ?? -1] === b ? 'bg-text' : 'bg-accent'}`}
                    style={{
                      left: `${((b.start - from) / span) * 100}%`,
                      width: `max(6px, ${((b.end - b.start) / span) * 100}%)`,
                      originX: 0,
                    }}
                    initial={calm ? false : { scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 0.4, delay: i * 0.04, ease: [0.2, 0.8, 0.2, 1] }}
                  />
                ))}
            </span>
          </li>
        ))}
      </ul>
      <p className="flex justify-between gap-3 text-xs text-muted tabular-nums" aria-hidden>
        <span>{stamp.format(from)}</span>
        <span>{stamp.format(to)}</span>
      </p>
      <p className="min-h-4 text-xs text-pretty" aria-live="polite">
        {at !== null && bars[at]?.readout ? (
          bars[at].readout
        ) : caption ? (
          <span className="text-muted">{caption}</span>
        ) : null}
      </p>
    </div>
  );
}

// ----------------------------------------------------------------- standing

export interface StandingMark {
  key: string;
  /** Milliseconds since 1970. */
  t: number;
  /** Standing right after it. */
  v: number;
  /** A confirmed signal, an adjustment by hand, or a movement taken back: three shapes, so colour is not needed. */
  shape: 'signal' | 'manual' | 'back';
  /** The sentence the readout says. */
  label: string;
  /** Its cause in a few words, for the table. */
  what: string;
}

function MarkShape({
  shape,
  x,
  y,
  ring,
}: {
  shape: StandingMark['shape'];
  x: number;
  y: number;
  ring?: 'focus' | 'hover';
}) {
  return (
    <g>
      {ring ? (
        <circle
          cx={x}
          cy={y}
          r={11}
          fill="none"
          stroke={ring === 'focus' ? 'var(--accent)' : 'var(--text)'}
          strokeWidth={2}
        />
      ) : null}
      {shape === 'manual' ? (
        <path
          d={`M ${x} ${y - 7} L ${x + 7} ${y} L ${x} ${y + 7} L ${x - 7} ${y} Z`}
          fill="var(--text)"
          stroke="var(--surface)"
          strokeWidth={2}
        />
      ) : (
        <circle
          cx={x}
          cy={y}
          r={5.5}
          fill={shape === 'back' ? 'var(--surface)' : 'var(--text)'}
          stroke={shape === 'back' ? 'var(--text)' : 'var(--surface)'}
          strokeWidth={2}
        />
      )}
    </g>
  );
}

/** A mark's own shape, small, for a legend or a list row. */
export function MarkSwatch({ shape }: { shape: StandingMark['shape'] | 'ahead' }) {
  return (
    <svg width={18} height={16} viewBox="0 0 18 16" aria-hidden className="shrink-0">
      {shape === 'ahead' ? (
        <line
          x1={1}
          x2={17}
          y1={8}
          y2={8}
          stroke="var(--accent)"
          strokeWidth={2}
          strokeDasharray="5 4"
          strokeLinecap="round"
        />
      ) : (
        <MarkShape shape={shape} x={9} y={8} />
      )}
    </svg>
  );
}

/**
 * How a person's standing moved: a line over time, one step down where an admin accepted something and a
 * slope back up as it wears off, with a mark at every decision (a different shape for a signal, a hand
 * adjustment and a movement taken back) and a dashed stretch to the day it is clean again if nothing else
 * is confirmed. The scale starts where the data does, so a small dip is visible, and 100 is always the top.
 *
 * Keyboard: the chart is one tab stop; Left and Right move between the marks, Home and End jump to the
 * first and last, and the line under the chart says what the mark is (read aloud only while the keyboard
 * drives it). The pointer reads the nearest mark within a fingertip. Every mark is also in a table for a
 * screen reader. Nothing animates under reduced motion.
 */
export function StandingChart({
  points,
  ahead,
  marks,
  now,
  label,
  help,
  hint,
  locale,
  texts,
}: {
  /** The past, oldest first, ending at `now`. */
  points: Array<{ t: number; v: number }>;
  /** From `now` to the day it is clean again; empty when there is nothing ahead. */
  ahead: Array<{ t: number; v: number }>;
  marks: StandingMark[];
  now: number;
  label: string;
  help: string;
  /** What the line under the chart says while no mark is chosen. */
  hint: string;
  locale: string;
  texts: {
    today: string;
    legend: { signal: string; manual: string; back: string; ahead: string };
    table: { when: string; what: string; after: string };
    tableNow: string;
  };
}) {
  const calm = useCalm();
  const [ref, width] = useWidth<HTMLDivElement>();
  const helpId = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [keys, setKeys] = useState(false);
  const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
  const height = 190;
  const pad = { l: 36, r: 12, t: 12, b: 28 };
  const t0 = points[0]?.t ?? now;
  const t1 = Math.max(ahead.at(-1)?.t ?? now, t0 + 86_400_000);
  const low = Math.min(...points.map((p) => p.v), ...ahead.map((p) => p.v), ...marks.map((m) => m.v), 100);
  const lo = Math.min(80, Math.max(0, Math.floor((low - 1) / 10) * 10));
  const inner = { w: Math.max(40, width - pad.l - pad.r), h: height - pad.t - pad.b };
  const x = (t: number) => pad.l + ((t - t0) / (t1 - t0)) * inner.w;
  const y = (v: number) => pad.t + (1 - (v - lo) / (100 - lo)) * inner.h;
  const line = (ps: Array<{ t: number; v: number }>) =>
    ps.map((p, i) => `${i ? 'L' : 'M'} ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const past = line(points);
  const area =
    points.length > 1
      ? `${past} L ${x(points.at(-1)!.t).toFixed(1)} ${y(lo)} L ${x(points[0]!.t).toFixed(1)} ${y(lo)} Z`
      : '';
  const ticks = [...new Set([100, 80, 50, lo])].filter((v) => v >= lo && v <= 100);
  const active = hover ?? (keys ? cursor : null);
  const shown = active !== null ? marks[active] : undefined;
  const move = (to: number) => {
    setCursor(Math.max(0, Math.min(marks.length - 1, to)));
    setHover(null);
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (marks.length === 0) return;
    if (e.key === 'ArrowRight') move(cursor === null ? 0 : cursor + 1);
    else if (e.key === 'ArrowLeft') move(cursor === null ? marks.length - 1 : cursor - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(marks.length - 1);
    else return;
    e.preventDefault();
  };
  // The nearest mark within a fingertip of the pointer: a tap near a mark reads it.
  const near = (clientX: number, clientY: number, rect: DOMRect): number | null => {
    let best: number | null = null;
    let bestD = 22;
    marks.forEach((m, i) => {
      const d = Math.hypot(x(m.t) - (clientX - rect.left), y(m.v) - (clientY - rect.top));
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };
  const used = new Set(marks.map((m) => m.shape));
  return (
    <div className="flex flex-col gap-2">
      <p id={helpId} className="sr-only">
        {help}
      </p>
      <div
        role="group"
        aria-label={label}
        aria-describedby={helpId}
        tabIndex={marks.length > 0 ? 0 : undefined}
        onKeyDown={onKey}
        onFocus={() => setKeys(true)}
        onBlur={() => setKeys(false)}
        onPointerDown={() => setKeys(false)}
        className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <div ref={ref} className="relative w-full" style={{ height }} onPointerLeave={() => setHover(null)}>
          {width > 0 ? (
            <svg
              width={width}
              height={height}
              aria-hidden
              className="absolute top-0 left-0 touch-pan-y overflow-visible"
              onPointerMove={(e) =>
                setHover(near(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))
              }
              onClick={(e) => {
                const i = near(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
                if (i !== null) setCursor(i);
              }}
            >
              {ticks.map((v) => (
                <g key={v}>
                  <line
                    x1={pad.l}
                    x2={pad.l + inner.w}
                    y1={y(v)}
                    y2={y(v)}
                    stroke="var(--border)"
                    strokeWidth={1}
                  />
                  <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--muted)">
                    {v}
                  </text>
                </g>
              ))}
              {area ? <path d={area} fill={tint('accent', 12)} /> : null}
              {points.length > 1 ? (
                <motion.path
                  d={past}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={calm ? false : { pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
                />
              ) : null}
              {ahead.length > 0 ? (
                <>
                  <line
                    x1={x(now)}
                    x2={x(now)}
                    y1={pad.t}
                    y2={pad.t + inner.h}
                    stroke="var(--border)"
                    strokeWidth={1}
                  />
                  <path
                    d={line([{ t: now, v: points.at(-1)?.v ?? 100 }, ...ahead.filter((p) => p.t > now)])}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              ) : null}
              <text x={pad.l} y={height - 6} textAnchor="start" fontSize={12} fill="var(--muted)">
                {day.format(t0)}
              </text>
              {ahead.length > 0 && x(now) - pad.l > 90 && pad.l + inner.w - x(now) > 90 ? (
                <text x={x(now)} y={height - 6} textAnchor="middle" fontSize={12} fill="var(--muted)">
                  {texts.today}
                </text>
              ) : null}
              <text x={pad.l + inner.w} y={height - 6} textAnchor="end" fontSize={12} fill="var(--muted)">
                {day.format(t1)}
              </text>
              {marks.map((m, i) => (
                <MarkShape
                  key={m.key}
                  shape={m.shape}
                  x={x(m.t)}
                  y={y(m.v)}
                  ring={active === i ? (hover === i ? 'hover' : 'focus') : undefined}
                />
              ))}
            </svg>
          ) : null}
        </div>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
        {(['signal', 'manual', 'back'] as const)
          .filter((s) => used.has(s))
          .map((s) => (
            <li key={s} className="flex items-center gap-1.5">
              <MarkSwatch shape={s} />
              {texts.legend[s]}
            </li>
          ))}
        {ahead.length > 0 ? (
          <li className="flex items-center gap-1.5">
            <MarkSwatch shape="ahead" />
            {texts.legend.ahead}
          </li>
        ) : null}
      </ul>
      <p
        className="min-h-5 text-xs text-muted tabular-nums"
        aria-live={keys ? 'polite' : 'off'}
        aria-atomic="true"
      >
        {shown ? <span className="text-text">{shown.label}</span> : hint}
      </p>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">{texts.table.when}</th>
            <th scope="col">{texts.table.what}</th>
            <th scope="col">{texts.table.after}</th>
          </tr>
        </thead>
        <tbody>
          {marks.map((m) => (
            <tr key={m.key}>
              <td>{day.format(m.t)}</td>
              <td>{m.what}</td>
              <td>{m.v}</td>
            </tr>
          ))}
          <tr>
            <td>{day.format(now)}</td>
            <td>{texts.tableNow}</td>
            <td>{points.at(-1)?.v ?? 100}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------ case timeline

/** What happened to a signal, from the weakest to the strongest: the strongest in a cell is the one drawn. */
export type CaseMark = 'raised' | 'reopened' | 'acknowledged' | 'expected' | 'confirmed';
const CASE_ORDER: CaseMark[] = ['raised', 'reopened', 'acknowledged', 'expected', 'confirmed'];

export interface CaseLane {
  key: string;
  name: string;
  /** A quieter line after the name: how many things happened in all. */
  sub?: string;
}

export interface CaseCell {
  lane: string;
  bucket: number;
  counts: Partial<Record<CaseMark, number>>;
  /** What a screen reader hears, and the line under the chart while the cell is under the pointer or has the focus. */
  label: string;
}

/**
 * One mark: each kind of event has its own shape, so no two look alike in either theme, or in grey:
 * an open ring (found), a cross (reopened), a dot (acknowledged), a square (expected), a diamond
 * (confirmed). The size grows with how often it happened, from 8 to 16 px.
 */
export function CaseGlyph({ mark, size = 12 }: { mark: CaseMark; size?: number }) {
  const ink = mark === 'confirmed' ? 'var(--accent)' : 'var(--text)';
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden className="shrink-0">
      {mark === 'raised' ? (
        <circle cx="8" cy="8" r="5.5" fill="none" stroke={ink} strokeWidth="2" />
      ) : mark === 'reopened' ? (
        <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />
      ) : mark === 'acknowledged' ? (
        <circle cx="8" cy="8" r="5" fill={ink} />
      ) : mark === 'expected' ? (
        <rect x="3" y="3" width="10" height="10" rx="1.5" fill={ink} />
      ) : (
        <path d="M8 1.5L14.5 8L8 14.5L1.5 8z" fill={ink} />
      )}
    </svg>
  );
}

/**
 * When things happened to signals, one lane per person (or per detection for one person), one cell per
 * week or month. A cell shows the strongest thing that happened in it, as large as how often. A cell is a
 * button (it shows that person's log for that time). One tab stop: Left and Right move between the
 * cells that have something in the lane, Up and Down to the nearest in the next lane, Home and End to the
 * first and last; the line under the chart says what the cell under the pointer, or else the one with the
 * focus, holds. The marks come in unless motion is reduced. A lane's name is a pointer shortcut for what
 * the person picker does.
 */
export function CaseTimeline({
  lanes,
  count,
  cells,
  marks,
  axis,
  label,
  hint,
  help,
  picked,
  onPick,
  onLane,
}: {
  lanes: CaseLane[];
  /** Cells per lane. */
  count: number;
  cells: CaseCell[];
  /** The legend: the words for each kind that is drawn. */
  marks: Record<CaseMark, string>;
  /** The first and the last period, under the chart. */
  axis: [string, string];
  label: string;
  /** What the line under the chart says while no cell is under the pointer or has the focus. */
  hint: string;
  /** The keys, for a screen reader only. */
  help: string;
  /** The cell the list below is showing, if it is one of these. */
  picked?: { lane?: string; bucket: number } | null;
  onPick: (lane: string, bucket: number) => void;
  onLane?: (lane: string) => void;
}) {
  const calm = useCalm();
  const helpId = useId();
  const byLane = new Map<string, Map<number, CaseCell>>();
  for (const c of cells) (byLane.get(c.lane) ?? byLane.set(c.lane, new Map()).get(c.lane)!).set(c.bucket, c);
  const filled = lanes.map((l) => [...(byLane.get(l.key)?.keys() ?? [])].sort((a, b) => a - b));
  const first = (() => {
    for (let r = 0; r < lanes.length; r++) if (filled[r]!.length) return { r, b: filled[r]![0]! };
    return null;
  })();
  const [stop, setStop] = useState<{ r: number; b: number } | null>(null);
  const [hover, setHover] = useState<CaseCell | null>(null);
  const [focus, setFocus] = useState<CaseCell | null>(null);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const at = stop && filled[stop.r]?.includes(stop.b) ? stop : first;
  const go = (r: number, b: number) => {
    setStop({ r, b });
    refs.current.get(`${r}:${b}`)?.focus();
  };
  const onKey = (e: ReactKeyboardEvent, r: number, b: number) => {
    const row = filled[r]!;
    const i = row.indexOf(b);
    if (e.key === 'ArrowRight' && i < row.length - 1) go(r, row[i + 1]!);
    else if (e.key === 'ArrowLeft' && i > 0) go(r, row[i - 1]!);
    else if (e.key === 'Home') go(r, row[0]!);
    else if (e.key === 'End') go(r, row[row.length - 1]!);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      for (let n = r + step; n >= 0 && n < lanes.length; n += step) {
        if (!filled[n]!.length) continue;
        const near = filled[n]!.reduce((best, x) => (Math.abs(x - b) < Math.abs(best - b) ? x : best));
        go(n, near);
        break;
      }
    } else return;
    e.preventDefault();
  };
  // Choosing a mark replaces the chart's lanes (the people become the person's detections), and the mark
  // that had the focus goes with them: the focus moves to the cell that replaces it, never to the page.
  const wanted = useRef<number | null>(null);
  const laneKeys = lanes.map((l) => l.key).join('|');
  // On a phone the chart is wider than the card: it opens at its right end (now), fading where there is more.
  const [scroller, fade] = useEdgeFade<HTMLDivElement>(`${count}:${laneKeys}`, '[data-chart-end]');
  useEffect(() => {
    const b = wanted.current;
    if (b === null) return;
    wanted.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    let best: { r: number; b: number; d: number } | null = null;
    filled.forEach((row, r) => {
      for (const x of row) if (!best || Math.abs(x - b) < best.d) best = { r, b: x, d: Math.abs(x - b) };
    });
    if (best) go((best as { r: number }).r, (best as { b: number }).b);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the lanes were replaced
  }, [laneKeys]);
  const active = hover ?? focus;
  // The legend names what is drawn: a mark hidden by a stronger one in its cell is in the cell's words, not here.
  const strongestOf = (c: CaseCell) => [...CASE_ORDER].reverse().find((m) => (c.counts[m] ?? 0) > 0);
  const used = CASE_ORDER.filter((m) => cells.some((c) => strongestOf(c) === m));
  const biggest = Math.max(1, ...cells.map((c) => CASE_ORDER.reduce((s, m) => s + (c.counts[m] ?? 0), 0)));
  return (
    <div className="flex flex-col gap-2">
      <p id={helpId} className="sr-only">
        {help}
      </p>
      {/* A cell is never narrower than 28 px: on a phone the chart scrolls sideways inside the card, as a whole. */}
      <div ref={scroller} style={fade} className="-mx-1 overflow-x-auto px-1 py-0.5">
        <div style={{ minWidth: count * 28 }}>
          <ul
            className="flex flex-col"
            aria-label={label}
            aria-describedby={helpId}
            onPointerLeave={() => setHover(null)}
          >
            {lanes.map((lane, r) => (
              <li
                key={lane.key}
                className="grid grid-cols-1 items-center gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)]"
              >
                {onLane ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => onLane(lane.key)}
                    className="flex min-h-7 min-w-0 items-baseline gap-2 rounded-lg px-2 text-left outline-none hover:bg-surface-2 max-sm:sticky max-sm:left-0 max-sm:justify-self-start"
                  >
                    <span className="truncate text-sm font-medium">{lane.name}</span>
                    {lane.sub ? (
                      <span className="shrink-0 text-xs text-muted tabular-nums">{lane.sub}</span>
                    ) : null}
                  </button>
                ) : (
                  <span className="flex min-w-0 items-baseline gap-2 px-2 max-sm:sticky max-sm:left-0 max-sm:justify-self-start">
                    <span className="truncate text-sm font-medium">{lane.name}</span>
                    {lane.sub ? (
                      <span className="shrink-0 text-xs text-muted tabular-nums">{lane.sub}</span>
                    ) : null}
                  </span>
                )}
                <span
                  className="grid h-9 rounded-lg bg-surface-2 pointer-coarse:h-11"
                  style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
                >
                  {Array.from({ length: count }, (_, b) => {
                    const cell = byLane.get(lane.key)?.get(b);
                    if (!cell) return <span key={b} aria-hidden />;
                    const strongest = [...CASE_ORDER].reverse().find((m) => (cell.counts[m] ?? 0) > 0)!;
                    const total = CASE_ORDER.reduce((s, m) => s + (cell.counts[m] ?? 0), 0);
                    const size = 8 + Math.round(8 * Math.sqrt(Math.min(1, total / Math.min(biggest, 6))));
                    const on =
                      !!picked &&
                      picked.bucket === b &&
                      (picked.lane === undefined || picked.lane === lane.key);
                    return (
                      <button
                        key={b}
                        ref={(el) => {
                          if (el) refs.current.set(`${r}:${b}`, el);
                          else refs.current.delete(`${r}:${b}`);
                        }}
                        type="button"
                        data-case-cell={`${lane.key}:${b}`}
                        aria-label={cell.label}
                        aria-pressed={on}
                        tabIndex={at && at.r === r && at.b === b ? 0 : -1}
                        onClick={() => {
                          wanted.current = b;
                          onPick(lane.key, b);
                        }}
                        onKeyDown={(e) => onKey(e, r, b)}
                        onFocus={() => {
                          setStop({ r, b });
                          setFocus(cell);
                        }}
                        onBlur={(e) => {
                          if (!(e.relatedTarget as HTMLElement | null)?.closest('[data-case-cell]'))
                            setFocus(null);
                        }}
                        onPointerEnter={() => setHover(cell)}
                        className={`relative grid min-w-0 place-items-center rounded-lg outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-accent ${
                          on ? 'bg-surface' : ''
                        }`}
                      >
                        <motion.span
                          className="grid place-items-center"
                          initial={calm ? false : { scale: 0 }}
                          animate={{ scale: 1 }}
                          transition={{
                            duration: 0.2,
                            delay: Math.min(b, 8) * 0.03,
                            ease: [0.2, 0.8, 0.2, 1],
                          }}
                        >
                          <CaseGlyph mark={strongest} size={size} />
                        </motion.span>
                        {on ? (
                          <span
                            aria-hidden
                            className="absolute inset-x-1 bottom-0.5 h-0.5 rounded-full bg-text"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </span>
              </li>
            ))}
          </ul>
          <div
            className="mt-1 grid grid-cols-1 gap-x-4 sm:grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)]"
            aria-hidden
          >
            <span className="hidden sm:block" />
            <p className="flex justify-between gap-3 text-xs text-muted tabular-nums">
              <span>{axis[0]}</span>
              <span data-chart-end>{axis[1]}</span>
            </p>
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
          {used.map((m) => (
            <li key={m} className="flex items-center gap-1.5">
              <CaseGlyph mark={m} size={14} />
              {marks[m]}
            </li>
          ))}
        </ul>
        <p className="min-h-5 text-xs text-muted" aria-hidden>
          {active ? <span className="text-text">{active.label}</span> : hint}
        </p>
      </div>
    </div>
  );
}
