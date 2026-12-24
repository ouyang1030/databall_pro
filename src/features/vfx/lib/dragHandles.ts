import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { sourceDims, type GeometryContext } from '../drawers/types'
import { arc3dHeightHandle } from '../tools/arc3dTool'
import { arrowMidHandle } from '../tools/arrowTool'
import { ADJUSTMENT_HANDLE_HIT_RADIUS_PX } from '../tools/selectionStyle'
import type { ArrowEffect, Vec2Norm, VfxEffect } from '../types'
import { apexYToArcHeightM, computeArc3dApex } from './arc3dGeometry'
import { toPixel } from './hitTest'
import { interpolateArrowAt, upsertArrowKeyframe } from './interpolation'

/** What a dot on a selected drawing moves: a point of it, the bend of an arrow
 *  or the height of a lob. */
export type DragHandle =
  | 'start'
  | 'end'
  | 'mid'
  | 'height'
  | 'apex'
  | 'left'
  | 'right'

/**
 * The dot under the pointer, or null. `effect` is the drawing as it is on this
 * frame (`resolveDrawnGeometry`), which is where its tool draws the dots. The
 * area that counts is larger than the dot; where two overlap, the nearer wins.
 */
export function dragHandleAt(
  effect: VfxEffect,
  point: Vec2Norm,
  dims: VideoOverlayDimensions,
  ctx: Pick<GeometryContext, 'calibration' | 'source' | 'video'>
): DragHandle | null {
  const handles: [DragHandle, readonly [number, number]][] = []
  const add = (handle: DragHandle, at: Vec2Norm) =>
    handles.push([handle, toPixel(at, dims)])
  switch (effect.kind) {
    case 'arrow':
      add('start', effect.start)
      add('end', effect.end)
      if (!effect.wavy) add('mid', arrowMidHandle(effect))
      break
    case 'arc3d': {
      add('start', effect.start)
      add('end', effect.end)
      const height = arc3dHeightHandle(effect, { ...ctx, dims })
      if (height) handles.push(['height', height.apex])
      break
    }
    case 'terrainLine':
      add('start', effect.a)
      add('end', effect.b)
      break
    case 'visionCone':
      add('apex', effect.apex)
      add('left', effect.left)
      add('right', effect.right)
      break
  }
  const [px, py] = toPixel(point, dims)
  let nearest: DragHandle | null = null
  let reach = ADJUSTMENT_HANDLE_HIT_RADIUS_PX
  for (const [handle, [x, y]] of handles) {
    const distance = Math.hypot(px - x, py - y)
    if (distance < reach) {
      nearest = handle
      reach = distance
    }
  }
  return nearest
}

/** The change to `effect` that puts the dot at `point`, or null when there is no
 *  such dot. */
export function dragHandleTo(
  effect: VfxEffect,
  handle: DragHandle,
  point: Vec2Norm,
  dims: VideoOverlayDimensions,
  ctx: GeometryContext
): Partial<VfxEffect> | null {
  const isEnd = handle === 'start' || handle === 'end'
  switch (effect.kind) {
    case 'arrow':
      if (handle === 'mid') return bentTo(effect, point, ctx.currentMs ?? 0)
      return isEnd ? withEndAt(effect, handle, point, ctx.currentMs ?? 0) : null
    case 'arc3d': {
      if (isEnd) return { [handle]: point }
      if (handle !== 'height') return null
      // No height: only the ground below the peak and the scale there matter.
      const peak = computeArc3dApex(
        effect.start,
        effect.end,
        0,
        ctx.calibration,
        sourceDims(ctx),
        dims
      )
      if (!peak) return null
      const [, y] = toPixel(point, dims)
      return {
        arcHeightM: apexYToArcHeightM(y, peak.groundMid[1], peak.scaleMid),
      }
    }
    case 'terrainLine':
      return isEnd ? { [handle === 'start' ? 'a' : 'b']: point } : null
    case 'visionCone':
      return handle === 'apex' || handle === 'left' || handle === 'right'
        ? { [handle]: point }
        : null
    default:
      return null
  }
}

/** An arrow with keyframes is changed at the playhead: the sample there is
 *  written or added, the others stay. */
function withEndAt(
  arrow: ArrowEffect,
  which: 'start' | 'end',
  point: Vec2Norm,
  currentMs: number
): Partial<ArrowEffect> {
  if (!arrow.keyframes?.length) return { [which]: point }
  const sample = {
    tMs: currentMs,
    ...interpolateArrowAt(arrow, currentMs),
    [which]: point,
  }
  return { keyframes: upsertArrowKeyframe(arrow.keyframes, sample) }
}

/** Dropping the curve handle within this normalized distance of the chord
 *  midpoint snaps the arrow back to straight (clears `mid`). */
const MID_SNAP_NORM = 0.012

/**
 * The bend is stored for the arrow's own ends, so on a keyframed arrow it is
 * moved back by as much as the keyframes have moved those. The legacy `curved`
 * style goes: the control point alone says how the arrow bends.
 */
function bentTo(
  arrow: ArrowEffect,
  point: Vec2Norm,
  currentMs: number
): Partial<ArrowEffect> {
  const middle = (a: Vec2Norm, b: Vec2Norm): Vec2Norm => [
    (a[0] + b[0]) / 2,
    (a[1] + b[1]) / 2,
  ]
  const shown = interpolateArrowAt(arrow, currentMs)
  const [shownX, shownY] = middle(shown.start, shown.end)
  const [x, y] = middle(arrow.start, arrow.end)
  const mid: Vec2Norm = [point[0] - shownX + x, point[1] - shownY + y]
  const straight = Math.hypot(mid[0] - x, mid[1] - y) < MID_SNAP_NORM
  return {
    mid: straight ? undefined : mid,
    ...(arrow.style === 'curved' ? { style: undefined } : {}),
  }
}
