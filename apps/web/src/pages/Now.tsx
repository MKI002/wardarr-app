// Watching → Now: every stream that runs right now. The page answers "is anyone
// having a bad time?" first, then shows each stream as one row (who, what,
// where, state, how it is delivered) with the file, the reasons for a conversion
// and the minutes of the play behind a fold, and the two things an admin may do
// to a stream (message, end) behind a confirmation that shows what the viewer
// will see.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  cleanMessage,
  isSessionId,
  MAX_MESSAGE_LENGTH,
  reportsBuffering,
  type ConvertReason,
  type PlayMethod,
} from '@wardarr/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { SessionTimeline, tint, useCalm } from '../components/charts';
import { PageHeader } from '../components/dash';
import { Dialog, DialogFooter } from '../components/Dialog';
import { StreamCover } from '../components/Poster';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Disclosure,
  EmptyState,
  InlineError,
  ProgressBar,
  SectionTitle,
  Skeleton,
  TextField,
  useLoadError,
} from '../components/ui';
import { api, ApiError } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBitrate, formatClock, formatDuration, formatRelative } from '../lib/format';
import {
  byTrouble,
  codecName,
  factsOf,
  isConverted,
  isSlow,
  marksOf,
  METHODS,
  reportedMethod,
  samplesOf,
  sayReasonsPartly,
  summarize,
  type LiveAction,
  type LiveData,
  type LiveServer,
  type LiveSession,
  type TimelineFacts,
} from '../lib/live';

const QUERY = ['live'];
/** The one line about reading the strips, which every strip points to. */
const HOW_ID = 'live-strip-how';
/** The answer at the top: where the focus goes when no row is left to take it. */
const HEADLINE_ID = 'live-headline';

export function useLive() {
  return useQuery({
    queryKey: QUERY,
    queryFn: () => api<LiveData>('/api/streams/live'),
    // The server also says when streams change (see lib/events.ts); this is the safety net, as on Home.
    refetchInterval: 30_000,
  });
}

const nowMinute = () => Math.floor(Date.now() / 60_000);
const cardId = (s: LiveSession) => `stream-${s.key.replace(/[^A-Za-z0-9_-]/g, '-')}`;
const titleId = (s: LiveSession) => `${cardId(s)}-title`;

export function NowPage() {
  const { t } = useTranslation();
  const query = useLive();
  const failed = useLoadError(query);
  const data = query.data;
  const sum = data ? summarize(data.sessions) : null;
  // The dialog lives here, not in the row: a stream that ends while it is open takes its row away,
  // and the dialog (with what was typed) must stay.
  const [control, setControl] = useState<{ id: number; s: LiveSession; kind: 'message' | 'end' } | null>(
    null,
  );
  const [controlOpen, setControlOpen] = useState(false);
  const opened = useRef(0);
  const ended = useRef(false);
  const latest = useRef<LiveData | undefined>(undefined);
  useEffect(() => {
    latest.current = data;
  });
  const openControl = (s: LiveSession, kind: 'message' | 'end') => {
    ended.current = false;
    setControl({ id: ++opened.current, s, kind });
    setControlOpen(true);
  };
  /** After a stream was ended: the next row's title, else the answer at the top, never the page's top. */
  const afterEnd = () => {
    if (!ended.current || !control) return null;
    const all = byTrouble(latest.current?.sessions ?? []);
    const at = all.findIndex((x) => x.key === control.s.key);
    const rest = all.filter((x) => x.key !== control.s.key);
    const next = at < 0 ? rest[0] : (all[at + 1] ?? all[at - 1]);
    return (next && document.getElementById(titleId(next))) || document.getElementById(HEADLINE_ID);
  };
  const facts = sum?.total
    ? [
        t('live.facts.streams', { count: sum.total }),
        sum.converted ? t('live.facts.converted', { count: sum.converted }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  // The line on reading a strip sits with the first strip, not in the answer at the top.
  const firstStrip = data && byTrouble(data.sessions).find((x) => x.timeline.length > 0)?.key;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('live.title')} intro={t('live.intro')} eyebrow={facts} />
      {failed.error ? (
        <InlineError
          {...loadError(t, 'live.err.load', failed.error)}
          onRetry={() => void query.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {data ? (
        <>
          {data.servers
            .filter((s) => s.status === 'down')
            .map((s) => (
              <InlineError key={s.id} message={t('live.servers.down', { name: s.name })} />
            ))}
          {data.sessions.length === 0 ? (
            <Card>
              <EmptyState
                title={t('live.empty.title')}
                body={t('live.empty.body')}
                action={
                  <Link
                    to="/library"
                    className="inline-flex min-h-8 items-center rounded-lg px-2 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
                  >
                    {t('live.empty.link')}
                  </Link>
                }
              />
            </Card>
          ) : (
            <>
              <Finding data={data} />
              <Card className="!p-0">
                <ul className="divide-y divide-border">
                  {byTrouble(data.sessions).map((s) => (
                    <SessionRow
                      key={s.key}
                      s={s}
                      server={data.servers.find((x) => x.id === s.instanceId)}
                      first={s.key === firstStrip}
                      open={openControl}
                    />
                  ))}
                </ul>
              </Card>
            </>
          )}
          <ActionLog actions={data.actions} />
          {control ? (
            <ControlDialog
              key={control.id}
              s={control.s}
              kind={control.kind}
              open={controlOpen}
              gone={!data.sessions.some((x) => x.key === control.s.key)}
              onClose={() => setControlOpen(false)}
              onEnded={() => (ended.current = true)}
              focusOnClose={afterEnd}
            />
          ) : null}
        </>
      ) : failed.error ? null : (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-28 rounded-[var(--radius-card)]" />
          <Skeleton className="h-64 rounded-[var(--radius-card)]" />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ finding

/** Opens a stream's row, scrolls to it and puts the focus on its title. */
function useJump() {
  const calm = useCalm();
  return (s: LiveSession) => {
    const row = document.getElementById(cardId(s));
    if (!row) return;
    row.querySelector('details')?.setAttribute('open', '');
    row.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    document.getElementById(titleId(s))?.focus({ preventScroll: true });
  };
}

/** Streams somebody waits on, named, each a button that takes you to its row. */
function Named({ list, jump }: { list: LiveSession[]; jump: (s: LiveSession) => void }) {
  return (
    <>
      {list.map((s, i) => (
        <span key={s.key}>
          {i ? ', ' : ' '}
          <button
            type="button"
            onClick={() => jump(s)}
            className="rounded-sm text-accent underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
            style={{ textDecorationColor: tint('accent', 50) }}
          >
            {s.user} · {s.title}
          </button>
        </span>
      ))}
    </>
  );
}

/**
 * The answer to "is anyone having a bad time?", then how streams are delivered,
 * then what each server sends and cannot tell. A server that gives no sign of
 * a stall is named once, here, instead of on every stream.
 */
function Finding({ data }: { data: LiveData }) {
  const { t, i18n } = useTranslation();
  const jump = useJump();
  const sum = summarize(data.sessions);
  const list = (items: string[]) => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(items);
  const servers = data.servers.filter((s) => s.streams > 0);
  const blind = servers.filter((s) => !reportsBuffering(s.adapter));
  const seeing = servers.length > blind.length;

  const trouble: ReactNode[] = [];
  if (sum.waiting.length)
    trouble.push(
      <p key="w">
        {t('live.trouble.waiting', { count: sum.waiting.length })}
        <Named list={sum.waiting} jump={jump} />
      </p>,
    );
  if (sum.slow.length)
    trouble.push(
      <p key="s">
        {t('live.trouble.slow', { count: sum.slow.length })}
        <Named list={sum.slow} jump={jump} />
      </p>,
    );
  if (!trouble.length) {
    // A server that cannot see stalls cannot say there are none: name it, whoever else is asked.
    const names = (of: LiveServer[]) => list(of.map((x) => x.name));
    trouble.push(
      <p key="n">
        {!blind.length
          ? t('live.trouble.none')
          : seeing
            ? t('live.trouble.noneMixed', {
                seeing: names(servers.filter((x) => reportsBuffering(x.adapter))),
                blind: names(blind),
              })
            : t('live.trouble.noneBlind', { servers: names(blind), count: blind.length })}
      </p>,
    );
  }

  const delivery = [
    sum.converted === 0 && sum.unknown === 0
      ? t('live.finding.direct', { count: sum.total })
      : sum.converted === 0
        ? sum.direct
          ? t('live.finding.someDirect', { count: sum.direct, total: sum.total })
          : null
        : t('live.finding.converted', { count: sum.converted, total: sum.total }),
    sum.converted > 0
      ? sum.reasons.length
        ? [
            t('live.finding.why', {
              reasons: list(sum.reasons.slice(0, 3).map((r) => t(`live.reason.${r}`))),
            }),
            sum.unexplained ? t('live.finding.unexplained', { count: sum.unexplained }) : null,
          ]
            .filter(Boolean)
            .join(' ')
        : t('live.finding.whyUnknown')
      : null,
    sum.unknown > 0 ? t('live.finding.unknown', { count: sum.unknown }) : null,
    // What each server sends, and which one cannot see a stall: one short line, not a list.
    ...servers.map((x) =>
      [
        x.kbps === null
          ? t('live.servers.noRate', { name: x.name })
          : t('live.servers.rate', {
              name: x.name,
              rate: formatBitrate(x.kbps, i18n.language),
              from: x.kbpsFrom,
              count: x.streams,
            }),
        !reportsBuffering(x.adapter) ? t('live.servers.blind', { name: x.name }) : null,
      ]
        .filter(Boolean)
        .join(' '),
    ),
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Card className="flex flex-col gap-2">
      <div
        id={HEADLINE_ID}
        tabIndex={-1}
        className="flex max-w-3xl flex-col gap-1 text-lg font-medium text-pretty outline-none"
      >
        {trouble}
      </div>
      <p className="max-w-3xl text-sm text-pretty text-muted">{delivery}</p>
    </Card>
  );
}

// ------------------------------------------------------------------ session

function SessionRow({
  s,
  server,
  first,
  open,
}: {
  s: LiveSession;
  server?: LiveServer;
  /** The first strip on the page carries the line on how to read them. */
  first: boolean;
  open: (s: LiveSession, kind: 'message' | 'end') => void;
}) {
  const { t, i18n } = useTranslation();
  const method = reportedMethod(s);
  const converted = isConverted(s);
  const who = [s.user, s.device ?? s.client].filter(Boolean).join(' · ');
  const meta = [
    s.client && s.device && s.client !== s.device
      ? [s.client, s.appVersion].filter(Boolean).join(' ')
      : s.appVersion,
    s.platform,
    s.remote === undefined ? null : t(s.remote ? 'live.where.remote' : 'live.where.local'),
    // A fingerprint ("h:…") only tells plays apart; it is not an address, so it is not shown as one.
    s.address && !s.address.startsWith('h:') ? t('live.where.address', { address: s.address }) : null,
    s.library,
    s.instanceName,
  ].filter(Boolean);
  const position =
    s.positionMs !== null && s.durationMs
      ? t('live.progress', {
          position: formatDuration(s.positionMs / 1000),
          duration: formatDuration(s.durationMs / 1000),
        })
      : new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 }).format(
          Math.max(0, Math.min(1, s.progress)),
        );

  return (
    <li id={cardId(s)} className="flex scroll-mt-20 flex-col gap-3 px-5 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <StreamCover url={s.artwork} mediaType={s.mediaType} className="w-10 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p
                id={titleId(s)}
                tabIndex={-1}
                className="line-clamp-2 min-w-0 font-medium outline-none [overflow-wrap:anywhere]"
              >
                {s.title}
                {s.subtitle ? <span className="font-normal text-muted"> · {s.subtitle}</span> : null}
              </p>
              {s.state === 'paused' ? <Badge tone="neutral">{t('live.state.paused')}</Badge> : null}
              {s.state === 'buffering' ? <Badge tone="critical">{t('live.state.buffering')}</Badge> : null}
              {method ? <Badge tone="neutral">{t(`ui.library.method.${method}`)}</Badge> : null}
              {isSlow(s) ? <Badge tone="warning">{t('live.state.slow')}</Badge> : null}
            </div>
            <p className="text-sm [overflow-wrap:anywhere]">{who}</p>
            {meta.length ? (
              <p className="text-xs text-muted [overflow-wrap:anywhere]">{meta.join(' · ')}</p>
            ) : null}
          </div>
        </div>
        <Controls s={s} server={server} open={(kind) => open(s, kind)} />
      </div>

      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <ProgressBar
            value={s.progress}
            tone={s.state === 'paused' ? 'neutral' : 'accent'}
            label={s.title}
          />
        </div>
        <p className="shrink-0 text-xs text-muted tabular-nums">{position}</p>
      </div>

      <Disclosure title={t('live.details')} defaultOpen={s.state === 'buffering' || isSlow(s)}>
        <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Delivery s={s} method={method} />
          {converted ? <WhyAndCost s={s} /> : null}
        </div>
        <Timeline s={s} howto={first} />
      </Disclosure>
    </li>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

/** The file on one side, what the player gets on the other. A detail the server did not say is left out, never zero. */
function Delivery({ s, method }: { s: LiveSession; method: PlayMethod | null }) {
  const { t, i18n } = useTranslation();
  const hdr = s.hdr ? HDR[s.hdr] : null;
  const video = [codecName(s.videoCodec), s.resolution, hdr].filter(Boolean).join(' · ');
  const audio = [
    codecName(s.audioCodec),
    s.audioChannels ? t('live.delivery.audioChannels', { count: s.audioChannels }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const sentVideo =
    method === 'videoTranscode'
      ? [codecName(s.videoCodecOut), s.tonemapped ? t('live.delivery.tonemapped') : null]
          .filter(Boolean)
          .join(' · ') || t('ui.library.method.videoTranscode')
      : t('live.delivery.unchanged');
  const sentAudio =
    method === 'videoTranscode' || method === 'audioTranscode'
      ? s.audioCodecOut
        ? codecName(s.audioCodecOut)
        : method === 'audioTranscode'
          ? t('ui.library.method.audioTranscode')
          : t('live.delivery.unchanged')
      : t('live.delivery.unchanged');
  const known = !!(video || audio || s.container);
  return (
    <>
      <section className="flex flex-col gap-1.5">
        <p className="font-medium">{t('live.delivery.file')}</p>
        {known ? (
          <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1">
            {s.container ? <Row label={t('live.delivery.container')}>{s.container.toUpperCase()}</Row> : null}
            {video ? <Row label={t('live.delivery.video')}>{video}</Row> : null}
            {audio ? <Row label={t('live.delivery.audio')}>{audio}</Row> : null}
            {s.sourceKbps ? (
              <Row label={t('live.delivery.bitrate')}>{formatBitrate(s.sourceKbps, i18n.language)}</Row>
            ) : null}
          </dl>
        ) : (
          <p className="text-muted">{t('live.delivery.unknown', { server: s.instanceName })}</p>
        )}
      </section>
      <section className="flex flex-col gap-1.5">
        <p className="font-medium">{t('live.delivery.sent')}</p>
        <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1">
          {method === null ? null : method === 'directStream' ? (
            <Row label={t('live.delivery.container')}>{t('live.delivery.same')}</Row>
          ) : (
            <>
              <Row label={t('live.delivery.video')}>{sentVideo}</Row>
              <Row label={t('live.delivery.audio')}>{sentAudio}</Row>
            </>
          )}
          {s.subtitles ? (
            <Row label={t('live.delivery.subtitles')}>{t(`live.subtitles.${s.subtitles}`)}</Row>
          ) : null}
          <Row label={t('live.delivery.bitrate')}>
            {s.targetKbps ? (
              formatBitrate(s.targetKbps, i18n.language)
            ) : (
              <span className="text-muted">{t('live.notReported.bitrate', { server: s.instanceName })}</span>
            )}
          </Row>
        </dl>
      </section>
    </>
  );
}

const HDR = { hdr10: 'HDR10', 'hdr10+': 'HDR10+', dv: 'Dolby Vision', hlg: 'HLG' } as const;

/** Why a stream is converted, and what that asks of the server: only what the server said. */
function WhyAndCost({ s }: { s: LiveSession }) {
  const { t, i18n } = useTranslation();
  const slow = isSlow(s);
  const cost = [
    s.hardware === undefined
      ? t('live.cost.unknownHardware', { server: s.instanceName })
      : t(s.hardware ? 'live.cost.hardware' : 'live.cost.software'),
    s.speed !== undefined
      ? t(slow ? 'live.cost.slow' : 'live.cost.speed', {
          speed: new Intl.NumberFormat(i18n.language).format(s.speed),
        })
      : null,
  ].filter(Boolean);
  return (
    <section className="flex flex-col gap-3 sm:col-span-2 lg:col-span-1">
      <div className="flex flex-col gap-1.5">
        <p className="font-medium">{t('live.why.label')}</p>
        {s.reasons?.length ? (
          <>
            <ul className="flex flex-wrap gap-1.5">
              {s.reasons.map((r: ConvertReason) => (
                <li key={r} title={t(`live.reason.${r}`)}>
                  <Badge tone="neutral">{t(`live.reasonShort.${r}`)}</Badge>
                </li>
              ))}
            </ul>
            {sayReasonsPartly(s.adapter) ? (
              <p className="text-xs text-muted">{t('live.reasonPartial', { server: s.instanceName })}</p>
            ) : null}
          </>
        ) : (
          <p className="text-muted">{t('live.why.unknown', { server: s.instanceName })}</p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="font-medium">{t('live.cost.label')}</p>
        <p className={slow ? 'text-warning' : 'text-muted'}>{cost.join(' ')}</p>
      </div>
    </section>
  );
}

// ----------------------------------------------------------------- timeline

function Timeline({ s, howto }: { s: LiveSession; howto: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const samples = samplesOf(s.timeline);
  const end = nowMinute();
  const facts = factsOf(samples);
  const clock = (minute: number) => formatClock(minute * 60_000, lang);
  const name = (m: PlayMethod | null) => (m ? t(`ui.library.method.${m}`) : '');
  const first = samples[0]?.minute ?? end;
  const elapsed = Math.max(0, end - first);
  const finding = timelineFinding(t, lang, facts, elapsed, clock);
  const marks = marksOf(samples).map((m) => ({
    minute: m.minute,
    kind: m.kind,
    label: t(`live.timeline.mark.${m.kind}`, {
      time: clock(m.minute),
      from: name(m.from ?? null),
      to: name(m.to ?? null),
    }),
  }));
  const describe = (c: { minute: number; kbps: number | null; state: number; method: number | null }) => {
    const time = clock(c.minute);
    if (c.state === 1) return t('live.timeline.minute.paused', { time });
    return t(c.state === 2 ? 'live.timeline.minute.buffering' : 'live.timeline.minute.playing', {
      time,
      rate: c.kbps ? formatBitrate(c.kbps, lang) : t('live.timeline.minute.noRate'),
      method: c.method !== null ? name(METHODS[c.method] ?? null) : t('live.timeline.minute.noMethod'),
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-pretty">{finding}</p>
      {howto && samples.length ? (
        <p id={HOW_ID} className="max-w-3xl text-xs text-muted">
          {t('live.timeline.how')}
        </p>
      ) : null}
      {samples.length ? (
        <SessionTimeline
          samples={s.timeline.map(([minute, kbps, state, method]) => ({
            minute,
            kbps,
            state: state === 2 ? 2 : state === 1 ? 1 : 0,
            method,
          }))}
          endMinute={end}
          label={t('live.timeline.label', { finding })}
          describe={describe}
          marks={marks}
          describedBy={howto ? HOW_ID : undefined}
          startText={
            elapsed < 2
              ? t('live.timeline.just')
              : elapsed < 120
                ? t('live.timeline.ago', { minutes: elapsed })
                : t('live.timeline.agoHours', {
                    hours: new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(
                      Math.round(elapsed / 6) / 10,
                    ),
                  })
          }
          endText={t('live.timeline.now')}
          noRateText={t('live.timeline.noRate')}
          format={(k) => formatBitrate(k, lang)}
          methodLabels={METHODS.map((m) => t(`ui.library.method.${m}`))}
          pausedLabel={t('live.state.paused')}
          bufferingLabel={t('live.state.buffering')}
        />
      ) : null}
    </div>
  );
}

/** At most two findings, the one a person would want first: a stall, a switch, a pause, else how steady it was. */
function timelineFinding(
  t: TFunction,
  lang: string,
  f: TimelineFacts,
  elapsed: number,
  clock: (minute: number) => string,
): string {
  if (f.minutes < 3) return t('live.timeline.young');
  const method = (m: PlayMethod | null) => (m ? t(`ui.library.method.${m}`) : '');
  const last = f.switches.at(-1);
  const parts = [
    f.bufferingMinutes
      ? t('live.timeline.buffering', { count: f.bufferingMinutes, time: clock(f.firstBuffering!) })
      : null,
    f.switches.length === 1 && last
      ? t('live.timeline.switched', {
          from: method(last.from!),
          to: method(last.to!),
          time: clock(last.minute),
        })
      : last
        ? t('live.timeline.switchedMore', {
            count: f.switches.length,
            time: clock(last.minute),
            to: method(last.to!),
          })
        : null,
    f.pausedMinutes >= 2 ? t('live.timeline.paused', { count: f.pausedMinutes }) : null,
  ].filter((p): p is string => !!p);
  if (parts.length) return parts.slice(0, 2).join(' ');
  return f.hasRate && f.typicalKbps
    ? t('live.timeline.steady', {
        minutes: Math.max(elapsed, f.minutes),
        rate: formatBitrate(f.typicalKbps, lang),
      })
    : t('live.timeline.steadyNoRate', { minutes: Math.max(elapsed, f.minutes) });
}

// ------------------------------------------------------------------ control

function Controls({
  s,
  server,
  open,
}: {
  s: LiveSession;
  server?: LiveServer;
  open: (kind: 'message' | 'end') => void;
}) {
  const { t } = useTranslation();
  const addressable = isSessionId(s.id);
  const reachable = s.controllable !== false;
  const canMessage = !!server?.canMessage && addressable && reachable;
  const canEnd = !!server?.canEnd && addressable && reachable;
  // One line says why, once: the id is unsafe, the player ignores commands, or the server cannot do it.
  const why = !addressable
    ? t('live.control.noId')
    : !reachable
      ? t('live.control.noRemote')
      : !server?.canMessage && !server?.canEnd
        ? t('live.control.noControl', { server: s.instanceName })
        : !server?.canMessage
          ? t('live.control.noMessage', { server: s.instanceName })
          : !server?.canEnd
            ? t('live.control.noEnd', { server: s.instanceName })
            : null;
  const whyId = `why-${cardId(s)}`;
  // aria-disabled, not disabled: the button stays reachable by keyboard and reads out its reason.
  const off =
    'aria-disabled:cursor-not-allowed aria-disabled:bg-surface-2 aria-disabled:text-muted aria-disabled:hover:bg-surface-2';
  return (
    <div className="flex shrink-0 flex-col gap-2 sm:items-end">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className={off}
          aria-disabled={!canMessage || undefined}
          aria-describedby={!canMessage && why ? whyId : undefined}
          onClick={() => canMessage && open('message')}
        >
          {t('live.control.message')}
        </Button>
        <Button
          className={off}
          aria-disabled={!canEnd || undefined}
          aria-describedby={!canEnd && why ? whyId : undefined}
          onClick={() => canEnd && open('end')}
        >
          {t('live.control.end')}
        </Button>
      </div>
      {why ? (
        <p id={whyId} className="text-xs text-muted sm:max-w-56 sm:text-right">
          {why}
        </p>
      ) : null}
    </div>
  );
}

function controlError(t: TFunction, err: unknown, server: string): { message: string } {
  if (err instanceof ApiError) {
    if (err.code === 'sessionGone') return { message: t('live.control.err.gone') };
    if (err.code === 'sessionChanged') return { message: t('live.control.err.changed') };
    if (err.code === 'actionRunning') return { message: t('live.control.err.running') };
    if (err.code === 'notControllable') return { message: t('live.control.err.notControllable') };
    if (err.code === 'unsupported') return { message: t('live.control.err.unsupported', { server }) };
    if (err.code === 'tooManyRequests') return { message: t('live.control.err.rate') };
    if (err.code === 'invalidText' || err.code === 'invalidInput')
      return { message: t('live.control.err.text', { max: MAX_MESSAGE_LENGTH }) };
    if (err.code === 'controlFailed') {
      const details = err.details as { kind?: string; partial?: boolean; sent?: boolean } | undefined;
      if (details?.partial) return { message: t('live.control.err.partial', { server }) };
      if (details?.kind === 'unauthorized')
        return { message: t('live.control.err.unauthorized', { server }) };
      // The server could not be asked at all: nothing was sent. A timeout may have been sent.
      if (details?.sent === false) return { message: t('live.control.err.notSent', { server }) };
      if (details?.kind === 'timeout') return { message: t('live.control.err.timeout', { server }) };
      if (details?.kind === 'unreachable') return { message: t('live.control.err.unreachable', { server }) };
      return { message: t('live.control.err.other', { server }) };
    }
    if (err.code === 'unreachable')
      return { message: t('live.control.err.unreachable', { server: 'Wardarr' }) };
  }
  return { message: t('live.control.err.other', { server }) };
}

/** What the viewer will see, drawn as the small card a player shows: Wardarr's name, then the text. */
function ViewerPreview({
  s,
  kind,
  text,
  plex,
}: {
  s: LiveSession;
  kind: 'message' | 'end';
  text: string | null;
  plex: boolean;
}) {
  const { t } = useTranslation();
  const lead =
    kind === 'message'
      ? t('live.control.previewMessage')
      : text
        ? plex
          ? t('live.control.previewPlex')
          : t('live.control.previewReason')
        : t('live.control.previewStop', { user: s.user });
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface-2 p-3 text-sm">
      <p className="text-xs font-medium text-muted">{t('live.control.previewTitle', { user: s.user })}</p>
      <p className="text-muted">{lead}</p>
      {text ? (
        <div className="flex flex-col gap-0.5 rounded-md bg-bg px-3 py-2 ring-1 ring-border">
          {plex ? null : <p className="text-xs font-semibold">Wardarr</p>}
          <p className="font-medium [overflow-wrap:anywhere]">{text}</p>
        </div>
      ) : kind === 'message' ? (
        <p className="text-muted">{t('live.control.previewEmpty')}</p>
      ) : null}
    </div>
  );
}

function ControlDialog({
  s,
  kind,
  open,
  gone,
  onClose,
  onEnded,
  focusOnClose,
}: {
  /** The stream as it was when the dialog opened; it does not change while this is open. */
  s: LiveSession;
  kind: 'message' | 'end';
  open: boolean;
  /** The stream is no longer reported. */
  gone: boolean;
  onClose: () => void;
  onEnded: () => void;
  focusOnClose: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useQueryClient();
  const [text, setText] = useState('');
  const [error, setError] = useState<{ message: string } | null>(null);
  const cleaned = cleanMessage(text);
  // A message needs text; a reason is optional, but if it is typed it must be sendable.
  const filled = text.trim() !== '';
  const valid = kind === 'message' ? cleaned !== null : !filled || cleaned !== null;
  const device = s.device ?? s.client ?? t('live.control.thePlayer');
  const params = { user: s.user, title: s.title, device, max: MAX_MESSAGE_LENGTH };
  const send = useMutation({
    mutationFn: () =>
      api(`/api/streams/sessions/${encodeURIComponent(s.instanceId)}/${encodeURIComponent(s.id)}/${kind}`, {
        method: 'POST',
        body: {
          ...(kind === 'message' ? { text: cleaned } : { reason: cleaned ?? undefined }),
          confirm: true,
          // The server only acts if the player still plays what this dialog named.
          expectedTitle: s.title,
          expectedUser: s.user,
          expectedSubtitle: s.subtitle ?? null,
          expectedStartedAt: s.startedAt,
        },
      }),
    onSuccess: () => {
      if (kind === 'end') onEnded();
      toast({ text: t(`live.control.sent.${kind}`, { user: s.user, server: s.instanceName }) });
      onClose();
    },
    onError: (err) => setError(controlError(t, err, s.instanceName)),
    onSettled: () => void client.invalidateQueries({ queryKey: QUERY }),
  });
  const go = () => {
    // Enter and a click can arrive together: one command per confirmation.
    if (send.isPending || gone) return;
    setError(null);
    if (valid) send.mutate();
  };
  return (
    <Dialog
      open={open}
      focusOnClose={focusOnClose}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t(kind === 'message' ? 'live.control.messageTitle' : 'live.control.endTitle', params)}
      description={t(kind === 'message' ? 'live.control.messageBody' : 'live.control.endBody', params)}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          // Enter in the reason field must never end a stream; the red button does.
          if (kind === 'message') go();
        }}
      >
        <TextField
          label={t(kind === 'message' ? 'live.control.messageLabel' : 'live.control.reasonLabel')}
          help={t(kind === 'message' ? 'live.control.messageHelp' : 'live.control.reasonHelp', params)}
          error={filled && cleaned === null ? t('live.control.err.text', params) : undefined}
          value={text}
          maxLength={MAX_MESSAGE_LENGTH}
          autoComplete="off"
          data-autofocus={kind === 'message' ? true : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
        <ViewerPreview s={s} kind={kind} text={cleaned} plex={s.adapter === 'plex'} />
        {gone && !send.isSuccess ? (
          <InlineError message={t('live.control.err.ended')} />
        ) : error ? (
          <InlineError message={error.message} />
        ) : null}
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" onClick={onClose} data-autofocus={kind === 'end' ? true : undefined}>
            {t('ui.common.cancel')}
          </Button>
          <Button
            variant={kind === 'end' ? 'danger' : 'primary'}
            busy={send.isPending}
            disabled={!valid || gone}
            onClick={go}
          >
            {t(kind === 'message' ? 'live.control.messageConfirm' : 'live.control.endConfirm')}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------- log

/** The latest actions, and on request the last fifty: who did what to whom, and what came of it. */
function ActionLog({ actions }: { actions: LiveAction[] }) {
  const { t, i18n } = useTranslation();
  const [more, setMore] = useState(false);
  const all = useQuery({
    queryKey: [...QUERY, 'actions'],
    queryFn: () => api<{ actions: LiveAction[] }>('/api/streams/actions?limit=50'),
    enabled: more,
  });
  const shown = more && all.data ? all.data.actions : actions;
  // Nothing was ever done: no card for it.
  if (shown.length === 0) return null;
  return (
    <Card className="flex flex-col gap-3">
      <SectionTitle>{t('live.log.title')}</SectionTitle>
      <ul className="-mt-3 flex flex-col divide-y divide-border">
        {shown.map((a) => (
          <li key={a.id} className="flex flex-col gap-0.5 py-2 text-sm first:pt-0 last:pb-0">
            <span className="[overflow-wrap:anywhere]">
              {a.action === 'message'
                ? t('live.log.message', { actor: a.actor, viewer: a.viewer, text: a.text ?? '' })
                : a.text
                  ? t('live.log.endReason', { actor: a.actor, viewer: a.viewer, text: a.text })
                  : t('live.log.end', { actor: a.actor, viewer: a.viewer })}
            </span>
            <span className="text-xs text-muted [overflow-wrap:anywhere]">
              <time dateTime={a.at} title={new Date(a.at).toLocaleString(i18n.language)}>
                {formatRelative(a.at, i18n.language)}
              </time>
              {' · '}
              {t('live.log.on', { title: a.title, server: a.instanceName })}
              {a.result === 'failed'
                ? ` · ${t(a.partial ? 'live.log.partial' : 'live.log.failed', {
                    why: t(
                      `live.log.kind.${a.error === 'unauthorized' || a.error === 'unreachable' || a.error === 'timeout' ? a.error : 'failed'}`,
                    ),
                  })}`
                : ''}
            </span>
          </li>
        ))}
      </ul>
      {!more && actions.length >= 10 ? (
        <div>
          <Button variant="ghost" onClick={() => setMore(true)}>
            {t('live.log.more')}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
