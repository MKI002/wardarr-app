import type { TFunction } from 'i18next';
import { DEFAULT_LANGUAGE, formatBytes, resources } from '@wardarr/i18n';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { Msg } from '@wardarr/core';

// English only: the one bundle in packages/i18n. The page's lang attribute is set in index.html.
void i18next.use(initReactI18next).init({
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  resources,
  interpolation: { escapeValue: false },
});
// `{{free, bytes}}` in translations, for example in disk issues.
i18next.services.formatter?.add('bytes', (value: number, lng?: string) => formatBytes(value, lng));

export function tm(t: TFunction, msg: Msg): string {
  return t(msg.key, msg.params ?? {});
}

export default i18next;
