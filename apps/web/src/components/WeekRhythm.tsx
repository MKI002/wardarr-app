// The rhythm of a week of music or live TV: minutes by weekday and hour of the viewer's day, as ridges. The words
// come from the page's own namespace (`<ns>.rhythm.*`), so music says "listening" and live TV says "on".
import { useTranslation } from 'react-i18next';
import { inMinutes } from '../pages/ConvertedStreams';
import { Ridgeline } from './charts';
import { formatClock } from '../lib/format';

export function WeekRhythm({ minutes, ns }: { minutes: number[][]; ns: 'music' | 'liveTv' }) {
  const { t, i18n } = useTranslation();
  // 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Date(2024, 0, 1 + i).toLocaleDateString(i18n.language, { weekday: 'short' }),
  );
  // The language's own clock: "8:00 PM" in English, "20:00" in German.
  const hour = (h: number) => formatClock(new Date(2024, 0, 1, h % 24), i18n.language);
  let best: [number, number, number] | null = null;
  minutes.forEach((row, r) =>
    row.forEach((v, c) => {
      if (v > 0 && (best === null || v > best[2])) best = [r, c, v];
    }),
  );
  const peak = best as [number, number, number] | null;
  return (
    <Ridgeline
      heading={t(`${ns}.rhythm.heading`)}
      rows={weekdays}
      values={minutes}
      label={t(`${ns}.rhythm.label`)}
      summary={
        peak
          ? t(`${ns}.rhythm.peak`, {
              day: weekdays[peak[0]],
              from: hour(peak[1]),
              to: hour(peak[1] + 1),
              time: inMinutes(peak[2]),
            })
          : undefined
      }
      caption={t(`${ns}.rhythm.hint`)}
      cellLabel={(row, col, value) =>
        t(`${ns}.rhythm.cell`, {
          day: weekdays[row],
          from: hour(col),
          to: hour(col + 1),
          time: inMinutes(value),
        })
      }
      format={(v) => inMinutes(v)}
      columnNames={Array.from({ length: 24 }, (_, h) => hour(h))}
      columnTicks={[
        [0, '0'],
        [6, '6'],
        [12, '12'],
        [18, '18'],
        [24, '24'],
      ]}
    />
  );
}
