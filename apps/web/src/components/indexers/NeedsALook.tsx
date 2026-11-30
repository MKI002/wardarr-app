// What the indexer report flags for the person: one sentence per finding,
// with the one thing to do about it (open the indexer, or open the app).
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { number, percent, type Insight, type InsightsReport } from '../../lib/insights';
import { InsightRow } from '../dash';
import { IssueIcon } from '../IssueIcon';
import { Card } from '../ui';
import { joinNames } from './data';

// One shape per kind of trouble, so a down indexer never looks like a note.
const ICON: Partial<Record<string, string>> = {
  failing: 'down:x',
  highFailRate: 'indexer-search-unavailable:x',
  slow: 'indexer-search-unavailable:x',
  noGrabs: 'indexer-search-unavailable:x',
  lowImport: 'downloads-failed:x',
  blocked: 'downloads-failed:x',
  missing: 'wardarr-api-compatibility:x',
  orphan: 'wardarr-api-compatibility:x',
  duplicate: 'copy:x',
};

export const iconFor = (i: Insight) => (i.tone === 'info' ? 'info:x' : (ICON[i.kind] ?? 'alert:x'));

export function findingValues(i: Insight, lang: string): Record<string, string | number> {
  const out: Record<string, string | number> = { ...i.params };
  // The server lists apps with commas; the sentence joins them with "and".
  if (typeof i.params.apps === 'string') out.apps = joinNames(i.params.apps.split(', '), lang);
  if (typeof i.params.percent === 'number') out.percent = percent(i.params.percent / 100, lang, 1);
  if (typeof i.params.queries === 'number') out.queries = number(i.params.queries, lang);
  if (typeof i.params.total === 'number') out.total = number(i.params.total, lang);
  if (typeof i.params.ms === 'number')
    out.seconds = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(i.params.ms / 1000);
  return out;
}

/**
 * The sentence for a finding. A count of blocked files without the grabs it
 * is a share of (an older report) says the share alone, never a bare
 * placeholder.
 */
export function findingKey(i: Insight): string {
  if (i.kind === 'blocked' && typeof i.params.total !== 'number') return 'insights.insight.blockedNoTotal';
  return `insights.insight.${i.kind}`;
}

const LIMIT = 6;

const RANK = { critical: 0, warning: 1, info: 2, ok: 3 };

/**
 * Every finding that needs the person, worst first: the same findings the
 * list marks and the drawers show. Setup notes (info) live with the
 * priorities, praise stays out.
 */
export function needsALook(report: InsightsReport): Insight[] {
  return report.insights
    .filter((i) => i.tone === 'critical' || i.tone === 'warning')
    .sort((a, b) => RANK[a.tone] - RANK[b.tone]);
}

/** The app or Prowlarr a finding's link opens, for a link that says where it goes. */
export const targetOf = (i: Insight) => String(i.params.app ?? 'Prowlarr');

export function NeedsALook({ report, onOpen }: { report: InsightsReport; onOpen: (key: string) => void }) {
  const list = needsALook(report);
  if (list.length === 0) return <NothingLine />;
  return <FindingList list={list} onOpen={onOpen} />;
}

function NothingLine() {
  const { t } = useTranslation();
  return <p className="text-sm text-muted">{t('insights.overview.nothing')}</p>;
}

export function FindingList({ list, onOpen }: { list: Insight[]; onOpen?: (key: string) => void }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, LIMIT);
  const action =
    'flex shrink-0 items-center rounded-lg px-2.5 py-1.5 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11';
  return (
    <Card className="!py-2">
      <ul className="flex flex-col divide-y divide-border">
        <AnimatePresence initial={false}>
          {shown.map((i, idx) => (
            <InsightRow
              key={`${i.kind}:${i.trackerKey ?? ''}:${i.instanceId ?? ''}:${String(i.params.name ?? '')}`}
              index={idx}
              icon={
                <IssueIcon
                  quiet
                  fingerprint={iconFor(i)}
                  tone={i.tone === 'ok' ? 'info' : i.tone}
                  label={t(`ui.issues.severity.${i.tone === 'ok' ? 'info' : i.tone}`)}
                />
              }
              compact={!!(i.trackerKey && onOpen)}
              action={(textId: string) =>
                i.trackerKey && onOpen ? (
                  <button
                    type="button"
                    onClick={() => onOpen(i.trackerKey!)}
                    aria-label={t('insights.overview.open', { name: String(i.params.name ?? '') })}
                    aria-describedby={textId}
                    // A chevron, not six times the word "Details"; its name says whose, and
                    // the whole row opens the details.
                    className={`${action} size-9 justify-center !px-0 text-muted after:absolute after:inset-0 after:content-[''] hover:text-text pointer-coarse:size-11`}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      aria-hidden
                    >
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  </button>
                ) : i.url ? (
                  <a href={i.url} target="_blank" rel="noreferrer noopener" className={action}>
                    {t('insights.overview.openIn', { app: targetOf(i) })} ↗
                  </a>
                ) : undefined
              }
            >
              <Trans
                i18nKey={findingKey(i)}
                values={findingValues(i, i18n.language)}
                count={typeof i.params.count === 'number' ? i.params.count : undefined}
                components={{ b: <strong className="font-semibold" /> }}
              />
              {i.kind === 'failing' && i.params.apps ? (
                <span className="text-muted">
                  {' '}
                  {t('insights.insight.failingApps', { apps: findingValues(i, i18n.language).apps })}
                </span>
              ) : null}
            </InsightRow>
          ))}
        </AnimatePresence>
      </ul>
      {list.length > LIMIT ? (
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="mt-1 mb-1 rounded-lg px-2 py-1.5 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
        >
          {all ? t('insights.overview.fewer') : t('insights.overview.all', { count: list.length })}
        </button>
      ) : null}
    </Card>
  );
}
