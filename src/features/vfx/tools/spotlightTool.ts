import { Focus } from 'lucide-react'

import { drawSpotlightEffect } from '../drawers/drawSpotlightEffect'
import { groundRingRadiusPx } from '../drawers/groundRing'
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
    // Circle hit around the ring centre — like the magnifier. A bound
    // spotlight arrives already moved to its player's feet
    // (`resolveDrawnGeometry`), so `center` is where the ring is drawn.
    const [cx, cy] = toPixel(effect.center, dims)
    const [px, py] = toPixel(point, dims)
    // The drawn ring's radius, perspective-projected when calibrated — the
    // uncalibrated fallback alone made a distant 1 m ring clickable far
    // outside itself and a near one not clickable at its rim.
    const r = groundRingRadiusPx(effect.center, effect.radiusM, {
      dims,
      calibration: opts.calibration ?? null,
      source: opts.source ?? null,
      video: opts.video ?? null,
    })
    return Math.hypot(px - cx, py - cy) <= r + opts.hitToleranceCSS
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const cx = effect.center[0] * dims.width
    const cy = effect.center[1] * dims.height
    const r = groundRingRadiusPx(effect.center, effect.radiusM, dctx)
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.beginPath()
    ctx.arc(cx, cy, r + 4, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  },
}
