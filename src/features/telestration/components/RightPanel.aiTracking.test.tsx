import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Pipeline from '@/features/telestration/hooks/useAutoTrackingPipeline'
import type { Project } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

const gateMocks = vi.hoisted(() => ({
  evaluateTrackingGate: vi.fn(),
  startTrackingManually: vi.fn(),
}))

vi.mock(
  '@/features/telestration/hooks/useAutoTrackingPipeline',
  async importOriginal => ({
    ...(await importOriginal<typeof Pipeline>()),
    ...gateMocks,
  })
)

import { RightPanel } from './RightPanel'

interface TauriInternals {
  invoke: ReturnType<typeof vi.fn>
}
const tauri = () =>
  (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
    .__TAURI_INTERNALS__

const START = 'Start player detection anyway'

beforeEach(() => {
  vi.clearAllMocks()
  // The calibration section lists keyframes and review spans for the open
  // clip; everything else it asks for may come back empty.
  tauri().invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_calibration_keyframes') return []
    if (cmd === 'list_calibration_review_spans') return { spans: [], total: 0 }
    return null
  })
  useProjectStore.setState({
    currentProject: { id: 'project-1', projectDir: '/p' } as Project,
  })
  useCalibrationStore.getState().beginClip('clip.mp4')
  useTrackingStore.setState(state => ({
    aiTracking: {
      ...state.aiTracking,
      isRunning: false,
      jobId: null,
      projectId: null,
      videoId: null,
      progress: 0,
      currentFrame: 0,
      totalFrames: 0,
      error: null,
    },
  }))
})

afterEach(() => {
  tauri().invoke.mockResolvedValue(null)
  useProjectStore.setState({ currentProject: null })
  useCalibrationStore.getState().beginClip(null)
})

describe('RightPanel AI tracking gate', () => {
  it('offers a manual start when field detection is below the threshold', async () => {
    gateMocks.evaluateTrackingGate.mockResolvedValue({
      state: 'below-threshold',
      confidence: 0.897,
      calibrationId: 'calibration-1',
    })
    gateMocks.startTrackingManually.mockResolvedValue({
      state: 'below-threshold',
    })

    render(<RightPanel videoPath="/external/clips/clip.mp4" />)

    const button = await screen.findByRole('button', { name: START })
    // Floored, so a near miss never reads as the threshold it missed.
    expect(screen.getByText(/89%/)).toBeInTheDocument()
    expect(screen.getByText('Waiting')).toBeInTheDocument()

    fireEvent.click(button)
    await waitFor(() => {
      expect(gateMocks.startTrackingManually).toHaveBeenCalledWith({
        projectId: 'project-1',
        videoId: 'clip.mp4',
        videoPath: '/external/clips/clip.mp4',
      })
    })
  })

  it('points a moving clip without Auto map at Auto map, with no button', async () => {
    gateMocks.evaluateTrackingGate.mockResolvedValue({
      state: 'needs-field-track',
      confidence: 0.7,
    })

    render(<RightPanel />)

    expect(await screen.findByText(/Run Auto map first/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: START })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['ready', { state: 'ready', confidence: 0.95, calibrationId: 'c' }],
    ['already-tracked', { state: 'already-tracked' }],
    ['running', { state: 'running', sameClip: false }],
    ['no-calibration', { state: 'no-calibration' }],
  ])('shows no manual start when the gate is %s', async (_, gate) => {
    gateMocks.evaluateTrackingGate.mockResolvedValue(gate)

    render(<RightPanel />)

    await waitFor(() => {
      expect(gateMocks.evaluateTrackingGate).toHaveBeenCalled()
    })
    expect(
      screen.queryByRole('button', { name: START })
    ).not.toBeInTheDocument()
  })

  it('re-evaluates when the calibration confidence changes', async () => {
    gateMocks.evaluateTrackingGate.mockResolvedValue({
      state: 'below-threshold',
      confidence: 0.84,
      calibrationId: 'calibration-1',
    })
    render(<RightPanel />)
    await screen.findByRole('button', { name: START })

    gateMocks.evaluateTrackingGate.mockResolvedValue({
      state: 'already-tracked',
    })
    act(() => useCalibrationStore.getState().setConfidence(0.93))

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: START })
      ).not.toBeInTheDocument()
    })
  })
})
