import { describe, expect, it } from 'vitest'

import {
  fieldPolygonAreaM2,
  formatSquareMeters,
  pointInPolygon,
  polygonSelfIntersects,
  zoneInteriorLabelPoint,
} from './zoneArea'
import type { FieldCalibration } from '@/lib/bindings'

const identityCalibration = {
  homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
} as unknown as FieldCalibration

describe('Zone calibrated area', () => {
  it('computes pitch-plane square metres with the shoelace formula', () => {
    expect(
      fieldPolygonAreaM2(
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
        identityCalibration,
        { width: 10, height: 5 }
      )
    ).toBe(50)
  })

  it('omits uncalibrated, degenerate and self-intersecting polygons', () => {
    const bowTie = [
      [0, 0],
      [1, 1],
      [0, 1],
      [1, 0],
    ] as const
    expect(
      fieldPolygonAreaM2(bowTie, null, { width: 10, height: 5 })
    ).toBeNull()
    expect(
      fieldPolygonAreaM2(bowTie, identityCalibration, {
        width: 10,
        height: 5,
      })
    ).toBeNull()
    expect(polygonSelfIntersects(bowTie)).toBe(true)
  })

  it('places the label inside a concave Zone', () => {
    const concave = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0.5, 0.3],
      [0, 1],
    ] as const
    const label = zoneInteriorLabelPoint(concave)
    expect(label).not.toBeNull()
    expect(pointInPolygon(label ?? [0, 0], concave)).toBe(true)
  })

  it('formats a concise localized integer value', () => {
    expect(formatSquareMeters(123.4)).toBe('123 m²')
    expect(formatSquareMeters(1234.6, 'de')).toBe('1.235 m²')
  })
})
