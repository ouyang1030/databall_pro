import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type CompleteHandler = (event: { payload: Record<string, unknown> }) => void

const mocks = vi.hoisted(() => ({
  complete: null as CompleteHandler | null,
  load: vi.fn(),
  warning: vi.fn(),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (_: string, handler: CompleteHandler) => {
    mocks.complete = handler
    return () => undefined
  }),
}))
vi.mock('sonner', () => ({ toast: { warning: mocks.warning } }))
vi.mock('../lib/loadPlayerMatch', () => ({ loadPlayerMatch: mocks.load }))

import type { Project } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import type { PlayerMatch } from '../lib/playerMatch'
import { usePlayerMatch } from './usePlayerMatch'

const clip = {
  name: 'Pressing_60000_72000_1a2b3c4d.mp4',
  path: '/project/clips/Pressing_60000_72000_1a2b3c4d.mp4',
}
const options = {
  matchEpoch: 0,
  projectId: 'project',
  videoId: './clips/' + clip.name,
  clip: clip as { name: string; path: string } | null,
  durationMs: 12_000 as number | null,
  fps: 25,
  source: { width: 1920, height: 1080 },
}

const wholeMatch = {
  ...options,
  videoId: '/videos/match.mp4',
  clip: { name: 'match.mp4', path: '/videos/match.mp4' },
  durationMs: 5_400_000,
}

const match: PlayerMatch = {
  locate: () => null,
  playerAt: () => null,
  speedKmh: () => null,
}

function render(initialProps = options) {
  return renderHook(props => usePlayerMatch(props), { initialProps })
}

/** Runs `task` and lets everything it started finish. */
async function settle<T>(task: () => T | Promise<T>): Promise<T> {
  let result: T | undefined
  await act(async () => {
    result = await task()
  })
  return result as T
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.load.mockResolvedValue(match)
  useProjectStore.setState({
    currentProject: {
      id: 'project',
      videoPath: '/videos/match.mp4',
      syncOffsetMs: -5_000,
      driftRate: 1.001,
    } as Project,
  })
})

describe('usePlayerMatch', () => {
  it('places the clip in the match by its name and the sync', async () => {
    const { result } = render()
    const prepared = await settle(() => result.current.preparePlayerMatchAt(3))

    expect(prepared).toBe(match)
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith({
      projectId: 'project',
      videoId: options.videoId,
      source: { width: 1920, height: 1080 },
      startSec: 60 * 1.001 - 5,
      rate: 1.001,
      startMs: 0,
      endMs: 62_000,
    })
    expect(result.current.getPlayerMatchAt(11)).toBe(match)
    expect(mocks.load).toHaveBeenCalledTimes(1)
  })

  it('takes the project video from its beginning', async () => {
    const { result } = render(wholeMatch)
    await settle(() => result.current.preparePlayerMatchAt(130))

    expect(mocks.load).toHaveBeenCalledWith(
      expect.objectContaining({
        startSec: -5,
        startMs: 118_000,
        endMs: 182_000,
      })
    )
  })

  it('has no match data for a clip that does not say when it was', async () => {
    const { result } = render({
      ...options,
      videoId: './clips/goal.mp4',
      clip: { name: 'goal.mp4', path: '/project/clips/goal.mp4' },
    })

    expect(await settle(() => result.current.preparePlayerMatchAt(0))).toBe(
      'no-data'
    )
    expect(mocks.load).not.toHaveBeenCalled()
  })

  it('waits for the clip to open', async () => {
    const { result, rerender } = render({ ...options, durationMs: null })
    expect(
      await settle(() => result.current.preparePlayerMatchAt(0))
    ).toBeNull()
    expect(mocks.load).not.toHaveBeenCalled()

    rerender(options)
    expect(await settle(() => result.current.preparePlayerMatchAt(0))).toBe(
      match
    )
  })

  it('tries a failed stretch again only when asked to', async () => {
    mocks.load.mockResolvedValue('no-match')
    const { result } = render()
    await settle(() => result.current.preparePlayerMatchAt(0))
    await settle(() => result.current.preparePlayerMatchAt(0))
    for (let frame = 0; frame < 10; frame++) {
      expect(result.current.getPlayerMatchAt(frame / 25)).toBeNull()
    }
    expect(mocks.load).toHaveBeenCalledTimes(1)
    // A saved plate that stays hidden says so, once.
    expect(mocks.warning).toHaveBeenCalledTimes(1)

    mocks.load.mockResolvedValue(match)
    expect(
      await settle(() => result.current.preparePlayerMatchAt(0, true))
    ).toBe(match)
    await settle(() => result.current.preparePlayerMatchAt(0, true))
    expect(mocks.load).toHaveBeenCalledTimes(2)
  })

  it('keeps quiet while a clip is not tracked yet', async () => {
    mocks.load.mockResolvedValue('no-boxes')
    const { result } = render()
    await settle(() => result.current.preparePlayerMatchAt(0))

    expect(result.current.getPlayerMatchAt(0)).toBeNull()
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('counts a read that fails as missing data', async () => {
    mocks.load.mockRejectedValue(new Error('locked'))
    const { result } = render()

    expect(await settle(() => result.current.preparePlayerMatchAt(0))).toBe(
      'no-data'
    )
  })

  it('drops an old read, then refreshes both misses and successes at the same clock', async () => {
    let finish!: (value: PlayerMatch) => void
    mocks.load
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = resolve
          })
      )
      .mockResolvedValueOnce('no-match')
    const { result, rerender } = render()
    const stale = result.current.preparePlayerMatchAt(0)
    rerender({ ...options, matchEpoch: 1 })
    finish(match)
    expect(await settle(() => stale)).toBeNull()
    expect(await settle(() => result.current.preparePlayerMatchAt(0))).toBe(
      'no-match'
    )
    rerender({ ...options, matchEpoch: 2 })
    expect(await settle(() => result.current.preparePlayerMatchAt(0))).toBe(
      match
    )
    rerender({ ...options, matchEpoch: 3 })
    expect(await settle(() => result.current.preparePlayerMatchAt(0))).toBe(
      match
    )
    expect(mocks.load).toHaveBeenCalledTimes(4)
  })

  it('keeps what was read for a clip that was left meanwhile', async () => {
    let finish!: (value: PlayerMatch) => void
    mocks.load.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve
        })
    )
    const { result, rerender } = render()
    expect(result.current.getPlayerMatchAt(0)).toBeNull()
    // Nothing asks for the match of the other clip, which has no plates.
    rerender({
      ...options,
      videoId: './clips/Goal_100000_112000_aaaaaaaa.mp4',
      clip: {
        name: 'Goal_100000_112000_aaaaaaaa.mp4',
        path: '/project/clips/Goal_100000_112000_aaaaaaaa.mp4',
      },
    })
    await settle(() => finish(match))

    rerender(options)
    expect(result.current.getPlayerMatchAt(0)).toBe(match)
    expect(mocks.load).toHaveBeenCalledTimes(1)
  })

  it('reads again after a new calibration or new boxes', async () => {
    const { result } = render()
    await settle(() => result.current.preparePlayerMatchAt(0))

    act(() => useCalibrationStore.getState().bumpCalibrationEpoch())
    await settle(() => result.current.preparePlayerMatchAt(0))
    expect(mocks.load).toHaveBeenCalledTimes(2)

    const completed = (videoId: string) =>
      act(() =>
        mocks.complete?.({
          payload: { jobId: 'job', projectId: 'project', videoId },
        })
      )
    completed('another.mp4')
    await settle(() => result.current.preparePlayerMatchAt(0))
    expect(mocks.load).toHaveBeenCalledTimes(2)

    completed(options.videoId)
    await settle(() => result.current.preparePlayerMatchAt(0))
    expect(mocks.load).toHaveBeenCalledTimes(3)
  })

  it('asks for the open clip even through an old callback', async () => {
    const { result, rerender } = render()
    const { preparePlayerMatchAt } = result.current
    const other = 'Counter_90000_99000_5e6f7a8b.mp4'
    rerender({
      ...options,
      videoId: './clips/' + other,
      clip: { name: other, path: `/project/clips/${other}` },
      durationMs: 9_000,
    })
    await settle(() => preparePlayerMatchAt(0))

    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        videoId: './clips/' + other,
        startSec: 90 * 1.001 - 5,
      })
    )
  })

  it('keeps the stretch on screen while an export works through the clip', async () => {
    const { result } = render(wholeMatch)
    await settle(() => result.current.preparePlayerMatchAt(0))
    for (let minute = 1; minute < 6; minute++) {
      await settle(() => result.current.preparePlayerMatchAt(minute * 60))
      expect(result.current.getPlayerMatchAt(0)).toBe(match)
    }
    expect(mocks.load).toHaveBeenCalledTimes(6)
  })
})
