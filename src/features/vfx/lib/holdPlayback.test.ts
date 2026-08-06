import { describe, expect, it } from 'vitest'

import type { HoldSegment } from '../types'
import { findCrossedHold } from './holdPlayback'

const hold = (id: string, sourceMs: number): HoldSegment => ({
  id,
  sourceMs,
  holdDurationMs: 3000,
})

describe('findCrossedHold', () => {
  it('includes a zero-time hold when playback explicitly starts at the clip start', () => {
    expect(findCrossedHold([hold('zero', 0)], -1, 33, true)?.id).toBe('zero')
  })

  it('does not mistake the first frame after a seek for a crossed hold', () => {
    expect(findCrossedHold([hold('past', 1000)], -1, 5000)).toBeNull()
  })

  it('finds the first hold crossed during contiguous forward playback', () => {
    expect(
      findCrossedHold([hold('first', 1000), hold('second', 1020)], 980, 1040)
        ?.id
    ).toBe('first')
  })

  it('rejects backward and large discontinuous jumps', () => {
    expect(findCrossedHold([hold('h', 1000)], 1100, 1000)).toBeNull()
    expect(findCrossedHold([hold('h', 1000)], 0, 5000)).toBeNull()
  })
})
