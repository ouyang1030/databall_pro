import { withAlpha } from '../lib/hexColor'
import {
  DEFAULT_SPOTLIGHT_TRAIL_COLOR,
  type SpotlightTrailSegment,
} from '../lib/spotlightTrail'

const TRAIL_TAIL_WIDTH_PX = 1
const TRAIL_HEAD_WIDTH_PX = 4
const TRAIL_HEAD_ALPHA = 0.72

/** Tapered, fading past path. Each segment is already split at track gaps. */
export function drawSpotlightTrail(
  ctx: CanvasRenderingContext2D,
  segments: readonly SpotlightTrailSegment[]
): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (const segment of segments) {
    for (let i = 1; i < segment.length; i += 1) {
      const from = segment[i - 1]
      const to = segment[i]
      if (!from || !to) continue
      const progress = Math.max(0, Math.min(1, to.progress))
      ctx.strokeStyle = withAlpha(
        DEFAULT_SPOTLIGHT_TRAIL_COLOR,
        progress * TRAIL_HEAD_ALPHA
      )
      ctx.lineWidth =
        TRAIL_TAIL_WIDTH_PX +
        progress * (TRAIL_HEAD_WIDTH_PX - TRAIL_TAIL_WIDTH_PX)
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()
    }
  }
  ctx.restore()
}
