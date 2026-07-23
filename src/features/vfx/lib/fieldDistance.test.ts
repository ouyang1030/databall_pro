import { describe, expect, it } from 'vitest'

import { fieldMeterDistance, formatMeters } from './fieldDistance'
import type { FieldCalibration } from '@/lib/bindings'

/** A FieldCalibration whose pixel→field homography is a pure scale `s`
 *  (field = s · pixel). Only `homography` is read by the helper. */
const scaleCalib = (s: number) =>
  ({ homography: [s, 0, 0, 0, s, 0, 0, 0, 1] }) as unknown as FieldCalibration

describe('fieldMeterDistance', () => {
  it('projects pixel positions to metres through the homography', () => {
    // 1px = 0.1m; points 100px apart → 10m.
    const d = fieldMeterDistance([0, 0], [0.1, 0], scaleCalib(0.1), {
      width: 1000,
      height: 1000,
    })
    expect(d).toBeCloseTo(10, 6)
  })

  it('measures on the field plane (3-4-5)', () => {
    const d = fieldMeterDistance([0, 0], [0.003, 0.004], scaleCalib(1), {
      width: 1000,
      height: 1000,
    })
    expect(d).toBeCloseTo(5, 6)
  })

  it('returns null without calibration, source, or a valid frame size', () => {
    const src = { width: 100, height: 100 }
    expect(fieldMeterDistance([0, 0], [1, 1], null, src)).toBeNull()
    expect(fieldMeterDistance([0, 0], [1, 1], scaleCalib(1), null)).toBeNull()
    expect(
      fieldMeterDistance([0, 0], [1, 1], scaleCalib(1), { width: 0, height: 0 })
    ).toBeNull()
  })
})

describe('formatMeters', () => {
  it('renders one decimal with a unit', () => {
    expect(formatMeters(12.34)).toBe('12.3 m')
    expect(formatMeters(0)).toBe('0.0 m')
  })

  it('uses the requested locale decimal separator', () => {
    expect(formatMeters(11.6, 'de')).toBe('11,6 m')
    expect(formatMeters(11.6, 'en')).toBe('11.6 m')
  })
})
