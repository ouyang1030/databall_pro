import type { SpotlightEffect } from '../types'
import {
  trackedPlayerRingEntranceProgress,
  trackedPlayerRingMotionMs,
} from '../lib/trackedPlayerRing'
import { groundRingRadiusPx } from './groundRing'
import { drawSpotlightBeam } from './drawSpotlightBeam'
import { drawSpotlightTrail } from './drawSpotlightTrail'
import { drawTrackedPlayerRing } from './drawTrackedPlayerRing'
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
  const tracked = effect.trackId !== undefined
  const entranceProgress = trackedPlayerRingEntranceProgress({
    currentMs: dctx.currentMs,
    startMs: effect.startMs,
    tracked,
    revealElapsedMs: dctx.revealElapsedMs,
    paused: dctx.video?.paused === true,
    revealElapsedFromPresentation: dctx.revealElapsedFromPresentation,
  })

  if (effect.trail && effect.trackId !== undefined && dctx.trackTrailAt) {
    const elapsedMs =
      effect.startMs === undefined
        ? effect.trail.durationMs
        : Math.max(0, dctx.currentMs - effect.startMs)
    const durationMs = Math.min(effect.trail.durationMs, elapsedMs)
    if (durationMs > 0) {
      drawSpotlightTrail(ctx, dctx.trackTrailAt(effect.trackId, durationMs))
    }
  }

  // Beam: a soft light column widening from a point above down to the ring, so
  // the player reads as "lit from above". Drawn first, under the ring.
  if (effect.variant === 'beam') {
    const beamH = Math.min(rx * 4.5, dims.height * 0.5)
    drawSpotlightBeam(
      ctx,
      {
        cx,
        cy,
        rx,
        beamHeight: beamH,
        color: effect.color,
        entranceProgress,
      },
      dims
    )
  }

  drawTrackedPlayerRing(
    ctx,
    {
      center: effect.center,
      radiusM: effect.radiusM,
      color: effect.color,
      style: effect.ringStyle,
      entranceProgress,
      motionMs: trackedPlayerRingMotionMs(
        dctx.currentMs,
        effect.startMs,
        tracked
      ),
    },
    dctx
  )
}
