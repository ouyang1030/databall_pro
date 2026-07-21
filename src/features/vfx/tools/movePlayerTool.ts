import { PersonStanding } from 'lucide-react'

import { drawMovePlayer, movePlayerTargetRect } from '../drawers/drawMovePlayer'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { MovePlayerEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  HANDLE_RADIUS_PX,
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  OUTLINE_PAD_PX,
  VERTEX_COLOR,
} from './selectionStyle'

export const movePlayerTool: VfxToolDescriptor<MovePlayerEffect> = {
  kind: 'movePlayer',
  toolMode: 'movePlayer',
  icon: PersonStanding,
  i18nKey: 'telestration.vfx.movePlayer',
  category: 'analysis',

  draw: drawMovePlayer,

  hitTest(effect, point, dims, opts) {
    const rect = movePlayerTargetRect(effect, dims)
    const [px, py] = toPixel(point, dims)
    if (
      px >= rect.x &&
      px <= rect.x + rect.w &&
      py >= rect.y &&
      py <= rect.y + rect.h
    ) {
      return true
    }
    return (
      pointToSegmentDistance(
        [px, py],
        toPixel(effect.source, dims),
        toPixel(effect.target, dims)
      ) < opts.hitToleranceCSS
    )
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const rect = movePlayerTargetRect(effect, dims)
    const [sourceX, sourceY] = toPixel(effect.source, dims)
    const [targetX, targetY] = toPixel(effect.target, dims)
    const pad = OUTLINE_PAD_PX
    const minX = Math.min(sourceX, targetX, rect.x) - pad
    const minY = Math.min(sourceY, targetY, rect.y) - pad
    const maxX = Math.max(sourceX, targetX, rect.x + rect.w) + pad
    const maxY = Math.max(sourceY, targetY, rect.y + rect.h) + pad

    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY)
    ctx.setLineDash([])
    ctx.fillStyle = VERTEX_COLOR
    for (const [x, y] of [
      [sourceX, sourceY] as const,
      [targetX, targetY] as const,
    ]) {
      ctx.beginPath()
      ctx.arc(x, y, HANDLE_RADIUS_PX, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  },
}
