import { describe, it, expect } from 'vitest'
import {
  hungarian,
  detectLines,
  labelFormation,
  computeFormation,
  assignPlayersToLines,
  ckmeans1d,
  computeSilhouetteCoefficient,
  adjustAsymmetricFullbacks,
  isFrameDead,
} from './formation'
import type { FormationRoleAnchor } from './formation'
import type { TrackingFrame } from '@/shared/types/tracking'

// Deterministic small-amplitude noise so tests are reproducible.
function makeRng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0xffffffff - 0.5 // ~[-0.5, 0.5]
  }
}

describe('hungarian', () => {
  it('finds the minimum-cost assignment', () => {
    // Optimal: row0→col1 (1), row1→col0 (2), row2→col2 (3) = 6.
    const cost = [
      [4, 1, 3],
      [2, 0, 5],
      [3, 2, 2],
    ]
    const assign = hungarian(cost)
    expect(assign[0]).toBe(1)
    expect(assign[1]).toBe(0)
    expect(assign[2]).toBe(2)
  })

  it('is a valid permutation', () => {
    const cost = [
      [9, 2, 7, 8],
      [6, 4, 3, 7],
      [5, 8, 1, 8],
      [7, 6, 9, 4],
    ]
    const assign = hungarian(cost)
    expect(new Set(assign).size).toBe(4)
    expect(assign.every(c => c >= 0 && c < 4)).toBe(true)
  })
})

describe('detectLines', () => {
  it('splits a clear three-band shape into 4-3-3', () => {
    const xs = [
      -22,
      -22,
      -22,
      -22, // defence
      -5,
      -5,
      -5, // midfield
      18,
      18,
      18, // attack
    ]
    const { lines } = detectLines(xs)
    expect(lines).toEqual([4, 3, 3])
  })

  it('orders lines from defence to attack', () => {
    const xs = [20, 20, -25, -25, -25, -25, 0, 0, 0, 0]
    const { lines } = detectLines(xs)
    // Deepest band (x ≈ -25) has 4 players, then 4 midfielders, then 2 forwards.
    expect(lines).toEqual([4, 4, 2])
  })
})

describe('labelFormation', () => {
  it('joins line counts with hyphens', () => {
    expect(labelFormation([4, 2, 3, 1])).toBe('4-2-3-1')
  })
})

describe('isFrameDead', () => {
  const frameWith = (attrs: Record<string, unknown>): TrackingFrame =>
    ({
      frameId: 1,
      timestamp: 0,
      players: [],
      ball: null,
      ...attrs,
    }) as TrackingFrame

  it('detects dead frames via ball_status', () => {
    expect(isFrameDead(frameWith({ ball_status: 'dead' }))).toBe(true)
    expect(isFrameDead(frameWith({ ball_status: 'alive' }))).toBe(false)
  })

  it('is case/whitespace tolerant', () => {
    expect(isFrameDead(frameWith({ ball_status: ' DEAD ' }))).toBe(true)
  })

  it('defaults to alive when status is absent', () => {
    expect(isFrameDead(frameWith({}))).toBe(false)
  })

  // The frame is read as `Record<string, unknown>`, so a provider that encodes
  // ball status numerically (0/1) or as a boolean used to reach `.toLowerCase()`
  // on a non-string and throw inside the render tick.
  it('treats a non-string status as alive instead of throwing', () => {
    expect(isFrameDead(frameWith({ ball_status: 1 }))).toBe(false)
    expect(isFrameDead(frameWith({ ball_status: 0 }))).toBe(false)
    expect(isFrameDead(frameWith({ ball_status: true }))).toBe(false)
    expect(isFrameDead(frameWith({ ball_status: null }))).toBe(false)
    expect(isFrameDead(frameWith({ ballStatus: { value: 'dead' } }))).toBe(
      false
    )
  })

  // A null/undefined snake_case key must still fall through to the camelCase
  // variant rather than short-circuiting the whole chain.
  it('falls through nullish variants to the next spelling', () => {
    expect(
      isFrameDead(frameWith({ ball_status: null, ballStatus: 'dead' }))
    ).toBe(true)
  })
})

describe('assignPlayersToLines', () => {
  // A simple 3-2 shape: line 0 (defence) at x=-20, line 1 (attack) at x=10.
  const anchors: FormationRoleAnchor[] = [
    { shapeX: -20, shapeY: -10, x: 0, y: 0, line: 0 },
    { shapeX: -20, shapeY: 0, x: 0, y: 0, line: 0 },
    { shapeX: -20, shapeY: 10, x: 0, y: 0, line: 0 },
    { shapeX: 10, shapeY: -6, x: 0, y: 0, line: 1 },
    { shapeX: 10, shapeY: 6, x: 0, y: 0, line: 1 },
  ]

  it('maps deep players to the defensive line and advanced players to attack', () => {
    // Live home players translated downfield; relative shape matches the template.
    const players = [
      { x: 5, y: -10 },
      { x: 5, y: 0 },
      { x: 5, y: 10 }, // deep trio
      { x: 35, y: -6 },
      { x: 35, y: 6 }, // advanced pair
    ]
    const lines = assignPlayersToLines(anchors, players, 'home')
    expect(lines).toEqual([0, 0, 0, 1, 1])
  })

  it('mirrors correctly for the away team', () => {
    // Away attacks -x, so a deep (own-half) away player has large +x.
    const players = [
      { x: 30, y: 10 },
      { x: 30, y: 0 },
      { x: 30, y: -10 }, // deep trio (away own half)
      { x: 0, y: 6 },
      { x: 0, y: -6 }, // advanced pair
    ]
    const lines = assignPlayersToLines(anchors, players, 'away')
    expect(lines.filter(l => l === 0)).toHaveLength(3)
    expect(lines.filter(l => l === 1)).toHaveLength(2)
  })

  it('returns an empty array when there are no players', () => {
    expect(assignPlayersToLines(anchors, [], 'home')).toEqual([])
  })
})

// ── Synthetic match generator ────────────────────────────────────────────────

interface Slot {
  x: number
  y: number
}

// Home plays a 4-3-3 (home attacks +x, so coordinates equal data coordinates).
const HOME_SLOTS: Slot[] = [
  { x: -30, y: -15 },
  { x: -30, y: -5 },
  { x: -30, y: 5 },
  { x: -30, y: 15 }, // defence
  { x: -5, y: -12 },
  { x: -5, y: 0 },
  { x: -5, y: 12 }, // midfield
  { x: 20, y: -15 },
  { x: 20, y: 0 },
  { x: 20, y: 15 }, // attack
]

// Away plays a 4-4-2 in its own→opponent frame; de-normalised below (x→-x, y→-y).
const AWAY_SLOTS_NORM: Slot[] = [
  { x: -28, y: -15 },
  { x: -28, y: -5 },
  { x: -28, y: 5 },
  { x: -28, y: 15 }, // defence
  { x: 0, y: -15 },
  { x: 0, y: -5 },
  { x: 0, y: 5 },
  { x: 0, y: 15 }, // midfield
  { x: 22, y: -8 },
  { x: 22, y: 8 }, // attack
]

function buildSyntheticFrames(frameCount: number): TrackingFrame[] {
  const rng = makeRng(12345)
  const frames: TrackingFrame[] = []

  for (let f = 0; f < frameCount; f++) {
    // Whole-team translation that the centroid removal must absorb.
    const shiftX = 8 * Math.sin(f / 7)
    const shiftY = 5 * Math.cos(f / 5)

    const players: TrackingFrame['players'] = []

    // Home: rotate which jersey occupies which slot to exercise role normalisation.
    HOME_SLOTS.forEach((slot, slotIdx) => {
      const idIdx = (slotIdx + f) % HOME_SLOTS.length
      players.push({
        playerId: `H${idIdx + 1}`,
        teamId: 'Home',
        side: 'home',
        x: slot.x + shiftX + rng() * 0.8,
        y: slot.y + shiftY + rng() * 0.8,
      })
    })
    players.push({
      playerId: 'H-GK',
      teamId: 'Home',
      side: 'home',
      x: -50,
      y: shiftY,
    })

    // Away: de-normalise the 4-4-2 slots into data coordinates.
    AWAY_SLOTS_NORM.forEach((slot, slotIdx) => {
      const idIdx = (slotIdx + f) % AWAY_SLOTS_NORM.length
      players.push({
        playerId: `A${idIdx + 1}`,
        teamId: 'Away',
        side: 'away',
        x: -slot.x - shiftX + rng() * 0.8,
        y: -slot.y - shiftY + rng() * 0.8,
      })
    })
    players.push({
      playerId: 'A-GK',
      teamId: 'Away',
      side: 'away',
      x: 50,
      y: -shiftY,
    })

    frames.push({
      frameId: f,
      timestamp: f / 25,
      players,
      ball: null,
      source: 'csv',
    })
  }

  return frames
}

describe('computeFormation', () => {
  const frames = buildSyntheticFrames(80)
  const result = computeFormation(frames, {
    homeGkId: 'H-GK',
    awayGkId: 'A-GK',
  })

  it('recovers the home 4-3-3 despite position swapping and team drift', () => {
    expect(result.home).not.toBeNull()
    expect(result.home!.label).toBe('4-3-3')
    expect(result.home!.anchors).toHaveLength(10)
    expect(result.home!.side).toBe('home')
    expect(result.home!.confidence).toBeGreaterThan(0)
  })

  it('recovers the away 4-4-2 (mirrored team)', () => {
    expect(result.away).not.toBeNull()
    expect(result.away!.label).toBe('4-4-2')
    expect(result.away!.anchors).toHaveLength(10)
    expect(result.away!.side).toBe('away')
  })

  it('places de-normalised home defenders near x = -30 in data coordinates', () => {
    const defenders = result.home!.anchors.filter(a => a.line === 0)
    expect(defenders).toHaveLength(4)
    for (const d of defenders) {
      expect(Math.abs(d.x - -30)).toBeLessThan(4)
    }
  })

  it('places de-normalised away defenders near x = +28 (their own half)', () => {
    const defenders = result.away!.anchors.filter(a => a.line === 0)
    expect(defenders).toHaveLength(4)
    for (const d of defenders) {
      expect(Math.abs(d.x - 28)).toBeLessThan(4)
    }
  })

  it('returns null for a team with no outfield data', () => {
    const homeOnly = frames.map(f => ({
      ...f,
      players: f.players.filter(p => p.teamId === 'Home'),
    }))
    const r = computeFormation(homeOnly, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
    })
    expect(r.away).toBeNull()
    expect(r.home).not.toBeNull()
  })

  // ── Three-state `side` ────────────────────────────────────────────────
  //
  // `PlayerPosition.side` is `'home' | 'away' | null`, and `null` means the
  // dataset never attributed the player to a team. Membership used to be
  // `(pl.side === 'home') !== isHome`, which filed every one of those into
  // the away team.

  it('keeps unattributed players out of both formations', () => {
    // Four extra bodies with no side, parked deep in the away half where they
    // would visibly distort a 4-4-2 if they joined it.
    const withUnknown = frames.map(f => ({
      ...f,
      players: [
        ...f.players,
        ...[0, 1, 2, 3].map(i => ({
          playerId: `U${i}`,
          teamId: 'Unknown',
          side: null,
          x: 40,
          y: -18 + i * 12,
        })),
      ],
    }))
    const r = computeFormation(withUnknown, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
    })

    // Both teams come out exactly as they do without the extra bodies.
    expect(r.home!.label).toBe('4-3-3')
    expect(r.home!.anchors).toHaveLength(10)
    expect(r.away!.label).toBe('4-4-2')
    expect(r.away!.anchors).toHaveLength(10)
  })

  it('produces no formation at all when nothing carries a side', () => {
    const noSides = frames.map(f => ({
      ...f,
      players: f.players.map(p => ({ ...p, side: null })),
    }))
    const r = computeFormation(noSides, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
    })
    expect(r.home).toBeNull()
    expect(r.away).toBeNull()
  })
})

describe('ckmeans1d', () => {
  it('partitions 1D points optimally', () => {
    const values = [1, 2, 10, 11, 12, 100, 101]
    const { centers, assignment } = ckmeans1d(values, 3)

    // Expected clusters: [1, 2], [10, 11, 12], [100, 101]
    expect(centers[0]).toBeCloseTo(1.5, 5)
    expect(centers[1]).toBeCloseTo(11.0, 5)
    expect(centers[2]).toBeCloseTo(100.5, 5)

    expect(assignment[0]).toBe(0)
    expect(assignment[1]).toBe(0)
    expect(assignment[2]).toBe(1)
    expect(assignment[3]).toBe(1)
    expect(assignment[4]).toBe(1)
    expect(assignment[5]).toBe(2)
    expect(assignment[6]).toBe(2)
  })

  it('handles small K or N <= K cases gracefully', () => {
    const values = [5, 10]
    const { centers, assignment } = ckmeans1d(values, 3)
    expect(centers).toEqual([5, 10])
    expect(assignment).toEqual([0, 1])
  })
})

describe('computeSilhouetteCoefficient', () => {
  it('calculates expected silhouette coefficient', () => {
    const values = [1, 2, 10, 11, 12]
    const assignment = [0, 0, 1, 1, 1]
    const score = computeSilhouetteCoefficient(values, assignment, 2)
    expect(score).toBeGreaterThan(0.8) // High separation
  })

  it('returns 0 for single cluster or boundary cases', () => {
    expect(computeSilhouetteCoefficient([1, 2, 3], [0, 0, 0], 1)).toBe(0)
  })
})

describe('adjustAsymmetricFullbacks', () => {
  it('re-assigns an advanced fullback from line 1 to line 0 if that side is empty in line 0', () => {
    const anchors: FormationRoleAnchor[] = [
      // Line 0 (defenders) - only right side (-y) is populated
      { shapeX: -25, shapeY: -15, x: -25, y: -15, line: 0 },
      { shapeX: -25, shapeY: -5, x: -25, y: -5, line: 0 },
      { shapeX: -25, shapeY: 5, x: -25, y: 5, line: 0 },
      // Line 1 (midfielders) - left side (+y) has an advanced player
      { shapeX: -15, shapeY: 18, x: -15, y: 18, line: 1 }, // this is the advanced fullback
      { shapeX: -5, shapeY: -10, x: -5, y: -10, line: 1 },
      { shapeX: -5, shapeY: 0, x: -5, y: 0, line: 1 },
      { shapeX: -5, shapeY: 10, x: -5, y: 10, line: 1 },
    ]

    adjustAsymmetricFullbacks(anchors)

    // The advanced fullback (anchor at shapeX: -15, shapeY: 18) should have been adjusted to line 0
    const adjustedFullback = anchors.find(
      a => a.shapeX === -15 && a.shapeY === 18
    )
    expect(adjustedFullback?.line).toBe(0)

    // The midfielders in line 1 should remain in line 1
    const midfielder = anchors.find(a => a.shapeX === -5 && a.shapeY === 0)
    expect(midfielder?.line).toBe(1)
  })
})
