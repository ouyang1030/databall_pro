import type { Annotation, FrameIndex } from '@/lib/bindings'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

type AnnotationRange = Pick<Annotation, 'startFrame' | 'endFrame'>
export interface OverlapRange {
  startFrame: number
  endFrame: number
}

/** Sweep all rows together; aggregate equal-frame events before counting. */
export function detectAnnotationOverlaps(
  annotations: readonly AnnotationRange[]
): OverlapRange[] {
  const events = new Map<number, number>()
  for (const { startFrame, endFrame } of annotations) {
    if (endFrame === null || endFrame <= startFrame) continue
    events.set(startFrame, (events.get(startFrame) ?? 0) + 1)
    events.set(endFrame, (events.get(endFrame) ?? 0) - 1)
  }
  const result: OverlapRange[] = []
  let active = 0
  let previous = 0
  for (const [frame, delta] of [...events].sort((a, b) => a[0] - b[0])) {
    if (active >= 2 && frame > previous) {
      const last = result.at(-1)
      if (last?.endFrame === previous) last.endFrame = frame
      else result.push({ startFrame: previous, endFrame: frame })
    }
    active += delta
    previous = frame
  }
  return result
}

export function overlapParticipants<T extends AnnotationRange>(
  annotations: readonly T[],
  range: OverlapRange
): T[] {
  return annotations.filter(
    a =>
      a.endFrame !== null &&
      a.endFrame > a.startFrame &&
      a.startFrame < range.endFrame &&
      a.endFrame > range.startFrame
  )
}

export interface OverlapMarker extends OverlapRange {
  left: number
  width: number
}
export interface OverlapMarkerGroup {
  left: number
  right: number
  markers: OverlapMarker[]
}

/** Merge colliding hit targets, not the underlying frame ranges. */
export function groupOverlapMarkers(
  ranges: readonly OverlapRange[],
  frameIndex: FrameIndex | null,
  zoomLevel: number
): OverlapMarkerGroup[] {
  const groups: OverlapMarkerGroup[] = []
  for (const range of ranges) {
    const left =
      presentationTimeOfFrame(frameIndex, range.startFrame) * zoomLevel
    const end = presentationTimeOfFrame(frameIndex, range.endFrame) * zoomLevel
    const marker = { ...range, left, width: Math.max(3, end - left) }
    const right = left + Math.max(12, marker.width)
    const previous = groups.at(-1)
    if (previous && left < previous.right) {
      previous.right = Math.max(previous.right, right)
      previous.markers.push(marker)
    } else groups.push({ left, right, markers: [marker] })
  }
  return groups
}
