import { Users } from 'lucide-react'

import { drawManMark } from '../drawers/drawManMark'
import type { ManMarkEffect } from '../types'
import type { VfxToolDescriptor } from './types'

export const manMarkTool: VfxToolDescriptor<ManMarkEffect> = {
  kind: 'manMark',
  toolMode: 'manMark',
  icon: Users,
  i18nKey: 'telestration.vfx.manMark',
  category: 'analysis',

  draw: drawManMark,

  // The pair's on-screen position is only known at draw time (from the frame's
  // detections), which the descriptor hitTest signature doesn't receive. The
  // panel routes man-mark selection through the live frame instead, so this is a
  // deliberate no-op — a man-mark effect is selected/removed via the timeline or
  // by clicking one of its players in select mode.
  hitTest() {
    return false
  },

  // Selection highlight isn't drawn from stored geometry (the pair's position
  // lives in the frame's detections, resolved by the drawer). Man-mark effects
  // are managed via the timeline; no stored-geometry outline to render.
  drawSelection() {
    return
  },
}
