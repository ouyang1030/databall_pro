export interface AnnotationRow {
  Frame: number
  Timestamp: number
  Annotation_Category: string
  Annotation_Subcategory: string
  Annotation_Label: string
}

export interface ReliabilityResult {
  kappa: number
  agreement: number // Observed Agreement (Po)
  expected: number // Expected Agreement (Pe)
  totalFrames: number
  conflicts: number
  matrix: Record<string, Record<string, number>> // Confusion Matrix [RaterA][RaterB] -> count
  labels: string[]
}

/**
 * Split a single CSV line into fields, honoring RFC-4180 double-quoted
 * fields (so labels containing commas — e.g. `"Pass, long"` — parse as one
 * field) and escaped quotes (`""` inside a quoted field → a literal `"`).
 *
 * A naive `line.split(',')` misaligns every column after a quoted comma,
 * silently corrupting the Frame/Label mapping the kappa relies on.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"' // escaped quote
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
    } else {
      field += ch
    }
  }
  fields.push(field)
  return fields
}

/**
 * Parse a standard CSV string into AnnotationRows
 * Assumes header: Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label,...
 */
export function parseAnnotationCSV(csvContent: string): AnnotationRow[] {
  const lines = csvContent.split(/\r?\n/).filter(l => l.trim().length > 0)
  if (lines.length < 2) return []

  const headerLine = lines[0]
  if (!headerLine) return []

  const header = parseCsvLine(headerLine)
  const frameIdx = header.findIndex(h => h.trim() === 'Frame')
  const catIdx = header.findIndex(h => h.trim() === 'Annotation_Category')
  const subIdx = header.findIndex(h => h.trim() === 'Annotation_Subcategory')
  const lblIdx = header.findIndex(h => h.trim() === 'Annotation_Label')
  const timeIdx = header.findIndex(h => h.trim() === 'Timestamp')

  if (frameIdx === -1 || lblIdx === -1) {
    throw new Error('CSV missing required columns: Frame, Annotation_Label')
  }

  return lines
    .slice(1)
    .map(line => {
      // Quote-aware split so labels containing commas stay in one field.
      const cols = parseCsvLine(line)
      return {
        Frame: parseInt(cols[frameIdx] ?? '0'),
        Timestamp: timeIdx >= 0 ? parseFloat(cols[timeIdx] ?? '0') : 0,
        Annotation_Category: catIdx >= 0 ? (cols[catIdx] ?? '') : '',
        Annotation_Subcategory: subIdx >= 0 ? (cols[subIdx] ?? '') : '',
        Annotation_Label: cols[lblIdx] ?? '',
      } as AnnotationRow
    })
    .filter(r => !isNaN(r.Frame))
}

/**
 * Calculate Cohen's Kappa between two sets of annotations
 * Strategy: Frame-by-frame comparison.
 */
export function calculateKappa(
  fileA: string,
  fileB: string,
  targetColumn: keyof AnnotationRow = 'Annotation_Label',
  targetCategory?: string
): ReliabilityResult {
  const rowsA = parseAnnotationCSV(fileA)
  const rowsB = parseAnnotationCSV(fileB)

  // Filter by category if requested
  const filterFn = (r: AnnotationRow) =>
    !targetCategory || r.Annotation_Category === targetCategory
  const filteredA = rowsA.filter(filterFn)
  const filteredB = rowsB.filter(filterFn)

  if (filteredA.length === 0 && filteredB.length === 0) {
    return {
      kappa: 0,
      agreement: 0,
      expected: 0,
      totalFrames: 0,
      conflicts: 0,
      matrix: {},
      labels: [],
    }
  }

  // 2. Build Frame Maps using dynamic column
  const mapA = new Map<number, string>()
  const mapB = new Map<number, string>()

  // Match the other reliability metrics' whitespace handling and use one
  // background category for both empty values and absent frames.
  const labelOf = (row: AnnotationRow): string =>
    String(row[targetColumn] ?? '').trim() || 'No Annotation'
  filteredA.forEach(r => mapA.set(r.Frame, labelOf(r)))
  filteredB.forEach(r => mapB.set(r.Frame, labelOf(r)))

  // Collect all unique labels from the target column
  const allLabels = new Set<string>([
    'No Annotation',
    ...mapA.values(),
    ...mapB.values(),
  ])

  const labels = Array.from(allLabels).sort()

  // fromEntries creates own properties even for a literal "__proto__" label.
  const matrix: Record<string, Record<string, number>> = Object.fromEntries(
    labels.map(row => [
      row,
      Object.fromEntries(labels.map(column => [column, 0])),
    ])
  )

  // 3. Iterate over the union of frames (or range min..max?)
  // If we only care about frames where *at least one* rater marked something:
  // (Segment-based usually ignores pure background-background agreement to avoid inflating kappa)
  // BUT Standard Cohen's Kappa usually includes True Negatives (Background).
  // However, in video, background is 99% of frames. Including it makes Kappa ~0.99 artificially.
  // "segment-by-segment" usually implies we align the segments.

  // Let's stick to the frames present in the files for now (Sparse Approach).
  // If File A has frame 100, and File B doesn't, Frame 100 is (Label A vs "No Annotation").

  const framesToCheck = new Set<number>([...mapA.keys(), ...mapB.keys()])
  let N = 0

  framesToCheck.forEach(f => {
    const labelA = mapA.get(f) || 'No Annotation' // Or should we treat missing as specific label?
    const labelB = mapB.get(f) || 'No Annotation'

    // If both are "No Annotation", we skip?
    // framesToCheck union ensures at least one is NOT "No Annotation" (unless CSV has rows with empty label).

    if (!matrix[labelA]) matrix[labelA] = {}
    if (!matrix[labelA][labelB]) matrix[labelA][labelB] = 0

    matrix[labelA][labelB]++
    N++
  })

  // 4. Calculate Stats
  if (N === 0)
    return {
      kappa: 0,
      agreement: 0,
      expected: 0,
      totalFrames: 0,
      conflicts: 0,
      matrix,
      labels,
    }

  let sumPo = 0
  labels.forEach(l => {
    sumPo += matrix[l]?.[l] ?? 0
  })
  const Po = sumPo / N

  let sumPe = 0
  labels.forEach(l => {
    let rowTotal = 0
    let colTotal = 0
    labels.forEach(k => {
      rowTotal += matrix[l]?.[k] ?? 0
      colTotal += matrix[k]?.[l] ?? 0
    })
    sumPe += rowTotal * colTotal
  })
  const Pe = sumPe / (N * N)

  // Degenerate case: when both raters concentrate on a single label, Pe → 1 and
  // the (1 - Pe) denominator collapses to 0, producing NaN. Pe = 1 mathematically
  // forces Po = 1 (perfect agreement), so report kappa = 1 there; otherwise 0.
  const kappa = 1 - Pe < 1e-9 ? (Po > 1 - 1e-9 ? 1 : 0) : (Po - Pe) / (1 - Pe)

  return {
    kappa,
    agreement: Po,
    expected: Pe,
    totalFrames: N,
    conflicts: N - sumPo,
    matrix,
    labels,
  }
}
