import { ClipboardCheck } from 'lucide-react'
import type { AppCommand } from './types'

export const analysisCommands: AppCommand[] = [
  {
    id: 'view-data-quality',
    labelKey: 'commands.viewDataQuality.label',
    descriptionKey: 'commands.viewDataQuality.description',
    icon: ClipboardCheck,
    group: 'analysis',
    keywords: ['quality', 'qc', 'import', 'tracking', 'sampling', 'coverage'],
    // Only meaningful once tracking data is loaded.
    isAvailable: context => context.hasTrackingData(),

    execute: context => {
      context.openDataQuality()
    },
  },
]
