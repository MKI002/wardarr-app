// Every indexer side by side on the measures that make up its score. A
// column header sorts best first; a second click shows the weakest first.
// From tablet width the table shows as many measures as fit, dropping the
// least telling first, so it never scrolls sideways; a phone shows the score
// and one chosen measure. An indexer's details always show every measure.
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SCORE_WEIGHTS } from '@wardarr/core';
import { useTranslation } from 'react-i18next';
import { ms, number, percent, type InsightsReport, type TrackerRow } from '../../lib/insights';
import { toneColor } from '../charts';
import { Card, Disclosure, MenuSelect } from '../ui';
import {
  STATE_TONE,
  byScore,
  findingsByIndexer,
  grabsOf,
  importsForScore,
  isFew,
  isOff,
  noScoreReason,
  scoreClass,
  scoreParts,
  sharePercents,
  stateOf,
  type PartKey,
  type ScorePart,
} from './data';

export type Col =
  | 'score'
  | 'searches'
  | 'grabs'
  | 'imported'
  | 'yield'
  | 'success'
  | 'response'
  | 'uptime'
  | 'imports'
  | 'clean';

interface ColDef {
  get: (r: TrackerRow) => number | null;
  /** Higher values are better (true), or lower ones (answer time, blocked downloads). */
  high: boolean;
  text: (v: number | null, lang: string) => string;
}

const COLS: Record<Col, ColDef> = {
  score: { get: (r) => r.metrics.score, high: true, text: (v) => (v === null ? '–' : String(v)) },
  // Only Prowlarr counts searches; an indexer added by hand has none to show.
  searches: {
    get: (r) => (r.prowlarr ? r.metrics.queries : null),
    high: true,
    text: (v, l) => (v === null ? '–' : number(v, l)),
  },
  grabs: { get: (r) => grabsOf(r.metrics), high: true, text: (v, l) => number(v ?? 0, l) },
  // How much it brought into the library: the score says how well, this says how much.
  imported: { get: (r) => r.metrics.imported, high: true, text: (v, l) => number(v ?? 0, l) },
  // Two digits below 10, the same as the details, so close values never read the same.
  yield: {
    get: (r) => r.metrics.grabRate,
    high: true,
    text: (v, l) =>
      v === null
        ? '–'
        : new Intl.NumberFormat(
            l,
            v < 10 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 0 },
          ).format(v),
  },
  success: { get: (r) => r.metrics.successRate, high: true, text: (v, l) => percent(v, l, 1) },
  response: { get: (r) => r.metrics.averageResponseMs, high: false, text: (v, l) => ms(v, l) },
  uptime: { get: (r) => r.metrics.uptime, high: true, text: (v, l) => percent(v, l, 1) },
  imports: { get: (r) => importsForScore(r.metrics), high: true, text: (v, l) => percent(v, l) },
  // Blocked files only count for an indexer that delivered something; shown as
  // a share of its downloads, the way the score weighs it.
  clean: {
    get: (r) => (r.metrics.arrGrabs > 0 ? r.metrics.caught / r.metrics.arrGrabs : null),
    high: false,
    text: (v, l) => percent(v, l, 1),
  },
};

/** The score's parts, in the order the details list them; then what it did, as context. */
const PARTS: Col[] = ['success', 'response', 'uptime', 'yield', 'imports', 'clean'];
const ACTIVITY: Col[] = ['searches', 'grabs', 'imported'];
const METRICS: Col[] = [...PARTS, ...ACTIVITY];

/** The score part behind each part column. */
const PART_OF: Partial<Record<Col, PartKey>> = {
  success: 'success',
  response: 'speed',
  uptime: 'uptime',
  yield: 'yield',
  imports: 'imports',
  clean: 'clean',
};

/**
 * Which measures a narrower table keeps longest: what it brought, then the
 * parts that tell these indexers apart most (the widest spread of points
 * lost), then the plain counts.
 */
function keepOrder(rows: TrackerRow[]): Col[] {
  const spread = (c: Col) => {
    const costs = rows
      .map((r) => scoreParts(r.metrics).find((p) => p.key === PART_OF[c])?.cost)
      .filter((v): v is number => v !== undefined);
    return costs.length ? Math.max(...costs) - Math.min(...costs) : -1;
  };
  const parts = [...PARTS].sort((a, b) => spread(b) - spread(a) || PARTS.indexOf(a) - PARTS.indexOf(b));
  return ['imported', ...parts, 'grabs', 'searches'];
}

const PHONE = '(max-width: 767px)';
function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useLayoutEffect(() => {
    const q = window.matchMedia(PHONE);
    const update = () => setPhone(q.matches);
    update();
    q.addEventListener('change', update);
    return () => q.removeEventListener('change', update);
  }, []);
  return phone;
}

/**
 * How many measures fit: start with all, drop one while the table is wider
 * than its card, and start over when the card gets wider. All of it happens
 * before paint, so the table never shows cut off.
 */
function useFit(enabled: boolean, deps: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Another width, language or set of rows measures again from all columns.
  const key = `${width}:${String(deps)}`;
  const [state, setState] = useState({ key, fit: METRICS.length });
  const fit = state.key === key ? state.fit : METRICS.length;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el || fit <= 1) return;
    if (el.scrollWidth > el.clientWidth + 1) setState({ key, fit: fit - 1 });
  }, [enabled, fit, key]);
  return [ref, enabled ? fit : METRICS.length] as const;
}

/** What the score weighs per part, as a formatted share: "22%" in English, "22 %" in German. */
function weightsOf(lang: string): Partial<Record<Col, string>> {
  const weights: Array<[string, number]> = [
    ['success', SCORE_WEIGHTS.successRate],
    ['speed', SCORE_WEIGHTS.response],
    ['uptime', SCORE_WEIGHTS.uptime],
    ['yield', SCORE_WEIGHTS.yield],
    ['imports', SCORE_WEIGHTS.importRate],
    ['clean', SCORE_WEIGHTS.clean],
  ];
  const total = weights.reduce((a, [, w]) => a + w, 0);
  const shares = sharePercents(
    weights.map(([key, w]) => ({ key, part: 1, share: w / total, cost: 0 }) as unknown as ScorePart),
  );
  const col: Record<string, Col> = {
    success: 'success',
    speed: 'response',
    uptime: 'uptime',
    yield: 'yield',
    imports: 'imports',
    clean: 'clean',
  };
  return Object.fromEntries(weights.map(([key], i) => [col[key], percent(shares[i]! / 100, lang)]));
}

/** The order of the table, kept in the address: the column, and whether the weakest come first. */
export interface CompareSort {
  col: Col;
  best: boolean;
}

export const COMPARE_COLS = new Set<string>([
  'score',
  'searches',
  'grabs',
  'imported',
  'yield',
  'success',
  'response',
  'uptime',
  'imports',
  'clean',
]);

export function CompareTable({
  report,
  onOpen,
  sort: chosenSort,
  onSort: setSort,
}: {
  report: InsightsReport;
  onOpen: (key: string) => void;
  sort: CompareSort;
  onSort: (s: CompareSort) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  // A phone has room for the name, the score and one measure, chosen here.
  const [phoneCol, setPhoneCol] = useState<Col>('imported');
  const phone = usePhone();
  const rows = report.trackers.filter((r) => r.present);
  const [scroller, fit] = useFit(!phone, `${lang}:${rows.length}:${report.range}`);
  // The kept measures, in the table's own order; a phone shows the one picked.
  const kept = new Set(keepOrder(rows).slice(0, fit));
  const shown: Col[] = phone ? [phoneCol] : METRICS.filter((c) => kept.has(c));
  const parts = shown.filter((c) => PARTS.includes(c));
  const activity = shown.filter((c) => ACTIVITY.includes(c));
  const hidden = phone ? [] : METRICS.filter((c) => !kept.has(c));
  // A measure that is no longer shown does not keep the order: the score takes over.
  const sort =
    chosenSort.col === 'score' || shown.includes(chosenSort.col)
      ? chosenSort
      : { col: 'score' as Col, best: true };
  const findings = findingsByIndexer(report);
  const fewOf = isFew;
  const { col: sortCol, best: sortBest } = sort;
  const sorted = useMemo(() => {
    const def = COLS[sortCol];
    return [...rows].sort((a, b) => {
      const va = def.get(a);
      const vb = def.get(b);
      // Rows without a value stay at the bottom either way.
      if (va === null && vb === null) return a.name.localeCompare(b.name);
      if (va === null) return 1;
      if (vb === null) return -1;
      // A score on little data never ranks above a full one, the same rule as Status.
      if (sortCol === 'score' && sortBest) return byScore(a, b);
      if (sortCol === 'score' && isFew(a) !== isFew(b)) return isFew(a) ? 1 : -1;
      const better = def.high ? vb - va : va - vb;
      return (sortBest ? better : -better) || a.name.localeCompare(b.name);
    });
  }, [rows, sortCol, sortBest]);

  const label = (c: Col) => t(`insights.column.${c}`);
  const pick = (c: Col) => setSort(sort.col === c ? { col: c, best: !sort.best } : { col: c, best: true });
  const header = (c: Col, className: string, key: string = c) => {
    const active = sort.col === c;
    const dir = active ? (sort.best === COLS[c].high ? 'descending' : 'ascending') : 'none';
    return (
      <th
        key={key}
        scope="col"
        aria-sort={dir}
        className={`px-2.5 py-1.5 text-right align-bottom font-medium ${className}`}
      >
        <button
          type="button"
          onClick={() => pick(c)}
          title={t(`insights.columnHint.${c}`)}
          className={`ml-auto flex min-h-8 max-w-28 items-center justify-end gap-1 rounded pl-1 text-right leading-tight hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 ${active ? 'text-text' : ''}`}
        >
          {/* ▼ always means best first, whatever the column measures. It sits
              before the label, so the label ends right above its numbers. */}
          <span aria-hidden className={`w-2 text-[10px] ${active ? '' : 'opacity-0'}`}>
            {active && !sort.best ? '▲' : '▼'}
          </span>
          {/* A long name gets a short header; the notes below spell it out. */}
          {t(`insights.columnShort.${c}`, { defaultValue: label(c) })}
          {/* The score cells keep a slot for the little-data mark; so does its header. */}
          {c === 'score' ? <span aria-hidden className="w-2 shrink-0" /> : null}
          <span className="sr-only">
            {active
              ? t(sort.best ? 'insights.compare.sortedBest' : 'insights.compare.sortedWorst')
              : t('insights.compare.sortHint')}
          </span>
        </button>
      </th>
    );
  };
  const cell = (r: TrackerRow, c: Col, className: string, key: string = c) => {
    const v = COLS[c].get(r);
    // A score built on few parts can still move a lot; it says so.
    const few = c === 'score' && fewOf(r);
    return (
      <td key={key} className={`px-2.5 py-2.5 text-right whitespace-nowrap tabular-nums ${className}`}>
        <span
          className={
            c === 'score' && v === null
              ? 'text-xs font-normal text-muted'
              : c === 'score'
                ? scoreClass(v)
                : v === null
                  ? 'text-muted'
                  : c === sort.col
                    ? 'font-medium'
                    : ''
          }
        >
          {c === 'score' && v === null
            ? t(`insights.score.short.${noScoreReason(r, findings.get(r.key))}`)
            : COLS[c].text(v, lang)}
        </span>
        {/* Little data: a mark in its own slot, so every number stays in line. */}
        {c === 'score' ? (
          <span aria-hidden className="inline-block w-2 text-left text-muted">
            {few ? '*' : ''}
          </span>
        ) : null}
        {few ? <span className="sr-only"> ({t('insights.score.few')})</span> : null}
        {c === 'score' && v === null ? (
          <span className="sr-only">
            {' '}
            ({t(`insights.score.none.${noScoreReason(r, findings.get(r.key))}`)})
          </span>
        ) : null}
      </td>
    );
  };
  const anyFew = rows.some(fewOf);
  const weights = weightsOf(lang);
  // Sorted by score, the scores on little data and the rows without one follow
  // the full ones under a line that says so.
  const firstFew =
    sort.col === 'score' && sort.best ? sorted.findIndex((r) => fewOf(r) || r.metrics.score === null) : -1;
  const columns = 2 + shown.length;
  // The last column keeps the card's inner edge.
  const edge = (c: Col) =>
    c === shown.at(-1) ? 'pr-5' : c === parts.at(-1) && activity.length ? 'pr-5' : '';

  return (
    <div className="flex flex-col gap-3">
      {phone ? (
        // The app's own select; only the column changes, the ranking stays the one Status uses.
        <MenuSelect
          className="sm:max-w-sm"
          label={t('insights.compare.phoneColumn')}
          value={phoneCol}
          onChange={(v) => setPhoneCol(v as Col)}
          options={METRICS.map((c) => ({ value: c, label: label(c) }))}
        />
      ) : null}
      <Card className="overflow-hidden !p-0">
        <div ref={scroller} className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t('insights.table.label')}>
            <thead className="text-xs text-muted">
              {/* Which columns make up the score, and which only tell what it did. */}
              {phone ? null : (
                <tr>
                  <td className="pt-2.5" />
                  <td className="pt-2.5" />
                  {parts.length ? (
                    <th
                      scope="colgroup"
                      colSpan={parts.length}
                      className="border-b border-border px-2 pt-2.5 pb-1 text-center font-medium"
                    >
                      {t('insights.compare.partsGroup')}
                    </th>
                  ) : null}
                  {activity.length ? (
                    <th
                      scope="colgroup"
                      colSpan={activity.length}
                      className="border-b border-border px-2 pt-2.5 pr-5 pb-1 text-center font-medium"
                    >
                      {t('insights.compare.activityGroup')}
                    </th>
                  ) : null}
                </tr>
              )}
              <tr className="border-b border-border">
                {/* Every header sits on the bottom line, above its column. */}
                <th
                  scope="col"
                  className={`${NAME_CELL} py-1.5 pr-2 pl-9 text-left align-bottom font-medium`}
                >
                  {t('insights.table.indexer')}
                </th>
                {header('score', '')}
                {shown.map((c) => header(c, edge(c)))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {sorted.map((r, i) => (
                <Fragment key={r.key}>
                  {i === firstFew && i > 0 ? (
                    <tr>
                      <td colSpan={columns} className="bg-surface-2/60 py-1.5 text-xs text-muted">
                        <span className="px-5">{t('insights.compare.fewRanked')}</span>
                      </td>
                    </tr>
                  ) : null}
                  <tr
                    // A click anywhere on the row opens it like its name does, and
                    // focus returns to the name when the details close.
                    onClick={(e) => {
                      e.currentTarget.querySelector<HTMLButtonElement>('th button')?.focus();
                      onOpen(r.key);
                    }}
                    className="group/row cursor-pointer hover:bg-surface-2"
                  >
                    <th scope="row" className={`${NAME_CELL} py-2.5 pr-2 pl-5 text-left font-normal`}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(r.key);
                        }}
                        className="flex max-w-full items-center gap-2 rounded text-left focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                      >
                        {/* Every name keeps the dot's slot, so names line up; the
                          dot marks the same states as the Status list. */}
                        <RowDot state={stateOf(r, findings.get(r.key))} />
                        <span
                          className={`line-clamp-2 font-medium break-words sm:line-clamp-none sm:truncate ${isOff(r) ? 'text-muted' : ''}`}
                        >
                          {r.name}
                        </span>
                      </button>
                      {/* The state is its own element after the name, so "Lantern, needs a look" is read, not "Needs a lookLantern". */}
                      <RowState state={stateOf(r, findings.get(r.key))} />
                    </th>
                    {cell(r, 'score', 'font-semibold')}
                    {shown.map((c) => cell(r, c, edge(c)))}
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {/* One line for the marker and the columns left out; the weights live in the column notes below. */}
      {hidden.length || anyFew ? (
        <p className="-mt-1 text-xs text-muted">
          {hidden.length
            ? `${t('insights.compare.hidden', { count: hidden.length, list: hidden.map(label).join(', ') })} `
            : ''}
          {anyFew ? (
            <>
              <span aria-hidden>* </span>
              {t('insights.compare.fewNote')}
            </>
          ) : null}
        </p>
      ) : null}
      {/* The column hints, readable on touch too: what each measure counts, and what the score weighs. */}
      <Disclosure title={t('insights.compare.legend')}>
        <dl className="flex flex-col gap-1.5 text-xs">
          {(['score', ...METRICS] as Col[]).map((c) => (
            <div key={c} className="flex gap-3">
              <dt className="w-28 shrink-0 font-medium text-text">{label(c)}</dt>
              <dd className="text-muted">
                {t(`insights.columnHint.${c}`)}
                {c === 'yield' ? ` ${t('insights.compare.yieldFull')}` : null}
                {weights[c] ? (
                  <span className="text-text"> · {t('insights.compare.weight', { share: weights[c] })}</span>
                ) : null}
              </dd>
            </div>
          ))}

          <div className="flex gap-3">
            <dt className="w-28 shrink-0 font-medium text-text">–</dt>
            <dd className="text-muted">{t('insights.compare.dash')}</dd>
          </div>
        </dl>
      </Disclosure>
    </div>
  );
}

/** The name takes what the measures leave; long names are cut, never the numbers. */
const NAME_CELL = 'w-full max-w-0 md:min-w-36';

/** The dot is only a picture; the state is said by RowState. */
function RowDot({ state }: { state: ReturnType<typeof stateOf> }) {
  if (state === 'ok' || state === 'off') return <span className="size-2.5 shrink-0" aria-hidden />;
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full"
      style={{ background: toneColor(STATE_TONE[state]) }}
    />
  );
}

/** The dot's word under the name, so the state reads without remembering the Status page. */
function RowState({ state }: { state: ReturnType<typeof stateOf> }) {
  const { t } = useTranslation();
  if (state === 'ok' || state === 'off') return null;
  return (
    <span className="block pl-[1.125rem] text-xs font-normal text-muted">
      <span className="sr-only">, </span>
      {state === 'down' ? t('insights.table.failing') : t('insights.overview.needsALook')}
    </span>
  );
}
