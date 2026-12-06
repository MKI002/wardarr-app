// How fast Wardarr sees new streams on one media server, and the webhook that
// makes it instant. The webhook address carries a secret token, so it is shown
// once, right after it was made; afterwards only its dates are known.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api, type Detection, type Instance } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { DotStrip, useCalm } from './charts';
import { ConfirmDialog } from './Dialog';
import { LeaveGuard } from './settings/LeaveGuard';
import { useToast } from './Toast';
import {
  Badge,
  Button,
  Card,
  Disclosure,
  InlineError,
  SectionTitle,
  Skeleton,
  StableLabel,
  spring,
} from './ui';

/** "under 1 s", "4 s", "2 min"; number and unit never break apart. */
export function delayText(t: TFunction, ms: number): string {
  if (ms < 1000) return t('ui.instant.underSecond');
  const s = Math.round(ms / 1000);
  return s < 120
    ? t('ui.instant.seconds', { count: s })
    : t('ui.instant.minutes', { count: Math.round(s / 60) });
}

/** The middle value of a few delays. */
const middle = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** The state in one or two words. Only a broken webhook carries a colour. */
export function DetectionBadge({ detection }: { detection: Detection }) {
  const { t } = useTranslation();
  if (detection.instant === 'quiet') return <Badge tone="warning">{t('ui.instant.mode.quiet')}</Badge>;
  return (
    <Badge tone="neutral">
      {detection.instant === 'instant'
        ? t('ui.instant.mode.instant')
        : t('ui.instant.mode.polled', { seconds: detection.everySeconds })}
    </Badge>
  );
}

/** Numbered steps per server; Jellyfin's start at its plugin, because nothing is built in. */
const STEPS: Record<string, number> = { plex: 3, emby: 2, jellyfin: 3 };
const KNOWN = new Set(['plex', 'emby', 'jellyfin']);

export function InstantUpdatesCard({
  instance,
  detection,
  loading,
}: {
  instance: Instance;
  detection: Detection | null | undefined;
  /** The overview is still on its way: the state is not known yet. */
  loading: boolean;
}) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const client = useQueryClient();
  const toast = useToast();
  const name = instance.name;
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const [asking, setAsking] = useState<'rotate' | 'remove' | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Where the focus goes when the confirm closes: the new address, or the main button after Turn off.
  const after = useRef<(() => HTMLElement | null) | null>(null);
  const isSet = !!instance.webhook?.isSet;
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['instances'] });
    void client.invalidateQueries({ queryKey: ['overview'] });
  };
  // The address is shown once: the focus goes to it, which selects it for copying.
  useEffect(() => {
    if (link) field.current?.focus();
  }, [link]);

  const create = useMutation({
    mutationFn: () =>
      api<{ path: string; url: string | null }>(`/api/instances/${encodeURIComponent(instance.id)}/webhook`, {
        method: 'POST',
      }),
    onSuccess: (data) => {
      after.current = () => field.current;
      setAsking(null);
      setLink(data.url ?? `${window.location.origin}${data.path}`);
      setCopied(false);
      setByHand(false);
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/instances/${encodeURIComponent(instance.id)}/webhook`, { method: 'DELETE' }),
    onSuccess: () => {
      after.current = () => document.getElementById('instant-main');
      setAsking(null);
      setLink(null);
      toast({ text: t('ui.instant.removed', { name }) });
      refresh();
    },
  });

  const copy = async () => {
    if (!link) return;
    let done = false;
    // The clipboard API exists only on https and localhost; the older copy steps in elsewhere.
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        done = true;
      }
    } catch {
      done = false;
    }
    if (!done && field.current) {
      field.current.focus();
      field.current.select();
      try {
        done = document.execCommand('copy');
      } catch {
        done = false;
      }
      if (done) copyButton.current?.focus();
    }
    setByHand(!done);
    setCopied(done);
    if (done) setTimeout(() => setCopied(false), 2500);
    else field.current?.select();
  };

  const error = create.isError
    ? loadError(t, 'ui.instant.err.create', create.error)
    : remove.isError
      ? loadError(t, 'ui.instant.err.remove', remove.error)
      : null;
  const kind = KNOWN.has(instance.adapter) ? instance.adapter : 'other';
  const stepList = (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
      {Array.from({ length: STEPS[kind] ?? 1 }, (_, i) => (
        <li key={i}>{t(`ui.instant.steps.${kind}.s${i + 1}`)}</li>
      ))}
    </ol>
  );
  // Jellyfin has nothing built in: setting up is the optional path, not the main one.
  const optional = instance.adapter === 'jellyfin';

  return (
    <Card className="flex flex-col gap-4">
      <div>
        <SectionTitle action={detection ? <DetectionBadge detection={detection} /> : null}>
          {t('ui.instant.title')}
        </SectionTitle>
        <p className="text-sm text-muted">{t('ui.instant.intro', { name })}</p>
      </div>

      {detection ? (
        <Answer detection={detection} name={name} kind={kind} />
      ) : loading ? (
        <div className="flex flex-col gap-2" aria-busy>
          <span className="sr-only">{t('ui.instant.checking')}</span>
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-7 w-full" />
        </div>
      ) : (
        <p className="text-sm text-muted">{t('ui.instant.unknown', { name })}</p>
      )}

      {link ? (
        <motion.div
          role="status"
          initial={calm ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={spring}
          className="flex flex-col gap-3 rounded-lg bg-surface-2 p-3"
        >
          <p className="text-sm">{t('ui.instant.linkTitle')}</p>
          <label className="text-xs font-medium text-muted" htmlFor="instant-link">
            {t('ui.instant.linkLabel', { name })}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="instant-link"
              ref={field}
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="min-h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 font-mono text-xs pointer-coarse:min-h-11"
            />
            <Button ref={copyButton} variant="primary" onClick={() => void copy()}>
              <StableLabel
                shown={copied ? t('ui.instant.copied') : t('ui.instant.copy')}
                labels={[t('ui.instant.copied'), t('ui.instant.copy')]}
              />
            </Button>
            <span className="sr-only" aria-live="polite">
              {copied ? t('ui.instant.copiedLive') : byHand ? t('ui.instant.copyByHand') : ''}
            </span>
          </div>
          {byHand ? <p className="text-xs font-medium text-text">{t('ui.instant.copyByHand')}</p> : null}
          <p className="text-xs font-medium">{t('ui.instant.linkWarning')}</p>
          <p className="text-xs text-muted">{t('ui.instant.reach', { name })}</p>
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted">{t('ui.instant.stepsNext', { name })}</p>
            {stepList}
          </div>
        </motion.div>
      ) : (
        <Disclosure title={t('ui.instant.stepsTitle', { name })}>{stepList}</Disclosure>
      )}

      {!link && isSet ? (
        <p className="text-xs text-muted">
          {[
            instance.webhook?.createdAt
              ? t('ui.instant.setUp', { when: formatRelative(instance.webhook.createdAt, i18n.language) })
              : null,
            detection?.lastCallAt
              ? t('ui.instant.lastCall', { when: formatRelative(detection.lastCallAt, i18n.language) })
              : t('ui.instant.noCall'),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      ) : null}

      {/* What it takes, before anyone presses the button, and read with it. */}
      {!isSet && KNOWN.has(instance.adapter) ? (
        <p id="instant-needs" className="-mb-2 text-xs text-muted">
          {t(`ui.instant.needs.${instance.adapter}`)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          id="instant-main"
          aria-describedby={!isSet && KNOWN.has(instance.adapter) ? 'instant-needs' : undefined}
          variant={isSet || optional ? 'secondary' : 'primary'}
          busy={create.isPending && !asking}
          onClick={() => (isSet ? setAsking('rotate') : create.mutate())}
        >
          {isSet ? t('ui.instant.rotate') : t('ui.instant.create')}
        </Button>
        {isSet ? (
          <Button variant="ghost" onClick={() => setAsking('remove')}>
            {t('ui.instant.remove')}
          </Button>
        ) : null}
      </div>
      {/* The address is shown once: leaving loses it, so leaving asks first. */}
      <LeaveGuard when={!!link} body={t('ui.instant.leaveBody')} />
      {error && !asking ? <InlineError {...error} /> : null}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(o) => {
          if (o) return;
          setAsking(null);
          create.reset();
          remove.reset();
        }}
        title={asking === 'remove' ? t('ui.instant.removeTitle') : t('ui.instant.rotateTitle')}
        body={
          asking === 'remove' ? t('ui.instant.removeBody', { name }) : t('ui.instant.rotateBody', { name })
        }
        confirmLabel={asking === 'remove' ? t('ui.instant.remove') : t('ui.instant.rotate')}
        danger={asking === 'remove'}
        irreversible={asking === 'rotate'}
        busy={create.isPending || remove.isPending}
        error={asking ? error : null}
        focusOnClose={() => {
          const target = after.current?.() ?? null;
          after.current = null;
          return target;
        }}
        onConfirm={() => (asking === 'remove' ? remove.mutate() : create.mutate())}
      />
    </Card>
  );
}

/** The state in a sentence, then how fast the last new streams really showed. */
function Answer({ detection: d, name, kind }: { detection: Detection; name: string; kind: string }) {
  const { t } = useTranslation();
  const seconds = d.everySeconds;
  const quiet = d.instant === 'quiet';
  const sentence =
    d.pace === 'backoff'
      ? t('ui.instant.answer.backoff', { name, seconds })
      : quiet
        ? t(d.lastCallAt ? 'ui.instant.answer.quiet' : 'ui.instant.answer.quietNever', {
            name,
            // The state turns quiet after two such reads (QUIET_AFTER on the server).
            count: 2,
          })
        : d.instant === 'instant' && kind === 'jellyfin'
          ? t('ui.instant.answer.instantPlugin', { name, seconds })
          : t(`ui.instant.answer.${d.instant}`, { name, seconds });
  const hooks = d.recent.filter((x) => x.viaHook).map((x) => x.ms);
  const polls = d.recent.filter((x) => !x.viaHook).map((x) => x.ms);
  const max = Math.max(30_000, ...d.recent.map((x) => x.ms));
  const ticks = [0, 5_000, 15_000, max].map((v) => ({ value: v, label: v === 0 ? '0' : delayText(t, v) }));
  const dotLabel = (x: { ms: number; viaHook: boolean }) =>
    t(x.viaHook ? 'ui.instant.dotHook' : 'ui.instant.dotPoll', { time: delayText(t, x.ms) });
  return (
    <div className="flex flex-col gap-3">
      <p className={quiet || d.pace === 'backoff' ? 'font-medium' : ''}>{sentence}</p>
      {quiet ? <p className="text-sm">{t(`ui.instant.answer.quietCheck.${kind}`, { name })}</p> : null}
      {d.instant === 'waiting' ? (
        <p className="text-sm">{t('ui.instant.answer.waitingNext', { name })}</p>
      ) : null}
      {d.recent.length === 0 ? (
        <p className="text-sm text-muted">{t('ui.instant.delayNone')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {hooks.length ? (
            <p className="text-sm">
              {t('ui.instant.reaction', { count: hooks.length, time: delayText(t, middle(hooks)) })}{' '}
              <span className="text-muted">{t('ui.instant.reactionNote', { name })}</span>
            </p>
          ) : null}
          {polls.length ? (
            <p className="text-sm">
              {t('ui.instant.polled', { count: polls.length, time: delayText(t, middle(polls)) })}
            </p>
          ) : null}
          <DotStrip
            dots={d.recent.map((x) => ({
              value: x.ms,
              tone: x.viaHook ? 'accent' : 'neutral',
              hollow: !x.viaHook,
              label: dotLabel(x),
            }))}
            max={max}
            ticks={ticks}
            label={t('ui.instant.stripLabel', {
              count: d.recent.length,
              hook: hooks.length,
              poll: polls.length,
            })}
            note={t('ui.instant.scaleNote')}
          />
          {/* The legend matches the dots: filled is measured, a ring is only a bound. */}
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            {hooks.length ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-full bg-accent" aria-hidden />
                {t('ui.instant.legendHook')}
              </span>
            ) : null}
            {polls.length ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-full border-2 border-muted" aria-hidden />
                {t('ui.instant.legendPoll')}
              </span>
            ) : null}
          </p>
          <Disclosure title={t('ui.instant.listTitle')}>
            <ol className="flex flex-col gap-1 text-sm">
              {d.recent.map((x, i) => (
                <li key={i}>{dotLabel(x)}</li>
              ))}
            </ol>
          </Disclosure>
        </div>
      )}
    </div>
  );
}
