import { useCallback, useSyncExternalStore } from 'react'
import i18n, { availableLanguages } from '@/i18n/config'
import { useUpdatePreferences } from '@/services/preferences'
import { logger } from '@/lib/logger'

function subscribe(onStoreChange: () => void): () => void {
  i18n.on('languageChanged', onStoreChange)
  return () => i18n.off('languageChanged', onStoreChange)
}

function getSnapshot(): string {
  return i18n.resolvedLanguage ?? i18n.language
}

/**
 * The active language code, as reactive state.
 *
 * Reading `i18n.language` straight from the module import during render does
 * not work here: React Compiler treats the import as immutable, caches the
 * read, and the expression never advances after `changeLanguage()`. The
 * component still re-renders (`useTranslation` sees the event) but keeps
 * handing React the language it saw first — which silently pins a controlled
 * `<Select value>` to the startup language.
 */
export function useCurrentLanguage(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/**
 * Switch the interface language and persist the choice.
 *
 * The single owner of that pair, the way `ThemeProvider.setThemeValue` owns
 * the theme: the Preferences dialog and the native Language menu both come
 * through here, so neither can apply a language it forgets to save. A failed
 * save rolls the language back rather than leaving the UI and
 * preferences.json disagreeing.
 */
export function useSetLanguage(): (language: string) => void {
  const updatePreferences = useUpdatePreferences()

  return useCallback(
    (next: string) => {
      if (!availableLanguages.includes(next)) {
        logger.warn('Ignoring language with no translations', {
          language: next,
        })
        return
      }
      const previous = i18n.resolvedLanguage ?? i18n.language
      if (next === previous) return

      void i18n.changeLanguage(next)
      updatePreferences.mutate(
        { language: next },
        {
          onError: error => {
            logger.error('Failed to persist language preference', {
              language: next,
              error,
            })
            void i18n.changeLanguage(previous)
          },
        }
      )
    },
    [updatePreferences]
  )
}
