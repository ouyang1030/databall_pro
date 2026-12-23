import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { afterEach, expect, it, vi } from 'vitest'
import { stopLiveCaptureIfActive } from '@/shared/stores/liveStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { AboutDialog } from './AboutDialog'

const platform = vi.hoisted(() => ({ current: 'macos' }))
vi.mock('@/hooks/use-platform', () => ({
  getPlatform: () => platform.current,
}))
vi.mock('@/shared/stores/liveStore', () => ({
  stopLiveCaptureIfActive: vi.fn(),
}))

afterEach(() => {
  cleanup()
  useUIStore.setState(useUIStore.getInitialState())
})

// Installing an update ends the app on Windows, but not on the other systems.
it.each([
  { name: 'windows', steps: ['download', 'stop recording', 'install'] },
  { name: 'macos', steps: ['download', 'install'] },
])('installs an update on $name', async ({ name, steps }) => {
  platform.current = name
  const done: string[] = []
  const step = (text: string) => async () => void done.push(text)
  vi.mocked(stopLiveCaptureIfActive).mockImplementation(step('stop recording'))
  vi.mocked(check).mockResolvedValue({
    version: '99.0.0',
    download: step('download'),
    install: step('install'),
  } as unknown as Update)

  useUIStore.getState().openAboutAndCheckUpdates()
  render(<AboutDialog />)
  await userEvent.click(
    await screen.findByRole('button', { name: 'Download & Install' })
  )

  expect(
    await screen.findByRole('button', { name: 'Restart Now' })
  ).toBeInTheDocument()
  expect(done).toEqual(steps)
})
