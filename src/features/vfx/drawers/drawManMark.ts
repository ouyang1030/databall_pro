import type { Detection, ManMarkEffect, Vec2Norm } from '../types'
import { isDynamicEffect } from '../lib/effectClassify'
import { detectionFeet } from '../lib/fieldPosition'
import {
  trackedPlayerRingEntranceProgress,
  trackedPlayerRingMotionMs,
} from '../lib/trackedPlayerRing'
import type { EffectDrawer, DrawContext } from './types'
import { drawSegmentDistanceLabels } from './drawSegmentDistanceLabels'
import type { TrackFollowAnchor } from '../lib/trackFollow'
import { DYNAMIC_METRIC_LABEL_SCALE } from './drawDistanceLabel'
import { drawTrackedPlayerRing } from './drawTrackedPlayerRing'
import { groundRing, uncalibratedRing } from './groundRing'
import { drawShineTrail, shinePhase } from './drawShine'

/** Role colours remain semantic while both rings share the selected style. */
const DEFENDER_COLOR = '#3b82f6'
const ATTACKER_COLOR = '#f87171'
/** Smaller than the other rings, so the two of a close pair stay apart. */
const RING_RADIUS_M = 0.9
const LINK_SHINE = {
  shape: 'circle',
  color: '#ffffff',
  scale: 0.85,
} as const

/** Find a tracked player's detection by id (players/keepers only). */
function detById(
  detections: readonly Detection[],
  trackId: number
): Detection | null {
  return (
    detections.find(
      d =>
        d.trackId === trackId && (d.cls === 'player' || d.cls === 'goalkeeper')
    ) ?? null
  )
}

export interface ResolvedManMarkPlayer extends TrackFollowAnchor {
  bboxWNorm: number
}

/** Resolve a man-mark endpoint at the exact playback time. Once that resolver
 * is available, a null result is authoritative and never falls back to a stale
 * sampled detection. */
export function resolveManMarkPlayer(
  detections: readonly Detection[],
  trackId: number,
  trackAnchorAt?: (trackId: number) => TrackFollowAnchor | null
): ResolvedManMarkPlayer | null {
  const detection = detById(detections, trackId)
  if (trackAnchorAt) {
    const anchor = trackAnchorAt(trackId)
    return anchor ? { ...anchor, bboxWNorm: detection?.bbox[2] ?? 0.025 } : null
  }
  return detection
    ? {
        feet: detectionFeet(detection),
        opacity: 1,
        bboxWNorm: detection.bbox[2],
      }
    : null
}

function roleRing(
  ctx: CanvasRenderingContext2D,
  feet: Vec2Norm,
  bboxWNorm: number,
  color: string,
  effect: Pick<ManMarkEffect, 'ringStyle' | 'startMs'>,
  tracked: boolean,
  dctx: DrawContext
): void {
  drawTrackedPlayerRing(
    ctx,
    {
      center: feet,
      // Without a calibration the player's own width stands in for the scale.
      // It changes from one detection to the next, and the ring with it.
      ring: dctx.calibration
        ? groundRing(feet, RING_RADIUS_M, dctx)
        : uncalibratedRing(Math.max(bboxWNorm * dctx.dims.width * 0.7, 12)),
      color,
      style: effect.ringStyle,
      entranceProgress: trackedPlayerRingEntranceProgress({
        currentMs: dctx.currentMs,
        startMs: effect.startMs,
        tracked,
        revealElapsedMs: dctx.revealElapsedMs,
        paused: dctx.video?.paused === true,
        revealElapsedFromPresentation: dctx.revealElapsedFromPresentation,
      }),
      motionMs: trackedPlayerRingMotionMs(
        dctx.currentMs,
        effect.startMs,
        tracked
      ),
    },
    dctx
  )
}

/**
 * Man-marking pair: a blue ring at the defender's feet, a red ring at the
 * attacker's feet, and a line between them — all resolved from exact-time
 * interpolated tracking anchors. Both endpoints fade through brief gaps and
 * hide together once either track is unavailable past grace.
 */
export const drawManMark: EffectDrawer<ManMarkEffect> = (ctx, effect, dctx) => {
  const staticSnapshot = effect.tracking === false
  const defenderAnchor =
    staticSnapshot && effect.defenderCenter
      ? { feet: effect.defenderCenter, opacity: 1, bboxWNorm: 0.025 }
      : resolveManMarkPlayer(
          dctx.detections,
          effect.defenderTrackId,
          dctx.trackAnchorAt
        )
  const attackerAnchor =
    staticSnapshot && effect.attackerCenter
      ? { feet: effect.attackerCenter, opacity: 1, bboxWNorm: 0.025 }
      : resolveManMarkPlayer(
          dctx.detections,
          effect.attackerTrackId,
          dctx.trackAnchorAt
        )
  if (!defenderAnchor || !attackerAnchor) return

  const dFeet = defenderAnchor.feet
  const aFeet = attackerAnchor.feet
  const pairOpacity = Math.min(defenderAnchor.opacity, attackerAnchor.opacity)
  if (pairOpacity <= 0) return
  const { dims } = dctx

  ctx.save()
  ctx.globalAlpha *= pairOpacity
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // Connector first, so the rings sit on top of its ends.
  const dx = dFeet[0] * dims.width
  const dy = dFeet[1] * dims.height
  const ax = aFeet[0] * dims.width
  const ay = aFeet[1] * dims.height
  ctx.lineWidth = 2
  const roleGradient = ctx.createLinearGradient(dx, dy, ax, ay)
  roleGradient.addColorStop(0, DEFENDER_COLOR)
  roleGradient.addColorStop(1, ATTACKER_COLOR)
  ctx.strokeStyle = roleGradient
  ctx.beginPath()
  ctx.moveTo(dx, dy)
  ctx.lineTo(ax, ay)
  ctx.stroke()

  // Default role-direction Shine: the first-picked defender (blue) is always
  // t=0 and the second-picked attacker (red) is t=1.
  drawShineTrail(
    ctx,
    t => [dx + (ax - dx) * t, dy + (ay - dy) * t],
    shinePhase(dctx.animationMs ?? performance.now()),
    LINK_SHINE,
    2,
    dims
  )

  roleRing(
    ctx,
    dFeet,
    defenderAnchor.bboxWNorm,
    DEFENDER_COLOR,
    effect,
    !staticSnapshot,
    dctx
  )
  roleRing(
    ctx,
    aFeet,
    attackerAnchor.bboxWNorm,
    ATTACKER_COLOR,
    effect,
    !staticSnapshot,
    dctx
  )
  ctx.restore()

  if (effect.showDistance) {
    drawSegmentDistanceLabels(
      ctx,
      [{ a: dFeet, b: aFeet, opacity: pairOpacity }],
      dctx,
      {
        labelScale: isDynamicEffect(effect) ? DYNAMIC_METRIC_LABEL_SCALE : 1,
      }
    )
  }
}

/** Standalone helper for the in-progress preview: a lone defender ring while the
 *  user is picking the attacker. Exported so the panel can draw it without a
 *  committed effect. */
export function drawDefenderPreview(
  ctx: CanvasRenderingContext2D,
  detections: readonly Detection[],
  defenderTrackId: number,
  dctx: DrawContext,
  ringStyle: ManMarkEffect['ringStyle']
): void {
  const defender = detById(detections, defenderTrackId)
  if (!defender) return
  ctx.save()
  roleRing(
    ctx,
    detectionFeet(defender),
    defender.bbox[2],
    DEFENDER_COLOR,
    { ringStyle },
    true,
    dctx
  )
  ctx.restore()
}
