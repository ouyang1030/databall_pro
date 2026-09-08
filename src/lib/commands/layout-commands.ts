import { PanelBottom, PanelRight } from 'lucide-react'
import type { AppCommand } from './types'
import { useUIStore } from '@/shared/stores/uiStore'
import { useProjectStore } from '@/shared/stores/projectStore'

/** Both panels live in WorkspaceLayout, which only renders with a project open. */
const hasWorkspace = () => useProjectStore.getState().currentProject !== null

/** Collapse/expand the two panels WorkspaceLayout marks as collapsible. */
export const layoutCommands: AppCommand[] = [
  {
    id: 'toggle-pitch-panel',
    labelKey: 'commands.togglePitchPanel.label',
    descriptionKey: 'commands.togglePitchPanel.description',
    icon: PanelRight,
    group: 'layout',
    shortcut: '⌘+1',
    keywords: ['pitch', 'panel', 'layout', 'collapse', 'hide', 'show'],
    isAvailable: hasWorkspace,

    execute: () => {
      useUIStore.getState().togglePitchPanel()
    },
  },

  {
    id: 'toggle-details-panel',
    labelKey: 'commands.toggleDetailsPanel.label',
    descriptionKey: 'commands.toggleDetailsPanel.description',
    icon: PanelBottom,
    group: 'layout',
    shortcut: '⌘+2',
    keywords: ['details', 'panel', 'layout', 'collapse', 'hide', 'show'],
    isAvailable: hasWorkspace,

    execute: () => {
      useUIStore.getState().toggleDetailsPanel()
    },
  },
]
