import type { Annotation, FrameIndex } from '@/lib/bindings'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import {
  FIFA_CODER_ID,
  fifaRowTeam,
} from '@/features/annotation/utils/fifaRows'

type AnnotationRange = Pick<Annotation, 'startFrame' | 'endFrame'>
type SourcedRange = AnnotationRange &
  Partial<Pick<Annotation, 'coderId' | 'label'>>
export interface OverlapRange {
  startFrame: number
  endFrame: number
  /** Whose annotations overlap here, as `overlapSource` names them. */
  source?: string
}

/**
 * The annotations an annotation is compared with: its coder's, and of FIFA's
 * only its team's, since the two teams' phases run at the same time.
 */
export function overlapSource(annotation: SourcedRange): string {
  const coder = annotation.coderId ?? ''
  return coder === FIFA_CODER_ID
    ? `${coder}:${fifaRowTeam(annotation.label ?? '') ?? ''}`
    : coder
}

/** Each source's overlaps on their own, all of them by start. */
export function detectSourceOverlaps(
  annotations: readonly SourcedRange[]
): OverlapRange[] {
  const sources = new Map<string, SourcedRange[]>()
  for (const annotation of annotations) {
    const source = overlapSource(annotation)
    const items = sources.get(source) ?? []
    items.push(annotation)
    sources.set(source, items)
  }
  return [...sources]
    .flatMap(([source, items]) =>
      detectAnnotationOverlaps(items).map(range => ({ ...range, source }))
    )
    .sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame)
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

/** The annotations of the range's source that take part in it. */
export function overlapParticipants<T extends SourcedRange>(
  annotations: readonly T[],
  range: OverlapRange
): T[] {
  return annotations.filter(
    a =>
      (range.source === undefined || overlapSource(a) === range.source) &&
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
