import { Focus } from 'lucide-react'

import { drawSpotlightEffect } from '../drawers/drawSpotlightEffect'
import { toPixel } from '../lib/hitTest'
import type { SpotlightEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
} from './selectionStyle'

/** Screen-space fallback radius (fraction of the shorter side) used for hit
 *  testing / selection when the clip is uncalibrated — mirrors the drawer's
 *  fallback so the clickable area matches the drawn ring. */
function ringRadiusPx(effect: SpotlightEffect, minSide: number): number {
  return Math.min(Math.max(minSide * 0.03 * effect.radiusM, 14), minSide * 0.25)
}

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
    // Circle hit around the ring centre — like the magnifier. For a bound
    // spotlight the drawn ring rides the player's feet, but its stored `center`
    // is the follow anchor, matching how the other track-bound effects behave.
    const [cx, cy] = toPixel(effect.center, dims)
    const [px, py] = toPixel(point, dims)
    const r = ringRadiusPx(effect, Math.min(dims.width, dims.height))
    return Math.hypot(px - cx, py - cy) <= r + opts.hitToleranceCSS
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const cx = effect.center[0] * dims.width
    const cy = effect.center[1] * dims.height
    const r = ringRadiusPx(effect, Math.min(dims.width, dims.height))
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
