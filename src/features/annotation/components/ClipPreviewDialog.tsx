/**
 * ClipPreviewDialog Component
 *
 * Shows a preview of an auto-clipped video segment with edit and download options.
 * Allows editing start/end frames and regenerating the clip.
 */
import { useState, useRef, useEffect } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Play, Pause, Pencil, RefreshCw, X, Loader2 } from 'lucide-react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import { logger } from '@/lib/logger'
import type { Annotation } from '@/lib/bindings'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

interface ClipPreviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  annotation: Annotation | null
  onAnnotationUpdate?: (updated: Annotation) => void
}

export function ClipPreviewDialog({
  open,
  onOpenChange,
  annotation,
}: ClipPreviewDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [isRegenerating, setIsRegenerating] = useState(false)

  const [editStartFrame, setEditStartFrame] = useState(0)
  const [editEndFrame, setEditEndFrame] = useState(0)

  // Get project and playback info for regenerating clips
  const currentProject = useProjectStore(state => state.currentProject)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const secondsBetween = (start: number, end: number) =>
    presentationTimeOfFrame(frameIndex, end) -
    presentationTimeOfFrame(frameIndex, start)
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const updateAnnotation = useAnnotationStore(state => state.updateAnnotation)
  const generateClipForAnnotation = useAnnotationStore(
    state => state.generateClipForAnnotation
  )

  // Reset state when dialog opens
  const handleOpenChange = (newOpen: boolean) => {
    if (newOpen && annotation) {
      setEditStartFrame(annotation.startFrame)
      setEditEndFrame(annotation.endFrame ?? annotation.startFrame)
      setIsEditing(false)
      setIsPlaying(false)
    }
    onOpenChange(newOpen)
  }

  // Sync edit state when the saved range changes. A reload brings a new object
  // with the same range, which must not undo what is being typed.
  const annotationId = annotation?.id
  const savedStart = annotation?.startFrame ?? 0
  const savedEnd = annotation?.endFrame ?? savedStart
  useEffect(() => {
    setEditStartFrame(savedStart)
    setEditEndFrame(savedEnd)
  }, [annotationId, savedStart, savedEnd])

  const togglePlayPause = () => {
    if (!videoRef.current) return
    if (isPlaying) {
      videoRef.current.pause()
    } else {
      videoRef.current.play()
    }
    setIsPlaying(!isPlaying)
  }

  const handleSaveFrames = async () => {
    if (!annotation || !currentProject) return

    // Validate frames
    if (editStartFrame < 0 || editEndFrame <= editStartFrame) {
      toast.error('Invalid frame range', {
        description: 'End frame must be greater than start frame',
      })
      return
    }

    if (editEndFrame > totalFrames) {
      toast.error('Invalid end frame', {
        description: `End frame cannot exceed ${totalFrames}`,
      })
      return
    }

    setIsRegenerating(true)
    try {
      const saved = await updateAnnotation(
        currentProject.projectDir,
        {
          id: annotation.id,
          projectId: annotation.projectId,
          startFrame: editStartFrame,
          endFrame: editEndFrame,
          label: null,
          notes: null,
        },
        true
      )
      if (!saved) {
        toast.error(i18n.t('timeline.resize.saveFailed'))
        return
      }

      // Only regenerate clip if one already exists
      if (annotation.clipPath) {
        await generateClipForAnnotation(
          currentProject.projectDir,
          currentProject.videoPath,
          annotation.id,
          annotation.category,
          editStartFrame,
          editEndFrame
        )
        toast.success('Frames updated & clip regenerated')
      } else {
        toast.success('Frames updated')
      }

      setIsEditing(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update'
      logger.error('Failed to update annotation frames', { error: err })
      toast.error('Failed to update', {
        description: message,
      })
    } finally {
      setIsRegenerating(false)
    }
  }

  const handleCancelEdit = () => {
    if (annotation) {
      setEditStartFrame(annotation.startFrame)
      setEditEndFrame(annotation.endFrame ?? annotation.startFrame)
    }
    setIsEditing(false)
  }

  // Calculate duration from current edit values
  const editDuration = secondsBetween(editStartFrame, editEndFrame).toFixed(2)

  if (!annotation) return null

  const clipSrc = annotation.clipPath
    ? convertFileSrc(annotation.clipPath)
    : null

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Clip Preview: {annotation.category}
            {annotation.subcategory && ` / ${annotation.subcategory}`}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {clipSrc ? (
            <div className="relative aspect-video bg-black rounded-lg overflow-hidden">
              <video
                ref={videoRef}
                src={clipSrc}
                className="w-full h-full object-contain"
                onEnded={() => setIsPlaying(false)}
                onPause={() => setIsPlaying(false)}
                onPlay={() => setIsPlaying(true)}
              />
              <button
                onClick={togglePlayPause}
                className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/30 transition-colors"
              >
                {isPlaying ? (
                  <Pause className="w-16 h-16 text-white/80" />
                ) : (
                  <Play className="w-16 h-16 text-white/80" />
                )}
              </button>
            </div>
          ) : (
            <div className="aspect-video bg-panel-raised rounded-lg flex items-center justify-center">
              <span className="text-muted-foreground">No clip available</span>
            </div>
          )}

          {/* Frame Editor */}
          {isEditing ? (
            <div className="bg-panel rounded-lg p-4 space-y-4 border border-border">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-medium text-foreground">
                  Edit Frame Range
                </h4>
                <span className="text-xs text-foreground-subtle">
                  Duration: {editDuration}s
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label
                    htmlFor="startFrame"
                    className="text-xs text-muted-foreground"
                  >
                    Start Frame
                  </Label>
                  <Input
                    id="startFrame"
                    type="number"
                    min={0}
                    max={editEndFrame - 1}
                    value={editStartFrame}
                    onChange={e =>
                      setEditStartFrame(parseInt(e.target.value) || 0)
                    }
                    className="bg-panel-raised border-divider-strong font-mono"
                  />
                </div>
                <div className="space-y-2">
                  <Label
                    htmlFor="endFrame"
                    className="text-xs text-muted-foreground"
                  >
                    End Frame
                  </Label>
                  <Input
                    id="endFrame"
                    type="number"
                    min={editStartFrame + 1}
                    max={totalFrames}
                    value={editEndFrame}
                    onChange={e =>
                      setEditEndFrame(parseInt(e.target.value) || 0)
                    }
                    className="bg-panel-raised border-divider-strong font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleCancelEdit}
                  disabled={isRegenerating}
                >
                  <X className="h-4 w-4 mr-1" />
                  Cancel
                </Button>
                <Button
                  size="sm"
                  onClick={handleSaveFrames}
                  disabled={isRegenerating || editEndFrame <= editStartFrame}
                >
                  {isRegenerating ? (
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4 mr-1" />
                  )}
                  {isRegenerating
                    ? 'Saving...'
                    : annotation.clipPath
                      ? 'Save & Regenerate'
                      : 'Save Frames'}
                </Button>
              </div>
            </div>
          ) : (
            /* Annotation Details - View Mode */
            <div className="bg-panel/50 rounded-lg p-4 border border-border/50">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-medium text-foreground">
                  Clip Details
                </h4>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setIsEditing(true)}
                >
                  <Pencil className="h-3 w-3 mr-1" />
                  Edit
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-foreground-subtle">Category:</span>
                  <span className="text-foreground select-text cursor-text">
                    {annotation.category}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-foreground-subtle">Subcategory:</span>
                  <span className="text-foreground select-text cursor-text">
                    {annotation.subcategory || '-'}
                  </span>
                </div>

                <div className="flex justify-between">
                  <span className="text-foreground-subtle">Label:</span>
                  <span className="text-foreground select-text cursor-text">
                    {annotation.label || '-'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-foreground-subtle">Duration:</span>
                  <span className="text-foreground select-text cursor-text">
                    {secondsBetween(
                      annotation.startFrame,
                      annotation.endFrame ?? annotation.startFrame
                    ).toFixed(2)}
                    s
                  </span>
                </div>

                <div className="flex justify-between">
                  <span className="text-foreground-subtle">Start Frame:</span>
                  <span className="text-foreground font-mono select-text cursor-text">
                    {annotation.startFrame}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-foreground-subtle">End Frame:</span>
                  <span className="text-foreground font-mono select-text cursor-text">
                    {annotation.endFrame ?? '-'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
