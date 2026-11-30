// Which request-manager (Seerr) user each Wardarr user requests as. It lives
// with the users in Settings: it is about people, not about requests.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api';
import { loadError } from '../lib/errors';
import type { RequestOptions } from '../lib/media';
import { useToast } from './Toast';
import { Card, InlineError, Skeleton } from './ui';

interface Links {
  instanceId: string;
  error: string | null;
  users: Array<{
    userId: string;
    username: string;
    displayName: string | null;
    role: 'admin' | 'user';
    link: RequestOptions['link'];
  }>;
  external: Array<{ id: number; name: string }>;
}

export function SeerrLinksCard() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  // Opened from Requests' "Seerr users" link: the card takes the focus and comes into view.
  const heading = useRef<HTMLHeadingElement>(null);
  const links = useQuery({
    queryKey: ['request-links'],
    queryFn: () => api<Links>('/api/requests/links'),
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });
  const save = useMutation({
    mutationFn: (v: { userId: string; externalId: number | null; name: string }) =>
      api(`/api/requests/links/${encodeURIComponent(v.userId)}`, {
        method: 'PUT',
        body: { instance: links.data!.instanceId, externalId: v.externalId },
      }),
    onMutate: () => toast(null),
    onSuccess: async (_, v) => {
      await client.invalidateQueries({ queryKey: ['request-links'] });
      toast({ text: t('ui.requests.linkSaved', { name: v.name }) });
    },
  });
  useEffect(() => {
    if (links.isSuccess && window.location.hash === '#seerr-users') {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'start' });
    }
  }, [links.isSuccess]);
  // No request manager connected: nothing to link, so the card is not shown.
  if (links.error instanceof ApiError && links.error.status === 404) return null;
  if (links.isPending) return <Skeleton className="h-40 rounded-[var(--radius-card)]" />;
  if (links.isError)
    return (
      <InlineError
        {...loadError(t, 'ui.requests.err.links', links.error)}
        onRetry={() => void links.refetch()}
      />
    );
  const data = links.data;
  return (
    <Card>
      <h2
        id="seerr-users"
        ref={heading}
        tabIndex={-1}
        className="scroll-mt-20 text-base font-semibold outline-none"
      >
        {t('ui.requests.linksTitle')}
      </h2>
      <p className="mt-1 mb-4 text-sm text-muted">{t('ui.requests.linksIntro')}</p>
      {data.error ? (
        <div className="mb-4">
          <InlineError
            message={t('ui.errors.serviceError', { reason: t(`ui.instance.testFailed.${data.error}`) })}
            onRetry={() => void links.refetch()}
          />
        </div>
      ) : null}
      {save.isError ? (
        <div className="mb-4">
          <InlineError {...loadError(t, 'ui.requests.err.link', save.error)} />
        </div>
      ) : null}
      <ul className="divide-y divide-border">
        {data.users.map((u) => {
          const name = u.displayName ?? u.username;
          return (
            <li key={u.userId} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_16rem] sm:items-center">
              <div className="min-w-0">
                <p className="truncate font-medium">{name}</p>
                <p className="text-xs text-muted">
                  {u.link.externalId === null
                    ? t(u.role === 'admin' ? 'ui.requests.linkNoneAdmin' : 'ui.requests.linkNone')
                    : t(`ui.requests.linkSource.${u.link.source}`, { name: u.link.externalName })}
                </p>
              </div>
              <label className="flex flex-col text-sm">
                <span className="sr-only">{t('ui.requests.linkFor', { name })}</span>
                <select
                  value={u.link.source === 'manual' ? String(u.link.externalId) : ''}
                  // Not disabled while saving: a disabled select drops the keyboard focus.
                  aria-busy={save.isPending && save.variables?.userId === u.userId}
                  onChange={(e) =>
                    save.mutate({
                      userId: u.userId,
                      externalId: e.target.value === '' ? null : Number(e.target.value),
                      name,
                    })
                  }
                  className="min-h-10 rounded-lg border border-border bg-bg px-3 text-sm outline-none focus:border-accent pointer-coarse:min-h-11"
                >
                  <option value="">{t('ui.requests.linkAuto')}</option>
                  {data.external.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </label>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
