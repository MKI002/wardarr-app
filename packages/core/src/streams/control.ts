// Acting on a running stream: what may be sent to a media server, and how the
// server's own reasons for converting a stream become the few kinds Wardarr
// shows. Ids and text come from outside, so both are checked here once and the
// adapters check them again before they build a request.
import type { ConvertReason } from '../adapter/types.js';

/** The ids media servers use for sessions: letters, digits and a few separators, never a path. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:=-]{0,127}$/;

export const isSessionId = (value: unknown): value is string =>
  typeof value === 'string' && SESSION_ID.test(value);

/** What a viewer's screen can show of a message. */
export const MAX_MESSAGE_LENGTH = 200;

/**
 * A message for a player: one line of plain text, 1 to 200 characters. Line
 * breaks and runs of spaces become one space. Anything that could hide or
 * reorder text (control, zero-width and direction characters) is refused, not
 * quietly removed, so what an admin confirms is what the viewer reads.
 * Returns null when the text cannot be sent.
 */
export function cleanMessage(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_LENGTH * 4) return null;
  const text = raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (!text || [...text].length > MAX_MESSAGE_LENGTH) return null;
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/u.test(text) ? null : text;
}

/** Name of a server's reason (Jellyfin and Emby spell them out) to the kind, by what the name says. */
const REASONS: Array<[RegExp, ConvertReason]> = [
  [/^ContainerBitrate/i, 'bitrate'],
  [/^Container/i, 'container'],
  [/^Subtitle|^SecondarySubtitle/i, 'subtitle'],
  [/^VideoRange/i, 'dynamicRange'],
  [/^VideoCodec/i, 'videoCodec'],
  [/^VideoResolution|^VideoWidth|^VideoHeight/i, 'resolution'],
  [/^VideoBitrate|^AudioBitrate/i, 'bitrate'],
  [
    /^Video(Profile|Level|BitDepth|Framerate|Anamorphic|Interlaced|RefFrames|Packet|Pixel|Aspect)|^Anamorphic|^Interlaced|^RefFrames/i,
    'videoFormat',
  ],
  [/^AudioCodec/i, 'audioCodec'],
  [/^Audio(Channels|Profile|SampleRate|BitDepth)|^SecondaryAudio|^AudioIsExternal/i, 'audioFormat'],
  [/^(DirectPlayError|Unknown(Video|Audio)StreamInfo)/i, 'playbackError'],
];

/**
 * Reasons as a media server lists them (an array, or a comma-separated
 * string), as kinds in a fixed order, each once. A name this does not know is
 * `other`, so a newer server's reason is not dropped. Nothing said gives
 * undefined, never an empty list.
 */
export function convertReasonsOf(raw: unknown): ConvertReason[] | undefined {
  const names = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/u) : [])
    .filter((n): n is string => typeof n === 'string')
    .map((n) => n.trim())
    .filter(Boolean)
    .slice(0, 40);
  const found = new Set<ConvertReason>(
    names.map((n) => REASONS.find(([re]) => re.test(n))?.[1] ?? ('other' satisfies ConvertReason)),
  );
  const ordered = CONVERT_REASON_ORDER.filter((r) => found.has(r));
  return ordered.length ? ordered : undefined;
}

/** The order reasons are shown in: what the file is, then what the player can do, then the rest. */
export const CONVERT_REASON_ORDER: ConvertReason[] = [
  'videoCodec',
  'audioCodec',
  'container',
  'subtitle',
  'dynamicRange',
  'videoFormat',
  'audioFormat',
  'resolution',
  'bitrate',
  'playbackError',
  'other',
];

/** Media servers that say a stream is buffering; the others only know playing and paused. */
const REPORTS_BUFFERING = new Set(['plex']);
export const reportsBuffering = (adapterId: string): boolean => REPORTS_BUFFERING.has(adapterId);

/** A control action, as it is written to the log. */
export type ControlAction = 'message' | 'end';
