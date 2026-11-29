// Warnings that Usenet clients (SABnzbd) write into their own warnings list.
//
// The adapter sends every entry of that list as a `health` signal with the
// original text. Signals with `data.clearable` come from a list the client
// can empty on request, which the issue offers as an action.
//
// The texts below are SABnzbd's English wording. SABnzbd translates its
// warnings, so the German wording is matched too.
import type { IssueAction, IssueItem, IssueRule, MatchedSignal, Msg, RuleContext } from '../types.js';

/** The first quoted value of a message, usually the job name. */
function firstQuoted(message: string): string | undefined {
  return /"([^"]+)"/.exec(message)?.[1] ?? /„([^“”"]+)[“”"]/.exec(message)?.[1];
}

function openInstance(ctx: RuleContext, instance: { id: string; name: string }): IssueAction[] {
  const href = ctx.webUrl(instance.id);
  return href
    ? [
        {
          id: 'open-instance',
          kind: 'openLink',
          class: 'safe',
          label: { key: 'issues.action.openInstance', params: { name: instance.name } },
          href,
        },
      ]
    : [];
}

/**
 * Empties the warnings list of the client, so warnings that were dealt with
 * stop showing up. Only offered when the signals say the list can be cleared.
 */
export function clearWarningsAction(matches: MatchedSignal<unknown>[]): IssueAction[] {
  const instances = new Map<string, { id: string; name: string }>();
  for (const m of matches)
    if (m.signal.data?.clearable === true) instances.set(m.signal.instance.id, m.signal.instance);
  const many = instances.size > 1;
  return [...instances.values()].map((instance) => ({
    id: many ? `clear-warnings-${instance.id}` : 'clear-warnings',
    kind: 'clearWarnings',
    class: 'risky',
    label: { key: 'issues.action.clearWarnings', params: { name: instance.name } },
    instanceId: instance.id,
    confirm: { key: 'issues.action.clearWarningsConfirm', params: { name: instance.name } },
  }));
}

const openGatekeeper: IssueAction = {
  id: 'open-gatekeeper',
  kind: 'openWardarr',
  class: 'safe',
  label: { key: 'issues.action.openGatekeeper' },
  href: '/gatekeeper',
};

const ENCRYPTED = /encrypted rar|verschlüsselte[rn]? rar|rar[- ]datei.*verschlüsselt/i;
const PAUSED = /^\s*(paused|pausiert)/i;

interface JobParams {
  job: string;
  paused: boolean;
}

/**
 * 'Aborted job "<name>" because of encrypted RAR file (if supplied, all
 * passwords were tried)' and the "Paused job" variant. Passworded releases
 * are almost always fakes or malware bait.
 */
export const usenetEncrypted: IssueRule<JobParams> = {
  id: 'usenet-encrypted',
  detect(signal) {
    if (signal.kind !== 'health' || !ENCRYPTED.test(signal.message)) return null;
    const job = firstQuoted(signal.message) ?? signal.message;
    return [{ key: signal.instance.id, params: { job, paused: PAUSED.test(signal.message) } }];
  },
  build(matches, ctx) {
    const instance = matches[0]!.signal.instance;
    const jobs = new Map<string, JobParams>();
    for (const m of matches) if (!jobs.has(m.params.job)) jobs.set(m.params.job, m.params);
    const count = jobs.size;
    const paused = [...jobs.values()].some((j) => j.paused);
    return {
      severity: paused ? 'warning' : 'info',
      title: { key: 'issues.usenetEncrypted.title', params: { count, instance: instance.name } },
      affected: { key: 'issues.usenetEncrypted.affected', params: { count } },
      explanation: {
        key: paused ? 'issues.usenetEncrypted.explanationPaused' : 'issues.usenetEncrypted.explanation',
        params: { instance: instance.name },
      },
      fix: {
        key: paused ? 'issues.usenetEncrypted.fixPaused' : 'issues.usenetEncrypted.fix',
        params: { instance: instance.name },
      },
      items: [...jobs.values()].map((j): IssueItem => ({
        label: j.job,
        instanceId: instance.id,
        info: { key: j.paused ? 'issues.usenetEncrypted.itemPaused' : 'issues.usenetEncrypted.itemAborted' },
      })),
      actions: [openGatekeeper, ...openInstance(ctx, instance), ...clearWarningsAction(matches)],
    };
  },
};

const TOO_MANY = /too many connections|zu viele verbindungen/i;
const SERVER = /server\s+\[?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i;

interface ServerParams {
  server: string | null;
}

/**
 * "Server <host> reported: 502 Too many connections." and "Too many
 * connections to server <host>". The account allows fewer connections than
 * the client opens, or another client uses the same account.
 */
export const usenetTooManyConnections: IssueRule<ServerParams> = {
  id: 'usenet-connections',
  detect(signal) {
    if (signal.kind !== 'health' || !TOO_MANY.test(signal.message)) return null;
    const server = SERVER.exec(signal.message)?.[1]?.toLowerCase() ?? null;
    return [{ key: `${signal.instance.id}:${server ?? '*'}`, params: { server } }];
  },
  build(matches, ctx) {
    const instance = matches[0]!.signal.instance;
    const server = matches[0]!.params.server;
    const href = ctx.webUrl(instance.id, { kind: 'settings', id: 'servers' });
    const title: Msg = server
      ? { key: 'issues.usenetConnections.title', params: { server } }
      : { key: 'issues.usenetConnections.titleUnknown', params: { instance: instance.name } };
    const fix: Msg = server
      ? { key: 'issues.usenetConnections.fix', params: { instance: instance.name, server } }
      : { key: 'issues.usenetConnections.fixUnknown', params: { instance: instance.name } };
    return {
      severity: 'warning',
      title,
      affected: { key: 'issues.common.instances', params: { instances: instance.name } },
      explanation: { key: 'issues.usenetConnections.explanation', params: { instance: instance.name } },
      fix,
      actions: [
        ...(href
          ? [
              {
                id: 'open-servers',
                kind: 'openLink' as const,
                class: 'safe' as const,
                label: { key: 'issues.action.openServers', params: { name: instance.name } },
                href,
              },
            ]
          : openInstance(ctx, instance)),
        ...clearWarningsAction(matches),
      ],
    };
  },
};

const UNWANTED = /unwanted extension|unerwünschte (?:dateierweiterung|endung)/i;

interface UnwantedParams {
  job: string;
  file: string | null;
}

/**
 * 'In "<job>" unwanted extension in RAR file. Unwanted file is <file>': the
 * block list (often set up through Gatekeeper) did its job.
 */
export const usenetUnwantedExtension: IssueRule<UnwantedParams> = {
  id: 'usenet-unwanted-extension',
  detect(signal) {
    if (signal.kind !== 'health') return null;
    const origin = typeof signal.data?.origin === 'string' ? signal.data.origin : '';
    if (!UNWANTED.test(signal.message) && !/^assembler\.py/.test(origin)) return null;
    const quoted = [...signal.message.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const job = quoted[0] ?? signal.message;
    const tail = /unwanted file is\s+(.+?)\s*$/is.exec(signal.message)?.[1];
    const file = tail ?? (quoted.length > 1 ? quoted[quoted.length - 1]! : null);
    return [{ key: signal.instance.id, params: { job, file: file?.replace(/^"|"$/g, '') ?? null } }];
  },
  build(matches, ctx) {
    const instance = matches[0]!.signal.instance;
    const jobs = new Map<string, UnwantedParams>();
    for (const m of matches) if (!jobs.has(m.params.job)) jobs.set(m.params.job, m.params);
    const count = jobs.size;
    return {
      severity: 'info',
      title: { key: 'issues.usenetUnwanted.title', params: { count, instance: instance.name } },
      affected: { key: 'issues.usenetEncrypted.affected', params: { count } },
      explanation: { key: 'issues.usenetUnwanted.explanation', params: { instance: instance.name } },
      fix: { key: 'issues.usenetUnwanted.fix' },
      items: [...jobs.values()].map((j): IssueItem => ({
        label: j.job,
        instanceId: instance.id,
        ...(j.file ? { info: { key: 'issues.usenetUnwanted.item', params: { file: j.file } } } : {}),
      })),
      actions: [openGatekeeper, ...openInstance(ctx, instance), ...clearWarningsAction(matches)],
    };
  },
};
