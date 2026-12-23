import { describe, expect, it } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import {
  hitTestEffects,
  pointInPolygon,
  pointToSegmentDistance,
} from './hitTest'
import type { VfxEffect } from '../types'
import type { TextBbox } from '../drawers/drawText'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'

const dims: VideoOverlayDimensions = { width: 1000, height: 500, dpr: 1 }
const emptyTextBboxes = new Map<string, TextBbox>()

describe('pointToSegmentDistance', () => {
  it('zero when point is on the segment', () => {
    expect(pointToSegmentDistance([5, 5], [0, 0], [10, 10])).toBeCloseTo(0)
  })

  it('perpendicular distance off the middle of a horizontal segment', () => {
    expect(pointToSegmentDistance([5, 4], [0, 0], [10, 0])).toBeCloseTo(4)
  })

  it('uses endpoint distance when the perpendicular falls outside the segment', () => {
    expect(pointToSegmentDistance([-3, 4], [0, 0], [10, 0])).toBeCloseTo(5)
    expect(pointToSegmentDistance([13, 4], [0, 0], [10, 0])).toBeCloseTo(5)
  })

  it('degenerates to point→point distance when segment has zero length', () => {
    expect(pointToSegmentDistance([3, 4], [0, 0], [0, 0])).toBeCloseTo(5)
  })
})

describe('pointInPolygon', () => {
  const square = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ] as const

  it('inside ⇒ true', () => {
    expect(pointInPolygon([0.5, 0.5], square)).toBe(true)
  })

  it('outside ⇒ false', () => {
    expect(pointInPolygon([2, 0.5], square)).toBe(false)
    expect(pointInPolygon([-1, -1], square)).toBe(false)
  })

  it('works on a non-convex polygon (L-shape)', () => {
    const lShape = [
      [0, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 2],
      [0, 2],
    ] as const
    expect(pointInPolygon([0.5, 1.5], lShape)).toBe(true)
    expect(pointInPolygon([1.5, 1.5], lShape)).toBe(false)
  })

  it('empty polygon is never inside', () => {
    expect(pointInPolygon([0, 0], [])).toBe(false)
  })
})

// ─── hitTestEffects: one case per effect kind ──────────────────────────────

function arrow(id: string, start: [number, number], end: [number, number]) {
  return {
    id,
    kind: 'arrow' as const,
    start,
    end,
    color: '#fff',
    width: 3,
  }
}
function freeForm(id: string, points: readonly [number, number][]) {
  return {
    id,
    kind: 'freeForm' as const,
    points,
    color: '#fff',
    width: 3,
  }
}
function zone(id: string, points: readonly [number, number][]) {
  return {
    id,
    kind: 'zone' as const,
    points,
    color: '#fff',
    stroke: '#fff',
    strokeWidth: 2,
  }
}
function magnifier(
  id: string,
  center: [number, number],
  radius: number,
  zoom = 2
) {
  return {
    id,
    kind: 'magnifier' as const,
    center,
    radius,
    zoom,
    border: '#fff',
  }
}
function arrow3d(id: string, start: [number, number], end: [number, number]) {
  return {
    id,
    kind: 'arrow3d' as const,
    start,
    end,
    color: '#fff',
    shaftWidthM: 0.6,
  }
}
function text(id: string) {
  return {
    id,
    kind: 'text' as const,
    pos: [0.1, 0.1] as [number, number],
    text: 'hi',
    color: '#fff',
    fontSize: 16,
  }
}
function timer(id: string) {
  return {
    id,
    kind: 'timer' as const,
    pos: [0.1, 0.1] as [number, number],
    color: '#fff',
    fontSize: 28,
    segments: [],
  }
}

function manMark(id: string) {
  return {
    id,
    kind: 'manMark' as const,
    defenderTrackId: 2,
    attackerTrackId: 8,
    ringStyle: 'rise-shadow' as const,
  }
}

describe('hitTestEffects', () => {
  it('returns null when no effects', () => {
    expect(hitTestEffects([], [0.5, 0.5], dims, emptyTextBboxes)).toBeNull()
  })

  it('hits an arrow within the click tolerance', () => {
    const a = arrow('a', [0.1, 0.5], [0.9, 0.5])
    // Default tol = 8 / max(w,h) = 8/1000 = 0.008 norm.  A 2px vertical
    // offset = 2/500 = 0.004, comfortably inside.
    expect(
      hitTestEffects(
        [a as VfxEffect],
        [0.5, 0.5 + 2 / 500],
        dims,
        emptyTextBboxes
      )?.id
    ).toBe('a')
  })

  it('misses an arrow outside tolerance', () => {
    const a = arrow('a', [0.1, 0.5], [0.9, 0.5])
    // 20 CSS px below a horizontal segment, default tolerance = 8 px.
    expect(
      hitTestEffects(
        [a as VfxEffect],
        [0.5, 0.5 + 20 / 500],
        dims,
        emptyTextBboxes
      )
    ).toBeNull()
  })

  it('tolerance is isotropic across landscape aspect (regression)', () => {
    // 1000×500 viewport.  Old reduce-to-normalized math gave vertical
    // tolerance ≈ 4 px while horizontal was 8 px (asymmetric — this is
    // the bug the pixel-space refactor fixed).  A 7 CSS-pixel offset
    // along EITHER axis should hit a segment running along the OTHER
    // axis, given the default 8 px tolerance.
    const horizontal = arrow('h', [0.1, 0.5], [0.9, 0.5])
    const vertical = arrow('v', [0.5, 0.1], [0.5, 0.9])
    // 7 px above a horizontal segment.
    expect(
      hitTestEffects(
        [horizontal as VfxEffect],
        [0.5, 0.5 - 7 / 500],
        dims,
        emptyTextBboxes
      )?.id
    ).toBe('h')
    // 7 px right of a vertical segment.
    expect(
      hitTestEffects(
        [vertical as VfxEffect],
        [0.5 + 7 / 1000, 0.5],
        dims,
        emptyTextBboxes
      )?.id
    ).toBe('v')
  })

  it('returns the top-most (last-drawn) hit when stacked', () => {
    const a = arrow('older', [0.1, 0.5], [0.9, 0.5])
    const b = arrow('newer', [0.1, 0.5], [0.9, 0.5])
    expect(
      hitTestEffects([a, b] as VfxEffect[], [0.5, 0.5], dims, emptyTextBboxes)
        ?.id
    ).toBe('newer')
  })

  it('hits a zone polygon', () => {
    const z = zone('z', [
      [0.1, 0.1],
      [0.5, 0.1],
      [0.5, 0.5],
      [0.1, 0.5],
    ])
    expect(
      hitTestEffects([z as VfxEffect], [0.3, 0.3], dims, emptyTextBboxes)?.id
    ).toBe('z')
    expect(
      hitTestEffects([z as VfxEffect], [0.8, 0.8], dims, emptyTextBboxes)
    ).toBeNull()
  })

  it('hits any segment of a free-form stroke', () => {
    const stroke = freeForm('ff', [
      [0.1, 0.2],
      [0.4, 0.5],
      [0.8, 0.5],
    ])
    expect(
      hitTestEffects([stroke as VfxEffect], [0.6, 0.5], dims, emptyTextBboxes)
        ?.id
    ).toBe('ff')
    expect(
      hitTestEffects([stroke as VfxEffect], [0.6, 0.7], dims, emptyTextBboxes)
    ).toBeNull()
  })

  it('hits a magnifier inside its circle', () => {
    const m = magnifier('m', [0.5, 0.5], 0.1)
    expect(
      hitTestEffects([m as VfxEffect], [0.5, 0.5], dims, emptyTextBboxes)?.id
    ).toBe('m')
    // Clearly outside the circle (radius 0.1×min(w,h)=50px, click 200px away).
    expect(
      hitTestEffects([m as VfxEffect], [0.7, 0.5], dims, emptyTextBboxes)
    ).toBeNull()
  })

  it('hits an arrow3d via its baseline segment', () => {
    const a = arrow3d('a3d', [0.1, 0.5], [0.9, 0.5])
    expect(
      hitTestEffects([a as VfxEffect], [0.5, 0.5], dims, emptyTextBboxes)?.id
    ).toBe('a3d')
  })

  it('hits a dynamic man marking at its current tracked position after playback', () => {
    const effect = manMark('mark')
    const runtime = {
      detections: [],
      trackAnchorAt: (trackId: number) =>
        trackId === 2
          ? { feet: [0.2, 0.7] as const, opacity: 1 }
          : trackId === 8
            ? { feet: [0.8, 0.5] as const, opacity: 1 }
            : null,
    }

    expect(
      hitTestEffects([effect], [0.5, 0.6], dims, emptyTextBboxes, 12, runtime)
        ?.id
    ).toBe('mark')
    expect(
      hitTestEffects([effect], [0.2, 0.7], dims, emptyTextBboxes, 12, runtime)
        ?.id
    ).toBe('mark')
  })

  it('hits a static man marking from its saved paused-frame snapshot', () => {
    const effect = {
      ...manMark('static-mark'),
      tracking: false,
      defenderCenter: [0.25, 0.7] as const,
      attackerCenter: [0.75, 0.55] as const,
    }

    expect(
      hitTestEffects([effect], [0.5, 0.625], dims, emptyTextBboxes, 12)?.id
    ).toBe('static-mark')
  })

  it('does not hit a man marking whose current track is unavailable', () => {
    const effect = manMark('missing-mark')

    expect(
      hitTestEffects([effect], [0.5, 0.6], dims, emptyTextBboxes, 12, {
        detections: [],
        trackAnchorAt: trackId =>
          trackId === 2 ? { feet: [0.2, 0.7], opacity: 1 } : null,
      })
    ).toBeNull()
  })

  it('hits a text effect using the supplied bbox map', () => {
    const t = text('t')
    const bbox: TextBbox = { x: 90, y: 40, w: 80, h: 30 }
    const bboxes = new Map([[t.id, bbox]])
    // Click within rect (px-space: 100, 50 → norm 0.1, 0.1).
    expect(hitTestEffects([t as VfxEffect], [0.1, 0.1], dims, bboxes)?.id).toBe(
      't'
    )
    // Click outside the bbox.
    expect(
      hitTestEffects([t as VfxEffect], [0.5, 0.5], dims, bboxes)
    ).toBeNull()
  })

  it('text without a bbox in the map is silently skipped', () => {
    const t = text('t')
    expect(
      hitTestEffects([t as VfxEffect], [0.1, 0.1], dims, emptyTextBboxes)
    ).toBeNull()
  })

  it('hits a player plate where it was last drawn', () => {
    const plate = { id: 'plate', kind: 'playerPlate' } as VfxEffect
    const bboxes = new Map([[plate.id, { x: 90, y: 35, w: 130, h: 24 }]])

    expect(hitTestEffects([plate], [0.15, 0.1], dims, bboxes)?.id).toBe('plate')
    expect(hitTestEffects([plate], [0.5, 0.5], dims, bboxes)).toBeNull()
    expect(
      hitTestEffects([plate], [0.15, 0.1], dims, emptyTextBboxes)
    ).toBeNull()
  })

  it('hits a timer using its measured bbox', () => {
    const value = timer('timer')
    const bboxes = new Map([[value.id, { x: 90, y: 35, w: 130, h: 38 }]])
    expect(
      hitTestEffects([value as VfxEffect], [0.15, 0.1], dims, bboxes)?.id
    ).toBe('timer')
  })
})

describe('hitTestEffects — tests what is on screen', () => {
  const zone = {
    id: 'zone',
    kind: 'zone',
    points: [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.9, 0.9],
      [0.1, 0.9],
    ],
    color: '#fff',
    stroke: '#fff',
    strokeWidth: 2,
  } as unknown as VfxEffect
  const text = {
    id: 'text',
    kind: 'text',
    pos: [0.5, 0.5],
    text: 'Press',
    color: '#fff',
    fontSize: 24,
  } as unknown as VfxEffect

  it('picks the effect painted on top, not the one last in the list', () => {
    // Text is a floating annotation: painted after every ground effect, so
    // it sits over a Zone created after it — and must win the click.
    const bboxes = new Map<string, TextBbox>([
      ['text', { x: 480, y: 240, w: 40, h: 20 }],
    ])
    const hit = hitTestEffects([text, zone], [0.5, 0.5], dims, bboxes)
    expect(hit?.id).toBe('text')
  })

  it('finds a followed Halo at its player, not where it was placed', () => {
    const halo = {
      id: 'halo',
      kind: 'spotlight',
      center: [0.2, 0.8],
      variant: 'ring',
      color: '#ef4444',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
      trackId: 4,
    } as unknown as VfxEffect
    const runtime = {
      trackAnchorAt: (id: number) =>
        id === 4 ? { feet: [0.7, 0.4] as [number, number], opacity: 1 } : null,
    }
    expect(
      hitTestEffects([halo], [0.7, 0.4], dims, emptyTextBboxes, 12, runtime)?.id
    ).toBe('halo')
    expect(
      hitTestEffects([halo], [0.2, 0.8], dims, emptyTextBboxes, 12, runtime)
    ).toBeNull()
  })

  it('selects a Halo as wide as its ring, and by the legs above it', () => {
    const halo = {
      id: 'halo',
      kind: 'spotlight',
      center: [0.5, 0.5],
      variant: 'ring',
      color: '#ef4444',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
    } as unknown as VfxEffect
    // A camera low over the pitch: a metre is 40 px across, 10 px into it.
    const calibration = {
      homography: [1 / 40, 0, 0, 0, 1 / 10, 0, 0, 0, 1],
      inverseHomography: [40, 0, 0, 0, 10, 0, 0, 0, 1],
    } as unknown as FieldCalibration
    const at = (dx: number, dy: number) =>
      hitTestEffects(
        [halo],
        [0.5 + dx / dims.width, 0.5 + dy / dims.height],
        dims,
        emptyTextBboxes,
        8,
        { calibration, source: { width: 1000, height: 500 } }
      )?.id
    expect(at(60, 0)).toBe('halo')
    expect(at(0, -30)).toBe('halo')
    expect(at(80, 0)).toBeUndefined()
    expect(at(0, -60)).toBeUndefined()
  })

  it('does not select a followed effect whose player is not in view', () => {
    const halo = {
      id: 'halo',
      kind: 'spotlight',
      center: [0.2, 0.8],
      variant: 'ring',
      color: '#ef4444',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
      trackId: 4,
    } as unknown as VfxEffect
    expect(
      hitTestEffects([halo], [0.2, 0.8], dims, emptyTextBboxes, 12, {
        trackAnchorAt: () => null,
      })
    ).toBeNull()
  })

  it('tests a zone with bound vertices where its players are', () => {
    const bound = {
      ...zone,
      points: [
        [0.1, 0.1],
        [0.3, 0.1],
        [0.2, 0.3],
      ],
      pointTrackIds: [1, 2, 3],
    } as unknown as VfxEffect
    const feet: Record<number, [number, number]> = {
      1: [0.6, 0.6],
      2: [0.9, 0.6],
      3: [0.75, 0.9],
    }
    const runtime = {
      trackAnchorAt: (id: number) => ({ feet: feet[id]!, opacity: 1 }),
    }
    expect(
      hitTestEffects([bound], [0.75, 0.7], dims, emptyTextBboxes, 12, runtime)
        ?.id
    ).toBe('zone')
    expect(
      hitTestEffects([bound], [0.2, 0.15], dims, emptyTextBboxes, 12, runtime)
    ).toBeNull()
  })
})

describe('hitTestEffects — arrows along their drawn path', () => {
  const arrow = {
    id: 'a',
    kind: 'arrow',
    start: [0.1, 0.5],
    end: [0.9, 0.5],
    color: '#fff',
    width: 3,
  } as VfxEffect

  it('selects the middle of a strongly bent curve', () => {
    // Control point 0.3 above the chord: the curve's middle is 0.15 above
    // it, far from both the chord and the control point.
    const curved = { ...arrow, mid: [0.5, 0.2] } as VfxEffect
    expect(
      hitTestEffects([curved], [0.5, 0.35], dims, emptyTextBboxes, 12)?.id
    ).toBe('a')
    expect(
      hitTestEffects([curved], [0.5, 0.5], dims, emptyTextBboxes, 12)
    ).toBeNull()
  })

  it('selects a keyframed arrow where it is at the playhead', () => {
    const animated = {
      ...arrow,
      keyframes: [
        { tMs: 0, start: [0.1, 0.2], end: [0.3, 0.2] },
        { tMs: 1000, start: [0.6, 0.8], end: [0.9, 0.8] },
      ],
    } as VfxEffect
    const late = { currentMs: 1000 }
    expect(
      hitTestEffects([animated], [0.75, 0.8], dims, emptyTextBboxes, 12, late)
        ?.id
    ).toBe('a')
    expect(
      hitTestEffects([animated], [0.2, 0.2], dims, emptyTextBboxes, 12, late)
    ).toBeNull()
  })
})

describe('hitTestEffects at other canvas sizes', () => {
  it('reaches as far as the stroke is drawn at that size', () => {
    // Stored width 40 is 20 px on a half-size canvas: 10 px either side of the
    // line, plus the 8 px tolerance, which stays in screen pixels.
    const small: VideoOverlayDimensions = { width: 480, height: 270, dpr: 2 }
    const wide = { ...arrow('a', [0.1, 0.5], [0.9, 0.5]), width: 40 }
    const below = (px: number) =>
      hitTestEffects(
        [wide],
        [0.5, 0.5 + px / small.height],
        small,
        emptyTextBboxes,
        8
      )
    expect(below(17)?.id).toBe('a')
    expect(below(20)).toBeNull()
  })
})
