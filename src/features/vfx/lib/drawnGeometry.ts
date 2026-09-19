import { arrowPoseAt } from '../drawers/drawArrow'
import { terrainLineDrawnEndpointsPx } from '../drawers/drawTerrainLine'
import type { GeometryContext } from '../drawers/types'
import type { VfxEffect } from '../types'
import { resolveEffectForToolbar } from './effectToolbarGeometry'
import { anchorEffectToFeet } from './trackAnchor'

/**
 * The effect as it is drawn on this frame, with its current geometry written
 * into its stored fields — or null when it is not drawn at all.
 *
 * - A player-bound effect (`trackId`) is moved to the player's feet now; with
 *   no anchor it is hidden, as the drawer hides it.
 * - Zone vertices, chain nodes and a live Man Marking pair resolve their
 *   bound players (`resolveEffectForToolbar`).
 * - A terrain line takes its endpoints projected through the current
 *   calibration.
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
  let drawn: VfxEffect | null = effect
  if (effect.trackId !== undefined) {
    const anchor = ctx.trackAnchorAt?.(effect.trackId)
    if (!anchor || anchor.opacity <= 0) return null
    drawn = anchorEffectToFeet(effect, anchor.feet)
    if (!drawn) return null
  }
  drawn = resolveEffectForToolbar(drawn, ctx)
  if (
    drawn?.kind === 'arrow' &&
    drawn.keyframes?.length &&
    ctx.currentMs != null
  ) {
    drawn = {
      ...drawn,
      ...arrowPoseAt(drawn, ctx.currentMs),
      keyframes: undefined,
    }
  }
  if (drawn?.kind === 'terrainLine') {
    const [a, b] = terrainLineDrawnEndpointsPx(drawn, ctx)
    const { width, height } = ctx.dims
    drawn = {
      ...drawn,
      a: [a[0] / width, a[1] / height],
      b: [b[0] / width, b[1] / height],
      aField: undefined,
      bField: undefined,
    }
  }
  return drawn
}
