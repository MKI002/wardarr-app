// An address that leads nowhere: say which one, why that happens, and the two
// ways on (the palette and Home). Left-aligned like every other page.
import { Link, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '../components/dash';
import { useLostPage } from '../components/nav/HubTabs';
import { isApple } from '../components/nav/state';
import { focusPageTitle } from '../components/nav/HubTabs';

export function NotFoundPage() {
  const { t } = useTranslation();
  // The address that failed, fixed at mount: while leaving, the router already
  // reports the next address, which must not be marked as lost.
  const current = useRouterState({ select: (s) => s.location.pathname });
  const [pathname] = useState(current);
  useLostPage();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('ui.notFound.title')} />
      <div className="flex max-w-prose flex-col items-start gap-3">
        <p className="font-medium">
          <code className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-sm break-all">
            {pathname}
          </code>
        </p>
        <p className="text-sm text-muted">{t('ui.notFound.body')}</p>
        <p className="text-sm text-muted">
          <span className="pointer-coarse:hidden">
            {t('ui.notFound.next', { keys: isApple() ? '⌘K' : t('ui.nav.ctrlK') })}
          </span>
          <span className="hidden pointer-coarse:inline">{t('ui.notFound.nextTouch')}</span>
        </p>
        <Link
          to="/"
          onClick={() => focusPageTitle({ leaving: true })}
          className="mt-2 inline-flex h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-contrast hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg focus-visible:outline-none"
        >
          {t('ui.notFound.home')}
        </Link>
      </div>
    </div>
  );
}
