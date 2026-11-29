// An address that leads nowhere: say so plainly and offer the way home.
import { Link, useRouterState } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '../components/dash';
import { useLostPage } from '../components/nav/HubTabs';
import { EmptyState } from '../components/ui';

export function NotFoundPage() {
  const { t } = useTranslation();
  useLostPage(useRouterState({ select: (s) => s.location.pathname }));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.notFound.title')} />
      <EmptyState
        title={t('ui.notFound.body')}
        body={t('ui.notFound.next')}
        action={
          <Link
            to="/"
            className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-contrast hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none"
          >
            {t('ui.notFound.home')}
          </Link>
        }
      />
    </div>
  );
}
