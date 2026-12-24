import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { afterEach, expect, it, vi } from 'vitest'
import { commands } from '@/lib/tauri-bindings'
import { useLiveStore } from '@/shared/stores/liveStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { AboutDialog } from './AboutDialog'

const platform = vi.hoisted(() => ({ current: 'windows' }))
vi.mock('@/hooks/use-platform', () => ({
  getPlatform: () => platform.current,
}))

const stop = vi.mocked(commands.stopLiveCapture)
afterEach(() => {
  cleanup()
  useUIStore.setState(useUIStore.getInitialState())
  useLiveStore.getState().reset()
  platform.current = 'windows'
  vi.clearAllMocks()
})

async function download() {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Download & Install' })
  )
}

async function startUpdate(fetchUpdate = vi.fn().mockResolvedValue(undefined)) {
  const install = vi.fn().mockResolvedValue(undefined)
  vi.mocked(check).mockResolvedValue({
    version: '99.0.0',
    download: fetchUpdate,
    install,
  } as unknown as Update)
  useUIStore.getState().openAboutAndCheckUpdates()
  render(<AboutDialog />)
  await download()
  return install
}

it.each(['macos', 'linux'])(
  'keeps recording during installation on %s',
  async name => {
    platform.current = name
    useLiveStore.getState().setSession('live', 'match.mp4')
    const install = await startUpdate()
    expect(
      await screen.findByRole('button', { name: 'Restart Now' })
    ).toBeInTheDocument()
    expect(install).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
    expect(useLiveStore.getState().status).toBe('running')
  }
)

it.each([
  ['starting', ''],
  ['running', 'match.mp4'],
  ['idle', ''],
  ['idle', 'match.mp4'],
] as const)(
  'waits for the backend on Windows when UI is %s and stop returns "%s"',
  async (status, data) => {
    useLiveStore.setState({ status })
    let finish!: () => void
    stop.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve({ status: 'ok', data })
        })
    )
    const fetchUpdate = vi.fn().mockResolvedValue(undefined)
    const install = await startUpdate(fetchUpdate)
    await waitFor(() => expect(stop).toHaveBeenCalledOnce())
    expect(fetchUpdate).toHaveBeenCalledBefore(stop)
    expect(install).not.toHaveBeenCalled()
    expect(useLiveStore.getState().status).toBe(status)
    finish()
    await screen.findByRole('button', { name: 'Restart Now' })
    expect(install).toHaveBeenCalledOnce()
    expect(useLiveStore.getState().status).toBe('idle')
  }
)

it('leaves capture alone when download fails', async () => {
  useLiveStore.getState().setSession('live', 'match.mp4')
  const install = await startUpdate(
    vi.fn().mockRejectedValue(new Error('offline'))
  )
  await screen.findByRole('button', { name: 'Retry' })
  expect(stop).not.toHaveBeenCalled()
  expect(install).not.toHaveBeenCalled()
  expect(useLiveStore.getState().status).toBe('running')
})

it.each(['failed', 'lost'])(
  'blocks installation after a %s stop and asks again on retry',
  async cause => {
    useLiveStore.getState().setSession('live', 'match.mp4')
    if (cause === 'lost') stop.mockRejectedValueOnce(new Error('IPC lost'))
    else
      stop.mockResolvedValueOnce({
        status: 'error',
        error: { type: 'Io', message: 'stop failed' },
      })
    const install = await startUpdate()
    await screen.findByText(/Could not confirm that recording stopped/)
    expect(install).not.toHaveBeenCalled()
    expect(useLiveStore.getState()).toMatchObject({
      status: 'running',
      recordingPath: 'match.mp4',
    })
    stop.mockResolvedValueOnce({ status: 'ok', data: '' })
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await download()
    await screen.findByRole('button', { name: 'Restart Now' })
    expect(stop).toHaveBeenCalledTimes(2)
    expect(install).toHaveBeenCalledOnce()
    expect(useLiveStore.getState().recordingPath).toBeNull()
  }
)
