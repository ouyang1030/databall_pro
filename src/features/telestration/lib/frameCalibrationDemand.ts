import type { VfxToolKind } from '@/features/vfx/types'

type TwoPointPreviewKind = 'arrow' | 'arrow3d' | 'arc3d' | 'terrainLine'

interface FrameCalibrationDemand {
  showFieldLines: boolean
  effectCount: number
  selectedTool: VfxToolKind
  previewKind?: TwoPointPreviewKind
  zoneTrackIds?: readonly (number | null)[]
  linkedRingNodeCount?: number
}

/**
 * Decide whether the current editor frame needs pitch calibration.
 *
 * Drafts live outside the persisted `effects` array, but some of them already
 * render metre-scaled geometry. They must request the same per-frame
 * calibration as their committed effect or the first effect in a clip falls
 * back to fixed screen-space sizing during authoring.
 */
export function shouldComputeFrameCalibration({
  showFieldLines,
  effectCount,
  selectedTool,
  previewKind,
  zoneTrackIds = [],
  linkedRingNodeCount = 0,
}: FrameCalibrationDemand): boolean {
  if (showFieldLines || effectCount > 0) return true

  if (previewKind === 'arrow3d' || previewKind === 'arc3d') return true
  if (previewKind === 'terrainLine') return true

  if (zoneTrackIds.some(trackId => trackId !== null)) return true

  return (
    linkedRingNodeCount > 0 &&
    (selectedTool === 'linkedRings' || selectedTool === 'formationArea')
  )
}
