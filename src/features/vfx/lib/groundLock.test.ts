import { describe, expect, it } from 'vitest'

import type { CalibrationTrackSample, FieldCalibration } from '@/lib/bindings'
import { calibrationFromCornerSeries } from '@/features/telestration/lib/calibrationMath'
import type { GeometryContext } from '../drawers/types'
import type {
  ArrowEffect,
  LinkedRingsEffect,
  MovePlayerEffect,
  TerrainLineEffect,
  TextEffect,
  Vec2Norm,
  ZoneEffect,
} from '../types'
import { placeOnFrame } from './drawnGeometry'
import { parseEffect } from './effectSchema'
import {
  canLockToGround,
  isLockedToGround,
  locksToGroundByDefault,
  onThePitch,
  pictureMap,
  takeToFrame,
} from './groundLock'
import { normToFieldM, type Homography } from './projection'

const source = { width: 1920, height: 1080 }

/**
 * A camera in the main stand, above the halfway line, turned `pan` degrees to
 * the right and 14 down.
 */
function camera(pan: number, focal = 1800) {
  const position = [52.5, 100, 18] as const
  const yaw = (pan * Math.PI) / 180
  const tilt = (14 * Math.PI) / 180
  const ahead = [
    Math.sin(yaw) * Math.cos(tilt),
    -Math.cos(yaw) * Math.cos(tilt),
    -Math.sin(tilt),
  ]
  const right = [Math.cos(yaw), Math.sin(yaw), 0]
  const down = [
    Math.sin(yaw) * -Math.sin(tilt),
    Math.cos(yaw) * Math.sin(tilt),
    -Math.cos(tilt),
  ]
  const along = (axis: number[], m: readonly number[]) =>
    axis.reduce((sum, a, i) => sum + a * ((m[i] ?? 0) - (position[i] ?? 0)), 0)
  /** Source pixels of a spot on the pitch, or above it. */
  return (x: number, y: number, z = 0): [number, number] => {
    const depth = along(ahead, [x, y, z])
    return [
      960 + (focal * along(right, [x, y, z])) / depth,
      540 + (focal * along(down, [x, y, z])) / depth,
    ]
  }
}

/** The calibration of a camera, solved from the pitch corners like a real one. */
function calibrate(project: ReturnType<typeof camera>): FieldCalibration {
  const sample: CalibrationTrackSample = {
    timeMs: 0,
    pointsPixel: [
      project(0, 0),
      project(105, 0),
      project(105, 68),
      project(0, 68),
    ],
  }
  const calibration = calibrationFromCornerSeries([sample], 0)
  if (!calibration) throw new Error('no calibration')
  return calibration
}

const norm = ([x, y]: readonly [number, number]): Vec2Norm => [
  x / source.width,
  y / source.height,
]

const drawnBy = camera(-8)
const shownBy = camera(12, 2400)

const context = (over: Partial<GeometryContext> = {}): GeometryContext => ({
  calibration: calibrate(shownBy),
  source,
  video: null,
  detections: [],
  pictureMapFrom: () =>
    pictureMap(calibrate(drawnBy), calibrate(shownBy), source),
  ...over,
})

const arrow = (over: Partial<ArrowEffect> = {}): ArrowEffect => ({
  id: 'a',
  kind: 'arrow',
  start: norm(drawnBy(40, 30)),
  end: norm(drawnBy(55, 20)),
  color: '#fff',
  width: 3,
  groundMs: 1000,
  ...over,
})

const expectAt = (
  point: Vec2Norm | undefined,
  pixel: readonly [number, number]
) => {
  expect((point?.[0] ?? Number.NaN) * source.width).toBeCloseTo(pixel[0], 3)
  expect((point?.[1] ?? Number.NaN) * source.height).toBeCloseTo(pixel[1], 3)
}

describe('pictureMap', () => {
  it('finds a spot of the pitch again after the camera turned and zoomed', () => {
    const map = pictureMap(calibrate(drawnBy), calibrate(shownBy), source)
    expectAt(map(norm(drawnBy(40, 30))) ?? undefined, shownBy(40, 30))
    expectAt(map(norm(drawnBy(70, 5))) ?? undefined, shownBy(70, 5))
  })

  it('also carries what is above the pitch', () => {
    // The crossbar of the far goal, 2.44 m up.
    const map = pictureMap(calibrate(drawnBy), calibrate(shownBy), source)
    expectAt(map(norm(drawnBy(50, 0, 2.44))) ?? undefined, shownBy(50, 0, 2.44))
  })

  it('has no place for what the camera has turned away from', () => {
    const left = camera(-60)
    const right = camera(60)
    const map = pictureMap(calibrate(left), calibrate(right), source)
    // The left goal line is behind the camera now. Without the check it came
    // out mirrored, somewhere on the right.
    expect(map(norm(left(0, 34)))).toBeNull()
  })

  it('does not depend on the sign a homography happens to have', () => {
    const flipped = (calibration: FieldCalibration): FieldCalibration => ({
      ...calibration,
      homography: calibration.homography.map(
        v => -v
      ) as FieldCalibration['homography'],
    })
    const from = calibrate(drawnBy)
    const to = calibrate(shownBy)
    const point = norm(drawnBy(40, 30))
    for (const map of [
      pictureMap(flipped(from), to, source),
      pictureMap(from, flipped(to), source),
    ]) {
      expectAt(map(point) ?? undefined, shownBy(40, 30))
    }
  })
})

describe('onThePitch', () => {
  it('keeps every point of a locked drawing on its spot', () => {
    const bent = arrow({ mid: norm(drawnBy(48, 22)) })
    const placed = onThePitch(bent, context()) as ArrowEffect
    expectAt(placed.start, shownBy(40, 30))
    expectAt(placed.end, shownBy(55, 20))
    expectAt(placed.mid, shownBy(48, 22))
  })

  it('leaves a drawing alone that is fixed on screen or not calibrated', () => {
    const free = arrow({ groundMs: undefined })
    expect(onThePitch(free, context())).toBe(free)
    const locked = arrow()
    expect(onThePitch(locked, context({ pictureMapFrom: () => null }))).toBe(
      locked
    )
    expect(onThePitch(locked, context({ pictureMapFrom: undefined }))).toBe(
      locked
    )
  })

  it('hides a drawing once the camera has turned away from a point of it', () => {
    const left = camera(-60)
    const placed = onThePitch(
      arrow({ start: norm(left(0, 34)), end: norm(left(20, 34)) }),
      context({
        pictureMapFrom: () =>
          pictureMap(calibrate(left), calibrate(camera(60)), source),
      })
    )
    expect(placed).toBeNull()
  })

  it('ignores where a point was before it followed a player', () => {
    const left = camera(-60)
    const turnedAway = context({
      pictureMapFrom: () =>
        pictureMap(calibrate(left), calibrate(camera(60)), source),
    })
    const ring = { center: norm(left(0, 34)) }
    const chain: LinkedRingsEffect = {
      id: 'c',
      kind: 'linkedRings',
      nodes: [
        { ...ring, trackId: 1 },
        { ...ring, trackId: 2 },
      ],
      color: '#fff',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
      groundMs: 0,
    }
    expect(onThePitch(chain, turnedAway)).not.toBeNull()
    expect(onThePitch({ ...chain, nodes: [ring, ring] }, turnedAway)).toBeNull()
  })

  it('still projects a zone and a line saved in pitch metres', () => {
    const zone: ZoneEffect = {
      id: 'z',
      kind: 'zone',
      points: [
        [0.1, 0.1],
        [0.2, 0.1],
        [0.2, 0.2],
      ],
      pointsField: [
        [40, 30],
        [55, 30],
        [55, 20],
      ],
      color: '#fff',
      stroke: '#fff',
      strokeWidth: 2,
    }
    const placed = onThePitch(zone, context()) as ZoneEffect
    expectAt(placed.points[0], shownBy(40, 30))
    expectAt(placed.points[2], shownBy(55, 20))
    expect(onThePitch(zone, context({ calibration: null }))).toBe(zone)

    const line: TerrainLineEffect = {
      id: 'l',
      kind: 'terrainLine',
      a: [0, 0],
      b: [1, 1],
      aField: [60, 0],
      bField: [60, 68],
      color: '#fff',
      width: 2,
    }
    expectAt(
      (onThePitch(line, context()) as TerrainLineEffect).a,
      shownBy(60, 0)
    )
  })

  it('resizes the cut-out of a moved player with the zoom', () => {
    const moved: MovePlayerEffect = {
      id: 'm',
      kind: 'movePlayer',
      source: norm(drawnBy(50, 34)),
      target: norm(drawnBy(52.5, 34)),
      cutoutDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      cutoutSize: [0.02, 0.08],
      cutoutAnchor: [0.5, 1],
      arrowColor: '#fff',
      arrowWidth: 3,
      groundMs: 0,
    }
    const zoomed = onThePitch(
      moved,
      context({
        pictureMapFrom: () =>
          pictureMap(
            calibrate(camera(0, 1800)),
            calibrate(camera(0, 3600)),
            source
          ),
      })
    ) as MovePlayerEffect
    expect(zoomed.cutoutSize[0]).toBeCloseTo(0.04, 3)
    expect(zoomed.cutoutSize[1]).toBeCloseTo(0.16, 3)
  })
})

describe('placeOnFrame', () => {
  it('puts a drawing at the feet of the player it follows, locked or not', () => {
    const placed = placeOnFrame(
      arrow({ trackId: 7 }),
      context({ trackAnchorAt: () => ({ feet: [0.5, 0.6], opacity: 0.4 }) })
    )
    expect((placed?.effect as ArrowEffect).start).toEqual([0.5, 0.6])
    expect(placed?.opacity).toBe(0.4)
  })
})

describe('takeToFrame', () => {
  it('stores the positions as they are on the frame on screen', () => {
    const here = takeToFrame(arrow(), context(), 5000) as ArrowEffect
    expect(here.groundMs).toBe(5000)
    expectAt(here.start, shownBy(40, 30))
    // Shown again on that frame, nothing moves.
    const back = placeOnFrame(here, context({ pictureMapFrom: () => p => p }))
    expect(back?.effect).toEqual(here)
  })

  it('replaces the pitch metres of an older zone', () => {
    const zone = {
      id: 'z',
      kind: 'zone',
      points: [
        [0.1, 0.1],
        [0.2, 0.1],
        [0.2, 0.2],
      ],
      pointsField: [
        [40, 30],
        [55, 30],
        [55, 20],
      ],
      color: '#fff',
      stroke: '#fff',
      strokeWidth: 2,
    } satisfies ZoneEffect
    const here = takeToFrame(zone, context(), 5000) as ZoneEffect
    expect(here).toMatchObject({ groundMs: 5000, pointsField: undefined })
    expectAt(here.points[0], shownBy(40, 30))
  })

  it('does not touch a drawing that is already on this frame or not locked', () => {
    const drawnHere = arrow({ groundMs: 5000 })
    expect(takeToFrame(drawnHere, context(), 5000)).toBe(drawnHere)
    const free = arrow({ groundMs: undefined })
    expect(takeToFrame(free, context(), 5000)).toBe(free)
    const following = arrow({ trackId: 3 })
    expect(takeToFrame(following, context(), 5000)).toBe(following)
  })

  it('never stores a drawing the next load would refuse', () => {
    // Drawn with the whole left half in view, changed after zooming in on it.
    const wide = camera(-30, 900)
    const close = camera(-38, 9000)
    const here = takeToFrame(
      arrow({ start: norm(wide(2, 60)), end: norm(wide(45, 10)) }),
      context({
        pictureMapFrom: () =>
          pictureMap(calibrate(wide), calibrate(close), source),
      }),
      5000
    ) as ArrowEffect
    expect(Math.abs(here.end[0])).toBeGreaterThan(2)
    expect(parseEffect(here)).not.toBeNull()
  })
})

describe('what can be locked', () => {
  const text: TextEffect = {
    id: 't',
    kind: 'text',
    pos: [0.5, 0.5],
    text: 'x',
    color: '#fff',
    fontSize: 24,
  }

  it('locks marks on the pitch from the start and text on demand', () => {
    expect(locksToGroundByDefault(arrow())).toBe(true)
    expect(locksToGroundByDefault(text)).toBe(false)
    expect(canLockToGround(text)).toBe(true)
    expect(
      canLockToGround({
        id: 'c',
        kind: 'timer',
        pos: [0.5, 0.5],
        color: '#fff',
        fontSize: 24,
        segments: [],
      })
    ).toBe(false)
  })

  it('leaves an arrow with keyframes to them', () => {
    const animated = arrow({
      keyframes: [{ tMs: 0, start: [0, 0], end: [1, 1] }],
    })
    expect(canLockToGround(animated)).toBe(false)
  })

  it('counts the older pitch metres as locked', () => {
    expect(isLockedToGround(arrow())).toBe(true)
    expect(isLockedToGround(text)).toBe(false)
    expect(
      isLockedToGround({
        id: 'l',
        kind: 'terrainLine',
        a: [0, 0],
        b: [1, 1],
        aField: [0, 0],
        bField: [0, 68],
        color: '#fff',
        width: 2,
      })
    ).toBe(true)
  })
})

it('agrees with the metres the other drawers measure', () => {
  const placed = onThePitch(arrow(), context()) as ArrowEffect
  const homography = calibrate(shownBy).homography as Homography
  const metres = normToFieldM(placed.start, homography, source)
  expect(metres?.[0]).toBeCloseTo(40, 4)
  expect(metres?.[1]).toBeCloseTo(30, 4)
})
