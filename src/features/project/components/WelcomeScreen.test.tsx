import { render, screen, fireEvent } from '@/test/test-utils'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { WelcomeScreen } from './WelcomeScreen'
import { useProjectStore } from '@/shared/stores/projectStore'

// Mock useOpenProject hook
vi.mock('../hooks/useOpenProject', () => ({
  useOpenProject: () => ({
    openProject: vi.fn(),
    selectAndOpenProject: vi.fn(),
    isOpening: false,
  }),
}))

describe('WelcomeScreen', () => {
  beforeEach(() => {
    useProjectStore.setState({
      currentProject: null,
      recentProjects: [],
      newProjectDialogOpen: false,
    })
  })

  it('renders app title and description', () => {
    render(<WelcomeScreen />)

    expect(screen.getByText('DataballPro')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Integrating Video Analysis and Tracking Data for Sport Science'
      )
    ).toBeInTheDocument()
  })

  it('renders New Project button', () => {
    render(<WelcomeScreen />)

    const newProjectBtn = screen.getByRole('button', { name: /new project/i })
    expect(newProjectBtn).toBeInTheDocument()
  })

  it('renders Open Project button', () => {
    render(<WelcomeScreen />)

    const openProjectBtn = screen.getByRole('button', { name: /open project/i })
    expect(openProjectBtn).toBeInTheDocument()
  })

  it('opens new project dialog when New Project clicked', () => {
    render(<WelcomeScreen />)

    const newProjectBtn = screen.getByRole('button', { name: /new project/i })
    fireEvent.click(newProjectBtn)

    expect(useProjectStore.getState().newProjectDialogOpen).toBe(true)
  })

  it('renders Recent Projects section', () => {
    render(<WelcomeScreen />)

    expect(screen.getByText('Recent Projects')).toBeInTheDocument()
  })

  it('shows empty state when no recent projects', () => {
    render(<WelcomeScreen />)

    expect(screen.getByText('No recent projects')).toBeInTheDocument()
  })

  it('displays recent projects when available', () => {
    useProjectStore.setState({
      recentProjects: [
        { path: '/Users/test/projects/match-analysis', lastOpened: Date.now() },
      ],
    })

    render(<WelcomeScreen />)

    expect(screen.getByText('match-analysis')).toBeInTheDocument()
  })
})
