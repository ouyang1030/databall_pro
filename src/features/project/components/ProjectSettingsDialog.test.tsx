import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectSettingsDialog } from './ProjectSettingsDialog'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { commands } from '@/lib/bindings'
import { useProjectStore } from '@/shared/stores/projectStore'

// Mock bindings
vi.mock('@/lib/bindings', () => ({
  commands: {
    updateProjectMetadata: vi.fn(),
  },
}))

// Mock Store
vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: vi.fn(selector =>
    selector({ currentProject: null, setCurrentProject: vi.fn() })
  ),
}))

describe('ProjectSettingsDialog', () => {
  const mockSetOpen = vi.fn()
  const mockSetCurrentProject = vi.fn()

  const mockProject = {
    id: 'p1',
    name: 'Test Project',
    videoPath: '/path/to/video.mp4',
    projectDir: '/path/to/project',
    schemePath: null,
    syncOffsetMs: 0,
    createdAt: '2023-01-01',
    updatedAt: '2023-01-01',
    lastVideoTime: 0,
    lastZoom: 20,
    author: null,
    description: null,
    keywords: null,
    trackingEpoch: 0,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    ;(useProjectStore as any).mockImplementation((selector: any) =>
      selector({
        currentProject: mockProject,
        setCurrentProject: mockSetCurrentProject,
      })
    )
  })

  it('renders correctly with empty metadata', () => {
    render(<ProjectSettingsDialog open={true} onOpenChange={mockSetOpen} />)

    expect(screen.getByLabelText(/Name/i)).toHaveValue('Test Project')
    expect(screen.getByLabelText(/Author/i)).toHaveValue('')
    expect(screen.getByLabelText(/Description/i)).toHaveValue('')
  })

  it('populates existing metadata', () => {
    ;(useProjectStore as any).mockImplementation((selector: any) =>
      selector({
        currentProject: {
          ...mockProject,
          author: 'Jane Doe',
          description: 'Analysis of finals',
          keywords: 'final, gold',
        },
        setCurrentProject: mockSetCurrentProject,
      })
    )

    render(<ProjectSettingsDialog open={true} onOpenChange={mockSetOpen} />)

    expect(screen.getByLabelText(/Author/i)).toHaveValue('Jane Doe')
    expect(screen.getByLabelText(/Description/i)).toHaveValue(
      'Analysis of finals'
    )
    expect(screen.getByLabelText(/Keywords/i)).toHaveValue('final, gold')
  })

  it('updates metadata on save', async () => {
    const user = userEvent.setup()

    // Mock successful response
    ;(commands.updateProjectMetadata as any).mockResolvedValue({
      status: 'ok',
      data: { ...mockProject, author: 'New Author' },
    })

    render(<ProjectSettingsDialog open={true} onOpenChange={mockSetOpen} />)

    const authorInput = screen.getByLabelText(/Author/i)
    await user.clear(authorInput)
    await user.type(authorInput, 'New Author')

    const saveButton = screen.getByRole('button', { name: /Save Changes/i })
    await user.click(saveButton)

    await waitFor(() => {
      expect(commands.updateProjectMetadata).toHaveBeenCalledWith(
        mockProject.projectDir,
        'New Author', // value
        null, // description (empty string -> null in implementation logic? or empty string? let's check comp)
        null // keywords
      )
    })
  })
})
