// The iCal link of the calendar. The link carries a secret token, so it is
// shown once, right after it was made; afterwards only its dates are known.
// Admins also see every link in the household and can revoke each one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { useSession } from '../lib/session';
import { tint } from './charts';
import { ConfirmDialog } from './Dialog';
import { useToast } from './Toast';
import { Button, Card, InlineError, SectionTitle, Skeleton, StableLabel, spring } from './ui';

interface FeedInfo {
  id: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface HouseholdFeed extends FeedInfo {
  userId: string;
  username: string;
  displayName: string | null;
}

function absolute(created: { path: string; url: string | null }): string {
  return created.url ?? `${window.location.origin}${created.path}`;
}

export function CalendarFeedCard() {
  const { t, i18n } = useTranslation();
  const { me } = useSession();
  const client = useQueryClient();
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // The browser would not copy: the link is selected and the card says to copy it by hand.
  const [byHand, setByHand] = useState(false);
  const copyButton = useRef<HTMLButtonElement>(null);
  // Replacing or revoking breaks the link in every calendar app that has it: both ask first.
  const [asking, setAsking] = useState<'rotate' | 'revoke' | null>(null);
  const toast = useToast();
  const feed = useQuery({
    queryKey: ['calendar', 'feed'],
    queryFn: () => api<{ feed: FeedInfo | null }>('/api/calendar/feed'),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['calendar', 'feed'] });

  const create = useMutation({
    mutationFn: () =>
      api<{ feed: FeedInfo; path: string; url: string | null }>('/api/calendar/feed', { method: 'POST' }),
    onSuccess: (data) => {
      setAsking(null);
      setLink(absolute(data));
      setCopied(false);
      setByHand(false);
      void refresh();
      void client.invalidateQueries({ queryKey: ['calendar', 'feeds'] });
    },
  });
  const revoke = useMutation({
    mutationFn: () => api('/api/calendar/feed', { method: 'DELETE' }),
    onSuccess: () => {
      setAsking(null);
      setLink(null);
      toast({ text: t('calendar.feed.revoked') });
      // The Revoke button is gone: the focus goes to "Create a link", which takes its place.
      requestAnimationFrame(() => document.getElementById('calendar-feed-main')?.focus());
      void refresh();
      void client.invalidateQueries({ queryKey: ['calendar', 'feeds'] });
    },
  });

  const copy = async () => {
    if (!link) return;
    const field = document.getElementById('calendar-feed-link') as HTMLInputElement | null;
    let done = false;
    // The clipboard API exists only on https and localhost; a plain http address on the
    // home network has none, so the browser's older copy of the selected text steps in.
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        done = true;
      }
    } catch {
      done = false;
    }
    if (!done && field) {
      field.focus();
      field.select();
      try {
        done = document.execCommand('copy');
      } catch {
        done = false;
      }
      if (done) copyButton.current?.focus();
    }
    setByHand(!done);
    setCopied(done);
    // Back to "Copy" after a moment, so a second copy is announced too.
    if (done) setTimeout(() => setCopied(false), 2500);
    // Nothing could copy it: the link stays selected for the person to copy.
    else field?.select();
  };

  const info = feed.data?.feed ?? null;
  const error = create.isError
    ? loadError(t, 'calendar.feed.err.create', create.error)
    : revoke.isError
      ? loadError(t, 'calendar.feed.err.revoke', revoke.error)
      : null;

  return (
    <Card>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <span
          className="grid size-11 shrink-0 place-items-center rounded-xl text-accent"
          style={{ background: tint('accent', 14) }}
          aria-hidden
        >
          <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path
              d="M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5M8 14h2M11.5 14h2M15 14h1.5M8 17h2M11.5 17h2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold">{t('calendar.feed.title')}</h2>
            <p className="text-sm text-muted">{t('calendar.feed.intro')}</p>
          </div>

          {link ? (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={spring}
              className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3"
            >
              <label className="text-xs font-medium text-muted" htmlFor="calendar-feed-link">
                {t('calendar.feed.label')}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="calendar-feed-link"
                  readOnly
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 font-mono text-xs"
                />
                <div className="flex gap-2">
                  <Button ref={copyButton} variant="primary" onClick={() => void copy()}>
                    <StableLabel
                      shown={copied ? t('calendar.feed.copied') : t('calendar.feed.copy')}
                      labels={[t('calendar.feed.copied'), t('calendar.feed.copy')]}
                    />
                  </Button>
                  <span className="sr-only" aria-live="polite">
                    {copied ? t('calendar.feed.copiedLive') : byHand ? t('calendar.feed.copyByHand') : ''}
                  </span>
                  <a
                    href={link.replace(/^https?:/, 'webcal:')}
                    className="inline-flex min-h-9 items-center rounded-lg bg-surface px-3.5 text-sm font-medium hover:bg-border"
                  >
                    {t('calendar.feed.open')}
                  </a>
                </div>
              </div>
              {byHand ? (
                <p className="text-xs font-medium text-text">{t('calendar.feed.copyByHand')}</p>
              ) : null}
              <p className="text-xs text-muted">{t('calendar.feed.warning')}</p>
            </motion.div>
          ) : null}

          {feed.isError ? (
            <InlineError
              {...loadError(t, 'calendar.feed.err.load', feed.error)}
              onRetry={() => void feed.refetch()}
            />
          ) : null}
          {feed.isPending ? <Skeleton className="h-9 w-48" /> : null}
          {/* The state of the link is a caption, quieter than what the card is for. */}
          {!link && info ? (
            <p className="text-xs text-muted">
              {info.lastUsedAt
                ? t('calendar.feed.active', {
                    created: formatRelative(info.createdAt, i18n.language),
                    used: formatRelative(info.lastUsedAt, i18n.language),
                  })
                : t('calendar.feed.activeNever', { created: formatRelative(info.createdAt, i18n.language) })}
            </p>
          ) : null}
          {/* Until the link's state is known, no button: "Create" could replace a link without asking. */}
          {feed.isSuccess ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                id="calendar-feed-main"
                variant={info ? 'secondary' : 'primary'}
                busy={create.isPending && !asking}
                onClick={() => (info ? setAsking('rotate') : create.mutate())}
              >
                {info ? t('calendar.feed.rotate') : t('calendar.feed.create')}
              </Button>
              {info ? (
                // Quiet, and red as the removal it is: not a twin of "New link".
                <Button variant="ghost" className="text-critical" onClick={() => setAsking('revoke')}>
                  {t('calendar.feed.revoke')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {error && !asking ? <InlineError {...error} /> : null}
          <ConfirmDialog
            open={asking !== null}
            onOpenChange={(o) => {
              if (o) return;
              setAsking(null);
              create.reset();
              revoke.reset();
            }}
            title={asking === 'revoke' ? t('calendar.feed.revokeTitle') : t('calendar.feed.rotateTitle')}
            body={asking === 'revoke' ? t('calendar.feed.revokeBody') : t('calendar.feed.rotateHint')}
            confirmLabel={asking === 'revoke' ? t('calendar.feed.revoke') : t('calendar.feed.rotate')}
            danger={asking === 'revoke'}
            // A new link ends the old one at once: it starts on Cancel too.
            irreversible={asking === 'rotate'}
            busy={create.isPending || revoke.isPending}
            error={asking ? error : null}
            onConfirm={() => (asking === 'revoke' ? revoke.mutate() : create.mutate())}
          />

          {me.role === 'admin' ? <HouseholdFeeds /> : null}
        </div>
      </div>
    </Card>
  );
}

function HouseholdFeeds() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState<HouseholdFeed | null>(null);
  const feeds = useQuery({
    queryKey: ['calendar', 'feeds'],
    queryFn: () => api<{ feeds: HouseholdFeed[] }>('/api/calendar/feeds'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/calendar/feeds/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      const name = asking ? (asking.displayName ?? asking.username) : '';
      setAsking(null);
      toast({ text: t('calendar.feed.revokedFor', { name }) });
      void client.invalidateQueries({ queryKey: ['calendar', 'feeds'] });
      void client.invalidateQueries({ queryKey: ['calendar', 'feed'] });
    },
  });
  const { me } = useSession();
  // Your own link is the card above; this list is everyone else's.
  const list = (feeds.data?.feeds ?? []).filter((f) => f.userId !== me.id);
  return (
    <div className="mt-2 border-t border-border pt-4">
      <SectionTitle>{t('calendar.feed.household')}</SectionTitle>
      {feeds.isError ? (
        <InlineError
          {...loadError(t, 'calendar.feed.err.household', feeds.error)}
          onRetry={() => void feeds.refetch()}
        />
      ) : feeds.isPending ? (
        <Skeleton className="h-10" />
      ) : list.length === 0 ? (
        <p className="text-sm text-muted">{t('calendar.feed.householdEmpty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
              <span className="min-w-32 font-medium">{f.displayName ?? f.username}</span>
              <span className="text-muted">
                {t('calendar.feed.created')} {formatRelative(f.createdAt, i18n.language)}
              </span>
              <span className="text-muted">
                {t('calendar.feed.used')}{' '}
                {f.lastUsedAt ? formatRelative(f.lastUsedAt, i18n.language) : t('calendar.feed.never')}
              </span>
              <Button variant="ghost" className="ml-auto text-critical" onClick={() => setAsking(f)}>
                {t('calendar.feed.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(o) => {
          if (o) return;
          setAsking(null);
          revoke.reset();
        }}
        title={t('calendar.feed.revokeForTitle', {
          name: asking ? (asking.displayName ?? asking.username) : '',
        })}
        body={t('calendar.feed.revokeBody')}
        confirmLabel={t('calendar.feed.revoke')}
        danger
        busy={revoke.isPending}
        error={revoke.isError ? loadError(t, 'calendar.feed.err.revoke', revoke.error) : null}
        onConfirm={() => asking && revoke.mutate(asking.id)}
      />
    </div>
  );
}
