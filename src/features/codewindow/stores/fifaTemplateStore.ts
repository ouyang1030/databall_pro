import { create } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'
import type { CodeWindowLayout, FifaRowKind } from '@/lib/bindings'

export type FifaTemplates = Partial<Record<FifaRowKind, CodeWindowLayout>>

interface FifaTemplateState {
  /** The FIFA templates last built from a project's FIFA annotations. */
  templates: FifaTemplates
  remember: (templates: FifaTemplates) => void
}

const isLayout = (value: unknown): value is CodeWindowLayout =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as CodeWindowLayout).buttons)

/**
 * FIFA templates kept on this machine, so that every project's Code Window
 * offers FIFA's scheme, not only the projects holding FIFA annotations.
 */
export const useFifaTemplateStore = create<FifaTemplateState>()(
  devtools(
    persist(
      set => ({
        templates: {},
        remember: templates =>
          set({ templates }, undefined, 'rememberFifaTemplates'),
      }),
      {
        name: 'fifa-templates',
        storage: createJSONStorage(() => localStorage),
        partialize: state => ({ templates: state.templates }),
        merge: (persisted, current) => {
          const stored = (persisted as Partial<FifaTemplateState> | undefined)
            ?.templates
          return {
            ...current,
            templates: Object.fromEntries(
              Object.entries(stored ?? {}).filter(([, layout]) =>
                isLayout(layout)
              )
            ),
          }
        },
      }
    ),
    { name: 'fifa-templates' }
  )
)
