// Where each app gets its indexers from: the indexers × apps matrix. Every
// cell says how a site gets into an app (synced by Prowlarr, added by hand,
// twice, missing, switched off); shape carries the state, not colour alone.
import { useTranslation } from 'react-i18next';
import { CELL_TONE, type CellState, type InsightsReport } from '../../lib/insights';
import { toneColor } from '../charts';
import { ServiceLogo } from '../ServiceLogo';
import { StatusDot } from '../ui';
import { byScore, isOff } from './data';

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

export function CellLegend({ orphans = false, down = false }: { orphans?: boolean; down?: boolean }) {
  const { t } = useTranslation();
  const states: GlyphState[] = [
    'synced',
    'direct',
    'both',
    'missing',
    'off',
    ...(orphans ? ['orphan' as const] : []),
  ];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted">
      {states.map((s) => (
        <li key={s} className="flex items-center gap-1.5">
          <CellGlyph state={s} size={12} />
          {t(`insights.source.${s}`)}
        </li>
      ))}
      {/* The red dot in front of a name. */}
      {down ? (
        <li className="flex items-center gap-1.5">
          <StatusDot tone="critical" label="" />
          {t('insights.table.failing')}
        </li>
      ) : null}
    </ul>
  );
}

/** Rows are indexers (sites), columns are apps; each cell says how the site gets into the app. */
export function SourceMatrix({
  report,
  onSelect,
}: {
  report: InsightsReport;
  onSelect: (key: string) => void;
}) {
  const { t } = useTranslation();
  const apps = report.apps.filter((a) => a.mode !== 'unknown');
  // The one ranking Status and Compare use; switched-off ones last.
  const rows = report.trackers
    .filter((tr) => tr.present)
    .sort((a, b) => Number(isOff(a)) - Number(isOff(b)) || byScore(a, b));
  if (apps.length === 0 || rows.length === 0) return null;
  // Left over in an app: the same mark and word as in the details.
  const orphanIn = new Set(
    report.insights.filter((i) => i.kind === 'orphan').map((i) => `${i.trackerKey}:${i.instanceId}`),
  );
  const stateOf = (key: string, instanceId: string): GlyphState | null => {
    if (orphanIn.has(`${key}:${instanceId}`)) return 'orphan';
    return rows.find((r) => r.key === key)?.apps.find((a) => a.instanceId === instanceId)?.state ?? null;
  };
  return (
    <div className="overflow-x-auto">
      <table
        className="w-full border-separate border-spacing-0 text-sm"
        aria-label={t('insights.matrix.label')}
      >
        <thead>
          <tr>
            <th
              scope="col"
              className="sticky left-0 z-10 bg-bg pr-4 pb-2 text-left text-xs font-medium text-muted"
            >
              {t('insights.matrix.indexer')}
            </th>
            {apps.map((a) => (
              <th
                key={a.instanceId}
                scope="col"
                className="w-32 min-w-32 px-2 pb-2 text-center text-xs font-medium text-muted"
              >
                <span className="flex flex-col items-center gap-1">
                  <ServiceLogo adapter={a.adapter} name={a.instanceName} size={18} />
                  <span className="max-w-28 truncate text-text">{a.instanceName}</span>
                  <span className="max-w-28 font-normal text-balance">
                    {t(`insights.app.mode.${a.mode}`)}
                  </span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="group">
              {/* The name stays in view while the apps scroll sideways on a phone. */}
              <th
                scope="row"
                className="sticky left-0 z-10 border-t border-border bg-bg py-2 pr-4 text-left font-normal"
              >
                <button
                  type="button"
                  onClick={() => onSelect(r.key)}
                  className="flex max-w-56 items-center gap-2 truncate rounded text-left hover:text-accent pointer-coarse:min-h-11 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                >
                  {/* Every name keeps the dot's slot, so the names line up. */}
                  {r.failing ? (
                    <StatusDot tone="critical" label={t('insights.table.failing')} />
                  ) : (
                    <span className="size-2.5 shrink-0" aria-hidden />
                  )}
                  <span className={`truncate ${isOff(r) ? 'text-muted' : ''}`}>{r.name}</span>
                  {!r.enabled ? (
                    <span className="shrink-0 text-xs text-muted">{t('ui.indexers.state.neutral')}</span>
                  ) : null}
                </button>
              </th>
              {apps.map((a) => {
                const state = stateOf(r.key, a.instanceId);
                // Off in Prowlarr: every app gets nothing from it, whatever it still lists.
                const shown: GlyphState | null = !r.enabled && state !== null ? 'off' : state;
                const text =
                  !r.enabled && state !== null
                    ? t('ui.indexers.offInProwlarr')
                    : shown
                      ? t(`insights.source.${shown}`)
                      : t('insights.matrix.none');
                return (
                  <td key={a.instanceId} className="border-t border-border px-2 py-2 text-center">
                    <span
                      className="inline-grid place-items-center"
                      role="img"
                      aria-label={t('insights.matrix.cell', {
                        indexer: r.name,
                        app: a.instanceName,
                        state: text,
                      })}
                      title={t('insights.matrix.cell', {
                        indexer: r.name,
                        app: a.instanceName,
                        state: text,
                      })}
                    >
                      <CellGlyph state={shown} />
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
