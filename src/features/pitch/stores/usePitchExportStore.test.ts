import { describe, expect, it, beforeEach } from 'vitest'
import { usePitchExportStore } from './usePitchExportStore'

describe('usePitchExportStore', () => {
  beforeEach(() => {
    usePitchExportStore.setState({
      beforeSec: 3.0,
      afterSec: 3.0,
      fps: 20,
    })
  })

  it('initializes with default values', () => {
    const state = usePitchExportStore.getState()
    expect(state.beforeSec).toBe(3.0)
    expect(state.afterSec).toBe(3.0)
    expect(state.fps).toBe(20)
  })

  it('updates duration settings with bounds enforcement', () => {
    const { setBeforeSec, setAfterSec, setFps } = usePitchExportStore.getState()

    setBeforeSec(5.5)
    expect(usePitchExportStore.getState().beforeSec).toBe(5.5)

    // Out of bounds test
    setBeforeSec(20)
    expect(usePitchExportStore.getState().beforeSec).toBe(15)

    setAfterSec(0.1)
    expect(usePitchExportStore.getState().afterSec).toBe(0.5)

    setFps(24)
    expect(usePitchExportStore.getState().fps).toBe(24)

    setFps(60)
    expect(usePitchExportStore.getState().fps).toBe(30)
  })

  it('batch updates settings via setSettings', () => {
    usePitchExportStore.getState().setSettings({
      beforeSec: 2.0,
      afterSec: 4.0,
      fps: 30,
    })

    const state = usePitchExportStore.getState()
    expect(state.beforeSec).toBe(2.0)
    expect(state.afterSec).toBe(4.0)
    expect(state.fps).toBe(30)
  })
})
