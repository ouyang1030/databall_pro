import { describe, expect, it } from 'vitest'

import { clipStartSec } from './clipTime'

describe('clipStartSec', () => {
  it.each([
    ['milliseconds', 'Pressing_60000_72000_1a2b3c4d.mp4', 12, 25, 60],
    ['a category with numbers', '4_4_2_60000_72000_1a2b3c4d.mp4', 12, 25, 60],
    ['frame numbers', 'Pressing_1500_1800_1a2b3c4d.mp4', 12, 25, 60],
    ['frame numbers at 50 fps', 'Pressing_3000_3600_1a2b3c4d.mp4', 12, 50, 60],
    // The video ended four seconds before the clip was to.
    ['a clip cut short', 'Pressing_60000_72000_1a2b3c4d.mp4', 8, 25, 60],
  ])('reads %s', (_, name, durationSec, fps, startSec) => {
    expect(clipStartSec(name, durationSec, fps)).toBe(startSec)
  })

  it.each([
    ['a trimmed clip', 'Pressing_60000_72000_1a2b3c4d_trim.mp4', 5, 25],
    ['a name of its own', 'goal.mp4', 12, 25],
    ['frame numbers at another rate', 'Pressing_1500_1800_1a2b.mp4', 12, 50],
    ['frame numbers at an unknown rate', 'Pressing_1500_1800_1a.mp4', 12, null],
    ['a clip without length', 'Pressing_60000_72000_1a2b3c4d.mp4', 0, 25],
  ])('does not guess for %s', (_, name, durationSec, fps) => {
    expect(clipStartSec(name, durationSec, fps)).toBeNull()
  })
})
