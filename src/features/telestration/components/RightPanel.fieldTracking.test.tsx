import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { listen, type Event as TauriEvent } from '@tauri-apps/api/event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Project } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { RightPanel } from './RightPanel'

interface TauriInternals {
  invoke: ReturnType<typeof vi.fn>
}
const tauri = () =>
  (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
    .__TAURI_INTERNALS__

const listeners = new Map<string, (event: TauriEvent<unknown>) => void>()
const deliver = (name: string, payload: unknown) =>
  listeners.get(name)?.({ event: name, id: 0, payload })

beforeEach(() => {
  vi.clearAllMocks()
  listeners.clear()
  vi.mocked(listen).mockImplementation(async (name, callback) => {
    listeners.set(name, callback as (event: TauriEvent<unknown>) => void)
    return () => {
      listeners.delete(name)
    }
  })
  useProjectStore.setState({
    currentProject: { id: 'project-1', projectDir: '/p' } as Project,
  })
  useCalibrationStore.getState().beginClip('clip.mp4')
})

afterEach(() => {
  vi.mocked(listen).mockResolvedValue(() => {})
  tauri().invoke.mockResolvedValue(null)
  useProjectStore.setState({ currentProject: null })
  useCalibrationStore.getState().beginClip(null)
})

describe('RightPanel field tracking events', () => {
  it('replays progress received before an existing job ID returns and can cancel it', async () => {
    tauri().invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_calibration_keyframes') return []
      if (cmd === 'list_calibration_review_spans')
        return { spans: [], total: 0 }
      if (cmd === 'start_field_tracking') {
        deliver('field-tracking-progress', {
          jobId: 'existing-job',
          currentFrame: 35,
          totalFrames: 100,
          written: 35,
        })
        return 'existing-job'
      }
      return null
    })

    render(<RightPanel videoPath="/external/clips/clip.mp4" />)
    fireEvent.click(screen.getByRole('button', { name: 'Auto map' }))

    const cancel = await screen.findByRole('button', { name: 'Mapping… 35%' })
    fireEvent.click(cancel)
    await waitFor(() => {
      expect(tauri().invoke).toHaveBeenCalledWith(
        'cancel_field_tracking',
        {
          jobId: 'existing-job',
        },
        undefined
      )
    })
  })

  it('applies an error received before the start response', async () => {
    tauri().invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_calibration_keyframes') return []
      if (cmd === 'list_calibration_review_spans')
        return { spans: [], total: 0 }
      if (cmd === 'start_field_tracking') {
        deliver('field-tracking-error', {
          jobId: 'new-job',
          message: 'Decoder failed',
        })
        return 'new-job'
      }
      return null
    })

    render(<RightPanel videoPath="/external/clips/clip.mp4" />)
    fireEvent.click(screen.getByRole('button', { name: 'Auto map' }))

    expect(await screen.findByText('Decoder failed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Auto map' })).toBeEnabled()
  })

  it('shows the reason a start was refused, not the raw error object', async () => {
    tauri().invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_calibration_keyframes') return []
      if (cmd === 'list_calibration_review_spans')
        return { spans: [], total: 0 }
      if (cmd === 'start_field_tracking') {
        throw {
          type: 'Validation',
          message: 'Field tracking project is not active',
        }
      }
      return null
    })

    render(<RightPanel videoPath="/external/clips/clip.mp4" />)
    fireEvent.click(screen.getByRole('button', { name: 'Auto map' }))

    await waitFor(() => {
      expect(useCalibrationStore.getState().error).toBe(
        'Field tracking project is not active'
      )
    })
  })

  it('ignores a start failure after switching to another clip', async () => {
    let rejectStart!: (error: Error) => void
    tauri().invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_calibration_keyframes') return []
      if (cmd === 'list_calibration_review_spans')
        return { spans: [], total: 0 }
      if (cmd === 'start_field_tracking') {
        return new Promise<string>((_, reject) => {
          rejectStart = reject
        })
      }
      return null
    })

    render(<RightPanel videoPath="/external/clips/clip.mp4" />)
    fireEvent.click(screen.getByRole('button', { name: 'Auto map' }))
    await waitFor(() => expect(rejectStart).toBeDefined())

    act(() => useCalibrationStore.getState().beginClip('other.mp4'))
    await act(async () => rejectStart(new Error('Old clip failed')))

    expect(useCalibrationStore.getState().videoId).toBe('other.mp4')
    expect(useCalibrationStore.getState().error).toBeNull()
    expect(screen.queryByText('Old clip failed')).not.toBeInTheDocument()
  })
})
