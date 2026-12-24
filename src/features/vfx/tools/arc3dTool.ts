import { LobArrowIcon } from '../components/LobArrowIcon'
import { drawArc3d, sampleArc3dPx } from '../drawers/drawArc3d'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import { computeArc3dApex } from '../lib/arc3dGeometry'
import type { Arc3dEffect } from '../types'
import { sourceDims, type DrawContext } from '../drawers/types'
import type { VfxToolDescriptor } from './types'
import {
  drawAdjustmentHandle,
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  OUTLINE_PAD_PX,
} from './selectionStyle'

/** Half the widest the lob's ribbon is drawn, as hit-test reach on top of the
 *  click tolerance. */
const LOB_RIBBON_HALF_WIDTH_PX = 6

/** Draw a round drag handle (filled + dark-outlined) at a screen point. */
function drawEndpointHandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number
): void {
  drawAdjustmentHandle(ctx, x, y)
}

/** Where the lob height handle sits (the arc peak), or null when the clip
 *  isn't calibrated. Shared by drawSelection and `dragHandleAt`. */
export function arc3dHeightHandle(
  effect: Arc3dEffect,
  dctx: Pick<DrawContext, 'dims' | 'calibration' | 'source' | 'video'>
): { apex: [number, number]; groundMid: [number, number] } | null {
  const apex = computeArc3dApex(
    effect.start,
    effect.end,
    effect.arcHeightM,
    dctx.calibration,
    sourceDims(dctx),
    dctx.dims
  )
  return apex ? { apex: apex.apex, groundMid: apex.groundMid } : null
}

export const arc3dTool: VfxToolDescriptor<Arc3dEffect> = {
  kind: 'arc3d',
  toolMode: 'arc3d',
  icon: LobArrowIcon,
  i18nKey: 'telestration.vfx.arc3d',
  category: 'basic',

  draw: drawArc3d,

  hitTest(effect, point, dims, opts) {
    // Calibrated, the lob is drawn as an arc lifted off its ground line; the
    // arc and the ground shadow are both clickable. Uncalibrated, it is drawn
    // as a flat arrow along the baseline, and that is what is tested.
    const p = toPixel(point, dims)
    const samples = sampleArc3dPx(effect, {
      dims,
      calibration: opts.calibration ?? null,
      source: opts.source ?? null,
      video: opts.video ?? null,
    })
    if (!samples) {
      return (
        pointToSegmentDistance(
          p,
          toPixel(effect.start, dims),
          toPixel(effect.end, dims)
        ) < opts.tolerance
      )
    }
    // The ribbon tapers up to a wide landing; a few pixels on top of the
    // tolerance covers its width without reaching past it.
    const reach = opts.tolerance + LOB_RIBBON_HALF_WIDTH_PX
    const near = (line: readonly [number, number][]) =>
      line.some(
        (point, i) =>
          i > 0 &&
          pointToSegmentDistance(p, line[i - 1] as [number, number], point) <
            reach
      )
    return near(samples.apex) || near(samples.ground)
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const sx = effect.start[0] * dims.width
    const sy = effect.start[1] * dims.height
    const ex = effect.end[0] * dims.width
    const ey = effect.end[1] * dims.height
    const handle = arc3dHeightHandle(effect, dctx)

    // Bounding box wraps BOTH ground endpoints AND the arc peak, so the box
    // encloses the whole visible lob (the old two-point box cut the arc off).
    const xs = [sx, ex]
    const ys = [sy, ey]
    if (handle) {
      xs.push(handle.apex[0])
      ys.push(handle.apex[1])
    }
    const pad = OUTLINE_PAD_PX
    const minX = Math.min(...xs) - pad
    const minY = Math.min(...ys) - pad
    const maxX = Math.max(...xs) + pad
    const maxY = Math.max(...ys) + pad

    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY)
    ctx.setLineDash([])

    // Endpoint drag handles at launch + landing (like the arrow's).
    drawEndpointHandle(ctx, sx, sy)
    drawEndpointHandle(ctx, ex, ey)

    // Height handle: the shared compact circle at the arc peak with a thin stem
    // to the ground point, so it reads as "drag me up/down".
    if (handle) {
      const [ax, ay] = handle.apex
      const [gx, gy] = handle.groundMid
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'
      ctx.lineWidth = OUTLINE_LINE_WIDTH
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(gx, gy)
      ctx.lineTo(ax, ay)
      ctx.stroke()
      ctx.setLineDash([])
      drawAdjustmentHandle(ctx, ax, ay)
    }
    ctx.restore()
  },
}
