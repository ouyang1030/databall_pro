import { describe, expect, it } from 'vitest'

import type { VisionConeEffect } from '../types'
import { hitTestVisionConeControlPoint } from './visionConeControlPoints'

const cone: VisionConeEffect = {
  id: 'vision',
  kind: 'visionCone',
  apex: [0.2, 0.2],
  left: [0.4, 0.7],
  right: [0.8, 0.7],
  color: '#ef4444',
}
const dims = { width: 1000, height: 500 }

describe('hitTestVisionConeControlPoint', () => {
  it.each([
    ['apex', [0.204, 0.2]],
    ['left', [0.4, 0.708]],
    ['right', [0.795, 0.7]],
  ] as const)(
    'finds the %s vertex through the forgiving hit area',
    (which, p) => {
      expect(hitTestVisionConeControlPoint(cone, p, dims, 14)).toBe(which)
    }
  )

  it('returns null away from all three vertices', () => {
    expect(hitTestVisionConeControlPoint(cone, [0.5, 0.5], dims, 14)).toBeNull()
  })
})
