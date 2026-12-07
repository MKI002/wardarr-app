// The rule registry. A rule is added in three places: its id in `RULE_IDS` (types.ts), its definition
// in `rules.ts`, and its entry below. The server's detection pass, the settings form, the preview and
// the page all read this table; none of them names a rule.
import { placeKey } from '../geo/origins.js';
import {
  concurrentPlaces,
  concurrentStreams,
  deviceChurn,
  dormancy,
  geography,
  impossibleTravel,
  type ConcurrentPlacesSettings,
  type ConcurrentStreamsSettings,
  type DeviceChurnSettings,
  type DormancySettings,
  type GeographySettings,
  type ImpossibleTravelSettings,
} from './rules.js';
import {
  DEFAULT_GENERAL,
  LOOKBACK_DAYS,
  RULE_IDS,
  type Detection,
  type GeneralSettings,
  type Need,
  type PersonInput,
  type RuleDef,
  type RuleId,
  type SignalEvidence,
} from './types.js';

export * from './types.js';
export {
  householdPlaces,
  parseEntry,
  type ConcurrentPlacesSettings,
  type ConcurrentStreamsSettings,
  type DeviceChurnSettings,
  type DormancySettings,
  type GeographySettings,
  type ImpossibleTravelSettings,
} from './rules.js';

export interface RuleSettingsMap {
  impossibleTravel: ImpossibleTravelSettings;
  concurrentPlaces: ConcurrentPlacesSettings;
  concurrentStreams: ConcurrentStreamsSettings;
  deviceChurn: DeviceChurnSettings;
  geography: GeographySettings;
  dormancy: DormancySettings;
}

/** Every rule, in the order the page lists them. */
export const RULES: { [K in RuleId]: RuleDef<RuleSettingsMap[K]> } = {
  impossibleTravel,
  concurrentPlaces,
  concurrentStreams,
  deviceChurn,
  geography,
  dormancy,
};

export const isRuleId = (v: unknown): v is RuleId => (RULE_IDS as readonly unknown[]).includes(v);

/** A rule's settings as they are stored: `enabled` and the rest of the rule's own fields. */
export type AnySettings = { enabled: boolean } & Record<string, unknown>;

/** What is stored or sent, made wholesome for one rule. */
export function normalizeRule(id: RuleId, raw: unknown): AnySettings {
  return RULES[id].normalize(raw) as unknown as AnySettings;
}

export function defaultsOf(id: RuleId): AnySettings {
  return RULES[id].defaults as unknown as AnySettings;
}

/** Runs one rule over one person's plays with the given (already normalised) settings. */
export function detectRule(id: RuleId, input: PersonInput, settings: AnySettings): Detection {
  const rule = RULES[id] as unknown as RuleDef<AnySettings>;
  return rule.detect(input, settings);
}

/** What a rule needs with the settings it has now. */
export function needsOf(id: RuleId, settings: AnySettings): readonly Need[] {
  const rule = RULES[id] as unknown as RuleDef<AnySettings>;
  return rule.needsFor ? rule.needsFor(settings) : rule.needs;
}

/** Days of plays the given rules need to judge one moment: the most any of them asks for, at least the look-back. */
export function needDaysOf(ids: readonly RuleId[], settings: ReadonlyMap<RuleId, AnySettings>): number {
  let days = LOOKBACK_DAYS;
  for (const id of ids) {
    const rule = RULES[id] as unknown as RuleDef<AnySettings>;
    const s = settings.get(id);
    if (s && rule.needDays) days = Math.max(days, rule.needDays(s));
  }
  return days;
}

/**
 * Evidence without the towns: a play keeps its country, its times and what the sentence is made of, and
 * loses the region, the town and the radius. Used once a play is older than the days towns are kept.
 */
export function withoutTowns(evidence: SignalEvidence): SignalEvidence {
  return {
    ...evidence,
    plays: evidence.plays.map((p) => {
      const place =
        p.country && p.level !== 'class' && p.place.startsWith('at:')
          ? placeKey(p.country, null, null)
          : p.place;
      return {
        ...p,
        place,
        level: place.startsWith('at:') ? 'country' : p.level,
        region: null,
        city: null,
        radiusKm: null,
      };
    }),
  };
}

export function normalizeGeneral(raw: unknown): GeneralSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const whole = (v: unknown, d: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d));
  return {
    warmupDays: whole(r.warmupDays, DEFAULT_GENERAL.warmupDays, 0, 90),
    keepDays: whole(r.keepDays, DEFAULT_GENERAL.keepDays, 30, 1095),
  };
}
