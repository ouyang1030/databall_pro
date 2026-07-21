import type { SpotlightEffect } from '../types'
import { colorWithAlpha, withAlpha } from '../lib/hexColor'
import { groundRingRadiusPx, strokeGroundRing } from './groundRing'
import type { EffectDrawer } from './types'

/**
 * Player spotlight — a bright ring on the grass at a tracked player's feet
 * (`ring`), or that ring plus a soft upward light glow (`beam`). The effect
 * reaches this drawer already translated to the player's feet by the shared
 * `anchorEffectToFeet` follow path, so it just paints at `effect.center`.
 *
 * Radius is specified in pitch metres and projected through the per-clip
 * calibration so a spotlit player near the camera gets a big ring and one far
 * away a small one; uncalibrated clips fall back to a fixed screen fraction.
 */
export const drawSpotlightEffect: EffectDrawer<SpotlightEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { dims } = dctx
  const cx = effect.center[0] * dims.width
  const cy = effect.center[1] * dims.height
  const rx = groundRingRadiusPx(effect.center, effect.radiusM, dctx)

  // Beam: a soft light column widening from a point above down to the ring, so
  // the player reads as "lit from above". Drawn first, under the ring.
  if (effect.variant === 'beam') {
    const beamH = Math.min(rx * 4.5, dims.height * 0.5)
    ctx.save()
    const grad = ctx.createLinearGradient(cx, cy - beamH, cx, cy)
    grad.addColorStop(0, withAlpha(effect.color, 0))
    grad.addColorStop(1, colorWithAlpha(effect.color, 0.22))
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.moveTo(cx, cy - beamH)
    ctx.lineTo(cx + rx, cy)
    ctx.lineTo(cx - rx, cy)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  strokeGroundRing(ctx, cx, cy, rx, effect.color)
}
