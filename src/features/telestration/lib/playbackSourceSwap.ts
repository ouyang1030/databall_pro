/**
 * Handing a `<video>` element over to a new source file mid-session.
 *
 * A proxy that finishes encoding while a clip is open is useless unless it can
 * take over without losing the analyst's place. Driving that through the `src`
 * prop cannot work: React mutates the element during commit, and by the time
 * any effect runs `currentTime` has already been reset — there is no hook that
 * runs between "React decided to change src" and "the element reloaded". So
 * the element opens on its original source and the handover is performed
 * imperatively, reading the resume state first.
 *
 * The imperative half lives in `TelestrationPanel` beside the other media
 * listeners (the React Compiler rejects mutating a media element passed into a
 * custom hook). These are the decisions it makes, kept pure and testable.
 */

/** What has to survive a source swap for it to be invisible to the analyst. */
export interface PlaybackResumeState {
  timeSec: number
  playing: boolean
  rate: number
}

/** Read the element's resume state — call this *before* touching `src`. */
export function captureResumeState(
  video: HTMLVideoElement
): PlaybackResumeState {
  return {
    timeSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
    playing: !video.paused && !video.ended,
    rate: video.playbackRate > 0 ? video.playbackRate : 1,
  }
}

/**
 * Should a swap happen on this element right now?
 *
 * Only while paused and settled. Reloading a playing element leaves a visible
 * gap while the new file loads and seeks — a poor trade for a smoothness win
 * the analyst has been working without for the last few minutes anyway — and
 * mid-seek the position we would capture is already in flux. Analysts pause
 * constantly, so "the next pause" arrives quickly.
 */
export function canSwapNow(video: HTMLVideoElement): boolean {
  return video.paused && !video.seeking && video.readyState >= 1
}

/**
 * Where to land after the new source reports its metadata.
 *
 * Seeking past the new duration silently clamps to 0 in some engines, which is
 * exactly the position loss this whole path exists to prevent, so the target is
 * clamped explicitly. An unknown duration keeps the captured time.
 */
export function resumeSeekTarget(
  resume: PlaybackResumeState,
  durationSec: number
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return Math.max(0, resume.timeSec)
  }
  return Math.min(Math.max(0, resume.timeSec), durationSec)
}
