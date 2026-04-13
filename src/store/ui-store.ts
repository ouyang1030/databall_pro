import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface UIState {
  commandPaletteOpen: boolean
  preferencesOpen: boolean
  aboutOpen: boolean
  lastQuickPaneEntry: string | null
  codeWindowOpen: boolean

  toggleCommandPalette: () => void
  setCommandPaletteOpen: (open: boolean) => void
  togglePreferences: () => void
  setPreferencesOpen: (open: boolean) => void
  toggleAbout: () => void
  setAboutOpen: (open: boolean) => void
  setLastQuickPaneEntry: (text: string) => void
  setCodeWindowOpen: (open: boolean) => void
}

export const useUIStore = create<UIState>()(
  devtools(
    set => ({
      commandPaletteOpen: false,
      preferencesOpen: false,
      aboutOpen: false,
      lastQuickPaneEntry: null,
      codeWindowOpen: false,

      toggleCommandPalette: () =>
        set(
          state => ({ commandPaletteOpen: !state.commandPaletteOpen }),
          undefined,
          'toggleCommandPalette'
        ),

      setCommandPaletteOpen: open =>
        set({ commandPaletteOpen: open }, undefined, 'setCommandPaletteOpen'),

      togglePreferences: () =>
        set(
          state => ({ preferencesOpen: !state.preferencesOpen }),
          undefined,
          'togglePreferences'
        ),

      setPreferencesOpen: open =>
        set({ preferencesOpen: open }, undefined, 'setPreferencesOpen'),

      toggleAbout: () =>
        set(
          state => ({ aboutOpen: !state.aboutOpen }),
          undefined,
          'toggleAbout'
        ),

      setAboutOpen: open =>
        set({ aboutOpen: open }, undefined, 'setAboutOpen'),

      setLastQuickPaneEntry: text =>
        set({ lastQuickPaneEntry: text }, undefined, 'setLastQuickPaneEntry'),

      setCodeWindowOpen: open =>
        set({ codeWindowOpen: open }, undefined, 'setCodeWindowOpen'),
    }),
    {
      name: 'ui-store',
    }
  )
)
