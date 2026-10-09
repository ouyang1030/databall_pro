import type { FrameIndex } from '@/lib/bindings'
import {
  frameOfTime,
  presentationTimeOfFrame,
} from '@/features/vfx/lib/frameNav'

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

// An unsnapped edge is captured within this many CSS px of the playhead…
export const SNAP_CAPTURE_PX = 8
// …and a captured one lets go beyond this many, so it does not chatter at the
// boundary. First-version values, open to tuning after hands-on acceptance.
export const SNAP_RELEASE_PX = 12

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
    Math.abs(
      rawTime * zoomLevel -
        presentationTimeOfFrame(frameIndex, targetFrame) * zoomLevel
    ) <= (wasSnapped ? SNAP_RELEASE_PX : SNAP_CAPTURE_PX)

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
