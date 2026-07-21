import type { Detection, ManMarkEffect, Vec2Norm } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { detectionFeet } from '../lib/fieldPosition'
import type { EffectDrawer } from './types'

/** Defender ring — blue (marker). */
const DEFENDER_FILL = 'rgba(37, 99, 235, 0.28)'
const DEFENDER_STROKE = 'rgba(59, 130, 246, 0.95)'
/** Attacker ring — red (marked). */
const ATTACKER_FILL = 'rgba(220, 38, 38, 0.28)'
const ATTACKER_STROKE = 'rgba(248, 113, 113, 0.95)'
/** Connector between the pair. */
const LINK_STROKE = 'rgba(255, 255, 255, 0.9)'
const LINK_SHADOW = 'rgba(0, 0, 0, 0.55)'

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

/** A foot-anchored ellipse (perspective-squashed) matching the auto-halo look. */
function halo(
  ctx: CanvasRenderingContext2D,
  feet: Vec2Norm,
  bboxWNorm: number,
  dims: VideoOverlayDimensions,
  fill: string,
  stroke: string
): void {
  const cx = feet[0] * dims.width
  const cy = feet[1] * dims.height
  const rx = Math.max(bboxWNorm * dims.width * 0.7, 12)
  const ry = rx * 0.35
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.lineWidth = 3
  ctx.strokeStyle = stroke
  ctx.stroke()
}

/**
 * Man-marking pair: a blue ring at the defender's feet, a red ring at the
 * attacker's feet, and a line between them — all resolved from the current
 * frame's tracking detections so the whole thing follows the two players. If
 * either track is missing this frame, nothing is drawn (avoids a stale overlay).
 */
export const drawManMark: EffectDrawer<ManMarkEffect> = (ctx, effect, dctx) => {
  const defender = detById(dctx.detections, effect.defenderTrackId)
  const attacker = detById(dctx.detections, effect.attackerTrackId)
  if (!defender || !attacker) return

  const dFeet = detectionFeet(defender)
  const aFeet = detectionFeet(attacker)
  const { dims } = dctx

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // Connector first, so the rings sit on top of its ends.
  const dx = dFeet[0] * dims.width
  const dy = dFeet[1] * dims.height
  const ax = aFeet[0] * dims.width
  const ay = aFeet[1] * dims.height
  ctx.lineWidth = 4
  ctx.strokeStyle = LINK_SHADOW
  ctx.beginPath()
  ctx.moveTo(dx, dy)
  ctx.lineTo(ax, ay)
  ctx.stroke()
  ctx.lineWidth = 2
  ctx.strokeStyle = LINK_STROKE
  ctx.beginPath()
  ctx.moveTo(dx, dy)
  ctx.lineTo(ax, ay)
  ctx.stroke()

  halo(ctx, dFeet, defender.bbox[2], dims, DEFENDER_FILL, DEFENDER_STROKE)
  halo(ctx, aFeet, attacker.bbox[2], dims, ATTACKER_FILL, ATTACKER_STROKE)
  ctx.restore()
}

/** Standalone helper for the in-progress preview: a lone defender ring while the
 *  user is picking the attacker. Exported so the panel can draw it without a
 *  committed effect. */
export function drawDefenderPreview(
  ctx: CanvasRenderingContext2D,
  detections: readonly Detection[],
  defenderTrackId: number,
  dims: VideoOverlayDimensions
): void {
  const defender = detById(detections, defenderTrackId)
  if (!defender) return
  ctx.save()
  halo(
    ctx,
    detectionFeet(defender),
    defender.bbox[2],
    dims,
    DEFENDER_FILL,
    DEFENDER_STROKE
  )
  ctx.restore()
}
