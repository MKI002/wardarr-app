// How fast Wardarr sees new streams on one media server, and the webhook that
// makes it instant. The webhook address carries a secret token, so it is shown
// once, right after it was made; afterwards only its dates are known.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api, type Detection, type Instance } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import { DotStrip, LiveDot } from './charts';
import { ConfirmDialog } from './Dialog';
import { useToast } from './Toast';
import { Badge, Button, Card, InlineError, StableLabel, spring } from './ui';

/** "under a second", "4 s", "2 min". */
export function delayText(t: TFunction, ms: number): string {
  if (ms < 1000) return t('ui.instant.underSecond');
  const s = Math.round(ms / 1000);
  return s < 120
    ? t('ui.instant.seconds', { count: s })
    : t('ui.instant.minutes', { count: Math.round(s / 60) });
}

/** The state of a media server in one or two words, for its page and for Home. */
export function DetectionBadge({ detection }: { detection: Detection }) {
  const { t } = useTranslation();
  if (detection.instant === 'instant')
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium">
        {/* The word says it; the dot only shows it is live. */}
        <span aria-hidden className="inline-flex">
          <LiveDot tone="accent" label="" />
        </span>
        {t('ui.instant.mode.instant')}
      </span>
    );
  if (detection.instant === 'quiet') return <Badge tone="warning">{t('ui.instant.mode.quiet')}</Badge>;
  return <Badge tone="neutral">{t('ui.instant.mode.polled', { seconds: detection.everySeconds })}</Badge>;
}

const STEPS: Record<string, number> = { plex: 3, emby: 3, jellyfin: 3 };

export function InstantUpdatesCard({
  instance,
  detection,
}: {
  instance: Instance;
  detection: Detection | null | undefined;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const name = instance.name;
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const [asking, setAsking] = useState<'rotate' | 'remove' | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const isSet = !!instance.webhook?.isSet;
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['instances'] });
    void client.invalidateQueries({ queryKey: ['overview'] });
  };

  const create = useMutation({
    mutationFn: () =>
      api<{ path: string; url: string | null }>(`/api/instances/${encodeURIComponent(instance.id)}/webhook`, {
        method: 'POST',
      }),
    onSuccess: (data) => {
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
      setAsking(null);
      setLink(null);
      toast({ text: t('ui.instant.removed', { name }) });
      requestAnimationFrame(() => document.getElementById('instant-main')?.focus());
      refresh();
    },
  });

  const copy = async () => {
    if (!link) return;
    const field = document.getElementById('instant-link') as HTMLInputElement | null;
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
    if (done) setTimeout(() => setCopied(false), 2500);
    else field?.select();
  };

  const error = create.isError
    ? loadError(t, 'ui.instant.err.create', create.error)
    : remove.isError
      ? loadError(t, 'ui.instant.err.remove', remove.error)
      : null;
  const steps = STEPS[instance.adapter] ? instance.adapter : 'other';
  const stepCount = STEPS[instance.adapter] ?? 1;
  const stepList = (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
      {Array.from({ length: stepCount }, (_, i) => (
        <li key={i}>{t(`ui.instant.steps.${steps}.s${i + 1}`)}</li>
      ))}
    </ol>
  );

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{t('ui.instant.title')}</h2>
          <p className="text-sm text-muted">{t('ui.instant.intro', { name })}</p>
        </div>
        {detection ? <DetectionBadge detection={detection} /> : null}
      </div>

      {detection ? <Answer detection={detection} name={name} /> : null}

      {link ? (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={spring}
          className="flex flex-col gap-3 rounded-lg bg-surface-2 p-3"
        >
          <label className="text-xs font-medium text-muted" htmlFor="instant-link">
            {t('ui.instant.linkLabel', { name })}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="instant-link"
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="min-h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 font-mono text-xs"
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
          <p className="text-xs text-muted">{t('ui.instant.linkWarning')}</p>
          <p className="text-xs text-muted">{t('ui.instant.reach', { name })}</p>
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">{t('ui.instant.stepsTitle', { name })}</h3>
            {stepList}
          </div>
        </motion.div>
      ) : (
        <details className="group text-sm">
          <summary className="inline-flex min-h-9 cursor-pointer items-center rounded font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11">
            {t('ui.instant.stepsTitle', { name })}
          </summary>
          <div className="mt-2">{stepList}</div>
        </details>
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

      <div className="flex flex-wrap items-center gap-2">
        <Button
          id="instant-main"
          variant={isSet ? 'secondary' : 'primary'}
          busy={create.isPending && !asking}
          onClick={() => (isSet ? setAsking('rotate') : create.mutate())}
        >
          {isSet ? t('ui.instant.rotate') : t('ui.instant.create')}
        </Button>
        {isSet ? (
          <Button variant="ghost" className="text-critical" onClick={() => setAsking('remove')}>
            {t('ui.instant.remove')}
          </Button>
        ) : null}
      </div>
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
        onConfirm={() => (asking === 'remove' ? remove.mutate() : create.mutate())}
      />
    </Card>
  );
}

/** The state in a sentence, then how fast the last new streams really showed. */
function Answer({ detection: d, name }: { detection: Detection; name: string }) {
  const { t } = useTranslation();
  const seconds = d.everySeconds;
  const missed = d.recent.length - (d.recent.map((x) => x.viaHook).lastIndexOf(true) + 1);
  const sentence =
    d.pace === 'backoff'
      ? t('ui.instant.answer.backoff', { name, seconds })
      : d.instant === 'quiet'
        ? t(d.lastCallAt ? 'ui.instant.answer.quiet' : 'ui.instant.answer.quietNever', {
            name,
            count: Math.max(2, missed),
          })
        : t(`ui.instant.answer.${d.instant}`, { name, seconds });
  const hooks = d.recent.filter((x) => x.viaHook);
  const polls = d.recent.filter((x) => !x.viaHook);
  const max = Math.max(30_000, ...d.recent.map((x) => x.ms));
  const ticks = [0, 5_000, 15_000, max].map((v) => ({ value: v, label: delayText(t, v) }));
  ticks[0]!.label = '0';
  return (
    <div className="flex flex-col gap-3">
      <p className={d.instant === 'quiet' || d.pace === 'backoff' ? 'font-medium' : ''}>{sentence}</p>
      {d.typicalDelayMs === null ? (
        <p className="text-sm text-muted">{t('ui.instant.delayNone')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            {t('ui.instant.delay', { time: delayText(t, d.typicalDelayMs), count: d.recent.length })}
          </p>
          <DotStrip
            dots={d.recent.map((x) => ({
              value: x.ms,
              tone: x.viaHook ? 'accent' : 'neutral',
              label: t(x.viaHook ? 'ui.instant.dotHook' : 'ui.instant.dotPoll', { time: delayText(t, x.ms) }),
            }))}
            max={max}
            ticks={ticks}
            label={t('ui.instant.stripLabel', {
              count: d.recent.length,
              hook: hooks.length,
              time: delayText(t, d.typicalDelayMs),
            })}
          />
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            {hooks.length ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-full bg-accent" aria-hidden />
                {t('ui.instant.legendHook', { name, count: hooks.length })}
              </span>
            ) : null}
            {polls.length ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-full bg-muted" aria-hidden />
                {t('ui.instant.legendPoll', { count: polls.length })}
              </span>
            ) : null}
          </p>
        </div>
      )}
    </div>
  );
}
