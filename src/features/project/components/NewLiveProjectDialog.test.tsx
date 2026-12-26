import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useLiveStore } from '@/shared/stores/liveStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { NewLiveProjectDialog } from './NewLiveProjectDialog'

const { createProject, startLiveCapture, stopLiveCapture } = vi.hoisted(() => ({
  createProject: vi.fn(),
  startLiveCapture: vi.fn(),
  stopLiveCapture: vi.fn(),
}))

vi.mock('../hooks/useCreateProject', () => ({
  useCreateProject: () => ({
    isCreating: false,
    selectProjectDir: async () => '/projects',
    createProject,
  }),
}))
vi.mock('../hooks/useDeviceDiscovery', () => ({
  useDeviceDiscovery: () => ({
    devices: [],
    isDiscovering: false,
    error: null,
    refresh: vi.fn(),
  }),
}))
vi.mock('../hooks/useLivePreview', () => ({
  useLivePreview: () => ({
    videoRef: { current: null },
    isLoading: false,
    error: null,
    stop: vi.fn(),
  }),
}))
vi.mock('@tauri-apps/plugin-fs', () => ({ mkdir: vi.fn(async () => {}) }))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    startLiveCapture,
    stopLiveCapture,
    closeWebPlayer: vi.fn(async () => ({ status: 'ok', data: null })),
  },
}))

describe('NewLiveProjectDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLiveStore.getState().reset()
    useProjectStore.setState({ newLiveProjectDialogOpen: true })
    startLiveCapture.mockResolvedValue({
      status: 'ok',
      data: {
        hls_url: 'http://127.0.0.1:1/live.m3u8',
        recording_path: '/projects/Final/live.mp4',
      },
    })
    stopLiveCapture.mockResolvedValue({ status: 'ok', data: '' })
  })

  async function submit() {
    render(<NewLiveProjectDialog />)

    fireEvent.change(screen.getByPlaceholderText('e.g. World Cup Final 2026'), {
      target: { value: 'Final' },
    })
    const location = screen.getByLabelText('Project Location')
    const pick = location.parentElement?.querySelector('button')
    if (!pick) throw new Error('location picker missing')
    fireEvent.click(pick)
    await waitFor(() => {
      expect(location).toHaveValue('/projects/Final')
    })
    fireEvent.change(
      screen.getByPlaceholderText('rtsp://camera.stadium.local/match'),
      { target: { value: 'rtsp://cam/match' } }
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Start Capture & Create Project' })
    )
  }

  it('preserves the first session when a second live project is requested', async () => {
    useLiveStore.getState().setSession('live', '/first.mp4')
    await submit()
    expect(startLiveCapture).not.toHaveBeenCalled()
    expect(stopLiveCapture).not.toHaveBeenCalled()
    expect(useLiveStore.getState()).toMatchObject({
      status: 'running',
      hlsUrl: 'live',
      recordingPath: '/first.mp4',
    })
  })

  it('stops the capture it started when the project cannot be created', async () => {
    createProject.mockResolvedValue(null)
    await submit()
    await waitFor(() => {
      expect(stopLiveCapture).toHaveBeenCalledTimes(1)
    })
    expect(createProject).toHaveBeenCalledWith(
      expect.objectContaining({ projectDir: '/projects/Final' }),
      { keepLiveCapture: true }
    )
    expect(useLiveStore.getState().hlsUrl).toBeNull()
    expect(useProjectStore.getState().newLiveProjectDialogOpen).toBe(true)
  })
})
