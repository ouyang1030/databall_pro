import type { TerrainLineEffect } from '../types'
import { sourceDims, type EffectDrawer, type GeometryContext } from './types'
import {
  fieldMToCanvas,
  normToFieldM,
  type Homography,
} from '../lib/projection'
import { withAlpha } from '../lib/hexColor'

/** Shadow veil darkening the pitch beyond the line. It fades with distance
 *  (darkest at the line, lightening away) so it reads as a soft cast shadow
 *  rather than a flat block — matching the reference look. */
const VEIL_NEAR = 'rgba(0, 0, 0, 0.55)'
const VEIL_FAR = 'rgba(0, 0, 0, 0.16)'

/** FIFA pitch dimensions (metres) — the field coordinate system the
 *  calibration homography lives in (x ∈ [0,105], y ∈ [0,68]). */
const PITCH_L = 105
const PITCH_W = 68

/** Project the four pitch corners to canvas pixels via the calibration, or
 *  null if any corner can't be projected to a finite point. This is the
 *  "field detection" boundary the veil is clipped to. */
function pitchPolygon(
  invH: Homography,
  src: { width: number; height: number },
  dims: { width: number; height: number }
): [number, number][] | null {
  const corners: [number, number][] = [
    [0, 0],
    [PITCH_L, 0],
    [PITCH_L, PITCH_W],
    [0, PITCH_W],
  ]
  const out: [number, number][] = []
  for (const c of corners) {
    const p = fieldMToCanvas(c, invH, src, dims)
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null
    out.push(p)
  }
  return out
}

/**
 * Terrain line — a bold reference line on the pitch that also **darkens the
 * pitch beyond it** (an offside / defensive-line "everything past here" shade),
 * like the reference image. When the clip is calibrated the shade is clipped to
 * the detected pitch polygon so it hugs the grass (perspective-correct, no
 * spill onto the stands), and the darkened side is chosen away from the pitch
 * centre; without calibration it falls back to darkening the half-frame away
 * from the frame centre.
 *
 * Endpoint source, in order of preference: stored `aField`/`bField`
 * (grass-locked, captured at commit) → derived live from the screen points
 * through the current calibration → the plain screen points when there is no
 * calibration (so it stays visible if drawn before calibrating).
 */
export const drawTerrainLine: EffectDrawer<TerrainLineEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { calibration, dims } = dctx
  const src = sourceDims(dctx)
  const reveal = Math.min(Math.max(dctx.reveal ?? 1, 0), 1)

  const [[ax, ay], [bx, by]] = terrainLineDrawnEndpointsPx(effect, dctx)

  // Pitch clip polygon + the reference "inside" point used to choose the shaded
  // side. Both come from the calibration (field detection); default to the
  // frame when uncalibrated.
  let pitch: [number, number][] | null = null
  let centreX = dims.width / 2
  let centreY = dims.height / 2

  if (calibration && src && src.width > 0 && src.height > 0) {
    const invH = calibration.inverseHomography as Homography
    pitch = pitchPolygon(invH, src, dims)
    const cc = fieldMToCanvas([PITCH_L / 2, PITCH_W / 2], invH, src, dims)
    if (cc && Number.isFinite(cc[0]) && Number.isFinite(cc[1])) {
      centreX = cc[0]
      centreY = cc[1]
    }
  }

  if (reveal <= 0) return
  ctx.save()

  // Shade the half-plane on the side of the line facing away from the pitch (or
  // frame) centre. Build a big quad: the line extended far both ways, offset far
  // along the chosen normal so it covers everything on that side; when
  // calibrated, clip it to the pitch polygon so it only darkens grass.
  const dx = bx - ax
  const dy = by - ay
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  let nx = dy / len
  let ny = -dx / len
  const mx = (ax + bx) / 2
  const my = (ay + by) / 2
  if ((mx - centreX) * nx + (my - centreY) * ny < 0) {
    nx = -nx
    ny = -ny
  }
  const ext = (dims.width + dims.height) * 2
  // Let the line establish its direction first, then grow the shaded veil away
  // from it. The normal and midpoint always come from the FINAL geometry, so
  // the chosen side cannot flip during the reveal.
  const lineReveal = Math.min(reveal / 0.55, 1)
  const veilReveal = Math.min(Math.max((reveal - 0.55) / 0.45, 0), 1)
  if (veilReveal > 0) {
    ctx.save()
    if (pitch) {
      ctx.beginPath()
      pitch.forEach(([x, y], i) =>
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
      )
      ctx.closePath()
      ctx.clip()
    }
    // Cast-shadow gradient: darkest at the line, fading out along the shaded
    // normal over ~half the frame diagonal (then clamped to the far tint).
    // Guard the endpoints: a degenerate line (a≈b → normal≈0) or a non-finite
    // projected endpoint would make createLinearGradient throw (IndexSizeError)
    // and abort the WHOLE overlay render loop — a solid fillStyle silently
    // no-ops instead. Fall back to the flat near-tint when a gradient can't be
    // built.
    const fadeDist = Math.hypot(dims.width, dims.height) * 0.55
    const ex = mx + nx * fadeDist
    const ey = my + ny * fadeDist
    let veil: string | CanvasGradient = VEIL_NEAR
    if (
      Number.isFinite(mx) &&
      Number.isFinite(my) &&
      Number.isFinite(ex) &&
      Number.isFinite(ey) &&
      (Math.abs(ex - mx) > 1e-3 || Math.abs(ey - my) > 1e-3)
    ) {
      const grad = ctx.createLinearGradient(mx, my, ex, ey)
      grad.addColorStop(0, VEIL_NEAR)
      grad.addColorStop(1, VEIL_FAR)
      veil = grad
    }
    const veilExtent = ext * veilReveal
    ctx.globalAlpha *= veilReveal
    ctx.fillStyle = veil
    ctx.beginPath()
    ctx.moveTo(ax - ux * ext, ay - uy * ext)
    ctx.lineTo(bx + ux * ext, by + uy * ext)
    ctx.lineTo(bx + ux * ext + nx * veilExtent, by + uy * ext + ny * veilExtent)
    ctx.lineTo(ax - ux * ext + nx * veilExtent, ay - uy * ext + ny * veilExtent)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  // The line itself: dark halo under a bright stroke so it reads over any grass.
  // A thin halo (width + 1.5) keeps the round endpoints small.
  const lineBx = ax + (bx - ax) * lineReveal
  const lineBy = ay + (by - ay) * lineReveal
  ctx.lineCap = 'round'
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)'
  ctx.lineWidth = effect.width + 1.5
  ctx.beginPath()
  ctx.moveTo(ax, ay)
  ctx.lineTo(lineBx, lineBy)
  ctx.stroke()
  ctx.strokeStyle = withAlpha(effect.color, 1)
  ctx.lineWidth = effect.width
  ctx.beginPath()
  ctx.moveTo(ax, ay)
  ctx.lineTo(lineBx, lineBy)
  ctx.stroke()
  ctx.restore()
}

/**
 * Where a terrain line's endpoints are drawn this frame, in canvas pixels:
 * its field-metre endpoints (stored, or derived from the screen points)
 * projected through the current calibration, or the stored screen points when
 * there is none. The drawer, the selection handles and the hit-test share it,
 * so under a moving camera all three agree on where the line is.
 */
export function terrainLineDrawnEndpointsPx(
  effect: TerrainLineEffect,
  dctx: Pick<GeometryContext, 'dims' | 'calibration' | 'source' | 'video'>
): [[number, number], [number, number]] {
  const { calibration, dims } = dctx
  const src = sourceDims(dctx)
  const screen = (p: readonly [number, number]): [number, number] => [
    p[0] * dims.width,
    p[1] * dims.height,
  ]
  if (!calibration || !src || src.width <= 0 || src.height <= 0) {
    return [screen(effect.a), screen(effect.b)]
  }
  const homography = calibration.homography as Homography
  const invH = calibration.inverseHomography as Homography
  const aM =
    effect.aField ?? normToFieldM(effect.a, homography, src) ?? undefined
  const bM =
    effect.bField ?? normToFieldM(effect.b, homography, src) ?? undefined
  const aC = aM ? fieldMToCanvas(aM, invH, src, dims) : null
  const bC = bM ? fieldMToCanvas(bM, invH, src, dims) : null
  return aC && bC ? [aC, bC] : [screen(effect.a), screen(effect.b)]
}
