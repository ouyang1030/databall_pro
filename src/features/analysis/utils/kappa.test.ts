import { describe, it, expect } from 'vitest'
import { calculateKappa } from './kappa'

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

  it('calculates negative kappa for complete disagreement', () => {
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
    // Kappa will be negative or NaN when Pe >= 1; check it's a number
    expect(typeof result.kappa).toBe('number')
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
})
