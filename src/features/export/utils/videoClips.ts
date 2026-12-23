import type { Annotation, FrameIndex } from '@/lib/bindings'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { spanOf } from './annotationSelection'

/** What the export cuts, in seconds of the video, and what it is of. */
export interface VideoClip {
  start: number
  end: number
  annotations: Annotation[]
}

/** Seconds cut before and after a moment. */
export interface Padding {
  before: number
  after: number
}

/**
 * What to cut of an annotation: its frames, or the time around a moment, or
 * around the start of one never ended. Within the video; null when the
 * annotation starts after its end.
 */
export function clipOf(
  annotation: Annotation,
  frameIndex: FrameIndex,
  duration: number,
  { before, after }: Padding
): VideoClip | null {
  const at = (frame: number) => presentationTimeOfFrame(frameIndex, frame)
  const { startFrame, endFrame } = annotation
  const from = at(startFrame)
  if (from >= duration) return null
  const [start, end] =
    spanOf(annotation) === 'interval' && endFrame !== null
      ? [from, at(endFrame)]
      : [from - before, from + after]
  return {
    start: Math.max(0, start),
    end: Math.min(duration, end),
    annotations: [annotation],
  }
}

/** By time, with those that overlap or touch as one. */
export function mergeOverlaps(clips: VideoClip[]): VideoClip[] {
  const merged: VideoClip[] = []
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1)
    if (last && clip.start <= last.end) {
      last.end = Math.max(last.end, clip.end)
      last.annotations.push(...clip.annotations)
    } else merged.push({ ...clip, annotations: [...clip.annotations] })
  }
  return merged
}

export function totalSeconds(clips: VideoClip[]): number {
  return clips.reduce((sum, { start, end }) => sum + end - start, 0)
}
