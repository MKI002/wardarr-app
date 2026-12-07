// The origin map: a world map drawn from a file that ships with Wardarr (no
// tiles, no map service), with the places plays came from. A town or region is
// a dot at the point the location database gave, with a dashed ring for how
// unsure it was when that ring is wider than the dot; a place known only as a
// country is the country, hatched, never a point. Dashed lines join the two
// places of a pair to look at. The map is one Tab stop: arrow keys go from
// place to place in the order of the list, Enter picks (Escape, for the whole
// page, lets go).
import { countryMainKm, naturalEarth, type Spot } from '@wardarr/core';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useWidth } from '../charts';

interface World {
  k: number;
  x0: number;
  y0: number;
  width: number;
  height: number;
  countries: Record<string, string>;
}

// The outlines are a separate file in the build: it loads when the map first shows.
let loaded: World | null = null;
function useWorld(): World | null | 'failed' {
  const [world, setWorld] = useState<World | null | 'failed'>(loaded);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    import('../../assets/world.json')
      .then((m) => {
        loaded = m.default as unknown as World;
        if (live) setWorld(loaded);
      })
      .catch(() => live && setWorld('failed'));
    return () => {
      live = false;
    };
  }, []);
  return world;
}

export interface MapMark {
  key: string;
  /** Town or region: a dot at its point. Country: the country itself. */
  level: 'city' | 'region' | 'country';
  country: string;
  spot: Spot;
  plays: number;
  /** What a screen reader and the line under the map say about it. */
  label: string;
}

export interface MapArc {
  id: string;
  a: string;
  b: string;
  /** Pair of the chosen person, or the only one: drawn heavier. */
  strong: boolean;
}

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MIN_SPAN = 260;
/** Dot radius in px from the fewest to the most plays; smaller at the whole-world view, where places lie close together. */
const R_RANGE = { places: [5, 15], world: [3, 8] } as const;

/** Smallest box that holds the marks (and the doubt around them), in the shape of the drawing area. */
function fit(world: World, marks: MapMark[], aspect: number, mode: 'places' | 'world'): View {
  const whole = { x: 0, y: 0, w: world.width, h: world.height };
  let box = whole;
  if (mode === 'places' && marks.length > 0) {
    const perKm = world.k / 6371;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const m of marks) {
      const p = naturalEarth(m.spot.lat, m.spot.lon);
      const x = (p.x - world.x0) * world.k;
      const y = (world.y0 - p.y) * world.k;
      // A country says "somewhere in it": the box holds most of it, not only its middle.
      const r = m.level === 'country' ? countryMainKm(m.country) * perKm * 0.7 : m.spot.radiusKm * perKm;
      x0 = Math.min(x0, x - r);
      x1 = Math.max(x1, x + r);
      y0 = Math.min(y0, y - r);
      y1 = Math.max(y1, y + r);
    }
    const pad = 0.22;
    const w = Math.max(MIN_SPAN, (x1 - x0) * (1 + pad * 2));
    const h = Math.max(MIN_SPAN / aspect, (y1 - y0) * (1 + pad * 2));
    box = { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
  }
  // The drawing area has its own shape: grow the box on one side until it fits.
  const w = Math.max(box.w, box.h * aspect);
  const h = w / aspect;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** One country's outline layer: redrawn only when the view or the countries with places change. */
const Land = memo(function Land({
  world,
  hatch,
  hatched,
  chosen,
  onPick,
  onHover,
}: {
  world: World;
  hatch: string;
  hatched: ReadonlySet<string>;
  chosen: string | null;
  onPick: (country: string) => void;
  onHover: (country: string | null) => void;
}) {
  return (
    <g>
      {Object.entries(world.countries).map(([code, d]) => {
        const on = hatched.has(code);
        return (
          <path
            key={code}
            d={d}
            fill={on ? `url(#${hatch})` : 'var(--border)'}
            stroke={chosen === code ? 'var(--text)' : 'var(--surface)'}
            strokeWidth={chosen === code ? 2 : 0.7}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            onClick={on ? () => onPick(code) : undefined}
            onPointerEnter={on ? () => onHover(code) : undefined}
            onPointerLeave={on ? () => onHover(null) : undefined}
            style={on ? { cursor: 'pointer' } : undefined}
          />
        );
      })}
    </g>
  );
});

export function OriginMap({
  marks,
  arcs,
  selected,
  onSelect,
  mode,
  label,
  summary,
  loadingText,
  failedText,
  onRings,
}: {
  marks: MapMark[];
  arcs: MapArc[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  mode: 'places' | 'world';
  label: string;
  /** What the line under the map says while no place is under the pointer or the focus. */
  summary: string | null;
  loadingText: string;
  failedText: string;
  /** Whether any dashed ring of doubt is drawn at this zoom, so the legend can promise it only then. */
  onRings?: (drawn: boolean) => void;
}) {
  const world = useWorld();
  const [box, width] = useWidth<HTMLDivElement>();
  const hatch = useId().replace(/:/g, '');
  const height = Math.max(260, Math.min(520, Math.round(width * 0.78)));
  const aspect = width > 0 ? width / height : 2;
  const ready = world && world !== 'failed';
  const view = useMemo(
    () => (ready ? fit(world, marks, aspect, mode) : null),
    [ready, world, marks, aspect, mode],
  );

  // The marks in the order of the list, so the arrow keys and the list agree.
  const order = marks;
  const [stop, setStop] = useState(0);
  const [active, setActive] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const at = Math.max(0, Math.min(stop, order.length - 1));
  const go = (i: number) => {
    const next = Math.max(0, Math.min(order.length - 1, i));
    setStop(next);
    buttons.current[next]?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    setKeyboard(true);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(order.length - 1);
    else return;
    e.preventDefault();
  };

  const shownKey = active ?? selected;
  const shown = marks.find((m) => m.key === shownKey) ?? null;
  const hatched = useMemo(
    () => new Set(marks.filter((m) => m.level === 'country').map((m) => m.country)),
    [marks],
  );
  const chosenCountry = marks.find((m) => m.key === selected && m.level === 'country')?.country ?? null;
  const byCountry = useMemo(
    () => new Map(marks.filter((m) => m.level === 'country').map((m) => [m.country, m.key])),
    [marks],
  );

  const pickCountry = useCallback(
    (c: string) => {
      const key = byCountry.get(c);
      if (key) onSelect(selected === key ? null : key);
    },
    [byCountry, selected, onSelect],
  );

  const hoverCountry = useCallback(
    (c: string | null) => setActive(c ? (byCountry.get(c) ?? null) : null),
    [byCountry],
  );

  // Everything but the land is drawn in screen pixels, so a dot is the same size at every zoom.
  const project = (spot: Spot): { x: number; y: number; perKm: number } | null => {
    if (!view || !world || world === 'failed') return null;
    const s = width / view.w;
    const p = naturalEarth(spot.lat, spot.lon);
    return {
      x: ((p.x - world.x0) * world.k - view.x) * s,
      y: ((world.y0 - p.y) * world.k - view.y) * s,
      perKm: (world.k / 6371) * s,
    };
  };
  const maxPlays = Math.max(1, ...marks.map((m) => m.plays));
  const [rMin, rMax] = R_RANGE[mode];
  const radius = (plays: number) => rMin + (rMax - rMin) * Math.sqrt(plays / maxPlays);
  const spots = new Map(marks.map((m) => [m.key, { m, at: project(m.spot) }]));
  // The hatching is laid on the land, which is scaled; its stripes are sized to come out the same on the screen.
  const scale = view && width > 0 ? width / view.w : 1;
  const rings = marks.some((m) => {
    const p = spots.get(m.key)?.at;
    return !!p && m.level !== 'country' && m.spot.radiusKm * p.perKm > radius(m.plays) + 1.5;
  });
  useEffect(() => onRings?.(rings), [rings, onRings]);

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={box}
        className="relative w-full overflow-hidden rounded-xl border border-border bg-surface"
        style={{ height }}
        onPointerMove={() => setKeyboard(false)}
      >
        {!ready ? (
          <p
            className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-muted"
            role="status"
          >
            {world === 'failed' ? failedText : loadingText}
          </p>
        ) : view && width > 0 ? (
          <>
            <svg
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              aria-hidden
              className="absolute inset-0"
            >
              <defs>
                <pattern
                  id={hatch}
                  width={7 / scale}
                  height={7 / scale}
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width={7 / scale} height={7 / scale} fill="var(--border)" />
                  <line x1="0" y1="0" x2="0" y2={7 / scale} stroke="var(--accent)" strokeWidth={2 / scale} />
                </pattern>
                <pattern
                  id={`${hatch}px`}
                  width="7"
                  height="7"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width="7" height="7" fill="var(--border)" />
                  <line x1="0" y1="0" x2="0" y2="7" stroke="var(--accent)" strokeWidth="2" />
                </pattern>
              </defs>
              <g transform={`scale(${width / view.w}) translate(${-view.x} ${-view.y})`}>
                <Land
                  world={world}
                  hatch={hatch}
                  hatched={hatched}
                  chosen={chosenCountry}
                  onPick={pickCountry}
                  onHover={hoverCountry}
                />
              </g>
              {marks.map((m) => {
                const p = spots.get(m.key)?.at;
                if (!p || m.level === 'country') return null;
                const r = radius(m.plays);
                const doubt = m.spot.radiusKm * p.perKm;
                const on = m.key === selected;
                const hot = m.key === active;
                return (
                  <g key={m.key}>
                    {doubt > r + 1.5 ? (
                      <circle
                        cx={p.x}
                        cy={p.y}
                        r={doubt}
                        fill="none"
                        stroke={on || hot ? 'var(--text)' : 'var(--muted)'}
                        strokeWidth={1.5}
                        strokeDasharray="3 3"
                      />
                    ) : null}
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={r}
                      fill={on ? 'var(--text)' : 'var(--accent)'}
                      stroke={on || hot ? 'var(--text)' : 'var(--surface)'}
                      strokeWidth={on || hot ? 2.5 : 1.5}
                    />
                  </g>
                );
              })}
              {/* A country too small to see at this zoom gets a ring as wide as the country, never a point. */}
              {marks.map((m) => {
                const p = spots.get(m.key)?.at;
                if (!p || m.level !== 'country') return null;
                const r = countryMainKm(m.country) * p.perKm;
                if (r >= 7) return null;
                return (
                  <circle
                    key={m.key}
                    cx={p.x}
                    cy={p.y}
                    r={7}
                    fill={`url(#${hatch}px)`}
                    stroke={m.key === selected ? 'var(--text)' : 'var(--accent)'}
                    strokeWidth={m.key === selected ? 2.5 : 1.5}
                  />
                );
              })}
              {arcs.map((a) => {
                const from = spots.get(a.a)?.at;
                const to = spots.get(a.b)?.at;
                if (!from || !to) return null;
                // A curve bulging to one side, so two places on a line still show a line and not a dash on the map.
                const mx = (from.x + to.x) / 2;
                const my = (from.y + to.y) / 2;
                const dx = to.x - from.x;
                const dy = to.y - from.y;
                const bend = Math.min(0.28 * Math.hypot(dx, dy), 90);
                const side = dx >= 0 ? -1 : 1;
                const len = Math.hypot(dx, dy) || 1;
                const cx = mx + (side * -dy * bend) / len;
                const cy = my + (side * dx * bend) / len;
                return (
                  <path
                    key={a.id}
                    d={`M${from.x} ${from.y}Q${cx} ${cy} ${to.x} ${to.y}`}
                    fill="none"
                    stroke="var(--text)"
                    strokeWidth={a.strong ? 2.5 : 1.5}
                    strokeDasharray="7 5"
                    strokeLinecap="round"
                  />
                );
              })}
            </svg>
            {/* The land under the marks takes the pointer; only the buttons catch it themselves. */}
            <div role="group" aria-label={label} className="pointer-events-none absolute inset-0">
              {order.map((m, i) => {
                const p = spots.get(m.key)?.at;
                if (!p) return null;
                const size = m.level === 'country' ? 28 : Math.max(28, radius(m.plays) * 2 + 6);
                return (
                  <button
                    key={m.key}
                    ref={(el) => {
                      buttons.current[i] = el;
                    }}
                    type="button"
                    aria-pressed={m.key === selected}
                    aria-label={m.label}
                    tabIndex={i === at ? 0 : -1}
                    onClick={() => onSelect(m.key === selected ? null : m.key)}
                    onKeyDown={(e) => onKey(e, i)}
                    onFocus={() => {
                      setStop(i);
                      setActive(m.key);
                    }}
                    onBlur={() => setActive((a) => (a === m.key ? null : a))}
                    onPointerEnter={() => setActive(m.key)}
                    onPointerLeave={() => setActive((a) => (a === m.key ? null : a))}
                    className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-full focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none pointer-coarse:!size-11`}
                    style={{ left: p.x, top: p.y, width: size, height: size }}
                  />
                );
              })}
            </div>
          </>
        ) : null}
      </div>
      {/* Live only for the keyboard: a pointer passing over a dot does not talk over the screen reader. */}
      <p className="min-h-5 text-sm text-pretty" role="status" aria-live={keyboard ? 'polite' : 'off'}>
        {shown ? shown.label : summary}
      </p>
    </div>
  );
}
