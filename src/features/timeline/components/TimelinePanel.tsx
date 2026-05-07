/**
 * TimelinePanel Component
 *
 * Renders the timeline scrubber and playback controls.
 * Allows seeking through the video by frame.
 */
import { useState, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore' // Added
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { TimelineRuler } from './TimelineRuler'
import { Playhead } from './Playhead'
import { TimelineTracks } from './TimelineTracks'
import { TrackLabels } from './TrackLabels'
import { useGroupedTracks } from '../hooks/useGroupedTracks'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ClipPreviewDialog } from '@/features/annotation/components/ClipPreviewDialog'
import { GapLayer } from './GapLayer'
import type { Annotation } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'

export function TimelinePanel() {
  const { t } = useTranslation()
  const [zoomLevel, setZoomLevel] = useState(20) // pixels per second
  const duration = usePlaybackStore(state => state.duration)
  const isVideoLoaded = usePlaybackStore(state => state.isVideoLoaded)

  // Data for tracks
  const annotations = useAnnotationStore(state => state.annotations)
  const trackGroups = useGroupedTracks(annotations)

  // Clip preview dialog state
  const [clipPreviewOpen, setClipPreviewOpen] = useState(false)
  const [selectedClipAnnotation, setSelectedClipAnnotation] =
    useState<Annotation | null>(null)

  // Refs for sync scrolling
  const sidebarRef = useRef<HTMLDivElement>(null)
  const rulerRef = useRef<HTMLDivElement>(null)
  const tracksRef = useRef<HTMLDivElement>(null)

  const handleZoomIn = () => setZoomLevel(prev => Math.min(prev * 1.5, 200))
  const handleZoomOut = () => setZoomLevel(prev => Math.max(prev / 1.5, 5))

  // =========================================================================
  // Story 6-1: Auto-Save & Session Recovery
  // =========================================================================
  const currentProject = useProjectStore(state => state.currentProject)
  const currentFrame = usePlaybackStore(state => state.currentFrame)
  const fps = usePlaybackStore(state => state.fps)
  const seekToFrame = usePlaybackStore(state => state.seekToFrame)
  const seekTrigger = usePlaybackStore(state => state.seekTrigger)

  // 1. Restore Session (Zoom & Time)
  const restoredRef = useRef<string | null>(null) // Track which project ID we restored

  useEffect(() => {
    if (currentProject && currentProject.id !== restoredRef.current) {
      // Restore Zoom from saved project state. This is the legitimate "sync
      // React state from an external source on identity change" pattern that
      // useEffect exists for; the set-state-in-effect rule's auto-fix
      // (render-phase prevState comparison) doesn't fit because we also
      // need to call seekToFrame and toast below.
      if (currentProject.lastZoom) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setZoomLevel(currentProject.lastZoom)
      }

      // Restore Time (only if video loaded)
      // We delay slightly to ensure video is ready if it's a fresh load
      if (isVideoLoaded && currentProject.lastVideoTime > 0) {
        const targetFrame = Math.round(currentProject.lastVideoTime * fps)
        seekToFrame(targetFrame)
        toast.info(t('timeline.restoredPosition'))
      }

      // Mark as restored so we don't keep seeking
      if (isVideoLoaded) {
        restoredRef.current = currentProject.id
      }
    }
  }, [currentProject, isVideoLoaded, fps, seekToFrame, t])

  // 2. Auto-Save Session (Debounced)
  useEffect(() => {
    if (!currentProject || !isVideoLoaded) return

    const saveState = setTimeout(() => {
      const currentTime = currentFrame / fps
      commands
        .updateProjectState(currentProject.projectDir, currentTime, zoomLevel)
        .then(result => {
          if (result.status === 'error') {
            logger.error('Auto-save failed', { error: result.error })
          }
        })
        .catch((e: unknown) => logger.error('Auto-save threw', { error: e }))
    }, 2000) // Debounce 2s

    return () => clearTimeout(saveState)
  }, [currentProject, currentFrame, fps, zoomLevel, isVideoLoaded])
  // =========================================================================

  // Auto-scroll timeline to keep playhead visible on seek
  useEffect(() => {
    if (!seekTrigger || !tracksRef.current) return
    const container = tracksRef.current
    const playheadX = (seekTrigger.frame / fps) * zoomLevel
    const { scrollLeft, clientWidth } = container
    const margin = clientWidth * 0.15

    if (
      playheadX < scrollLeft + margin ||
      playheadX > scrollLeft + clientWidth - margin
    ) {
      container.scrollLeft = playheadX - clientWidth / 2
    }
    // Also sync the ruler
    if (rulerRef.current) {
      rulerRef.current.scrollLeft = container.scrollLeft
    }
  }, [seekTrigger, fps, zoomLevel])

  // Use a default duration if video not loaded (e.g., 60 seconds)
  const effectiveDuration = isVideoLoaded ? duration : 60

  // Total width of the timeline content
  const contentWidth = effectiveDuration * zoomLevel

  // Zoom via wheel (hold Ctrl/Cmd)
  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const delta = e.deltaY > 0 ? 0.9 : 1.1
      setZoomLevel(prev => {
        const next = prev * delta
        return Math.min(Math.max(next, 5), 200)
      })
    }
  }

  // Sync scrolling
  const handleScroll = () => {
    if (tracksRef.current) {
      const { scrollTop, scrollLeft } = tracksRef.current
      if (sidebarRef.current) sidebarRef.current.scrollTop = scrollTop
      if (rulerRef.current) rulerRef.current.scrollLeft = scrollLeft
    }
  }

  // Double-click on clip to open edit/preview dialog
  const handleClipDoubleClick = (annotation: Annotation) => {
    setSelectedClipAnnotation(annotation)
    setClipPreviewOpen(true)
  }

  return (
    <div className="flex flex-col h-full w-full bg-zinc-950 border-t border-zinc-800">
      {/* Toolkit Header */}
      <div className="flex items-center justify-between px-2 py-1 bg-zinc-900 border-b border-zinc-800 h-8 shrink-0">
        <span className="text-xs text-zinc-400 font-medium">
          {t('timeline.title')}{' '}
          {!isVideoLoaded && (
            <span className="text-zinc-600">({t('timeline.noVideo')})</span>
          )}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={handleZoomOut}
          >
            <ZoomOut className="h-3 w-3" />
          </Button>
          <span className="text-[10px] text-zinc-500 w-8 text-center">
            {Math.round(zoomLevel)}px/s
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={handleZoomIn}
          >
            <ZoomIn className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Main Content Area - Split View (Resizable) */}
      <div className="flex flex-1 overflow-hidden" onWheel={handleWheel}>
        <ResizablePanelGroup direction="horizontal">
          {/* Left Sidebar (Headers) */}
          <ResizablePanel
            defaultSize={20}
            minSize={5}
            maxSize={40}
            className="flex flex-col bg-zinc-900 z-20"
          >
            {/* Header Spacer (Aligns with ruler) */}
            <div className="h-8 border-b border-zinc-800 shrink-0 bg-zinc-900/50" />

            {/* Track Labels Scroller (Hidden Scrollbar) */}
            <div
              ref={sidebarRef}
              className="flex-1 overflow-hidden border-r border-zinc-800"
            >
              <TrackLabels groups={trackGroups} />
            </div>
          </ResizablePanel>

          <ResizableHandle withHandle />

          {/* Right Timeline Area */}
          <ResizablePanel defaultSize={80}>
            <div className="flex flex-col h-full relative">
              {/* Ruler Container (Syncs Horizontal) */}
              <div
                ref={rulerRef}
                className="h-8 overflow-hidden border-b border-zinc-800 bg-zinc-900/30 relative shrink-0"
              >
                <div
                  style={{
                    width: `${Math.max(contentWidth, 100)}px`,
                    height: '100%',
                  }}
                >
                  <TimelineRuler
                    zoomLevel={zoomLevel}
                    duration={effectiveDuration}
                  />
                </div>
              </div>

              {/* Tracks Container (Master Scroller) */}
              <div
                ref={tracksRef}
                className="flex-1 overflow-auto relative"
                onScroll={handleScroll}
              >
                <div
                  style={{
                    width: `${Math.max(contentWidth, 100)}px`,
                    minHeight: '100%',
                  }}
                  className="relative"
                >
                  {/* Gap Layer (Background) */}
                  <GapLayer zoomLevel={zoomLevel} />

                  {/* Tracks */}
                  <TimelineTracks
                    zoomLevel={zoomLevel}
                    duration={effectiveDuration}
                    groups={trackGroups}
                    onClipDoubleClick={handleClipDoubleClick}
                  />

                  {/* Playhead Overlay */}
                  <Playhead zoomLevel={zoomLevel} />
                </div>
              </div>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      {/* Clip Preview Dialog */}
      <ClipPreviewDialog
        open={clipPreviewOpen}
        onOpenChange={setClipPreviewOpen}
        annotation={selectedClipAnnotation}
      />
    </div>
  )
}
