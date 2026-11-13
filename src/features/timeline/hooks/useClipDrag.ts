import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Annotation } from '@/lib/bindings'
import {
  frameCount,
  presentationTimeOfFrame,
} from '@/features/vfx/lib/frameNav'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { moveSnap, resizeSnap, type SnapEdge } from '../utils/playheadSnap'
import { toast } from 'sonner'
import i18n from '@/i18n/config'

export type ClipDragMode = 'move' | 'resize-left' | 'resize-right'

// Below this pointer travel the gesture is a click, not a drag — so a sloppy
// click still selects the clip but doesn't write to the DB.
const DRAG_THRESHOLD_PX = 3

interface DragPreview {
  mode: ClipDragMode
  startFrame: number
  endFrame: number | null
  snapEdge: SnapEdge | null
  hintX: number
  hintY: number
}

type PointerPosition = Pick<React.PointerEvent, 'clientX' | 'altKey'>

interface ActiveDrag {
  update: (position: PointerPosition) => DragPreview
  finish: (position: PointerPosition) => void
  cancel: () => void
}

interface ClipDragOptions {
  annotation: Annotation
  zoomLevel: number
  viewportRef?: RefObject<HTMLDivElement | null>
  projectDir: string | undefined
  blocked: boolean
}

export function useClipDrag({
  annotation,
  zoomLevel,
  viewportRef,
  projectDir,
  blocked,
}: ClipDragOptions) {
  const [drag, setDrag] = useState<DragPreview | null>(null)
  const activeRef = useRef<ActiveDrag | null>(null)
  // True from a committing release until its save settles. The released range
  // stays on screen meanwhile, and a new gesture waits: it would start from
  // the range this save is about to replace.
  const savingRef = useRef(false)

  // A changed range, project, retag session or zoom invalidates this gesture.
  useEffect(
    () => () => activeRef.current?.cancel(),
    [
      annotation.id,
      annotation.startFrame,
      annotation.endFrame,
      projectDir,
      blocked,
      zoomLevel,
      viewportRef,
    ]
  )

  const startDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    mode: ClipDragMode
  ) => {
    if (activeRef.current || savingRef.current) return
    const element = event.currentTarget
    const pointerId = event.pointerId
    const viewport = viewportRef?.current
    const contentX = (clientX: number) =>
      viewport
        ? clientX - viewport.getBoundingClientRect().left + viewport.scrollLeft
        : clientX
    const startX = contentX(event.clientX)
    const playback = usePlaybackStore.getState()
    // Annotation frames are positions in the frame index when there is one, so
    // its length is the real frame count; `totalFrames` is an estimate from
    // duration × average fps and can fall short on variable-rate video.
    const knownFrames = frameCount(playback.frameIndex) ?? playback.totalFrames
    let targetFrame =
      playback.isVideoLoaded &&
      !playback.isPlaying &&
      playback.currentFrame >= 0 &&
      playback.currentFrame < knownFrames
        ? playback.currentFrame
        : null
    let position: PointerPosition = event
    let moved = false
    let snapEdge: SnapEdge | null = null
    const originalStart = annotation.startFrame
    const originalEnd = annotation.endFrame

    const update = (nextPosition: PointerPosition): DragPreview => {
      position = nextPosition
      const pixelDelta = contentX(position.clientX) - startX
      moved ||= Math.abs(pixelDelta) > DRAG_THRESHOLD_PX
      const frameIndex = usePlaybackStore.getState().frameIndex
      const delta = pixelDelta / zoomLevel
      let startFrame = originalStart
      let endFrame = originalEnd
      if (moved) {
        if (mode === 'move') {
          const next = moveSnap({
            originalStart,
            originalEnd,
            delta,
            frameIndex,
            zoomLevel,
            knownFrames,
            targetFrame,
            snapEdge,
            bypass: position.altKey,
          })
          startFrame = next.startFrame
          endFrame = next.endFrame
          snapEdge = next.snapEdge
        } else if (originalEnd !== null) {
          const isLeft = mode === 'resize-left'
          const resized = resizeSnap({
            rawTime:
              presentationTimeOfFrame(
                frameIndex,
                isLeft ? originalStart : originalEnd
              ) + delta,
            frameIndex,
            zoomLevel,
            minFrame: isLeft ? 0 : originalStart + 1,
            maxFrame: isLeft ? originalEnd - 1 : Infinity,
            targetFrame: originalStart < originalEnd ? targetFrame : null,
            wasSnapped: snapEdge !== null,
            bypass: position.altKey,
          })
          snapEdge = resized.snapped ? (isLeft ? 'start' : 'end') : null
          if (isLeft) startFrame = resized.frame
          else endFrame = resized.frame
        }
      }

      const rect = element.getBoundingClientRect()
      const preview = {
        mode,
        startFrame,
        endFrame,
        snapEdge,
        hintX: position.clientX,
        hintY: rect.bottom + 8,
      }
      setDrag(preview)
      return preview
    }

    // End the gesture's subscriptions without touching the preview.
    const release = () => {
      activeRef.current = null
      unsubscribe()
      viewport?.removeEventListener('scroll', handleScroll)
      window.removeEventListener('keydown', handleKey, true)
      window.removeEventListener('keyup', handleKey, true)
      window.removeEventListener('blur', cancel)
      element.removeEventListener('lostpointercapture', cancel)
      if (element.hasPointerCapture(pointerId)) {
        element.releasePointerCapture(pointerId)
      }
    }
    const cancel = () => {
      release()
      setDrag(null)
    }
    const handleScroll = () => update(position)
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.type === 'keydown') {
        event.preventDefault()
        event.stopImmediatePropagation()
        cancel()
      } else if (event.key === 'Alt') {
        // A bare Alt press hands focus to the window menu bar on Windows,
        // which would blur the webview and cancel this very gesture.
        event.preventDefault()
        update({ clientX: position.clientX, altKey: event.type === 'keydown' })
      }
    }
    const unsubscribe = usePlaybackStore.subscribe(state => {
      if (
        state.filename !== playback.filename ||
        state.videoRevision !== playback.videoRevision ||
        state.isVideoLoaded !== playback.isVideoLoaded
      ) {
        cancel()
      } else if (
        targetFrame !== null &&
        (state.isPlaying ||
          state.currentFrame !== targetFrame ||
          state.frameIndex !== playback.frameIndex)
      ) {
        targetFrame = null
        update(position)
      }
    })

    const finish = (finalPosition: PointerPosition) => {
      const preview = update(finalPosition)
      if (
        !moved ||
        !projectDir ||
        useProjectStore.getState().currentProject?.projectDir !== projectDir ||
        useAnnotationRetagStore.getState().session ||
        (preview.startFrame === originalStart &&
          preview.endFrame === originalEnd)
      ) {
        cancel()
        return
      }
      // Keep showing the released range until the store has it. Clearing the
      // preview now would draw the old range for the length of the save.
      release()
      setDrag({ ...preview, snapEdge: null })
      savingRef.current = true
      const settle = (saved: Annotation | null) => {
        savingRef.current = false
        setDrag(null)
        if (
          saved === null &&
          useProjectStore.getState().currentProject?.projectDir === projectDir
        ) {
          toast.error(i18n.t('timeline.resize.saveFailed'))
        }
      }
      // The store owns persistence and the single undo entry for this gesture.
      void useAnnotationStore
        .getState()
        .updateAnnotation(projectDir, {
          id: annotation.id,
          projectId: annotation.projectId,
          startFrame: preview.startFrame,
          endFrame: preview.endFrame,
          label: null,
          notes: null,
        })
        .then(settle, () => settle(null))
    }

    activeRef.current = { update, finish, cancel }
    element.setPointerCapture(pointerId)
    viewport?.addEventListener('scroll', handleScroll)
    window.addEventListener('keydown', handleKey, true)
    window.addEventListener('keyup', handleKey, true)
    window.addEventListener('blur', cancel)
    element.addEventListener('lostpointercapture', cancel)
    update(event)
  }

  return {
    drag,
    startDrag,
    moveDrag: (event: React.PointerEvent<HTMLDivElement>) =>
      activeRef.current?.update(event),
    finishDrag: (event: React.PointerEvent<HTMLDivElement>) =>
      activeRef.current?.finish(event),
    cancelDrag: () => activeRef.current?.cancel(),
  }
}
