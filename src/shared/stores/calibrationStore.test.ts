import { describe, it, expect, beforeEach } from 'vitest'

import { useCalibrationStore } from './calibrationStore'

const reset = () => useCalibrationStore.getState().beginClip('video-1')

describe('calibrationStore inline editor', () => {
  beforeEach(reset)

  it('beginClip resets editor state', () => {
    const s = useCalibrationStore.getState()
    s.setEditing(true)
    s.armRef('center-spot')
    s.placeWorkingPoint('center-spot', [10, 20], [52.5, 34])
    s.beginClip('video-2')
    const after = useCalibrationStore.getState()
    expect(after.editing).toBe(false)
    expect(after.armedRefId).toBeNull()
    expect(after.workingPoints).toEqual({})
    expect(after.videoId).toBe('video-2')
  })

  it('armRef toggles and clears on leaving edit mode', () => {
    const s = useCalibrationStore.getState()
    s.setEditing(true)
    s.armRef('corner-tl')
    expect(useCalibrationStore.getState().armedRefId).toBe('corner-tl')
    // Same id again disarms.
    s.armRef('corner-tl')
    expect(useCalibrationStore.getState().armedRefId).toBeNull()
    s.armRef('corner-tr')
    // Leaving edit mode disarms.
    s.setEditing(false)
    expect(useCalibrationStore.getState().armedRefId).toBeNull()
  })

  it('places, moves, and removes working points; place consumes the armed ref', () => {
    const s = useCalibrationStore.getState()
    s.armRef('corner-tl')
    s.placeWorkingPoint('corner-tl', [5, 5], [0, 0])
    let state = useCalibrationStore.getState()
    expect(state.workingPoints['corner-tl']).toEqual({
      pixel: [5, 5],
      field: [0, 0],
      manual: true, // hand-placed → weighted heavily in the solve
    })
    expect(state.armedRefId).toBeNull() // placing the armed ref consumed it

    s.moveWorkingPoint('corner-tl', [9, 9])
    state = useCalibrationStore.getState()
    expect(state.workingPoints['corner-tl']).toEqual({
      pixel: [9, 9],
      field: [0, 0], // field preserved across a drag
      manual: true,
    })

    s.moveWorkingPoint('missing', [1, 1]) // no-op
    expect(
      useCalibrationStore.getState().workingPoints['missing']
    ).toBeUndefined()

    s.removeWorkingPoint('corner-tl')
    expect(useCalibrationStore.getState().workingPoints).toEqual({})
  })

  it('setResolved keeps the confidence when the caller has none to report', () => {
    const s = useCalibrationStore.getState()
    const calibration = {
      id: 'c1',
    } as unknown as Parameters<typeof s.setResolved>[0]

    s.setResolved(calibration, 'auto', 'native', 0.82)
    expect(useCalibrationStore.getState().confidence).toBeCloseTo(0.82)

    // A manual commit has no confidence of its own. It used to default to 0,
    // blanking the pill until the asynchronous recompute put the number back.
    s.setResolved(calibration, 'manual')
    const after = useCalibrationStore.getState()
    expect(after.confidence).toBeCloseTo(0.82)
    expect(after.status).toBe('manual')
    expect(after.method).toBe('manual')

    // An explicit value still wins, including an explicit zero.
    s.setResolved(calibration, 'auto', 'cached', 0)
    expect(useCalibrationStore.getState().confidence).toBe(0)
  })

  it('toggleExpanded flips the panel-width flag', () => {
    expect(useCalibrationStore.getState().expanded).toBe(false)
    useCalibrationStore.getState().toggleExpanded()
    expect(useCalibrationStore.getState().expanded).toBe(true)
  })
})
