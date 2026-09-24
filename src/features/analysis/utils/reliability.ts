/**
 * Additional inter-rater reliability metrics that complement Cohen's kappa
 * (see `kappa.ts`). All operate on the frame-by-frame annotation CSV export
 * (one row per frame; `Annotation_Label` holds the labels active at that frame,
 * multiple overlapping labels joined by "; ").
 *
 * - `calculateTemporalIoU`   — temporal overlap (Jaccard) of when two raters
 *   marked each label, robust to boundary jitter and background prevalence.
 * - `calculateBinaryIndices` — event present/absent 2×2 diagnostics: Cohen κ,
 *   PABAK, Prevalence Index, Bias Index. These explain the "kappa paradox"
 *   (high agreement but low κ when one class — here the empty background —
 *   dominates).
 * - `calculateFleissKappa`   — chance-corrected agreement for ≥3 raters.
 */

import { TAG_SEPARATOR } from '@/lib/tag-separator'
import {
  annotationCategory,
  parseAnnotationCSV,
  type AnnotationRow,
} from './kappa'

type TargetColumn = keyof AnnotationRow

/** Build a frame → raw column-value map (trimmed) from parsed rows. */
function frameValueMap(
  rows: AnnotationRow[],
  column: TargetColumn
): Map<number, string> {
  const map = new Map<number, string>()
  for (const r of rows) {
    map.set(r.Frame, String(r[column] ?? '').trim())
  }
  return map
}

/** Split a frame's compound label value ("A; B") into atomic labels. */
function splitLabels(value: string): string[] {
  if (!value) return []
  return value
    .split(TAG_SEPARATOR)
    .map(s => s.trim())
    .filter(s => s.length > 0)
}

function intersectionSize(a: Set<number>, b: Set<number>): number {
  // Iterate the smaller set for speed.
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let n = 0
  for (const v of small) if (large.has(v)) n++
  return n
}

// ─────────────────────────── Temporal IoU / Jaccard ───────────────────────────

export interface LabelIoU {
  label: string
  /** |A ∩ B| / |A ∪ B| over frames covered by this label. */
  iou: number
  intersection: number
  union: number
}

export interface TemporalIoUResult {
  /** Any-event IoU: frames where either rater marked *something*. */
  overall: number
  overallIntersection: number
  overallUnion: number
  /** Per-label temporal overlap, sorted by union size (most-annotated first). */
  perLabel: LabelIoU[]
}

/**
 * Temporal overlap (Jaccard index) of the two raters' annotated time.
 *
 * For each label L, `IoU(L) = |frames both marked L| / |frames either marked L|`.
 * This measures how much the raters' L-periods coincide — unlike frame-by-frame
 * kappa it is not diluted by the (dominant) unannotated background and is
 * tolerant of small onset/offset disagreements only in proportion to their size.
 */
export function calculateTemporalIoU(
  fileA: string,
  fileB: string,
  targetColumn: TargetColumn = 'Annotation_Label'
): TemporalIoUResult {
  const mapA = frameValueMap(parseAnnotationCSV(fileA), targetColumn)
  const mapB = frameValueMap(parseAnnotationCSV(fileB), targetColumn)

  const frames = new Set<number>([...mapA.keys(), ...mapB.keys()])

  const aByLabel = new Map<string, Set<number>>()
  const bByLabel = new Map<string, Set<number>>()
  const aAny = new Set<number>()
  const bAny = new Set<number>()

  const add = (
    byLabel: Map<string, Set<number>>,
    anySet: Set<number>,
    labels: string[],
    frame: number
  ) => {
    if (labels.length > 0) anySet.add(frame)
    for (const l of labels) {
      let s = byLabel.get(l)
      if (!s) {
        s = new Set<number>()
        byLabel.set(l, s)
      }
      s.add(frame)
    }
  }

  for (const f of frames) {
    add(aByLabel, aAny, splitLabels(mapA.get(f) ?? ''), f)
    add(bByLabel, bAny, splitLabels(mapB.get(f) ?? ''), f)
  }

  const overallInter = intersectionSize(aAny, bAny)
  const overallUnion = aAny.size + bAny.size - overallInter

  const labels = new Set<string>([...aByLabel.keys(), ...bByLabel.keys()])
  const perLabel: LabelIoU[] = []
  for (const label of labels) {
    const a = aByLabel.get(label) ?? new Set<number>()
    const b = bByLabel.get(label) ?? new Set<number>()
    const inter = intersectionSize(a, b)
    const union = a.size + b.size - inter
    perLabel.push({
      label,
      iou: union > 0 ? inter / union : 1,
      intersection: inter,
      union,
    })
  }
  perLabel.sort((x, y) => y.union - x.union)

  return {
    // Jaccard(∅, ∅) = 1 by convention (they agree there is nothing).
    overall: overallUnion > 0 ? overallInter / overallUnion : 1,
    overallIntersection: overallInter,
    overallUnion,
    perLabel,
  }
}

// ─────────────────── PABAK / Prevalence Index / Bias Index ───────────────────

export interface BinaryIndices {
  /** Both raters marked an event. */
  n11: number
  /** Rater A marked, B did not. */
  n12: number
  /** Rater B marked, A did not. */
  n21: number
  /** Neither marked (background). */
  n22: number
  n: number
  observedAgreement: number
  expectedAgreement: number
  /** Cohen's κ on the 2×2 event-present/absent table. */
  kappa: number
  /** Prevalence-Adjusted Bias-Adjusted Kappa = 2·Po − 1. */
  pabak: number
  /** |n11 − n22| / N — how skewed event vs background is (drives the paradox). */
  prevalenceIndex: number
  /** |n12 − n21| / N — how much one rater systematically over-marks. */
  biasIndex: number
}

/**
 * Binary "event present vs absent" reliability diagnostics.
 *
 * Collapses each frame to whether the selected column is non-empty (an event)
 * for each rater, then reports Cohen κ plus PABAK, Prevalence Index and Bias
 * Index (Byrt, Bishop & Carlin 1993). These isolate *detection* agreement from
 * *label* agreement and explain why the multi-label κ can be low while raw
 * agreement is high: a large Prevalence Index means the empty background
 * dominates; a large Bias Index means one rater annotates far more than the
 * other.
 */
export function calculateBinaryIndices(
  fileA: string,
  fileB: string,
  targetColumn: TargetColumn = 'Annotation_Label'
): BinaryIndices {
  const mapA = frameValueMap(parseAnnotationCSV(fileA), targetColumn)
  const mapB = frameValueMap(parseAnnotationCSV(fileB), targetColumn)
  const frames = new Set<number>([...mapA.keys(), ...mapB.keys()])

  let n11 = 0
  let n12 = 0
  let n21 = 0
  let n22 = 0
  for (const f of frames) {
    const aPresent = splitLabels(mapA.get(f) ?? '').length > 0
    const bPresent = splitLabels(mapB.get(f) ?? '').length > 0
    if (aPresent && bPresent) n11++
    else if (aPresent) n12++
    else if (bPresent) n21++
    else n22++
  }

  const n = n11 + n12 + n21 + n22
  if (n === 0) {
    return {
      n11,
      n12,
      n21,
      n22,
      n: 0,
      observedAgreement: 0,
      expectedAgreement: 0,
      kappa: 0,
      pabak: 0,
      prevalenceIndex: 0,
      biasIndex: 0,
    }
  }

  const po = (n11 + n22) / n
  const rowApos = n11 + n12
  const rowAneg = n21 + n22
  const colBpos = n11 + n21
  const colBneg = n12 + n22
  const pe = (rowApos * colBpos + rowAneg * colBneg) / (n * n)

  // Same degenerate-case guard as calculateKappa (Pe → 1 forces Po = 1).
  const kappa = 1 - pe < 1e-9 ? (po > 1 - 1e-9 ? 1 : 0) : (po - pe) / (1 - pe)

  return {
    n11,
    n12,
    n21,
    n22,
    n,
    observedAgreement: po,
    expectedAgreement: pe,
    kappa,
    pabak: 2 * po - 1,
    prevalenceIndex: Math.abs(n11 - n22) / n,
    biasIndex: Math.abs(n12 - n21) / n,
  }
}

// ──────────────────────── Bootstrap CI for Cohen's κ ────────────────────────

export interface KappaCI {
  /** Point estimate on the full sample (matches calculateKappa). */
  kappa: number
  lower: number
  upper: number
  iterations: number
  /** Two-sided significance level (0.05 → 95% CI). */
  alpha: number
}

/** Small seedable PRNG (mulberry32) so bootstrap runs are reproducible in tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Cohen's κ from an agreement count + label marginals (no full matrix needed). */
function kappaFromCounts(
  agree: number,
  rowCount: Int32Array,
  colCount: Int32Array,
  n: number
): number {
  if (n === 0) return 0
  const po = agree / n
  let sumPe = 0
  for (let k = 0; k < rowCount.length; k++) {
    sumPe += (rowCount[k] ?? 0) * (colCount[k] ?? 0)
  }
  const pe = sumPe / (n * n)
  return 1 - pe < 1e-9 ? (po > 1 - 1e-9 ? 1 : 0) : (po - pe) / (1 - pe)
}

/**
 * Percentile bootstrap confidence interval for the two-rater Cohen's κ.
 *
 * Resamples the paired per-frame observations (the same union-of-frames pairing
 * `calculateKappa` uses) with replacement `iterations` times, recomputes κ each
 * time, and takes the empirical α/2 and 1−α/2 percentiles. A CI that stays well
 * above 0 is the usual bar for "reliable"; a wide CI flags too little data.
 */
export function bootstrapKappaCI(
  fileA: string,
  fileB: string,
  targetColumn: TargetColumn = 'Annotation_Label',
  options: { iterations?: number; alpha?: number; seed?: number } = {}
): KappaCI {
  const iterations = options.iterations ?? 1000
  const alpha = options.alpha ?? 0.05
  const random =
    options.seed !== undefined ? mulberry32(options.seed) : Math.random

  const mapA = frameValueMap(parseAnnotationCSV(fileA), targetColumn)
  const mapB = frameValueMap(parseAnnotationCSV(fileB), targetColumn)
  const frames = new Set<number>([...mapA.keys(), ...mapB.keys()])

  // Encode labels as integer ids; empty → "No Annotation" (as in calculateKappa).
  const labelId = new Map<string, number>()
  const idOf = (raw: string): number => {
    const key = annotationCategory(raw)
    let id = labelId.get(key)
    if (id === undefined) {
      id = labelId.size
      labelId.set(key, id)
    }
    return id
  }

  const aIds: number[] = []
  const bIds: number[] = []
  for (const f of frames) {
    aIds.push(idOf((mapA.get(f) ?? '').trim()))
    bIds.push(idOf((mapB.get(f) ?? '').trim()))
  }
  const n = aIds.length
  const k = labelId.size

  if (n === 0) return { kappa: 0, lower: 0, upper: 0, iterations, alpha }

  const aArr = Int32Array.from(aIds)
  const bArr = Int32Array.from(bIds)
  const rowCount = new Int32Array(k)
  const colCount = new Int32Array(k)

  const kappaOfIndices = (draw: (i: number) => number): number => {
    rowCount.fill(0)
    colCount.fill(0)
    let agree = 0
    for (let i = 0; i < n; i++) {
      const idx = draw(i)
      const a = aArr[idx] ?? 0
      const b = bArr[idx] ?? 0
      if (a === b) agree++
      rowCount[a] = (rowCount[a] ?? 0) + 1
      colCount[b] = (colCount[b] ?? 0) + 1
    }
    return kappaFromCounts(agree, rowCount, colCount, n)
  }

  // Point estimate uses each observation once (identity draw).
  const point = kappaOfIndices(i => i)

  const samples = new Float64Array(iterations)
  for (let b = 0; b < iterations; b++) {
    samples[b] = kappaOfIndices(() => (random() * n) | 0)
  }
  samples.sort()

  const percentile = (p: number): number => {
    const idx = Math.min(
      iterations - 1,
      Math.max(0, Math.round(p * (iterations - 1)))
    )
    return samples[idx] ?? point
  }

  return {
    kappa: point,
    lower: percentile(alpha / 2),
    upper: percentile(1 - alpha / 2),
    iterations,
    alpha,
  }
}

// ───────────────────────────── Fleiss' kappa ─────────────────────────────

export interface FleissResult {
  kappa: number
  /** Mean per-subject agreement (P̄). */
  observedAgreement: number
  /** Expected agreement by chance (P̄ₑ = Σ pⱼ²). */
  expectedAgreement: number
  /** Number of rated units (frames). */
  subjects: number
  /** Number of raters (files). */
  raters: number
  /** Number of distinct categories (incl. "No Annotation"). */
  categories: number
}

/**
 * Fleiss' κ for a fixed number of raters (n ≥ 2) over the same units.
 *
 * Each frame is a subject; each file is a rater whose category at that frame is
 * its (compound) label value, or "No Annotation" when empty — matching how
 * Cohen's kappa treats overlapping labels as one compound category. A frame
 * absent from a file is treated as that rater marking "No Annotation", keeping
 * the rater count constant (a requirement of classic Fleiss).
 *
 * With exactly 2 raters Fleiss reduces to Scott's π (uses pooled marginals),
 * which differs slightly from Cohen's κ — that is expected. Intended for ≥3.
 */
export function calculateFleissKappa(
  files: string[],
  targetColumn: TargetColumn = 'Annotation_Label'
): FleissResult {
  const raters = files.length
  if (raters < 2) {
    throw new Error("Fleiss' kappa requires at least 2 raters")
  }

  const maps = files.map(f =>
    frameValueMap(parseAnnotationCSV(f), targetColumn)
  )
  const frames = new Set<number>()
  for (const m of maps) for (const k of m.keys()) frames.add(k)

  const category = (v: string | undefined): string => {
    return annotationCategory(v ?? '')
  }

  const catTotals = new Map<string, number>()
  let sumPi = 0
  let subjects = 0

  for (const f of frames) {
    const counts = new Map<string, number>()
    for (const m of maps) {
      const cat = category(m.get(f))
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
      catTotals.set(cat, (catTotals.get(cat) ?? 0) + 1)
    }
    let sumSq = 0
    for (const c of counts.values()) sumSq += c * c
    // Per-subject agreement. raters ≥ 2 so the denominator is non-zero.
    sumPi += (sumSq - raters) / (raters * (raters - 1))
    subjects++
  }

  if (subjects === 0) {
    return {
      kappa: 0,
      observedAgreement: 0,
      expectedAgreement: 0,
      subjects: 0,
      raters,
      categories: 0,
    }
  }

  const pBar = sumPi / subjects
  let pBarE = 0
  for (const total of catTotals.values()) {
    const pj = total / (subjects * raters)
    pBarE += pj * pj
  }

  const kappa =
    1 - pBarE < 1e-9 ? (pBar > 1 - 1e-9 ? 1 : 0) : (pBar - pBarE) / (1 - pBarE)

  return {
    kappa,
    observedAgreement: pBar,
    expectedAgreement: pBarE,
    subjects,
    raters,
    categories: catTotals.size,
  }
}
