// TRaSH Guides: templates built from the guide, pushed to Sonarr and Radarr
// with a preview and a backup, and a guard per instance that watches for
// changes in the guide and in the instance.
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionMenu } from '../components/ActionMenu';
import { inAppOrder } from '../components/appOrder';
import { PageHeader } from '../components/dash';
import { LeaveGuard } from '../components/settings/LeaveGuard';
import { SaveBar, showInvalid, useSettle } from '../components/SaveBar';
import { useToast } from '../components/Toast';
import { ConfirmDialog } from '../components/Dialog';
import { PreviewDialog } from '../components/trash/PreviewDialog';
import { TemplateEditor, editorKey, type EditorInput } from '../components/trash/TemplateEditor';
import {
  Badge,
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  MenuSelect,
  RadioCards,
  NumberField,
  SectionTitle,
  Skeleton,
  StableLabel,
  StatusDot,
  Tabs,
  TextField,
  tabId,
  type Tone,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';
import {
  STATUS_TONE,
  emptyConfig,
  shortVersion,
  type GuardMode,
  type HistoryEntry,
  type TrashInstance,
  type TrashOverview,
  type TrashProduct,
  type TrashSettings,
  type TrashTemplate,
} from '../lib/trash';

export type TrashTab = 'instances' | 'templates' | 'history' | 'test' | 'settings';
const enc = encodeURIComponent;
const GUARD_MODES: GuardMode[] = ['off', 'notify', 'auto', 'strict'];

function useTrash() {
  return useQuery({
    queryKey: ['trash'],
    queryFn: () => api<TrashOverview>('/api/trash'),
    refetchInterval: 60_000,
  });
}

/**
 * Where an instance stands, as one badge, or none without a template (the
 * select says so). Anything that waits for the person is amber, like the
 * status line above the cards.
 */
function instanceBadge(i: TrashInstance): { tone: Tone; key: string; count?: number } | null {
  const s = i.state;
  if (!i.templateId) return null;
  if (s.error === 'unsupported') return { tone: 'neutral', key: 'unsupported' };
  if (s.error) return { tone: 'critical', key: 'unreachable' };
  if (s.pause) return { tone: 'warning', key: 'paused' };
  if (s.lastSync && s.lastSync.status !== 'ok') return { tone: 'warning', key: 'failed' };
  if (i.neverSynced) return { tone: 'warning', key: 'neverSynced' };
  const guide = s.counts?.guide ?? 0;
  const local = s.counts?.local ?? 0;
  if (i.guardMode === 'off') return { tone: 'neutral', key: 'guardOff' };
  // Where a difference comes from is part of the badge, so the card says it once.
  if (guide && local) return { tone: 'warning', key: 'drift', count: guide + local };
  if (local) return { tone: 'warning', key: 'driftLocal', count: local };
  if (guide) return { tone: 'warning', key: 'driftGuide', count: guide };
  if (!s.checkedAt) return { tone: 'neutral', key: 'unchecked' };
  // Matching the template is the normal state: said in plain words, not in green.
  return { tone: 'neutral', key: 'inSync' };
}

/** Whether an instance waits for the person: a difference, a first sync, a pause or an error. */
function needsLook(i: TrashInstance): boolean {
  const b = instanceBadge(i);
  return b?.tone === 'warning' || b?.tone === 'critical';
}

/** Why an instance needs a look, as a sentence of its own. */
function whyText(t: TFunction, i: TrashInstance): string {
  const b = instanceBadge(i);
  const name = i.name;
  switch (b?.key) {
    case 'unreachable':
      return t('trash.hero.why.unreachable', { name });
    case 'paused':
      return t('trash.hero.why.paused', { name });
    case 'failed':
      return t('trash.hero.why.failed', { name });
    case 'neverSynced':
      return t('trash.hero.why.neverSynced', { name });
    default:
      return t('trash.hero.why.drift', { name, count: b?.count ?? 0 });
  }
}

/** One sentence on where the instances stand, the guide's date, and a check for a new one. */
function GuideHeader({ data }: { data: TrashOverview }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const refresh = useMutation({
    mutationFn: () => api<{ changed: boolean }>('/api/trash/guide/refresh', { method: 'POST' }),
    onMutate: () => toast(null),
    // Says what the check found, including files of the guide that could not be read.
    onSuccess: (res) =>
      toast({
        text: res.changed
          ? t('trash.guide.updated')
          : data.guide.skipped.length
            ? t('trash.guide.upToDateSkipped', { count: data.guide.skipped.length })
            : t('trash.guide.upToDate'),
      }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['trash'] }),
  });
  const g = data.guide;
  const withTemplate = data.instances.filter((i) => i.templateId).length;
  const flagged = data.instances.filter(needsLook);
  const list = new Intl.ListFormat(i18n.language);
  const names = list.format(flagged.map((i) => i.name));
  const loose = data.instances.filter((i) => !i.templateId).map((i) => i.name);
  // Where the guides come from, said once and truthfully: a folder on the server or GitHub.
  const source =
    g.source === 'directory'
      ? t('trash.guide.fromFolder', { hours: data.settings.refreshHours })
      : t('trash.guide.fromGithub', {
          repo: data.settings.repo,
          branch: data.settings.branch,
          hours: data.settings.refreshHours,
        });
  const meta = [
    source,
    g.date ? t('trash.guide.published', { when: formatRelative(g.date, i18n.language) }) : null,
    t('trash.guide.checked', {
      when: g.checkedAt ? formatRelative(g.checkedAt, i18n.language) : t('ui.common.never'),
    }),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          {/* The dot sits on the first line, however many lines the sentence takes. */}
          <p className="flex items-start gap-2 text-base font-medium text-balance">
            <span className="flex h-[1lh] items-center">
              <StatusDot tone={withTemplate > 0 && flagged.length ? 'warning' : 'neutral'} label="" />
            </span>
            {/* Says why, not only who: each instance that waits gets its reason. */}
            <span>
              {withTemplate === 0
                ? t('trash.hero.none')
                : flagged.length > 3
                  ? t('trash.hero.attentionNames', { count: flagged.length, names })
                  : flagged.length
                    ? flagged.map((i) => whyText(t, i)).join(' ')
                    : t('trash.hero.allGood')}
              {withTemplate > 0 && loose.length
                ? ` ${t('trash.hero.noTemplate', { count: loose.length, names: list.format(loose) })}`
                : null}
            </span>
          </p>
          <p className="text-xs text-muted" title={g.version ? shortVersion(g.version) : undefined}>
            {g.version ? meta : t('trash.guide.none')}
            {' · '}
            <a
              className="text-accent underline-offset-4 hover:underline"
              href="https://trash-guides.info/"
              target="_blank"
              rel="noreferrer noopener"
            >
              {t('trash.guide.site')}
            </a>
          </p>
          {g.skipped.length ? (
            // Which files, so the reader can tell whether it matters.
            <div className="text-xs text-muted">
              <p>{t('trash.guide.skipped', { count: g.skipped.length })}</p>
              <ul className="mt-0.5 flex flex-col">
                {g.skipped.slice(0, 3).map((x) => (
                  <li key={x.path} className="truncate font-mono" title={x.reason}>
                    {x.path}
                  </li>
                ))}
                {g.skipped.length > 3 ? (
                  <li>{t('trash.guide.skippedMore', { count: g.skipped.length - 3 })}</li>
                ) : null}
              </ul>
            </div>
          ) : null}
          {g.error ? <p className="text-xs text-warning">{t('trash.errors.guideFetchFailed')}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Button busy={refresh.isPending} onClick={() => refresh.mutate()}>
            <StableLabel
              shown={refresh.isPending ? t('trash.guide.refreshing') : t('trash.guide.refresh')}
              labels={[t('trash.guide.refreshing'), t('trash.guide.refresh')]}
            />
          </Button>
        </div>
      </div>
      {refresh.isError ? (
        <InlineError {...loadError(t, 'trash.err.refresh', refresh.error)} onRetry={() => refresh.mutate()} />
      ) : null}
    </Card>
  );
}

function InstanceCard({
  instance,
  focused,
  templates,
  onEditTemplate,
}: {
  instance: TrashInstance;
  focused?: boolean;
  templates: TrashTemplate[];
  onEditTemplate: (input: EditorInput) => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [preview, setPreview] = useState(false);
  const [arming, setArming] = useState<GuardMode | null>(null);
  const select = useRef<HTMLButtonElement>(null);
  // The mode cards; after a confirm, an Undo or a failure the focus goes back to the checked one.
  const modeBox = useRef<HTMLDivElement>(null);
  const checkedMode = () => modeBox.current?.querySelector<HTMLInputElement>('input:checked');
  // The card moves at once to the pick being saved, until the saved mode arrives or the save fails.
  const [picked, setPicked] = useState<GuardMode | null>(null);
  if (picked && picked === instance.guardMode) setPicked(null);
  const shownMode = picked ?? instance.guardMode;
  const invalidate = () => void client.invalidateQueries({ queryKey: ['trash'] });
  const base = `/api/trash/instances/${enc(instance.id)}`;
  const toast = useToast();
  const assign = useMutation({
    mutationFn: (v: { templateId: string | null; undo?: boolean }) =>
      api(`${base}/template`, { method: 'PUT', body: { templateId: v.templateId } }),
    onMutate: () => toast(null),
    onSuccess: (_res, v) => {
      invalidate();
      const name = templates.find((x) => x.id === v.templateId)?.name;
      const text = name
        ? t('trash.instances.assignedToast', { instance: instance.name, template: name })
        : t('trash.instances.unassignedToast', { instance: instance.name });
      // A changed template can be put back at once; putting it back is not offered again.
      const before = instance.templateId;
      toast(
        v.undo
          ? { text }
          : {
              text,
              undo: () => assign.mutate({ templateId: before, undo: true }),
              focusAfter: () => select.current,
            },
      );
    },
  });
  const guard = useMutation({
    mutationFn: (v: { mode: GuardMode; confirm?: boolean; undo?: boolean }) =>
      api(`${base}/guard`, { method: 'PUT', body: { mode: v.mode, confirm: v.confirm } }),
    onMutate: (v) => {
      toast(null);
      setPicked(v.mode);
      return { before: instance.guardMode };
    },
    onError: () => setPicked(null),
    onSuccess: (_res, v, ctx) => {
      setArming(null);
      invalidate();
      const text = t('trash.instances.guardToast', {
        instance: instance.name,
        mode: t(`trash.guard.${v.mode}`),
      });
      // A mode can be put back at once, like a template; the mode it had was already confirmed.
      toast(
        v.undo || !ctx || ctx.before === v.mode
          ? { text }
          : {
              text,
              undo: () => guard.mutate({ mode: ctx.before, confirm: true, undo: true }),
              focusAfter: checkedMode,
            },
      );
    },
  });
  const check = useMutation({
    mutationFn: () => api(`${base}/check`, { method: 'POST' }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['trash'] });
      // Says what the check found.
      const now = client.getQueryData<TrashOverview>(['trash'])?.instances.find((x) => x.id === instance.id);
      const drift = (now?.state.counts?.guide ?? 0) + (now?.state.counts?.local ?? 0);
      toast({
        text: drift
          ? t('trash.instances.checkedDrift', { count: drift, instance: instance.name })
          : t('trash.instances.checkedClean', { instance: instance.name }),
      });
    },
  });
  const resume = useMutation({
    mutationFn: () => api(`${base}/resume`, { method: 'POST' }),
    onMutate: () => toast(null),
    onSuccess: () => {
      invalidate();
      toast({ text: t('trash.instances.resumedToast', { instance: instance.name }) });
    },
  });
  const suggest = useMutation({
    mutationFn: () =>
      api<{ product: TrashProduct; config: EditorInput['config'] }>(`${base}/suggest`, { method: 'POST' }),
    onSuccess: (res) =>
      onEditTemplate({
        name: t('trash.instances.suggestedName', { name: instance.name }),
        product: res.product,
        config: res.config,
        from: instance.id,
      }),
  });
  const own = templates.filter((x) => x.product === instance.product);
  const badge = instanceBadge(instance);
  const stateText = badge
    ? t(`trash.badge.${badge.key}`, { count: badge.count ?? 0, instance: instance.name })
    : '';
  const s = instance.state;
  // One error box per card: the action tried last speaks; it clears once that action works.
  const failure = [
    assign.isError
      ? {
          key: 'assign',
          at: assign.submittedAt,
          ...loadError(t, 'trash.err.assign', assign.error),
          retry: () => assign.variables && assign.mutate(assign.variables),
        }
      : null,
    guard.isError && !arming
      ? {
          key: 'guard',
          at: guard.submittedAt,
          ...loadError(t, 'trash.err.guard', guard.error),
          retry: () => guard.variables && guard.mutate(guard.variables),
        }
      : null,
    check.isError
      ? {
          key: 'check',
          at: check.submittedAt,
          ...loadError(t, 'trash.err.check', check.error),
          retry: () => check.mutate(),
        }
      : null,
    suggest.isError
      ? {
          key: 'suggest',
          at: suggest.submittedAt,
          ...loadError(t, 'trash.err.suggest', suggest.error),
          retry: () => suggest.mutate(),
        }
      : null,
    resume.isError
      ? {
          key: 'resume',
          at: resume.submittedAt,
          ...loadError(t, 'trash.err.resume', resume.error),
          retry: () => resume.mutate(),
        }
      : null,
  ]
    .filter((x) => x !== null)
    .sort((x, y) => y.at - x.at)[0];

  return (
    <Card as="li" className={`flex min-w-0 flex-col gap-4 ${focused ? 'ring-2 ring-accent' : ''}`}>
      {/* One header layout on every card: name and facts on the left, state and menu on the right. */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold">{instance.name}</h3>
          {/* The state on the meta line: a quiet state in words, one that waits as a badge. */}
          <p className="text-xs text-muted">
            {[
              instance.version ? `v${instance.version.replace(/^v/i, '')}` : null,
              instance.lastSyncAt
                ? t('trash.instances.lastSync', { when: formatRelative(instance.lastSyncAt, i18n.language) })
                : null,
              badge && badge.tone === 'neutral' ? stateText : null,
              !instance.templateId ? t('trash.badge.notManaged') : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {/* Rarely needed once a template is set: in the menu, not beside Sync. */}
        {instance.templateId ? (
          <ActionMenu
            label={t('trash.instances.more', { name: instance.name })}
            actions={[
              {
                label: t('trash.instances.check'),
                disabled: check.isPending,
                onSelect: () => check.mutate(),
              },
              {
                label: t('trash.instances.suggest', { name: instance.name }),
                disabled: suggest.isPending,
                onSelect: () => suggest.mutate(),
              },
            ]}
          />
        ) : null}
      </div>
      {badge && badge.tone !== 'neutral' ? (
        <p>
          <Badge tone={badge.tone}>{stateText}</Badge>
        </p>
      ) : null}
      {s.pause ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-warning-bg px-3 py-2 text-sm text-warning">
          <span className="flex-1">
            {t('trash.instances.paused', {
              reasons: s.pause.reasons.map((r) => t(`issues.trashSyncPaused.reason.${r}`)).join(', '),
            })}
          </span>
          <Button variant="ghost" busy={resume.isPending} onClick={() => resume.mutate()}>
            {t('trash.instances.resume')}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col gap-4">
        {/* Changes only when a template is chosen from the list, never on a stray arrow key. */}
        <MenuSelect
          ref={select}
          startOnChecked
          label={t('trash.instances.template')}
          value={instance.templateId ?? ''}
          onChange={(v) => (v || null) !== instance.templateId && assign.mutate({ templateId: v || null })}
          options={[
            { value: '', label: t('trash.instances.noTemplate') },
            ...own.map((x) => ({ value: x.id, label: x.name })),
          ]}
        />
        {/* The same control as Stuck downloads and Priorities: one card per mode. What each
            mode does is said once, over the connections, not again on every card. */}
        {instance.templateId ? (
          <div ref={modeBox} className="contents">
            <RadioCards
              manual
              label={t('trash.instances.guard')}
              value={shownMode}
              options={GUARD_MODES.map((m) => ({ id: m, title: t(`trash.guard.${m}`), body: '' }))}
              onChange={(mode) => {
                if (mode === shownMode) return false;
                // Changing on its own asks first; the control moves once confirmed.
                if (mode === 'auto' || mode === 'strict') {
                  setArming(mode);
                  return false;
                }
                setPicked(mode);
                guard.mutate({ mode });
              }}
            />
          </div>
        ) : null}
      </div>
      {failure ? (
        <InlineError
          key={failure.key}
          message={failure.message}
          next={failure.next}
          onRetry={failure.retry}
        />
      ) : null}
      <div className="mt-auto flex flex-wrap gap-2">
        {/* One action per card, the same emphasis on every card; comparing again is in the menu. */}
        {instance.templateId ? (
          <Button onClick={() => setPreview(true)}>{t('trash.instances.preview')}</Button>
        ) : null}
        {!instance.templateId ? (
          <Button busy={suggest.isPending} onClick={() => suggest.mutate()}>
            {t('trash.instances.suggest', { name: instance.name })}
          </Button>
        ) : null}
      </div>
      {preview ? <PreviewDialog instance={instance} open={preview} onOpenChange={setPreview} /> : null}
      <ConfirmDialog
        open={arming !== null}
        onOpenChange={(o) => {
          if (o) return;
          setArming(null);
          guard.reset();
        }}
        title={t('trash.arm.title', {
          instance: instance.name,
          mode: arming ? t(`trash.guard.${arming}`) : '',
        })}
        body={arming ? t(`trash.arm.body.${arming}`) : ''}
        confirmLabel={t('trash.arm.confirm')}
        startOnCancel
        busy={guard.isPending}
        returnFocusTo={checkedMode}
        error={arming && guard.isError ? loadError(t, 'trash.err.guard', guard.error) : null}
        onConfirm={() => arming && guard.mutate({ mode: arming, confirm: true })}
      />
    </Card>
  );
}

function InstancesTab({
  data,
  focus,
  onEditTemplate,
}: {
  data: TrashOverview;
  focus?: string;
  onEditTemplate: (i: EditorInput) => void;
}) {
  const { t, i18n } = useTranslation();
  if (!data.instances.length) {
    return (
      <Card>
        <EmptyState title={t('trash.instances.none')} body={t('trash.instances.noneBody')} />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {data.templates.length === 0 ? (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">{t('trash.instances.firstTemplate')}</p>
          <Button
            variant="primary"
            onClick={() =>
              onEditTemplate({ name: '', product: data.instances[0]!.product, config: emptyConfig() })
            }
          >
            {t('trash.templates.new')}
          </Button>
        </Card>
      ) : null}
      {/* What each mode does, once for every card below. */}
      {data.instances.some((i) => i.templateId) ? (
        <dl className="grid gap-x-6 gap-y-1 text-xs text-muted sm:grid-cols-2">
          {GUARD_MODES.map((m) => (
            <div key={m} className="flex gap-1.5">
              <dt className="font-medium text-text">{t(`trash.guard.${m}`)}:</dt>
              <dd>{t(`trash.guardShort.${m}`)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {/* One list in the app order: every card names its connection, a heading per app would repeat it. */}
      {/* Cards in a row share one height; the action sits at the bottom of each. */}
      <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {inAppOrder(data.instances, (i) => i.product).map((i) => (
          <InstanceCard
            key={i.id}
            instance={i}
            focused={i.id === focus}
            templates={data.templates}
            onEditTemplate={onEditTemplate}
          />
        ))}
      </ul>
      {/* Shown once the guide has changed since Wardarr first read it. */}
      {data.changelog.length === 0 ? null : (
        <section>
          <SectionTitle>{t('trash.changelog.title')}</SectionTitle>
          {
            <div className="flex flex-col gap-2">
              {data.changelog.map((entry) => (
                <Disclosure
                  key={entry.at}
                  title={t('trash.changelog.entry', {
                    when: formatRelative(entry.at, i18n.language),
                    from: shortVersion(entry.from),
                    to: shortVersion(entry.to),
                  })}
                >
                  {(
                    Object.entries(entry.changes) as Array<
                      [TrashProduct, NonNullable<(typeof entry.changes)['radarr']>]
                    >
                  ).map(([product, changes]) => (
                    <div key={product} className="flex flex-col gap-1">
                      <h4 className="text-sm font-medium">{t(`trash.product.${product}`)}</h4>
                      <ul className="flex flex-col gap-0.5 text-sm">
                        {changes.map((c) => (
                          <li key={`${c.kind}:${c.id}`} className="flex flex-wrap items-center gap-2">
                            <Badge tone={c.change === 'removed' ? 'critical' : 'neutral'}>
                              {t(`trash.changelog.${c.change}`)}
                            </Badge>
                            <span>{c.name}</span>
                            <span className="text-xs text-muted">
                              {t(`trash.kind.${c.kind}`)}
                              {c.parts?.length ? ` · ${c.parts.join(', ')}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </Disclosure>
              ))}
            </div>
          }
        </section>
      )}
    </div>
  );
}

function TemplatesTab({ data, onEdit }: { data: TrashOverview; onEdit: (i: EditorInput) => void }) {
  const { t, i18n } = useTranslation();
  const users = (id: string) => data.instances.filter((i) => i.templateId === id).map((i) => i.name);
  const create = () =>
    onEdit({ name: '', product: data.instances[0]?.product ?? 'radarr', config: emptyConfig() });
  if (data.templates.length === 0)
    return (
      <Card>
        <EmptyState
          title={t('trash.templates.none')}
          body={t('trash.templates.noneBody')}
          action={
            <Button variant="primary" onClick={create}>
              {t('trash.templates.new')}
            </Button>
          }
        />
      </Card>
    );
  return (
    // The view's one action sits in the view, so the row of views never moves.
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button variant="primary" onClick={create}>
          {t('trash.templates.new')}
        </Button>
      </div>
      {/* One row per template, like the other lists of settings. */}
      <Card className="flex flex-col">
        <ul className="flex flex-col divide-y divide-border">
          {data.templates.map((tpl) => (
            <li
              key={tpl.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h3 className="truncate font-medium">{tpl.name}</h3>
                <p className="text-xs text-muted">
                  {[
                    t(`trash.product.${tpl.product}`),
                    t('trash.templates.summary', { count: tpl.config.profiles.length }),
                    Object.keys(tpl.config.naming).length ? t('trash.templates.withNaming') : null,
                    users(tpl.id).length
                      ? t('trash.templates.usedBy', {
                          names: new Intl.ListFormat(i18n.language).format(users(tpl.id)),
                        })
                      : t('trash.templates.unused'),
                    t('trash.templates.updated', { when: formatRelative(tpl.updatedAt, i18n.language) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Button
                className="shrink-0"
                aria-label={t('trash.templates.editName', { name: tpl.name })}
                onClick={() =>
                  onEdit({ id: tpl.id, name: tpl.name, product: tpl.product, config: tpl.config })
                }
              >
                {t('ui.common.edit')}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function HistoryTab({ data }: { data: TrashOverview }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const list = useRef<HTMLUListElement>(null);
  const [rollback, setRollback] = useState<HistoryEntry | null>(null);
  const history = useQuery({
    queryKey: ['trash', 'history'],
    queryFn: () => api<{ entries: HistoryEntry[] }>('/api/trash/history?limit=100'),
  });
  const historyFailed = useLoadError(history);
  const undo = useMutation({
    mutationFn: (id: string) =>
      api(`/api/trash/history/${enc(id)}/rollback`, { method: 'POST', body: { confirm: true } }),
    onMutate: () => toast(null),
    onSuccess: async (_res, id) => {
      const entry = history.data?.entries.find((e) => e.id === id);
      setRollback(null);
      toast({ text: t('trash.history.rolledBackToast', { instance: entry?.instanceName ?? '' }) });
      await client.invalidateQueries({ queryKey: ['trash'] });
      // Its Roll back button is gone: the focus goes to the newest entry, the rollback itself.
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (a && a !== document.body && a.isConnected) return;
        const first = list.current?.querySelector<HTMLElement>('li');
        if (!first) return;
        first.setAttribute('tabindex', '-1');
        first.focus();
      });
    },
  });
  void data;
  if (historyFailed.error)
    return (
      <InlineError
        {...loadError(t, 'trash.err.history', historyFailed.error)}
        onRetry={() => void history.refetch()}
        busy={historyFailed.retrying}
      />
    );
  if (!history.data) return <Skeleton className="h-40 rounded-[var(--radius-card)]" />;
  const entries = history.data.entries;
  if (!entries.length) {
    return (
      <Card>
        <EmptyState title={t('trash.history.none')} body={t('trash.history.noneBody')} />
      </Card>
    );
  }
  return (
    // A list, not a table, so a phone shows every part of an entry.
    <Card className="flex flex-col gap-1">
      <ul ref={list} className="flex flex-col divide-y divide-border">
        {entries.map((e) => {
          const c = e.summary.counts;
          return (
            <li key={e.id} className="flex items-start gap-3 py-3 outline-none first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2 text-sm">
                  {/* Only what did not go to plan gets a badge. */}
                  {e.status === 'ok' ? null : (
                    <Badge tone={STATUS_TONE[e.status]}>{t(`trash.status.${e.status}`)}</Badge>
                  )}
                  <span className="font-medium">
                    {e.kind === 'rollback'
                      ? t('trash.history.rollback', { count: e.summary.restored ?? 0 })
                      : t('trash.history.sync', {
                          create: c?.create ?? 0,
                          update: c?.update ?? 0,
                          remove: c?.remove ?? 0,
                        })}
                  </span>
                </span>
                <span className="text-xs text-muted">
                  {[
                    e.instanceName ?? '—',
                    e.templateName,
                    e.actor === 'guard' ? t('trash.history.guard') : t('trash.history.admin'),
                    formatRelative(e.at, i18n.language),
                    e.rolledBackAt ? t('trash.history.rolledBack') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {e.error ? <span className="text-xs text-critical">{e.error}</span> : null}
              </div>
              {e.kind === 'sync' && e.hasBackup && !e.rolledBackAt ? (
                <Button className="shrink-0" onClick={() => setRollback(e)}>
                  {t('trash.history.undo')}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={rollback !== null}
        onOpenChange={(o) => {
          if (o) return;
          setRollback(null);
          undo.reset();
        }}
        title={t('trash.history.undoTitle', { instance: rollback?.instanceName ?? '' })}
        body={t('trash.history.undoBody')}
        confirmLabel={t('trash.history.undo')}
        busy={undo.isPending}
        danger
        error={undo.isError ? loadError(t, 'trash.err.undo', undo.error) : null}
        onConfirm={() => rollback && undo.mutate(rollback.id)}
      />
    </Card>
  );
}

interface ReleaseResult {
  parsed: {
    title: string;
    quality: string | null;
    languages: string[];
    releaseGroup: string | null;
    customFormats: Array<{ id: number; name: string }>;
  };
  profiles: Array<{
    id: number;
    name: string;
    managed: boolean;
    total: number;
    accepted: boolean;
    meetsCutoff: boolean;
    formats: Array<{ id: number; name: string; score: number }>;
  }>;
}

function ReleaseTestTab({ data }: { data: TrashOverview }) {
  const { t } = useTranslation();
  const [instance, setInstance] = useState(data.instances[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [tried, setTried] = useState(false);
  const short = title.trim().length < 3;
  const test = useMutation({
    mutationFn: () =>
      api<ReleaseResult>(`/api/trash/instances/${enc(instance)}/release-test`, {
        method: 'POST',
        body: { title },
      }),
  });
  // An answer without a parse is shown as a failed test, never as a broken page.
  const r = test.data?.parsed ? test.data : undefined;
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <p className="text-sm text-muted">{t('trash.test.intro')}</p>
        <div className="grid items-start gap-4 sm:grid-cols-[14rem_1fr]">
          <MenuSelect
            label={t('trash.test.instance')}
            value={instance}
            onChange={setInstance}
            options={data.instances.map((i) => ({ value: i.id, label: i.name }))}
          />
          <form
            className="flex items-start gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              // Too short: the field says so, instead of nothing happening.
              setTried(true);
              if (instance && !short) test.mutate();
            }}
          >
            <TextField
              className="flex-1"
              label={t('trash.test.release')}
              placeholder="Film.2021.1080p.BluRay.x264-GROUP"
              help={t('trash.test.releaseHelp')}
              error={tried && short ? t('trash.test.tooShort') : undefined}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              className="mt-[1.625rem] min-h-10"
              busy={test.isPending}
              disabled={!instance}
            >
              {t('trash.test.run')}
            </Button>
          </form>
        </div>
        {test.isError ? <InlineError {...loadError(t, 'trash.err.test', test.error)} /> : null}
        {test.isSuccess && !r ? (
          <InlineError message={t('trash.err.test')} next={t('trash.err.testEmpty')} />
        ) : null}
      </Card>
      {/* The answer is announced: it appears below the form, away from the focus. */}
      {r ? (
        <div role="status" className="flex flex-col gap-4">
          <Card className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <span>
              <span className="text-muted">{t('trash.test.quality')}: </span>
              {r.parsed.quality ?? '—'}
            </span>
            <span>
              <span className="text-muted">{t('trash.test.group')}: </span>
              {r.parsed.releaseGroup ?? '—'}
            </span>
            <span>
              <span className="text-muted">{t('trash.test.languages')}: </span>
              {(r.parsed.languages ?? []).join(', ') || '—'}
            </span>
            <span className="w-full">
              <span className="text-muted">{t('trash.test.formats')}: </span>
              {(r.parsed.customFormats ?? []).map((f) => f.name).join(', ') || t('trash.test.noFormats')}
            </span>
          </Card>
          <ul className="flex flex-col gap-4">
            {r.profiles.map((p) => (
              <Card as="li" key={p.id} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-semibold">
                    {p.name}
                    {p.managed ? (
                      <span className="ml-2 align-middle">
                        <Badge tone="neutral">{t('trash.test.managed')}</Badge>
                      </span>
                    ) : null}
                  </h3>
                  <span className="text-lg font-semibold tabular-nums">{p.total}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {/* Accepted is the normal answer: neutral; only a rejection is red. */}
                  <Badge tone={p.accepted ? 'neutral' : 'critical'}>
                    {p.accepted ? t('trash.test.accepted') : t('trash.test.rejected')}
                  </Badge>
                  {p.meetsCutoff ? <Badge tone="neutral">{t('trash.test.cutoff')}</Badge> : null}
                </div>
                <ul className="text-sm">
                  {p.formats.map((f) => (
                    <li key={f.id} className="flex justify-between gap-3 border-t border-border py-1">
                      <span>{f.name}</span>
                      <span
                        className={`tabular-nums ${f.score < 0 ? 'text-critical' : f.score > 0 ? 'text-text' : 'text-muted'}`}
                      >
                        {f.score}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function SettingsTab({ data }: { data: TrashOverview }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  // Unsaved changes are never kept silently: leaving the view asks first (see LeaveGuard).
  const [s, setS] = useState<TrashSettings>(data.settings);
  const scope = useRef<HTMLFormElement>(null);
  const settle = useSettle(scope);
  const dirty = JSON.stringify(s) !== JSON.stringify(data.settings);
  const bad = (v: number, max: number) => !Number.isFinite(v) || v < 1 || v > max;
  const invalid =
    bad(s.refreshHours, 720) ||
    bad(s.guardHours, 168) ||
    bad(s.maxAutoChanges, 1000) ||
    bad(s.backupsPerInstance, 100);
  const save = useMutation({
    mutationFn: () => api<{ settings: TrashSettings }>('/api/trash/settings', { method: 'PUT', body: s }),
    onMutate: () => toast(null),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['trash'] });
      toast({ text: t('trash.settings.savedToast') });
      settle();
    },
  });
  const local = data.guide.source === 'directory';
  const set = <K extends keyof TrashSettings>(k: K, v: TrashSettings[K]) => setS((x) => ({ ...x, [k]: v }));
  return (
    <form
      ref={scope}
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) showInvalid(scope.current);
        else if (dirty) save.mutate();
      }}
    >
      <Card className="flex flex-col gap-5">
        {/* Where the guides come from is said once, in the status above; here only what can be set. */}
        {local ? null : (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('trash.settings.repo')}
              help={t('trash.settings.repoHelp')}
              value={s.repo}
              onChange={(e) => set('repo', e.target.value)}
            />
            <TextField
              label={t('trash.settings.branch')}
              value={s.branch}
              onChange={(e) => set('branch', e.target.value)}
            />
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField
            label={t('trash.settings.refreshHours')}
            unit={t('trash.settings.hours')}
            min={1}
            max={720}
            invalid={bad(s.refreshHours, 720)}
            value={s.refreshHours}
            onChange={(v) => set('refreshHours', v)}
          />
          <NumberField
            label={t('trash.settings.guardHours')}
            unit={t('trash.settings.hours')}
            min={1}
            max={168}
            invalid={bad(s.guardHours, 168)}
            value={s.guardHours}
            onChange={(v) => set('guardHours', v)}
          />
          <NumberField
            label={t('trash.settings.maxAutoChanges')}
            help={t('trash.settings.maxAutoChangesHelp')}
            unit={t('trash.settings.objects')}
            min={1}
            max={1000}
            invalid={bad(s.maxAutoChanges, 1000)}
            value={s.maxAutoChanges}
            onChange={(v) => set('maxAutoChanges', v)}
          />
          <NumberField
            label={t('trash.settings.backups')}
            help={t('trash.settings.backupsHelp')}
            unit={t('trash.settings.backupsUnit')}
            min={1}
            max={100}
            invalid={bad(s.backupsPerInstance, 100)}
            value={s.backupsPerInstance}
            onChange={(v) => set('backupsPerInstance', v)}
          />
        </div>
        <p className="text-xs text-muted">
          {local ? t('trash.settings.licenseLocal') : t('trash.settings.license')}
        </p>
        {/* Enter in a field saves, like the bar's Save. */}
        <button type="submit" className="sr-only" aria-hidden tabIndex={-1} />
      </Card>
      <SaveBar
        open={dirty}
        label={t('trash.settings.unsaved')}
        blocked={invalid ? t('trash.settings.invalid') : undefined}
        busy={save.isPending}
        scope={scope}
        onSave={() => save.mutate()}
        onDiscard={() => {
          setS(data.settings);
          save.reset();
          settle();
        }}
        error={save.isError ? loadError(t, 'trash.err.save', save.error) : undefined}
      />
      <LeaveGuard
        when={dirty}
        scope={scope}
        stays={(next) => next.pathname === '/trash' && next.search.tab === 'settings'}
      />
    </form>
  );
}

export function TrashPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/trash' });
  const navigate = useNavigate({ from: '/trash' });
  const router = useRouter();
  const data = useTrash();
  const failed = useLoadError(data);
  const [draft, setEditing] = useState<EditorInput | null>(null);
  // Each opening is a fresh editor: a new template never shows what the last one held.
  const [opened, setOpened] = useState(0);
  // The editor is open while its history step is: the browser's Back closes it too.
  // After a reload only the address is left: it names the template, a new one
  // suggested from a connection (made again from it), or a new empty one.
  const own = draft && editorKey(draft) === search.editing ? draft : null;
  const named = search.editing ? data.data?.templates.find((x) => x.id === search.editing) : undefined;
  const fromId = !own && search.editing?.startsWith('new:') ? search.editing.slice(4) : null;
  const source = fromId ? data.data?.instances.find((i) => i.id === fromId) : undefined;
  const remade = useQuery({
    queryKey: ['trash', 'suggest', fromId],
    queryFn: () =>
      api<{ product: TrashProduct; config: EditorInput['config'] }>(
        `/api/trash/instances/${enc(fromId ?? '')}/suggest`,
        { method: 'POST' },
      ),
    enabled: !!source,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const editing: EditorInput | null = !search.editing
    ? null
    : own
      ? own
      : named
        ? { id: named.id, name: named.name, product: named.product, config: named.config }
        : source && remade.data
          ? {
              name: t('trash.instances.suggestedName', { name: source.name }),
              product: remade.data.product,
              config: remade.data.config,
              from: source.id,
            }
          : search.editing === 'new' && data.data
            ? { name: '', product: data.data.instances[0]?.product ?? 'radarr', config: emptyConfig() }
            : null;
  // An address that names nothing that can be opened (a deleted template, a
  // connection that is gone, a suggestion that failed): back to the list, with a note.
  const lost =
    !!search.editing &&
    !!data.data &&
    !editing &&
    !(source && remade.isPending) &&
    !(search.editing === 'new');
  const toast = useToast();
  useEffect(() => {
    if (!lost) return;
    toast({ text: t('trash.editor.lost'), tone: 'info' });
    void navigate({ search: { tab: search.tab }, replace: true });
    // Once, when the address turns out to name nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);
  const opener = useRef<HTMLElement | null>(null);
  // After Save the focus goes to the saved template's row (its Edit button), once the list shows it.
  const saved = useRef<string | null>(null);
  const tab: TrashTab = search.tab ?? 'instances';
  const setTab = (next: TrashTab) =>
    void navigate({ search: { tab: next === 'instances' ? undefined : next }, replace: true });
  const openEditor = (input: EditorInput) => {
    opener.current = document.activeElement as HTMLElement | null;
    setEditing(input);
    setOpened((n) => n + 1);
    void navigate({ search: { ...search, editing: editorKey(input) } });
  };
  // "Back to templates" goes to the Templates view: one step back when it was
  // opened from there, otherwise the editor's step becomes that view.
  const closeEditor = () => {
    if (!search.editing) return;
    if (draft && search.tab === 'templates') router.history.back();
    else void navigate({ search: { tab: 'templates' }, replace: true });
  };
  // Closed by Back, Save or Delete: the focus goes back to what opened it, or to the tabs.
  const wasOpen = useRef(false);
  const isOpen = editing !== null;
  useEffect(() => {
    if (isOpen) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    // The opener went away with its tab while the editor was open: the same button, drawn again, takes it.
    const label = saved.current ?? opener.current?.getAttribute('aria-label');
    saved.current = null;
    const find = () =>
      label ? document.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`) : null;
    const place = (tries: number) => {
      const el = opener.current?.isConnected ? opener.current : find();
      // A new template's row arrives with the next list: wait a few frames for it.
      if (!el && tries > 0) return requestAnimationFrame(() => place(tries - 1));
      (el ?? document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
    };
    requestAnimationFrame(() => place(30));
  }, [isOpen]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('trash.title')} intro={t('trash.subtitle')} />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'trash.err.load', failed.error)}
          onRetry={() => void data.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {data.isPending && !failed.error ? <Skeleton className="h-64 rounded-[var(--radius-card)]" /> : null}
      {data.data ? (
        editing ? (
          <TemplateEditor
            key={`${editorKey(editing)}:${opened}`}
            input={editing}
            onClose={closeEditor}
            onSaved={(tpl) => {
              opener.current = null;
              saved.current = t('trash.templates.editName', { name: tpl.name });
              void navigate({ search: { tab: 'templates' }, replace: true });
            }}
          />
        ) : source && remade.isPending ? (
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        ) : (
          <>
            <GuideHeader data={data.data} />
            <Tabs
              variant="pills"
              label={t('trash.views')}
              value={tab}
              onChange={setTab}
              panel="trash-view"
              options={[
                ['instances', t('trash.tabs.instances'), data.data.instances.length],
                ['templates', t('trash.tabs.templates'), data.data.templates.length],
                ['history', t('trash.tabs.history')],
                ['test', t('trash.tabs.test')],
                ['settings', t('trash.tabs.settings')],
              ]}
            />
            <div id="trash-view" role="tabpanel" aria-labelledby={tabId('trash-view', tab)}>
              {tab === 'instances' ? (
                <InstancesTab data={data.data} focus={search.instance} onEditTemplate={openEditor} />
              ) : null}
              {tab === 'templates' ? <TemplatesTab data={data.data} onEdit={openEditor} /> : null}
              {tab === 'history' ? <HistoryTab data={data.data} /> : null}
              {tab === 'test' ? <ReleaseTestTab data={data.data} /> : null}
              {tab === 'settings' ? <SettingsTab data={data.data} /> : null}
            </div>
          </>
        )
      ) : null}
    </div>
  );
}
