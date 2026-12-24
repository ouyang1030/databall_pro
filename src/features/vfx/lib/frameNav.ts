/**
 * Frame-accurate navigation math — pure, so it's testable without a `<video>`.
 *
 * Resolution ladder, best first:
 *   1. an exact per-frame PTS list (`FrameIndex.ptsMs`, from the Rust
 *      `build_frame_index` command) — correct for variable-frame-rate too;
 *   2. the container `fps` — exact for constant-frame-rate clips;
 *   3. a 30 fps assumption — last resort before any metadata arrives.
 */

import type { FrameIndex } from '@/lib/bindings'

/** 30 fps fallback used only until real timing is known. */
export const ASSUMED_FPS = 30

/** True when the index carries a usable per-frame PTS list. */
function hasPts(index: FrameIndex | null): index is FrameIndex {
  return !!index && index.ptsMs.length > 0
}

/** Effective frame rate for fps-based math (index fps → 30 fallback). */
export function effectiveFps(index: FrameIndex | null): number {
  return index && index.fps > 0 ? index.fps : ASSUMED_FPS
}

/**
 * The frame index displayed at playback time `timeSec`. With a PTS list this
 * is the last frame whose presentation time is ≤ `timeSec` (binary search);
 * otherwise `floor(time * fps)`.
 */
export function frameOfTime(index: FrameIndex | null, timeSec: number): number {
  const t = Math.max(0, timeSec)
  if (hasPts(index)) {
    const pts = index.ptsMs
    const targetMs = t * 1000
    // Rightmost frame with pts ≤ target + a half-ms tolerance for rounding.
    let lo = 0
    let hi = pts.length - 1
    let ans = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      // `mid` is within [0, len-1] by construction (hasPts ⇒ len > 0).
      if ((pts[mid] as number) <= targetMs + 0.5) {
        ans = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return ans
  }
  return Math.floor(t * effectiveFps(index))
}

/**
 * Playback time (seconds) to seek to in order to land squarely on frame `n`.
 * With a PTS list, use the frame's timestamp nudged forward by a small epsilon
 * so the browser's keyframe seek resolves onto `n` and not `n − 1`; otherwise
 * aim at the middle of the frame's fps slot.
 */
export function timeOfFrame(index: FrameIndex | null, n: number): number {
  if (hasPts(index)) {
    const pts = index.ptsMs
    const clamped = Math.min(Math.max(0, n), pts.length - 1)
    // +2 ms keeps us inside frame `clamped` without spilling into the next.
    // `clamped` is within [0, len-1] by construction.
    return ((pts[clamped] as number) + 2) / 1000
  }
  const fps = effectiveFps(index)
  return Math.max(0, (n + 0.5) / fps)
}

/**
 * Source presentation timestamp for frame `n`.
 *
 * Unlike `timeOfFrame`, this does not add a seek epsilon or target the middle
 * of an fps slot. Use it for timeline geometry, persisted playback position,
 * and FFmpeg cut boundaries where the exact media timestamp is the value being
 * represented rather than a browser seek target.
 *
 * Past the last indexed frame the index is extrapolated at its rate, so a
 * range ending on the frame after the last still covers the last frame. This
 * is the same mapping the data exports use (`VideoClock::seconds_of_frame` in
 * `src-tauri/src/commands/export.rs`); keep the two in step.
 */
export function presentationTimeOfFrame(
  index: FrameIndex | null,
  n: number
): number {
  const frame = Math.max(0, n)
  if (hasPts(index)) {
    const pts = index.ptsMs
    const last = pts.length - 1
    if (frame <= last) return (pts[Math.floor(frame)] as number) / 1000
    return (pts[last] as number) / 1000 + (frame - last) / effectiveFps(index)
  }
  return frame / effectiveFps(index)
}

/**
 * Clip time of the picture an export at `fps` shows at `ms`. FFmpeg takes the
 * nearest one, which in a phone's clip can be a little later: its pictures do
 * not come at even intervals.
 */
export function timeOfExportedPicture(
  index: FrameIndex | null,
  ms: number,
  fps: number
): number {
  // A picture half an interval later belongs to the next exported one. The
  // millisecond keeps it there: the list is rounded, and so is the comparison.
  const shown = frameOfTime(index, (ms + 500 / fps - 1) / 1000)
  return Math.max(ms, index?.ptsMs[shown] ?? 0)
}

/** Total frame count when known (PTS list length), else `null`. */
export function frameCount(index: FrameIndex | null): number | null {
  return hasPts(index) ? index.ptsMs.length : null
}

/**
 * Media duration in seconds, or `null` when nothing knows it yet.
 *
 * A WebM written by a browser recorder carries no duration, and the `<video>`
 * element reports `Infinity` for it. The PTS list is then the only honest
 * answer: the end of the last frame, extrapolated at the index's rate.
 */
export function resolveDurationSec(
  index: FrameIndex | null,
  elementDurationSec: number
): number | null {
  if (Number.isFinite(elementDurationSec) && elementDurationSec > 0) {
    return elementDurationSec
  }
  const count = frameCount(index)
  return count != null ? presentationTimeOfFrame(index, count) : null
}

/**
 * Seek target for one exact neighbouring displayed frame. This is the single
 * stepping primitive used by both playback controls and timeline shortcuts.
 */
export function adjacentFrameTime(
  index: FrameIndex | null,
  currentTimeSec: number,
  direction: -1 | 1,
  durationSec: number
): number {
  const hasDuration = Number.isFinite(durationSec) && durationSec > 0
  const duration = hasDuration ? durationSec : Number.POSITIVE_INFINITY
  const currentFrame = frameOfTime(index, currentTimeSec)
  const knownCount = frameCount(index)
  const maxFrame =
    knownCount != null
      ? Math.max(0, knownCount - 1)
      : hasDuration
        ? Math.max(0, Math.ceil(durationSec * effectiveFps(index)) - 1)
        : currentFrame + 1
  const targetFrame = Math.min(maxFrame, Math.max(0, currentFrame + direction))
  return Math.min(duration, Math.max(0, timeOfFrame(index, targetFrame)))
}

/**
 * Snap a millisecond timestamp to the PTS of the frame displayed at that
 * time. Freeze-frame holds store this so the preview seek, the paused-frame
 * match, and the export's frozen-frame extraction all land on the SAME
 * frame. Without a PTS list the input is returned rounded (fps math would
 * be no more accurate than the browser's own currentTime).
 */
export function snapMsToFramePts(index: FrameIndex | null, ms: number): number {
  const clamped = Math.max(0, ms)
  const n = frameOfTime(index, clamped / 1000)
  const pts = index?.ptsMs[n]
  return pts !== undefined ? pts : Math.round(clamped)
}
