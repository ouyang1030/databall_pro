import type { Annotation, FrameIndex } from '@/lib/bindings'
import {
  frameOfTime,
  presentationTimeOfFrame,
} from '@/features/vfx/lib/frameNav'

/** An annotation without an end frame plays this long before and after it. */
export const POINT_SPAN_SEC = 3
/** How far past an annotation the playhead may be and still belong to it. */
export const PLAYLIST_SLACK_SEC = 1

/** Frames to play, both ends included. */
export interface FrameRange {
  start: number
  end: number
}

/** Annotation ids in playing order: by start frame, then end frame, then id. */
export function playlistOrder(annotations: Annotation[]): string[] {
  const end = (annotation: Annotation) =>
    annotation.endFrame ?? annotation.startFrame
  return [...annotations]
    .sort(
      (a, b) =>
        a.startFrame - b.startFrame ||
        end(a) - end(b) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .map(annotation => annotation.id)
}

/**
 * What a list plays of an annotation: its frames, or — without an end frame,
 * or with one no later than its start — from 3 s before to 3 s after it,
 * within the video. `totalFrames` 0 means the video's length is unknown.
 */
export function playRange(
  annotation: Annotation,
  frameIndex: FrameIndex | null,
  totalFrames: number
): FrameRange {
  const last = totalFrames > 0 ? totalFrames - 1 : Number.POSITIVE_INFINITY
  const within = (frame: number) => Math.max(0, Math.min(frame, last))
  const { startFrame, endFrame } = annotation
  if (endFrame !== null && endFrame > startFrame)
    return { start: within(startFrame), end: within(endFrame) }
  // A microsecond absorbs the float error of fps math (190 / 30 - 3 s at
  // 30 fps would otherwise land on frame 99, not 100).
  const time = presentationTimeOfFrame(frameIndex, startFrame) + 1e-6
  return {
    start: within(frameOfTime(frameIndex, time - POINT_SPAN_SEC)),
    end: within(frameOfTime(frameIndex, time + POINT_SPAN_SEC)),
  }
}

/**
 * What a list does when the playhead reaches `frame`: go to the next
 * annotation once the current one has played to its end, end when the user
 * moved the playhead more than `slack` frames away from it, else stay. While
 * paused, the end of the annotation is a place to look at, not to leave.
 */
export function playlistStep(
  range: FrameRange,
  frame: number,
  slack: number,
  playing: boolean
): 'stay' | 'next' | 'end' {
  if (frame < range.start - slack || frame > range.end + slack) return 'end'
  if (playing && frame >= range.end) return 'next'
  return 'stay'
}
