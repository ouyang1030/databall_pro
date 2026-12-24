import { arrowPoseAt } from '../drawers/drawArrow'
import type { GeometryContext } from '../drawers/types'
import type { VfxEffect } from '../types'
import { resolveEffectForToolbar } from './effectToolbarGeometry'
import { isLockedToGround, onThePitch } from './groundLock'
import { anchorEffectToFeet } from './trackAnchor'

/**
 * The effect where it is on this frame: at its player's feet (`trackId`), on its
 * spot of the pitch (`groundMs`), or where it was put on the screen. Null when
 * its player is not there or the camera has turned away.
 */
export function placeOnFrame(
  effect: VfxEffect,
  ctx: GeometryContext
): { effect: VfxEffect; opacity: number } | null {
  if (effect.trackId === undefined) {
    const placed = onThePitch(effect, ctx)
    return placed && { effect: placed, opacity: 1 }
  }
  const anchor = ctx.trackAnchorAt?.(effect.trackId)
  const placed = anchor && anchorEffectToFeet(effect, anchor.feet)
  return placed ? { effect: placed, opacity: anchor.opacity } : null
}

/** What lets an effect go of the player it follows: it stays where it is on the
 *  frame at `frameMs`. Gone from that frame with its player, it is back where it
 *  was bound. */
export function letGoOnFrame(
  effect: VfxEffect,
  ctx: GeometryContext,
  frameMs: number | undefined
): Partial<VfxEffect> {
  const placed = placeOnFrame(effect, ctx)
  if (!placed) return { trackId: undefined }
  const groundMs = isLockedToGround(effect) ? frameMs : undefined
  return { ...placed.effect, trackId: undefined, groundMs }
}

/**
 * The effect as it is drawn on this frame, with its current geometry written
 * into its stored fields — or null when it is not drawn at all.
 *
 * - It is where `placeOnFrame` puts it.
 * - Zone vertices, chain nodes and a live Man Marking pair resolve their
 *   bound players (`resolveEffectForToolbar`).
 * - A keyframed arrow takes its pose at `currentMs`.
 *
 * Tools hit-test stored fields. Fed the stored pose, they tested where an
 * effect had been placed — a Halo that had followed its player across the
 * pitch was selected by clicking the empty grass it started on, and a Zone
 * under a panning camera could not be clicked where it was drawn.
 */
export function resolveDrawnGeometry(
  effect: VfxEffect,
  ctx: GeometryContext
): VfxEffect | null {
  const placed = placeOnFrame(effect, ctx)
  if (!placed || placed.opacity <= 0) return null
  const drawn = resolveEffectForToolbar(placed.effect, ctx)
  if (
    drawn?.kind === 'arrow' &&
    drawn.keyframes?.length &&
    ctx.currentMs != null
  ) {
    return {
      ...drawn,
      ...arrowPoseAt(drawn, ctx.currentMs),
      keyframes: undefined,
    }
  }
  return drawn
}
