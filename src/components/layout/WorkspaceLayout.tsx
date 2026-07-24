import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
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
export function WorkspaceLayout() {
  useAnnotationShortcuts()
  useAnnotationEditing()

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
            defaultSize={50}
            minSize={0}
            collapsible
            collapsedSize={0}
            id="pitch-panel"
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
        defaultSize={15}
        minSize={0}
        collapsible
        collapsedSize={0}
        id="details-zone"
      >
        <DetailsPanel />
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
