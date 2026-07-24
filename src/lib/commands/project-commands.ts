import { useProjectStore } from '@/shared/stores/projectStore'
import { pickAndOpenProject, closeCurrentProject } from '@/lib/project-actions'
import type { AppCommand } from './types'

export const projectCommands: AppCommand[] = [
  {
    id: 'new-project',
    labelKey: 'commands.newProject.label',
    descriptionKey: 'commands.newProject.description',
    group: 'project',
    shortcut: '⌘+N',
    keywords: ['new', 'project', 'create'],

    execute: () => {
      useProjectStore.getState().setNewProjectDialogOpen(true)
    },
  },

  {
    id: 'open-project',
    labelKey: 'commands.openProject.label',
    descriptionKey: 'commands.openProject.description',
    group: 'project',
    shortcut: '⌘+O',
    keywords: ['open', 'project', 'load'],

    execute: pickAndOpenProject,
  },

  {
    id: 'close-project',
    labelKey: 'commands.closeProject.label',
    descriptionKey: 'commands.closeProject.description',
    group: 'project',
    keywords: ['close', 'project', 'home'],

    execute: closeCurrentProject,

    isAvailable: () => useProjectStore.getState().currentProject !== null,
  },
]
