// Sharing and misuse signals: the shapes every detection rule reads and writes.
// Pure types and constants; the rules are in `rules.ts`, the registry in `index.ts`.
//
// A signal is a reason to look, never a verdict: a rule says what it saw, with the
// exact sessions, and how sure it is that what it saw is what it says.
import type { Origin, Spot } from '../geo/origins.js';

/** The rules, in the order the page lists them. Adding a rule starts here (see docs/guide/signals.md, "Adding a rule"). */
export const RULE_IDS = [
  'impossibleTravel',
  'concurrentPlaces',
  'concurrentStreams',
  'deviceChurn',
  'geography',
  'dormancy',
] as const;
export type RuleId = (typeof RULE_IDS)[number];

/** How sure a rule is that the thing it saw is the thing it says. A word, never a status colour. */
export const CONFIDENCES = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

/**
 * What an admin decided. `new` is every signal's start; `expected` teaches the rule (see `Teach`);
 * `acknowledged` and `confirmed` belong to the violations log and to standing, which read this column.
 */
export const SIGNAL_STATUSES = ['new', 'acknowledged', 'confirmed', 'expected'] as const;
export type SignalStatus = (typeof SIGNAL_STATUSES)[number];

/** What a rule cannot work without. A missing need is said on the page, never turned into a quiet "nothing found". */
export type Need = 'places' | 'networks';

/**
 * One play as the rules see it. `end` is capped at the time it was played (a stream left paused for
 * hours is not open for hours), the same rule the origin map uses. No address is ever carried: only
 * the place and network the lookup stored with the play.
 */
export interface SignalPlay {
  id: number;
  /** Milliseconds since 1970. */
  start: number;
  end: number;
  title: string;
  subtitle: string | null;
  /** The name of the media server connection. */
  server: string | null;
  /** The place or kind of network, as `originOf` sorts it. */
  origin: Origin;
  /** Where it was and how far off that may be; null for a class and for a country the map does not know. */
  spot: Spot | null;
  geoKind: string | null;
  hosting: boolean;
  country: string | null;
  region: string | null;
  asn: number | null;
  network: string | null;
  /** The device row (`stream_devices.id`) and its name; null when the server did not report one. */
  device: number | null;
  deviceName: string | null;
}

/** Things an admin has said are expected for one person. They are applied while detecting, so a taught rule stays quiet. */
export const EXCEPTION_KINDS = ['place', 'network', 'country', 'device', 'limit', 'away'] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

export interface Known {
  /** Place keys (`at:DE|Region|Town`) that belong to this person: another household, a holiday home. */
  places: ReadonlySet<string>;
  /** Network numbers (ASN) this person is known to use, for instance their own VPN. */
  networks: ReadonlySet<number>;
  /** Countries this person is known to be in. */
  countries: ReadonlySet<string>;
  /** Device rows that are theirs, so they do not count as new. */
  devices: ReadonlySet<number>;
  /** A limit of their own for a rule that has a limit (concurrent streams, new devices). */
  limits: Readonly<Partial<Record<RuleId, number>>>;
  /** Holiday mode: no location finding is raised for plays inside these spans (ms since 1970). */
  away: ReadonlyArray<{ from: number; until: number }>;
}

export const NOTHING_KNOWN: Known = {
  places: new Set(),
  networks: new Set(),
  countries: new Set(),
  devices: new Set(),
  limits: {},
  away: [],
};

/** Everything a rule may look at for one person. */
export interface PersonInput {
  now: number;
  /** The person's plays in the look-back, oldest first. */
  plays: readonly SignalPlay[];
  known: Known;
  /** The first and the last play of the person in the kept record, null when none is kept. */
  firstPlayAt: number | null;
  lastPlayAt: number | null;
  /** When the person first used each device (over the whole kept record), for the devices in `plays`. */
  deviceFirstUse: ReadonlyMap<number, number>;
  /** Accounts younger than this many days are given time to settle (device churn). */
  warmupDays: number;
  /** How many days plays are kept; 0 keeps them all. A rule that looks for absence cannot judge beyond it. */
  keepDays: number;
}

/** A play as the evidence keeps it: copied, so it stays readable after the play is deleted. No address. */
export interface EvidencePlay {
  id: number;
  start: string;
  end: string;
  title: string;
  subtitle: string | null;
  server: string | null;
  device: string | null;
  /** The device row, so a device can be taught as the person's own. */
  deviceId: number | null;
  /** The network number the lookup gave, so a network can be taught as the person's own. */
  asn: number | null;
  /** The place key, or the kind of network when there is no place. */
  place: string;
  level: string;
  country: string | null;
  region: string | null;
  city: string | null;
  network: string | null;
  radiusKm: number | null;
}

/** Reasons to doubt a finding, as codes the page words. */
export type Caveat = 'countryOnly' | 'vpnPossible' | 'pausedNotCounted' | 'lowerBound';

export interface SignalEvidence {
  /** The exact sessions behind the signal, oldest first, at most `MAX_EVIDENCE_PLAYS`. */
  plays: EvidencePlay[];
  /** The numbers the sentence is made of. Each rule documents its keys in `RuleDef.facts`. */
  facts: Record<string, number | string | boolean | null>;
  caveats: Caveat[];
}

/** What a rule found. One finding is one pattern (a pair of places, a limit, a network), not one play. */
export interface Finding {
  rule: RuleId;
  /** Stable for the same pattern, so the next pass updates the signal instead of making a second one. */
  key: string;
  firstAt: number;
  lastAt: number;
  /** How often the pattern was seen in what was looked at: at least this often. */
  count: number;
  confidence: Confidence;
  /** How strong the shown example is, for keeping the strongest one (bigger is stronger, only comparable within a key). */
  score: number;
  evidence: SignalEvidence;
}

/** Why a candidate was set aside instead of raised. Said on the page, so that nothing is quiet without a reason. */
export type HeldReason = 'known' | 'away' | 'household' | 'warmup' | 'cannotJudge' | 'neverPlayed';
/** Candidates (a pair of places, a play, a device) set aside, by reason. */
export type Held = Partial<Record<HeldReason, number>>;

export interface Detection {
  findings: Finding[];
  held: Held;
}

export const MAX_EVIDENCE_PLAYS = 8;
/** Plays of one person read at most per pass. */
export const MAX_PLAYS_PER_PERSON = 3000;
/** How far back a pass looks, in days. */
export const LOOKBACK_DAYS = 30;
/** How far back a settings preview looks, in days. */
export const PREVIEW_DAYS = 90;

/** What a rule's numbers may be, for the form and for clamping what is stored. */
export interface NumberField {
  key: string;
  min: number;
  max: number;
  unit: 'km' | 'kmh' | 'minutes' | 'days' | 'count';
}

export interface RuleDef<S extends { enabled: boolean }> {
  id: RuleId;
  /** An `event` is seen in plays and stays seen; a `state` is true or not now and ends when it stops being true. */
  kind: 'event' | 'state';
  needs: readonly Need[];
  /** What the rule needs with these settings, when that depends on them (a network list needs the network database). Defaults to `needs`. */
  needsFor?(settings: S): readonly Need[];
  defaults: S;
  fields: readonly NumberField[];
  /** The keys of `SignalEvidence.facts` this rule writes. */
  facts: readonly string[];
  /**
   * How many days of plays the rule needs to judge one moment (default `LOOKBACK_DAYS`). The pass loads the
   * most any enabled rule asks for, for every person it judges, so a rule sees the same plays in a routine
   * pass as in a full sweep.
   */
  needDays?(settings: S): number;
  /**
   * True when the finding is a count over the last days that ages out by itself (new devices in a week).
   * Such a signal is withdrawn only if it was not true at the time it was last seen, never because time passed.
   */
  slides?: boolean;
  /** Whatever is stored or sent, made wholesome: out-of-range numbers are clamped, unknown keys dropped. */
  normalize(raw: unknown): S;
  detect(input: PersonInput, settings: S): Detection;
}

/** What an admin teaches when marking a signal as expected: each entry is stored as an exception of the person. */
export type Teach =
  | { kind: 'place'; value: string }
  | { kind: 'network'; value: number }
  | { kind: 'country'; value: string }
  | { kind: 'device'; value: number }
  | { kind: 'limit'; rule: RuleId; value: number }
  | { kind: 'away'; until: string };

/** Settings that are not one rule's. */
export interface GeneralSettings {
  /** Days a new account is given before device churn counts. */
  warmupDays: number;
  /** Days a signal is kept after it was last seen; confirmed ones are kept. */
  keepDays: number;
}
export const DEFAULT_GENERAL: GeneralSettings = { warmupDays: 14, keepDays: 365 };
