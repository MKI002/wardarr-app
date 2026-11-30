// What a page shows when it breaks while drawing (an answer it did not
// expect): inside the app frame when the frame still stands, otherwise on its
// own with the logo, like sign-in. Always with a way to try again and a way
// home, never the router's bare fallback.
import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { PageHeader } from './dash';
import { usePlaceState } from './nav/HubTabs';
import { Button, buttonClass, Card, ErrorMark, Logo } from './ui';

export function RouteError({ reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const inFrame = usePlaceState() !== null;
  const retry = () => {
    reset();
    void router.invalidate();
  };
  const body = (
    <Card className="flex flex-col items-start gap-3" as="div">
      <div role="alert" className="flex flex-col gap-1">
        <p className="flex items-center gap-2 font-medium">
          <ErrorMark />
          {t('ui.routeError.title')}
        </p>
        <p className="text-sm text-muted">{t('ui.routeError.body')}</p>
      </div>
      <div className="mt-1 flex flex-wrap gap-2">
        <Button variant="primary" onClick={retry}>
          {t('ui.common.retry')}
        </Button>
        <Link to="/" onClick={() => reset()} className={buttonClass('secondary')}>
          {t('ui.notFound.home')}
        </Link>
      </div>
    </Card>
  );
  if (inFrame) {
    return (
      <div className="flex flex-col gap-6">
        {/* Inside a place the shell keeps its title; elsewhere (Settings) this names the state. */}
        <PageHeader title={t('ui.routeError.heading')} />
        <div className="max-w-xl">{body}</div>
      </div>
    );
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4 py-10">
      <Logo />
      <h1 className="text-2xl font-semibold tracking-tight">{t('ui.routeError.heading')}</h1>
      {body}
    </main>
  );
}
