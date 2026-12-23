import { GROUND_EFFECT_KINDS } from '../lib/effectLayer'
import type { VfxEffect } from '../types'
import { punchOutOccluders } from './occlusion'
import type { DrawContext } from './types'

/**
 * Paint a frame's effects in their layers: what lies on the grass, the players
 * standing on it, the labels of the ground effects, then the floating
 * annotations.
 *
 * A distance label belongs to a ground effect but does not lie on the ground.
 * Painted along with it, the label was erased wherever a player stood in front
 * — on a tracked back four, more than one label in four.
 */
export function paintEffectLayers(
  ctx: CanvasRenderingContext2D,
  effects: readonly VfxEffect[],
  dctx: DrawContext,
  /** Paints the effect if it is visible now, and says whether it was. */
  drawEffect: (effect: VfxEffect) => boolean
): void {
  const labels: (() => void)[] = []
  dctx.aboveOccluders = labels
  let paintedGround = false
  for (const effect of effects) {
    if (GROUND_EFFECT_KINDS.has(effect.kind) && drawEffect(effect)) {
      paintedGround = true
    }
  }
  // Drag previews reuse this context after the layers are done.
  dctx.aboveOccluders = undefined
  if (paintedGround) {
    punchOutOccluders(ctx, dctx.detections, dctx.dims, dctx.sourceFrame)
  }
  for (const paint of labels) paint()
  for (const effect of effects) {
    if (!GROUND_EFFECT_KINDS.has(effect.kind)) drawEffect(effect)
  }
}

/**
 * Paint a ground effect's label so a player cannot cover it: after the
 * occlusion pass when `paintEffectLayers` is collecting labels, right away
 * otherwise. The opacity in force now is kept for the later paint.
 */
export function paintAboveOccluders(
  ctx: CanvasRenderingContext2D,
  dctx: Pick<DrawContext, 'aboveOccluders'>,
  paint: () => void
): void {
  if (!dctx.aboveOccluders) {
    paint()
    return
  }
  const alpha = ctx.globalAlpha
  dctx.aboveOccluders.push(() => {
    ctx.save()
    ctx.globalAlpha = alpha
    paint()
    ctx.restore()
  })
}
