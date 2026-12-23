import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { mockProject } from '@/test/mocks'
import { openHelpUrl } from '@/lib/help-urls'
import { closeCurrentProject, pickAndOpenProject } from '@/lib/project-actions'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { WindowsMenu } from './WindowsMenu'

vi.mock('@/lib/help-urls', async original => ({
  ...(await original<object>()),
  openHelpUrl: vi.fn(),
}))
vi.mock('@/lib/project-actions', () => ({
  closeCurrentProject: vi.fn(),
  pickAndOpenProject: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useUIStore.setState(useUIStore.getInitialState())
  useProjectStore.setState(useProjectStore.getInitialState())
})

async function choose(name: string) {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Menu' }))
  await user.click(screen.getByRole('menuitem', { name }))
}

it('offers what the native menu bar offers', async () => {
  render(<WindowsMenu />)
  await userEvent.click(screen.getByRole('button', { name: 'Menu' }))
  expect(
    screen.getAllByRole('menuitem').map(entry => entry.textContent)
  ).toEqual([
    'New Project',
    'Open Project...',
    'Close Project',
    'Preferences...',
    'Official Website',
    'Documentation',
    'Report Issue',
    'Check for Updates...',
    'About DataballPro',
  ])
})

it('opens About, and looks for updates only when asked to', async () => {
  render(<WindowsMenu />)

  await choose('About DataballPro')
  expect(useUIStore.getState()).toMatchObject({
    aboutOpen: true,
    pendingUpdateCheck: false,
  })

  await choose('Check for Updates...')
  expect(useUIStore.getState()).toMatchObject({
    aboutOpen: true,
    pendingUpdateCheck: true,
  })
})

it('opens projects, the preferences and the documentation', async () => {
  render(<WindowsMenu />)

  await choose('New Project')
  expect(useProjectStore.getState().newProjectDialogOpen).toBe(true)

  await choose('Open Project...')
  expect(pickAndOpenProject).toHaveBeenCalledOnce()

  await choose('Preferences...')
  expect(useUIStore.getState().preferencesOpen).toBe(true)

  await choose('Documentation')
  expect(openHelpUrl).toHaveBeenCalledWith(
    'https://ouyang1030.github.io/DataballPro/'
  )
})

it.each([
  { currentProject: mockProject, calls: 1 },
  { currentProject: null, calls: 0 },
])('closes a project only while one is open', async state => {
  useProjectStore.setState({ currentProject: state.currentProject })
  render(<WindowsMenu />)
  await choose('Close Project')
  expect(closeCurrentProject).toHaveBeenCalledTimes(state.calls)
})
