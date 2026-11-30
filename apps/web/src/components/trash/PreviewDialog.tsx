// Preview of a sync: every change per object and field, where it comes from,
// and the confirmed sync with a backup taken first.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import {
  ORIGIN_TONE,
  STATUS_TONE,
  fieldName,
  showValue,
  warningText,
  type HistoryEntry,
  type Preview,
  type SyncPlan,
  type TrashInstance,
} from '../../lib/trash';
import { Dialog, DialogFooter } from '../Dialog';
import { useToast } from '../Toast';
import { Button, InlineError, Skeleton, StateLabel, Toggle, type Tone } from '../ui';

type ObjectPlan = SyncPlan['objects'][number];

// What happens to an object is a word, not a status: only a removal is marked.
const ACTION_TONE: Record<ObjectPlan['action'], Tone> = {
  create: 'neutral',
  update: 'neutral',
  remove: 'critical',
  unchanged: 'neutral',
};
const KINDS: ObjectPlan['kind'][] = ['qualityProfile', 'customFormat', 'qualitySize', 'naming'];

function ObjectRow({ o }: { o: ObjectPlan }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const fields = o.changes.length;
  const label =
    o.kind === 'qualitySize'
      ? t('trash.kind.qualitySize')
      : o.kind === 'naming'
        ? t('trash.kind.naming')
        : o.label;
  // An unchanged object is one quiet line, not a box of its own.
  if (o.action === 'unchanged') return <li className="px-3 py-1 text-sm text-muted">{label}</li>;
  // The row names what changes: up to two settings, then how many more.
  const names = o.changes.slice(0, 2).map((c) => fieldName(t, c));
  const what =
    o.action === 'update' && fields
      ? [
          new Intl.ListFormat(i18n.language).format(names),
          fields > 2 ? t('trash.preview.moreFields', { count: fields - 2 }) : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : null;
  return (
    <li className="rounded-lg border border-border">
      <button
        type="button"
        onClick={() => setOpen((x) => !x)}
        aria-expanded={open}
        disabled={fields === 0}
        className="flex min-h-9 w-full items-center gap-3 px-3 py-2 text-left text-sm pointer-coarse:min-h-11"
      >
        {/* A state is a dot and a word in a column of its own, so every name starts at one edge. */}
        <StateLabel tone={ACTION_TONE[o.action]} className="w-24 shrink-0 whitespace-normal">
          {t(`trash.action.${o.action}`)}
        </StateLabel>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{label}</span>
          {what ? <span className="truncate text-xs text-muted">{what}</span> : null}
        </span>
        {o.adopted ? <span className="shrink-0 text-xs text-muted">{t('trash.preview.adopted')}</span> : null}
        {fields ? (
          <svg
            viewBox="0 0 24 24"
            className={`size-4 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        ) : null}
      </button>
      {open && fields ? (
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full text-xs">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-3 py-1.5 font-medium">{t('trash.preview.field')}</th>
                <th className="px-3 py-1.5 font-medium">{t('trash.preview.before')}</th>
                <th className="px-3 py-1.5 font-medium">{t('trash.preview.after')}</th>
                <th className="px-3 py-1.5 font-medium">{t('trash.preview.origin')}</th>
              </tr>
            </thead>
            <tbody>
              {o.changes.map((c) => (
                <tr key={c.field} className="border-t border-border align-top">
                  <td className="px-3 py-1.5 font-medium">{fieldName(t, c)}</td>
                  <td className="max-w-64 px-3 py-1.5 break-words text-muted">{showValue(c.before)}</td>
                  <td className="max-w-64 px-3 py-1.5 break-words">{showValue(c.after)}</td>
                  <td className="px-3 py-1.5">
                    <StateLabel tone={ORIGIN_TONE[c.origin]}>{t(`trash.origin.${c.origin}`)}</StateLabel>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </li>
  );
}

export function PreviewDialog({
  instance,
  open,
  onOpenChange,
}: {
  instance: TrashInstance;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  // Writing to the app cannot be taken back in one step: the dialog starts on Cancel, like a delete.
  const primary = useRef<HTMLButtonElement>(null);
  const [removals, setRemovals] = useState(false);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const preview = useQuery({
    queryKey: ['trash', 'preview', instance.id],
    queryFn: () => api<Preview>(`/api/trash/instances/${encodeURIComponent(instance.id)}/preview`),
    enabled: open,
    staleTime: 0,
  });
  const sync = useMutation({
    mutationFn: () =>
      api<{ entry: HistoryEntry }>(`/api/trash/instances/${encodeURIComponent(instance.id)}/sync`, {
        method: 'POST',
        body: { confirm: true, removals },
      }),
    onSuccess: (res) => {
      void client.invalidateQueries({ queryKey: ['trash'] });
      // An answer without an entry still ends in words, never in silence.
      if (!res?.entry) {
        onOpenChange(false);
        toast({ text: t('trash.preview.sent', { instance: instance.name }) });
      }
    },
  });
  const plan = preview.data?.plan;
  const pending = plan ? plan.counts.create + plan.counts.update + (removals ? plan.counts.remove : 0) : 0;
  // Nothing to write: the dialog says it matches and offers only Close, never a disabled "Sync 0".
  const inSync = !!plan && pending === 0 && !plan.counts.remove;
  const result = sync.data?.entry;
  // The plan arrives after the dialog opened: the focus moves to what it asks for.
  const ready = !!plan;
  useEffect(() => {
    if (!ready) return;
    requestAnimationFrame(() => {
      const a = document.activeElement;
      const inDialog = a?.closest('[role=dialog]');
      if (inDialog && a?.getAttribute('aria-label') !== t('ui.common.close')) return;
      primary.current?.focus();
    });
  }, [ready, t]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) sync.reset();
        onOpenChange(o);
      }}
      title={t('trash.preview.title', { instance: instance.name })}
      description={
        preview.data ? t('trash.preview.subtitle', { template: preview.data.template.name }) : undefined
      }
      wide
    >
      <div className="flex flex-col gap-4">
        {preview.isPending ? <Skeleton className="h-48" /> : null}
        {preview.isError ? (
          <InlineError
            {...loadError(t, 'trash.err.preview', preview.error)}
            message={t('trash.err.preview', { instance: instance.name })}
            onRetry={() => void preview.refetch()}
          />
        ) : null}
        {result ? (
          <div className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3 text-sm" role="status">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <StateLabel tone={result.status === 'ok' ? 'neutral' : STATUS_TONE[result.status]}>
                {t(`trash.status.${result.status}`)}
              </StateLabel>
              <span>
                {t('trash.preview.done', {
                  count:
                    (result.summary.counts?.create ?? 0) +
                    (result.summary.counts?.update ?? 0) +
                    (result.summary.counts?.remove ?? 0),
                })}
              </span>
            </div>
            {/* What was written, in the words of the preview. */}
            <p className="text-muted">
              {[
                result.summary.counts?.create
                  ? t('trash.preview.countCreate', { count: result.summary.counts.create })
                  : null,
                result.summary.counts?.update
                  ? t('trash.preview.countUpdate', { count: result.summary.counts.update })
                  : null,
                result.summary.counts?.remove
                  ? t('trash.preview.countRemove', { count: result.summary.counts.remove })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {result.error ? <p className="text-critical">{result.error}</p> : null}
            {result.hasBackup ? <p className="text-muted">{t('trash.preview.backupKept')}</p> : null}
          </div>
        ) : null}
        {plan && !result ? (
          <>
            {/* What the sync does, in words; a count of zero is left out. */}
            <p className="text-sm">
              {[
                plan.counts.create ? t('trash.preview.countCreate', { count: plan.counts.create }) : null,
                plan.counts.update ? t('trash.preview.countUpdate', { count: plan.counts.update }) : null,
                plan.counts.remove ? t('trash.preview.countRemove', { count: plan.counts.remove }) : null,
                plan.counts.unchanged
                  ? t('trash.preview.countUnchanged', { count: plan.counts.unchanged })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {preview.data!.neverSynced ? (
              <p className="text-sm text-muted">{t('trash.preview.firstSync')}</p>
            ) : null}
            {plan.warnings.length ? (
              // The one warning callout of the app: a filled amber box.
              <ul className="flex flex-col gap-1 rounded-lg bg-warning-bg px-3 py-2 text-sm text-warning">
                {plan.warnings.map((w, i) => (
                  <li key={i}>{warningText(t, w)}</li>
                ))}
              </ul>
            ) : null}
            {preview.data!.brakes.length ? (
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">
                {t('trash.preview.brakes', {
                  reasons: preview
                    .data!.brakes.map((b) => t(`issues.trashSyncPaused.reason.${b}`))
                    .join(', '),
                })}
              </p>
            ) : null}
            {inSync ? (
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm" role="status">
                {t('trash.preview.inSync', { instance: instance.name })}
              </p>
            ) : null}
            {KINDS.map((kind) => {
              const list = plan.objects.filter(
                (o) => o.kind === kind && (showUnchanged || o.action !== 'unchanged'),
              );
              if (!list.length) return null;
              return (
                <section key={kind} className="flex flex-col gap-2">
                  <h3 className="text-sm font-medium text-muted">{t(`trash.kindPlural.${kind}`)}</h3>
                  <ul className="flex flex-col gap-1.5" data-kind={kind}>
                    {list.map((o) => (
                      <ObjectRow key={o.key} o={o} />
                    ))}
                  </ul>
                </section>
              );
            })}
            {plan.counts.unchanged ? (
              <Button
                variant="ghost"
                className="-ml-3.5 self-start"
                aria-expanded={showUnchanged}
                onClick={() => setShowUnchanged((x) => !x)}
              >
                {showUnchanged
                  ? t('trash.preview.hideUnchanged')
                  : t('trash.preview.showUnchanged', { count: plan.counts.unchanged })}
              </Button>
            ) : null}
            {plan.counts.remove ? (
              <Toggle
                wide
                label={t('trash.preview.removals')}
                help={t('trash.preview.removalsHelp')}
                checked={removals}
                onChange={setRemovals}
              />
            ) : null}
            {/* What failed and why; the Sync button below is the one way to try again. */}
            {sync.isError ? (
              <InlineError
                {...loadError(t, 'trash.err.sync', sync.error)}
                message={t('trash.err.sync', { instance: instance.name })}
              />
            ) : null}
            {inSync ? (
              <DialogFooter className="sm:justify-end">
                <Button ref={primary} variant="primary" onClick={() => onOpenChange(false)}>
                  {t('ui.common.close')}
                </Button>
              </DialogFooter>
            ) : (
              <>
                <p className="text-xs text-muted">{t('trash.preview.backupNote')}</p>
                {/* The shared footer: stays in view, and stacks the buttons on a phone like every confirm. */}
                <DialogFooter className="sm:justify-end">
                  <Button ref={primary} variant="ghost" onClick={() => onOpenChange(false)}>
                    {t('ui.common.cancel')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={pending === 0}
                    busy={sync.isPending}
                    onClick={() => sync.mutate()}
                  >
                    {t('trash.preview.apply', { count: pending })}
                  </Button>
                </DialogFooter>
              </>
            )}
          </>
        ) : null}
        {result ? (
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => onOpenChange(false)}>
              {t('ui.common.close')}
            </Button>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
