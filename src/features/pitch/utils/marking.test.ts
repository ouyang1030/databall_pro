import { describe, it, expect } from 'vitest'
import {
  computeMarking,
  createInitialMarkingState,
  detectAttackingTeam,
  computeDeadBallOpacity,
} from './marking'
import type {
  TrackingFrame,
  PlayerPosition,
  BallPosition,
} from '@/shared/types/tracking'

// ── Helpers

function makePlayer(
  teamId: string,
  playerId: string,
  x: number,
  y: number
): PlayerPosition {
  // Sides arrive resolved from the provider roster; these fixtures name their
  // teams "Home"/"Away", so the roster answer is the obvious one.
  const side = teamId.toLowerCase() === 'home' ? 'home' : 'away'
  return { teamId, playerId, side, x, y }
}

function makeBall(x: number, y: number): BallPosition {
  return { x, y, z: null }
}

function makeFrame(
  players: PlayerPosition[],
  ball: BallPosition | null = null,
  extras: Record<string, unknown> = {}
): TrackingFrame {
  return {
    frameId: 1,
    timestamp: 0,
    players,
    ball,
    ...extras,
  } as TrackingFrame
}

/**
 * Build a simple scenario: 4 defenders (away) vs 3 attackers (home).
 * Home attacks left→right (positive x direction).
 * Home has possession → away team is defending.
 */
function manMarkingScenario() {
  const homeGkId = 'H1'
  const awayGkId = 'A1'
  const ball = makeBall(20, 0)

  // Home attackers (with possession) — far from own goal, near away goal
  const attackers = [
    makePlayer('Home', 'H2', 25, 10), // attacker near right side
    makePlayer('Home', 'H3', 30, -5), // attacker near centre
    makePlayer('Home', 'H4', 20, -15), // attacker near left flank
  ]

  // Away defenders — each tightly marking one attacker, goal-side
  const defenders = [
    makePlayer('Away', 'A2', 28, 10), // 3m from H2, goal-side
    makePlayer('Away', 'A3', 33, -5), // 3m from H3, goal-side
    makePlayer('Away', 'A4', 23, -15), // 3m from H4, goal-side
    makePlayer('Away', 'A5', 45, 0), // extra defender — should be free
  ]

  // Goalkeepers
  const homeGk = makePlayer('Home', 'H1', -50, 0)
  const awayGk = makePlayer('Away', 'A1', 50, 0)

  const frame = makeFrame([homeGk, ...attackers, awayGk, ...defenders], ball, {
    team_possession: 'home',
  })

  return { frame, ball, homeGkId, awayGkId }
}

/** Scenario where defenders are spread in zones, not tracking attackers. */
function zonalScenario() {
  const homeGkId = 'H1'
  const awayGkId = 'A1'
  const ball = makeBall(-10, 5)

  // Away has possession → home is defending
  const attackers = [
    makePlayer('Away', 'A2', -15, 20),
    makePlayer('Away', 'A3', -20, -10),
    makePlayer('Away', 'A4', -5, 0),
  ]

  // Home defenders stationed in zones, far from attackers
  const defenders = [
    makePlayer('Home', 'H2', -35, 15), // in defensive zone, stable
    makePlayer('Home', 'H3', -35, -15), // in defensive zone, stable
    makePlayer('Home', 'H4', -25, 0), // in defensive zone, stable
  ]

  const homeGk = makePlayer('Home', 'H1', -50, 0)
  const awayGk = makePlayer('Away', 'A1', 50, 0)

  const frame = makeFrame([homeGk, ...defenders, awayGk, ...attackers], ball, {
    team_possession: 'away',
  })

  return { frame, ball, homeGkId, awayGkId }
}

// ── Tests

describe('marking', () => {
  describe('detectAttackingTeam', () => {
    it('uses team_possession attribute when available', () => {
      const frame = makeFrame([], null, { team_possession: 'home' })
      expect(detectAttackingTeam(frame, null, null)).toBe('home')
    })

    it('handles away possession', () => {
      const frame = makeFrame([], null, { team_possession: 'away' })
      expect(detectAttackingTeam(frame, null, null)).toBe('away')
    })

    it('accepts the persisted ball_possession compatibility field', () => {
      const frame = makeFrame([], null, { ball_possession: 'away' })
      expect(detectAttackingTeam(frame, null, null)).toBe('away')
    })

    it('handles numeric possession values', () => {
      const frame0 = makeFrame([], null, { team_possession: '0' })
      expect(detectAttackingTeam(frame0, null, null)).toBe('home')
      const frame1 = makeFrame([], null, { team_possession: '1' })
      expect(detectAttackingTeam(frame1, null, null)).toBe('away')
    })

    it('reads TRACAB H/A possession over the nearest player', () => {
      const ball = makeBall(10, 5)
      const players = [
        makePlayer('Home', 'H1', 30, 20),
        makePlayer('Away', 'A1', 11, 5), // closest to ball
      ]
      const home = makeFrame(players, ball, { team_possession: 'H' })
      expect(detectAttackingTeam(home, ball, null)).toBe('home')

      const away = makeFrame(players, makeBall(30, 20), {
        team_possession: 'A',
      })
      expect(detectAttackingTeam(away, makeBall(30, 20), null)).toBe('away')
    })

    it('falls back to ball proximity when no possession attribute', () => {
      const ball = makeBall(10, 5)
      const players = [
        makePlayer('Home', 'H1', 11, 5), // closest to ball
        makePlayer('Away', 'A1', 30, 20), // far from ball
      ]
      const frame = makeFrame(players, ball)
      expect(detectAttackingTeam(frame, ball, null)).toBe('home')
    })

    it('follows the resolved side, not the team id', () => {
      // The regression: sides used to be guessed from the id by substring, so
      // a club called "Home United" playing away was classified as the home
      // team for the whole match. The side now arrives resolved from the
      // provider roster and the id is only a label.
      const ball = makeBall(10, 5)
      const players: PlayerPosition[] = [
        { teamId: 'Home United', playerId: 'V1', side: 'away', x: 11, y: 5 },
        { teamId: 'FC Away', playerId: 'H1', side: 'home', x: 30, y: 20 },
      ]
      const frame = makeFrame(players, ball)
      expect(detectAttackingTeam(frame, ball, null)).toBe('away')
    })

    it('trusts ball proximity when one team is clearly closer (margin)', () => {
      const ball = makeBall(0, 0)
      const players = [
        makePlayer('Home', 'H1', 1, 0), // 1m from ball
        makePlayer('Away', 'A1', 5, 0), // 5m from ball — well beyond margin
      ]
      const frame = makeFrame(players, ball)
      expect(detectAttackingTeam(frame, ball, null)).toBe('home')
    })

    it('uses K-nearest majority vote when the ball is contested', () => {
      const ball = makeBall(0, 0)
      const players = [
        makePlayer('Home', 'H1', 1.0, 0), // closest
        makePlayer('Away', 'A1', 1.1, 0), // within margin of H1
        makePlayer('Home', 'H2', 1.2, 0), // tips the 3-nearest vote to home
      ]
      const frame = makeFrame(players, ball)
      // margin (0.1m) < threshold → majority of 3 nearest = 2 home : 1 away
      expect(detectAttackingTeam(frame, ball, null)).toBe('home')
    })

    it('defers to fallback when contest is ambiguous and vote ties', () => {
      const ball = makeBall(0, 0)
      const players = [
        makePlayer('Home', 'H1', 1.0, 0),
        makePlayer('Away', 'A1', 1.1, 0), // within margin, 1:1 vote tie
      ]
      const frame = makeFrame(players, ball)
      // No previous team → cannot resolve → null (not a noisy single-nearest flip)
      expect(detectAttackingTeam(frame, ball, null)).toBeNull()
      // With a previous defending team, fall through to inversion instead.
      expect(detectAttackingTeam(frame, ball, 'home')).toBe('away')
    })

    it('falls back to inverting previous defending team', () => {
      const frame = makeFrame([])
      expect(detectAttackingTeam(frame, null, 'home')).toBe('away')
      expect(detectAttackingTeam(frame, null, 'away')).toBe('home')
    })

    it('returns null when no information available', () => {
      const frame = makeFrame([])
      expect(detectAttackingTeam(frame, null, null)).toBeNull()
    })

    // ── Three-state `side` ──────────────────────────────────────────────
    //
    // `side === null` means the dataset never attributed the player to a
    // team. The vote used to read it as "not home", so an unattributed
    // player nearest the ball handed possession to the away team.

    it('does not vote away for a player with no side', () => {
      const ball = makeBall(0, 0)
      const players: PlayerPosition[] = [
        { teamId: 'Unknown', playerId: 'U1', side: null, x: 0.5, y: 0 },
        { teamId: 'Home', playerId: 'H1', side: 'home', x: 4, y: 0 },
      ]
      const frame = makeFrame(players, ball)
      // The unattributed player is nearest but belongs to neither side, so
      // home is the only side present and takes possession.
      expect(detectAttackingTeam(frame, ball, null)).toBe('home')
    })

    it('resolves nothing from a frame where no player carries a side', () => {
      const ball = makeBall(0, 0)
      const players: PlayerPosition[] = [
        { teamId: 'Unknown', playerId: 'U1', side: null, x: 1, y: 0 },
        { teamId: 'Unknown', playerId: 'U2', side: null, x: 2, y: 0 },
      ]
      const frame = makeFrame(players, ball)
      expect(detectAttackingTeam(frame, ball, null)).toBeNull()
      // With a previous frame to invert, that chain still applies.
      expect(detectAttackingTeam(frame, ball, 'home')).toBe('away')
    })
  })

  describe('computeMarking', () => {
    it('returns null when attacking team cannot be determined', () => {
      const frame = makeFrame([])
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, null, null, null)
      expect(result).toBeNull()
    })

    it('returns null when fewer than 2 attackers', () => {
      const frame = makeFrame(
        [
          makePlayer('Home', 'H1', -50, 0),
          makePlayer('Home', 'H2', 10, 0), // only 1 non-GK attacker
          makePlayer('Away', 'A1', 50, 0),
          makePlayer('Away', 'A2', 20, 0),
        ],
        null,
        { team_possession: 'home' }
      )
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, null, 'H1', 'A1')
      expect(result).toBeNull()
    })

    it('excludes goalkeepers from assignment', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)

      expect(result).not.toBeNull()
      // No assignment should reference GK IDs
      for (const a of result!.assignments) {
        expect(a.defenderId).not.toBe(awayGkId)
        expect(a.attackerId).not.toBe(homeGkId)
      }
    })

    // ── Three-state `side` ──────────────────────────────────────────────

    it('leaves players with no side out of defenders and attackers', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const baseline = computeMarking(
        frame,
        createInitialMarkingState(),
        ball,
        homeGkId,
        awayGkId
      ).result

      // Same frame plus three unattributed bodies dropped into the defensive
      // third, where the boolean form would have enlisted them as away
      // defenders and handed them marking assignments.
      const withUnknown = makeFrame(
        [
          ...frame.players,
          { teamId: 'Unknown', playerId: 'U1', side: null, x: 26, y: 8 },
          { teamId: 'Unknown', playerId: 'U2', side: null, x: 31, y: -4 },
          { teamId: 'Unknown', playerId: 'U3', side: null, x: 22, y: -13 },
        ],
        ball,
        { team_possession: 'home' }
      )
      const withUnknownResult = computeMarking(
        withUnknown,
        createInitialMarkingState(),
        ball,
        homeGkId,
        awayGkId
      ).result

      expect(withUnknownResult).not.toBeNull()
      const ids = withUnknownResult!.assignments.map(a => a.defenderId)
      expect(ids).not.toContain('U1')
      expect(ids).not.toContain('U2')
      expect(ids).not.toContain('U3')
      const markedAttackers = withUnknownResult!.assignments
        .map(a => a.attackerId)
        .filter((id): id is string => id !== null)
      expect(markedAttackers).not.toContain('U1')
      expect(markedAttackers).not.toContain('U2')
      expect(markedAttackers).not.toContain('U3')
      // The two teams' own assignments are untouched by the extra bodies.
      expect(withUnknownResult!.assignments).toEqual(baseline!.assignments)
    })

    it('renders nothing when no player carries a side, keeping hysteresis', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const sideless = makeFrame(
        frame.players.map(p => ({ ...p, side: null })),
        ball
        // No `team_possession` either: nothing in the frame says who is who.
      )
      const state = createInitialMarkingState()
      state.confirmedDefendingTeam = 'away'
      state.lastDefendingTeam = 'away'

      const { result, nextState } = computeMarking(
        sideless,
        state,
        ball,
        homeGkId,
        awayGkId
      )
      expect(result).toBeNull()
      // The confirmed team survives the dropout so a later frame does not
      // have to cold-start the hysteresis.
      expect(nextState.confirmedDefendingTeam).toBe('away')
    })

    it('correctly identifies defending and attacking teams', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)

      expect(result).not.toBeNull()
      expect(result!.attackingTeamId).toBe('home')
      expect(result!.defendingTeamId).toBe('away')
    })

    it('assigns man-marking for close + goal-side defenders after warming up', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()

      // We need to build up velocity history, so run multiple frames
      // with the same positions to establish stable distance
      let state = createInitialMarkingState()
      for (let i = 0; i < 5; i++) {
        const r = computeMarking(frame, state, ball, homeGkId, awayGkId)
        state = r.nextState
      }

      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)
      expect(result).not.toBeNull()

      // A2, A3, A4 should all be assigned to an attacker (man or zonal)
      const assigned = result!.assignments.filter(a => a.attackerId !== null)
      expect(assigned.length).toBeGreaterThanOrEqual(3)

      // The extra defender A5 should ideally be free
      const a5 = result!.assignments.find(a => a.defenderId === 'A5')
      expect(a5).toBeDefined()
    })

    it('allows dummy assignment (defender → null) for extra defenders', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      // 4 defenders vs 3 attackers → at least one should get null
      let state = createInitialMarkingState()
      for (let i = 0; i < 5; i++) {
        const r = computeMarking(frame, state, ball, homeGkId, awayGkId)
        state = r.nextState
      }

      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)
      expect(result).not.toBeNull()

      // At least one defender should have no attacker (free)
      const freeCount = result!.assignments.filter(
        a => a.type === 'free'
      ).length
      expect(freeCount).toBeGreaterThanOrEqual(1)
    })

    it('detects zonal marking when defenders are stationary', () => {
      const { frame, ball, homeGkId, awayGkId } = zonalScenario()
      let state = createInitialMarkingState()

      // Run multiple frames with identical positions to establish stability
      for (let i = 0; i < 5; i++) {
        const r = computeMarking(frame, state, ball, homeGkId, awayGkId)
        state = r.nextState
      }

      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)
      expect(result).not.toBeNull()

      // Home defenders should NOT be classified as man-marking (they're far)
      const manCount = result!.assignments.filter(a => a.type === 'man').length
      // In this scenario, defenders are 15-20m from attackers
      // So man-marking should be unlikely
      expect(manCount).toBeLessThanOrEqual(1)
    })

    it('classifies tight, goal-side, stable coverage as man-marking', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      let state = createInitialMarkingState()
      for (let i = 0; i < 6; i++) {
        state = computeMarking(frame, state, ball, homeGkId, awayGkId).nextState
      }
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)
      // A2 is 3m, goal-side and stable → tight man-marking (even though static).
      const a2 = result!.assignments.find(a => a.defenderId === 'A2')
      expect(a2?.type).toBe('man')
    })

    it('does not call loose static coverage man-marking (no mirroring)', () => {
      const homeGkId = 'H1'
      const awayGkId = 'A1'
      const ball = makeBall(20, 0)
      const players = [
        makePlayer('Home', 'H1', -50, 0),
        makePlayer('Home', 'H2', 25, 10),
        makePlayer('Home', 'H3', 30, -20),
        makePlayer('Away', 'A1', 50, 0),
        makePlayer('Away', 'A2', 31, 10), // 6m goal-side of H2, stationary
        makePlayer('Away', 'A3', 36, -20),
      ]
      const frame = makeFrame(players, ball, { team_possession: 'home' })
      let state = createInitialMarkingState()
      for (let i = 0; i < 6; i++) {
        state = computeMarking(frame, state, ball, homeGkId, awayGkId).nextState
      }
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)
      const a2 = result!.assignments.find(a => a.defenderId === 'A2')
      // 6m + static (not mirroring) is structural cover, not man-marking.
      expect(a2?.type).not.toBe('man')
    })

    it('classifies loose coverage as man when the defender mirrors movement', () => {
      const homeGkId = 'H1'
      const awayGkId = 'A1'
      let state = createInitialMarkingState()
      let result = null
      for (let i = 0; i < 7; i++) {
        const shift = i * 0.3 // both attacker and marker translate together
        const ball = makeBall(20 + shift, 0)
        const players = [
          makePlayer('Home', 'H1', -50, 0),
          makePlayer('Home', 'H2', 25 + shift, 10), // attacker moving +x
          makePlayer('Home', 'H3', 28 + shift, -20),
          makePlayer('Away', 'A1', 50, 0),
          makePlayer('Away', 'A2', 30 + shift, 10), // 5m goal-side, mirrors H2
          makePlayer('Away', 'A3', 33 + shift, -20),
        ]
        const frame = makeFrame(players, ball, { team_possession: 'home' })
        const r = computeMarking(frame, state, ball, homeGkId, awayGkId)
        state = r.nextState
        result = r.result
      }
      const a2 = result!.assignments.find(a => a.defenderId === 'A2')
      expect(a2?.type).toBe('man')
    })

    it('frees a defender with no attacker within coverage range', () => {
      const homeGkId = 'H1'
      const awayGkId = 'A1'
      const ball = makeBall(20, 0)
      const players = [
        makePlayer('Home', 'H1', -50, 0),
        makePlayer('Home', 'H2', 25, 10),
        makePlayer('Home', 'H3', 28, -5),
        makePlayer('Away', 'A1', 50, 0),
        makePlayer('Away', 'A2', 27, 10), // marks H2
        makePlayer('Away', 'A3', 30, -5), // marks H3
        makePlayer('Away', 'A4', -5, 0), // >30m from any attacker → free
      ]
      const frame = makeFrame(players, ball, { team_possession: 'home' })
      let state = createInitialMarkingState()
      for (let i = 0; i < 6; i++) {
        state = computeMarking(frame, state, ball, homeGkId, awayGkId).nextState
      }
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)
      const a4 = result!.assignments.find(a => a.defenderId === 'A4')
      expect(a4?.type).toBe('free')
      expect(a4?.attackerId).toBeNull()
    })

    it('updates nextState with temporal smoothing data', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const state = createInitialMarkingState()
      const { nextState } = computeMarking(
        frame,
        state,
        ball,
        homeGkId,
        awayGkId
      )

      expect(nextState.lastDefendingTeam).toBe('away')
      expect(nextState.lastStableResult).not.toBeNull()
      expect(nextState.candidateAssignments.size).toBeGreaterThan(0)
      expect(nextState.prevPositions.size).toBeGreaterThan(0)
      expect(nextState.prevDistances.size).toBeGreaterThan(0)
    })

    it('temporal smoothing: new assignment needs persistence frames', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      let state = createInitialMarkingState()

      // Run 2 frames to let classification stabilize to 'man'
      const r1 = computeMarking(frame, state, ball, homeGkId, awayGkId)
      const r2 = computeMarking(frame, r1.nextState, ball, homeGkId, awayGkId)
      state = r2.nextState

      // A2 should just have transitioned to 'man' with count 1
      expect(state.candidateAssignments.get('A2')?.count).toBe(1)

      // Run next frame (same data)
      const r3 = computeMarking(frame, state, ball, homeGkId, awayGkId)
      state = r3.nextState

      // A2's count should increment to 2
      expect(state.candidateAssignments.get('A2')?.count).toBe(2)
    })

    it('handles frames with no ball gracefully', () => {
      const homeGkId = 'H1'
      const awayGkId = 'A1'

      const players = [
        makePlayer('Home', 'H1', -50, 0),
        makePlayer('Home', 'H2', 20, 10),
        makePlayer('Home', 'H3', 25, -5),
        makePlayer('Away', 'A1', 50, 0),
        makePlayer('Away', 'A2', 23, 10),
        makePlayer('Away', 'A3', 28, -5),
      ]

      const frame = makeFrame(players, null, { team_possession: 'home' })
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, null, homeGkId, awayGkId)

      // Should still produce assignments even without ball
      expect(result).not.toBeNull()
      expect(result!.assignments.length).toBe(2) // 2 away defenders (excl GK)
    })

    it('produces correct distances between defender and attacker', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)

      expect(result).not.toBeNull()
      for (const a of result!.assignments) {
        if (a.attackerId !== null) {
          expect(a.distance).toBeGreaterThan(0)
          expect(a.distance).toBeLessThan(100)
          expect(Number.isFinite(a.distance)).toBe(true)
        } else {
          expect(a.distance).toBe(Infinity)
        }
      }
    })

    it('confidence values are between 0 and 1', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const state = createInitialMarkingState()
      const { result } = computeMarking(frame, state, ball, homeGkId, awayGkId)

      expect(result).not.toBeNull()
      for (const a of result!.assignments) {
        expect(a.confidence).toBeGreaterThanOrEqual(0)
        expect(a.confidence).toBeLessThanOrEqual(1)
      }
    })

    it('does not flip the defending team on a brief detection blip (hysteresis)', () => {
      const homeGkId = 'H1'
      const awayGkId = 'A1'
      const ball = makeBall(20, 0)
      const players = [
        makePlayer('Home', 'H1', -50, 0), // GK
        makePlayer('Home', 'H2', 25, 10),
        makePlayer('Home', 'H3', 30, -5),
        makePlayer('Home', 'H4', 20, -15),
        makePlayer('Away', 'A1', 50, 0), // GK
        makePlayer('Away', 'A2', 28, 10),
        makePlayer('Away', 'A3', 33, -5),
        makePlayer('Away', 'A4', 23, -15),
      ]
      const frameHome = makeFrame(players, ball, { team_possession: 'home' })
      const frameAway = makeFrame(players, ball, { team_possession: 'away' })

      // Establish a confirmed defending team of 'away' (home has possession).
      let state = createInitialMarkingState()
      for (let i = 0; i < 3; i++) {
        state = computeMarking(
          frameHome,
          state,
          ball,
          homeGkId,
          awayGkId
        ).nextState
      }
      expect(state.confirmedDefendingTeam).toBe('away')

      // A few noisy frames flipping possession should NOT switch the role.
      for (let i = 0; i < 4; i++) {
        const r = computeMarking(frameAway, state, ball, homeGkId, awayGkId)
        state = r.nextState
        expect(r.result?.defendingTeamId).toBe('away')
      }

      // Sustained switch (>= TEAM_SWITCH_FRAMES total) finally flips it.
      const r5 = computeMarking(frameAway, state, ball, homeGkId, awayGkId)
      expect(r5.result?.defendingTeamId).toBe('home')
      expect(r5.nextState.confirmedDefendingTeam).toBe('home')
    })

    it('preserves lastDefendingTeam for future fallback', () => {
      const { frame, ball, homeGkId, awayGkId } = manMarkingScenario()
      const state = createInitialMarkingState()
      const { nextState } = computeMarking(
        frame,
        state,
        ball,
        homeGkId,
        awayGkId
      )
      expect(nextState.lastDefendingTeam).toBe('away')

      // Now create a frame without possession info
      const frame2 = makeFrame(frame.players, ball)
      const { result } = computeMarking(
        frame2,
        nextState,
        ball,
        homeGkId,
        awayGkId
      )

      // Should use fallback: invert 'away' → attacking = 'home'
      expect(result).not.toBeNull()
      expect(result!.attackingTeamId).toBe('home')
    })
  })

  describe('createInitialMarkingState', () => {
    it('creates a valid initial state', () => {
      const state = createInitialMarkingState()
      expect(state.lastStableResult).toBeNull()
      expect(state.candidateAssignments.size).toBe(0)
      expect(state.lastDefendingTeam).toBeNull()
      expect(state.prevPositions.size).toBe(0)
      expect(state.prevDistances.size).toBe(0)
    })
  })

  describe('computeDeadBallOpacity', () => {
    const makeMockFrame = (
      id: number,
      time: number,
      status: string
    ): TrackingFrame => {
      return {
        frameId: id,
        timestamp: time,
        players: [],
        ball: { x: 0, y: 0, z: null },
        ball_status: status,
      } as unknown as TrackingFrame
    }

    it('returns 1.0 when the ball is alive', () => {
      const current = makeMockFrame(1, 10.0, 'alive')
      const opacity = computeDeadBallOpacity([current], current)
      expect(opacity).toBe(1.0)
    })

    it('fades out smoothly over 1.0s after ball goes dead', () => {
      const f1 = makeMockFrame(1, 10.0, 'alive')
      const f2 = makeMockFrame(2, 10.2, 'dead') // 0.2s elapsed
      const f3 = makeMockFrame(3, 10.8, 'dead') // 0.8s elapsed
      const f4 = makeMockFrame(4, 11.5, 'dead') // 1.5s elapsed (fully faded)
      const frames = [f1, f2, f3, f4]

      expect(computeDeadBallOpacity(frames, f2)).toBeCloseTo(0.8, 5)
      expect(computeDeadBallOpacity(frames, f3)).toBeCloseTo(0.2, 5)
      expect(computeDeadBallOpacity(frames, f4)).toBe(0.0)
    })

    it('shows and fades in during the last 2-3 seconds of dead-ball', () => {
      // Dead ball period restarts (alive) at t = 20.0
      const f1 = makeMockFrame(1, 15.0, 'dead') // 5s remaining -> opacity = 0
      const f2 = makeMockFrame(2, 17.5, 'dead') // 2.5s remaining -> opacity = 0.5 (linear fade)
      const f3 = makeMockFrame(3, 18.5, 'dead') // 1.5s remaining -> opacity = 1.0
      const f4 = makeMockFrame(4, 20.0, 'alive')
      const frames = [f1, f2, f3, f4]

      expect(computeDeadBallOpacity(frames, f1)).toBe(0.0)
      expect(computeDeadBallOpacity(frames, f2)).toBeCloseTo(0.5, 5)
      expect(computeDeadBallOpacity(frames, f3)).toBe(1.0)
    })

    it('correctly handles overlap between fade-out and fade-in in short dead-ball periods', () => {
      // Dead ball period starts at 10.0 and restarts at 11.5 (only 1.5 seconds total dead time)
      const f1 = makeMockFrame(1, 10.0, 'alive')
      const f2 = makeMockFrame(2, 10.5, 'dead') // elapsed 0.5s (fade-out = 0.5), remaining 1.0s (fade-in = 1.0) -> max = 1.0
      const f3 = makeMockFrame(3, 11.5, 'alive')
      const frames = [f1, f2, f3]

      expect(computeDeadBallOpacity(frames, f2)).toBe(1.0)
    })
  })
})
