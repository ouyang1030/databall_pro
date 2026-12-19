import { create } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { FifaRowKind } from '@/lib/bindings'

function canPersistUIState(): boolean {
  try {
    const label = getCurrentWindow().label
    if (label) return label === 'main'
  } catch {
    // Browser previews do not have Tauri window metadata.
  }
  return !new URLSearchParams(window.location.search).has('window')
}

/** Which FIFA rows the Timeline shows: a kind of row, and a team code or all. */
export interface TimelineFifaFilter {
  kind: FifaRowKind
  team: string
}

const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

function isTimelineFifaFilter(value: unknown): value is TimelineFifaFilter {
  const filter = value as Partial<TimelineFifaFilter> | null
  return (
    typeof filter === 'object' &&
    filter !== null &&
    FIFA_ROW_KINDS.includes(filter.kind as FifaRowKind) &&
    typeof filter.team === 'string'
  )
}

interface UIState {
  commandPaletteOpen: boolean
  preferencesOpen: boolean
  aboutOpen: boolean
  codeWindowOpen: boolean
  codeWindowEmbedded: boolean
  pendingUpdateCheck: boolean
  dataQualityOpen: boolean
  /** Collapsed state of the two collapsible workspace panels. The panels are
   *  driven imperatively by WorkspaceLayout; this is the shared truth the
   *  shortcuts and the command palette act on. */
  pitchPanelCollapsed: boolean
  detailsPanelCollapsed: boolean
  /** Each project's last FIFA row filter on the Timeline, by project id. */
  timelineFifaFilters: Record<string, TimelineFifaFilter>

  toggleCommandPalette: () => void
  setCommandPaletteOpen: (open: boolean) => void
  togglePreferences: () => void
  setPreferencesOpen: (open: boolean) => void
  toggleAbout: () => void
  setAboutOpen: (open: boolean) => void
  setCodeWindowOpen: (open: boolean) => void
  setCodeWindowEmbedded: (embedded: boolean) => void
  setPendingUpdateCheck: (pending: boolean) => void
  openAboutAndCheckUpdates: () => void
  setDataQualityOpen: (open: boolean) => void
  togglePitchPanel: () => void
  setPitchPanelCollapsed: (collapsed: boolean) => void
  toggleDetailsPanel: () => void
  setDetailsPanelCollapsed: (collapsed: boolean) => void
  setTimelineFifaFilter: (projectId: string, filter: TimelineFifaFilter) => void
}

export const useUIStore = create<UIState>()(
  devtools(
    persist(
      set => ({
        commandPaletteOpen: false,
        preferencesOpen: false,
        aboutOpen: false,
        codeWindowOpen: false,
        codeWindowEmbedded: false,
        pendingUpdateCheck: false,
        dataQualityOpen: false,
        pitchPanelCollapsed: false,
        detailsPanelCollapsed: false,
        timelineFifaFilters: {},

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

        setTimelineFifaFilter: (projectId, filter) =>
          set(
            state => ({
              timelineFifaFilters: {
                ...state.timelineFifaFilters,
                [projectId]: filter,
              },
            }),
            undefined,
            'setTimelineFifaFilter'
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
        storage: createJSONStorage(() => ({
          getItem: name => localStorage.getItem(name),
          setItem: (name, value) => {
            // Auxiliary windows must not overwrite the main window's choice
            // when they update their own dialogs or other temporary UI state.
            if (canPersistUIState()) localStorage.setItem(name, value)
          },
          removeItem: name => {
            if (canPersistUIState()) localStorage.removeItem(name)
          },
        })),
        partialize: state => ({
          codeWindowEmbedded: state.codeWindowEmbedded,
          timelineFifaFilters: state.timelineFifaFilters,
        }),
        merge: (persisted, current) => {
          const stored = persisted as Partial<UIState> | undefined
          const embedded = stored?.codeWindowEmbedded
          const filters = Object.fromEntries(
            Object.entries(stored?.timelineFifaFilters ?? {}).filter(
              ([, filter]) => isTimelineFifaFilter(filter)
            )
          )
          return {
            ...current,
            codeWindowEmbedded:
              typeof embedded === 'boolean'
                ? embedded
                : current.codeWindowEmbedded,
            timelineFifaFilters: filters,
          }
        },
      }
    ),
    {
      name: 'ui-store',
    }
  )
)
