// What a page shows when it breaks while drawing (an answer it did not
// expect): inside the app frame when the frame still stands, otherwise on its
// own with the logo, like sign-in. Always with a way to try again and a way
// home, never the router's bare fallback.
import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from './dash';
import { usePlaceState } from './nav/HubTabs';
import { Button, buttonClass, Card, ErrorMark, Logo } from './ui';

/** Set by Try again: when the page breaks again, the new error takes the focus back to its button. */
let retried = false;

/**
 * After Try again, once the page has drawn again: still broken, its Try again
 * holds the focus; it worked, the page's heading takes it. Never <body>.
 */
function settleFocus(started = performance.now()) {
  const again = document.querySelector<HTMLElement>('[data-route-retry]');
  if (again) {
    if (document.activeElement !== again) again.focus();
    return;
  }
  const a = document.activeElement;
  if (a && a !== document.body) return;
  const heading = document.querySelector<HTMLElement>('#main h1') ?? document.querySelector('h1');
  if (heading) {
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
    return;
  }
  // The page is still on its way in (a skeleton has no heading yet): look again shortly.
  if (performance.now() - started < 2000) requestAnimationFrame(() => settleFocus(started));
}

export function RouteError({ reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const inFrame = usePlaceState() !== null;
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!retried) return;
    retried = false;
    again.current?.focus();
  }, []);
  const retry = () => {
    retried = true;
    reset();
    void router.invalidate();
    requestAnimationFrame(() => requestAnimationFrame(() => settleFocus()));
    // It worked: nothing is left to take the focus back, so the flag goes.
    setTimeout(() => (retried = false), 2000);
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
        <Button ref={again} variant="primary" onClick={retry} data-route-retry>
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
