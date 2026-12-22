/**
 * Progressive "draw-in" reveal for line-shaped effects.
 *
 * Instead of popping fully-formed onto the frame, arrows / lines / distance
 * lines / lob arcs / carpet arrows *grow* along their path from tail to tip
 * the moment they appear — during playback as the playhead crosses their time
 * window, and when a blue-dot seek lands the playhead on their frame.
 *
 * Without an explicit `enter`, the animation is a short wall-clock flourish
 * (not tied to video time), so it plays identically whether the video is
 * playing or paused on the frame, and export draws the effect fully formed.
 * With an explicit `enter`, the presentation clock drives it — in export too —
 * so a freeze hold's entrances are part of the rendered video. The panel owns
 * the per-effect clocks and converts elapsed time into the `reveal` fraction
 * carried on {@link DrawContext}; drawers truncate their geometry to that
 * fraction. `reveal >= 1` means fully drawn.
 */

import { pointInPolygon, zoneInteriorLabelPoint } from '../lib/zoneArea'
import type { Vec2Norm } from '../types'

/** Total duration of the grow animation, in wall-clock ms. */
export const REVEAL_DURATION_MS = 450
/** Longest built-in generation cycle (tracked-player rings and Spotlight). */
export const MAX_REVEAL_DURATION_MS = 900

/**
 * Length fraction [0,1] drawn at `elapsedMs` after an effect appeared, eased
 * with easeOutCubic so the line shoots out of the tail then settles into its
 * tip. Clamped, so any time past the duration returns exactly 1 (fully drawn).
 */
export function revealProgress(
  elapsedMs: number,
  durationMs = REVEAL_DURATION_MS
): number {
  const safeDuration =
    Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : REVEAL_DURATION_MS
  const t = Math.min(Math.max(elapsedMs / safeDuration, 0), 1)
  return 1 - (1 - t) ** 3
}

/**
 * Is any effect still mid-reveal at `now`? Drives the paused rAF loop so a
 * blue-dot seek that pauses on a drawing keeps redrawing until the grow
 * finishes. A small grace past the duration guarantees a final `reveal === 1`
 * tick lands, so the last painted frame is the complete shape.
 */
export function anyRevealInProgress(
  startedAt: ReadonlyMap<string, number>,
  now: number,
  durationMs = REVEAL_DURATION_MS
): boolean {
  for (const t of startedAt.values()) {
    if (now - t < durationMs + 60) return true
  }
  return false
}

/**
 * Expand a polygon from its arithmetic screen-space centre — or, for a concave
 * shape whose centre lies outside it, from a point inside. The function
 * stays in normalized coordinates so the same intermediate geometry can feed
 * Zone and Formation Area drawers before their canvas projection.
 *
 * A concave outline scaled towards one point still crosses itself on the way
 * out; the drawers clip the growing fill to the finished outline.
 */
export function revealPolygonFromCenter(
  points: readonly Vec2Norm[],
  progress: number
): readonly Vec2Norm[] {
  if (points.length === 0) return points
  const t = Math.min(Math.max(progress, 0), 1)
  if (t >= 1) return points
  const sum = points.reduce(
    (total, point) => [total[0] + point[0], total[1] + point[1]] as const,
    [0, 0] as const
  )
  const mean: Vec2Norm = [sum[0] / points.length, sum[1] / points.length]
  const [cx, cy] = pointInPolygon(mean, points)
    ? mean
    : (zoneInteriorLabelPoint(points) ?? mean)
  return points.map(
    point => [cx + (point[0] - cx) * t, cy + (point[1] - cy) * t] as const
  )
}
