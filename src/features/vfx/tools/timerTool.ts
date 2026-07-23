import { Timer } from 'lucide-react'

import { drawTimer } from '../drawers/drawTimer'
import type { TimerEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
} from './selectionStyle'

export const timerTool: VfxToolDescriptor<TimerEffect> = {
  kind: 'timer',
  toolMode: 'timer',
  icon: Timer,
  i18nKey: 'telestration.vfx.timer',
  category: 'tactics',

  draw: drawTimer,

  hitTest(effect, point, dims) {
    // Exact measured bounds are handled by hitTestEffects via textBboxes. This
    // approximation keeps the descriptor useful before the first draw pass.
    const x = effect.pos[0] * dims.width
    const y = effect.pos[1] * dims.height
    const px = point[0] * dims.width
    const py = point[1] * dims.height
    return (
      px >= x - 8 &&
      px <= x + effect.fontSize * 4.8 &&
      py >= y - effect.fontSize / 2 - 5 &&
      py <= y + effect.fontSize / 2 + 5
    )
  },

  drawSelection(ctx, effect, _dctx, extras) {
    const bbox = extras.textBboxes.get(effect.id)
    if (!bbox) return
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.strokeRect(bbox.x - 2, bbox.y - 2, bbox.w + 4, bbox.h + 4)
    ctx.restore()
  },
}
