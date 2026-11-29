// Colours of the count badges on places and tabs.
import type { Tone } from '../ui';

/** Red for critical, a soft amber for warnings: the count reads first, the colour second. */
export const COUNT_TONE: Record<Tone, string> = {
  critical: 'bg-critical text-white',
  warning: 'bg-warning-bg text-warning ring-1 ring-inset ring-warning/30',
  info: 'bg-info text-white',
  ok: 'bg-ok text-white',
  neutral: 'bg-border text-text',
};
