/** `<category>_<start>_<end>_<annotation id>`, as the clip export names its
 *  files (`auto_clip_annotation`). */
const CLIP_NAME = /_(\d+)_(\d+)_[^_]{1,8}\.[^.]+$/

/**
 * Where a clip starts in the project's video, in seconds. Null when its name
 * does not tell: a trimmed or renamed file, or one from elsewhere.
 */
export function clipStartSec(
  name: string,
  durationSec: number,
  fps: number | null
): number | null {
  const match = CLIP_NAME.exec(name)
  if (!match || !(durationSec > 0)) return null
  const start = Number(match[1])
  const perSecond = (Number(match[2]) - start) / durationSec
  // Milliseconds. More than 1000 a second when the video ended before the clip
  // did.
  if (perSecond > 500) return start / 1000
  // Until 0.4.9 they were frame numbers.
  return fps && Math.abs(perSecond / fps - 1) < 0.1 ? start / fps : null
}
