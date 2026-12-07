// What a signal says and how its sessions are drawn, shared by the Signals page (what to look at now)
// and the Log (what happened): one sentence per detection, one way to name a place, one lane chart.
import type { RuleId } from '@wardarr/core';
import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Lanes, type LaneBar } from '../components/charts';

export type Confidence = 'low' | 'medium' | 'high';

export interface EvidencePlay {
  id: number;
  start: string;
  end: string;
  title: string;
  server: string | null;
  device: string | null;
  deviceId: number | null;
  asn: number | null;
  place: string;
  level: string;
  country: string | null;
  region: string | null;
  city: string | null;
  network: string | null;
}

/** What the sentence of a signal is made of: its detection, its numbers and the places at its two ends. */
export interface Sayable {
  rule: RuleId;
  evidence: {
    plays: Array<Pick<EvidencePlay, 'place' | 'city' | 'region' | 'country'>>;
    facts: Record<string, number | string | boolean | null>;
  };
}

const CLASSES = ['home', 'cgnat', 'hosting', 'outside', 'unrecorded'];

/** Names of places and countries in the reader's language; the database's own names for towns are English. */
export function useWords() {
  const { t, i18n } = useTranslation();
  return useMemo(() => {
    let regions: Intl.DisplayNames | null = null;
    try {
      regions = new Intl.DisplayNames([i18n.language], { type: 'region' });
    } catch {
      regions = null;
    }
    const country = (code: string | null): string => {
      if (!code) return t('signals.lane.unknown');
      try {
        return regions?.of(code) ?? code;
      } catch {
        return code;
      }
    };
    const place = (p: Pick<EvidencePlay, 'place' | 'city' | 'region' | 'country'>): string => {
      if (CLASSES.includes(p.place)) return t(`origins.classes.${p.place}.label`);
      const c = country(p.country);
      return p.city ? `${p.city}, ${c}` : p.region ? `${p.region}, ${c}` : c;
    };
    const stamp = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
    // A day the server stored as the end of a day in UTC is that day for everyone: not a day further east of UTC.
    const dayOnly = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' });
    const short = new Intl.DateTimeFormat(i18n.language, {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
    return {
      country,
      place,
      stamp: (iso: string) => stamp.format(new Date(iso)),
      day: (iso: string) => dayOnly.format(new Date(iso)),
      short: (iso: string) => short.format(new Date(iso)),
    };
  }, [t, i18n.language]);
}

export type Words = ReturnType<typeof useWords>;

export const ruleName = (t: TFunction, id: string) => t(`signals.rules.${id}.name`);
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** The sentence a signal is: made of its own facts, in words, with the numbers a person would check. */
export function summaryOf(t: TFunction, s: Sayable, w: Words): string {
  const f = s.evidence.facts;
  const plays = s.evidence.plays;
  const first = plays[0];
  const last = plays[plays.length - 1];
  const a = first ? w.place(first) : '';
  const b = last ? w.place(last) : '';
  switch (s.rule) {
    case 'impossibleTravel':
      return t('signals.summary.impossibleTravel', {
        a,
        b,
        minutes: num(f.gapMinutes),
        km: num(f.apartKm),
        speed: num(f.speedKmh),
        max: num(f.maxSpeedKmh),
      });
    case 'concurrentPlaces':
      return t('signals.summary.concurrentPlaces', {
        a,
        b,
        km: num(f.apartKm),
        minutes: num(f.overlapMinutes),
      });
    case 'concurrentStreams':
      return t('signals.summary.concurrentStreams', {
        peak: num(f.peak),
        minutes: num(f.minutes),
        limit: num(f.limit),
      });
    case 'deviceChurn':
      return t('signals.summary.deviceChurn', {
        count: num(f.newDevices),
        days: num(f.windowDays),
        limit: num(f.threshold),
      });
    case 'geography': {
      const reason = String(f.reason ?? 'deny');
      const named = (v: unknown) => (typeof v === 'string' ? v : '');
      const subject =
        reason === 'hosting'
          ? // The network and what names it (its AS number), once each: a log entry keeps neither.
            [...new Set([named(f.network), named(f.subject)].filter(Boolean))].join(', ')
          : reason === 'allow' || /^[A-Z]{2}$/.test(named(f.subject))
            ? named(f.subject) && w.country(named(f.subject))
            : named(f.subject);
      // A log entry's brief keeps no network and no town: its sentence says so in words, not with a name.
      return t(`signals.summary.geography.${reason}${subject ? '' : 'Bare'}`, {
        subject,
        plays: num(f.plays),
        days: num(f.days),
      });
    }
    case 'dormancy':
      return t('signals.summary.dormancy', { days: num(f.daysSince), limit: num(f.threshold) });
  }
}

export const confidenceText = (t: TFunction, c: Confidence) =>
  t('signals.confidence.label', { level: t(`signals.confidence.${c}`) });

/**
 * The exact sessions behind a signal: one lane per place (or device), and the same sessions as text.
 * Used by the evidence drawer of a signal and by the case file of the log, so both say it the same way.
 */
export function Sessions({ rule, plays }: { rule: RuleId; plays: EvidencePlay[] }) {
  const { t, i18n } = useTranslation();
  const w = useWords();
  const byDevice = rule === 'concurrentStreams' || rule === 'deviceChurn';
  const laneOf = (p: EvidencePlay) => (byDevice ? (p.device ?? w.place(p)) : p.place);
  const laneLabel = (p: EvidencePlay) => (byDevice ? (p.device ?? w.place(p)) : w.place(p));
  const lanes = [...new Map(plays.map((p) => [laneOf(p), laneLabel(p)])).entries()].map(([key, label]) => ({
    key,
    label,
  }));
  const sessionText = (p: EvidencePlay) =>
    t('signals.drawer.session', {
      title: p.title,
      where: [w.place(p), p.device ? t('signals.drawer.on', { device: p.device }) : null]
        .filter(Boolean)
        .join(' '),
      from: w.short(p.start),
      to: w.short(p.end),
    });
  const bars: LaneBar[] = plays.map((p) => ({
    key: String(p.id),
    lane: laneOf(p),
    start: Date.parse(p.start),
    end: Date.parse(p.end),
    readout: sessionText(p),
  }));
  if (plays.length === 0) return <p className="text-sm text-muted">{t('signals.drawer.noSessions')}</p>;
  return (
    <>
      <Lanes
        bars={bars}
        lanes={lanes}
        locale={i18n.language}
        caption={t('signals.drawer.lanesCaption')}
        label={`${t('signals.drawer.lanes', { by: byDevice ? t('signals.drawer.lanesDevice') : t('signals.drawer.lanesPlace') })}. ${t('signals.drawer.lanesHelp')}`}
      />
      <ul className="flex flex-col gap-1.5">
        {plays.map((p) => (
          <li key={p.id} className="text-sm text-pretty">
            {sessionText(p)}
          </li>
        ))}
      </ul>
    </>
  );
}
