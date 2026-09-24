import { TAG_SEPARATOR } from '@/lib/tag-separator'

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

export class AnnotationCsvError extends Error {
  constructor(public readonly code: 'unclosedQuote' | 'missingColumns') {
    super(code)
  }
}

/** Parse records before fields: quoted newlines belong to the field. */
function parseCsvRecords(text: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = !quoted
      }
    } else if (!quoted && ch === ',') {
      record.push(field)
      field = ''
    } else if (!quoted && (ch === '\n' || ch === '\r')) {
      record.push(field)
      if (record.some(value => value.trim())) records.push(record)
      record = []
      field = ''
      if (ch === '\r' && text[i + 1] === '\n') i++
    } else {
      field += ch
    }
  }
  if (quoted) throw new AnnotationCsvError('unclosedQuote')
  record.push(field)
  if (record.some(value => value.trim())) records.push(record)
  return records
}

export function parseCsvLine(line: string): string[] {
  return parseCsvRecords(line)[0] ?? ['']
}

/** Which frame clock an exported CSV's `Frame` column counts. */
export type ExportClock = 'tracking' | 'video'

/**
 * Fused Data rows are tracking frames — it alone carries `Timestamp_Absolute`;
 * Annotations-Only rows are video frames. Agreement aligns files on `Frame`,
 * so files on different clocks share (almost) no frames and κ collapses
 * without any error. Reads the header line only.
 */
export function exportClockOf(csvContent: string): ExportClock {
  const end = csvContent.search(/[\r\n]/)
  const header = parseCsvLine(end < 0 ? csvContent : csvContent.slice(0, end))
  return header.some(column => column.trim() === 'Timestamp_Absolute')
    ? 'tracking'
    : 'video'
}

/** Index of the first file on a different clock from the first file, or -1. */
export function firstMixedExport(csvContents: string[]): number {
  const [first, ...rest] = csvContents.map(exportClockOf)
  const index = rest.findIndex(clock => clock !== first)
  return index < 0 ? -1 : index + 1
}

export function parseAnnotationCSV(csvContent: string): AnnotationRow[] {
  const [header, ...records] = parseCsvRecords(csvContent)
  if (!header) return []
  const frameIdx = header.findIndex(h => h.trim() === 'Frame')
  const catIdx = header.findIndex(h => h.trim() === 'Annotation_Category')
  const subIdx = header.findIndex(h => h.trim() === 'Annotation_Subcategory')
  const lblIdx = header.findIndex(h => h.trim() === 'Annotation_Label')
  const timeIdx = header.findIndex(h => h.trim() === 'Timestamp')
  if (frameIdx === -1 || lblIdx === -1) {
    throw new AnnotationCsvError('missingColumns')
  }
  return records
    .map(cols => ({
      Frame: Number.parseInt(cols[frameIdx] ?? ''),
      Timestamp: timeIdx >= 0 ? Number.parseFloat(cols[timeIdx] ?? '0') : 0,
      Annotation_Category: catIdx >= 0 ? (cols[catIdx] ?? '') : '',
      Annotation_Subcategory: subIdx >= 0 ? (cols[subIdx] ?? '') : '',
      Annotation_Label: cols[lblIdx] ?? '',
    }))
    .filter(row => Number.isFinite(row.Frame))
}

/** The export represents simultaneous labels as a semicolon-separated set. */
export function annotationCategory(value: string): string {
  return JSON.stringify(
    [
      ...new Set(
        value
          .split(TAG_SEPARATOR)
          .map(s => s.trim())
          .filter(Boolean)
      ),
    ].sort()
  )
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
    annotationCategory(String(row[targetColumn] ?? ''))
  filteredA.forEach(r => mapA.set(r.Frame, labelOf(r)))
  filteredB.forEach(r => mapB.set(r.Frame, labelOf(r)))

  // Collect all unique labels from the target column
  const allLabels = new Set<string>([
    annotationCategory(''),
    ...mapA.values(),
    ...mapB.values(),
  ])

  // Keep display labels readable while preserving a distinct empty background,
  // even when the user has a literal annotation named "No Annotation".
  const names = new Map<string, string>()
  const used = new Set<string>()
  for (const key of [
    annotationCategory(''),
    ...[...allLabels].filter(key => key !== annotationCategory('')).sort(),
  ]) {
    const parts = JSON.parse(key) as string[]
    let name = parts.length ? parts.join('; ') : 'No Annotation'
    while (used.has(name)) name = JSON.stringify(name)
    used.add(name)
    names.set(key, name)
  }
  const labels = [...names.values()].sort()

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
    const labelA =
      names.get(mapA.get(f) ?? annotationCategory('')) ?? 'No Annotation'
    const labelB =
      names.get(mapB.get(f) ?? annotationCategory('')) ?? 'No Annotation'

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
