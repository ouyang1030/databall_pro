import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VfxVideoProvider } from '@/features/vfx/context/VfxVideoContext'
import type {
  CalibrationKeyframe,
  FieldCalibration,
  Project,
  ReviewReport,
} from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { RightPanel } from './RightPanel'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

interface TauriInternals {
  invoke: ReturnType<typeof vi.fn>
}
const tauri = () =>
  (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
    .__TAURI_INTERNALS__

/** What the backend currently holds for the clip. */
let stored: CalibrationKeyframe[] = []
let review: ReviewReport = { spans: [], total: 0 }
const keyframe = (timeMs: number): CalibrationKeyframe => ({
  id: `kf-${timeMs}`,
  timeMs,
  confidence: null,
})
const calibration = { id: 'cal-1' } as unknown as FieldCalibration

/** What a manual save does to the store (inline editor or dialog). */
const saveManualKeyframe = (timeMs: number) =>
  act(() => {
    stored = [...stored, keyframe(timeMs)]
    const store = useCalibrationStore.getState()
    store.setResolved(calibration, 'manual', 'manual', 1)
    store.bumpCalibrationEpoch()
  })

beforeEach(() => {
  stored = []
  review = { spans: [], total: 0 }
  tauri().invoke.mockImplementation(
    async (cmd: string, args?: { timeMs?: number }) => {
      if (cmd === 'list_calibration_keyframes') return stored
      if (cmd === 'list_calibration_review_spans') return review
      if (cmd === 'delete_calibration_keyframe') {
        stored = stored.filter(k => k.timeMs !== args?.timeMs)
      }
      return null
    }
  )
  useProjectStore.setState({
    currentProject: { id: 'project-1', projectDir: '/p' } as Project,
  })
  useCalibrationStore.getState().beginClip('clip.mp4')
})

afterEach(() => {
  tauri().invoke.mockResolvedValue(null)
  useProjectStore.setState({ currentProject: null })
  useCalibrationStore.getState().beginClip(null)
})

describe('RightPanel camera keyframe list', () => {
  it('shows every manual save immediately, not only the first', async () => {
    render(<RightPanel />)

    saveManualKeyframe(1000)
    expect(await screen.findByText(/Camera keyframes/)).toHaveTextContent('(1)')

    // The status is already `manual`; the list must still refresh.
    saveManualKeyframe(2500)
    await waitFor(() => {
      expect(screen.getByText(/Camera keyframes/)).toHaveTextContent('(2)')
    })
    expect(screen.getByText('0:02.50')).toBeInTheDocument()
  })

  it('refreshes after a keyframe is deleted', async () => {
    stored = [keyframe(1000), keyframe(2500)]
    render(<RightPanel />)
    expect(await screen.findByText(/Camera keyframes/)).toHaveTextContent('(2)')

    fireEvent.click(screen.getAllByTitle('Delete keyframe')[0]!)

    await waitFor(() => {
      expect(screen.getByText(/Camera keyframes/)).toHaveTextContent('(1)')
    })
    expect(useCalibrationStore.getState().calibrationEpoch).toBe(1)
  })

  it('says so when a keyframe cannot be deleted', async () => {
    stored = [keyframe(1000)]
    tauri().invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_calibration_keyframes') return stored
      if (cmd === 'list_calibration_review_spans') return review
      if (cmd === 'delete_calibration_keyframe') {
        throw { type: 'Database', message: 'database is locked' }
      }
      return null
    })
    render(<RightPanel />)
    expect(await screen.findByText(/Camera keyframes/)).toHaveTextContent('(1)')

    fireEvent.click(screen.getByTitle('Delete keyframe'))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Could not delete the keyframe',
        { description: 'database is locked' }
      )
    })
    expect(screen.getByText(/Camera keyframes/)).toHaveTextContent('(1)')
  })

  it('interleaves review spans with keyframes, seek-only', async () => {
    stored = [keyframe(1000), keyframe(9000)]
    review = {
      spans: [
        {
          startMs: 4000,
          endMs: 5200,
          seekMs: 4600,
          kind: 'gap',
          worstScore: 0,
        },
        {
          startMs: 12000,
          endMs: 12720,
          seekMs: 12360,
          kind: 'weak',
          worstScore: 0.41,
        },
      ],
      total: 5,
    }
    const video = { currentTime: 0 } as HTMLVideoElement
    render(
      <VfxVideoProvider value={video}>
        <RightPanel />
      </VfxVideoProvider>
    )

    const header = await screen.findByText(/Camera keyframes/)
    expect(header).toHaveTextContent('(2)')
    expect(header).toHaveTextContent('5 to review')

    // Time order: keyframe 0:01, gap 0:04–0:05, keyframe 0:09, weak 0:12.
    const rows = screen.getAllByTitle('Jump to this frame')
    expect(rows.map(r => r.textContent)).toEqual([
      expect.stringContaining('0:01.00'),
      expect.stringContaining('0:04.00–0:05.20'),
      expect.stringContaining('0:09.00'),
      expect.stringContaining('0:12.00–0:12.72'),
    ])
    expect(rows[1]).toHaveTextContent('No calibration')
    expect(rows[3]).toHaveTextContent('Low confidence')
    expect(rows[3]).toHaveTextContent('41%')
    // Only the two keyframes can be deleted.
    expect(screen.getAllByTitle('Delete keyframe')).toHaveLength(2)
    expect(screen.getByText('+3 more to review')).toBeInTheDocument()

    fireEvent.click(rows[1]!)
    expect(video.currentTime).toBeCloseTo(4.6)
  })

  it('refetches review spans when stored calibration changes', async () => {
    review = {
      spans: [
        {
          startMs: 4000,
          endMs: 5200,
          seekMs: 4600,
          kind: 'frozen',
          worstScore: 0,
        },
      ],
      total: 1,
    }
    render(<RightPanel />)
    expect(await screen.findByText(/Pose held/)).toBeInTheDocument()

    // A correction covered it: the backend no longer reports the span.
    review = { spans: [], total: 0 }
    saveManualKeyframe(4600)
    await waitFor(() => {
      expect(screen.queryByText(/Pose held/)).not.toBeInTheDocument()
    })
  })
})
