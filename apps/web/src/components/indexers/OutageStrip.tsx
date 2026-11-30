// One indexer's range as a strip: up in a quiet green, outages in red, and
// grey before Wardarr first watched it.
import type { TFunction } from 'i18next';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { InsightsReport, TrackerRow } from '../../lib/insights';
import { tint, toneColor, useCalm } from '../charts';

function spanText(start: string, end: string, report: InsightsReport, lang: string, t: TFunction) {
  const f = new Intl.DateTimeFormat(lang, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  const open = Date.parse(end) >= Date.parse(report.generatedAt) - 60_000;
  return t('insights.outages.span', {
    from: f.format(new Date(start)),
    to: open ? t('insights.outages.now') : f.format(new Date(end)),
  });
}

export function OutageStrip({
  row,
  report,
  lang,
}: {
  row: TrackerRow;
  report: InsightsReport;
  lang: string;
}) {
  const { t } = useTranslation();
  const calm = useCalm();
  const from = Date.parse(report.from);
  const to = Math.min(Date.parse(report.to), Date.parse(report.generatedAt));
  const span = Math.max(1, to - from);
  // Before Wardarr first saw the indexer nothing is known: that part stays grey.
  const watched = row.observedFrom
    ? Math.min(100, Math.max(0, ((Date.parse(row.observedFrom) - from) / span) * 100))
    : 0;
  return (
    <span
      className="relative block h-3 w-full overflow-hidden rounded-full"
      style={{
        background: `linear-gradient(to right, var(--surface-2) ${watched}%, ${tint('ok', 28)} ${watched}%)`,
      }}
      role="img"
      aria-label={`${row.name}: ${row.downtime.map((d) => spanText(d.start, d.end, report, lang, t)).join(', ') || t('insights.table.noOutages')}`}
    >
      {row.downtime.map((d, i) => {
        const left = ((Date.parse(d.start) - from) / span) * 100;
        const width = Math.max(0.8, ((Date.parse(d.end) - Date.parse(d.start)) / span) * 100);
        return (
          <motion.span
            key={d.start}
            title={spanText(d.start, d.end, report, lang, t)}
            className="absolute inset-y-0 rounded-full"
            style={{ left: `${left}%`, width: `${width}%`, background: toneColor('critical'), originX: 0 }}
            initial={calm ? false : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: 0.4, delay: 0.1 + i * 0.05, ease: [0.2, 0.8, 0.2, 1] }}
          />
        );
      })}
    </span>
  );
}

/** The latest outages in words, so touch and keyboard users get what the strip's tooltips say. */
export function OutageList({ row, report, lang }: { row: TrackerRow; report: InsightsReport; lang: string }) {
  const { t } = useTranslation();
  if (row.downtime.length === 0) return null;
  const latest = [...row.downtime].sort((a, b) => Date.parse(b.start) - Date.parse(a.start)).slice(0, 3);
  return (
    <p className="text-xs text-muted">
      {t('insights.drawer.lastOutages', {
        list: latest.map((d) => spanText(d.start, d.end, report, lang, t)).join('; '),
      })}
    </p>
  );
}
