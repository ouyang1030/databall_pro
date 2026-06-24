import { Type } from 'lucide-react'

import { drawText } from '../drawers/drawText'
import type { TextEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
} from './selectionStyle'

export const textTool: VfxToolDescriptor<TextEffect> = {
  kind: 'text',
  toolMode: 'text',
  icon: Type,
  i18nKey: 'telestration.vfx.text',
  category: 'analysis',

  draw: drawText,

  hitTest(effect, point, dims, _opts) {
    // Text hit-test needs the measured bbox, which is populated during
    // the draw pass by the caller — descriptors don't have access to it
    // here, so this returns false and the dispatch site in
    // `hitTestEffects` falls back to the text-bbox map.  Keeping the
    // descriptor honest means we don't lie about what we can do.
    void effect
    void point
    void dims
    return false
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
