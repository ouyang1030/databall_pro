import { open } from '@tauri-apps/plugin-dialog'
import { Button } from '@/components/ui/button'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/store/ui-store'
import { Loader2 } from 'lucide-react'
import { PitchCanvas } from './PitchCanvas'
import { SyncControls } from '@/features/sync/components/SyncControls'
import { CodeWindowPanel } from '@/features/codewindow/components/CodeWindowPanel'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'

/**
 * PitchPanel - 2D pitch visualization with tracking data.
 * When the Code Window is embedded, the panel splits vertically:
 * Code Window on top, pitch on bottom, with a draggable handle (0–100%).
 */
export function PitchPanel() {
  const { isImporting, importTrackingData, error, hasData } = useTrackingStore()
  const codeWindowEmbedded = useUIStore(state => state.codeWindowEmbedded)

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

  const pitchContent = hasData ? (
    <div className="relative h-full w-full group">
      <PitchCanvas />
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <SyncControls />
      </div>
    </div>
  ) : (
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

  if (codeWindowEmbedded) {
    return (
      <ResizablePanelGroup
        direction="vertical"
        autoSaveId="pitch-panel-embedded-code-window"
      >
        <ResizablePanel defaultSize={50} minSize={0} id="embedded-pitch">
          {pitchContent}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={50} minSize={0} id="embedded-code-window">
          <CodeWindowPanel embedded />
        </ResizablePanel>
      </ResizablePanelGroup>
    )
  }

  return pitchContent
}
