import { render, screen, fireEvent, waitFor } from '@/test/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { RelinkVideoDialog } from './RelinkVideoDialog'

const { updateProjectVideoPath, openProject, checkVideoExists } = vi.hoisted(
  () => ({
    updateProjectVideoPath: vi.fn(),
    openProject: vi.fn(),
    checkVideoExists: vi.fn(),
  })
)
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { updateProjectVideoPath, openProject, checkVideoExists },
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => '/videos/found.mp4'),
}))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn(async () => true) }))
vi.mock('@/shared/stores/liveStore', () => ({
  stopLiveCaptureIfActive: vi.fn(async () => undefined),
}))

const relinked = {
  id: 'p1',
  name: 'Derby',
  projectDir: '/projects/derby',
  videoPath: '/videos/found.mp4',
} as Project

describe('RelinkVideoDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useProjectStore.setState({ currentProject: null })
    updateProjectVideoPath.mockResolvedValue({ status: 'ok', data: relinked })
    openProject.mockResolvedValue({ status: 'ok', data: relinked })
    checkVideoExists.mockResolvedValue(true)
  })

  it('opens the relinked project with its annotations, layout and tracking', async () => {
    const loadAnnotations = vi.fn(async () => undefined)
    const loadLayout = vi.fn(async () => undefined)
    const loadTrackingData = vi.fn(async () => true)
    useAnnotationStore.setState({ loadAnnotations })
    useCodeWindowStore.setState({ loadLayout })
    useTrackingStore.setState({ loadTrackingData })

    render(
      <RelinkVideoDialog
        open
        onOpenChange={vi.fn()}
        projectDir="/projects/derby"
        missingVideoPath="/old/match.mp4"
        projectName="Derby"
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /locate/i }))

    await waitFor(() =>
      expect(useProjectStore.getState().currentProject?.videoPath).toBe(
        '/videos/found.mp4'
      )
    )
    // A project that opens without these looks like it lost its work.
    await waitFor(() =>
      expect(loadAnnotations).toHaveBeenCalledWith('/projects/derby', 'p1')
    )
    expect(loadLayout).toHaveBeenCalledWith('/projects/derby')
    expect(loadTrackingData).toHaveBeenCalled()
  })
})
