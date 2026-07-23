import { Hexagon } from 'lucide-react'

import { drawZone } from '../drawers/drawZone'
import { pointInPolygon } from '../lib/hitTest'
import type { ZoneEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  VERTEX_COLOR,
} from './selectionStyle'

export const zoneTool: VfxToolDescriptor<ZoneEffect> = {
  kind: 'zone',
  toolMode: 'zone',
  icon: Hexagon,
  i18nKey: 'telestration.vfx.zone',
  category: 'tactics',

  draw: drawZone,

  hitTest(effect, point, _dims, _opts) {
    return pointInPolygon(point, effect.points)
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.beginPath()
    for (let i = 0; i < effect.points.length; i++) {
      const p = effect.points[i]
      if (!p) continue
      const x = p[0] * dims.width
      const y = p[1] * dims.height
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.closePath()
    ctx.stroke()

    ctx.setLineDash([])
    ctx.fillStyle = VERTEX_COLOR
    for (const p of effect.points) {
      const x = p[0] * dims.width
      const y = p[1] * dims.height
      ctx.beginPath()
      ctx.arc(x, y, 4, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  },
}
