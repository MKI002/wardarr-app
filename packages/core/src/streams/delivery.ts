// Delivery: what the upload speed is, and the small pure steps behind the headroom view. Rates are kbit/s.

/** The upload speed that is worth recording: 1 Mbit/s up to 100 Gbit/s. */
export const UPLINK_MIN_KBPS = 1_000;
export const UPLINK_MAX_KBPS = 100_000_000;
/** From this share of the upload on, an hour counts as nearly full. */
export const NEARLY_FULL = 0.85;
/** At most this many connections carry an upload speed of their own. */
export const MAX_UPLINK_SERVERS = 100;

export interface DeliverySettings {
  /** The upload shared by every media server; null when it is not known. */
  uplinkKbps: number | null;
  /** An upload of its own for a media server, by connection id; it replaces the shared one for that server. */
  servers: Record<string, number>;
}

export const DEFAULT_DELIVERY_SETTINGS: DeliverySettings = { uplinkKbps: null, servers: {} };

const validRate = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= UPLINK_MIN_KBPS && v <= UPLINK_MAX_KBPS;

/**
 * What is stored, read back: only wholesome values stay, anything else is "not set". An upload speed of
 * zero or a negative one is never kept (it would make every hour "full").
 */
export function normalizeDeliverySettings(raw: unknown): DeliverySettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const servers: Record<string, number> = {};
  const given = r.servers && typeof r.servers === 'object' ? (r.servers as Record<string, unknown>) : {};
  for (const [id, v] of Object.entries(given).slice(0, MAX_UPLINK_SERVERS))
    if (id.length > 0 && id.length <= 64 && validRate(v)) servers[id] = Math.round(v);
  return { uplinkKbps: validRate(r.uplinkKbps) ? Math.round(r.uplinkKbps) : null, servers };
}

/**
 * The upload that applies to some servers. A server with a speed of its own has a line of its own; the
 * servers without one share the one shared line. So: the own speeds add up, and the shared speed is added once
 * if any server of the group has no speed of its own. For one server that is its own speed, else the shared
 * one. Null when it cannot be said (a server without a speed of its own and no shared speed).
 */
export function uplinkFor(settings: DeliverySettings, serverIds: string[]): number | null {
  if (serverIds.length === 0) return settings.uplinkKbps;
  const without = serverIds.filter((id) => settings.servers[id] === undefined);
  if (without.length > 0 && settings.uplinkKbps === null) return null;
  const own = serverIds.reduce((s, id) => s + (settings.servers[id] ?? 0), 0);
  return own + (without.length > 0 ? (settings.uplinkKbps ?? 0) : 0);
}

/** The servers of a group that have no upload speed, when that is why the group's upload cannot be said. */
export function serversWithoutUplink(settings: DeliverySettings, serverIds: string[]): string[] {
  if (settings.uplinkKbps !== null) return [];
  return serverIds.filter((id) => settings.servers[id] === undefined);
}

/**
 * How many more streams of the usual size would fit next to the busiest load. Null when the upload, the
 * load or the usual rate is not known: a stream of "unknown" size is never counted as free.
 */
export function moreStreams(
  uplinkKbps: number | null,
  peakKbps: number | null,
  usualKbps: number | null,
): number | null {
  if (uplinkKbps === null || peakKbps === null || usualKbps === null || usualKbps <= 0) return null;
  return Math.max(0, Math.floor((uplinkKbps - peakKbps) / usualKbps));
}

export interface LoadHour {
  /** Whole hours since 1970 (UTC). */
  hour: number;
  /** The busiest minute's load on the upload; null when the hour measured no rate. */
  kbps: number | null;
}

export interface FullSpell {
  from: number;
  hours: number;
  /** The busiest minute in kbit/s; with several upload lines the hours are shares of each line's own speed, and this is the share. */
  peakKbps: number;
  /** The peak as a share of the upload, 0 to more than 1. */
  share: number;
}

/**
 * Runs of consecutive hours at or above `threshold` of the upload, newest first. An hour that measured
 * nothing is neither full nor free: it breaks a run, and is never counted as room.
 */
export function fullSpells(hours: LoadHour[], uplinkKbps: number, threshold = NEARLY_FULL): FullSpell[] {
  const spells: FullSpell[] = [];
  const sorted = [...hours].sort((a, b) => a.hour - b.hour);
  let open: FullSpell | null = null;
  for (const h of sorted) {
    const full = h.kbps !== null && uplinkKbps > 0 && h.kbps >= uplinkKbps * threshold;
    if (!full) {
      open = null;
      continue;
    }
    if (open && open.from + open.hours === h.hour) {
      open.hours += 1;
      open.peakKbps = Math.max(open.peakKbps, h.kbps!);
      open.share = open.peakKbps / uplinkKbps;
    } else {
      open = { from: h.hour, hours: 1, peakKbps: h.kbps!, share: h.kbps! / uplinkKbps };
      spells.push(open);
    }
  }
  return spells.reverse();
}
