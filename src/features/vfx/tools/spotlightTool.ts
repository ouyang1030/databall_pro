import { Focus } from 'lucide-react'

import { drawSpotlightEffect } from '../drawers/drawSpotlightEffect'
import { groundRing } from '../drawers/groundRing'
import { toPixel } from '../lib/hitTest'
import type { SpotlightEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
} from './selectionStyle'

export const spotlightTool: VfxToolDescriptor<SpotlightEffect> = {
  kind: 'spotlight',
  toolMode: 'spotlight',
  icon: Focus,
  // Shares the toolbar with the Halo tile (see RightPanel `SPOTLIGHT_PRESETS`);
  // this label is the generic effect name for non-tile surfaces.
  i18nKey: 'telestration.vfx.spotlight',
  category: 'common',

  draw: drawSpotlightEffect,

  hitTest(effect, point, dims, opts) {
    // A bound spotlight arrives already moved to its player's feet
    // (`resolveDrawnGeometry`), so `center` is where the ring is drawn.
    const [cx, cy] = toPixel(effect.center, dims)
    const [px, py] = toPixel(point, dims)
    // As wide as the drawn ring, which depends on the calibration, and higher
    // than it is flat, so a click on the player's legs counts too.
    const ring = groundRing(effect.center, effect.radiusM, {
      dims,
      calibration: opts.calibration ?? null,
      source: opts.source ?? null,
      video: opts.video ?? null,
    })
    return (
      Math.hypot(
        (px - cx) / (ring.rx + opts.tolerance),
        (py - cy) / (ring.size + opts.tolerance)
      ) <= 1
    )
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const cx = effect.center[0] * dims.width
    const cy = effect.center[1] * dims.height
    const ring = groundRing(effect.center, effect.radiusM, dctx)
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.beginPath()
    ctx.ellipse(cx, cy, ring.rx + 4, ring.ry + 4, 0, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  },
}
