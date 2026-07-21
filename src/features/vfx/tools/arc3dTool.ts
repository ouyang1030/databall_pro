import { LobArrowIcon } from '../components/LobArrowIcon'
import { drawArc3d } from '../drawers/drawArc3d'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import { computeArc3dApex } from '../lib/arc3dGeometry'
import type { Arc3dEffect } from '../types'
import { sourceDims, type DrawContext } from '../drawers/types'
import type { VfxToolDescriptor } from './types'
import {
  HANDLE_RADIUS_PX,
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  OUTLINE_PAD_PX,
  VERTEX_COLOR,
} from './selectionStyle'

/** Draw a round drag handle (filled + dark-outlined) at a screen point. */
function drawEndpointHandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number
): void {
  ctx.beginPath()
  ctx.arc(x, y, HANDLE_RADIUS_PX, 0, Math.PI * 2)
  ctx.fillStyle = VERTEX_COLOR
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'
  ctx.lineWidth = OUTLINE_LINE_WIDTH
  ctx.stroke()
}

/** Where the lob height handle sits (the arc peak), or null when the clip
 *  isn't calibrated. Shared by drawSelection and the panel's drag hit-test. */
export function arc3dHeightHandle(
  effect: Arc3dEffect,
  dctx: DrawContext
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
    // Hit-test the flat baseline segment — cheap and matches where users aim.
    return (
      pointToSegmentDistance(
        toPixel(point, dims),
        toPixel(effect.start, dims),
        toPixel(effect.end, dims)
      ) < opts.hitToleranceCSS
    )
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

    // Height handle: a diamond at the arc peak with a thin stem to the ground
    // point, so it reads as "drag me up/down to change the arc height".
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
      const r = HANDLE_RADIUS_PX
      ctx.beginPath()
      ctx.moveTo(ax, ay - r)
      ctx.lineTo(ax + r, ay)
      ctx.lineTo(ax, ay + r)
      ctx.lineTo(ax - r, ay)
      ctx.closePath()
      ctx.fillStyle = VERTEX_COLOR
      ctx.fill()
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'
      ctx.lineWidth = OUTLINE_LINE_WIDTH
      ctx.stroke()
    }
    ctx.restore()
  },
}
