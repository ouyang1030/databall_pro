import { describe, expect, it } from 'vitest'

import { calibrationFromCornerSeries } from '@/features/telestration/lib/calibrationMath'
import type { FieldCalibration, TrackingFrame } from '@/lib/bindings'
import {
  matchPlayers,
  type PlayerBox,
  type PlayerBoxes,
  type PlayerMatchInput,
} from './playerMatch'
import { fieldMToCanvas, localGroundScale } from './projection'

const source = { width: 1920, height: 1080 }
const DURATION_MS = 10_000
/** Where the match data really is when the clip starts; the sync says 100. */
const DATA_START_SEC = 100.8

/** The pitch from the main stand, moved by `shift` pixels. */
function camera(shift = 0): FieldCalibration {
  const corners: [number, number][] = [
    [560, 240],
    [1360, 240],
    [2100, 980],
    [-180, 980],
  ]
  const [a, b, c, d] = corners.map(([x, y]): [number, number] => [x + shift, y])
  if (!a || !b || !c || !d) throw new Error('four corners')
  const calibration = calibrationFromCornerSeries(
    [{ timeMs: 0, pointsPixel: [a, b, c, d] }],
    0
  )
  if (!calibration) throw new Error('degenerate camera')
  return calibration
}

type Path = (sec: number) => [x: number, y: number]

/** Eight a side, each somewhere else on the pitch and moving a little. */
function squad(seed: number): Path[] {
  let state = seed
  const random = () => {
    state = (state * 16_807) % 2_147_483_647
    return state / 2_147_483_647
  }
  return Array.from({ length: 16 }, () => {
    const x = 15 + random() * 75
    const y = 8 + random() * 52
    const phase = random() * 6
    return (sec: number): [number, number] => [
      x + 2 * Math.sin(0.6 * sec + phase),
      y + 1.5 * Math.cos(0.5 * sec + phase),
    ]
  })
}

/** Two players who run past each other in the middle of the clip. */
const crossing: [Path, Path] = [
  sec => [40 + 2.5 * sec, 30],
  sec => [60 - 2.5 * sec, 30.8],
]

const player = (index: number) => ({
  teamId: index % 2 === 0 ? 'home-id' : 'away-id',
  playerId: `player-${index}`,
})

/** The data looks at the pitch from the other end, as suppliers do. */
function matchData(paths: readonly Path[]): TrackingFrame[] {
  return Array.from({ length: 25 * 16 }, (_, frameId) => {
    const timestamp = DATA_START_SEC - 3 + frameId / 25
    return {
      frameId,
      timestamp,
      ball: null,
      players: paths.map((path, index) => {
        const [x, y] = path(timestamp - DATA_START_SEC)
        return {
          ...player(index),
          side: index % 2 === 0 ? ('home' as const) : ('away' as const),
          x: 52.5 - x,
          y: y - 34,
        }
      }),
    } as TrackingFrame
  })
}

function boxAt([x, y]: [number, number], trackId: number): PlayerBox {
  const { inverseHomography } = camera()
  const feet = fieldMToCanvas([x, y], inverseHomography, source, {
    width: 1,
    height: 1,
  })
  if (!feet) throw new Error('behind the camera')
  const scale = localGroundScale([x, y], inverseHomography, source, source)
  return { feet, height: (1.8 * scale) / source.height, trackId }
}

function boxes(
  paths: readonly Path[],
  change: (
    box: PlayerBox,
    index: number,
    sec: number
  ) => PlayerBox | null = b => b
): PlayerBoxes[] {
  return Array.from({ length: DURATION_MS / 80 + 1 }, (_, sample) => {
    const sec = (sample * 80) / 1000
    return {
      timeMs: sec * 1000,
      boxes: paths.flatMap((path, index) => {
        const box = change(boxAt(path(sec), index), index, sec)
        return box ? [box] : []
      }),
    }
  })
}

function match(paths: readonly Path[], input: Partial<PlayerMatchInput> = {}) {
  return matchPlayers({
    samples: boxes(paths),
    calibrationAt: () => camera(),
    source,
    frames: matchData(paths),
    startSec: 100,
    rate: 1,
    ...input,
  })
}

/** Pixels from where a match puts a player to where that player stands. */
function away(
  found: ReturnType<typeof matchPlayers>,
  path: Path | undefined,
  index: number,
  timeMs: number
): number {
  const spot = found?.locate(player(index), timeMs)
  if (!spot || !path) return Infinity
  const { feet } = boxAt(path(timeMs / 1000), 0)
  return Math.hypot(
    (spot.feet[0] - feet[0]) * source.width,
    (spot.feet[1] - feet[1]) * source.height
  )
}

describe('matchPlayers', () => {
  const paths = squad(11)

  it('finds the direction and the offset of the data', () => {
    const found = match(paths)

    for (const timeMs of [0, 3_130, 10_000]) {
      for (const [index, path] of paths.entries()) {
        expect(away(found, path, index, timeMs)).toBeLessThan(2)
        const { feet } = boxAt(path(timeMs / 1000), 0)
        expect(found?.playerAt(feet, timeMs)).toEqual({
          ...player(index),
          side: index % 2 === 0 ? 'home' : 'away',
        })
      }
    }
  })

  it('stays with a player when two tracks change over', () => {
    const all = [...crossing, ...paths]
    // The two merge for a moment and come out with each other's number.
    const found = match(all, {
      samples: boxes(all, (box, index, sec) => {
        if (index > 1) return box
        if (Math.abs(sec - 4) < 0.4) return null
        return sec > 4 ? { ...box, trackId: 1 - index } : box
      }),
    })

    for (const timeMs of [2_000, 4_000, 5_000, 8_000]) {
      expect(away(found, all[0], 0, timeMs)).toBeLessThan(4)
      expect(away(found, all[1], 1, timeMs)).toBeLessThan(4)
    }
  })

  it('carries a hidden player on with the data, as far off as the others', () => {
    // A calibration half a metre beside the picture.
    const shifted = camera(10)
    const found = match(paths, {
      calibrationAt: () => shifted,
      samples: boxes(paths, (box, index, sec) =>
        index === 3 && Math.abs(sec - 5) < 1 ? null : box
      ),
    })

    for (const timeMs of [4_500, 5_000, 5_500]) {
      expect(away(found, paths[3], 3, timeMs)).toBeLessThan(2)
    }
  })

  it('keeps to the boxes while the calibration is off for a moment', () => {
    const found = match(paths, {
      calibrationAt: timeMs =>
        timeMs > 3_000 && timeMs < 3_500 ? camera(90) : camera(),
    })

    for (const [index, path] of paths.entries()) {
      expect(away(found, path, index, 3_240)).toBeLessThan(2)
    }
  })

  it('does not take the box of someone close by for a hidden player', () => {
    // The referee stands a metre off just while the player is not seen.
    const referee: Path = sec => {
      const [x, y] = paths[5]?.(sec) ?? [0, 0]
      return [x + 1, y]
    }
    const found = match(paths, {
      samples: boxes([...paths, referee], (box, index, sec) => {
        const hidden = Math.abs(sec - 5) < 0.2
        if (index === 5) return hidden ? null : box
        if (index === 16) return hidden ? box : null
        return box
      }),
    })

    expect(away(found, paths[5], 5, 5_000)).toBeLessThan(2)
  })

  it('names nobody for the referee or for empty grass', () => {
    const referee: Path = sec => [52, 12 + sec]
    const found = match(paths, { samples: boxes([...paths, referee]) })

    expect(found).not.toBeNull()
    expect(found?.playerAt(boxAt(referee(4), 0).feet, 4_000)).toBeNull()
    expect(found?.playerAt([0.02, 0.1], 4_000)).toBeNull()
  })

  it('takes speeds from the data', () => {
    const all = [...crossing, ...paths]
    const found = match(all)

    expect(found?.speedKmh(player(0), 5_000)).toBeCloseTo(9, 1)
    expect(found?.speedKmh({ teamId: 'home-id', playerId: '?' }, 0)).toBeNull()
  })

  it('declines data that does not fit the clip', () => {
    expect(match(paths, { frames: matchData(squad(5)) })).toBeNull()
    expect(match(paths, { startSec: 90 })).toBeNull()
    expect(match(paths, { frames: [] })).toBeNull()
  })

  it('declines players who stand near the boxes but not at them', () => {
    const beside = paths.map((path, index): Path => {
      const [dx, dy] = index % 2 === 0 ? [2, 0] : [0, -2]
      return sec => {
        const [x, y] = path(sec)
        return [x + dx, y + dy]
      }
    })

    expect(match(paths, { frames: matchData(beside) })).toBeNull()
  })

  it('declines when the data fits in two directions', () => {
    const mirrored = paths.slice(0, 8).flatMap((path): Path[] => [
      path,
      sec => {
        const [x, y] = path(sec)
        return [105 - x, y]
      },
    ])

    expect(match(mirrored)).toBeNull()
  })

  it('declines a clip without a calibration or without boxes', () => {
    expect(match(paths, { calibrationAt: () => null })).toBeNull()
    expect(match(paths, { samples: [] })).toBeNull()
  })
})
