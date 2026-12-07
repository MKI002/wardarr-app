// Settings → API reference: every endpoint of the read API, read from the OpenAPI document the server serves.
// It only shows. Nothing here sends a request with a key, and no key is ever held in the browser: the commands
// are written to be run in a shell, with the key in $WARDARR_KEY.
import { useQuery } from '@tanstack/react-query';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { CodeLine } from './CodeLine';
import { PageBar, SectionRule } from './dash';
import { buttonClass, Disclosure, InlineError, Skeleton, useLoadError } from './ui';

export const GUIDE_URL = 'https://github.com/MKI002/wardarr-app/blob/main/docs/guide/api.md';
const DOCUMENT = '/api/v1/openapi.json';

interface Schema {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  description?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

interface Parameter {
  name: string;
  in: 'path' | 'query';
  required: boolean;
  description?: string;
  schema: Schema;
}

interface Operation {
  operationId: string;
  summary: string;
  description?: string;
  deprecated?: boolean;
  parameters?: Parameter[];
  responses: Record<string, { description: string; content?: { 'application/json': { schema: Schema } } }>;
  'x-wardarr-scope': string | null;
  'x-wardarr-cost': number;
}

interface Doc {
  paths: Record<string, { get: Operation }>;
}

interface Field {
  path: string;
  type: string;
  nullable: boolean;
  note?: string;
}

/** The one schema inside `anyOf: [X, null]` or `type: [X, 'null']`, and whether null was allowed. */
function unwrap(s: Schema): { schema: Schema; nullable: boolean } {
  if (s.anyOf) {
    const rest = s.anyOf.filter((x) => x.type !== 'null');
    if (rest.length === 1)
      return { schema: { ...rest[0]!, description: s.description ?? rest[0]!.description }, nullable: true };
  }
  if (Array.isArray(s.type)) {
    const rest = s.type.filter((x) => x !== 'null');
    return {
      schema: { ...s, type: rest.length === 1 ? rest[0] : rest },
      nullable: rest.length < s.type.length,
    };
  }
  return { schema: s, nullable: false };
}

function typeOf(s: Schema): string {
  if (s.enum) return s.enum.map((v) => String(v)).join(' | ');
  if (s.format === 'date-time') return 'time';
  if (s.format === 'date') return 'date';
  if (s.type === 'array' && s.items) return `${typeOf(unwrap(s.items).schema)}[]`;
  return Array.isArray(s.type) ? s.type.join(' | ') : (s.type ?? 'object');
}

/** The fields of an answer, one line each, nested ones as `parent.child` and list items as `parent[]`. */
function fieldsOf(schema: Schema, prefix = '', out: Field[] = []): Field[] {
  const { schema: s, nullable } = unwrap(schema);
  if (s.type === 'object' && s.properties) {
    if (prefix && s.description) out.push({ path: prefix, type: 'object', nullable, note: s.description });
    for (const [name, child] of Object.entries(s.properties))
      fieldsOf(child, prefix ? `${prefix}.${name}` : name, out);
  } else if (s.type === 'array' && s.items && unwrap(s.items).schema.type === 'object') {
    if (s.description) out.push({ path: prefix, type: 'array', nullable, note: s.description });
    fieldsOf(s.items, `${prefix}[]`, out);
  } else {
    out.push({ path: prefix, type: typeOf(s), nullable, note: s.description });
  }
  return out;
}

const answerOf = (op: Operation): Schema | null => {
  const ok = op.responses['200']?.content?.['application/json'].schema;
  const data = ok?.properties?.data;
  if (!data) return null;
  return data.type === 'array' && data.items ? data.items : data;
};

/** The document marks code with backticks; here they become code, so no stray backticks show. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) =>
        i % 2 ? (
          <code key={i} className="font-mono">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

const firstSentence = (text: string) => text.split(/(?<=\.)\s/)[0] ?? text;

interface Entry {
  path: string;
  op: Operation;
}

export function ApiReferenceSection() {
  const { t, i18n } = useTranslation();
  const doc = useQuery({
    queryKey: ['api-reference'],
    queryFn: () => api<Doc>(DOCUMENT),
    staleTime: 300_000,
  });
  const failed = useLoadError(doc);
  const origin = window.location.origin;

  const entries: Entry[] = Object.entries(doc.data?.paths ?? {}).map(([path, item]) => ({
    path,
    op: item.get,
  }));
  // Endpoints any key may call first, then one group per scope, in the order the document lists them.
  const scopes = [...new Set(entries.map((e) => e.op['x-wardarr-scope']))].sort(
    (a, b) => (a === null ? -1 : 0) - (b === null ? -1 : 0),
  );
  const scopeLabel = (id: string | null) =>
    id === null
      ? t('apiKeys.ref.anyKey')
      : t(`apiKeys.scope.${id.split(':')[0]}.label`, { defaultValue: id });

  return (
    <div className="flex flex-col gap-4">
      <PageBar
        intro={t('apiKeys.ref.intro')}
        actions={
          <>
            <a
              href={GUIDE_URL}
              target="_blank"
              rel="noreferrer noopener"
              className={buttonClass('secondary')}
            >
              {t('apiKeys.ref.guide')}
            </a>
            <a href={DOCUMENT} target="_blank" rel="noreferrer noopener" className={buttonClass('secondary')}>
              {t('apiKeys.ref.document')}
            </a>
          </>
        }
      />
      <div className="flex max-w-3xl flex-col gap-2">
        <p className="text-sm">{t('apiKeys.ref.base')}</p>
        <CodeLine text={`${origin}/api/v1`} label={t('apiKeys.ref.baseLabel')} />
        <p className="text-xs text-muted">{t('apiKeys.ref.keyHelp')}</p>
        <CodeLine text="read -rs WARDARR_KEY; export WARDARR_KEY" label={t('apiKeys.ref.keyLabel')} />
        <p className="text-xs text-muted">
          {t('apiKeys.ref.errorsShape')}{' '}
          <a
            href={GUIDE_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {t('apiKeys.ref.guide')}
          </a>
        </p>
        {i18n.language.startsWith('en') ? null : (
          <p className="text-xs text-muted">{t('apiKeys.ref.english')}</p>
        )}
      </div>

      {failed.error ? (
        <InlineError
          {...loadError(t, 'apiKeys.ref.err', failed.error)}
          onRetry={() => void doc.refetch()}
          busy={failed.retrying}
        />
      ) : !doc.data ? (
        <Skeleton className="h-40 rounded-[var(--radius-card)]" />
      ) : (
        scopes.map((scope) => (
          <section key={scope ?? 'any'} aria-label={scopeLabel(scope)} className="flex flex-col gap-1">
            <SectionRule>{scopeLabel(scope)}</SectionRule>
            <ul className="flex flex-col divide-y divide-border rounded-[var(--radius-card)] border border-border bg-surface px-4 py-1 sm:px-5">
              {entries
                .filter((e) => e.op['x-wardarr-scope'] === scope)
                .map((e) => (
                  <li key={e.op.operationId} className="py-2">
                    <EndpointView entry={e} origin={origin} scopeLabel={scopeLabel} />
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function EndpointView({
  entry,
  origin,
  scopeLabel,
}: {
  entry: Entry;
  origin: string;
  scopeLabel: (id: string | null) => string;
}) {
  const { t } = useTranslation();
  const { op, path } = entry;
  const scope = op['x-wardarr-scope'];
  const params = op.parameters ?? [];
  const answer = answerOf(op);
  const fields = answer ? fieldsOf(answer) : [];
  const errors = Object.entries(op.responses).filter(([code]) => code !== '200');
  const shown = path.replace('/api/v1', '');
  // A path parameter takes an example id; query parameters are left to the reader.
  const url = `${origin}${path.replace(/\{[^}]+\}/g, '1')}`;
  const paged = params.some((p) => p.name === 'cursor');

  return (
    <Disclosure
      row
      title={
        <span className="flex min-w-0 flex-col gap-0.5 py-1 sm:flex-row sm:items-baseline sm:gap-3">
          <code className="font-mono text-sm font-medium break-all">GET {shown}</code>
          <span className="text-muted">
            <Rich text={op.summary} />
          </span>
        </span>
      }
    >
      <div className="flex flex-col gap-3 pb-2 text-sm">
        {op.description ? (
          <p className="max-w-3xl text-muted">
            <Rich text={op.description} />
          </p>
        ) : null}
        <p className="text-xs text-muted">
          {scope
            ? t('apiKeys.ref.needs', { name: scopeLabel(scope), id: scope })
            : t('apiKeys.ref.needsNone')}{' '}
          · {t('apiKeys.ref.cost', { count: op['x-wardarr-cost'] })}
          {op.deprecated ? ` · ${t('apiKeys.ref.deprecated')}` : ''}
        </p>

        <div className="flex flex-col gap-1">
          <p className="font-medium">{t('apiKeys.ref.example')}</p>
          <CodeLine
            text={`curl -H "Authorization: Bearer $WARDARR_KEY" "${url}"`}
            label={t('apiKeys.ref.exampleLabel', { path: shown })}
          />
        </div>

        {params.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="font-medium">{t('apiKeys.ref.params')}</p>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(8rem,auto)_1fr]">
              {params.map((p) => {
                const { schema } = unwrap(p.schema);
                const bits = [
                  p.in === 'path' ? t('apiKeys.ref.inPath') : null,
                  p.required ? t('apiKeys.ref.required') : null,
                  schema.default !== undefined
                    ? t('apiKeys.ref.default', { value: String(schema.default) })
                    : null,
                  // The description of a range already lists its values.
                  !p.description && schema.enum
                    ? t('apiKeys.ref.oneOf', { values: schema.enum.join(', ') })
                    : null,
                  // A description that already names the range is not said twice.
                  !p.description && schema.minimum !== undefined && schema.maximum !== undefined
                    ? t('apiKeys.ref.range', { min: schema.minimum, max: schema.maximum })
                    : null,
                ].filter(Boolean);
                return (
                  <Fragment key={p.name}>
                    <dt className="font-mono text-xs break-all">{p.name}</dt>
                    <dd className="text-xs text-muted">
                      {p.description ? <Rich text={p.description} /> : null}
                      {bits.length > 0 ? ` (${bits.join(', ')})` : ''}
                    </dd>
                  </Fragment>
                );
              })}
            </dl>
          </div>
        ) : null}

        {fields.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="font-medium">{paged ? t('apiKeys.ref.fieldsPaged') : t('apiKeys.ref.fields')}</p>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(10rem,auto)_1fr]">
              {fields.map((f) => (
                <Fragment key={f.path}>
                  <dt className="font-mono text-xs break-all">{f.path}</dt>
                  <dd className="text-xs text-muted">
                    <span className="font-mono">
                      {f.type}
                      {f.nullable ? ' | null' : ''}
                    </span>
                    {f.note ? (
                      <>
                        {' '}
                        <Rich text={f.note} />
                      </>
                    ) : null}
                  </dd>
                </Fragment>
              ))}
            </dl>
          </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <p className="font-medium">{t('apiKeys.ref.errors')}</p>
          <ul className="flex flex-col gap-1 text-xs text-muted">
            {errors.map(([code, r]) => (
              <li key={code}>
                <span className="font-mono text-text">{code}</span>{' '}
                <Rich text={firstSentence(r.description)} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Disclosure>
  );
}
