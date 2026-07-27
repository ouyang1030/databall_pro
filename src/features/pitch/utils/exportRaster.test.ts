import { describe, expect, it } from 'vitest'
import { PITCH_ASPECT_RATIO } from './coordinates'
import {
  getExportPixelSize,
  getStageExportPixelRatio,
  getTargetPixelRatio,
  PITCH_EXPORT_HEIGHT,
  PITCH_EXPORT_WIDTH,
} from './exportRaster'

describe('exportRaster', () => {
  it('keeps the export raster on the pitch aspect ratio', () => {
    expect(PITCH_EXPORT_WIDTH / PITCH_EXPORT_HEIGHT).toBeCloseTo(
      PITCH_ASPECT_RATIO,
      10
    )
  })

  it('calculates 300 DPI target pixel ratio correctly', () => {
    // 300 / 96 = 3.125
    expect(getTargetPixelRatio(300)).toBe(3.125)
  })

  /**
   * The regression this exists for: sizing a 300 DPI copy from the stage alone
   * made the exported pixel count — and so the printed size the injected pHYs
   * chunk promises — depend on how wide the user had dragged the Pitch panel.
   */
  it('produces the same output size from any stage width', () => {
    const expected = getExportPixelSize(300)
    for (const stageWidth of [400, 913.5, 1356, 2400]) {
      const ratio = getStageExportPixelRatio(stageWidth, 300)
      expect(Math.round(stageWidth * ratio)).toBe(expected.width)
    }
    expect(expected).toEqual({ width: 4238, height: 2850 })
  })

  it('defaults to a 1:1 raster for the video encoder', () => {
    expect(getStageExportPixelRatio(678)).toBe(PITCH_EXPORT_WIDTH / 678)
    expect(getExportPixelSize(96)).toEqual({
      width: PITCH_EXPORT_WIDTH,
      height: PITCH_EXPORT_HEIGHT,
    })
  })

  it('falls back to the plain DPI ratio for a degenerate stage width', () => {
    expect(getStageExportPixelRatio(0, 300)).toBe(3.125)
    expect(getStageExportPixelRatio(Number.NaN, 300)).toBe(3.125)
  })
})
