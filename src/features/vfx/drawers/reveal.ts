/**
 * Progressive "draw-in" reveal for line-shaped effects.
 *
 * Instead of popping fully-formed onto the frame, arrows / lines / distance
 * lines / lob arcs / carpet arrows *grow* along their path from tail to tip
 * the moment they appear — during playback as the playhead crosses their time
 * window, and when a blue-dot seek lands the playhead on their frame.
 *
 * The animation is a short wall-clock flourish (not tied to video time), so it
 * plays identically whether the video is playing or paused on the frame. The
 * panel owns a per-effect start-time clock and converts elapsed time into the
 * `reveal` fraction carried on {@link DrawContext}; drawers truncate their
 * geometry to that fraction. `reveal >= 1` (the default) means fully drawn, so
 * every non-reveal call site (drag previews, export, auto-overlays) renders
 * unchanged.
 */

/** Total duration of the grow animation, in wall-clock ms. */
export const REVEAL_DURATION_MS = 450

/**
 * Length fraction [0,1] drawn at `elapsedMs` after an effect appeared, eased
 * with easeOutCubic so the line shoots out of the tail then settles into its
 * tip. Clamped, so any time past the duration returns exactly 1 (fully drawn).
 */
export function revealProgress(elapsedMs: number): number {
  const t = Math.min(Math.max(elapsedMs / REVEAL_DURATION_MS, 0), 1)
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
  now: number
): boolean {
  for (const t of startedAt.values()) {
    if (now - t < REVEAL_DURATION_MS + 60) return true
  }
  return false
}
