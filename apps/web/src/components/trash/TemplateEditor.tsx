// Template editor: TRaSH profiles with their custom format groups, own
// scores, quality sizes and naming. The summary on the right is resolved by
// the server against the current guide, so it shows exactly what a sync sets.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { loadError } from '../../lib/errors';
import { SaveBar, useSettle } from '../SaveBar';
import { LeaveGuard } from '../settings/LeaveGuard';
import { useToast } from '../Toast';
import {
  currentWarnings,
  emptyConfig,
  groupName,
  guideName,
  warningText,
  type Catalog,
  type CatalogProfile,
  type Explanation,
  type TemplateConfig,
  type TemplateProfile,
  type TrashProduct,
  type TrashTemplate,
} from '../../lib/trash';
import { ConfirmDialog } from '../Dialog';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Choice,
  Disclosure,
  InlineError,
  MenuSelect,
  Skeleton,
  TextField,
  Toggle,
} from '../ui';

export interface EditorInput {
  id?: string;
  name: string;
  product: TrashProduct;
  config: TemplateConfig;
  /** A new template suggested from this connection: the address names it, so a reload can make it again. */
  from?: string;
}

/** What the address says for an open editor: the template, a new one from a connection, or a new one. */
export const editorKey = (input: EditorInput) => input.id ?? (input.from ? `new:${input.from}` : 'new');

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function ProfileEditor({
  catalog,
  profile,
  value,
  explanation,
  onChange,
  onRemove,
}: {
  catalog: Catalog;
  profile: CatalogProfile | undefined;
  value: TemplateProfile;
  explanation: Explanation['profiles'][number] | undefined;
  onChange: (p: TemplateProfile) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [extra, setExtra] = useState('');
  const extraSelect = useRef<HTMLButtonElement>(null);
  const groups = catalog.groups.filter((g) => profile?.groups.includes(g.trashId));
  const toggleGroup = (id: string, on: boolean) =>
    onChange({ ...value, groups: on ? [...value.groups, id] : value.groups.filter((g) => g !== id) });
  const toggleFormat = (id: string, preselected: boolean, on: boolean) => {
    if (preselected) {
      const excludedFormats = on
        ? value.excludedFormats.filter((x) => x !== id)
        : [...value.excludedFormats, id];
      onChange({ ...value, excludedFormats });
    } else {
      const extraFormats = on ? [...value.extraFormats, id] : value.extraFormats.filter((x) => x !== id);
      onChange({ ...value, extraFormats });
    }
  };
  const setScore = (id: string, raw: string) => {
    const scoreOverrides = { ...value.scoreOverrides };
    if (raw.trim() === '' || !Number.isFinite(Number(raw))) delete scoreOverrides[id];
    else scoreOverrides[id] = Math.round(Number(raw));
    onChange({ ...value, scoreOverrides });
  };
  const used = new Set(explanation?.formats.map((f) => f.trashId) ?? []);
  const extraOptions = catalog.customFormats.filter((cf) => !used.has(cf.trashId));

  if (!profile) {
    return (
      <Card className="flex items-center justify-between gap-3">
        <p id={profileHeadingId(value.trashId)} tabIndex={-1} className="text-sm text-warning outline-none">
          {t('trash.editor.profileGone')}
        </p>
        <Button variant="danger" onClick={onRemove}>
          {t('trash.editor.removeProfile')}
        </Button>
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3
            id={profileHeadingId(value.trashId)}
            tabIndex={-1}
            className="rounded font-semibold outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {profile.name}
          </h3>
          <p className="text-xs text-muted">{t('trash.editor.category', { name: profile.category })}</p>
          <p className="mt-1 text-sm text-muted">{profile.description.replace(/<br\s*\/?>/gi, ' ')}</p>
          {profile.url ? (
            <a
              href={profile.url}
              target="_blank"
              rel="noreferrer noopener"
              className="text-xs text-accent hover:underline"
            >
              {t('trash.editor.readGuide')}
            </a>
          ) : null}
        </div>
        <Button variant="ghost" className="-mr-3.5" onClick={onRemove}>
          {t('trash.editor.removeProfile')}
        </Button>
      </div>
      <TextField
        label={t('trash.editor.profileName')}
        help={t('trash.editor.profileNameHelp')}
        placeholder={profile.name}
        value={value.name ?? ''}
        maxLength={100}
        onChange={(e) => onChange({ ...value, name: e.target.value || undefined })}
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('trash.editor.groups')}</legend>
        {groups.length === 0 ? <p className="text-sm text-muted">{t('trash.editor.noGroups')}</p> : null}
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {groups.map((g) => {
            const on = value.groups.includes(g.trashId);
            const name = groupName(g.name);
            return (
              <li key={g.trashId} className="flex flex-col gap-2 p-3">
                <Toggle
                  wide
                  label={name}
                  help={g.description.replace(/<[^>]+>/g, ' ')}
                  extra={g.recommended ? <Badge tone="neutral">{t('trash.editor.recommended')}</Badge> : null}
                  checked={on}
                  onChange={(next) => toggleGroup(g.trashId, next)}
                />
                {on ? (
                  <fieldset className="flex flex-wrap gap-x-4">
                    <legend className="sr-only">{t('trash.editor.formats', { group: name })}</legend>
                    {g.formats.map((f) => {
                      const checked =
                        f.required ||
                        (f.preselected
                          ? !value.excludedFormats.includes(f.trashId)
                          : value.extraFormats.includes(f.trashId));
                      return (
                        <Checkbox
                          key={f.trashId}
                          label={f.name}
                          note={f.required ? t('trash.editor.required') : undefined}
                          disabled={f.required}
                          checked={checked}
                          onChange={(next) => toggleFormat(f.trashId, f.preselected, next)}
                        />
                      );
                    })}
                  </fieldset>
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>
      <Disclosure title={t('trash.editor.scores', { count: explanation?.formats.length ?? 0 })}>
        <p className="text-xs text-muted">
          {t('trash.editor.scoresHelp', { set: explanation?.scoreSet ?? profile.scoreSet })}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="py-1 pr-3 font-medium">{t('trash.editor.format')}</th>
                <th className="py-1 pr-3 font-medium">{t('trash.editor.from')}</th>
                <th className="py-1 pr-3 text-right font-medium">{t('trash.editor.guideScore')}</th>
                <th className="py-1 font-medium">{t('trash.editor.ownScore')}</th>
              </tr>
            </thead>
            <tbody>
              {(explanation?.formats ?? []).map((f) => (
                <tr key={f.trashId} className="border-t border-border">
                  <td className="py-1.5 pr-3">{f.name}</td>
                  <td className="py-1.5 pr-3 text-xs text-muted">
                    {f.source === 'group' && f.group
                      ? groupName(f.group)
                      : t(`trash.editor.source.${f.source}`)}
                    {f.source === 'extra' ? (
                      <button
                        type="button"
                        className="ml-2 text-critical hover:underline"
                        onClick={() =>
                          onChange({
                            ...value,
                            extraFormats: value.extraFormats.filter((x) => x !== f.trashId),
                          })
                        }
                      >
                        {t('ui.common.delete')}
                      </button>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{f.guideScore}</td>
                  <td className="py-1.5">
                    <input
                      type="number"
                      inputMode="numeric"
                      aria-label={t('trash.editor.ownScoreFor', { name: f.name })}
                      className="min-h-8 w-24 appearance-none rounded-md border border-border bg-bg px-2 text-sm tabular-nums pointer-coarse:min-h-11 [&::-webkit-inner-spin-button]:appearance-none [-moz-appearance:textfield]"
                      placeholder={String(f.guideScore)}
                      value={value.scoreOverrides[f.trashId] ?? ''}
                      onChange={(e) => setScore(f.trashId, e.target.value)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <MenuSelect
            ref={extraSelect}
            className="min-w-60 flex-1"
            label={t('trash.editor.addFormat')}
            value={extra}
            placeholder={t('trash.editor.pickFormat')}
            onChange={setExtra}
            options={extraOptions.map((cf) => ({ value: cf.trashId, label: cf.name }))}
          />
          <Button
            className="min-h-10"
            disabled={!extra}
            onClick={() => {
              onChange({ ...value, extraFormats: [...value.extraFormats, extra] });
              setExtra('');
              // The button turns off with the choice gone: the focus goes back to the select.
              requestAnimationFrame(() => extraSelect.current?.focus());
            }}
          >
            {t('ui.common.add')}
          </Button>
        </div>
      </Disclosure>
    </Card>
  );
}

export function TemplateEditor({
  input,
  onClose,
  onSaved,
}: {
  input: EditorInput;
  onClose: () => void;
  onSaved: (t: TrashTemplate) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [name, setName] = useState(input.name);
  const [product, setProduct] = useState<TrashProduct>(input.product);
  const [config, setConfig] = useState<TemplateConfig>(input.config);
  const [adding, setAdding] = useState('');
  const [added, setAdded] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [switchTo, setSwitchTo] = useState<TrashProduct | null>(null);
  const toast = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  const addSelect = useRef<HTMLButtonElement>(null);
  // The editor takes the place of the page: the focus starts on its heading.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const dirty =
    name !== input.name ||
    product !== input.product ||
    JSON.stringify(config) !== JSON.stringify(input.config);
  // Every way out (its Back button, the browser's Back, a link) asks first while there are changes,
  // with the one leave question of the app. Saving or deleting lets it go without asking.
  const allow = useRef(false);
  const scope = useRef<HTMLDivElement>(null);
  // Discard puts the focus back on the field it came from, never on the page.
  const settle = useSettle(scope);
  const leave = () => onClose();
  // A profile was added: the focus goes to its heading.
  useEffect(() => {
    if (!added) return;
    requestAnimationFrame(() => document.getElementById(profileHeadingId(added))?.focus());
  }, [added]);
  const catalog = useQuery({
    queryKey: ['trash', 'catalog', product],
    queryFn: () => api<Catalog>(`/api/trash/catalog/${product}`),
    staleTime: 5 * 60_000,
  });
  const debounced = useDebounced(config, 300);
  const explain = useQuery({
    queryKey: ['trash', 'explain', product, debounced],
    queryFn: () =>
      api<Explanation>('/api/trash/resolve', { method: 'POST', body: { product, config: debounced } }),
    enabled: catalog.isSuccess,
    placeholderData: (prev) => prev,
  });
  const save = useMutation({
    mutationFn: () =>
      api<{ template: TrashTemplate }>(
        input.id ? `/api/trash/templates/${input.id}` : '/api/trash/templates',
        {
          method: input.id ? 'PUT' : 'POST',
          body: { name: name.trim(), product, config },
        },
      ),
    onMutate: () => toast(null),
    onSuccess: (res) => {
      void client.invalidateQueries({ queryKey: ['trash'] });
      toast({ text: t('trash.editor.savedToast', { name: name.trim() }) });
      allow.current = true;
      onSaved(res.template);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/trash/templates/${input.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['trash'] });
      setConfirmDelete(false);
      toast({ text: t('trash.editor.deletedToast', { name: input.name }) });
      allow.current = true;
      onClose();
    },
  });

  const cat = catalog.data;
  const byId = useMemo(() => new Map(cat?.profiles.map((p) => [p.trashId, p]) ?? []), [cat]);
  const available = cat?.profiles.filter((p) => !config.profiles.some((x) => x.trashId === p.trashId)) ?? [];
  const addProfile = () => {
    const p = byId.get(adding);
    if (!p) return;
    setConfig((c) => ({
      ...c,
      profiles: [...c.profiles, p.suggested],
      qualitySize: c.qualitySize ?? p.qualitySize,
    }));
    setAdding('');
    setAdded(p.trashId);
  };
  const namingSettings = Object.keys(cat?.naming ?? {});
  // One count from one source: the formats the profiles of this draft get.
  const shownProfiles = (explain.data?.profiles ?? []).filter((x) =>
    config.profiles.some((p) => p.trashId === x.trashId),
  );
  const formatCount = new Set(shownProfiles.flatMap((x) => x.formats.map((f) => f.trashId))).size;
  const warnings = currentWarnings(explain.data?.warnings ?? [], config);
  const canSave = !!name.trim() && config.profiles.length > 0;
  const summary = config.profiles.length
    ? t('trash.editor.summaryCounts', {
        count: config.profiles.length,
        profiles: config.profiles.length,
        formats: formatCount,
      })
    : t('trash.editor.noProfiles');

  return (
    <div ref={scope} className="flex flex-col gap-5">
      {/* The app's one back link: an arrow and where it goes, above the heading. */}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={leave}
          className="-ml-2 inline-flex min-h-9 items-center gap-1.5 self-start rounded-lg px-2 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
        >
          <span aria-hidden>←</span>
          {t('trash.editor.back')}
        </button>
        <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
          {input.id ? t('trash.editor.editTitle') : t('trash.editor.newTitle')}
        </h2>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
        <div className="flex flex-col gap-5">
          <Card className="flex flex-col gap-4">
            <TextField
              label={t('trash.editor.name')}
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
            />
            {input.id ? (
              <p className="text-sm text-muted">
                {t('trash.editor.productFixed', { product: t(`trash.product.${product}`) })}
              </p>
            ) : (
              <Choice
                label={t('trash.editor.product')}
                value={product}
                options={[
                  ['radarr', 'Radarr'],
                  ['sonarr', 'Sonarr'],
                ]}
                manual
                onChange={(p) => {
                  // Another app has other profiles: asks first when some were already added.
                  if (config.profiles.length) {
                    setSwitchTo(p);
                    return false;
                  }
                  setProduct(p);
                  setConfig(emptyConfig());
                }}
              />
            )}
          </Card>
          {catalog.isPending ? <Skeleton className="h-40 rounded-[var(--radius-card)]" /> : null}
          {catalog.isError ? (
            <InlineError
              {...loadError(t, 'trash.err.catalog', catalog.error)}
              onRetry={() => void catalog.refetch()}
            />
          ) : null}
          {cat ? (
            <>
              {config.profiles.map((p, i) => (
                <ProfileEditor
                  key={p.trashId}
                  catalog={cat}
                  profile={byId.get(p.trashId)}
                  value={p}
                  explanation={explain.data?.profiles.find((x) => x.trashId === p.trashId)}
                  onChange={(next) =>
                    setConfig((c) => ({ ...c, profiles: c.profiles.map((x, j) => (j === i ? next : x)) }))
                  }
                  onRemove={() => {
                    // The card goes away: the focus moves to the next profile, the one before, or Add.
                    const near = config.profiles[i + 1] ?? config.profiles[i - 1];
                    setConfig((c) => ({ ...c, profiles: c.profiles.filter((_, j) => j !== i) }));
                    requestAnimationFrame(() =>
                      (
                        (near && document.getElementById(profileHeadingId(near.trashId))) ||
                        addSelect.current
                      )?.focus(),
                    );
                  }}
                />
              ))}
              <Card className="flex flex-wrap items-end gap-2">
                <MenuSelect
                  ref={addSelect}
                  className="min-w-60 flex-1"
                  label={t('trash.editor.addProfile')}
                  value={adding}
                  placeholder={t('trash.editor.pickProfile')}
                  onChange={setAdding}
                  options={cat.categories.flatMap((c) =>
                    available
                      .filter((p) => p.category === c)
                      .map((p) => ({ value: p.trashId, label: p.name, group: c })),
                  )}
                />
                <Button variant="primary" className="min-h-10" disabled={!adding} onClick={addProfile}>
                  {t('ui.common.add')}
                </Button>
              </Card>
              <Card className="flex flex-col gap-4">
                <MenuSelect
                  label={t('trash.editor.qualitySize')}
                  value={config.qualitySize ?? ''}
                  onChange={(v) => setConfig((c) => ({ ...c, qualitySize: v || null }))}
                  options={[
                    { value: '', label: t('trash.editor.leaveAlone') },
                    ...cat.qualitySizes.map((s) => ({ value: s.trashId, label: guideName(t, s.type) })),
                  ]}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  {namingSettings.map((setting) => (
                    <MenuSelect
                      key={setting}
                      label={t(`trash.naming.${setting}`, { defaultValue: setting })}
                      value={config.naming[setting] ?? ''}
                      onChange={(v) =>
                        setConfig((c) => {
                          const naming = { ...c.naming };
                          if (v) naming[setting] = v;
                          else delete naming[setting];
                          return { ...c, naming };
                        })
                      }
                      options={[
                        { value: '', label: t('trash.editor.leaveAlone') },
                        ...Object.keys(cat.naming[setting] ?? {}).map((v) => ({
                          value: v,
                          label: guideName(t, v),
                        })),
                      ]}
                    />
                  ))}
                </div>
                {/* Its own row, with its help, the switch at the card's edge like every other switch. */}
                {Object.keys(config.naming).length ? (
                  <div className="border-t border-border pt-4">
                    <Toggle
                      wide
                      label={t('trash.editor.rename')}
                      help={t('trash.editor.renameHelp')}
                      checked={config.rename}
                      onChange={(rename) => setConfig((c) => ({ ...c, rename }))}
                    />
                  </div>
                ) : null}
              </Card>
            </>
          ) : null}
        </div>
        <aside className="flex flex-col gap-3 lg:sticky lg:top-20 lg:self-start">
          <Card className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold">{t('trash.editor.summary')}</h3>
            <p className="text-sm text-muted">{summary}</p>
            {warnings.length ? (
              <ul className="flex flex-col gap-1 rounded-lg bg-warning-bg px-3 py-2 text-sm text-warning">
                {warnings.map((w, i) => (
                  <li key={i}>{warningText(t, w)}</li>
                ))}
              </ul>
            ) : null}
            {canSave ? null : <p className="text-xs text-muted">{t('trash.editor.saveNeeds')}</p>}
            <p className="text-xs text-muted">{t('trash.editor.saveNote')}</p>
            {/* Deleting is rare and lasting: quiet, apart from Save. */}
            {input.id ? (
              <div className="border-t border-border pt-3">
                <Button
                  variant="ghost"
                  className="-ml-3.5 text-critical!"
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('trash.editor.delete')}
                </Button>
              </div>
            ) : null}
          </Card>
        </aside>
      </div>
      {/* One save model, as everywhere: the save bar with Discard and Save. */}
      <SaveBar
        open={dirty}
        label={t('trash.settings.unsaved')}
        blocked={canSave ? undefined : t('trash.editor.saveNeeds')}
        busy={save.isPending}
        scope={scope}
        onSave={() => save.mutate()}
        onDiscard={() => {
          setName(input.name);
          setProduct(input.product);
          setConfig(input.config);
          save.reset();
          settle();
        }}
        error={save.isError ? loadError(t, 'trash.err.templateSave', save.error) : undefined}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('trash.editor.deleteTitle', { name: input.name })}
        body={t('trash.editor.deleteBody')}
        confirmLabel={t('ui.common.delete')}
        busy={remove.isPending}
        danger
        error={remove.isError ? loadError(t, 'trash.err.templateDelete', remove.error) : null}
        onConfirm={() => remove.mutate()}
      />
      <LeaveGuard
        when={dirty}
        scope={scope}
        body={t('trash.editor.leaveBody')}
        stays={(next) => allow.current || (next.pathname === '/trash' && !!next.search.editing)}
      />
      <ConfirmDialog
        open={switchTo !== null}
        onOpenChange={(o) => !o && setSwitchTo(null)}
        title={t('trash.editor.switchTitle', { product: switchTo ? t(`trash.product.${switchTo}`) : '' })}
        body={t('trash.editor.switchBody', { count: config.profiles.length })}
        confirmLabel={t('trash.editor.switchConfirm')}
        danger
        onConfirm={() => {
          if (switchTo) {
            setProduct(switchTo);
            setConfig(emptyConfig());
          }
          setSwitchTo(null);
        }}
      />
    </div>
  );
}

/** The id of a profile's heading, for the focus after it was added. */
const profileHeadingId = (trashId: string) => `template-profile-${trashId.replace(/[^\w-]/g, '')}`;
