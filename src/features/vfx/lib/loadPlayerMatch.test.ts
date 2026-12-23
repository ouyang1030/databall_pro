import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  series: vi.fn(),
  boxes: vi.fn(),
  tracking: vi.fn(),
  matchPlayers: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    calibrationTrackSeries: mocks.series,
    loadAiDetectionFrameWindow: mocks.boxes,
    loadTrackingWindow: mocks.tracking,
  },
}))
vi.mock('./playerMatch', () => ({ matchPlayers: mocks.matchPlayers }))

import { loadPlayerMatch } from './loadPlayerMatch'

const request = {
  projectId: 'project',
  videoId: 'clip.mp4',
  source: { width: 1000, height: 500 },
  startMs: 58_000,
  endMs: 122_000,
  // The clip begins ten minutes into data that runs 0.1 % fast.
  startSec: 600,
  rate: 1.001,
}

const detection = (cls: string, trackId: number | null) => ({
  cls,
  trackId,
  conf: 0.9,
  bbox: [100, 200, 40, 100],
})

const ok = (data: unknown) => ({ status: 'ok', data })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.series.mockResolvedValue(ok([]))
  mocks.boxes.mockResolvedValue(
    ok([{ tsMs: 60_000, detections: [detection('player', 7)] }])
  )
  mocks.tracking.mockResolvedValue(ok({ frames: [{ timestamp: 660 }] }))
  mocks.matchPlayers.mockReturnValue({ locate: vi.fn() })
})

describe('loadPlayerMatch', () => {
  it('reads the match data of the stretch and a little around it', async () => {
    await loadPlayerMatch(request)

    expect(mocks.boxes).toHaveBeenCalledWith(
      'project',
      'clip.mp4',
      58_000,
      122_000
    )
    const [projectId, from, to] = mocks.tracking.mock.calls[0] ?? []
    expect(projectId).toBe('project')
    expect(from).toBeCloseTo(600 + 58.058 - 2.5)
    expect(to).toBeCloseTo(600 + 122.122 + 2.5)
  })

  it('hands on the players as shares of the frame, without ball and referee', async () => {
    mocks.boxes.mockResolvedValue(
      ok([
        {
          tsMs: 60_000,
          detections: [
            detection('player', 7),
            detection('goalkeeper', null),
            detection('referee', 8),
            detection('ball', null),
          ],
        },
      ])
    )
    await loadPlayerMatch(request)

    const input = mocks.matchPlayers.mock.calls[0]?.[0]
    expect(input.samples).toEqual([
      {
        timeMs: 60_000,
        boxes: [
          { feet: [0.12, 0.6], height: 0.2, trackId: 7 },
          { feet: [0.12, 0.6], height: 0.2, trackId: null },
        ],
      },
    ])
    expect(input).toMatchObject({ startSec: 600, rate: 1.001 })
  })

  it('tells what is missing', async () => {
    mocks.matchPlayers.mockReturnValue(null)
    expect(await loadPlayerMatch(request)).toBe('no-match')

    mocks.boxes.mockResolvedValue(ok([]))
    expect(await loadPlayerMatch(request)).toBe('no-boxes')

    mocks.tracking.mockResolvedValue(ok({ frames: [] }))
    expect(await loadPlayerMatch(request)).toBe('no-data')
  })

  it('fails when a read fails', async () => {
    mocks.tracking.mockResolvedValue({
      status: 'error',
      error: { code: 'DB', message: 'locked' },
    })
    await expect(loadPlayerMatch(request)).rejects.toThrow('locked')
  })
})
