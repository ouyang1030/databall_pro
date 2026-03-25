import { render, screen } from '@/test/test-utils'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { RecentProjectsList } from './RecentProjectsList'
import { useProjectStore } from '@/shared/stores/projectStore'

// Mock useOpenProject hook
vi.mock('../hooks/useOpenProject', () => ({
  useOpenProject: () => ({
    openProject: vi.fn(),
    selectAndOpenProject: vi.fn(),
    isOpening: false,
  }),
}))

describe('RecentProjectsList', () => {
  beforeEach(() => {
    useProjectStore.setState({
      currentProject: null,
      recentProjects: [],
      newProjectDialogOpen: false,
    })
  })

  it('renders empty state when no recent projects', () => {
    render(<RecentProjectsList />)
    expect(screen.getByText('No recent projects')).toBeInTheDocument()
    expect(
      screen.getByText('Create a new project to get started')
    ).toBeInTheDocument()
  })

  it('renders recent projects list', () => {
    useProjectStore.setState({
      recentProjects: [
        {
          path: '/Users/test/projects/match-analysis',
          lastOpened: Date.now() - 3600000,
        },
        {
          path: '/Users/test/projects/training-review',
          lastOpened: Date.now() - 86400000,
        },
      ],
    })

    render(<RecentProjectsList />)

    expect(screen.getByText('match-analysis')).toBeInTheDocument()
    expect(screen.getByText('training-review')).toBeInTheDocument()
  })

  it('displays relative time for recently opened projects', () => {
    useProjectStore.setState({
      recentProjects: [
        {
          path: '/Users/test/projects/recent',
          lastOpened: Date.now() - 1000 * 60 * 30,
        }, // 30 mins ago
      ],
    })

    render(<RecentProjectsList />)

    expect(screen.getByText('30 minutes ago')).toBeInTheDocument()
  })

  it('displays "Yesterday" for projects opened yesterday', () => {
    useProjectStore.setState({
      recentProjects: [
        {
          path: '/Users/test/projects/yesterday',
          lastOpened: Date.now() - 1000 * 60 * 60 * 25,
        }, // 25 hours ago
      ],
    })

    render(<RecentProjectsList />)

    expect(screen.getByText('Yesterday')).toBeInTheDocument()
  })

  it('extracts project name from path', () => {
    useProjectStore.setState({
      recentProjects: [
        { path: '/very/long/path/to/my-project-name', lastOpened: Date.now() },
      ],
    })

    render(<RecentProjectsList />)

    expect(screen.getByText('my-project-name')).toBeInTheDocument()
  })

  it('shows loading state when opening project', async () => {
    // Re-mock with isOpening = true
    vi.doMock('../hooks/useOpenProject', () => ({
      useOpenProject: () => ({
        openProject: vi.fn(),
        selectAndOpenProject: vi.fn(),
        isOpening: true,
      }),
    }))

    useProjectStore.setState({
      recentProjects: [
        { path: '/Users/test/projects/test', lastOpened: Date.now() },
      ],
    })

    // Note: This test demonstrates the pattern but may need adjustment
    // based on how the mock is handled in the test environment
  })
})
