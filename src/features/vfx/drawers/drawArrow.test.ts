import { describe, expect, it } from 'vitest'

import { arrowPathPointPx, legacyCurveMid, resolveArrowLook } from './drawArrow'
import {
  ARROW_WIDTH_PRESETS,
  nearestWidthKey,
  widthToShaftM,
} from '../lib/arrowStyle'

describe('resolveArrowLook', () => {
  const geom = { start: [0, 0] as const, end: [1, 0] as const }

  it('defaults to a single-headed solid straight arrow', () => {
    expect(resolveArrowLook({ ...geom })).toEqual({
      head: 'single',
      dashed: false,
      wavy: false,
      mid: null,
    })
  })

  it('split fields win over defaults', () => {
    const look = resolveArrowLook({
      ...geom,
      head: 'none',
      dashed: true,
      mid: [0.5, 0.3],
    })
    expect(look.head).toBe('none')
    expect(look.dashed).toBe(true)
    expect(look.wavy).toBe(false)
    expect(look.mid).toEqual([0.5, 0.3])
  })

  it('maps the legacy styles onto the split fields', () => {
    expect(resolveArrowLook({ ...geom, style: 'double' }).head).toBe('double')
    expect(resolveArrowLook({ ...geom, style: 'dashed' }).dashed).toBe(true)
    expect(resolveArrowLook({ ...geom, style: 'straight' })).toEqual({
      head: 'single',
      dashed: false,
      wavy: false,
      mid: null,
    })
  })

  it('a wavy (dribble) arrow suppresses the curve control point', () => {
    const look = resolveArrowLook({ ...geom, wavy: true, mid: [0.5, 0.3] })
    expect(look.wavy).toBe(true)
    expect(look.mid).toBeNull()
  })

  it('wavy suppresses even the legacy curved bow', () => {
    const look = resolveArrowLook({ ...geom, wavy: true, style: 'curved' })
    expect(look.wavy).toBe(true)
    expect(look.mid).toBeNull()
  })

  it("legacy 'curved' synthesizes the historical fixed bow", () => {
    const look = resolveArrowLook({ ...geom, style: 'curved' })
    expect(look.mid).toEqual(legacyCurveMid(geom.start, geom.end))
    expect(look.mid).not.toBeNull()
  })

  it('an explicit mid supersedes the legacy curved bow', () => {
    const look = resolveArrowLook({ ...geom, style: 'curved', mid: [0.2, 0.9] })
    expect(look.mid).toEqual([0.2, 0.9])
  })
})

describe('legacyCurveMid', () => {
  it('bows perpendicular to the chord at 18% of its length', () => {
    const mid = legacyCurveMid([0, 0], [1, 0])
    expect(mid[0]).toBeCloseTo(0.5)
    expect(mid[1]).toBeCloseTo(0.18)
  })

  it('degenerates to the start point for a zero-length chord', () => {
    expect(legacyCurveMid([0.3, 0.4], [0.3, 0.4])).toEqual([0.3, 0.4])
  })
})

describe('arrowPathPointPx', () => {
  const dims = { width: 200, height: 100, dpr: 1 }
  const base = {
    start: [0.1, 0.5] as const,
    end: [0.9, 0.5] as const,
    color: '#fff',
    width: 4,
  }

  it('places a straight label at the complete shaft midpoint', () => {
    expect(arrowPathPointPx(base, dims, 0.5)).toEqual([100, 50])
  })

  it('uses the curved visual path rather than the endpoint chord', () => {
    const point = arrowPathPointPx({ ...base, mid: [0.5, 0.2] }, dims, 0.5)
    expect(point?.[0]).toBeCloseTo(100)
    expect(point?.[1]).toBeLessThan(50)
  })
})

describe('arrow width presets', () => {
  it('nearestWidthKey snaps to the closest preset', () => {
    expect(nearestWidthKey(2)).toBe('thin')
    expect(nearestWidthKey(4)).toBe('medium')
    expect(nearestWidthKey(7)).toBe('thick')
    // A legacy non-preset width (old default 3) rounds to the nearer preset.
    expect(nearestWidthKey(3)).toBe('thin')
    expect(nearestWidthKey(6)).toBe('thick')
  })

  it('widthToShaftM grows with width and stays in a legible band', () => {
    const thin = ARROW_WIDTH_PRESETS[0].width
    const thick = ARROW_WIDTH_PRESETS[2].width
    expect(widthToShaftM(thin)).toBeLessThan(widthToShaftM(thick))
    expect(widthToShaftM(thin)).toBeGreaterThanOrEqual(0.3)
    expect(widthToShaftM(100)).toBeLessThanOrEqual(1.1)
  })
})
