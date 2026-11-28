/**
 * Interface translations (FR-046 to FR-050, research §12). French is the default and the
 * fallback; no language detector is installed, so the browser language is never used
 * (FR-047). The starting language comes from the language preference store.
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './en.json';
import fr from './fr.json';
import type { Language } from './format';

export const LANGUAGES: readonly Language[] = ['fr', 'en'];

export async function initI18n(language: Language = 'fr'): Promise<typeof i18n> {
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      resources: {
        fr: { translation: fr },
        en: { translation: en },
      },
      lng: language,
      fallbackLng: 'fr',
      supportedLngs: LANGUAGES as Language[],
      interpolation: { escapeValue: false },
      returnNull: false,
    });
  } else if (i18n.language !== language) {
    await i18n.changeLanguage(language);
  }
  return i18n;
}

export { i18n };
export type { Language };
