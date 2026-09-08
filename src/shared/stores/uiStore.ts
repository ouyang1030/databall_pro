import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface UIState {
  commandPaletteOpen: boolean
  preferencesOpen: boolean
  aboutOpen: boolean
  lastQuickPaneEntry: string | null
  codeWindowOpen: boolean
  codeWindowEmbedded: boolean
  pendingUpdateCheck: boolean
  dataQualityOpen: boolean
  /** Collapsed state of the two collapsible workspace panels. The panels are
   *  driven imperatively by WorkspaceLayout; this is the shared truth the
   *  shortcuts and the command palette act on. */
  pitchPanelCollapsed: boolean
  detailsPanelCollapsed: boolean

  toggleCommandPalette: () => void
  setCommandPaletteOpen: (open: boolean) => void
  togglePreferences: () => void
  setPreferencesOpen: (open: boolean) => void
  toggleAbout: () => void
  setAboutOpen: (open: boolean) => void
  setLastQuickPaneEntry: (text: string) => void
  setCodeWindowOpen: (open: boolean) => void
  setCodeWindowEmbedded: (embedded: boolean) => void
  setPendingUpdateCheck: (pending: boolean) => void
  openAboutAndCheckUpdates: () => void
  setDataQualityOpen: (open: boolean) => void
  togglePitchPanel: () => void
  setPitchPanelCollapsed: (collapsed: boolean) => void
  toggleDetailsPanel: () => void
  setDetailsPanelCollapsed: (collapsed: boolean) => void
}

export const useUIStore = create<UIState>()(
  devtools(
    set => ({
      commandPaletteOpen: false,
      preferencesOpen: false,
      aboutOpen: false,
      lastQuickPaneEntry: null,
      codeWindowOpen: false,
      codeWindowEmbedded: false,
      pendingUpdateCheck: false,
      dataQualityOpen: false,
      pitchPanelCollapsed: false,
      detailsPanelCollapsed: false,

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

      setAboutOpen: open => set({ aboutOpen: open }, undefined, 'setAboutOpen'),

      setLastQuickPaneEntry: text =>
        set({ lastQuickPaneEntry: text }, undefined, 'setLastQuickPaneEntry'),

      setCodeWindowOpen: open =>
        set({ codeWindowOpen: open }, undefined, 'setCodeWindowOpen'),

      setCodeWindowEmbedded: embedded =>
        set(
          { codeWindowEmbedded: embedded },
          undefined,
          'setCodeWindowEmbedded'
        ),

      setPendingUpdateCheck: pending =>
        set(
          { pendingUpdateCheck: pending },
          undefined,
          'setPendingUpdateCheck'
        ),

      openAboutAndCheckUpdates: () =>
        set(
          { aboutOpen: true, pendingUpdateCheck: true },
          undefined,
          'openAboutAndCheckUpdates'
        ),

      setDataQualityOpen: open =>
        set({ dataQualityOpen: open }, undefined, 'setDataQualityOpen'),

      togglePitchPanel: () =>
        set(
          state => ({ pitchPanelCollapsed: !state.pitchPanelCollapsed }),
          undefined,
          'togglePitchPanel'
        ),

      setPitchPanelCollapsed: collapsed =>
        set(
          { pitchPanelCollapsed: collapsed },
          undefined,
          'setPitchPanelCollapsed'
        ),

      toggleDetailsPanel: () =>
        set(
          state => ({ detailsPanelCollapsed: !state.detailsPanelCollapsed }),
          undefined,
          'toggleDetailsPanel'
        ),

      setDetailsPanelCollapsed: collapsed =>
        set(
          { detailsPanelCollapsed: collapsed },
          undefined,
          'setDetailsPanelCollapsed'
        ),
    }),
    {
      name: 'ui-store',
    }
  )
)
