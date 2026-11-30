// Indexers › Priorities: let Wardarr order the indexers by their score, so the
// best ones are searched first, and see where each app gets its indexers from.
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '../components/dash';
import { SCORE_RANGE, useInsights, useLive, useOpenIndexer } from '../components/indexers/data';
import { IndexerDrawer } from '../components/indexers/IndexerDrawer';
import { Priorities, usePriorities } from '../components/indexers/Priorities';
import { InlineError } from '../components/ui';
import { loadError } from '../lib/errors';

export function IndexerPrioritiesPage() {
  const { t } = useTranslation();
  const state = usePriorities();
  const report = useInsights(SCORE_RANGE);
  const live = useLive();
  const [open, setOpen] = useOpenIndexer();
  const search = useSearch({ from: '/indexer-priorities' });
  const navigate = useNavigate({ from: '/indexer-priorities' });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.tabs.indexerPriorities')} intro={t('insights.priorities.intro')} />
      {/* Without the details the names do not open; it says so.
          When the priorities failed too, their error says enough on its own. */}
      {report.isError && !report.data && !state.view.isError ? (
        <InlineError
          {...loadError(t, 'insights.errors.scores', report.error)}
          onRetry={() => void report.refetch()}
        />
      ) : null}
      <Priorities
        state={state}
        report={report.data}
        onOpen={setOpen}
        // The view lives in the address; switching it replaces the entry.
        view={search.tab ?? 'plan'}
        onView={(v) =>
          void navigate({ search: { ...search, tab: v === 'plan' ? undefined : v }, replace: true })
        }
      />
      {report.data ? (
        <IndexerDrawer
          row={report.data.trackers.find((r) => r.key === open) ?? null}
          requested={open}
          report={report.data}
          live={live.data?.instances}
          liveError={live.isError}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}
