// The mark for how an indexer gets into an app (synced by Prowlarr, added by
// hand, twice, missing, switched off), used in an indexer's details; shape
// carries the state, not colour alone.
import { CELL_TONE, type CellState } from '../../lib/insights';
import { toneColor } from '../charts';

/** The mark of a matrix cell. Shape carries the state too, so colour is never alone. */
/** A cell's state, plus "orphan": the app still has it, Prowlarr no longer does. */
export type GlyphState = CellState | 'orphan';

export function CellGlyph({ state, size = 14 }: { state: GlyphState | null; size?: number }) {
  const r = size / 2;
  const c = size / 2;
  const accent = toneColor('accent');
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="shrink-0">
      {state === 'synced' ? <circle cx={c} cy={c} r={r - 1} fill={accent} /> : null}
      {/* Added by hand: a ring, so it never looks like the filled dot of Prowlarr. */}
      {state === 'direct' ? (
        <circle cx={c} cy={c} r={r - 2} fill="none" stroke="var(--text)" strokeWidth={2} />
      ) : null}
      {state === 'both' ? (
        <>
          <circle cx={c - 2.5} cy={c} r={r - 3} fill={toneColor(CELL_TONE.both)} />
          <circle
            cx={c + 2.5}
            cy={c}
            r={r - 3}
            fill={toneColor(CELL_TONE.both)}
            stroke="var(--surface)"
            strokeWidth={1.5}
          />
        </>
      ) : null}
      {state === 'missing' ? (
        <circle
          cx={c}
          cy={c}
          r={r - 1.5}
          fill="none"
          stroke={toneColor('critical')}
          strokeWidth={1.75}
          strokeDasharray="2.5 2"
        />
      ) : null}
      {/* Left over: a ring crossed out, in the warning colour. */}
      {state === 'orphan' ? (
        <>
          <circle cx={c} cy={c} r={r - 1.5} fill="none" stroke={toneColor('warning')} strokeWidth={1.75} />
          <line
            x1={c - r * 0.55}
            y1={c + r * 0.55}
            x2={c + r * 0.55}
            y2={c - r * 0.55}
            stroke={toneColor('warning')}
            strokeWidth={1.75}
            strokeLinecap="round"
          />
        </>
      ) : null}
      {state === 'off' ? (
        <rect x={2} y={c - 1} width={size - 4} height={2} rx={1} fill={toneColor('neutral')} />
      ) : null}
      {state === null ? <circle cx={c} cy={c} r={1.75} fill="var(--border)" /> : null}
    </svg>
  );
}
