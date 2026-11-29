import { describe, it, expect } from 'vitest'
import {
  calculateTemporalIoU,
  calculateBinaryIndices,
  calculateFleissKappa,
  bootstrapKappaCI,
} from './reliability'
import { calculateKappa } from './kappa'

const HEADER =
  'Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label,Annotation_Notes'

/** Build a frame-by-frame CSV from a list of [frame, label] rows. */
function csv(rows: [number, string][]): string {
  const body = rows.map(([f, label]) => `${f},0,Cat,Sub,${label},`).join('\n')
  return `${HEADER}\n${body}`
}

describe('calculateTemporalIoU', () => {
  it('computes per-label and overall Jaccard over frame coverage', () => {
    // A marks label "A" on frames 1,2,3; B marks "A" on 2,3,4.
    // ∩ = {2,3} = 2, ∪ = {1,2,3,4} = 4 → IoU = 0.5.
    const fileA = csv([
      [1, 'A'],
      [2, 'A'],
      [3, 'A'],
    ])
    const fileB = csv([
      [2, 'A'],
      [3, 'A'],
      [4, 'A'],
    ])

    const res = calculateTemporalIoU(fileA, fileB)
    expect(res.overall).toBeCloseTo(0.5, 10)
    expect(res.overallIntersection).toBe(2)
    expect(res.overallUnion).toBe(4)

    const a = res.perLabel.find(l => l.label === 'A')
    expect(a?.iou).toBeCloseTo(0.5, 10)
    expect(a?.intersection).toBe(2)
    expect(a?.union).toBe(4)
  })

  it('splits compound "A; B" labels into atomic coverage', () => {
    // Frame 1: A has "A; B", B has "A" → label A overlaps, label B only in A.
    const fileA = csv([[1, 'A; B']])
    const fileB = csv([[1, 'A']])

    const res = calculateTemporalIoU(fileA, fileB)
    const a = res.perLabel.find(l => l.label === 'A')
    const b = res.perLabel.find(l => l.label === 'B')
    expect(a?.iou).toBeCloseTo(1, 10) // both marked A on frame 1
    expect(b?.iou).toBeCloseTo(0, 10) // only A marked B → ∩=0, ∪=1
  })

  it('returns IoU=1 for two empty raters (Jaccard of empty sets)', () => {
    const fileA = csv([[1, '']])
    const fileB = csv([[1, '']])
    const res = calculateTemporalIoU(fileA, fileB)
    expect(res.overall).toBe(1)
    expect(res.overallUnion).toBe(0)
  })
})

describe('calculateBinaryIndices (PABAK / PI / BI)', () => {
  it('matches a hand calculation on a 2×2 event-present table', () => {
    // Construct n11=5, n12=1, n21=1, n22=3 (N=10).
    //   Po = 8/10 = 0.8
    //   Pe = (6·6 + 4·4)/100 = 0.52
    //   κ  = (0.8−0.52)/(1−0.52) = 0.5833…
    //   PABAK = 2·0.8 − 1 = 0.6
    //   PI = |5−3|/10 = 0.2 ; BI = |1−1|/10 = 0
    const rowsA: [number, string][] = []
    const rowsB: [number, string][] = []
    let f = 0
    for (let i = 0; i < 5; i++, f++) {
      rowsA.push([f, 'X'])
      rowsB.push([f, 'X'])
    } // n11
    rowsA.push([f, 'Y'])
    rowsB.push([f, ''])
    f++ // n12
    rowsA.push([f, ''])
    rowsB.push([f, 'Z'])
    f++ // n21
    for (let i = 0; i < 3; i++, f++) {
      rowsA.push([f, ''])
      rowsB.push([f, ''])
    } // n22

    const r = calculateBinaryIndices(csv(rowsA), csv(rowsB))
    expect(r.n11).toBe(5)
    expect(r.n12).toBe(1)
    expect(r.n21).toBe(1)
    expect(r.n22).toBe(3)
    expect(r.observedAgreement).toBeCloseTo(0.8, 10)
    expect(r.expectedAgreement).toBeCloseTo(0.52, 10)
    expect(r.kappa).toBeCloseTo(0.5833333, 6)
    expect(r.pabak).toBeCloseTo(0.6, 10)
    expect(r.prevalenceIndex).toBeCloseTo(0.2, 10)
    expect(r.biasIndex).toBeCloseTo(0, 10)
  })

  it('flags high prevalence when background dominates', () => {
    // 8 background frames, 1 both-event, 1 A-only → PI large, event κ modest.
    const rowsA: [number, string][] = []
    const rowsB: [number, string][] = []
    let f = 0
    rowsA.push([f, 'E'])
    rowsB.push([f, 'E'])
    f++ // n11 = 1
    rowsA.push([f, 'E'])
    rowsB.push([f, ''])
    f++ // n12 = 1
    for (let i = 0; i < 8; i++, f++) {
      rowsA.push([f, ''])
      rowsB.push([f, ''])
    } // n22 = 8

    const r = calculateBinaryIndices(csv(rowsA), csv(rowsB))
    // PI = |1 − 8|/10 = 0.7 (strong prevalence effect)
    expect(r.prevalenceIndex).toBeCloseTo(0.7, 10)
    // BI = |1 − 0|/10 = 0.1
    expect(r.biasIndex).toBeCloseTo(0.1, 10)
    // PABAK = 2·(9/10) − 1 = 0.8, higher than the plain event κ.
    expect(r.pabak).toBeCloseTo(0.8, 10)
    expect(r.kappa).toBeLessThan(r.pabak)
  })
})

describe('calculateFleissKappa', () => {
  it('returns 1 for unanimous agreement', () => {
    const files = [
      csv([
        [1, 'A'],
        [2, 'A'],
      ]),
      csv([
        [1, 'A'],
        [2, 'A'],
      ]),
      csv([
        [1, 'A'],
        [2, 'A'],
      ]),
    ]
    const r = calculateFleissKappa(files)
    expect(r.raters).toBe(3)
    expect(r.subjects).toBe(2)
    expect(r.kappa).toBe(1)
    expect(r.observedAgreement).toBeCloseTo(1, 10)
  })

  it('matches a hand calculation for 3 raters on one frame (A,A,B)', () => {
    // counts: A=2, B=1 → Σn² = 5 ; Pi = (5−3)/(3·2) = 1/3
    // p_A = 2/3, p_B = 1/3 → P̄ₑ = 5/9
    // κ = (1/3 − 5/9)/(1 − 5/9) = (−2/9)/(4/9) = −0.5
    const files = [csv([[1, 'A']]), csv([[1, 'A']]), csv([[1, 'B']])]
    const r = calculateFleissKappa(files)
    expect(r.observedAgreement).toBeCloseTo(1 / 3, 10)
    expect(r.expectedAgreement).toBeCloseTo(5 / 9, 10)
    expect(r.kappa).toBeCloseTo(-0.5, 10)
    expect(r.categories).toBe(2)
  })

  it('throws with fewer than 2 raters', () => {
    expect(() => calculateFleissKappa([csv([[1, 'A']])])).toThrow()
  })
})

describe('bootstrapKappaCI', () => {
  const fileA = csv([
    [1, 'A'],
    [2, 'A'],
    [3, 'B'],
    [4, 'B'],
    [5, ''],
    [6, 'A'],
  ])
  const fileB = csv([
    [1, 'A'],
    [2, 'B'],
    [3, 'B'],
    [4, ''],
    [5, ''],
    [6, 'A'],
  ])

  it('point estimate matches calculateKappa and CI brackets it', () => {
    const ci = bootstrapKappaCI(fileA, fileB, 'Annotation_Label', {
      iterations: 500,
      seed: 42,
    })
    const point = calculateKappa(fileA, fileB).kappa
    expect(ci.kappa).toBeCloseTo(point, 10)
    expect(ci.lower).toBeLessThanOrEqual(ci.kappa + 1e-9)
    expect(ci.upper).toBeGreaterThanOrEqual(ci.kappa - 1e-9)
    expect(ci.iterations).toBe(500)
  })

  it('is deterministic for a fixed seed', () => {
    const a = bootstrapKappaCI(fileA, fileB, 'Annotation_Label', { seed: 7 })
    const b = bootstrapKappaCI(fileA, fileB, 'Annotation_Label', { seed: 7 })
    expect(a.lower).toBe(b.lower)
    expect(a.upper).toBe(b.upper)
  })

  it('gives a degenerate [1,1] CI for perfect agreement', () => {
    const same = csv([
      [1, 'A'],
      [2, 'B'],
      [3, 'A'],
    ])
    const ci = bootstrapKappaCI(same, same, 'Annotation_Label', {
      iterations: 200,
      seed: 1,
    })
    expect(ci.kappa).toBe(1)
    expect(ci.lower).toBe(1)
    expect(ci.upper).toBe(1)
  })
})

describe('Compound category normalization', () => {
  const header =
    'Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label\n'
  const a = header + '0,0,C,S,A; B; A\n1,1,C,S,\n'
  const b = header + '0,0,C,S,B; A\n1,1,C,S,\n'
  it('uses the same label set in bootstrap and Fleiss estimates', () => {
    expect(
      bootstrapKappaCI(a, b, 'Annotation_Label', { iterations: 20, seed: 1 })
        .kappa
    ).toBe(1)
    expect(calculateFleissKappa([a, b, a]).kappa).toBe(1)
  })
  it('keeps literal background names distinct in every estimate', () => {
    const named = header + '0,0,C,S,No Annotation\n1,1,C,S,\n'
    const empty = header + '0,0,C,S,\n1,1,C,S,\n'
    expect(
      bootstrapKappaCI(named, empty, 'Annotation_Label', {
        iterations: 20,
        seed: 1,
      }).kappa
    ).toBe(0)
    expect(
      calculateFleissKappa([named, empty, empty]).observedAgreement
    ).toBeCloseTo(2 / 3)
  })
})

describe('Dead-ball frames no rater annotated', () => {
  const a = ['A', 'A', 'B', 'B']
  const b = ['A', 'B', 'B', '']
  /** `labels` while the ball is dead, then blank frames with `status`. */
  const withBlanks = (labels: string[], ...status: string[]) =>
    [
      `${HEADER},ball_status`,
      ...labels.map((label, f) => `${f},0,Cat,Sub,${label},,dead`),
      ...status.map((s, i) => `${100 + i},0,,,${['', ' ', '; '][i % 3]},,${s}`),
    ].join('\n')
  const dead = ['dead', 'dead', 'dead']

  it('do not change the bootstrap, unlike other blank frames', () => {
    const ci = (...status: string[]) =>
      bootstrapKappaCI(
        withBlanks(a, ...status),
        withBlanks(b, ...status),
        'Annotation_Label',
        { iterations: 200, seed: 3 }
      )
    expect(ci(...dead)).toEqual(ci())
    for (const status of ['alive', '']) {
      const status3 = [status, status, status]
      expect(ci(...status3).kappa).toBe(
        calculateKappa(withBlanks(a, ...status3), withBlanks(b, ...status3))
          .kappa
      )
      expect(ci(...status3).kappa).toBeGreaterThan(ci().kappa)
    }
  })

  it('are not Fleiss subjects, unlike other blank frames', () => {
    const fleiss = (...status: string[]) =>
      calculateFleissKappa([a, b, b].map(r => withBlanks(r, ...status)))
    // Frame 3 counts: only the first rater annotated it.
    expect(fleiss()).toMatchObject({ subjects: 4, excludedFrames: 0 })
    expect(fleiss(...dead)).toEqual({ ...fleiss(), excludedFrames: 3 })
    expect(fleiss('alive', '', 'dead')).toMatchObject({
      subjects: 6,
      excludedFrames: 1,
    })
  })

  it('are not counted by the present/absent indices', () => {
    const status = ['alive', '', 'dead']
    expect(
      calculateBinaryIndices(withBlanks(a, ...status), withBlanks(b, ...status))
    ).toMatchObject({ n11: 3, n12: 1, n21: 0, n22: 2, n: 6 })
  })

  it('leave nothing to compare when nobody annotated anything', () => {
    const empty = withBlanks([], 'alive', 'dead')
    expect(calculateFleissKappa([empty, empty, empty]).subjects).toBe(0)
    expect(
      bootstrapKappaCI(empty, empty, 'Annotation_Label', { iterations: 10 })
    ).toMatchObject({ kappa: 0, lower: 0, upper: 0 })
  })
})
