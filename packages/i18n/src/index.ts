// Translation resources. Each JSON file in locales/<lang>/ becomes a top-level
// key, so `locales/en/issues.json` provides `issues.*`.
import enAdapters from '../locales/en/adapters.json' with { type: 'json' };
import enApiKeys from '../locales/en/apiKeys.json' with { type: 'json' };
import enBackups from '../locales/en/backups.json' with { type: 'json' };
import enCalendar from '../locales/en/calendar.json' with { type: 'json' };
import enCleaner from '../locales/en/cleaner.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enConverted from '../locales/en/converted.json' with { type: 'json' };
import enDelivery from '../locales/en/delivery.json' with { type: 'json' };
import enDevices from '../locales/en/devices.json' with { type: 'json' };
import enGatekeeper from '../locales/en/gatekeeper.json' with { type: 'json' };
import enCatalog from '../locales/en/catalog.json' with { type: 'json' };
import enHistory from '../locales/en/history.json' with { type: 'json' };
import enStreamPause from '../locales/en/streamPause.json' with { type: 'json' };
import enHunting from '../locales/en/hunting.json' with { type: 'json' };
import enInsights from '../locales/en/insights.json' with { type: 'json' };
import enIssues from '../locales/en/issues.json' with { type: 'json' };
import enPeople from '../locales/en/people.json' with { type: 'json' };
import enLive from '../locales/en/live.json' with { type: 'json' };
import enLiveTv from '../locales/en/liveTv.json' with { type: 'json' };
import enMusic from '../locales/en/music.json' with { type: 'json' };
import enOrigins from '../locales/en/origins.json' with { type: 'json' };
import enNotifications from '../locales/en/notifications.json' with { type: 'json' };
import enPrivacy from '../locales/en/privacy.json' with { type: 'json' };
import enSignals from '../locales/en/signals.json' with { type: 'json' };
import enStanding from '../locales/en/standing.json' with { type: 'json' };
import enAutomations from '../locales/en/automations.json' with { type: 'json' };
import enQuality from '../locales/en/quality.json' with { type: 'json' };
import enTrash from '../locales/en/trash.json' with { type: 'json' };
import enUi from '../locales/en/ui.json' with { type: 'json' };

export const SUPPORTED_LANGUAGES = ['en'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'en';

export const resources = {
  en: {
    translation: {
      issues: enIssues,
      common: enCommon,
      adapters: enAdapters,
      ui: enUi,
      cleaner: enCleaner,
      hunting: enHunting,
      notifications: enNotifications,
      trash: enTrash,
      insights: enInsights,
      backups: enBackups,
      calendar: enCalendar,
      quality: enQuality,
      gatekeeper: enGatekeeper,
      history: enHistory,
      streamPause: enStreamPause,
      catalog: enCatalog,
      people: enPeople,
      converted: enConverted,
      delivery: enDelivery,
      devices: enDevices,
      live: enLive,
      liveTv: enLiveTv,
      music: enMusic,
      origins: enOrigins,
      privacy: enPrivacy,
      apiKeys: enApiKeys,
      signals: enSignals,
      standing: enStanding,
      automations: enAutomations,
    },
  },
} as const;

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/**
 * Formats a byte count for people, in binary steps with the language's
 * decimal separator: 1.2 TB, 1,2 TB. Used through `{{value, bytes}}` in
 * translations, on the web and in notifications.
 */
export function formatBytes(bytes: number, lang: string = DEFAULT_LANGUAGE): string {
  if (!Number.isFinite(bytes)) return '–';
  let v = Math.abs(bytes);
  let i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 100 || i === 0 ? 0 : 1;
  const text = new Intl.NumberFormat(lang, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  }).format(v);
  return `${bytes < 0 ? '−' : ''}${text} ${BYTE_UNITS[i]}`;
}
