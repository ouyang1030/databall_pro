import type { VfxEffect } from '../types'
import type { DrawContext } from './types'
import type { TextBbox } from './drawText'
import { toolFor } from '../tools'

/**
 * Dispatch entry point for the white dashed selection overlay.  Each
 * tool descriptor owns its own `drawSelection` implementation; this
 * function just routes the call so call sites (TelestrationPanel) stay
 * unaware of the descriptor split.
 *
 * Descriptors with no meaningful selection affordance (none yet, but
 * keeping the door open) can omit `drawSelection` and we silently
 * skip — no kind switch needed here either.
 */
export function drawSelectionOutline(
  ctx: CanvasRenderingContext2D,
  effect: VfxEffect,
  dctx: DrawContext,
  textBboxes: ReadonlyMap<string, TextBbox>
): void {
  const tool = toolFor(effect)
  if (!tool.drawSelection) return
  tool.drawSelection(ctx, effect, dctx, { textBboxes })
}
