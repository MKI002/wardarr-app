// What a rule would have done over the last days, in words: how often, how many matched, what a limit held
// back, what was left out, and the latest examples. The numbers come from the server's test, not the page's.
import type { AutomationTrigger } from '@wardarr/core';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Preview } from './model';

const stamp = (lang: string) =>
  new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function TestResult({ r, trigger }: { r: Preview; trigger: AutomationTrigger }) {
  const { t, i18n } = useTranslation();
  const when = stamp(i18n.language);
  const examples = useId();
  const streams = trigger === 'streamStarted';
  const confirmed = trigger === 'signalConfirmed';
  const lines = [
    r.looked === 0
      ? t(
          streams
            ? 'automations.test.nothingStreams'
            : confirmed
              ? 'automations.test.nothingConfirmed'
              : 'automations.test.nothing',
        )
      : t(
          streams
            ? 'automations.test.matchedStreams'
            : confirmed
              ? 'automations.test.matchedConfirmed'
              : 'automations.test.matchedSignals',
          {
            matched: r.matched,
            looked: r.looked,
          },
        ),
    r.held.cooldown > 0 ? t('automations.test.heldCooldown', { count: r.held.cooldown }) : null,
    r.held.ruleLimit > 0 ? t('automations.test.heldLimit', { count: r.held.ruleLimit }) : null,
    r.expected > 0 ? t('automations.test.expected', { count: r.expected }) : null,
    r.partial ? t('automations.test.partial', { from: when.format(new Date(r.coveredFrom)) }) : null,
    !r.partial && r.coveredDays < r.days ? t('automations.test.short', { count: r.coveredDays }) : null,
  ].filter(Boolean);
  return (
    <div className="flex max-w-3xl flex-col gap-1" role="status">
      <p className="text-sm font-medium">{t('automations.test.title', { days: r.days })}</p>
      <p className="text-base font-medium">
        {r.wouldFire === 0 ? t('automations.test.none') : t('automations.test.some', { count: r.wouldFire })}
      </p>
      <p className="text-sm text-pretty">{lines.join(' ')}</p>
      {r.samples.length > 0 ? (
        <p className="mt-1 text-sm text-muted" id={examples}>
          {t('automations.test.latest', { count: r.samples.length })}
        </p>
      ) : null}
      {r.samples.length > 0 ? (
        <ul
          className="flex flex-col gap-0.5 pl-4 text-sm text-muted"
          style={{ listStyle: 'disc' }}
          aria-labelledby={examples}
        >
          {r.samples.map((s, i) => (
            <li key={`${s.at}:${i}`}>
              {s.cause.kind === 'stream'
                ? t('automations.test.exampleStream', {
                    when: when.format(new Date(s.at)),
                    person: s.person?.name ?? String(s.cause.user ?? ''),
                    title: String(s.cause.title ?? ''),
                  })
                : confirmed
                  ? t('automations.test.exampleConfirmed', {
                      when: when.format(new Date(s.at)),
                      person: s.person?.name ?? '',
                      signal: t(`signals.rules.${String(s.cause.rule)}.name`),
                    })
                  : t('automations.test.exampleSignal', {
                      when: when.format(new Date(s.at)),
                      person: s.person?.name ?? '',
                      signal: t(`signals.rules.${String(s.cause.rule)}.name`),
                      confidence: t(`signals.confidence.${String(s.cause.confidence)}`).toLowerCase(),
                    })}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-sm text-muted text-pretty">{t('automations.test.scope')}</p>
    </div>
  );
}
