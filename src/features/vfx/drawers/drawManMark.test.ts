import { describe, expect, it } from 'vitest'

import type { Detection } from '../types'
import { resolveManMarkPlayer } from './drawManMark'

const detection: Detection = {
  cls: 'player',
  trackId: 7,
  bbox: [0.4, 0.3, 0.08, 0.2],
  conf: 0.9,
}

describe('resolveManMarkPlayer', () => {
  it('prefers the exact-time interpolated feet and grace opacity', () => {
    expect(
      resolveManMarkPlayer([detection], 7, () => ({
        feet: [0.52, 0.7],
        opacity: 0.4,
      }))
    ).toEqual({ feet: [0.52, 0.7], opacity: 0.4, bboxWNorm: 0.08 })
  })

  it('treats a missing exact-time anchor as unavailable', () => {
    expect(resolveManMarkPlayer([detection], 7, () => null)).toBeNull()
  })

  it('uses current detections only when no interpolator is supplied', () => {
    expect(resolveManMarkPlayer([detection], 7)).toEqual({
      feet: [0.44, 0.5],
      opacity: 1,
      bboxWNorm: 0.08,
    })
  })
})
