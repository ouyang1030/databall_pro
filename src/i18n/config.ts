import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '../../locales/en.json'
import fr from '../../locales/fr.json'
import de from '../../locales/de.json'
import es from '../../locales/es.json'
import zh from '../../locales/zh.json'
import ko from '../../locales/ko.json'
import ja from '../../locales/ja.json'
import ar from '../../locales/ar.json'

const resources = {
  en: { translation: en },
  fr: { translation: fr },
  de: { translation: de },
  es: { translation: es },
  zh: { translation: zh },
  ko: { translation: ko },
  ja: { translation: ja },
  ar: { translation: ar },
}

// RTL language detection (includes languages not yet in resources for future expansion)
const rtlLanguages = ['ar', 'he', 'fa', 'ur']

i18n.use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false, // React already escapes
  },
})

// Update document direction and lang on language change
i18n.on('languageChanged', lng => {
  const dir = rtlLanguages.includes(lng) ? 'rtl' : 'ltr'
  document.documentElement.dir = dir
  document.documentElement.lang = lng
  import('@/lib/cross-window-sync')
    .then(({ emitLanguageChanged }) => emitLanguageChanged(lng))
    .catch(() => undefined)
})

export default i18n

// Export for use in non-React contexts (like menu building)
export { i18n }

// Helper to get available languages
export const availableLanguages = Object.keys(resources)
