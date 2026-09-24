import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { Project } from '@/lib/bindings'

export interface RecentProject {
  path: string
  lastOpened: number // Unix timestamp
}

interface ProjectState {
  currentProject: Project | null
  projectEpoch: number
  recentProjects: RecentProject[] // Recent project entries with timestamps
  newProjectDialogOpen: boolean
  newLiveProjectDialogOpen: boolean
  /**
   * Per-project 2D pitch flip preference, keyed by project directory (a stable
   * path; the project `id` is "p1" in every project DB so it can't be a key).
   * Persisted so the chosen orientation survives closing and reopening a project.
   */
  pitchFlippedByProject: Record<string, boolean>

  setCurrentProject: (project: Project | null) => void
  addRecentProject: (path: string) => void
  removeRecentProject: (path: string) => void
  clearProject: () => void
  setNewProjectDialogOpen: (open: boolean) => void
  setNewLiveProjectDialogOpen: (open: boolean) => void
  setProjectPitchFlipped: (projectDir: string, flipped: boolean) => void
}

export const useProjectStore = create<ProjectState>()(
  devtools(
    persist(
      set => ({
        currentProject: null,
        projectEpoch: 0,
        recentProjects: [],
        newProjectDialogOpen: false,
        newLiveProjectDialogOpen: false,
        pitchFlippedByProject: {},

        setCurrentProject: project =>
          set(
            state => ({
              currentProject: project,
              projectEpoch:
                state.projectEpoch +
                (state.currentProject?.projectDir !== project?.projectDir ||
                state.currentProject?.id !== project?.id
                  ? 1
                  : 0),
            }),
            undefined,
            'setCurrentProject'
          ),

        setProjectPitchFlipped: (projectDir, flipped) =>
          set(
            state => ({
              pitchFlippedByProject: {
                ...state.pitchFlippedByProject,
                [projectDir]: flipped,
              },
            }),
            undefined,
            'setProjectPitchFlipped'
          ),

        addRecentProject: path =>
          set(
            state => ({
              recentProjects: [
                { path, lastOpened: Date.now() },
                ...state.recentProjects.filter(p => p.path !== path),
              ].slice(0, 5), // Keep only 5 recent projects
            }),
            undefined,
            'addRecentProject'
          ),

        removeRecentProject: path =>
          set(
            state => ({
              recentProjects: state.recentProjects.filter(p => p.path !== path),
            }),
            undefined,
            'removeRecentProject'
          ),

        clearProject: () =>
          set(
            state => ({
              currentProject: null,
              projectEpoch: state.projectEpoch + 1,
            }),
            undefined,
            'clearProject'
          ),

        setNewProjectDialogOpen: open =>
          set(
            { newProjectDialogOpen: open },
            undefined,
            'setNewProjectDialogOpen'
          ),

        setNewLiveProjectDialogOpen: open =>
          set(
            { newLiveProjectDialogOpen: open },
            undefined,
            'setNewLiveProjectDialogOpen'
          ),
      }),
      {
        name: 'project-store',
        partialize: state => ({
          recentProjects: state.recentProjects,
          pitchFlippedByProject: state.pitchFlippedByProject,
        }),
      }
    ),
    {
      name: 'project-store',
    }
  )
)

/**
 * Snapshot which project is open. The returned check stays true until that
 * project is closed or replaced — `projectEpoch` changes on every switch — so
 * async work can drop results that arrive after the user moved on.
 */
export function captureProjectGuard(): () => boolean {
  const epoch = useProjectStore.getState().projectEpoch
  return () => useProjectStore.getState().projectEpoch === epoch
}
