/**
 * Dynamic Marking Network — defensive attention / proximity-based heuristic.
 *
 * Estimates which attacker each defender is most likely attending to. This is a
 * deterministic spatial/kinematic heuristic, NOT true tactical responsibility
 * inference.
 *
 * Pipeline per frame:
 *   1. Determine attacking/defending teams via possession fallback chain
 *   2. Exclude goalkeepers
 *   3. Build cost matrix with dummy null-attacker columns (avoids forced links)
 *   4. Hungarian assignment (reuses solveAssignment from formation.ts)
 *   5. Classify each defender: man / zonal / free
 *   6. Temporal smoothing via MarkingState (3-frame persistence)
 *
 * Classification rules:
 *   - Man:   goal-side + distance stable, and either tight (≤ TIGHT_MARK_DISTANCE)
 *            or actively mirroring the attacker's movement within MAN_DISTANCE_MAX
 *   - Zonal: holds a zone (low displacement), goal-side, not mirroring a runner
 *   - Free:  assigned to null, or no attacker within ZONAL_COVER_MAX
 */

import type {
  TrackingFrame,
  PlayerPosition,
  BallPosition,
  TeamSide,
} from '@/shared/types/tracking'
import { solveAssignment } from './formation'
import { gkIdForSide, isGoalkeeper } from './goalkeeper'

// ── Types ────────────────────────────────────────────────────────────────────

export type MarkingType = 'man' | 'zonal' | 'free'

export interface MarkingAssignment {
  defenderId: string
  defenderTeamId: string
  attackerId: string | null // null for free/covering
  attackerTeamId: string | null
  type: MarkingType
  distance: number // meters between defender and attacker (Infinity for free)
  confidence: number // 0–1 quality of the assignment
  /** Pixel-space positions for rendering (set externally by PitchCanvas). */
  defenderX: number
  defenderY: number
  attackerX: number
  attackerY: number
}

export interface MarkingResult {
  assignments: MarkingAssignment[]
  defendingTeamId: string
  attackingTeamId: string
}

/**
 * Persistent state carried across frames for temporal smoothing.
 * Stored in a React ref, never in Zustand (per-frame mutation).
 */
export interface MarkingState {
  lastStableResult: MarkingResult | null
  /** Per-defender candidate tracking for hysteresis / persistence. */
  candidateAssignments: Map<
    string,
    {
      attackerId: string | null
      type: MarkingType
      count: number // consecutive frames with this assignment
    }
  >
  /** Fallback defending team when possession data is missing. */
  lastDefendingTeam: TeamSide | null
  /**
   * Smoothed defending team actually used for rendering. Only switches after a
   * different detection persists for {@link TEAM_SWITCH_FRAMES} consecutive
   * frames (team-level hysteresis), so a single noisy frame cannot flip roles.
   */
  confirmedDefendingTeam: TeamSide | null
  /** Candidate defending team that differs from the confirmed one. */
  pendingDefendingTeam: TeamSide | null
  /** Consecutive frames the pending team has been detected. */
  pendingDefendingCount: number
  /** Previous-frame positions for velocity / distance-change computation. */
  prevPositions: Map<string, { x: number; y: number }>
  /** Previous-frame inter-player distances for distance stability. */
  prevDistances: Map<string, number> // key = `${defId}→${atkId}`
}

export function createInitialMarkingState(): MarkingState {
  return {
    lastStableResult: null,
    candidateAssignments: new Map(),
    lastDefendingTeam: null,
    confirmedDefendingTeam: null,
    pendingDefendingTeam: null,
    pendingDefendingCount: 0,
    prevPositions: new Map(),
    prevDistances: new Map(),
  }
}

// ── Constants / thresholds ───────────────────────────────────────────────────

/**
 * Cost of the dummy "free" column, normalised to the real-cost range `[0,1]`.
 * A defender whose best attacker pairing scores worse than this prefers to go
 * free, so genuinely-detached defenders are freed without exhausting the pool.
 */
const FREE_COST = 0.7

/** Tight man-marking distance (m): a glued marker, man even when static. */
const TIGHT_MARK_DISTANCE = 4

/** Maximum distance (m) within which a defender *can* be man-marking. */
const MAN_DISTANCE_MAX = 7

/** Max lateral (cross-pitch) offset (m) for a defender to count as goal-side cover. */
const MAN_LATERAL_MAX = 4

/**
 * Minimum goal-side depth (m): how far the defender is between the attacker and
 * its own goal. Slightly negative tolerates a defender level with the attacker.
 */
const MAN_GOALSIDE_MIN_DEPTH = -0.5

/**
 * Mirroring gate (per-data-frame displacement, m). The attacker must be moving
 * (`MOVE_MIN`) and the defender's velocity must closely match it (`MIRROR_REL_MAX`)
 * for loose coverage to count as active man-marking.
 */
const MOVE_MIN = 0.05
const MIRROR_REL_MAX = 0.25

/** Beyond this distance (m) a defender has no attacker to mark → free. */
const ZONAL_COVER_MAX = 18

/** Maximum distance change (m) between consecutive frames to count as stable. */
const MAN_DIST_STABILITY_MAX = 1.5

/** Maximum position variance (m) over the smoothing window to classify zonal. */
// (Position variance is approximated by recent single-frame displacement.)
const ZONAL_DISPLACEMENT_MAX = 2.0

/** Consecutive frames before a candidate assignment becomes stable. */
const PERSISTENCE_FRAMES = 3

/**
 * Consecutive frames a *different* defending team must be detected before the
 * confirmed (rendered) defending team is allowed to switch. Team-role flips are
 * high-impact (every dot's overlay changes), so this is stricter than the
 * per-defender persistence above.
 */
const TEAM_SWITCH_FRAMES = 5

/**
 * Minimum gap (m) between the closest opponent and the closest team-mate to the
 * ball before ball-proximity alone is trusted to assign possession. Below this,
 * the contest is ambiguous and we fall back to a K-nearest majority vote.
 */
const BALL_PROXIMITY_MARGIN = 1.5

/** Number of nearest players used for the majority-vote tiebreak. */
const BALL_PROXIMITY_K = 3

/** Crowding: players-per-m² in penalty box above which we raise thresholds. */
const CROWDING_THRESHOLD = 0.015 // ~6 players / 402 m²

/** Penalty box dimensions (half-pitch, one side). */
const PENALTY_BOX_DEPTH = 16.5
const PENALTY_BOX_WIDTH = 40.32
const PENALTY_BOX_AREA = PENALTY_BOX_DEPTH * PENALTY_BOX_WIDTH // ~665 m²

// ── Scoring weights ──────────────────────────────────────────────────────────

const W_PROXIMITY = 0.35
const W_GOALSIDE = 0.25
const W_VELOCITY = 0.2
const W_BALLSIDE = 0.1
const W_DIST_STABILITY = 0.1

// ── Helpers ──────────────────────────────────────────────────────────────────

function euclidean(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx
  const dy = ay - by
  return Math.sqrt(dx * dx + dy * dy)
}

function cosine(ax: number, ay: number, bx: number, by: number): number {
  const dot = ax * bx + ay * by
  const magA = Math.sqrt(ax * ax + ay * ay)
  const magB = Math.sqrt(bx * bx + by * by)
  if (magA < 1e-6 || magB < 1e-6) return 0
  return dot / (magA * magB)
}

/** Safe read of a typed-array element (collapses `number | undefined`). */
function num(v: number | undefined): number {
  return v ?? 0
}

// ── Possession detection (fallback chain) ────────────────────────────────────

/**
 * Read a loose provider attribute off a frame as a lowercased string.
 *
 * These keys are not on `TrackingFrame` — they ride along from whatever CSV or
 * provider bundle was imported, so the value is `unknown` and a malformed row
 * can put a number or an object there. `as string` followed by `.toLowerCase()`
 * would throw, and both call sites below run *before* the caller's try/catch
 * (`PitchCanvas.tsx`), so the exception escapes into Konva's global animation
 * loop and stops every overlay in the window. `isFrameDead` in `formation.ts`
 * already guards the same read this way.
 */
function looseAttr(
  frame: TrackingFrame,
  keys: readonly string[]
): string | null {
  const raw = frame as unknown as Record<string, unknown>
  for (const key of keys) {
    const value = raw[key]
    if (typeof value === 'string') return value.toLowerCase().trim()
  }
  return null
}

const POSSESSION_KEYS = [
  'team_possession',
  'ball_possession',
  'possession',
] as const
const BALL_STATUS_KEYS = ['ball_status', 'ballStatus', 'status'] as const

/**
 * Determine which team is attacking (has possession) on this frame.
 *
 * Fallback chain:
 *   1. `team_possession` attribute from tracking CSV
 *   2. Nearest player to ball → that player's team is attacking
 *   3. Previous frame's defending team (inverted)
 *   4. null → no overlay rendered
 */
export function detectAttackingTeam(
  frame: TrackingFrame,
  ball: BallPosition | null,
  lastDefendingTeam: TeamSide | null
): TeamSide | null {
  // 1. Explicit possession attribute
  const lower = looseAttr(frame, POSSESSION_KEYS)
  if (lower) {
    if (lower === 'home' || lower === '0') return 'home'
    if (lower === 'away' || lower === '1') return 'away'
  }

  // 2. Ball proximity → possession by distance margin, K-nearest as tiebreak.
  //    A single closest player is too noisy when the ball is contested: the
  //    nearest player can flip teams frame-to-frame, swapping all roles. We
  //    only trust proximity when one team is clearly closer; otherwise we vote.
  //
  //    Players the dataset never attributed to a side (`side === null`) are
  //    dropped from both the margin and the vote. Reading them as "not home"
  //    handed the ball to the away team whenever an unattributed player was
  //    nearest — and on a dataset with no roster at all, every frame voted
  //    away and the whole overlay rendered against the wrong team.
  if (ball && frame.players.length > 0) {
    const distances = frame.players
      .filter(p => p.side !== null)
      .map(p => ({
        side: p.side,
        d: euclidean(p.x, p.y, ball.x, ball.y),
      }))

    let homeMin = Infinity
    let awayMin = Infinity
    for (const e of distances) {
      if (e.side === 'home') homeMin = Math.min(homeMin, e.d)
      else awayMin = Math.min(awayMin, e.d)
    }

    // Neither side present (nothing in the frame carries one) → fall through
    // to the previous-frame chain rather than inventing an answer.
    if (homeMin !== Infinity || awayMin !== Infinity) {
      // Only one team present near the ball → trivially theirs.
      if (homeMin === Infinity) return 'away'
      if (awayMin === Infinity) return 'home'

      const nearestTeam = homeMin <= awayMin ? 'home' : 'away'
      if (Math.abs(homeMin - awayMin) >= BALL_PROXIMITY_MARGIN) {
        return nearestTeam
      }

      // Ambiguous contest → majority vote over the K nearest players.
      distances.sort((a, b) => a.d - b.d)
      const k = Math.min(BALL_PROXIMITY_K, distances.length)
      let homeVotes = 0
      let awayVotes = 0
      for (let i = 0; i < k; i++) {
        if (distances[i]?.side === 'home') homeVotes++
        else awayVotes++
      }
      if (homeVotes !== awayVotes) {
        return homeVotes > awayVotes ? 'home' : 'away'
      }
      // Still tied → defer to previous-frame fallback below.
    }
  }

  // 3. Invert previous defending team
  if (lastDefendingTeam === 'home') return 'away'
  if (lastDefendingTeam === 'away') return 'home'

  // 4. Unknown
  return null
}

// ── Crowding index ───────────────────────────────────────────────────────────

/**
 * Compute a crowding index for the penalty box closest to the defending team's
 * goal. High crowding (set pieces) raises man-marking thresholds.
 */
function computeCrowdingIndex(
  players: PlayerPosition[],
  defendingIsHome: boolean
): number {
  // Home defends toward -x (own goal at x ≈ -52.5), away toward +x, so these
  // bounds already are the defending team's own penalty box — the goal side is
  // encoded in the box selection and needs no separate goal coordinate.
  const boxXMin = defendingIsHome ? -52.5 : 52.5 - PENALTY_BOX_DEPTH
  const boxXMax = defendingIsHome ? -52.5 + PENALTY_BOX_DEPTH : 52.5
  const boxYMin = -PENALTY_BOX_WIDTH / 2
  const boxYMax = PENALTY_BOX_WIDTH / 2

  let count = 0
  for (const p of players) {
    if (p.x >= boxXMin && p.x <= boxXMax && p.y >= boxYMin && p.y <= boxYMax) {
      count++
    }
  }
  return count / PENALTY_BOX_AREA
}

// ── Core algorithm ───────────────────────────────────────────────────────────

export function computeMarking(
  frame: TrackingFrame,
  state: MarkingState,
  ball: BallPosition | null,
  homeGkId: string | null,
  awayGkId: string | null
): { result: MarkingResult | null; nextState: MarkingState } {
  // ── 1. Determine attacking / defending teams (with team-level hysteresis) ─
  const detectedAttacking = detectAttackingTeam(
    frame,
    ball,
    state.lastDefendingTeam
  )
  if (!detectedAttacking) {
    // Can't determine this frame — keep the confirmed team for next frame so a
    // momentary dropout doesn't reset the hysteresis state.
    return {
      result: null,
      nextState: {
        ...state,
        pendingDefendingTeam: null,
        pendingDefendingCount: 0,
      },
    }
  }
  const detectedDefending = detectedAttacking === 'home' ? 'away' : 'home'

  // Apply hysteresis: a new defending team must persist for TEAM_SWITCH_FRAMES
  // consecutive frames before we actually switch the rendered roles.
  let confirmedDefendingTeam = state.confirmedDefendingTeam
  let pendingDefendingTeam = state.pendingDefendingTeam
  let pendingDefendingCount = state.pendingDefendingCount

  if (confirmedDefendingTeam === null) {
    // Cold start — accept the first detection immediately.
    confirmedDefendingTeam = detectedDefending
    pendingDefendingTeam = null
    pendingDefendingCount = 0
  } else if (detectedDefending === confirmedDefendingTeam) {
    // Detection agrees with the confirmed team — clear any pending switch.
    pendingDefendingTeam = null
    pendingDefendingCount = 0
  } else {
    // Detection differs — accumulate evidence for the switch.
    pendingDefendingCount =
      pendingDefendingTeam === detectedDefending ? pendingDefendingCount + 1 : 1
    pendingDefendingTeam = detectedDefending
    if (pendingDefendingCount >= TEAM_SWITCH_FRAMES) {
      confirmedDefendingTeam = detectedDefending
      pendingDefendingTeam = null
      pendingDefendingCount = 0
    }
  }

  const defendingTeam = confirmedDefendingTeam
  const attackingTeam = defendingTeam === 'home' ? 'away' : 'home'
  const defendingIsHome = defendingTeam === 'home'

  // ── 2. Split players into defenders / attackers (GK excluded) ──────────
  //
  // A player the dataset never attributed to a side (`side === null`) belongs
  // to neither list. The boolean form this replaced read `null` as "not home"
  // and filed every unattributed player with the away team, so they were
  // marked, counted toward the `attackers.length < 2` gate, and drew
  // assignment lines for a team they may not be on.
  const defenders: PlayerPosition[] = []
  const attackers: PlayerPosition[] = []
  for (const p of frame.players) {
    if (p.side === null) continue
    if (
      isGoalkeeper(p.playerId, p.side, gkIdForSide(p.side, homeGkId, awayGkId))
    )
      continue

    if (p.side === defendingTeam) {
      defenders.push(p)
    } else {
      attackers.push(p)
    }
  }

  if (defenders.length === 0 || attackers.length < 2) {
    return {
      result: null,
      nextState: {
        ...state,
        lastDefendingTeam: defendingTeam,
        confirmedDefendingTeam,
        pendingDefendingTeam,
        pendingDefendingCount,
      },
    }
  }

  // ── 3. Compute velocities from previous positions ──────────────────────
  const velocities = new Map<string, { vx: number; vy: number }>()
  for (const p of [...defenders, ...attackers]) {
    const key = `${p.teamId}-${p.playerId}`
    const prev = state.prevPositions.get(key)
    if (prev) {
      velocities.set(key, { vx: p.x - prev.x, vy: p.y - prev.y })
    } else {
      velocities.set(key, { vx: 0, vy: 0 })
    }
  }

  // ── 4. Crowding index ──────────────────────────────────────────────────
  const crowding = computeCrowdingIndex(frame.players, defendingIsHome)
  const isCrowded = crowding > CROWDING_THRESHOLD
  const effectiveManDist = isCrowded ? MAN_DISTANCE_MAX * 0.6 : MAN_DISTANCE_MAX
  const effectivePersistence = isCrowded
    ? PERSISTENCE_FRAMES + 2
    : PERSISTENCE_FRAMES

  // ── 5. Build cost matrix with dummy null-attacker columns ──────────────
  // Matrix: D rows × (A + D) columns
  // Columns 0..A-1      = real attackers
  // Columns A..A+D-1    = dummy "free" slots (one per defender)
  const D = defenders.length
  const A = attackers.length
  const size = Math.max(D, A + D) // square matrix for Hungarian
  const costFlat = new Float64Array(size * size)

  // Goal direction for the defending team: `goalDir` points from the pitch
  // centre toward the defending team's own goal along x, so a defender is
  // goal-side of an attacker when `(def.x - atk.x) * goalDir > 0`.
  const goalDir = defendingIsHome ? -1 : 1

  for (let di = 0; di < D; di++) {
    const def = defenders[di]
    if (!def) continue
    const defKey = `${def.teamId}-${def.playerId}`
    const defV = velocities.get(defKey) ?? { vx: 0, vy: 0 }

    for (let ai = 0; ai < A; ai++) {
      const atk = attackers[ai]
      if (!atk) continue
      const atkKey = `${atk.teamId}-${atk.playerId}`
      const atkV = velocities.get(atkKey) ?? { vx: 0, vy: 0 }

      // Distance
      const dist = euclidean(def.x, def.y, atk.x, atk.y)
      const proxScore = Math.min(dist / 30, 1) // normalise: 0 = close, 1 = 30m+

      // Goal-side: defender between attacker and own goal, within a lateral
      // corridor. `depth` > 0 ⇒ goal-side; large `|lateral|` ⇒ wide of cover.
      const toDefX = def.x - atk.x
      const toDefY = def.y - atk.y
      const depth = (def.x - atk.x) * goalDir
      const lateral = Math.abs(def.y - atk.y)
      const depthScore = 1 - Math.max(0, Math.min(1, (depth + 2) / 12))
      const lateralScore = Math.min(lateral / 12, 1)
      const goalSideScore = 0.6 * depthScore + 0.4 * lateralScore
      // Lower goalSideScore → goal-side and laterally aligned (better cover).

      // Velocity similarity: cosine of velocity vectors
      const velSim = cosine(defV.vx, defV.vy, atkV.vx, atkV.vy)
      const velScore = 1 - Math.max(0, Math.min(1, (velSim + 1) / 2))

      // Ball-side: is defender between attacker and ball?
      let ballSideScore = 0.5 // neutral if no ball
      if (ball) {
        const toBallX = ball.x - atk.x
        const toBallY = ball.y - atk.y
        const ballSide = cosine(toBallX, toBallY, toDefX, toDefY)
        ballSideScore = 1 - Math.max(0, Math.min(1, (ballSide + 1) / 2))
      }

      // Distance stability: how much did the distance change from last frame?
      const distKey = `${def.playerId}→${atk.playerId}`
      const prevDist = state.prevDistances.get(distKey)
      let distStabilityScore = 0.5 // neutral if no history
      if (prevDist !== undefined) {
        const change = Math.abs(dist - prevDist)
        distStabilityScore = Math.min(change / 5, 1) // 0 = stable, 1 = 5m+ change
      }

      // Weighted cost
      const cost =
        W_PROXIMITY * proxScore +
        W_GOALSIDE * goalSideScore +
        W_VELOCITY * velScore +
        W_BALLSIDE * ballSideScore +
        W_DIST_STABILITY * distStabilityScore

      costFlat[di * size + ai] = cost
    }

    // Dummy "free" columns. Each defender's own free slot costs FREE_COST (on
    // the same [0,1] scale as real pairings), so a poor best-pairing loses to
    // going free. Other defenders' free slots get a large penalty so a defender
    // cannot steal another's free slot.
    for (let fi = 0; fi < D; fi++) {
      costFlat[di * size + (A + fi)] = fi === di ? FREE_COST : FREE_COST * 10
    }
  }

  // Pad remaining rows (if size > D) with zero cost
  for (let i = D; i < size; i++) {
    for (let j = 0; j < size; j++) {
      costFlat[i * size + j] = 0
    }
  }

  // ── 6. Hungarian assignment ────────────────────────────────────────────
  const assign = solveAssignment(costFlat, size)

  // ── 7. Compute current-frame distances for persistence ──────────────────
  const newDistances = new Map<string, number>()
  for (let di = 0; di < D; di++) {
    const def = defenders[di]
    if (!def) continue
    for (let ai = 0; ai < A; ai++) {
      const atk = attackers[ai]
      if (!atk) continue
      const key = `${def.playerId}→${atk.playerId}`
      newDistances.set(key, euclidean(def.x, def.y, atk.x, atk.y))
    }
  }

  // ── 8. Classify each defender ──────────────────────────────────────────
  const rawAssignments: MarkingAssignment[] = []

  for (let di = 0; di < D; di++) {
    const def = defenders[di]
    if (!def) continue
    const defKey = `${def.teamId}-${def.playerId}`
    const defV = velocities.get(defKey) ?? { vx: 0, vy: 0 }
    const assignedCol = num(assign[di])

    // Check if assigned to a real attacker or a dummy "free" slot
    if (assignedCol >= A) {
      // Assigned to dummy → free/covering
      rawAssignments.push({
        defenderId: def.playerId,
        defenderTeamId: def.teamId,
        attackerId: null,
        attackerTeamId: null,
        type: 'free',
        distance: Infinity,
        confidence: 0.6,
        defenderX: def.x,
        defenderY: def.y,
        attackerX: 0,
        attackerY: 0,
      })
      continue
    }

    const atk = attackers[assignedCol]
    if (!atk) {
      rawAssignments.push({
        defenderId: def.playerId,
        defenderTeamId: def.teamId,
        attackerId: null,
        attackerTeamId: null,
        type: 'free',
        distance: Infinity,
        confidence: 0.5,
        defenderX: def.x,
        defenderY: def.y,
        attackerX: 0,
        attackerY: 0,
      })
      continue
    }

    const atkKey = `${atk.teamId}-${atk.playerId}`
    const atkV = velocities.get(atkKey) ?? { vx: 0, vy: 0 }
    const dist = euclidean(def.x, def.y, atk.x, atk.y)

    // Goal-side geometry: depth between attacker and own goal + lateral offset.
    const depth = (def.x - atk.x) * goalDir
    const lateral = Math.abs(def.y - atk.y)
    const isGoalSide =
      depth > MAN_GOALSIDE_MIN_DEPTH && lateral < MAN_LATERAL_MAX

    // Mirroring: attacker is moving and the defender shadows that movement.
    const atkSpeed = Math.hypot(atkV.vx, atkV.vy)
    const relSpeed = euclidean(defV.vx, defV.vy, atkV.vx, atkV.vy)
    const velSim = cosine(defV.vx, defV.vy, atkV.vx, atkV.vy)
    const isMirroring = atkSpeed > MOVE_MIN && relSpeed < MIRROR_REL_MAX

    // Distance stability
    const distKey = `${def.playerId}→${atk.playerId}`
    const prevDist = state.prevDistances.get(distKey)
    const distChange =
      prevDist !== undefined ? Math.abs(dist - prevDist) : Infinity

    // Defender displacement (proxy for zone stability)
    const prevPos = state.prevPositions.get(defKey)
    const defDisplacement = prevPos
      ? euclidean(def.x, def.y, prevPos.x, prevPos.y)
      : 0

    // ── Classification ──────────────────────────────────────────────────
    let type: MarkingType
    let confidence: number

    const isTight = dist <= TIGHT_MARK_DISTANCE
    const isClose = dist <= effectiveManDist
    const isDistStable = distChange < MAN_DIST_STABILITY_MAX

    if (dist > ZONAL_COVER_MAX) {
      // No attacker within reach ⇒ spare/covering defender.
      type = 'free'
      confidence = 0.4
    } else if (
      isClose &&
      isGoalSide &&
      isDistStable &&
      // Tight + goal-side is man even when static (a glued marker); looser
      // coverage only counts when the defender actively mirrors the attacker.
      (isTight || isMirroring)
    ) {
      type = 'man'
      confidence = Math.min(
        1,
        0.4 * (1 - dist / effectiveManDist) +
          0.25 * (1 - Math.min(lateral, MAN_LATERAL_MAX) / MAN_LATERAL_MAX) +
          0.2 * (isMirroring ? 1 : Math.max(0, velSim)) +
          0.15 * (isDistStable ? 1 : 0)
      )
    } else if (defDisplacement < ZONAL_DISPLACEMENT_MAX && isGoalSide) {
      // Zonal: defender holds a space, structurally goal-side but not actively
      // tracking this attacker's movement.
      type = 'zonal'
      confidence = Math.min(
        1,
        0.35 * (1 - defDisplacement / ZONAL_DISPLACEMENT_MAX) +
          0.3 * (1 - Math.min(dist, ZONAL_COVER_MAX) / ZONAL_COVER_MAX) +
          0.2 * (1 - Math.min(lateral, 12) / 12) +
          0.15 * (isMirroring ? 0 : 1) // NOT tracking attacker ⇒ zonal
      )
    } else {
      type = 'free'
      confidence = 0.4
    }

    rawAssignments.push({
      defenderId: def.playerId,
      defenderTeamId: def.teamId,
      attackerId: atk.playerId,
      attackerTeamId: atk.teamId,
      type,
      distance: dist,
      confidence,
      defenderX: def.x,
      defenderY: def.y,
      attackerX: atk.x,
      attackerY: atk.y,
    })
  }

  // ── 9. Temporal smoothing ──────────────────────────────────────────────
  const nextCandidates = new Map<
    string,
    { attackerId: string | null; type: MarkingType; count: number }
  >()
  const smoothedAssignments: MarkingAssignment[] = []

  for (const a of rawAssignments) {
    const prev = state.candidateAssignments.get(a.defenderId)
    const sameAsCandidate =
      prev && prev.attackerId === a.attackerId && prev.type === a.type

    if (sameAsCandidate) {
      const newCount = prev.count + 1
      nextCandidates.set(a.defenderId, {
        attackerId: a.attackerId,
        type: a.type,
        count: newCount,
      })

      if (newCount >= effectivePersistence) {
        // Promoted to stable
        smoothedAssignments.push(a)
      } else {
        // Not yet stable — use previous stable result if available
        const prevStable = state.lastStableResult?.assignments.find(
          sa => sa.defenderId === a.defenderId
        )
        smoothedAssignments.push(prevStable ?? a)
      }
    } else {
      // New candidate — reset counter
      nextCandidates.set(a.defenderId, {
        attackerId: a.attackerId,
        type: a.type,
        count: 1,
      })
      // Use previous stable assignment while candidate builds up
      const prevStable = state.lastStableResult?.assignments.find(
        sa => sa.defenderId === a.defenderId
      )
      smoothedAssignments.push(prevStable ?? a)
    }
  }

  // ── 10. Build result & update state ────────────────────────────────────
  const result: MarkingResult = {
    assignments: smoothedAssignments,
    defendingTeamId: defendingTeam,
    attackingTeamId: attackingTeam,
  }

  // Update prev positions for next frame velocity computation
  const newPositions = new Map<string, { x: number; y: number }>()
  for (const p of frame.players) {
    newPositions.set(`${p.teamId}-${p.playerId}`, { x: p.x, y: p.y })
  }

  const nextState: MarkingState = {
    lastStableResult: result,
    candidateAssignments: nextCandidates,
    lastDefendingTeam: defendingTeam,
    confirmedDefendingTeam,
    pendingDefendingTeam,
    pendingDefendingCount,
    prevPositions: newPositions,
    prevDistances: newDistances,
  }

  return { result, nextState }
}

/**
 * Calculates a dead-ball opacity multiplier for the marking grid.
 *
 * Requirements:
 * - Shows the grid during the last 2 seconds of a dead-ball period.
 * - Fades out the grid over 1 second after the ball goes dead.
 * - Fades in the grid from 3 seconds remaining to 2 seconds remaining before restart.
 * - Shows the grid normally (opacity = 1.0) when the ball is alive.
 */
export function computeDeadBallOpacity(
  frames: TrackingFrame[],
  currentFrame: TrackingFrame
): number {
  if (frames.length === 0) return 1.0

  const isDead = looseAttr(currentFrame, BALL_STATUS_KEYS) === 'dead'

  if (!isDead) {
    return 1.0
  }

  // 1. Find current frame index
  let currentIndex = frames.findIndex(f => f.frameId === currentFrame.frameId)
  if (currentIndex === -1) {
    let minDiff = Infinity
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]
      if (!f) continue
      const diff = Math.abs(f.timestamp - currentFrame.timestamp)
      if (diff < minDiff) {
        minDiff = diff
        currentIndex = i
      }
    }
  }

  if (currentIndex === -1) return 1.0

  // 2. Scan forward to find when play resumes (next alive frame)
  let nextAliveTimestamp: number | null = null
  for (let i = currentIndex + 1; i < frames.length; i++) {
    const f = frames[i]
    if (!f) continue
    if (looseAttr(f, BALL_STATUS_KEYS) !== 'dead') {
      nextAliveTimestamp = f.timestamp
      break
    }
  }

  // 3. Scan backward to find when play stopped (last alive frame)
  let lastAliveTimestamp: number | null = null
  for (let i = currentIndex - 1; i >= 0; i--) {
    const f = frames[i]
    if (!f) continue
    if (looseAttr(f, BALL_STATUS_KEYS) !== 'dead') {
      lastAliveTimestamp = f.timestamp
      break
    }
  }

  const currentT = currentFrame.timestamp

  // Fade out: 1.0 to 0.0 over 1 second after ball goes dead
  let opacityOut = 0.0
  if (lastAliveTimestamp !== null) {
    const elapsed = currentT - lastAliveTimestamp
    opacityOut = Math.max(0, 1.0 - elapsed)
  } else {
    opacityOut = 0.0
  }

  // Fade in: 0.0 to 1.0 between 3s and 2s remaining before next alive frame
  let opacityIn = 0.0
  if (nextAliveTimestamp !== null) {
    const remaining = nextAliveTimestamp - currentT
    if (remaining <= 2.0) {
      opacityIn = 1.0
    } else if (remaining <= 3.0) {
      opacityIn = 1.0 - (remaining - 2.0)
    }
  }

  return Math.max(opacityOut, opacityIn)
}
