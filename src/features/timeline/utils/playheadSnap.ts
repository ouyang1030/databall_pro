import type { FrameIndex } from '@/lib/bindings'
import {
  frameOfTime,
  presentationTimeOfFrame,
} from '@/features/vfx/lib/frameNav'

export type SnapEdge = 'start' | 'end'

// An unsnapped edge is captured within this many CSS px of the playhead…
export const SNAP_CAPTURE_PX = 8
// …and a captured one lets go beyond this many, so it does not chatter at the
// boundary. First-version values, open to tuning after hands-on acceptance.
export const SNAP_RELEASE_PX = 12

/** CSS px between an unquantized edge time and frame `target`. */
function snapDistance(
  rawTime: number,
  frameIndex: FrameIndex | null,
  target: number,
  zoomLevel: number
) {
  return Math.abs(
    rawTime * zoomLevel -
      presentationTimeOfFrame(frameIndex, target) * zoomLevel
  )
}

const captures = (distance: number, wasSnapped: boolean) =>
  distance <= (wasSnapped ? SNAP_RELEASE_PX : SNAP_CAPTURE_PX)

interface ResizeSnapInput {
  rawTime: number
  frameIndex: FrameIndex | null
  zoomLevel: number
  minFrame: number
  maxFrame: number
  targetFrame: number | null
  wasSnapped: boolean
  bypass: boolean
}

/** Pixel tolerance stays constant across zoom levels and variable-rate video. */
export function resizeSnap({
  rawTime,
  frameIndex,
  zoomLevel,
  minFrame,
  maxFrame,
  targetFrame,
  wasSnapped,
  bypass,
}: ResizeSnapInput): { frame: number; snapped: boolean } {
  const snapped =
    !bypass &&
    targetFrame !== null &&
    targetFrame >= minFrame &&
    targetFrame <= maxFrame &&
    captures(
      snapDistance(rawTime, frameIndex, targetFrame, zoomLevel),
      wasSnapped
    )

  return {
    frame: snapped
      ? targetFrame
      : Math.max(
          minFrame,
          Math.min(maxFrame, frameOfTime(frameIndex, rawTime))
        ),
    snapped,
  }
}

interface MoveSnapInput {
  originalStart: number
  originalEnd: number | null
  /** Pointer travel in seconds. */
  delta: number
  frameIndex: FrameIndex | null
  zoomLevel: number
  /** A moved range may end on this boundary but not beyond it. */
  knownFrames: number
  targetFrame: number | null
  snapEdge: SnapEdge | null
  bypass: boolean
}

interface MoveResult {
  startFrame: number
  endFrame: number | null
  snapEdge: SnapEdge | null
}

/**
 * Moves a whole annotation, snapping its start or end edge to the playhead.
 * Either way the frame span is kept: quantizing both edges from seconds would
 * floor them independently, and float error then drops a frame now and then.
 */
export function moveSnap({
  originalStart,
  originalEnd,
  delta,
  frameIndex,
  zoomLevel,
  knownFrames,
  targetFrame,
  snapEdge,
  bypass,
}: MoveSnapInput): MoveResult {
  const startTime = presentationTimeOfFrame(frameIndex, originalStart)
  const endTime =
    originalEnd === null
      ? null
      : presentationTimeOfFrame(frameIndex, originalEnd)
  const span = originalEnd === null ? 0 : originalEnd - originalStart

  if (!bypass && targetFrame !== null) {
    const distance = (edge: SnapEdge) => {
      const time = edge === 'start' ? startTime : endTime
      const fits =
        edge === 'start'
          ? targetFrame + span <= knownFrames
          : targetFrame - span >= 0
      if (time === null || !fits) return Infinity
      const px = snapDistance(time + delta, frameIndex, targetFrame, zoomLevel)
      return captures(px, snapEdge === edge) ? px : Infinity
    }
    const dist = { start: distance('start'), end: distance('end') }
    // The edge already snapped keeps it; otherwise the nearer one, start on ties.
    const edge: SnapEdge | null =
      snapEdge !== null && dist[snapEdge] !== Infinity
        ? snapEdge
        : Math.min(dist.start, dist.end) === Infinity
          ? null
          : dist.start <= dist.end
            ? 'start'
            : 'end'
    if (edge !== null) {
      const startFrame = edge === 'start' ? targetFrame : targetFrame - span
      return {
        startFrame,
        endFrame: originalEnd === null ? null : startFrame + span,
        snapEdge: edge,
      }
    }
  }

  // Clamped at frame 0, so a tag pressed against the start keeps its length.
  const startFrame = frameOfTime(frameIndex, startTime + delta)
  return {
    startFrame,
    endFrame: originalEnd === null ? null : startFrame + span,
    snapEdge: null,
  }
}
