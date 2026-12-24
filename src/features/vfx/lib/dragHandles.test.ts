import { describe, expect, it } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import type {
  Arc3dEffect,
  ArrowEffect,
  TerrainLineEffect,
  Vec2Norm,
  VfxEffect,
  VisionConeEffect,
} from '../types'
import { dragHandleAt, dragHandleTo } from './dragHandles'

const dims = { width: 1000, height: 500, dpr: 1 }
const uncalibrated = {
  calibration: null,
  source: null,
  video: null,
  detections: [],
  currentMs: 1000,
}
// A flat picture of the pitch, 10 px per metre.
const flat = {
  ...uncalibrated,
  calibration: {
    homography: [0.1, 0, 0, 0, 0.1, 0, 0, 0, 1],
    inverseHomography: [10, 0, 0, 0, 10, 0, 0, 0, 1],
  } as unknown as FieldCalibration,
  source: dims,
}

const at = (effect: VfxEffect, point: Vec2Norm) =>
  dragHandleAt(effect, point, dims, uncalibrated)

const arrow: ArrowEffect = {
  id: 'a',
  kind: 'arrow',
  start: [0.2, 0.4],
  end: [0.6, 0.4],
  color: '#fff',
  width: 3,
}

const line: TerrainLineEffect = {
  id: 'l',
  kind: 'terrainLine',
  a: [0.1, 0.2],
  b: [0.1, 0.9],
  color: '#fff',
  width: 2,
}

const cone: VisionConeEffect = {
  id: 'v',
  kind: 'visionCone',
  apex: [0.2, 0.2],
  left: [0.4, 0.7],
  right: [0.8, 0.7],
  color: '#fff',
}

const lob: Arc3dEffect = {
  id: 'b',
  kind: 'arc3d',
  start: [0.2, 0.8],
  end: [0.6, 0.8],
  color: '#fff',
  arcHeightM: 10,
  shaftWidthM: 0.5,
}

describe('dragHandleAt', () => {
  it('finds the ends and the middle of an arrow', () => {
    expect(at(arrow, [0.205, 0.41])).toBe('start')
    expect(at(arrow, [0.6, 0.39])).toBe('end')
    expect(at(arrow, [0.4, 0.4])).toBe('mid')
    expect(at({ ...arrow, mid: [0.4, 0.7] }, [0.4, 0.7])).toBe('mid')
    expect(at(arrow, [0.3, 0.4])).toBeNull()
  })

  it('has no bend to offer on a dribble', () => {
    expect(at({ ...arrow, wavy: true }, [0.4, 0.4])).toBeNull()
  })

  it('takes the nearer of two that overlap', () => {
    // 20 px long: both ends and the middle are within reach of one another.
    const short = { ...arrow, end: [0.22, 0.4] as Vec2Norm }
    expect(at(short, [0.201, 0.4])).toBe('start')
    expect(at(short, [0.21, 0.4])).toBe('mid')
    expect(at(short, [0.219, 0.4])).toBe('end')
  })

  it('finds both ends of a terrain line and the corners of a cone', () => {
    expect(at(line, [0.1, 0.21])).toBe('start')
    expect(at(line, [0.1, 0.89])).toBe('end')
    expect(at(line, [0.1, 0.5])).toBeNull()

    expect(at(cone, [0.204, 0.2])).toBe('apex')
    expect(at(cone, [0.4, 0.708])).toBe('left')
    expect(at(cone, [0.795, 0.7])).toBe('right')
    expect(at(cone, [0.5, 0.5])).toBeNull()
  })

  it('offers the height of a lob only where its arc can be projected', () => {
    // 10 m up, the peak is 100 px above the ground.
    const peak: Vec2Norm = [0.4, 0.6]
    expect(at(lob, peak)).toBeNull()
    expect(dragHandleAt(lob, peak, dims, flat)).toBe('height')
  })
})

describe('dragHandleTo', () => {
  const to = (
    effect: VfxEffect,
    handle: Parameters<typeof dragHandleTo>[1],
    point: Vec2Norm
  ) => dragHandleTo(effect, handle, point, dims, flat)

  it('moves the point under the dot', () => {
    expect(to(arrow, 'end', [0.7, 0.5])).toEqual({ end: [0.7, 0.5] })
    expect(to(lob, 'start', [0.1, 0.8])).toEqual({ start: [0.1, 0.8] })
    expect(to(line, 'start', [0.2, 0.2])).toEqual({ a: [0.2, 0.2] })
    expect(to(line, 'end', [0.2, 0.2])).toEqual({ b: [0.2, 0.2] })
    expect(to(cone, 'left', [0.3, 0.6])).toEqual({ left: [0.3, 0.6] })
  })

  it('leaves a drawing alone that has no such dot', () => {
    expect(to(line, 'mid', [0.2, 0.2])).toBeNull()
    expect(to(cone, 'end', [0.2, 0.2])).toBeNull()
  })

  it('raises a lob to the pointer', () => {
    // 200 px above the ground at 10 px per metre.
    expect(to(lob, 'height', [0.4, 0.4])).toEqual({ arcHeightM: 20 })
    expect(dragHandleTo(lob, 'height', [0.4, 0.4], dims, uncalibrated)).toBe(
      null
    )
  })

  it('bends an arrow, and straightens it near its middle', () => {
    expect(to(arrow, 'mid', [0.4, 0.7])).toEqual({ mid: [0.4, 0.7] })
    expect(to({ ...arrow, mid: [0.4, 0.7] }, 'mid', [0.405, 0.4])).toEqual({
      mid: undefined,
    })
    expect(to({ ...arrow, style: 'curved' }, 'mid', [0.4, 0.7])).toEqual({
      mid: [0.4, 0.7],
      style: undefined,
    })
  })

  it('changes a keyframed arrow at the playhead only', () => {
    const animated: ArrowEffect = {
      ...arrow,
      keyframes: [
        { tMs: 0, start: [0, 0], end: [0.2, 0] },
        { tMs: 2000, start: [0.2, 0.2], end: [0.4, 0.2] },
      ],
    }
    expect(to(animated, 'end', [0.9, 0.9])).toEqual({
      keyframes: [
        { tMs: 0, start: [0, 0], end: [0.2, 0] },
        { tMs: 1000, start: [0.1, 0.1], end: [0.9, 0.9] },
        { tMs: 2000, start: [0.2, 0.2], end: [0.4, 0.2] },
      ],
    })
    // At 1 s its middle is at (0.2, 0.1), and the stored one at (0.4, 0.4).
    const bent = to(animated, 'mid', [0.2, 0.3]) as Partial<ArrowEffect>
    expect(bent.mid?.[0]).toBeCloseTo(0.4)
    expect(bent.mid?.[1]).toBeCloseTo(0.6)
  })
})
