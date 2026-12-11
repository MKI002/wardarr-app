// Settings → Privacy: what Wardarr keeps of player addresses and places, for
// how long, and the local databases that turn an address into a place.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PRIVACY_LIMITS, type AddressKind, type AddressReason, type PrivacySettings } from '@wardarr/core';
import { motion } from 'motion/react';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiBinary, ApiError } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBytes } from '../lib/format';
import { useCalm } from './charts';
import { DbipCredit } from './origins/DbipCredit';
import { PageBar } from './dash';
import { ConfirmDialog } from './Dialog';
import { SaveBar, useSettle } from './SaveBar';
import { LeaveGuard } from './settings/LeaveGuard';
import { useToast } from './Toast';
import {
  Button,
  Card,
  Disclosure,
  InlineError,
  NumberField,
  RadioCards,
  Skeleton,
  TextField,
  Toggle,
  spring,
  useLoadError,
} from './ui';

// ------------------------------------------------------------------- types

interface DatabaseStatus {
  kind: 'city' | 'asn';
  source: 'env' | 'upload' | 'download' | null;
  type: string | null;
  builtAt: string | null;
  ageDays: number | null;
  stale: boolean;
  sizeBytes: number | null;
  error: 'unreadable' | 'wrongKind' | null;
}

interface DownloadStatus {
  enabled: boolean;
  setting: boolean;
  forcedOff: boolean;
  running: boolean;
  checkedAt: string | null;
  error: 'network' | 'notFound' | 'notADatabase' | 'tooLarge' | null;
}

interface PrivacyView {
  settings: PrivacySettings;
  geo: { databases: DatabaseStatus[]; staleDays: number; download: DownloadStatus };
  /** How long plays are kept; 0 keeps them for good. */
  historyDays: number;
}

interface GeoResult {
  kind: AddressKind;
  reason: AddressReason;
  address: string | null;
  precision: 'city' | 'region' | 'country' | 'none';
  countryCode: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  accuracyKm: number | null;
  asn: number | null;
  org: string | null;
  hosting: boolean;
  hostingBy: 'list' | 'name' | null;
}

interface Impact {
  addresses: number;
  places: number;
}

const QUERY = ['privacy'];
const { min: MIN_DAYS, max: MAX_DAYS } = PRIVACY_LIMITS.days;
const ENV = { city: 'WARDARR_GEOIP_CITY', asn: 'WARDARR_GEOIP_ASN' } as const;
/** As the server: beyond this radius only the country is named. */
const CITY_TRUST_KM = 250;

const validDays = (n: number) => Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS;
const same = (a: PrivacySettings, b: PrivacySettings) =>
  a.addressMode === b.addressMode && a.addressDays === b.addressDays && a.cityDays === b.cityDays;

// -------------------------------------------------------------------- page

export function PrivacySection() {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: QUERY,
    queryFn: () => api<PrivacyView>('/api/privacy'),
    // While the database downloads, the card follows it.
    refetchInterval: (query) => (query.state.data?.geo.download.running ? 2000 : false),
  });
  const failed = useLoadError(q);
  if (failed.error)
    return (
      <InlineError
        {...loadError(t, 'privacy.err.load', failed.error)}
        onRetry={() => void q.refetch()}
        busy={failed.retrying}
      />
    );
  if (!q.data) return <Skeleton className="h-64 rounded-[var(--radius-card)]" />;
  return (
    <div className="flex flex-col gap-4">
      <PageBar intro={t('privacy.intro')} />
      <Retention data={q.data} />
      <Databases data={q.data} />
    </div>
  );
}

// --------------------------------------------------------------- retention

/** The settings, and a picture of what they keep that follows every change before it is saved. */
function Retention({ data }: { data: PrivacyView }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const scope = useRef<HTMLDivElement>(null);
  const settle = useSettle(scope);
  const [draft, setDraft] = useState<PrivacySettings | null>(null);
  const s = draft ?? data.settings;
  const dirty = draft !== null && !same(draft, data.settings);
  const invalid = !validDays(s.addressDays) || !validDays(s.cityDays);
  const history = data.historyDays
    ? t('privacy.keep.historyFor', { days: t('privacy.days', { count: data.historyDays }) })
    : t('privacy.keep.historyForever');
  // Nothing outlives its play.
  const cap = (days: number) => (data.historyDays ? Math.min(days, data.historyDays) : days);
  const set = (patch: Partial<PrivacySettings>) => setDraft({ ...s, ...patch });
  const saved = data.settings;
  const lowered = s.addressDays < saved.addressDays || s.cityDays < saved.cityDays;
  // A shorter time removes details for good: counted first, then confirmed.
  const [impact, setImpact] = useState<Impact | null>(null);
  const check = useMutation({
    mutationFn: (body: PrivacySettings) => api<Impact>('/api/privacy/impact', { method: 'POST', body }),
    onMutate: () => toast(null),
    onSuccess: setImpact,
  });

  const save = useMutation({
    mutationFn: (body: PrivacySettings) => api<PrivacyView>('/api/privacy/settings', { method: 'PUT', body }),
    onMutate: () => toast(null),
    onSuccess: (next) => {
      client.setQueryData(QUERY, next);
      setDraft(null);
      setImpact(null);
      settle();
      toast({ text: t('privacy.saved') });
    },
  });
  const removes = impact
    ? [
        s.addressDays < saved.addressDays
          ? t('privacy.confirm.address', {
              days: t('privacy.days', { count: s.addressDays }),
              count: impact.addresses,
            })
          : null,
        s.cityDays < saved.cityDays
          ? t('privacy.confirm.city', {
              days: t('privacy.days', { count: s.cityDays }),
              count: impact.places,
            })
          : null,
        t('privacy.confirm.final'),
      ]
        .filter(Boolean)
        .join(' ')
    : '';

  return (
    <div ref={scope} className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">{t('privacy.keep.title')}</h2>
          <p className="max-w-prose text-lg font-medium text-pretty text-text sm:text-xl">
            {dirty ? `${t('privacy.keep.preview')} ` : ''}
            {t('privacy.keep.answer', {
              address: t(
                s.addressMode === 'none' ? 'privacy.keep.answerNoAddress' : 'privacy.keep.answerAddress',
                {
                  form: t(`privacy.keep.form.${s.addressMode}`),
                  days: t('privacy.days', { count: cap(s.addressDays) }),
                },
              ),
              city: t('privacy.days', { count: cap(s.cityDays) }),
              history,
            })}
          </p>
        </div>
        <KeepBars settings={s} historyDays={data.historyDays} />
        <p className="max-w-prose text-xs text-pretty text-muted">
          {data.historyDays
            ? t('privacy.keep.historyHint', { days: t('privacy.days', { count: data.historyDays }) })
            : t('privacy.keep.historyHintForever')}
        </p>
      </Card>

      <Card className="flex flex-col gap-5">
        <h2 className="text-base font-semibold">{t('privacy.form.title')}</h2>
        <RadioCards
          label={t('privacy.form.mode')}
          value={s.addressMode}
          onChange={(addressMode) => set({ addressMode })}
          options={(['hashed', 'truncated', 'full', 'none'] as const).map((id) => ({
            id,
            title: id === 'hashed' ? t('privacy.mode.hashedDefault') : t(`privacy.mode.${id}`),
            body: t(`privacy.mode.${id}Body`),
          }))}
        />
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          {/* Addresses stored before "not at all" still go after these days. */}
          <NumberField
            label={t(s.addressMode === 'none' ? 'privacy.form.addressDaysNone' : 'privacy.form.addressDays')}
            value={s.addressDays}
            min={MIN_DAYS}
            max={MAX_DAYS}
            unit={t('privacy.daysUnit', { count: s.addressDays })}
            invalid={!validDays(s.addressDays)}
            onChange={(addressDays) => set({ addressDays })}
          />
          <NumberField
            label={t('privacy.form.cityDays')}
            value={s.cityDays}
            min={MIN_DAYS}
            max={MAX_DAYS}
            unit={t('privacy.daysUnit', { count: s.cityDays })}
            invalid={!validDays(s.cityDays)}
            onChange={(cityDays) => set({ cityDays })}
          />
        </div>
        <p className="max-w-prose text-xs text-muted">{t('privacy.form.applies')}</p>
      </Card>

      <SaveBar
        open={dirty}
        label={t('privacy.unsaved')}
        busy={save.isPending || check.isPending}
        onSave={() => (lowered ? check.mutate(s) : save.mutate(s))}
        blocked={invalid ? t('privacy.invalid', { min: MIN_DAYS, max: MAX_DAYS }) : undefined}
        scope={scope}
        onDiscard={() => {
          setDraft(null);
          save.reset();
          check.reset();
          settle();
        }}
        error={
          save.isError && impact === null
            ? loadError(t, 'privacy.err.save', save.error)
            : check.isError
              ? loadError(t, 'privacy.err.save', check.error)
              : undefined
        }
      />
      <ConfirmDialog
        open={impact !== null}
        onOpenChange={(open) => {
          if (!open) {
            setImpact(null);
            save.reset();
          }
        }}
        title={t('privacy.confirm.title')}
        body={removes}
        confirmLabel={t('privacy.confirm.go')}
        onConfirm={() => save.mutate(s)}
        busy={save.isPending}
        error={save.isError ? loadError(t, 'privacy.err.save', save.error) : null}
        danger
      />
      <LeaveGuard
        when={dirty}
        scope={scope}
        stays={(next) => next.pathname === '/settings' && next.search.section === 'privacy'}
      />
    </div>
  );
}

/**
 * One bar per detail, on one shared scale from the day of the play to the
 * end of the play history: how long each is kept. The finest detail goes
 * first, so the picture shows a play getting vaguer with time.
 */
function KeepBars({ settings: s, historyDays }: { settings: PrivacySettings; historyDays: number }) {
  const { t } = useTranslation();
  const calm = useCalm();
  // Plays kept for good are drawn on a year, with the country's bar running to its end.
  const scale = historyDays || 365;
  const cap = (days: number) => (historyDays ? Math.min(days, historyDays) : days);
  const rows: Array<{ id: string; days: number | null; detail: string }> = [
    {
      id: 'address',
      // With "not at all", the bar is how long addresses stored before still stay.
      days: cap(s.addressDays),
      detail:
        s.addressMode === 'none' ? t('privacy.keep.noneDetail') : t(`privacy.keep.form.${s.addressMode}`),
    },
    { id: 'city', days: cap(s.cityDays), detail: t('privacy.keep.cityDetail') },
    { id: 'country', days: historyDays || null, detail: t('privacy.keep.countryDetail') },
  ];
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-3">
        {rows.map((r) => {
          const share =
            r.days === null ? 1 : Math.min(1, Math.max(0, (Number.isFinite(r.days) ? r.days : 0) / scale));
          const label =
            r.days === null
              ? t('privacy.keep.foreverShort')
              : Number.isFinite(r.days)
                ? t('privacy.days', { count: r.days })
                : '–';
          return (
            <li key={r.id} className="grid gap-x-4 gap-y-1 sm:grid-cols-[minmax(10rem,14rem)_1fr]">
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{t(`privacy.keep.${r.id}`)}</span>
                <span className="text-xs text-muted">{r.detail}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="relative h-2.5 min-w-0 flex-1 rounded-full bg-surface-2" aria-hidden>
                  <motion.div
                    className="absolute inset-y-0 left-0 rounded-full bg-accent"
                    initial={false}
                    animate={{ width: `${share * 100}%` }}
                    transition={calm ? { duration: 0 } : spring}
                  />
                </div>
                <span className="w-20 shrink-0 text-right text-sm tabular-nums">{label}</span>
              </div>
            </li>
          );
        })}
      </ul>
      {/* The scale: from the play to the end of the history. */}
      <div className="grid gap-x-4 text-xs text-muted sm:grid-cols-[minmax(10rem,14rem)_1fr]">
        <span className="hidden sm:block" />
        <div className="mr-23 flex justify-between">
          <span>{t('privacy.keep.axisStart')}</span>
          <span>
            {historyDays ? t('privacy.keep.axisEnd', { count: historyDays }) : t('privacy.keep.axisYear')}
          </span>
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- databases

/** Which file a database is, in words: the DB-IP files by name and month, any other by its own name. */
function databaseName(db: DatabaseStatus, language: string): string | null {
  if (!db.type) return null;
  const month = db.builtAt
    ? new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(db.builtAt),
      )
    : null;
  if (db.source === 'download' || /dbip/i.test(db.type)) {
    const name = db.kind === 'city' ? 'DB-IP City Lite' : 'DB-IP ASN Lite';
    return month ? `${name}, ${month}` : name;
  }
  return db.type;
}

/**
 * The location database: Wardarr downloads the free DB-IP files by itself
 * and keeps them current, so this card mostly says that it works. A file of
 * one's own, and the switch for the download, sit behind a disclosure.
 */
function Databases({ data }: { data: PrivacyView }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [removing, setRemoving] = useState<DatabaseStatus | null>(null);
  const dl = data.geo.download;
  const dbs = data.geo.databases;
  const city = dbs.find((d) => d.kind === 'city')!;
  const ready = city.type !== null;
  const ownFile = dbs.some((d) => d.source === 'upload' || d.source === 'env');

  const upload = useMutation({
    mutationFn: async (file: File) =>
      (await apiBinary('/api/geo/databases', { method: 'POST', body: file })).json as PrivacyView,
    onMutate: () => toast(null),
    onSuccess: (next) => {
      client.setQueryData(QUERY, next);
      toast({ text: t('privacy.db.uploaded') });
    },
  });
  const remove = useMutation({
    mutationFn: (kind: DatabaseStatus['kind']) =>
      api<PrivacyView>(`/api/geo/databases/${kind}`, { method: 'DELETE' }),
    onSuccess: (next, kind) => {
      client.setQueryData(QUERY, next);
      setRemoving(null);
      toast({ text: t('privacy.db.removed', { name: t(`privacy.db.${kind}.title`) }) });
    },
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api<PrivacyView>('/api/geo/download', { method: 'PUT', body: { enabled } }),
    onMutate: () => toast(null),
    onSuccess: (next) => client.setQueryData(QUERY, next),
  });
  const retry = useMutation({
    mutationFn: () => api<PrivacyView>('/api/geo/download/run', { method: 'POST' }),
    onSuccess: (next) => client.setQueryData(QUERY, next),
  });

  const uploadError = upload.error
    ? upload.error instanceof ApiError && upload.error.status === 413
      ? { message: t('privacy.err.upload'), next: t('privacy.errors.tooLarge') }
      : upload.error instanceof ApiError &&
          ['notADatabase', 'unknownDatabase', 'setByEnvironment'].includes(upload.error.code)
        ? { message: t('privacy.err.upload'), next: t(`privacy.errors.${upload.error.code}`) }
        : loadError(t, 'privacy.err.upload', upload.error)
    : null;

  // One sentence that answers "do places work?", and what happens next when they don't.
  const answer = ready
    ? dl.enabled && city.source === 'download'
      ? t('privacy.db.auto')
      : t('privacy.db.ready')
    : dl.running
      ? t('privacy.db.downloading')
      : dl.enabled && dl.error
        ? t('privacy.db.failed', { reason: t(`privacy.db.downloadError.${dl.error}`) })
        : dl.enabled
          ? t('privacy.db.soon')
          : t('privacy.db.none');

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{t('privacy.db.title')}</h2>
        <p className="max-w-prose text-sm text-pretty" role="status">
          {answer}
        </p>
        {!ready && dl.enabled && dl.error && !dl.running ? (
          <div className="pt-1">
            <Button variant="secondary" busy={retry.isPending} onClick={() => retry.mutate()}>
              {t('privacy.db.retry')}
            </Button>
          </div>
        ) : null}
      </div>

      {dbs.some((d) => d.type !== null || d.error) ? (
        <ul className="flex flex-col divide-y divide-border border-t border-border">
          {dbs.map((d) => (
            <DatabaseRow
              key={d.kind}
              db={d}
              staleDays={data.geo.staleDays}
              downloads={dl.enabled}
              onRemove={() => setRemoving(d)}
            />
          ))}
        </ul>
      ) : null}
      {ready && dl.enabled && dl.error && !ownFile ? (
        <p className="text-xs text-muted">
          {t('privacy.db.updateFailed', { reason: t(`privacy.db.downloadError.${dl.error}`) })}
        </p>
      ) : null}

      <Disclosure title={t('privacy.db.ownTitle')}>
        <div className="flex flex-col gap-4">
          <Toggle
            label={t('privacy.db.toggle')}
            help={
              dl.forcedOff
                ? t('privacy.db.toggleEnv', { env: 'WARDARR_GEOIP_DOWNLOAD' })
                : t('privacy.db.toggleHelp')
            }
            checked={dl.enabled}
            disabled={dl.forcedOff || toggle.isPending}
            onChange={(v) => toggle.mutate(v)}
          />
          {toggle.isError ? <InlineError {...loadError(t, 'privacy.err.save', toggle.error)} /> : null}
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <p className="max-w-prose text-sm text-pretty text-muted">{t('privacy.db.where')}</p>
            <div>
              <Button variant="secondary" busy={upload.isPending} onClick={() => fileInput.current?.click()}>
                {t('privacy.db.upload')}
              </Button>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".mmdb"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) upload.mutate(file);
                e.target.value = '';
              }}
            />
            {uploadError ? <InlineError {...uploadError} /> : null}
          </div>
        </div>
      </Disclosure>

      <Disclosure title={t('privacy.lookup.title')}>
        <Lookup databases={dbs} />
      </Disclosure>

      {dbs.some((d) => d.source === 'download' || /dbip/i.test(d.type ?? '')) ? <DbipCredit /> : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(null);
            remove.reset();
          }
        }}
        title={removing ? t('privacy.db.removeTitle', { name: t(`privacy.db.${removing.kind}.title`) }) : ''}
        body={
          removing
            ? removing.source === 'upload' && dl.enabled
              ? t('privacy.db.removeBack')
              : t(`privacy.db.${removing.kind}.removeBody`)
            : ''
        }
        confirmLabel={t('privacy.db.remove')}
        onConfirm={() => removing && remove.mutate(removing.kind)}
        busy={remove.isPending}
        error={remove.isError ? loadError(t, 'privacy.err.remove', remove.error) : null}
        danger
      />
    </Card>
  );
}

/** One database: which file, where it comes from, and a word when it is old or broken. */
function DatabaseRow({
  db,
  staleDays,
  downloads,
  onRemove,
}: {
  db: DatabaseStatus;
  staleDays: number;
  downloads: boolean;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const title = t(`privacy.db.${db.kind}.title`);
  const name = databaseName(db, i18n.language);
  // A downloaded file is replaced by the next download, so it can only be removed while downloads are off.
  const removable = db.source === 'upload' || (db.source === 'download' && !downloads);
  const from =
    db.source === 'env'
      ? t('privacy.db.fromEnv', { env: ENV[db.kind] })
      : db.source === 'upload'
        ? t('privacy.db.fromUpload')
        : db.source === 'download'
          ? t(downloads ? 'privacy.db.fromDownload' : 'privacy.db.fromDownloadOff')
          : null;

  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-3 pb-1">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm font-medium">{title}</span>
        {db.error ? (
          <span className="text-sm text-warning">
            {t(`privacy.db.error.${db.error}`, { env: ENV[db.kind] })}
          </span>
        ) : name ? (
          <>
            <span className="text-sm">
              {[name, db.sizeBytes ? formatBytes(db.sizeBytes) : null].filter(Boolean).join(' · ')}
            </span>
            {from ? <span className="text-xs text-muted">{from}</span> : null}
            {db.stale ? (
              <span className="text-xs text-warning">
                {t(
                  db.source === 'env'
                    ? 'privacy.db.staleEnv'
                    : db.source === 'download' && downloads
                      ? 'privacy.db.staleDownload'
                      : 'privacy.db.stale',
                  { days: staleDays, env: ENV[db.kind], count: db.ageDays ?? 0 },
                )}
              </span>
            ) : null}
          </>
        ) : (
          <span className="text-sm text-muted">{t(`privacy.db.${db.kind}.missing`)}</span>
        )}
      </div>
      {removable ? (
        <Button variant="ghost" onClick={onRemove} aria-label={t('privacy.db.removeNamed', { name: title })}>
          {t('privacy.db.remove')}
        </Button>
      ) : null}
    </li>
  );
}

// ------------------------------------------------------------------ lookup

/** Try an address: what Wardarr would say about a player there. */
function Lookup({ databases }: { databases: DatabaseStatus[] }) {
  const { t } = useTranslation();
  const has = (kind: DatabaseStatus['kind']) => databases.some((d) => d.kind === kind && d.type !== null);
  const [address, setAddress] = useState('');
  const look = useMutation({
    mutationFn: (value: string) =>
      api<GeoResult>('/api/geo/lookup', { method: 'POST', body: { address: value } }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (address.trim()) look.mutate(address.trim());
  };
  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <TextField
          label={t('privacy.lookup.label')}
          className="min-w-0 flex-1 sm:max-w-xs"
          value={address}
          maxLength={100}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setAddress(e.target.value)}
        />
        <Button type="submit" variant="secondary" busy={look.isPending}>
          {t('privacy.lookup.go')}
        </Button>
      </form>
      <p className="-mt-1 text-xs text-muted">{t('privacy.lookup.help')}</p>
      {look.isError ? <InlineError {...loadError(t, 'privacy.err.lookup', look.error)} /> : null}
      {/* Always there, so a screen reader hears each new answer. */}
      <div role="status">{look.data ? <LookupResult r={look.data} hasCity={has('city')} /> : null}</div>
    </div>
  );
}

function LookupResult({ r, hasCity }: { r: GeoResult; hasCity: boolean }) {
  const { t, i18n } = useTranslation();
  const country = r.countryCode
    ? (new Intl.DisplayNames([i18n.language], { type: 'region' }).of(r.countryCode) ?? r.countryCode)
    : null;
  const kind = t(`privacy.lookup.kind.${r.hosting && r.kind === 'public' ? 'hosting' : r.reason}`);
  // The place names only what the database does not call unsure.
  const place =
    r.precision === 'city'
      ? [r.city, r.region, country].filter(Boolean).join(', ')
      : r.precision === 'region'
        ? [r.region, country].filter(Boolean).join(', ')
        : country;
  // Only a public address has a place or a network; any other kind says so and nothing more.
  const lines =
    r.kind !== 'public'
      ? []
      : [
          !hasCity
            ? t('privacy.lookup.noDatabase')
            : !place
              ? t('privacy.lookup.noPlace')
              : r.precision !== 'country'
                ? r.accuracyKm === null
                  ? t('privacy.lookup.placeApprox', { place })
                  : t('privacy.lookup.placeWithin', { place, km: r.accuracyKm })
                : r.accuracyKm !== null && r.accuracyKm > CITY_TRUST_KM
                  ? t('privacy.lookup.placeCoarse', { place, km: r.accuracyKm })
                  : t('privacy.lookup.placeCountry', { place }),
          r.lat !== null && r.lon !== null
            ? t('privacy.lookup.point', {
                lat: r.lat.toFixed(2),
                lon: r.lon.toFixed(2),
              })
            : null,
          r.hosting
            ? t(r.hostingBy === 'list' ? 'privacy.lookup.hostingList' : 'privacy.lookup.hostingName', {
                org: r.org ?? `AS${r.asn}`,
              })
            : r.asn !== null
              ? t('privacy.lookup.network', { asn: r.asn, org: r.org ?? '' })
              : null,
        ].filter((l): l is string => !!l);
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-surface-2 px-3 py-2 text-sm">
      <p>
        {r.address ? <span className="font-medium tabular-nums">{r.address}: </span> : null}
        {r.address ? kind : kind.charAt(0).toUpperCase() + kind.slice(1)}
      </p>
      {lines.map((l) => (
        <p key={l} className="text-muted">
          {l}
        </p>
      ))}
    </div>
  );
}
