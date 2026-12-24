export type BurnInQualityPreset = 'fast' | 'balanced' | 'highQuality'

/**
 * Pictures per second of the result: as many as the clip has, so that every drawing lies on
 * its own picture. Of a faster clip than the preset allows, every second one is left out.
 */
export function burnInFps(
  quality: BurnInQualityPreset,
  clipFps: number | undefined
): number {
  let fps = clipFps && clipFps > 0 ? clipFps : 25
  // FFmpeg reports 30000/1001 as 29.97.
  const ntsc = Math.round(fps * 1.001) / 1.001
  if (!Number.isInteger(fps) && Math.abs(fps - ntsc) < 0.005) fps = ntsc
  const highest = quality === 'fast' ? 30 : 60
  while (fps > highest + 0.5) fps /= 2
  return fps
}

/** A freeze as long as a whole number of pictures. */
export function wholeFramesMs(durationMs: number, fps: number): number {
  return (Math.round((durationMs / 1000) * fps) / fps) * 1000
}

/** Less than a thousandth of a picture is a rounding error, as in `burn_in.rs`. */
export function getBurnInFrameCount(durationSec: number, fps: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0
  if (!Number.isFinite(fps) || fps <= 0) return 0
  return Math.max(1, Math.ceil(durationSec * fps - 0.001))
}

/** Suggested user-facing MP4 name for a completed Databallpro VFX export. */
export function burnInDefaultOutputName(clipName: string): string {
  const base = clipName.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.[^.]+$/, '')
  return `${stem.length > 0 ? stem : 'clip'}_databallpro.mp4`
}
