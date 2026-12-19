/**
 * Formation detection from tracking data (V3: Scale-Normalised Role EM +
 * 2D Canonical Template Matching + IP/OOP Phase Separation + Hysteresis).
 *
 * Pipeline (per team, goalkeeper excluded):
 *   1. Phase & dead-ball filtering: exclude dead-ball frames, optionally split
 *      frames by possession phase (`in_possession` vs `out_of_possession`) via
 *      `detectAttackingTeam`, and normalise coordinates so own→opponent = +x.
 *   2. Scale-normalised role EM (Bialkowski et al., 2014; Shaw & Glickman, 2019):
 *      centre each frame on its centroid and normalise longitudinal/lateral
 *      spread (σx, σy) so compact low blocks and stretched presses align in a
 *      common dimensionless role space. Seed from the medoid-spread frame and
 *      refine K persistent role slots with Hungarian + anisotropic EM.
 *   3. 2D canonical template matching (Bauer et al., 2023): match the K role
 *      anchors against a curated library of 2D tactical templates via the
 *      2-Wasserstein (Hungarian) distance, inheriting both the formation label
 *      and per-role line assignments directly from 2D geometry (with 1D CKmeans
 *      fallback for non-standard team sizes).
 *   4. Temporal hysteresis: per `(side, phase)` stabilisation holds an incumbent
 *      label across brief boundary noise while switching immediately on clear
 *      tactical shifts or timeline seeks.
 */

import type {
  BallPosition,
  TeamSide,
  TrackingFrame,
} from '@/shared/types/tracking'
import { isGoalkeeper } from './goalkeeper'

/** User-selectable possession phase filter for formation detection. */
export type FormationPhaseMode =
  | 'auto'
  | 'in_possession'
  | 'out_of_possession'
  | 'all'

/** Concrete possession phase used to build a single team's formation. */
export type ResolvedFormationPhase =
  | 'in_possession'
  | 'out_of_possession'
  | 'all'

/** A single persistent role slot, averaged over the analysis window. */
export interface FormationRoleAnchor {
  /** Centred shape coordinates in metres in the normalised (own→opponent = +x) frame. */
  shapeX: number
  shapeY: number
  /** Average data coordinates (de-normalised) of this slot over the window. */
  x: number
  y: number
  /** Line index: 0 = deepest line (defence), increasing toward the attack. */
  line: number
}

export interface TeamFormation {
  teamId: string
  /**
   * Which side this formation belongs to. A formation is always built for one
   * of the two sides, so this is `TeamSide` and not `TeamSide | null` — the
   * players a dataset never attributed to a side never reach a formation.
   */
  side: TeamSide
  /** Formation label such as "4-3-3", "4-2-3-1", or "3-2-5". */
  label: string
  /** Player counts per line, from defence to attack, e.g. [4, 3, 3]. */
  lines: number[]
  /**
   * 0–1 quality estimate combining 2D template fit, role stability, and margin,
   * scaled down when less than `FULL_EVIDENCE_SEC` of play contributed.
   */
  confidence: number
  /** Effective possession phase of the frames that contributed to this shape. */
  phase: ResolvedFormationPhase
  /** Normalised 2-Wasserstein distance to the matched 2D template, if matched. */
  templateDistance?: number
  anchors: FormationRoleAnchor[]
  /** Number of sampled full frames that contributed (see `maxSamples`). */
  frameCount: number
}

export interface FormationResult {
  home: TeamFormation | null
  away: TeamFormation | null
}

export interface FormationStabilizerEntry {
  confirmed: TeamFormation
  confirmedTemplateLabel: string | null
  lastTimestamp: number
  pendingLabel: string | null
  /** Data time at which `pendingLabel` first beat the confirmed label. */
  pendingSince: number
}

/**
 * Mutable hysteresis state keyed by `${side}:${phase}` so IP and OOP formations
 * each maintain independent stability without delaying turnovers.
 */
export interface FormationStabilizerState {
  entries: Map<string, FormationStabilizerEntry>
}

export function createFormationStabilizer(): FormationStabilizerState {
  return { entries: new Map() }
}

/** Detects the formation at a video time; returns `previous` to hold it. */
export type DetectFormation = (
  videoTime: number,
  stabilizer: FormationStabilizerState,
  previous: FormationResult | null
) => FormationResult | null

/** Seconds of exported clip between two formation detections. */
const EXPORT_DETECT_INTERVAL_SEC = 2

/**
 * Formation detection for one offline export. It owns its result, hysteresis
 * and throttle, so the live panel and an export cannot change each other, and
 * exporting the same clip twice gives the same labels.
 */
export function createExportFormation(
  detect: DetectFormation
): (videoTime: number, ballDead: boolean) => FormationResult | null {
  const stabilizer = createFormationStabilizer()
  let result: FormationResult | null = null
  let detectedAt = -Infinity
  return (videoTime, ballDead) => {
    const due =
      !ballDead &&
      Math.abs(videoTime - detectedAt) >= EXPORT_DETECT_INTERVAL_SEC
    // A clip can start on a dead ball; detect anyway so the overlay has a shape
    // to fade in with before the restart.
    if (result === null || due) {
      detectedAt = videoTime
      result = detect(videoTime, stabilizer, result)
    }
    return result
  }
}

export interface FormationOptions {
  homeGkId: string | null
  awayGkId: string | null
  /** Max EM iterations for role normalisation. Default 8. */
  maxIterations?: number
  /**
   * Target number of frames fed to the solver; the window is sampled evenly
   * with an integer step, so the real count lands between this and roughly
   * twice it (799 frames at 400 gives step 1 → all 799). Default 400.
   */
  maxSamples?: number
  /** Convergence threshold for standardised template movement. Default 0.015. */
  epsilon?: number
  /** Possession phase mode. Default `'all'`. */
  phaseMode?: FormationPhaseMode
  /**
   * Data-clock timestamp at the playhead. Used by `'auto'` mode to determine
   * which team is currently in possession, by `primaryWindowHalfSec` to prefer
   * local frames before expanding, and by `stabilizer` to detect seeks.
   */
  referenceTime?: number
  /**
   * Preferred half-window (seconds) around `referenceTime`. When phase
   * filtering leaves under `FULL_EVIDENCE_SEC` of play inside the preferred
   * span, `computeFormation` expands into the full supplied `frames` slice.
   */
  primaryWindowHalfSec?: number
  /** Optional temporal hysteresis state across sequential recomputes. */
  stabilizer?: FormationStabilizerState
}

/**
 * Reads a dense numeric array element as a plain `number`. Indices are always in
 * range here, but `noUncheckedIndexedAccess` widens reads to `number | undefined`;
 * this collapses that back without non-null assertions (forbidden by lint).
 */
function num(v: number | undefined): number {
  return v ?? 0
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

// ── Frame attributes, dead-ball & possession detection ───────────────────────

/**
 * The first of `keys` present among the frame's provider attributes,
 * lowercased and trimmed. Attributes are flattened onto the frame and are
 * always strings on the wire (`HashMap<String, String>` in Rust).
 */
export function frameAttribute(
  frame: TrackingFrame,
  keys: readonly string[]
): string | null {
  // `shared/types` omits the flattened attributes; the wire type
  // (`bindings.ts` `TrackingFrame`) declares them as strings.
  const attributes = frame as unknown as Partial<Record<string, string>>
  for (const key of keys) {
    const value = attributes[key]
    if (value !== undefined) return value.toLowerCase().trim()
  }
  return null
}

export const BALL_STATUS_KEYS = ['ball_status', 'ballStatus', 'status'] as const

const POSSESSION_KEYS = [
  'team_possession',
  'ball_possession',
  'possession',
] as const

/**
 * Minimum gap (m) between the closest opponent and closest team-mate to the
 * ball before ball-proximity alone is trusted to assign possession.
 */
const BALL_PROXIMITY_MARGIN = 1.5
const BALL_PROXIMITY_K = 3

/**
 * True when the ball is out of play on this frame (`ball_status === 'dead'`),
 * alive when the status is absent. Dead frames are excluded from formation
 * averaging and suppress the overlay — players stand in non-tactical positions
 * during throw-ins, free kicks, etc.
 */
export function isFrameDead(frame: TrackingFrame): boolean {
  return frameAttribute(frame, BALL_STATUS_KEYS) === 'dead'
}

/**
 * Determine which team is attacking (has possession) on this frame.
 *
 * Fallback chain:
 *   1. `team_possession` / `ball_possession` / `possession` frame attribute
 *   2. Nearest player to ball (with margin + K-nearest tiebreak; `side === null`
 *      players are excluded so unattributed actors never bias possession)
 *   3. Previous frame's defending team (inverted)
 *   4. `null` when unknown
 */
export function detectAttackingTeam(
  frame: TrackingFrame,
  ball: BallPosition | null,
  lastDefendingTeam: TeamSide | null
): TeamSide | null {
  const lower = frameAttribute(frame, POSSESSION_KEYS)
  if (lower) {
    // TRACAB records possession as `H` / `A`, stored as delivered.
    if (lower === 'home' || lower === 'h' || lower === '0') return 'home'
    if (lower === 'away' || lower === 'a' || lower === '1') return 'away'
  }

  if (ball && frame.players.length > 0) {
    const distances: { side: TeamSide; d: number }[] = []
    for (const p of frame.players) {
      if (p.side === null) continue
      const dx = p.x - ball.x
      const dy = p.y - ball.y
      distances.push({ side: p.side, d: Math.sqrt(dx * dx + dy * dy) })
    }

    let homeMin = Infinity
    let awayMin = Infinity
    for (const e of distances) {
      if (e.side === 'home') homeMin = Math.min(homeMin, e.d)
      else awayMin = Math.min(awayMin, e.d)
    }

    if (homeMin !== Infinity || awayMin !== Infinity) {
      if (homeMin === Infinity) return 'away'
      if (awayMin === Infinity) return 'home'

      const nearestTeam: TeamSide = homeMin <= awayMin ? 'home' : 'away'
      if (Math.abs(homeMin - awayMin) >= BALL_PROXIMITY_MARGIN) {
        return nearestTeam
      }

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
    }
  }

  if (lastDefendingTeam === 'home') return 'away'
  if (lastDefendingTeam === 'away') return 'home'
  return null
}

/**
 * Annotates each frame with its inferred attacking team (`'home' | 'away' | null`)
 * in a single chronological pass.
 */
function inferFramePossessions(frames: TrackingFrame[]): (TeamSide | null)[] {
  const out = new Array<TeamSide | null>(frames.length).fill(null)
  let lastDefending: TeamSide | null = null
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    if (!f) continue
    const atk = detectAttackingTeam(f, f.ball, lastDefending)
    out[i] = atk
    if (atk === 'home') lastDefending = 'away'
    else if (atk === 'away') lastDefending = 'home'
  }
  return out
}

/**
 * Resolves the active attacking team around `referenceTime` via majority vote
 * over `[referenceTime - 2.5s, referenceTime + 1.5s]`, so brief single-frame
 * deflections do not flip IP ↔ OOP roles.
 */
function resolveActivePossession(
  frames: TrackingFrame[],
  possessions: (TeamSide | null)[],
  referenceTime: number | undefined
): TeamSide | null {
  if (frames.length === 0) return null
  const ref =
    referenceTime ??
    frames[Math.floor(frames.length / 2)]?.timestamp ??
    frames[0]?.timestamp ??
    0

  let homeVotes = 0
  let awayVotes = 0
  let nearestSide: TeamSide | null = null
  let nearestDt = Infinity

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    const side = possessions[i] ?? null
    if (!f || side === null) continue
    const dt = f.timestamp - ref
    if (dt >= -2.5 && dt <= 1.5) {
      if (side === 'home') homeVotes++
      else awayVotes++
    }
    const absDt = Math.abs(dt)
    if (absDt < nearestDt) {
      nearestDt = absDt
      nearestSide = side
    }
  }

  if (homeVotes > 0 || awayVotes > 0) {
    if (homeVotes === awayVotes) return nearestSide
    return homeVotes > awayVotes ? 'home' : 'away'
  }
  return nearestSide
}

// ── Hungarian assignment ────────────────────────────────────────────────────

/**
 * Solves the square linear assignment problem (minimisation) with the classic
 * O(n³) Hungarian algorithm using potentials. `costFlat` is a row-major n×n
 * matrix. Returns `assign` where `assign[row] = col`.
 */
export function solveAssignment(costFlat: Float64Array, n: number): Int32Array {
  const assign = new Int32Array(n).fill(-1)
  if (n === 0) return assign

  const INF = Infinity
  const u = new Float64Array(n + 1)
  const v = new Float64Array(n + 1)
  const p = new Int32Array(n + 1)
  const way = new Int32Array(n + 1)

  for (let i = 1; i <= n; i++) {
    p[0] = i
    let j0 = 0
    const minv = new Float64Array(n + 1).fill(INF)
    const used = new Uint8Array(n + 1)

    do {
      used[j0] = 1
      const i0 = num(p[j0])
      let delta = INF
      let j1 = -1
      const rowBase = (i0 - 1) * n

      for (let j = 1; j <= n; j++) {
        if (used[j]) continue
        const cur = num(costFlat[rowBase + (j - 1)]) - num(u[i0]) - num(v[j])
        if (cur < num(minv[j])) {
          minv[j] = cur
          way[j] = j0
        }
        if (num(minv[j]) < delta) {
          delta = num(minv[j])
          j1 = j
        }
      }

      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          const pj = num(p[j])
          u[pj] = num(u[pj]) + delta
          v[j] = num(v[j]) - delta
        } else {
          minv[j] = num(minv[j]) - delta
        }
      }
      j0 = j1
    } while (num(p[j0]) !== 0)

    do {
      const j1 = num(way[j0])
      p[j0] = num(p[j1])
      j0 = j1
    } while (j0)
  }

  for (let j = 1; j <= n; j++) {
    const row = num(p[j])
    if (row >= 1) assign[row - 1] = j - 1
  }
  return assign
}

/** Convenience wrapper accepting a nested cost matrix (used in tests). */
export function hungarian(cost: number[][]): number[] {
  const n = cost.length
  const flat = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    const row = cost[i]
    if (!row) continue
    for (let j = 0; j < n; j++) flat[i * n + j] = row[j] ?? 0
  }
  return Array.from(solveAssignment(flat, n))
}

// ── 2D Canonical Formation Template Library ─────────────────────────────────

export interface FormationTemplateRole {
  /** Standardised attacking-depth coordinate (mean 0, unit std). */
  u: number
  /** Standardised lateral-width coordinate (mean 0, unit std; +v = left flank). */
  v: number
  /** Line index from defence (0) to attack. */
  line: number
}

export interface FormationTemplate {
  label: string
  lines: number[]
  roles: FormationTemplateRole[]
}

interface RawRoleSpec {
  x: number
  y: number
  line: number
}

function buildStandardisedTemplate(
  label: string,
  rawRoles: readonly RawRoleSpec[]
): FormationTemplate {
  const n = rawRoles.length
  let mx = 0
  let my = 0
  for (const r of rawRoles) {
    mx += r.x
    my += r.y
  }
  mx /= n
  my /= n

  let vx = 0
  let vy = 0
  for (const r of rawRoles) {
    const dx = r.x - mx
    const dy = r.y - my
    vx += dx * dx
    vy += dy * dy
  }
  const sx = Math.max(1e-6, Math.sqrt(vx / n))
  const sy = Math.max(1e-6, Math.sqrt(vy / n))

  const maxLine = rawRoles.reduce((m, r) => Math.max(m, r.line), 0)
  const lines = new Array<number>(maxLine + 1).fill(0)
  const roles: FormationTemplateRole[] = rawRoles.map(r => {
    lines[r.line] = (lines[r.line] ?? 0) + 1
    return {
      u: (r.x - mx) / sx,
      v: (r.y - my) / sy,
      line: r.line,
    }
  })

  return { label, lines, roles }
}

/**
 * Curated 10-outfield-player 2D templates spanning back-4, back-3/5, diamond,
 * compact low-block, and modern build-up shapes. They cover every formation in
 * the built-in Tactical Phases layout, so detection can return any label used
 * for annotation. Every template is laterally
 * symmetric and pre-standardised to zero mean and unit standard deviation on
 * both axes so 2-Wasserstein comparisons are translation- and scale-invariant.
 */
export const FORMATION_TEMPLATES: readonly FormationTemplate[] = [
  buildStandardisedTemplate('4-3-3', [
    { x: -22, y: -22, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -22, y: 22, line: 0 },
    { x: -1, y: -12, line: 1 },
    { x: -6, y: 0, line: 1 },
    { x: -1, y: 12, line: 1 },
    { x: 16, y: -20, line: 2 },
    { x: 21, y: 0, line: 2 },
    { x: 16, y: 20, line: 2 },
  ]),
  buildStandardisedTemplate('4-4-2', [
    { x: -22, y: -21, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -22, y: 21, line: 0 },
    { x: -1, y: -22, line: 1 },
    { x: -3, y: -7, line: 1 },
    { x: -3, y: 7, line: 1 },
    { x: -1, y: 22, line: 1 },
    { x: 20, y: -8, line: 2 },
    { x: 20, y: 8, line: 2 },
  ]),
  buildStandardisedTemplate('4-2-3-1', [
    { x: -22, y: -22, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -22, y: 22, line: 0 },
    { x: -8, y: -9, line: 1 },
    { x: -8, y: 9, line: 1 },
    { x: 7, y: -20, line: 2 },
    { x: 6, y: 0, line: 2 },
    { x: 7, y: 20, line: 2 },
    { x: 22, y: 0, line: 3 },
  ]),
  buildStandardisedTemplate('4-1-4-1', [
    { x: -22, y: -22, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -22, y: 22, line: 0 },
    { x: -11, y: 0, line: 1 },
    { x: 2, y: -22, line: 2 },
    { x: 1, y: -7, line: 2 },
    { x: 1, y: 7, line: 2 },
    { x: 2, y: 22, line: 2 },
    { x: 21, y: 0, line: 3 },
  ]),
  buildStandardisedTemplate('4-5-1', [
    { x: -21, y: -21, line: 0 },
    { x: -22, y: -7, line: 0 },
    { x: -22, y: 7, line: 0 },
    { x: -21, y: 21, line: 0 },
    { x: -2, y: -23, line: 1 },
    { x: -3, y: -11, line: 1 },
    { x: -4, y: 0, line: 1 },
    { x: -3, y: 11, line: 1 },
    { x: -2, y: 23, line: 1 },
    { x: 21, y: 0, line: 2 },
  ]),
  buildStandardisedTemplate('4-3-1-2', [
    { x: -21, y: -21, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -21, y: 21, line: 0 },
    { x: -3, y: -12, line: 1 },
    { x: -9, y: 0, line: 1 },
    { x: -3, y: 12, line: 1 },
    { x: 8, y: 0, line: 2 },
    { x: 21, y: -8, line: 3 },
    { x: 21, y: 8, line: 3 },
  ]),
  buildStandardisedTemplate('4-3-2-1', [
    { x: -21, y: -21, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -21, y: 21, line: 0 },
    { x: -5, y: -13, line: 1 },
    { x: -7, y: 0, line: 1 },
    { x: -5, y: 13, line: 1 },
    { x: 9, y: -9, line: 2 },
    { x: 9, y: 9, line: 2 },
    { x: 22, y: 0, line: 3 },
  ]),
  buildStandardisedTemplate('4-2-2-2', [
    { x: -21, y: -21, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -21, y: 21, line: 0 },
    { x: -7, y: -9, line: 1 },
    { x: -7, y: 9, line: 1 },
    { x: 7, y: -16, line: 2 },
    { x: 7, y: 16, line: 2 },
    { x: 21, y: -8, line: 3 },
    { x: 21, y: 8, line: 3 },
  ]),
  buildStandardisedTemplate('3-5-2', [
    { x: -24, y: -14, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -24, y: 14, line: 0 },
    { x: 1, y: -24, line: 1 },
    { x: -4, y: -10, line: 1 },
    { x: -7, y: 0, line: 1 },
    { x: -4, y: 10, line: 1 },
    { x: 1, y: 24, line: 1 },
    { x: 20, y: -8, line: 2 },
    { x: 20, y: 8, line: 2 },
  ]),
  buildStandardisedTemplate('5-3-2', [
    { x: -17, y: -23, line: 0 },
    { x: -23, y: -11, line: 0 },
    { x: -24, y: 0, line: 0 },
    { x: -23, y: 11, line: 0 },
    { x: -17, y: 23, line: 0 },
    { x: -1, y: -12, line: 1 },
    { x: -3, y: 0, line: 1 },
    { x: -1, y: 12, line: 1 },
    { x: 21, y: -8, line: 2 },
    { x: 21, y: 8, line: 2 },
  ]),
  buildStandardisedTemplate('3-4-3', [
    { x: -24, y: -14, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -24, y: 14, line: 0 },
    { x: 0, y: -24, line: 1 },
    { x: -3, y: -8, line: 1 },
    { x: -3, y: 8, line: 1 },
    { x: 0, y: 24, line: 1 },
    { x: 17, y: -19, line: 2 },
    { x: 21, y: 0, line: 2 },
    { x: 17, y: 19, line: 2 },
  ]),
  buildStandardisedTemplate('3-4-2-1', [
    { x: -24, y: -14, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -24, y: 14, line: 0 },
    { x: -1, y: -24, line: 1 },
    { x: -6, y: -8, line: 1 },
    { x: -6, y: 8, line: 1 },
    { x: -1, y: 24, line: 1 },
    { x: 9, y: -10, line: 2 },
    { x: 9, y: 10, line: 2 },
    { x: 22, y: 0, line: 3 },
  ]),
  buildStandardisedTemplate('5-4-1', [
    { x: -18, y: -23, line: 0 },
    { x: -23, y: -11, line: 0 },
    { x: -24, y: 0, line: 0 },
    { x: -23, y: 11, line: 0 },
    { x: -18, y: 23, line: 0 },
    { x: -1, y: -20, line: 1 },
    { x: -2, y: -7, line: 1 },
    { x: -2, y: 7, line: 1 },
    { x: -1, y: 20, line: 1 },
    { x: 22, y: 0, line: 2 },
  ]),
  buildStandardisedTemplate('3-1-4-2', [
    { x: -24, y: -14, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -24, y: 14, line: 0 },
    { x: -11, y: 0, line: 1 },
    { x: 3, y: -24, line: 2 },
    { x: 2, y: -9, line: 2 },
    { x: 2, y: 9, line: 2 },
    { x: 3, y: 24, line: 2 },
    { x: 20, y: -8, line: 3 },
    { x: 20, y: 8, line: 3 },
  ]),
  buildStandardisedTemplate('3-2-5', [
    { x: -23, y: -15, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -23, y: 15, line: 0 },
    { x: -6, y: -8, line: 1 },
    { x: -6, y: 8, line: 1 },
    { x: 15, y: -24, line: 2 },
    { x: 14, y: -11, line: 2 },
    { x: 19, y: 0, line: 2 },
    { x: 14, y: 11, line: 2 },
    { x: 15, y: 24, line: 2 },
  ]),
  buildStandardisedTemplate('3-2-4-1', [
    { x: -23, y: -15, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -23, y: 15, line: 0 },
    { x: -7, y: -8, line: 1 },
    { x: -7, y: 8, line: 1 },
    { x: 8, y: -24, line: 2 },
    { x: 7, y: -9, line: 2 },
    { x: 7, y: 9, line: 2 },
    { x: 8, y: 24, line: 2 },
    { x: 21, y: 0, line: 3 },
  ]),
  buildStandardisedTemplate('2-3-5', [
    { x: -25, y: -9, line: 0 },
    { x: -25, y: 9, line: 0 },
    { x: -7, y: -16, line: 1 },
    { x: -9, y: 0, line: 1 },
    { x: -7, y: 16, line: 1 },
    { x: 14, y: -24, line: 2 },
    { x: 13, y: -11, line: 2 },
    { x: 18, y: 0, line: 2 },
    { x: 13, y: 11, line: 2 },
    { x: 14, y: 24, line: 2 },
  ]),
  buildStandardisedTemplate('2-4-4', [
    { x: -24, y: -9, line: 0 },
    { x: -24, y: 9, line: 0 },
    { x: -4, y: -22, line: 1 },
    { x: -5, y: -8, line: 1 },
    { x: -5, y: 8, line: 1 },
    { x: -4, y: 22, line: 1 },
    { x: 18, y: -22, line: 2 },
    { x: 19, y: -8, line: 2 },
    { x: 19, y: 8, line: 2 },
    { x: 18, y: 22, line: 2 },
  ]),
  buildStandardisedTemplate('3-3-4', [
    { x: -24, y: -14, line: 0 },
    { x: -25, y: 0, line: 0 },
    { x: -24, y: 14, line: 0 },
    { x: -4, y: -14, line: 1 },
    { x: -5, y: 0, line: 1 },
    { x: -4, y: 14, line: 1 },
    { x: 18, y: -22, line: 2 },
    { x: 19, y: -8, line: 2 },
    { x: 19, y: 8, line: 2 },
    { x: 18, y: 22, line: 2 },
  ]),
  buildStandardisedTemplate('4-2-4', [
    { x: -22, y: -21, line: 0 },
    { x: -24, y: -7, line: 0 },
    { x: -24, y: 7, line: 0 },
    { x: -22, y: 21, line: 0 },
    { x: -3, y: -8, line: 1 },
    { x: -3, y: 8, line: 1 },
    { x: 18, y: -22, line: 2 },
    { x: 19, y: -8, line: 2 },
    { x: 19, y: 8, line: 2 },
    { x: 18, y: 22, line: 2 },
  ]),
  buildStandardisedTemplate('5-2-3', [
    { x: -18, y: -23, line: 0 },
    { x: -23, y: -11, line: 0 },
    { x: -24, y: 0, line: 0 },
    { x: -23, y: 11, line: 0 },
    { x: -18, y: 23, line: 0 },
    { x: -2, y: -8, line: 1 },
    { x: -2, y: 8, line: 1 },
    { x: 17, y: -19, line: 2 },
    { x: 20, y: 0, line: 2 },
    { x: 17, y: 19, line: 2 },
  ]),
]

const KNOWN_FORMATIONS = new Set(FORMATION_TEMPLATES.map(t => t.label))

/** Lateral weight in standardised 2-Wasserstein template distance. */
const TEMPLATE_LATERAL_WEIGHT = 0.85

/**
 * Maximum standardised W2 distance before falling back to 1D line clustering.
 * Deliberately loose: real shapes (median 0.44, 99th percentile 0.72–0.79 on
 * two 25 Hz matches) overlap random ones, and beyond 0.6 the 1D labels changed
 * more often and were mostly not known formations. A poor fit lowers the
 * confidence instead.
 */
const MAX_TEMPLATE_W2 = 0.85

/** Minimum spread floor (metres) to prevent noise inflation on degenerate point sets. */
const MIN_SPREAD_METERS = 3.5

export interface TemplateCandidateFit {
  templateLabel: string
  /** Derived label (differs from `templateLabel` when `k === 9`, e.g. `4-4-1`). */
  label: string
  lines: number[]
  assignment: number[]
  w2: number
}

export interface TemplateMatchSummary {
  best: TemplateCandidateFit
  secondBestW2: number
  candidates: TemplateCandidateFit[]
}

function standardise2dPoints(
  pts: readonly { x: number; y: number }[],
  minSpread: number
): { ux: Float64Array; uy: Float64Array } {
  const n = pts.length
  const ux = new Float64Array(n)
  const uy = new Float64Array(n)
  if (n === 0) return { ux, uy }

  let mx = 0
  let my = 0
  for (const p of pts) {
    mx += p.x
    my += p.y
  }
  mx /= n
  my /= n

  let vx = 0
  let vy = 0
  for (const p of pts) {
    const dx = p.x - mx
    const dy = p.y - my
    vx += dx * dx
    vy += dy * dy
  }
  const sx = Math.max(minSpread, Math.sqrt(vx / n))
  const sy = Math.max(minSpread, Math.sqrt(vy / n))

  for (let i = 0; i < n; i++) {
    const p = pts[i]
    ux[i] = ((p?.x ?? 0) - mx) / sx
    uy[i] = ((p?.y ?? 0) - my) / sy
  }
  return { ux, uy }
}

/**
 * Compacts raw line indices (e.g. `[0, 0, 2, 2]` if a singleton line 1 was
 * vacated by a red card) into contiguous `0 .. L-1` indices and counts.
 */
function compactLineAssignment(rawAssignment: number[]): {
  assignment: number[]
  lines: number[]
} {
  const uniqueSorted = [...new Set(rawAssignment)].sort((a, b) => a - b)
  const remap = new Map<number, number>()
  uniqueSorted.forEach((orig, idx) => remap.set(orig, idx))

  const lines = new Array<number>(uniqueSorted.length).fill(0)
  const assignment = rawAssignment.map(orig => {
    const mapped = remap.get(orig) ?? 0
    lines[mapped] = (lines[mapped] ?? 0) + 1
    return mapped
  })
  return { assignment, lines }
}

/**
 * Evaluates a set of 2D role points (in normalised `+x` attacking metres)
 * against all 10-player canonical templates via 2-Wasserstein assignment.
 * Supports full 10-outfield teams as well as 9-outfield (red-card) shapes.
 */
export function matchFormationTemplates(
  points: readonly { x: number; y: number }[]
): TemplateMatchSummary | null {
  const k = points.length
  if (k !== 10 && k !== 9) return null

  const { ux, uy } = standardise2dPoints(points, MIN_SPREAD_METERS)
  const size = 10
  const cost = new Float64Array(size * size)
  const candidates: TemplateCandidateFit[] = []

  for (const tpl of FORMATION_TEMPLATES) {
    // Rows 0..k-1 are real role anchors; row 9 (when k === 9) is a zero-cost
    // dummy player that absorbs whichever single template role was vacated.
    for (let i = 0; i < size; i++) {
      const base = i * size
      if (i < k) {
        const ax = num(ux[i])
        const ay = num(uy[i])
        for (let j = 0; j < size; j++) {
          const r = tpl.roles[j]
          const dx = ax - (r?.u ?? 0)
          const dy = ay - (r?.v ?? 0)
          cost[base + j] = dx * dx + TEMPLATE_LATERAL_WEIGHT * dy * dy
        }
      } else {
        for (let j = 0; j < size; j++) cost[base + j] = 0
      }
    }

    const perm = solveAssignment(cost, size)
    let totalCost = 0
    const rawLines: number[] = []
    for (let i = 0; i < k; i++) {
      const roleIdx = num(perm[i])
      totalCost += num(cost[i * size + roleIdx])
      rawLines.push(tpl.roles[roleIdx]?.line ?? 0)
    }

    const w2 = Math.sqrt(totalCost / k)
    const { assignment, lines } = compactLineAssignment(rawLines)
    candidates.push({
      templateLabel: tpl.label,
      label: labelFormation(lines),
      lines,
      assignment,
      w2,
    })
  }

  candidates.sort((a, b) => a.w2 - b.w2)
  const best = candidates[0]
  if (!best || best.w2 > MAX_TEMPLATE_W2) return null

  const runnerUp = candidates.find(c => c.label !== best.label)
  const secondBestW2 = runnerUp ? runnerUp.w2 : best.w2 + 0.25

  return { best, secondBestW2, candidates }
}

function computeTemplateConfidence(
  w2: number,
  secondBestW2: number,
  meanRoleVar: number
): number {
  const fitScore = Math.exp(-(w2 * w2) / (2 * 0.42 * 0.42))
  const stabilityScore = Math.exp(-Math.max(0, meanRoleVar) / 0.9)
  const marginScore = clamp01((secondBestW2 - w2) / 0.18)
  return clamp01(0.55 * fitScore + 0.3 * stabilityScore + 0.15 * marginScore)
}

// ── 1D Dynamic Programming clustering (CKmeans) fallback ────────────────────

interface KMeans1DResult {
  centers: number[]
  assignment: number[]
}

export function ckmeans1d(values: number[], k: number): KMeans1DResult {
  const n = values.length
  if (n === 0) return { centers: [], assignment: [] }
  if (n <= k) {
    const sorted = [...values].sort((a, b) => a - b)
    const assignment = values.map(val => sorted.indexOf(val))
    return { centers: sorted, assignment }
  }

  const indexed = values.map((val, idx) => ({ val, idx }))
  indexed.sort((a, b) => a.val - b.val)
  const sortedVals = indexed.map(item => item.val)

  const S1 = new Float64Array(n + 1)
  const S2 = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) {
    const val = sortedVals[i - 1] ?? 0
    S1[i] = num(S1[i - 1]) + val
    S2[i] = num(S2[i - 1]) + val * val
  }

  const getError = (j: number, i: number): number => {
    const count = i - j + 1
    if (count <= 0) return 0
    const sum = num(S1[i]) - num(S1[j - 1])
    const sumSq = num(S2[i]) - num(S2[j - 1])
    return Math.max(0, sumSq - (sum * sum) / count)
  }

  const D = Array.from({ length: k + 1 }, () => new Float64Array(n + 1))
  const backtrack = Array.from({ length: k + 1 }, () => new Int32Array(n + 1))

  for (let i = 1; i <= n; i++) {
    const d1 = D[1]
    if (d1) d1[i] = getError(1, i)
  }

  for (let c = 2; c <= k; c++) {
    for (let i = c; i <= n; i++) {
      let minVal = Infinity
      let minJ = c
      const dcPrev = D[c - 1]
      if (dcPrev) {
        for (let j = c; j <= i; j++) {
          const val = num(dcPrev[j - 1]) + getError(j, i)
          if (val < minVal) {
            minVal = val
            minJ = j
          }
        }
      }
      const dc = D[c]
      const bt = backtrack[c]
      if (dc) dc[i] = minVal
      if (bt) bt[i] = minJ
    }
  }

  const sortedAssignment = new Int32Array(n)
  let right = n
  for (let c = k; c >= 2; c--) {
    const bt = backtrack[c]
    const left = bt ? num(bt[right]) : c
    for (let m = left; m <= right; m++) {
      sortedAssignment[m - 1] = c - 1
    }
    right = left - 1
  }
  for (let m = 1; m <= right; m++) {
    sortedAssignment[m - 1] = 0
  }

  const assignment = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const originalIdx = indexed[i]?.idx ?? i
    assignment[originalIdx] = sortedAssignment[i] ?? 0
  }

  const centers = new Array<number>(k).fill(0)
  const counts = new Array<number>(k).fill(0)
  for (let i = 0; i < n; i++) {
    const cluster = sortedAssignment[i] ?? 0
    centers[cluster] = num(centers[cluster]) + (sortedVals[i] ?? 0)
    counts[cluster] = num(counts[cluster]) + 1
  }
  for (let c = 0; c < k; c++) {
    const cnt = num(counts[c])
    if (cnt > 0) {
      centers[c] = num(centers[c]) / cnt
    }
  }

  return { centers, assignment }
}

/**
 * Computes the 1D Silhouette Coefficient to evaluate clustering quality in [0, 1].
 */
export function computeSilhouetteCoefficient(
  values: number[],
  assignment: number[],
  k: number
): number {
  const n = values.length
  if (n <= k || k <= 1) return 0

  let totalSilhouette = 0
  for (let i = 0; i < n; i++) {
    const val = values[i] ?? 0
    const cluster = assignment[i] ?? 0

    let sameSum = 0
    let sameCount = 0
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      if (assignment[j] === cluster) {
        sameSum += Math.abs(val - (values[j] ?? 0))
        sameCount++
      }
    }
    const ai = sameCount > 0 ? sameSum / sameCount : 0

    let minOtherAvgDist = Infinity
    for (let c = 0; c < k; c++) {
      if (c === cluster) continue
      let otherSum = 0
      let otherCount = 0
      for (let j = 0; j < n; j++) {
        if (assignment[j] === c) {
          otherSum += Math.abs(val - (values[j] ?? 0))
          otherCount++
        }
      }
      if (otherCount > 0) {
        const avg = otherSum / otherCount
        if (avg < minOtherAvgDist) {
          minOtherAvgDist = avg
        }
      }
    }
    const bi = minOtherAvgDist === Infinity ? 0 : minOtherAvgDist

    if (sameCount === 0) continue
    const denom = Math.max(ai, bi)
    if (denom > 0) {
      totalSilhouette += (bi - ai) / denom
    }
  }

  return Math.max(0, totalSilhouette / n)
}

interface LineDetection {
  lines: number[]
  assignment: number[]
  confidence: number
}

const FOUR_LINE_MIN_GAP = 6

function countsFor(km: KMeans1DResult, k: number): number[] {
  const counts = new Array<number>(k).fill(0)
  for (const a of km.assignment) counts[a] = (counts[a] ?? 0) + 1
  return counts
}

function minAdjacentGap(centers: number[]): number {
  let min = Infinity
  for (let i = 1; i < centers.length; i++) {
    min = Math.min(min, (centers[i] ?? 0) - (centers[i - 1] ?? 0))
  }
  return centers.length < 2 ? 0 : min
}

export function adjustAsymmetricFullbacks(
  anchors: FormationRoleAnchor[]
): void {
  const line0 = anchors.filter(a => a.line === 0)
  const line1 = anchors.filter(a => a.line === 1)
  if (line0.length === 0 || line1.length === 0) return

  const meanX0 = line0.reduce((sum, a) => sum + a.shapeX, 0) / line0.length

  for (const a of anchors) {
    if (a.line === 1) {
      const isWide = Math.abs(a.shapeY) > 15.0
      if (!isWide) continue

      const isSameFlank = (d: FormationRoleAnchor) =>
        (a.shapeY > 0 && d.shapeY > 0 && d.shapeY > 12.0) ||
        (a.shapeY < 0 && d.shapeY < 0 && d.shapeY < -12.0)

      if (!line0.some(isSameFlank) && a.shapeX - meanX0 < 15.0) {
        a.line = 0
      }
    }
  }
}

/**
 * 1D fallback line detector along the attacking axis (used when outfield count
 * is outside the 9–10 player 2D template regime).
 */
export function detectLines(shapeXs: number[]): LineDetection {
  const n = shapeXs.length
  if (n < 3) {
    return {
      lines: [n],
      assignment: new Array<number>(n).fill(0),
      confidence: 0,
    }
  }

  const km3 = ckmeans1d(shapeXs, 3)
  const v3 = countsFor(km3, 3)
  const known3 = KNOWN_FORMATIONS.has(v3.join('-'))

  let chosen = km3
  let lines = v3

  if (n >= 4) {
    const km4 = ckmeans1d(shapeXs, 4)
    const v4 = countsFor(km4, 4)
    const known4 = KNOWN_FORMATIONS.has(v4.join('-'))
    const gap4 = minAdjacentGap(km4.centers)

    const preferFour =
      (known4 && !known3) ||
      (known4 && known3 && gap4 >= FOUR_LINE_MIN_GAP) ||
      (!known3 && !known4 && gap4 >= FOUR_LINE_MIN_GAP)

    if (preferFour) {
      chosen = km4
      lines = v4
    }
  }

  const silhouette = computeSilhouetteCoefficient(
    shapeXs,
    chosen.assignment,
    chosen.centers.length
  )
  const known = KNOWN_FORMATIONS.has(lines.join('-'))
  const confidence = clamp01(0.5 * silhouette + (known ? 0.5 : 0))

  return { lines, assignment: chosen.assignment, confidence }
}

export function labelFormation(lines: number[]): string {
  return lines.join('-')
}

// ── Per-frame live assignment (scale-normalised) ────────────────────────────

export interface LivePlayerPoint {
  /** Data coordinates (not normalised, not flipped). */
  x: number
  y: number
}

/**
 * Assigns the current frame's outfield players to the learned role slots via
 * Hungarian matching in translation- and scale-normalised space, returning the
 * line index for each input player. Scale normalisation keeps role assignments
 * accurate even when the live block compresses into its box or stretches on a
 * counterattack relative to the window average.
 */
export function assignPlayersToLines(
  anchors: FormationRoleAnchor[],
  players: LivePlayerPoint[],
  side: TeamSide
): number[] {
  const m = players.length
  const k = anchors.length
  if (m === 0 || k === 0) return []

  const mirrored = side === 'away'
  const orientedPts: { x: number; y: number }[] = []
  for (const p of players) {
    orientedPts.push({
      x: mirrored ? -p.x : p.x,
      y: mirrored ? -p.y : p.y,
    })
  }

  // Standardise both sets when enough players are present to estimate spread;
  // for tiny synthetic sets (m < 4 or k < 4), fall back to centroid-centred metres.
  const useScaleNorm = m >= 4 && k >= 4
  const anchorPts = anchors.map(a => ({ x: a.shapeX, y: a.shapeY }))

  let pxNorm: Float64Array
  let pyNorm: Float64Array
  let axNorm: Float64Array
  let ayNorm: Float64Array

  if (useScaleNorm) {
    const pStd = standardise2dPoints(orientedPts, MIN_SPREAD_METERS)
    const aStd = standardise2dPoints(anchorPts, MIN_SPREAD_METERS)
    pxNorm = pStd.ux
    pyNorm = pStd.uy
    axNorm = aStd.ux
    ayNorm = aStd.uy
  } else {
    pxNorm = new Float64Array(m)
    pyNorm = new Float64Array(m)
    let cx = 0
    let cy = 0
    for (const p of orientedPts) {
      cx += p.x
      cy += p.y
    }
    cx /= m
    cy /= m
    for (let i = 0; i < m; i++) {
      pxNorm[i] = (orientedPts[i]?.x ?? 0) - cx
      pyNorm[i] = (orientedPts[i]?.y ?? 0) - cy
    }
    axNorm = new Float64Array(k)
    ayNorm = new Float64Array(k)
    for (let j = 0; j < k; j++) {
      axNorm[j] = anchors[j]?.shapeX ?? 0
      ayNorm[j] = anchors[j]?.shapeY ?? 0
    }
  }

  const size = Math.max(m, k)
  const LARGE = 1e9
  const cost = new Float64Array(size * size)
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      let c = 0
      if (i < m && j < k) {
        const dx = num(pxNorm[i]) - num(axNorm[j])
        const dy = num(pyNorm[i]) - num(ayNorm[j])
        c = dx * dx + dy * dy
      } else if (i < m) {
        c = LARGE
      }
      cost[i * size + j] = c
    }
  }

  const assign = solveAssignment(cost, size)
  const lines: number[] = []
  for (let i = 0; i < m; i++) {
    const role = num(assign[i])
    const a = role < k ? anchors[role] : undefined
    if (a) {
      lines.push(a.line)
      continue
    }
    const px = num(pxNorm[i])
    let best = 0
    let bestD = Infinity
    for (let j = 0; j < k; j++) {
      const aj = anchors[j]
      if (!aj) continue
      const d = Math.abs(px - num(axNorm[j]))
      if (d < bestD) {
        bestD = d
        best = aj.line
      }
    }
    lines.push(best)
  }
  return lines
}

// ── Scale-normalised Role EM + Template Stabilisation ───────────────────────

interface FramePoints {
  px: Float64Array
  py: Float64Array
}

/**
 * Builds normalised (own→opponent = +x) outfield point sets for one team,
 * keeping only frames that contain the modal outfield player count `k`.
 * `fullCount` is how many frames had it before sampling down to `maxSamples`.
 * Unattributed players (`pl.side === null`) and goalkeepers are excluded.
 */
function collectTeamFrames(
  frames: TrackingFrame[],
  side: TeamSide,
  gkId: string | null,
  maxSamples: number
): { frames: FramePoints[]; k: number; fullCount: number } {
  const mirrored = side === 'away'

  const countHist = new Map<number, number>()
  const rawCounts: number[] = []
  for (const f of frames) {
    let c = 0
    for (const pl of f.players) {
      if (pl.side !== side) continue
      if (isGoalkeeper(pl.playerId, side, gkId)) continue
      c++
    }
    rawCounts.push(c)
    if (c > 0) countHist.set(c, (countHist.get(c) ?? 0) + 1)
  }
  let k = 0
  let bestCount = -1
  for (const [size, freq] of countHist) {
    if (freq > bestCount) {
      bestCount = freq
      k = size
    }
  }
  if (k === 0) return { frames: [], k: 0, fullCount: 0 }

  const fullIdx: number[] = []
  for (let i = 0; i < frames.length; i++) {
    if (rawCounts[i] === k) fullIdx.push(i)
  }
  if (fullIdx.length === 0) return { frames: [], k, fullCount: 0 }

  const step = Math.max(1, Math.floor(fullIdx.length / maxSamples))
  const out: FramePoints[] = []
  for (let s = 0; s < fullIdx.length; s += step) {
    const frame = frames[fullIdx[s] ?? 0]
    if (!frame) continue
    const px = new Float64Array(k)
    const py = new Float64Array(k)
    let w = 0
    for (const pl of frame.players) {
      if (pl.side !== side) continue
      if (isGoalkeeper(pl.playerId, side, gkId)) continue
      if (w >= k) break
      px[w] = mirrored ? -pl.x : pl.x
      py[w] = mirrored ? -pl.y : pl.y
      w++
    }
    if (w === k) out.push({ px, py })
  }
  return { frames: out, k, fullCount: fullIdx.length }
}

/** Max timeline delta (s) across which temporal hysteresis remains active. */
const HYSTERESIS_RESET_GAP_SEC = 8
/** W2 advantage above which a challenger switches immediately without waiting. */
const HYSTERESIS_DECISIVE_W2_MARGIN = 0.085
/**
 * Seconds of play a close challenger must lead before it replaces the
 * incumbent. Measured in data time, so recomputing at one playhead position
 * (a resize, a theme change, a window load) never changes the label. Just under
 * the 2 s recompute interval: two consecutive recomputes confirm a challenger.
 */
const HYSTERESIS_PERSISTENCE_SEC = 1.5
/** Minimum full-team frames needed to build any formation. */
const MIN_PHASE_FRAMES = 5
/** Seconds of play a formation needs before its evidence counts in full. */
const FULL_EVIDENCE_SEC = 3

function assembleFormationFromFit(
  side: TeamSide,
  phase: ResolvedFormationPhase,
  rawAnchors: { shapeX: number; shapeY: number; x: number; y: number }[],
  fit: TemplateCandidateFit,
  secondBestW2: number,
  meanRoleVar: number,
  frameCount: number,
  evidence: number
): TeamFormation {
  const anchors: FormationRoleAnchor[] = rawAnchors.map((a, idx) => ({
    ...a,
    line: fit.assignment[idx] ?? 0,
  }))
  return {
    teamId: side,
    side,
    label: fit.label,
    lines: fit.lines,
    confidence:
      evidence * computeTemplateConfidence(fit.w2, secondBestW2, meanRoleVar),
    phase,
    templateDistance: fit.w2,
    anchors,
    frameCount,
  }
}

function buildTeamFormation(
  side: TeamSide,
  phase: ResolvedFormationPhase,
  framePoints: FramePoints[],
  k: number,
  evidence: number,
  maxIterations: number,
  epsilon: number,
  referenceTime: number | undefined,
  stabilizer: FormationStabilizerState | undefined
): TeamFormation | null {
  const mirrored = side === 'away'
  const nFrames = framePoints.length
  if (nFrames < MIN_PHASE_FRAMES || k < 1) return null

  // 1. Per-frame centroid + longitudinal/lateral spread normalisation.
  const cx = new Float64Array(nFrames)
  const cy = new Float64Array(nFrames)
  const sx = new Float64Array(nFrames)
  const sy = new Float64Array(nFrames)
  const normX = new Float64Array(nFrames * k)
  const normY = new Float64Array(nFrames * k)

  let meanCx = 0
  let meanCy = 0
  let meanSx = 0
  let meanSy = 0

  for (let fi = 0; fi < nFrames; fi++) {
    const fp = framePoints[fi]
    if (!fp) continue
    let sumX = 0
    let sumY = 0
    for (let j = 0; j < k; j++) {
      sumX += num(fp.px[j])
      sumY += num(fp.py[j])
    }
    const fcx = sumX / k
    const fcy = sumY / k
    cx[fi] = fcx
    cy[fi] = fcy
    meanCx += fcx
    meanCy += fcy

    let varX = 0
    let varY = 0
    for (let j = 0; j < k; j++) {
      const dx = num(fp.px[j]) - fcx
      const dy = num(fp.py[j]) - fcy
      varX += dx * dx
      varY += dy * dy
    }
    const fsx = Math.max(MIN_SPREAD_METERS, Math.sqrt(varX / k))
    const fsy = Math.max(MIN_SPREAD_METERS, Math.sqrt(varY / k))
    sx[fi] = fsx
    sy[fi] = fsy
    meanSx += fsx
    meanSy += fsy

    const base = fi * k
    for (let j = 0; j < k; j++) {
      normX[base + j] = (num(fp.px[j]) - fcx) / fsx
      normY[base + j] = (num(fp.py[j]) - fcy) / fsy
    }
  }
  meanCx /= nFrames
  meanCy /= nFrames
  meanSx /= nFrames
  meanSy /= nFrames

  // 2. Seed templates from the medoid-spread frame (most representative length/width),
  //    avoiding sensitivity to a chaotic transition on frame 0.
  let seedIdx = 0
  let bestSpreadDist = Infinity
  for (let fi = 0; fi < nFrames; fi++) {
    const d = Math.abs(num(sx[fi]) - meanSx) + Math.abs(num(sy[fi]) - meanSy)
    if (d < bestSpreadDist) {
      bestSpreadDist = d
      seedIdx = fi
    }
  }

  const seedBase = seedIdx * k
  const seedPts: { x: number; y: number }[] = []
  for (let j = 0; j < k; j++) {
    seedPts.push({
      x: num(normX[seedBase + j]),
      y: num(normY[seedBase + j]),
    })
  }
  seedPts.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))

  const tx = new Float64Array(k)
  const ty = new Float64Array(k)
  const roleVarX = new Float64Array(k).fill(1)
  const roleVarY = new Float64Array(k).fill(1)
  for (let j = 0; j < k; j++) {
    tx[j] = seedPts[j]?.x ?? 0
    ty[j] = seedPts[j]?.y ?? 0
  }

  // 3. Hungarian + anisotropic diagonal-covariance EM in standardised space.
  const cost = new Float64Array(k * k)
  const sumNx = new Float64Array(k)
  const sumNy = new Float64Array(k)
  const sumNx2 = new Float64Array(k)
  const sumNy2 = new Float64Array(k)
  const sumShapeX = new Float64Array(k)
  const sumShapeY = new Float64Array(k)
  const counts = new Int32Array(k)
  const invVx = new Float64Array(k)
  const invVy = new Float64Array(k)

  for (let iter = 0; iter < maxIterations; iter++) {
    sumNx.fill(0)
    sumNy.fill(0)
    sumNx2.fill(0)
    sumNy2.fill(0)
    sumShapeX.fill(0)
    sumShapeY.fill(0)
    counts.fill(0)

    for (let j = 0; j < k; j++) {
      invVx[j] = 1 / Math.max(0.2, num(roleVarX[j]))
      invVy[j] = 1 / Math.max(0.2, num(roleVarY[j]))
    }

    for (let fi = 0; fi < nFrames; fi++) {
      const fp = framePoints[fi]
      if (!fp) continue
      const fcx = num(cx[fi])
      const fcy = num(cy[fi])
      const nBase = fi * k

      for (let i = 0; i < k; i++) {
        const pnx = num(normX[nBase + i])
        const pny = num(normY[nBase + i])
        const rowBase = i * k
        for (let j = 0; j < k; j++) {
          const dx = pnx - num(tx[j])
          const dy = pny - num(ty[j])
          cost[rowBase + j] = dx * dx * num(invVx[j]) + dy * dy * num(invVy[j])
        }
      }

      const assign = solveAssignment(cost, k)
      for (let i = 0; i < k; i++) {
        const role = num(assign[i])
        if (role < 0) continue
        const pnx = num(normX[nBase + i])
        const pny = num(normY[nBase + i])
        sumNx[role] = num(sumNx[role]) + pnx
        sumNy[role] = num(sumNy[role]) + pny
        sumNx2[role] = num(sumNx2[role]) + pnx * pnx
        sumNy2[role] = num(sumNy2[role]) + pny * pny
        sumShapeX[role] = num(sumShapeX[role]) + (num(fp.px[i]) - fcx)
        sumShapeY[role] = num(sumShapeY[role]) + (num(fp.py[i]) - fcy)
        counts[role] = num(counts[role]) + 1
      }
    }

    let move = 0
    for (let j = 0; j < k; j++) {
      const cnt = num(counts[j])
      if (cnt === 0) continue
      const nx = num(sumNx[j]) / cnt
      const ny = num(sumNy[j]) / cnt
      move = Math.max(
        move,
        Math.abs(nx - num(tx[j])),
        Math.abs(ny - num(ty[j]))
      )
      tx[j] = nx
      ty[j] = ny
      roleVarX[j] = Math.max(0.05, num(sumNx2[j]) / cnt - nx * nx)
      roleVarY[j] = Math.max(0.05, num(sumNy2[j]) / cnt - ny * ny)
    }
    if (move < epsilon) break
  }

  let meanRoleVar = 0
  const rawAnchors: { shapeX: number; shapeY: number; x: number; y: number }[] =
    []
  for (let j = 0; j < k; j++) {
    const cnt = Math.max(1, num(counts[j]))
    const shapeX = num(sumShapeX[j]) / cnt
    const shapeY = num(sumShapeY[j]) / cnt
    const absX = shapeX + meanCx
    const absY = shapeY + meanCy
    meanRoleVar += 0.5 * (num(roleVarX[j]) + num(roleVarY[j]))
    rawAnchors.push({
      shapeX,
      shapeY,
      x: mirrored ? -absX : absX,
      y: mirrored ? -absY : absY,
    })
  }
  meanRoleVar /= k

  // 4. 2D canonical template matching (for 9–10 outfield players) + hysteresis.
  const templateSummary = matchFormationTemplates(
    rawAnchors.map(a => ({ x: a.shapeX, y: a.shapeY }))
  )

  if (templateSummary) {
    const { best, secondBestW2, candidates } = templateSummary
    const candidateFormation = assembleFormationFromFit(
      side,
      phase,
      rawAnchors,
      best,
      secondBestW2,
      meanRoleVar,
      nFrames,
      evidence
    )

    if (!stabilizer) return candidateFormation

    const stabKey = `${side}:${phase}`
    const prev = stabilizer.entries.get(stabKey)
    const isContiguous =
      prev !== undefined &&
      referenceTime !== undefined &&
      Math.abs(referenceTime - prev.lastTimestamp) <= HYSTERESIS_RESET_GAP_SEC

    if (!isContiguous || !prev) {
      stabilizer.entries.set(stabKey, {
        confirmed: candidateFormation,
        confirmedTemplateLabel: best.templateLabel,
        lastTimestamp: referenceTime ?? 0,
        pendingLabel: null,
        pendingSince: 0,
      })
      return candidateFormation
    }

    if (best.label === prev.confirmed.label) {
      stabilizer.entries.set(stabKey, {
        confirmed: candidateFormation,
        confirmedTemplateLabel: best.templateLabel,
        lastTimestamp: referenceTime ?? prev.lastTimestamp,
        pendingLabel: null,
        pendingSince: 0,
      })
      return candidateFormation
    }

    // The label first: with nine players one template can yield several labels.
    // The template is only a fallback, e.g. for the first nine-player fit after
    // a red card, when no candidate carries the ten-player label.
    const incumbentFit =
      candidates.find(c => c.label === prev.confirmed.label) ??
      candidates.find(c => c.templateLabel === prev.confirmedTemplateLabel)
    const w2Improvement = incumbentFit ? incumbentFit.w2 - best.w2 : Infinity

    if (w2Improvement >= HYSTERESIS_DECISIVE_W2_MARGIN) {
      stabilizer.entries.set(stabKey, {
        confirmed: candidateFormation,
        confirmedTemplateLabel: best.templateLabel,
        lastTimestamp: referenceTime ?? prev.lastTimestamp,
        pendingLabel: null,
        pendingSince: 0,
      })
      return candidateFormation
    }

    // A new challenger, or a step back in time, starts the clock again.
    const now = referenceTime ?? prev.lastTimestamp
    const pendingSince =
      prev.pendingLabel === best.label && now >= prev.pendingSince
        ? prev.pendingSince
        : now
    if (now - pendingSince >= HYSTERESIS_PERSISTENCE_SEC || !incumbentFit) {
      stabilizer.entries.set(stabKey, {
        confirmed: candidateFormation,
        confirmedTemplateLabel: best.templateLabel,
        lastTimestamp: referenceTime ?? prev.lastTimestamp,
        pendingLabel: null,
        pendingSince: 0,
      })
      return candidateFormation
    }

    const heldFormation = assembleFormationFromFit(
      side,
      phase,
      rawAnchors,
      incumbentFit,
      best.w2,
      meanRoleVar,
      nFrames,
      evidence
    )
    stabilizer.entries.set(stabKey, {
      confirmed: heldFormation,
      confirmedTemplateLabel: incumbentFit.templateLabel,
      lastTimestamp: referenceTime ?? prev.lastTimestamp,
      pendingLabel: best.label,
      pendingSince,
    })
    return heldFormation
  }

  // 5. Fallback for non-standard outfield counts (e.g. small-sided / partial data):
  //    1D CKmeans along attacking axis + asymmetric fullback adjustment.
  const shapeXs = rawAnchors.map(a => a.shapeX)
  const { assignment } = detectLines(shapeXs)
  const anchors: FormationRoleAnchor[] = rawAnchors.map((a, idx) => ({
    ...a,
    line: assignment[idx] ?? 0,
  }))
  adjustAsymmetricFullbacks(anchors)

  const maxLine = anchors.reduce((max, a) => Math.max(max, a.line), 0)
  const lines = new Array<number>(maxLine + 1).fill(0)
  for (const a of anchors) {
    lines[a.line] = (lines[a.line] ?? 0) + 1
  }
  const adjustedAssign = anchors.map(a => a.line)
  const silhouette = computeSilhouetteCoefficient(
    shapeXs,
    adjustedAssign,
    lines.length
  )
  const known = KNOWN_FORMATIONS.has(lines.join('-'))
  const confidence = evidence * clamp01(0.5 * silhouette + (known ? 0.5 : 0))

  return {
    teamId: side,
    side,
    label: labelFormation(lines),
    lines,
    confidence,
    phase,
    anchors,
    frameCount: nFrames,
  }
}

/**
 * How many of these frames span `FULL_EVIDENCE_SEC` of play. A frame count
 * alone depends on the data rate: ten frames are ten seconds at 1 Hz but
 * 0.4 s, effectively one snapshot, at 25 Hz. The median step ignores the gaps
 * left by removed dead-ball frames.
 */
function framesForFullEvidence(frames: TrackingFrame[]): number {
  const steps: number[] = []
  for (let i = 1; i < frames.length; i++) {
    const step = num(frames[i]?.timestamp) - num(frames[i - 1]?.timestamp)
    if (step > 0) steps.push(step)
  }
  if (steps.length === 0) return MIN_PHASE_FRAMES
  steps.sort((a, b) => a - b)
  const median = num(steps[Math.floor(steps.length / 2)])
  return Math.max(MIN_PHASE_FRAMES, Math.round(FULL_EVIDENCE_SEC / median))
}

/**
 * Selects the frames matching a team's requested possession phase, preferring
 * the inner `±primaryWindowHalfSec` window. When that holds fewer than
 * `fullEvidenceFrames` of the phase, expands into the wider supplied slice (or
 * falls back to `'all'` alive frames when possession data is absent).
 */
function selectTeamPhaseFrames(
  frames: TrackingFrame[],
  possessions: (TeamSide | null)[],
  hasAnyPossession: boolean,
  side: TeamSide,
  desiredPhase: ResolvedFormationPhase,
  fullEvidenceFrames: number,
  referenceTime: number | undefined,
  primaryWindowHalfSec: number | undefined
): { selected: TrackingFrame[]; resolvedPhase: ResolvedFormationPhase } {
  const inPrimary = (f: TrackingFrame) =>
    referenceTime === undefined ||
    primaryWindowHalfSec === undefined ||
    (f.timestamp >= referenceTime - primaryWindowHalfSec &&
      f.timestamp <= referenceTime + primaryWindowHalfSec)

  const primaryAll = frames.filter(inPrimary)
  const fallbackAll =
    primaryAll.length >= MIN_PHASE_FRAMES ? primaryAll : frames

  if (desiredPhase === 'all' || !hasAnyPossession) {
    return { selected: fallbackAll, resolvedPhase: 'all' }
  }

  const matchesPhase = (atk: TeamSide | null): boolean => {
    if (atk === null) return false
    return desiredPhase === 'in_possession' ? atk === side : atk !== side
  }

  const primaryPhase: TrackingFrame[] = []
  const widerPhase: TrackingFrame[] = []
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    if (!f || !matchesPhase(possessions[i] ?? null)) continue
    widerPhase.push(f)
    if (inPrimary(f)) primaryPhase.push(f)
  }

  if (primaryPhase.length >= fullEvidenceFrames) {
    return { selected: primaryPhase, resolvedPhase: desiredPhase }
  }
  if (widerPhase.length >= MIN_PHASE_FRAMES) {
    return { selected: widerPhase, resolvedPhase: desiredPhase }
  }
  return { selected: fallbackAll, resolvedPhase: 'all' }
}

/**
 * Computes the role-based formation for both teams over the supplied frames.
 * Supports possession-phase separation (`'auto'`, `'in_possession'`,
 * `'out_of_possession'`, `'all'`) and optional temporal hysteresis.
 */
export function computeFormation(
  frames: TrackingFrame[],
  opts: FormationOptions
): FormationResult {
  const maxIterations = opts.maxIterations ?? 8
  const maxSamples = opts.maxSamples ?? 400
  const epsilon = opts.epsilon ?? 0.015
  const phaseMode = opts.phaseMode ?? 'all'

  // Exclude dead-ball frames before possession inference and role averaging.
  const aliveFrames = frames.filter(f => !isFrameDead(f))
  if (aliveFrames.length < MIN_PHASE_FRAMES) {
    return { home: null, away: null }
  }

  const fullEvidenceFrames = framesForFullEvidence(aliveFrames)
  const needsPossession = phaseMode !== 'all'
  const possessions = needsPossession ? inferFramePossessions(aliveFrames) : []
  const hasAnyPossession = needsPossession && possessions.some(p => p !== null)

  const activeAtk =
    phaseMode === 'auto' && hasAnyPossession
      ? resolveActivePossession(aliveFrames, possessions, opts.referenceTime)
      : null

  const desiredPhaseFor = (side: TeamSide): ResolvedFormationPhase => {
    if (phaseMode === 'in_possession') return 'in_possession'
    if (phaseMode === 'out_of_possession') return 'out_of_possession'
    if (phaseMode === 'auto' && activeAtk !== null) {
      return activeAtk === side ? 'in_possession' : 'out_of_possession'
    }
    return 'all'
  }

  const buildSide = (side: TeamSide): TeamFormation | null => {
    const gkId = side === 'home' ? opts.homeGkId : opts.awayGkId
    const desired = desiredPhaseFor(side)
    const { selected, resolvedPhase } = selectTeamPhaseFrames(
      aliveFrames,
      possessions,
      hasAnyPossession,
      side,
      desired,
      fullEvidenceFrames,
      opts.referenceTime,
      opts.primaryWindowHalfSec
    )

    let {
      frames: fp,
      k,
      fullCount,
    } = collectTeamFrames(selected, side, gkId, maxSamples)
    let effectivePhase = resolvedPhase

    // If modal-k filtering left fewer than MIN_PHASE_FRAMES on the phase subset,
    // fall back gracefully to all alive frames in the window.
    if (fp.length < MIN_PHASE_FRAMES && effectivePhase !== 'all') {
      const fallback = selectTeamPhaseFrames(
        aliveFrames,
        possessions,
        false,
        side,
        'all',
        fullEvidenceFrames,
        opts.referenceTime,
        opts.primaryWindowHalfSec
      )
      const retry = collectTeamFrames(fallback.selected, side, gkId, maxSamples)
      fp = retry.frames
      k = retry.k
      fullCount = retry.fullCount
      effectivePhase = 'all'
    }

    if (k === 0 || fp.length < MIN_PHASE_FRAMES) {
      // Hold previous confirmed phase formation if available within reset gap.
      if (opts.stabilizer && opts.referenceTime !== undefined) {
        const prev = opts.stabilizer.entries.get(`${side}:${desired}`)
        if (
          prev &&
          Math.abs(opts.referenceTime - prev.lastTimestamp) <=
            HYSTERESIS_RESET_GAP_SEC
        ) {
          return prev.confirmed
        }
      }
      return null
    }

    return buildTeamFormation(
      side,
      effectivePhase,
      fp,
      k,
      Math.min(1, fullCount / fullEvidenceFrames),
      maxIterations,
      epsilon,
      opts.referenceTime,
      opts.stabilizer
    )
  }

  return { home: buildSide('home'), away: buildSide('away') }
}
