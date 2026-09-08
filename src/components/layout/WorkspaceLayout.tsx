import { useEffect, useRef, type RefObject } from 'react'
import type { ImperativePanelHandle } from 'react-resizable-panels'
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
import { useUIStore } from '@/shared/stores/uiStore'
import { VideoPanel } from '@/features/video/components/VideoPanel'
import { PitchPanel } from '@/features/pitch/components/PitchPanel'
import { TimelinePanel } from '@/features/timeline/components/TimelinePanel'
import { DetailsPanel } from '@/features/annotation/components/DetailsPanel'

/**
 * WorkspaceLayout - Three-zone resizable layout for annotation workspace
 *
 * Layout structure:
 * - Top zone: Video (left) + Pitch (right) - horizontal split
 * - Middle zone: Timeline
 * - Bottom zone: Details (collapsible)
 *
 * Uses react-resizable-panels via shadcn/ui for drag-to-resize functionality.
 * Panel sizes persist to localStorage via autoSaveId.
 */
import { useAnnotationShortcuts } from '@/features/annotation/hooks/useAnnotationShortcuts'
import { useAnnotationEditing } from '@/features/annotation/hooks/useAnnotationEditing'

/**
 * WorkspaceLayout - Three-zone resizable layout for annotation workspace
 *
 * Layout structure:
 * - Top zone: Video (left) + Pitch (right) - horizontal split
 * - Middle zone: Timeline
 * - Bottom zone: Details (collapsible)
 *
 * Uses react-resizable-panels via shadcn/ui for drag-to-resize functionality.
 * Panel sizes persist to localStorage via autoSaveId.
 */
/**
 * Push a collapsed flag into an imperative panel.
 *
 * The first pass only observes. `autoSaveId` restores the previous session's
 * layout, so on mount the panel — not the store — knows whether it is
 * collapsed, and it reports that through `onCollapse`/`onExpand`. Acting on
 * the first pass would force a panel the user had dragged shut back open on
 * every launch.
 */
function usePanelCollapse(
  ref: RefObject<ImperativePanelHandle | null>,
  collapsed: boolean
) {
  const seeded = useRef(false)

  useEffect(() => {
    const panel = ref.current
    if (!panel) return
    if (!seeded.current) {
      seeded.current = true
      return
    }
    if (collapsed === panel.isCollapsed()) return
    if (collapsed) panel.collapse()
    else panel.expand()
  }, [ref, collapsed])
}

export function WorkspaceLayout() {
  useAnnotationShortcuts()
  useAnnotationEditing()

  // ⌘1 / ⌘2 (and the palette) flip these flags; the panels themselves are
  // imperative, so the store carries the intent and `usePanelCollapse` pushes
  // it in. `onCollapse`/`onExpand` push the other way, so dragging a panel
  // shut leaves the shortcut in step.
  const pitchRef = useRef<ImperativePanelHandle>(null)
  const detailsRef = useRef<ImperativePanelHandle>(null)

  usePanelCollapse(
    pitchRef,
    useUIStore(state => state.pitchPanelCollapsed)
  )
  usePanelCollapse(
    detailsRef,
    useUIStore(state => state.detailsPanelCollapsed)
  )

  return (
    <ResizablePanelGroup
      direction="vertical"
      autoSaveId="workspace-layout-vertical"
      className="h-full w-full"
    >
      {/* Top Zone: Video + Pitch (horizontal split) */}
      <ResizablePanel defaultSize={60} minSize={25} id="top-zone">
        <ResizablePanelGroup
          direction="horizontal"
          autoSaveId="workspace-layout-horizontal"
          className="h-full"
        >
          {/* Video Panel */}
          <ResizablePanel defaultSize={50} minSize={20} id="video-panel">
            <VideoPanel />
          </ResizablePanel>

          <ResizableHandle withHandle />

          {/* Pitch Panel (collapsible to 0 width when dragged to the right edge) */}
          <ResizablePanel
            ref={pitchRef}
            defaultSize={50}
            minSize={0}
            collapsible
            collapsedSize={0}
            id="pitch-panel"
            onCollapse={() =>
              useUIStore.getState().setPitchPanelCollapsed(true)
            }
            onExpand={() => useUIStore.getState().setPitchPanelCollapsed(false)}
          >
            <PitchPanel />
          </ResizablePanel>
        </ResizablePanelGroup>
      </ResizablePanel>

      <ResizableHandle withHandle />

      {/* Middle Zone: Timeline */}
      <ResizablePanel defaultSize={25} minSize={10} id="timeline-zone">
        <TimelinePanel />
      </ResizablePanel>

      <ResizableHandle withHandle />

      {/* Bottom Zone: Details (collapsible, drag to 0 fully hides) */}
      <ResizablePanel
        ref={detailsRef}
        defaultSize={15}
        minSize={0}
        collapsible
        collapsedSize={0}
        id="details-zone"
        onCollapse={() => useUIStore.getState().setDetailsPanelCollapsed(true)}
        onExpand={() => useUIStore.getState().setDetailsPanelCollapsed(false)}
      >
        <DetailsPanel />
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
