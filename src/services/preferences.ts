import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { logger } from '@/lib/logger'
import { commands, type AppPreferences } from '@/lib/tauri-bindings'
import type { Theme } from '@/lib/theme-context'

// Query keys for preferences
export const preferencesQueryKeys = {
  all: ['preferences'] as const,
  preferences: () => [...preferencesQueryKeys.all] as const,
}

// Shared query options so both the `usePreferences` hook and imperative
// `queryClient.fetchQuery` callers (App startup) hit the SAME cache entry —
// preferences are read from disk once and the result warms the hook's cache.
export const preferencesQueryOptions = {
  queryKey: preferencesQueryKeys.preferences(),
  queryFn: async (): Promise<AppPreferences> => {
    logger.debug('Loading preferences from backend')
    const result = await commands.loadPreferences()

    if (result.status === 'error') {
      // Return defaults if preferences file doesn't exist yet
      logger.warn('Failed to load preferences, using defaults', {
        error: result.error,
      })
      return {
        theme: 'dark',
        pitch_appearance: 'schematic',
        language: null,
        last_project_path: null,
      }
    }

    // Only the shape, not the values: `last_project_path` is an absolute path
    // under the user's home directory and this line reaches the on-disk log.
    logger.info('Preferences loaded successfully', {
      theme: result.data.theme,
      language: result.data.language,
      hasLastProject: result.data.last_project_path != null,
    })
    return result.data
  },
  staleTime: 1000 * 60 * 5, // 5 minutes
  gcTime: 1000 * 60 * 10, // 10 minutes
}

// TanStack Query hooks following the architectural patterns
export function usePreferences() {
  return useQuery(preferencesQueryOptions)
}

export type PreferencesPatch = Omit<Partial<AppPreferences>, 'theme'> & {
  theme?: Theme
}

async function loadPreferencesForUpdate(): Promise<AppPreferences> {
  const result = await commands.loadPreferences()
  if (result.status === 'error') throw new Error(result.error)
  return result.data
}

export async function savePreferencesPatch(
  current: AppPreferences,
  patch: PreferencesPatch
): Promise<AppPreferences> {
  const next = { ...current, ...patch }
  const result = await commands.savePreferences(next)
  if (result.status === 'error') throw new Error(result.error)
  return next
}

/** Serial persistent-preference mutation. Callers update transient UI
 * immediately, while the query cache advances only after the atomic backend
 * save succeeds. */
export function useUpdatePreferences() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (patch: PreferencesPatch) => {
      const current =
        queryClient.getQueryData<AppPreferences>(
          preferencesQueryKeys.preferences()
        ) ?? (await loadPreferencesForUpdate())
      return savePreferencesPatch(current, patch)
    },
    onSuccess: preferences => {
      queryClient.setQueryData(preferencesQueryKeys.preferences(), preferences)
    },
    scope: { id: 'preferences' },
  })
}
