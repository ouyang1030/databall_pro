import type { Detection } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { TEAM_FILL, TEAM_STROKE, NEUTRAL_FILL, NEUTRAL_STROKE } from './colors'

/**
 * Team-coloured ellipse at the player's feet — Metrica "Auto Halo" / Hudl
 * "Highlight" style. Skipped for ball and referee (no team affiliation worth
 * spotlighting in the typical analyst workflow).
 */
export function drawHalo(
  ctx: CanvasRenderingContext2D,
  det: Detection,
  dims: VideoOverlayDimensions
) {
  if (det.cls === 'ball' || det.cls === 'referee') return

  const [nx, ny, nw, nh] = det.bbox
  const cx = (nx + nw / 2) * dims.width
  // bbox bottom is the ground contact point
  const cy = (ny + nh) * dims.height
  // Wider than the bbox so it reads as "ring around feet" not "ring inside box"
  const rx = Math.max(nw * dims.width * 0.7, 12)
  // Squash vertically to mimic perspective foreshortening
  const ry = rx * 0.35

  ctx.save()
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)

  ctx.fillStyle = det.team !== undefined ? TEAM_FILL[det.team] : NEUTRAL_FILL
  ctx.fill()
  ctx.lineWidth = 2.5
  ctx.strokeStyle =
    det.team !== undefined ? TEAM_STROKE[det.team] : NEUTRAL_STROKE
  ctx.stroke()
  ctx.restore()
}
