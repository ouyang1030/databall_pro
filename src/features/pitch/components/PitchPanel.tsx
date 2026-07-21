import { useEffect, useRef, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { Button } from '@/components/ui/button'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/store/ui-store'
import {
  Loader2,
  Upload,
  RefreshCw,
  Hexagon,
  LayoutGrid,
  Zap,
  Network,
  Shield,
} from 'lucide-react'
import { TwoBarsIcon } from './TwoBarsIcon'
import { PitchCanvas } from './PitchCanvas'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { SyncControls } from '@/features/sync/components/SyncControls'
import { CodeWindowPanel } from '@/features/codewindow/components/CodeWindowPanel'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'

type DragState = 'idle' | 'accept' | 'reject'

const CSV_EXTENSIONS = new Set(['csv'])

function isCsvPath(p: string) {
  const ext = p.split('.').pop()?.toLowerCase() ?? ''
  return CSV_EXTENSIONS.has(ext)
}

/**
 * PitchPanel - 2D pitch visualization with tracking data.
 * When the Code Window is embedded, the panel splits vertically:
 * Code Window on top, pitch on bottom, with a draggable handle (0–100%).
 *
 * Supports drag-and-drop of CSV tracking data files directly onto the panel.
 */
export function PitchPanel() {
  const { t } = useTranslation()
  const isImporting = useTrackingStore(state => state.isImporting)
  const importTrackingData = useTrackingStore(state => state.importTrackingData)
  const error = useTrackingStore(state => state.error)
  const hasImportedTrackingData = useTrackingStore(
    state => state.hasImportedTrackingData
  )
  const pitchFlipped = useTrackingStore(state => state.pitchFlipped)
  const setPitchFlipped = useTrackingStore(state => state.setPitchFlipped)
  const showConvexHull = useTrackingStore(state => state.showConvexHull)
  const setShowConvexHull = useTrackingStore(state => state.setShowConvexHull)
  const showVoronoi = useTrackingStore(state => state.showVoronoi)
  const setShowVoronoi = useTrackingStore(state => state.setShowVoronoi)
  const showTrails = useTrackingStore(state => state.showTrails)
  const setShowTrails = useTrackingStore(state => state.setShowTrails)
  const showFormation = useTrackingStore(state => state.showFormation)
  const setShowFormation = useTrackingStore(state => state.setShowFormation)
  const showMarking = useTrackingStore(state => state.showMarking)
  const setShowMarking = useTrackingStore(state => state.setShowMarking)
  const showTeamCenter = useTrackingStore(state => state.showTeamCenter)
  const setShowTeamCenter = useTrackingStore(state => state.setShowTeamCenter)
  const codeWindowEmbedded = useUIStore(state => state.codeWindowEmbedded)

  const panelRef = useRef<HTMLDivElement>(null)
  const [dragState, setDragState] = useState<DragState>('idle')
  // Track how many drag-enter events we've seen so leave only clears on final exit
  const dragDepth = useRef(0)

  // ── Tauri drag-drop event listeners ─────────────────────────────────────
  useEffect(() => {
    interface DragPayload {
      paths: string[]
      position: { x: number; y: number }
    }

    // Check whether the drag position is over this panel element
    const isOverPanel = (pos: { x: number; y: number }) => {
      const el = panelRef.current
      if (!el) return false
      const rect = el.getBoundingClientRect()
      return (
        pos.x >= rect.left &&
        pos.x <= rect.right &&
        pos.y >= rect.top &&
        pos.y <= rect.bottom
      )
    }

    const unlisteners: (() => void)[] = []

    listen<DragPayload>('tauri://drag-enter', event => {
      if (!isOverPanel(event.payload.position)) return
      dragDepth.current += 1
      const hasCsv = event.payload.paths.some(isCsvPath)
      setDragState(hasCsv ? 'accept' : 'reject')
    }).then(fn => unlisteners.push(fn))

    listen<DragPayload>('tauri://drag-over', event => {
      if (!isOverPanel(event.payload.position)) {
        // Cursor moved outside panel — reset
        if (dragDepth.current > 0) {
          dragDepth.current = 0
          setDragState('idle')
        }
        return
      }
      // Functional setState reads the latest value without forcing the effect
      // to re-subscribe whenever `dragState` changes (which would tear down
      // and rebuild every Tauri listener on each drag transition).
      setDragState(prev => {
        if (prev !== 'idle') return prev
        const hasCsv = event.payload.paths.some(isCsvPath)
        return hasCsv ? 'accept' : 'reject'
      })
    }).then(fn => unlisteners.push(fn))

    listen<DragPayload>('tauri://drag-drop', event => {
      dragDepth.current = 0
      setDragState('idle')

      if (!isOverPanel(event.payload.position)) return

      const [firstCsv] = event.payload.paths.filter(isCsvPath)
      if (firstCsv) {
        importTrackingData(firstCsv)
      }
    }).then(fn => unlisteners.push(fn))

    listen('tauri://drag-leave', () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragState('idle')
    }).then(fn => unlisteners.push(fn))

    return () => unlisteners.forEach(fn => fn())
  }, [importTrackingData])

  // ── File dialog import ───────────────────────────────────────────────────
  const handleImport = async () => {
    const file = await open({
      multiple: false,
      filters: [{ name: 'CSV Tracking Data', extensions: ['csv'] }],
    })
    if (file) await importTrackingData(file)
  }

  // ── Drop overlay ─────────────────────────────────────────────────────────
  const dropOverlay = dragState !== 'idle' && (
    <div
      className={[
        'absolute inset-0 z-50 flex flex-col items-center justify-center gap-3',
        'pointer-events-none transition-colors duration-150',
        dragState === 'accept'
          ? 'bg-blue-500/20 border-2 border-dashed border-blue-400'
          : 'bg-red-500/15 border-2 border-dashed border-red-400',
      ].join(' ')}
    >
      <Upload
        className={dragState === 'accept' ? 'text-blue-300' : 'text-red-400'}
        size={32}
      />
      <span
        className={[
          'text-sm font-medium',
          dragState === 'accept' ? 'text-blue-200' : 'text-red-300',
        ].join(' ')}
      >
        {dragState === 'accept'
          ? 'Drop CSV to import tracking data'
          : 'Only CSV files are supported'}
      </span>
    </div>
  )

  // ── Pitch content ─────────────────────────────────────────────────────────
  const pitchContent = hasImportedTrackingData ? (
    <div ref={panelRef} className="relative h-full w-full group">
      <PitchCanvas />

      {/* Overlay Toggle Buttons (Top-Left) */}
      <div className="absolute top-4 left-4 z-10 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
            showTrails
              ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
              : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
          )}
          onClick={() => setShowTrails(!showTrails)}
          title={t('pitch.controls.trails')}
        >
          <Zap
            className="h-4 w-4"
            fill={showTrails ? 'currentColor' : 'none'}
          />
        </Button>

        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
            showVoronoi
              ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
              : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
          )}
          onClick={() => setShowVoronoi(!showVoronoi)}
          title={t('pitch.controls.voronoi')}
        >
          <LayoutGrid
            className="h-4 w-4"
            fill={showVoronoi ? 'currentColor' : 'none'}
          />
        </Button>

        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
            showConvexHull
              ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
              : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
          )}
          onClick={() => setShowConvexHull(!showConvexHull)}
          title={t('pitch.controls.convexHull')}
        >
          <Hexagon
            className="h-4 w-4"
            fill={showConvexHull ? 'currentColor' : 'none'}
          />
        </Button>

        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
            showFormation
              ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
              : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
          )}
          onClick={() => setShowFormation(!showFormation)}
          title={t('pitch.controls.formation')}
        >
          <Network
            className="h-4 w-4"
            fill={showFormation ? 'currentColor' : 'none'}
          />
        </Button>

        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
            showMarking
              ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
              : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
          )}
          onClick={() => setShowMarking(!showMarking)}
          title={t('pitch.controls.marking')}
        >
          <Shield
            className="h-4 w-4"
            fill={showMarking ? 'currentColor' : 'none'}
          />
        </Button>

        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
            showTeamCenter
              ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
              : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
          )}
          onClick={() => setShowTeamCenter(!showTeamCenter)}
          title={t('pitch.controls.teamCenter')}
        >
          <TwoBarsIcon className="h-4 w-4" />
        </Button>
      </div>

      {/* Flip Pitch Button */}
      <div className="absolute top-4 right-4 z-10 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <Button
          variant="outline"
          size="icon"
          className="h-8 w-8 bg-zinc-900/90 hover:bg-zinc-800 border-zinc-800 text-zinc-300 hover:text-white backdrop-blur shadow-md"
          onClick={() => setPitchFlipped(!pitchFlipped)}
          title={t('pitch.controls.flip')}
        >
          <RefreshCw
            className={cn(
              'h-4 w-4',
              pitchFlipped && 'rotate-180 transition-transform duration-300'
            )}
          />
        </Button>
      </div>

      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <SyncControls />
      </div>
      {dropOverlay}
    </div>
  ) : (
    <div
      ref={panelRef}
      className="relative flex h-full w-full items-center justify-center bg-zinc-900 text-zinc-400"
    >
      <div className="text-center">
        <p className="text-sm font-medium mb-4">Pitch Panel</p>
        {isImporting ? (
          <div className="flex items-center gap-2 justify-center">
            <Loader2 className="animate-spin h-4 w-4" />
            <span className="text-sm">Importing data...</span>
          </div>
        ) : (
          <>
            <Button onClick={handleImport} variant="secondary" size="sm">
              Import Tracking Data
            </Button>
            <p className="mt-3 text-xs text-zinc-600">
              or drag a CSV file here
            </p>
          </>
        )}
        {error && (
          <p className="text-red-500 mt-2 text-xs max-w-[200px] break-words">
            {error}
          </p>
        )}
      </div>
      {dropOverlay}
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
