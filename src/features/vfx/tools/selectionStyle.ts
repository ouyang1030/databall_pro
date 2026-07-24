/**
 * Shared style constants for the white dashed selection overlay.
 * Lives in `tools/` because every descriptor's `drawSelection`
 * implementation should read from the same palette — drift would
 * read as "this tool's selection is broken" to users.
 */
export const OUTLINE_COLOR = 'rgba(255, 255, 255, 0.95)'
export const VERTEX_COLOR = 'rgba(255, 255, 255, 0.95)'
export const OUTLINE_LINE_WIDTH = 1.5
export const OUTLINE_DASH: readonly [number, number] = [4, 3]

/** Padding around bounding-box outlines so the highlight doesn't kiss
 *  the underlying stroke. */
export const OUTLINE_PAD_PX = 6

/** Radius for larger non-edit handles retained by composite tools. */
export const HANDLE_RADIUS_PX = 7

/** Compact, shared radius for editable Arrow / Terrain / Vision control points. */
export const ADJUSTMENT_HANDLE_RADIUS_PX = 4

/** Shared invisible grab radius so compact control points remain easy to drag. */
export const ADJUSTMENT_HANDLE_HIT_RADIUS_PX = 14

/** Draw the common compact circular adjustment handle. */
export function drawAdjustmentHandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number
): void {
  ctx.beginPath()
  ctx.arc(x, y, ADJUSTMENT_HANDLE_RADIUS_PX, 0, Math.PI * 2)
  ctx.fillStyle = VERTEX_COLOR
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'
  ctx.lineWidth = OUTLINE_LINE_WIDTH
  ctx.stroke()
}
