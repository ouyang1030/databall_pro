import { Search } from 'lucide-react'

import { drawMagnifier } from '../drawers/drawMagnifier'
import { toPixel } from '../lib/hitTest'
import type { MagnifierEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
} from './selectionStyle'

export const magnifierTool: VfxToolDescriptor<MagnifierEffect> = {
  kind: 'magnifier',
  toolMode: 'magnifier',
  icon: Search,
  i18nKey: 'telestration.vfx.magnifier',
  category: 'common',

  draw: drawMagnifier,

  hitTest(effect, point, dims, opts) {
    // Pixel-space circle hit: convert centre + click to pixels and
    // compare distances against the same radius unit the drawer uses
    // (`effect.radius * min(w, h)`).  This stays consistent across
    // aspect ratios — the drawer's circle is the same one we test.
    const [cx, cy] = toPixel(effect.center, dims)
    const [px, py] = toPixel(point, dims)
    const radiusPx = effect.radius * Math.min(dims.width, dims.height)
    return Math.hypot(px - cx, py - cy) <= radiusPx + opts.hitToleranceCSS
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const cx = effect.center[0] * dims.width
    const cy = effect.center[1] * dims.height
    const r = effect.radius * Math.min(dims.width, dims.height)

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
