import { Slash } from 'lucide-react'

import { drawTerrainLine } from '../drawers/drawTerrainLine'
import { sourceDims } from '../drawers/types'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import {
  fieldMToCanvas,
  normToFieldM,
  type Homography,
} from '../lib/projection'
import type { TerrainLineEffect, Vec2Norm } from '../types'
import type { VfxToolDescriptor } from './types'
import { OUTLINE_COLOR } from './selectionStyle'

/** Half-size (px) of the square endpoint handle drawn when selected. */
const HANDLE_HALF = 3.5

export const terrainLineTool: VfxToolDescriptor<TerrainLineEffect> = {
  kind: 'terrainLine',
  toolMode: 'terrainLine',
  icon: Slash,
  i18nKey: 'telestration.vfx.terrainLine',
  category: 'tactics',

  draw: drawTerrainLine,

  hitTest(effect, point, dims, opts) {
    // Tests the stored screen endpoints; when grass-locked the drawn line rides
    // the projected field points, but the stored a/b are a good click target.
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
    const { dims, calibration } = dctx
    const src = sourceDims(dctx)
    const drawnPx = (
      norm: Vec2Norm,
      field: readonly [number, number] | undefined
    ): [number, number] => {
      if (calibration && src && src.width > 0 && src.height > 0) {
        const m =
          field ??
          normToFieldM(norm, calibration.homography as Homography, src) ??
          undefined
        const c = m
          ? fieldMToCanvas(
              m,
              calibration.inverseHomography as Homography,
              src,
              dims
            )
          : null
        if (c) return c
      }
      return [norm[0] * dims.width, norm[1] * dims.height]
    }
    const handles: [number, number][] = [
      drawnPx(effect.a, effect.aField),
      drawnPx(effect.b, effect.bField),
    ]
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
    ctx.lineWidth = 1.5
    for (const [x, y] of handles) {
      ctx.fillRect(
        x - HANDLE_HALF,
        y - HANDLE_HALF,
        HANDLE_HALF * 2,
        HANDLE_HALF * 2
      )
      ctx.strokeRect(
        x - HANDLE_HALF,
        y - HANDLE_HALF,
        HANDLE_HALF * 2,
        HANDLE_HALF * 2
      )
    }
    ctx.restore()
  },
}
