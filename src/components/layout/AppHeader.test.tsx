import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockProject } from '@/test/mocks'
import { useProjectStore } from '@/shared/stores/projectStore'
import { AppHeader } from './AppHeader'

const platform = vi.hoisted(() => ({ current: 'macos' }))
vi.mock('@/hooks/use-platform', () => ({
  usePlatform: () => platform.current,
}))
vi.mock('@/components/titlebar/WindowsWindowControls', () => ({
  WindowsWindowControls: () => null,
}))

beforeEach(() => useProjectStore.setState({ currentProject: mockProject }))
afterEach(() => {
  cleanup()
  useProjectStore.setState(useProjectStore.getInitialState())
})

const items = () => screen.getAllByRole('menuitem').map(of => of.textContent)

it.each(['macos', 'windows'])(
  'keeps the analysis apart from the settings on %s',
  async name => {
    platform.current = name
    const user = userEvent.setup()
    render(<AppHeader />)
    await user.click(screen.getByRole('button', { name: 'Analysis' }))
    expect(items()).toEqual([
      'Descriptive Statistics',
      'Event Explorer',
      'Physical Metrics',
      'Player Heatmap',
    ])
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Settings & Tools' }))
    expect(items()).toEqual([
      'Project Settings',
      // Its icon is the letter.
      'κReliability Analysis',
    ])
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Analysis' }))
    await user.click(screen.getByRole('menuitem', { name: 'Player Heatmap' }))
    expect(
      screen.getByRole('dialog', { name: 'Player Heatmap' })
    ).toBeInTheDocument()
  }
)
