// How much conversion work one device causes, from its own plays. Pure rules:
// nothing here reads a database. The score is a plain sum with the weights in
// view, and a device without enough plays to judge has no score at all, never
// a zero.
import { CONVERT_REASONS, type ConvertCause } from './conversion.js';

/**
 * What a minute of conversion counts for, by the server's leading reason.
 * Wardarr does not see the server's processor or graphics card, so these are
 * stated guesses of relative effort, not measurements:
 * - subtitles: the picture is re-encoded and the subtitles drawn into it (heaviest)
 * - video, hdr, limit: the picture is re-encoded
 * - unclear: the server converted and did not say what, so it counts as a picture
 * - audio: only the sound changes (light)
 * - container: only repackaged, which is not a conversion and counts nothing
 */
export const CONVERT_WEIGHT: Readonly<Record<ConvertCause, number>> = {
  subtitles: 1.5,
  video: 1,
  hdr: 1,
  limit: 1,
  unclear: 1,
  audio: 0.25,
  container: 0,
};

/** Plays with a known delivery a device needs in the range before it is judged. */
export const MIN_PLAYS = 5;
/** A device is "the one" when it causes at least this share of the server's weighted conversion time. */
export const DOMINANT_SHARE = 0.4;
/** A device is new when it was first seen within this many days. */
export const NEW_DAYS = 7;
/** New is only said once Wardarr has been recording for longer than this, or every device would be new. */
export const NEW_NEEDS_DAYS = 2 * NEW_DAYS;

export interface ConvertedPlayCost {
  reason: ConvertCause;
  /** Minutes the server converted; not finite or negative counts as none. */
  minutes: number;
  /** The whole play time (at most), because the minute record of this play is gone. */
  estimated?: boolean;
}

export interface ScorePart {
  reason: ConvertCause;
  plays: number;
  minutes: number;
  weight: number;
  /** minutes x weight */
  points: number;
}

export interface DeviceScore {
  /** Enough plays with a known delivery to say anything. */
  judged: boolean;
  knownPlays: number;
  convertedPlays: number;
  /** Converted minutes, unweighted, and the part of them that is a play's whole time. */
  minutes: number;
  estimatedMinutes: number;
  /** Weighted minutes over the range. */
  points: number;
  /** Weighted minutes per week of the range; null when the device is not judged (not 0). */
  perWeek: number | null;
  parts: ScorePart[];
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const whole = (n: unknown): number => (finite(n) && n > 0 ? Math.floor(n) : 0);
const REASONS = new Set<string>(CONVERT_REASONS);

/**
 * The score of one device. `knownPlays` counts the plays whose delivery the
 * server reported (direct or converted); plays it did not report prove
 * nothing either way. A reason this code does not know counts as `unclear`.
 */
export function scoreDevice(i: {
  knownPlays: number;
  converted: ConvertedPlayCost[];
  days: number;
  minPlays?: number;
}): DeviceScore {
  const byReason = new Map<ConvertCause, ScorePart>();
  let minutes = 0;
  let estimated = 0;
  let convertedPlays = 0;
  for (const c of i.converted) {
    const reason: ConvertCause = REASONS.has(c.reason) ? c.reason : 'unclear';
    // Repackaging is not a conversion; nothing is counted for it.
    if (reason === 'container') continue;
    const m = finite(c.minutes) && c.minutes > 0 ? c.minutes : 0;
    convertedPlays += 1;
    minutes += m;
    if (c.estimated) estimated += m;
    const part = byReason.get(reason) ?? {
      reason,
      plays: 0,
      minutes: 0,
      weight: CONVERT_WEIGHT[reason],
      points: 0,
    };
    part.plays += 1;
    part.minutes += m;
    part.points += m * part.weight;
    byReason.set(reason, part);
  }
  // More converted plays than known ones cannot be: the converted ones were known.
  const knownPlays = Math.max(whole(i.knownPlays), convertedPlays);
  const judged = knownPlays >= (i.minPlays ?? MIN_PLAYS);
  const points = [...byReason.values()].reduce((s, p) => s + p.points, 0);
  const weeks = finite(i.days) && i.days > 0 ? i.days / 7 : 0;
  return {
    judged,
    knownPlays,
    convertedPlays,
    minutes,
    estimatedMinutes: estimated,
    points,
    perWeek: judged && weeks > 0 ? points / weeks : null,
    parts: [...byReason.values()].sort((a, b) => b.points - a.points || a.reason.localeCompare(b.reason)),
  };
}

export type LeadKind =
  /** Nothing was converted by a device that could be judged. */
  | 'none'
  /** Conversions happened, but no device has enough plays to be judged. */
  | 'unjudged'
  /** One device causes DOMINANT_SHARE or more of the weighted conversion time. */
  | 'dominant'
  /** Conversions are spread: the biggest device is below that. */
  | 'spread';

export interface Lead {
  kind: LeadKind;
  /** Index into the list given, of the biggest judged device. */
  index: number | null;
  /** Its share of all weighted conversion time (including plays without a device); null when there is none. */
  share: number | null;
}

/**
 * Who stands out. `points` of each device and the server's total (devices and
 * plays that have no device record alike), so a device is never given a share
 * of only what is attributed. Ties go to the earlier one in the list.
 */
export function findLead(devices: Array<{ judged: boolean; points: number }>, totalPoints: number): Lead {
  const total = finite(totalPoints) && totalPoints > 0 ? totalPoints : 0;
  let best: number | null = null;
  let anyConverted = false;
  devices.forEach((d, i) => {
    const p = finite(d.points) && d.points > 0 ? d.points : 0;
    if (p > 0) anyConverted = true;
    if (d.judged && p > 0 && (best === null || p > devices[best]!.points)) best = i;
  });
  if (total === 0 || !anyConverted) return { kind: 'none', index: null, share: null };
  if (best === null) return { kind: 'unjudged', index: null, share: null };
  // Points of a device cannot exceed the total; a bigger one means the total was left out of date.
  const share = Math.min(1, devices[best]!.points / total);
  return { kind: share >= DOMINANT_SHARE ? 'dominant' : 'spread', index: best, share };
}

/** Whether a device counts as new: first seen recently, and Wardarr has been recording for long enough to say. */
export function isNewDevice(i: {
  firstSeenAt: string;
  recordingSince: string | null;
  now: number;
  days?: number;
}): boolean {
  const first = Date.parse(i.firstSeenAt);
  const since = i.recordingSince === null ? NaN : Date.parse(i.recordingSince);
  if (!Number.isFinite(first) || !Number.isFinite(since)) return false;
  const DAY = 86_400_000;
  const window = (i.days ?? NEW_DAYS) * DAY;
  // Wardarr started watching less than two windows ago: a device it met in that time may be old.
  if (i.now - since < NEW_NEEDS_DAYS * DAY) return false;
  return first <= i.now + DAY && i.now - first <= window;
}

/** How many people make a device "shared": several accounts of one person count once. */
export const SHARED_PEOPLE = 2;
