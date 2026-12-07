// The violations log: what the record is made of, as pure functions the server and the page share.
//
// Signals (feature 12) keep the state of each pattern: one row, updated in place. The log keeps what
// happened to it: an append-only list of events (raised, decided, noted, ended) that nothing rewrites.
// An event is small (a few hundred bytes); only a decision to confirm carries a full copy of the
// evidence, because that is the record somebody acts on.
import type { Confidence, RuleId, SignalEvidence, SignalStatus } from '../signals/types.js';

/** What can happen, in the order a case usually goes. */
export const EVENT_KINDS = [
  'raised',
  'again',
  'ended',
  'status',
  'note',
  'exception',
  'settings',
  'export',
  'action',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** The groups the page filters by: each is a set of kinds (and, for the last two, one decision). */
export const GROUPS = [
  'all',
  'decisions',
  'confirmed',
  'expected',
  'detections',
  'notes',
  'changes',
] as const;
export type Group = (typeof GROUPS)[number];

export const GROUP_KINDS: Record<Group, { kinds: readonly EventKind[] | null; to?: SignalStatus }> = {
  all: { kinds: null },
  decisions: { kinds: ['status'] },
  confirmed: { kinds: ['status'], to: 'confirmed' },
  expected: { kinds: ['status'], to: 'expected' },
  detections: { kinds: ['raised', 'again', 'ended'] },
  notes: { kinds: ['note'] },
  // What an admin or an automation changed about how detection works, or took out of Wardarr.
  changes: { kinds: ['exception', 'settings', 'export', 'action'] },
};

/** What a mark on the timeline means. Only detections and decisions are drawn; the rest is in the list. */
export const MARKS = ['raised', 'acknowledged', 'confirmed', 'expected', 'reopened'] as const;
export type Mark = (typeof MARKS)[number];

/** The mark an event is drawn as, or null for an event that is not on the timeline. */
export function markOf(kind: EventKind, to: SignalStatus | null): Mark | null {
  if (kind === 'raised' || kind === 'again') return 'raised';
  if (kind !== 'status' || !to) return null;
  return to === 'new' ? 'reopened' : to;
}

/** The longest note, as in Signals. */
export const MAX_NOTE = 500;
/** The most rows one export holds; it says so when it stopped there. */
export const MAX_EXPORT_ROWS = 20_000;
/** Days events are kept before they are folded into months: bounds of the setting. */
export const KEEP_DAYS = { min: 90, max: 3650, default: 730 } as const;
/** Days a confirmed case is kept; 0 keeps it until the person is forgotten. */
export const CONFIRMED_DAYS = { min: 0, max: 7300, default: 0 } as const;
/** Months of the rolled-up counts that are kept. */
export const ROLLUP_MONTHS = 60;

export interface LogSettings {
  keepDays: number;
  confirmedDays: number;
}

export function normalizeLogSettings(raw: unknown): LogSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const whole = (v: unknown, d: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d));
  const confirmed = whole(r.confirmedDays, CONFIRMED_DAYS.default, 0, CONFIRMED_DAYS.max);
  const keepDays = whole(r.keepDays, KEEP_DAYS.default, KEEP_DAYS.min, KEEP_DAYS.max);
  return {
    keepDays,
    // A confirmed case is kept at least as long as everything else (a shorter time would change nothing),
    // or until the person is forgotten (0).
    confirmedDays: confirmed === 0 ? 0 : Math.max(confirmed, keepDays),
  };
}

/**
 * What a row of the list says about a signal, small enough to keep for every event: the numbers its
 * sentence is made of, and the two ends of it (first and last place) as far as a country or a kind of
 * place (home, hosting, ...). It holds no address, no session title, no town, no region and no network
 * (not its name, not its AS number): those are only in the sessions kept when a signal is confirmed, and
 * in the plays for as long as the privacy settings keep them.
 */
export interface Brief {
  confidence: Confidence;
  count: number;
  firstAt: string;
  lastAt: string;
  facts: SignalEvidence['facts'];
  caveats: SignalEvidence['caveats'];
  /** The first and the last place of the evidence, in the shape the sentence reads. */
  ends: Array<{
    place: string;
    level: string;
    country: string | null;
    region: string | null;
    city: string | null;
    network: string | null;
  }>;
}

/** The copy kept when a signal is confirmed: everything the page showed, frozen. */
export interface Snapshot {
  rule: RuleId;
  key: string;
  person: string;
  firstAt: string;
  lastAt: string;
  count: number;
  confidence: Confidence;
  evidence: SignalEvidence;
}

interface Signalish {
  confidence: Confidence;
  count: number;
  firstAt: string;
  lastAt: string;
  evidence: SignalEvidence;
}

/**
 * The numbers a sentence is made of, without what names a network or a place. Every rule's facts are
 * counts and limits, except geography's: its `network` and `asn` are dropped, and so is its `subject`
 * unless that is a country (for a hosting network it is the network; for a denied entry it may be a
 * region or an AS number the admin typed).
 */
export function briefFacts(facts: SignalEvidence['facts']): SignalEvidence['facts'] {
  const out = { ...facts };
  delete out.network;
  delete out.asn;
  if (out.subject !== undefined && !(out.reason !== 'hosting' && /^[A-Z]{2}$/.test(String(out.subject))))
    delete out.subject;
  return out;
}

export function briefOf(s: Signalish): Brief {
  const plays = s.evidence.plays;
  // A place is kept as its country (`at:DE||`); a kind of place (home, hosting, ...) is kept as it is.
  const end = (p: SignalEvidence['plays'][number]) => {
    const town = p.place.startsWith('at:');
    return {
      place: town ? `at:${p.country ?? ''}||` : p.place,
      level: town ? 'country' : p.level,
      country: p.country,
      region: null,
      city: null,
      network: null,
    };
  };
  return {
    confidence: s.confidence,
    count: s.count,
    firstAt: s.firstAt,
    lastAt: s.lastAt,
    facts: briefFacts(s.evidence.facts),
    caveats: s.evidence.caveats,
    ends:
      plays.length === 0 ? [] : plays.length === 1 ? [end(plays[0]!)] : [end(plays[0]!), end(plays.at(-1)!)],
  };
}

/**
 * The bucket (oldest first, `from` inclusive, `to` exclusive) an instant falls in, or -1. A bucket picked on one
 * answer is found again on the next, whose edges may have moved with the clock.
 */
export function bucketAt(
  buckets: ReadonlyArray<{ from: string; to: string }>,
  at: string | undefined,
): number {
  if (!at) return -1;
  return buckets.findIndex((b) => at >= b.from && at < b.to);
}

/** `2026-03` for an instant. Months are UTC, like every stored time. */
export const monthOf = (iso: string): string => iso.slice(0, 7);

/** The first instant of the month `iso` falls in. */
export function monthStart(iso: string): string {
  return `${monthOf(iso)}-01T00:00:00.000Z`;
}

/** The `n` months ending with the one `iso` is in, oldest first (`2026-01`, `2026-02`...). */
export function lastMonths(iso: string, n: number): string[] {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1;
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const t = y * 12 + m - i;
    out.push(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

// ---------------------------------------------------------------------- export

/**
 * One cell of a CSV file. A cell that starts with a character a spreadsheet reads as a formula gets a
 * quote in front, so a title or a note cannot run anything when the file is opened; numbers are
 * written as they are.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  let s = String(v);
  // The first character decides, before a line break is normalised: a cell may start with a CR as well.
  const formula = /^[=+\-@\t\r]/.test(s);
  s = s.replace(/\r\n?/g, '\n');
  if (formula) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (cells: readonly unknown[]): string => `${cells.map(csvCell).join(',')}\r\n`;

// ----------------------------------------------------------- words in a file

/** Names a file taken out of the log uses (English: a file has no reader's language). */
export const RULE_LABEL: Record<RuleId, string> = {
  impossibleTravel: 'Impossible travel',
  concurrentPlaces: 'Two places at once',
  concurrentStreams: 'Many streams at once',
  deviceChurn: 'Many new devices',
  geography: 'Countries and networks',
  dormancy: 'Unused accounts',
};

const STATUS_EVENT: Record<SignalStatus, string> = {
  new: 'Reopened',
  acknowledged: 'Acknowledged',
  confirmed: 'Confirmed',
  expected: 'Marked as expected',
};

const KIND_EVENT: Record<Exclude<EventKind, 'status'>, string> = {
  raised: 'Found',
  again: 'Found again',
  ended: 'Stopped being true',
  note: 'Note added',
  exception: 'Teaching or holiday mode changed',
  settings: 'Settings changed',
  export: 'Exported',
  action: 'Action',
};

/** What happened, in a word or three. */
export function eventLabel(kind: EventKind, to: SignalStatus | null): string {
  return kind === 'status' ? STATUS_EVENT[to ?? 'new'] : KIND_EVENT[kind];
}

const CLASS_PLACE: Record<string, string> = {
  home: 'the home network',
  cgnat: 'a shared address',
  hosting: 'a hosting network',
  outside: 'an unknown place',
  unrecorded: 'an unknown place',
};

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function placeText(end: Brief['ends'][number] | undefined): string {
  if (!end) return '';
  if (CLASS_PLACE[end.place]) return CLASS_PLACE[end.place]!;
  return end.country ? countryName(end.country) : 'an unknown place';
}

/** The sentence of a detection, from the numbers a brief keeps: what the page says, in English. */
export function summarize(rule: RuleId, b: Brief): string {
  const f = b.facts;
  const a = placeText(b.ends[0]);
  const z = placeText(b.ends.at(-1));
  const n = (k: string) => (typeof f[k] === 'number' ? f[k] : '?');
  switch (rule) {
    case 'impossibleTravel':
      return `Played in ${a}, then in ${z} ${n('gapMinutes')} minutes later: ${n('apartKm')} km apart, which is ${n('speedKmh')} km/h. The limit is ${n('maxSpeedKmh')} km/h.`;
    case 'concurrentPlaces':
      return `Streams open at once in ${a} and ${z}, ${n('apartKm')} km apart, for ${n('overlapMinutes')} minutes.`;
    case 'concurrentStreams':
      return `${n('peak')} streams at once for ${n('minutes')} minutes. The limit is ${n('limit')}.`;
    case 'deviceChurn':
      return `${n('newDevices')} devices new to this person within ${n('windowDays')} days. The limit is ${n('threshold')}.`;
    case 'geography': {
      const tail = `${n('plays')} plays on ${n('days')} days.`;
      const subject = typeof f.subject === 'string' && f.subject ? countryName(f.subject) : '';
      return f.reason === 'hosting'
        ? `Played from a hosting network. ${tail}`
        : f.reason === 'allow'
          ? `Played from ${subject || 'a country'}, outside the countries you allow. ${tail}`
          : subject
            ? `Played from ${subject}, which you do not allow. ${tail}`
            : `Played from a place you do not allow. ${tail}`;
    }
    case 'dormancy':
      return `No play for ${n('daysSince')} days. The limit is ${n('threshold')}.`;
  }
}
