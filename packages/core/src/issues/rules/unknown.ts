// Catch-all for messages no catalog rule recognizes. Must be last.
//
// All unrecognized messages of one check (for SABnzbd: its whole warnings
// list) form one card per service type, so a client with many different
// warnings does not fill the page with cards that all say the same thing.
// The details list every original message.
import type { IssueRule } from '../types.js';
import { levelToSeverity, normalizeMessage, worstSeverity } from './helpers.js';
import { clearWarningsAction } from './usenet.js';

export const unknownMessage: IssueRule<Record<string, never>> = {
  id: 'unknown',
  detect(signal) {
    return [{ key: `${signal.instance.adapter}:${signal.source ?? signal.kind}`, params: {} }];
  },
  build(matches, ctx) {
    const first = matches[0]!.signal;
    const instances = [...new Map(matches.map((m) => [m.signal.instance.id, m.signal.instance])).values()];
    const href = ctx.webUrl(first.instance.id, { kind: 'system' });
    // Messages that differ only in names or numbers count as one kind.
    const count = new Set(matches.map((m) => normalizeMessage(m.signal.message))).size;
    return {
      severity: worstSeverity(matches.map((m) => levelToSeverity(m.signal.level))),
      title: {
        key: 'issues.unknown.title',
        params: { count, instances: instances.map((i) => i.name).join(', ') },
      },
      affected: {
        key: 'issues.common.instances',
        params: { instances: instances.map((i) => i.name).join(', ') },
      },
      explanation: { key: 'issues.unknown.explanation', params: { count } },
      fix: { key: 'issues.unknown.fix' },
      actions: [
        ...(href
          ? [
              {
                id: 'open-instance',
                kind: 'openLink' as const,
                class: 'safe' as const,
                label: { key: 'issues.action.openInstance', params: { name: first.instance.name } },
                href,
              },
            ]
          : []),
        ...(first.wikiUrl
          ? [
              {
                id: 'open-wiki',
                kind: 'openLink' as const,
                class: 'safe' as const,
                label: { key: 'issues.action.openWiki' },
                href: first.wikiUrl,
              },
            ]
          : []),
        ...clearWarningsAction(matches),
      ],
    };
  },
};
