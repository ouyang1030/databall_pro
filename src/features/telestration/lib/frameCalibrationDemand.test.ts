import { describe, expect, it } from 'vitest'

import { shouldComputeFrameCalibration } from './frameCalibrationDemand'

const base = {
  showFieldLines: false,
  effectCount: 0,
  selectedTool: 'none' as const,
}

describe('shouldComputeFrameCalibration', () => {
  it.each(['linkedRings', 'formationArea'] as const)(
    'calibrates a first %s draft before any effect is committed',
    selectedTool => {
      const firstEffectDraft = shouldComputeFrameCalibration({
        ...base,
        selectedTool,
        linkedRingNodeCount: 1,
      })
      const afterAnotherEffect = shouldComputeFrameCalibration({
        ...base,
        selectedTool,
        effectCount: 1,
        linkedRingNodeCount: 1,
      })

      expect(firstEffectDraft).toBe(true)
      expect(firstEffectDraft).toBe(afterAnotherEffect)
    }
  )

  it('does not calibrate an empty chain or a vision-cone draft', () => {
    expect(
      shouldComputeFrameCalibration({
        ...base,
        selectedTool: 'linkedRings',
        linkedRingNodeCount: 0,
      })
    ).toBe(false)
    expect(
      shouldComputeFrameCalibration({
        ...base,
        selectedTool: 'visionCone',
        linkedRingNodeCount: 3,
      })
    ).toBe(false)
  })

  it('calibrates a first zone draft only when it paints player rings', () => {
    expect(
      shouldComputeFrameCalibration({
        ...base,
        selectedTool: 'zone',
        zoneTrackIds: [null, 7, null],
      })
    ).toBe(true)
    expect(
      shouldComputeFrameCalibration({
        ...base,
        selectedTool: 'zone',
        zoneTrackIds: [null, null],
      })
    ).toBe(false)
  })

  it.each(['arrow3d', 'arc3d', 'terrainLine'] as const)(
    'calibrates a first %s drag preview',
    previewKind => {
      expect(
        shouldComputeFrameCalibration({
          ...base,
          selectedTool: previewKind,
          previewKind,
        })
      ).toBe(true)
    }
  )

  it('preserves the existing committed-effect and field-line paths', () => {
    expect(shouldComputeFrameCalibration({ ...base, effectCount: 1 })).toBe(
      true
    )
    expect(
      shouldComputeFrameCalibration({ ...base, showFieldLines: true })
    ).toBe(true)
  })
})
