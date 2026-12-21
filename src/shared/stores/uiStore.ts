import { create } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { FifaRowKind, TeamSide } from '@/lib/bindings'
import {
  TIMELINE_GROUPING_MODES,
  type TimelineGroupingMode,
} from '@/features/timeline/utils/groupAnnotations'
import {
  storedTimelineFilter,
  type TimelineFilter,
} from '@/features/timeline/utils/timelineFilter'

function canPersistUIState(): boolean {
  try {
    const label = getCurrentWindow().label
    if (label) return label === 'main'
  } catch {
    // Browser previews do not have Tauri window metadata.
  }
  return !new URLSearchParams(window.location.search).has('window')
}

/** The team choice that shows both teams. */
export const ALL_TEAMS = 'all'
export type TimelineTeamChoice = typeof ALL_TEAMS | TeamSide

/**
 * The Timeline's row filter: FIFA's kind, and the team, which applies to
 * every annotation with one.
 */
export interface TimelineFifaFilter {
  kind: FifaRowKind
  team: TimelineTeamChoice
}

const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

/** A stored filter; one remembering a FIFA team code shows both teams. */
function storedFifaFilter(value: unknown): TimelineFifaFilter | null {
  const filter = value as Partial<Record<keyof TimelineFifaFilter, unknown>>
  if (
    typeof filter !== 'object' ||
    filter === null ||
    !FIFA_ROW_KINDS.includes(filter.kind as FifaRowKind)
  )
    return null
  const team = filter.team === 'home' || filter.team === 'away'
  return {
    kind: filter.kind as FifaRowKind,
    team: team ? (filter.team as TeamSide) : ALL_TEAMS,
  }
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
  /** Last FIFA row filter by project id. */
  timelineFifaFilters: Record<string, TimelineFifaFilter>
  /** What narrows the Timeline's annotations, by project id. */
  timelineFilters: Record<string, TimelineFilter>
  /** Last Category/Subcategory grouping of the Timeline by project id. */
  timelineGroupingModes: Record<string, TimelineGroupingMode>
  /** Qualifier groups the matrix hides, by project id; null is no group. */
  timelineMatrixHiddenGroups: Record<string, (string | null)[]>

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
  setTimelineFilter: (projectId: string, filter: TimelineFilter) => void
  setTimelineGroupingMode: (
    projectId: string,
    mode: TimelineGroupingMode
  ) => void
  setTimelineMatrixHiddenGroups: (
    projectId: string,
    groups: (string | null)[]
  ) => void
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
        timelineFilters: {},
        timelineGroupingModes: {},
        timelineMatrixHiddenGroups: {},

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

        setTimelineFilter: (projectId, filter) =>
          set(
            state => ({
              timelineFilters: {
                ...state.timelineFilters,
                [projectId]: filter,
              },
            }),
            undefined,
            'setTimelineFilter'
          ),

        setTimelineGroupingMode: (projectId, mode) =>
          set(
            state => ({
              timelineGroupingModes: {
                ...state.timelineGroupingModes,
                [projectId]: mode,
              },
            }),
            undefined,
            'setTimelineGroupingMode'
          ),

        setTimelineMatrixHiddenGroups: (projectId, groups) =>
          set(
            state => ({
              timelineMatrixHiddenGroups: {
                ...state.timelineMatrixHiddenGroups,
                [projectId]: groups,
              },
            }),
            undefined,
            'setTimelineMatrixHiddenGroups'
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
          timelineFilters: state.timelineFilters,
          timelineGroupingModes: state.timelineGroupingModes,
          timelineMatrixHiddenGroups: state.timelineMatrixHiddenGroups,
        }),
        merge: (persisted, current) => {
          const stored = persisted as Partial<UIState> | undefined
          const embedded = stored?.codeWindowEmbedded
          const filters = Object.fromEntries(
            Object.entries(stored?.timelineFifaFilters ?? {}).flatMap(
              ([projectId, value]) => {
                const filter = storedFifaFilter(value)
                return filter ? [[projectId, filter]] : []
              }
            )
          )
          const timelineFilters = Object.fromEntries(
            Object.entries(stored?.timelineFilters ?? {}).flatMap(
              ([projectId, value]) => {
                const filter = storedTimelineFilter(value)
                return filter ? [[projectId, filter]] : []
              }
            )
          )
          const modes = Object.fromEntries(
            Object.entries(stored?.timelineGroupingModes ?? {}).filter(
              ([, mode]) => TIMELINE_GROUPING_MODES.includes(mode)
            )
          )
          const hiddenGroups = Object.fromEntries(
            Object.entries(stored?.timelineMatrixHiddenGroups ?? {}).filter(
              ([, groups]) =>
                Array.isArray(groups) &&
                groups.every(
                  group => group === null || typeof group === 'string'
                )
            )
          )
          return {
            ...current,
            codeWindowEmbedded:
              typeof embedded === 'boolean'
                ? embedded
                : current.codeWindowEmbedded,
            timelineFifaFilters: filters,
            timelineFilters,
            timelineGroupingModes: modes,
            timelineMatrixHiddenGroups: hiddenGroups,
          }
        },
      }
    ),
    {
      name: 'ui-store',
    }
  )
)
