// Watching → Now: every stream that runs right now, how it reaches the player,
// why it is converted and what that costs, with the minutes of each play as a
// strip, and the two things an admin may do to a stream (message, end) behind
// a confirmation that shows what the viewer will see.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cleanMessage, MAX_MESSAGE_LENGTH, type ConvertReason, type PlayMethod } from '@wardarr/core';
import { useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { BarRow, SegmentBar, SessionTimeline, type Segment } from '../components/charts';
import { PageHeader } from '../components/dash';
import { Dialog, DialogFooter } from '../components/Dialog';
import { StreamCover } from '../components/Poster';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  InlineError,
  ProgressBar,
  Skeleton,
  TextField,
  useLoadError,
  type Tone,
} from '../components/ui';
import { api, ApiError } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatBitrate, formatClock, formatDuration, formatRelative } from '../lib/format';
import {
  codecName,
  factsOf,
  isConverted,
  METHODS,
  samplesOf,
  marksOf,
  summarize,
  type LiveAction,
  type LiveData,
  type LiveServer,
  type LiveSession,
  type TimelineFacts,
} from '../lib/live';

const QUERY = ['live'];

export function useLive() {
  return useQuery({
    queryKey: QUERY,
    queryFn: () => api<LiveData>('/api/streams/live'),
    // The server also says when streams change (see lib/events.ts); this is the safety net, as on Home.
    refetchInterval: 30_000,
  });
}

const methodOf = (s: LiveSession): PlayMethod =>
  s.playMethod ?? (s.transcoding ? 'videoTranscode' : 'directPlay');
const nowMinute = () => Math.floor(Date.now() / 60_000);

export function NowPage() {
  const { t, i18n } = useTranslation();
  const query = useLive();
  const failed = useLoadError(query);
  const data = query.data;
  const sum = data ? summarize(data.sessions) : null;
  const facts = sum?.total
    ? [
        t('live.facts.streams', { count: sum.total }),
        sum.converted ? t('live.facts.converted', { count: sum.converted }) : null,
        sum.kbps !== null ? t('live.facts.rate', { rate: formatBitrate(sum.kbps, i18n.language) }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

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
              <p key={s.id} className="text-sm text-warning">
                {t('live.servers.down', { name: s.name })}
              </p>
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
              <ul className="grid gap-4 xl:grid-cols-2">
                {data.sessions.map((s) => (
                  <SessionCard key={s.key} s={s} server={data.servers.find((x) => x.id === s.instanceId)} />
                ))}
              </ul>
            </>
          )}
          <ActionLog actions={data.actions} />
        </>
      ) : failed.error ? null : (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-36 rounded-[var(--radius-card)]" />
          <Skeleton className="h-96 rounded-[var(--radius-card)]" />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ finding

/** The page's answer in a sentence, the delivery mix it comes from, and what each server sends. */
function Finding({ data }: { data: LiveData }) {
  const { t, i18n } = useTranslation();
  const sum = summarize(data.sessions);
  const sentences = [
    sum.buffering ? t('live.finding.buffering', { count: sum.buffering }) : null,
    sum.converted === 0
      ? t('live.finding.direct', { count: sum.total })
      : t('live.finding.converted', { count: sum.converted, total: sum.total }),
    sum.converted > 0
      ? sum.reasons.length
        ? t('live.finding.why', {
            reasons: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
              sum.reasons.slice(0, 3).map((r) => t(`live.reason.${r}`)),
            ),
          })
        : t('live.finding.whyUnknown')
      : null,
  ].filter(Boolean);

  const mix = new Map<PlayMethod, number>();
  for (const s of data.sessions) mix.set(methodOf(s), (mix.get(methodOf(s)) ?? 0) + 1);
  const segments: Segment[] = METHODS.map((m) => ({
    key: m,
    label: t(`ui.library.method.${m}`),
    value: mix.get(m) ?? 0,
    tone: m === 'audioTranscode' || m === 'videoTranscode' ? 'warning' : 'accent',
    shade: { directPlay: 0.4, directStream: 0.75, audioTranscode: 0.6, videoTranscode: 1 }[m],
  }));
  const servers = data.servers.filter((s) => s.streams > 0);
  const top = Math.max(1, ...servers.map((s) => s.kbps ?? 0));

  return (
    <Card className="flex flex-col gap-4">
      <p className="max-w-3xl text-lg font-medium text-pretty">{sentences.join(' ')}</p>
      <SegmentBar tall segments={segments} label={t('live.title')} />
      {servers.length ? (
        <div className="flex flex-col gap-3" role="group" aria-label={t('live.servers.label')}>
          {servers.map((s, i) => (
            <BarRow
              key={s.id}
              delay={i * 0.05}
              label={`${s.name} · ${t('live.servers.streams', { count: s.streams })}`}
              value={s.kbps ?? 0}
              max={top}
              tone="accent"
              display={
                s.kbps === null
                  ? t('live.servers.noRate')
                  : t('live.servers.rateFrom', {
                      rate: formatBitrate(s.kbps, i18n.language),
                      from: s.kbpsFrom,
                      count: s.streams,
                    })
              }
            />
          ))}
        </div>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------ session

const STATE_TONE: Record<LiveSession['state'], Tone> = {
  playing: 'ok',
  paused: 'neutral',
  buffering: 'critical',
};

function SessionCard({ s, server }: { s: LiveSession; server?: LiveServer }) {
  const { t, i18n } = useTranslation();
  const [control, setControl] = useState<'message' | 'end' | null>(null);
  const method = methodOf(s);
  const converted = isConverted(s);
  const pct = Math.round(Math.max(0, Math.min(1, s.progress)) * 100);
  const who = [s.user, s.device ?? s.client].filter(Boolean).join(' · ');
  const meta = [
    s.client && s.device && s.client !== s.device
      ? [s.client, s.appVersion].filter(Boolean).join(' ')
      : s.appVersion,
    s.platform,
    s.remote === undefined ? null : t(s.remote ? 'live.where.remote' : 'live.where.local'),
    s.address ? t('live.where.address', { address: s.address }) : null,
    s.library,
    s.instanceName,
  ].filter(Boolean);

  return (
    <Card as="li" className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <StreamCover url={s.artwork} mediaType={s.mediaType} className="w-14" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={STATE_TONE[s.state]}>{t(`live.state.${s.state}`)}</Badge>
            <Badge tone={converted ? 'warning' : 'neutral'}>{t(`ui.library.method.${method}`)}</Badge>
          </div>
          <h3 className="line-clamp-2 font-medium [overflow-wrap:anywhere]">
            {s.title}
            {s.subtitle ? <span className="font-normal text-muted"> · {s.subtitle}</span> : null}
          </h3>
          <p className="text-sm [overflow-wrap:anywhere]">{who}</p>
          {meta.length ? (
            <p className="text-xs text-muted [overflow-wrap:anywhere]">{meta.join(' · ')}</p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <ProgressBar value={s.progress} tone={s.state === 'paused' ? 'neutral' : 'accent'} label={s.title} />
        <p className="text-xs text-muted tabular-nums">
          {s.positionMs !== null && s.durationMs
            ? `${t('live.progress', {
                position: formatDuration(s.positionMs / 1000),
                duration: formatDuration(s.durationMs / 1000),
              })} · `
            : ''}
          {new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 }).format(
            pct / 100,
          )}
        </p>
      </div>

      <Delivery s={s} />
      <WhyAndCost s={s} converted={converted} method={method} />
      <Timeline s={s} />

      <Controls s={s} server={server} open={setControl} />
      {control ? <ControlDialog s={s} kind={control} onClose={() => setControl(null)} /> : null}
    </Card>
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
function Delivery({ s }: { s: LiveSession }) {
  const { t, i18n } = useTranslation();
  const method = methodOf(s);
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
    <div className="grid gap-4 text-sm sm:grid-cols-2">
      <section className="flex flex-col gap-1.5">
        <h4 className="text-xs font-medium tracking-wide text-muted uppercase">{t('live.delivery.file')}</h4>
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
        <h4 className="text-xs font-medium tracking-wide text-muted uppercase">{t('live.delivery.sent')}</h4>
        <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1">
          {method === 'directStream' ? (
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
    </div>
  );
}

const HDR = { hdr10: 'HDR10', 'hdr10+': 'HDR10+', dv: 'Dolby Vision', hlg: 'HLG' } as const;

/** Why a stream is converted, and what that asks of the server: only what the server said. */
function WhyAndCost({ s, converted, method }: { s: LiveSession; converted: boolean; method: PlayMethod }) {
  const { t, i18n } = useTranslation();
  const slow = s.speed !== undefined && s.speed < 1;
  const cost = [
    !converted ? t(method === 'directStream' ? 'live.cost.stream' : 'live.cost.direct') : null,
    converted
      ? s.hardware === undefined
        ? t('live.cost.unknownHardware', { server: s.instanceName })
        : t(s.hardware ? 'live.cost.hardware' : 'live.cost.software')
      : null,
    converted && s.speed !== undefined
      ? t(slow ? 'live.cost.slow' : 'live.cost.speed', {
          speed: new Intl.NumberFormat(i18n.language).format(s.speed),
        })
      : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-3 text-sm">
      {converted ? (
        <div className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium tracking-wide text-muted uppercase">{t('live.why.label')}</h4>
          {s.reasons?.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {s.reasons.map((r: ConvertReason) => (
                <li key={r} title={t(`live.reason.${r}`)}>
                  <Badge tone="warning">{t(`live.reasonShort.${r}`)}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">{t('live.why.unknown', { server: s.instanceName })}</p>
          )}
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <h4 className="text-xs font-medium tracking-wide text-muted uppercase">{t('live.cost.label')}</h4>
        <p className={slow ? 'text-critical' : 'text-muted'}>{cost.join(' ')}</p>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- timeline

function Timeline({ s }: { s: LiveSession }) {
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
      {s.state !== 'buffering' && !s.reportsBuffering ? (
        <p className="text-xs text-muted">{t('live.notReported.buffering', { server: s.instanceName })}</p>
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
          note={t('live.timeline.how')}
          startText={elapsed < 2 ? t('live.timeline.just') : t('live.timeline.ago', { minutes: elapsed })}
          endText={t('live.timeline.now')}
          noRateText={t('live.timeline.noRate')}
          format={(k) => formatBitrate(k, lang)}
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
  const canMessage = !!server?.canMessage;
  const canEnd = !!server?.canEnd;
  // One line says why, once: all the server can do is end, or nothing at all.
  const why =
    !canMessage && !canEnd
      ? t('live.control.noControl', { server: s.instanceName })
      : !canMessage
        ? t('live.control.noMessage', { server: s.instanceName })
        : !canEnd
          ? t('live.control.noEnd', { server: s.instanceName })
          : null;
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!canMessage} onClick={() => open('message')}>
          {t('live.control.message')}
        </Button>
        <Button variant="danger" disabled={!canEnd} onClick={() => open('end')}>
          {t('live.control.end')}
        </Button>
      </div>
      {why ? <p className="text-xs text-muted">{why}</p> : null}
    </div>
  );
}

function controlError(t: TFunction, err: unknown, server: string): { message: string } {
  if (err instanceof ApiError) {
    if (err.code === 'sessionGone') return { message: t('live.control.err.gone') };
    if (err.code === 'unsupported') return { message: t('live.control.err.unsupported', { server }) };
    if (err.code === 'tooManyRequests') return { message: t('live.control.err.rate') };
    if (err.code === 'invalidText' || err.code === 'invalidInput')
      return { message: t('live.control.err.text', { max: MAX_MESSAGE_LENGTH }) };
    if (err.code === 'controlFailed') {
      const kind = (err.details as { kind?: string } | undefined)?.kind;
      if (kind === 'unauthorized') return { message: t('live.control.err.unauthorized', { server }) };
      if (kind === 'unreachable' || kind === 'timeout')
        return { message: t('live.control.err.unreachable', { server }) };
      return { message: t('live.control.err.other', { server }) };
    }
    if (err.code === 'unreachable')
      return { message: t('live.control.err.unreachable', { server: 'Wardarr' }) };
  }
  return { message: t('live.control.err.other', { server }) };
}

/** What the viewer will see, drawn as the small card a player shows. */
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
      <p className="text-xs font-medium tracking-wide text-muted uppercase">
        {t('live.control.previewTitle', { user: s.user })}
      </p>
      <p className="text-muted">{lead}</p>
      {text ? (
        <p className="rounded-md bg-bg px-3 py-2 font-medium [overflow-wrap:anywhere] ring-1 ring-border">
          {text}
        </p>
      ) : kind === 'message' ? (
        <p className="text-muted">{t('live.control.previewEmpty')}</p>
      ) : null}
    </div>
  );
}

function ControlDialog({
  s,
  kind,
  onClose,
}: {
  s: LiveSession;
  kind: 'message' | 'end';
  onClose: () => void;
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
  const device = s.device ?? s.client ?? '';
  const params = { user: s.user, title: s.title, device, max: MAX_MESSAGE_LENGTH };
  const send = useMutation({
    mutationFn: () =>
      api(`/api/streams/sessions/${encodeURIComponent(s.instanceId)}/${encodeURIComponent(s.id)}/${kind}`, {
        method: 'POST',
        body:
          kind === 'message'
            ? { text: cleaned, confirm: true }
            : { reason: cleaned ?? undefined, confirm: true },
      }),
    onSuccess: () => {
      toast({ text: t(`live.control.sent.${kind}`, { user: s.user }) });
      onClose();
    },
    onError: (err) => setError(controlError(t, err, s.instanceName)),
    onSettled: () => void client.invalidateQueries({ queryKey: QUERY }),
  });
  const go = () => {
    setError(null);
    if (valid) send.mutate();
  };
  return (
    <Dialog
      open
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
        {error ? <InlineError message={error.message} /> : null}
        <DialogFooter className="sm:justify-end">
          <Button variant="ghost" onClick={onClose} data-autofocus={kind === 'end' ? true : undefined}>
            {t('ui.common.cancel')}
          </Button>
          <Button
            variant={kind === 'end' ? 'danger' : 'primary'}
            busy={send.isPending}
            disabled={!valid}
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

function ActionLog({ actions }: { actions: LiveAction[] }) {
  const { t, i18n } = useTranslation();
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('live.log.title')}</h2>
      {actions.length === 0 ? (
        <p className="text-sm text-muted">{t('live.log.empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {actions.map((a) => (
            <li key={a.id} className="flex flex-col gap-0.5 py-2 text-sm first:pt-0 last:pb-0">
              <span className="[overflow-wrap:anywhere]">
                {a.action === 'message'
                  ? t('live.log.message', { actor: a.actor, viewer: a.viewer, text: a.text ?? '' })
                  : a.text
                    ? t('live.log.endReason', { actor: a.actor, viewer: a.viewer, text: a.text })
                    : t('live.log.end', { actor: a.actor, viewer: a.viewer })}
              </span>
              <span className="text-xs text-muted [overflow-wrap:anywhere]">
                {[
                  formatRelative(a.at, i18n.language),
                  t('live.log.on', { title: a.title, server: a.instanceName }),
                  a.result === 'failed'
                    ? t('live.log.failed', {
                        why: t(
                          `live.log.kind.${a.error === 'unauthorized' || a.error === 'unreachable' || a.error === 'timeout' ? a.error : 'failed'}`,
                        ),
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
