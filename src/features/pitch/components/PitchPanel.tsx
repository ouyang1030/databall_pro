import { open } from '@tauri-apps/plugin-dialog'
import { Button } from '@/components/ui/button'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { Loader2 } from 'lucide-react'
import { PitchCanvas } from './PitchCanvas'
import { SyncControls } from '@/features/sync/components/SyncControls'

/**
 * PitchPanel - 2D pitch visualization with tracking data
 */
export function PitchPanel() {
  const { isImporting, importTrackingData, error, hasData } = useTrackingStore()

  const handleImport = async () => {
    const file = await open({
      multiple: false,
      filters: [
        {
          name: 'CSV Tracking Data',
          extensions: ['csv'],
        },
      ],
    })

    if (file) {
      await importTrackingData(file)
    }
  }

  // Show canvas if we have data, otherwise show import UI
  if (hasData) {
    return (
      <div className="relative h-full w-full group">
        <PitchCanvas />

        {/* Sync Controls Overlay - Visible on Hover or always? Let's keep it visible for now or bottom-center */}
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
          <SyncControls />
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-zinc-900 text-zinc-400">
      <div className="text-center">
        <p className="text-sm font-medium mb-4">Pitch Panel</p>

        {isImporting ? (
          <div className="flex items-center gap-2 justify-center">
            <Loader2 className="animate-spin h-4 w-4" />
            <span className="text-sm">Importing data...</span>
          </div>
        ) : (
          <Button onClick={handleImport} variant="secondary" size="sm">
            Import Tracking Data
          </Button>
        )}

        {error && (
          <p className="text-red-500 mt-2 text-xs max-w-[200px] break-words">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
