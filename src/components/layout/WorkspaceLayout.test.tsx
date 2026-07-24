import { render, screen } from '@/test/test-utils'
import { describe, it, expect } from 'vitest'
import { WorkspaceLayout } from './WorkspaceLayout'

describe('WorkspaceLayout', () => {
  it('renders three zones', () => {
    render(<WorkspaceLayout />)

    // Top zone - Video and Pitch panels
    expect(screen.getByText(/video panel/i)).toBeInTheDocument()
    expect(screen.getByText(/import tracking data/i)).toBeInTheDocument()

    // Middle zone - Timeline (shows "(no video)" when no video loaded)
    expect(screen.getByText(/timeline/i)).toBeInTheDocument()

    // Bottom zone - Details returns null when no project
    // Note: DetailsPanel returns null when no currentProject
  })

  it('renders video panel placeholder', () => {
    render(<WorkspaceLayout />)
    expect(
      screen.getByText(/open a project to load video/i)
    ).toBeInTheDocument()
  })

  it('renders pitch panel placeholder', () => {
    render(<WorkspaceLayout />)
    expect(screen.getByText(/import tracking data/i)).toBeInTheDocument()
  })

  it('renders timeline header', () => {
    render(<WorkspaceLayout />)
    // Timeline shows "(no video)" indicator when no video loaded
    expect(screen.getByText(/no video/i)).toBeInTheDocument()
  })
})
