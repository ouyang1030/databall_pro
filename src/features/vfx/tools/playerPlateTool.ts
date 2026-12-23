import { IdCard } from 'lucide-react'

import { drawPlayerPlate } from '../drawers/drawPlayerPlate'
import type { PlayerPlateEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
} from './selectionStyle'

export const playerPlateTool: VfxToolDescriptor<PlayerPlateEffect> = {
  kind: 'playerPlate',
  toolMode: 'playerPlate',
  icon: IdCard,
  i18nKey: 'telestration.vfx.playerPlate',
  category: 'common',

  draw: drawPlayerPlate,

  // Where a plate is depends on the match data; `hitTestEffects` tests the
  // bounds measured during the draw pass.
  hitTest: () => false,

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
