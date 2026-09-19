import { Slash } from 'lucide-react'

import {
  drawTerrainLine,
  terrainLineDrawnEndpointsPx,
} from '../drawers/drawTerrainLine'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { TerrainLineEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { drawAdjustmentHandle } from './selectionStyle'

export const terrainLineTool: VfxToolDescriptor<TerrainLineEffect> = {
  kind: 'terrainLine',
  toolMode: 'terrainLine',
  icon: Slash,
  i18nKey: 'telestration.vfx.terrainLine',
  category: 'tactics',

  draw: drawTerrainLine,

  hitTest(effect, point, dims, opts) {
    // `effect` arrives with its drawn endpoints already in `a` / `b` — the
    // hit-test resolves grass-locked lines through the current calibration
    // first (`resolveDrawnGeometry`), as the drawer and handles do.
    return (
      pointToSegmentDistance(
        toPixel(point, dims),
        toPixel(effect.a, dims),
        toPixel(effect.b, dims)
      ) <
      opts.hitToleranceCSS + effect.width / 2
    )
  },

  drawSelection(ctx, effect, dctx) {
    // Draggable handles at the *drawn* endpoints (the grass-locked field
    // positions projected through the current calibration, matching where the
    // line actually renders), so dragging them re-adjusts the line's length.
    const [a, b] = terrainLineDrawnEndpointsPx(effect, dctx)
    const handles: [number, number][] = [a, b]
    ctx.save()
    for (const [x, y] of handles) {
      drawAdjustmentHandle(ctx, x, y)
    }
    ctx.restore()
  },
}
