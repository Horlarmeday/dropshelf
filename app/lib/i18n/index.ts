// i18next setup for the embedded app shell.
//
// PRD §"Cross-cutting → i18n Scaffold": every visible string is referenced by
// key. English is the only bundle for MVP; additional locales can be added by
// dropping JSON files in ./locales and extending `resources`.

import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./locales/en.json";

export const defaultNS = "translation";

export const resources = {
  en: {
    translation: en,
  },
} as const;

if (!i18n.isInitialized) {
  i18n.use(initReactI18next).init({
    resources,
    lng: "en",
    fallbackLng: "en",
    defaultNS,
    interpolation: {
      escapeValue: false,
    },
    returnNull: false,
    react: {
      useSuspense: false,
    },
  });
}

// Vite HMR re-runs this module when en.json changes but does not re-run init(),
// so the singleton keeps the stale bundle. Re-bind on every evaluation.
i18n.addResourceBundle("en", defaultNS, en, true, true);

export default i18n;
