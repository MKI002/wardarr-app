// Why a media server converted a stream, and what would stop it. Pure rules
// over what a play kept; nothing here reads a database or guesses. A reason is
// only named when the server's own facts show it, and a fix says how sure it is.

/** What reached the player: unchanged, repackaged, converted, or not said by the server. */
export type Delivery = 'direct' | 'repackaged' | 'converted' | 'unknown';

export const CONVERT_REASONS = [
  'video',
  'audio',
  'subtitles',
  'hdr',
  'limit',
  'container',
  'unclear',
] as const;
/**
 * - video: the picture's codec had to change
 * - audio: the sound's codec or channels had to change
 * - subtitles: burned into the picture, so the picture is re-encoded
 * - hdr: the server's own reason is that the player does not support this HDR format (`tonemapped`); whether it
 *   tone-mapped or converted the HDR is not something it says
 * - limit: same codec on both sides, converted anyway: a bit rate cap is one cause, a 10-bit picture,
 *   a profile or level, downscaling or tone mapping are others, and the facts cannot tell them apart
 * - container: only repackaged (cheap)
 * - unclear: converted, and the server did not say enough to name why
 */
export type ConvertCause = (typeof CONVERT_REASONS)[number];

export interface DeliveryFacts {
  playMethod?: string | null;
  /** The server's own "this is converted" flag, used only when it gave no method. */
  transcoding?: boolean | null;
  container?: string | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  videoCodecOut?: string | null;
  audioCodecOut?: string | null;
  subtitles?: string | null;
  hdr?: string | null;
  tonemapped?: boolean | null;
}

const text = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return s === '' ? null : s;
};

const CODEC_ALIASES: Record<string, string> = {
  h265: 'hevc',
  x265: 'hevc',
  hev1: 'hevc',
  hvc1: 'hevc',
  h264: 'h264',
  x264: 'h264',
  avc: 'h264',
  avc1: 'h264',
  dca: 'dts',
  'e-ac-3': 'eac3',
  ec3: 'eac3',
  'ac-3': 'ac3',
  a52: 'ac3',
  vc1: 'vc1',
  'vc-1': 'vc1',
  mpeg4: 'mpeg4',
  'mpeg-4': 'mpeg4',
};

/** One name per codec, so "H265", "x265" and "hevc" compare equal. Null when the server said nothing. */
export const codecKey = (v: unknown): string | null => {
  const s = text(v);
  return s === null ? null : (CODEC_ALIASES[s] ?? s);
};

/** How a play reached the player, from the method the server named; its flag only when it named none. */
export function deliveryOf(f: Pick<DeliveryFacts, 'playMethod' | 'transcoding'>): Delivery {
  switch (text(f.playMethod)) {
    case 'directplay':
      return 'direct';
    case 'directstream':
      return 'repackaged';
    case 'videotranscode':
    case 'audiotranscode':
      return 'converted';
    default:
      // A method the server did not name (or one Wardarr does not know) is not "direct".
      return f.transcoding === true ? 'converted' : 'unknown';
  }
}

export interface Classified {
  delivery: Delivery;
  /** Every reason the facts show, the one worth acting on first leading. Empty when nothing was converted. */
  reasons: ConvertCause[];
}

/**
 * The reasons a play was converted. The order of the list is the order of
 * action: burned-in subtitles first (it can be switched off per play), then
 * the picture's codec, then HDR (only when the server's reason is the player's HDR support),
 * then "same codec, converted anyway" by exclusion. A reason that rests on a
 * missing fact is not named: the answer is `unclear`, never `hdr`.
 */
export function classifyDelivery(f: DeliveryFacts): Classified {
  const delivery = deliveryOf(f);
  if (delivery === 'direct' || delivery === 'unknown') return { delivery, reasons: [] };
  if (delivery === 'repackaged') return { delivery, reasons: [text(f.container) ? 'container' : 'unclear'] };

  const method = text(f.playMethod);
  const vin = codecKey(f.videoCodec);
  const vout = codecKey(f.videoCodecOut);
  const audioOnly =
    method === 'audiotranscode' || (method === null && vout === null && codecKey(f.audioCodecOut) !== null);
  if (audioOnly) return { delivery, reasons: ['audio'] };

  const reasons: ConvertCause[] = [];
  if (text(f.subtitles) === 'burned') reasons.push('subtitles');
  if (vin && vout && vin !== vout) reasons.push('video');
  if (f.tonemapped === true) reasons.push('hdr');
  if (reasons.length === 0) reasons.push(vin && vout ? 'limit' : 'unclear');
  return { delivery, reasons };
}

// ----------------------------------------------------------------- the fix

/**
 * What the same player (an app on a platform) did in the same time range, counted over every play whose
 * method was known. A player is not one device: the `...Devices` numbers say how many devices the proof
 * came from.
 */
export interface ClientEvidence {
  /**
   * Plays of the source codec (and, with HDR, the same HDR) whose picture was not converted, from the devices
   * behind the cluster only; and the plays of it that were converted (any device of the player).
   */
  sourceDirect: number;
  sourceConverted: number;
  /**
   * The same plays as `sourceDirect`, but on devices that are not among the ones behind the cluster: they say
   * what the app can do elsewhere, not what the converted device does, so they never count as proof.
   */
  otherSourceDirect: number;
  /** Plays of the codec the server converted to, whose picture was not converted. */
  targetDirect: number;
  /** Plays with the same HDR and the same codec whose picture was not converted. */
  hdrDirect: number;
  /** Plays of the source codec without HDR whose picture was not converted. */
  sdrDirect: number;
  /** Plays with embedded or external subtitles whose picture was not converted. */
  subtitlesDirect: number;
  /** Devices of this player seen in the range, and of those the ones behind each counter above. */
  playerDevices: number;
  sourceDirectDevices: number;
  otherSourceDirectDevices: number;
  targetDirectDevices: number;
  hdrDirectDevices: number;
  sdrDirectDevices: number;
  subtitlesDirectDevices: number;
}

export const NO_EVIDENCE: ClientEvidence = {
  sourceDirect: 0,
  sourceConverted: 0,
  otherSourceDirect: 0,
  targetDirect: 0,
  hdrDirect: 0,
  sdrDirect: 0,
  subtitlesDirect: 0,
  playerDevices: 0,
  sourceDirectDevices: 0,
  otherSourceDirectDevices: 0,
  targetDirectDevices: 0,
  hdrDirectDevices: 0,
  sdrDirectDevices: 0,
  subtitlesDirectDevices: 0,
};

export interface FixInput {
  reason: ConvertCause;
  /** The other reasons some of the cluster's plays also showed. */
  also?: ConvertCause[];
  sourceVideo: string | null;
  targetVideo: string | null;
  sourceAudio: string | null;
  targetAudio: string | null;
  /** The HDR format of the cluster's plays, when they have one. */
  sourceHdr?: string | null;
  /** Evidence for audio uses the same counters, filled with the audio codec's plays. */
  evidence: ClientEvidence;
  /** Middle values of the cluster's plays, in kbit/s: the file's rate, and the rate actually sent while converting. */
  sourceKbps: number | null;
  sentKbps: number | null;
}

export type FixKind =
  /** Keep a copy in the codec the player takes. */
  | 'copy'
  /** The player does play it directly elsewhere: look at its settings. */
  | 'checkClient'
  | 'textSubtitles'
  /** A copy without HDR, the last resort when the server's reason is that the player does not support the HDR format. */
  | 'sdrCopy'
  /** The player plays this codec without HDR but converted it with HDR: the HDR format may be what differs. */
  | 'hdrFormat'
  /** The same sound codec on both sides: something else about the sound changed (channels, rate). */
  | 'channels'
  /** The same picture codec on both sides: a cap or another property of the picture. */
  | 'sameCodec'
  | 'none';

export interface Fix {
  kind: FixKind;
  /**
   * supported: the same player played exactly the format the fix names, directly, in this range.
   * unconfirmed: the usual remedy, not shown by the data. none: no single remedy (or nothing) to suggest.
   */
  strength: 'supported' | 'unconfirmed' | 'none';
  /** Numbers and names the sentence quotes, so the page can show where it comes from. */
  facts: Record<string, string | number | null>;
}

/** A play of 90 % of the file's own rate is "as much as the file has": a bit rate cap is unlikely. */
const NEAR_FILE_RATE = 0.9;

const unknownFormat: Fix = { kind: 'none', strength: 'unconfirmed', facts: {} };

/**
 * What would stop this kind of conversion, and how sure the data makes us.
 * "supported" needs the same player's own plays as proof of the exact format
 * the fix names; without it the answer is the usual remedy, labelled as
 * unconfirmed. A codec the server did not report is never compared. A fix that
 * turns an HDR picture into another codec says it gives up HDR.
 */
export function suggestFix(i: FixInput): Fix {
  const e = i.evidence;
  const hdr = i.sourceHdr ?? null;
  switch (i.reason) {
    case 'video':
    case 'audio': {
      const codec = i.reason === 'video' ? i.sourceVideo : i.sourceAudio;
      const to = i.reason === 'video' ? i.targetVideo : i.targetAudio;
      if (codec === null || to === null) return unknownFormat;
      // Same codec out: the server changed something else (for sound, usually the channels).
      if (codec === to && i.reason === 'audio')
        return { kind: 'channels', strength: 'unconfirmed', facts: { codec } };
      // The devices that were converted play this very codec (with this very HDR) directly at other times: the
      // codec is not what blocks it. Another device of the same app doing so proves nothing about these.
      if (e.sourceDirect > 0)
        return {
          kind: 'checkClient',
          strength: 'unconfirmed',
          facts: { codec, to, n: e.sourceDirect, devices: e.sourceDirectDevices },
        };
      // The player plays the codec without HDR: the HDR format is what differs, and an H.264 copy would lose it.
      if (i.reason === 'video' && hdr !== null && e.sdrDirect > 0)
        return {
          kind: 'hdrFormat',
          strength: 'unconfirmed',
          facts: { codec, hdr, n: e.sdrDirect, devices: e.sdrDirectDevices },
        };
      return {
        kind: 'copy',
        // Other devices of the app playing the source codec is a reason to doubt a copy is needed: not "supported".
        strength: e.targetDirect > 0 && e.otherSourceDirect === 0 ? 'supported' : 'unconfirmed',
        facts: {
          codec,
          to,
          n: e.targetDirect,
          devices: e.targetDirectDevices,
          // Other devices of this app played the source codec directly; these did not.
          other: e.otherSourceDirect > 0 ? 1 : 0,
          // The counts for sound do not look at the channel layout.
          channelsUnchecked: i.reason === 'audio' ? 1 : 0,
          // A copy in another codec of an HDR picture is an SDR copy.
          hdrLost: i.reason === 'video' && hdr !== null ? 1 : 0,
        },
      };
    }
    case 'subtitles':
      // Whether the subtitles are image or styled text is not visible: never more than the usual remedy.
      return {
        kind: 'textSubtitles',
        strength: 'unconfirmed',
        facts: { n: e.subtitlesDirect, alsoVideo: i.also?.includes('video') ? 1 : 0 },
      };
    case 'hdr':
      // The server's reason is that this player does not take this HDR format. Plays of the same HDR that went
      // through on these devices say the player does take it, so the limit is somewhere else.
      if (e.hdrDirect > 0)
        return {
          kind: 'checkClient',
          strength: 'unconfirmed',
          facts: { codec: 'HDR', to: null, n: e.hdrDirect, devices: e.hdrDirectDevices },
        };
      // An SDR copy is the last resort: it removes HDR for every player. Gentler options come first on the page.
      return {
        kind: 'sdrCopy',
        strength: i.sourceVideo !== null && e.sdrDirect > 0 ? 'supported' : 'unconfirmed',
        facts: { codec: i.sourceVideo, n: e.sdrDirect, devices: e.sdrDirectDevices },
      };
    case 'limit': {
      const { sourceKbps: s, sentKbps: p } = i;
      // A bit rate cap is one of several things that change a picture without changing its codec, and the
      // data cannot tell them apart: never "supported". Sent as much as the file has: a cap is unlikely, so
      // there is no single remedy to name.
      const nearFile = s !== null && p !== null && p >= s * NEAR_FILE_RATE;
      return {
        kind: 'sameCodec',
        strength: nearFile ? 'none' : 'unconfirmed',
        facts: { source: s, sent: p, nearFile: nearFile ? 1 : 0, hdr: hdr ? 1 : 0 },
      };
    }
    default:
      return { kind: 'none', strength: 'none', facts: {} };
  }
}

/** The middle value of a list, ignoring nulls; null when nothing is left. */
export function middleValue(values: Array<number | null | undefined>): number | null {
  const v = values
    .filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
    .sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : Math.round((v[mid - 1]! + v[mid]!) / 2);
}
