import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { Project } from '@/lib/bindings'

export interface RecentProject {
  path: string
  lastOpened: number // Unix timestamp
}

interface ProjectState {
  currentProject: Project | null
  recentProjects: RecentProject[] // Recent project entries with timestamps
  newProjectDialogOpen: boolean
  newLiveProjectDialogOpen: boolean

  setCurrentProject: (project: Project | null) => void
  addRecentProject: (path: string) => void
  removeRecentProject: (path: string) => void
  clearProject: () => void
  setNewProjectDialogOpen: (open: boolean) => void
  setNewLiveProjectDialogOpen: (open: boolean) => void
}

export const useProjectStore = create<ProjectState>()(
  devtools(
    persist(
      set => ({
        currentProject: null,
        recentProjects: [],
        newProjectDialogOpen: false,
        newLiveProjectDialogOpen: false,

        setCurrentProject: project =>
          set({ currentProject: project }, undefined, 'setCurrentProject'),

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
          set({ currentProject: null }, undefined, 'clearProject'),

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
        }),
      }
    ),
    {
      name: 'project-store',
    }
  )
)
