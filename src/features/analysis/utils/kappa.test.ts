import { describe, it, expect } from 'vitest'
import {
  calculateKappa,
  exportClockOf,
  firstMixedExport,
  parseAnnotationCSV,
  parseCsvLine,
} from './kappa'

const CSV_HEADER =
  'Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label,Annotation_Notes'

describe('Kappa Calculation', () => {
  it('calculates 1.0 for identical files', () => {
    const csv = `${CSV_HEADER}
1,0.04,Test,Sub,A,
2,0.08,Test,Sub,B,
3,0.12,Test,Sub,C,`

    const result = calculateKappa(csv, csv)
    expect(result.kappa).toBe(1)
    expect(result.agreement).toBe(1)
  })

  it('reads an export with qualifier columns as it reads one without', () => {
    const plainA = `${CSV_HEADER}
1,0.04,Attacking,Build up,A,
2,0.08,Attacking,Build up,A,
3,0.12,Defending,Block,B,`
    const plainB = `${CSV_HEADER}
1,0.04,Attacking,Build up,A,
2,0.08,Defending,Block,B,
3,0.12,Defending,Block,B,`
    const qualified = (csv: string) =>
      csv
        .split('\n')
        .map((line, i) =>
          i === 0
            ? `${line},Qualifier_Outcome,Qualifier_Player`
            : `${line},"Won; ","10 | 7; "`
        )
        .join('\n')

    for (const column of [
      'Annotation_Category',
      'Annotation_Subcategory',
      'Annotation_Label',
    ] as const) {
      const plain = calculateKappa(plainA, plainB, column)
      const withQualifiers = calculateKappa(
        qualified(plainA),
        qualified(plainB),
        column
      )
      expect(withQualifiers.kappa).toBe(plain.kappa)
      expect(withQualifiers.agreement).toBe(plain.agreement)
    }
  })

  it('calculates zero kappa when the raters use different constant labels', () => {
    // A always labels frames with "LabelA"
    // B always labels frames with "LabelB"
    // CSV: Frame,Timestamp,Category,Subcategory,Label,Notes
    const csvA = `${CSV_HEADER}
1,0,Cat,Sub,LabelA,
2,0,Cat,Sub,LabelA,`
    const csvB = `${CSV_HEADER}
1,0,Cat,Sub,LabelB,
2,0,Cat,Sub,LabelB,`

    const result = calculateKappa(csvA, csvB)
    // Agreement = 0 (no matches - A vs B for both frames)
    expect(result.agreement).toBe(0)
    expect(result.expected).toBe(0)
    expect(result.kappa).toBe(0)
  })

  it('handles partial overlapping frames (Sparse Data)', () => {
    // A has frame 1, 2. B has frame 2, 3.
    // Union: 1, 2, 3.
    // 1: A="LabelA", B="Missing"
    // 2: A="LabelA", B="LabelA" (Agree)
    // 3: A="Missing", B="LabelB"
    // Note: CSV columns are Frame,Timestamp,Category,Subcategory,Label,Notes
    // So label goes in 5th position (index 4)

    const csvA = `${CSV_HEADER}
1,0,Cat,Sub,LabelA,
2,0,Cat,Sub,LabelA,`
    const csvB = `${CSV_HEADER}
2,0,Cat,Sub,LabelA,
3,0,Cat,Sub,LabelB,`

    const result = calculateKappa(csvA, csvB)
    // Frame 1: LabelA vs No Annotation (Conflict)
    // Frame 2: LabelA vs LabelA (Match)
    // Frame 3: No Annotation vs LabelB (Conflict)
    // Total N=3. Matches=1. Conflicts=2.
    expect(result.totalFrames).toBe(3)
    expect(result.conflicts).toBe(2)
  })

  it('returns kappa=1 (not NaN) when both raters use a single label (Pe→1)', () => {
    // Both raters label every present frame "A". Marginals are degenerate:
    // Pe = 1, so (Po - Pe)/(1 - Pe) = 0/0. Guard must yield 1, not NaN.
    const csv = `${CSV_HEADER}
1,0,Cat,Sub,A,
2,0,Cat,Sub,A,`

    const result = calculateKappa(csv, csv)
    expect(Number.isNaN(result.kappa)).toBe(false)
    expect(result.kappa).toBe(1)
    expect(result.agreement).toBe(1)
  })

  it('keeps labels containing commas intact via quote-aware parsing', () => {
    // Label "Pass, long" contains a comma; a naive split would shift columns
    // and misalign Frame/Label. Quoted fields must survive as one label.
    const csvA = `${CSV_HEADER}
1,0,Cat,Sub,"Pass, long",
2,0,Cat,Sub,"Shot, header",`
    const csvB = `${CSV_HEADER}
1,0,Cat,Sub,"Pass, long",
2,0,Cat,Sub,"Shot, header",`

    const result = calculateKappa(csvA, csvB)
    expect(result.kappa).toBe(1)
    // The comma-containing labels must appear verbatim in the label set.
    expect(result.labels).toContain('Pass, long')
    expect(result.labels).toContain('Shot, header')
  })
})

describe('parseCsvLine', () => {
  it('splits a plain line', () => {
    expect(parseCsvLine('1,0.04,Cat,Sub,A')).toEqual([
      '1',
      '0.04',
      'Cat',
      'Sub',
      'A',
    ])
  })

  it('keeps a quoted comma inside one field', () => {
    expect(parseCsvLine('1,0,Cat,Sub,"Pass, long"')).toEqual([
      '1',
      '0',
      'Cat',
      'Sub',
      'Pass, long',
    ])
  })

  it('unescapes doubled quotes inside a quoted field', () => {
    expect(parseCsvLine('1,"He said ""hi""",end')).toEqual([
      '1',
      'He said "hi"',
      'end',
    ])
  })

  it('preserves empty trailing fields', () => {
    expect(parseCsvLine('1,0,Cat,Sub,A,')).toEqual([
      '1',
      '0',
      'Cat',
      'Sub',
      'A',
      '',
    ])
  })
})

describe('Confusion matrix', () => {
  const csv = (rows: [number, string][]) =>
    [
      CSV_HEADER,
      ...rows.map(([frame, label]) =>
        [frame, frame / 25, 'Cat', 'Sub', JSON.stringify(label), ''].join(',')
      ),
    ].join('\n')

  it('counts an asymmetric matrix with A on rows and B on columns', () => {
    // Three A/A, two A/B, one B/A and four B/B observations.
    const a = ['A', 'A', 'A', 'A', 'A', 'B', 'B', 'B', 'B', 'B']
    const b = ['A', 'A', 'A', 'B', 'B', 'A', 'B', 'B', 'B', 'B']
    const result = calculateKappa(
      csv(a.map((label, frame) => [frame, label])),
      csv(b.map((label, frame) => [frame, label]))
    )

    expect(result.matrix.A?.A).toBe(3)
    expect(result.matrix.A?.B).toBe(2)
    expect(result.matrix.B?.A).toBe(1)
    expect(result.matrix.B?.B).toBe(4)
    expect(result.totalFrames).toBe(10)
    expect(result.conflicts).toBe(3)
    expect(result.agreement).toBeCloseTo(0.7)
    expect(result.expected).toBeCloseTo(0.5)
    expect(result.kappa).toBeCloseTo(0.4)
  })

  it('uses one background category for empty, whitespace and missing frames', () => {
    const result = calculateKappa(
      csv([
        [1, 'A'],
        [2, ' A '],
        [3, 'B'],
        [4, 'B'],
        [5, '   '],
      ]),
      csv([
        [1, 'B'],
        [2, 'A'],
        [3, 'B'],
        [4, ''],
        [6, 'A'],
      ])
    )

    expect(result.labels).toEqual(['A', 'B', 'No Annotation'])
    expect(result.matrix).toEqual({
      A: { A: 1, B: 1, 'No Annotation': 0 },
      B: { A: 0, B: 1, 'No Annotation': 1 },
      'No Annotation': { A: 1, B: 0, 'No Annotation': 1 },
    })
    expect(result.totalFrames).toBe(6)
    expect(result.agreement).toBeCloseTo(0.5)
    expect(result.kappa).toBeCloseTo(0.25)
  })

  it('has nothing to compare when both raters left every frame blank', () => {
    const blank = csv([
      [1, ''],
      [2, ''],
    ])
    const result = calculateKappa(blank, blank)

    expect(result.totalFrames).toBe(0)
    expect(result.kappa).toBe(0)
  })

  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])(
    'counts the literal annotation label %s on both axes',
    label => {
      const result = calculateKappa(
        csv([
          [1, label],
          [2, 'Pass'],
          [3, label],
          [4, 'Pass'],
        ]),
        csv([
          [1, 'Pass'],
          [2, label],
          [3, label],
          [4, 'Pass'],
        ])
      )

      expect(result.matrix[label]?.[label]).toBe(1)
      expect(result.matrix[label]?.Pass).toBe(1)
      expect(result.matrix.Pass?.[label]).toBe(1)
      expect(result.matrix.Pass?.Pass).toBe(1)
      expect(result.totalFrames).toBe(4)
      expect(result.conflicts).toBe(2)
      expect(result.kappa).toBe(0)
      expect(
        Object.values(result.matrix)
          .flatMap(Object.values)
          .reduce((a, b) => a + b, 0)
      ).toBe(4)
    }
  )

  it('transposes counts when the raters are swapped', () => {
    const a = csv([
      [1, 'Pass'],
      [2, 'Shot'],
      [3, 'Pass'],
    ])
    const b = csv([
      [1, 'Shot'],
      [2, 'Shot'],
      [4, 'Tackle'],
    ])
    const forward = calculateKappa(a, b)
    const reverse = calculateKappa(b, a)

    expect(reverse.labels).toEqual(forward.labels)
    for (const row of forward.labels) {
      for (const column of forward.labels) {
        expect(forward.matrix[row]?.[column]).toBe(
          reverse.matrix[column]?.[row]
        )
      }
    }
    expect(reverse.kappa).toBeCloseTo(forward.kappa)
  })

  it.each(['A', 'B'])(
    'counts missing annotations when rater %s has no rows',
    emptyRater => {
      const annotated = csv([
        [1, 'Pass'],
        [2, 'Shot'],
      ])
      const result = calculateKappa(
        emptyRater === 'A' ? CSV_HEADER : annotated,
        emptyRater === 'B' ? CSV_HEADER : annotated
      )

      expect(result.totalFrames).toBe(2)
      expect(result.conflicts).toBe(2)
      expect(result.agreement).toBe(0)
      expect(result.expected).toBe(0)
      expect(result.kappa).toBe(0)
      for (const label of ['Pass', 'Shot']) {
        expect(
          emptyRater === 'A'
            ? result.matrix['No Annotation']?.[label]
            : result.matrix[label]?.['No Annotation']
        ).toBe(1)
      }
    }
  )

  it('returns no observations when both raters have no rows', () => {
    const result = calculateKappa(CSV_HEADER, CSV_HEADER)

    expect(result.totalFrames).toBe(0)
    expect(result.conflicts).toBe(0)
    expect(result.labels).toEqual([])
    expect(result.matrix).toEqual({})
    expect(result.kappa).toBe(0)
  })
})

describe('CSV records and simultaneous label sets', () => {
  it.each(['\n', '\r\n'])('preserves quoted record separators %j', newline => {
    const a = `${CSV_HEADER}${newline}0,0,C,S,"Pass${newline}long",${newline}1,1,C,S,,`
    const b = `${CSV_HEADER}${newline}0,0,C,S,"Pass${newline}short",${newline}1,1,C,S,,`
    const result = calculateKappa(a, b)
    expect(result.totalFrames).toBe(2)
    expect(result.conflicts).toBe(1)
    expect(result.labels).toContain(`Pass${newline}long`)
    expect(result.labels).toContain(`Pass${newline}short`)
  })

  it('rejects unfinished quoted fields', () => {
    expect(() =>
      calculateKappa(`${CSV_HEADER}\n0,0,C,S,"unfinished`, CSV_HEADER)
    ).toThrow(/unclosed/)
  })

  it('compares sets independently of order and repeated labels', () => {
    const a = `${CSV_HEADER}\n0,0,C,S,A; B; A,\n1,1,C,S,,`
    const b = `${CSV_HEADER}\n0,0,C,S,B; A,\n1,1,C,S,,`
    const result = calculateKappa(a, b)
    expect(result.kappa).toBe(1)
    expect(result.conflicts).toBe(0)
  })

  it('does not confuse a literal No Annotation label with background', () => {
    const a = `${CSV_HEADER}\n0,0,C,S,No Annotation,\n1,1,C,S,,`
    const b = `${CSV_HEADER}\n0,0,C,S,,\n1,1,C,S,,`
    expect(calculateKappa(a, b).conflicts).toBe(1)
  })
})

describe('Dead-ball background', () => {
  /** An Annotations Only export: each frame's label and ball status. */
  const withStatus = (rows: [string, string][]) =>
    [
      `${CSV_HEADER},ball_status`,
      ...rows.map(([label, status], f) => `${f},0,,,${label},,${status}`),
    ].join('\n')
  const statuses = ['alive', 'dead', 'alive', 'dead', 'dead', '', 'alive']
  const rater = (labels: string[], status = statuses) =>
    withStatus(labels.map((label, f) => [label, status[f] ?? '']))
  // Frame 4 is dead and blank for both; 5 is unknown and 6 alive, both blank.
  const a = rater(['A', 'A', 'B', '', '', '', ''])
  const b = rater(['A', 'B', 'B', 'B', '; ', ' ', ''])

  it('leaves out only the dead-ball frames nobody annotated', () => {
    const result = calculateKappa(a, b)
    expect(result).toMatchObject({
      totalFrames: 6,
      conflicts: 2,
      excludedFrames: 1,
      ballStatusMissing: false,
      ballStatusConflicts: 0,
    })
    // Frames 1 and 3 are dead, but someone annotated them.
    expect(result.matrix).toEqual({
      A: { A: 1, B: 1, 'No Annotation': 0 },
      B: { A: 0, B: 1, 'No Annotation': 0 },
      'No Annotation': { A: 0, B: 1, 'No Annotation': 2 },
    })
    // Po = 4/6, Pe = (2·1 + 1·3 + 3·2)/36.
    expect(result.kappa).toBeCloseTo((4 / 6 - 11 / 36) / (1 - 11 / 36), 12)
  })

  it('keeps every blank frame, and says so, when no file has a status', () => {
    const none = statuses.map(() => '')
    const result = calculateKappa(
      rater(['A', '', ''], none),
      rater(['A', '', ''], none)
    )
    expect(result).toMatchObject({
      totalFrames: 3,
      excludedFrames: 0,
      ballStatusMissing: true,
    })
  })

  it('takes the status from whichever file has one', () => {
    const plain = `${CSV_HEADER}\n0,0,,,A,\n1,0,,,,\n2,0,,,,`
    const status = rater(['A', '', ''], ['alive', 'dead', 'alive'])
    for (const [first, second] of [
      [plain, status],
      [status, plain],
    ] as const)
      expect(calculateKappa(first, second)).toMatchObject({
        totalFrames: 2,
        excludedFrames: 1,
        ballStatusMissing: false,
      })
  })

  it('keeps the frames whose status the files disagree on', () => {
    const labels = ['A', '', '', '']
    const result = calculateKappa(
      rater(labels, ['alive', 'dead', 'dead', 'alive']),
      rater(labels, ['alive', 'alive', 'dead', 'dead'])
    )
    expect(result).toMatchObject({
      totalFrames: 3,
      excludedFrames: 1,
      ballStatusConflicts: 2,
    })
  })

  it('has nothing to compare when only the background is left', () => {
    const blank = rater(['', '', ''])
    expect(calculateKappa(blank, blank).totalFrames).toBe(0)
  })

  describe('in Fused Data', () => {
    const fused = (rows: [period: string, status: string][]) =>
      parseAnnotationCSV(
        [
          'Frame,Timestamp_Absolute,period_id,ball_status,Annotation_Label',
          ...rows.map(([period, status], f) => `${f},0,${period},${status},`),
        ].join('\n')
      ).map(row => row.Ball_Status)

    it('reads the provider’s spelling, and other words as unknown', () => {
      expect(
        fused([
          ['1', 'Alive'],
          ['1', ' DEAD'],
          ['1', 'paused'],
          ['1', ''],
        ])
      ).toEqual(['alive', 'dead', '', ''])
    })

    it('counts period 0 as dead where the source numbers its periods', () => {
      expect(
        fused([
          ['1', 'Alive'],
          ['0', 'Alive'],
          ['0', ''],
          ['', 'Alive'],
          ['2', 'Alive'],
        ])
      ).toEqual(['alive', 'dead', 'dead', 'alive', 'alive'])
    })

    it('goes by the status alone when every period is 0', () => {
      expect(
        fused([
          ['0', 'Alive'],
          ['0', 'Dead'],
        ])
      ).toEqual(['alive', 'dead'])
    })

    it('has no status when the provider never gives one', () => {
      expect(
        fused([
          ['1', ''],
          ['0', ''],
        ])
      ).toEqual(['', ''])
    })
  })
})

describe('export clock detection', () => {
  const annotationsOnly =
    'Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label,Annotation_Notes\n0,0.0000,,,,'
  const fused =
    '\uFEFFFrame,Timestamp_Absolute,Timestamp,Ball_X\r\n100000,1.0,0.0,1'

  it('tells Fused Data from Annotations Only by the header', () => {
    expect(exportClockOf(annotationsOnly)).toBe('video')
    expect(exportClockOf(fused)).toBe('tracking')
  })

  it('finds the first file on a different clock', () => {
    expect(firstMixedExport([annotationsOnly, annotationsOnly])).toBe(-1)
    expect(firstMixedExport([fused, fused, fused])).toBe(-1)
    expect(firstMixedExport([annotationsOnly, annotationsOnly, fused])).toBe(2)
    expect(firstMixedExport([fused, annotationsOnly])).toBe(1)
  })
})
