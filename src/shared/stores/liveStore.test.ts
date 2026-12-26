import { afterEach, expect, it, vi } from 'vitest'
import { commands } from '@/lib/tauri-bindings'
import {
  confirmLiveCaptureStopped,
  stopLiveCaptureIfActive,
  useLiveStore,
} from './liveStore'

afterEach(() => useLiveStore.getState().reset())

it('clears stale local recording state after a confirmed idle reply', async () => {
  useLiveStore.getState().setSession('live', 'match.mp4')
  vi.mocked(commands.stopLiveCapture).mockResolvedValueOnce({
    status: 'ok',
    data: '',
  })
  expect(await confirmLiveCaptureStopped()).toBe(true)
  expect(useLiveStore.getState().recordingPath).toBeNull()
})

it('preserves local state until a retry confirms recording finalization', async () => {
  useLiveStore.getState().setSession('live', 'match.mp4')
  vi.mocked(commands.stopLiveCapture)
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Internal', message: 'unavailable' },
    })
    .mockRejectedValueOnce(new Error('lost'))
  expect(await confirmLiveCaptureStopped()).toBe(false)
  expect(await confirmLiveCaptureStopped()).toBe(false)
  expect(useLiveStore.getState().recordingPath).toBe('match.mp4')
  expect(await stopLiveCaptureIfActive()).toBe(false)
  expect(useLiveStore.getState().recordingPath).toBe('match.mp4')
  expect(useLiveStore.getState().stopError).toContain('lost')
  expect(await stopLiveCaptureIfActive()).toBe(true)
  expect(useLiveStore.getState().recordingPath).toBeNull()
})
