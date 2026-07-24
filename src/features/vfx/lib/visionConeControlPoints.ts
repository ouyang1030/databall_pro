import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { Vec2Norm, VisionConeEffect } from '../types'

export type VisionConeControlPoint = 'apex' | 'left' | 'right'

/**
 * Nearest editable Vision Cone vertex within a CSS-pixel hit radius.
 * The visual dot can stay compact while the interaction target remains easy.
 */
export function hitTestVisionConeControlPoint(
  effect: Pick<VisionConeEffect, VisionConeControlPoint>,
  point: Vec2Norm,
  dims: Pick<VideoOverlayDimensions, 'width' | 'height'>,
  hitRadiusCss: number
): VisionConeControlPoint | null {
  const px = point[0] * dims.width
  const py = point[1] * dims.height
  let nearest: VisionConeControlPoint | null = null
  let nearestDistance = hitRadiusCss

  for (const which of ['apex', 'left', 'right'] as const) {
    const vertex = effect[which]
    const distance = Math.hypot(
      px - vertex[0] * dims.width,
      py - vertex[1] * dims.height
    )
    if (distance < nearestDistance) {
      nearest = which
      nearestDistance = distance
    }
  }
  return nearest
}
