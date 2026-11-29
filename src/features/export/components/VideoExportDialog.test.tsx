import { render, screen, fireEvent, waitFor } from '@testing-library/react'

import { VideoExportDialog } from './VideoExportDialog'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { toast } from 'sonner'
import { mockProject, mockAnnotation } from '@/test/mocks'

// Mock stores
const mockAnnotations = [
  {
    ...mockAnnotation,
    id: '1',
    category: 'Category A',
    subcategory: 'Sub 1',
    startFrame: 100,
    endFrame: 200,
    label: 'Annot 1',
  },
  {
    ...mockAnnotation,
    id: '2',
    category: 'Category A',
    subcategory: 'Sub 2',
    startFrame: 300,
    endFrame: 400,
    label: 'Annot 2',
  },
  {
    ...mockAnnotation,
    id: '3',
    category: 'Category B',
    subcategory: '',
    startFrame: 500,
    endFrame: 600,
    label: 'Annot 3',
  },
]

const pointEvent = {
  ...mockAnnotation,
  id: '4',
  category: 'Category B',
  subcategory: '',
  startFrame: 700,
  endFrame: null,
  label: 'Point',
}

const annotationState = vi.hoisted(() => ({
  annotations: [] as unknown[],
}))

const mockGenerateClip = vi.fn()

vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: vi.fn(selector =>
    selector({
      currentProject: {
        ...mockProject,
        videoPath: '/tmp/video.mp4',
        projectDir: '/tmp/project',
      },
    })
  ),
}))

vi.mock('@/shared/stores/annotationStore', () => ({
  useAnnotationStore: vi.fn(selector =>
    selector({
      annotations: annotationState.annotations,
      generateClipForAnnotation: mockGenerateClip,
    })
  ),
}))

vi.mock('@/shared/stores/playbackStore', () => ({
  usePlaybackStore: vi.fn(selector =>
    selector({
      fps: 25,
    })
  ),
}))

// Mock tauri commands
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    mergeVideoSegments: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    updateAnnotationClipPath: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
  },
}))

// Radix Select does not open in JSDOM, so its items render as plain buttons.
vi.mock('@/components/ui/select', async () => {
  const { createContext, use } = await import('react')
  const ValueChange = createContext<(value: string) => void>(() => undefined)
  return {
    Select: ({ onValueChange, children }: any) => (
      <ValueChange value={onValueChange}>{children}</ValueChange>
    ),
    SelectTrigger: ({ children }: any) => <div>{children}</div>,
    SelectValue: () => null,
    SelectContent: ({ children }: any) => <div>{children}</div>,
    SelectItem: function SelectItem({ value, children }: any) {
      const onValueChange = use(ValueChange)
      return <button onClick={() => onValueChange(value)}>{children}</button>
    },
  }
})

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: vi.fn().mockResolvedValue('/tmp/export.mp4'),
}))

describe('VideoExportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    annotationState.annotations = mockAnnotations
    mockGenerateClip.mockResolvedValue('/tmp/clip.mp4')
  })

  it('renders correctly when open', () => {
    render(<VideoExportDialog open={true} onOpenChange={vi.fn()} />)
    expect(screen.getByText('Video Export')).toBeInTheDocument()
    expect(screen.getByText('All Categories')).toBeInTheDocument()
    expect(screen.getByText('Selected Clips')).toBeInTheDocument()
    expect(screen.getByText('3 segments')).toBeInTheDocument()
  })

  it('filters annotations by category', () => {
    render(<VideoExportDialog open={true} onOpenChange={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: /^Category B/ }))

    expect(screen.getByText('1 segments')).toBeInTheDocument()
  })

  it('calls generate and merge on export', async () => {
    const onOpenChange = vi.fn()
    render(<VideoExportDialog open={true} onOpenChange={onOpenChange} />)

    const exportBtn = screen.getByText('Merge & Export')
    fireEvent.click(exportBtn)

    // Should wait for generation
    await waitFor(() => {
      // 3 annotations in 'all' view
      expect(mockGenerateClip).toHaveBeenCalledTimes(3)
    })

    // Should call save dialog (mocked) and then merge
    const { commands } = await import('@/lib/tauri-bindings')
    expect(commands.mergeVideoSegments).toHaveBeenCalledWith(
      expect.arrayContaining(['/tmp/clip.mp4']),
      '/tmp/export.mp4'
    )
  })

  it('leaves point events out and says so', async () => {
    annotationState.annotations = [...mockAnnotations, pointEvent]
    render(<VideoExportDialog open={true} onOpenChange={vi.fn()} />)

    expect(screen.getByText('3 segments')).toBeInTheDocument()
    expect(
      screen.getByText(/1 point events have no time range/)
    ).toBeInTheDocument()

    fireEvent.click(screen.getByText('Merge & Export'))
    await waitFor(() => {
      expect(mockGenerateClip).toHaveBeenCalledTimes(3)
    })
    expect(mockGenerateClip).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      '4',
      expect.anything(),
      expect.anything(),
      expect.anything()
    )
  })

  it('warns when some clips fail instead of reporting a full success', async () => {
    mockGenerateClip
      .mockResolvedValueOnce('/tmp/clip-1.mp4')
      .mockRejectedValueOnce(new Error('ffmpeg failed'))
      .mockResolvedValueOnce('/tmp/clip-3.mp4')
    render(<VideoExportDialog open={true} onOpenChange={vi.fn()} />)

    fireEvent.click(screen.getByText('Merge & Export'))

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith(
        expect.stringContaining('1 of 3 clips')
      )
    })
    const { commands } = await import('@/lib/tauri-bindings')
    await waitFor(() => {
      expect(commands.mergeVideoSegments).toHaveBeenCalledWith(
        ['/tmp/clip-1.mp4', '/tmp/clip-3.mp4'],
        '/tmp/export.mp4'
      )
    })
  })

  it('stops after the clip in flight when Stop is pressed', async () => {
    let finishFirst: (path: string) => void = () => undefined
    mockGenerateClip.mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          finishFirst = resolve
        })
    )
    const onOpenChange = vi.fn()
    render(<VideoExportDialog open={true} onOpenChange={onOpenChange} />)

    fireEvent.click(screen.getByText('Merge & Export'))
    fireEvent.click(await screen.findByText('Stop'))
    finishFirst('/tmp/clip-1.mp4')

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith('Video export cancelled')
    })
    expect(mockGenerateClip).toHaveBeenCalledTimes(1)
    const { commands } = await import('@/lib/tauri-bindings')
    expect(commands.mergeVideoSegments).not.toHaveBeenCalled()
  })
})
