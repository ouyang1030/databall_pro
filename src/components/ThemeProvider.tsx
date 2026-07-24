import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { emit, listen } from '@tauri-apps/api/event'
import { ThemeProviderContext, type Theme } from '@/lib/theme-context'
import { usePreferences, useUpdatePreferences } from '@/services/preferences'
import {
  applyDocumentTheme,
  isTheme,
  readCachedTheme,
  syncNativeWindowTheme,
  SYSTEM_DARK_QUERY,
  THEME_STORAGE_KEY,
} from '@/lib/theme'
import { logger } from '@/lib/logger'

interface ThemeProviderProps {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
}

function broadcastThemePreference(theme: Theme) {
  void emit('theme-changed', theme).catch(error => {
    logger.warn('Failed to broadcast theme preference', { theme, error })
  })
}

export function ThemeProvider({
  children,
  defaultTheme = 'dark',
  storageKey = THEME_STORAGE_KEY,
  ...props
}: ThemeProviderProps) {
  const [theme, setTheme] = useState<Theme>(() =>
    readCachedTheme(localStorage, defaultTheme, storageKey)
  )

  const { data: preferences } = usePreferences()
  const updatePreferences = useUpdatePreferences()
  const hasHydratedPreference = useRef(false)

  // Persistent preferences become canonical once IPC resolves; localStorage
  // exists only to avoid an unthemed first paint.
  useLayoutEffect(() => {
    if (
      isTheme(preferences?.theme) &&
      !hasHydratedPreference.current &&
      !updatePreferences.isPending
    ) {
      hasHydratedPreference.current = true
      localStorage.setItem(storageKey, preferences.theme)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Syncing with external async preferences on initial load
      setTheme(preferences.theme)
    }
  }, [preferences?.theme, storageKey, updatePreferences.isPending])

  useLayoutEffect(() => {
    const root = window.document.documentElement
    const mediaQuery = window.matchMedia(SYSTEM_DARK_QUERY)
    const applyTheme = (isDark: boolean) =>
      applyDocumentTheme(root, theme, isDark)

    if (theme === 'system') {
      applyTheme(mediaQuery.matches)
      void syncNativeWindowTheme(theme)

      const handleChange = (e: MediaQueryListEvent) => applyTheme(e.matches)
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }

    applyTheme(false)
    void syncNativeWindowTheme(theme)
  }, [theme])

  // useCallback retained: referenced by the addEventListener effect deps
  // below. Without it, eslint's exhaustive-deps (which isn't React-Compiler-
  // aware) flags the function as unstable and the listener gets re-bound
  // every render.
  const setThemeValue = useCallback(
    (newTheme: Theme) => {
      if (!isTheme(newTheme) || newTheme === theme) return
      const previousTheme = theme
      localStorage.setItem(storageKey, newTheme)
      setTheme(newTheme)
      updatePreferences.mutate(
        { theme: newTheme },
        {
          onSuccess: () => broadcastThemePreference(newTheme),
          onError: error => {
            logger.error('Failed to persist theme preference', {
              theme: newTheme,
              error,
            })
            localStorage.setItem(storageKey, previousTheme)
            setTheme(previousTheme)
          },
        }
      )
    },
    [storageKey, theme, updatePreferences]
  )

  const value = {
    theme,
    setTheme: setThemeValue,
  }

  useEffect(() => {
    const handleSetTheme = (e: Event) => {
      const customEvent = e as CustomEvent<Theme>
      setThemeValue(customEvent.detail)
    }
    window.document.addEventListener('app:set-theme', handleSetTheme)
    return () =>
      window.document.removeEventListener('app:set-theme', handleSetTheme)
  }, [setThemeValue])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    listen<Theme>('theme-changed', event => {
      if (!isTheme(event.payload)) return
      hasHydratedPreference.current = true
      localStorage.setItem(storageKey, event.payload)
      setTheme(event.payload)
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error => {
        logger.warn('Failed to listen for cross-window theme changes', {
          error,
        })
      })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [storageKey])

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}
