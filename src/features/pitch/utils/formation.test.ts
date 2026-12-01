import { afterEach, describe, it, expect } from 'vitest'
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
  FORMATION_TEMPLATES,
  matchFormationTemplates,
  createExportFormation,
  createFormationStabilizer,
} from './formation'
import type { FormationRoleAnchor } from './formation'
import type { TrackingFrame } from '@/shared/types/tracking'
import { TACTICAL_PHASES_LAYOUT } from '@/features/codewindow/tacticalPhasesLayout'
import { useTrackingStore } from '@/shared/stores/trackingStore'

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

  it('falls through absent variants to the next spelling', () => {
    expect(isFrameDead(frameWith({ ballStatus: 'dead' }))).toBe(true)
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

describe('2D template matching & scale invariance', () => {
  it('recognises every canonical template in FORMATION_TEMPLATES with zero W2 error', () => {
    for (const tpl of FORMATION_TEMPLATES) {
      const pts = tpl.roles.map(r => ({ x: r.u * 14, y: r.v * 15 }))
      const match = matchFormationTemplates(pts)
      expect(match).not.toBeNull()
      expect(match?.best.label).toBe(tpl.label)
      expect(match?.best.w2).toBeLessThan(0.01)
    }
  })

  it('distinguishes 3-5-2 (advanced wingbacks) from 5-3-2 (deep wingbacks)', () => {
    const wbAdvanced = [
      { x: -24, y: -14 },
      { x: -25, y: 0 },
      { x: -24, y: 14 },
      { x: 1, y: -24 },
      { x: -4, y: -10 },
      { x: -7, y: 0 },
      { x: -4, y: 10 },
      { x: 1, y: 24 },
      { x: 20, y: -8 },
      { x: 20, y: 8 },
    ]
    const wbDeep = [
      { x: -17, y: -23 },
      { x: -23, y: -11 },
      { x: -24, y: 0 },
      { x: -23, y: 11 },
      { x: -17, y: 23 },
      { x: -1, y: -12 },
      { x: -3, y: 0 },
      { x: -1, y: 12 },
      { x: 21, y: -8 },
      { x: 21, y: 8 },
    ]

    expect(matchFormationTemplates(wbAdvanced)?.best.label).toBe('3-5-2')
    expect(matchFormationTemplates(wbDeep)?.best.label).toBe('5-3-2')
  })

  it('preserves 4-3-3 when a single overlapping fullback pushes higher', () => {
    const asymmetric433 = [
      { x: -22, y: -22 },
      { x: -24, y: -7 },
      { x: -24, y: 7 },
      { x: -11, y: 22 }, // overlapping LB
      { x: -1, y: -12 },
      { x: -6, y: 0 },
      { x: -1, y: 12 },
      { x: 16, y: -20 },
      { x: 21, y: 0 },
      { x: 16, y: 20 },
    ]
    const match = matchFormationTemplates(asymmetric433)
    expect(match?.best.label).toBe('4-3-3')
    // Overlapping LB at index 3 stays assigned to the defensive line (0)
    expect(match?.best.assignment[3]).toBe(0)
  })

  it('remains invariant under compact low-block vs stretched high-press scaling', () => {
    const base4231 = [
      { x: -22, y: -22 },
      { x: -24, y: -7 },
      { x: -24, y: 7 },
      { x: -22, y: 22 },
      { x: -8, y: -9 },
      { x: -8, y: 9 },
      { x: 7, y: -20 },
      { x: 6, y: 0 },
      { x: 7, y: 20 },
      { x: 22, y: 0 },
    ]
    const compact = base4231.map(p => ({ x: p.x * 0.45 - 18, y: p.y * 0.6 }))
    const stretched = base4231.map(p => ({ x: p.x * 1.45 + 10, y: p.y * 1.25 }))

    expect(matchFormationTemplates(compact)?.best.label).toBe('4-2-3-1')
    expect(matchFormationTemplates(stretched)?.best.label).toBe('4-2-3-1')
  })

  it('derives a 9-outfield red-card shape (4-4-1 from 4-4-2 missing one striker)', () => {
    const nineOutfield = [
      { x: -22, y: -21 },
      { x: -24, y: -7 },
      { x: -24, y: 7 },
      { x: -22, y: 21 },
      { x: -1, y: -22 },
      { x: -3, y: -7 },
      { x: -3, y: 7 },
      { x: -1, y: 22 },
      { x: 20, y: 2 },
    ]
    const match = matchFormationTemplates(nineOutfield)
    expect(match?.best.label).toBe('4-4-1')
    expect(match?.best.lines).toEqual([4, 4, 1])
  })

  it('assigns compressed live players accurately via scale normalisation', () => {
    const anchors433: FormationRoleAnchor[] = [
      { shapeX: -22, shapeY: -22, x: 0, y: 0, line: 0 },
      { shapeX: -24, shapeY: -7, x: 0, y: 0, line: 0 },
      { shapeX: -24, shapeY: 7, x: 0, y: 0, line: 0 },
      { shapeX: -22, shapeY: 22, x: 0, y: 0, line: 0 },
      { shapeX: -1, shapeY: -12, x: 0, y: 0, line: 1 },
      { shapeX: -6, shapeY: 0, x: 0, y: 0, line: 1 },
      { shapeX: -1, shapeY: 12, x: 0, y: 0, line: 1 },
      { shapeX: 16, shapeY: -20, x: 0, y: 0, line: 2 },
      { shapeX: 21, shapeY: 0, x: 0, y: 0, line: 2 },
      { shapeX: 16, shapeY: 20, x: 0, y: 0, line: 2 },
    ]
    // Live team compressed to 50% length inside own half
    const compressedLive = anchors433.map(a => ({
      x: a.shapeX * 0.5 - 20,
      y: a.shapeY * 0.65,
    }))
    const assigned = assignPlayersToLines(anchors433, compressedLive, 'home')
    expect(assigned).toEqual([0, 0, 0, 0, 1, 1, 1, 2, 2, 2])
  })
})

describe('IP / OOP possession phase separation & hysteresis', () => {
  const homeIp325: Slot[] = [
    { x: -23, y: -15 },
    { x: -25, y: 0 },
    { x: -23, y: 15 },
    { x: -6, y: -8 },
    { x: -6, y: 8 },
    { x: 15, y: -24 },
    { x: 14, y: -11 },
    { x: 19, y: 0 },
    { x: 14, y: 11 },
    { x: 15, y: 24 },
  ]
  const homeOop442: Slot[] = [
    { x: -22, y: -21 },
    { x: -24, y: -7 },
    { x: -24, y: 7 },
    { x: -22, y: 21 },
    { x: -1, y: -22 },
    { x: -3, y: -7 },
    { x: -3, y: 7 },
    { x: -1, y: 22 },
    { x: 20, y: -8 },
    { x: 20, y: 8 },
  ]
  const awayIp433: Slot[] = [
    { x: -22, y: -22 },
    { x: -24, y: -7 },
    { x: -24, y: 7 },
    { x: -22, y: 22 },
    { x: -1, y: -12 },
    { x: -6, y: 0 },
    { x: -1, y: 12 },
    { x: 16, y: -20 },
    { x: 21, y: 0 },
    { x: 16, y: 20 },
  ]
  const awayOop541: Slot[] = [
    { x: -18, y: -23 },
    { x: -23, y: -11 },
    { x: -24, y: 0 },
    { x: -23, y: 11 },
    { x: -18, y: 23 },
    { x: -1, y: -20 },
    { x: -2, y: -7 },
    { x: -2, y: 7 },
    { x: -1, y: 20 },
    { x: 22, y: 0 },
  ]

  function buildTwoPhaseFrames(): TrackingFrame[] {
    const out: TrackingFrame[] = []
    // 0..10s (40 frames): Home in possession (3-2-5 vs Away 5-4-1)
    // 10..20s (40 frames): Away in possession (Home 4-4-2 vs Away 4-3-3)
    for (let i = 0; i < 80; i++) {
      const homeHasBall = i < 40
      const hSlots = homeHasBall ? homeIp325 : homeOop442
      const aSlots = homeHasBall ? awayOop541 : awayIp433
      const players: TrackingFrame['players'] = [
        ...hSlots.map((s, idx) => ({
          playerId: `H${idx + 2}`,
          teamId: 'Home',
          side: 'home' as const,
          x: s.x,
          y: s.y,
        })),
        { playerId: 'H-GK', teamId: 'Home', side: 'home', x: -50, y: 0 },
        ...aSlots.map((s, idx) => ({
          playerId: `A${idx + 2}`,
          teamId: 'Away',
          side: 'away' as const,
          x: -s.x,
          y: -s.y,
        })),
        { playerId: 'A-GK', teamId: 'Away', side: 'away', x: 50, y: 0 },
      ]
      out.push({
        frameId: i,
        timestamp: i * 0.25,
        players,
        ball: { x: homeHasBall ? 10 : -10, y: 0, z: null },
        team_possession: homeHasBall ? 'home' : 'away',
      } as TrackingFrame)
    }
    return out
  }

  const twoPhaseFrames = buildTwoPhaseFrames()

  it('separates IP and OOP shapes per team', () => {
    const ipRes = computeFormation(twoPhaseFrames, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      phaseMode: 'in_possession',
    })
    expect(ipRes.home?.label).toBe('3-2-5')
    expect(ipRes.home?.phase).toBe('in_possession')
    expect(ipRes.away?.label).toBe('4-3-3')
    expect(ipRes.away?.phase).toBe('in_possession')

    const oopRes = computeFormation(twoPhaseFrames, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      phaseMode: 'out_of_possession',
    })
    expect(oopRes.home?.label).toBe('4-4-2')
    expect(oopRes.home?.phase).toBe('out_of_possession')
    expect(oopRes.away?.label).toBe('5-4-1')
    expect(oopRes.away?.phase).toBe('out_of_possession')
  })

  it('switches dynamically between IP and OOP in auto mode based on referenceTime', () => {
    const earlyAuto = computeFormation(twoPhaseFrames, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      phaseMode: 'auto',
      referenceTime: 4,
    })
    expect(earlyAuto.home?.label).toBe('3-2-5')
    expect(earlyAuto.home?.phase).toBe('in_possession')
    expect(earlyAuto.away?.label).toBe('5-4-1')
    expect(earlyAuto.away?.phase).toBe('out_of_possession')

    const lateAuto = computeFormation(twoPhaseFrames, {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      phaseMode: 'auto',
      referenceTime: 16,
    })
    expect(lateAuto.home?.label).toBe('4-4-2')
    expect(lateAuto.home?.phase).toBe('out_of_possession')
    expect(lateAuto.away?.label).toBe('4-3-3')
    expect(lateAuto.away?.phase).toBe('in_possession')
  })

  it('stabilises marginal label boundary noise across consecutive updates and resets on seeks', () => {
    const stabilizer = createFormationStabilizer()

    const makeWindowFrames = (slots: Slot[], t0: number): TrackingFrame[] =>
      Array.from({ length: 12 }, (_, idx) => ({
        frameId: idx,
        timestamp: t0 + idx * 0.1,
        players: slots.map((s, pIdx) => ({
          playerId: `H${pIdx + 2}`,
          teamId: 'Home',
          side: 'home' as const,
          x: s.x,
          y: s.y,
        })),
        ball: null,
      }))

    // Clear 4-3-3 at t = 10s
    const clean433: Slot[] = [
      { x: -22, y: -22 },
      { x: -24, y: -7 },
      { x: -24, y: 7 },
      { x: -22, y: 22 },
      { x: -1, y: -12 },
      { x: -6, y: 0 },
      { x: -1, y: 12 },
      { x: 16, y: -20 },
      { x: 21, y: 0 },
      { x: 16, y: 20 },
    ]
    // Slightly shifted shape leaning just across the 4-2-3-1 boundary
    const borderline4231: Slot[] = [
      { x: -22, y: -22 },
      { x: -24, y: -7 },
      { x: -24, y: 7 },
      { x: -22, y: 22 },
      { x: -6, y: -10 },
      { x: -7, y: 6 },
      { x: 11, y: -20 },
      { x: 3, y: 5 },
      { x: 11, y: 20 },
      { x: 22, y: 0 },
    ]

    const r1 = computeFormation(makeWindowFrames(clean433, 10), {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      referenceTime: 10,
      stabilizer,
    })
    expect(r1.home?.label).toBe('4-3-3')

    // First marginal challenger at t = 12s is held back by hysteresis
    const r2 = computeFormation(makeWindowFrames(borderline4231, 12), {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      referenceTime: 12,
      stabilizer,
    })
    expect(r2.home?.label).toBe('4-3-3')

    // Second consecutive recompute at t = 14s confirms the challenger
    const r3 = computeFormation(makeWindowFrames(borderline4231, 14), {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      referenceTime: 14,
      stabilizer,
    })
    expect(r3.home?.label).toBe('4-2-3-1')

    // Large timeline seek (t = 40s, > 8s jump) bypasses hysteresis immediately
    const rSeek = computeFormation(makeWindowFrames(clean433, 40), {
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      referenceTime: 40,
      stabilizer,
    })
    expect(rSeek.home?.label).toBe('4-3-3')
  })

  it('recomputes the live formation around a given video time', () => {
    useTrackingStore.getState().reset()
    useTrackingStore.setState({
      frames: twoPhaseFrames,
      homeGkId: 'H-GK',
      awayGkId: 'A-GK',
      showFormation: true,
      formationWindowSec: 8,
      formationPhaseMode: 'auto',
      syncOffset: 0,
      driftRate: 1,
    })

    useTrackingStore.getState().recomputeFormation(3)
    expect(useTrackingStore.getState().formationResult?.home?.label).toBe(
      '3-2-5'
    )

    useTrackingStore.getState().recomputeFormation(17)
    expect(useTrackingStore.getState().formationResult?.home?.label).toBe(
      '4-4-2'
    )
    useTrackingStore.getState().reset()
  })
})

describe('formation regressions', () => {
  type Shape = readonly (readonly [number, number])[]

  const shape433: Shape = [
    [-22, -22],
    [-24, -7],
    [-24, 7],
    [-22, 22],
    [-1, -12],
    [-6, 0],
    [-1, 12],
    [16, -20],
    [21, 0],
    [16, 20],
  ]
  // Beats 4-3-3 by less than the decisive margin, so hysteresis decides.
  const borderline4231: Shape = [
    [-22, -22],
    [-24, -7],
    [-24, 7],
    [-22, 22],
    [-6, -10],
    [-7, 6],
    [11, -20],
    [3, 5],
    [11, 20],
    [22, 0],
  ]
  const shape442: Shape = [
    [-22, -21],
    [-24, -7],
    [-24, 7],
    [-22, 21],
    [-1, -22],
    [-3, -7],
    [-3, 7],
    [-1, 22],
    [20, -8],
    [20, 8],
  ]
  const shape325: Shape = [
    [-23, -15],
    [-25, 0],
    [-23, 15],
    [-6, -8],
    [-6, 8],
    [15, -24],
    [14, -11],
    [19, 0],
    [14, 11],
    [15, 24],
  ]

  /** Home players holding `shape` for `seconds`, at `hz` frames per second. */
  function hold(
    shape: Shape,
    start: number,
    seconds: number,
    hz = 10,
    attributes: Record<string, string> = {}
  ): TrackingFrame[] {
    return Array.from({ length: Math.round(seconds * hz) }, (_, i) => ({
      frameId: Math.round((start + i / hz) * 1000),
      timestamp: start + i / hz,
      players: shape.map(([x, y], j) => ({
        playerId: `H${j + 2}`,
        teamId: 'Home',
        side: 'home' as const,
        x,
        y,
      })),
      ball: null,
      ...attributes,
    }))
  }

  const gks = { homeGkId: 'H-GK', awayGkId: 'A-GK' }

  function seedStore(frames: TrackingFrame[]) {
    useTrackingStore.getState().reset()
    useTrackingStore.setState({
      ...gks,
      frames,
      showFormation: true,
      formationPhaseMode: 'all',
      syncOffset: 0,
      driftRate: 1,
    })
  }
  const liveLabel = () =>
    useTrackingStore.getState().formationResult?.home?.label

  afterEach(() => useTrackingStore.getState().reset())

  it('splits phases by TRACAB H/A possession', () => {
    const frames = [
      ...hold(shape325, 0, 5, 10, { team_possession: 'H' }),
      ...hold(shape442, 5, 5, 10, { team_possession: 'A' }),
    ]
    const inPossession = computeFormation(frames, {
      ...gks,
      phaseMode: 'in_possession',
    })
    expect(inPossession.home?.phase).toBe('in_possession')
    expect(inPossession.home?.label).toBe('3-2-5')

    const outOfPossession = computeFormation(frames, {
      ...gks,
      phaseMode: 'out_of_possession',
    })
    expect(outOfPossession.home?.label).toBe('4-4-2')
  })

  it('has a template for every formation in the built-in layout', () => {
    const labels = new Set(
      TACTICAL_PHASES_LAYOUT.buttons
        .map(button => button.label)
        .filter(label => /^\d(-\d)+$/.test(label))
    )
    const templates = new Set(FORMATION_TEMPLATES.map(t => t.label))
    expect(labels.size).toBeGreaterThan(0)
    expect([...labels].filter(label => !templates.has(label))).toEqual([])
  })

  // Uneven shapes, so these do not just repeat the template coordinates.
  it.each<[string, Shape]>([
    [
      '2-4-4',
      [
        [-23, -10],
        [-25, 8],
        [-3, -21],
        [-6, -9],
        [-4, 7],
        [-5, 23],
        [17, -21],
        [20, -9],
        [18, 7],
        [19, 21],
      ],
    ],
    [
      '3-3-4',
      [
        [-23, -15],
        [-25, 1],
        [-24, 13],
        [-3, -13],
        [-6, 1],
        [-4, 15],
        [17, -21],
        [20, -9],
        [18, 7],
        [19, 21],
      ],
    ],
    [
      '5-2-3',
      [
        [-17, -22],
        [-24, -10],
        [-23, 1],
        [-22, 12],
        [-19, 22],
        [-3, -7],
        [-1, 9],
        [16, -18],
        [21, 1],
        [18, 20],
      ],
    ],
  ])('recognises %s', (label, shape) => {
    expect(computeFormation(hold(shape, 0, 4), gks).home?.label).toBe(label)
  })

  it('needs elapsed play, not repeated recomputes, to change the label', () => {
    const stabilizer = createFormationStabilizer()
    const detect = (shape: Shape, referenceTime: number) =>
      computeFormation(hold(shape, referenceTime - 2, 4), {
        ...gks,
        referenceTime,
        stabilizer,
      }).home?.label

    expect(detect(shape433, 10)).toBe('4-3-3')
    for (let i = 0; i < 5; i++) {
      expect(detect(borderline4231, 12)).toBe('4-3-3')
    }
    // Stepping back restarts the clock: 12.5 is only 1 s after 11.5.
    expect(detect(borderline4231, 11.5)).toBe('4-3-3')
    expect(detect(borderline4231, 12.5)).toBe('4-3-3')
    expect(detect(borderline4231, 13.5)).toBe('4-2-3-1')
  })

  it('clears the result after a seek until that window has loaded', () => {
    seedStore(hold(shape433, 0, 20))
    useTrackingStore.setState({
      extent: {
        startTimestamp: 0,
        endTimestamp: 3000,
      } as ReturnType<typeof useTrackingStore.getState>['extent'],
      residentWindows: [0],
    })
    useTrackingStore.getState().recomputeFormation(10)
    expect(liveLabel()).toBe('4-3-3')

    // Window 10 (600-660 s) is not resident: nothing may be detected for it.
    useTrackingStore.getState().recomputeFormation(610)
    expect(useTrackingStore.getState().formationResult).toBeNull()

    // The old 4-3-3 must not be the incumbent here.
    useTrackingStore.setState({
      frames: hold(borderline4231, 600, 20),
      residentWindows: [10],
    })
    useTrackingStore.getState().recomputeFormation(610)
    expect(liveLabel()).toBe('4-2-3-1')
  })

  it('clears the result where no frames surround the playhead', () => {
    seedStore(hold(shape433, 0, 20))
    useTrackingStore.getState().recomputeFormation(10)
    useTrackingStore.getState().recomputeFormation(600)
    expect(useTrackingStore.getState().formationResult).toBeNull()
  })

  it('keeps an export and the live panel independent', () => {
    seedStore([...hold(shape433, 0, 40), ...hold(shape442, 100, 40)])
    useTrackingStore.getState().recomputeFormation(120)
    const live = useTrackingStore.getState().formationResult
    expect(liveLabel()).toBe('4-4-2')

    const exportFormation = createExportFormation(
      useTrackingStore.getState().detectFormationAt
    )
    expect(exportFormation(20, false)?.home?.label).toBe('4-3-3')
    expect(useTrackingStore.getState().formationResult).toBe(live)

    // A window load mid-export makes the live loop recompute at its playhead.
    useTrackingStore.getState().recomputeFormation(120)
    expect(exportFormation(20.04, false)?.home?.label).toBe('4-3-3')
  })

  it('exports the same labels twice, whatever the live panel showed', () => {
    seedStore([
      ...hold(shape433, 0, 20),
      ...hold(borderline4231, 20, 20),
      ...hold(shape433, 40, 20),
    ])
    useTrackingStore.setState({ formationWindowSec: 5 })
    const exportClip = () => {
      const exportFormation = createExportFormation(
        useTrackingStore.getState().detectFormationAt
      )
      return [24, 26, 28, 30, 44, 46, 48].map(
        time => exportFormation(time, false)?.home?.label
      )
    }
    const first = exportClip()
    expect(first[0]).toBe('4-2-3-1')
    useTrackingStore.getState().recomputeFormation(18)
    useTrackingStore.getState().recomputeFormation(22)
    expect(exportClip()).toEqual(first)
  })

  it('detects once for an export that starts on a dead ball, then every 2 s', () => {
    const result = { home: null, away: null }
    const times: number[] = []
    const exportFormation = createExportFormation(time => {
      times.push(time)
      return result
    })
    expect(exportFormation(10, true)).toBe(result)
    exportFormation(13, true)
    exportFormation(14, false)
    exportFormation(15, false)
    exportFormation(16, false)
    expect(times).toEqual([10, 14, 16])
  })

  it('looks further for a phase seen for only 0.4 s at 25 Hz', () => {
    const frames = [
      ...hold(shape325, 12, 8, 25, { team_possession: 'home' }),
      ...hold(shape442, 20, 10, 25, { team_possession: 'away' }),
      ...hold(shape442, 30, 0.4, 25, { team_possession: 'home' }),
      ...hold(shape442, 30.4, 9.6, 25, { team_possession: 'away' }),
    ]
    const { home } = computeFormation(frames, {
      ...gks,
      phaseMode: 'in_possession',
      referenceTime: 30.2,
      primaryWindowHalfSec: 10,
    })
    expect(home?.phase).toBe('in_possession')
    expect(home?.label).toBe('3-2-5')
  })

  it('lowers the confidence of a formation seen only briefly', () => {
    const confidence = (seconds: number, hz: number) =>
      computeFormation(hold(shape433, 0, seconds, hz), gks).home?.confidence ??
      0
    const full = confidence(4, 25)
    expect(confidence(0.4, 25)).toBeLessThan(full * 0.2)
    expect(confidence(1.5, 25)).toBeCloseTo(full * 0.5, 1)
    // Judged by time, not frame count: 4 s at 5 Hz is 20 frames.
    expect(confidence(4, 5)).toBeCloseTo(full, 5)
  })

  it('holds a nine-player label against one from the same template', () => {
    // 4-1-4-1 without its holding midfielder, then without a central one.
    const full: Shape = [
      [-22, -22],
      [-24, -7],
      [-24, 7],
      [-22, 22],
      [-8, -8],
      [2, -22],
      [1, -7],
      [1, 7],
      [2, 22],
      [21, 0],
    ]
    const incumbent = full.filter((_, i) => i !== 4)
    const challenger = full.filter((_, i) => i !== 6)
    const toPoints = (shape: Shape) => shape.map(([x, y]) => ({ x, y }))
    const before = matchFormationTemplates(toPoints(incumbent))?.best
    const after = matchFormationTemplates(toPoints(challenger))?.best
    expect(after?.templateLabel).toBe(before?.templateLabel)
    expect([before?.label, after?.label]).toEqual(['4-4-1', '4-1-3-1'])

    const stabilizer = createFormationStabilizer()
    const detect = (shape: Shape, referenceTime: number) =>
      computeFormation(hold(shape, referenceTime - 2, 4), {
        ...gks,
        referenceTime,
        stabilizer,
      }).home?.label
    expect(detect(incumbent, 10)).toBe('4-4-1')
    expect(detect(challenger, 12)).toBe('4-4-1')
    expect(detect(challenger, 14)).toBe('4-1-3-1')
  })
})
