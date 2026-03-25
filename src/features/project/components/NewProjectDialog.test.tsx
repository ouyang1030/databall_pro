import { render, screen } from '@/test/test-utils'
import { describe, it, expect, beforeEach } from 'vitest'
import { NewProjectDialog } from './NewProjectDialog'
import { useProjectStore } from '@/shared/stores/projectStore'

describe('NewProjectDialog', () => {
  beforeEach(() => {
    // Reset store state before each test
    useProjectStore.setState({
      currentProject: null,
      recentProjects: [],
      newProjectDialogOpen: false,
    })
  })

  it('does not render when closed', () => {
    render(<NewProjectDialog />)
    expect(screen.queryByText('New Project')).not.toBeInTheDocument()
  })

  it('renders dialog when opened via store', () => {
    useProjectStore.setState({ newProjectDialogOpen: true })
    render(<NewProjectDialog />)
    expect(screen.getByText('New Project')).toBeInTheDocument()
  })

  it('renders project name input when open', () => {
    useProjectStore.setState({ newProjectDialogOpen: true })
    render(<NewProjectDialog />)
    expect(screen.getByLabelText('Project Name')).toBeInTheDocument()
  })

  it('renders video file selector when open', () => {
    useProjectStore.setState({ newProjectDialogOpen: true })
    render(<NewProjectDialog />)
    expect(screen.getByLabelText('Video File')).toBeInTheDocument()
  })

  it('renders create button when open', () => {
    useProjectStore.setState({ newProjectDialogOpen: true })
    render(<NewProjectDialog />)
    expect(
      screen.getByRole('button', { name: /create project/i })
    ).toBeInTheDocument()
  })
})
