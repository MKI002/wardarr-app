// Watching > History: how far Wardarr's record of plays reaches, and the way to bring older plays into it.
// The first screen answers "what does Wardarr know, and since when" (one number, a chart by month with the plays
// Wardarr watched against the plays that were imported). An import is a place of its own at `?import=<id>`: the
// preview first (what will be added, who the names are, how the file was read), then progress, then the result with
// a roll-back. Admins only: a play record names who watched what and when.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Columns } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader, SectionRule } from '../components/dash';
import { ConfirmDialog, Dialog, DialogFooter } from '../components/Dialog';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  MenuSelect,
  NumberField,
  ProgressBar,
  Select,
  Skeleton,
  TextField,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api, apiBinary } from '../lib/api';
import { errorText, loadError } from '../lib/errors';
import { formatRelative } from '../lib/format';

// ------------------------------------------------------------------- types
// What /api/history-import answers (apps/server/src/history-import/service.ts).

type Status =
  'scanning' | 'setup' | 'ready' | 'running' | 'paused' | 'rollingBack' | 'done' | 'failed' | 'rolledBack';

interface Preview {
  rows: number;
  plays: number;
  firstAt: string | null;
  lastAt: string | null;
  duplicates: number;
  skipped: Partial<Record<string, number>>;
  skippedExamples: Array<{ line: number; reason: string }>;
  ignored: Partial<Record<string, number>>;
  fields: { playTime: number; device: number; delivery: number; library: number };
  months: Record<string, [number, number]>;
  users: Array<{ name: string; plays: number }>;
  sample: Array<{
    line: number;
    raw: string;
    startedAt: string;
    user: string;
    title: string;
    subtitle: string | null;
  }>;
  timeExamples: string[];
}

interface ImportView {
  id: number;
  source: 'server' | 'file';
  instanceId: string;
  serverName: string | null;
  label: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  cursor: number;
  total: number | null;
  added: number;
  duplicates: number;
  skipped: number;
  error: { code: string; detail?: string[] } | null;
  preview: Preview | null;
  /** The way the file is read can still be changed. */
  editable: boolean;
}

interface Target {
  kind: 'same' | 'caseMatch' | 'mapped' | 'new';
  account: string;
  person: string | null;
}

interface SqliteTable {
  name: string;
  rows: number;
  columns: string[];
  readable: boolean;
}

interface ReadOptions {
  table?: string;
  columns?: Partial<Record<string, string>>;
  dateFormat?: string;
  timeZone?: string;
  unit?: string;
}

interface SourceInfo {
  format?: 'csv' | 'jsonl' | 'sqlite';
  headers?: string[];
  tables?: SqliteTable[];
  tablesMore?: boolean;
  extracted?: string;
}

interface ImportDetail extends ImportView {
  options: ReadOptions;
  sourceInfo: SourceInfo | null;
  /** For each name in `sourceInfo.headers`, the field it is read as. */
  fieldOf: Array<string | null>;
  remembered: string[];
  /** Other tables of the database that have a column this one is missing. */
  otherTables: string[];
  users: Array<{ name: string; plays: number; target: Target }>;
  accounts: Array<{ name: string; person: string | null }>;
}

interface Source {
  id: string;
  name: string;
  adapter: string;
  canRead: boolean;
}

interface Coverage {
  months: Array<{ month: string; recorded: number; imported: number }>;
  recorded: number;
  imported: number;
  firstAt: string | null;
  known: { plays: number; playTime: number; device: number; delivery: number };
  keepDays: number;
}

/** The fields of a play a file can give, in the order they are listed; the first three are needed. */
const FIELDS = [
  'started_at',
  'user',
  'title',
  'type',
  'show',
  'season',
  'episode',
  'year',
  'played_seconds',
  'duration_seconds',
  'device',
  'app',
  'library',
  'item_id',
  'delivery',
  'imdb',
  'tmdb',
  'tvdb',
  'mbid',
] as const;
const REQUIRED = ['started_at', 'user', 'title'];
/** Identifiers that few files have: folded under "More fields". */
const RARE: string[] = ['item_id', 'imdb', 'tmdb', 'tvdb', 'mbid'];
const DATE_FORMATS = ['auto', 'dayFirst', 'monthFirst', 'epochSeconds', 'epochMillis'] as const;
const UNITS = ['seconds', 'minutes', 'milliseconds'] as const;
const ZONES = [
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Vienna',
  'Europe/Zurich',
  'Europe/Stockholm',
  'Europe/Warsaw',
  'Europe/Athens',
  'Europe/Moscow',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
];
const GUIDE = 'https://github.com/MKI002/wardarr-app/blob/main/docs/guide/history-import.md';
const GUIDE_FIT = `${GUIDE}#if-your-export-does-not-fit`;

const BUSY: Status[] = ['scanning', 'running', 'rollingBack'];
const TONE: Record<Status, Tone> = {
  scanning: 'info',
  setup: 'warning',
  ready: 'info',
  running: 'info',
  paused: 'warning',
  rollingBack: 'info',
  done: 'ok',
  failed: 'critical',
  rolledBack: 'neutral',
};
/** Names shown in the mapping list before "Show all". */
const FIRST_NAMES = 8;

// ----------------------------------------------------------------- helpers

function useFormat() {
  const { i18n } = useTranslation();
  return useMemo(() => {
    const lang = i18n.language;
    const number = new Intl.NumberFormat(lang);
    const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium' });
    const dateTime = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    });
    const monthLong = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const monthShort = new Intl.DateTimeFormat(lang, { month: 'short', year: '2-digit', timeZone: 'UTC' });
    const at = (month: string) => new Date(`${month}-01T12:00:00Z`);
    return {
      lang,
      n: (v: number) => number.format(v),
      date: (iso: string) => date.format(new Date(iso)),
      dateTimeUtc: (iso: string) => dateTime.format(new Date(iso)),
      monthLong: (month: string) => monthLong.format(at(month)),
      monthShort: (month: string) => monthShort.format(at(month)),
    };
  }, [i18n.language]);
}
type Format = ReturnType<typeof useFormat>;

/** The words for why an import stopped, from the code the server recorded. */
function jobError(t: TFunction, error: ImportView['error']): string {
  if (!error) return t('history.failed.stopped');
  const known = [
    'noHistory',
    'unauthorized',
    'unreachable',
    'serverFailed',
    'interrupted',
    'jsonArray',
    'missingColumns',
    'empty',
    'tooManyUsers',
    'tooMany',
    'notDatabase',
    'noTable',
    'unsupportedTable',
    'unreadable',
    'writeFailed',
    'storageFull',
    'stagingFull',
    'nestedJson',
    'notText',
    'noPlays',
  ];
  const code = known.includes(error.code) ? error.code : 'failed';
  const columns = (error.detail ?? [])
    .map((c) => t(`history.read.field.${c}`, { defaultValue: c }))
    .join(', ');
  return t(`history.errors.${code}`, { columns });
}

/** Errors of the import endpoints; anything else falls back to the shared texts. */
function importError(t: TFunction, err: unknown): { message: string; next?: string } {
  const code = (err as { code?: string } | null)?.code;
  const own = [
    'busy',
    'noHistory',
    'tooLarge',
    'notEditable',
    'notStartable',
    'notRunning',
    'notRollable',
    'notDiscardable',
    'empty',
    'writeFailed',
    'storageFull',
    'stagingFull',
    'stopped',
    'invalidInput',
    'notFinishable',
  ];
  if (code && own.includes(code)) return { message: t(`history.errors.${code}`) };
  return errorText(t, err);
}

/** Where the guide says what to do with an export that does not fit. */
function FitLink() {
  const { t } = useTranslation();
  return (
    <a
      href={GUIDE_FIT}
      target="_blank"
      rel="noreferrer"
      className="w-fit text-sm font-medium text-accent underline underline-offset-2 hover:no-underline"
    >
      {t('history.errors.convertLink')}
    </a>
  );
}

const NEEDS_CONVERTING = ['jsonArray', 'nestedJson'];

function sourceLine(t: TFunction, i: ImportView): string {
  const server = i.serverName ?? i.instanceId;
  return i.source === 'server'
    ? t('history.imports.fromServer', { server })
    : t('history.imports.fromFile', { server, name: i.label });
}

const sameEntries = (a: Record<string, string>, b: Record<string, string>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// -------------------------------------------------------------------- page

export function HistoryPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/history' });
  return (
    <div className="flex flex-col gap-6">
      {search.import ? (
        <>
          <PageHeader title={t('ui.tabs.history')} intro={t('history.intro')} />
          <ImportPage id={search.import} />
        </>
      ) : (
        <Overview />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- overview

function Overview() {
  const { t } = useTranslation();
  const navigate = useNavigate({ from: '/history' });
  const [starting, setStarting] = useState(false);
  const list = useQuery({
    queryKey: ['historyImport', 'list'],
    queryFn: () =>
      api<{ imports: ImportView[]; busy: number | null; sources: Source[] }>('/api/history-import'),
  });
  const coverage = useQuery({
    queryKey: ['historyCoverage'],
    queryFn: () => api<Coverage>('/api/history-import/coverage'),
  });
  const failed = useLoadError(list.isError ? list : coverage);
  const open = (id: number) => void navigate({ search: { import: id } });

  return (
    <>
      <PageHeader
        title={t('ui.tabs.history')}
        intro={t('history.intro')}
        actions={
          <Button variant="primary" onClick={() => setStarting(true)} disabled={!list.data}>
            {t('history.import')}
          </Button>
        }
      />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'history.loadError', failed.error)}
          onRetry={() => {
            void list.refetch();
            void coverage.refetch();
          }}
          busy={failed.retrying}
        />
      ) : null}
      {coverage.data ? (
        <Answer coverage={coverage.data} />
      ) : failed.error ? null : (
        <div className="flex flex-col gap-6" role="status" aria-busy>
          <Skeleton className="h-64" />
        </div>
      )}
      {list.data ? (
        <>
          <SectionRule>{t('history.imports.title')}</SectionRule>
          <ImportList imports={list.data.imports} onOpen={open} onStart={() => setStarting(true)} />
        </>
      ) : null}
      {coverage.data && coverage.data.imported > 0 ? <KeepCard coverage={coverage.data} /> : null}
      <Disclosure title={t('history.notes.title')}>
        <p className="max-w-prose text-sm text-pretty text-muted">{t('history.notes.body')}</p>
      </Disclosure>
      {list.data ? (
        <StartDialog
          open={starting}
          onOpenChange={setStarting}
          sources={list.data.sources}
          busy={list.data.busy !== null}
          onStarted={(id) => {
            setStarting(false);
            open(id);
          }}
        />
      ) : null}
    </>
  );
}

/** The answer: how many plays are on record, since when, how many of them are imported; and where the record is made of what. */
function Answer({ coverage }: { coverage: Coverage }) {
  const { t } = useTranslation();
  const f = useFormat();
  const total = coverage.recorded + coverage.imported;
  if (total === 0)
    return (
      <Card>
        <EmptyState title={t('history.answer.none')} body={t('history.empty.body')} />
      </Card>
    );
  const firstWatched = coverage.months.find((m) => m.recorded > 0)?.month ?? null;
  const finding =
    coverage.imported === 0
      ? null
      : coverage.recorded === 0
        ? t('history.coverage.findingAll')
        : firstWatched && coverage.months.some((m) => m.imported > 0 && m.month < firstWatched)
          ? t('history.coverage.finding', { month: f.monthLong(firstWatched) })
          : t('history.coverage.findingMixed');
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Odometer text={f.n(total)} className={BIG_NUMBER} />
          <span className="text-base text-muted">{t('history.answer.caption', { count: total })}</span>
        </div>
        <p className="max-w-prose text-sm text-pretty text-muted">
          {[
            coverage.firstAt ? t('history.answer.since', { date: f.date(coverage.firstAt) }) : null,
            coverage.imported === 0
              ? null
              : coverage.recorded === 0
                ? t('history.answer.allImported')
                : t('history.answer.someImported', { count: coverage.imported, n: f.n(coverage.imported) }),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted">{t('history.coverage.title')}</span>
        <Columns
          height={190}
          legend
          format={f.n}
          label={t('history.coverage.title')}
          data={coverage.months.map((m) => ({
            key: m.month,
            label: f.monthShort(m.month),
            parts: [
              { tone: 'accent', value: m.recorded, label: t('history.coverage.watched') },
              { tone: 'neutral', value: m.imported, label: t('history.coverage.imported'), hatched: true },
            ],
          }))}
        />
        {finding ? <p className="max-w-prose text-sm text-pretty">{finding}</p> : null}
      </div>
    </Card>
  );
}

/** How long imported plays are kept: the plays' own setting leaves them alone, so this is how old ones go. */
function KeepCard({ coverage }: { coverage: Coverage }) {
  const { t } = useTranslation();
  const f = useFormat();
  const client = useQueryClient();
  const toast = useToast();
  // A number being typed: empty while the field is cleared, and then no question is asked.
  const [days, setDays] = useState(coverage.keepDays > 0 ? coverage.keepDays : 365);
  const valid = Number.isInteger(days) && days >= 1 && days <= 36500;
  const [confirming, setConfirming] = useState(false);
  const older = useQuery({
    queryKey: ['historyImport', 'older', days],
    queryFn: () => api<{ count: number }>(`/api/history-import/older?days=${days}`),
    enabled: valid,
  });
  const remove = useMutation({
    mutationFn: () =>
      api<{ removed: number }>('/api/history-import/prune', { method: 'POST', body: { days } }),
    onSuccess: (r) => {
      setConfirming(false);
      void client.invalidateQueries({ queryKey: ['historyImport'] });
      void client.invalidateQueries({ queryKey: ['historyCoverage'] });
      toast({ text: t('history.keep.done', { count: r.removed, n: f.n(r.removed) }), tone: 'info' });
    },
  });
  const count = valid ? (older.data?.count ?? 0) : 0;
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('history.keep.title')}</h2>
      <p className="max-w-prose text-sm text-pretty text-muted">
        {coverage.keepDays > 0
          ? t('history.keep.days', { days: coverage.keepDays })
          : t('history.keep.forever')}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-64 max-w-full">
          <NumberField
            label={t('history.keep.label')}
            value={days}
            min={1}
            max={36500}
            invalid={!valid}
            selectOnFocus
            onChange={setDays}
          />
        </div>
        <Button
          variant="danger"
          disabled={!valid || count === 0 || older.isFetching}
          onClick={() => setConfirming(true)}
        >
          {t('history.keep.action')}
        </Button>
      </div>
      <p className="text-sm text-muted" role="status">
        {valid && older.data
          ? count === 0
            ? t('history.keep.none')
            : t('history.keep.count', { count, n: f.n(count) })
          : ''}
      </p>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('history.keep.confirmTitle', { days })}
        body={t('history.keep.confirmBody', { count, n: f.n(count) })}
        confirmLabel={t('history.keep.confirm')}
        danger
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
        error={remove.error ? { message: t('history.keep.failed') } : null}
      />
    </Card>
  );
}

function ImportList({
  imports,
  onOpen,
  onStart,
}: {
  imports: ImportView[];
  onOpen: (id: number) => void;
  onStart: () => void;
}) {
  const { t, i18n } = useTranslation();
  const f = useFormat();
  const client = useQueryClient();
  const toast = useToast();
  const removeFailed = useMutation({
    mutationFn: () =>
      api<{ removed: number }>('/api/history-import/discard-failed', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      void client.invalidateQueries({ queryKey: ['historyImport'] });
      toast({
        text: t('history.imports.removedFailed', { count: r.removed, n: f.n(r.removed) }),
        tone: 'info',
      });
    },
    onError: (e) => toast({ text: importError(t, e).message, tone: 'critical' }),
  });
  if (imports.length === 0)
    return (
      <Card>
        <EmptyState
          title={t('history.empty.title')}
          body={t('history.empty.body')}
          action={
            <Button variant="primary" onClick={onStart}>
              {t('history.import')}
            </Button>
          }
        />
      </Card>
    );
  const failedEmpty = imports.filter((i) => i.status === 'failed' && i.added === 0).length;
  return (
    <div className="flex flex-col gap-2">
      <Card className="overflow-hidden !p-0">
        <ul className="divide-y divide-border">
          {imports.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-medium">{sourceLine(t, i)}</span>
                  <Badge tone={TONE[i.status]}>{t(`history.status.${i.status}`)}</Badge>
                </div>
                <span className="text-sm text-pretty text-muted">
                  {[summary(t, i, f), formatRelative(i.updatedAt, i18n.language)].filter(Boolean).join(' · ')}
                </span>
              </div>
              <Button
                variant="secondary"
                aria-label={t('history.imports.openNamed', {
                  name: sourceLine(t, i),
                  when: f.dateTimeUtc(i.createdAt),
                })}
                onClick={() => onOpen(i.id)}
              >
                {t('history.imports.open')}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
      {failedEmpty > 0 ? (
        <div>
          <Button variant="ghost" busy={removeFailed.isPending} onClick={() => removeFailed.mutate()}>
            {t('history.imports.removeFailed')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** One line of what an import did or will do, by where it stands. */
function summary(t: TFunction, i: ImportView, f: Format): string {
  switch (i.status) {
    case 'scanning':
      return t('history.imports.reading');
    case 'setup':
      return t('history.imports.setup');
    case 'ready':
      return t('history.imports.ready', { count: i.preview?.plays ?? 0, n: f.n(i.preview?.plays ?? 0) });
    case 'running':
      return t('history.imports.writing');
    case 'paused':
      return t('history.imports.paused', { count: i.added, n: f.n(i.added) });
    case 'rollingBack':
      return t('history.imports.rollingBack');
    case 'done':
      return [
        t('history.imports.added', { count: i.added, n: f.n(i.added) }),
        i.duplicates > 0 ? t('history.imports.already', { count: i.duplicates, n: f.n(i.duplicates) }) : null,
      ]
        .filter(Boolean)
        .join(', ');
    case 'failed':
      return i.added > 0
        ? t('history.failed.added', { count: i.added, n: f.n(i.added) })
        : t('history.imports.failedNote');
    case 'rolledBack':
      return t(i.source === 'file' ? 'history.imports.rolledBackNoteFile' : 'history.imports.rolledBackNote');
  }
}

// ------------------------------------------------------------ start dialog

function StartDialog({
  open,
  onOpenChange,
  sources,
  busy,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sources: Source[];
  busy: boolean;
  onStarted: (id: number) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const server = sources.find((s) => s.id === picked) ?? sources[0] ?? null;
  const done = (view: ImportView) => {
    void client.invalidateQueries({ queryKey: ['historyImport'] });
    onStarted(view.id);
  };
  const read = useMutation({
    mutationFn: () =>
      api<ImportView>('/api/history-import/server', { method: 'POST', body: { server: server!.id } }),
    onSuccess: done,
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const q = new URLSearchParams({ server: server!.id, name: file.name.slice(0, 200) });
      const res = await apiBinary(`/api/history-import/file?${q}`, { method: 'POST', body: file });
      return res.json as ImportView;
    },
    onSuccess: done,
  });
  const error = read.error ?? upload.error;
  const working = read.isPending || upload.isPending;
  const reset = (o: boolean) => {
    if (!o) {
      read.reset();
      upload.reset();
    }
    onOpenChange(o);
  };

  return (
    <Dialog open={open} onOpenChange={reset} title={t('history.start.title')}>
      {!server ? (
        <p className="text-sm text-muted">{t('history.start.nothing')}</p>
      ) : (
        <div className="flex flex-col gap-5">
          {sources.length > 1 ? (
            <Select
              label={t('history.start.server')}
              value={server.id}
              onChange={setPicked}
              options={sources.map((s) => [s.id, s.name])}
            />
          ) : (
            <p className="text-sm">
              <span className="text-muted">{t('history.start.server')}: </span>
              <span className="font-medium">{server.name}</span>
            </p>
          )}
          {busy ? <InlineError message={t('history.errors.busy')} /> : null}
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">{t('history.start.source')}</legend>
            <SourceOption
              title={t('history.start.fromServer')}
              help={server.canRead ? t('history.start.fromServerHelp') : t('history.start.noRecord')}
              action={
                <Button
                  variant="secondary"
                  disabled={!server.canRead || busy}
                  busy={read.isPending}
                  onClick={() => read.mutate()}
                >
                  {t('history.start.read')}
                </Button>
              }
            />
            <SourceOption
              title={t('history.start.fromFile')}
              help={t('history.start.fromFileHelp')}
              action={
                <Button
                  variant="secondary"
                  disabled={busy}
                  busy={upload.isPending}
                  onClick={() => fileInput.current?.click()}
                >
                  {upload.isPending ? t('history.start.uploading') : t('history.start.choose')}
                </Button>
              }
            />
          </fieldset>
          <p className="text-xs text-pretty text-muted">
            {t('history.start.format')}{' '}
            <a
              href={GUIDE}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-accent underline underline-offset-2 hover:no-underline"
            >
              {t('history.start.guide')}
            </a>
            .
          </p>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.tsv,.txt,.jsonl,.ndjson,.json,.db,.sqlite,.sqlite3,text/csv,text/plain,application/x-ndjson,application/vnd.sqlite3,application/x-sqlite3"
            className="hidden"
            data-testid="history-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload.mutate(file);
              e.target.value = '';
            }}
          />
          {error ? <InlineError {...importError(t, error)} /> : null}
        </div>
      )}
      <DialogFooter className="sm:justify-end">
        <Button variant="ghost" onClick={() => reset(false)} disabled={working}>
          {t('history.start.cancel')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function SourceOption({ title, help, action }: { title: string; help: string; action: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-border p-3">
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-sm text-pretty text-muted">{help}</span>
      </div>
      {action}
    </div>
  );
}

// ------------------------------------------------------------- one import

function ImportPage({ id }: { id: number }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['historyImport', 'detail', id],
    queryFn: () => api<ImportDetail>(`/api/history-import/${id}`),
    // The server also announces progress; this keeps a dropped connection from freezing the bar.
    refetchInterval: (query) => (query.state.data && BUSY.includes(query.state.data.status) ? 3000 : false),
    retry: (count, err) => (err as { status?: number }).status !== 404 && count < 2,
  });
  const failed = useLoadError(q);
  // Opening an import moves the focus to its title, so a keyboard or a screen reader starts where the page does.
  const opened = q.data?.id;
  useEffect(() => {
    if (opened !== undefined) document.getElementById('import-title')?.focus({ preventScroll: true });
  }, [opened]);
  const back = (
    <Link
      to="/history"
      search={{}}
      className="inline-flex min-h-9 w-fit items-center gap-1 rounded-md text-sm font-medium text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
    >
      <span aria-hidden>←</span>
      {t('history.back')}
    </Link>
  );
  return (
    <div className="flex flex-col gap-6">
      {back}
      {failed.error ? (
        (failed.error as { status?: number }).status === 404 ? (
          <Card>
            <EmptyState title={t('ui.errors.notFound')} body={t('ui.errors.notFoundNext')} />
          </Card>
        ) : (
          <InlineError
            {...loadError(t, 'history.loadError', failed.error)}
            onRetry={() => void q.refetch()}
            busy={failed.retrying}
          />
        )
      ) : q.data ? (
        // New server state, new drafts: what was edited is either saved or no longer relevant.
        <ImportBody key={`${q.data.id}:${q.data.status}:${q.data.updatedAt}`} job={q.data} />
      ) : (
        <div className="flex flex-col gap-6" role="status" aria-busy>
          <Skeleton className="h-48" />
          <Skeleton className="h-64" />
        </div>
      )}
    </div>
  );
}

/** What the page edits before it is saved: how the file is read. */
interface Draft {
  columns: Record<string, string>;
  dateFormat: string;
  timeZone: string;
  unit: string;
}

function draftOf(job: ImportDetail): Draft {
  const columns: Record<string, string> = {};
  (job.sourceInfo?.headers ?? []).forEach((h, i) => {
    const field = job.fieldOf[i];
    if (field) columns[field] = h;
  });
  return {
    columns,
    dateFormat: job.options.dateFormat ?? 'auto',
    timeZone: job.options.timeZone ?? '',
    unit: job.options.unit ?? 'seconds',
  };
}

function ImportBody({ job }: { job: ImportDetail }) {
  const { t, i18n } = useTranslation();
  const f = useFormat();
  const client = useQueryClient();
  const navigate = useNavigate({ from: '/history' });
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const initialNames = useMemo(
    () =>
      Object.fromEntries(
        job.users
          .filter((u) => u.target.kind === 'mapped' && !job.remembered.includes(u.name))
          .map((u) => [u.name, u.target.account]),
      ),
    [job.users, job.remembered],
  );
  const initialDraft = useMemo(() => draftOf(job), [job]);
  const [chosen, setChosen] = useState<Record<string, string>>(initialNames);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  const namesDirty = !sameEntries(chosen, initialNames);
  const readDirty =
    draft.dateFormat !== initialDraft.dateFormat ||
    draft.timeZone !== initialDraft.timeZone ||
    draft.unit !== initialDraft.unit ||
    !sameEntries(draft.columns, initialDraft.columns);
  const dirty = job.editable && (namesDirty || readDirty);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['historyImport'] });
    void client.invalidateQueries({ queryKey: ['historyCoverage'] });
  };
  const act = useMutation({
    mutationFn: (action: 'start' | 'pause' | 'finish') =>
      api<ImportView>(`/api/history-import/${job.id}/${action}`, { method: 'POST', body: {} }),
    onSuccess: refresh,
    onError: (e) => {
      refresh();
      toast({ text: importError(t, e).message, tone: 'critical' });
    },
  });
  /** Saves how the file is read and who the names are, in one request, so one new preview follows. */
  const save = useMutation({
    mutationFn: (extra: { table?: string } = {}) => {
      if (job.source === 'server' || (!readDirty && !extra.table))
        return api<ImportView>(`/api/history-import/${job.id}/mapping`, {
          method: 'PUT',
          body: { mapping: chosen },
        });
      const body: Record<string, unknown> = { ...extra };
      if (!extra.table) {
        if (!sameEntries(draft.columns, initialDraft.columns))
          body.columns = Object.fromEntries(FIELDS.map((c) => [c, draft.columns[c] ?? '']));
        if (draft.dateFormat !== initialDraft.dateFormat) body.dateFormat = draft.dateFormat;
        if (draft.timeZone !== initialDraft.timeZone) body.timeZone = draft.timeZone;
        if (draft.unit !== initialDraft.unit) body.unit = draft.unit;
        if (namesDirty) body.mapping = chosen;
      }
      return api<ImportView>(`/api/history-import/${job.id}/source`, { method: 'PUT', body });
    },
    onSuccess: refresh,
    onError: (e) => toast({ text: importError(t, e).message, tone: 'critical' }),
  });
  const rollback = useMutation({
    mutationFn: () => api<ImportView>(`/api/history-import/${job.id}/rollback`, { method: 'POST', body: {} }),
    onSuccess: () => {
      setConfirming(false);
      refresh();
    },
  });
  const again = useMutation({
    mutationFn: () =>
      api<ImportView>('/api/history-import/server', { method: 'POST', body: { server: job.instanceId } }),
    onSuccess: (view) => {
      refresh();
      void navigate({ search: { import: view.id } });
    },
    onError: (e) => toast({ text: importError(t, e).message, tone: 'critical' }),
  });
  const discard = useMutation({
    mutationFn: () => api(`/api/history-import/${job.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      void navigate({ search: {}, replace: true });
    },
    onError: (e) => toast({ text: importError(t, e).message, tone: 'critical' }),
  });
  const canDiscard =
    (job.status === 'ready' ||
      job.status === 'failed' ||
      job.status === 'rolledBack' ||
      job.status === 'setup') &&
    (job.added === 0 || job.status === 'rolledBack');
  const canRollBack =
    job.status === 'done' || (job.added > 0 && (job.status === 'paused' || job.status === 'failed'));
  const fresh = job.preview ? Math.max(0, job.preview.plays - job.preview.duplicates) : 0;
  const showNotes = !!job.preview && (job.status === 'ready' || job.status === 'failed');

  return (
    <>
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id="import-title"
            tabIndex={-1}
            className="min-w-0 break-words text-base font-semibold outline-none"
          >
            {sourceLine(t, job)}
          </h2>
          <Badge tone={TONE[job.status]}>{t(`history.status.${job.status}`)}</Badge>
          <span className="text-sm text-muted">{formatRelative(job.createdAt, i18n.language)}</span>
        </div>
        <Stage job={job} f={f} />
        {showNotes && job.preview ? <Notes preview={job.preview} /> : null}
        <div className="flex flex-wrap items-center gap-2">
          {dirty ? (
            <Button variant="primary" busy={save.isPending} onClick={() => save.mutate({})}>
              {save.isPending ? t('history.read.applying') : t('history.read.apply')}
            </Button>
          ) : job.status === 'ready' || job.status === 'paused' ? (
            <Button
              variant="primary"
              busy={act.isPending}
              disabled={job.status === 'ready' && fresh <= 0}
              onClick={() => act.mutate('start')}
            >
              {job.status === 'paused'
                ? t('history.progress.resume')
                : fresh > 0
                  ? t('history.preview.start', { count: fresh, n: f.n(fresh) })
                  : t('history.preview.nothingNew')}
            </Button>
          ) : null}
          {job.status === 'running' ? (
            <Button busy={act.isPending} onClick={() => act.mutate('pause')}>
              {t('history.progress.pause')}
            </Button>
          ) : null}
          {job.status === 'paused' && job.added > 0 ? (
            <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate('finish')}>
              {t('history.progress.finish')}
            </Button>
          ) : null}
          {job.status === 'scanning' ? (
            <Button busy={act.isPending} onClick={() => act.mutate('pause')}>
              {t('history.progress.stop')}
            </Button>
          ) : null}
          {job.status === 'done' ? (
            <Link
              to="/people"
              className="inline-flex min-h-9 items-center rounded-lg px-3.5 text-sm font-medium text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
            >
              {t('history.done.people')}
            </Link>
          ) : null}
          {canRollBack ? (
            <Button variant="danger" onClick={() => setConfirming(true)}>
              {t('history.done.rollback')}
            </Button>
          ) : null}
          {job.status === 'rolledBack' && job.source === 'server' ? (
            <Button variant="secondary" busy={again.isPending} onClick={() => again.mutate()}>
              {t('history.rolledBack.again')}
            </Button>
          ) : null}
          {canDiscard ? (
            <Button variant="ghost" busy={discard.isPending} onClick={() => discard.mutate()}>
              {job.status === 'rolledBack' ? t('history.rolledBack.forget') : t('history.preview.discard')}
            </Button>
          ) : null}
        </div>
        {job.status === 'paused' && job.added > 0 && !dirty ? (
          <p className="max-w-prose text-sm text-pretty text-muted">{t('history.progress.finishHint')}</p>
        ) : null}
        {dirty ? (
          <p className="max-w-prose text-sm text-pretty text-muted" role="status">
            {t('history.read.pending')}
          </p>
        ) : job.status === 'ready' && fresh <= 0 && job.preview && job.preview.plays > 0 ? (
          <p className="max-w-prose text-sm text-pretty text-muted">{t('history.preview.nothingNewHelp')}</p>
        ) : null}
        {save.error ? <InlineError {...importError(t, save.error)} /> : null}
      </Card>
      {job.editable &&
      job.source === 'file' &&
      (job.status === 'setup' || (job.sourceInfo?.headers?.length ?? 0) > 0 || job.sourceInfo?.tables) ? (
        <Reading
          job={job}
          draft={draft}
          setDraft={setDraft}
          f={f}
          onTable={(table) => save.mutate({ table })}
          dirty={dirty}
          busy={save.isPending}
          onApply={() => save.mutate({})}
        />
      ) : null}
      {job.editable &&
      ['ready', 'failed', 'setup'].includes(job.status) &&
      job.preview &&
      job.preview.plays > 0 ? (
        <Mapping job={job} chosen={chosen} setChosen={setChosen} />
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('history.rollback.title')}
        body={t('history.rollback.body', { count: job.added, n: f.n(job.added) })}
        confirmLabel={t('history.rollback.confirm')}
        danger
        busy={rollback.isPending}
        onConfirm={() => rollback.mutate()}
        error={rollback.error ? importError(t, rollback.error) : null}
      />
    </>
  );
}

/** The months in which most of the new plays fall, as one range: the smallest run of months holding four in five. */
function mostlyIn(months: Record<string, [number, number]>): [string, string] | null {
  const keys = Object.keys(months).sort();
  const total = keys.reduce((s, k) => s + months[k]![0], 0);
  if (total === 0) return null;
  let best: [number, number] = [0, keys.length - 1];
  for (let i = 0; i < keys.length; i++) {
    let sum = 0;
    for (let j = i; j < keys.length; j++) {
      sum += months[keys[j]!]![0];
      if (sum >= total * 0.8) {
        if (j - i < best[1] - best[0]) best = [i, j];
        break;
      }
    }
  }
  return [keys[best[0]]!, keys[best[1]]!];
}

/** What the import says now: reading, the preview, progress, the result or the reason it stopped. */
function Stage({ job, f }: { job: ImportDetail; f: Format }) {
  const { t } = useTranslation();
  const p = job.preview;
  const fresh = p ? Math.max(0, p.plays - p.duplicates) : 0;

  if (job.status === 'scanning')
    return (
      <div className="flex flex-col gap-2" role="status">
        <ProgressBar
          label={t('history.progress.label')}
          value={job.total ? job.cursor / job.total : 0}
          tone="accent"
        />
        <span className="text-sm text-muted">
          {job.total
            ? t('history.progress.reading', { done: f.n(job.cursor), total: f.n(job.total) })
            : t('history.progress.readingOpen', { done: f.n(job.cursor) })}
        </span>
      </div>
    );

  if (job.status === 'setup')
    return (
      <div className="flex flex-col gap-2" role="status">
        <p className="max-w-prose text-sm text-pretty">
          {job.error ? jobError(t, job.error) : t('history.read.table.help')}
        </p>
        {job.otherTables.length > 0 ? (
          <>
            <p className="max-w-prose text-sm text-pretty">
              {t('history.errors.splitTables', { tables: job.otherTables.join(', ') })}
            </p>
            <FitLink />
          </>
        ) : null}
      </div>
    );

  if (job.status === 'running' || job.status === 'paused') {
    // In plays, the unit of the headline: what was added and what was already there, of the plays in the preview.
    const handled = job.added + job.duplicates;
    const all = Math.max(handled, p?.plays ?? 0);
    return (
      <div className="flex flex-col gap-2" role="status">
        <ProgressBar
          label={t('history.progress.label')}
          value={all ? handled / all : 0}
          tone={job.status === 'paused' ? 'neutral' : 'accent'}
        />
        <span className="text-sm text-muted">
          {job.status === 'paused'
            ? t('history.progress.pausedPlays', {
                done: f.n(handled),
                total: f.n(all),
                added: f.n(job.added),
              })
            : t('history.progress.writingPlays', { done: f.n(handled), total: f.n(all) })}
        </span>
        <span className="text-sm text-muted">
          {t('history.progress.added', { added: f.n(job.added), duplicates: f.n(job.duplicates) })}
        </span>
      </div>
    );
  }

  if (job.status === 'rollingBack')
    return (
      <div className="flex flex-col gap-2" role="status">
        <ProgressBar label={t('history.progress.label')} value={0} tone="neutral" />
        <span className="text-sm text-muted">{t('history.progress.rollingBack')}</span>
      </div>
    );

  if (job.status === 'failed') {
    // Plays were written, so what failed is a roll-back: a failed read or write leaves nothing behind or pauses.
    const rollbackFailed = job.added > 0;
    return (
      <div className="flex flex-col gap-2">
        <InlineError
          message={
            rollbackFailed
              ? t('history.failed.titleRollback')
              : job.source === 'file'
                ? t('history.failed.titleFile')
                : t('history.failed.titleServer')
          }
          next={rollbackFailed ? t('history.failed.rollbackBody') : jobError(t, job.error)}
        />
        {job.added > 0 ? (
          <p className="text-sm text-muted">
            {t('history.failed.added', { count: job.added, n: f.n(job.added) })}
          </p>
        ) : null}
        {rollbackFailed && job.error ? <p className="text-sm text-muted">{jobError(t, job.error)}</p> : null}
        {job.error && NEEDS_CONVERTING.includes(job.error.code) ? (
          <>
            <p className="max-w-prose text-sm text-pretty text-muted">{t('history.errors.jqHelp')}</p>
            <code className="w-fit max-w-full overflow-x-auto rounded-md border border-border px-2 py-1 font-mono text-sm whitespace-pre">
              {job.error.code === 'jsonArray'
                ? "jq -c '.[]' export.json > plays.jsonl"
                : "jq -c '.LIST[]' export.json > plays.jsonl"}
            </code>
            <FitLink />
          </>
        ) : null}
      </div>
    );
  }

  if (job.status === 'rolledBack')
    return (
      <p className="max-w-prose text-sm text-pretty text-muted">
        {job.source === 'file' ? t('history.rolledBack.lineFile') : t('history.rolledBack.line')}
      </p>
    );

  if (job.status === 'done') {
    // Finished by hand before the end: how many of the plays in the preview were not imported.
    const early = Math.max(0, (p?.plays ?? 0) - job.added - job.duplicates);
    return (
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <Odometer text={f.n(job.added)} className={BIG_NUMBER} />
          <span className="text-base text-muted">{t('history.done.caption', { count: job.added })}</span>
        </div>
        <p className="max-w-prose text-sm text-pretty text-muted">
          {[
            job.duplicates > 0
              ? t('history.done.already', { count: job.duplicates, n: f.n(job.duplicates) })
              : null,
            job.skipped > 0 ? t('history.done.unread', { count: job.skipped, n: f.n(job.skipped) }) : null,
            early > 0 ? t('history.done.early', { count: early, n: f.n(early) }) : null,
            t('history.done.keeps'),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>
    );
  }

  // ready: the preview
  if (!p || p.plays === 0)
    return (
      <div className="flex flex-col gap-2">
        <InlineError message={t('history.preview.empty')} />
        {p && p.rows > 0 ? (
          <p className="max-w-prose text-sm text-pretty text-muted">{t('history.preview.mostlyLeftOut')}</p>
        ) : null}
      </div>
    );
  const range = mostlyIn(p.months);
  const finding = range
    ? [
        range[0] === range[1]
          ? t('history.preview.findingMonth', { month: f.monthLong(range[0]) })
          : t('history.preview.findingRange', { from: f.monthLong(range[0]), to: f.monthLong(range[1]) }),
        p.duplicates === 0
          ? t('history.preview.overlapNone')
          : t('history.preview.overlapSome', { count: p.duplicates, n: f.n(p.duplicates) }),
      ].join(' ')
    : null;
  const leftOut = Object.values(p.skipped).reduce<number>((s, n) => s + (n ?? 0), 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <Odometer text={f.n(fresh)} className={BIG_NUMBER} />
          <span className="text-base text-muted">{t('history.preview.caption', { count: fresh })}</span>
        </div>
        <p className="max-w-prose text-sm text-pretty text-muted">
          {p.firstAt && p.lastAt
            ? [
                t('history.preview.range', {
                  count: p.plays,
                  n: f.n(p.plays),
                  from: f.date(p.firstAt),
                  to: f.date(p.lastAt),
                }),
                fresh === 0
                  ? t('history.preview.dupAll', { count: p.plays })
                  : p.duplicates === 0
                    ? t('history.preview.fresh', { count: p.plays })
                    : t('history.preview.dup', { count: p.duplicates, n: f.n(p.duplicates) }),
              ].join(' ')
            : null}
        </p>
        {leftOut > p.plays ? (
          <p className="max-w-prose text-sm text-pretty text-warning">{t('history.preview.mostlyLeftOut')}</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted">{t('history.preview.chart')}</span>
        <Columns
          height={170}
          legend
          format={f.n}
          label={t('history.preview.chart')}
          data={Object.keys(p.months)
            .sort()
            .map((m) => ({
              key: m,
              label: f.monthShort(m),
              parts: [
                { tone: 'accent' as const, value: p.months[m]![0], label: t('history.preview.new') },
                {
                  tone: 'neutral' as const,
                  value: p.months[m]![1],
                  label: t('history.preview.already'),
                  hatched: true,
                },
              ],
            }))}
        />
        {finding ? <p className="max-w-prose text-sm text-pretty">{finding}</p> : null}
        {job.source === 'server' ? (
          <p className="max-w-prose text-xs text-pretty text-muted">{t('history.preview.serverTimes')}</p>
        ) : null}
      </div>
    </div>
  );
}

/** What is left out and what stays unknown: the preview's honest footnotes. */
function Notes({ preview: p }: { preview: Preview }) {
  const { t } = useTranslation();
  const f = useFormat();
  const skipped = Object.values(p.skipped).reduce<number>((s, n) => s + (n ?? 0), 0);
  const ignored = Object.entries(p.ignored).filter(([, n]) => (n ?? 0) > 0);
  return (
    <div className="flex flex-col gap-3">
      {p.plays > 0 ? (
        <p className="max-w-prose text-sm text-pretty text-muted">
          {t('history.preview.fields', {
            plays: f.n(p.plays),
            playTime: f.n(p.fields.playTime),
            device: f.n(p.fields.device),
            delivery: f.n(p.fields.delivery),
          })}
        </p>
      ) : null}
      {skipped > 0 || ignored.length > 0 ? (
        <Disclosure title={t('history.skipped.title', { count: skipped, n: f.n(skipped) })}>
          <ul className="flex flex-col gap-1 text-sm text-muted">
            {Object.entries(p.skipped).map(([reason, n]) => (
              <li key={reason}>
                {f.n(n ?? 0)} × {t(`history.skipped.reason.${reason}`)}
              </li>
            ))}
            {p.skippedExamples.map((e) => (
              <li key={`${e.line}-${e.reason}`}>
                {t('history.skipped.line', {
                  line: f.n(e.line),
                  reason: t(`history.skipped.reason.${e.reason}`),
                })}
              </li>
            ))}
          </ul>
          {ignored.length > 0 ? (
            <p className="text-sm text-pretty text-muted">
              {t('history.skipped.ignored', {
                list: ignored.map(([c, n]) => `${c} (${f.n(n ?? 0)})`).join(', '),
              })}
            </p>
          ) : null}
        </Disclosure>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------- how it is read

/**
 * How the file is read: the table of a database, which column is which field, how dates are written and in which
 * zone, and in what unit the play times are. Changes are drafts until the preview is updated; the first rows are
 * shown as they were read, so a wrong choice shows at once.
 */
function Reading({
  job,
  draft,
  setDraft,
  f,
  onTable,
  dirty,
  busy,
  onApply,
}: {
  job: ImportDetail;
  draft: Draft;
  setDraft: (d: Draft) => void;
  f: Format;
  onTable: (table: string) => void;
  /** Something was changed and is not applied yet. */
  dirty: boolean;
  busy: boolean;
  onApply: () => void;
}) {
  const { t } = useTranslation();
  const info = job.sourceInfo;
  const headers = info?.headers ?? [];
  const p = job.preview;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const columnOptions: Array<[string, string]> = [
    ['', t('history.read.columns.none')],
    ...headers.map((h): [string, string] => [h, h]),
  ];
  // Right under the controls that were changed, clear of the bottom bar of a phone.
  const update = (
    <div className="flex scroll-mb-28 flex-col gap-2">
      <div>
        <Button variant="primary" busy={busy} onClick={onApply}>
          {busy ? t('history.read.applying') : t('history.read.apply')}
        </Button>
      </div>
      <p className="max-w-prose text-sm text-pretty text-muted" role="status">
        {t('history.read.pending')}
      </p>
    </div>
  );
  const fieldSelect = (field: string) => (
    <Select
      key={field}
      label={`${t(`history.read.field.${field}`)}${REQUIRED.includes(field) ? ` (${t('history.read.columns.required')})` : ''}`}
      value={draft.columns[field] ?? ''}
      onChange={(v) => {
        const columns = { ...draft.columns };
        if (v) columns[field] = v;
        else delete columns[field];
        set({ columns });
      }}
      options={columnOptions}
    />
  );
  // Folded only when everything needed was found AND rows were read; open when the person has to look.
  const matched = FIELDS.filter((c) => draft.columns[c]);
  const missing = REQUIRED.filter((c) => !draft.columns[c]);
  // Every column was found, yet no row gave a play: the times (almost always the dates) were not understood.
  const timesUnread = !!p && missing.length === 0 && p.plays === 0 && p.rows > 0;
  const shownUnread = !dirty && !!p && p.timeExamples.length > 0;
  const open = job.status === 'setup' || missing.length > 0 || timesUnread || shownUnread || dirty;
  const names = matched.map((c) => t(`history.read.field.${c}`));
  const verdict =
    missing.length > 0
      ? t('history.read.needsPick')
      : timesUnread
        ? t('history.read.timesUnread')
        : shownUnread
          ? t('history.read.someUnread')
          : t('history.read.looksRight');
  const summary = (
    <span className="flex min-w-0 items-start justify-between gap-3 text-left">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium text-pretty">{verdict}</span>
        <span className="text-pretty text-muted">
          {t('history.read.summary', {
            list:
              names.length > 4
                ? t('history.read.more', { list: names.slice(0, 4).join(', '), n: names.length - 4 })
                : names.join(', '),
            date: t(`history.read.dateShort.${draft.dateFormat}`),
            zone: draft.timeZone || 'UTC',
          })}
        </span>
      </span>
      <span className="shrink-0 font-medium text-accent underline underline-offset-2">
        {t('history.read.change')}
      </span>
    </span>
  );
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{t('history.read.title')}</h2>
        <p className="max-w-prose text-sm text-pretty text-muted">
          {timesUnread
            ? t('history.read.introTimes')
            : job.status === 'setup'
              ? t('history.read.introSetup')
              : t('history.read.introReady')}
        </p>
      </div>
      {info?.tables ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('history.read.table.title')}</h3>
          <p className="max-w-prose text-sm text-pretty text-muted">{t('history.read.table.help')}</p>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {info.tables.map((tb) => (
              <li key={tb.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
                <div className="flex min-w-0 flex-1 basis-56 flex-col">
                  <span className="break-all font-medium">{tb.name}</span>
                  <span className="text-sm text-pretty text-muted">
                    {t('history.read.table.rows', { count: tb.rows, n: f.n(tb.rows) })}
                    {' · '}
                    {tb.readable
                      ? t('history.read.table.columns', {
                          list: `${tb.columns.slice(0, 8).join(', ')}${tb.columns.length > 8 ? ', …' : ''}`,
                        })
                      : t('history.read.table.unreadable')}
                  </span>
                </div>
                <Button
                  variant="secondary"
                  disabled={!tb.readable || job.options.table === tb.name}
                  onClick={() => onTable(tb.name)}
                >
                  {job.options.table === tb.name
                    ? t('history.read.table.current')
                    : t('history.read.table.use')}
                </Button>
              </li>
            ))}
          </ul>
          {info.tablesMore ? <p className="text-sm text-muted">{t('history.read.table.more')}</p> : null}
        </div>
      ) : null}
      {headers.length > 0 || (!info?.tables && job.status === 'setup') ? (
        <p className="max-w-prose text-sm text-pretty text-muted">
          {headers.length > 0
            ? t('history.read.found', { list: headers.join(', ') })
            : t('history.read.foundNone')}
        </p>
      ) : null}
      {headers.length > 0 ? (
        <Disclosure row defaultOpen={open} title={summary}>
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-2">
              <h3 className="text-sm font-medium">{t('history.read.columns.title')}</h3>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {FIELDS.filter((c) => !RARE.includes(c)).map(fieldSelect)}
              </div>
              <Disclosure
                defaultOpen={RARE.some((c) => draft.columns[c])}
                title={t('history.read.moreFields')}
              >
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">{RARE.map(fieldSelect)}</div>
              </Disclosure>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Select
                label={t('history.read.date.title')}
                value={draft.dateFormat}
                onChange={(v) => set({ dateFormat: v })}
                options={DATE_FORMATS.map((d): [string, string] => [d, t(`history.read.date.${d}`)])}
              />
              <Select
                label={t('history.read.unit.label')}
                value={draft.unit}
                onChange={(v) => set({ unit: v })}
                options={UNITS.map((u): [string, string] => [u, t(`history.read.unit.${u}`)])}
              />
              {shownUnread && p ? (
                <p className="max-w-prose text-sm text-pretty text-warning sm:col-span-2" role="status">
                  {t('history.read.date.unread', { list: p.timeExamples.join(', ') })}{' '}
                  {t('history.read.date.unreadHint')}
                </p>
              ) : null}
              <div className="min-w-0 sm:col-span-2">
                <TextField
                  label={t('history.read.zone.label')}
                  help={t('history.read.zone.help')}
                  value={draft.timeZone}
                  placeholder="UTC"
                  list="history-zones"
                  autoComplete="off"
                  onChange={(e) => set({ timeZone: e.target.value.trim() })}
                />
                <datalist id="history-zones">
                  {ZONES.map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </div>
            </div>
            {dirty ? update : null}
          </div>
        </Disclosure>
      ) : null}
      {p && p.sample.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('history.read.sample.title')}</h3>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="block w-full text-left text-sm sm:table">
              <thead className="hidden text-muted sm:table-header-group">
                <tr>
                  <th className="px-3 py-2 font-medium">{t('history.read.sample.written')}</th>
                  <th className="px-3 py-2 font-medium">{t('history.read.sample.read')}</th>
                  <th className="px-3 py-2 font-medium">{t('history.read.sample.user')}</th>
                  <th className="px-3 py-2 font-medium">{t('history.read.sample.titleCol')}</th>
                </tr>
              </thead>
              <tbody className="block divide-y divide-border sm:table-row-group">
                {p.sample.map((s) => (
                  <tr key={s.line} className="block px-3 py-2 sm:table-row sm:p-0">
                    <td className="block break-words tabular-nums sm:table-cell sm:px-3 sm:py-2">
                      <span className="text-muted sm:hidden">{t('history.read.sample.written')}: </span>
                      {s.raw}
                    </td>
                    <td className="block break-words font-medium tabular-nums sm:table-cell sm:px-3 sm:py-2 sm:font-normal">
                      <span className="font-normal text-muted sm:hidden">
                        {t('history.read.sample.read')}:{' '}
                      </span>
                      {f.dateTimeUtc(s.startedAt)}
                    </td>
                    <td className="block break-words sm:table-cell sm:px-3 sm:py-2">
                      <span className="text-muted sm:hidden">{t('history.read.sample.user')}: </span>
                      {s.user}
                    </td>
                    <td className="block break-words sm:table-cell sm:px-3 sm:py-2">
                      <span className="text-muted sm:hidden">{t('history.read.sample.titleCol')}: </span>
                      {s.subtitle ? `${s.title} · ${s.subtitle}` : s.title}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

// ----------------------------------------------------------------- mapping

/** Who the names in the source are: each goes to an account of the server. A change is applied together, then the counts follow. */
function Mapping({
  job,
  chosen,
  setChosen,
}: {
  job: ImportDetail;
  chosen: Record<string, string>;
  setChosen: (c: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const f = useFormat();
  const [all, setAll] = useState(false);
  const server = job.serverName ?? job.instanceId;
  const shown = all ? job.users : job.users.slice(0, FIRST_NAMES);
  const options = [
    { value: '', label: t('history.people.auto') },
    ...job.accounts.map((a) => ({ value: a.name, label: a.name })),
  ];
  const fresh = job.users.filter((u) => u.target.kind === 'new').length;
  const noneMatch = fresh === job.users.length && job.users.length > 0 && job.accounts.length > 0;
  // Two names that differ only in case are likely one person; they are not joined for the person.
  const pair = useMemo(() => {
    const seen = new Map<string, string>();
    for (const u of job.users) {
      const key = u.name.toLowerCase();
      const other = seen.get(key);
      if (other !== undefined) return [other, u.name] as const;
      seen.set(key, u.name);
    }
    return null;
  }, [job.users]);
  const describe = (u: ImportDetail['users'][number]) => {
    const target =
      u.target.kind === 'same'
        ? t('history.people.same')
        : u.target.kind === 'new'
          ? t('history.people.new')
          : u.target.kind === 'caseMatch'
            ? t('history.people.caseMatch', { account: u.target.account })
            : job.remembered.includes(u.name)
              ? t('history.people.remembered', { account: u.target.account })
              : t('history.people.mapped', { account: u.target.account });
    return u.target.person ? `${target} · ${t('history.people.person', { name: u.target.person })}` : target;
  };

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('history.people.title')}</h2>
      <p className="max-w-prose text-sm text-pretty text-muted">{t('history.people.intro', { server })}</p>
      {noneMatch ? (
        <p className="max-w-prose text-sm text-pretty text-warning" role="status">
          {t('history.people.allNew', { n: f.n(job.users.length), server })}
        </p>
      ) : fresh > 0 && job.accounts.length > 0 ? (
        <p className="max-w-prose text-sm text-pretty text-muted">
          {t('history.people.someNew', { count: fresh, n: f.n(fresh), server })}
        </p>
      ) : null}
      {pair ? (
        <p className="max-w-prose text-sm text-pretty text-muted">
          {t('history.people.likePair', { a: pair[0], b: pair[1] })}
        </p>
      ) : null}
      <ul className="divide-y divide-border border-t border-border">
        {shown.map((u) => (
          <li key={u.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
            <div className="flex min-w-0 flex-1 basis-56 flex-col">
              <span className="break-words font-medium">{u.name}</span>
              <span className="text-sm text-pretty text-muted">
                {t('history.people.plays', { count: u.plays, n: f.n(u.plays) })} · {describe(u)}
              </span>
            </div>
            <MenuSelect
              hideLabel
              label={t('history.people.mapTo', { name: u.name })}
              value={chosen[u.name] ?? ''}
              options={options}
              onChange={(v) => {
                const next = { ...chosen };
                if (v) next[u.name] = v;
                else delete next[u.name];
                setChosen(next);
              }}
              className="w-52"
            />
          </li>
        ))}
      </ul>
      {job.users.length > FIRST_NAMES ? (
        <div>
          <Button variant="ghost" onClick={() => setAll(!all)}>
            {all ? t('history.people.showLess') : t('history.people.showAll', { n: f.n(job.users.length) })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
