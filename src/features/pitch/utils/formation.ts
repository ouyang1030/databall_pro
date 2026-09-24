/**
 * Formation detection from tracking data (role-based, V2).
 *
 * Pipeline (per team, goalkeeper excluded):
 *   1. Normalise every frame so the team always attacks +x ("own goal → opponent
 *      goal"). Tracking data already has the home team attacking left→right, so
 *      home keeps its coordinates and away is mirrored through the origin.
 *   2. Role normalisation (Bialkowski et al., 2014): players swap positions over
 *      time, so we don't average by jersey id. Instead we assign the K outfield
 *      players of each frame to K persistent "role slots" via the Hungarian
 *      algorithm, then refine the slot templates with an EM loop. The average of
 *      a slot is a stable anchor regardless of who occupied it.
 *   3. Line detection + labelling: cluster the role anchors along the attacking
 *      axis into 3 or 4 bands and read off the formation (e.g. "4-3-3").
 *
 * Each role anchor carries both its centred shape (used live by
 * `assignPlayersToLines` to map the current frame's players onto lines) and its
 * de-normalised average data position.
 */

import type { TeamSide, TrackingFrame } from '@/shared/types/tracking'
import { isGoalkeeper } from './goalkeeper'

/** A single persistent role slot, averaged over the analysis window. */
export interface FormationRoleAnchor {
  /** Centred shape coordinates in the normalised (own→opponent = +x) frame. */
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
  /** Formation label such as "4-3-3" or "4-2-3-1". */
  label: string
  /** Player counts per line, from defence to attack, e.g. [4, 3, 3]. */
  lines: number[]
  /** 0–1 quality estimate based on line separation and template recognition. */
  confidence: number
  anchors: FormationRoleAnchor[]
  /** Number of sampled full frames that contributed (see `maxSamples`). */
  frameCount: number
}

export interface FormationResult {
  home: TeamFormation | null
  away: TeamFormation | null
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
  /** Convergence threshold for template movement in metres. Default 0.05. */
  epsilon?: number
}

/** Common real-world formations, used only to disambiguate 3 vs 4 lines. */
const KNOWN_FORMATIONS = new Set([
  // 3 lines
  '4-4-2',
  '4-3-3',
  '3-5-2',
  '3-4-3',
  '5-3-2',
  '4-5-1',
  '5-4-1',
  '2-3-5',
  '3-2-5',
  '2-4-4',
  // 4 lines
  '4-2-3-1',
  '4-3-2-1',
  '4-1-4-1',
  '3-1-4-2',
  '4-2-2-2',
])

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
 * Reads a dense numeric array element as a plain `number`. Indices are always in
 * range here, but `noUncheckedIndexedAccess` widens reads to `number | undefined`;
 * this collapses that back without non-null assertions (forbidden by lint).
 */
function num(v: number | undefined): number {
  return v ?? 0
}

// ── Hungarian assignment ────────────────────────────────────────────────────

/**
 * Solves the square linear assignment problem (minimisation) with the classic
 * O(n³) Hungarian algorithm using potentials. `costFlat` is a row-major n×n
 * matrix. Returns `assign` where `assign[row] = col`.
 *
 * Typed arrays are used throughout so indexing yields `number` (sidestepping
 * `noUncheckedIndexedAccess`) and to keep the per-frame inner loop allocation-light.
 */
export function solveAssignment(costFlat: Float64Array, n: number): Int32Array {
  const assign = new Int32Array(n).fill(-1)
  if (n === 0) return assign

  const INF = Infinity
  // 1-indexed potentials/bookkeeping arrays (index 0 is the virtual start node).
  const u = new Float64Array(n + 1)
  const v = new Float64Array(n + 1)
  const p = new Int32Array(n + 1) // p[j] = row matched to column j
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

    // Augment along the path.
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

// ── 1D Dynamic Programming clustering (CKmeans) for line detection ───────────

interface KMeans1DResult {
  /** Cluster centres sorted ascending. */
  centers: number[]
  /** For each input value, the index of its (sorted) cluster. */
  assignment: number[]
}

export function ckmeans1d(values: number[], k: number): KMeans1DResult {
  const n = values.length
  if (n === 0) return { centers: [], assignment: [] }
  if (n <= k) {
    // If fewer points than clusters, each point is its own cluster center
    const sorted = [...values].sort((a, b) => a - b)
    const assignment = values.map(val => sorted.indexOf(val))
    return { centers: sorted, assignment }
  }

  // 1. Sort values and keep track of original indices
  const indexed = values.map((val, idx) => ({ val, idx }))
  indexed.sort((a, b) => a.val - b.val)
  const sortedVals = indexed.map(item => item.val)

  // 2. Precompute prefix sums for O(1) range variance computation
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

  // 3. DP table: D[k][i] stores min error for k clusters partitioning first i elements
  const D = Array.from({ length: k + 1 }, () => new Float64Array(n + 1))
  const backtrack = Array.from({ length: k + 1 }, () => new Int32Array(n + 1))

  // Base case: 1 cluster
  for (let i = 1; i <= n; i++) {
    const d1 = D[1]
    if (d1) d1[i] = getError(1, i)
  }

  // Fill DP table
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

  // 4. Backtrack to find optimal contiguous partitions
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

  // 5. Map back to original indices
  const assignment = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const originalIdx = indexed[i]?.idx ?? i
    assignment[originalIdx] = sortedAssignment[i] ?? 0
  }

  // 6. Compute centers (already sorted because values were sorted)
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
 * Computes the 1D Silhouette Coefficient to evaluate the quality of clustering.
 * Returns a value in [0, 1] representing the clustering structure quality.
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

    // 1. Compute a(i): average distance to other points in the same cluster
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

    // 2. Compute b(i): average distance to points in the nearest other cluster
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

    // 3. Compute silhouette for point i
    if (sameCount === 0) {
      continue
    }
    const denom = Math.max(ai, bi)
    if (denom > 0) {
      totalSilhouette += (bi - ai) / denom
    }
  }

  // Average over all points, then map [-1, 1] range to [0, 1] (or just clamp negative to 0)
  const avgSilhouette = totalSilhouette / n
  return Math.max(0, avgSilhouette)
}

interface LineDetection {
  /** Player counts per line, defence → attack. */
  lines: number[]
  /** Line index per anchor (matching the input order). */
  assignment: number[]
  confidence: number
}

/** Minimum centre-to-centre gap (metres) required to trust a 4-line split. */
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

  // Mean shapeX of defensive line
  const meanX0 = line0.reduce((sum, a) => sum + a.shapeX, 0) / line0.length

  for (const a of anchors) {
    if (a.line === 1) {
      // Lateral width check in normalized shape coordinates
      const isWide = Math.abs(a.shapeY) > 15.0
      if (!isWide) continue

      // Check if there is already a fullback on the same flank in Line 0
      const isSameFlank = (d: FormationRoleAnchor) =>
        (a.shapeY > 0 && d.shapeY > 0 && d.shapeY > 12.0) ||
        (a.shapeY < 0 && d.shapeY < 0 && d.shapeY < -12.0)

      const hasFullbackSameSide = line0.some(isSameFlank)

      if (!hasFullbackSameSide) {
        // Check if they are not too far forward (e.g. within 15 meters of defensive line center)
        const distFromDefenseX = a.shapeX - meanX0
        if (distFromDefenseX < 15.0) {
          a.line = 0
        }
      }
    }
  }
}

/**
 * Clusters anchors along the attacking axis into 3 or 4 lines and decides which
 * split to trust. Prefers a recognised real-world formation; otherwise falls
 * back to 3 lines unless a 4-line split is clearly separated.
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

  // Confidence: blend line separation (Silhouette Coefficient) against template recognition.
  const silhouette = computeSilhouetteCoefficient(
    shapeXs,
    chosen.assignment,
    chosen.centers.length
  )
  const sepScore = silhouette
  const known = KNOWN_FORMATIONS.has(lines.join('-'))
  const confidence = Math.max(
    0,
    Math.min(1, 0.5 * sepScore + (known ? 0.5 : 0))
  )

  return { lines, assignment: chosen.assignment, confidence }
}

export function labelFormation(lines: number[]): string {
  return lines.join('-')
}

// ── Per-frame live assignment (for real-time formation lines) ──────────────────

export interface LivePlayerPoint {
  /** Data coordinates (not normalised, not flipped). */
  x: number
  y: number
}

/**
 * Assigns the current frame's outfield players to the learned role slots via the
 * Hungarian algorithm and returns the line index for each input player (same
 * order). Matching is done in the normalised (own→opponent = +x), centroid-centred
 * frame so it is translation invariant. This lets the formation lines connect the
 * real players and deform in real time, while the role/line structure stays the
 * one detected over the analysis window.
 */
export function assignPlayersToLines(
  anchors: FormationRoleAnchor[],
  players: LivePlayerPoint[],
  side: TeamSide
): number[] {
  const m = players.length
  const k = anchors.length
  if (m === 0 || k === 0) return []

  // Normalise to own→opponent and find the live centroid. `side` is already
  // two-state here, so mirroring on it is a genuine binary choice — unlike
  // `PlayerPosition.side`, which has a third state and must never collapse.
  const mirrored = side === 'away'

  const cnx: number[] = []
  const cny: number[] = []
  let cx = 0
  let cy = 0
  for (const p of players) {
    const x = mirrored ? -p.x : p.x
    const y = mirrored ? -p.y : p.y
    cnx.push(x)
    cny.push(y)
    cx += x
    cy += y
  }
  cx /= m
  cy /= m

  // Rectangular assignment padded to a square: dummy roles cost LARGE so real
  // players avoid them; dummy players cost 0 so they soak any leftover roles.
  const size = Math.max(m, k)
  const LARGE = 1e9
  const cost = new Float64Array(size * size)
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      const a = j < k ? anchors[j] : undefined
      let c = 0
      if (i < m && a) {
        const dx = num(cnx[i]) - cx - a.shapeX
        const dy = num(cny[i]) - cy - a.shapeY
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
    // Fallback (only when padded out): nearest line template by x.
    const px = num(cnx[i]) - cx
    let best = 0
    let bestD = Infinity
    for (let j = 0; j < k; j++) {
      const aj = anchors[j]
      if (!aj) continue
      const d = Math.abs(px - aj.shapeX)
      if (d < bestD) {
        bestD = d
        best = aj.line
      }
    }
    lines.push(best)
  }
  return lines
}

// ── Role normalisation (Hungarian + EM) ───────────────────────────────────────

interface FramePoints {
  px: Float64Array
  py: Float64Array
}

/**
 * Builds normalised (own→opponent = +x) outfield point sets for one team, keeping
 * only frames that contain exactly `k` outfield players. The goalkeeper is
 * excluded. Frames are sampled evenly so the solver stays bounded.
 *
 * Membership is `pl.side === side`, not `(pl.side === 'home') !== isHome`.
 * `PlayerPosition.side` is three-state: `null` means the dataset never
 * attributed the player to a side, and the boolean form silently filed every
 * one of those into the away formation — inflating its modal team size `k`
 * with bodies that are not on that team, which is enough to change the
 * detected shape. Unattributed players now join neither team.
 */
function collectTeamFrames(
  frames: TrackingFrame[],
  side: TeamSide,
  gkId: string | null,
  maxSamples: number
): { frames: FramePoints[]; k: number } {
  // Two-state from here on: `side` is the team being built, so mirroring is a
  // genuine binary choice rather than a collapsed tri-state.
  const mirrored = side === 'away'

  // First pass: distribution of outfield counts to pick the modal team size.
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
  if (k === 0) return { frames: [], k: 0 }

  // Indices of frames with exactly k outfield players.
  const fullIdx: number[] = []
  for (let i = 0; i < frames.length; i++) {
    if (rawCounts[i] === k) fullIdx.push(i)
  }
  if (fullIdx.length === 0) return { frames: [], k }

  // Even sampling across the window.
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
      // Normalise: home attacks +x already; mirror away through the origin.
      px[w] = mirrored ? -pl.x : pl.x
      py[w] = mirrored ? -pl.y : pl.y
      w++
    }
    if (w === k) out.push({ px, py })
  }
  return { frames: out, k }
}

function buildTeamFormation(
  side: TeamSide,
  framePoints: FramePoints[],
  k: number,
  maxIterations: number,
  epsilon: number
): TeamFormation | null {
  const mirrored = side === 'away'
  if (framePoints.length < 5 || k < 1) return null

  // Centre each frame on its own centroid (translation invariance).
  const cx = new Float64Array(framePoints.length)
  const cy = new Float64Array(framePoints.length)
  let meanCx = 0
  let meanCy = 0
  for (let i = 0; i < framePoints.length; i++) {
    const fp = framePoints[i]
    if (!fp) continue
    let sx = 0
    let sy = 0
    for (let j = 0; j < k; j++) {
      sx += num(fp.px[j])
      sy += num(fp.py[j])
    }
    cx[i] = sx / k
    cy[i] = sy / k
    meanCx += num(cx[i])
    meanCy += num(cy[i])
  }
  meanCx /= framePoints.length
  meanCy /= framePoints.length

  // Initialise templates from the first frame, sorted by (x, y) for stable seeds.
  const seed = framePoints[0]
  if (!seed) return null
  const seedPts: { x: number; y: number }[] = []
  for (let j = 0; j < k; j++) {
    seedPts.push({
      x: num(seed.px[j]) - num(cx[0]),
      y: num(seed.py[j]) - num(cy[0]),
    })
  }
  seedPts.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))
  const tx = new Float64Array(k)
  const ty = new Float64Array(k)
  for (let j = 0; j < k; j++) {
    tx[j] = seedPts[j]?.x ?? 0
    ty[j] = seedPts[j]?.y ?? 0
  }

  const cost = new Float64Array(k * k)
  // Accumulators reused across iterations.
  const sumX = new Float64Array(k)
  const sumY = new Float64Array(k)
  const counts = new Int32Array(k)

  for (let iter = 0; iter < maxIterations; iter++) {
    sumX.fill(0)
    sumY.fill(0)
    counts.fill(0)

    for (let fi = 0; fi < framePoints.length; fi++) {
      const fp = framePoints[fi]
      if (!fp) continue
      const fcx = num(cx[fi])
      const fcy = num(cy[fi])
      // cost[player i][role j] = squared distance from centred player to template.
      for (let i = 0; i < k; i++) {
        const pxi = num(fp.px[i]) - fcx
        const pyi = num(fp.py[i]) - fcy
        const base = i * k
        for (let j = 0; j < k; j++) {
          const dx = pxi - num(tx[j])
          const dy = pyi - num(ty[j])
          cost[base + j] = dx * dx + dy * dy
        }
      }
      const assign = solveAssignment(cost, k)
      for (let i = 0; i < k; i++) {
        const role = num(assign[i])
        if (role < 0) continue
        sumX[role] = num(sumX[role]) + (num(fp.px[i]) - fcx)
        sumY[role] = num(sumY[role]) + (num(fp.py[i]) - fcy)
        counts[role] = num(counts[role]) + 1
      }
    }

    let move = 0
    for (let j = 0; j < k; j++) {
      if (counts[j] === 0) continue
      const nx = num(sumX[j]) / num(counts[j])
      const ny = num(sumY[j]) / num(counts[j])
      move = Math.max(
        move,
        Math.abs(nx - num(tx[j])),
        Math.abs(ny - num(ty[j]))
      )
      tx[j] = nx
      ty[j] = ny
    }
    if (move < epsilon) break
  }

  // Detect lines on the centred template x's, then assemble anchors.
  const shapeXs: number[] = []
  for (let j = 0; j < k; j++) shapeXs.push(num(tx[j]))
  const { assignment, confidence } = detectLines(shapeXs)

  const anchors: FormationRoleAnchor[] = []
  for (let j = 0; j < k; j++) {
    const shapeX = num(tx[j])
    const shapeY = num(ty[j])
    // Absolute normalised position, then de-normalise back to data coordinates.
    const absX = shapeX + meanCx
    const absY = shapeY + meanCy
    anchors.push({
      shapeX,
      shapeY,
      x: mirrored ? -absX : absX,
      y: mirrored ? -absY : absY,
      line: assignment[j] ?? 0,
    })
  }

  // Adjust for asymmetric advanced fullbacks
  adjustAsymmetricFullbacks(anchors)

  // Re-calculate the adjusted lines array
  const maxLine = anchors.reduce((max, a) => Math.max(max, a.line), 0)
  const lines = new Array<number>(maxLine + 1).fill(0)
  for (const a of anchors) {
    const currentCount = lines[a.line] ?? 0
    lines[a.line] = currentCount + 1
  }

  return {
    teamId: side,
    side,
    label: labelFormation(lines),
    lines,
    confidence,
    anchors,
    frameCount: framePoints.length,
  }
}

/**
 * Computes the role-based formation for both teams over the supplied (already
 * windowed) frames. Returns `null` per team when there is insufficient data.
 */
export function computeFormation(
  frames: TrackingFrame[],
  opts: FormationOptions
): FormationResult {
  const maxIterations = opts.maxIterations ?? 8
  const maxSamples = opts.maxSamples ?? 400
  const epsilon = opts.epsilon ?? 0.05

  const buildSide = (side: TeamSide): TeamFormation | null => {
    const gkId = side === 'home' ? opts.homeGkId : opts.awayGkId
    const { frames: fp, k } = collectTeamFrames(frames, side, gkId, maxSamples)
    if (k === 0) return null
    return buildTeamFormation(side, fp, k, maxIterations, epsilon)
  }

  return { home: buildSide('home'), away: buildSide('away') }
}
