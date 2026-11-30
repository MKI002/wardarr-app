// Everything about one indexer, without leaving the list: its state and what
// to do about it first, then why it has its score, what it brought, when it
// was down, and which apps use it.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import { minutes, ms, number, percent, type InsightsReport, type TrackerRow } from '../../lib/insights';
import { Drawer } from '../Drawer';
import { IssueIcon } from '../IssueIcon';
import { OutageList, OutageStrip } from './OutageStrip';
import { CellGlyph } from './SourceMatrix';
import { ServiceLogo } from '../ServiceLogo';
import { useToast } from '../Toast';
import { Button, InlineError, StableLabel, StatusDot } from '../ui';
import {
  FEW_PARTS,
  PART_KEYS,
  STATE_TONE,
  findingsByIndexer,
  grabsOf,
  importsForScore,
  joinNames,
  liveOf,
  noScoreReason,
  scoreClass,
  scoreParts,
  sharePercents,
  stateOf,
  type LiveProwlarr,
  type ScorePart,
  isEmptyHanded,
} from './data';
import { findingKey, findingValues, iconFor, targetOf } from './NeedsALook';

export function IndexerDrawer({
  row,
  requested,
  report,
  live,
  liveError = false,
  onClose,
}: {
  row: TrackerRow | null;
  /** The indexer the address asks for; one that is not in the report closes with a note. */
  requested?: string | null;
  report: InsightsReport;
  live: LiveProwlarr[] | undefined;
  /** Prowlarr's live status could not be read: no test, and the drawer says why. */
  liveError?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  // An old link or a removed indexer: say so instead of silently showing nothing.
  const unknown = !!requested && row === null;
  useEffect(() => {
    if (!unknown) return;
    toast({ text: t('insights.drawer.unknown') });
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unknown]);
  const status = row ? liveOf(row, live) : null;
  const test = useIndexerTest(
    status ? { instanceId: status.instanceId, indexerId: status.indexer.id } : null,
  );
  return (
    <Drawer
      // Read first: it starts on the indexer's name, not on Close.
      focusTitle
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) {
          test.reset();
          onClose();
        }
      }}
      title={row?.name ?? ''}
      description={
        row ? (
          <Subtitle
            row={row}
            range={report.range}
            orphan={
              !!findingsByIndexer(report)
                .get(row.key)
                ?.some((i) => i.kind === 'orphan')
            }
          />
        ) : null
      }
    >
      {row ? (
        <Body key={row.key} row={row} report={report} live={live} liveError={liveError} test={test} />
      ) : (
        <span className="sr-only">{t('ui.common.close')}</span>
      )}
    </Drawer>
  );
}

type TestResult = { ok: boolean; message: string | null };

/** Tests the indexer in Prowlarr, then reads the live status and the report again. */
function useIndexerTest(target: { instanceId: string; indexerId: number } | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<TestResult>(`/api/indexers/${encodeURIComponent(target!.instanceId)}/${target!.indexerId}/test`, {
        method: 'POST',
      }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['indexers'] });
      void client.invalidateQueries({ queryKey: ['indexerInsights'] });
    },
  });
}

/** What it is, where it comes from, and the period every number below covers. */
function Subtitle({ row, range, orphan }: { row: TrackerRow; range: string; orphan: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {[
        t(`insights.table.protocol.${row.protocol}`),
        row.privacy ? t(`insights.table.privacy.${row.privacy}`) : null,
        orphan
          ? t('insights.drawer.gone')
          : row.prowlarr
            ? t('insights.drawer.via', { prowlarr: row.prowlarr.instanceName || 'Prowlarr' })
            : t('insights.drawer.byHand'),
        t(`insights.range.title.${range}`),
      ]
        .filter(Boolean)
        .join(' · ')}
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}

const EDGE_LINK =
  'inline-flex min-h-9 items-center rounded text-sm font-medium text-accent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';

function Body({
  row,
  report,
  live,
  liveError,
  test,
}: {
  row: TrackerRow;
  report: InsightsReport;
  live: LiveProwlarr[] | undefined;
  liveError: boolean;
  test: ReturnType<typeof useIndexerTest>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const m = row.metrics;
  const status = liveOf(row, live);
  const stranded = status?.indexer.stranded ?? [];
  const apps = new Map(report.apps.map((a) => [a.instanceId, a]));
  const grabs = grabsOf(m);
  // The same findings as the list's mark and "Needs a look"; the state line
  // already says when it is down.
  const all = findingsByIndexer(report).get(row.key);
  const state = stateOf(row, all);
  const findings = (all ?? []).filter((i) => i.kind !== 'failing');
  const orphanIn = new Set(findings.filter((i) => i.kind === 'orphan').map((i) => i.instanceId));
  const sentence = {
    down: stranded.length
      ? t('insights.drawer.downStranded', { apps: joinNames(stranded, lang), count: stranded.length })
      : t('insights.drawer.down'),
    off: !row.enabled ? t('insights.table.disabled') : t('insights.drawer.offInApps'),
    look: t('insights.drawer.look', { count: findings.length }),
    ok: t('insights.drawer.up'),
  }[state];
  const prowlarrUrl = status?.indexer.webUrl ?? null;
  // Where the fixes happen: Prowlarr, the apps a finding points at, and the
  // apps that switched it off. One row of links, each named after its place.
  const links = new Map<string, string>();
  if (prowlarrUrl) links.set(prowlarrUrl, t('insights.drawer.openInProwlarr'));
  for (const i of findings)
    if (i.url && i.params.app && !links.has(i.url))
      links.set(i.url, t('insights.overview.openIn', { app: targetOf(i) }));
  if (state === 'off' && row.enabled)
    for (const a of row.apps) {
      const app = apps.get(a.instanceId);
      if (a.state === 'off' && app?.url && !links.has(app.url))
        links.set(app.url, t('insights.overview.openIn', { app: app.instanceName }));
    }
  // Nothing else to open (an indexer added in the app): the apps that have it.
  if (links.size === 0)
    for (const a of row.apps) {
      const app = apps.get(a.instanceId);
      if (a.state !== 'missing' && app?.url && !links.has(app.url))
        links.set(app.url, t('insights.overview.openIn', { app: app.instanceName }));
    }
  const canTest = !!status && row.enabled;
  return (
    <div className="flex flex-col gap-5">
      {/* One block for the state: what it is, what to do, and the test result.
          Marks sit in one column, text and actions start at one edge. */}
      <div className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2.5 gap-y-3 rounded-lg border border-border px-4 py-3">
        {/* A tile like the findings' icons, so the column holds one kind of mark. */}
        <span className="grid size-7 place-items-center rounded-lg bg-surface-2" aria-hidden>
          <StatusDot tone={STATE_TONE[state]} label="" />
        </span>
        <p className={`self-center text-sm font-medium ${state === 'down' ? 'text-critical' : ''}`}>
          {sentence}
        </p>
        {findings.map((i) => (
          <div key={`${i.kind}:${i.instanceId ?? ''}`} className="contents">
            <IssueIcon
              quiet
              fingerprint={iconFor(i)}
              tone={i.tone === 'critical' ? 'critical' : 'warning'}
              label={t(`ui.issues.severity.${i.tone}`)}
              size="sm"
            />
            <p className="self-center text-sm">
              <Trans
                i18nKey={findingKey(i)}
                values={findingValues(i, lang)}
                count={typeof i.params.count === 'number' ? i.params.count : undefined}
                components={{ b: <strong className="font-semibold" /> }}
              />
            </p>
          </div>
        ))}
        {canTest || links.size ? (
          <div className="col-start-2 flex flex-wrap items-center gap-x-5 gap-y-2">
            {canTest ? (
              <Button busy={test.isPending} onClick={() => test.mutate()}>
                <StableLabel
                  shown={test.isPending ? t('ui.indexers.testing') : t('ui.indexers.test')}
                  labels={[t('ui.indexers.testing'), t('ui.indexers.test')]}
                />
              </Button>
            ) : null}
            {[...links].map(([url, label]) => (
              <a
                key={url}
                href={url}
                target="_blank"
                rel="noreferrer noopener"
                // No padding: a link that wraps to a new line still starts at the text edge.
                className={EDGE_LINK}
              >
                {label} ↗
              </a>
            ))}
            {test.data?.ok ? (
              <span role="status" className="basis-full text-sm text-ok">
                {row.failing ? t('insights.drawer.testOkDown') : t('ui.indexers.testOk')}
                {test.data.message ? ` ${test.data.message}` : ''}
              </span>
            ) : null}
            {/* A failed test, or a test that could not run, is the one failure box with Try again. */}
            {test.isError || (test.data && !test.data.ok) ? (
              <div className="basis-full">
                <InlineError
                  {...(test.isError
                    ? {
                        ...loadError(t, 'insights.drawer.testCouldNot', test.error),
                        message: t('insights.drawer.testCouldNot', { name: row.name }),
                      }
                    : {
                        message: test.data!.message
                          ? `${t('ui.indexers.testFailed')} ${test.data!.message}`
                          : t('ui.indexers.testFailedNoReason'),
                      })}
                  onRetry={() => test.mutate()}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {!status && row.prowlarr && liveError ? (
          <p className="col-start-2 text-xs text-muted">{t('insights.drawer.liveFailed')}</p>
        ) : null}
      </div>

      <Section title={t('insights.drawer.score')}>
        <ScoreBreakdown parts={scoreParts(m)} row={row} reason={noScoreReason(row, all)} />
      </Section>

      {/* Nothing measured and nothing brought: the score's sentence says it once. */}
      {m.score === null && m.queries === 0 && grabs === 0 && m.imported === 0 ? null : (
        <Section title={t('insights.drawer.brought')}>
          {m.queries === 0 && grabs === 0 && m.imported === 0 ? (
            <p className="text-sm text-muted">{t('insights.drawer.noActivity')}</p>
          ) : (
            <>
              <dl className="grid grid-cols-3 gap-4">
                {[
                  [t('insights.metric.searches'), row.prowlarr ? number(m.queries, lang) : '–'],
                  [t('insights.metric.grabs'), number(grabs, lang)],
                  [t('insights.metric.imported'), number(m.imported, lang)],
                ].map(([name, value]) => (
                  <div key={name} className="flex flex-col gap-0.5">
                    <dt className="text-xs text-muted">{name}</dt>
                    <dd className="text-xl font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              {!row.prowlarr || m.medianImportMinutes !== null ? (
                <p className="text-xs text-muted">
                  {[
                    !row.prowlarr ? t('insights.drawer.noSearchCount') : null,
                    m.medianImportMinutes !== null
                      ? t('insights.table.importTime', { time: minutes(m.medianImportMinutes, lang) })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </p>
              ) : null}
            </>
          )}
        </Section>
      )}

      {m.uptime !== null ? (
        <Section title={t('insights.drawer.uptime')}>
          <OutageStrip row={row} report={report} lang={lang} />
          <OutageList row={row} report={report} lang={lang} />
          <p className="text-xs text-muted">
            {m.outages > 0
              ? t('insights.table.outages', { count: m.outages, time: minutes(m.downMs / 60_000, lang) })
              : t('insights.table.noOutages')}
          </p>
        </Section>
      ) : null}

      <Section title={t('insights.table.inApps')}>
        {row.apps.length === 0 ? (
          <p className="text-sm text-muted">
            {row.present ? t('insights.drawer.noApps') : t('insights.matrix.gone')}
          </p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {row.apps.map((a) => {
              const app = apps.get(a.instanceId);
              const broken = orphanIn.has(a.instanceId);
              return (
                <li key={a.instanceId} className="flex items-center gap-2">
                  {app ? <ServiceLogo adapter={app.adapter} name={app.instanceName} size={18} /> : null}
                  <span className="min-w-0 truncate">{app?.instanceName ?? a.instanceId}</span>
                  <span
                    className={`ml-auto flex shrink-0 items-center gap-1.5 text-xs ${broken ? 'font-medium text-warning' : 'text-muted'}`}
                  >
                    <CellGlyph state={broken ? 'orphan' : a.state} size={10} />
                    {broken ? t('insights.source.orphan') : t(`insights.source.${a.state}`)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

/** What full points take, per part. */
const TARGET: Record<string, string> = {
  success: 'insights.target.success',
  speed: 'insights.target.speed',
  uptime: 'insights.target.uptime',
  yield: 'insights.target.yield',
  imports: 'insights.target.imports',
  clean: 'insights.target.clean',
};

/** The parts that earn nothing while an indexer brings nothing (`isEmptyHanded`). */
const GATED = new Set(['success', 'speed', 'uptime']);

function ScoreBreakdown({
  parts,
  row,
  reason,
}: {
  parts: ScorePart[];
  row: TrackerRow;
  reason: 'off' | 'orphan' | 'new';
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const m = row.metrics;
  const score = m.score;
  if (score === null) return <p className="text-sm text-muted">{t(`insights.drawer.noScore.${reason}`)}</p>;
  const value: Record<string, string> = {
    success: percent(m.successRate, lang, 1),
    speed: ms(m.averageResponseMs, lang),
    // The state line above already says when it is down now.
    uptime: percent(m.uptime, lang, 1),
    // Below 10 two digits, so two values that cost different points never read the same.
    yield:
      m.grabRate === null
        ? '–'
        : t('insights.drawer.perHundredShort', {
            rate: new Intl.NumberFormat(
              lang,
              m.grabRate < 10 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 0 },
            ).format(m.grabRate),
          }),
    // One base with the grabs the drawer shows: imported of every grab ("93 of 103").
    imports:
      m.importRate === null
        ? percent(importsForScore(m), lang)
        : t('insights.drawer.importsOf', {
            share: percent(m.importRate, lang),
            count: m.imported,
            total: number(m.arrGrabs, lang),
          }),
    // One wording with Blocked files and the findings: "11 of 40 downloads · 27.5%".
    clean: t('insights.drawer.blockedOf', {
      blocked: number(m.caught, lang),
      count: m.arrGrabs,
      total: number(m.arrGrabs, lang),
      share: percent(m.arrGrabs > 0 ? m.caught / m.arrGrabs : null, lang, 1),
    }),
  };
  const share = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 });
  const points = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  // Searched and brought nothing: that, not the part that happens to weigh most, is why it lost.
  const gated = isEmptyHanded(m);
  const lost = parts.filter((p) => p.cost > 0).sort((a, b) => b.cost - a.cost);
  const weights = sharePercents(parts);
  const missing = PART_KEYS.filter((k) => !parts.some((p) => p.key === k));
  // Nothing grabbed: Imported counts as 0 as well, and the drawer says so.
  const nothingGrabbed = m.importRate === null && importsForScore(m) === 0;
  const few = parts.length < FEW_PARTS;
  const notes = [
    // Added in the app: Prowlarr never measures it, so these parts stay empty for good.
    !row.prowlarr && missing.length
      ? t('insights.drawer.notMeasured', {
          count: missing.length,
          list: joinNames(
            missing.map((k) => t(`insights.part.${k}`)),
            lang,
          ),
        })
      : parts.length >= FEW_PARTS && missing.length
        ? t('insights.drawer.missingParts', {
            count: missing.length,
            list: joinNames(
              missing.map((k) => t(`insights.part.${k}`)),
              lang,
            ),
          })
        : null,
    // The same little-data mark as the list and Compare, said in words.
    // Parts Prowlarr never measures stay empty for good: no promise that it can still move.
    few
      ? t(row.prowlarr ? 'insights.drawer.fewParts' : 'insights.drawer.fewPartsFixed', {
          count: parts.length,
          total: PART_KEYS.length,
        })
      : null,
    gated ? null : nothingGrabbed ? t('insights.drawer.nothingGrabbed') : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-3">
      <p className="flex items-baseline gap-2">
        <span className={`text-4xl font-semibold tracking-tight tabular-nums ${scoreClass(score)}`}>
          {score}
        </span>
        <span className="text-sm text-muted">{t('insights.drawer.ofHundred')}</span>
        {few ? (
          <span className="ml-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-xs text-muted">
            * {t('insights.score.few')}
          </span>
        ) : null}
      </p>
      <p className="text-sm text-muted">
        {gated
          ? t('insights.drawer.emptyHanded')
          : lost.length
            ? t('insights.drawer.lostMost', {
                part: t(`insights.part.${lost[0]!.key}`),
                points: points.format(lost[0]!.cost),
              })
            : t('insights.drawer.lostNothing')}
      </p>
      <table className="w-full text-sm" aria-label={t('insights.drawer.parts')}>
        <thead className="text-xs text-muted">
          <tr className="border-b border-border">
            <th scope="col" className="pb-2 text-left font-medium">
              {t('insights.drawer.partHead')}
            </th>
            <th scope="col" className="px-3 pb-2 text-right font-medium">
              {t('insights.drawer.valueHead')}
            </th>
            <th scope="col" className="pr-3 pb-2 text-right font-medium">
              {t('insights.drawer.weightHead')}
            </th>
            <th scope="col" className="pb-2 text-right font-medium whitespace-nowrap">
              {t('insights.drawer.costHead')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {parts.map((p, i) => (
            <tr key={p.key}>
              <th scope="row" className="py-2 pr-3 text-left font-normal">
                <span className="block">{t(`insights.part.${p.key}`)}</span>
                <span className="block text-xs text-pretty text-muted">
                  {/* The percents come formatted for the language, never typed into the sentence. */}
                  {gated && GATED.has(p.key)
                    ? t('insights.target.gated')
                    : t(TARGET[p.key]!, {
                        full: percent(1, lang),
                        none: percent(0, lang),
                        from: percent(0.2, lang),
                      })}
                </span>
              </th>
              <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{value[p.key]}</td>
              <td className="py-2 pr-3 text-right text-muted tabular-nums">
                {share.format(weights[i]! / 100)}
              </td>
              <td
                className={`w-14 py-2 text-right tabular-nums ${p.cost > 0 ? 'font-medium text-text' : 'text-muted'}`}
              >
                {p.cost > 0 ? t('insights.drawer.cost', { points: points.format(p.cost) }) : '0'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {notes.length ? <p className="text-xs text-muted">{notes.join(' ')}</p> : null}
    </div>
  );
}
