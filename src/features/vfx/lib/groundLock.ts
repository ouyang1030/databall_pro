/**
 * Keeps a drawing on its spot of the pitch while the camera moves.
 *
 * A drawing stores its positions on the picture and the time of the frame they
 * lie on (`groundMs`). For another frame each position goes through the
 * calibration of its own frame onto the pitch, and through that of the frame on
 * screen back onto the picture. On its own frame a drawing is therefore exactly
 * where it was put, whatever the calibration says, and correcting the
 * calibration moves it only on the others.
 *
 * The camera pans, tilts and zooms from one place, so this also holds for what
 * is above the ground: an arrow bent over the players' heads moves with them.
 */

import type { FieldCalibration } from '@/lib/bindings'
import { sourceDims, type GeometryContext } from '../drawers/types'
import type { Vec2Norm, VfxEffect } from '../types'
import { movePoints } from './effectPoints'
import type { ProjSource } from './projection'

/** Where a position of one frame's picture is on another's. Null when the camera
 *  has turned away from it. */
export type PictureMap = (point: Vec2Norm) => Vec2Norm | null

/** How far off the picture a position may be, in picture sizes. What lies
 *  further is almost beside the camera. */
export const MAX_OFF_PICTURE = 20

type Vec3 = readonly [number, number, number]

function times(
  m: FieldCalibration['homography'],
  [x, y, z]: Vec3
): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ]
}

/** The grass at the bottom edge of the picture. It is always in front of the
 *  camera, and a homography does not say which side that is: with every sign
 *  flipped it is still the same one. */
const nearestGrass = ({ width, height }: ProjSource): Vec3 => [
  width / 2,
  height,
  1,
]

/** Homogeneous pitch metres → picture. */
function pitchToPicture(
  calibration: FieldCalibration,
  source: ProjSource
): (pitch: Vec3) => Vec2Norm | null {
  const near = times(calibration.homography, nearestGrass(source))
  const facing = Math.sign(times(calibration.inverseHomography, near)[2])
  const side = facing * Math.sign(near[2])
  return pitch => {
    const [u, v, depth] = times(calibration.inverseHomography, pitch)
    if (!(depth * side > 0)) return null
    const x = u / depth / source.width
    const y = v / depth / source.height
    const reachable = (value: number) =>
      value >= -MAX_OFF_PICTURE && value <= 1 + MAX_OFF_PICTURE
    return reachable(x) && reachable(y) ? [x, y] : null
  }
}

/** The map from the picture calibrated as `from` to the one calibrated as `to`. */
export function pictureMap(
  from: FieldCalibration,
  to: FieldCalibration,
  source: ProjSource
): PictureMap {
  const toPicture = pitchToPicture(to, source)
  const side = Math.sign(times(from.homography, nearestGrass(source))[2])
  return ([x, y]) => {
    const [a, b, c] = times(from.homography, [
      x * source.width,
      y * source.height,
      1,
    ])
    return toPicture([a * side, b * side, c * side])
  }
}

/** `pictureMapFrom` for the frame at `frameMs`. */
export function pictureMapsTo(
  frameMs: number,
  ctx: Pick<GeometryContext, 'calibration' | 'source' | 'video'>,
  calibrationAt: (sourceMs: number) => FieldCalibration | null
): (sourceMs: number) => PictureMap | null {
  return sourceMs => {
    if (sourceMs === frameMs) return point => point
    const from = calibrationAt(sourceMs)
    const source = sourceDims(ctx)
    return from && ctx.calibration && source
      ? pictureMap(from, ctx.calibration, source)
      : null
  }
}

/**
 * Whether a drawing of this kind can keep its place on the pitch: `on` = a new
 * one does, `off` = only once it is told to.
 */
const GROUND_LOCK: Record<VfxEffect['kind'], 'on' | 'off' | 'never'> = {
  arrow: 'on',
  arrow3d: 'on',
  arc3d: 'on',
  freeForm: 'on',
  zone: 'on',
  terrainLine: 'on',
  visionCone: 'on',
  spotlight: 'on',
  linkedRings: 'on',
  formationArea: 'on',
  manMark: 'on',
  movePlayer: 'on',
  // A label on the pitch or a caption: nobody can tell which.
  text: 'off',
  // These belong to the screen, and the plate to its player.
  timer: 'never',
  magnifier: 'never',
  playerPlate: 'never',
}

/** An arrow with keyframes moves by them. */
const hasOwnMotion = (effect: VfxEffect) =>
  effect.kind === 'arrow' && Boolean(effect.keyframes?.length)

export function canLockToGround(effect: VfxEffect): boolean {
  return GROUND_LOCK[effect.kind] !== 'never' && !hasOwnMotion(effect)
}

export function locksToGroundByDefault(effect: VfxEffect): boolean {
  return GROUND_LOCK[effect.kind] === 'on' && !hasOwnMotion(effect)
}

export function isLockedToGround(effect: VfxEffect): boolean {
  return (
    effect.groundMs !== undefined ||
    (effect.kind === 'zone' && effect.pointsField !== undefined) ||
    (effect.kind === 'terrainLine' &&
      effect.aField !== undefined &&
      effect.bField !== undefined)
  )
}

/** `effect` with `map` applied to its positions; null once one of them is lost. */
function mapped(effect: VfxEffect, map: PictureMap): VfxEffect | null {
  let lost = false
  const moved = movePoints(effect, (point, following) => {
    const at = map(point)
    if (!at && !following) lost = true
    return at ?? point
  })
  if (lost) return null
  if (moved.kind !== 'movePlayer' || effect.kind !== 'movePlayer') return moved
  // The cut-out player grows and shrinks with the zoom.
  const [x, y] = effect.target
  const step = effect.cutoutSize[0] / 2
  const left = map([x - step, y])
  const right = map([x + step, y])
  const scale = left && right ? (right[0] - left[0]) / (2 * step) : 1
  const [w, h] = effect.cutoutSize
  return {
    ...moved,
    cutoutSize: [Math.min(w * scale, 1), Math.min(h * scale, 1)],
  }
}

/** The drawing where its spot of the pitch is on this frame, or unchanged when it
 *  is not locked or the clip not calibrated. Null when the camera has turned away
 *  from it. */
export function onThePitch(
  effect: VfxEffect,
  ctx: GeometryContext
): VfxEffect | null {
  if (effect.groundMs !== undefined) {
    const map = ctx.pictureMapFrom?.(effect.groundMs)
    return map ? mapped(effect, map) : effect
  }
  const metres =
    effect.kind === 'zone'
      ? effect.pointsField
      : effect.kind === 'terrainLine' && effect.aField && effect.bField
        ? [effect.aField, effect.bField]
        : undefined
  const source = sourceDims(ctx)
  if (!metres || !ctx.calibration || !source) return effect
  const toPicture = pitchToPicture(ctx.calibration, source)
  let next = 0
  return mapped(effect, () => {
    const at = metres[next++]
    return at ? toPicture([at[0], at[1], 1]) : null
  })
}

/**
 * The drawing with its positions as they are on the frame at `frameMs`, ready to
 * be changed there: a drag moves what is on screen, and the stored positions may
 * belong to a frame where the camera looked elsewhere. Null like `onThePitch`.
 */
export function takeToFrame(
  effect: VfxEffect,
  ctx: GeometryContext,
  frameMs: number
): VfxEffect | null {
  if (
    !isLockedToGround(effect) ||
    effect.trackId !== undefined ||
    effect.groundMs === frameMs
  ) {
    return effect
  }
  const here = onThePitch(effect, ctx)
  return here && { ...movePoints(here, point => point), groundMs: frameMs }
}
