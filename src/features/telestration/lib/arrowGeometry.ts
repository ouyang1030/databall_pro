import { useVfxStore } from '@/features/vfx/store/vfxStore'
import {
  interpolateArrowAt,
  upsertArrowKeyframe,
} from '@/features/vfx/lib/interpolation'
import type { ArrowEffect, Vec2Norm } from '@/features/vfx/types'

/**
 * Apply a new endpoint position to an arrow effect. If the arrow has no
 * keyframes, mutates the static start/end. If keyframes exist, inserts or
 * updates a keyframe at the current video time using the dragged endpoint
 * paired with the other endpoint's interpolated value — that way the user
 * always edits **at the current playhead** instead of accidentally
 * rewriting unrelated samples.
 */
export function writeArrowEndpoint(
  arrow: ArrowEffect,
  which: 'start' | 'end',
  newPos: Vec2Norm,
  currentMs: number
): void {
  const hasKeyframes = arrow.keyframes && arrow.keyframes.length > 0
  if (!hasKeyframes) {
    useVfxStore
      .getState()
      .updateEffect(arrow.id, { [which]: newPos } as Partial<ArrowEffect>)
    return
  }
  const interpolated = interpolateArrowAt(arrow, currentMs)
  const sample = {
    tMs: currentMs,
    start: which === 'start' ? newPos : interpolated.start,
    end: which === 'end' ? newPos : interpolated.end,
  }
  const newKeyframes = upsertArrowKeyframe(arrow.keyframes, sample)
  useVfxStore.getState().updateEffect(arrow.id, { keyframes: newKeyframes })
}

/** Dropping the curve handle within this normalized distance of the chord
 *  midpoint snaps the arrow back to straight (clears `mid`). */
const MID_SNAP_NORM = 0.012

/**
 * Write the curve control point from a mid-handle drag. For a keyframed
 * arrow the drag happens in display (interpolated) space, so the stored
 * static `mid` is offset back by the animation delta — the bend stays under
 * the cursor. Also clears the legacy `curved` style so the explicit control
 * point is the single source of curvature.
 */
export function writeArrowMid(
  arrow: ArrowEffect,
  point: Vec2Norm,
  currentMs: number
): void {
  const { start, end } = interpolateArrowAt(arrow, currentMs)
  const dx = (start[0] + end[0] - arrow.start[0] - arrow.end[0]) / 2
  const dy = (start[1] + end[1] - arrow.start[1] - arrow.end[1]) / 2
  const staticPoint: Vec2Norm = [point[0] - dx, point[1] - dy]
  const chordMid: Vec2Norm = [
    (arrow.start[0] + arrow.end[0]) / 2,
    (arrow.start[1] + arrow.end[1]) / 2,
  ]
  const snapStraight =
    Math.hypot(staticPoint[0] - chordMid[0], staticPoint[1] - chordMid[1]) <
    MID_SNAP_NORM
  useVfxStore.getState().updateEffect(arrow.id, {
    mid: snapStraight ? undefined : staticPoint,
    ...(arrow.style === 'curved' ? { style: undefined } : {}),
  } as Partial<ArrowEffect>)
}
