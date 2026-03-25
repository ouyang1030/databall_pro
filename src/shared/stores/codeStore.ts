import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands } from '@/lib/bindings'
import type { CodingScheme, Formation, Phase, Subphase } from '@/lib/bindings'
import { logger } from '@/lib/logger'

export interface ShortcutContext {
  formation: Formation
  phase: Phase
  subphase: Subphase
}

interface CodeState {
  activeScheme: CodingScheme | null
  isLoading: boolean
  error: string | null
  shortcuts: Record<string, ShortcutContext>
}

interface CodeActions {
  importScheme: (projectPath: string, jsonPath: string) => Promise<void>
  fetchActiveScheme: (projectPath: string) => Promise<void>
  mapShortcuts: () => void
}

export const useCodeStore = create<CodeState & CodeActions>()(
  devtools(
    (set, get) => ({
      activeScheme: null,
      isLoading: false,
      error: null,
      shortcuts: {},

      importScheme: async (projectPath, jsonPath) => {
        set({ isLoading: true, error: null })
        try {
          const result = await commands.importCodingScheme(
            projectPath,
            jsonPath
          )
          if (result.status === 'ok') {
            set({ activeScheme: result.data })
            get().mapShortcuts()
            logger.info('Coding scheme imported successfully', {
              schemeMatch: result.data.name,
            })
          } else {
            set({ error: result.error.message })
            logger.error('Failed to import coding scheme', {
              error: result.error,
            })
          }
        } catch (e) {
          set({ error: 'Unexpected error importing scheme' })
          logger.error('Unexpected error importing scheme', { error: e })
        } finally {
          set({ isLoading: false })
        }
      },

      fetchActiveScheme: async projectPath => {
        set({ isLoading: true, error: null })
        try {
          const result = await commands.getActiveScheme(projectPath)
          if (result.status === 'ok') {
            const scheme = result.data
            set({ activeScheme: scheme })
            if (scheme) {
              get().mapShortcuts()
            }
          }
        } catch {
          set({ error: 'Unexpected error fetching scheme' })
        } finally {
          set({ isLoading: false })
        }
      },

      mapShortcuts: () => {
        const { activeScheme } = get()
        if (!activeScheme) return

        const shortcuts: Record<string, ShortcutContext> = {}

        // Traverse hierarchy: Phase -> Subphase -> Formation
        activeScheme.phases.forEach(phase => {
          phase.subphases.forEach(subphase => {
            subphase.formations.forEach(formation => {
              if (formation.shortcut) {
                // Normalize keys to lowercase?
                // Depending on how we handle "Shift+B" or just "B".
                // For now assuming single keys or simple strings
                // Store full context
                shortcuts[formation.shortcut.toLowerCase()] = {
                  formation,
                  phase,
                  subphase,
                }
              }
            })
          })
        })

        set({ shortcuts })
        logger.debug('Shortcuts mapped', {
          count: Object.keys(shortcuts).length,
        })
      },
    }),
    { name: 'code-store' }
  )
)
