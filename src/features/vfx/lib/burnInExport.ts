export type BurnInQualityPreset = 'fast' | 'balanced' | 'highQuality'

export interface BurnInQualitySettings {
  fps: number
}

export const BURN_IN_QUALITY_SETTINGS: Record<
  BurnInQualityPreset,
  BurnInQualitySettings
> = {
  fast: { fps: 15 },
  balanced: { fps: 25 },
  highQuality: { fps: 30 },
}

export function getBurnInFrameCount(durationSec: number, fps: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0
  if (!Number.isFinite(fps) || fps <= 0) return 0
  return Math.max(1, Math.ceil(durationSec * fps))
}

/** Suggested user-facing MP4 name for a completed Databallpro VFX export. */
export function burnInDefaultOutputName(clipName: string): string {
  const base = clipName.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.[^.]+$/, '')
  return `${stem.length > 0 ? stem : 'clip'}_databallpro.mp4`
}
