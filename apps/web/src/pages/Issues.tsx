// Issue Center: one entry per cause, with explanation, fix and actions.
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { IssueAction } from '@wardarr/core';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader, SectionRule } from '../components/dash';
import { samePlace } from '../components/nav/model';
import { ConfirmDialog } from '../components/Dialog';
import { IssueIcon } from '../components/IssueIcon';
import { ServiceLogo } from '../components/ServiceLogo';
import { useToast } from '../components/Toast';
import {
  Button,
  buttonClass,
  Card,
  Choice,
  EmptyState,
  InlineError,
  useLoadError,
  Skeleton,
  spring,
  type Tone,
} from '../components/ui';
import { api, type IssueView } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatClock, formatRelative } from '../lib/format';
import { tm } from '../lib/i18n';

type View = 'open' | 'notes' | 'muted' | 'resolved';

const SEVERITY_TONE: Record<string, Tone> = { critical: 'critical', warning: 'warning', info: 'info' };

/** Focuses an issue's card once it is back in the list (after an Undo). */
function focusIssueWhenShown(fp: string) {
  let tries = 0;
  const look = () => {
    const el = document.querySelector<HTMLElement>(`[data-issue="${CSS.escape(fp)}"] [data-issue-toggle]`);
    if (el) el.focus();
    else if (++tries < 20) window.setTimeout(look, 100);
  };
  look();
}

/** The same message from several services once, with every service named. */
function sameMessages(details: IssueView['group']['details']) {
  const out: Array<{ names: string[]; source: string | null | undefined; message: string }> = [];
  for (const d of details) {
    const same = out.find((o) => o.source === d.source && o.message === d.message);
    if (same) {
      if (!same.names.includes(d.instance.name)) same.names.push(d.instance.name);
    } else out.push({ names: [d.instance.name], source: d.source, message: d.message });
  }
  return out;
}

const MUTE_OPTIONS: Array<{ id: 'hour' | 'day' | 'week' | 'forever'; minutes?: number }> = [
  { id: 'hour', minutes: 60 },
  { id: 'day', minutes: 60 * 24 },
  { id: 'week', minutes: 60 * 24 * 7 },
  { id: 'forever' },
];

export function useIssues() {
  return useQuery({ queryKey: ['issues', 'all'], queryFn: () => api<IssueView[]>('/api/issues?status=all') });
}

/** "To do" holds what needs the person (the count on the sidebar); notes wait apart. */
export function viewOf(i: IssueView): View {
  if (i.status === 'resolved') return 'resolved';
  if (i.muted) return 'muted';
  return i.group.severity === 'info' ? 'notes' : 'open';
}

function useIssueMutations(fp: string) {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['issues'] });
    void client.invalidateQueries({ queryKey: ['overview'] });
  };
  return {
    recheck: useMutation({
      mutationFn: () => api<IssueView>(`/api/issues/${encodeURIComponent(fp)}/recheck`, { method: 'POST' }),
      onSettled: refresh,
    }),
    mute: useMutation({
      mutationFn: (minutes?: number) =>
        api<IssueView>(`/api/issues/${encodeURIComponent(fp)}/mute`, {
          method: 'POST',
          body: minutes ? { minutes } : {},
        }),
      onSettled: refresh,
    }),
    unmute: useMutation({
      mutationFn: () => api<IssueView>(`/api/issues/${encodeURIComponent(fp)}/unmute`, { method: 'POST' }),
      onSettled: refresh,
    }),
    action: useMutation({
      mutationFn: ({ id, confirmed }: { id: string; confirmed?: boolean }) =>
        api<{ ok: boolean; message: string | null }>(
          `/api/issues/${encodeURIComponent(fp)}/actions/${encodeURIComponent(id)}`,
          { method: 'POST', body: confirmed ? { confirmed: true } : {} },
        ),
      onSettled: refresh,
    }),
  };
}

function MuteMenu({ onMute, busy }: { onMute: (minutes?: number) => void; busy: boolean }) {
  const { t } = useTranslation();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" busy={busy}>
          {t('issues.action.mute')}
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="menu-pop z-50 min-w-44 rounded-xl border border-border bg-surface p-1 shadow-lg"
        >
          {MUTE_OPTIONS.map((o) => (
            <DropdownMenu.Item
              key={o.id}
              onSelect={() => onMute(o.minutes)}
              className="flex cursor-pointer items-center rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2 pointer-coarse:min-h-11"
            >
              {t(`ui.issues.muteFor.${o.id}`)}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function IssueActions({ issue }: { issue: IssueView }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const m = useIssueMutations(issue.fingerprint);
  const [steps, setSteps] = useState<IssueAction | null>(null);
  const [confirm, setConfirm] = useState<IssueAction | null>(null);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    text: string;
    error?: boolean;
    /** A failed step that can run again: shown as one error box with Try again. */
    retry?: () => void;
  } | null>(null);
  const toast = useToast();
  const title = tm(t, issue.group.title);
  const mute = (minutes?: number) => {
    setFeedback(null);
    const id = MUTE_OPTIONS.find((o) => o.minutes === minutes)?.id ?? 'forever';
    m.mute.mutate(minutes, {
      onSuccess: () =>
        toast({
          text: t(`ui.issues.mutedToastFor.${id}`, { title }),
          // Undo brings the card back and puts the focus on it again.
          // The card is gone by then, so the promise (not a callback of its
          // own) brings the focus back once the card is shown again.
          undo: () =>
            void m.unmute
              .mutateAsync()
              .then(() => focusIssueWhenShown(issue.fingerprint))
              .catch((err: unknown) =>
                toast({
                  text: `${t('ui.issues.unmuteFailed')} ${errorText(t, err).message}`,
                  tone: 'critical',
                }),
              ),
        }),
      onError: (err) =>
        setFeedback({
          ok: false,
          error: true,
          text: `${t('ui.issues.muteFailed')} ${errorText(t, err).message}`,
          retry: () => mute(minutes),
        }),
    });
  };
  const unmute = () => {
    setFeedback(null);
    m.unmute.mutate(undefined, {
      // Replaces a "muted" toast that may still be up.
      onSuccess: () => toast({ text: t('ui.issues.unmutedToast', { title }) }),
      onError: (err) =>
        setFeedback({
          ok: false,
          error: true,
          text: `${t('ui.issues.unmuteFailed')} ${errorText(t, err).message}`,
          retry: unmute,
        }),
    });
  };

  const recheck = (done?: string) =>
    m.recheck.mutate(undefined, {
      onSuccess: (next) =>
        setFeedback(
          next.status === 'resolved'
            ? { ok: true, text: [done, t('ui.issues.recheckResolved')].filter(Boolean).join(' ') }
            : {
                ok: false,
                text: [
                  done,
                  t('ui.issues.recheckStill', {
                    time: formatClock(Date.now(), i18n.language),
                  }),
                ]
                  .filter(Boolean)
                  .join(' '),
              },
        ),
      onError: (err) =>
        setFeedback({
          ok: false,
          error: true,
          text: t('ui.issues.recheckFailed', { reason: errorText(t, err).message }),
          retry: () => recheck(done),
        }),
    });

  const run = (a: IssueAction) => {
    setFeedback(null);
    if (a.kind === 'recheck') {
      recheck();
      return;
    }
    if (a.kind === 'guide') {
      setSteps(steps?.id === a.id ? null : a);
      return;
    }
    if (a.class === 'risky') {
      setConfirm(a);
      return;
    }
    runServer(a);
  };

  const runServer = (a: IssueAction) =>
    m.action.mutate(
      { id: a.id, confirmed: a.class === 'risky' },
      {
        onSuccess: (r) => {
          if (!r.ok) {
            setFeedback({
              ok: false,
              error: true,
              text: t('ui.issues.actionFailed', { reason: r.message ?? '' }),
              retry: () => runServer(a),
            });
            return;
          }
          // The issue stays until the next check sees it gone: Wardarr checks right away.
          const done = `${t('ui.issues.actionOkNamed', { action: tm(t, a.label) })}${r.message ? ` ${r.message}` : ''}`;
          setFeedback({ ok: true, text: `${done} ${t('ui.issues.checkingAgain')}` });
          recheck(done);
        },
        onError: (err) =>
          setFeedback({
            ok: false,
            error: true,
            text: t('ui.issues.actionFailed', { reason: errorText(t, err).message }),
            retry: () => runServer(a),
          }),
        onSettled: () => setConfirm(null),
      },
    );

  if (issue.status === 'resolved') return null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {issue.group.actions.map((a, index) => {
          if (a.kind === 'mute') {
            return issue.muted ? (
              <Button key={a.id} variant="ghost" busy={m.unmute.isPending} onClick={unmute}>
                {t('ui.issues.unmute')}
              </Button>
            ) : (
              <MuteMenu key={a.id} busy={m.mute.isPending} onMute={mute} />
            );
          }
          if (a.kind === 'openLink' && a.href) {
            return (
              <a
                key={a.id}
                href={a.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-surface-2 px-3.5 text-sm font-medium hover:bg-border focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
              >
                {tm(t, a.label)}
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden
                >
                  <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
                </svg>
              </a>
            );
          }
          if (a.kind === 'openWardarr' && a.href) {
            // A real link: it opens in a new tab on a middle click, and the
            // router takes over a plain click.
            const href = a.href;
            return (
              <a
                key={a.id}
                href={href}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  // To another tab of Home (the map) it replaces, like the tab row.
                  void navigate({ href, replace: samePlace('/issues', href) });
                }}
                className={buttonClass(index === 0 ? 'primary' : 'secondary')}
              >
                {tm(t, a.label)}
              </a>
            );
          }
          const busy =
            (a.kind === 'recheck' && m.recheck.isPending) ||
            (m.action.isPending && m.action.variables?.id === a.id);
          return (
            <Button
              key={a.id}
              variant={index === 0 && a.kind !== 'recheck' ? 'primary' : 'secondary'}
              busy={busy}
              onClick={() => run(a)}
              aria-expanded={a.kind === 'guide' ? steps?.id === a.id : undefined}
            >
              {a.kind === 'recheck' && busy
                ? t('ui.issues.rechecking')
                : a.kind === 'guide' && steps?.id === a.id
                  ? t('ui.issues.hideSteps')
                  : tm(t, a.label)}
            </Button>
          );
        })}
      </div>
      <AnimatePresence>
        {feedback?.error ? (
          <motion.div key={feedback.text} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
            <InlineError message={feedback.text} onRetry={feedback.retry} />
          </motion.div>
        ) : feedback ? (
          <motion.p
            key={feedback.text}
            role="status"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className={`text-sm ${feedback.ok ? 'text-ok' : 'text-muted'}`}
          >
            {feedback.text}
          </motion.p>
        ) : null}
        {steps?.steps ? (
          <motion.ol
            key="steps"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="list-decimal space-y-1 overflow-hidden rounded-lg bg-surface-2 py-3 pr-3 pl-8 text-sm"
          >
            {steps.steps.map((s, i) => (
              <li key={i}>{tm(t, s)}</li>
            ))}
          </motion.ol>
        ) : null}
      </AnimatePresence>
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={confirm ? tm(t, confirm.label) : ''}
        body={confirm?.confirm ? tm(t, confirm.confirm) : ''}
        confirmLabel={confirm ? tm(t, confirm.label) : t('ui.common.confirm')}
        busy={m.action.isPending}
        onConfirm={() => confirm && runServer(confirm)}
      />
    </div>
  );
}

function IssueCard({ issue, focused }: { issue: IssueView; focused: boolean }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(focused);
  const ref = useRef<HTMLLIElement>(null);
  const g = issue.group;
  const bodyId = `issue-${g.fingerprint.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  // When the card was drawn: enough to tell a mute that ends today from a longer one.
  const [now] = useState(() => Date.now());
  const [wasFocused, setWasFocused] = useState(focused);
  if (focused !== wasFocused) {
    setWasFocused(focused);
    if (focused) setOpen(true);
  }
  useEffect(() => {
    if (!focused) return;
    // After the page's own scroll to the top on arrival, so it is not undone.
    const id = window.setTimeout(() => {
      ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      ref.current?.querySelector<HTMLElement>('[data-issue-toggle]')?.focus({ preventScroll: true });
    }, 120);
    return () => window.clearTimeout(id);
  }, [focused]);

  const affected = tm(t, g.affected);
  // The service chips below already name the services; a line that only
  // repeats them is left out.
  const names = g.instances.map((i) => i.name);
  const repeats = names.length > 0 && affected.split(/\s*[,/·]\s*/).every((part) => names.includes(part));
  const lang = i18n.language;
  const when =
    issue.status === 'resolved'
      ? t('ui.issues.resolvedAt', { when: formatRelative(issue.resolvedAt, lang) })
      : issue.muted
        ? issue.mutedForever
          ? t('ui.issues.mutedForever')
          : Date.parse(issue.mutedUntil!) - now < 20 * 3600_000
            ? // Within the day the time says it; a date only for longer mutes.
              t('ui.issues.mutedUntilTime', {
                time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(
                  new Date(issue.mutedUntil!),
                ),
              })
            : t('ui.issues.mutedUntil', {
                when: new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(
                  new Date(issue.mutedUntil!),
                ),
              })
        : // "Noticed just now" on every fresh card says nothing; an old one says since when.
          now - Date.parse(issue.firstSeenAt) > 3600_000
          ? t('ui.issues.since', { when: formatRelative(issue.firstSeenAt, lang) })
          : null;
  const live = issue.status === 'open' && !issue.muted;
  const tone: Tone = live ? (SEVERITY_TONE[g.severity] ?? 'neutral') : 'neutral';

  return (
    <motion.li
      ref={ref}
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0, transition: { duration: 0.2, ease: 'easeOut' } }}
      transition={spring}
      data-issue={issue.fingerprint}
      className={`relative scroll-mt-24 overflow-hidden ${focused ? 'z-10 ring-2 ring-accent ring-inset' : ''}`}
    >
      {/* The title is the button; the whole row answers a click through it,
          and the lines under the title stay plain text. */}
      <div className="relative flex items-start gap-3 p-4 hover:bg-surface-2/50">
        <IssueIcon fingerprint={g.fingerprint} tone={tone} label={t(`ui.issues.severity.${g.severity}`)} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-semibold">
            <button
              type="button"
              data-issue-toggle
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              aria-controls={bodyId}
              className="text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset"
            >
              {tm(t, g.title)}
            </button>
          </h3>
          {/* One line under the title: the services, what is affected unless the
              chips already say it, and since when. The icon's colour and its
              label carry the severity. */}
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            {g.instances.map((i) => (
              <span
                key={i.id}
                className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5"
              >
                <ServiceLogo adapter={i.adapter} name={i.name} size={12} />
                {i.name}
              </span>
            ))}
            {repeats ? null : (
              <span>
                <span className="sr-only">{t('ui.issues.affected')}: </span>
                {affected}
              </span>
            )}
            {when ? <span>{when}</span> : null}
          </p>
        </div>
        <motion.svg
          animate={{ rotate: open ? 180 : 0 }}
          transition={spring}
          viewBox="0 0 24 24"
          className="mt-1 size-5 shrink-0 text-muted"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <path d="m6 9 6 6 6-6" />
        </motion.svg>
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={bodyId}
            key="body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            className="overflow-hidden"
          >
            {/* The body starts where the title starts. */}
            <div className="mx-4 flex flex-col gap-4 border-t border-border pt-4 pb-4 sm:ml-16">
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <h4 className="mb-1 text-sm font-medium text-muted">{t('ui.issues.why')}</h4>
                  <p className="text-sm">{tm(t, g.explanation)}</p>
                </div>
                <div>
                  <h4 className="mb-1 text-sm font-medium text-muted">{t('ui.issues.fix')}</h4>
                  <p className="text-sm">{tm(t, g.fix)}</p>
                </div>
              </div>
              {g.items.length > 0 ? (
                <div>
                  <h4 className="mb-1 text-sm font-medium text-muted">{t('ui.issues.items')}</h4>
                  <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
                    {g.items.map((item, i) => (
                      <li key={i} className="flex gap-2">
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {item.info ? <span className="text-muted">{tm(t, item.info)}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <IssueActions issue={issue} />
              {g.details.length > 0 ? (
                <details className="group text-sm">
                  <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                    {t('ui.issues.original')}
                    <svg
                      viewBox="0 0 24 24"
                      className="size-4 transition-transform group-open:rotate-180"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-hidden
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {sameMessages(g.details).map((d, i) => (
                      <li key={i} className="rounded-lg bg-surface-2 px-3 py-2">
                        <span className="font-medium">{d.names.join(', ')}</span>
                        {/* Check names of the services, not Wardarr's own ids ("Storage.disk"). */}
                        {d.source && !d.source.includes('.') ? (
                          <span className="text-muted"> · {d.source}</span>
                        ) : null}
                        <p className="mt-0.5 break-words text-muted">{d.message}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.li>
  );
}

/**
 * When muting or resolving takes a card away, focus moves to the card that
 * takes its place, or to the view switch when it was the last one, instead
 * of falling back to the page. It lives on the page, which stays when the
 * last list goes.
 */
function useKeepFocus(shown: IssueView[]) {
  const before = useRef<string[]>([]);
  const key = shown.map((i) => i.fingerprint).join('|');
  useEffect(() => {
    const now = key ? key.split('|') : [];
    const gone = before.current.findIndex((fp) => !now.includes(fp));
    before.current = now;
    if (gone < 0) return;
    const active = document.activeElement;
    const inList = !!active?.closest?.('[data-issue]');
    if (active && active !== document.body && !inList) return;
    // The card leaves with a short fold; focus moves once it is gone.
    const id = window.setTimeout(() => {
      const still = document.activeElement;
      if (still && still !== document.body && !still.closest('[data-issue]')) return;
      const next = now[Math.min(gone, now.length - 1)];
      const target = next
        ? document.querySelector<HTMLElement>(`[data-issue="${CSS.escape(next)}"] [data-issue-toggle]`)
        : // The list is empty now: its empty state says so and takes the focus.
          document.querySelector<HTMLElement>('[data-issues-empty]');
      target?.focus();
    }, 250);
    return () => window.clearTimeout(id);
  }, [key]);
}

function IssueList({ issues, focus }: { issues: IssueView[]; focus?: string }) {
  return (
    // One card with dividers instead of a box per issue.
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface">
      <AnimatePresence initial={false}>
        {issues.map((i) => (
          <IssueCard key={i.fingerprint} issue={i} focused={focus === i.fingerprint} />
        ))}
      </AnimatePresence>
    </ul>
  );
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

/** The order of the lists: worst first, then by cause. */
export const byRank = (a: IssueView, b: IssueView) =>
  (SEVERITY_RANK[a.group.severity] ?? 3) - (SEVERITY_RANK[b.group.severity] ?? 3) ||
  a.fingerprint.localeCompare(b.fingerprint);

export function IssuesPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/issues' });
  const navigate = useNavigate({ from: '/issues' });
  const issues = useIssues();
  const every = issues.data ?? [];
  // Opened for one connection: only the issues that name it.
  const all = search.instance
    ? every.filter((i) => i.group.instances.some((ref) => ref.id === search.instance))
    : every;
  const onlyName = search.instance
    ? every.flatMap((i) => i.group.instances).find((ref) => ref.id === search.instance)?.name
    : undefined;
  const focusIssue = search.focus ? all.find((i) => i.fingerprint === search.focus) : undefined;
  const view: View = search.view ?? (focusIssue ? viewOf(focusIssue) : 'open');
  const counts = { open: 0, notes: 0, muted: 0, resolved: 0 };
  for (const i of all) counts[viewOf(i)]++;
  const shown = all
    .filter((i) => viewOf(i) === view)
    // The same order as on the overview: worst first, then by cause.
    .sort((a, b) => (view === 'resolved' ? 0 : byRank(a, b)));
  useKeepFocus(shown);
  const services = shown.filter((i) => i.group.origin === 'service');
  const wardarr = shown.filter((i) => i.group.origin === 'wardarr');

  const tabs: View[] = ['open', 'notes', 'muted', 'resolved'];
  const loadFailed = useLoadError(issues);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.issues.title')}
        intro={t(`ui.issues.introFor.${view}`)}
        actions={
          // Without the list there is nothing to switch between.
          loadFailed.error && !issues.data ? undefined : (
            <div data-view-switch className="max-w-full min-w-0">
              <Choice
                hideLabel
                label={t('ui.issues.show')}
                value={view}
                options={tabs.map((id) => [
                  id,
                  issues.data && counts[id] > 0
                    ? `${t(`ui.issues.${id}`)} ${counts[id]}`
                    : t(`ui.issues.${id}`),
                ])}
                onChange={(id) =>
                  void navigate({
                    search: { view: id === 'open' ? undefined : id, instance: search.instance },
                    replace: true,
                  })
                }
              />
            </div>
          )
        }
      />

      {search.instance ? (
        <p className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>{onlyName ? t('ui.issues.onlyFor', { name: onlyName }) : t('ui.issues.onlyForOne')}</span>
          <button
            type="button"
            onClick={() => void navigate({ search: { view: search.view }, replace: true })}
            className="rounded font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {t('ui.issues.showAllServices')}
          </button>
        </p>
      ) : null}
      {loadFailed.error ? (
        <InlineError
          {...loadError(t, 'ui.issues.loadFailed', loadFailed.error)}
          onRetry={() => void issues.refetch()}
          busy={loadFailed.retrying}
        />
      ) : null}
      {issues.isPending && !loadFailed.error ? (
        <div className="flex flex-col gap-3" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 rounded-[var(--radius-card)]" />
          ))}
        </div>
      ) : null}

      {search.focus && issues.data && !focusIssue ? (
        <p role="status" className="-mt-2 text-sm text-muted">
          {t('ui.issues.focusGone')}
        </p>
      ) : null}
      {issues.data && shown.length === 0 ? (
        <Card className="outline-none" as="div">
          <div data-issues-empty tabIndex={-1} className="outline-none">
            {view === 'open' ? (
              <EmptyState
                title={t('ui.issues.allClear')}
                body={
                  counts.muted > 0
                    ? t('ui.issues.allClearMuted', { count: counts.muted })
                    : t('ui.issues.allClearBody')
                }
              />
            ) : (
              <EmptyState
                title={t(`ui.issues.emptyTitle.${view}`)}
                body={
                  view === 'muted'
                    ? t('ui.issues.noMuted')
                    : view === 'notes'
                      ? t('ui.issues.noNotes')
                      : t('ui.issues.noResolved')
                }
              />
            )}
          </div>
        </Card>
      ) : null}

      {services.length > 0 ? (
        <section aria-label={t('ui.issues.servicesSection')} className="flex flex-col gap-3">
          {wardarr.length > 0 ? <SectionRule>{t('ui.issues.servicesSection')}</SectionRule> : null}
          <IssueList issues={services} focus={search.focus} />
        </section>
      ) : null}
      {wardarr.length > 0 ? (
        <section aria-label={t('ui.issues.wardarrSection')} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <SectionRule>{t('ui.issues.wardarrSection')}</SectionRule>
            <p className="text-xs text-muted">{t('ui.issues.wardarrSectionHint')}</p>
          </div>
          <IssueList issues={wardarr} focus={search.focus} />
        </section>
      ) : null}
    </div>
  );
}
